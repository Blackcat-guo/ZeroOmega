'use strict';
// P2-GEO-01 E2E：真实 Chrome 中启用引擎级时区，断言 chrome.debugger.getTargets() 的 attached 状态，
// 并验证 allowlist 范围外 detach 与关闭后全部 detach。无网络访问（仅本地探测站点）。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-geo-debugger-'));
const PROFILE = path.join(WORK, 'profile');
const PORT = 19441;
const PORT_SITE = 18096;
const CHROME = process.env.CHROME_PATH || path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};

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
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><meta charset="utf-8"><title>geo-debugger-probe</title><p>probe</p>');
  });
  await new Promise((r) => server.listen(PORT_SITE, '127.0.0.1', r));
  const chrome = spawn(CHROME, [
    '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT,
    '--no-first-run', '--no-default-browser-check', '--enable-unsafe-extension-debugging',
    '--headless=new', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let version = null;
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      try { version = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); break; } catch (e) {}
    }
    if (!version) throw new Error('Chrome CDP not ready');
    const cdp = new CDP(version.webSocketDebuggerUrl);
    await cdp.connect();
    const loaded = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
    const extId = loaded.id;
    await sleep(2500);
    const attach = async (targetId) => {
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Runtime.enable', {}, sessionId);
      return sessionId;
    };
    const evalIn = async (session, expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const { targetId: optTarget } = await cdp.send('Target.createTarget', { url: 'chrome-extension://' + extId + '/options.html' });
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
    const readAttached = async () => {
      const status = await callBg('getGeoDebuggerStatus');
      const tab = await evalIn(optSession, `new Promise((resolve) => chrome.tabs.query({}, (ts) => { const t = (ts || []).find(x => String(x.url || '').indexOf('localtest.me') >= 0); resolve(t ? {id: t.id, url: t.url} : null); }))`);
      return {status, tab};
    };
    const hasProbe = (r) => !!(r.tab && r.status && Array.isArray(r.status.attachedTabIds) && r.status.attachedTabIds.includes(r.tab.id));
    const save = async (patch) => callBg('setGeoSpoofConfig', Object.assign({}, await callBg('getGeoSpoofConfig'), patch));

    await save({ enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 15, tzOffset: 9, scopeMode: 'all', scopeList: [], siteLocations: [], debuggerModeEnabled: true });
    await sleep(500);
    const { targetId: pageTarget } = await cdp.send('Target.createTarget', { url: 'http://site-a.localtest.me:' + PORT_SITE + '/probe' });
    const pageSession = await attach(pageTarget);
    await sleep(2500);
    const attachedOn = await readAttached();
    check('启用后探测标签页已由扩展 debugger 附着', hasProbe(attachedOn), JSON.stringify(attachedOn));
    const probe = await evalIn(pageSession, `({ tzo: new Date().getTimezoneOffset(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone, nativeOffset: /\\[native code\\]/.test(Function.prototype.toString.call(Date.prototype.getTimezoneOffset)) })`);
    check('启用后页面时区为目标 UTC+9，且 Date 偏移由引擎原生提供（注入层让位）', probe.tzo === -540 && probe.tz === 'Etc/GMT-9' && probe.nativeOffset === true, JSON.stringify(probe));

    // allowlist 范围外：该标签不再符合条件，应 detach。
    await save({ scopeMode: 'allowlist', scopeList: ['only.example'] });
    await sleep(1200);
    const attachedOut = await readAttached();
    check('作用域外标签 attached=false（已 detach）', attachedOut.status.enabled === true && !hasProbe(attachedOut), JSON.stringify(attachedOut));

    // 回到 all 应重新 attach，然后关闭 debugger 模式应全部 detach。
    await save({ scopeMode: 'all', scopeList: [] });
    await sleep(1500);
    const attachedAgain = await readAttached();
    check('恢复作用域后重新 attached=true', hasProbe(attachedAgain), JSON.stringify(attachedAgain));
    await save({ debuggerModeEnabled: false });
    await sleep(1500);
    const attachedOff = await readAttached();
    check('关闭引擎级时区后 attached=false（全部 detach）', attachedOff.status.enabled === false && attachedOff.status.attachedTabIds.length === 0, JSON.stringify(attachedOff));

    const failed = results.filter((r) => !r.ok);
    console.log('\n' + '='.repeat(50));
    console.log('通过 ' + (results.length - failed.length) + '/' + results.length);
    cdp.close();
    process.exitCode = failed.length ? 1 : 0;
  } finally {
    try { chrome.kill(); } catch (e) {}
    server.close();
    await sleep(400);
    try { fs.rmSync(WORK, { recursive: true, force: true }); } catch (e) {}
  }
}
main().catch((e) => { console.error(e); process.exit(2); });
