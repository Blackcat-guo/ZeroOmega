'use strict';
// 回归测试：全新安装（system）下只通过界面加一条站点规则，分流就应立刻生效。
// 这条路径曾因 system 把代理控制权交还浏览器、PAC 不写入而完全失效。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-fresh-'));
const PROFILE = path.join(WORK, 'profile');
const SERVER_LOG = path.join(WORK, 'server.jsonl');
const PROXY_LOG = path.join(WORK, 'proxy.jsonl');
const PORT = 19530;
const PORT_SITE = 18102;
const PORT_PROXY = 18103;
const CHROME = process.env.CHROME_PATH ||
  path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};
const readJsonl = (f) => {
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch (e) { return null; }
  }).filter(Boolean);
};
const clearJsonl = (f) => { if (fs.existsSync(f)) fs.unlinkSync(f); };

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
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js'), String(PORT_SITE), SERVER_LOG], { stdio: 'ignore' });
  const proxy = spawn(process.execPath, [path.join(__dirname, 'proxy.js'), String(PORT_PROXY), PROXY_LOG], { stdio: 'ignore' });
  await sleep(800);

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

  const { targetId: opt } = await cdp.send('Target.createTarget', {
    url: 'chrome-extension://' + extId + '/options.html'
  });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: opt, flatten: true });
  await cdp.send('Runtime.enable', {}, sessionId);
  await sleep(2500);

  const evalIn = async (e) => {
    const r = await cdp.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  // 全新安装默认 system
  const initial = await evalIn(`(() => ({
    current: document.getElementById('global-profile').value,
    msg: document.getElementById('global-msg').textContent
  }))()`);
  check('全新安装默认为 system 且给出提示',
    initial.current === 'system' && /不会生效/.test(initial.msg),
    initial.current + ' / ' + initial.msg);

  // 只做两件界面操作：建代理、加规则，不手动切全局代理
  await evalIn(`(() => {
    document.querySelector('.nav-item[data-pane="servers"]').click();
    document.getElementById('profile-name').value = 'FreshProxy';
    document.getElementById('profile-host').value = '127.0.0.1';
    document.getElementById('profile-port').value = '${PORT_PROXY}';
    document.getElementById('profile-form').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
    return true;
  })()`);
  await sleep(1200);
  await evalIn(`(() => {
    document.querySelector('.nav-item[data-pane="rules"]').click();
    document.getElementById('site').value = 'site-a.localtest.me';
    document.getElementById('profile').value = 'FreshProxy';
    document.getElementById('rule-form').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
    return true;
  })()`);
  await sleep(1500);

  const after = await evalIn(`(() => {
    document.querySelector('.nav-item[data-pane="general"]').click();
    return {
      current: document.getElementById('global-profile').value,
      msg: document.getElementById('global-msg').textContent,
      ruleMsg: document.getElementById('form-msg').textContent
    };
  })()`);
  check('加规则后自动切到 direct（只让命中站点走代理）', after.current === 'direct', after.current);
  check('system 警告随之清除', after.msg === '', JSON.stringify(after.msg));

  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);
  const { targetId: page } = await cdp.send('Target.createTarget', {
    url: 'http://site-a.localtest.me:' + PORT_SITE + '/fresh'
  });
  await sleep(2500);
  const hits = readJsonl(SERVER_LOG).filter((e) => e.host.includes('site-a.localtest.me'));
  check('只加规则即可真正走代理', hits.some((h) => h.viaProxy),
    hits.map((h) => h.via).join(',') || '无记录');

  // 关键：未命中的站点必须直连，不能被一起送进代理
  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);
  await cdp.send('Target.createTarget', {
    url: 'http://site-b.localtest.me:' + PORT_SITE + '/other'
  });
  await sleep(2500);
  const other = readJsonl(SERVER_LOG).filter((e) => e.host.includes('site-b.localtest.me'));
  check('未命中站点保持直连（不再把所有流量送进代理）', other.some((h) => !h.viaProxy) && !readJsonl(PROXY_LOG).some((e) => String(e.url).includes('site-b')),
    other.map((h) => h.via).join(',') || '无记录');

  const failed = results.filter((r) => !r.ok);
  console.log('\n通过 ' + (results.length - failed.length) + '/' + results.length);

  cdp.close();
  chrome.kill();
  server.kill();
  proxy.kill();
  await sleep(500);
  fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
