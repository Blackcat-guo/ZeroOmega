'use strict';
/* GeoSpoof D1/D3 注入层剩余缺口：
   - 热更新协议：document 事件 geospoof:config / geospoof:apply（detail.cfg 或重读 #geo-config）与 __zoGeoSpoof.applyConfig
   - 热更新后坐标/精度/时区/语言/开关即时生效；停用后 Date/permissions/geolocation 回到原生语义
   - preserveGeolocationPrompt 真实权限态（prompt → granted 热切换）
   - 页内换点节拍（setTimeout 到下一桶边界；绝不使用 setInterval）
   - WebRTC-only 激活（geo 关、locale 关）与热激活；getStats 全类脱敏（引用型 remote-candidate、candidate-pair、remote-*-rtp）
   - Worker 载荷随配置热刷新（同 URL 缓存失效；关闭后透传）
   - DOM 插入同步 patch 新增 iframe（querySelectorAll 与精简 DOM 深度优先两路径）
*/
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PAGE_SRC = fs.readFileSync(path.join(ROOT, 'ui', 'geospoof-page.js'), 'utf8');
const TZ_SRC = fs.readFileSync(path.join(ROOT, 'ui', 'geospoof-tz.js'), 'utf8');
const PREC_SRC = fs.readFileSync(path.join(ROOT, 'ui', 'geospoof-precision.js'), 'utf8');
const P = require('../ui/geospoof-precision.js');

const CONFIG_ID = 'zeroomega-geo-config';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const BASE = {
  enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 20, tzOffset: 9, timezone: 'Asia/Tokyo',
  localeEnabled: false, locale: '', workerEnabled: false, webrtcEnabled: false, antiFingerprint: true
};

const FAKE_PLATFORM = `
  this.__geo = { calls: [], watches: [], cleared: null };
  this.Geolocation = class Geolocation {
    getCurrentPosition(successCallback, errorCallback, options) { __geo.calls.push({ successCallback: successCallback, errorCallback: errorCallback, options: options }); }
    watchPosition(successCallback, errorCallback, options) { __geo.watches.push(1); return 42; }
    clearWatch(id) { __geo.cleared = id; }
  };
  navigator.geolocation = new Geolocation();
  this.GeolocationCoordinates = class GeolocationCoordinates {};
  ['latitude', 'longitude', 'accuracy', 'altitude', 'altitudeAccuracy', 'heading', 'speed'].forEach(function (k) {
    Object.defineProperty(GeolocationCoordinates.prototype, k, {
      get: function () { throw new TypeError('Illegal invocation'); }, enumerable: true, configurable: true
    });
  });
  this.GeolocationPosition = class GeolocationPosition {};
  ['coords', 'timestamp'].forEach(function (k) {
    Object.defineProperty(GeolocationPosition.prototype, k, {
      get: function () { throw new TypeError('Illegal invocation'); }, enumerable: true, configurable: true
    });
  });

  this.__permCalls = [];
  this.PermissionStatus = class PermissionStatus {};
  this.Permissions = class Permissions {
    query(desc) {
      __permCalls.push(desc && desc.name);
      var s = new PermissionStatus();
      s.state = 'prompt';
      s.name = desc && desc.name;
      return Promise.resolve(s);
    }
  };
  navigator.permissions = new Permissions();

  this.__rtc = { stats: null };
  this.RTCPeerConnection = class RTCPeerConnection {
    constructor(configuration, constraints) {
      this._configuration = configuration;
      this._constraints = constraints;
      this._stats = typeof __rtc.stats === 'function' ? __rtc.stats() : new Map();
    }
    getStats() { return Promise.resolve(this._stats); }
  };
  this.webkitRTCPeerConnection = this.RTCPeerConnection;

  this.__blobs = new Map();
  this.__workers = [];
  this.__urlSeq = 0;
  this.Blob = class Blob {
    constructor(parts, options) {
      this.type = (options && options.type) || '';
      this.text = '';
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        this.text += (p && typeof p === 'object' && typeof p.text === 'string') ? p.text : String(p);
      }
    }
  };
  this.URL = class URL {
    constructor(input, base) {
      var s = String(input);
      this.href = s;
    }
    static createObjectURL(blob) {
      var url = 'blob:https://site.example/' + (++__urlSeq);
      __blobs.set(url, blob);
      return url;
    }
    static revokeObjectURL(url) { __blobs.delete(String(url)); }
  };
  this.Worker = class Worker {
    constructor(url, options) { this.url = url; this.options = options; this.kind = 'Worker'; __workers.push(this); }
  };
  this.SharedWorker = class SharedWorker {
    constructor(url, options) { this.url = url; this.options = options; this.kind = 'SharedWorker'; __workers.push(this); }
  };
`;

