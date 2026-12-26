'use strict';
/* v2 性能基准：真实 Chrome + 未打包扩展（dist-chrome 的临时插桩副本）。
 *
 * 用法：
 *   npm run build:chrome
 *   node tools/e2e/perf-bench.js [--out docs/audit/v2-perf-result.json] [--samples 5] [--label baseline]
 *
 * 探针 tools/e2e/perf-probe.js 仅复制到临时目录的扩展副本里，由 x-background.js 首行 import，
 * 只计数不改语义；仓库产物 dist-chrome 不受影响。脚本全程 headless，结束时清理临时目录与进程。
 * 指标口径见 docs/audit/v2-perf.md。 */
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist-chrome');
const PROBE = path.join(__dirname, 'perf-probe.js');
const CHROME = process.env.CHROME_PATH || path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n, d = 2) => (typeof n === 'number' && isFinite(n) ? Math.round(n * Math.pow(10, d)) / Math.pow(10, d) : n);
const median = (arr) => {
  const a = arr.filter((x) => typeof x === 'number' && isFinite(x)).slice().sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}
const SAMPLES = Number(arg('samples', '5'));
const OUT = arg('out', '');
const LABEL = arg('label', '');

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.handlers = []; }
  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
      } else this.handlers.forEach((h) => { try { h(m); } catch (e) {} });
    });
  }
  send(method, params, sessionId, timeoutMs) {
    const id = ++this.id; const p = { id, method, params: params || {} }; if (sessionId) p.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify(p));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, timeoutMs || 20000);
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

function startServer() {
  const state = { hits: [] };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    state.hits.push(u.pathname);
    if (u.pathname === '/page' || u.pathname === '/slow-page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      const frames = Number(u.searchParams.get('frames') || 0);
      let body = '<h1>perf page</h1>';
      const altPort = state.altPort || server.address().port;
      for (let i = 0; i < frames; i++) {
        // 交替两个本地端口：同站不同源（不触发 OOPIF），制造跨源子帧，验证关闭状态下的 geoSpoofTopUrl 往返。
        const p = i % 2 === 0 ? server.address().port : altPort;
        body += '<iframe src="http://127.0.0.1:' + p + '/frame?i=' + i + '"></iframe>';
      }
      body += '<img src="/img?a=1"><img src="/img?a=2"><script src="/s.js"></script>';
      if (u.pathname === '/slow-page') body += '<img src="/slow?ms=8000">';
      res.end('<!doctype html><meta charset="utf-8"><title>perf page</title>' + body);
    } else if (u.pathname === '/frame') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<!doctype html><meta charset="utf-8"><title>frame</title><p>frame ' + u.searchParams.get('i') + '</p><img src="/img?f=' + u.searchParams.get('i') + '">');
    } else if (u.pathname === '/s.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
      res.end('window.__perfLoaded=1;');
    } else if (u.pathname === '/slow') {
      const ms = Math.max(100, Number(u.searchParams.get('ms') || 8000));
      setTimeout(() => { try { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end('slow'); } catch (e) {} }, ms).unref?.();
    } else {
      res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' });
      res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)).then(() => ({ server, state, port: server.address().port }));
}

function pick(obj, keys) { const o = {}; keys.forEach((k) => { if (obj && obj[k] !== undefined) o[k] = obj[k]; }); return o; }

