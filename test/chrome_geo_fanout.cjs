'use strict';
/* T11 [chrome-core-gaps]：GeoSpoof 后台热更新广播 / 一次性精度节拍钟 / WebRTC 隐私策略。
   - test/chrome_geo_fanout.cjs（本文件）：
     1) GeoSpoofFanout.notify：所有 http(s) tab 收到 {method:'geoSpoofUpdate', items:{三键}}；
        受限 URL 被跳过；无接收端（runtime.lastError）只计 failed 并继续后面的 tab，不抛出。
     2) PrecisionCadence：hour 档位只创建一次性 chrome.alarms（when 落在下一整点边界），
        镜像 geospoofPrecision={sessionId,updatedAt}；到点 handleAlarm 推进镜像与下一轮边界，
        并再次广播（页面按新时间桶取新 seed）；关闭时清闹钟且不建闹钟；永不使用 setInterval。
        （WebRtcPrivacyPolicy 的用例见 test/chrome_webrtc_policy.cjs。）
     3) background.coffee / x-background.js / manifests 的接线静态断言。 */
const fs = require('node:fs');
const path = require('node:path');
const { expect } = require('chai');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'src', 'omega-target-chromium-extension');
const api = require('../src/omega-target-chromium-extension/src/coffee/geo_fanout.coffee');
const P = require('../ui/geospoof-precision.js');

const silentLog = () => {
  const entries = { warn: [], error: [] };
  return {
    entries,
    warn(...args) { entries.warn.push(args); },
    error(...args) { entries.error.push(args); },
  };
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeStorage(initial) {
  const local = Object.assign({}, initial || {});
  const session = {};
  const chrome = {
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          if (Array.isArray(keys)) keys.forEach((k) => { if (k in local) out[k] = local[k]; });
          else Object.assign(out, local);
          if (typeof cb === 'function') cb(out);
        },
        set(items, cb) {
          Object.keys(items).forEach((k) => { local[k] = items[k]; });
          if (typeof cb === 'function') cb();
          return Promise.resolve();
        },
      },
      session: {
        get(key, cb) { cb({ [key]: session[key] }); },
        set(items, cb) { Object.keys(items).forEach((k) => { session[k] = items[k]; }); if (typeof cb === 'function') cb(); },
      },
    },
  };
  return { chrome, local, session };
}

function makeTabsStub(options) {
  const opts = options || {};
  const delivered = [];
  const sentRaw = [];
  const chrome = {
    runtime: { lastError: null },
    tabs: {
      query(query, cb) { chrome.__query = query; cb(opts.tabs || []); },
      sendMessage(tabId, message, cb) {
        sentRaw.push([tabId, message]);
        if (opts.noReceiver && opts.noReceiver.indexOf(tabId) >= 0) {
          chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          try { cb(); } finally { chrome.runtime.lastError = null; }
          return;
        }
        delivered.push({ tabId, message });
        if (opts.asyncSend) { setTimeout(cb, 0); return; }
        cb();
      },
    },
  };
  return { chrome, delivered, sentRaw };
}

