'use strict';
// v2 运行时控制台报错回归：
// 1) getPageInfo 缺参/无 tabId 不应抛 TypeError（Bluebird unhandled rejection 来源）
// 2) UI 弹窗调用 getPageInfo 必须带 tabId/url
// 3) 内容脚本回执/取配置回调必须消费 runtime.lastError
// 4) $script 桩必须写到 popup-iframe 实际引用的 lib/script.js 路径；弹窗入口不再走旧 iframe
const fs = require('fs');
const path = require('path');
const { expect } = require('chai');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const contentApi = require('../ui/geospoof-content.js');

describe('v2 运行时错误：getPageInfo 缺参与后台兜底', function () {
  let ChromeOptions;
  let savedChrome;
  before(() => {
    savedChrome = global.chrome;
    // fetch_url.coffee / options.coffee 以裸全局 OmegaTarget、chrome 取值（浏览器 bundle 由入口注入）。
    if (typeof globalThis.OmegaTarget === 'undefined') globalThis.OmegaTarget = require('omega-target');
    global.chrome = {
      runtime: { onConnect: { addListener() {} }, lastError: null },
      alarms: { onAlarm: { addListener() {} } },
      storage: { session: { get: () => Promise.resolve({}), set: () => Promise.resolve() } }
    };
    ChromeOptions = require('../src/omega-target-chromium-extension/src/module/options.coffee');
  });
  after(() => {
    if (savedChrome === undefined) delete global.chrome; else global.chrome = savedChrome;
  });

  function fakeOptions() {
    const fake = Object.create(ChromeOptions.prototype);
    fake._requestMonitor = { tabInfo: {} };
    fake._state = { get: () => Promise.resolve({ inspectUrl: '' }) };
    fake._indicator = null;
    fake._tempProfileRules = {};
    fake.clearBadge = () => { fake.cleared = true; };
    return fake;
  }

  it('无参数调用 getPageInfo 返回 null 而不是抛 reading tabId', async () => {
    const fake = fakeOptions();
    const result = await fake.getPageInfo();
    expect(result).to.equal(null);
    expect(fake.cleared).to.equal(true);
  });

  it('传 {} 返回 null；传 tabId/url 不抛并返回页面信息', async () => {
    const fake = fakeOptions();
    expect(await fake.getPageInfo({})).to.equal(null);
    const info = await fake.getPageInfo({ tabId: 7, url: 'https://example.com/news/1' });
    expect(info).to.be.an('object');
    expect(info.url).to.equal('https://example.com/news/1');
    expect(info.domain).to.equal('example.com');
    expect(info.tempRuleProfileName).to.equal(null);
    expect(info.errorCount).to.equal(undefined);
  });

  it('ui/popup.js 调用 getPageInfo 时显式传 tabId 与 url', () => {
    const src = read('ui/popup.js');
    expect(src).to.match(/send\('getPageInfo',\s*\{\s*tabId:\s*state\.tabId,\s*url:\s*state\.pageUrl/);
    expect(src).to.contain('state.pageUrl = url.href');
  });

  it('后台 dispatcher 把 then/catch 串成一条链，方法抛错不再派生未处理拒绝', () => {
    const src = read('src/omega-target-chromium-extension/src/coffee/background.coffee');
    expect(src).to.contain('.catch (error) ->');
    expect(src).not.to.match(/promise\.then \(result\) ->[\s\S]{0,400}\n\s+promise\.catch \(error\) ->/);
  });
});

describe('v2 运行时错误：内容脚本消息回调消费 lastError', function () {
  it('sendInjected 回调读取 rt.lastError 并为 Promise 桩挂拒绝处理', () => {
    let reads = 0;
    let sent = null;
    const rt = {
      get lastError() { reads++; return { message: 'The message port closed before a response was received.' }; },
      sendMessage(msg, cb) { sent = msg; cb(undefined); return undefined; }
    };
    contentApi.sendInjected(rt, { enabled: true, label: 'x' }, {});
    expect(sent.method).to.equal('geoSpoofInjected');
    expect(reads).to.be.greaterThan(0);
  });

  it('sendAcceptLanguageUpdate 同样消费 lastError', () => {
    let reads = 0;
    const rt = {
      get lastError() { reads++; return { message: 'Could not establish connection.' }; },
      sendMessage(msg, cb) { cb(undefined); return undefined; }
    };
    contentApi.sendAcceptLanguageUpdate(rt, { localeMode: 'match', timezone: 'Asia/Tokyo' });
    expect(reads).to.be.greaterThan(0);
  });

  it('resolveTopUrl 在 lastError/无应答时回退 frame URL 且不抛', (done) => {
    let reads = 0;
    const rt = {
      get lastError() { reads++; return { message: 'Could not establish connection. Receiving end does not exist.' }; },
      sendMessage(msg, cb) { cb(undefined); return undefined; }
    };
    const win = { top: { location: {} } };
    Object.defineProperty(win.top.location, 'href', { get() { throw new Error('blocked'); } });
    const loc = { href: 'https://frame.example/path' };
    contentApi.resolveTopUrl(rt, win, loc, (url, via) => {
      expect(url).to.equal('https://frame.example/path');
      expect(via).to.equal('frame-fallback');
      expect(reads).to.be.greaterThan(0);
      done();
    });
  });
});

describe('v2 运行时错误：$script 桩路径与弹窗入口', function () {
  it('build.js 把 $script 桩写到 dist/lib/script.js/script.min.js', () => {
    const src = read('build/build.js');
    expect(src).to.contain("mkdirp(path.join(DIST,'lib','script.js'))");
    expect(src).to.contain("path.join(DIST,'lib','script.js','script.min.js')");
    expect(src).not.to.contain("mkdirp(path.join(libDst,'script.js'))");
  });

  it('弹窗入口统一为 popup/index.html，外部 API 不再切回 popup-iframe', () => {
    const bg = read('src/omega-target-chromium-extension/overlay/x-background.js');
    expect(bg).to.contain("globalThis.POPUPHTMLURL = './popup/index.html'");
    const ext = read('src/omega-target-chromium-extension/src/module/external_api.coffee');
    expect(ext).to.not.match(/setPopup\?\(\{popup: 'popup-iframe\.html'\}\)/);
    expect(ext).to.contain("globalThis.POPUPHTMLURL ? 'popup/index.html'");
  });
});