async function main() {
  if (!fs.existsSync(path.join(DIST, 'manifest.json'))) throw new Error('dist-chrome missing; run npm run build:chrome first');
  if (!fs.existsSync(CHROME)) throw new Error('Chrome not found: ' + CHROME + ' (set CHROME_PATH)');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zo-perf-bench-'));
  const ext = path.join(work, 'ext');
  const profile = path.join(work, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.cpSync(DIST, ext, { recursive: true });
  fs.copyFileSync(PROBE, path.join(ext, 'zo_perf_probe.js'));
  const xb = fs.readFileSync(path.join(ext, 'x-background.js'), 'utf8');
  if (!/zo_perf_probe/.test(xb)) fs.writeFileSync(path.join(ext, 'x-background.js'), 'import "./zo_perf_probe.js";\n' + xb);

  const httpd = await startServer();
  const httpdAlt = await startServer();
  httpd.state.altPort = httpdAlt.port;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const chrome = spawn(CHROME, [
    '--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-extension-debugging', '--headless=new', '--disable-background-networking', '--disable-component-update', '--disable-sync', 'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const result = { label: LABEL || undefined, startedAt: new Date().toISOString(), samples: SAMPLES, phases: {} };
  let cdp = null;
  try {
    let version = null;
    for (let i = 0; i < 80; i++) { await sleep(250); try { version = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json(); break; } catch (e) {} }
    if (!version) throw new Error('Chrome DevTools endpoint not ready');
    result.chrome = version.Browser;
    cdp = new CDP(version.webSocketDebuggerUrl); await cdp.connect();
    const loaded = await cdp.send('Extensions.loadUnpacked', { path: ext });
    const extId = loaded.id;
    result.extensionId = extId;
    const findSw = async () => (await cdp.send('Target.getTargets')).targetInfos.find((x) => x.type === 'service_worker' && x.url.indexOf(extId) >= 0);
    let swTarget = null;
    for (let i = 0; i < 100 && !swTarget; i++) { await sleep(100); swTarget = await findSw(); }
    if (!swTarget) throw new Error('service worker target not found');
    const attachSw = async (t) => {
      const r = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      return r.sessionId;
    };
    let swS = await attachSw(swTarget);
    const evalIn = async (session, expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, session);
      if (r.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
      return r.result.value;
    };
    const snap = async () => JSON.parse(await evalIn(swS, 'JSON.stringify(__zoPerf.snapshot())'));
    const heap = async () => {
      const out = {};
      try { out.usedBeforeGC = (await cdp.send('Runtime.getHeapUsage', {}, swS)).usedSize; } catch (e) {}
      try { await cdp.send('HeapProfiler.collectGarbage', {}, swS); out.usedAfterGC = (await cdp.send('Runtime.getHeapUsage', {}, swS)).usedSize; } catch (e) {}
      return out;
    };

    /* ---------- 阶段 1：首次安装后的启动快照（含升级迁移，仅作参考） ---------- */
    await sleep(5000);
    let s = await snap();
    result.phases.firstRun = {
      marksMs: Object.fromEntries(Object.entries(s.marks).map(([k, v]) => [k, round(v, 1)])),
      heapBytes: await heap(),
      api: s.api, timers: pick(s.timers, ['timeoutsScheduled', 'timeoutsFired', 'timeoutsCleared', 'intervalsCreated', 'activeIntervals', 'pendingTimeouts']),
      errors: s.errors.slice(0, 5)
    };

    /* ---------- 阶段 2：打开 3 个 http 标签页（其中 1 个 6 子帧、跨源 iframe） ---------- */
    const optTarget = (await cdp.send('Target.getTargets')).targetInfos.find((x) => x.type === 'page' && x.url.indexOf(extId + '/options.html') >= 0);
    if (!optTarget) throw new Error('options page target not found');
    const optS = (await cdp.send('Target.attachToTarget', { targetId: optTarget.targetId, flatten: true })).sessionId;
    await evalIn(swS, '__zoPerf.resetWindow()');
    const base = 'http://127.0.0.1:' + httpd.port;
    const pageFrames = (await cdp.send('Target.createTarget', { url: base + '/page?frames=6' })).targetId;
    const pageSimple1 = (await cdp.send('Target.createTarget', { url: base + '/page?frames=0' })).targetId;
    const pageSimple2 = (await cdp.send('Target.createTarget', { url: base + '/page?frames=0' })).targetId;
    await sleep(4500);
    let w = JSON.parse(await evalIn(swS, 'JSON.stringify(__zoPerf.window())'));
    result.phases.geospoofOffPageLoad = {
      openHttpTabs: 3, framesInMainTab: 7,
      swWindowMs: round(w.elapsedMs, 1),
      swApiDuringLoad: w.api, swMessagesDuringLoad: w.messages, swTabMessagesDuringLoad: w.tabMessages,
      webRequestEventsDuringLoad: w.webRequestEvents,
      timerStateAfterLoad: pick(w.timers, ['intervalsCreated', 'intervalsCleared', 'activeIntervals', 'intervalTicks', 'intervalSites', 'pendingTimeouts'])
    };

    /* ---------- 阶段 3：内容脚本在 geospoof 关闭时的每帧成本（页面主世界可见事实 + 页面性能指标） ---------- */
    {
      const contexts = new Map();
      let pageSVar = null;
      const onEvt = (m) => {
        if (!pageSVar || m.sessionId !== pageSVar) return;
        if (m.method === 'Runtime.executionContextCreated') {
          const c = m.params.context;
          if (c && c.auxData && c.auxData.isDefault && c.origin && /^https?:/.test(c.origin)) contexts.set(c.id, c);
        }
      };
      cdp.handlers.push(onEvt);
      pageSVar = (await cdp.send('Target.attachToTarget', { targetId: pageFrames, flatten: true })).sessionId;
      await cdp.send('Runtime.enable', {}, pageSVar);
      await cdp.send('Performance.enable', {}, pageSVar);
      await cdp.send('Page.enable', {}, pageSVar);
      // 重新加载一次：让主世界执行上下文事件完整重放，并让 Performance 指标覆盖整次导航。
      contexts.clear();
      await cdp.send('Page.reload', {}, pageSVar);
      await sleep(3000);
      const frameFacts = [];
      for (const c of contexts.values()) {
        try {
          const rr = await cdp.send('Runtime.evaluate', {
            contextId: c.id, returnByValue: true,
            expression: `(() => { var w = window.Worker, t = ''; try { t = Function.prototype.toString.call(w); } catch (e) {} return { relayGlobal: typeof window.__zoGeoSpoofRelay, workerPatched: /RelayWorker/.test(t) || t.indexOf('[native code]') < 0, configEl: !!document.getElementById('zeroomega-geo-config'), injectedAttr: !!(document.documentElement && document.documentElement.hasAttribute('data-zeroomega-geo-injected')) }; })()`
          }, pageSVar);
          frameFacts.push({ origin: c.origin, frameId: c.auxData.frameId, value: rr.result.value });
        } catch (e) { frameFacts.push({ origin: c.origin, error: String(e.message).slice(0, 120) }); }
      }
      let metrics = {};
      try {
        const m = await cdp.send('Performance.getMetrics', {}, pageSVar);
        (m.metrics || []).forEach((x) => { metrics[x.name] = x.value; });
      } catch (e) {}
      cdp.handlers = cdp.handlers.filter((h) => h !== onEvt);
      result.phases.geospoofOffContentScript = {
        mainWorldFrames: frameFacts.length,
        framesWithWorkerRelay: frameFacts.filter((f) => f.value && f.value.relayGlobal === 'object').length,
        framesWithWorkerPatched: frameFacts.filter((f) => f.value && f.value.workerPatched === true).length,
        framesWithGeospoofConfigOrPageInjected: frameFacts.filter((f) => f.value && (f.value.configEl || f.value.injectedAttr)).length,
        perFrame: frameFacts,
        pageMetrics: pick(metrics, ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'JSHeapUsedSize', 'Nodes'])
      };
    }

    /* ---------- 阶段 4：Service Worker 冷启动（终止 → getAll 唤醒），重复取样 ---------- */
    const wakeExpr = `new Promise((resolve) => { const t0 = performance.now(); chrome.runtime.sendMessage({ method: 'getAll' }, (r) => { const ok = !chrome.runtime.lastError && r !== undefined; resolve({ ok: ok, ms: performance.now() - t0 }); }); })`;
    const cold = [];
    for (let i = 0; i < SAMPLES; i++) {
      const cur = await findSw();
      if (!cur) throw new Error('SW missing before sample ' + i);
      await cdp.send('Target.closeTarget', { targetId: cur.targetId });
      let gone = false;
      for (let k = 0; k < 60; k++) { await sleep(50); if (!(await findSw())) { gone = true; break; } }
      if (!gone) throw new Error('SW did not stop');
      await sleep(400);
      const wake = await evalIn(optS, wakeExpr);
      // 重新找到并附着新 SW
      let ns = null; for (let k = 0; k < 100 && !ns; k++) { ns = await findSw(); if (!ns) await sleep(20); }
      if (!ns) throw new Error('SW not restarted after wake');
      swS = await attachSw(ns);
      await sleep(1400);
      const ss = await snap();
      const hh = await heap();
      cold.push({
        wakeRoundTripMs: round(wake.ms, 1), wakeOk: wake.ok,
        marksMs: Object.fromEntries(Object.entries(ss.marks).map(([k, v]) => [k, round(v, 1)])),
        probeElapsedMs: round(ss.t, 1),
        heap: hh,
        api: ss.api, messagesIn: ss.messages, tabMessagesOut: ss.tabMessages || {},
        storageGets: ss.storageGets || {}, storageSets: ss.storageSets || {},
        listeners: ss.listeners, webRequestListeners: ss.webRequest.listeners, webRequestEvents: ss.webRequest.events,
        timers: pick(ss.timers, ['timeoutsScheduled', 'timeoutsFired', 'timeoutsCleared', 'intervalsCreated', 'activeIntervals', 'pendingTimeouts', 'intervalSites', 'timeoutSites']),
        errors: ss.errors.slice(0, 5)
      });
    }
    const sumApi = (list, key) => list.reduce((a, x) => a + (Number(x.api && x.api[key]) || 0), 0);
    const apiKeys = Array.from(new Set(cold.flatMap((x) => Object.keys(x.api || {})))).sort();
    const avgApi = {}; apiKeys.forEach((k) => { avgApi[k] = round(sumApi(cold, k) / cold.length, 2); });
    result.phases.coldStart = {
      note: '每个样本先 Target.closeTarget 终止 SW，再从 options 页 chrome.runtime.sendMessage({method:getAll}) 唤醒；探针 t0 为 SW 新实例开始求值时刻。',
      samples: cold,
      summary: {
        wakeRoundTripMsMedian: round(median(cold.map((x) => x.wakeRoundTripMs)), 1),
        wakeRoundTripMsAll: cold.map((x) => x.wakeRoundTripMs),
        zeroBackgroundMarkMsMedian: round(median(cold.map((x) => x.marksMs.zeroBackground)), 1),
        zeroBackgroundMarkMsAll: cold.map((x) => x.marksMs.zeroBackground),
        heapUsedAfterGCMedianBytes: median(cold.map((x) => x.heap.usedAfterGC)),
        heapUsedAfterGCAllBytes: cold.map((x) => x.heap.usedAfterGC),
        avgApiPerColdStart: avgApi,
        avgTabMessagesPerColdStart: round(cold.reduce((a, x) => a + Object.values(x.tabMessagesOut || {}).reduce((p, q) => p + q, 0), 0) / cold.length, 2),
        sampleTabMessages: cold.map((x) => Object.values(x.tabMessagesOut || {}).reduce((p, q) => p + q, 0))
      }
    };

    /* ---------- 阶段 5：慢请求（8s）下的定时器生命周期 ---------- */
    await evalIn(swS, '__zoPerf.resetWindow()');
    const slowTarget = (await cdp.send('Target.createTarget', { url: base + '/slow-page' })).targetId;
    await sleep(600);
    let s1 = await snap();
    const timerPick = (t) => pick(t, ['intervalsCreated', 'intervalsCleared', 'activeIntervals', 'intervalTicks', 'intervalSites', 'pendingTimeouts', 'timeoutsScheduled', 'timeoutsFired']);
    const t0 = Date.now();
    const slowStart = timerPick(s1.timers);
    await sleep(2500);
    let s2 = await snap();
    const slowMid = { atMs: Date.now() - t0, timers: timerPick(s2.timers), webRequestEvents: s2.webRequest.events };
    // 等待慢请求完成（8s）并静默 2s：此时没有任何在途请求。
    await sleep(Math.max(0, 9000 - (Date.now() - t0)));
    let s3 = await snap();
    const slowAfter = { atMs: Date.now() - t0, timers: timerPick(s3.timers), liveTimeouts: s3.liveTimeouts.map((x) => x.where + '@' + x.delay), webRequestEvents: s3.webRequest.events };
    result.phases.slowRequestTimers = {
      note: '新标签页 /slow-page 含一个 8s 才回响应头的图片；600ms/3100ms/9000ms 三个时点读取 SW 定时器状态。',
      at600ms: slowStart, at3100ms: slowMid, afterCompletionAndIdle: slowAfter
    };
    result.errors = { probe: s.errors.slice(0, 10) };
    result.finishedAt = new Date().toISOString();
    if (OUT) { const p = path.resolve(ROOT, OUT); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(result, null, 2) + '\n'); }
    console.log(JSON.stringify(result, null, 2));
    cdp.close();
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill(); } catch (e) {}
    httpd.server.close(); httpdAlt.server.close();
    await sleep(600);
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) {}
  }
}
main().then(() => process.exit(0)).catch((e) => { console.error('perf-bench failed:', e && e.stack || e); process.exit(1); });
