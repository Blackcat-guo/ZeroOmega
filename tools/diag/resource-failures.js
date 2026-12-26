'use strict';
// 只读诊断脚本：在真实无头 Chrome 中加载 dist-chrome 扩展，构造取消/拦截/慢响应/
// 真实失败等请求，对照读取 WebRequestMonitor 的 tabInfo（network-inspect 端口）与
// 原生 CDP Network 事件，验证「加载失败的资源列表 / N 个资源未加载」的来源。
//
// 用法: node tools/diag/resource-failures.js [--keep]
// 产物: 仅控制台输出与临时 Chrome profile，不改动扩展状态（临时 profile 结束后删除）。
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXT_DIR = path.join(ROOT, 'dist-chrome');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'zomega-diag-'));
const PROFILE = path.join(WORK, 'profile');
const DEBUG_PORT = 19451;
const CHROME = process.env.CHROME_PATH ||
  path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

// ── 1. 诊断源站 ────────────────────────────────────────────────────────────
const hits = [];
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64');

function closePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function pageHtml(kind, port, closedPort) {
  const head = '<!doctype html><html><head><meta charset="utf-8"><title>diag-' + kind + '</title></head>';
  switch (kind) {
    case 'normal':
      return head + '<body><h1>normal</h1>' +
        '<link rel="stylesheet" href="/ok.css?tag=css">' +
        '<script src="/ok.js?tag=js"></script>' +
        '<img src="/ok.png?tag=img">' +
        '<iframe src="/ok-frame?tag=iframe"></iframe>' +
        '</body></html>';
    case 'cancel':
      return head + '<body><h1>cancel</h1><script>\n' +
        "var ac = new AbortController();\n" +
        "fetch('/slow?ms=3000&tag=fetch-abort', {signal: ac.signal}).catch(function(){});\n" +
        'setTimeout(function(){ ac.abort(); }, 120);\n' +
        "var x = new XMLHttpRequest(); x.open('GET', '/slow?ms=3000&tag=xhr-abort'); x.send();\n" +
        'setTimeout(function(){ x.abort(); }, 120);\n' +
        "var im = new Image(); im.src = '/slow?ms=3000&tag=img-replace';\n" +
        "setTimeout(function(){ im.src = '/ok.png?tag=img-replace-ok'; }, 120);\n" +
        "var fr = document.createElement('iframe'); fr.src = '/slow?ms=3000&tag=iframe-remove'; document.body.appendChild(fr);\n" +
        'setTimeout(function(){ fr.remove(); }, 120);\n' +
        "fetch('/slow?ms=3000&tag=fetch-stays').then(function(r){ return r.text(); }).catch(function(){});\n" +
        '</script></body></html>';
    case 'refused':
      return head + '<body><h1>refused</h1><img src="http://127.0.0.1:' + closedPort + '/refused.png?tag=refused"></body></html>';
    case 'reset':
      return head + '<body><h1>reset</h1><img src="/reset?tag=reset"></body></html>';
    // 127.0.0.1 被监控第 157 行（广告拦截重定向过滤）整段忽略；换 127.0.0.2 测真实连接失败是否计数。
    case 'refused-other':
      return head + '<body><h1>refused-other</h1><img src="http://127.0.0.2:' + closedPort + '/refused.png?tag=refused-other"></body></html>';
    case 'reset-other':
      return head + '<body><h1>reset-other</h1><img src="http://127.0.0.2:' + port + '/reset?tag=reset-other"></body></html>';
    case 'dns':
      return head + '<body><h1>dns</h1><img src="http://no-such-host.invalid/x.png?tag=dns"></body></html>';
    case 'frame-deny':
      return head + '<body><h1>frame-deny</h1><iframe src="/frame-deny?tag=frame-deny"></iframe></body></html>';
    case 'cors':
      return head + '<body><h1>cors</h1><script>\n' +
        "fetch('http://127.0.0.2:" + port + "/cors?tag=cors').then(function(r){ return r.text(); }).catch(function(){});\n" +
        '</script></body></html>';
    case 'blocked':
      return head + '<body><h1>blocked</h1><img src="/ok.png?tag=blocked-1"><img src="/ok.png?tag=blocked-ok"></body></html>';
    case 'slow-heal':
      return head + '<body><h1>slow-heal</h1><img src="/slow?ms=7000&tag=slow-heal"></body></html>';
    case 'timeout-abort':
      return head + '<body><h1>timeout-abort</h1><script>\n' +
        "var ac = new AbortController();\n" +
        "fetch('/hang?tag=hang-abort', {signal: ac.signal}).catch(function(){});\n" +
        'setTimeout(function(){ ac.abort(); }, 7500);\n' +
        '</script></body></html>';
    case 'hang5':
      return head + '<body><h1>hang5</h1>' +
        ['h1', 'h2', 'h3', 'h4', 'h5'].map(function (t) {
          return '<img data-hang="1" src="/hang?tag=' + t + '">';
        }).join('') +
        '<script>\n' +
        'setTimeout(function(){\n' +
        "  document.querySelectorAll('img[data-hang]').forEach(function(im, i){ im.src = 'http://127.0.0.2:" + port + "/ok.png?tag=hang-recovered-' + i; });\n" +
        '}, 8000);\n' +
        '</script></body></html>';
    case 'keepalive-stale':
      return head + '<body><h1>keepalive-stale</h1><script>\n' +
        "fetch('/reset-delayed?ms=2500&tag=keepalive', {method:'POST', body:'payload', keepalive:true}).catch(function(){});\n" +
        "navigator.sendBeacon('/reset-delayed?ms=2300&tag=beacon', 'payload');\n" +
        "setTimeout(function(){ location.href = '/page/normal?tag=after-keepalive'; }, 400);\n" +
        '</script></body></html>';
    case 'webrtc':
      return head + '<body><h1>webrtc</h1><img src="/ok.png?tag=webrtc-img"><script>\n' +
        'try { var pc = new RTCPeerConnection({iceServers:[{urls:"stun:127.0.0.1:9"}]}); pc.createDataChannel("x");\n' +
        '  pc.createOffer().then(function(o){ return pc.setLocalDescription(o); }).catch(function(){});\n' +
        '  setTimeout(function(){ try{ pc.close(); }catch(e){} }, 1500); } catch(e) {}\n' +
        '</script></body></html>';
    default:
      return head + '<body>ok</body></html>';
  }
}

