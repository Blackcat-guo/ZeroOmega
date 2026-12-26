'use strict';
/* P3-GEO-02：VPN 同步全链路测试。
   - 阀值常量 / EndpointCooldown（只识别独立 429/403、每池独立）
   - detectPublicIp 4 端点顺序 failover、冷却换下一个、全体冷却降级
   - geoLocate Promise.any + 重试 + IP 一致性 + 经纬度夹取
   - 三层缓存（session / local 30 天 TTL 回填 / forceRefresh）与单飞
   - 九步闸门：防抖/停用/熔断/最小间隔/同 IP/换点稳定两次一致/应用/限流熔断
   - 三条路径：启动自动、手动 SYNC_VPN、自动 resync
   - handleSetLocation 写配置 + 广播 + lastSyncedIp + onlyWhileVpnSync
   - 时区三级 hint（IANA 校验 / 经度粗估；离线多边形留待后续）
   - watcher 安装幂等、idle 未授权降级、proxy 只读、无 setInterval
   - DISABLE_VPN_SYNC / 手动设点清缓存；options.coffee 字段持久化
*/
const { expect } = require('chai');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const VS = require(path.join(ROOT, 'src/omega-target-chromium-extension/src/coffee/vpn_sync.coffee'));
const { VpnSync, EndpointCooldown, CONSTANTS } = VS;
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ECHO = {
  amazonaws: 'https://checkip.amazonaws.com/',
  cloudflare: 'https://www.cloudflare.com/cdn-cgi/trace',
  akamai: 'https://whatismyip.akamai.com/',
  ipify: 'https://api.ipify.org/'
};
const GEO = ['geojs', 'freeipapi', 'reallyfreegeoip', 'ipinfo'];
const GEO_MATCH = {
  geojs: /get\.geojs\.io/,
  freeipapi: /freeipapi\.com/,
  reallyfreegeoip: /reallyfreegeoip\.org/,
  ipinfo: /ipinfo\.io/
};
const echoNameOf = (url) => Object.keys(ECHO).find((k) => ECHO[k] === url) || null;
const geoNameOf = (url) => GEO.find((k) => GEO_MATCH[k].test(url)) || null;

function ok(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
}
function fail(status, body) {
  return { ok: false, status, text: async () => String(body || '') };
}
function echoBody(name, ip) {
  if (name === 'cloudflare') return 'fl=abc\nh=cloudflare.com\nip=' + ip + '\nts=1\n';
  return ip + '\n';
}
function geoPayload(service, ip, o = {}) {
  const lat = o.lat != null ? o.lat : 35.68;
  const lng = o.lng != null ? o.lng : 139.69;
  const timezone = o.timezone != null ? o.timezone : 'Asia/Tokyo';
  const city = o.city != null ? o.city : 'Tokyo';
  const region = o.region != null ? o.region : 'Tokyo';
  const country = o.country != null ? o.country : 'JP';
  if (service === 'geojs') return { ip, latitude: lat, longitude: lng, timezone, city, region, country };
  if (service === 'freeipapi') return { ipAddress: ip, latitude: lat, longitude: lng, timeZone: timezone, cityName: city, regionName: region, countryName: country };
  if (service === 'reallyfreegeoip') return { ip, latitude: lat, longitude: lng, time_zone: timezone, city, region_name: region, country_name: country };
  return { ip, loc: lat + ',' + lng, timezone, city, region, country };
}

function makeChrome() {
  const session = {};
  const local = {};
  const listeners = { proxy: [], tabsUpdated: [], idle: [], startup: [], installed: [] };
  const area = (store) => ({
    get(key, cb) {
      let res = {};
      if (key === null) res = Object.assign({}, store);
      else if (Array.isArray(key)) key.forEach((k) => { if (k in store) res[k] = store[k]; });
      else if (key in store) res[key] = store[key];
      if (typeof cb === 'function') { cb(res); return; }
      return Promise.resolve(res);
    },
    set(obj, cb) {
      Object.assign(store, JSON.parse(JSON.stringify(obj)));
      if (typeof cb === 'function') { cb(); return; }
      return Promise.resolve();
    },
    remove(keys, cb) {
      (Array.isArray(keys) ? keys : [keys]).forEach((k) => { delete store[k]; });
      if (typeof cb === 'function') { cb(); return; }
      return Promise.resolve();
    }
  });
  const chrome = {
    __session: session,
    __local: local,
    __listeners: listeners,
    __broadcasts: [],
    __permissionChecks: [],
    __idleGranted: true,
    __proxySetCalls: 0,
    storage: { session: area(session), local: area(local) },
    runtime: {
      sendMessage(msg, cb) { chrome.__broadcasts.push(msg); if (typeof cb === 'function') cb(); },
      onStartup: {
        addListener(fn) { listeners.startup.push(fn); },
        removeListener(fn) { const i = listeners.startup.indexOf(fn); if (i >= 0) listeners.startup.splice(i, 1); }
      },
      onInstalled: {
        addListener(fn) { listeners.installed.push(fn); },
        removeListener(fn) { const i = listeners.installed.indexOf(fn); if (i >= 0) listeners.installed.splice(i, 1); }
      }
    },
    proxy: {
      settings: {
        onChange: {
          addListener(fn) { listeners.proxy.push(fn); },
          removeListener(fn) { const i = listeners.proxy.indexOf(fn); if (i >= 0) listeners.proxy.splice(i, 1); }
        },
        set() { chrome.__proxySetCalls += 1; throw new Error('proxy.settings.set must never be called by vpnSync'); }
      }
    },
    tabs: {
      onUpdated: {
        addListener(fn) { listeners.tabsUpdated.push(fn); },
        removeListener(fn) { const i = listeners.tabsUpdated.indexOf(fn); if (i >= 0) listeners.tabsUpdated.splice(i, 1); }
      }
    },
    idle: {
      onStateChanged: {
        addListener(fn) { listeners.idle.push(fn); },
        removeListener(fn) { const i = listeners.idle.indexOf(fn); if (i >= 0) listeners.idle.splice(i, 1); }
      }
    },
    permissions: {
      contains(perms, cb) { chrome.__permissionChecks.push(perms); cb(chrome.__idleGranted); }
    }
  };
  return chrome;
}