function makeRealm(extra, opts) {
  opts = opts || {};
  const config = Object.assign({}, BASE, extra || {});
  const el = { id: CONFIG_ID, textContent: JSON.stringify(config) };
  const listeners = {};
  const timers = [];
  let timerSeq = 0;
  const ctx = {
    console,
    setTimeout(fn, ms) {
      const rec = { id: ++timerSeq, fn, ms: Number(ms) || 0, cleared: false, ran: false };
      timers.push(rec);
      return rec.id;
    },
    clearTimeout(id) {
      for (const t of timers) if (t.id === id) t.cleared = true;
    },
    setInterval() { ctx.__intervals.push(1); return 4242; },
    __intervals: [],
    document: {
      getElementById(id) { return id === el.id ? el : null; },
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      removeEventListener() {},
      documentElement: { hasAttribute() { return false; }, setAttribute() {}, appendChild() {} }
    },
    location: { href: 'https://site.example/page.html' },
    navigator: { userAgent: opts.ua || UA, language: 'en-US', languages: ['en-US'] }
  };
  vm.createContext(ctx);
  vm.runInContext('this.window = this; this.self = this; delete this.Temporal; this.__NativeDate = Date;', ctx);
  vm.runInContext('this.__geo = { calls: [], watches: [], cleared: null }; this.__permCalls = [];', ctx);
  vm.runInContext(FAKE_PLATFORM, ctx);
  if (opts.rtcStats) ctx.__rtc.stats = opts.rtcStats;
  vm.runInContext(TZ_SRC, ctx);
  vm.runInContext(PREC_SRC, ctx);
  vm.runInContext(PAGE_SRC, ctx);
  const run = (code) => vm.runInContext(code, ctx);

  function flushGeo() {
    // 只跑 geoDelay（10–50ms）级别的定时器；精度换点节拍（到下一桶边界，可达 1h）保留在队列里。
    let guard = 0;
    for (;;) {
      const t = timers.find((x) => !x.cleared && !x.ran && x.ms <= 100);
      if (!t || guard++ > 50) break;
      t.ran = true;
      t.fn();
    }
  }
  function dispatch(next, mode) {
    el.textContent = JSON.stringify(next === undefined ? {} : next);
    for (const fn of listeners['geospoof:config'] || []) {
      fn(mode === 'detail' ? { detail: { cfg: next } } : { detail: undefined });
    }
  }
  return { ctx, el, run, timers, listeners, flushGeo, dispatch, config };
}

function readPosition(r) {
  r.run('delete window.__pos; navigator.geolocation.getCurrentPosition(function (p) { window.__pos = p; }, function () {});');
  r.flushGeo();
  return r.run('window.__pos ? { lat: window.__pos.coords.latitude, lng: window.__pos.coords.longitude, acc: window.__pos.coords.accuracy } : null');
}

