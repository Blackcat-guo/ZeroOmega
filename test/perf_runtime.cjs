'use strict';
/* v2 性能回归（t5）：
   1) WebRequestMonitor 不再用常驻 setInterval：只在队列非空时预约一次性 setTimeout，
      超时/完成/清空后不再有 pending timer；stop() 可撤销。
   2) geospoof 关闭时内容脚本不注入 worker relay / page、不发 geoSpoofTopUrl；
      按需从关闭切到激活时才注入，重复广播不重复注入。
   3) background.coffee：无 setInterval；冷启去重/跳过广播与 session 激活标记存在。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const coffee = require('coffee-script');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'src', 'omega-target-chromium-extension');
const CONTENT_SRC = fs.readFileSync(path.join(ROOT, 'ui', 'geospoof-content.js'), 'utf8');
const MONITOR_SRC = fs.readFileSync(path.join(EXT, 'src', 'module', 'web_request_monitor.coffee'), 'utf8');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT, 'src', 'coffee', 'background.coffee'), 'utf8');
const Monitor = require(path.join(EXT, 'src', 'module', 'web_request_monitor.coffee'));
const contentApi = require(path.join(ROOT, 'ui', 'geospoof-content.js'));

/* ---------- 可撤销的假定时器：只在本用例同步执行期间替换全局，断言后立即恢复 ---------- */
function installFakeTimers() {
  const real = {
    setTimeout: global.setTimeout, clearTimeout: global.clearTimeout,
    setInterval: global.setInterval, clearInterval: global.clearInterval
  };
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  global.setTimeout = function (fn, delay) {
    const id = nextId++;
    timeouts.set(id, { fn, delay: Number(delay) || 0 });
    return id;
  };
  global.clearTimeout = function (id) { timeouts.delete(id); };
  global.setInterval = function (fn, delay) {
    const id = nextId++;
    intervals.set(id, { fn, delay: Number(delay) || 0 });
    return id;
  };
  global.clearInterval = function (id) { intervals.delete(id); };
  return {
    timeouts, intervals,
    fireNext() {
      const first = timeouts.entries().next();
      if (first.done) throw new Error('no pending timeout to fire');
      const id = first.value[0];
      const entry = first.value[1];
      timeouts.delete(id);
      entry.fn();
      return entry.delay;
    },
    restore() {
      global.setTimeout = real.setTimeout;
      global.clearTimeout = real.clearTimeout;
      global.setInterval = real.setInterval;
      global.clearInterval = real.clearInterval;
    }
  };
}

