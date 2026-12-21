'use strict';
// 验证弹窗在规则较多时的滚动行为：主体内部滚动，页脚保持可见。
// 用法: node tools/e2e/popup-scroll.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const OUT = path.join(ROOT, 'tools', 'e2e', 'shots');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-scroll-'));
const PROFILE = path.join(WORK, 'profile');
const PORT = 19401;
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

  const chrome = spawn(CHROME, [
    '--user-data-dir=' + PROFILE,
    '--remote-debugging-port=' + PORT,
    '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-extension-debugging',
    '--headless=new',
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
  await sleep(2000);

  const attach = async (targetId) => {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    return sessionId;
  };
  const evalIn = async (session, expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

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

  // 造 12 条同站点规则，确保列表远超 600px 视口
  const profiles = await callBg('getSiteProxyProfiles');
  if (!profiles.some((p) => p.name === 'HK-01')) {
    await callBg('addProfile', {
      name: 'HK-01', profileType: 'FixedProfile', color: '#0a84ff',
      fallbackProxy: { scheme: 'http', host: '127.0.0.1', port: 18081 }, bypassList: []
    });
  }
  const existing = await callBg('getSiteProxyRules');
  if (!existing || existing.length < 12) {
    for (let i = existing ? existing.length : 0; i < 12; i++) {
      await callBg('addSiteProxyRule', {
        site: 'github.com', coverSubdomain: i % 2 === 0,
        paths: i % 3 === 0 ? ['/p' + i + '/*'] : [], profileName: 'HK-01'
      });
    }
  }

  const { targetId: popTab } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const popSession = await attach(popTab);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const tabs = { query: (q, cb) => { const r = [{ id: 1, url: 'https://github.com/x/y', active: true }]; cb ? cb(r) : 0; return Promise.resolve(r); } };
      Object.defineProperty(chrome, 'tabs', { value: tabs, configurable: true });
    })();`
  }, popSession);
  await cdp.send('Page.navigate', { url: 'chrome-extension://' + extId + '/popup/index.html' }, popSession);
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: 368, height: 600, deviceScaleFactor: 2, mobile: false }, popSession);
  await sleep(2000);

  const m = await evalIn(popSession, `(() => {
    const main = document.querySelector('main');
    const footer = document.querySelector('footer');
    const rules = document.querySelectorAll('#rules > li');
    const fb = footer.getBoundingClientRect();
    return {
      rules: rules.length,
      viewportH: innerHeight,
      bodyH: document.body.getBoundingClientRect().height,
      mainScrollH: main.scrollHeight,
      mainClientH: main.clientHeight,
      mainScrollable: main.scrollHeight > main.clientHeight,
      footerBottom: Math.round(fb.bottom),
      footerVisible: fb.bottom <= innerHeight + 1 && fb.top >= 0,
      pageScrollable: document.documentElement.scrollHeight > innerHeight
    };
  })()`);
  console.log('布局测量:', JSON.stringify(m, null, 2));

  const res = await cdp.send('Page.captureScreenshot', { format: 'png' }, popSession);
  fs.writeFileSync(path.join(OUT, 'popup-scroll-top.png'), Buffer.from(res.data, 'base64'));

  await evalIn(popSession, `(() => { const m = document.querySelector('main'); m.scrollTop = m.scrollHeight; return m.scrollTop; })()`);
  await sleep(400);
  const res2 = await cdp.send('Page.captureScreenshot', { format: 'png' }, popSession);
  fs.writeFileSync(path.join(OUT, 'popup-scroll-bottom.png'), Buffer.from(res2.data, 'base64'));

  const after = await evalIn(popSession, `(() => {
    const fb = document.querySelector('footer').getBoundingClientRect();
    return { footerBottom: Math.round(fb.bottom), footerVisible: fb.bottom <= innerHeight + 1 };
  })()`);
  console.log('滚动到底后页脚:', JSON.stringify(after));

  const ok = m.footerVisible && m.mainScrollable && !m.pageScrollable && after.footerVisible;
  console.log(ok ? 'PASS 弹窗主体内部滚动，页脚始终可见' : 'FAIL 弹窗滚动/页脚异常');

  cdp.close();
  chrome.kill();
  await sleep(400);
  fs.rmSync(WORK, { recursive: true, force: true });
  if (!ok) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
