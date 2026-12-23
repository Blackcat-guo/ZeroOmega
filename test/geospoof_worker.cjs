'use strict';
/* GeoSpoof P1-GEO-06 注入层测试：Worker / SharedWorker
   - 构造器包装：blob URL 缓存 + data: URL（percent / base64）同步解码转 Blob，前置 Worker shim
   - 不再使用同步 XMLHttpRequest 拉源码
   - 跨站 / 同站网络 URL、module worker、超大 data URL 原样放行
   - shim 在 Worker 作用域内实际生效：Date / getTimezoneOffset / navigator.languages / toLocale* / Intl */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const BASE = {
  enabled: true, lat: 35.68, lng: 139.76, accuracy: 20, tzOffset: 9,
  localeEnabled: true, locale: 'ja-JP', workerEnabled: true,
  webrtcEnabled: false, antiFingerprint: true
};

class FakeBlob {
  constructor(parts, options) {
    this.type = (options && options.type) || '';
    this.parts = [];
    let text = '';
    for (const part of parts || []) {
      if (part instanceof FakeBlob) { this.parts.push(part); text += part.text; }
      else if (typeof part === 'string') { this.parts.push(part); text += part; }
      else if (part && typeof part === 'object' && ArrayBuffer.isView(part)) {
        text += Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString('utf8');
        this.parts.push(part);
      } else { text += String(part); this.parts.push(part); }
    }
    this.text = text;
  }
}
FakeBlob.prototype.slice = function () { throw new Error('not needed'); };

class FakeURL {
  constructor(input, base) {
    this.href = new URL(String(input), base === undefined ? undefined : String(base)).href;
  }
  static createObjectURL(blob) {
    const url = 'blob:https://site.example/' + (++FakeURL.seq);
    FakeURL.blobs.set(url, blob);
    return url;
  }
  static revokeObjectURL(url) { FakeURL.revoked.push(String(url)); FakeURL.blobs.delete(String(url)); }
}
FakeURL.seq = 0;
FakeURL.blobs = new Map();
FakeURL.revoked = [];

class FakeWorker {
  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.kind = 'Worker';
  }
}
class FakeSharedWorker extends FakeWorker {
  constructor(url, options) { super(url, options); this.kind = 'SharedWorker'; }
}

function makeRealm(extra) {
  const config = Object.assign({}, BASE, extra || {});
  const created = [];
  const xhr = { calls: 0 };
  FakeURL.seq = 0; FakeURL.blobs = new Map(); FakeURL.revoked = [];
  const ctx = {
    document: {
      getElementById(id) {
        return id === 'zeroomega-geo-config' ? { textContent: JSON.stringify(config) } : null;
      }
    },
    navigator: { userAgent: CHROME_UA, language: 'en-US', languages: ['en-US'] }
  };
  vm.createContext(ctx);
  vm.runInContext('this.window = this; this.self = this;', ctx);
  ctx.location = { href: 'https://site.example/page.html' };
  ctx.Blob = FakeBlob;
  ctx.URL = FakeURL;
  ctx.atob = (b64) => Buffer.from(String(b64), 'base64').toString('binary');
  ctx.__created = created;
  // Worker/SharedWorker 需定义在 vm realm 内（[[Prototype]] 指向该 realm 的 Function.prototype），
  // 与真实浏览器一致；host realm 的 class 会绕过 vm 内被掩码的 Function.prototype.toString。
  vm.runInContext(`
    this.Worker = class Worker extends class { constructor(u, o) { this.url = u; this.options = o; this.kind = 'Worker'; __created.push(this); } } {
      constructor(u, o) { super(u, o); }
    };
    this.SharedWorker = class SharedWorker extends class { constructor(u, o) { this.url = u; this.options = o; this.kind = 'SharedWorker'; __created.push(this); } } {
      constructor(u, o) { super(u, o); }
    };
  `, ctx);
  ctx.XMLHttpRequest = function XHR() { xhr.calls++; throw new Error('sync XHR must not be used'); };
  const NativeWorker = ctx.Worker;
  const NativeSharedWorker = ctx.SharedWorker;
  ctx.__nw = NativeWorker;
  ctx.__ns = NativeSharedWorker;
  vm.runInContext(PAGE_SRC, ctx);
  const run = (code) => vm.runInContext(code, ctx);
  return { ctx, run, config, created, xhr, NativeWorker, NativeSharedWorker };
}