describe('T11 GeoSpoofFanout — 已打开标签页热更新广播', function () {
  it('所有 http(s) tab 收到 geoSpoofUpdate 三键快照；非 http(s) tab 被跳过', async function () {
    const { chrome: storageChrome, local } = makeStorage({
      geoSpoof: { enabled: true, precisionSeed: 42, lat: 35.6 },
      signalSpoof: { localeMode: 'match', locale: 'ja-JP' },
      geospoofPrecision: { sessionId: '7', updatedAt: 123 },
    });
    const tabs = makeTabsStub({
      tabs: [
        { id: 11, url: 'https://a.example/' },
        { id: 12, url: 'http://b.example/path' },
        { id: 13, url: 'chrome://extensions/' },
        { id: 14, url: 'edge://settings' },
        { id: 15, url: 'https://c.example/new' },
        { id: 16, url: 'about:blank' },
      ],
    });
    const chrome = Object.assign({}, storageChrome, tabs.chrome);
    const log = silentLog();
    const fanout = api.createFanout(chrome, log);
    const stats = await fanout.notify();

    expect(tabs.chrome.__query).to.deep.equal({ url: ['http://*/*', 'https://*/*'] });
    expect(stats).to.deep.equal({ sent: 3, failed: 0, skipped: 3 });
    expect(tabs.delivered.map((d) => d.tabId)).to.deep.equal([11, 12, 15]);
    for (const d of tabs.delivered) {
      expect(d.message).to.deep.equal({
        method: 'geoSpoofUpdate',
        items: {
          geoSpoof: local.geoSpoof,
          signalSpoof: local.signalSpoof,
          geospoofPrecision: local.geospoofPrecision,
        },
      });
    }
  });

  it('一个 tab 无接收端（lastError）不抛出并继续派发给后面的 tab', async function () {
    const { chrome: storageChrome } = makeStorage({
      geoSpoof: { enabled: true }, signalSpoof: { webrtcEnabled: true }, geospoofPrecision: { sessionId: '1' },
    });
    const tabs = makeTabsStub({
      tabs: [{ id: 21, url: 'https://first.example/' }, { id: 22, url: 'https://closed.example/' }, { id: 23, url: 'https://third.example/' }],
      noReceiver: [22],
    });
    const chrome = Object.assign({}, storageChrome, tabs.chrome);
    const log = silentLog();
    const stats = await api.createFanout(chrome, log).notify();
    expect(stats).to.deep.equal({ sent: 3, failed: 1, skipped: 0 });
    expect(tabs.sentRaw.map((x) => x[0])).to.deep.equal([21, 22, 23]);
    expect(tabs.delivered.map((d) => d.tabId)).to.deep.equal([21, 23]);
    expect(chrome.runtime.lastError).to.equal(null); // 已在回调内消费
    expect(log.entries.warn).to.have.length(1);
  });

  it('异步 sendMessage 回调：全部 settle 后才 resolve；Promise 风格 sendMessage 也计数', async function () {
    const { chrome: storageChrome } = makeStorage({ geoSpoof: { enabled: true } });
    const tabs = makeTabsStub({ tabs: [{ id: 31, url: 'https://a.example/' }, { id: 32, url: 'https://b.example/' }], asyncSend: true });
    const chrome = Object.assign({}, storageChrome, tabs.chrome);
    const stats = await api.createFanout(chrome, silentLog()).notify();
    expect(stats).to.deep.equal({ sent: 2, failed: 0, skipped: 0 });

    // Promise 风格：sendMessage 返回 rejected Promise（无接收端）
    const storage2 = makeStorage({ geoSpoof: {} });
    const calls = [];
    const chrome2 = Object.assign({}, storage2.chrome, {
      tabs: {
        query(q, cb) { cb([{ id: 41, url: 'https://a.example/' }, { id: 42, url: 'https://b.example/' }]); },
        sendMessage(id, msg) { calls.push(id); return id === 41 ? Promise.reject(new Error('no receiver')) : Promise.resolve(); },
      },
    });
    const stats2 = await api.createFanout(chrome2, silentLog()).notify();
    expect(calls).to.deep.equal([41, 42]);
    expect(stats2).to.deep.equal({ sent: 2, failed: 1, skipped: 0 });
  });

  it('缺 storage/tabs API 时降级：notify 正常 resolve，不抛出', async function () {
    const stats = await api.createFanout({}, silentLog()).notify();
    expect(stats).to.deep.equal({ sent: 0, failed: 0, skipped: 0 });
    const stats2 = await api.createFanout({ storage: { local: { get: (k, cb) => cb({}) } }, tabs: {} }, silentLog()).notify();
    expect(stats2).to.deep.equal({ sent: 0, failed: 0, skipped: 0 });
  });
});

