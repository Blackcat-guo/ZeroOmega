'use strict';
// 在真实 Chrome 中打开扩展的 popup 与 options 页，按多种视口截图，供人工核对苹果风格与窄屏适配。
// 用法: node tools/e2e/shots.js [--keep]
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const OUT = path.join(ROOT, 'tools', 'e2e', 'shots');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-shots-'));
const PROFILE = path.join(WORK, 'profile');
const PORT = 19400;
const PORT_SITE = 18080;
const CHROME = process.env.CHROME_PATH ||
  path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
      }
    });
  }
  send(method, params, sessionId) {
    const id = ++this.id;
    const p = { id, method, params: params || {} };
    if (sessionId) p.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(p));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 20000);
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

async function main() {
  fs.mkdirSync(PROFILE, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });

  // 本地站点，用作弹窗里的"当前页面"
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset="utf-8"><title>Demo</title><h1>Demo site</h1>');
  });
  await new Promise((r) => server.listen(PORT_SITE, '127.0.0.1', r));

  const chrome = spawn(CHROME, [
    '--user-data-dir=' + PROFILE,
    '--remote-debugging-port=' + PORT,
    '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-extension-debugging',
    '--headless=new',
    '--window-size=1200,900',
    '--force-device-scale-factor=2',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let version = null;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    try { version = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); break; } catch (e) {}
  }
  const cdp = new CDP(version.webSocketDebuggerUrl);
  await cdp.connect();
  const loaded = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
  const extId = loaded.id;
  console.log('扩展:', extId);
  await sleep(2000);

  const attach = async (targetId, withPage) => {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    if (withPage !== false) {
      await cdp.send('Page.enable', {}, sessionId);
    }
    await cdp.send('Runtime.enable', {}, sessionId);
    return sessionId;
  };
  const evalIn = async (session, expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const shoot = async (session, file, beyond) => {
    const res = await cdp.send('Page.captureScreenshot',
      { format: 'png', captureBeyondViewport: !!beyond }, session);
    const buf = Buffer.from(res.data, 'base64');
    fs.writeFileSync(path.join(OUT, file), buf);
    console.log('saved', file, buf.length + 'B');
  };
  const metrics = (session, w, h, mobile) => cdp.send('Emulation.setDeviceMetricsOverride',
    { width: w, height: h, deviceScaleFactor: 2, mobile: !!mobile }, session);

  // 用选项页当消息通道造数据
  const { targetId: optTarget } = await cdp.send('Target.createTarget', {
    url: 'chrome-extension://' + extId + '/options.html'
  });
  const optSession = await attach(optTarget);
  const callBg = (method, ...args) => evalIn(optSession, `new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({method: ${JSON.stringify(method)}, args: ${JSON.stringify(args)}}, (r) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (r === undefined) return reject(new Error('no reply'));
      if (r.error) return reject(new Error(r.error.reason || JSON.stringify(r.error)));
      resolve(r.result === undefined ? null : r.result);
    });
  })`);
  for (let i = 0; i < 60; i++) {
    try { await callBg('getAll'); break; } catch (e) { await sleep(250); }
  }

  const existing = await callBg('getSiteProxyProfiles');
  if (!existing.some((p) => p.name === 'HK-01')) {
    await callBg('addProfile', {
      name: 'HK-01', profileType: 'FixedProfile', color: '#0a84ff',
      fallbackProxy: { scheme: 'http', host: '127.0.0.1', port: 18081 }, bypassList: []
    });
  }
  if (!existing.some((p) => p.name === 'JP-Tokyo')) {
    await callBg('addProfile', {
      name: 'JP-Tokyo', profileType: 'FixedProfile', color: '#ff9f0a',
      fallbackProxy: { scheme: 'socks5', host: '127.0.0.1', port: 10808 }, bypassList: []
    });
  }
  const rules = await callBg('getSiteProxyRules');
  if (!rules || rules.length === 0) {
    await callBg('addSiteProxyRule', { site: 'github.com', coverSubdomain: true, paths: [], profileName: 'HK-01' });
    await callBg('addSiteProxyRule', { site: 'youtube.com', coverSubdomain: true, paths: ['/watch*'], profileName: 'HK-01' });
    await callBg('addSiteProxyRule', { site: 'google.com', coverSubdomain: false, paths: [], profileName: 'JP-Tokyo' });
  }
  await callBg('applyProfile', 'direct');
  await sleep(600);

  // 选项页：多宽度 + 整页
  for (const { w, h, tag, mobile } of [
    { w: 380, h: 760, tag: 'mobile', mobile: true },
    { w: 768, h: 900, tag: 'tablet', mobile: true },
    { w: 1280, h: 900, tag: 'desktop', mobile: false }
  ]) {
    await metrics(optSession, w, h, mobile);
    await sleep(500);
    await shoot(optSession, 'options-' + tag + '.png');
    await shoot(optSession, 'options-' + tag + '-full.png', true);
  }

  // 真实弹窗：先把 http 页面设为活动标签，再让扩展打开 action popup
  const { targetId: siteTarget } = await cdp.send('Target.createTarget', {
    url: 'http://site-a.localtest.me:' + PORT_SITE + '/watch?v=1'
  });
  await sleep(1200);
  await cdp.send('Target.activateTarget', { targetId: siteTarget });
  await sleep(400);

  const { targetInfos } = await cdp.send('Target.getTargets');
  const sw = targetInfos.find((t) => t.type === 'service_worker' && String(t.url).includes(extId));
  let popupSession = null;
  if (sw) {
    const swSession = await attach(sw.targetId, false);
    try {
      await evalIn(swSession, 'chrome.action.openPopup()');
      await sleep(1200);
      const after = await cdp.send('Target.getTargets');
      const pop = after.targetInfos.find((t) => String(t.url).includes('/popup/index.html'));
      if (pop) {
        popupSession = await attach(pop.targetId);
        console.log('真实 action popup 已打开');
      }
    } catch (e) {
      console.log('openPopup 失败:', e.message);
    }
  }
  if (popupSession) {
    await sleep(600);
    // 无头模式下 action 弹窗视口由浏览器给（可能极小），这里只记录真实尺寸作证据；
    // 设计尺寸的渲染改用标签页，两者都不修改页面逻辑。
    const info = await evalIn(popupSession, `({
      innerW: innerWidth, innerH: innerHeight,
      scrollW: document.documentElement.scrollWidth,
      scrollH: document.documentElement.scrollHeight
    })`);
    console.log('action popup 实际视口:', JSON.stringify(info));
    await shoot(popupSession, 'popup-real.png');
  }

  // 设计尺寸的弹窗渲染：标签页里 chrome.tabs.query 指向的是扩展自身，
  // 因此先在文档创建前替换成目标站点，再打开 popup，才能看到真实交互态。
  {
    const { targetId: popTab } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const popTabSession = await attach(popTab);
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const tabs = { query: (q, cb) => { const r = [{ id: 1, url: 'https://github.com/Blackcat-guo/ZeroOmega', active: true }]; cb ? cb(r) : 0; return Promise.resolve(r); } };
        Object.defineProperty(chrome, 'tabs', { value: tabs, configurable: true });
      })();`
    }, popTabSession);
    await cdp.send('Page.navigate', {
      url: 'chrome-extension://' + extId + '/popup/index.html'
    }, popTabSession);
    await metrics(popTabSession, 368, 600, false);
    await sleep(1800);
    const dims = await evalIn(popTabSession, `({
      innerW: innerWidth, innerH: innerHeight,
      bodyW: document.body.getBoundingClientRect().width,
      scrollH: document.documentElement.scrollHeight,
      host: document.getElementById('site-host')?.textContent,
      workspaceHidden: document.getElementById('workspace')?.hidden
    })`);
    console.log('popup 368x600:', JSON.stringify(dims));
    await shoot(popTabSession, 'popup-368.png');
    await shoot(popTabSession, 'popup-368-full.png', true);
  }

  cdp.close();
  chrome.kill();
  server.close();
  await sleep(400);
  if (!process.argv.includes('--keep')) fs.rmSync(WORK, { recursive: true, force: true });
  console.log('输出目录:', OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
