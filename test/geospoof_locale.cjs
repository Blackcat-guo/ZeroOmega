'use strict';
/* GeoSpoof P1-GEO-04 注入层测试：locale 引擎支持探测 + 7 个新 toLocale* 方法
   (Number / BigInt / Array toLocaleString、String localeCompare / toLocaleUpperCase /
   toLocaleLowerCase) + navigator.language(s) 访问器形状；不支持的标签整体按 off 处理。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const BASE = {
  enabled: false, lat: 0, lng: 0, accuracy: 10,
  tzOffset: 0, localeEnabled: true, locale: 'ja-JP', workerEnabled: false,
  webrtcEnabled: false, antiFingerprint: true
};
function cfg(extra) { return Object.assign({}, BASE, extra || {}); }

function makeRealm(config) {
  const ctx = {
    document: {
      getElementById(id) {
        return id === 'zeroomega-geo-config' ? { textContent: JSON.stringify(config) } : null;
      }
    },
    navigator: { userAgent: CHROME_UA, language: 'en-US', languages: ['en-US'] }
  };
  vm.createContext(ctx);
  const run = (code) => vm.runInContext(code, ctx);
  const before = run(`(function () {
    return {
      number: Number.prototype.toLocaleString,
      bigint: typeof BigInt === 'function' ? BigInt.prototype.toLocaleString : null,
      array: Array.prototype.toLocaleString,
      compare: String.prototype.localeCompare,
      upper: String.prototype.toLocaleUpperCase,
      lower: String.prototype.toLocaleLowerCase,
      numberDesc: Object.getOwnPropertyDescriptor(Number.prototype, 'toLocaleString'),
      compareDesc: Object.getOwnPropertyDescriptor(String.prototype, 'localeCompare'),
      upperDesc: Object.getOwnPropertyDescriptor(String.prototype, 'toLocaleUpperCase')
    };
  })()`);
  ctx.__b = before;
  vm.runInContext(PAGE_SRC, ctx);
  return { ctx, run, before };
}

describe('GeoSpoof P1-GEO-04 locale 方法', function () {
  describe('navigator.language / languages', function () {
    it('language 注入为伪 locale，languages 为主标签在前去重列表', function () {
      const r = makeRealm(cfg());
      expect(r.run('navigator.language')).to.equal('ja-JP');
      expect(Array.from(r.run('navigator.languages'))).to.deep.equal(['ja-JP', 'ja']);
    });

    it('language/languages 是访问器（getter 形状，无 value/writable），每次 languages 返回新副本', function () {
      const r = makeRealm(cfg());
      const d = r.run(`(function () {
        var a = Object.getOwnPropertyDescriptor(navigator, 'language');
        var b = Object.getOwnPropertyDescriptor(navigator, 'languages');
        return {
          aIsAccessor: !('value' in a) && typeof a.get === 'function',
          bIsAccessor: !('value' in b) && typeof b.get === 'function',
          aName: a.get.name, bName: b.get.name,
          aStr: a.get.toString(), bStr: b.get.toString(),
          aHasProto: Object.prototype.hasOwnProperty.call(a.get, 'prototype'),
          bHasProto: Object.prototype.hasOwnProperty.call(b.get, 'prototype'),
          aLen: a.get.length, bLen: b.get.length,
          same: navigator.languages === navigator.languages
        };
      })()`);
      expect(d.aIsAccessor).to.equal(true);
      expect(d.bIsAccessor).to.equal(true);
      expect(d.aName).to.equal('get language');
      expect(d.bName).to.equal('get languages');
      expect(d.aStr).to.equal('function get language() { [native code] }');
      expect(d.bStr).to.equal('function get languages() { [native code] }');
      expect(d.aHasProto).to.equal(false);
      expect(d.bHasProto).to.equal(false);
      expect(d.aLen).to.equal(0);
      expect(d.bLen).to.equal(0);
      expect(d.same).to.equal(false);
    });

    it('getter 不可 construct，直接摘出调用仍返回伪值', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var g = Object.getOwnPropertyDescriptor(navigator, 'language').get;
        var constructed = false;
        try { Reflect.construct(g, []); } catch (e) { constructed = e instanceof TypeError; }
        return { constructed: constructed, direct: g.call(navigator) };
      })()`);
      expect(out.constructed).to.equal(true);
      expect(out.direct).to.equal('ja-JP');
    });

    it('locale 为 en 时 languages 只有一项', function () {
      const r = makeRealm(cfg({ locale: 'en' }));
      expect(r.run('navigator.language')).to.equal('en');
      expect(Array.from(r.run('navigator.languages'))).to.deep.equal(['en']);
    });
  });

  describe('7 个新 toLocale* 方法', function () {
    it('Number.prototype.toLocaleString：默认请求注入伪 locale，显式 locale 原样透传', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var n = 1234567.891;
        return {
          injected: n.toLocaleString(),
          expected: n.toLocaleString('ja-JP'),
          explicit: n.toLocaleString('de-DE'),
          nativeExplicit: __b.number.call(n, 'de-DE'),
          supported: Intl.NumberFormat.supportedLocalesOf(['ja-JP']).length
        };
      })()`);
      expect(out.injected).to.equal(out.expected);
      expect(out.explicit).to.equal(out.nativeExplicit);
    });

    it('Number.prototype.toLocaleString：options 透传（currency / digit options）', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var n = 1234.5;
        return {
          injected: n.toLocaleString(undefined, { minimumFractionDigits: 3 }),
          expected: n.toLocaleString('ja-JP', { minimumFractionDigits: 3 })
        };
      })()`);
      expect(out.injected).to.equal(out.expected);
      expect(out.injected).to.contain('1,234.500');
    });

    it('Number.prototype.toLocaleString 被掩码为方法形状（native code / name / length / 不可 construct）', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var fn = Number.prototype.toLocaleString;
        var d = Object.getOwnPropertyDescriptor(Number.prototype, 'toLocaleString');
        var ctor = false;
        try { Reflect.construct(fn, []); } catch (e) { ctor = e instanceof TypeError; }
        return {
          str: fn.toString(), name: fn.name, length: fn.length,
          ownProto: Object.prototype.hasOwnProperty.call(fn, 'prototype'),
          writable: d.writable, enumerable: d.enumerable, configurable: d.configurable,
          ctor: ctor
        };
      })()`);
      expect(out.str).to.equal('function toLocaleString() { [native code] }');
      expect(out.name).to.equal('toLocaleString');
      expect(out.length).to.equal(r.before.numberDesc.value.length);
      expect(out.ownProto).to.equal(false);
      expect(out.writable).to.equal(r.before.numberDesc.writable);
      expect(out.enumerable).to.equal(r.before.numberDesc.enumerable);
      expect(out.configurable).to.equal(r.before.numberDesc.configurable);
      expect(out.ctor).to.equal(true);
    });

    it('BigInt.prototype.toLocaleString：默认注入伪 locale 且掩码', function () {
      const r = makeRealm(cfg());
      if (!r.before.bigint) this.skip();
      const out = r.run(`(function () {
        var n = 12345678901234567890n;
        return {
          injected: n.toLocaleString(),
          expected: n.toLocaleString('ja-JP'),
          explicit: n.toLocaleString('de-DE'),
          str: BigInt.prototype.toLocaleString.toString()
        };
      })()`);
      expect(out.injected).to.equal(out.expected);
      expect(out.injected).to.not.equal(out.explicit);
      expect(out.str).to.equal('function toLocaleString() { [native code] }');
    });

    it('Array.prototype.toLocaleString：默认请求注入伪 locale，元素结果与原生显式调用一致', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var a = [1234.5, new Date(0), 'x'];
        var nativeFn = __b.array;
        return {
          injected: a.toLocaleString(),
          expected: nativeFn.call(a, 'ja-JP'),
          explicit: a.toLocaleString('de-DE'),
          nativeExplicit: nativeFn.call(a, 'de-DE'),
          str: Array.prototype.toLocaleString.toString(),
          name: Array.prototype.toLocaleString.name
        };
      })()`);
      expect(out.injected).to.equal(out.expected);
      expect(out.explicit).to.equal(out.nativeExplicit);
      expect(out.str).to.equal('function toLocaleString() { [native code] }');
      expect(out.name).to.equal('toLocaleString');
    });

    it('String.prototype.localeCompare：locales 是第 2 个参数；默认请求注入伪 locale', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var nativeFn = __b.compare;
        return {
          injected: 'a'.localeCompare('B', undefined, { sensitivity: 'base' }),
          expected: nativeFn.call('a', 'B', 'ja-JP', { sensitivity: 'base' }),
          explicit: 'a'.localeCompare('B', 'de-DE', { sensitivity: 'base' }),
          nativeExplicit: nativeFn.call('a', 'B', 'de-DE', { sensitivity: 'base' }),
          str: String.prototype.localeCompare.toString()
        };
      })()`);
      expect(out.injected).to.equal(out.expected);
      expect(out.explicit).to.equal(out.nativeExplicit);
      expect(out.str).to.equal('function localeCompare() { [native code] }');
    });

    it('String.prototype.localeCompare：显式空数组 [] 视为默认请求；显式 locale 不被覆盖', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var nativeFn = __b.compare;
        return {
          emptyArr: 'ä'.localeCompare('z', []),
          expectedEmpty: nativeFn.call('ä', 'z', 'ja-JP'),
          explicitTr: 'i'.localeCompare('I', 'tr'),
          nativeTr: nativeFn.call('i', 'I', 'tr')
        };
      })()`);
      expect(out.emptyArr).to.equal(out.expectedEmpty);
      expect(out.explicitTr).to.equal(out.nativeTr);
    });

    it('String.prototype.toLocaleUpperCase：默认注入伪 locale，显式 tr 走原生特殊大小写', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var nativeFn = __b.upper;
        return {
          injected: 'i'.toLocaleUpperCase(),
          expected: nativeFn.call('i', 'ja-JP'),
          explicitTr: 'i'.toLocaleUpperCase('tr'),
          nativeTr: nativeFn.call('i', 'tr'),
          str: String.prototype.toLocaleUpperCase.toString(),
          name: String.prototype.toLocaleUpperCase.name,
          length: String.prototype.toLocaleUpperCase.length
        };
      })()`);
      expect(out.injected).to.equal('I');
      expect(out.injected).to.equal(out.expected);
      expect(out.explicitTr).to.equal(out.nativeTr);
      expect(out.explicitTr).to.equal('\u0130');
      expect(out.str).to.equal('function toLocaleUpperCase() { [native code] }');
      expect(out.name).to.equal('toLocaleUpperCase');
      expect(out.length).to.equal(r.before.upperDesc.value.length);
    });

    it('String.prototype.toLocaleLowerCase：默认注入伪 locale，显式 lt 保留特殊规则', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var nativeFn = __b.lower;
        return {
          injected: 'I'.toLocaleLowerCase(),
          expected: nativeFn.call('I', 'ja-JP'),
          explicit: 'I\u0307'.toLocaleLowerCase('lt'),
          nativeExplicit: nativeFn.call('I\u0307', 'lt'),
          str: String.prototype.toLocaleLowerCase.toString(),
          name: String.prototype.toLocaleLowerCase.name
        };
      })()`);
      expect(out.injected).to.equal('i');
      expect(out.injected).to.equal(out.expected);
      expect(out.explicit).to.equal(out.nativeExplicit);
      expect(out.str).to.equal('function toLocaleLowerCase() { [native code] }');
      expect(out.name).to.equal('toLocaleLowerCase');
    });

    it('方法形状：7 个方法均无 own prototype、不可 construct、toString 掩码', function () {
      const r = makeRealm(cfg());
      const out = r.run(`(function () {
        var fns = [
          Number.prototype.toLocaleString,
          typeof BigInt === 'function' ? BigInt.prototype.toLocaleString : null,
          Array.prototype.toLocaleString,
          String.prototype.localeCompare,
          String.prototype.toLocaleUpperCase,
          String.prototype.toLocaleLowerCase
        ].filter(Boolean);
        return fns.map(function (fn) {
          var ctor = false;
          try { Reflect.construct(fn, []); } catch (e) { ctor = e instanceof TypeError; }
          return {
            name: fn.name, str: fn.toString(),
            ownProto: Object.prototype.hasOwnProperty.call(fn, 'prototype'),
            ctor: ctor
          };
        });
      })()`);
      expect(out.length).to.equal(r.before.bigint ? 6 : 5);
      for (const item of out) {
        expect(item.ownProto).to.equal(false);
        expect(item.ctor).to.equal(true);
        expect(item.str).to.equal(`function ${item.name}() { [native code] }`);
      }
    });
  });

  describe('locale 引擎支持探测（不支持 → 整体 off，不半应用）', function () {
    it('非法标签 zz-ZZ：不抛错，navigator.language 保持原生，7 个方法保持原生引用', function () {
      const r = makeRealm(cfg({ locale: 'zz-ZZ' }));
      expect(r.run('navigator.language')).to.equal('en-US');
      expect(Array.from(r.run('navigator.languages'))).to.deep.equal(['en-US']);
      expect(r.run('Number.prototype.toLocaleString === __b.number')).to.equal(true);
      expect(r.run('Array.prototype.toLocaleString === __b.array')).to.equal(true);
      expect(r.run('String.prototype.localeCompare === __b.compare')).to.equal(true);
      expect(r.run('String.prototype.toLocaleUpperCase === __b.upper')).to.equal(true);
      expect(r.run('String.prototype.toLocaleLowerCase === __b.lower')).to.equal(true);
      if (r.before.bigint) {
        expect(r.run('BigInt.prototype.toLocaleString === __b.bigint')).to.equal(true);
      }
      const d = r.run(`Object.getOwnPropertyDescriptor(navigator, 'language')`);
      expect(d.value).to.equal('en-US');
    });

    it('非法语法标签 not_a_tag：整体 off，不抛 RangeError', function () {
      const r = makeRealm(cfg({ locale: 'not_a_tag' }));
      expect(r.run('navigator.language')).to.equal('en-US');
      expect(r.run('Number.prototype.toLocaleString === __b.number')).to.equal(true);
    });

    it('空串标签：整体 off', function () {
      const r = makeRealm(cfg({ locale: '' }));
      expect(r.run('navigator.language')).to.equal('en-US');
      expect(r.run('Number.prototype.toLocaleString === __b.number')).to.equal(true);
    });

    it('localeEnabled=false（仅 geo）时不安装 locale 方法与 navigator 访问器', function () {
      const r = makeRealm(cfg({ enabled: true, localeEnabled: false, locale: 'ja-JP', tzOffset: 9 }));
      expect(r.run('navigator.language')).to.equal('en-US');
      expect(r.run('Number.prototype.toLocaleString === __b.number')).to.equal(true);
      // geo 轴仍生效
      expect(r.run('new Date(0).getHours()')).to.equal(9);
    });

    it('受支持的子标签（ja / en-US / de-DE）正常安装', function () {
      for (const tag of ['ja', 'en-US', 'de-DE']) {
        const r = makeRealm(cfg({ locale: tag }));
        expect(r.run('navigator.language')).to.equal(tag);
        expect(r.run('Number.prototype.toLocaleString.toString()')).to.equal('function toLocaleString() { [native code] }');
        expect(r.run('Number.prototype.toLocaleString === __b.number')).to.equal(false);
      }
    });

    it('探测用原生 Intl.DateTimeFormat（不因后续覆盖而误判）', function () {
      const r = makeRealm(cfg({ locale: 'ja-JP' }));
      const out = r.run(`(function () {
        var a = (1234.5).toLocaleString();
        var b = (1234.5).toLocaleString('ja-JP');
        return { a: a, b: b };
      })()`);
      expect(out.a).to.equal(out.b);
      expect(out.a).to.contain('1,234');
    });
  });
});