function startServer(port) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const q = u.searchParams;
    hits.push({ at: Date.now(), path: u.pathname, tag: q.get('tag') || '', host: req.headers.host || '', viaProxy: Boolean(req.headers['x-diag-via']) });
    const send = (code, type, body, extra) => {
      res.writeHead(code, Object.assign({ 'content-type': type, 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) }, extra || {}));
      res.end(body);
    };
    if (u.pathname === '/ok.css') return send(200, 'text/css', 'body{color:#111}');
    if (u.pathname === '/ok.js') return send(200, 'application/javascript', 'window.__diagOk=1;');
    if (u.pathname === '/ok.png') return res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'content-length': PNG.length }).end(PNG);
    if (u.pathname === '/ok-frame') return send(200, 'text/html', '<!doctype html><title>frame-ok</title><p>ok</p>');
    if (u.pathname === '/slow') {
      const ms = Number(q.get('ms') || 3000);
      setTimeout(() => { try { send(200, 'text/plain', 'slow-ok'); } catch (e) {} }, ms);
      return;
    }
    if (u.pathname === '/hang') return; // 永不响应，保持连接
    if (u.pathname === '/reset') { req.socket.destroy(); return; }
    if (u.pathname === '/reset-delayed') {
      const ms = Number(q.get('ms') || 2000);
      setTimeout(() => { try { req.socket.destroy(); } catch (e) {} }, ms);
      return;
    }
    if (u.pathname === '/cors') return send(200, 'application/json', '{"ok":true}', { 'access-control-allow-origin': '' });
    if (u.pathname === '/frame-deny') return send(200, 'text/html', '<!doctype html><title>deny</title><p>denied</p>', { 'x-frame-options': 'DENY' });
    if (u.pathname.startsWith('/page/')) {
      const kind = u.pathname.slice('/page/'.length);
      return send(200, 'text/html; charset=utf-8', pageHtml(kind, port, closedPort));
    }
    return send(404, 'text/plain', 'not found');
  });
  return new Promise((resolve) => {
    server.listen(port, '::', () => resolve(server));
  });
}

