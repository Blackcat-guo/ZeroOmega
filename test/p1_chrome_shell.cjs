'use strict';
/* t10 [p1-chrome-core] 测试：
   - P1-ZO-12：background_preload 在 SW 启动时创建 inspectFrame/inspectLink/inspectElement
     三个 contextMenus；zeroInspectMenuControl.setVisible(false/true) 幂等移除/重建；
     Inspect.enable()/disable() 经控制面切可见性不重复 create；无控制面时走旧路径且
     disable() 真正移除（修复 for own 枚举不到原型属性的旧 bug）。
   - P1-GEO-10（manifest 部分）：content_scripts all_frames:true + match_about_blank:true；
     不新增 debugger/webNavigation/idle 权限。
   - P1-GEO-10/P1-X01 契约：background 源码含 geoSpoofTopUrl（返回 {result:{url}}）与
     geoSpoofInjected（回执转发给协调器 markInjected）分支。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const coffee = require('coffee-script');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'src', 'omega-target-chromium-extension');
const MANIFEST_PATH = path.join(EXT, 'overlay', 'manifest-chrome.json');
const PRELOAD_SRC = fs.readFileSync(path.join(EXT, 'src', 'coffee', 'background_preload.coffee'), 'utf8');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT, 'src', 'coffee', 'background.coffee'), 'utf8');

// T11：补回上游 inspectPage（contexts:['page']），Chrome 构建的检查菜单为 4 项。
const INSPECT_IDS = ['inspectPage', 'inspectFrame', 'inspectLink', 'inspectElement'];

function makeMenusMock() {
  const created = [];
  const removed = [];
  const removedAll = [];
  const listeners = [];
  const chrome = {
    i18n: {
      getUILanguage() { return 'zh-CN'; },
      getMessage(key) { return 'msg:' + key; },
    },
    contextMenus: {
      create(spec) { created.push(spec); },
      remove(id) { removed.push(id); },
      removeAll() { removedAll.push(true); created.length = 0; },
      onClicked: { addListener(fn) { listeners.push(fn); } },
    },
    runtime: { getURL(p) { return 'chrome-extension://test/' + p; }, lastError: null },
    storage: { local: { get() {}, set() {} } },
    action: { setPopup() {} },
    webNavigation: undefined,
  };
  return { chrome, created, removed, removedAll, listeners };
}

function runPreload(chrome) {
  const sandbox = {
    chrome,
    console: { log() {}, error() {}, warn() {} },
    setTimeout,
    clearTimeout,
    // Chrome SW 下 localStorage 由 polyfill 提供 → options 动作菜单会被创建
    localStorage: {},
  };
  vm.createContext(sandbox);
  vm.runInContext(coffee.compile(PRELOAD_SRC, { filename: 'background_preload.coffee' }), sandbox, {
    filename: 'background_preload.js',
  });
  return sandbox;
}

describe('P1-ZO-12 background_preload — 检查菜单随 SW 启动创建', function () {
  it('menus 三个 id 及 contexts/url patterns/title 正确，且在动作菜单之后创建', function () {
    const m = makeMenusMock();
    runPreload(m.chrome);
    expect(m.removedAll.length).to.equal(1);

    const byId = {};
    for (const spec of m.created) byId[spec.id] = spec;
    const actionMenuIds = ['enableQuickSwitch', 'network', 'tempRulesManager', 'reportIssue', 'reload', 'options'];
    const ids = m.created.map((s) => s.id);
    for (const id of actionMenuIds) expect(ids).to.include(id);
    // T11（ZO 8.3）：重载菜单标题键拼写修复 popup_Reload → popup_reload。
    expect(byId.reload.title).to.equal('msg:popup_reload');
    expect(m.created.some((s) => /popup_Reload/.test(s.title))).to.equal(false);

    expect(byId.inspectPage).to.deep.equal({
      id: 'inspectPage',
      title: 'msg:contextMenu_inspectPage',
      contexts: ['page'],
      documentUrlPatterns: ['http://*/*', 'https://*/*', 'ftp://*/*'],
    });
    expect(byId.inspectFrame).to.deep.equal({
      id: 'inspectFrame',
      title: 'msg:contextMenu_inspectFrame',
      contexts: ['frame'],
      documentUrlPatterns: ['http://*/*', 'https://*/*', 'ftp://*/*'],
    });
    expect(byId.inspectLink).to.deep.equal({
      id: 'inspectLink',
      title: 'msg:contextMenu_inspectLink',
      contexts: ['link'],
      targetUrlPatterns: ['http://*/*', 'https://*/*', 'ftp://*/*'],
    });
    expect(byId.inspectElement).to.deep.equal({
      id: 'inspectElement',
      title: 'msg:contextMenu_inspectElement',
      contexts: ['image', 'video', 'audio'],
      targetUrlPatterns: ['http://*/*', 'https://*/*', 'ftp://*/*'],
    });

    // inspect ids 全部在动作菜单之后、连续创建，且每个 id 只出现一次
    const firstAction = ids.indexOf('enableQuickSwitch');
    const firstInspect = ids.indexOf('inspectPage');
    expect(firstInspect).to.be.greaterThan(firstAction);
    expect(ids.slice(firstInspect)).to.deep.equal(INSPECT_IDS);
    expect(new Set(ids).size).to.equal(ids.length);
  });

  it('zeroInspectMenuControl 暴露 created/shown/setVisible；setVisible(false/true) 幂等', function () {
    const m = makeMenusMock();
    const sandbox = runPreload(m.chrome);
    const control = sandbox.zeroInspectMenuControl;
    expect(control).to.be.an('object');
    expect(control.created).to.equal(true);
    expect(control.shown()).to.equal(true);

    const before = m.created.length;
    const specs = m.created.slice(before - 4);
    expect(specs.map((s) => s.id)).to.deep.equal(INSPECT_IDS);

    control.setVisible(true); // 已显示：不重复 create（避免 duplicate id）
    expect(m.created.length).to.equal(before);

    control.setVisible(false);
    expect(m.removed).to.deep.equal(INSPECT_IDS);
    expect(control.shown()).to.equal(false);
    control.setVisible(false); // 已隐藏：不重复 remove
    expect(m.removed).to.deep.equal(INSPECT_IDS);

    control.setVisible(true);
    expect(control.shown()).to.equal(true);
    expect(m.created.length).to.equal(before + 4);
    expect(m.created.slice(before).map((s) => s.id)).to.deep.equal(INSPECT_IDS);
  });
});

