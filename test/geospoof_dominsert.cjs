'use strict';
/* GeoSpoof P3-GEO-05：DOM 插入包装（9 个入口 + MutationObserver 兜底）。
   只改「距当前 ≤10s 且带偏移」的 ISO datetime 文本。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const CONFIG_ID = 'zeroomega-geo-config';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const BASE = {
  enabled: true, lat: 35.68, lng: 139.76, accuracy: 20, tzOffset: 9,
  localeEnabled: false, locale: '', workerEnabled: false, webrtcEnabled: false, antiFingerprint: true
};

const pad2 = (n) => String(n).padStart(2, '0');
function recentIso() { return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'); }

function expectSpoofed(text, iso) {
  expect(text).to.be.a('string');
  expect(text.endsWith('+09:00'), 'offset suffix: ' + text).to.equal(true);
  expect(Date.parse(text), 'same instant: ' + text).to.equal(Date.parse(iso));
  const utcHour = new Date(Date.parse(iso)).getUTCHours();
  expect(text.slice(11, 13), 'spoofed hour: ' + text).to.equal(pad2((utcHour + 9) % 24));
}

const DOM_CLASSES = `
  this.Node = class Node {
    constructor(t) { this.nodeType = t; this.childNodes = []; this.parentNode = null; }
    appendChild(c) { this.childNodes.push(c); c.parentNode = this; return c; }
    insertBefore(c, ref) {
      var i = this.childNodes.indexOf(ref);
      if (i < 0) i = this.childNodes.length;
      this.childNodes.splice(i, 0, c); c.parentNode = this; return c;
    }
    replaceChild(c, old) {
      var i = this.childNodes.indexOf(old);
      if (i >= 0) { this.childNodes[i] = c; c.parentNode = this; }
      return old;
    }
  };
  this.Text = class Text extends Node {
    constructor(v) { super(3); this.nodeValue = v === undefined ? '' : String(v); }
  };
  this.Element = class Element extends Node {
    constructor(tag) { super(1); this.tagName = String(tag || 'div').toUpperCase(); this.attrs = {}; }
    hasAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n); }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    getAttribute(n) { return this.attrs[n]; }
    append() {
      for (var i = 0; i < arguments.length; i++) { var c = arguments[i]; this.childNodes.push(c); c.parentNode = this; }
    }
    prepend() {
      for (var i = arguments.length - 1; i >= 0; i--) { var c = arguments[i]; this.childNodes.unshift(c); c.parentNode = this; }
    }
    replaceWith() {
      var p = this.parentNode; if (!p) return;
      var i = p.childNodes.indexOf(this); if (i < 0) return;
      p.childNodes.splice.apply(p.childNodes, [i, 1].concat(Array.prototype.slice.call(arguments)));
    }
    insertAdjacentElement(position, el) { this.childNodes.push(el); el.parentNode = this; return el; }
    insertAdjacentHTML(position, html) { var t = new Text(html); this.childNodes.push(t); t.parentNode = this; }
  };
  Object.defineProperty(Element.prototype, 'innerHTML', {
    get: function () {
      var out = '';
      for (var i = 0; i < this.childNodes.length; i++) {
        var n = this.childNodes[i];
        out += n.nodeType === 3 ? n.nodeValue : '';
      }
      return out;
    },
    set: function (v) { this.childNodes = [new Text(v)]; },
    enumerable: true, configurable: true
  });
  this.MutationObserver = class MutationObserver {
    constructor(cb) { this.cb = cb; __observers.push(this); }
    observe(target, opts) { this.target = target; this.opts = opts; }
    disconnect() {}
  };
`;

function makeRealm(extra) {
  const config = Object.assign({}, BASE, extra || {});
  const observers = [];
  const ctx = { navigator: { userAgent: UA, language: 'en-US', languages: ['en-US'] }, location: { href: 'https://site.example/page.html' } };
  vm.createContext(ctx);
  vm.runInContext('this.window = this; this.self = this; delete this.Temporal;', ctx);
  ctx.__observers = observers;
  vm.runInContext(DOM_CLASSES, ctx);
  const cfgEl = vm.runInContext('new Element("script")', ctx);
  cfgEl.id = CONFIG_ID;
  cfgEl.textContent = JSON.stringify(config);
  ctx.document = {
    documentElement: vm.runInContext('new Element("html")', ctx),
    getElementById(id) { return id === CONFIG_ID ? cfgEl : null; },
    createElement(tag) { return vm.runInContext('new Element(' + JSON.stringify(String(tag)) + ')', ctx); }
  };
  const run = (code) => vm.runInContext(code, ctx);
  ctx.__beforeInnerHtmlGet = run("Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML').get");
  vm.runInContext(PAGE_SRC, ctx);
  return {
    ctx, observers, run,
    el: () => run('new Element("div")'),
    text: (v) => run('new Text(' + JSON.stringify(String(v)) + ')')
  };
}

describe('GeoSpoof P3-GEO-05 DOM 插入包装', function () {
  it('appendChild / insertBefore / replaceChild 改写近期 ISO datetime', function () {
    const r = makeRealm();
    const iso = recentIso();
    const parent = r.el();
    const viaAppend = r.text(iso);
    parent.appendChild(viaAppend);
    expectSpoofed(viaAppend.nodeValue, iso);

    const viaInsert = r.text(iso);
    parent.insertBefore(viaInsert, viaAppend);
    expectSpoofed(viaInsert.nodeValue, iso);

    const viaReplace = r.text(iso);
    parent.replaceChild(viaReplace, viaInsert);
    expectSpoofed(viaReplace.nodeValue, iso);
  });

  it('append / prepend 改写近期 ISO datetime', function () {
    const r = makeRealm();
    const iso = recentIso();
    const parent = r.el();
    const a = r.text(iso), b = r.text(iso);
    parent.append(a);
    parent.prepend(b);
    expectSpoofed(a.nodeValue, iso);
    expectSpoofed(b.nodeValue, iso);
  });

  it('replaceWith 扫描父节点（被替换元素所在子树一并改写）', function () {
    const r = makeRealm();
    const iso = recentIso();
    const parent = r.el();
    const holder = r.el();
    const inner = r.text(iso);
    holder.appendChild(inner);
    parent.appendChild(holder);
    const fresh = r.el();
    holder.replaceWith(fresh);
    expectSpoofed(inner.nodeValue, iso);
  });

  it('insertAdjacentElement / insertAdjacentHTML 改写', function () {
    const r = makeRealm();
    const iso = recentIso();
    const host = r.el();
    const inserted = r.el();
    inserted.appendChild(r.text(iso));
    host.insertAdjacentElement('beforeend', inserted);
    expectSpoofed(inserted.childNodes[0].nodeValue, iso);

    const host2 = r.el();
    host2.insertAdjacentHTML('beforeend', iso);
    expectSpoofed(host2.childNodes[0].nodeValue, iso);
  });

  it('innerHTML setter 改写，且保持访问器形状（名称 / 不可构造 / 原生 toString）', function () {
    const r = makeRealm();
    const iso = recentIso();
    const host = r.el();
    host.innerHTML = iso;
    expectSpoofed(host.childNodes[0].nodeValue, iso);

    const shape = r.run(`(function(){
      var d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
      return {
        isAccessor: typeof d.set === 'function' && typeof d.get === 'function' && !('value' in d),
        setName: d.set.name,
        setStr: d.set.toString(),
        setOwnProto: Object.prototype.hasOwnProperty.call(d.set, 'prototype'),
        newThrows: (function(){ try { new d.set('x'); return false; } catch (e) { return e instanceof TypeError; } })(),
        enumerable: d.enumerable, configurable: d.configurable,
        sameGet: d.get === __beforeInnerHtmlGet
      };
    })()`);
    expect(shape.isAccessor).to.equal(true);
    expect(shape.setName).to.equal('set innerHTML');
    expect(shape.setStr).to.equal('function set innerHTML() { [native code] }');
    expect(shape.setOwnProto).to.equal(false);
    expect(shape.newThrows).to.equal(true);
    expect(shape.enumerable).to.equal(true);
    expect(shape.configurable).to.equal(true);
    expect(shape.sameGet).to.equal(true);
  });

  it('9 个入口的方法形状被掩码（[native code] / 无 own prototype / 不可 new）', function () {
    const r = makeRealm();
    const shape = r.run(`(function(){
      var out = {};
      function probe(proto, n) {
        var d = Object.getOwnPropertyDescriptor(proto, n);
        out[n] = {
          str: d.value.toString(), name: d.value.name,
          ownProto: Object.prototype.hasOwnProperty.call(d.value, 'prototype'),
          newThrows: (function(){ try { new d.value(); return false; } catch (e) { return e instanceof TypeError; } })()
        };
      }
      ['appendChild','insertBefore','replaceChild'].forEach(function (n) { probe(Node.prototype, n); });
      ['append','prepend','replaceWith','insertAdjacentElement','insertAdjacentHTML'].forEach(function (n) { probe(Element.prototype, n); });
      return out;
    })()`);
    expect(Object.keys(shape).length).to.equal(8);
    Object.keys(shape).forEach((n) => {
      expect(shape[n].str, n).to.equal('function ' + n + '() { [native code] }');
      expect(shape[n].name, n).to.equal(n);
      expect(shape[n].ownProto, n).to.equal(false);
      expect(shape[n].newThrows, n).to.equal(true);
    });
  });

  it('只改写 ≤10s 且带偏移的 ISO datetime：旧时间 / 无偏移 / 非 ISO 文本不动', function () {
    const r = makeRealm();
    const oldIso = new Date(Date.now() - 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const noOffset = new Date().toISOString().slice(0, 19);
    const plain = 'hello world 12:00:00';
    const parent = r.el();
    const t1 = r.text(oldIso), t2 = r.text(noOffset), t3 = r.text(plain);
    parent.append(t1, t2, t3);
    expect(t1.nodeValue).to.equal(oldIso);
    expect(t2.nodeValue).to.equal(noOffset);
    expect(t3.nodeValue).to.equal(plain);
  });

  it('带小数秒的 ISO datetime 保留小数部分', function () {
    const r = makeRealm();
    const iso = new Date().toISOString();
    const parent = r.el();
    const t = r.text(iso);
    parent.appendChild(t);
    const out = t.nodeValue;
    expect(/\.\d{3}\+09:00$/.test(out), 'frac kept: ' + out).to.equal(true);
    expect(Date.parse(out)).to.equal(Date.parse(iso));
  });

  it('MutationObserver 兜底：characterData 与 addedNodes 都被扫描，observe 覆盖 childList/subtree/characterData', function () {
    const r = makeRealm();
    expect(r.observers.length).to.equal(1);
    const ob = r.observers[0];
    expect(ob.opts && ob.opts.childList).to.equal(true);
    expect(ob.opts && ob.opts.subtree).to.equal(true);
    expect(ob.opts && ob.opts.characterData).to.equal(true);

    const iso = recentIso();
    const textNode = r.text('placeholder');
    textNode.nodeValue = iso;
    const added = r.el();
    added.appendChild(r.text(iso));
    ob.cb([{ type: 'characterData', target: textNode }, { type: 'childList', addedNodes: [added] }]);
    expectSpoofed(textNode.nodeValue, iso);
    expectSpoofed(added.childNodes[0].nodeValue, iso);
  });

  it('geo 关闭时不安装：入口方法保持原样、不创建 MutationObserver', function () {
    const r = makeRealm({ enabled: false });
    expect(r.observers.length).to.equal(0);
    const src = r.run('Node.prototype.appendChild.toString()');
    expect(src).to.not.equal('function appendChild() { [native code] }');
    const iso = recentIso();
    const parent = r.el();
    const t = r.text(iso);
    parent.appendChild(t);
    expect(t.nodeValue).to.equal(iso);
  });
});