describe('T11 PrecisionCadence — 一次性 chrome.alarms 节拍 + 到点广播', function () {
  function makeCadence(initialCfg, nowRef, alerts, alarms, tabs) {
    const getConfig = () => nowRef.cfg;
    const { chrome: storageChrome, local, session } = makeStorage({ signalSpoof: { locale: 'de-DE' } });
    const fullChrome = Object.assign({}, storageChrome, tabs.chrome, { alarms });
    const cadence = api.createPrecisionCadence(fullChrome, getConfig, silentLog(), P, () => nowRef.now);
    const fanout = api.createFanout(fullChrome, silentLog());
    return { cadence, fanout, local, session, chrome: fullChrome, getConfig };
  }

  it('hour 档位：创建下一整点边界的一次性闹钟、镜像 session、并广播带新 updatedAt 的三键', async function () {
    const nowRef = { now: Date.UTC(2026, 11, 24, 10, 15, 0), cfg: { enabled: true, locationPrecision: { mode: 'approximate' }, precisionCadence: 'hour', precisionSeed: 123 } };
    const alerts = [];
    const alarmCalls = { created: [], cleared: [] };
    const alarms = {
      clear(name) { alarmCalls.cleared.push(name); },
      create(name, info) { alarmCalls.created.push({ name, info }); },
    };
    const tabs = makeTabsStub({ tabs: [{ id: 51, url: 'https://a.example/' }, { id: 52, url: 'https://b.example/' }] });
    const ctx = makeCadence(null, nowRef, alerts, alarms, tabs);
    // 真实后台里 geoSpoof 配置由 options 持久化在 storage.local（fanout 直接读取该快照）。
    ctx.local.geoSpoof = nowRef.cfg;
    ctx.session[P.SESSION_CACHE_KEY] = 987654;

    ctx.cadence.apply(() => { ctx.fanout.notify(); });
    await tick();

    expect(alarmCalls.cleared).to.deep.equal(['precision-rollover']);
    expect(alarmCalls.created).to.have.length(1);
    expect(alarmCalls.created[0].name).to.equal('precision-rollover');
    const expectedNext = P.nextRolloverAt(123, 'hour', nowRef.now);
    expect(alarmCalls.created[0].info).to.deep.equal({ when: Math.max(expectedNext, nowRef.now + 1000) });
    expect(alarmCalls.created[0].info.when).to.be.greaterThan(nowRef.now);

    // session 镜像：会话内稳定种子 + 写入时间
    expect(ctx.local.geospoofPrecision).to.deep.equal({ sessionId: '987654', updatedAt: nowRef.now });
    // 镜像写完后的回调触发广播（配置即刻广播 + 镜像后广播至少各一次，均为合法幂等更新）
    expect(tabs.delivered.length).to.be.at.least(2);
    const last = tabs.delivered[tabs.delivered.length - 1];
    expect(last.message.method).to.equal('geoSpoofUpdate');
    expect(last.message.items.geoSpoof).to.deep.equal(nowRef.cfg);
    expect(last.message.items.signalSpoof).to.deep.equal({ locale: 'de-DE' });
    expect(last.message.items.geospoofPrecision).to.deep.equal({ sessionId: '987654', updatedAt: nowRef.now });

    // 到点：handleAlarm 推进到下一整点边界并再次广播（新 updatedAt → 页面按新时间桶取新 seed）
    const firstWhen = alarmCalls.created[0].info.when;
    const before = tabs.delivered.length;
    nowRef.now = firstWhen + 1000;
    const handled = ctx.cadence.handleAlarm({ name: 'precision-rollover' }, () => { ctx.fanout.notify(); });
    await tick();
    expect(handled).to.equal(true);
    expect(alarmCalls.created).to.have.length(2);
    const secondWhen = alarmCalls.created[1].info.when;
    expect(secondWhen).to.equal(Math.max(P.nextRolloverAt(123, 'hour', nowRef.now), nowRef.now + 1000));
    expect(secondWhen).to.be.greaterThan(firstWhen);
    expect(ctx.local.geospoofPrecision.updatedAt).to.equal(nowRef.now);
    expect(ctx.local.geospoofPrecision.sessionId).to.equal('987654');
    expect(tabs.delivered.length).to.be.greaterThan(before);
    expect(tabs.delivered[tabs.delivered.length - 1].message.items.geospoofPrecision.updatedAt).to.equal(nowRef.now);
    expect(P.periodSeedFor(nowRef.cfg.precisionSeed, 'hour', firstWhen + 1000, ctx.local.geospoofPrecision.sessionId))
      .to.not.equal(P.periodSeedFor(nowRef.cfg.precisionSeed, 'hour', firstWhen - 1000, ctx.local.geospoofPrecision.sessionId));

    // 无关闹钟不处理
    expect(ctx.cadence.handleAlarm({ name: 'omega.updateProfile' }, () => {})).to.equal(false);
  });

  it('关闭/从未/整日不足条件：清掉旧闹钟且不再创建；停用时仍回调广播让页面失活', async function () {
    const nowRef = { now: Date.UTC(2026, 11, 24, 10, 15, 0), cfg: { enabled: false, locationPrecision: { mode: 'approximate' }, precisionCadence: 'hour', precisionSeed: 1 } };
    const created = [];
    let cleared = 0;
    const alarms = { clear() { cleared += 1; }, create(n, i) { created.push([n, i]); } };
    const tabs = makeTabsStub({ tabs: [{ id: 61, url: 'https://a.example/' }] });
    const ctx = makeCadence(null, nowRef, [], alarms, tabs);
    const mirrors = [];
    ctx.local.geospoofPrecision = { sessionId: 'old', updatedAt: 1 };
    ctx.cadence.apply(() => mirrors.push(true));
    expect(cleared).to.equal(1);
    expect(created).to.have.length(0);
    expect(mirrors).to.deep.equal([true]);
    expect(ctx.local.geospoofPrecision).to.deep.equal({ sessionId: 'old', updatedAt: 1 });

    // enabled 但 never 档位 / exact 精度：不建闹钟但仍镜像（session 稳定）
    for (const cfg of [
      { enabled: true, locationPrecision: { mode: 'approximate' }, precisionCadence: 'never', precisionSeed: 1 },
      { enabled: true, locationPrecision: { mode: 'exact' }, precisionCadence: 'hour', precisionSeed: 1 },
    ]) {
      nowRef.cfg = cfg;
      ctx.session[P.SESSION_CACHE_KEY] = 4455;
      ctx.cadence.apply(() => mirrors.push(true));
      expect(created).to.have.length(0);
      expect(ctx.local.geospoofPrecision.sessionId).to.equal('4455');
      expect(ctx.local.geospoofPrecision.updatedAt).to.equal(nowRef.now);
    }

    // day 档位会创建一次性闹钟
    nowRef.cfg = { enabled: true, locationPrecision: { mode: 'approximate' }, precisionCadence: 'day', precisionSeed: 1 };
    ctx.cadence.apply(() => mirrors.push(true));
    expect(created).to.have.length(1);
    expect(created[0][0]).to.equal('precision-rollover');
  });

  it('无 storage.session 时随机生成正整数 sessionId 并镜像；无 alarms API 时不抛出', async function () {
    const created = [];
    const chrome = {
      storage: { local: { set(items, cb) { this.last = items; cb && cb(); } } },
      alarms: { clear() {}, create(n, i) { created.push(n); } },
    };
    const cfg = { enabled: true, locationPrecision: { mode: 'approximate' }, precisionCadence: 'hour', precisionSeed: 7 };
    const cadence = api.createPrecisionCadence(chrome, () => cfg, silentLog(), P, () => 1700000000000);
    let mirrored = 0;
    cadence.apply(() => { mirrored += 1; });
    expect(mirrored).to.equal(1);
    expect(chrome.storage.local.last.geospoofPrecision.updatedAt).to.equal(1700000000000);
    expect(Number(chrome.storage.local.last.geospoofPrecision.sessionId)).to.be.greaterThan(0);
    expect(created).to.deep.equal(['precision-rollover']);

    const cadence2 = api.createPrecisionCadence({}, () => cfg, silentLog(), P, () => 1700000000000);
    expect(() => cadence2.apply()).to.not.throw();
  });

  it('背景不新增常驻定时器：background.coffee 与 geo_fanout.coffee 均不含 setInterval', function () {
    for (const rel of ['src/coffee/background.coffee', 'src/coffee/geo_fanout.coffee']) {
      const src = fs.readFileSync(path.join(EXT, rel), 'utf8');
      expect(src, rel).to.not.match(/setInterval\s*\(/);
    }
  });
});

describe('T11 Accept-Language 按 tab 的 DNR session 规则构造', function () {
  it('match 且 value 非空 → modifyHeaders set accept-language，条件 tabIds 仅该 tab，id=10000+tabId', function () {
    const rule = api.buildAcceptLanguageSessionRule(123, { mode: 'match', locale: 'ja-JP', value: ' ja-JP,ja;q=0.9 ' });
    expect(rule).to.deep.equal({
      id: 10123,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ header: 'accept-language', operation: 'set', value: 'ja-JP,ja;q=0.9' }],
      },
      condition: {
        tabIds: [123],
        resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest', 'script', 'stylesheet', 'image', 'font', 'media', 'other'],
      },
    });
    // 与 custom 全局动态规则 9001 不冲突；不同 tab 不同 id；大 tabId 仍落在 10000..49999
    expect(rule.id).to.not.equal(9001);
    expect(api.buildAcceptLanguageSessionRule(124, { mode: 'match', value: 'fr-FR' }).id).to.equal(10124);
    expect(api.buildAcceptLanguageSessionRule(987654, { mode: 'match', value: 'de-DE' }).id).to.be.within(10000, 49999);
    expect(api.buildAcceptLanguageSessionRule(1, { mode: 'match', value: 'x' }).condition.tabIds).to.deep.equal([1]);
  });

  it('mode off / 空 value / 缺失 / 含换行 → 返回 null（调用方清除该 tab 规则）', function () {
    expect(api.buildAcceptLanguageSessionRule(5, { mode: 'off', locale: '', value: '' })).to.equal(null);
    expect(api.buildAcceptLanguageSessionRule(5, { mode: 'match', locale: 'ja-JP', value: '' })).to.equal(null);
    expect(api.buildAcceptLanguageSessionRule(5, { mode: 'match', value: '   ' })).to.equal(null);
    expect(api.buildAcceptLanguageSessionRule(5, { mode: 'match', value: 'ja-JP\r\nX-Evil: 1' })).to.equal(null);
    expect(api.buildAcceptLanguageSessionRule(5, { mode: 'custom', value: 'ja-JP' })).to.equal(null);
    expect(api.buildAcceptLanguageSessionRule(5, null)).to.equal(null);
    expect(api.normalizeAcceptLanguageDecision({ mode: 'off', value: '' })).to.deep.equal({ enabled: false, value: '' });
  });
});