describe('D1 热更新：CustomEvent geospoof:config / __zoGeoSpoof.applyConfig', function () {
  it('挂载 document 监听与 window.__zoGeoSpoof（applyConfig/getConfig）', function () {
    const r = makeRealm();
    expect(r.listeners['geospoof:config']).to.have.lengthOf(1);
    const api = r.run('({ apply: typeof __zoGeoSpoof.applyConfig, get: typeof __zoGeoSpoof.getConfig, cfg: __zoGeoSpoof.getConfig() })');
    expect(api.apply).to.equal('function');
    expect(api.get).to.equal('function');
    expect(api.cfg.timezone).to.equal('Asia/Tokyo');
    expect(api.cfg.enabled).to.equal(true);
  });

  it('事件（无 detail）：重读 #geo-config 文本整体应用 —— 时区/语言/坐标/精度全部切换', function () {
    const r = makeRealm();
    const before = readPosition(r);
    expect(before.lat).to.be.closeTo(35.6762, 0.01);
    expect(before.acc).to.equal(20);
    expect(r.run('new Date(2024,0,15,12).getHours()')).to.equal(12);
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(-540);

    r.dispatch({
      enabled: true, lat: 40.7128, lng: -74.006, accuracy: 55, timezone: 'America/New_York', tzOffset: -5,
      localeEnabled: true, locale: 'en-US', workerEnabled: false, webrtcEnabled: false, antiFingerprint: true
    });
    const after = readPosition(r);
    expect(after.lat).to.be.closeTo(40.7128, 0.01);
    expect(after.lng).to.be.closeTo(-74.006, 0.01);
    expect(after.acc).to.equal(55);
    expect(r.run('new Date(2024,0,15,12).getHours()')).to.equal(12);
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(300);
    expect(r.run('new Date(2024,0,15,12).toString()')).to.contain('GMT-0500 (Eastern Standard Time)');
    expect(r.run('new Date(Date.UTC(2024,6,15,12)).getHours()')).to.equal(8);
    expect(r.run('new Intl.DateTimeFormat().resolvedOptions().timeZone')).to.equal('America/New_York');
    // 已注入的配置节点文本保持为最新 cfg（syncDom 默认开启）
    expect(JSON.parse(r.el.textContent).timezone).to.equal('America/New_York');
  });

  it('事件（detail.cfg）优先于 DOM 文本；也可直接调用 __zoGeoSpoof.applyConfig', function () {
    const r = makeRealm();
    const next = {
      enabled: true, lat: 51.5074, lng: -0.1278, accuracy: 30, timezone: 'Europe/London', tzOffset: 0,
      localeEnabled: false, locale: '', workerEnabled: false, webrtcEnabled: false, antiFingerprint: true
    };
    r.el.textContent = JSON.stringify({}); // 文本先被清空，只靠 detail.cfg
    for (const fn of r.listeners['geospoof:config']) fn({ detail: { cfg: next } });
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(0);
    expect(r.run('new Date(2024,6,15,12).toString()')).to.contain('GMT+0100 (British Summer Time)');
    const got = readPosition(r);
    expect(got.lat).to.be.closeTo(51.5074, 0.01);
    // 直接 API
    const tokyo = Object.assign({}, next, { lat: 35.68, lng: 139.76, accuracy: 12, timezone: 'Asia/Tokyo', tzOffset: 9 });
    r.run('__zoGeoSpoof.applyConfig(' + JSON.stringify(tokyo) + '); true');
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(-540);
    expect(readPosition(r).lat).to.be.closeTo(35.68, 0.01);
    expect(JSON.parse(r.el.textContent).timezone).to.equal('Asia/Tokyo');
  });

  it('停用（{}）后回到原生语义：geolocation 走原生、Date 透传、permissions 回原生 prompt；再启用恢复', async function () {
    const r = makeRealm();
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(-540);
    r.dispatch({});
    // Date 覆盖仍安装但透传原生（宿主时区）
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(new Date(2024, 0, 15, 12).getTimezoneOffset());
    expect(r.run('new Date(2024,0,15,12).getHours()')).to.equal(new Date(2024, 0, 15, 12).getHours());
    // geolocation 交给原生实现：页面不再自造位置对象
    expect(readPosition(r)).to.equal(null);
    expect(r.run('__geo.calls.length')).to.be.at.least(1);
    // permissions 回原生 prompt
    let st = await r.run('navigator.permissions.query({ name: "geolocation" })');
    expect(st.state).to.equal('prompt');
    // 覆盖函数形状仍是掩码后的原生外观
    expect(r.run('Date.toString()')).to.equal('function Date() { [native code] }');
    // 再次热启用
    r.dispatch({ enabled: true, lat: 48.8566, lng: 2.3522, accuracy: 25, timezone: 'Europe/Paris', tzOffset: 1, localeEnabled: false, locale: '', workerEnabled: false, webrtcEnabled: false, antiFingerprint: true });
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(-60);
    expect(r.run('new Date(2024,6,15,12).getTimezoneOffset()')).to.equal(-120);
    expect(readPosition(r).lat).to.be.closeTo(48.8566, 0.01);
    st = await r.run('navigator.permissions.query({ name: "geolocation" })');
    expect(st.state).to.equal('granted');
    expect(st.name).to.equal('geolocation');
  });
});

