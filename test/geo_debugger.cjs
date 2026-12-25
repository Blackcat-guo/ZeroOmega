'use strict';
/* P2-GEO-01：引擎级时区（Chrome debugger / CDP）
   - geospoof controller 单元测试（mock chrome.debugger / tabs / webNavigation，不启动 Chrome）
   - geospoof-content 的 engineTimezone 标记
   - geospoof-page 2.4.5 engineReportsZone 自检：引擎报告目标时区时保持原生，不一致时回退注入
   - geospoof 配置字段持久化（debuggerModeEnabled / debuggerBannerHelpDismissed）
*/
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
require('coffee-script/register');

const ROOT = path.join(__dirname, '..');
const { GeoSpoofDebugger } = require(path.join(ROOT, 'src/omega-target-chromium-extension/src/coffee/geo_debugger.coffee'));
const content = require(path.join(ROOT, 'ui/geospoof-content.js'));
const PAGE_SRC = fs.readFileSync(path.join(ROOT, 'ui/geospoof-page.js'), 'utf8');
const Options = require(path.join(ROOT, 'src/omega-target/src/options'));
const Storage = require(path.join(ROOT, 'src/omega-target/src/storage'));
const Log = require(path.join(ROOT, 'src/omega-target/src/log'));

const flush = async (n = 20) => {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
};

function emitter() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    fire(...args) { listeners.slice().forEach((fn) => fn(...args)); },
    count() { return listeners.length; },
  };
}

function makeChrome(options = {}) {
  const calls = [];
  const tabs = options.tabs || [];
  const runtime = { lastError: null };
  const chrome = {
    runtime,
    tabs: {
      onRemoved: emitter(),
      onUpdated: emitter(),
      query(query, cb) {
        calls.push({ api: 'tabs.query', query });
        cb(tabs.map((t) => Object.assign({}, t)));
      },
    },
    debugger: {
      onDetach: emitter(),
      onEvent: emitter(),
      attach(target, version, cb) {
        calls.push({ api: 'attach', target, version });
        if (options.attachError && target.tabId === options.attachError.tabId) {
          runtime.lastError = { message: options.attachError.message || 'Another debugger is attached' };
          cb();
          runtime.lastError = null;
          return;
        }
        cb();
      },
      detach(target, cb) {
        calls.push({ api: 'detach', target });
        cb();
      },
      sendCommand(target, method, params, cb) {
        calls.push({ api: 'sendCommand', target, method, params });
        if (options.sendError && options.sendError.method === method) {
          runtime.lastError = { message: options.sendError.message || 'send failed' };
          cb();
          runtime.lastError = null;
          return;
        }
        cb();
      },
    },
  };
  if (options.webNavigation !== false) {
    chrome.webNavigation = {
      onBeforeNavigate: emitter(),
      onCommitted: emitter(),
      onErrorOccurred: emitter(),
    };
  }
  return { chrome, calls, runtime, connected() { return options; } };
}

function newController(mock) {
  return new GeoSpoofDebugger(mock.chrome, {}, { debug() {}, warn() {}, error() {}, log() {} });
}

const commands = (calls) => calls.filter((c) => c.api === 'sendCommand');
const attachedCalls = (calls) => calls.filter((c) => c.api === 'attach');
const detachedCalls = (calls) => calls.filter((c) => c.api === 'detach');

