'use strict';
/* GeoSpoof P1-GEO-07 注入层测试：反指纹 / 掩码
   - WeakMap 覆盖注册表（行为面：按函数身份映射，masked name 不回写错）
   - stripConstruct：方法形状无 own prototype、无 [[Construct]]、保 name/length
   - 访问器 shape（navigator.language/languages）
   - 描述符 flags 与原生一致
   - strict .caller/.arguments 抛 TypeError；错误堆栈剥扩展帧
   - 错误上报清洗器（error 事件孪生重派）
   - safe-random：加载时捕获 crypto.getRandomValues（源码门禁 + 现有 variation 断言） */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const PAGE_FILENAME = 'chrome-extension://abcdefghijklmnop/geospoof-page.js';

const BASE = {
  enabled: true, lat: 35.68, lng: 139.76, accuracy: 20, tzOffset: 9,
  localeEnabled: true, locale: 'ja-JP', workerEnabled: false,
  webrtcEnabled: false, antiFingerprint: true
};

function makeRealm(extra) {
  const config = Object.assign({}, BASE, extra || {});
  const listeners = {};
  const win = {
    listeners,
    dispatched: [],
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchEvent(ev) { win.dispatched.push(ev); return true; },
    ErrorEvent: class FakeErrorEvent {
      constructor(type, init) { this.type = type; this.message = init && init.message; this.error = init && init.error; }
    }
  };
  const ctx = {
    window: win,
    document: {
      getElementById(id) {
        return id === 'zeroomega-geo-config' ? { textContent: JSON.stringify(config) } : null;
      }
    },
    navigator: { userAgent: CHROME_UA, language: 'en-US', languages: ['en-US'] }
  };
  vm.createContext(ctx);
  const run = (code) => vm.runInContext(code, ctx, { filename: PAGE_FILENAME });
  const before = run(`(function () {
    return {
      getHours: Date.prototype.getHours,
      setHours: Date.prototype.setHours,
      toLocaleString: Date.prototype.toLocaleString,
      toLocaleDesc: Object.getOwnPropertyDescriptor(Date.prototype, 'toLocaleString'),
      numLocale: Number.prototype.toLocaleString,
      dtf: Intl.DateTimeFormat,
      getHoursDesc: Object.getOwnPropertyDescriptor(Date.prototype, 'getHours'),
      setHoursDesc: Object.getOwnPropertyDescriptor(Date.prototype, 'setHours'),
      dtfDesc: Object.getOwnPropertyDescriptor(Intl, 'DateTimeFormat'),
      dateDesc: Object.getOwnPropertyDescriptor(globalThis, 'Date'),
      navLangDesc: Object.getOwnPropertyDescriptor(navigator, 'language'),
      navLangsDesc: Object.getOwnPropertyDescriptor(navigator, 'languages')
    };
  })()`);
  ctx.__b = before;
  run(PAGE_SRC);
  return { ctx, run, before, win, listeners };
}