describe('D1 preserveGeolocationPrompt：真实权限状态与原生位置回调', function () {
  it('preserve=true：permissions.query 透传原生（prompt）、getCurrentPosition 交给原生；热切 false 后 granted + 伪位置', async function () {
    const r = makeRealm({ preserveGeolocationPrompt: true });
    let st = await r.run('navigator.permissions.query({ name: "geolocation" })');
    expect(st.state).to.equal('prompt');
    expect(r.run('__permCalls.length')).to.equal(1);
    // preserve 分支调用原生 getCurrentPosition（真实浏览器弹权限框）并传入包装后的成功回调
    readPosition(r);
    expect(r.run('__geo.calls.length')).to.equal(1);
    expect(r.run('typeof __geo.calls[0].successCallback')).to.equal('function');
    // 伪位置不经由合成回调直接交付（必须等原生权限通过后）

    const next = JSON.parse(r.el.textContent);
    next.preserveGeolocationPrompt = false;
    r.dispatch(next, 'detail');
    st = await r.run('navigator.permissions.query({ name: "geolocation" })');
    expect(st.state).to.equal('granted');
    expect(r.run('__permCalls.length')).to.equal(1); // 不再落到原生 query
    // 关闭 preserve 后不再调用原生 getCurrentPosition，直接交付伪位置
    const nativeBefore = r.run('__geo.calls.length');
    const after = readPosition(r);
    expect(r.run('__geo.calls.length')).to.equal(nativeBefore);
    expect(after).to.be.an('object');
    expect(after.lat).to.be.closeTo(35.6762, 0.01);
    expect(after.lng).to.be.closeTo(139.6503, 0.01);
  });
});

