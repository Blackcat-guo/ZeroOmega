'use strict';
// 在真实 Chrome 里走一遍"全新安装 → 界面填写代理 → 加站点规则 → 实际分流"，
// 确认用户不靠开发者工具也能把扩展用起来。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const OUT = path.join(ROOT, 'tools', 'e2e', 'shots');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-setup-'));
const PROFILE = path.join(WORK, 'profile');
const SERVER_LOG = path.join(WORK, 'server.jsonl');
const PROXY_LOG = path.join(WORK, 'proxy.jsonl');
const PORT = 19420;
const PORT_SITE = 18090;
const PORT_PROXY = 18091;
const CHROME = process.env.CHROME_PATH ||
  path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch (e) { return null; }
  }).filter(Boolean);
}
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
  fs.mkdirSync(OUT, { recursive: true });

  const server = spawn(process.execPath, [path.join(__dirname, 'server.js'), String(PORT_SITE), SERVER_LOG], { stdio: 'inherit' });
  const proxy = spawn(process.execPath, [path.join(__dirname, 'proxy.js'), String(PORT_PROXY), PROXY_LOG], { stdio: 'inherit' });
  await sleep(600);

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
  check('扩展加载', !!extId, extId);

  const { targetId } = await cdp.send('Target.createTarget', {
    url: 'chrome-extension://' + extId + '/options.html'
  });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: 900, height: 1400, deviceScaleFactor: 2, mobile: false }, sessionId);
  await sleep(2500);

  const evalIn = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  // 全新安装时应看到内置代理，且"未设置地址"的示例 proxy 可直接编辑
  const initial = await evalIn(`(() => {
    const items = Array.from(document.querySelectorAll('#profile-list .profile-item')).map(li => ({
      name: li.querySelector('.pname').textContent,
      addr: li.querySelector('.paddr').textContent,
      canEdit: !!li.querySelector('button[data-action="edit-profile"]'),
      canDelete: !!li.querySelector('button[data-action="delete-profile"]')
    }));
    return { items, hasForm: !!document.getElementById('profile-form') };
  })()`);
  check('全新安装即有代理管理表单', initial.hasForm);
  check('列表展示内置与示例代理', initial.items.length >= 2,
    initial.items.map((i) => i.name + '(' + i.addr + ')').join(', '));

  // 通过界面填写自己的代理
  await evalIn(`(() => {
    document.getElementById('profile-name').value = 'MyProxy';
    document.getElementById('profile-scheme').value = 'http';
    document.getElementById('profile-host').value = '127.0.0.1';
    document.getElementById('profile-port').value = '${PORT_PROXY}';
    document.getElementById('profile-form').dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
    return true;
  })()`);
  await sleep(900);
  const created = await evalIn(`(() => {
    const msg = document.getElementById('profile-msg').textContent;
    const sel = document.getElementById('profile');
    const listed = Array.from(document.querySelectorAll('#profile-list .profile-item'))
      .map(li => li.querySelector('.pname').textContent + ' ' + li.querySelector('.paddr').textContent);
    return { msg, selected: sel.value, options: Array.from(sel.options).map(o => o.value), listed };
  })()`);
  check('界面填写代理后保存成功', /已添加/.test(created.msg), created.msg);
  check('新代理出现在目标代理下拉', created.options.includes('MyProxy'), created.options.join(','));
  check('新代理出现在代理列表', created.listed.some((t) => t.startsWith('MyProxy')), created.listed.join(' | '));

  // 全新安装默认是 system，此时代理交还浏览器、PAC 不写入。
  const initialGlobal = await evalIn(`(() => {
    const sel = document.getElementById('global-profile');
    return { value: sel.value, msg: document.getElementById('global-msg').textContent };
  })()`);
  check('全新安装提示 system 会导致规则不生效',
    initialGlobal.value === 'system' && /不会生效/.test(initialGlobal.msg),
    initialGlobal.value + ' / ' + initialGlobal.msg);

  // 通过界面切到自己的代理
  await evalIn(`(() => {
    const sel = document.getElementById('global-profile');
    sel.value = 'MyProxy';
    sel.dispatchEvent(new Event('change', {bubbles: true, cancelable: true}));
    return true;
  })()`);
  await sleep(900);
  const afterSwitch = await evalIn(`(() => ({
    msg: document.getElementById('global-msg').textContent
  }))()`);
  check('界面切换全局代理成功', /已切换为 MyProxy/.test(afterSwitch.msg), afterSwitch.msg);

  // 用界面加一条站点规则
  await evalIn(`(() => {
    document.getElementById('site').value = 'site-a.localtest.me';
    document.getElementById('cover-subdomain').checked = true;
    document.getElementById('profile').value = 'MyProxy';
    document.getElementById('rule-form').dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
    return true;
  })()`);
  await sleep(900);
  const ruleState = await evalIn(`(() => ({
    msg: document.getElementById('form-msg').textContent,
    rows: document.querySelectorAll('#rule-rows tr').length
  }))()`);
  check('界面添加站点规则成功', ruleState.rows === 1, ruleState.msg + ' / rows=' + ruleState.rows);

  const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'setup-options.png'), Buffer.from(shot1.data, 'base64'));

  // 真实请求验证
  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);
  const openPage = async (url) => {
    const { targetId: t } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId: s } = await cdp.send('Target.attachToTarget', { targetId: t, flatten: true });
    await cdp.send('Page.enable', {}, s);
    await cdp.send('Page.navigate', { url }, s);
    let body = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      try {
        const res = await cdp.send('Runtime.evaluate', {
          expression: 'document.body ? document.body.innerText : ""', returnByValue: true
        }, s);
        const text = res.result.value || '';
        if (text.trim().startsWith('{')) { body = text; break; }
      } catch (e) {}
    }
    await cdp.send('Target.closeTarget', { targetId: t });
    return body;
  };

  // 记录实际下发的代理配置与当前 profile，便于定位"配置了但不生效"。
  const state = await evalIn(`new Promise((resolve) => {
    chrome.proxy.settings.get({incognito: false}, (d) => {
      chrome.runtime.sendMessage({method: 'getState', args: [{currentProfileName: '', isSystemProfile: false}]}, (s) => {
        resolve({
          mode: d.value && d.value.mode,
          hasPac: !!(d.value && d.value.pacScript),
          pacLen: d.value && d.value.pacScript ? String(d.value.pacScript.data || '').length : 0,
          currentProfileName: s && s.result ? s.result.currentProfileName : null,
          isSystemProfile: s && s.result ? s.result.isSystemProfile : null
        });
      });
    });
  })`);
  console.log('运行状态:', JSON.stringify(state));

  await openPage('http://site-a.localtest.me:' + PORT_SITE + '/via-ui');
  await sleep(500);
  const hit = readJsonl(SERVER_LOG).find((e) => e.host.includes('site-a.localtest.me'));
  check('界面配置的代理真实生效', !!(hit && hit.viaProxy),
    (hit ? 'via=' + hit.via : '无记录') + ' | mode=' + state.mode +
    ' current=' + state.currentProfileName + ' isSystem=' + state.isSystemProfile);

  // 全局代理现在是 MyProxy，未命中站点应当回退到全局代理（而不是直连）。
  await openPage('http://site-b.localtest.me:' + PORT_SITE + '/fallback');
  await sleep(500);
  const miss = readJsonl(SERVER_LOG).find((e) => e.host.includes('site-b.localtest.me'));
  check('未命中站点回退到全局代理', !!(miss && miss.viaProxy),
    miss ? 'via=' + miss.via : '无记录');

  // 切回 direct 后，未命中站点应直连、命中站点仍走代理。
  await evalIn(`(() => {
    const sel = document.getElementById('global-profile');
    sel.value = 'direct';
    sel.dispatchEvent(new Event('change', {bubbles: true, cancelable: true}));
    return true;
  })()`);
  await sleep(900);
  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);
  await openPage('http://site-b.localtest.me:' + PORT_SITE + '/direct-now');
  await sleep(500);
  const missDirect = readJsonl(SERVER_LOG).find((e) => e.host.includes('site-b.localtest.me'));
  check('全局切到 direct 后未命中站点直连', !!(missDirect && !missDirect.viaProxy),
    missDirect ? 'via=' + missDirect.via : '无记录');

  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);
  await openPage('http://site-a.localtest.me:' + PORT_SITE + '/still-proxied');
  await sleep(500);
  const stillHit = readJsonl(SERVER_LOG).find((e) => e.host.includes('site-a.localtest.me'));
  check('全局切到 direct 后命中站点仍走代理', !!(stillHit && stillHit.viaProxy),
    stillHit ? 'via=' + stillHit.via : '无记录');

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + '='.repeat(50));
  console.log('通过 ' + (results.length - failed.length) + '/' + results.length);

  cdp.close();
  chrome.kill();
  server.kill();
  proxy.kill();
  await sleep(400);
  fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