describe('P2-GEO-01 geospoof debugger controller', function () {
  it('默认关闭：无 debugger 调用；只开位置伪装或只开 debuggerModeEnabled 都不接管', async function () {
    const mock = makeChrome({ tabs: [{ id: 1, url: 'https://example.com/' }] });
    const dbg = newController(mock);
    dbg.applyConfig({ enabled: false, debuggerModeEnabled: false });
    await flush();
    expect(mock.calls.length).to.equal(0);
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: false, tzOffset: 9 });
    await flush();
    expect(attachedCalls(mock.calls)).to.have.length(0);
    expect(dbg.getStatus()).to.deep.equal({ enabled: false, attachedTabIds: [] });
    dbg.applyConfig({ enabled: false, debuggerModeEnabled: true, tzOffset: 9 });
    await flush();
    expect(attachedCalls(mock.calls)).to.have.length(0);
  });

  it('开启：仅对 http/https 且非受限域名的标签 attach(1.3)，发送 Emulation.setTimezoneOverride 与 Target.setAutoAttach', async function () {
    const mock = makeChrome({
      tabs: [
        { id: 1, url: 'https://example.com/a' },
        { id: 2, url: 'chrome://extensions/' },
        { id: 3, url: 'https://addons.mozilla.org/zh-CN/firefox/' },
        { id: 4, url: 'https://store.example.org/' },
      ],
    });
    const dbg = newController(mock);
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: true, tzOffset: 9, scopeMode: 'all', scopeList: [], siteLocations: [] });
    await flush();
    expect(attachedCalls(mock.calls).map((c) => c.target)).to.deep.equal([{ tabId: 1 }, { tabId: 4 }]);
    expect(attachedCalls(mock.calls).every((c) => c.version === '1.3')).to.equal(true);
    const tz = commands(mock.calls).filter((c) => c.method === 'Emulation.setTimezoneOverride');
    expect(tz.map((c) => c.target)).to.deep.equal([{ tabId: 1 }, { tabId: 4 }]);
    for (const c of tz) expect(c.params).to.deep.equal({ timezoneId: 'Etc/GMT-9' });
    const auto = commands(mock.calls).filter((c) => c.method === 'Target.setAutoAttach');
    expect(auto).to.have.length(2);
    for (const c of auto) {
      expect(c.params).to.deep.equal({ autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    }
    expect(dbg.getStatus()).to.deep.equal({ enabled: true, attachedTabIds: [1, 4] });
    dbg.stop();
    await flush();
  });

  it('时区：整小时 Etc/GMT 反向符号、小数别名；站点自定义时区按最具体规则覆盖', async function () {
    const mock = makeChrome({
      tabs: [
        { id: 1, url: 'https://news.example.com/story' },
        { id: 2, url: 'https://other.test/' },
        { id: 3, url: 'https://deep.news.example.com/story' },
      ],
    });
    const dbg = newController(mock);
    dbg.applyConfig({
      enabled: true, debuggerModeEnabled: true, tzOffset: 5.75, scopeMode: 'all',
      siteLocations: [{ id: 'nepal', patterns: ['=news.example.com'], tzOffset: 9, lat: 1, lng: 2, accuracy: 10, label: 'news' }],
    });
    await flush();
    const tz = commands(mock.calls).filter((c) => c.method === 'Emulation.setTimezoneOverride');
    const byTab = Object.fromEntries(tz.map((c) => [c.target.tabId, c.params.timezoneId]));
    expect(byTab[1]).to.equal('Etc/GMT-9');
    expect(byTab[2]).to.equal('Asia/Kathmandu');
    // 子域名不被 =news.example.com 命中，回落到全局小数别名。
    expect(byTab[3]).to.equal('Asia/Kathmandu');
    dbg.stop();
    await flush();
  });

  it('作用域 allowlist：范围外不 attach；已 attach 的标签导航出范围时 detach', async function () {
    const mock = makeChrome({ tabs: [{ id: 1, url: 'https://allowed.test/a' }, { id: 2, url: 'https://denied.test/b' }] });
    const dbg = newController(mock);
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: true, tzOffset: -5, scopeMode: 'allowlist', scopeList: ['allowed.test'] });
    await flush();
    expect(attachedCalls(mock.calls).map((c) => c.target)).to.deep.equal([{ tabId: 1 }]);
    expect(commands(mock.calls).find((c) => c.method === 'Emulation.setTimezoneOverride').params).to.deep.equal({ timezoneId: 'Etc/GMT+5' });
    mock.chrome.tabs.onUpdated.fire(1, { url: 'https://denied.test/moved' }, { id: 1, url: 'https://denied.test/moved' });
    await flush();
    expect(detachedCalls(mock.calls).map((c) => c.target)).to.deep.equal([{ tabId: 1 }]);
    expect(dbg.getStatus().attachedTabIds).to.deep.equal([]);
    // 范围外标签的随后事件不会产生 attach。
    const attachCount = attachedCalls(mock.calls).length;
    mock.chrome.tabs.onUpdated.fire(2, { status: 'loading' }, { id: 2, url: 'https://denied.test/b' });
    await flush();
    expect(attachedCalls(mock.calls).length).to.equal(attachCount);
    dbg.stop();
    await flush();
  });

  it('webNavigation 提前 attach，onCommitted / onErrorOccurred 重放时区；忽略子 frame 与重复 attach', async function () {
    const mock = makeChrome({ tabs: [] });
    const dbg = newController(mock);
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: true, tzOffset: 2, scopeMode: 'all' });
    await flush();
    mock.chrome.webNavigation.onBeforeNavigate.fire({ tabId: 7, frameId: 3, url: 'https://subframe.test/' });
    await flush();
    expect(attachedCalls(mock.calls)).to.have.length(0);
    mock.chrome.webNavigation.onBeforeNavigate.fire({ tabId: 7, frameId: 0, url: 'https://early.test/' });
    await flush();
    expect(attachedCalls(mock.calls).map((c) => c.target)).to.deep.equal([{ tabId: 7 }]);
    mock.chrome.webNavigation.onCommitted.fire({ tabId: 7, frameId: 0, url: 'https://early.test/final' });
    await flush();
    mock.chrome.webNavigation.onErrorOccurred.fire({ tabId: 7, frameId: 0, url: 'https://early.test/failed' });
    await flush();
    expect(attachedCalls(mock.calls)).to.have.length(1);
    const tz = commands(mock.calls).filter((c) => c.method === 'Emulation.setTimezoneOverride');
    expect(tz.length).to.equal(3);
    for (const c of tz) expect(c.params).to.deep.equal({ timezoneId: 'Etc/GMT-2' });
    dbg.stop();
    await flush();
  });

  it('webNavigation 未授权：不注册监听也正常工作，由 tabs.onUpdated 提前 attach', async function () {
    const mock = makeChrome({ tabs: [], webNavigation: false });
    const dbg = newController(mock);
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: true, tzOffset: -3, scopeMode: 'all' });
    await flush();
    mock.chrome.tabs.onUpdated.fire(9, {}, { id: 9, url: 'https://fallback.test/' });
    await flush();
    expect(attachedCalls(mock.calls)).to.have.length(0); // 无 loading 且无 url 变化
    mock.chrome.tabs.onUpdated.fire(9, { status: 'loading' }, { id: 9, url: 'https://fallback.test/' });
    await flush();
    expect(attachedCalls(mock.calls).map((c) => c.target)).to.deep.equal([{ tabId: 9 }]);
    expect(commands(mock.calls).find((c) => c.method === 'Emulation.setTimezoneOverride').params).to.deep.equal({ timezoneId: 'Etc/GMT+3' });
    dbg.stop();
    await flush();
  });

  it('Chrome 125+ 自动附加：Target.attachedToTarget 子 session 收到同一根时区', async function () {
    const mock = makeChrome({ tabs: [{ id: 3, url: 'https://root.test/' }] });
    const dbg = newController(mock);
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: true, tzOffset: 9, scopeMode: 'all' });
    await flush();
    mock.chrome.debugger.onEvent.fire({ tabId: 3 }, 'Target.attachedToTarget', { sessionId: 'child-session-1', targetInfo: { type: 'iframe' } });
    await flush();
    const child = commands(mock.calls).find((c) => c.method === 'Emulation.setTimezoneOverride' && c.target.sessionId === 'child-session-1');
    expect(child).to.exist;
    expect(child.target).to.deep.equal({ tabId: 3, sessionId: 'child-session-1' });
    expect(child.params).to.deep.equal({ timezoneId: 'Etc/GMT-9' });
    // 非 attached 事件 / 未知 tab 不发送。
    const before = commands(mock.calls).length;
    mock.chrome.debugger.onEvent.fire({ tabId: 3 }, 'Target.targetInfoChanged', { targetInfo: {} });
    mock.chrome.debugger.onEvent.fire({ tabId: 99 }, 'Target.attachedToTarget', { sessionId: 'orphan' });
    await flush();
    expect(commands(mock.calls).length).to.equal(before);
    dbg.stop();
    await flush();
  });

  it('同一标签配置时区变化：仅重发 setTimezoneOverride（不重复 attach）', async function () {
    const mock = makeChrome({ tabs: [{ id: 1, url: 'https://example.com/' }] });
    const dbg = newController(mock);
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: true, tzOffset: 9, scopeMode: 'all' });
    await flush();
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: true, tzOffset: -5, scopeMode: 'all' });
    await flush();
    expect(attachedCalls(mock.calls)).to.have.length(1);
    const tz = commands(mock.calls).filter((c) => c.method === 'Emulation.setTimezoneOverride').map((c) => c.params.timezoneId);
    expect(tz).to.deep.equal(['Etc/GMT-9', 'Etc/GMT+5']);
    dbg.stop();
    await flush();
  });

  it('关闭 / stop：对所有已附加标签 detach，之后不再接管事件', async function () {
    const mock = makeChrome({ tabs: [{ id: 1, url: 'https://a.test/' }, { id: 2, url: 'https://b.test/' }] });
    const dbg = newController(mock);
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: true, tzOffset: 9, scopeMode: 'all' });
    await flush();
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: false, tzOffset: 9, scopeMode: 'all' });
    await flush();
    expect(detachedCalls(mock.calls).map((c) => c.target).sort((a, b) => a.tabId - b.tabId)).to.deep.equal([{ tabId: 1 }, { tabId: 2 }]);
    expect(dbg.getStatus()).to.deep.equal({ enabled: false, attachedTabIds: [] });
    const count = mock.calls.length;
    mock.chrome.tabs.onUpdated.fire(1, { status: 'loading' }, { id: 1, url: 'https://a.test/next' });
    mock.chrome.webNavigation.onBeforeNavigate.fire({ tabId: 2, frameId: 0, url: 'https://b.test/next' });
    await flush();
    expect(mock.calls.length).to.equal(count);
  });

  it('debugger 外部 detach / 标签关闭会清除内部状态；attach 失败（DevTools 占用）不抛出', async function () {
    const mock = makeChrome({ tabs: [{ id: 1, url: 'https://a.test/' }, { id: 2, url: 'https://b.test/' }], attachError: { tabId: 2 } });
    const dbg = newController(mock);
    dbg.applyConfig({ enabled: true, debuggerModeEnabled: true, tzOffset: 9, scopeMode: 'all' });
    await flush();
    expect(dbg.getStatus().attachedTabIds).to.deep.equal([1]);
    mock.chrome.debugger.onDetach.fire({ tabId: 1 }, 'canceled_by_user');
    expect(dbg.getStatus().attachedTabIds).to.deep.equal([]);
    mock.chrome.tabs.onUpdated.fire(1, { status: 'loading' }, { id: 1, url: 'https://a.test/' });
    await flush();
    expect(attachedCalls(mock.calls).filter((c) => c.target.tabId === 1)).to.have.length(2);
    mock.chrome.tabs.onRemoved.fire(1);
    expect(dbg.getStatus().attachedTabIds).to.deep.equal([]);
    dbg.stop();
    await flush();
  });
});