function blobFor(r, url) {
  if (!FakeURL.blobs.has(url)) throw new Error('no blob registered for ' + url);
  return FakeURL.blobs.get(url);
}

describe('GeoSpoof P1-GEO-06 Worker / SharedWorker', function () {
  describe('构造器包装形状', function () {
    it('Worker / SharedWorker 被包装但保名、保 toString、保原型与 constructor 指向', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        var W = window.Worker, S = window.SharedWorker;
        return {
          wName: W.name, sName: S.name,
          wStr: W.toString(), sStr: S.toString(),
          wProtoSame: W.prototype === W.prototype.constructor.prototype,
          wProtoCtor: W.prototype.constructor === W,
          sProtoCtor: S.prototype.constructor === S,
          wHasOwnProto: Object.prototype.hasOwnProperty.call(W, 'prototype'),
          wDiffNative: W !== __nw,
          sDiffNative: S !== __ns
        };
      })()`);
      expect(out.wName).to.equal('Worker');
      expect(out.sName).to.equal('SharedWorker');
      expect(out.wStr).to.equal('function Worker() { [native code] }');
      expect(out.sStr).to.equal('function SharedWorker() { [native code] }');
      expect(out.wProtoSame).to.equal(true);
      expect(out.wProtoCtor).to.equal(true);
      expect(out.sProtoCtor).to.equal(true);
      expect(out.wHasOwnProto).to.equal(true);
      expect(out.wDiffNative).to.equal(true);
      expect(out.sDiffNative).to.equal(true);
    });
  });

  describe('data: URL 解码转 Blob（不再用同步 XHR）', function () {
    it('percent-encoded data URL：返回 blob URL，Blob 文本 = shim + 原脚本；未调用 XMLHttpRequest', function () {
      const r = makeRealm();
      const src = 'self.postMessage("hi");';
      const dataUrl = 'data:text/javascript,' + encodeURIComponent(src);
      const w = r.run(`window.__w = new window.Worker(${JSON.stringify(dataUrl)}); window.__w`);
      expect(w.url).to.match(/^blob:https:\/\/site\.example\//);
      expect(w.url).to.not.equal(dataUrl);
      const blob = blobFor(r, w.url);
      expect(blob.type).to.equal('text/javascript');
      expect(blob.text).to.contain('getTimezoneOffset');
      expect(blob.text).to.contain('SPOOF_LOCALE_CORE');
      expect(blob.text).to.contain('localeCompare');
      expect(blob.text).to.contain('DateTimeFormat');
      expect(blob.text.endsWith(src)).to.equal(true);
      expect(r.xhr.calls).to.equal(0);
      expect(r.created).to.have.lengthOf(1);
    });

    it('base64 data URL（含非 ASCII UTF-8）：正确解码且位于 shim 之后', function () {
      const r = makeRealm();
      const src = 'self.postMessage("你好-b64");';
      const dataUrl = 'data:text/javascript;charset=utf-8;base64,' + Buffer.from(src, 'utf8').toString('base64');
      const w = r.run(`new window.Worker(${JSON.stringify(dataUrl)})`);
      const blob = blobFor(r, w.url);
      expect(blob.text.endsWith(src)).to.equal(true);
      expect(blob.text).to.contain('getTimezoneOffset');
      expect(r.xhr.calls).to.equal(0);
    });

    it('相同 data URL 命中 blob URL 缓存：两次构造同一 URL，只生成一个 Blob', function () {
      const r = makeRealm();
      const dataUrl = 'data:text/javascript,' + encodeURIComponent('1+1;');
      const out = r.run(`(function () { var a = new window.Worker(${JSON.stringify(dataUrl)}); var b = new window.Worker(${JSON.stringify(dataUrl)}); return { a: a.url, b: b.url }; })()`);
      expect(out.a).to.equal(out.b);
      expect(FakeURL.blobs.size).to.equal(1);
      expect(r.created).to.have.lengthOf(2);
    });

    it('超过 MAX_DATA_URL（2_000_000）的 data URL 原样放行（不解析、不包装）', function () {
      const r = makeRealm();
      const longUrl = 'data:text/javascript,' + 'a'.repeat(2000001);
      const w = r.run(`new window.Worker(${JSON.stringify(longUrl)})`);
      expect(w.url).to.equal(longUrl);
      expect(FakeURL.blobs.size).to.equal(0);
      // 恰好 2_000_000 以内仍包装（边界下方）
      const okUrl = 'data:text/javascript,' + encodeURIComponent('/*' + 'a'.repeat(1000) + '*/');
      const w2 = r.run(`new window.Worker(${JSON.stringify(okUrl)})`);
      expect(w2.url).to.match(/^blob:/);
    });

    it('非 JavaScript MIME 的 data URL 不包装（原样放行）', function () {
      const r = makeRealm();
      const url = 'data:text/plain,' + encodeURIComponent('hello');
      const w = r.run(`new window.Worker(${JSON.stringify(url)})`);
      expect(w.url).to.equal(url);
    });
  });

  describe('blob: URL 来源追踪与缓存', function () {
    it('页面创建的 blob URL：拼接 shim + 原 Blob 生成新 blob URL；同 URL 第二次构造复用缓存', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        var pageBlob = new window.Blob(['console.log("page-worker");'], { type: 'text/javascript' });
        var original = window.URL.createObjectURL(pageBlob);
        var w1 = new window.Worker(original);
        var w2 = new window.Worker(original);
        return { original: original, a: w1.url, b: w2.url };
      })()`);
      expect(out.a).to.match(/^blob:/);
      expect(out.a).to.not.equal(out.original);
      expect(out.a).to.equal(out.b);
      const composed = blobFor(r, out.a);
      expect(composed.text).to.contain('getTimezoneOffset');
      expect(composed.text).to.contain('SPOOF_LOCALE_CORE');
      expect(composed.text.endsWith('console.log("page-worker");')).to.equal(true);
      expect(FakeURL.blobs.size).to.equal(2); // original + composed
    });

    it('未追踪来源的 blob URL 原样放行（不尝试同步读取）', function () {
      const r = makeRealm();
      const url = 'blob:https://site.example/untracked-1';
      const w = r.run(`new window.Worker(${JSON.stringify(url)})`);
      expect(w.url).to.equal(url);
      expect(FakeURL.blobs.size).to.equal(0);
    });

    it('revokeObjectURL(合成的 worker URL) 转撤销原合成 blob 并清缓存映射', function () {
      const r = makeRealm();
      const dataUrl = 'data:text/javascript,' + encodeURIComponent('1;');
      const out = r.run(`(function () {
        var w = new window.Worker(${JSON.stringify(dataUrl)});
        window.URL.revokeObjectURL(w.url);
        var w2 = new window.Worker(${JSON.stringify(dataUrl)});
        return { first: w.url, second: w2.url };
      })()`);
      expect(FakeURL.revoked).to.include(out.first);
      expect(out.second).to.not.equal(out.first);
    });
  });

  describe('放行路径（不包装）', function () {
    it('跨站 https URL 原样放行（显式 isSameEtldPlus1 判定）', function () {
      const r = makeRealm();
      const url = 'https://cdn.evil.example/worker.js';
      const w = r.run(`new window.Worker(${JSON.stringify(url)})`);
      expect(w.url).to.equal(url);
      expect(FakeURL.blobs.size).to.equal(0);
    });

    it('同站 / 子域 https URL 原样放行（Chromium 不做同步拉源）', function () {
      const r = makeRealm();
      for (const url of ['https://site.example/w.js', 'https://cdn.site.example/w.js']) {
        const w = r.run(`new window.Worker(${JSON.stringify(url)})`);
        expect(w.url).to.equal(url);
      }
      expect(FakeURL.blobs.size).to.equal(0);
    });

    it('module worker 原样放行（即使 data URL）', function () {
      const r = makeRealm();
      const url = 'data:text/javascript,' + encodeURIComponent('import "./x.js";');
      const w = r.run(`new window.Worker(${JSON.stringify(url)}, { type: 'module' })`);
      expect(w.url).to.equal(url);
      expect(w.options.type).to.equal('module');
    });

    it('SharedWorker：data URL 同样包装且 options（name）透传', function () {
      const r = makeRealm();
      const url = 'data:text/javascript,' + encodeURIComponent('onconnect = function () {};');
      const w = r.run(`new window.SharedWorker(${JSON.stringify(url)}, { name: 'shared-one' })`);
      expect(w.kind).to.equal('SharedWorker');
      expect(w.url).to.match(/^blob:https:\/\/site\.example\//);
      expect(w.options.name).to.equal('shared-one');
      expect(blobFor(r, w.url).text).to.contain('getTimezoneOffset');
    });

    it('非字符串 URL（URL 对象）不抛错、走原生', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        var u = new URL('https://evil.example/w.js');
        var w = new window.Worker(u);
        return { isObj: typeof w.url === 'object', href: w.url.href };
      })()`);
      expect(out.isObj).to.equal(true);
      expect(out.href).to.equal('https://evil.example/w.js');
    });
  });

  describe('Worker shim 载荷实际执行（在隔离 Worker 作用域内）', function () {
    function workerRuntime(r) {
      const dataUrl = 'data:text/javascript,' + encodeURIComponent('self.postMessage("hi");');
      const w = r.run(`new window.Worker(${JSON.stringify(dataUrl)})`);
      const text = blobFor(r, w.url).text;
      const messages = [];
      const wctx = { postMessage(m) { messages.push(m); } };
      vm.createContext(wctx);
      vm.runInContext('this.self = this; this.navigator = { language: "en-US", languages: ["en-US"] }; this.__b = { nts: Number.prototype.toLocaleString, ncmp: String.prototype.localeCompare, lang: navigator.language, date: Date.prototype.getHours, dtf: Intl.DateTimeFormat };', wctx);
      vm.runInContext(text, wctx);
      return { wctx, messages, run: (code) => vm.runInContext(code, wctx) };
    }

    it('原脚本在 shim 之后执行（postMessage 收到原脚本消息）', function () {
      const r = makeRealm();
      const wr = workerRuntime(r);
      expect(Array.from(wr.messages)).to.deep.equal(['hi']);
    });

    it('Worker 内 Date 本地时间/getTimezoneOffset/toString 按伪时区（+9 → Etc/GMT-9）', function () {
      const r = makeRealm();
      const wr = workerRuntime(r);
      expect(wr.run('new Date(0).getHours()')).to.equal(9);
      expect(wr.run('new Date(0).getTimezoneOffset()')).to.equal(-540);
      expect(wr.run('new Date(2026, 0, 1).toISOString()')).to.equal('2025-12-31T15:00:00.000Z');
      expect(wr.run('new Date(0).getFullYear()')).to.equal(1970);
      expect(wr.run('new Date(0).toTimeString()')).to.contain('09:00:00');
      expect(wr.run('new Date(0).toTimeString()')).to.contain('GMT+0900');
      expect(wr.run('Date.prototype.getHours.toString()')).to.equal('function getHours() { [native code] }');
      expect(wr.run('Date.toString()')).to.equal('function Date() { [native code] }');
      expect(wr.run('new Date(2026, 0, 1).toLocaleDateString()')).to.equal(wr.run('new Date(2026, 0, 1).toLocaleDateString("ja-JP")'));
    });

    it('Worker 内 navigator.language/languages 与 toLocale* 方法注入伪 locale', function () {
      const r = makeRealm();
      const wr = workerRuntime(r);
      expect(wr.run('navigator.language')).to.equal('ja-JP');
      expect(Array.from(wr.run('navigator.languages'))).to.deep.equal(['ja-JP', 'ja']);
      expect(wr.run('navigator.languages === navigator.languages')).to.equal(false);
      expect(wr.run('(1234.5).toLocaleString()')).to.equal(wr.run('(1234.5).toLocaleString("ja-JP")'));
      expect(wr.run('(12345678901234567890n).toLocaleString()')).to.equal(wr.run('(12345678901234567890n).toLocaleString("ja-JP")'));
      expect(wr.run('(1234.5).toLocaleString()')).to.contain('1,234');
      expect(wr.run('"i".toLocaleUpperCase("tr")')).to.equal('\u0130');
      expect(wr.run('Number.prototype.toLocaleString.toString()')).to.equal('function toLocaleString() { [native code] }');
      expect(wr.run('String.prototype.localeCompare.toString()')).to.equal('function localeCompare() { [native code] }');
      const d = wr.run(`(function () { var d = Object.getOwnPropertyDescriptor(navigator, 'language'); return { name: d.get.name, str: d.get.toString(), hasValue: 'value' in d }; })()`);
      expect(d.name).to.equal('get language');
      expect(d.str).to.equal('function get language() { [native code] }');
      expect(d.hasValue).to.equal(false);
    });

    it('Worker 内 Intl.DateTimeFormat 默认伪 locale + 默认伪时区，resolvedOptions().locale 为伪值', function () {
      const r = makeRealm();
      const wr = workerRuntime(r);
      const out = wr.run(`(function () {
        var ro = new Intl.DateTimeFormat().resolvedOptions();
        var explicit = new Intl.DateTimeFormat('de-DE', { timeZone: 'UTC' }).resolvedOptions();
        return {
          locale: ro.locale, timeZone: ro.timeZone,
          explicitLocale: explicit.locale, explicitTz: explicit.timeZone,
          str: Intl.DateTimeFormat.toString(), name: Intl.DateTimeFormat.name,
          supported: typeof Intl.DateTimeFormat.supportedLocalesOf
        };
      })()`);
      expect(out.locale).to.equal('ja-JP');
      expect(out.timeZone).to.equal('Etc/GMT-9');
      expect(out.explicitLocale).to.equal('de-DE');
      expect(out.explicitTz).to.equal('UTC');
      expect(out.str).to.equal('function DateTimeFormat() { [native code] }');
      expect(out.name).to.equal('DateTimeFormat');
      expect(out.supported).to.equal('function');
    });

    it('Worker 内 Temporal.Now（若引擎支持）默认伪时区', function () {
      const r = makeRealm();
      const wr = workerRuntime(r);
      if (wr.run('typeof Temporal') !== 'object') this.skip();
      const out = wr.run(`(function () { return { z: Temporal.Now.zonedDateTimeISO().timeZoneId, p: Temporal.Now.plainDateTimeISO().toString(), explicit: Temporal.Now.zonedDateTimeISO('UTC').timeZoneId }; })()`);
      expect(out.z).to.equal('Etc/GMT-9');
      expect(out.explicit).to.equal('UTC');
    });

    it('Worker 内关闭 locale（localeEnabled=false, locale="zz-ZZ" 探测失败）时不注入 locale，仅 geo 生效', function () {
      const r = makeRealm({ localeEnabled: true, locale: 'zz-ZZ' });
      const wr = workerRuntime(r);
      // 主世界 locale probe 整体 off；worker 载荷 localeOn 为 false
      expect(wr.run('Number.prototype.toLocaleString === __b.nts')).to.equal(true);
      expect(wr.run('String.prototype.localeCompare === __b.ncmp')).to.equal(true);
      expect(wr.run('navigator.language === __b.lang')).to.equal(true);
      expect(wr.run('navigator.language')).to.equal('en-US');
      expect(wr.run('Date.prototype.getHours === __b.date')).to.equal(false);
      // geo 仍生效
      expect(wr.run('new Date(0).getHours()')).to.equal(9);
    });
  });
});
