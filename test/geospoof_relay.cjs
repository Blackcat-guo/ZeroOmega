'use strict';
/* GeoSpoof P3-GEO-04：Worker relay（设置到达前接住 blob:/data: worker，flush 后嵌套启动页面代码）。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const RELAY_SRC = fs.readFileSync(path.join(ROOT, 'ui', 'geospoof-worker-relay.js'), 'utf8');
const PAGE_SRC = fs.readFileSync(path.join(ROOT, 'ui', 'geospoof-page.js'), 'utf8');
const CONFIG_ID = 'zeroomega-geo-config';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const ABORT_EVENT = 'zo-geo-relay-abort';

class RelayBlob {
  constructor(parts, options) {
    this.type = (options && options.type) || '';
    this.text = (parts || []).map(String).join('');
    this.size = this.text.length;
  }
}
class RelayURL {
  constructor(input, base) {
    this.href = String(input);
    void base;
  }
  static createObjectURL(blob) {
    const url = 'blob:https://site.example/' + (++RelayURL.seq);
    RelayURL.blobs.set(url, blob);
    return url;
  }
  static revokeObjectURL(url) { RelayURL.blobs.delete(String(url)); }
}
RelayURL.seq = 0;
RelayURL.blobs = new Map();

function makeRealm(extra) {
  const config = Object.assign({
    enabled: true, lat: 35.68, lng: 139.76, accuracy: 20, tzOffset: 9,
    localeEnabled: false, locale: '', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true
  }, extra || {});
  RelayURL.seq = 0;
  RelayURL.blobs = new Map();
  const created = [];
  const timers = [];
  const listeners = [];
  let timerSeq = 0;

  const ctx = {
    Blob: RelayBlob,
    URL: RelayURL,
    atob: (b64) => Buffer.from(String(b64), 'base64').toString('binary'),
    navigator: { userAgent: UA, language: 'en-US', languages: ['en-US'] },
    location: { href: 'https://site.example/page.html' },
    setTimeout(fn, ms) { const id = ++timerSeq; timers.push({ id: id, fn: fn, ms: ms, cancelled: false }); return id; },
    clearTimeout(id) { for (const t of timers) if (t.id === id) t.cancelled = true; },
    addEventListener(type, fn) { listeners.push({ type: type, fn: fn }); },
    removeEventListener() {}
  };
  vm.createContext(ctx);
  vm.runInContext('this.window = this; this.self = this; delete this.Temporal;', ctx);
  ctx.__created = created;
  vm.runInContext(`
    this.NativeWorker = class Worker {
      constructor(url, options) { this.url = url; this.options = options; this.posted = []; __created.push(this); }
      postMessage(data, ports) { this.posted.push({ data: data, ports: ports || [] }); }
    };
    this.Worker = this.NativeWorker;
    this.__nativeWorkerRef = this.NativeWorker;
  `, ctx);
  const documentElement = { attrs: {}, hasAttribute(n) { return !!this.attrs[n]; }, setAttribute(n, v) { this.attrs[n] = String(v); } };
  const cfgEl = { id: CONFIG_ID, type: 'application/json', textContent: JSON.stringify(config) };
  ctx.document = {
    documentElement: documentElement,
    getElementById(id) { return id === CONFIG_ID ? cfgEl : null; },
    createElement(tag) { return { tagName: String(tag).toUpperCase(), id: '', type: '', textContent: '' }; },
    getElementsByTagName() { return []; }
  };
  const run = (code) => vm.runInContext(code, ctx);
  run(RELAY_SRC);
  return {
    ctx: ctx, run: run, created: created, timers: timers, listeners: listeners,
    api: () => ctx.__zoGeoSpoofRelay,
    fire: (type) => { for (const l of listeners) if (l.type === type) l.fn({ type: type }); },
    loadPage: () => vm.runInContext(PAGE_SRC, ctx)
  };
}

function decodeRelayUrl(url) {
  const comma = String(url).indexOf(',');
  return decodeURIComponent(String(url).slice(comma + 1));
}

/* 取一份真实的中继脚本源码（由页面侧 getRelayUrl 生成）。 */
function relayCodeOf() {
  const r = makeRealm();
  const dataUrl = 'data:text/javascript,' + encodeURIComponent('void 0;');
  const w = r.run('new window.Worker(' + JSON.stringify(dataUrl) + ')');
  return decodeRelayUrl(String(w.url));
}