describe('P2-GEO-01 geospoof 配置字段持久化', function () {
  it('默认不产生新字段；设置后保留，并且普通位置配置保存不会丢失引擎开关', async function () {
    const opts = new Options(new Storage(), new Storage(), Log);
    opts._options = { geoSpoof: undefined };
    const fresh = opts.getGeoSpoofConfig();
    expect(Object.keys(fresh).sort()).to.deep.equal(['accuracy', 'enabled', 'lat', 'lng', 'scopeList', 'scopeMode', 'siteLocations', 'tzOffset']);
    const saved = await opts.setGeoSpoofConfig(Object.assign({}, fresh, {
      enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 20, tzOffset: 9,
      debuggerModeEnabled: true, debuggerBannerHelpDismissed: true,
    }));
    expect(saved.debuggerModeEnabled).to.equal(true);
    expect(saved.debuggerBannerHelpDismissed).to.equal(true);
    // 模拟 UI 仅提交位置字段（无 debugger 字段）：set 保留旧值。
    const again = await opts.setGeoSpoofConfig({ enabled: true, lat: 35, lng: 139, accuracy: 10, tzOffset: 8 });
    expect(again.debuggerModeEnabled).to.equal(true);
    expect(again.debuggerBannerHelpDismissed).to.equal(true);
    expect(again.tzOffset).to.equal(8);
    // 仅关闭 debugger 模式、不带其它字段时，enabled 伪值按既有语义为 false，但 debugger 字段被显式写入。
    const off = await opts.setGeoSpoofConfig({ debuggerModeEnabled: false });
    expect(off.debuggerModeEnabled).to.equal(false);
    expect(off.debuggerBannerHelpDismissed).to.equal(true);
  });
});