describe('P1-ZO-12 Inspect.enable/disable — 与控制面协作 + 旧路径修复', function () {
  let savedChrome;
  let savedControl;

  beforeEach(function () {
    savedChrome = globalThis.chrome;
    savedControl = globalThis.zeroInspectMenuControl;
  });

  afterEach(function () {
    if (savedChrome === undefined) delete globalThis.chrome; else globalThis.chrome = savedChrome;
    if (savedControl === undefined) delete globalThis.zeroInspectMenuControl; else globalThis.zeroInspectMenuControl = savedControl;
  });

  function freshInspect() {
    const p = require.resolve('../src/omega-target-chromium-extension/src/module/inspect.coffee');
    delete require.cache[p];
    return require(p);
  }

  it('有控制面（Chrome SW）：enable/disable 只切可见性，不直接 contextMenus.create/remove', function () {
    const m = makeMenusMock();
    globalThis.chrome = m.chrome;
    let visible = true;
    const calls = [];
    globalThis.zeroInspectMenuControl = {
      created: true,
      shown: () => visible,
      setVisible(v) { calls.push(v); visible = v; },
    };
    const Inspect = freshInspect();
    const inspect = new Inspect(() => {});
    const before = m.created.length;
    const beforeRemoved = m.removed.length;

    inspect.enable();
    inspect.enable(); // 幂等：不重复 create
    expect(calls).to.deep.equal([true, true]);
    expect(m.created.length).to.equal(before);
    expect(inspect._enabled).to.equal(true);

    inspect.disable();
    expect(calls).to.deep.equal([true, true, false]);
    expect(visible).to.equal(false);
    expect(m.removed.length).to.equal(beforeRemoved);
    expect(inspect._enabled).to.equal(false);
  });

  it('无控制面（旧路径）：enable 创建 4 个菜单；disable 真正移除 4 个（for own bug 回归）', function () {
    const m = makeMenusMock();
    globalThis.chrome = m.chrome;
    delete globalThis.zeroInspectMenuControl;
    const Inspect = freshInspect();
    const inspect = new Inspect(() => {});
    const before = m.created.length;
    inspect.enable();
    const made = m.created.slice(before);
    expect(made.map((s) => s.id)).to.deep.equal(INSPECT_IDS);
    expect(made.find((s) => s.id === 'inspectPage').contexts).to.deep.equal(['page']);
    inspect.enable(); // 已启用：不重复 create
    expect(m.created.length).to.equal(before + 4);

    inspect.disable();
    expect(m.removed).to.deep.equal(INSPECT_IDS);
    expect(inspect._enabled).to.equal(false);
    inspect.disable(); // 已禁用：不重复 remove
    expect(m.removed).to.deep.equal(INSPECT_IDS);
  });

  it('inspect(info, tab) 按 menuItemId 映射到 frameUrl/linkUrl/srcUrl 并回调 onInspect', function () {
    const m = makeMenusMock();
    globalThis.chrome = m.chrome;
    delete globalThis.zeroInspectMenuControl;
    const Inspect = freshInspect();
    const seen = [];
    const inspect = new Inspect((url, tab) => seen.push([url, tab.id]));
    inspect.inspect({ menuItemId: 'inspectFrame', frameUrl: 'https://f/' }, { id: 1 });
    inspect.inspect({ menuItemId: 'inspectLink', linkUrl: 'https://l/' }, { id: 1 });
    inspect.inspect({ menuItemId: 'inspectElement', srcUrl: 'https://s/' }, { id: 2 });
    inspect.inspect({ menuItemId: 'inspectPage' }, { id: 4, url: 'https://page.example/' });
    inspect.inspect({ menuItemId: 'other', frameUrl: 'https://x/' }, { id: 3 });
    expect(seen).to.deep.equal([['https://f/', 1], ['https://l/', 1], ['https://s/', 2], ['https://page.example/', 4]]);
  });
});