/* 中继脚本单独在嵌套 realm 里跑：验证「init → 页面源码 → go → 嵌套启动 + 双向转发」。 */
function makeRelayMainRealm() {
  const created = [];
  const timers = [];
  RelayURL.seq = 0;
  RelayURL.blobs = new Map();
  const ctx = {
    Blob: RelayBlob,
    URL: RelayURL,
    atob: (b64) => Buffer.from(String(b64), 'base64').toString('binary'),
    TextDecoder: TextDecoder,
    setTimeout(fn, ms) { timers.push({ fn: fn, ms: ms }); return timers.length; },
    postMessage(data) { ctx.__posted.push(data); }
  };
  ctx.__posted = [];
  vm.createContext(ctx);
  vm.runInContext('this.self = this;', ctx);
  ctx.__created = created;
  vm.runInContext(`
    this.Worker = class Worker {
      constructor(url) { this.url = url; this.posted = []; __created.push(this); }
      postMessage(data, ports) { this.posted.push({ data: data, ports: ports || [] }); }
    };
  `, ctx);
  return { ctx: ctx, created: created, timers: timers, posted: ctx.__posted, run: (code) => vm.runInContext(code, ctx) };
}

describe('GeoSpoof P3-GEO-04 Worker relay', function () {
  it('暴露 __zoGeoSpoofRelay：key / timeout=3000 / flushed=false / pending=0，且不可枚举', function () {
    const r = makeRealm();
    const api = r.api();
    expect(api).to.be.an('object');
    expect(api.timeout).to.equal(3000);
    expect(api.flushed).to.equal(false);
    expect(api.pending).to.equal(0);
    expect(api.key).to.be.a('string');
    expect(api.key.length).to.be.greaterThan(0);
    expect(typeof api.flush).to.equal('function');
    expect(typeof api.giveUp).to.equal('function');
    const d = r.run("Object.getOwnPropertyDescriptor(window, '__zoGeoSpoofRelay')");
    expect(d.enumerable).to.equal(false);
  });

  it('data: URL worker 被接住：以中继脚本建原生 Worker，首帧 init 为 {k, kind:"data", url}', function () {
    const r = makeRealm();
    const dataUrl = 'data:text/javascript,' + encodeURIComponent('self.postMessage(1);');
    const w = r.run('new window.Worker(' + JSON.stringify(dataUrl) + ')');
    expect(r.created.length).to.equal(1);
    expect(String(w.url).indexOf('data:text/javascript;charset=utf-8,')).to.equal(0);
    const relayCode = decodeRelayUrl(w.url);
    expect(relayCode).to.contain('zoWorkerRelayMain');
    expect(relayCode).to.contain('startNested');
    expect(w.posted.length).to.equal(1);
    const init = w.posted[0].data;
    expect(init.k).to.equal(r.api().key);
    expect(init.kind).to.equal('data');
    expect(init.url).to.equal(dataUrl);
    expect(r.api().pending).to.equal(1);
  });

  it('blob: URL worker：仅接住经 createObjectURL 登记过的 Blob，init 携带 blob 本体', function () {
    const r = makeRealm();
    const src = 'self.postMessage(2);';
    const url = r.run('window.URL.createObjectURL(new window.Blob([' + JSON.stringify(src) + '], { type: "text/javascript" }))');
    const w = r.run('new window.Worker(' + JSON.stringify(url) + ')');
    expect(r.created.length).to.equal(1);
    expect(w.posted.length).to.equal(1);
    const init = w.posted[0].data;
    expect(init.kind).to.equal('blob');
    expect(init.blob).to.be.an('object');
    expect(init.blob.text).to.equal(src);
    expect(r.api().pending).to.equal(1);
  });

  it('未登记的 blob URL / 普通 https URL / module worker 一律原生透传（不接住）', function () {
    const r = makeRealm();
    const rawBlob = 'blob:https://site.example/untracked';
    const w1 = r.run('new window.Worker(' + JSON.stringify(rawBlob) + ')');
    expect(w1.url).to.equal(rawBlob);
    const w2 = r.run('new window.Worker("/scripts/app-worker.js")');
    expect(w2.url).to.equal('/scripts/app-worker.js');
    const w3 = r.run('new window.Worker(' + JSON.stringify(rawBlob) + ', { type: "module" })');
    expect(w3.url).to.equal(rawBlob);
    expect(r.api().pending).to.equal(0);
  });

  it('flush(prefix) 对已接住的 worker 发 go 帧 {key:1, payload}，清空 pending 且只生效一次', function () {
    const r = makeRealm();
    const dataUrl = 'data:text/javascript,' + encodeURIComponent('self.postMessage(3);');
    const w = r.run('new window.Worker(' + JSON.stringify(dataUrl) + ')');
    const key = r.api().key;
    expect(r.api().flush('PREFIX')).to.equal(true);
    expect(r.api().flushed).to.equal(true);
    expect(r.api().pending).to.equal(0);
    expect(w.posted.length).to.equal(2);
    const go = w.posted[1].data;
    expect(go[key]).to.equal(1);
    expect(go.payload).to.equal('PREFIX');
    expect(r.api().flush('AGAIN')).to.equal(false);
  });

  it('flush 之后新建的 Worker 原生透传；giveUp 与 abort 事件都即时空 flush', function () {
    const r = makeRealm({ workerEnabled: true });
    r.api().flush('X');
    const w = r.run('new window.Worker("/late-worker.js")');
    expect(w.url).to.equal('/late-worker.js');
    expect(w.posted.length).to.equal(0);
    expect(r.created.length).to.equal(1);

    const r2 = makeRealm();
    const d2 = 'data:text/javascript,' + encodeURIComponent('void 0;');
    const w2 = r2.run('new window.Worker(' + JSON.stringify(d2) + ')');
    r2.fire(ABORT_EVENT);
    expect(r2.api().flushed).to.equal(true);
    expect(w2.posted.length).to.equal(2);
    expect(w2.posted[1].data.payload).to.equal('');

    const r3 = makeRealm();
    const d3 = 'data:text/javascript,' + encodeURIComponent('void 0;');
    r3.run('new window.Worker(' + JSON.stringify(d3) + ')');
    const giveUpTimer = r3.timers.filter((t) => t.ms === 3000 && !t.cancelled)[0];
    expect(giveUpTimer, 'give-up timer registered').to.be.an('object');
    giveUpTimer.fn();
    expect(r3.api().flushed).to.equal(true);
  });

  it('Worker 覆盖保持原生构造器形状（prototype / [[Prototype]] / name / 无 new 抛 TypeError）', function () {
    const r = makeRealm();
    const shape = r.run(`(function(){
      var W = window.Worker, N = __nativeWorkerRef;
      return {
        sameFactory: W !== N,
        protoSame: W.prototype === N.prototype,
        parentSame: Object.getPrototypeOf(W) === Object.getPrototypeOf(N),
        name: W.name,
        noNewThrows: (function(){ try { W('/x.js'); return false; } catch (e) { return e instanceof TypeError; } })(),
        instanceOk: (function(){ try { return new W('/x.js') instanceof N; } catch (e) { return false; } })()
      };
    })()`);
    expect(shape.sameFactory).to.equal(true);
    expect(shape.protoSame).to.equal(true);
    expect(shape.parentSame).to.equal(true);
    expect(shape.name).to.equal('Worker');
    expect(shape.noNewThrows).to.equal(true);
    expect(shape.instanceOk).to.equal(true);
  });

  it('中继脚本自身：init(data) → go(prefix) 后以 [prefix, 页面源码] 嵌套启动并双向转发', function () {
    const m = makeRelayMainRealm();
    m.run(relayCodeOf());
    expect(typeof m.ctx.onmessage).to.equal('function');
    const pageCode = 'self.postMessage("page");';
    m.ctx.onmessage({ data: { k: 'K1', kind: 'data', url: 'data:text/javascript,' + encodeURIComponent(pageCode) } });
    expect(m.created.length).to.equal(0);
    m.ctx.onmessage({ data: { hello: 1 } });
    expect(m.created.length).to.equal(0);
    m.ctx.onmessage({ data: { K1: 1, payload: 'PREFIX_LINE' } });
    expect(m.created.length).to.equal(1);
    const child = m.created[0];
    const blob = RelayURL.blobs.get(String(child.url));
    expect(blob).to.be.an('object');
    expect(blob.text).to.equal('PREFIX_LINE\n' + pageCode);
    // 排队消息在嵌套启动后转发，之后的消息直接转发
    expect(child.posted.length).to.equal(1);
    expect(child.posted[0].data).to.deep.equal({ hello: 1 });
    m.ctx.onmessage({ data: { hello: 2 } });
    expect(child.posted.length).to.equal(2);
    expect(child.posted[1].data).to.deep.equal({ hello: 2 });
    // 子 worker 回包经 self.postMessage 上抛
    child.onmessage({ data: { pong: true } });
    expect(m.posted).to.deep.equal([{ pong: true }]);
  });

  it('中继脚本自身：3500ms 内未等到 go 时以空前缀启动页面代码（页面不挂）', function () {
    const m = makeRelayMainRealm();
    m.run(relayCodeOf());
    const pageCode = 'self.onmessage = function () {};';
    m.ctx.onmessage({ data: { k: 'K2', kind: 'data', url: 'data:text/javascript,' + encodeURIComponent(pageCode) } });
    expect(m.created.length).to.equal(0);
    const selfTimer = m.timers.filter((t) => t.ms === 3500)[0];
    expect(selfTimer, 'self timeout registered').to.be.an('object');
    selfTimer.fn();
    expect(m.created.length).to.equal(1);
    expect(RelayURL.blobs.get(String(m.created[0].url)).text).to.equal(pageCode);
  });

  it('page.js 集成：workerEnabled 时 flush 真实 shim，接住的 worker 收到含 getTimezoneOffset 的 payload', function () {
    const r = makeRealm({ workerEnabled: true, localeEnabled: true, locale: 'ja-JP' });
    const dataUrl = 'data:text/javascript,' + encodeURIComponent('self.postMessage("p");');
    const w = r.run('new window.Worker(' + JSON.stringify(dataUrl) + ')');
    expect(w.posted.length).to.equal(1);
    r.loadPage();
    expect(r.api().flushed).to.equal(true);
    const go = w.posted.filter((p) => typeof p.data.payload === 'string')[0];
    expect(go, 'go frame sent by page.js').to.be.an('object');
    expect(go.data.payload).to.contain('getTimezoneOffset');
    expect(go.data.payload).to.contain('ja-JP');
  });

  it('page.js 集成：workerEnabled=false 时立即放行（空前缀），不注入 worker 载荷', function () {
    const r = makeRealm({ workerEnabled: false });
    const dataUrl = 'data:text/javascript,' + encodeURIComponent('self.postMessage("p");');
    const w = r.run('new window.Worker(' + JSON.stringify(dataUrl) + ')');
    r.loadPage();
    expect(r.api().flushed).to.equal(true);
    const go = w.posted.filter((p) => typeof p.data.payload === 'string')[0];
    expect(go).to.be.an('object');
    expect(go.data.payload).to.equal('');
  });
});