describe('D1 页内换点节拍：setTimeout 到下一桶边界，绝不使用 setInterval', function () {
  it('hour 档：挂一个到下一整点边界的定时器；两次 applyConfig 不累积多个未清除定时器', function () {
    const seed = 12345;
    const extra = {
      lat: 35.6762, lng: 139.6503, accuracySetting: { mode: 'range', min: 100, max: 300 },
      locationPrecision: { mode: 'approximate', radiusMeters: 1000 }, precisionCadence: 'hour',
      precisionSeed: seed, precisionSessionId: 'sess-1'
    };
    const t0 = Date.now();
    const r = makeRealm(extra);
    const t1 = Date.now();
    expect(r.run('__intervals.length')).to.equal(0);
    const pending = () => r.timers.filter((t) => !t.cleared && !t.ran && t.ms > 1000);
    expect(pending()).to.have.lengthOf(1);
    const expectedMin = Math.min(P.nextRolloverAt(seed, 'hour', t0) - t1 + 25, P.nextRolloverAt(seed, 'hour', t1) - t0 + 25);
    expect(pending()[0].ms).to.be.at.least(expectedMin - 5);
    expect(pending()[0].ms).to.be.at.most(3600000 + 25 + 5);

    // 重算的坐标/精度与纯函数模块一致（任取 t0/t1 两个时刻的桶种子之一）
    const pos = readPosition(r);
    const allowed = [t0, t1].map((now) => {
      const ps = P.periodSeedFor(seed, 'hour', now, 'sess-1');
      const loc = P.applyLocationPrecision(35.6762, 139.6503, extra.locationPrecision, ps);
      return { lat: loc.lat, lng: loc.lng };
    });
    // 交付坐标经过 padCoordinate（±5e-8 抖动），与纯模块结果在 1e-6 内一致
    expect(allowed.some((a) => Math.abs(a.lat - pos.lat) < 1e-6 && Math.abs(a.lng - pos.lng) < 1e-6), 'coords follow pure module').to.equal(true);
    expect(pos.acc).to.be.within(100, 300);

    // 热更新（新 seed）：旧节拍被 clearTimeout，只剩新节拍；坐标随新种子变化
    const next = Object.assign(JSON.parse(r.el.textContent), { precisionSeed: seed + 7 });
    r.dispatch(next, 'detail');
    expect(r.run('__intervals.length')).to.equal(0);
    expect(pending()).to.have.lengthOf(1);
    const pos2 = readPosition(r);
    expect(pos2.lat !== pos.lat || pos2.lng !== pos.lng).to.equal(true);
    // 手动触发节拍回调：重算后仍只有一个待运行节拍（重挂），无 setInterval
    const timer = pending()[0];
    timer.ran = true;
    timer.fn();
    expect(pending()).to.have.lengthOf(1);
    expect(r.run('__intervals.length')).to.equal(0);
  });

  it('never/session 档不挂页内节拍；关闭 geo 后节拍清除', function () {
    const seed = 12345;
    const base = { accuracySetting: { mode: 'range', min: 100, max: 300 }, locationPrecision: { mode: 'approximate', radiusMeters: 1000 }, precisionSeed: seed };
    const rNe = makeRealm(Object.assign({}, base, { precisionCadence: 'never' }));
    expect(rNe.timers.filter((t) => !t.cleared && t.ms > 1000)).to.have.lengthOf(0);
    const rSe = makeRealm(Object.assign({}, base, { precisionCadence: 'session', precisionSessionId: 's' }));
    expect(rSe.timers.filter((t) => !t.cleared && t.ms > 1000)).to.have.lengthOf(0);
    const rDay = makeRealm(Object.assign({}, base, { precisionCadence: 'day' }));
    expect(rDay.timers.filter((t) => !t.cleared && t.ms > 1000)).to.have.lengthOf(1);
    rDay.dispatch({});
    expect(rDay.timers.filter((t) => !t.cleared && t.ms > 1000)).to.have.lengthOf(0);
  });
});