let closedPort = 0;
async function startProxy() {
  const proxyLog = [];
  const server = http.createServer((req, res) => {
    let target;
    try { target = new URL(req.url); } catch (e) { res.writeHead(400).end('bad'); return; }
    proxyLog.push({ url: req.url });
    const headers = Object.assign({}, req.headers);
    headers['x-diag-via'] = 'proxy';
    delete headers['proxy-connection'];
    headers.host = target.host;
    const up = http.request({ host: target.hostname, port: target.port || 80, path: target.pathname + target.search, method: req.method, headers }, (upRes) => {
      res.writeHead(upRes.statusCode, upRes.headers);
      upRes.pipe(res);
    });
    up.on('error', () => { try { res.destroy(); } catch (e) {} });
    req.pipe(up);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port, log: proxyLog };
}

// ── 2. 最小 CDP 客户端 ─────────────────────────────────────────────────────
class CDP {
  constructor(url) {
    this.url = url; this.id = 0; this.pending = new Map(); this.ws = null; this.onEvent = null;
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
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      } else if (msg.method && this.onEvent) {
        try { this.onEvent(msg); } catch (e) {}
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
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }
      }, 30000);
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

async function httpJson(url, options) {
  const res = await fetch(url, options);
  return res.json();
}

const shortUrl = (u) => String(u || '').replace(/^http:\/\/127\.0\.0\.1:\d+/, 'http://127.0.0.1:PORT')
  .replace(/^http:\/\/127\.0\.0\.2:\d+/, 'http://127.0.0.2:PORT')
  .replace(/^http:\/\/diag\.localtest\.me:\d+/, 'http://diag.localtest.me:PORT')
  .replace(/^http:\/\/dead\.localtest\.me:\d+/, 'http://dead.localtest.me:PORT')
  .replace(/^http:\/\/localhost:\d+/, 'http://localhost:PORT');
const shortErr = (e) => e == null ? null : String(e).replace(/^net::/, 'net::');

function compact(info) {
  if (!info) return null;
  const reqs = info.requests || {};
  const rows = Object.keys(reqs).map((id) => {
    const r = reqs[id] || {};
    const st = (info.requestStatus || {})[id] || 'unknown';
    return {
      url: shortUrl(r.url), type: r.type || null, status: st,
      error: r.error ? shortErr(r.error) : null,
      statusCode: r.statusCode == null ? null : r.statusCode,
      statusInfo: r.statusInfo || {},
    };
  });
  rows.sort((a, b) => String(a.url).localeCompare(String(b.url)));
  return {
    errorCount: info.errorCount, ongoingCount: info.ongoingCount, doneCount: info.doneCount,
    requestCount: info.requestCount, summary: info.summary || {}, rows,
  };
}

function compactFailure(f) {
  return { url: shortUrl(f.url), type: f.type, errorText: f.errorText, canceled: f.canceled, blockedReason: f.blockedReason || null };
}