function makeOptions(initial) {
  const state = Object.assign({
    enabled: true, lat: 0, lng: 0, accuracy: 10, tzOffset: 0, scopeMode: 'all', scopeList: [], siteLocations: [], favorites: [], revision: 0
  }, initial || {});
  const writes = [];
  function clone() { return JSON.parse(JSON.stringify(state)); }
  return {
    state,
    writes,
    getGeoSpoofConfig() { return clone(); },
    setGeoSpoofConfig(cfg) {
      writes.push(JSON.parse(JSON.stringify(cfg)));
      const prev = clone();
      if (cfg.onlyWhileVpnSync === true && prev.vpnSyncEnabled !== true) return Promise.resolve(prev);
      if (cfg.enabled !== undefined) state.enabled = !!cfg.enabled;
      if (cfg.lat !== undefined) state.lat = Number(cfg.lat);
      if (cfg.lng !== undefined) state.lng = Number(cfg.lng);
      if (cfg.tzOffset !== undefined) state.tzOffset = Number(cfg.tzOffset);
      const fromVpn = cfg.fromVpnSync === true;
      const manual = !fromVpn && (cfg.lat !== undefined || cfg.lng !== undefined) &&
        (state.lat !== prev.lat || state.lng !== prev.lng || state.tzOffset !== prev.tzOffset);
      if (cfg.vpnSyncEnabled !== undefined) state.vpnSyncEnabled = !!cfg.vpnSyncEnabled;
      if (manual) {
        if (state.vpnSyncEnabled !== undefined || prev.vpnSyncEnabled !== undefined) state.vpnSyncEnabled = false;
        if (state.vpnSyncEnabled !== undefined || prev.vpnSyncLocationName !== undefined) state.vpnSyncLocationName = '';
      } else if (typeof cfg.vpnSyncLocationName === 'string') {
        state.vpnSyncLocationName = cfg.vpnSyncLocationName;
      }
      state.revision = (prev.revision || 0) + 1;
      return Promise.resolve(clone());
    }
  };
}

function makeEnv(opts = {}) {
  const chrome = opts.chrome || makeChrome();
  const options = opts.options || makeOptions(opts.geo || {});
  const calls = [];
  const echoCounts = {};
  const geoCounts = {};
  let clock = 1000000;
  const now = opts.now || (() => clock);
  const echoHandler = opts.echo || ((name) => ok(echoBody(name, '203.0.113.10')));
  const geoHandler = opts.geoFetch || ((name, ip) => ok(geoPayload(name, ip)));
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const en = echoNameOf(url);
    if (en) {
      echoCounts[en] = (echoCounts[en] || 0) + 1;
      return echoHandler(en, echoCounts[en], url, init);
    }
    const gn = geoNameOf(url);
    if (gn) {
      geoCounts[gn] = (geoCounts[gn] || 0) + 1;
      const m = /(\d{1,3}(?:\.\d{1,3}){3})/.exec(url);
      return geoHandler(gn, m ? m[1] : '203.0.113.10', geoCounts[gn], url, init);
    }
    throw new Error('unhandled fetch: ' + url);
  };
  const overrides = Object.assign({
    minRequestIntervalMs: 0, debounceMs: 4, settleMs: 4, geoRetryBackoffMs: 1,
    requestTimeoutMs: 120, geoTimeoutMs: 120, rateLimitBackoffMs: 500, minCheckIntervalMs: 30,
    cooldownMs: 1000, maxSettleRounds: 2
  }, opts.overrides || {});
  const sync = new VpnSync(chrome, options, null, Object.assign({ fetch, now }, overrides));
  return {
    chrome, options, sync, calls, echoCounts, geoCounts,
    getClock: () => clock, setClock: (v) => { clock = v; }, advance: (ms) => { clock += ms; }
  };
}

async function gate(env, reason) {
  env.sync.triggerResyncCheck(reason || 'test');
  await sleep(env.sync.durations.debounceMs + 80);
  return env.sync._lastGateResult;
}