describe('D3 WebRTC-only 激活与 getStats 全类脱敏', function () {
  function rtcStats() {
    return new Map([
      ['c1', { id: 'c1', type: 'local-candidate', address: '192.168.1.9', ip: '192.168.1.9', relatedAddress: '192.168.1.1', port: 55555, candidateType: 'host', protocol: 'udp' }],
      ['r1', { id: 'r1', type: 'remote-candidate', address: '203.0.113.5', ip: '203.0.113.5', relatedAddress: '203.0.113.1', port: 6000 }],
      ['r2', { id: 'r2', type: 'remote-candidate', address: '198.51.100.7', ip: '198.51.100.7', port: 6001 }],
      ['p1', { id: 'p1', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'c1', remoteCandidateId: 'r1', localAddress: '10.0.0.2', remoteAddress: '203.0.113.5', address: '10.0.0.2' }],
      ['in1', { id: 'in1', type: 'remote-inbound-rtp', ip: '203.0.113.9', address: '203.0.113.9', port: 7000, packetsLost: 1 }]
    ]);
  }
  const rtcOnly = {
    enabled: false, localeEnabled: false, locale: '', webrtcEnabled: true,
    lat: 0, lng: 0, accuracy: 45, tzOffset: 0, timezone: '', workerEnabled: false, antiFingerprint: true
  };

  it('仅 webrtcEnabled=true 也注入：RTCPeerConnection 被阻断配置包装；geolocation/Date 仍为原生；热开 geo 后即时生效', function () {
    const r = makeRealm(rtcOnly, { rtcStats });
    expect(r.run('window.RTCPeerConnection !== window.webkitRTCPeerConnection || typeof window.RTCPeerConnection === "function"')).to.equal(true);
    const conn = r.run('(function () { var c = new window.RTCPeerConnection({ iceServers: [{ urls: "stun:a" }] }); return { servers: c._configuration.iceServers, policy: c._configuration.iceTransportPolicy }; })()');
    expect(conn.servers).to.deep.equal([]);
    expect(conn.policy).to.equal('relay');
    // geo 未开启：Geolocation 未被包装、Date 仍是原生的（未安装时区层）
    expect(readPosition(r)).to.equal(null);
    expect(r.run('Date === __NativeDate')).to.equal(true);
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(new Date(2024, 0, 15, 12).getTimezoneOffset());
    // 热开 geo（保留 webrtc）：坐标与 IANA 时区立即生效
    r.dispatch(Object.assign({}, rtcOnly, { enabled: true, lat: 35.68, lng: 139.76, accuracy: 30, timezone: 'Asia/Tokyo', tzOffset: 9 }), 'detail');
    expect(readPosition(r).lat).to.be.closeTo(35.68, 0.01);
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(-540);
    expect(r.run('new Date(2024,0,15,12).getHours()')).to.equal(12);
  });

  it('getStats 关闭时直通；开启时 local-candidate / candidate-pair / remote-inbound-rtp / 被引用的 remote-candidate 脱敏，未引用 remote-candidate 保留', async function () {
    const off = makeRealm(Object.assign({}, rtcOnly, { webrtcEnabled: false }), { rtcStats });
    const raw = await vm.runInContext('new window.RTCPeerConnection().getStats()', off.ctx);
    expect(raw.get('c1').address).to.equal('192.168.1.9');
    expect(raw.get('in1').ip).to.equal('203.0.113.9');
    expect(raw.get('r1').address).to.equal('203.0.113.5');

    const r = makeRealm(rtcOnly, { rtcStats });
    const out = await r.run(`(async function () {
      var stats = await new window.RTCPeerConnection().getStats();
      return {
        c1: stats.get('c1'), r1: stats.get('r1'), r2: stats.get('r2'), p1: stats.get('p1'), in1: stats.get('in1'),
        size: stats.size,
        asyncTag: Object.prototype.toString.call(window.RTCPeerConnection.prototype.getStats),
        getStatsStr: window.RTCPeerConnection.prototype.getStats.toString()
      };
    })()`);
    expect(out.size).to.equal(5);
    // local-candidate
    expect(out.c1.address).to.equal(undefined);
    expect(out.c1.ip).to.equal(undefined);
    expect(out.c1.relatedAddress).to.equal(undefined);
    expect(out.c1.port).to.equal(55555);
    expect(out.c1.candidateType).to.equal('host');
    expect(out.c1.protocol).to.equal('udp');
    // candidate-pair：自身内嵌地址字段被剥离，拓扑字段保留
    expect(out.p1.address).to.equal(undefined);
    expect(out.p1.localAddress).to.equal(undefined);
    expect(out.p1.remoteAddress).to.equal(undefined);
    expect(out.p1.localCandidateId).to.equal('c1');
    expect(out.p1.remoteCandidateId).to.equal('r1');
    expect(out.p1.state).to.equal('succeeded');
    expect(out.p1.nominated).to.equal(true);
    // 被 candidate-pair 引用的 remote-candidate：地址字段剥离，端口保留
    expect(out.r1.address).to.equal(undefined);
    expect(out.r1.ip).to.equal(undefined);
    expect(out.r1.relatedAddress).to.equal(undefined);
    expect(out.r1.port).to.equal(6000);
    // 未被引用的 remote-candidate：保持既有行为（不触碰）
    expect(out.r2.address).to.equal('198.51.100.7');
    expect(out.r2.ip).to.equal('198.51.100.7');
    // remote-inbound-rtp：ip/address 剥离，其余统计字段保留
    expect(out.in1.ip).to.equal(undefined);
    expect(out.in1.address).to.equal(undefined);
    expect(out.in1.port).to.equal(7000);
    expect(out.in1.packetsLost).to.equal(1);
    // 方法形状：async 掩码
    expect(out.getStatsStr).to.equal('function getStats() { [native code] }');
  });
});

