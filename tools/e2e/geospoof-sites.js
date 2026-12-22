'use strict';
// GeoSpoof 站点级能力：每站点位置（per-site locations）与作用范围（scopeMode）。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-geosites-'));
const PROFILE = path.join(WORK, 'profile');
const PORT = 19440;
const PORT_SITE = 18096;
const CHROME = process.env.CHROME_PATH ||
  path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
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
    res.end('<!doctype html><meta charset="utf-8"><title>probe</title><p>probe</p>');
  });
  await new Promise((r) => server.listen(PORT_SITE, '127.0.0.1', r));

  const chrome = spawn(CHROME, [
    '--user-data-dir=' + PROFILE,
    '--remote-debugging-port=' + PORT,
    '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-extension-debugging',
    '--headless=new', 'about:blank'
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
  await sleep(2500);

  const { targetId: optTarget } = await cdp.send('Target.createTarget', {
    url: 'chrome-extension://' + extId + '/options.html'
  });
  const { sessionId: optS } = await cdp.send('Target.attachToTarget', { targetId: optTarget, flatten: true });
  await cdp.send('Runtime.enable', {}, optS);
  await sleep(2000);

  const evalIn = async (session, expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const callBg = (method, ...args) => evalIn(optS, `new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({method: ${JSON.stringify(method)}, args: ${JSON.stringify(args)}}, (r) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (r === undefined) return reject(new Error('no reply'));
      if (r.error) return reject(new Error(r.error.reason || JSON.stringify(r.error)));
      resolve(r.result === undefined ? null : r.result);
    });
  })`);

  const probe = async (host) => {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'http://' + host + ':' + PORT_SITE + '/probe' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Runtime.enable', {}, sessionId);
    await sleep(1200);
    const out = await evalIn(sessionId, `(async () => {
      let coords = null;
      try {
        coords = await new Promise((resolve) => navigator.geolocation.getCurrentPosition(
          (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve(null), { timeout: 1500 }));
      } catch (e) {}
      return {
        tzo: new Date().getTimezoneOffset(),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        coords
      };
    })()`);
    await cdp.send('Target.closeTarget', { targetId });
    return out;
  };

  const base = { enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 15, tzOffset: 9 };

  // 1) 每站点位置：site-a 用纽约，site-b 用主位置（东京）
  await callBg('setGeoSpoofConfig', {
    ...base,
    scopeMode: 'all', scopeList: [],
    siteLocations: [{ patterns: ['site-a.localtest.me'], lat: 40.7128, lng: -74.006, accuracy: 25, tzOffset: -5, label: 'NY' }]
  });
  const a1 = await probe('site-a.localtest.me');
  const b1 = await probe('site-b.localtest.me');
  check('每站点位置：site-a 用纽约时区', a1.tzo === 300, 'tzo=' + a1.tzo);
  check('每站点位置：site-a 用纽约坐标', a1.coords && Math.round(a1.coords.lat * 1000) === 40713, JSON.stringify(a1.coords));
  check('每站点位置：site-b 仍是主位置（东京）', b1.tzo === -540, 'tzo=' + b1.tzo);
  check('每站点位置：site-b 坐标是主位置', b1.coords && Math.round(b1.coords.lat * 1000) === 35676, JSON.stringify(b1.coords));

  // 2) scopeMode denylist：site-b 在名单 → 不伪装
  await callBg('setGeoSpoofConfig', { ...base, scopeMode: 'denylist', scopeList: ['site-b.localtest.me'], siteLocations: [] });
  const a2 = await probe('site-a.localtest.me');
  const b2 = await probe('site-b.localtest.me');
  check('denylist 内站点不伪装', b2.tzo !== -540 && b2.tz !== 'Etc/GMT-9', 'tzo=' + b2.tzo + ' tz=' + b2.tz);
  check('denylist 外站点仍伪装', a2.tzo === -540, 'tzo=' + a2.tzo);

  // 3) scopeMode allowlist：只有 site-a
  await callBg('setGeoSpoofConfig', { ...base, scopeMode: 'allowlist', scopeList: ['site-a.localtest.me'], siteLocations: [] });
  const a3 = await probe('site-a.localtest.me');
  const b3 = await probe('site-b.localtest.me');
  check('allowlist 内站点伪装', a3.tzo === -540, 'tzo=' + a3.tzo);
  check('allowlist 外站点不伪装', b3.tzo !== -540, 'tzo=' + b3.tzo);

  // 4) 恢复默认
  await callBg('setGeoSpoofConfig', { ...base, scopeMode: 'all', scopeList: [], siteLocations: [] });

  const failed = results.filter((r) => !r.ok);
  console.log('\n通过 ' + (results.length - failed.length) + '/' + results.length);

  cdp.close();
  chrome.kill();
  server.close();
  await sleep(400);
  fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
