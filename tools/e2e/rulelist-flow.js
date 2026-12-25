'use strict';
// t7 E2E：在真实 Chrome 中加载 dist-chrome，用选项页真实点击验证 B1–B3 关键路径（代理保存 / 常规开关 / 精度卡片 / 语言校验 / 关于页）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-t7-'));
const PROFILE = path.join(WORK, 'profile');
const PORT = 19437;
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
  const chrome = spawn(CHROME, [
    '--user-data-dir=' + PROFILE,
    '--remote-debugging-port=' + PORT,
    '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-extension-debugging',
    '--headless=new',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let version = null;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    try { version = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); break; } catch (e) {}
  }
  if (!version) throw new Error('Chrome DevTools endpoint not reachable');
  const cdp = new CDP(version.webSocketDebuggerUrl);
  await cdp.connect();
  const loaded = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
  const extId = loaded.id;
  await sleep(2500);

  const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome-extension://' + extId + '/options.html' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  const evalIn = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
    return r.result.value;
  };
  const callBg = (method, ...args) => evalIn(`new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({method: ${JSON.stringify(method)}, args: ${JSON.stringify(args)}}, (r) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (r === undefined) return reject(new Error('no reply'));
      if (r.error) return reject(new Error(r.error.reason || JSON.stringify(r.error)));
      resolve(r.result === undefined ? null : r.result);
    });
  })`);
  const waitFor = async (expr, label, timeout) => {
    const started = Date.now();
    for (;;) {
      try { if (await evalIn(expr)) return true; } catch (e) {}
      if (Date.now() - started > (timeout || 6000)) return false;
      await sleep(100);
    }
  };

  try {
    for (let i = 0; i < 60; i++) {
      try { await callBg('getAll'); break; } catch (e) { await sleep(250); }
    }
    const ready = await waitFor(`document.getElementById('global-profile').options.length > 0`, 'init');
    check('选项页初始化完成（全局代理下拉已填充）', ready === true);

    // ---- B1：新建 SOCKS5 代理，关闭 proxyDNS，保存并从后台回读 ----
    await evalIn(`document.querySelector('.nav-item[data-pane="servers"]').click()`);
    await sleep(200);
    await evalIn(`(() => {
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); };
      set('profile-name', 'e2e-t7-socks');
      set('profile-scheme', 'socks5');
      set('profile-host', '127.0.0.1');
      set('profile-port', '1080');
      document.getElementById('proxy-dns').checked = false;
      document.getElementById('profile-save').click();
    })()`);
    const savedProxy = await waitFor(`document.getElementById('profile-msg').textContent.indexOf('已添加 e2e-t7-socks') >= 0`, 'save proxy');
    check('B1 新建代理保存成功提示', savedProxy === true);
    const all1 = await callBg('getAll');
    const created = all1['+e2e-t7-socks'];
    check('B1 proxyDNS=false 写入固定代理', !!created && created.proxyDNS === false && created.fallbackProxy && created.fallbackProxy.scheme === 'socks5' && created.fallbackProxy.port === 1080,
      created ? JSON.stringify({ proxyDNS: created.proxyDNS, scheme: created.fallbackProxy && created.fallbackProxy.scheme, port: created.fallbackProxy && created.fallbackProxy.port }) : 'missing');
    check('B1 新代理出现在情景模式列表', await evalIn(`Array.from(document.querySelectorAll('#profile-list .profile-item')).some(li => li.textContent.indexOf('e2e-t7-socks') >= 0)`));

    // 保留名 __ 被前端拒绝
    await evalIn(`(() => {
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', {bubbles:true})); };
      set('profile-name', '__e2e-reserved'); set('profile-host', '1.1.1.1'); set('profile-port', '8080');
      document.getElementById('profile-save').click();
    })()`);
    const reservedRejected = await waitFor(`/两个下划线/.test(document.getElementById('profile-msg').textContent)`, 'reserved name');
    check('B1 __ 保留名前缀被拒绝并提示', reservedRejected === true);
    const allReserved = await callBg('getAll');
    check('B1 保留名未写入配置', !allReserved['+__e2e-reserved']);

    // ---- B2：常规页三个开关写入 ----
    await evalIn(`document.querySelector('.nav-item[data-pane="general"]').click()`);
    await sleep(200);
    await evalIn(`(() => { const el = document.getElementById('enable-quick-switch'); el.checked = true; el.dispatchEvent(new Event('change', {bubbles:true})); })()`);
    await sleep(500);
    const all2 = await callBg('getAll');
    check('B2 enableQuickSwitch 写入 -enableQuickSwitch', all2['-enableQuickSwitch'] === true, String(all2['-enableQuickSwitch']));
    await evalIn(`(() => { const el = document.getElementById('show-inspect-menu'); el.checked = false; el.dispatchEvent(new Event('change', {bubbles:true})); })()`);
    await sleep(500);
    const all3 = await callBg('getAll');
    check('B2 showInspectMenu=false 写入 -showInspectMenu', all3['-showInspectMenu'] === false, String(all3['-showInspectMenu']));

    // ---- B3：精度卡片保存并从后台回读 ----
    await evalIn(`document.querySelector('.nav-item[data-pane="location"]').click()`);
    await sleep(300);
    const precisionReady = await waitFor(`document.getElementById('geo-precision-summary').textContent.indexOf('位置精度') >= 0`, 'precision ui');
    check('B3 精度卡片已渲染并带摘要', precisionReady === true);
    await evalIn(`(() => {
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('change', {bubbles:true})); };
      set('geo-location-precision', '2km'); set('geo-precision-cadence', 'hour'); set('geo-accuracy-mode', 'fixed');
      document.getElementById('geo-accuracy-value').value = '30';
      document.getElementById('geo-save').click();
    })()`);
    const geoSaved = await waitFor(`/已保存/.test(document.getElementById('geo-msg').textContent) && document.getElementById('geo-msg').className.indexOf('err') < 0`, 'geo save');
    check('B3 精度设置保存成功', geoSaved === true, await evalIn(`document.getElementById('geo-msg').textContent`));
    const all4 = await callBg('getAll');
    const geo = all4.geoSpoof || {};
    check('B3 后台回读 locationPrecision=2km', geo.locationPrecision && geo.locationPrecision.mode === 'approximate' && geo.locationPrecision.radiusMeters === 2000, JSON.stringify(geo.locationPrecision));
    check('B3 后台回读 precisionCadence=hour', geo.precisionCadence === 'hour', String(geo.precisionCadence));
    check('B3 后台回读 accuracySetting fixed 30m', geo.accuracySetting && geo.accuracySetting.mode === 'fixed' && geo.accuracySetting.meters === 30, JSON.stringify(geo.accuracySetting));
    const summaryText = await evalIn(`document.getElementById('geo-precision-summary').textContent`);
    check('B3 摘要同步显示固定 30 米', /固定 30 米/.test(summaryText), summaryText);

    // ---- B3：语言标签前端校验 ----
    await evalIn(`document.querySelector('.nav-item[data-pane="signals"]').click()`);
    await sleep(300);
    await evalIn(`(() => {
      document.getElementById('locale-enabled').checked = true;
      const mode = document.getElementById('locale-mode'); mode.value = 'custom'; mode.dispatchEvent(new Event('change', {bubbles:true}));
      document.getElementById('locale-value').value = 'not a locale!';
      document.getElementById('signals-save').click();
    })()`);
    const badLocale = await waitFor(`/语言标签格式不正确/.test(document.getElementById('signals-msg').textContent)`, 'bad locale');
    check('B3 非法语言标签被拒绝并显示中文错误', badLocale === true, await evalIn(`document.getElementById('signals-msg').textContent`));
    const all5 = await callBg('getAll');
    check('B3 非法语言标签未写入配置', !(all5.signalSpoof && all5.signalSpoof.locale === 'not a locale!'));
    const datalistCount = await evalIn(`document.querySelectorAll('#locale-candidates option').length`);
    check('B3 语言候选 datalist 已挂载', datalistCount >= 20, String(datalistCount));

    // ---- B3：关于页 ----
    await evalIn(`document.querySelector('.nav-item[data-pane="about"]').click()`);
    await sleep(200);
    const about = await evalIn(`(() => ({ outbound: document.querySelectorAll('#about-outbound-list li').length, boundaries: document.querySelectorAll('#about-boundaries li').length, limitations: document.querySelectorAll('#about-limitations li').length, text: document.getElementById('about-outbound-list').textContent }))()`);
    check('B3 外发清单 8 项且逐项标明状态', about.outbound === 8 && /按需启用/.test(about.text) && /未使用/.test(about.text), JSON.stringify({ outbound: about.outbound }));
    check('B3 能力边界 6 条 / 已知限制 17 条', about.boundaries === 6 && about.limitations === 17, about.boundaries + '/' + about.limitations);

    // 收尾：删除本次创建的代理，避免残留影响打包验证环境（扩展 profile 为临时目录，本步仅验证删除路径）。
    await evalIn(`document.querySelector('.nav-item[data-pane="servers"]').click()`);
    await sleep(200);
    await evalIn(`(() => { window.confirm = () => true; const b = document.querySelector('#profile-list button[data-action="delete-profile"][data-name="e2e-t7-socks"]'); if (b) b.click(); })()`);
    const deleted = await waitFor(`/已删除 e2e-t7-socks/.test(document.getElementById('profile-msg').textContent)`, 'delete');
    check('B1 未被引用的代理可正常删除', deleted === true);
  } finally {
    cdp.close();
    try { chrome.kill(); } catch (e) {}
    await sleep(300);
    try { fs.rmSync(WORK, { recursive: true, force: true }); } catch (e) {}
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => { console.error('FATAL', err && err.stack || err); process.exitCode = 1; });