describe('D1 Worker 载荷热刷新', function () {
  function shimFor(r, src) {
    const dataUrl = 'data:text/javascript,' + encodeURIComponent(src || 'self.postMessage("ok");');
    const w = r.run('new window.Worker(' + JSON.stringify(dataUrl) + ')');
    return { w, dataUrl, blob: w.url && r.ctx.__blobs.get(w.url) };
  }
  it('boot 载荷含 IANA timezone；热更新后同一 URL 重新合成（缓存失效）为新时区；关闭 worker 后透传原生', function () {
    const r = makeRealm({ workerEnabled: true, timezone: 'America/New_York', tzOffset: -5 });
    const first = shimFor(r, 'self.postMessage("a");');
    expect(first.w.url).to.not.equal(first.dataUrl);
    expect(first.blob.text).to.contain('"timezone":"America/New_York"');
    expect(first.blob.text).to.contain('"enabled":true');
    expect(first.blob.text).to.contain('"fractionalOffset":');

    // 同一 data URL 在热更新后再建 Worker：必须使用新载荷（缓存失效）
    const next = JSON.parse(r.el.textContent);
    next.timezone = 'Asia/Tokyo';
    next.tzOffset = 9;
    next.lat = 35.68;
    next.lng = 139.76;
    r.dispatch(next, 'detail');
    const dataUrl = first.dataUrl;
    const second = r.run('new window.Worker(' + JSON.stringify(dataUrl) + ')');
    const blob2 = r.ctx.__blobs.get(second.url);
    expect(blob2).to.be.an('object');
    expect(blob2.text).to.contain('"timezone":"Asia/Tokyo"');
    expect(blob2.text).to.not.contain('"timezone":"America/New_York"');

    // 关闭 worker：不再包装（原样把 data URL 交给原生 Worker）
    const off = JSON.parse(r.el.textContent);
    off.workerEnabled = false;
    r.dispatch(off, 'detail');
    const third = r.run('new window.Worker(' + JSON.stringify(dataUrl) + ')');
    expect(third.url).to.equal(dataUrl);
  });
});