describe('P1-GEO-10 manifest-chrome.json — iframe 注入配置', function () {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

  it('content_scripts geospoof-content.js：all_frames:true + match_about_blank:true + document_start', function () {
    const cs = manifest.content_scripts;
    expect(cs).to.be.an('array').with.length(1);
    // P3-GEO-09 + T11：时区→语言静态表、站点组/list 令牌模块须先于内容脚本在同一隔离世界加载。
    expect(cs[0].js).to.deep.equal(['geospoof-locale-map.js', 'geospoof-tokens.js', 'geospoof-content.js']);
    expect(cs[0].matches).to.deep.equal(['<all_urls>']);
    expect(cs[0].run_at).to.equal('document_start');
    expect(cs[0].all_frames).to.equal(true);
    expect(cs[0].match_about_blank).to.equal(true);
  });

  it('v2 权限口径：保留既有权限，v2 不再声明 debugger/webNavigation；idle 仅在可选权限', function () {
    // v2 为消除「已开始调试此浏览器」提示条，彻底移除 debugger 与 webNavigation；
    // 原检查意图不变：不得出现未声明的扩张权限。
    expect(manifest.permissions).to.have.members([
      'proxy', 'tabs', 'alarms', 'storage', 'unlimitedStorage', 'webRequest',
      'contextMenus', 'webRequestAuthProvider', 'declarativeNetRequest',
      'privacy',
    ]);
    expect(manifest.optional_permissions).to.deep.equal(['idle']);
    // P1 既有权限必须全部保留。
    for (const p of ['proxy', 'tabs', 'alarms', 'storage', 'unlimitedStorage', 'webRequest', 'contextMenus', 'webRequestAuthProvider', 'declarativeNetRequest']) {
      expect(manifest.permissions).to.include(p);
    }
    // webNavigation/debugger 均已从清单移除；idle 仍为可选权限，不作为必需权限。
    expect(manifest.permissions).to.not.include('webNavigation');
    expect(manifest.permissions).to.not.include('debugger');
    expect(manifest.permissions).to.not.include('idle');
    expect(manifest.optional_permissions).to.include('idle');
    expect(manifest.optional_permissions).to.not.include('debugger');
    expect(manifest.optional_permissions).to.not.include('webNavigation');
    // 仍拒绝不相关/高危权限。
    for (const p of ['webRequestBlocking', 'cookies', 'history', 'bookmarks', 'downloads', 'management', 'nativeMessaging', 'clipboardRead', 'clipboardWrite']) {
      expect(manifest.permissions).to.not.include(p);
    }
    expect(manifest.host_permissions).to.deep.equal(['<all_urls>']);
    expect(manifest.manifest_version).to.equal(3);
  });

  it('geospoof-page.js 仍为 web_accessible_resources；后台仍为 module service worker', function () {
    expect(manifest.web_accessible_resources[0].resources).to.include('geospoof-page.js');
    expect(manifest.background).to.deep.equal({ service_worker: 'x-background.js', type: 'module' });
  });
});