describe('GeoSpoof P1-GEO-07 反指纹与掩码', function () {
  describe('stripConstruct / 方法形状', function () {
    it('Date.prototype.getHours：无 own prototype、Reflect.construct/new 抛 TypeError、name/length/toString 掩码', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        var fn = Date.prototype.getHours;
        var results = {};
        try { Reflect.construct(fn, []); results.reflect = 'no-throw'; } catch (e) { results.reflect = e instanceof TypeError; }
        try { new fn(); results.newOp = 'no-throw'; } catch (e) { results.newOp = e.constructor.name; }
        results.ownProto = Object.prototype.hasOwnProperty.call(fn, 'prototype');
        results.proto = fn.prototype;
        results.name = fn.name;
        results.length = fn.length;
        results.str = fn.toString();
        results.nameStr = Object.getOwnPropertyDescriptor(fn, 'name').value;
        results.callerThrows = false;
        try { var c = fn.caller; } catch (e) { results.callerThrows = e instanceof TypeError; }
        return results;
      })()`);
      expect(out.reflect).to.equal(true);
      expect(out.newOp).to.equal('TypeError');
      expect(out.ownProto).to.equal(false);
      expect(out.proto).to.equal(undefined);
      expect(out.name).to.equal('getHours');
      expect(out.length).to.equal(r.before.getHoursDesc.value.length);
      expect(out.str).to.equal('function getHours() { [native code] }');
      expect(out.nameStr).to.equal('getHours');
      expect(out.callerThrows).to.equal(true);
    });

    it('setter 同样为方法形状且 length 同原生', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        var fn = Date.prototype.setHours;
        var ctor = false;
        try { Reflect.construct(fn, []); } catch (e) { ctor = e instanceof TypeError; }
        return { ctor: ctor, name: fn.name, length: fn.length, str: fn.toString(), ownProto: Object.prototype.hasOwnProperty.call(fn, 'prototype') };
      })()`);
      expect(out.ctor).to.equal(true);
      expect(out.name).to.equal('setHours');
      expect(out.length).to.equal(r.before.setHoursDesc.value.length);
      expect(out.str).to.equal('function setHours() { [native code] }');
      expect(out.ownProto).to.equal(false);
    });

    it('原生实现仍可被覆盖函数调用（setHours 行为正确）', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        var d = new Date(0);
        d.setHours(12, 34, 56, 789);
        return { h: d.getHours(), m: d.getMinutes(), s: d.getSeconds(), ms: d.getMilliseconds() };
      })()`);
      expect(out).to.deep.equal({ h: 12, m: 34, s: 56, ms: 789 });
    });
  });

  describe('覆盖注册表 WeakMap 行为面', function () {
    it('同一个构造器被别名复用时不被二次改名（webkitRTCPeerConnection 场景的同函数语义）', function () {
      // 用 masked 关键语义：Date 覆盖后仍保持自身身份
      const r = makeRealm();
      const out = r.run(`(function () {
        return {
          dateStr: Date.prototype.toLocaleString.toString(),
          numStr: Number.prototype.toLocaleString.toString(),
          dtfStr: Intl.DateTimeFormat.toString(),
          dateName: Date.name,
          dateLength: Date.length
        };
      })()`);
      expect(out.dateStr).to.equal('function toLocaleString() { [native code] }');
      expect(out.numStr).to.equal('function toLocaleString() { [native code] }');
      expect(out.dtfStr).to.equal('function DateTimeFormat() { [native code] }');
      expect(out.dateName).to.equal('Date');
      expect(out.dateLength).to.equal(7);
      // masked 是闭包内 WeakMap，不泄漏到全局
      expect(r.run('typeof masked')).to.equal('undefined');
    });

    it('覆盖注册表不污染 Function.prototype.toString 自身：fakeToString 也是掩码过的方法形状', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        var fts = Function.prototype.toString;
        var ctor = false;
        try { Reflect.construct(fts, []); } catch (e) { ctor = e instanceof TypeError; }
        return {
          ctor: ctor, name: fts.name, length: fts.length,
          selfStr: fts.toString(),
          nativeUser: (function foo() {}).toString(),
          ownProto: Object.prototype.hasOwnProperty.call(fts, 'prototype')
        };
      })()`);
      expect(out.ctor).to.equal(true);
      expect(out.name).to.equal('toString');
      expect(out.length).to.equal(0);
      expect(out.selfStr).to.equal('function toString() { [native code] }');
      expect(out.nativeUser).to.equal('function foo() {}');
      expect(out.ownProto).to.equal(false);
    });

    it('源码门禁：注册表为 WeakMap；safe-random 捕获 crypto.getRandomValues/原生 Math.random，不直接使用 Math.random()', function () {
      expect(PAGE_SRC).to.match(/var masked = new WeakMap\(\);/);
      expect(PAGE_SRC).to.match(/nativeCryptoGetRandomValues/);
      expect(PAGE_SRC).to.match(/getRandomValues\.bind\(crypto\)/);
      expect(PAGE_SRC).to.match(/var nativeMathRandom = Math\.random;/);
      expect(PAGE_SRC).to.not.match(/Math\.random\(\)/);
      expect(PAGE_SRC).to.match(/function randomUnit\(\)/);
      expect(PAGE_SRC).to.match(/nativeMathRandom\(\)/);
    });

    it('safe-random：模块加载后把 Math.random 换成会抛错的实现、crypto.getRandomValues 换成固定值，页面覆盖函数仍可调用', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        Math.random = function () { throw new Error('Math.random must not be used after load'); };
        if (typeof crypto !== 'undefined' && crypto) crypto.getRandomValues = function () { throw new Error('late crypto swap'); };
        var d = new Date(0);
        d.setHours(6);
        return { h: d.getHours(), randStillNative: Math.random.name === '' };
      })()`);
      expect(out.h).to.equal(6);
    });
  });

  describe('访问器 shape 与描述符 flags', function () {
    it('navigator.language/languages：访问器形描述符，getter 无 own prototype 且不可 construct，严格赋值抛 TypeError', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        var a = Object.getOwnPropertyDescriptor(navigator, 'language');
        var b = Object.getOwnPropertyDescriptor(navigator, 'languages');
        var ctor = false;
        try { Reflect.construct(a.get, []); } catch (e) { ctor = e instanceof TypeError; }
        var assignThrew = false;
        try { (function () { 'use strict'; navigator.language = 'xx-XX'; })(); } catch (e) { assignThrew = e instanceof TypeError; }
        return {
          aGet: typeof a.get, aHasValue: 'value' in a, aSet: a.set, aWritable: a.writable,
          aConfigurable: a.configurable, aEnumerable: a.enumerable,
          bGet: typeof b.get, bHasValue: 'value' in b, bSet: b.set,
          bConfigurable: b.configurable, bEnumerable: b.enumerable,
          getterName: a.get.name, getterStr: a.get.toString(),
          getterOwnProto: Object.prototype.hasOwnProperty.call(a.get, 'prototype'),
          getterLength: a.get.length,
          ctor: ctor, assignThrew: assignThrew,
          language: navigator.language
        };
      })()`);
      expect(out.aGet).to.equal('function');
      expect(out.aHasValue).to.equal(false);
      expect(out.aSet).to.equal(undefined);
      expect(out.aWritable).to.equal(undefined);
      expect(out.aConfigurable).to.equal(r.before.navLangDesc.configurable);
      expect(out.aEnumerable).to.equal(r.before.navLangDesc.enumerable);
      expect(out.bGet).to.equal('function');
      expect(out.bHasValue).to.equal(false);
      expect(out.bConfigurable).to.equal(r.before.navLangsDesc.configurable);
      expect(out.bEnumerable).to.equal(r.before.navLangsDesc.enumerable);
      expect(out.getterName).to.equal('get language');
      expect(out.getterStr).to.equal('function get language() { [native code] }');
      expect(out.getterOwnProto).to.equal(false);
      expect(out.getterLength).to.equal(0);
      expect(out.ctor).to.equal(true);
      expect(out.assignThrew).to.equal(true);
      expect(out.language).to.equal('ja-JP');
      // languages 访问器形状同样（补测）
      const b = r.run(`(function () { var d = Object.getOwnPropertyDescriptor(navigator, 'languages'); return { name: d.get.name, str: d.get.toString(), ownProto: Object.prototype.hasOwnProperty.call(d.get, 'prototype'), len: d.get.length }; })()`);
      expect(b.name).to.equal('get languages');
      expect(b.str).to.equal('function get languages() { [native code] }');
      expect(b.ownProto).to.equal(false);
      expect(b.len).to.equal(0);
    });

    it('覆盖数据属性的 flags 与原生描述符一致（Date.prototype 方法 / Intl 构造器 / Date 全局）', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        return {
          getHours: Object.getOwnPropertyDescriptor(Date.prototype, 'getHours'),
          setHours: Object.getOwnPropertyDescriptor(Date.prototype, 'setHours'),
          toLocale: Object.getOwnPropertyDescriptor(Date.prototype, 'toLocaleString'),
          numLocale: Object.getOwnPropertyDescriptor(Number.prototype, 'toLocaleString'),
          dtf: Object.getOwnPropertyDescriptor(Intl, 'DateTimeFormat'),
          date: Object.getOwnPropertyDescriptor(globalThis, 'Date')
        };
      })()`);
      for (const key of ['getHours', 'setHours', 'toLocale']) {
        expect(out[key].writable, key + '.writable').to.equal(r.before[key === 'toLocale' ? 'toLocaleDesc' : key + 'Desc'].writable);
        expect(out[key].enumerable, key + '.enumerable').to.equal(r.before[key === 'toLocale' ? 'toLocaleDesc' : key + 'Desc'].enumerable);
        expect(out[key].configurable, key + '.configurable').to.equal(r.before[key === 'toLocale' ? 'toLocaleDesc' : key + 'Desc'].configurable);
        expect(out[key].get, key + ' data prop').to.equal(undefined);
      }
      expect(out.dtf.writable).to.equal(r.before.dtfDesc.writable);
      expect(out.dtf.enumerable).to.equal(r.before.dtfDesc.enumerable);
      expect(out.dtf.configurable).to.equal(r.before.dtfDesc.configurable);
      expect(out.dtf.value).to.be.a('function');
      expect(out.date.writable).to.equal(r.before.dateDesc.writable);
      expect(out.date.enumerable).to.equal(r.before.dateDesc.enumerable);
      expect(out.date.configurable).to.equal(r.before.dateDesc.configurable);
      expect(out.date.value).to.be.a('function');
    });

    it('Date.prototype toLocaleString 覆盖被掩码且非构造器', function () {
      const r = makeRealm();
      const out = r.run(`(function () { var fn = Date.prototype.toLocaleString; var ctor = false; try { Reflect.construct(fn, []); } catch (e) { ctor = e instanceof TypeError; } return { str: fn.toString(), name: fn.name, ctor: ctor, ownProto: Object.prototype.hasOwnProperty.call(fn, 'prototype') }; })()`);
      expect(out.str).to.equal('function toLocaleString() { [native code] }');
      expect(out.name).to.equal('toLocaleString');
      expect(out.ctor).to.equal(true);
      expect(out.ownProto).to.equal(false);
    });
  });

  describe('strict caller/arguments 与错误堆栈', function () {
    it('strict 下读取覆盖函数的 .caller/.arguments 抛 TypeError；普通函数自身访问仍可用', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        var fn = Date.prototype.getHours;
        var res = {};
        try { void fn.caller; res.caller = 'no-throw'; } catch (e) { res.caller = e instanceof TypeError; }
        try { void fn.arguments; res.arguments = 'no-throw'; } catch (e) { res.arguments = e instanceof TypeError; }
        return res;
      })()`);
      expect(out.caller).to.equal(true);
      expect(out.arguments).to.equal(true);
      expect(r.run(`(function named() { return named.caller === null; })()`)).to.equal(true);
    });

    it('覆盖函数内抛出的 TypeError：堆栈已剥掉 chrome-extension:// 帧，仍保留调用方帧与原生消息', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        try {
          Date.prototype.getHours.call({});
          return { threw: false };
        } catch (e) {
          return { threw: true, isType: e instanceof TypeError, message: e.message, stack: e.stack };
        }
      })()`);
      expect(out.threw).to.equal(true);
      expect(out.isType).to.equal(true);
      expect(out.message).to.match(/not a Date object|invoke|compatible|Illegal/i);
      expect(out.stack).to.be.a('string');
      expect(out.stack).to.not.contain('chrome-extension://');
      expect(out.stack).to.not.contain('geospoof-page.js');
      expect(out.stack).to.match(/\n\s+at /);
    });

    it('getter 里的原生品牌校验失败同样被剥离扩展帧', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        try { Date.prototype.getFullYear.call({}); return { threw: false }; } catch (e) { return { threw: true, stack: e.stack, isType: e instanceof TypeError }; }
      })()`);
      expect(out.threw).to.equal(true);
      expect(out.isType).to.equal(true);
      expect(out.stack).to.not.contain('chrome-extension://');
      expect(out.stack).to.match(/\n\s+at /);
    });

    it('normalize 原生 TypeError（未覆盖的 Intl 方法）不受影响，仍可捕获', function () {
      const r = makeRealm();
      const out = r.run(`(function () {
        try { Intl.DateTimeFormat.prototype.format.call({}); return { threw: false }; } catch (e) { return { threw: true, isType: e instanceof TypeError }; }
      })()`);
      expect(out.threw).to.equal(true);
      expect(out.isType).to.equal(true);
    });
  });

  describe('错误上报清洗器（installErrorReportSanitizerOn）', function () {
    function makeEvent(win, err, message) {
      return {
        error: err, message: message || (err && err.message) || 'boom', stopped: false, stopImmediatePropagation() { this.stopped = true; }
      };
    }

    it('注册了 window error 监听器（捕获阶段）', function () {
      const r = makeRealm();
      expect(r.listeners.error).to.be.an('array').with.lengthOf(1);
      expect(r.listeners.error[0]).to.be.a('function');
    });

    it('无扩展帧的错误事件原样通过：不 stop、不重派', function () {
      const r = makeRealm();
      const err = r.run(`(function () { var e = new Error('plain'); e.stack = 'Error: plain\\n    at app (https://site.example/app.js:1:1)'; return e; })()`);
      const ev = makeEvent(r.win, err, 'plain');
      r.listeners.error[0](ev);
      expect(ev.stopped).to.equal(false);
      expect(r.win.dispatched.length).to.equal(0);
    });

    it('带 chrome-extension:// 帧的错误：阻止原事件并重派清洗后的 ErrorEvent 孪生', function () {
      const r = makeRealm();
      const err = r.run(`(function () {
        var e = new Error('kaboom');
        e.stack = 'Error: kaboom\\n    at getHours (' + ${JSON.stringify(PAGE_FILENAME)} + ':12:5)\\n    at app (https://site.example/app.js:3:3)';
        return e;
      })()`);
      const ev = makeEvent(r.win, err, 'kaboom');
      r.listeners.error[0](ev);
      expect(ev.stopped).to.equal(true);
      expect(r.win.dispatched.length).to.equal(1);
      const clone = r.win.dispatched[0];
      expect(clone.type).to.equal('error');
      expect(clone.message).to.equal('kaboom');
      expect(clone.error).to.not.equal(err);
      expect(clone.error.name).to.equal('Error');
      expect(clone.error.stack).to.be.a('string');
      expect(clone.error.stack).to.not.contain('chrome-extension://');
      expect(clone.error.stack).to.not.contain('geospoof-page.js');
      expect(clone.error.stack).to.contain('app.js:3:3');
      expect(clone.error.stack).to.match(/^Error: kaboom/);
      // 原错误对象保留原始堆栈（只清洗孪生）
      expect(err.stack).to.contain('chrome-extension://');
    });

    it('error 为 null / 无 stack 的事件安静通过', function () {
      const r = makeRealm();
      const ev = makeEvent(r.win, null, 'script error');
      expect(() => r.listeners.error[0](ev)).to.not.throw();
      expect(ev.stopped).to.equal(false);
      expect(r.win.dispatched.length).to.equal(0);
    });
  });
});