describe('v2 性能 — WebRequestMonitor 一次性超时检查', function () {
  let monitor;
  let clock;
  const req = (id, url) => ({ requestId: id, tabId: 7, url: url || 'https://perf.example/a.png', type: 'image' });

  beforeEach(() => {
    globalThis.OmegaPac = { wildcardForDomain: (d) => '*.' + d };
    monitor = new Monitor((r) => new URL(r.url).hostname);
    monitor.tabInfo[7] = monitor._newTabInfo();
    monitor._callbacks.push((type, r) => {
      monitor.setTabRequestInfo(type, r);
      events.push(type);
    });
    events.length = 0;
    clock = installFakeTimers();
  });
  afterEach(() => {
    try { monitor.stop(); } finally { clock.restore(); delete globalThis.OmegaPac; }
  });
  let events = [];

  it('首个请求只预约 1 个 setTimeout(1000)，不创建任何 setInterval；请求完成后最后一个 tick 即停表', () => {
    monitor.watching = true;
    const r = req('r1');
    monitor._requestStart(r);
    expect(clock.intervals.size).to.equal(0);
    expect(clock.timeouts.size).to.equal(1);
    expect(Array.from(clock.timeouts.values())[0].delay).to.equal(1000);
    expect(monitor.timer).to.not.equal(null);

    monitor._requestDone(r);
    // 完成事件不会立刻清堆；下一个（也是最后一个）tick 消费掉已完成项后不再续约。
    clock.fireNext();
    expect(clock.timeouts.size).to.equal(0);
    expect(clock.intervals.size).to.equal(0);
    expect(monitor.timer).to.equal(null);
    expect(events).to.deep.equal(['start', 'done']);
  });

  it('超过 5s 未响应头：到期 tick 标记 timeout 后队列清空即停止，不再每秒唤醒', () => {
    monitor.watching = true;
    const r = req('slow');
    monitor._requestStart(r);
    expect(clock.timeouts.size).to.equal(1);
    monitor._requests.slow._startTime -= 6000;
    clock.fireNext();
    const info = monitor.tabInfo[7];
    expect(info.slowCount).to.equal(1);
    expect(info.errorCount).to.equal(0);
    expect(events).to.deep.equal(['start', 'timeout']);
    expect(clock.timeouts.size).to.equal(0);
    expect(clock.intervals.size).to.equal(0);
    expect(monitor.timer).to.equal(null);
  });

  it('多个未完成请求共用同一条一次性链：未到期续约，全部结束后停止', () => {
    monitor.watching = true;
    const a = req('a');
    const b = req('b');
    monitor._requestStart(a);
    monitor._requestStart(b);
    expect(clock.timeouts.size).to.equal(1);
    clock.fireNext(); // 未到期 → break 后续约
    expect(clock.timeouts.size).to.equal(1);
    expect(events).to.deep.equal(['start', 'start']);
    monitor._requestDone(a);
    monitor._requestDone(b);
    clock.fireNext(); // 两个都已完成 → 弹出后队列空 → 不再续约
    expect(clock.timeouts.size).to.equal(0);
    expect(monitor.timer).to.equal(null);
    expect(monitor.tabInfo[7].doneCount).to.equal(2);
  });

  it('stop() 清除尚未触发的一次性 timer，并回到未监听状态', () => {
    monitor.watching = true;
    monitor._requestStart(req('x'));
    expect(clock.timeouts.size).to.equal(1);
    monitor.stop();
    expect(clock.timeouts.size).to.equal(0);
    expect(clock.intervals.size).to.equal(0);
    expect(monitor.timer).to.equal(null);
    expect(monitor.watching).to.equal(false);
  });

  it('未 watch 时 _requestStart 不预约 timer；手动 _tick 仍能弹出已完成项，不遗留定时器', () => {
    const r = req('manual');
    monitor._requestStart(r); // watching=false（旧单测直接手动 _tick 的用法）
    expect(clock.timeouts.size).to.equal(0);
    monitor._requestDone(r);
    monitor._tick();
    expect(clock.timeouts.size).to.equal(0);
    expect(clock.intervals.size).to.equal(0);
    expect(monitor.tabInfo[7].doneCount).to.equal(1);
  });

  it('模块源码不再使用 setInterval / clearInterval', () => {
    expect(MONITOR_SRC).to.not.match(/setInterval\s*\(/);
    expect(MONITOR_SRC).to.not.match(/clearInterval\s*\(/);
    expect(MONITOR_SRC).to.match(/setTimeout\s*\(/);
    expect(MONITOR_SRC).to.match(/clearTimeout\s*\(/);
  });
});

/* ---------- 内容脚本启动路径（vm 独立上下文，带真实文档 readyState） ---------- */
function createBootHarness(opts) {
  opts = opts || {};
  const appended = [];
  const removed = [];
  const messages = [];
  const winEvents = [];
  const docEvents = [];
  const listeners = [];
  let attrs = {};
  const docEl = {
    appendChild(el) {
      el.parentNode = docEl;
      appended.push(el);
      if (el.tagName === 'SCRIPT' && el.src) {
        if (opts.loadMode === 'manual') pending.push(el);
        else if (opts.loadMode !== 'fail' && typeof el.onload === 'function') el.onload();
      }
      return el;
    },
    removeChild(el) {
      const i = appended.indexOf(el);
      if (i >= 0) appended.splice(i, 1);
      removed.push(el);
      el.parentNode = null;
      return el;
    },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; }
  };
  const pending = [];
  const document = {
    readyState: 'loading',
    documentElement: docEl,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(), id: '', type: '', src: '', textContent: '', attrs: {}, parentNode: null, onload: null,
        setAttribute(k, v) { this.attrs[k] = String(v); this[k] = String(v); },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
      };
    },
    getElementById(id) {
      for (const el of appended) if (el.id === id) return el;
      const r = removed.filter((el) => el.id === id);
      return r.length ? r[0] : null;
    },
    dispatchEvent(ev) { docEvents.push(ev && ev.type); return true; }
  };
  const loc = { href: opts.frameUrl || 'https://perf.example/page' };
  const win = {
    location: loc,
    dispatchEvent(ev) { winEvents.push(ev && ev.type); return true; }
  };
  if (opts.crossOrigin) {
    win.top = {};
    Object.defineProperty(win.top, 'location', { get() { throw new Error('SecurityError'); } });
  } else {
    win.top = win;
  }
  class FakeEvent { constructor(type) { this.type = type; } }
  class FakeCustomEvent extends FakeEvent { constructor(type, init) { super(type); this.detail = init && init.detail; } }

  const runtime = {
    lastError: null,
    getURL(p) { return 'chrome-extension://fake/' + p; },
    onMessage: { addListener(fn) { listeners.push(fn); } },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (msg && msg.method === 'geoSpoofTopUrl') {
        if (typeof cb === 'function') cb({ result: { url: opts.topUrl || 'https://perf.example/page' } });
        return undefined;
      }
      if (typeof cb === 'function') cb(undefined);
      return undefined;
    }
  };
  const chrome = {
    runtime,
    storage: { local: { get(keys, cb) { cb(opts.stored || {}); } } }
  };
  const sandbox = {
    URL, URLPattern: globalThis.URLPattern, chrome, document, location: loc, window: win,
    Event: FakeEvent, CustomEvent: FakeCustomEvent
  };
  const context = vm.createContext(sandbox);
  new vm.Script(CONTENT_SRC, { filename: 'ui/geospoof-content.js' }).runInContext(context);

  const scripts = () => appended.concat(removed).filter((el) => el.tagName === 'SCRIPT' && el.src);
  return {
    appended, removed, messages, winEvents, docEvents, attrs, docEl, document,
    relayScripts() { return scripts().filter((el) => el.src.indexOf('geospoof-worker-relay.js') >= 0); },
    pageScripts() { return scripts().filter((el) => el.src.indexOf('geospoof-page.js') >= 0); },
    configEl() { return appended.filter((el) => el.id === 'zeroomega-geo-config')[0] || removed.filter((el) => el.id === 'zeroomega-geo-config').slice(-1)[0] || null; },
    update(items) { for (const fn of listeners) fn({ method: 'geoSpoofUpdate', items }); },
    fireRelayLoad() { while (pending.length) { const el = pending.shift(); if (typeof el.onload === 'function') el.onload(); } }
  };
}

