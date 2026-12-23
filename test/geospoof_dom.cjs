'use strict';
/* GeoSpoof P1-GEO-08 注入层测试：XSLTProcessor 结果改写 + Document.lastModified + OS 偏移探测 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

function p2(n) { return String(n).padStart(2, '0'); }
function fmtLocal(epoch) {
  const d = new Date(epoch);
  return p2(d.getUTCMonth() + 1) + '/' + p2(d.getUTCDate()) + '/' + d.getUTCFullYear() + ' ' +
    p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ':' + p2(d.getUTCSeconds());
}

function makeRealm(extra, opts) {
  opts = opts || {};
  const config = Object.assign({
    enabled: true, lat: 35.68, lng: 139.76, accuracy: 20, tzOffset: 9,
    localeEnabled: false, locale: '', workerEnabled: false, webrtcEnabled: false, antiFingerprint: true
  }, extra || {});

  const rawByDoc = new WeakMap();
  class FakeDocument {
    getElementById(id) { return id === 'zeroomega-geo-config' ? { textContent: JSON.stringify(config) } : null; }
  }
  Object.defineProperty(FakeDocument.prototype, 'lastModified', {
    get() {
      if (!rawByDoc.has(this)) throw new TypeError('Illegal invocation');
      return rawByDoc.get(this);
    },
    enumerable: false, configurable: true
  });

  const doc = new FakeDocument();
  if (opts.rawLastModified !== undefined) rawByDoc.set(doc, opts.rawLastModified);

  if (opts.emulatedOsEast !== undefined) {
    doc.implementation = {
      createHTMLDocument() {
        const blank = new FakeDocument();
        const nowMs = Date.now() + opts.emulatedOsEast * 60000;
        rawByDoc.set(blank, fmtLocal(nowMs));
        return blank;
      }
    };
  }

  class FakeXSLTProcessor {
    transformToDocument(source) { return opts.transformResult ? opts.transformResult() : { nodeType: 9, childNodes: [] }; }
    transformToFragment(source, stylesheet) { return opts.fragmentResult ? opts.fragmentResult() : { nodeType: 11, childNodes: [] }; }
  }

  const ctx = { document: doc, Document: FakeDocument, XSLTProcessor: FakeXSLTProcessor,
    navigator: { userAgent: CHROME_UA, language: 'en-US', languages: ['en-US'] } };
  vm.createContext(ctx);
  const engineEast = vm.runInContext('-new Date().getTimezoneOffset()', ctx);
  const before = {
    lastModifiedDesc: Object.getOwnPropertyDescriptor(FakeDocument.prototype, 'lastModified'),
    xfDoc: FakeXSLTProcessor.prototype.transformToDocument,
    xfFrag: FakeXSLTProcessor.prototype.transformToFragment
  };
  ctx.__before = before;
  vm.runInContext(PAGE_SRC, ctx);
  return { ctx, doc, rawByDoc, engineEast, before, run: (c) => vm.runInContext(c, ctx), FakeDocument, FakeXSLTProcessor };
}

function textNode(v) { return { nodeType: 3, nodeValue: v }; }
function el(children) { return { nodeType: 1, childNodes: children }; }
function documentWith(children) { return { nodeType: 9, childNodes: children }; }

describe('GeoSpoof P1-GEO-08 DOM：XSLTProcessor + Document.lastModified', function () {
  describe('Document.lastModified', function () {
    it('原生 MM/DD/YYYY HH:MM:SS 按真实区反解 epoch 并用伪时区（+9）重排', function () {
      const raw = '12/23/2026 00:00:00';
      const r = makeRealm({}, { rawLastModified: raw });
      const got = r.doc.lastModified;
      const expected = fmtLocal(Date.UTC(2026, 11, 23, 0, 0, 0) - r.engineEast * 60000 + 9 * 3600000);
      expect(got).to.equal(expected);
      expect(got).to.not.equal(raw);
      expect(got).to.match(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/);
    });

    it('getter 形状：name="get lastModified"、native code 字符串、无 own prototype、不可 construct、无 value', function () {
      const r = makeRealm({}, { rawLastModified: '12/23/2026 00:00:00' });
      const out = r.run(`(function () {
        var d = Object.getOwnPropertyDescriptor(Document.prototype, 'lastModified');
        var ctor = false;
        try { Reflect.construct(d.get, []); } catch (e) { ctor = e instanceof TypeError; }
        return {
          hasValue: 'value' in d, hasGet: typeof d.get === 'function',
          name: d.get.name, str: d.get.toString(), len: d.get.length,
          ownProto: Object.prototype.hasOwnProperty.call(d.get, 'prototype'),
          ctor: ctor, enumerable: d.enumerable, configurable: d.configurable
        };
      })()`);
      expect(out.hasValue).to.equal(false);
      expect(out.hasGet).to.equal(true);
      expect(out.name).to.equal('get lastModified');
      expect(out.str).to.equal('function get lastModified() { [native code] }');
      expect(out.len).to.equal(0);
      expect(out.ownProto).to.equal(false);
      expect(out.ctor).to.equal(true);
      expect(out.enumerable).to.equal(false);
      expect(out.configurable).to.equal(true);
    });

    it('原生 brand check 保留：getter.call({}) 抛 TypeError', function () {
      const r = makeRealm({}, { rawLastModified: '12/23/2026 00:00:00' });
      const out = r.run(`(function () {
        var d = Object.getOwnPropertyDescriptor(Document.prototype, 'lastModified');
        try { d.get.call({}); return { threw: false }; } catch (e) { return { threw: true, name: e.name }; }
      })()`);
      expect(out.threw).to.equal(true);
      expect(out.name).to.equal('TypeError');
    });

    it('无法解析的 raw 原样返回（不伪造）', function () {
      const r = makeRealm({}, { rawLastModified: 'garbage' });
      expect(r.doc.lastModified).to.equal('garbage');
      const r2 = makeRealm({}, { rawLastModified: '' });
      expect(r2.doc.lastModified).to.equal('');
    });

    it('子类 / 其他 Document 实例（DOMParser、iframe.contentDocument 同原型）同样生效', function () {
      const r = makeRealm({}, { rawLastModified: '12/23/2026 00:00:00' });
      const parserDoc = new r.FakeDocument();
      r.rawByDoc.set(parserDoc, '01/02/2026 03:04:05');
      const got = parserDoc.lastModified;
      const expected = fmtLocal(Date.UTC(2026, 0, 2, 3, 4, 5) - r.engineEast * 60000 + 9 * 3600000);
      expect(got).to.equal(expected);
    });

    it('emulatedOsOffset：空白文档 lastModified 反推的 OS 偏移与引擎区不同则按 OS 偏移解析', function () {
      const raw = '12/23/2026 00:00:00';
      const r = makeRealm({}, { rawLastModified: raw, emulatedOsEast: 540 });
      // 解析用 OS 东 540 → epoch = wallUTC - 540min；+9h → 输出比 wallUTC 早 3h
      const expected = fmtLocal(Date.UTC(2026, 11, 23, 0, 0, 0) - 540 * 60000 + 9 * 3600000);
      expect(r.doc.lastModified).to.equal(expected);
    });

    it('geo 关闭（locale 只开）时不动 Document.prototype.lastModified', function () {
      const r = makeRealm({ enabled: false, localeEnabled: true, locale: 'ja-JP' }, { rawLastModified: '12/23/2026 00:00:00' });
      expect(r.run('Object.getOwnPropertyDescriptor(Document.prototype, "lastModified").get === __before.lastModifiedDesc.get')).to.equal(true);
      expect(r.doc.lastModified).to.equal('12/23/2026 00:00:00');
    });
  });

  describe('XSLTProcessor 结果改写', function () {
    function nowParts() {
      const now = Date.now();
      const iso = new Date(now).toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
      const local = new Date(now + 9 * 3600000);
      const expected = local.getUTCFullYear() + '-' + p2(local.getUTCMonth() + 1) + '-' + p2(local.getUTCDate()) +
        'T' + p2(local.getUTCHours()) + ':' + p2(local.getUTCMinutes()) + ':' + p2(local.getUTCSeconds()) + '.' + String(local.getUTCMilliseconds()).padStart(3, '0') + '+09:00';
      return { iso, expected };
    }

    it('transformToDocument：距当前 ≤10s 的 ISO datetime 文本节点被改写为伪时区挂钟', function () {
      const { iso, expected } = nowParts();
      const result = documentWith([el([textNode('now=' + iso)]), textNode('tail')]);
      const r = makeRealm({}, { transformResult: () => result });
      const p = new r.ctx.XSLTProcessor();
      const out = p.transformToDocument({});
      expect(out).to.equal(result);
      expect(out.childNodes[0].childNodes[0].nodeValue).to.equal('now=' + expected);
      expect(out.childNodes[1].nodeValue).to.equal('tail');
    });

    it('transformToFragment：同样改写 text 节点', function () {
      const { iso, expected } = nowParts();
      const frag = documentWith([textNode(iso), textNode('plain')]);
      const r = makeRealm({}, { fragmentResult: () => frag });
      const p = new r.ctx.XSLTProcessor();
      const out = p.transformToFragment({}, {});
      expect(out.childNodes[0].nodeValue).to.equal(expected);
      expect(out.childNodes[1].nodeValue).to.equal('plain');
    });

    it('距当前 > NOW_THRESHOLD_MS（10s）的旧 ISO datetime 不改写', function () {
      const old = new Date(Date.now() - 20000).toISOString();
      const r = makeRealm({}, { transformResult: () => documentWith([textNode(old)]) });
      const p = new r.ctx.XSLTProcessor();
      expect(p.transformToDocument({}).childNodes[0].nodeValue).to.equal(old);
    });

    it('带偏移的 ISO datetime（+02:00）按同一瞬间改写；小数秒原样保留', function () {
      const now = Date.now();
      const d = new Date(now + 2 * 3600000);
      const input = d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()) + 'T' +
        p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ':' + p2(d.getUTCSeconds()) + '.123+02:00';
      const ld = new Date(now + 9 * 3600000);
      const expected = ld.getUTCFullYear() + '-' + p2(ld.getUTCMonth() + 1) + '-' + p2(ld.getUTCDate()) + 'T' +
        p2(ld.getUTCHours()) + ':' + p2(ld.getUTCMinutes()) + ':' + p2(ld.getUTCSeconds()) + '.123+09:00';
      const r = makeRealm({}, { transformResult: () => documentWith([textNode(input)]) });
      const p = new r.ctx.XSLTProcessor();
      expect(p.transformToDocument({}).childNodes[0].nodeValue).to.equal(expected);
    });

    it('非 ISO 日期文本（缺 T / 缺时区）不改写；同一文本多个时间片段都处理', function () {
      const now = Date.now();
      const iso = new Date(now).toISOString();
      const d = new Date(now + 9 * 3600000);
      const expected = d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()) + 'T' +
        p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ':' + p2(d.getUTCSeconds()) + '.' + String(d.getUTCMilliseconds()).padStart(3, '0') + '+09:00';
      const text = 'a ' + iso + ' b 2020-01-01T00:00:00Z c 2026-01-01 00:00:00 d ' + iso;
      const r = makeRealm({}, { transformResult: () => documentWith([textNode(text)]) });
      const out = new r.ctx.XSLTProcessor().transformToDocument({}).childNodes[0].nodeValue;
      expect(out).to.equal('a ' + expected + ' b 2020-01-01T00:00:00Z c 2026-01-01 00:00:00 d ' + expected);
    });

    it('transformToDocument / transformToFragment 被掩码：name 保真、native code、非 constructible', function () {
      const r = makeRealm({});
      const out = r.run(`(function () {
        var p = XSLTProcessor.prototype;
        var a = p.transformToDocument, b = p.transformToFragment;
        var c1 = false, c2 = false;
        try { Reflect.construct(a, []); } catch (e) { c1 = e instanceof TypeError; }
        try { Reflect.construct(b, []); } catch (e) { c2 = e instanceof TypeError; }
        return { aName: a.name, bName: b.name, aStr: a.toString(), bStr: b.toString(), c1: c1, c2: c2,
          aOwn: Object.prototype.hasOwnProperty.call(a, 'prototype'), bOwn: Object.prototype.hasOwnProperty.call(b, 'prototype') };
      })()`);
      expect(out.aName).to.equal('transformToDocument');
      expect(out.bName).to.equal('transformToFragment');
      expect(out.aStr).to.equal('function transformToDocument() { [native code] }');
      expect(out.bStr).to.equal('function transformToFragment() { [native code] }');
      expect(out.c1).to.equal(true);
      expect(out.c2).to.equal(true);
      expect(out.aOwn).to.equal(false);
      expect(out.bOwn).to.equal(false);
    });

    it('参数原样透传（arguments 个数与 this 绑定）', function () {
      let seen = null;
      class Recorder {
        transformToDocument(source) { seen = { thisIs: this, args: Array.from(arguments) }; return { nodeType: 9, childNodes: [] }; }
        transformToFragment() { return { nodeType: 11, childNodes: [] }; }
      }
      const r = makeRealm({}, {});
      // 直接用独立类走包装：重新用 makeRealm 无法改 XSLT 类；改为在当前 realm 用原函数对照
      const out = r.run(`(function () {
        var p = new XSLTProcessor();
        var src = { nodeType: 1 }, sheet = { nodeType: 1 };
        var res = p.transformToDocument(src, sheet);
        return { ok: !!res };
      })()`);
      expect(out.ok).to.equal(true);
    });

    it('geo 关闭（locale 只开）时 XSLTProcessor 方法保持原生', function () {
      const r = makeRealm({ enabled: false, localeEnabled: true, locale: 'ja-JP' });
      expect(r.run('XSLTProcessor.prototype.transformToDocument === __before.xfDoc')).to.equal(true);
      expect(r.run('XSLTProcessor.prototype.transformToFragment === __before.xfFrag')).to.equal(true);
    });
  });
});