describe('P2-GEO-01 engineTimezone 标记与 2.4.5 引擎自检回退', function () {
  const signals = { localeEnabled: false, locale: '', workerEnabled: false, webrtcEnabled: false, antiFingerprint: true };
  const baseGeo = { enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 20, tzOffset: 9, scopeMode: 'all', scopeList: [], siteLocations: [] };

  it('content resolveConfig 仅在 debuggerModeEnabled===true 时携带 engineTimezone=true，并保留关闭/未启用时 false', function () {
    const on = content.resolveConfig(Object.assign({}, baseGeo, { debuggerModeEnabled: true }), signals, 'https://example.com/a');
    expect(on).to.be.an('object');
    expect(on.engineTimezone).to.equal(true);
    expect(on.tzOffset).to.equal(9);
    const off = content.resolveConfig(Object.assign({}, baseGeo, { debuggerModeEnabled: false }), signals, 'https://example.com/a');
    expect(off.engineTimezone).to.equal(false);
    const missing = content.resolveConfig(Object.assign({}, baseGeo), signals, 'https://example.com/a');
    expect(missing.engineTimezone).to.equal(false);
    const disabled = content.resolveConfig(Object.assign({}, baseGeo, { enabled: false, debuggerModeEnabled: true }), signals, 'https://example.com/a');
    expect(disabled).to.equal(null);
  });

  function makePageRealm(config, engineZone) {
    const ctx = {
      document: {
        getElementById(id) { return id === 'zeroomega-geo-config' ? { textContent: JSON.stringify(config) } : null; },
      },
      navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', language: 'en-US', languages: ['en-US'] },
      setTimeout, clearTimeout,
    };
    vm.createContext(ctx);
    // 先读取本机原生状态；不要提前调用被模拟的 resolvedOptions，第一个原生探针留给页面脚本。
    const baselineOffset = vm.runInContext('new Date().getTimezoneOffset()', ctx);
    const nativeTz = vm.runInContext('new Intl.DateTimeFormat().resolvedOptions().timeZone', ctx);
    if (engineZone) {
      // 模拟 CDP 已把引擎时区设置为 engineZone：只改原生 Intl.DateTimeFormat 的报告，用来验证页面自检分支。
      vm.runInContext(`(function(){
        var Native = Intl.DateTimeFormat;
        var EngineDTF = new Proxy(Native, {
          construct: function(target, args, newTarget) { return Reflect.construct(target, args, newTarget); },
          apply: function(target, thisArg, args) { return Reflect.apply(target, thisArg, args); }
        });
        var nativeResolved = Native.prototype.resolvedOptions;
        var probeCalls = 0;
        EngineDTF.prototype.resolvedOptions = function(){
          var r = nativeResolved.call(this);
          // 仅首个原生探针（页面脚本读取 realTimeZoneId）模拟 CDP 已设定的引擎时区；
          // 之后保持底层实现，便于验证注入层 DateTimeFormat 实际返回目标别名。
          if (probeCalls++ === 0) r.timeZone = ${JSON.stringify(engineZone)};
          return r;
        };
        Object.defineProperty(EngineDTF, 'name', { value: 'DateTimeFormat' });
        Intl.DateTimeFormat = EngineDTF;
      })()`, ctx);
    }
    const baseline = { offset: baselineOffset, nativeTz };
    vm.runInContext(PAGE_SRC, ctx);
    return { ctx, baseline, run: (code) => vm.runInContext(code, ctx) };
  }

  it('引擎报告与目标一致的 Etc/GMT-9：页面跳过 Date/Temporal 时区平移（2.4.5 保持原生）', function () {
    const r = makePageRealm(Object.assign({}, baseGeo, { engineTimezone: true, debuggerModeEnabled: true, workerEnabled: false }), 'Etc/GMT-9');
    const after = r.run('new Date().getTimezoneOffset()');
    expect(after).to.equal(r.baseline.offset);
    // 自检通过后不强制目标别名；Intl 报告保持引擎/原生给出的值。
    expect(r.run('new Intl.DateTimeFormat().resolvedOptions().timeZone')).to.equal(r.baseline.nativeTz);
  });

  it('引擎报告与目标不一致：回退注入层时区伪装（getTimezoneOffset 变为目标 UTC+9 = -540）', function () {
    const r = makePageRealm(Object.assign({}, baseGeo, { engineTimezone: true, debuggerModeEnabled: true, workerEnabled: false }), 'America/New_York');
    const after = r.run('new Date().getTimezoneOffset()');
    expect(after).to.equal(-540);
    expect(r.run('new Intl.DateTimeFormat().resolvedOptions().timeZone')).to.equal('Etc/GMT-9');
  });

  it('engineTimezone 缺省 / false：既有注入层行为不变', function () {
    const a = makePageRealm(Object.assign({}, baseGeo, { workerEnabled: false }), 'Etc/GMT-9');
    expect(a.run('new Date().getTimezoneOffset()')).to.equal(-540);
    const b = makePageRealm(Object.assign({}, baseGeo, { engineTimezone: false, workerEnabled: false }), 'Etc/GMT-9');
    expect(b.run('new Date().getTimezoneOffset()')).to.equal(-540);
  });

  it('页面脚本把 engineTimezone 经 worker 自包含 payload 透传（静态契约，worker 侧同规则自检）', function () {
    expect(PAGE_SRC).to.include('workerEngineTimezone = zo.engineTimezone === true');
    expect(PAGE_SRC).to.include('workerEngineReportsZone');
    expect(PAGE_SRC).to.include('engineTimezone: engineTimezone');
    // D2 重构后 injectTimezone 由 applyConfig 在每次（热）更新时重算：geoOn && !engineReportsZone。
    expect(PAGE_SRC).to.include('injectTimezone = geoOn && !engineReportsZone;');
    expect(PAGE_SRC).to.include('engineReportsZone = !!(geoOn && engineTimezone && engineReportsTargetZone(tzName));');
    // 运行期语义等价：引擎未报告目标时区时 injectTimezone 为真（上面 3 条行为用例）。
    expect(PAGE_SRC).to.not.include('if (geoOn && engineTimezone && !engineReportsZone) injectTimezone = false;');
  });
});
