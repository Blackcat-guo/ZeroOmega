'use strict';
// P3-GEO-09 E2E：localeMode=match 时，navigator.language 由伪时区推断；
// 每站点位置时区不同 → 两个站点看到各自对应的语言，未命中站点回落全局伪时区。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-langmap-'));
const PROFILE = path.join(WORK, 'profile');
const PORT = 19440;
const PORT_SITE = 18097;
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
    res.end('<!doctype html><meta charset="utf-8"><title>lang probe</title><p>probe</p>');
  });
  await new Promise((r) => server.listen(PORT_SITE, '127.0.0.1', r));

  const chrome = spawn(CHROME, [
    '--user-data-dir=' + PROFILE,
    '--remote-debugging-port=' + PORT,
    '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-extension-debugging',
    '--headless=new',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let version = null;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    try { version = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); break; } catch (e) {}
  }
  if (!version) throw new Error('Chrome 未就绪');
  const cdp = new CDP(version.webSocketDebuggerUrl);
  await cdp.connect();
  const loaded = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
  const extId = loaded.id;
  await sleep(2500);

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

  // 全局伪时区 UTC+8（zh-CN）；两个站点位置分别东京（+9，ja-JP）与巴黎（+1，Europe/Paris，fr-FR）。
  await callBg('setGeoSpoofConfig', {
    enabled: true, lat: 31.2304, lng: 121.4737, accuracy: 25, tzOffset: 8,
    scopeMode: 'all', scopeList: [],
    siteLocations: [
      { patterns: ['jp.localtest.me'], lat: 35.6762, lng: 139.6503, accuracy: 20, tzOffset: 9, label: 'Tokyo' },
      { patterns: ['fr.localtest.me'], lat: 48.8566, lng: 2.3522, accuracy: 20, tzOffset: 1, label: 'Paris', timezone: 'Europe/Paris' }
    ]
  });
  await callBg('setSignalSpoofConfig', {
    localeMode: 'match', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true
  });
  await sleep(800);

  const probeSite = async (host) => {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'http://' + host + ':' + PORT_SITE + '/probe' });
    const session = await attach(targetId);
    const read = () => evalIn(session, `(() => ({
      lang: navigator.language,
      langs: Array.from(navigator.languages || []),
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      tzo: new Date().getTimezoneOffset()
    }))()`);
    // 顺序跑多个 E2E 时 Service Worker 可能刚被回收，固定 1.8s 等待偶发不够：轮询到注入脚本已加载后再读。
    let out = null;
    for (let i = 0; i < 25; i++) {
      await sleep(300);
      const injected = await evalIn(session, `!!Array.from(document.scripts || []).find((s) => /page\\.js(?:\\?|$)/.test(s.src || ''))`);
      if (injected) { await sleep(350); out = await read(); break; }
      out = await read();
    }
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    return out;
  };

  const jp = await probeSite('jp.localtest.me');
  check('东京站点 navigator.language = ja-JP（match）', jp.lang === 'ja-JP', 'lang=' + jp.lang);
  check('东京站点 navigator.languages 同步', jp.langs[0] === 'ja-JP', JSON.stringify(jp.langs));
  check('东京站点 Intl 默认区域与语言一致', jp.locale === 'ja-JP', 'locale=' + jp.locale);
  check('东京站点时区仍为站点位置 +9', jp.tzo === -540, 'tzo=' + jp.tzo + ' tz=' + jp.tz);

  const fr = await probeSite('fr.localtest.me');
  check('巴黎站点 navigator.language = fr-FR（match + 站点位置）', fr.lang === 'fr-FR', 'lang=' + fr.lang);
  check('巴黎站点 Intl 默认区域与语言一致', fr.locale === 'fr-FR', 'locale=' + fr.locale);
  check('巴黎站点时区为站点位置 +1', fr.tzo === -60, 'tzo=' + fr.tzo + ' tz=' + fr.tz);

  const other = await probeSite('other.localtest.me');
  check('未命中站点回落全局伪时区（+8 → zh-CN）', other.lang === 'zh-CN', 'lang=' + other.lang);
  check('未命中站点时区为 +8', other.tzo === -480, 'tzo=' + other.tzo + ' tz=' + other.tz);

  // 切回 off：不再改写语言；切到 custom：手填标签生效（旧路径不回归）
  await callBg('setSignalSpoofConfig', { localeMode: 'off', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true });
  await sleep(500);
  // 扩展页注入不到 → navigator.language 即浏览器原生语言，用来对照 off 模式。
  const nativeLang = await evalIn(optSession, 'navigator.language');
  const off = await probeSite('jp.localtest.me');
  check('localeMode=off 时不改写语言（回到浏览器原生）', off.lang === nativeLang && nativeLang !== 'ja-JP',
    'lang=' + off.lang + ' native=' + nativeLang);

  await callBg('setSignalSpoofConfig', { localeMode: 'custom', localeEnabled: true, locale: 'de-DE', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true });
  await sleep(500);
  const custom = await probeSite('fr.localtest.me');
  check('custom 模式手填标签优先于站点时区', custom.lang === 'de-DE', 'lang=' + custom.lang);

  cdp.close();
  try { chrome.kill(); } catch (e) {}
  server.close();
  const passed = results.filter((r) => r.ok).length;
  console.log('\n==================================================');
  console.log('通过 ' + passed + '/' + results.length);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
