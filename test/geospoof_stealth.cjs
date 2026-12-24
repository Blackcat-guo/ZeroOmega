'use strict';
/* GeoSpoof P3-GEO-03：F1–F8 反指纹对照修复（形状 / 描述符 / [[Prototype]] / iframe realm）。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const CONFIG_ID = 'zeroomega-geo-config';
const BASE = {
  enabled: true, lat: 35.68, lng: 139.76, accuracy: 20, tzOffset: 9,
  localeEnabled: true, locale: 'ja-JP', workerEnabled: true, webrtcEnabled: true, antiFingerprint: true
};

class FakeBlob {
  constructor(parts, options) { this.type = (options && options.type) || ''; this.text = (parts || []).map(String).join(''); }
  text() { return Promise.resolve(this.text); }
}
class FakeURL {
  constructor(input, base) { this.href = new URL(String(input), base === undefined ? undefined : String(base)).href; }
  static createObjectURL(blob) { const url = 'blob:https://site.example/' + (++FakeURL.seq); FakeURL.blobs.set(url, blob); return url; }
  static revokeObjectURL(url) { FakeURL.blobs.delete(String(url)); }
}
FakeURL.seq = 0; FakeURL.blobs = new Map();

function makeFakeDocument(onGet) {
  const attrs = {};
  const el = { id: '', type: '', textContent: '' };
  const doc = {
    documentElement: {
      hasAttribute(n) { return Object.prototype.hasOwnProperty.call(attrs, n); },
      setAttribute(n, v) { attrs[n] = String(v); },
      appendChild(c) { el.appended = c; return c; }
    },
    createElement(tag) { return { tagName: String(tag).toUpperCase(), id: '', type: '', textContent: '' }; },
    getElementById(id) { return onGet ? onGet(id, el) : null; }
  };
  doc._el = el;
  return doc;
}

function makeIframeRealm() {
  let cfgEl = null;
  const ifrCtx = {};
  ifrCtx.navigator = { userAgent: UA, language: 'en-US', languages: ['en-US'] };
  ifrCtx.location = { href: 'https://site.example/frame.html' };
  ifrCtx.document = {
    documentElement: {
      hasAttribute(n) { return false; },
      setAttribute(n, v) { this['a_' + n] = String(v); },
      appendChild(c) { return c; }
    },
    createElement(tag) { return { tagName: String(tag).toUpperCase(), id: '', type: '', textContent: '' }; },
    getElementById(id) { return id === CONFIG_ID ? cfgEl : null; }
  };
  ifrCtx.Temporal = undefined;
  vm.createContext(ifrCtx);
  vm.runInContext('this.window = this; this.self = this; delete this.Temporal;', ifrCtx);
  const ifrWin = vm.runInContext('this', ifrCtx);
  cfgEl = { id: CONFIG_ID, type: 'application/json', textContent: '' };
  const document = ifrWin.document;
  // createElement 返回的配置节点要能被 getElementById 取回
  document.createElement = function (tag) { return cfgEl; };
  // 在 iframe 自己的 realm 里定义 EventTarget + Worker，供 F8 检查
  vm.runInContext(`
    this.EventTargetNative = class EventTarget {};
    this.Worker = class Worker extends EventTargetNative {
      constructor(url, options) { super(); this.url = url; this.options = options; this.kind = 'Worker'; }
    };
  `, ifrCtx);
  ifrWin.eval = function (code) { return vm.runInContext(code, ifrCtx); };
  return { ifrCtx, ifrWin };
}

function makeTopRealm(extra, ifr) {
  const config = Object.assign({}, BASE, extra || {});
  const created = [];
  FakeURL.seq = 0; FakeURL.blobs = new Map();
  const topCtx = {
    Blob: FakeBlob,
    URL: FakeURL,
    atob: (b64) => Buffer.from(String(b64), 'base64').toString('binary'),
    navigator: { userAgent: UA, language: 'en-US', languages: ['en-US'] },
    document: {
      getElementById(id) { return id === CONFIG_ID ? { textContent: JSON.stringify(config) } : null; }
    },
    location: { href: 'https://site.example/page.html' }
  };
  vm.createContext(topCtx);
  vm.runInContext('this.window = this; this.self = this; delete this.Temporal;', topCtx);
  topCtx.__created = created;
  topCtx.__ifr = ifr ? ifr.ifrWin : null;
  vm.runInContext(`
    this.EventTargetNative = class EventTarget {};
    this.Worker = class Worker extends EventTargetNative {
      constructor(url, options) { super(); this.url = url; this.options = options; this.kind = 'Worker'; __created.push(this); }
    };
    this.SharedWorker = class SharedWorker extends EventTargetNative {
      constructor(url, options) { super(); this.url = url; this.options = options; this.kind = 'SharedWorker'; __created.push(this); }
    };
    this.RTCPeerConnection = class RTCPeerConnection extends EventTargetNative {
      constructor(configuration, constraints) { super(); this.configuration = configuration; this.constraints = constraints; this.stats = []; }
      async getStats() { return this.stats; }
      static generateCertificate() { return 'cert'; }
      static getConfiguration() { return { iceServers: [] }; }
    };
    if (__ifr) {
      var IF = function HTMLIFrameElement() {};
      Object.defineProperty(IF.prototype, 'contentWindow', { get: function () { return __ifr; }, configurable: true, enumerable: true });
      Object.defineProperty(IF.prototype, 'contentDocument', { get: function () { return __ifr.document; }, configurable: true, enumerable: true });
      this.HTMLIFrameElement = IF;
    }
  `, topCtx);
  // 捕获原生事实（供对照）
  topCtx.__native = vm.runInContext(`({
    Date: Date, DateProtoDesc: (function(){ var d = Object.getOwnPropertyDescriptor(Date, 'prototype'); return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable }; })(),
    DateKeys: Reflect.ownKeys(Date).map(String),
    DateParseDesc: (function(){ var d = Object.getOwnPropertyDescriptor(Date, 'parse'); return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable }; })(),
    DateNowDesc: (function(){ var d = Object.getOwnPropertyDescriptor(Date, 'now'); return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable }; })(),
    IntlNames: ['DateTimeFormat','NumberFormat','Collator','RelativeTimeFormat','ListFormat','PluralRules','DisplayNames','Segmenter','DurationFormat'],
    IntlDesc: (function(){ var o = {}; ['DateTimeFormat','NumberFormat','Collator'].forEach(function(n){ if (typeof Intl[n] === 'function') o[n] = { sloDesc: (function(){ var d = Object.getOwnPropertyDescriptor(Intl[n], 'supportedLocalesOf'); return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable }; })(), protoCtor: Intl[n].prototype.constructor, slo: Intl[n].supportedLocalesOf }; }); return o; })(),
    Worker: Worker, SharedWorker: SharedWorker, EventTargetProto: Object.getPrototypeOf(Worker), EventTargetProtoName: Object.getPrototypeOf(Worker).name,
    RTC: RTCPeerConnection, RTCKeys: Reflect.ownKeys(RTCPeerConnection).map(String),
    RTCProtoDesc: (function(){ var d = Object.getOwnPropertyDescriptor(RTCPeerConnection, 'prototype'); return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable }; })(),
    RTCGetStatsDesc: (function(){ var d = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'getStats'); return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable, value: d.value }; })(),
    RTCGenCert: RTCPeerConnection.generateCertificate,
    RTCGenCertDesc: (function(){ var d = Object.getOwnPropertyDescriptor(RTCPeerConnection, 'generateCertificate'); return { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable }; })()
  })`, topCtx);
  vm.runInContext(PAGE_SRC, topCtx);
  return { ctx: topCtx, run: (code) => vm.runInContext(code, topCtx), native: topCtx.__native, created };
}

describe('GeoSpoof P3-GEO-03 F1–F8 反指纹对照', function () {
  it('F1 Date.prototype 描述符同原生（non-writable）+ Date statics 自有键序与描述符 flags 同原生', function () {
    const r = makeTopRealm();
    const o = r.run(`(function(){
      var d = Object.getOwnPropertyDescriptor(Date, 'prototype');
      return {
        protoDesc: { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable },
        keys: Reflect.ownKeys(Date).map(String),
        parseDesc: (function(){ var x = Object.getOwnPropertyDescriptor(Date, 'parse'); return { writable: x.writable, enumerable: x.enumerable, configurable: x.configurable }; })(),
        nowDesc: (function(){ var x = Object.getOwnPropertyDescriptor(Date, 'now'); return { writable: x.writable, enumerable: x.enumerable, configurable: x.configurable }; })(),
        parseName: Date.parse.name, parseLen: Date.parse.length, parseStr: Date.parse.toString()
      };
    })()`);
    expect(o.protoDesc).to.deep.equal(r.native.DateProtoDesc);
    expect(o.protoDesc.writable).to.equal(false);
    expect(o.keys).to.deep.equal(r.native.DateKeys);
    expect(o.parseDesc).to.deep.equal(r.native.DateParseDesc);
    expect(o.parseDesc.enumerable).to.equal(false);
    expect(o.nowDesc).to.deep.equal(r.native.DateNowDesc);
    expect(o.parseName).to.equal('parse');
    expect(o.parseLen).to.equal(1);
    expect(o.parseStr).to.equal('function parse() { [native code] }');
  });

  it('F2 Intl.*.supportedLocalesOf 保持原生 enumerable=false 描述符与函数身份，prototype.constructor 指向覆盖构造器', function () {
    const r = makeTopRealm();
    const o = r.run(`(function(){
      var names = ['DateTimeFormat','NumberFormat','Collator','RelativeTimeFormat','ListFormat','PluralRules','DisplayNames','Segmenter','DurationFormat'];
      var out = {};
      names.forEach(function(n){
        if (typeof Intl[n] === 'function') {
          var d = Object.getOwnPropertyDescriptor(Intl[n], 'supportedLocalesOf');
          out[n] = { desc: { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable }, name: d.value.name, len: d.value.length, ctor: Intl[n].prototype.constructor === Intl[n], sameFn: typeof __native.IntlDesc[n] !== 'undefined' ? d.value === __native.IntlDesc[n].slo : null };
        }
      });
      return out;
    })()`);
    const names = Object.keys(o);
    expect(names.length).to.be.at.least(7);
    for (const n of names) {
      expect(o[n].desc.enumerable, n + ' enumerable').to.equal(false);
      expect(o[n].desc.writable, n + ' writable').to.equal(true);
      expect(o[n].desc.configurable, n + ' configurable').to.equal(true);
      expect(o[n].name).to.equal('supportedLocalesOf');
      expect(o[n].ctor, n + ' prototype.constructor').to.equal(true);
      if (r.native.IntlDesc[n]) {
        expect(o[n].desc).to.deep.equal(r.native.IntlDesc[n].sloDesc);
        // 原生透传：同一函数身份（toString/name/length 天然原生）
        expect(o[n].sameFn, n + ' same native function').to.equal(true);
      }
    }
  });

  it('F3 RTCPeerConnection 包装保持原生 class 形状：prototype 描述符、[[Prototype]]、statics 键序/描述符/值', function () {
    const r = makeTopRealm();
    const o = r.run(`(function(){
      var W = window.RTCPeerConnection;
      var d = Object.getOwnPropertyDescriptor(W, 'prototype');
      var gd = Object.getOwnPropertyDescriptor(W, 'generateCertificate');
      return {
        protoDesc: { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable },
        protoSame: W.prototype === __native.RTC.prototype,
        protoCtor: W.prototype.constructor === W,
        parentIsEventTarget: Object.getPrototypeOf(W) === __native.EventTargetProto,
        keys: Reflect.ownKeys(W).map(String),
        genCertSame: W.generateCertificate === __native.RTCGenCert,
        genCertDesc: { writable: gd.writable, enumerable: gd.enumerable, configurable: gd.configurable },
        getConfigName: W.getConfiguration.name,
        name: W.name, len: W.length, str: W.toString(),
        noNewThrows: (function(){ try { W(); return false; } catch (e) { return e instanceof TypeError; } })()
      };
    })()`);
    expect(o.protoDesc).to.deep.equal(r.native.RTCProtoDesc);
    expect(o.protoSame).to.equal(true);
    expect(o.protoCtor).to.equal(true);
    expect(o.parentIsEventTarget).to.equal(true);
    expect(o.keys).to.deep.equal(r.native.RTCKeys);
    expect(o.genCertSame).to.equal(true);
    expect(o.genCertDesc).to.deep.equal(r.native.RTCGenCertDesc);
    expect(o.getConfigName).to.equal('getConfiguration');
    expect(o.name).to.equal('RTCPeerConnection');
    expect(o.str).to.equal('function RTCPeerConnection() { [native code] }');
    expect(o.noNewThrows).to.equal(true);
  });

  it('F3/F4 RTCPeerConnection getStats 保持 async function 形状（AsyncFunction 原型 / 无 own prototype / 不可 new），描述符同原生', function () {
    const r = makeTopRealm();
    const o = r.run(`(function(){
      var p = window.RTCPeerConnection.prototype;
      var d = Object.getOwnPropertyDescriptor(p, 'getStats');
      return {
        desc: { writable: d.writable, enumerable: d.enumerable, configurable: d.configurable },
        tag: Object.prototype.toString.call(d.value),
        name: d.value.name, len: d.value.length,
        protoTag: Object.prototype.toString.call(Object.getPrototypeOf(d.value)),
        asyncProtoSame: Object.getPrototypeOf(d.value) === Object.getPrototypeOf(async function(){}),
        hasOwnProto: Object.prototype.hasOwnProperty.call(d.value, 'prototype'),
        newThrows: (function(){ try { new d.value(); return false; } catch (e) { return e instanceof TypeError; } })(),
        str: d.value.toString()
      };
    })()`);
    expect(o.desc).to.deep.equal({ writable: true, enumerable: false, configurable: true });
    expect(o.desc).to.deep.equal({ writable: r.native.RTCGetStatsDesc.writable, enumerable: r.native.RTCGetStatsDesc.enumerable, configurable: r.native.RTCGetStatsDesc.configurable });
    expect(o.tag).to.equal('[object AsyncFunction]');
    expect(o.protoTag).to.equal('[object AsyncFunction]');
    expect(o.asyncProtoSame).to.equal(true);
    expect(o.hasOwnProto).to.equal(false);
    expect(o.newThrows).to.equal(true);
    expect(o.name).to.equal('getStats');
    expect(o.len).to.equal(0);
    expect(o.str).to.equal('function getStats() { [native code] }');
  });

  it('F3 getStats 仍按开关剥离 local-candidate 地址（async 包装功能不回退）', async function () {
    const r = makeTopRealm({ webrtcEnabled: true });
    const o = await r.run(`(async function(){
      var pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:x' }] });
      var entries = [];
      entries.push(['a', { type: 'local-candidate', address: '192.168.1.2', ip: '192.168.1.2', relatedAddress: '9.9.9.9', candidateType: 'host', port: 1 }]);
      pc.stats = typeof Map === 'function' ? new Map(entries) : { forEach: function(cb){ entries.forEach(function(e){ cb(e[1], e[0]); }); } };
      var report = await pc.getStats();
      var stat = report.get ? report.get('a') : report.a;
      return { address: stat.address, ip: stat.ip, related: stat.relatedAddress, type: stat.type, port: stat.port };
    })()`);
    expect(o).to.deep.equal({ address: undefined, ip: undefined, related: undefined, type: 'local-candidate', port: 1 });
  });

  it('F5 Worker / SharedWorker：[[Prototype]] 同原生（EventTarget 构造器），prototype 描述符/prototype.constructor 保真', function () {
    const r = makeTopRealm();
    const o = r.run(`(function(){
      var W = window.Worker, S = window.SharedWorker;
      var dw = Object.getOwnPropertyDescriptor(W, 'prototype');
      var ds = Object.getOwnPropertyDescriptor(S, 'prototype');
      return {
        wParentSame: Object.getPrototypeOf(W) === Object.getPrototypeOf(__native.Worker),
        sParentSame: Object.getPrototypeOf(S) === Object.getPrototypeOf(__native.SharedWorker),
        wParentName: Object.getPrototypeOf(W).name,
        wProtoDesc: { writable: dw.writable, enumerable: dw.enumerable, configurable: dw.configurable },
        sProtoDesc: { writable: ds.writable, enumerable: ds.enumerable, configurable: ds.configurable },
        wProtoSame: W.prototype === __native.Worker.prototype,
        sProtoSame: S.prototype === __native.SharedWorker.prototype,
        wCtor: W.prototype.constructor === W,
        sCtor: S.prototype.constructor === S,
        wName: W.name, sName: S.name,
        wStr: W.toString(), sStr: S.toString()
      };
    })()`);
    expect(o.wParentSame).to.equal(true);
    expect(o.sParentSame).to.equal(true);
    expect(o.wParentName).to.equal('EventTarget');
    expect(o.wProtoDesc.writable).to.equal(false);
    expect(o.sProtoDesc.writable).to.equal(false);
    expect(o.wProtoSame).to.equal(true);
    expect(o.sProtoSame).to.equal(true);
    expect(o.wCtor).to.equal(true);
    expect(o.sCtor).to.equal(true);
    expect(o.wName).to.equal('Worker');
    expect(o.sName).to.equal('SharedWorker');
    expect(o.wStr).to.equal('function Worker() { [native code] }');
    expect(o.sStr).to.equal('function SharedWorker() { [native code] }');
  });

  it('F6 contentWindow / contentDocument 访问器 getter 名为 "get <prop>"、toString 掩码为原生访问器形状、flags 同原生', function () {
    const ifr = makeIframeRealm();
    const r = makeTopRealm({}, ifr);
    const o = r.run(`(function(){
      var proto = HTMLIFrameElement.prototype;
      var cw = Object.getOwnPropertyDescriptor(proto, 'contentWindow');
      var cd = Object.getOwnPropertyDescriptor(proto, 'contentDocument');
      return {
        cwIsAccessor: typeof cw.get === 'function' && !('value' in cw) && !('writable' in cw),
        cwGetName: cw.get.name, cwGetStr: cw.get.toString(), cwGetLen: cw.get.length,
        cwEnum: cw.enumerable, cwConf: cw.configurable, cwSet: typeof cw.set,
        cdIsAccessor: typeof cd.get === 'function' && !('value' in cd),
        cdGetName: cd.get.name, cdGetStr: cd.get.toString(), cdGetLen: cd.get.length,
        cdEnum: cd.enumerable, cdConf: cd.configurable,
        cwGetProtoIsTopFunction: Object.getPrototypeOf(cw.get) === Function.prototype
      };
    })()`);
    expect(o.cwIsAccessor).to.equal(true);
    expect(o.cwGetName).to.equal('get contentWindow');
    expect(o.cwGetStr).to.equal('function get contentWindow() { [native code] }');
    expect(o.cwGetLen).to.equal(0);
    expect(o.cwEnum).to.equal(true);
    expect(o.cwConf).to.equal(true);
    expect(o.cwSet).to.equal('undefined');
    expect(o.cdIsAccessor).to.equal(true);
    expect(o.cdGetName).to.equal('get contentDocument');
    expect(o.cdGetStr).to.equal('function get contentDocument() { [native code] }');
    expect(o.cdGetLen).to.equal(0);
    expect(o.cdEnum).to.equal(true);
    expect(o.cdConf).to.equal(true);
    expect(o.cwGetProtoIsTopFunction).to.equal(true);
  });

  it('F7 访问同源 iframe.contentWindow 后，iframe 覆盖函数继承 iframe 自己的 Function.prototype，而非顶层 Function.prototype', function () {
    const ifr = makeIframeRealm();
    const r = makeTopRealm({}, ifr);
    const o = r.run(`(function(){
      var w = __ifr; // 模拟 iframe.contentWindow 返回该 realm
      // 直接触碰顶层 contentWindow 访问器会返回同一 w（由 mock getter 提供），触发 iframe 引导
      var proto = HTMLIFrameElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, 'contentWindow');
      var cw = desc.get.call({}); // 不依赖 this，触发 patchIframeWindow(w)
      return {
        sameWin: cw === w,
        iframePatched: w.Date !== Date,
        topFnProtoIsIframe: w.Function.prototype === Function.prototype,
        getHoursProtoIsIframeFnProto: Object.getPrototypeOf(w.Date.prototype.getHours) === w.Function.prototype,
        getHoursToString: w.Date.prototype.getHours.toString(),
        getHoursOwnProto: Object.prototype.hasOwnProperty.call(w.Date.prototype.getHours, 'prototype'),
        intlProtoCtorIsIframeIntl: w.Intl.DateTimeFormat.prototype.constructor === w.Intl.DateTimeFormat,
        intlParentIsIframeFunction: Object.getPrototypeOf(w.Intl.DateTimeFormat) === w.Function.prototype,
        navigatorLang: w.navigator.language,
        iframeGeoZone: new w.Intl.DateTimeFormat().resolvedOptions().timeZone,
        iframeHour: new w.Date(0).getHours()
      };
    })()`);
    expect(o.sameWin).to.equal(true);
    expect(o.iframePatched).to.equal(true);
    expect(o.topFnProtoIsIframe).to.equal(false);
    expect(o.getHoursProtoIsIframeFnProto).to.equal(true);
    expect(o.getHoursToString).to.equal('function getHours() { [native code] }');
    expect(o.getHoursOwnProto).to.equal(false);
    expect(o.intlProtoCtorIsIframeIntl).to.equal(true);
    expect(o.intlParentIsIframeFunction).to.equal(true);
    expect(o.navigatorLang).to.equal('ja-JP');
    expect(o.iframeGeoZone).to.equal('Etc/GMT-9');
    expect(o.iframeHour).to.equal(9);
  });

  it('F8 iframe 自己的 Worker 被包装（data URL 以 iframe realm 的 Blob/URL 写成带 shim 的 blob URL）', function () {
    const ifr = makeIframeRealm();
    // iframe realm 使用同一份 FakeBlob / FakeURL（宿主类），只需能看到它被调用后的结果
    ifr.ifrWin.Blob = FakeBlob;
    ifr.ifrWin.URL = FakeURL;
    ifr.ifrWin.atob = (b64) => Buffer.from(String(b64), 'base64').toString('binary');
    const r = makeTopRealm({}, ifr);
    const o = r.run(`(function(){
      var desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
      var w = desc.get.call({});
      var nativeW = w.Worker;
      var dataUrl = 'data:text/javascript,' + encodeURIComponent('self.postMessage(1);');
      var wk = new w.Worker(dataUrl);
      return { patched: w.Worker !== undefined, wrapped: wk.url !== dataUrl && /^blob:/.test(String(wk.url)), url: String(wk.url) };
    })()`);
    expect(o.wrapped).to.equal(true);
    const blob = FakeURL.blobs.get(o.url);
    expect(blob).to.be.an('object');
    expect(blob.text).to.contain('getTimezoneOffset');
    expect(blob.text).to.contain('self.postMessage(1);');
  });
});