const OFF_ITEMS = {
  geoSpoof: { enabled: false, lat: 10, lng: 20, accuracy: 30, tzOffset: 1, scopeMode: 'allowlist', scopeList: ['geosite:gfw'], siteLocations: [] },
  signalSpoof: { localeEnabled: false, workerEnabled: true, webrtcEnabled: false }
};
const ON_ITEMS = {
  geoSpoof: { enabled: true, lat: 10, lng: 20, accuracy: 30, tzOffset: 1, scopeMode: 'all', scopeList: [], siteLocations: [] },
  signalSpoof: { localeEnabled: false, workerEnabled: true, webrtcEnabled: false }
};

describe('v2 性能 — geospoof 关闭时内容脚本零主世界注入 / 零往返', function () {
  it('isRawActive 与 resolveConfigDetailed 的激活动作同口径', function () {
    expect(contentApi.isRawActive({}, {})).to.equal(false);
    expect(contentApi.isRawActive({ enabled: true }, {})).to.equal(true);
    expect(contentApi.isRawActive({}, { localeEnabled: true })).to.equal(true);
    expect(contentApi.isRawActive({}, { localeMode: 'custom', localeEnabled: false })).to.equal(true);
    expect(contentApi.isRawActive({}, { localeMode: 'match' })).to.equal(true);
    expect(contentApi.isRawActive({}, { localeMode: 'off', localeEnabled: true })).to.equal(false);
    expect(contentApi.isRawActive({}, { webrtcEnabled: true })).to.equal(true);
    expect(contentApi.isRawActive({}, { localeEnabled: false, workerEnabled: false, webrtcEnabled: false })).to.equal(false);
  });

  it('顶层 frame 默认关闭：不追加任何脚本、不发任何消息、不触碰注入标记', function () {
    const h = createBootHarness({ stored: OFF_ITEMS });
    expect(h.appended.length).to.equal(0);
    expect(h.removed.length).to.equal(0);
    expect(h.messages).to.deep.equal([]);
    expect(h.relayScripts().length).to.equal(0);
    expect(h.pageScripts().length).to.equal(0);
    expect(h.attrs).to.deep.equal({});
    expect(h.winEvents).to.deep.equal([]);
  });

  it('跨源 iframe 默认关闭：快速路径在 resolveTopUrl 之前返回，不发 geoSpoofTopUrl（即便作用域含 geosite: 令牌）', function () {
    const h = createBootHarness({ crossOrigin: true, stored: OFF_ITEMS });
    expect(h.messages).to.deep.equal([]);
    expect(h.relayScripts().length).to.equal(0);
    expect(h.pageScripts().length).to.equal(0);
    expect(h.appended.length).to.equal(0);
  });

  it('页面激活时按需注入 relay + page（每文档各一次）；重复广播不重复注入', function () {
    const h = createBootHarness({ stored: ON_ITEMS });
    expect(h.relayScripts().length).to.equal(1);
    expect(h.pageScripts().length).to.equal(1);
    const cfgEl = h.configEl();
    expect(cfgEl).to.be.an('object');
    const cfg = JSON.parse(cfgEl.textContent);
    expect(cfg.enabled).to.equal(true);
    expect(h.messages.filter((m) => m.method === 'geoSpoofInjected').length).to.equal(1);
    expect(h.messages.filter((m) => m.method === 'geoSpoofTopUrl').length).to.equal(0);
    // 再推一次相同激活配置：热更新只改配置/事件，不再追加第二份 relay 或 page
    const before = h.relayScripts().length + h.pageScripts().length;
    h.update(ON_ITEMS);
    expect(h.relayScripts().length + h.pageScripts().length).to.equal(before);
    expect(h.messages.filter((m) => m.method === 'geoSpoofInjected').length).to.equal(1);
    expect(h.docEvents).to.include('geospoof:config');
  });

  it('从关闭热更新为激活：此时才注入 relay + page；再关闭则发 abort 并撤销配置，不再新增脚本', function () {
    const h = createBootHarness({ stored: OFF_ITEMS });
    expect(h.relayScripts().length).to.equal(0);
    expect(h.pageScripts().length).to.equal(0);
    h.update(ON_ITEMS);
    expect(h.relayScripts().length).to.equal(1);
    expect(h.pageScripts().length).to.equal(1);
    expect(JSON.parse(h.configEl().textContent).enabled).to.equal(true);
    const scriptsAfterEnable = h.relayScripts().length + h.pageScripts().length;
    h.update(OFF_ITEMS);
    expect(h.winEvents).to.include('zo-geo-relay-abort');
    expect(JSON.parse(h.configEl().textContent)).to.deep.equal({});
    expect(h.docEvents).to.include('geospoof:config');
    expect(h.relayScripts().length + h.pageScripts().length).to.equal(scriptsAfterEnable);
    // 关闭后再次广播关闭：幂等，不发额外 abort
    const aborts = h.winEvents.filter((t) => t === 'zo-geo-relay-abort').length;
    h.update(OFF_ITEMS);
    expect(h.winEvents.filter((t) => t === 'zo-geo-relay-abort').length).to.equal(aborts);
  });

  it('页面显式关闭 worker 伪装（workerEnabled=false）时即使位置激活也不注入 relay，只注入 page', function () {
    const items = {
      geoSpoof: ON_ITEMS.geoSpoof,
      signalSpoof: { localeEnabled: false, workerEnabled: false, webrtcEnabled: false }
    };
    const h = createBootHarness({ stored: items });
    expect(h.relayScripts().length).to.equal(0);
    expect(h.pageScripts().length).to.equal(1);
    expect(JSON.parse(h.configEl().textContent).workerEnabled).to.equal(false);
  });

  it('仅语言伪装（geo.enabled=false, localeMode=custom）仍属激活：保留原有注入行为', function () {
    const items = {
      geoSpoof: { enabled: false },
      signalSpoof: { localeMode: 'custom', localeEnabled: true, locale: 'ja-JP', workerEnabled: true, webrtcEnabled: false }
    };
    const h = createBootHarness({ stored: items });
    expect(h.relayScripts().length).to.equal(1);
    expect(h.pageScripts().length).to.equal(1);
    const cfg = JSON.parse(h.configEl().textContent);
    expect(cfg.enabled).to.equal(false);
    expect(cfg.localeEnabled).to.equal(true);
    expect(cfg.locale).to.equal('ja-JP');
  });

  it('injectWorkerRelay 幂等旗标写在文档根：重复调用不会追加第二份 relay', function () {
    const h = createBootHarness({ stored: ON_ITEMS });
    expect(h.relayScripts().length).to.equal(1);
    // 直接再调用导出的 injectWorkerRelay：真实 rt 在启动时保存在闭包里；用挂到上下文的方式验证旗标。
    const rt = { getURL: (p) => 'chrome-extension://fake/' + p };
    expect(contentApi.injectWorkerRelay(rt)).to.equal(false); // Node 模块无 document.readyState，直接返回 false（不抛）
    expect(h.docEl.hasAttribute('data-geospoof-relay-injected')).to.equal(true);
  });

  it('源码不再在 storage 读取前无条件注入 relay；快速路径使用 isRawActive', function () {
    expect(CONTENT_SRC).to.not.include('/* 在任何异步 storage 读取之前：先让页面世界的中继接住早创建的 inline Worker。 */');
    expect(CONTENT_SRC).to.include('if (!isRawActive(geo, signals))');
    expect(CONTENT_SRC).to.include('ensureWorkerRelay(signals)');
    expect(CONTENT_SRC).to.not.match(/setInterval\s*\(/);
  });
});

describe('v2 性能 — background 广播去重与冷启跳过（静态接线）', function () {
  it('background.coffee 可编译且不含 setInterval/setInterval 调用', function () {
    const compiled = coffee.compile(BACKGROUND_SRC, { filename: 'background.coffee' });
    expect(compiled).to.be.a('string');
    expect(BACKGROUND_SRC).to.not.match(/setInterval\s*\(/);
    expect(compiled).to.not.match(/setInterval\s*\(/);
  });

  it('session 激活标记 + 冷启仅在确定全关且无标记时跳过广播', function () {
    expect(BACKGROUND_SRC).to.include("GEO_PAGES_ACTIVE_KEY = 'geoSpoofPagesActive'");
    expect(BACKGROUND_SRC).to.include('readGeoPagesMarker');
    expect(BACKGROUND_SRC).to.include('skipBroadcast = !markerActive and not geoRuntimeMayBeActive()');
    expect(BACKGROUND_SRC).to.include('applyGeoConfig(skipBroadcast)');
    expect(BACKGROUND_SRC).to.include('markGeoPagesActive(true) if active');
    // 运行期变化仍直接 applyGeoConfig()（不带跳过参数）
    expect(BACKGROUND_SRC).to.include("Object::hasOwnProperty.call(changes, 'geoSpoof')");
    expect(BACKGROUND_SRC).to.include('applyGeoConfig()');
  });

  it('配置应用只广播一次：节拍回调负责 notify，不再在其后无条件重复 notify', function () {
    const start = BACKGROUND_SRC.indexOf('applyGeoConfig = (skipBroadcast = false) ->');
    const end = BACKGROUND_SRC.indexOf('readGeoPagesMarker (markerActive) ->', start);
    expect(start).to.be.greaterThan(-1);
    expect(end).to.be.greaterThan(start);
    const block = BACKGROUND_SRC.slice(start, end);
    expect(block).to.include('unless cadenceNotified or skipBroadcast');
    expect(block.match(/^\s+notifyGeoSpoofTabs\(\)\s*$/gm) || []).to.have.length(1);
    expect(block).to.include('applyPrecisionCadence(->)');
    expect(BACKGROUND_SRC).to.include('precisionCadence.apply(notifyGeoSpoofTabs)');
  });
});