describe('D3 DOM 插入同步 patch 新 iframe', function () {
  function build() {
    const el = { id: CONFIG_ID, textContent: JSON.stringify(BASE) };
    const timers = [];
    let seq = 0;
    const ctx = {
      console,
      setTimeout(fn, ms) { const rec = { id: ++seq, fn, ms: Number(ms) || 0, cleared: false, ran: false }; timers.push(rec); return rec.id; },
      clearTimeout(id) { for (const t of timers) if (t.id === id) t.cleared = true; },
      document: { getElementById(id) { return id === el.id ? el : null; }, addEventListener() {}, documentElement: { hasAttribute() { return false; }, setAttribute() {}, appendChild() {} } },
      location: { href: 'https://site.example/page.html' },
      navigator: { userAgent: UA, language: 'en-US', languages: ['en-US'] }
    };
    vm.createContext(ctx);
    vm.runInContext('this.window = this; this.self = this; delete this.Temporal;', ctx);
    vm.runInContext(`
      this.__frames = [];
      this.__mkFrame = function () {
        var docEl = {
          attrs: {},
          hasAttribute: function (n) { return Object.prototype.hasOwnProperty.call(this.attrs, n); },
          setAttribute: function (n, v) { this.attrs[n] = String(v); },
          appendChild: function () {}
        };
        var evals = [];
        var w = {
          document: { documentElement: docEl, getElementById: function () { return null; }, createElement: function () { return {}; } },
          eval: function (code) { evals.push(code); }
        };
        __frames.push({ w: w, evals: evals, docEl: docEl });
        return w;
      };
      this.Node = class Node {
        constructor(t) { this.nodeType = t; this.childNodes = []; this.parentNode = null; }
        appendChild(c) { this.childNodes.push(c); c.parentNode = this; return c; }
        insertBefore(c, ref) { this.childNodes.splice(0, 0, c); c.parentNode = this; return c; }
        replaceChild(c, old) { this.childNodes[0] = c; c.parentNode = this; return old; }
      };
      this.Element = class Element extends Node {
        constructor(tag) { super(1); this.tagName = String(tag || 'div').toUpperCase(); this.attrs = {}; this._cw = null; }
        hasAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n); }
        setAttribute(n, v) { this.attrs[n] = String(v); }
        getAttribute(n) { return this.attrs[n]; }
        append() { for (var i = 0; i < arguments.length; i++) { this.childNodes.push(arguments[i]); arguments[i].parentNode = this; } }
        prepend() { for (var i = arguments.length - 1; i >= 0; i--) { this.childNodes.unshift(arguments[i]); arguments[i].parentNode = this; } }
        replaceWith() {}
        insertAdjacentElement() { return null; }
        insertAdjacentHTML() {}
        get contentWindow() { return this._cw; }
      };      this.Text = class Text extends Node { constructor(v) { super(3); this.nodeValue = v === undefined ? '' : String(v); } };
      this.MutationObserver = class MutationObserver { constructor(cb) { this.cb = cb; } observe() {} disconnect() {} };
    `, ctx);
    vm.runInContext(TZ_SRC, ctx);
    vm.runInContext(PAGE_SRC, ctx);
    const run = (code) => vm.runInContext(code, ctx);
    return { ctx, run, el };
  }

  it('appendChild 含嵌套 iframe 的子树：同步 patch contentWindow（配置节点 + 注入旗标 + eval 引导）', function () {
    const r = build();
    const out = r.run(`(function () {
      var host = new Element('div');
      var iframe = new Element('iframe');
      iframe._cw = __mkFrame();
      var wrapper = new Element('section');
      wrapper.appendChild(iframe);
      host.appendChild(wrapper);
      return { frames: __frames.length, evals: __frames[0].evals.length };
    })()`);
    expect(out.frames).to.equal(1);
    expect(out.evals).to.equal(1);
    const frame = r.ctx.__frames[0];
    expect(frame.evals[0]).to.contain('geospoofBootstrap');
    expect(frame.docEl.attrs['data-geospoof-geo-injected']).to.equal('1');
  });

  it('MutationObserver 兜底的 addedNodes 子树同样 patch 其中的 iframe；多次插入不重复引导同一 iframe', function () {
    const r = build();
    const out = r.run(`(function () {
      var host = new Element('div');
      var iframe = new Element('iframe');
      iframe._cw = __mkFrame();
      var wrap = new Element('div');
      wrap.appendChild(iframe);
      host.appendChild(wrap);
      // 再插一次同一个 iframe（已有旗标 → patchIframeWindow 直接 return）
      var host2 = new Element('div');
      host2.appendChild(iframe);
      return { evals: __frames[0].evals.length };
    })()`);
    expect(out.evals).to.equal(1);
  });
});