describe('P1-GEO-10 / P1-X01 background 消息契约（编译后结构检查）', function () {
  const compiled = coffee.compile(BACKGROUND_SRC, { filename: 'background.coffee' });
  const preloadCompiled = coffee.compile(PRELOAD_SRC, { filename: 'background_preload.coffee' });

  it('geoSpoofTopUrl 分支：respond({result:{url: sender.tab.url 或 null}}) 且不落到 options 方法派发', function () {
    expect(compiled).to.include("request.method === 'geoSpoofTopUrl'");
    const i = compiled.indexOf("request.method === 'geoSpoofTopUrl'");
    const chunk = compiled.slice(i, i + 520);
    expect(chunk).to.include('sender.tab.url');
    expect(chunk).to.include('result:');
    expect(chunk).to.include('url: url');
    expect(chunk).to.include('return;');
  });

  it('geoSpoofInjected 分支：经协调器 markInjected(tabId,{label,siteLocationId})，noReply 时不 respond', function () {
    expect(compiled).to.include("request.method === 'geoSpoofInjected'");
    const i = compiled.indexOf("request.method === 'geoSpoofInjected'");
    const chunk = compiled.slice(i, i + 1550);
    expect(chunk).to.include('sender.tab');
    expect(chunk).to.include('indicator.markInjected(tabId');
    expect(chunk).to.include('label: request.label');
    expect(chunk).to.include('siteLocationId: request.siteLocationId');
    expect(chunk).to.include('request.noReply');
  });

  it('onMessage 监听器在新增分支后仍完整闭合（以 options.ready 派发收尾）', function () {
    const start = compiled.indexOf('chrome.runtime.onMessage.addListener');
    expect(start).to.be.greaterThan(-1);
    const tail = compiled.slice(start);
    expect(tail).to.include("request.method === 'setAcceptLanguage'");
    expect(tail).to.include('options.ready.then');
    expect(tail).to.include('No such method');
  });

  it('协调器已实例化并注入 options._indicator / ChromeTabs(actionForUrl, indicator)', function () {
    expect(compiled).to.include('new OmegaTargetCurrent.ActionIndicator(chrome.action)');
    expect(compiled).to.include('options._indicator = indicator');
    expect(compiled).to.include('new OmegaTargetCurrent.ChromeTabs(actionForUrl, indicator)');
    expect(compiled).to.include('indicator.removeTab(tabId)');
    expect(compiled).to.include("Object.prototype.hasOwnProperty.call(changes, 'geoSpoof')");
  });

  it('启动预加载编译产物含 zeroInspectMenuControl 与三个检查菜单 id', function () {
    for (const id of INSPECT_IDS) expect(preloadCompiled).to.include("'" + id + "'");
    expect(preloadCompiled).to.include('globalThis.zeroInspectMenuControl');
    expect(preloadCompiled).to.include('setVisible');
  });

  it('内容脚本的 geoSpoofTopUrl / geoSpoofInjected 契约与后台一致（跨文件对齐）', function () {
    const contentSrc = fs.readFileSync(path.join(ROOT, 'ui', 'geospoof-content.js'), 'utf8');
    expect(contentSrc).to.include('geoSpoofTopUrl');
    expect(contentSrc).to.include('geoSpoofInjected');
    expect(contentSrc).to.include('sender.tab.url'); // 后台契约文档注释
  });
});