async function main() {
  const keep = process.argv.includes('--keep');
  if (!fs.existsSync(path.join(EXT_DIR, 'manifest.json'))) throw new Error('dist-chrome/manifest.json 不存在，请先 npm run build:chrome');
  fs.mkdirSync(PROFILE, { recursive: true });

  closedPort = await closePort();
  const sitePortProbe = net.createServer();
  await new Promise((resolve) => sitePortProbe.listen(0, '127.0.0.1', resolve));
  const PORT_SITE = sitePortProbe.address().port;
  await new Promise((resolve) => sitePortProbe.close(resolve));

  const server = await startServer(PORT_SITE);
  const proxy = await startProxy();
  log('[setup] site port=' + PORT_SITE + ' closedPort=' + closedPort + ' proxy port=' + proxy.port + ' work=' + WORK);

  // 正式版 Chrome 已忽略 --load-extension，使用 CDP Extensions.loadUnpacked。
  const chromeProc = spawn(CHROME, [
    '--user-data-dir=' + PROFILE,
    '--remote-debugging-port=' + DEBUG_PORT,
    '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-extension-debugging',
    '--headless=new', '--lang=zh-CN',
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let chromeStderr = '';
  chromeProc.stderr.on('data', (d) => { chromeStderr += String(d); });

  let cdp = null;
  try {
    let version = null;
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      try { version = await httpJson('http://127.0.0.1:' + DEBUG_PORT + '/json/version'); break; } catch (e) {}
    }
    if (!version) throw new Error('Chrome CDP 未就绪: ' + chromeStderr.slice(-500));
    log('[setup] Chrome:', version.Browser);
    cdp = new CDP(version.webSocketDebuggerUrl);
    await cdp.connect();
    const loaded = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
    const extId = loaded.id;
    log('[setup] extension id=' + extId);
    await sleep(1200);

    let swTarget = null;
    for (let i = 0; i < 60; i++) {
      const targets = await cdp.send('Target.getTargets');
      swTarget = targets.targetInfos.find((t) => t.type === 'service_worker' && String(t.url).includes(extId));
      if (swTarget) break;
      await sleep(250);
    }
    if (!swTarget) throw new Error('未找到扩展 service worker');

    // options 页面作为驱动上下文（与扩展自身消息通道一致）。
    const { targetId: optTargetId } = await cdp.send('Target.createTarget', { url: 'chrome-extension://' + extId + '/options.html' });
    const { sessionId: optSession } = await cdp.send('Target.attachToTarget', { targetId: optTargetId, flatten: true });
    await cdp.send('Page.enable', {}, optSession);
    await cdp.send('Runtime.enable', {}, optSession);
    const evaluate = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, optSession);
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return res.result.value;
    };
    for (let i = 0; i < 80; i++) {
      try { if (await evaluate('typeof chrome !== "undefined" && !!chrome.runtime && !!chrome.runtime.id')) break; } catch (e) {}
      await sleep(250);
    }
    const callBg = (method, ...args) => evaluate(`new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({method: ${JSON.stringify(method)}, args: ${JSON.stringify(args)}}, (r) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (r === undefined) return reject(new Error('no reply'));
        if (r.error) return reject(new Error(r.error.reason || JSON.stringify(r.error)));
        resolve(r.result === undefined ? null : r.result);
      });
    })`);
    let ready = false; let lastErr = null;
    for (let i = 0; i < 80; i++) {
      try { await callBg('getAll'); ready = true; break; } catch (e) { lastErr = e.message; }
      await sleep(250);
    }
    if (!ready) throw new Error('后台 options 未就绪: ' + lastErr);
    log('[setup] background ready');

    // 原始 webRequest 事件探针：与扩展监控并行监听，用来区分「事件没送达」与「监控丢弃」。
    log('[setup] raw webRequest probe: ' + await evaluate(`(function(){
      try {
        if (globalThis.__diagRaw) return 'exists';
        globalThis.__diagRaw = { errors: [], starts: [], dones: [] };
        chrome.webRequest.onBeforeRequest.addListener(function(d){
          globalThis.__diagRaw.starts.push({requestId:d.requestId, tabId:d.tabId, url:d.url, type:d.type});
        }, {urls:['<all_urls>']});
        chrome.webRequest.onErrorOccurred.addListener(function(d){
          globalThis.__diagRaw.errors.push({requestId:d.requestId, tabId:d.tabId, url:d.url, type:d.type, error:d.error});
        }, {urls:['<all_urls>']});
        chrome.webRequest.onCompleted.addListener(function(d){
          globalThis.__diagRaw.dones.push({requestId:d.requestId, tabId:d.tabId, url:d.url, type:d.type, statusCode:d.statusCode});
        }, {urls:['<all_urls>']});
        return 'ok';
      } catch (e) { return 'err:' + e.message; }
    })()`));

    // 读取真实 PAC 信息，确认固定代理/站点规则确实经 PAC 生效。
    const pacInfo = async () => evaluate(`new Promise((resolve) => {
      chrome.proxy.settings.get({incognito: false}, (d) => {
        const v = d.value || {};
        const data = String((v.pacScript || {}).data || '');
        resolve({ mode: v.mode, pacBytes: data.length, hasSiteRules: data.includes('__omegaSiteRules'), hasOkProxy: data.includes(String(${proxy.port})), hasDeadProxy: data.includes(String(${closedPort})) });
      });
    })`);
    await callBg('applyProfile', 'direct');
    await sleep(800);
    log('[setup] pac after direct:', JSON.stringify(await pacInfo()));

    // 每个场景独立的 Network 事件收集器（key = CDP sessionId）。
    const collectors = new Map();
    cdp.onEvent = (msg) => {
      const c = collectors.get(msg.sessionId);
      if (!c) return;
      const p = msg.params || {};
      if (msg.method === 'Network.requestWillBeSent') {
        c.reqs.set(p.requestId, { url: p.request && p.request.url, type: p.type });
      } else if (msg.method === 'Network.loadingFailed') {
        const r = c.reqs.get(p.requestId) || {};
        c.failures.push({ url: r.url, type: p.type || r.type || null, errorText: p.errorText, canceled: Boolean(p.canceled), blockedReason: p.blockedReason || null });
      } else if (msg.method === 'Network.loadingFinished') {
        const r = c.reqs.get(p.requestId) || {};
        c.finished.push({ url: r.url, type: r.type || null });
      } else if (msg.method === 'Network.responseReceived') {
        const r = c.reqs.get(p.requestId) || {};
        c.responses.push({ url: r.url, status: p.response && p.response.status });
      }
    };

    async function sample(tabId, url) {
      return evaluate(`new Promise((resolve) => {
        var out = { info: null, pageInfo: undefined, badge: null, error: null };
        try {
          chrome.action.getBadgeText({tabId: ${tabId}}, function(t){ out.badge = t; });
        } catch (e) {}
        chrome.runtime.sendMessage({method:'getPageInfo', args:[{tabId: ${tabId}, url: ${JSON.stringify(url)}}]}, function(r){
          out.pageInfo = r && r.error ? {error: r.error} : (r && r.result === undefined ? null : r.result);
        });
        var port = chrome.runtime.connect({name:'network-inspect'});
        var finished = false;
        function done(){ if (finished) return; finished = true; try{ port.disconnect(); }catch(e){} setTimeout(function(){ resolve(out); }, 120); }
        port.onMessage.addListener(function(m){
          if (m && m.type === 'init') {
            var info = (m.data || {})[${tabId}] || null;
            out.info = info;
            done();
          }
        });
        port.postMessage({type:'init', tabId: ${tabId}});
        setTimeout(function(){ out.error = out.error || 'sample timeout'; done(); }, 2500);
      })`);
    }

    async function newTab() {
      const before = new Set((await cdp.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').map((t) => t.targetId));
      const tab = await evaluate(`new Promise((resolve) => chrome.tabs.create({url:'about:blank', active:true}, (t) => resolve(t)))`);
      let target = null;
      for (let i = 0; i < 60; i++) {
        const now = await cdp.send('Target.getTargets');
        target = now.targetInfos.find((t) => t.type === 'page' && !before.has(t.targetId));
        if (target) break;
        await sleep(100);
      }
      if (!target) throw new Error('new tab target not found');
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      await cdp.send('Network.enable', {}, sessionId);
      await cdp.send('Page.enable', {}, sessionId);
      const collector = { reqs: new Map(), failures: [], finished: [], responses: [] };
      collectors.set(sessionId, collector);
      return { tabId: tab.id, targetId: target.targetId, sessionId, collector };
    }

    async function closeTab(tabId) {
      try { await evaluate(`new Promise((resolve) => chrome.tabs.remove(${tabId}, () => resolve(true)))`); } catch (e) {}
      await sleep(200);
    }

    async function runScenario(name, url, steps, opts) {
      opts = opts || {};
      log('\n===== SCENARIO: ' + name + ' =====');
      log('url: ' + shortUrl(url));
      const tab = await newTab();
      try {
        if (opts.beforeNav) await opts.beforeNav(tab.sessionId);
        const t0 = Date.now();
        let navResult = null;
        try { navResult = await cdp.send('Page.navigate', { url }, tab.sessionId); } catch (e) { navResult = { error: e.message }; }
        if (navResult && navResult.errorText) log('navigate errorText: ' + navResult.errorText);
        for (const step of steps) {
          const wait = step.at - (Date.now() - t0);
          if (wait > 0) await sleep(wait);
          const s = await sample(tab.tabId, url);
          const info = compact(s.info);
          const out = {
            atMs: Date.now() - t0, label: step.label || '',
            errorCount: info ? info.errorCount : null,
            badge: s.badge,
            pageInfo: s.pageInfo,
            summary: info ? info.summary : null,
            counts: info ? { requestCount: info.requestCount, ongoingCount: info.ongoingCount, doneCount: info.doneCount } : null,
            rows: info ? info.rows.map((r) => ({ url: r.url, type: r.type, status: r.status, error: r.error, statusCode: r.statusCode })) : null,
            sampleError: s.error,
          };
          log('SAMPLE ' + JSON.stringify(out));
        }
        const raw = await evaluate(`(function(){
          var r = globalThis.__diagRaw || {errors:[], starts:[], dones:[]};
          function pick(x){ return {url: x.url, type: x.type, error: x.error, statusCode: x.statusCode, requestId: x.requestId}; }
          return {
            errors: r.errors.filter(function(x){ return x.tabId === ${tab.tabId}; }).map(pick),
            starts: r.starts.filter(function(x){ return x.tabId === ${tab.tabId}; }).length,
            dones: r.dones.filter(function(x){ return x.tabId === ${tab.tabId}; }).length
          };
        })()`);
        log('RAWEVENTS ' + JSON.stringify(raw));
        log('CDP loadingFailed ' + JSON.stringify(tab.collector.failures.map(compactFailure)));
        const okFinished = tab.collector.finished.filter((f) => !/^data:/.test(String(f.url || '')) && !/hang|reset|cors|blocked|refused|invalid|frame-deny/.test(String(f.url || '')));
        log('CDP loadingFinished(ok-ish) ' + JSON.stringify(okFinished.map((f) => shortUrl(f.url))));
        if (name === 'normal') await popupProbe(tab.tabId, url);
        if (opts.after) await opts.after(tab, url);
      } finally {
        collectors.delete(tab.sessionId);
        await closeTab(tab.tabId);
      }
    }

    async function popupProbe(tabId, pageUrl) {
      log('\n===== POPUP DOM PROBE (real popup page, chrome.tabs.query redirected to target tab) =====');
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Page.enable', {}, sessionId);
      await cdp.send('Runtime.enable', {}, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: '(function(){ try { chrome.tabs.query = function(q, cb){ cb([{id: ' + tabId + ', url: ' + JSON.stringify(pageUrl) + ', windowId: 1, active: true}]); }; } catch(e) {} })();'
      }, sessionId);
      await cdp.send('Page.navigate', { url: 'chrome-extension://' + extId + '/popup/index.html' }, sessionId);
      await sleep(1800);
      const ev = async (expression) => {
        try {
          const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
          return res.result ? res.result.value : null;
        } catch (e) { return 'EVAL_ERR: ' + e.message; }
      };
      const dom = await ev(`(function(){
        var sec = document.getElementById('request-error');
        if (!sec) return {missing:true};
        var rows = [];
        document.querySelectorAll('#request-error-domains li.domain-row').forEach(function(li){ rows.push(li.textContent.replace(/\\s+/g,' ').trim()); });
        return {
          hidden: sec.hidden,
          dataErrorCount: sec.getAttribute('data-error-count'),
          heading: (document.getElementById('request-error-heading')||{}).textContent,
          count: (document.getElementById('request-error-count')||{}).textContent,
          warning: (document.getElementById('request-error-warning')||{}).textContent,
          help: (document.getElementById('request-error-help')||{}).textContent,
          rows: rows,
          siteHost: (document.getElementById('site-host')||{}).textContent,
          toast: (document.getElementById('toast')||{}).textContent
        };
      })()`);
      log('POPUP DOM ' + JSON.stringify(dom));
      await cdp.send('Target.closeTarget', { targetId });
      await sleep(200);
    }

    const BASE = 'http://127.0.0.1:' + PORT_SITE;
    await runScenario('normal', BASE + '/page/normal?tag=normal', [{ at: 1800, label: 'settled' }]);

    await runScenario('cancel', BASE + '/page/cancel?tag=cancel', [
      { at: 1600, label: 'after-aborts(120ms)' },
      { at: 4600, label: 'after-slow-3s-completed' },
      { at: 6500, label: 't+6.5s late re-check' }
    ]);

    await runScenario('refused', BASE + '/page/refused?tag=refused', [
      { at: 1500, label: 't+1.5s' }, { at: 3500, label: 't+3.5s' }, { at: 6000, label: 't+6s' }
    ]);
    await runScenario('reset', BASE + '/page/reset?tag=reset', [
      { at: 1500, label: 't+1.5s' }, { at: 3500, label: 't+3.5s' }, { at: 6000, label: 't+6s' }
    ]);
    await runScenario('refused-other', BASE + '/page/refused-other?tag=refused-other', [
      { at: 1500, label: 't+1.5s' }, { at: 2500, label: 't+2.5s' }
    ]);
    await runScenario('reset-other', BASE + '/page/reset-other?tag=reset-other', [
      { at: 1500, label: 't+1.5s' }, { at: 2500, label: 't+2.5s' }
    ]);
    await runScenario('dns', BASE + '/page/dns?tag=dns', [{ at: 4000, label: 'settled' }]);
    await runScenario('frame-deny', BASE + '/page/frame-deny?tag=frame-deny', [{ at: 1800, label: 'settled' }]);
    await runScenario('cors', BASE + '/page/cors?tag=cors', [{ at: 1800, label: 'settled' }]);

    await runScenario('blocked-by-cdp', BASE + '/page/blocked?tag=blocked', [{ at: 1800, label: 'settled' }], {
      beforeNav: async (sessionId) => { await cdp.send('Network.setBlockedURLs', { urls: ['*tag=blocked-1*'] }, sessionId); }
    });

    await runScenario('slow-heal', BASE + '/page/slow-heal?tag=slow-heal', [
      { at: 1000, label: 't+1s' },
      { at: 6400, label: 't+6.4s after timeout tick, before headers at 7s' },
      { at: 7900, label: 't+7.9s after 200 headers arrived' }
    ]);

    await runScenario('timeout-abort', BASE + '/page/timeout-abort?tag=timeout-abort', [
      { at: 1000, label: 't+1s' },
      { at: 6500, label: 't+6.5s after timeout tick' },
      { at: 9000, label: 't+9s after AbortController.abort() at 7.5s' },
      { at: 12000, label: 't+12s late re-check' }
    ]);

    await runScenario('hang5-recover', BASE + '/page/hang5?tag=hang5', [
      { at: 1000, label: 't+1s' },
      { at: 6200, label: 't+6.2s after timeout tick' },
      { at: 10500, label: 't+10.5s after img.src replaced with /ok.png at 8s' },
      { at: 12500, label: 't+12.5s late re-check' }
    ], {
      after: async (tab, url) => { await popupProbe(tab.tabId, url); }
    });

    await runScenario('keepalive-stale', BASE + '/page/keepalive-stale?tag=stale', [
      { at: 1200, label: 't+1.2s on page B (nav at 400ms)' },
      { at: 4200, label: 't+4.2s after old keepalive/beacon sockets destroyed' }
    ], {
      after: async () => {
        log('server hits keepalive/beacon: ' + JSON.stringify(hits.filter((h) => h.tag === 'keepalive' || h.tag === 'beacon').map((h) => ({ path: h.path, tag: h.tag }))));
      }
    });

    // ── WebRTC 隐私策略（对应 geo_fanout WebRtcPrivacyPolicy） ────────────────
    const webrtcSet = await evaluate(`new Promise((resolve) => {
      try {
        chrome.privacy.network.webRTCIPHandlingPolicy.set({value:'disable_non_proxied_udp'}, function(){
          resolve({ok: !chrome.runtime.lastError, err: chrome.runtime.lastError ? chrome.runtime.lastError.message : null});
        });
      } catch (e) { resolve({ok:false, err:String(e)}); }
    })`);
    const webrtcGet = async () => evaluate(`new Promise((resolve) => { try { chrome.privacy.network.webRTCIPHandlingPolicy.get({}, function(d){ resolve(d && d.value); }); } catch(e) { resolve(String(e)); } })`);
    log('\n===== SETUP WebRTC privacy policy =====');
    log('set => ' + JSON.stringify(webrtcSet) + ' get => ' + JSON.stringify(await webrtcGet()));
    await runScenario('webrtc-policy-page', BASE + '/page/webrtc?tag=webrtc-policy', [{ at: 2600, label: 'settled' }]);
    const webrtcClear = await evaluate(`new Promise((resolve) => { try { chrome.privacy.network.webRTCIPHandlingPolicy.clear({}, function(){ resolve({ok:!chrome.runtime.lastError}); }); } catch(e) { resolve({ok:false}); } })`);
    log('clear => ' + JSON.stringify(webrtcClear) + ' get => ' + JSON.stringify(await webrtcGet()));

    // ── 代理 / 站点规则 / PAC ───────────────────────────────────────────────
    await callBg('addProfile', {
      name: 'diag-ok-proxy', profileType: 'FixedProfile', color: '#ff9500',
      fallbackProxy: { scheme: 'http', host: '127.0.0.1', port: proxy.port }, bypassList: []
    });
    await callBg('addProfile', {
      name: 'diag-dead-proxy', profileType: 'FixedProfile', color: '#ff3b30',
      fallbackProxy: { scheme: 'http', host: '127.0.0.1', port: closedPort }, bypassList: []
    });
    await callBg('setSiteProxyEnabled', true);
    await callBg('addSiteProxyRule', { site: 'diag.localtest.me', coverSubdomain: false, paths: [], profileName: 'diag-ok-proxy' });
    await callBg('applyProfile', 'direct');
    await sleep(1000);
    log('\n===== SETUP site rule diag.localtest.me -> diag-ok-proxy, global=direct =====');
    log('pac: ' + JSON.stringify(await pacInfo()));

    await runScenario('proxy-ok-site-rule', 'http://diag.localtest.me:' + PORT_SITE + '/page/normal?tag=proxy-ok', [{ at: 2400, label: 'settled' }]);
    log('server hits viaProxy for proxy-ok: ' + JSON.stringify(hits.filter((h) => h.tag === 'proxy-ok').map((h) => ({ path: h.path, viaProxy: h.viaProxy }))));
    log('proxy log count for proxy-ok page: ' + proxy.log.filter((e) => String(e.url).includes('tag=proxy-ok')).length);

    await callBg('applyProfile', 'diag-dead-proxy');
    await sleep(1000);
    log('\n===== SETUP global profile diag-dead-proxy (dead port ' + closedPort + ') =====');
    log('pac: ' + JSON.stringify(await pacInfo()));
    await runScenario('proxy-dead', 'http://dead.localtest.me:' + PORT_SITE + '/page/normal?tag=dead-proxy', [
      { at: 900, label: 't+0.9s' },
      { at: 2600, label: 't+2.6s' },
      { at: 4200, label: 't+4.2s' }
    ]);

    await callBg('applyProfile', 'direct');
    await sleep(1000);
    log('\n===== RECOVERY: global profile direct =====');
    await runScenario('recovery-direct', BASE + '/page/normal?tag=recovery', [{ at: 1800, label: 'settled' }]);
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chromeProc.kill(); } catch (e) {}
    try { server.close(); } catch (e) {}
    try { proxy.server.close(); } catch (e) {}
    await sleep(500);
    if (keep) log('保留目录: ' + WORK); else { try { fs.rmSync(WORK, { recursive: true, force: true }); } catch (e) {} }
  }
}

main().catch((error) => {
  console.error('DIAG FAILED:', error && error.stack || error);
  process.exit(2);
});
