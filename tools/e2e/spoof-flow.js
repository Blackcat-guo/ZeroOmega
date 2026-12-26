'use strict';
// 验证伪装是否真的注入到页面：时区、语言、Geolocation、反指纹，以及弹窗宽度。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const OUT = path.join(ROOT, 'tools', 'e2e', 'shots');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-spoof-'));
const PROFILE = path.join(WORK, 'profile');
const PORT = 19430;
const PORT_SITE = 18095;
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
  fs.mkdirSync(OUT, { recursive: true });

  let lastHeaders = null;
  const server = http.createServer((req, res) => {
    lastHeaders = req.headers;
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

  // 侧栏导航存在且分组齐全
  const nav = await evalIn(optSession, `(() => ({
    items: Array.from(document.querySelectorAll('.nav-item')).map(b => b.getAttribute('data-pane')),
    panes: Array.from(document.querySelectorAll('.pane')).map(p => p.id),
    hasV2ray: /v2ray/i.test(document.body.innerText)
  }))()`);
  check('左侧导航含全部 8 个分组', nav.items.length === 8, nav.items.join(','));
  check('每个导航项都有对应内容面板',
    nav.items.every((n) => nav.panes.includes('pane-' + n)), nav.panes.join(','));
  check('界面已移除 v2rayNG 预设', nav.hasV2ray === false);

  // 配置伪装：东京 + JST + 日语
  await callBg('setGeoSpoofConfig', { enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 15, tzOffset: 9 });
  await callBg('setSignalSpoofConfig', {
    localeEnabled: true, locale: 'ja-JP', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true
  });
  await sleep(600);

  // 打开真实网页，检查注入效果
  const { targetId: pageTarget } = await cdp.send('Target.createTarget', {
    url: 'http://site-a.localtest.me:' + PORT_SITE + '/probe'
  });
  const pageSession = await attach(pageTarget);
  await sleep(2000);

  const probe = await evalIn(pageSession, `(async () => {
    const tzo = new Date().getTimezoneOffset();
    const lang = navigator.language;
    const langs = navigator.languages;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const loc = Intl.DateTimeFormat().resolvedOptions().locale;
    let coords = null;
    try {
      coords = await new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
          () => resolve(null), { timeout: 2000 });
      });
    } catch (e) { coords = null; }
    let perm = null;
    try { perm = (await navigator.permissions.query({name: 'geolocation'})).state; } catch (e) {}
    const masked = /\\[native code\\]/.test(Date.prototype.getHours.toString());
    const fmtHour = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false }).format(new Date(0));
    return { tzo, lang, langs, tz, loc, coords, perm, masked, fmtHour };
  })()`);
  console.log('页面探测:', JSON.stringify(probe));

  check('时区偏移被伪装为 UTC+9', probe.tzo === -540, 'getTimezoneOffset=' + probe.tzo);
  check('Intl 时区被伪装', probe.tz === 'Etc/GMT-9', 'timeZone=' + probe.tz);
  check('Intl 实际格式化也按 UTC+9（不只看 resolvedOptions）', String(probe.fmtHour).indexOf('09') === 0, 'hour=' + probe.fmtHour);
  check('navigator.language 被伪装', probe.lang === 'ja-JP', 'language=' + probe.lang);
  check('navigator.languages 同步', Array.isArray(probe.langs) && probe.langs[0] === 'ja-JP',
    'languages=' + JSON.stringify(probe.langs));
  check('Intl locale 被伪装', probe.loc === 'ja-JP', 'locale=' + probe.loc);
  check('Geolocation 返回伪装坐标',
    !!probe.coords && Math.abs(probe.coords.lat - 35.6762) < 0.001 &&
    Math.abs(probe.coords.lng - 139.6503) < 0.001,
    JSON.stringify(probe.coords));
  check('权限查询返回 granted', probe.perm === 'granted', 'state=' + probe.perm);
  check('被覆盖的函数伪装为 [native code]', probe.masked === true);

  // Accept-Language 请求头
  await sleep(300);
  const al = lastHeaders ? lastHeaders['accept-language'] : null;
  check('Accept-Language 请求头被改写', typeof al === 'string' && al.indexOf('ja-JP') === 0, 'value=' + al);

  // 弹窗宽度不再塌陷
  const { targetId: popTab } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const popSession = await attach(popTab);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const tabs = { query: (q, cb) => { const r = [{ id: 1, url: 'https://github.com/x/y', active: true }]; cb ? cb(r) : 0; return Promise.resolve(r); } };
      Object.defineProperty(chrome, 'tabs', { value: tabs, configurable: true });
    })();`
  }, popSession);
  await cdp.send('Page.navigate', { url: 'chrome-extension://' + extId + '/popup/index.html' }, popSession);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 368, height: 600, deviceScaleFactor: 2, mobile: false }, popSession);
  await sleep(1800);
  const pop = await evalIn(popSession, `(() => {
    const b = document.body.getBoundingClientRect();
    const h = document.getElementById('site-host');
    return { w: Math.round(b.width), h: Math.round(b.height), host: h ? h.textContent : null,
             overflowX: document.documentElement.scrollWidth > innerWidth + 1 };
  })()`);
  check('弹窗宽度正常（不再塌陷）', pop.w >= 360, 'width=' + pop.w + ' height=' + pop.h);
  check('弹窗无横向溢出', pop.overflowX === false);
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, popSession);
  fs.writeFileSync(path.join(OUT, 'popup-fixed.png'), Buffer.from(shot.data, 'base64'));

  // 选项页各分组截图：后台标签不会渲染，先激活再截。
  await cdp.send('Target.activateTarget', { targetId: optTarget });
  await sleep(600);
  const shoot = async (session, file) => {
    try {
      const s = await cdp.send('Page.captureScreenshot', { format: 'png' }, session);
      fs.writeFileSync(path.join(OUT, file), Buffer.from(s.data, 'base64'));
      return true;
    } catch (e) {
      console.log('截图跳过 ' + file + ': ' + e.message);
      return false;
    }
  };

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 2, mobile: false }, optSession);
  await sleep(500);
  // 首次打开会显示引导弹窗：先验证其表面不透明（半透明会让下层文字透出），截图后点「跳过引导」再截各面板。
  const onboard = await evalIn(optSession, `(() => {
    const d = document.getElementById('onboarding-dialog');
    if (!d) return null;
    const open = d.hasAttribute('open');
    const cs = getComputedStyle(d);
    return { open, bg: cs.backgroundColor, radius: cs.borderRadius };
  })()`);
  if (onboard && onboard.open) {
    check('引导弹窗为不透明表面（不下层透字）', /^rgb/.test(onboard.bg) && !/rgba|transparent/.test(onboard.bg), onboard.bg + ' / ' + onboard.radius);
    await shoot(optSession, 'onboarding.png');
    await evalIn(optSession, `(() => { const b = document.getElementById('onboarding-skip'); if (b) b.click(); return true; })()`);
    await sleep(350);
  }
  const desktopLayout = await evalIn(optSession, `(() => {
    const content = document.querySelector('.content');
    const h2 = document.querySelector('.pane:not([hidden]) .pane-head h2');
    const cs = getComputedStyle(h2);
    return {
      docScrolls: document.documentElement.scrollHeight > innerHeight + 1,
      contentOverflowY: getComputedStyle(content).overflowY,
      htmlOverflowY: getComputedStyle(document.documentElement).overflowY,
      bodyOverflowY: getComputedStyle(document.body).overflowY,
      docScrollHeight: document.documentElement.scrollHeight,
      innerHeight,
      h2Outline: cs.outlineStyle + ' ' + cs.outlineWidth,
      h2Active: document.activeElement === h2,
      contentCardBg: getComputedStyle(document.querySelector('.card')).backgroundColor
    };
  })()`);
  check('桌面端只有右侧内容区滚动（无外层第二条滚动条）', desktopLayout.htmlOverflowY === 'hidden' && desktopLayout.bodyOverflowY === 'hidden' && desktopLayout.contentOverflowY === 'auto',
    'html=' + desktopLayout.htmlOverflowY + ' body=' + desktopLayout.bodyOverflowY + ' content=' + desktopLayout.contentOverflowY + ' docScrollHeight=' + desktopLayout.docScrollHeight + ' innerHeight=' + desktopLayout.innerHeight);
  check('面板标题无蓝色焦点大框（仍保留读屏聚焦）', !/solid/.test(desktopLayout.h2Outline), 'outline=' + desktopLayout.h2Outline);
  check('内容卡片使用不透明表面', /^rgb\(/.test(desktopLayout.contentCardBg), desktopLayout.contentCardBg);
  for (const pane of ['general', 'servers', 'rules', 'location', 'signals']) {
    await evalIn(optSession, `(() => {
      document.querySelector('.nav-item[data-pane="${pane}"]').click();
      return true;
    })()`);
    await sleep(500);
    await shoot(optSession, 'pane-' + pane + '.png');
  }
  // 窄屏
  await evalIn(optSession, `(() => { document.querySelector('.nav-item[data-pane="general"]').click(); return true; })()`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 800, deviceScaleFactor: 2, mobile: false }, optSession);
  await sleep(700);
  await shoot(optSession, 'pane-narrow.png');
  const narrowLayout = await evalIn(optSession, `(() => {
    const content = document.querySelector('.content');
    return {
      contentOverflowY: getComputedStyle(content).overflowY,
      bodyOverflowY: getComputedStyle(document.body).overflowY,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1
    };
  })()`);
  check('窄屏整页单滚动且无横向溢出', narrowLayout.contentOverflowY === 'visible' && narrowLayout.bodyOverflowY === 'visible' && narrowLayout.horizontalOverflow === false,
    'content=' + narrowLayout.contentOverflowY + ' body=' + narrowLayout.bodyOverflowY + ' overflowX=' + narrowLayout.horizontalOverflow);

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + '='.repeat(50));
  console.log('通过 ' + (results.length - failed.length) + '/' + results.length);

  cdp.close();
  chrome.kill();
  server.close();
  await sleep(400);
  fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
