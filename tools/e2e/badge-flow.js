'use strict';
// t10 P1-X01 端到端：GeoSpoof 协调器驱动的 badge 背景色 / badgeText / title。
// 从 options 扩展页用 chrome.action.get*({tabId}) 读真实 Chrome 的最终值：
//   - 生效（收到 geoSpoofInjected 回执）→ 绿 [52,199,89,255]，title 含「GeoSpoof：生效」
//   - 出范围（allowlist 未命中）→ 灰蓝 [91,112,131,255]，title 含「不在作用范围」
//   - 注入未确认（页面 CSP 阻止 geospoof-page.js 加载，无回执）→ 橙 [255,149,0,255]
//   - -showResultProfileOnActionBadgeText 开 → 结果 profile 名前 4 字符进 badgeText
// 依赖 dist-chrome（先 npm run build:chrome）。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-badge-'));
const PROFILE = path.join(WORK, 'profile');
const PORT = 19431;
const PORT_SITE = 18096;
const CHROME = process.env.CHROME_PATH ||
  path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};
const GREEN = [52, 199, 89, 255];
const GREY = [91, 112, 131, 255];
const ORANGE = [255, 149, 0, 255];
const same = (a, b) => Array.isArray(a) && a.length === 4 && a.every((v, i) => v === b[i]);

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
    if (req.url && req.url.indexOf('/csp') === 0) {
      // 页面 CSP 禁止一切脚本：内容脚本世界仍运行，但它注入页面的 geospoof-page.js 被拦，
      // 不会产生 geoSpoofInjected 回执 → 协调器保持「注入未确认」（橙）。
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "script-src 'none'",
      });
      res.end('<!doctype html><meta charset="utf-8"><title>csp</title><p id="ok">csp</p>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><meta charset="utf-8"><title>probe</title><p id="ok">probe</p>');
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

  let cdp = null;
  try {
    let version = null;
    for (let i = 0; i < 80; i++) {
      await sleep(250);
      try { version = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); break; } catch (e) {}
    }
    if (!version) throw new Error('Chrome CDP not reachable');
    cdp = new CDP(version.webSocketDebuggerUrl);
    await cdp.connect();
    const loaded = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
    const extId = loaded.id;
    await sleep(2500);

    const attach = async (targetId, withPage) => {
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      if (withPage !== false) await cdp.send('Page.enable', {}, sessionId);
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

    const openTab = async (url) => {
      const { targetId } = await cdp.send('Target.createTarget', { url });
      const session = await attach(targetId);
      return { targetId, session };
    };
    const findTabId = async (marker) => evalIn(optSession, `new Promise((resolve) => {
      chrome.tabs.query({}, (tabs) => {
        const hit = tabs.filter((t) => (t.url || '').indexOf(${JSON.stringify(marker)}) >= 0)
          .sort((a, b) => (b.id || 0) - (a.id || 0))[0];
        resolve(hit ? hit.id : null);
      });
    })`);
    const readAction = (tabId) => evalIn(optSession, `new Promise((resolve) => {
      const tabId = ${JSON.stringify(tabId)};
      const out = {};
      chrome.action.getBadgeBackgroundColor({ tabId }, (c) => {
        out.color = c;
        chrome.action.getBadgeText({ tabId }, (t) => {
          out.text = t;
          chrome.action.getTitle({ tabId }, (ti) => { out.title = ti; resolve(out); });
        });
      });
    })`);
    const waitAction = async (tabId, pred, ms) => {
      const t0 = Date.now();
      let last = null;
      while (Date.now() - t0 < (ms || 9000)) {
        try { last = await readAction(tabId); if (pred(last)) return last; } catch (e) {}
        await sleep(200);
      }
      return last;
    };
    const setGeo = (extra) => callBg('setGeoSpoofConfig', Object.assign({
      enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 15, tzOffset: 9
    }, extra || {}));

    // 基线：GeoSpoof 未启用时 ZeroOmega 自己的颜色（系统代理 profile 色，可能恰好与 GeoSpoof 橙同值）
    await callBg('setGeoSpoofConfig', { enabled: false });
    await callBg('setSignalSpoofConfig', {
      localeEnabled: true, locale: 'ja-JP', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true
    });
    const tabBase = await openTab('http://site-b.localtest.me:' + PORT_SITE + '/probe');
    await sleep(1800);
    const tabBaseId = await findTabId('site-b.localtest.me');
    const baseState = await waitAction(tabBaseId, (s) => !!s.color && typeof s.text === 'string', 6000);
    check('基线（GeoSpoof 关）：title 不含 GeoSpoof 状态行', !!baseState && !/GeoSpoof：/.test(baseState.title || ''), baseState && baseState.title);

    await setGeo({ scopeMode: 'allowlist', scopeList: ['*.localtest.me'] });
    await sleep(500);

    // ---------- 1) 生效：绿 ----------
    const tabA = await openTab('http://site-a.localtest.me:' + PORT_SITE + '/probe');
    await sleep(1200);
    const tabAId = await findTabId('/probe');
    let a = await waitAction(tabAId, (s) => same(s.color, GREEN) && /GeoSpoof：生效/.test(s.title || ''), 9000);
    check('生效页 badge 背景色 = 绿 [52,199,89,255]', !!a && same(a.color, GREEN), JSON.stringify(a && a.color));
    check('生效页 title 含「GeoSpoof：生效（35.676200, 139.650300 · UTC+9）」',
      !!a && /GeoSpoof：生效（35\.676200, 139\.650300 · UTC\+9）/.test(a.title || ''), a && a.title);
    check('生效页 badgeText 默认空（结果名开关关）', !!a && a.text === '', JSON.stringify(a && a.text));

    // ---------- 2) -showResultProfileOnActionBadgeText 开：结果名前 4 字符进 badgeText ----------
    const before = await callBg('getGeneralSettings');
    await callBg('setGeneralSettings', Object.assign({}, before, { showResultProfileOnActionBadgeText: true }));
    await cdp.send('Page.reload', {}, tabA.session);
    const a2 = await waitAction(tabAId, (s) => same(s.color, GREEN) && typeof s.text === 'string' && s.text.length > 0, 9000);
    check('结果名开关开：badgeText 为 profile 名前 4 字符（非空、≤4、非 #/数字）',
      !!a2 && a2.text.length > 0 && a2.text.length <= 4 && !/^(#|[0-9]+)$/.test(a2.text),
      JSON.stringify(a2 && a2.text));
    check('结果名开关开：背景色仍为 GeoSpoof 绿且 text 归 ZeroOmega', !!a2 && same(a2.color, GREEN), JSON.stringify(a2 && a2.color));
    check('结果名开关开：title 仍含「GeoSpoof：生效」', !!a2 && /GeoSpoof：生效/.test(a2.title || ''), a2 && a2.title);
    await callBg('setGeneralSettings', Object.assign({}, before, { showResultProfileOnActionBadgeText: false }));

    // ---------- 3) 出范围：灰蓝 ----------
    await setGeo({ scopeMode: 'allowlist', scopeList: ['*.example.invalid'] });
    const tabB = await openTab('http://site-b.localtest.me:' + PORT_SITE + '/probe');
    await sleep(1200);
    const tabBId = await findTabId('site-b.localtest.me');
    const b = await waitAction(tabBId, (s) => same(s.color, GREY), 9000);
    check('出范围页 badge 背景色 = 灰蓝 [91,112,131,255]', !!b && same(b.color, GREY), JSON.stringify(b && b.color));
    check('出范围页 title 含「GeoSpoof：不在作用范围」', !!b && /GeoSpoof：不在作用范围/.test(b.title || ''), b && b.title);
    check('出范围页 badgeText 为空（ZeroOmega 无错误/无结果名）', !!b && b.text === '', JSON.stringify(b && b.text));

    // ---------- 4) 注入未确认：橙（CSP 阻止页面脚本加载 → 无回执） ----------
    await setGeo({ scopeMode: 'allowlist', scopeList: ['*.localtest.me'] });
    // 先在 about:blank 上挂好 Network.setBlockedURLs 再导航：geospoof-page.js 请求被拦 →
    // 页面脚本加载失败 → 内容脚本不发 geoSpoofInjected 回执 → 协调器停在「注入未确认」（橙）。
    const tabC = await openTab('about:blank');
    await cdp.send('Network.enable', {}, tabC.session);
    await cdp.send('Network.setBlockedURLs', { urls: ['*geospoof-page.js*'] }, tabC.session);
    await cdp.send('Page.navigate', { url: 'http://site-c.localtest.me:' + PORT_SITE + '/csp' }, tabC.session);
    await sleep(2500);
    const tabCId = await findTabId('site-c.localtest.me');
    const c = await waitAction(tabCId, (s) => same(s.color, ORANGE), 9000);
    check('注入未确认页 badge 背景色 = 橙 [255,149,0,255]', !!c && same(c.color, ORANGE), JSON.stringify(c && c.color));
    check('注入未确认页 title 含「GeoSpoof：注入未确认」', !!c && /GeoSpoof：注入未确认/.test(c.title || ''), c && c.title);
    check('注入未确认页 badgeText 为空', !!c && c.text === '', JSON.stringify(c && c.text));

    // ---------- 5) 总关：颜色通道交还（不再写 GeoSpoof 三色），title 不再追加状态行 ----------
    await callBg('setGeoSpoofConfig', { enabled: false });
    await sleep(600);
    const cOff = await readAction(tabCId);
    check('总关后不再显示 GeoSpoof 状态行', !!cOff && !/GeoSpoof：/.test(cOff.title || ''), cOff && cOff.title);
    check('总关后颜色回到 ZeroOmega 基线色（与 GeoSpoof 启用前相同）',
      !!cOff && !!baseState && same(cOff.color, baseState.color),
      JSON.stringify(cOff && cOff.color) + ' vs base ' + JSON.stringify(baseState && baseState.color));
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill(); } catch (e) {}
    try { server.close(); } catch (e) {}
    try { fs.rmSync(WORK, { recursive: true, force: true }); } catch (e) {}
  }

  const passed = results.filter((r) => r.ok).length;
  console.log('\n==================================================');
  console.log('通过 ' + passed + '/' + results.length);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((e) => { console.error('E2E ERROR', e && e.stack || e); process.exitCode = 1; });