describe('P3-GEO-02 VPN 同步全链路', function () {
  this.timeout(8000);

  describe('常量与端点池', () => {
    it('闸门/超时/冷却常量与验收一致，端点与地理服务顺序正确', () => {
      expect(CONSTANTS.REQUEST_TIMEOUT_MS).to.equal(10000);
      expect(CONSTANTS.GEO_TIMEOUT_MS).to.equal(5000);
      expect(CONSTANTS.GEO_MAX_RETRIES).to.equal(2);
      expect(CONSTANTS.ENDPOINT_COOLDOWN_MS).to.equal(60000);
      expect(CONSTANTS.RESYNC_DEBOUNCE_MS).to.equal(1500);
      expect(CONSTANTS.RATE_LIMIT_BACKOFF_MS).to.equal(60000);
      expect(CONSTANTS.MIN_CHECK_INTERVAL_MS).to.equal(10000);
      expect(CONSTANTS.SWITCH_SETTLE_MS).to.equal(2500);
      expect(CONSTANTS.MIN_REQUEST_INTERVAL).to.equal(2000);
      expect(CONSTANTS.IP_GEO_CACHE_TTL).to.equal(30 * 24 * 60 * 60 * 1000);
      expect(CONSTANTS.IP_ECHO_ENDPOINTS.map((e) => e.name)).to.deep.equal(['amazonaws', 'cloudflare', 'akamai', 'ipify']);
      expect(CONSTANTS.IP_ECHO_ENDPOINTS.map((e) => e.url)).to.deep.equal([
        'https://checkip.amazonaws.com/', 'https://www.cloudflare.com/cdn-cgi/trace',
        'https://whatismyip.akamai.com/', 'https://api.ipify.org/'
      ]);
      expect(CONSTANTS.GEO_SERVICES.map((e) => e.name)).to.deep.equal(['geojs', 'freeipapi', 'reallyfreegeoip', 'ipinfo']);
      expect(CONSTANTS.VPN_SYNC_ERROR_CODES).to.deep.equal(['IP_DETECTION_FAILED', 'GEOLOCATION_FAILED', 'IP_BLOCKED', 'NETWORK']);
    });

    it('EndpointCooldown 只识别独立 403/429，按端点冷却并在到期后失效', () => {
      let t = 1000;
      const cd = new EndpointCooldown(() => t, 60000);
      expect(cd.mark('a', 500)).to.equal(false);
      // 响应正文里出现 429 不算限流（只认状态码）
      expect(cd.mark('a', 200)).to.equal(false);
      expect(cd.isCooling('a')).to.equal(false);
      expect(cd.mark('a', 429)).to.equal(true);
      expect(cd.isCooling('a')).to.equal(true);
      expect(cd.isCooling('b')).to.equal(false);
      expect(cd.snapshot()).to.deep.equal({ a: 61000 });
      t = 61000;
      expect(cd.isCooling('a')).to.equal(false);
      cd.mark('b', 403);
      expect(cd.isCooling('b')).to.equal(true);
      cd.clear();
      expect(cd.isCooling('b')).to.equal(false);
    });
  });

  describe('公网 IP 检测（4 端点顺序 failover）', () => {
    it('前两个端点失败后第三个成功；请求带 GET / omit / no-store / signal', async () => {
      const env = makeEnv({
        echo: (name) => {
          if (name === 'amazonaws') return ok('oops', 500);
          if (name === 'cloudflare') throw new Error('timeout');
          if (name === 'akamai') return ok(echoBody('akamai', '198.51.100.7'));
          return fail(500);
        }
      });
      const r = await env.sync.detectPublicIp();
      expect(r.ok).to.equal(true);
      expect(r.ip).to.equal('198.51.100.7');
      expect(r.endpoint).to.equal('akamai');
      const echoCalls = env.calls.filter((c) => echoNameOf(c.url));
      expect(echoCalls.map((c) => echoNameOf(c.url))).to.deep.equal(['amazonaws', 'cloudflare', 'akamai']);
      for (const c of echoCalls) {
        expect(c.init.method).to.equal('GET');
        expect(c.init.credentials).to.equal('omit');
        expect(c.init.cache).to.equal('no-store');
        expect(c.init.signal).to.be.ok;
      }
    });

    it('cloudflare trace 解析 ip= 行；非法正文不算成功', async () => {
      const env = makeEnv({
        echo: (name) => {
          if (name === 'amazonaws') return ok('not an ip');
          if (name === 'cloudflare') return ok('fl=1\nh=x\nip=198.51.100.9\nts=2\n');
          return ok('203.0.113.10');
        }
      });
      const r = await env.sync.detectPublicIp();
      expect(r.ok).to.equal(true);
      expect(r.endpoint).to.equal('cloudflare');
      expect(r.ip).to.equal('198.51.100.9');
    });

    it('403/429 只冷却该端点，兄弟继续；之后检测跳过冷却中的端点', async () => {
      let t = 1000;
      const env = makeEnv({
        now: () => t,
        echo: (name) => {
          if (name === 'amazonaws') return fail(429);
          if (name === 'cloudflare') return fail(403);
          if (name === 'akamai') return ok('198.51.100.7');
          return fail(500);
        }
      });
      const r1 = await env.sync.detectPublicIp();
      expect(r1.ok).to.equal(true);
      expect(r1.endpoint).to.equal('akamai');
      const snap = env.sync.getStatus ? await env.sync.getStatus() : null;
      expect(snap.cooldowns.ip.amazonaws).to.equal(t + 1000);
      expect(snap.cooldowns.ip.cloudflare).to.equal(t + 1000);
      expect(snap.cooldowns.ip.akamai).to.equal(undefined);
      env.calls.length = 0;
      const r2 = await env.sync.detectPublicIp();
      expect(r2.endpoint).to.equal('akamai');
      expect(env.calls.map((c) => echoNameOf(c.url))).to.deep.equal(['akamai']);
    });

    it('全部端点限流返回 IP_BLOCKED；全体冷却时返回全列表降级存活', async () => {
      const env = makeEnv({ echo: () => fail(429) });
      const r = await env.sync.detectPublicIp();
      expect(r.ok).to.equal(false);
      expect(r.code).to.equal('IP_BLOCKED');
      expect(r.rateLimited).to.equal(true);
      const all = await env.sync.detectPublicIp();
      expect(all.ok).to.equal(false);
      expect(all.code).to.equal('IP_BLOCKED');
      expect(all.allCooling).to.equal(true);
      expect(all.endpoints).to.deep.equal(['amazonaws', 'cloudflare', 'akamai', 'ipify']);
      expect(env.calls.length).to.equal(4);
    });

    it('超时：端点一直不返回时被 AbortController 中止并换下一个', async () => {
      const env = makeEnv({
        overrides: { requestTimeoutMs: 30 },
        echo: (name) => {
          if (name === 'amazonaws') return new Promise(() => {});
          return ok(echoBody(name, '198.51.100.8'));
        }
      });
      const r = await env.sync.detectPublicIp();
      expect(r.ok).to.equal(true);
      expect(r.endpoint).to.equal('cloudflare');
      expect(r.ip).to.equal('198.51.100.8');
    });
  });

  describe('IP 地理定位（4 服务 Promise.any）', () => {
    it('先失败的被忽略；IP 不一致被拒；经纬度夹取；带 UA 头', async () => {
      const env = makeEnv({
        geoFetch: (name, ip) => {
          if (name === 'geojs') throw new Error('down');
          if (name === 'freeipapi') return ok(geoPayload('freeipapi', '198.51.100.99'));
          if (name === 'ipinfo') return ok(geoPayload('ipinfo', ip, { lat: 95.5, lng: -200.5, timezone: 'Asia/Tokyo', city: 'Tokyo' }));
          return new Promise(() => {});
        }
      });
      const r = await env.sync.geoLocate('198.51.100.7');
      expect(r.ok).to.equal(true);
      expect(r.service).to.equal('ipinfo');
      expect(r.lat).to.equal(90);
      expect(r.lng).to.equal(-180);
      const geoCalls = env.calls.filter((c) => geoNameOf(c.url));
      expect(geoCalls.length).to.be.at.least(3);
      for (const c of geoCalls) {
        expect(c.init.headers['User-Agent']).to.be.a('string').and.not.equal('');
        expect(c.init.headers.Accept).to.equal('application/json');
        expect(c.init.credentials).to.equal('omit');
      }
      const urls = geoCalls.map((c) => c.url).join('\n');
      expect(urls).to.include('get.geojs.io/v1/ip/geo/198.51.100.7.json');
      expect(urls).to.include('freeipapi.com/api/json/198.51.100.7');
      expect(urls).to.include('reallyfreegeoip.org/json/198.51.100.7');
      expect(urls).to.include('ipinfo.io/198.51.100.7/json');
    });

    it('单服务最多重试 GEO_MAX_RETRIES=2 次（共 3 次尝试）；全失败返回 GEOLOCATION_FAILED', async () => {
      const env = makeEnv({
        overrides: { geoMaxRetries: 2, geoRetryBackoffMs: 0 },
        geoFetch: (name) => {
          if (name === 'geojs') return fail(500);
          throw new Error('down');
        }
      });
      const r = await env.sync.geoLocate('198.51.100.7');
      expect(r.ok).to.equal(false);
      expect(r.code).to.equal('GEOLOCATION_FAILED');
      expect(env.geoCounts.geojs).to.equal(3);
      expect(env.geoCounts.freeipapi).to.equal(3);
    });

    it('某 geo 服务 429 只冷却该服务，其余继续返回结果', async () => {
      let t = 5000;
      const env = makeEnv({
        now: () => t,
        geoFetch: (name, ip) => {
          if (name === 'geojs') return fail(429);
          if (name === 'ipinfo') return ok(geoPayload('ipinfo', ip, { city: 'Osaka', region: 'Osaka', country: 'JP' }));
          if (name === 'freeipapi') return new Promise(() => {});
          return new Promise(() => {});
        }
      });
      const r = await env.sync.geoLocate('198.51.100.7');
      expect(r.ok).to.equal(true);
      expect(r.service).to.equal('ipinfo');
      expect(r.city).to.equal('Osaka');
      const st = await env.sync.getStatus();
      expect(st.cooldowns.geo.geojs).to.equal(t + 1000);
      env.calls.length = 0;
      const r2 = await env.sync.geoLocate('198.51.100.7');
      expect(r2.ok).to.equal(true);
      expect(env.calls.some((c) => c.url.includes('get.geojs.io'))).to.equal(false);
    });
  });

  describe('三层缓存 / 单飞 / forceRefresh', () => {
    it('session 命中不回源；session 丢失时 local 命中回填 session；30 天 TTL 过期后回源', async () => {
      const env = makeEnv({ overrides: { geoMaxRetries: 0 } });
      const first = await env.sync.syncVpnLocation(true);
      expect(first.ok).to.equal(true);
      expect(first.ip).to.equal('203.0.113.10');
      expect(first.lat).to.equal(35.68);
      expect(first.timezone).to.equal('Asia/Tokyo');
      expect(first.fromCache).to.equal(undefined);
      expect(env.geoCounts.geojs).to.equal(1);
      expect(env.chrome.__session['ipGeo:203.0.113.10']).to.be.an('object');
      expect(env.chrome.__local.ipGeoCache['203.0.113.10']).to.be.an('object');

      const second = await env.sync.syncVpnLocation(true);
      expect(second.ok).to.equal(true);
      expect(second.fromCache).to.equal('session');
      expect(env.geoCounts.geojs).to.equal(1);

      delete env.chrome.__session['ipGeo:203.0.113.10'];
      const third = await env.sync.syncVpnLocation(true);
      expect(third.ok).to.equal(true);
      expect(third.fromCache).to.equal('local');
      expect(third.refilledSession === undefined || third.refilledSession === true).to.equal(true);
      expect(env.chrome.__session['ipGeo:203.0.113.10']).to.be.an('object');
      expect(env.geoCounts.geojs).to.equal(1);

      env.advance(30 * 24 * 60 * 60 * 1000 + 1);
      delete env.chrome.__session['ipGeo:203.0.113.10'];
      const expired = await env.sync.syncVpnLocation(true);
      expect(expired.ok).to.equal(true);
      expect(env.geoCounts.geojs).to.equal(2);

      const forced = await env.sync.syncVpnLocation(true, { forceRefresh: true });
      expect(forced.ok).to.equal(true);
      expect(forced.fromCache).to.equal(undefined);
      expect(env.geoCounts.geojs).to.equal(3);
    });

    it('单 in-flight：并发调用共享一次检测；forceRefresh 绕过 in-flight 去重', async () => {
      let release;
      const gateP = new Promise((resolve) => { release = resolve; });
      let firstBlocked = false;
      const env = makeEnv({
        echo: async (name) => {
          if (!firstBlocked) { firstBlocked = true; await gateP; }
          return ok(echoBody(name, '198.51.100.7'));
        }
      });
      const p1 = env.sync.syncVpnLocation(true);
      const p2 = env.sync.syncVpnLocation(true);
      expect(p1).to.equal(p2);
      release();
      const r = await p1;
      expect(r.ok).to.equal(true);
      expect(env.echoCounts.amazonaws).to.equal(1);
      firstBlocked = false;
      const forced = await env.sync.syncVpnLocation(true, { forceRefresh: true });
      expect(forced.ok).to.equal(true);
      expect(env.echoCounts.amazonaws).to.equal(2);
    });
  });

  describe('handleSetLocation 写入与广播 / 时区 hint', () => {
    it('IANA hint 校验并换算 tzOffset；写配置带 fromVpnSync:true 并广播；记录 lastSyncedIp', async () => {
      const env = makeEnv();
      const r = await env.sync.handleSetLocation({ lat: 35.68, lng: 139.69, timezoneHint: 'Asia/Tokyo', locationName: 'Tokyo', ip: '203.0.113.10' }, {});
      expect(r.ok).to.equal(true);
      expect(r.applied).to.equal(true);
      expect(r.tzOffset).to.equal(9);
      expect(r.timezone).to.equal('Asia/Tokyo');
      const w = env.options.writes[env.options.writes.length - 1];
      expect(w.fromVpnSync).to.equal(true);
      expect(w.lat).to.equal(35.68);
      expect(w.lng).to.equal(139.69);
      expect(w.tzOffset).to.equal(9);
      expect(w.vpnSyncLocationName).to.equal('Tokyo');
      expect(env.chrome.__session.lastSyncedIp).to.equal('203.0.113.10');
      expect(env.chrome.__broadcasts.length).to.equal(1);
      expect(env.chrome.__broadcasts[0].method).to.equal('vpnSyncUpdated');
      expect(env.chrome.__broadcasts[0].vpnSync.lastSyncedIp).to.equal('203.0.113.10');
      expect(env.chrome.__broadcasts[0].vpnSync.locationName).to.equal('Tokyo');
    });

    it('时区三级 hint：无效 IANA 回退经度粗估 Etc/GMT±N；半时区 IANA 保留小数偏移', () => {
      const env = makeEnv();
      const sync = env.sync;
      expect(sync.resolveTimezoneHint(139.69, 'Asia/Tokyo')).to.include({ timezone: 'Asia/Tokyo', tzOffset: 9 });
      expect(sync.resolveTimezoneHint(139.69, 'Not/AZone').estimated).to.equal(true);
      expect(sync.resolveTimezoneHint(139.69, 'Not/AZone')).to.include({ timezone: 'Etc/GMT-9', tzOffset: 9 });
      expect(sync.resolveTimezoneHint(-74, '')).to.include({ timezone: 'Etc/GMT+5', tzOffset: -5 });
      expect(sync.resolveTimezoneHint(0, '')).to.include({ timezone: 'Etc/GMT', tzOffset: 0 });
      expect(sync.resolveTimezoneHint(179, '')).to.include({ timezone: 'Etc/GMT-12', tzOffset: 12 });
      expect(sync.resolveTimezoneHint(-179, '')).to.include({ timezone: 'Etc/GMT+12', tzOffset: -12 });
      const kolkata = sync.resolveTimezoneHint(88.36, 'Asia/Kolkata');
      expect(kolkata.timezone).to.equal('Asia/Kolkata');
      expect(kolkata.tzOffset).to.equal(5.5);
    });

    it('onlyWhileVpnSync：写入期间用户已关闭同步则放弃写入', async () => {
      const options = makeOptions({ vpnSyncEnabled: false });
      const env = makeEnv({ options });
      const r = await env.sync.handleSetLocation({ lat: 35.68, lng: 139.69, timezoneHint: 'Asia/Tokyo', locationName: 'Tokyo', ip: '203.0.113.10' }, { onlyWhileVpnSync: true });
      expect(r.ok).to.equal(true);
      expect(r.applied).to.equal(false);
      expect(options.state.lat).to.equal(0);
      expect(env.chrome.__session.lastSyncedIp).to.equal(undefined);
      expect(env.chrome.__broadcasts.length).to.equal(0);
    });

    it('resolveConfig 错误码覆盖：四个 VPN 错误码均有 UI 文案映射', () => {
      const js = fs.readFileSync(path.join(ROOT, 'ui/options.js'), 'utf8');
      for (const code of ['IP_DETECTION_FAILED', 'GEOLOCATION_FAILED', 'IP_BLOCKED', 'NETWORK']) {
        expect(js).to.include(code);
      }
      expect(js).to.include('bindVpnSync');
    });
  });

  describe('九步闸门 triggerResyncCheck', () => {
    it('② 未启用：防抖后直接退出，不发任何请求', async () => {
      const env = makeEnv({ geo: { vpnSyncEnabled: false } });
      const tick = env.sync.triggerResyncCheck('proxy');
      expect(tick.scheduled).to.equal(true);
      await sleep(env.sync.durations.debounceMs + 60);
      expect(env.sync._lastGateResult.skipped).to.equal('DISABLED');
      expect(env.calls.length).to.equal(0);
    });

    it('① 防抖：连续触发合并为一次检测', async () => {
      const env = makeEnv({ geo: { vpnSyncEnabled: true }, overrides: { debounceMs: 20, settleMs: 4, minCheckIntervalMs: 0 } });
      env.sync.triggerResyncCheck('tabs');
      env.sync.triggerResyncCheck('proxy');
      env.sync.triggerResyncCheck('idle');
      await sleep(160);
      // 一次闸门内合法地检测 3 次：初测、换点 settle 复测、syncVpnLocation 内再次检测（IP 一致）。
      // 若防抖失效，三次触发会各跑一轮闸门（9 次）；此处断言合并为单轮。
      expect(env.echoCounts.amazonaws).to.equal(3);
      expect(env.sync._lastGateResult).to.be.an('object');
    });

    it('⑥ IP 与 lastSyncedIp 相同则止：不查地理、不写配置', async () => {
      const env = makeEnv({ geo: { vpnSyncEnabled: true } });
      env.chrome.__session.lastSyncedIp = '203.0.113.10';
      const r = await gate(env);
      expect(r.skipped).to.equal('SAME_IP');
      expect(r.ip).to.equal('203.0.113.10');
      expect(Object.keys(env.geoCounts).length).to.equal(0);
      expect(env.options.writes.length).to.equal(0);
    });

    it('⑦ 换点稳定守卫：IP 变化后等待复测，两次一致才应用（中间不一致则继续等）', async () => {
      const seq = ['198.51.100.1', '198.51.100.2', '198.51.100.3', '198.51.100.3', '198.51.100.3'];
      let i = 0;
      const env = makeEnv({
        geo: { vpnSyncEnabled: true, lat: 1, lng: 2, tzOffset: 0 },
        overrides: { maxSettleRounds: 3 },
        echo: () => ok(echoBody('amazonaws', seq[Math.min(i++, seq.length - 1)])),
        geoFetch: (name, ip) => ok(geoPayload(name, ip, { lat: 48.85, lng: 2.35, timezone: 'Europe/Paris', city: 'Paris', region: 'IDF', country: 'FR' }))
      });
      env.chrome.__session.lastSyncedIp = '203.0.113.10';
      const r = await gate(env);
      expect(r.ok).to.equal(true);
      expect(r.applied).to.equal(true);
      expect(r.ip).to.equal('198.51.100.3');
      // 第 1 次检测=1；settle#1 复测=2（不一致）；settle#2 复测=3（不一致）；settle#3 复测=3（一致）；
      // 随后 syncVpnLocation(true) 再检测=3 → 共 5 次 echo 请求。
      expect(env.echoCounts.amazonaws).to.equal(5);
      expect(env.options.state.lat).to.equal(48.85);
      expect(env.options.state.lng).to.equal(2.35);
      expect(env.options.state.vpnSyncEnabled).to.equal(true);
      expect(env.options.state.vpnSyncLocationName).to.equal('Paris, IDF');
      expect(env.options.state.tzOffset).to.equal(1);
      expect(env.chrome.__session.lastSyncedIp).to.equal('198.51.100.3');
      expect(env.chrome.__broadcasts.some((m) => m.method === 'vpnSyncUpdated')).to.equal(true);
    });

    it('⑦ 守卫始终不稳定：达到 maxSettleRounds 后 UNSTABLE，不写入', async () => {
      let n = 0;
      const env = makeEnv({
        geo: { vpnSyncEnabled: true, lat: 1, lng: 2, tzOffset: 0 },
        overrides: { maxSettleRounds: 2 },
        echo: () => ok(echoBody('amazonaws', n++ % 2 === 0 ? '198.51.100.1' : '198.51.100.2'))
      });
      env.chrome.__session.lastSyncedIp = '203.0.113.10';
      const r = await gate(env);
      expect(r.ok).to.equal(false);
      expect(r.skipped).to.equal('UNSTABLE');
      expect(env.options.writes.length).to.equal(0);
      expect(env.chrome.__session.lastSyncedIp).to.equal('203.0.113.10');
    });

    it('⑤⑨ 检测全被 429：IP_BLOCKED 并触发熔断；熔断期内 RATE_LIMITED 不再请求；到期后恢复', async () => {
      const env = makeEnv({ geo: { vpnSyncEnabled: true }, echo: () => fail(429), overrides: { rateLimitBackoffMs: 500, debounceMs: 2 } });
      const r = await gate(env);
      expect(r.ok).to.equal(false);
      expect(r.code).to.equal('IP_BLOCKED');
      expect(env.calls.length).to.equal(4);
      env.addCount = env.calls.length;
      const r2 = await gate(env);
      expect(r2.skipped).to.equal('RATE_LIMITED');
      expect(env.calls.length).to.equal(env.addCount);
      // 端点冷却 1000ms 与熔断 500ms 都已到期（冷却更久，驱动时钟需越过两者）。
      env.advance(1100);
      const r3 = await gate(env);
      expect(r3.code).to.equal('IP_BLOCKED');
      expect(env.calls.length).to.be.greaterThan(env.addCount);
    });

    it('④ 最小检查间隔：首次成功后 30ms 内再次触发被 MIN_INTERVAL 跳过', async () => {
      let ipCorrect = '198.51.100.1';
      const env = makeEnv({
        geo: { vpnSyncEnabled: true, lat: 1, lng: 2, tzOffset: 0 },
        overrides: { minCheckIntervalMs: 60, settleMs: 2, debounceMs: 2 },
        echo: () => ok(echoBody('amazonaws', ipCorrect))
      });
      env.chrome.__session.lastSyncedIp = '203.0.113.10';
      env.sync.advance = null;
      const r = await gate(env);
      expect(r.ok).to.equal(true);
      expect(r.applied).to.equal(true);
      const before = env.calls.length;
      const r2 = await gate(env);
      expect(r2.skipped).to.equal('MIN_INTERVAL');
      expect(env.calls.length).to.equal(before);
    });

    it('⑧ syncVpnLocation 失败不写入并记录错误；⑨ 应用时写配置 + 广播', async () => {
      const env = makeEnv({
        geo: { vpnSyncEnabled: true, lat: 1, lng: 2, tzOffset: 0 },
        echo: () => ok(echoBody('amazonaws', '198.51.100.50')),
        overrides: { geoMaxRetries: 0 },
        geoFetch: (name, ip) => {
          if (name === 'ipinfo') return ok(geoPayload('ipinfo', ip, { lat: 40.7, lng: -74, timezone: 'America/New_York', city: 'New York', region: 'NY', country: 'US' }));
          throw new Error('down');
        }
      });
      env.chrome.__session.lastSyncedIp = '203.0.113.10';
      const r = await gate(env);
      expect(r.ok).to.equal(true);
      expect(r.ip).to.equal('198.51.100.50');
      expect(env.options.state.lat).to.equal(40.7);
      expect(env.options.state.lng).to.equal(-74);
      expect(env.options.state.tzOffset).to.equal(-5);
      expect(env.options.state.vpnSyncEnabled).to.equal(true);
      expect(env.options.writes.length).to.equal(1);
      expect(env.options.writes[0].fromVpnSync).to.equal(true);
      expect(env.options.writes[0].onlyWhileVpnSync).to.equal(true);
      expect(env.chrome.__session.lastSyncedIp).to.equal('198.51.100.50');
    });
  });

  describe('三条路径：启动自动 / 手动 SYNC_VPN / 自动 resync', () => {
    it('启动自动：缓存优先（不查 geo）、绕过闸门、写 onlyWhileVpnSync', async () => {
      const echoOk = { echo: () => ok(echoBody('amazonaws', '198.51.100.20')) };
      // 固定为 12 月（伦敦冬令时 UTC+0）；默认的 1000000ms 是 1970-01-01，当时英国实行全年 BST（UTC+1）。
      const fixedNow = Date.UTC(2026, 11, 23, 12, 0, 0);
      const env = makeEnv(Object.assign({ geo: { vpnSyncEnabled: true, lat: 1, lng: 2, tzOffset: 0 }, now: () => fixedNow }, echoOk));
      env.chrome.__session['ipGeo:198.51.100.20'] = { lat: 51.5, lng: -0.12, timezone: 'Europe/London', city: 'London', region: 'England', country: 'GB', ts: fixedNow };
      const r = await env.sync.startupSync();
      expect(r.ok).to.equal(true);
      expect(r.applied).to.equal(true);
      expect(r.fromCache).to.equal('session');
      expect(Object.keys(env.geoCounts).length).to.equal(0);
      expect(env.options.state.lat).to.equal(51.5);
      expect(env.options.state.lng).to.equal(-0.12);
      expect(env.options.state.tzOffset).to.equal(0);
      expect(env.options.state.vpnSyncLocationName).to.equal('London, England');
      expect(env.chrome.__session.lastSyncedIp).to.equal('198.51.100.20');
      expect(env.options.writes[0].onlyWhileVpnSync).to.equal(true);
      // 启动同步绕过闸门：无需 triggerResyncCheck
      expect(env.options.writes[0].fromVpnSync).to.equal(true);
    });

    it('启动自动：未启用直接跳过且不联网；重复调用幂等', async () => {
      const env = makeEnv({ geo: { vpnSyncEnabled: false } });
      const r = await env.sync.startupSync();
      expect(r.skipped).to.equal('DISABLED');
      expect(env.calls.length).to.equal(0);
      const env2 = makeEnv({ geo: { vpnSyncEnabled: true } });
      const a = await env2.sync.startupSync();
      expect(a.ok).to.equal(true);
      const calls = env2.calls.length;
      const b = await env2.sync.startupSync();
      expect(b.skipped).to.equal('RUNNING');
      expect(env2.calls.length).to.equal(calls);
    });

    it('手动 SYNC_VPN：清冷却、绕过熔断、enableVpnSync 写 true；forceRefresh=false 可吃缓存，true 回源', async () => {
      let t = 1000;
      const options = makeOptions({ vpnSyncEnabled: false, lat: 1, lng: 2, tzOffset: 0 });
      const env = makeEnv({
        options,
        now: () => t,
        geoFetch: (name, ip) => ok(geoPayload(name, ip, { city: 'Berlin', region: 'BE', country: 'DE', timezone: 'Europe/Berlin' }))
      });
      env.chrome.__session['ipGeo:203.0.113.10'] = { lat: 52.52, lng: 13.4, timezone: 'Europe/Berlin', city: 'Berlin', region: 'BE', country: 'DE', ts: 1000000 };
      env.sync._rateLimitUntil = t + 999999;
      env.sync._geoCooldown.mark('geojs', 429);
      env.sync._ipCooldown.mark('amazonaws', 403);
      const r = await env.sync.manualSync({ enableVpnSync: true });
      expect(r.ok).to.equal(true);
      expect(r.applied).to.equal(true);
      expect(r.ip).to.equal('203.0.113.10');
      expect(r.fromCache).to.equal('session');
      expect(Object.keys(env.geoCounts).length).to.equal(0);
      expect(options.state.vpnSyncEnabled).to.equal(true);
      expect(options.state.lat).to.equal(52.52);
      expect(options.state.lng).to.equal(13.4);
      expect(options.state.vpnSyncLocationName).to.equal('Berlin, BE');
      expect(options.state.tzOffset).to.equal(1);
      expect(env.chrome.__session.lastSyncedIp).to.equal('203.0.113.10');
      expect(env.sync._rateLimitUntil).to.equal(0);
      const before = env.geoCounts.geojs || 0;
      const r2 = await env.sync.manualSync({ forceRefresh: true });
      expect(r2.ok).to.equal(true);
      expect(r2.fromCache).to.equal(undefined);
      expect(env.geoCounts.geojs).to.be.greaterThan(before);
      // 手动路径绕过闸门并刷新了 lastSyncedIp（IP 未变仍应用）
      expect(env.echoCounts.amazonaws).to.be.at.least(1);
    });

    it('disableVpnSync：清 local ipGeoCache、session ipGeo:* 与 lastSyncedIp，写回停用并清空位置', async () => {
      const options = makeOptions({ vpnSyncEnabled: true, lat: 35.68, lng: 139.69, tzOffset: 9, vpnSyncLocationName: 'Tokyo' });
      const env = makeEnv({ options });
      env.chrome.__local.ipGeoCache = { '203.0.113.10': { lat: 1, lng: 2, ts: 1000000 } };
      env.chrome.__session['ipGeo:203.0.113.10'] = { lat: 1, lng: 2, ts: 1000000 };
      env.chrome.__session.lastSyncedIp = '203.0.113.10';
      env.chrome.__session.other = 'keep';
      const r = await env.sync.disableVpnSync();
      expect(r.ok).to.equal(true);
      expect(options.state.vpnSyncEnabled).to.equal(false);
      expect(options.state.lat).to.equal(0);
      expect(options.state.lng).to.equal(0);
      expect(options.state.tzOffset).to.equal(0);
      expect(options.state.vpnSyncLocationName).to.equal('');
      expect(env.chrome.__local.ipGeoCache).to.deep.equal({});
      expect(env.chrome.__session.lastSyncedIp).to.equal(undefined);
      expect(env.chrome.__session['ipGeo:203.0.113.10']).to.equal(undefined);
      expect(env.chrome.__session.other).to.equal('keep');
    });

    it('handleManualLocationChange（手动设点回调）：清 IP 地理缓存但不动坐标', async () => {
      const env = makeEnv({ geo: { vpnSyncEnabled: true, lat: 10, lng: 20 } });
      env.chrome.__local.ipGeoCache = { '203.0.113.10': { lat: 1, lng: 2, ts: 1000000 } };
      env.chrome.__session['ipGeo:203.0.113.10'] = { lat: 1, lng: 2, ts: 1000000 };
      env.chrome.__session.lastSyncedIp = '203.0.113.10';
      await env.sync.handleManualLocationChange();
      expect(env.chrome.__local.ipGeoCache).to.deep.equal({});
      expect(env.chrome.__session['ipGeo:203.0.113.10']).to.equal(undefined);
      expect(env.chrome.__session.lastSyncedIp).to.equal(undefined);
      expect(env.options.state.lat).to.equal(10);
    });
  });

  describe('watcher 生命周期与降级', () => {
    it('installWatchers 幂等、顶层监听；proxy 只读（永不 set）；tabs loading 触发闸门', async () => {
      const env = makeEnv({ geo: { vpnSyncEnabled: false } });
      expect(env.sync.installWatchers()).to.equal(true);
      expect(env.sync.installWatchers()).to.equal(true);
      const L = env.chrome.__listeners;
      expect(L.proxy.length).to.equal(1);
      expect(L.tabsUpdated.length).to.equal(1);
      expect(L.startup.length).to.equal(1);
      expect(L.installed.length).to.equal(1);
      L.proxy[0]({ levelOfControl: 'controlled_by_other_extensions' });
      expect(env.sync._debounceTimer).to.not.equal(null);
      L.tabsUpdated[0](1, { status: 'complete' }, {});
      L.tabsUpdated[0](1, { status: 'loading' }, {});
      expect(env.sync._lastProxyChangeAt).to.equal(1000000);
      expect(env.chrome.__proxySetCalls).to.equal(0);
      // 未被触发时不会自行联网
      await sleep(env.sync.durations.debounceMs + 40);
      expect(env.calls.length).to.equal(0);
    });

    it('idle 可选权限：已授权才注册监听并响应 active；未授权降级且不报错', async () => {
      const granted = makeEnv({ geo: { vpnSyncEnabled: false } });
      granted.chrome.__idleGranted = true;
      granted.sync.installWatchers();
      expect(granted.chrome.__permissionChecks.some((p) => p.permissions.includes('idle'))).to.equal(true);
      expect(granted.chrome.__listeners.idle.length).to.equal(1);
      expect(granted.sync._idleAvailable).to.equal(true);
      granted.chrome.__listeners.idle[0]('idle');
      expect(granted.sync._debounceTimer).to.equal(null);
      granted.chrome.__listeners.idle[0]('active');
      expect(granted.sync._debounceTimer).to.not.equal(null);
      const denied = makeEnv({ geo: { vpnSyncEnabled: false } });
      denied.chrome.__idleGranted = false;
      denied.sync.installWatchers();
      expect(denied.chrome.__listeners.idle.length).to.equal(0);
      expect(denied.sync._idleAvailable).to.equal(false);
      const st = await denied.sync.getStatus();
      expect(st.idleAvailable).to.equal(false);
      expect(st.watchersInstalled).to.equal(true);
    });

    it('onStartup/onInstalled 唤醒执行启动同步', async () => {
      const env = makeEnv({ geo: { vpnSyncEnabled: true, lat: 1, lng: 2, tzOffset: 0 }, echo: () => ok(echoBody('amazonaws', '198.51.100.30')) });
      env.chrome.__session['ipGeo:198.51.100.30'] = { lat: 48.85, lng: 2.35, timezone: 'Europe/Paris', city: 'Paris', region: 'IDF', country: 'FR', ts: 1000000 };
      env.sync.installWatchers();
      env.chrome.__listeners.installed[0]();
      await sleep(60);
      expect(env.options.state.lat).to.equal(48.85);
      expect(env.chrome.__session.lastSyncedIp).to.equal('198.51.100.30');
    });
  });

  describe('options.coffee VPN 字段与 UI 静态契约', () => {
    const newOptions = () => {
      const opts = new Options(new Storage(), new Storage(), Log);
      opts._options = {};
      opts._setOptions = (changes) => {
        opts._options = Object.assign({}, opts._options, changes);
        return Promise.resolve(opts._options);
      };
      return opts;
    };

    it('从未保存时保持旧结构；fromVpnSync 写入保留同步开关；手动改坐标关闭同步并回调清缓存', async () => {
      const opts = newOptions();
      const fresh = opts.getGeoSpoofConfig();
      expect(fresh).to.not.have.property('vpnSyncEnabled');
      expect(fresh).to.not.have.property('vpnSyncLocationName');

      // 仅开启开关（不改坐标）不会触发"手动改坐标"分支。
      const on = await opts.setGeoSpoofConfig({ enabled: true, vpnSyncEnabled: true });
      expect(on.vpnSyncEnabled).to.equal(true);

      const applied = await opts.setGeoSpoofConfig({
        enabled: true, lat: 35.68, lng: 139.69, tzOffset: 9, fromVpnSync: true,
        vpnSyncEnabled: true, vpnSyncLocationName: 'Tokyo'
      });
      expect(applied.vpnSyncEnabled).to.equal(true);
      expect(applied.vpnSyncLocationName).to.equal('Tokyo');
      expect(applied.lat).to.equal(35.68);
      expect(applied.tzOffset).to.equal(9);

      let hookCalls = 0;
      opts._vpnSync = { handleManualLocationChange() { hookCalls += 1; } };

      // UI 全量合并保存（坐标未变）不得关闭同步
      const same = await opts.setGeoSpoofConfig({
        enabled: true, lat: 35.68, lng: 139.69, tzOffset: 9, vpnSyncEnabled: true, vpnSyncLocationName: 'Tokyo'
      });
      expect(same.vpnSyncEnabled).to.equal(true);
      expect(hookCalls).to.equal(0);

      // 手动改坐标 → 关闭 VPN 同步、清空位置名称、回调清缓存
      const manual = await opts.setGeoSpoofConfig({ enabled: true, lat: 31.23, lng: 121.47, tzOffset: 8 });
      expect(manual.vpnSyncEnabled).to.equal(false);
      expect(manual.vpnSyncLocationName).to.equal('');
      expect(manual.lat).to.equal(31.23);
      expect(hookCalls).to.equal(1);

      // 未启用同步时 fromVpnSync + onlyWhileVpnSync 放弃写入
      const prev = opts.getGeoSpoofConfig();
      const superseded = await opts.setGeoSpoofConfig({ lat: 10, lng: 20, tzOffset: 1, fromVpnSync: true, onlyWhileVpnSync: true, vpnSyncLocationName: 'X' });
      expect(superseded.lat).to.equal(prev.lat);
      expect(superseded.lng).to.equal(prev.lng);
      expect(superseded.vpnSyncEnabled).to.equal(false);
      expect(hookCalls).to.equal(1);
    });

    it('手动设点（同步开启状态下）关闭同步；旧数据手动改坐标不凭空新增 VPN 字段', async () => {
      const opts = newOptions();
      await opts.setGeoSpoofConfig({ enabled: true, lat: 10, lng: 20, tzOffset: 2 });
      const legacy = opts.getGeoSpoofConfig();
      expect(legacy).to.not.have.property('vpnSyncEnabled');
      expect(legacy).to.not.have.property('vpnSyncLocationName');
    });

    it('manifest：idle 只在 optional_permissions（已批准 P3 权限），未进入 permissions', () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/omega-target-chromium-extension/overlay/manifest-chrome.json'), 'utf8'));
      expect(manifest.optional_permissions).to.include('idle');
      expect(manifest.permissions).to.not.include('idle');
      expect(manifest.permissions).to.not.include('webNavigation');
      expect(manifest.optional_permissions).to.not.include('webNavigation');
      expect(manifest.optional_permissions).to.not.include('debugger');
      expect(manifest.permissions).to.not.include('debugger');
    });

    it('模块无 setInterval；使用事件/闸门；不调用 proxy.settings.set；UI 与 background 接线存在', () => {
      const src = fs.readFileSync(path.join(ROOT, 'src/omega-target-chromium-extension/src/coffee/vpn_sync.coffee'), 'utf8');
      expect(/setInterval\s*\(/.test(src)).to.equal(false);
      expect(/proxy[^\n]*settings[^\n]*\.set\s*\(/.test(src)).to.equal(false);
      expect(src).to.include('onChange');
      expect(src).to.include("credentials: 'omit'");
      expect(src).to.include("cache: 'no-store'");
      const bg = fs.readFileSync(path.join(ROOT, 'src/omega-target-chromium-extension/src/coffee/background.coffee'), 'utf8');
      expect(bg).to.include('zeroVpnSync');
      expect(bg).to.include('installWatchers');
      expect(bg).to.include("'SYNC_VPN'");
      expect(bg).to.include("'DISABLE_VPN_SYNC'");
      const html = fs.readFileSync(path.join(ROOT, 'ui/options.html'), 'utf8');
      for (const id of ['vpn-sync-card', 'geo-vpn-sync-enabled', 'geo-vpn-sync-now', 'geo-vpn-resync', 'geo-vpn-sync-disable', 'geo-vpn-sync-ip', 'geo-vpn-sync-msg']) {
        expect(html).to.include('id="' + id + '"');
      }
      expect(html).to.include('aria-describedby="geo-vpn-sync-help"');
      expect(html).to.include('title="检测当前公网出口 IP 并同步位置"');
      const js = fs.readFileSync(path.join(ROOT, 'ui/options.js'), 'utf8');
      expect(js).to.include('function bindVpnSync()');
      expect(js).to.include("send('SYNC_VPN'");
      expect(js).to.include("send('DISABLE_VPN_SYNC')");
      expect(js).to.include('forceRefresh: true');
      const xb = fs.readFileSync(path.join(ROOT, 'src/omega-target-chromium-extension/overlay/x-background.js'), 'utf8');
      expect(xb.indexOf('./js/vpn_sync.js')).to.be.greaterThan(-1);
      expect(xb.indexOf('./js/vpn_sync.js')).to.be.lessThan(xb.indexOf('./js/background.js'));
    });
  });
});
