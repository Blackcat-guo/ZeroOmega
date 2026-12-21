'use strict';
// 通过 CDP 驱动真实 Chrome 验证站点代理分流。
// 用法: node tools/e2e/run.js [--keep]
//
// 驱动入口选在扩展自己的 options.html：它拥有 chrome.runtime.sendMessage 权限，
// 与真实 UI 走同一条消息通道（service worker 给自己发消息收不到自身监听器）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-e2e-'));
const PROFILE = path.join(WORK, 'profile');
const SERVER_LOG = path.join(WORK, 'server.jsonl');
const PROXY_LOG = path.join(WORK, 'proxy.jsonl');
const PORT_DEBUG = 19333;
const PORT_SITE = 18080;
const PORT_PROXY = 18081;

const CHROME = process.env.CHROME_PATH ||
  path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch (e) { return null; }
  }).filter(Boolean);
}

function clearJsonl(file) {
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

class CDP {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
    this.ws = null;
  }
  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  send(method, params, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params: params || {} };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP timeout: ' + method));
        }
      }, 20000);
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

async function httpJson(url, options) {
  const res = await fetch(url, options);
  return res.json();
}

async function main() {
  const keep = process.argv.includes('--keep');
  if (!fs.existsSync(path.join(EXT_DIR, 'manifest.json'))) {
    throw new Error('dist-chrome/manifest.json 不存在，请先 npm run build:chrome');
  }
  fs.mkdirSync(PROFILE, { recursive: true });

  const server = spawn(process.execPath, [path.join(__dirname, 'server.js'), String(PORT_SITE), SERVER_LOG], { stdio: 'inherit' });
  const proxy = spawn(process.execPath, [path.join(__dirname, 'proxy.js'), String(PORT_PROXY), PROXY_LOG], { stdio: 'inherit' });
  await sleep(600);

  // 正式版 Chrome 已忽略 --load-extension，改用 CDP Extensions.loadUnpacked
  const chrome = spawn(CHROME, [
    '--user-data-dir=' + PROFILE,
    '--remote-debugging-port=' + PORT_DEBUG,
    '--no-first-run',
    '--no-default-browser-check',
    '--enable-unsafe-extension-debugging',
    '--headless=new',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let version = null;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try { version = await httpJson('http://127.0.0.1:' + PORT_DEBUG + '/json/version'); break; } catch (e) {}
  }
  if (!version) throw new Error('Chrome CDP 未就绪');
  console.log('Chrome:', version.Browser);

  const cdp = new CDP(version.webSocketDebuggerUrl);
  await cdp.connect();

  const loaded = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
  const extId = loaded.id;
  console.log('扩展已加载:', extId);
  check('扩展在 Chrome 中成功加载', !!extId, extId);
  await sleep(1200);

  // 确认 service worker 真的起来了
  let swTarget = null;
  for (let i = 0; i < 60; i++) {
    const targets = await cdp.send('Target.getTargets');
    swTarget = targets.targetInfos.find((t) =>
      t.type === 'service_worker' && String(t.url).includes(extId));
    if (swTarget) break;
    await sleep(250);
  }
  check('service worker 已启动', !!swTarget, swTarget ? swTarget.url.split('/').pop() : '未找到');
  if (!swTarget) throw new Error('未找到扩展 service worker');

  // 打开扩展自己的 options 页面作为驱动上下文
  const { targetId: pageTargetId } = await cdp.send('Target.createTarget', {
    url: 'chrome-extension://' + extId + '/options.html'
  });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: pageTargetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);

  const evaluate = async (expression) => {
    const res = await cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    }, sessionId);
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result.value;
  };

  // 等页面脚本就绪
  for (let i = 0; i < 60; i++) {
    try {
      if (await evaluate('typeof chrome !== "undefined" && !!chrome.runtime && !!chrome.runtime.id')) break;
    } catch (e) {}
    await sleep(250);
  }

  // 与 options 页同一条通道调用后台 Options 方法
  const callBg = (method, ...args) => evaluate(`new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({method: ${JSON.stringify(method)}, args: ${JSON.stringify(args)}}, (r) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (r === undefined) return reject(new Error('no reply'));
      if (r.error) return reject(new Error(r.error.reason || JSON.stringify(r.error)));
      resolve(r.result === undefined ? null : r.result);
    });
  })`);

  let ready = false;
  let lastErr = null;
  for (let i = 0; i < 60; i++) {
    try { await callBg('getAll'); ready = true; break; } catch (e) { lastErr = e.message; }
    await sleep(250);
  }
  check('后台 options 初始化完成', ready, ready ? '' : String(lastErr));
  if (!ready) throw new Error('后台 options 未就绪: ' + lastErr);

  // 新增指向本地代理的 FixedProfile
  await callBg('addProfile', {
    name: 'e2e-proxy',
    profileType: 'FixedProfile',
    color: '#ff9500',
    fallbackProxy: { scheme: 'http', host: '127.0.0.1', port: PORT_PROXY },
    bypassList: []
  });
  const profiles = await callBg('getSiteProxyProfiles');
  check('可通过 API 读取可选 profile 列表',
    Array.isArray(profiles) && profiles.some((p) => p.name === 'e2e-proxy'),
    'profiles=' + (profiles || []).map((p) => p.name).join(','));

  // 站点 A 走代理；当前 profile 设为 direct，未命中站点应直连
  await callBg('addSiteProxyRule', { site: 'site-a.localtest.me', coverSubdomain: false, paths: [], profileName: 'e2e-proxy' });
  await callBg('applyProfile', 'direct');
  await sleep(800);

  const pacInfo = await evaluate(`new Promise((resolve) => {
    chrome.proxy.settings.get({incognito: false}, (d) => resolve({
      mode: d.value && d.value.mode,
      data: String(((d.value || {}).pacScript || {}).data || '')
    }));
  })`);
  check('PAC 已写入 chrome.proxy.settings', !!(pacInfo && pacInfo.mode === 'pac_script'),
    'mode=' + (pacInfo && pacInfo.mode));
  check('PAC 中包含站点规则包装', !!(pacInfo && pacInfo.data.includes('__omegaSiteRules')));

  const openPage = async (url) => {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId: pageSession } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, pageSession);
    await cdp.send('Page.navigate', { url }, pageSession);
    let body = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      try {
        const res = await cdp.send('Runtime.evaluate', {
          expression: 'document.body ? document.body.innerText : ""',
          returnByValue: true
        }, pageSession);
        const text = res.result.value || '';
        if (text.trim().startsWith('{')) { body = text; break; }
      } catch (e) {}
    }
    await cdp.send('Target.closeTarget', { targetId });
    return body;
  };

  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);

  const bodyA = await openPage('http://site-a.localtest.me:' + PORT_SITE + '/hit');
  await sleep(500);
  let serverLog = readJsonl(SERVER_LOG);
  let proxyLog = readJsonl(PROXY_LOG);
  const hitA = serverLog.find((e) => e.host.includes('site-a.localtest.me'));
  check('白名单站点可访问', !!bodyA, bodyA ? bodyA.slice(0, 80) : 'no body');
  check('白名单站点请求经代理转发', !!(hitA && hitA.viaProxy), hitA ? 'via=' + hitA.via : '无记录');
  check('代理侧确实收到该请求', proxyLog.some((e) => String(e.url).includes('site-a.localtest.me')));

  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);
  const bodyB = await openPage('http://site-b.localtest.me:' + PORT_SITE + '/direct');
  await sleep(500);
  serverLog = readJsonl(SERVER_LOG);
  proxyLog = readJsonl(PROXY_LOG);
  const hitB = serverLog.find((e) => e.host.includes('site-b.localtest.me'));
  check('非白名单站点可访问', !!bodyB, bodyB ? bodyB.slice(0, 80) : 'no body');
  check('非白名单站点请求直连', !!(hitB && !hitB.viaProxy), hitB ? 'via=' + hitB.via : '无记录');
  check('代理侧未收到非白名单请求', !proxyLog.some((e) => String(e.url).includes('site-b.localtest.me')));

  // 子域名覆盖
  await callBg('addSiteProxyRule', { site: 'localtest.me', coverSubdomain: true, paths: [], profileName: 'e2e-proxy' });
  await callBg('applyProfile', 'direct');
  await sleep(800);
  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);
  await openPage('http://deep.sub.localtest.me:' + PORT_SITE + '/sub');
  await sleep(500);
  serverLog = readJsonl(SERVER_LOG);
  const hitSub = serverLog.find((e) => e.host.includes('deep.sub.localtest.me'));
  check('coverSubdomain 命中多级子域名', !!(hitSub && hitSub.viaProxy), hitSub ? 'via=' + hitSub.via : '无记录');

  // 规则变更后 PAC 是否自动刷新（不切换 profile 也应生效）
  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);
  await callBg('addSiteProxyRule', { site: 'site-c.localtest.me', coverSubdomain: false, paths: [], profileName: 'e2e-proxy' });
  await sleep(1000);
  const pacAfterAdd = await evaluate(`new Promise((resolve) => {
    chrome.proxy.settings.get({incognito: false}, (d) => resolve(String(((d.value || {}).pacScript || {}).data || '')));
  })`);
  const pacUpdated = String(pacAfterAdd).includes('site-c.localtest.me');
  check('新增规则后 PAC 自动刷新（无需手动切换 profile）', pacUpdated,
    pacUpdated ? 'PAC 已含 site-c' : 'PAC 未含 site-c —— 规则未生效');

  await openPage('http://site-c.localtest.me:' + PORT_SITE + '/new');
  await sleep(500);
  serverLog = readJsonl(SERVER_LOG);
  const hitC = serverLog.find((e) => e.host.includes('site-c.localtest.me'));
  check('新增规则对后续请求立即生效', !!(hitC && hitC.viaProxy), hitC ? 'via=' + hitC.via : '无记录');

  // 总开关
  await callBg('setSiteProxyEnabled', false);
  await callBg('applyProfile', 'direct');
  await sleep(800);
  clearJsonl(SERVER_LOG);
  clearJsonl(PROXY_LOG);
  await openPage('http://site-a.localtest.me:' + PORT_SITE + '/disabled');
  await sleep(500);
  serverLog = readJsonl(SERVER_LOG);
  const hitDisabled = serverLog.find((e) => e.host.includes('site-a.localtest.me'));
  check('总开关关闭后白名单站点直连', !!(hitDisabled && !hitDisabled.viaProxy),
    hitDisabled ? 'via=' + hitDisabled.via : '无记录');

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + '='.repeat(60));
  console.log('通过 ' + (results.length - failed.length) + '/' + results.length);
  if (failed.length) {
    console.log('失败项:');
    failed.forEach((r) => console.log('  - ' + r.name + (r.detail ? ' (' + r.detail + ')' : '')));
  }

  cdp.close();
  chrome.kill();
  server.kill();
  proxy.kill();
  await sleep(400);
  if (!keep) fs.rmSync(WORK, { recursive: true, force: true });
  else console.log('保留目录:', WORK);

  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error('E2E 失败:', error && error.stack || error);
  process.exit(2);
});
