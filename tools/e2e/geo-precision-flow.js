'use strict';
// P3-GEO-01 E2E：真实 Chrome 中验证精度与位置随机化的确定性。
// 同一 hour bucket 两次打开同一站点，getCurrentPosition 返回完全相同的随机化坐标。
// 无网络访问（仅本地 127.0.0.1 站点；localtest.me 由本机 hosts 解析，与 spoof-flow 相同）。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-geo-precision-'));
const PROFILE = path.join(WORK, 'profile');
const PORT = 19443;
const PORT_SITE = 18097;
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
    res.end('<!doctype html><meta charset="utf-8"><title>geo-precision-probe</title><p>probe</p>');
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
    const save = async (patch) => callBg('setGeoSpoofConfig', Object.assign({}, await callBg('getGeoSpoofConfig'), patch));
    const openProbe = async () => {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'http://site-a.localtest.me:' + PORT_SITE + '/probe?id=' + Math.random() });
      const s = await attach(targetId);
      await sleep(2000);
      const pos = await evalIn(s, `(async () => {
        try {
          return await new Promise((resolve) => {
            navigator.geolocation.getCurrentPosition(
              (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
              (e) => resolve({ error: e && e.message || 'denied' }), { timeout: 3000 });
          });
        } catch (e) { return { error: String(e) }; }
      })()`);
      return { session: s, pos };
    };

    await save({
      enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 45, tzOffset: 9, scopeMode: 'all', scopeList: [], siteLocations: [],
      accuracySetting: { mode: 'auto' }, accuracySeed: 456, precisionSeed: 12345,
      locationPrecision: { mode: 'approximate', radiusMeters: 1000 }, precisionCadence: 'hour'
    });
    const cfg = await callBg('getGeoSpoofConfig');
    check('配置落盘：randomize 1000m + hour + auto', cfg.locationPrecision && cfg.locationPrecision.mode === 'approximate' && cfg.locationPrecision.radiusMeters === 1000 && cfg.precisionCadence === 'hour' && cfg.accuracySetting && cfg.accuracySetting.mode === 'auto', JSON.stringify({ lp: cfg.locationPrecision, pc: cfg.precisionCadence, as: cfg.accuracySetting }));

    const a = await openProbe();
    const b = await openProbe();
    console.log('首次坐标:', JSON.stringify(a.pos), '第二次坐标:', JSON.stringify(b.pos));
    check('两次加载 getCurrentPosition 均成功返回坐标', !!(a.pos && !a.pos.error && Number.isFinite(a.pos.lat) && Number.isFinite(a.pos.lng) && b.pos && !b.pos.error && Number.isFinite(b.pos.lat) && Number.isFinite(b.pos.lng)), JSON.stringify(a.pos) + ' / ' + JSON.stringify(b.pos));
    check('同一 bucket 两次加载坐标/精度一致（确定性；页面注入的 <1e-6 尾噪声不算差异）', !!a.pos && !!b.pos && Math.abs(a.pos.lat - b.pos.lat) < 1e-6 && Math.abs(a.pos.lng - b.pos.lng) < 1e-6 && a.pos.acc === b.pos.acc, JSON.stringify(a.pos) + ' vs ' + JSON.stringify(b.pos));
    check('位置已从原始坐标随机化（1000m 档）', !!a.pos && (Math.abs(a.pos.lat - 35.6762) > 1e-7 || Math.abs(a.pos.lng - 139.6503) > 1e-7), JSON.stringify(a.pos));
    check('auto 精度落在桌面档位 [35,100] 且为 0.1m 网格', !!a.pos && a.pos.acc >= 35 && a.pos.acc <= 100 && Math.round(a.pos.acc * 10) / 10 === a.pos.acc, 'acc=' + (a.pos && a.pos.acc));

    // 关闭随机化（exact）后回到原始点，精度 fixed 25。
    await save({ locationPrecision: { mode: 'exact' }, accuracySetting: { mode: 'fixed', meters: 25 } });
    await sleep(300);
    const c = await openProbe();
    check('exact + fixed 25：坐标回到原始点（仅注入层噪声）且精度=25', !!c.pos && !c.pos.error && Math.abs(c.pos.lat - 35.6762) < 0.001 && Math.abs(c.pos.lng - 139.6503) < 0.001 && c.pos.acc === 25, JSON.stringify(c.pos));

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