describe('T11 后台/清单接线（静态断言）', function () {
  const backgroundSrc = fs.readFileSync(path.join(EXT, 'src', 'coffee', 'background.coffee'), 'utf8');
  const xBackgroundSrc = fs.readFileSync(path.join(EXT, 'overlay', 'x-background.js'), 'utf8');
  const chromeManifest = JSON.parse(fs.readFileSync(path.join(EXT, 'overlay', 'manifest-chrome.json'), 'utf8'));
  const firefoxManifest = JSON.parse(fs.readFileSync(path.join(EXT, 'overlay', 'manifest-firefox.json'), 'utf8'));

  it('x-background.js 在 background.js 之前加载 js/geo_fanout.js', function () {
    const fanoutIdx = xBackgroundSrc.indexOf('./js/geo_fanout.js');
    const bgIdx = xBackgroundSrc.indexOf('./js/background.js');
    expect(fanoutIdx).to.be.greaterThan(-1);
    expect(bgIdx).to.be.greaterThan(fanoutIdx);
  });

  it('background 创建 fanout / precisionCadence / webrtcPolicy，并在配置/语言/闹钟路径广播', function () {
    expect(backgroundSrc).to.include('globalThis.zeroGeoFanout?.createFanout?');
    expect(backgroundSrc).to.include('globalThis.zeroGeoFanout?.createPrecisionCadence?');
    expect(backgroundSrc).to.include('globalThis.zeroGeoFanout?.createWebRtcPrivacy?');
    expect(backgroundSrc).to.include('notifyGeoSpoofTabs()');
    // 配置变化
    expect(backgroundSrc).to.include("Object::hasOwnProperty.call(changes, 'geoSpoof')");
    expect(backgroundSrc).to.include('applyGeoConfig()');
    // 语言/WebRTC 变化也广播
    expect(backgroundSrc).to.include("applyAcceptLanguage(changes['signalSpoof'])");
    expect(backgroundSrc).to.include('precisionCadence.apply(notifyGeoSpoofTabs)');
    // 一次性闹钟到点：推进镜像/下一轮并广播
    expect(backgroundSrc).to.include("alarm.name is 'precision-rollover'");
    expect(backgroundSrc).to.include('precisionCadence?.handleAlarm?(alarm, notifyGeoSpoofTabs)');
    // WebRTC 隐私策略随 Geo 配置下发
    expect(backgroundSrc).to.include('webrtcPolicy.apply(cfg)');
  });

  it('Accept-Language：geoSpoofInjected 回执按 tab 写/清 session 规则；update:true 不算新注入；关 tab 清理', function () {
    expect(backgroundSrc).to.include("request.method == 'geoSpoofInjected'");
    expect(backgroundSrc).to.include('isUpdate = request.update is true');
    expect(backgroundSrc).to.include('unless isUpdate');
    expect(backgroundSrc).to.include('setAcceptLanguageForTab(tabId, request.acceptLanguage)');
    expect(backgroundSrc).to.include('buildAcceptLanguageSessionRule(tabId, decision)');
    expect(backgroundSrc).to.include('updateSessionRules');
    const fanoutSrc = fs.readFileSync(path.join(EXT, 'src', 'coffee', 'geo_fanout.coffee'), 'utf8');
    expect(fanoutSrc).to.include('tabIds: [Number(tabId)]');
    expect(fanoutSrc).to.include('ACCEPT_LANGUAGE_SESSION_RULE_BASE = 10000');
    expect(backgroundSrc).to.include('clearAcceptLanguageForTab(tabId)');
    expect(backgroundSrc).to.include("clearAllAcceptLanguageTabs() if mode isnt 'match'");
    // 全局 custom 动态规则 9001 保持不动
    expect(backgroundSrc).to.include('acceptLanguageRuleId = 9001');
    expect(backgroundSrc).to.include('updateDynamicRules');
    // 无常驻 setInterval
    expect(backgroundSrc).to.not.match(/setInterval\s*\(/);
  });

  it('两个 manifest：内容脚本按 locale-map → tokens → content 顺序；Chrome 仅新增 privacy 权限', function () {
    for (const m of [chromeManifest, firefoxManifest]) {
      expect(m.content_scripts[0].js).to.deep.equal(['geospoof-locale-map.js', 'geospoof-tokens.js', 'geospoof-content.js']);
    }
    expect(chromeManifest.permissions).to.include('privacy');
    const optional = chromeManifest.optional_permissions || [];
    expect(chromeManifest.permissions.filter((p) => ![
      'proxy', 'tabs', 'alarms', 'storage', 'unlimitedStorage', 'webRequest',
      'contextMenus', 'webRequestAuthProvider', 'declarativeNetRequest', 'debugger', 'privacy',
    ].includes(p))).to.deep.equal([]);
    expect(optional).to.not.include('privacy');
  });
});
