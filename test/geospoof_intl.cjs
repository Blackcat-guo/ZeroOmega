'use strict';
/* GeoSpoof P1-GEO-03 注入层测试：Intl 9 个构造器（DateTimeFormat / NumberFormat / Collator /
   RelativeTimeFormat / ListFormat / PluralRules / DisplayNames / Segmenter / DurationFormat）的
   resolvedOptions 真构造 + new.target 保真 + 构造器形状镜像 + supportedLocalesOf 透传，
   以及小数偏移 → IANA 别名表的真实格式化（P1-GEO-02 加强项）。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const INTL_NAMES = ['DateTimeFormat', 'NumberFormat', 'Collator', 'RelativeTimeFormat', 'ListFormat', 'PluralRules', 'DisplayNames', 'Segmenter', 'DurationFormat'];

const BASE = {
  enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 20,
  tzOffset: 9, localeEnabled: false, locale: '', workerEnabled: false, antiFingerprint: true
};
function cfg(extra) { return Object.assign({}, BASE, extra || {}); }
const JA = { localeEnabled: true, locale: 'ja-JP' };

function makeIntlRealm(config, extras) {
  const ctx = Object.assign({
    document: {
      getElementById(id) {
        return id === 'zeroomega-geo-config' ? { textContent: JSON.stringify(config) } : null;
      }
    },
    navigator: { userAgent: CHROME_UA, language: 'en-US', languages: ['en-US'] }
  }, extras || {});
  vm.createContext(ctx);
  const run = (code) => vm.runInContext(code, ctx);
  const before = run(`(function () {
    var names = ${JSON.stringify(INTL_NAMES)};
    var out = {
      Intl: Intl, ctors: {}, protos: {}, supported: {}, keys: {}, ctorDesc: {},
      roNative: Intl.DateTimeFormat.prototype.resolvedOptions,
      defaultLocale: new Intl.DateTimeFormat().resolvedOptions().locale,
      realTimeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      canonical: Intl.getCanonicalLocales, localeCtor: Intl.Locale
    };
    names.forEach(function (n) {
      var C = Intl[n];
      out.ctors[n] = C;
      if (typeof C === 'function') {
        out.protos[n] = C.prototype;
        out.supported[n] = C.supportedLocalesOf;
        out.keys[n] = Reflect.ownKeys(C).map(String);
        var cd = Object.getOwnPropertyDescriptor(C.prototype, 'constructor');
        out.ctorDesc[n] = cd ? [cd.writable, cd.enumerable, cd.configurable] : null;
      }
    });
    return out;
  })()`);
  vm.runInContext(PAGE_SRC, ctx);
  return { ctx, run, before };
}

function flags(obj, key) {
  const d = Object.getOwnPropertyDescriptor(obj, key);
  if (!d) return null;
  if (!('value' in d)) return { accessor: true, enumerable: d.enumerable, configurable: d.configurable };
  return { accessor: false, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable };
}

function constructExpr(name, C) {
  return name === 'DisplayNames' ? `new ${C}(undefined, { type: 'language' })` : `new ${C}()`;
}

describe('GeoSpoof P1-GEO-03 Intl 注入层', function () {
  describe('9 个构造器统一覆盖（若引擎提供）', function () {
    for (const name of INTL_NAMES) {
      it(`Intl.${name}：被覆盖为掩码函数，name/length/prototype 同原生，默认 locale 为伪 locale`, function () {
        const r = makeIntlRealm(cfg(JA));
        const native = r.before.ctors[name];
        if (typeof native !== 'function') {
          // 引擎无此构造器（如旧版无 DurationFormat）：不伪造
          expect(r.run(`typeof Intl.${name}`)).to.equal('undefined');
          return;
        }
        const patched = r.run(`Intl.${name}`);
        expect(typeof patched).to.equal('function');
        expect(patched).to.not.equal(native);
        expect(r.run(`Intl.${name}.toString()`)).to.equal(`function ${name}() { [native code] }`);
        expect(patched.name).to.equal(name);
        expect(patched.length).to.equal(native.length);
        expect(patched.prototype).to.equal(r.before.protos[name]);
        expect(r.run(`Object.getPrototypeOf(Intl.${name}) === Function.prototype`)).to.equal(true);
        expect(r.run(`Intl.${name}.prototype.constructor === Intl.${name}`)).to.equal(true);
        const res = r.run(`(function () {
          var x = ${constructExpr(name, `Intl.${name}`)};
          var ro = x.resolvedOptions();
          return {
            inst: x instanceof Intl.${name},
            proto: Object.getPrototypeOf(x) === Intl.${name}.prototype,
            locale: ro.locale,
            roProtoIsObjectProto: Object.getPrototypeOf(ro) === Object.prototype,
            roKeys: Object.keys(ro).length > 0
          };
        })()`);
        expect(res.inst, 'instanceof').to.equal(true);
        expect(res.proto, 'prototype').to.equal(true);
        expect(res.locale, 'default locale').to.equal('ja-JP');
        expect(res.roProtoIsObjectProto, 'resolvedOptions returns a fresh plain object').to.equal(true);
        expect(res.roKeys).to.equal(true);
      });
    }

    it('DurationFormat 专项：若存在则被覆盖且能真实格式化时长', function () {
      const r = makeIntlRealm(cfg(JA));
      if (typeof r.before.ctors.DurationFormat !== 'function') {
        expect(r.run('typeof Intl.DurationFormat')).to.equal('undefined');
        return;
      }
      expect(r.run('Intl.DurationFormat.toString()')).to.equal('function DurationFormat() { [native code] }');
      expect(r.run("new Intl.DurationFormat('en', { style: 'long' }).format({ hours: 1, minutes: 30 })")).to.equal('1 hour, 30 minutes');
      expect(r.run('new Intl.DurationFormat().resolvedOptions().locale')).to.equal('ja-JP');
      expect(r.run("new Intl.DurationFormat('de-DE').resolvedOptions().locale")).to.equal('de-DE');
      // 伪 locale 非法/不支持时回退原始参数，不破坏页面原本可完成的构造
      expect(r.run('typeof new Intl.DurationFormat().format({ seconds: 5 })')).to.equal('string');
    });

    it('Intl 命名空间其余成员原样保留（Intl.Locale / getCanonicalLocales / Intl 对象本身）', function () {
      const r = makeIntlRealm(cfg(JA));
      expect(r.run('Intl')).to.equal(r.before.Intl);
      expect(r.run('Intl.Locale')).to.equal(r.before.localeCtor);
      expect(r.run('Intl.getCanonicalLocales')).to.equal(r.before.canonical);
      expect(r.run("Intl.getCanonicalLocales('ja-jp').join(',')")).to.equal('ja-JP');
      expect(r.run("new Intl.Locale('ja-JP').toString()")).to.equal('ja-JP');
      const desc = r.run('(function () { var d = Object.getOwnPropertyDescriptor(Intl, "DateTimeFormat"); return [d.writable, d.enumerable, d.configurable]; })()');
      expect(Array.from(desc)).to.deep.equal([true, false, true]);
    });
  });

  describe('resolvedOptions：真用伪 tag / timeZone 构造并保留原生引用', function () {
    it('DateTimeFormat().resolvedOptions() 报告伪时区与伪 locale（真构造，非事后改属性）', function () {
      const r = makeIntlRealm(cfg(JA));
      const ro = r.run('new Intl.DateTimeFormat().resolvedOptions()');
      expect(ro.timeZone).to.equal('Etc/GMT-9');
      expect(ro.locale).to.equal('ja-JP');
      expect(ro.calendar).to.be.a('string');
      expect(ro.numberingSystem).to.be.a('string');
      // 返回的是原生真构造产生的普通对象（VM 的 Object.prototype）
      expect(Object.getPrototypeOf(ro)).to.equal(r.run('Object.prototype'));
      // 每次调用都重新施加伪 locale：改写返回对象不会污染后续结果
      const res = r.run(`(function () {
        var a = new Intl.DateTimeFormat();
        var ro1 = a.resolvedOptions();
        ro1.locale = 'xx-XX';
        ro1.timeZone = 'UTC';
        var ro2 = a.resolvedOptions();
        var ro3 = a.resolvedOptions();
        return { l2: ro2.locale, tz2: ro2.timeZone, fresh: ro1 !== ro2, l3: ro3.locale };
      })()`);
      expect(res.l2).to.equal('ja-JP');
      expect(res.tz2).to.equal('Etc/GMT-9');
      expect(res.fresh).to.equal(true);
      expect(res.l3).to.equal('ja-JP');
    });

    it('显式 locales 不被伪 locale 覆盖；timeZone 仍注入；格式化为真实 +09', function () {
      const r = makeIntlRealm(cfg(JA));
      const res = r.run(`(function () {
        var a = new Intl.DateTimeFormat('en-US');
        var b = new Intl.DateTimeFormat(['en-GB', 'fr'], { hour: '2-digit', hour12: false });
        var c = new Intl.DateTimeFormat('ja-JP', { timeZone: 'UTC' });
        var d = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false });
        return {
          aLocale: a.resolvedOptions().locale, aTz: a.resolvedOptions().timeZone,
          bLocale: b.resolvedOptions().locale, bTz: b.resolvedOptions().timeZone,
          cLocale: c.resolvedOptions().locale, cTz: c.resolvedOptions().timeZone, cFmt: c.format(new Date(0)),
          dLocale: d.resolvedOptions().locale, dTz: d.resolvedOptions().timeZone, dFmt: d.format(new Date(0))
        };
      })()`);
      expect(res.aLocale).to.equal('en-US');
      expect(res.aTz).to.equal('Etc/GMT-9');
      expect(res.bLocale).to.equal('en-GB');
      expect(res.bTz).to.equal('Etc/GMT-9');
      expect(res.cLocale).to.equal('ja-JP');
      expect(res.cTz).to.equal('UTC'); // 显式 timeZone 不被覆盖
      expect(res.cFmt).to.match(/1970/);
      expect(res.dLocale).to.equal('en-GB');
      expect(res.dTz).to.equal('Etc/GMT-9');
      expect(res.dFmt).to.equal('09');
    });

    it('resolvedOptions 被包装但掩码为 [native code]，name/length/描述符 flags 同原生', function () {
      const r = makeIntlRealm(cfg(JA));
      const patched = r.run('Intl.DateTimeFormat.prototype.resolvedOptions');
      expect(patched).to.not.equal(r.before.roNative);
      expect(r.run('Intl.DateTimeFormat.prototype.resolvedOptions.toString()')).to.equal('function resolvedOptions() { [native code] }');
      expect(r.run('Intl.DateTimeFormat.prototype.resolvedOptions.name')).to.equal('resolvedOptions');
      expect(r.run('Intl.DateTimeFormat.prototype.resolvedOptions.length')).to.equal(0);
      expect(flags(r.run('Intl.DateTimeFormat.prototype'), 'resolvedOptions')).to.deep.equal(flags(r.before.ctors.DateTimeFormat.prototype, 'resolvedOptions'));
      // 其它构造器的 resolvedOptions 同样被包装且可报告伪 locale
      for (const name of ['NumberFormat', 'Collator', 'RelativeTimeFormat', 'ListFormat', 'PluralRules', 'Segmenter']) {
        expect(r.run(`Intl.${name}.prototype.resolvedOptions.toString()`), name).to.equal('function resolvedOptions() { [native code] }');
        expect(r.run(`new Intl.${name}().resolvedOptions().locale`), name).to.equal('ja-JP');
      }
      // 非法 this 仍由原生抛出 TypeError
      const err = r.run('(function () { try { Intl.DateTimeFormat.prototype.resolvedOptions.call({}); return null; } catch (e) { return e.name; } })()');
      expect(err).to.equal('TypeError');
    });

    it('其余 8 个构造器默认 locale 统一为伪 locale，显式 locale 保留', function () {
      const r = makeIntlRealm(cfg(JA));
      const expectations = [
        ['NumberFormat', 'de-DE'], ['Collator', 'fr'], ['RelativeTimeFormat', 'en-US'], ['ListFormat', 'en-GB'],
        ['PluralRules', 'es'], ['Segmenter', 'ko'], ['DurationFormat', 'it'], ['DisplayNames', 'pt']
      ];
      for (const [name, explicit] of expectations) {
        if (typeof r.before.ctors[name] !== 'function') continue;
        const ctor = name === 'DisplayNames'
          ? `new Intl.DisplayNames(undefined, { type: 'language' })`
          : `new Intl.${name}()`;
        expect(r.run(`${ctor}.resolvedOptions().locale`), name + ' default').to.equal('ja-JP');
        const explicitCtor = name === 'DisplayNames'
          ? `new Intl.DisplayNames('${explicit}', { type: 'language' })`
          : `new Intl.${name}('${explicit}')`;
        expect(r.run(`${explicitCtor}.resolvedOptions().locale`), name + ' explicit').to.equal(explicit);
      }
    });

    it('localeOn=false：默认 locale 保持引擎默认，仅 timeZone 轴生效', function () {
      const r = makeIntlRealm(cfg());
      expect(r.run('new Intl.DateTimeFormat().resolvedOptions().locale')).to.equal(r.before.defaultLocale);
      expect(r.run('new Intl.DateTimeFormat().resolvedOptions().timeZone')).to.equal('Etc/GMT-9');
      expect(r.run('new Intl.NumberFormat().resolvedOptions().locale')).to.equal(r.before.defaultLocale);
      expect(r.run("new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false }).format(new Date(0))")).to.equal('09');
    });
  });

  describe('new.target 保真：子类 / Reflect.construct 保留各自 prototype', function () {
    for (const name of INTL_NAMES) {
      it(`class Sub extends Intl.${name}：new Sub() 与 Reflect.construct 均为 Sub 实例且时区/locale 生效`, function () {
        const r = makeIntlRealm(cfg(JA));
        if (typeof r.before.ctors[name] !== 'function') return;
        const res = r.run(`(function () {
          class Sub extends Intl.${name} {}
          var s = ${constructExpr(name, 'Sub')};
          var viaReflect = Reflect.construct(Intl.${name}, ${name === 'DisplayNames' ? "[undefined, { type: 'language' }]" : '[]'}, Sub);
          return {
            sub: s instanceof Sub, inst: s instanceof Intl.${name}, proto: Object.getPrototypeOf(s) === Sub.prototype,
            ctor: Sub.prototype.constructor === Sub, superOk: Object.getPrototypeOf(Sub) === Intl.${name},
            locale: s.resolvedOptions().locale,
            rSub: viaReflect instanceof Sub, rInst: viaReflect instanceof Intl.${name}, rProto: Object.getPrototypeOf(viaReflect) === Sub.prototype,
            rLocale: viaReflect.resolvedOptions().locale
          };
        })()`);
        expect(res.sub, 'instanceof Sub').to.equal(true);
        expect(res.inst, 'instanceof Intl.' + name).to.equal(true);
        expect(res.proto, 'prototype is Sub.prototype').to.equal(true);
        expect(res.ctor, 'Sub.prototype.constructor').to.equal(true);
        expect(res.superOk, '[[Prototype]] of Sub').to.equal(true);
        expect(res.locale, 'Sub default locale').to.equal('ja-JP');
        expect(res.rSub, 'Reflect.construct instanceof Sub').to.equal(true);
        expect(res.rInst, 'Reflect.construct instanceof Intl').to.equal(true);
        expect(res.rProto, 'Reflect.construct prototype').to.equal(true);
        expect(res.rLocale, 'Reflect.construct locale').to.equal('ja-JP');
      });
    }

    it('子类 DateTimeFormat 实例可真实格式化（伪时区 +09）', function () {
      const r = makeIntlRealm(cfg(JA));
      const res = r.run(`(function () {
        class D extends Intl.DateTimeFormat {}
        var d = new D('en-GB', { hour: '2-digit', hour12: false });
        var e = Reflect.construct(Intl.DateTimeFormat, ['en-GB', { hour: '2-digit', hour12: false }], D);
        return { a: d.format(new Date(0)), b: e.format(new Date(0)), bIsD: e instanceof D, tz: e.resolvedOptions().timeZone };
      })()`);
      expect(res.a).to.equal('09');
      expect(res.b).to.equal('09');
      expect(res.bIsD).to.equal(true);
      expect(res.tz).to.equal('Etc/GMT-9');
    });

    it('作为普通函数调用（无 new）仍返回实例；new.target 透传给自定义构造器', function () {
      const r = makeIntlRealm(cfg(JA));
      const res = r.run(`(function () {
        var called = Intl.NumberFormat('en-US');
        var dtf = Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false });
        function F() { return Reflect.construct(Intl.NumberFormat, ['en-US'], F); }
        F.prototype = Object.create(Intl.NumberFormat.prototype);
        F.prototype.constructor = F;
        var f = new F();
        // 普通 newTarget（prototype 不继承 Intl）：结果原型就是该 newTarget.prototype，与原生一致
        function Plain() {}
        var plain = Reflect.construct(Intl.NumberFormat, ['en-US'], Plain);
        return {
          calledInst: called instanceof Intl.NumberFormat, calledLocale: called.resolvedOptions().locale,
          dtfFmt: dtf.format(new Date(0)),
          fInst: f instanceof F, fIsNumberFormatProto: Object.getPrototypeOf(f) === F.prototype, fLocale: f.resolvedOptions().locale,
          plainProto: Object.getPrototypeOf(plain) === Plain.prototype, plainHasRO: typeof plain.resolvedOptions
        };
      })()`);
      expect(res.calledInst).to.equal(true);
      expect(res.calledLocale).to.equal('en-US');
      expect(res.dtfFmt).to.equal('09');
      expect(res.fInst).to.equal(true);
      expect(res.fIsNumberFormatProto).to.equal(true);
      expect(res.fLocale).to.equal('en-US');
      expect(res.plainProto).to.equal(true);
      expect(res.plainHasRO).to.equal('undefined');
    });
  });

  describe('构造器形状镜像：statics 原生序 / [[Prototype]] / prototype.constructor', function () {
    for (const name of INTL_NAMES) {
      it(`Intl.${name} 的自有键、键序与描述符 flags 与原生一致`, function () {
        const r = makeIntlRealm(cfg(JA));
        if (typeof r.before.ctors[name] !== 'function') return;
        const patched = r.run(`Intl.${name}`);
        const native = r.before.ctors[name];
        // 键序（含不可枚举的 length/name/prototype 与静态方法）
        expect(Array.from(Reflect.ownKeys(patched))).to.deep.equal(Array.from(r.before.keys[name]));
        expect(Array.from(Object.keys(patched))).to.deep.equal(Array.from(Object.keys(native)));
        for (const key of r.before.keys[name]) {
          if (key === 'prototype') {
            expect(patched.prototype, 'prototype value').to.equal(r.before.protos[name]);
            expect(flags(patched, key), 'prototype flags').to.deep.equal(flags(native, key));
          } else if (key === 'length' || key === 'name') {
            expect(flags(patched, key), key + ' flags').to.deep.equal(flags(native, key));
            expect(patched[key], key + ' value').to.equal(native[key]);
          } else {
            // statics（supportedLocalesOf）：同一原生函数引用 + 同 flags
            expect(patched[key], key + ' identity').to.equal(r.before.supported[name]);
            expect(flags(patched, key), key + ' flags').to.deep.equal(flags(native, key));
          }
        }
        // 原生原型对象未被替换，只把 constructor 重指到覆盖后的构造器（flags 同原生）
        expect(patched.prototype).to.equal(r.before.protos[name]);
        expect(Object.getOwnPropertyDescriptor(r.before.protos[name], 'constructor').value).to.equal(patched);
        expect(flags(r.before.protos[name], 'constructor')).to.deep.equal({ accessor: false, writable: r.before.ctorDesc[name][0], enumerable: r.before.ctorDesc[name][1], configurable: r.before.ctorDesc[name][2] });
      });
    }

    it('supportedLocalesOf 描述符 flags 为原生 {writable:true, enumerable:false, configurable:true}', function () {
      const r = makeIntlRealm(cfg(JA));
      for (const name of INTL_NAMES) {
        if (typeof r.before.ctors[name] !== 'function') continue;
        expect(flags(r.run(`Intl.${name}`), 'supportedLocalesOf'), name).to.deep.equal({ accessor: false, writable: true, enumerable: false, configurable: true });
      }
    });
  });

  describe('supportedLocalesOf 透传（原生函数引用 + 原生结果）', function () {
    it('每个构造器的 supportedLocalesOf 都是进入脚本前的同一个原生函数，掩码为 [native code]', function () {
      const r = makeIntlRealm(cfg(JA));
      for (const name of INTL_NAMES) {
        if (typeof r.before.ctors[name] !== 'function') continue;
        expect(r.run(`Intl.${name}.supportedLocalesOf`), name).to.equal(r.before.supported[name]);
        expect(r.run(`Intl.${name}.supportedLocalesOf.toString()`), name).to.equal('function supportedLocalesOf() { [native code] }');
        expect(r.run(`Intl.${name}.supportedLocalesOf.name`), name).to.equal('supportedLocalesOf');
        expect(r.run(`Intl.${name}.supportedLocalesOf.length`), name).to.equal(r.before.supported[name].length);
      }
    });

    it('结果与原生一致：支持列表原样返回、无匹配返回空数组、非法 locale 抛 RangeError', function () {
      const r = makeIntlRealm(cfg(JA));
      for (const name of INTL_NAMES) {
        if (typeof r.before.ctors[name] !== 'function') continue;
        const got = r.run(`Intl.${name}.supportedLocalesOf(['ja-JP', 'en-US', 'de-DE']).join(',')`);
        expect(got, name).to.equal(Intl[name].supportedLocalesOf(['ja-JP', 'en-US', 'de-DE']).join(','));
        expect(got, name).to.equal('ja-JP,en-US,de-DE');
        expect(r.run(`Intl.${name}.supportedLocalesOf(['xx-XX']).length`), name).to.equal(0);
        // 伪 locale 不被注入：空请求仍返回空数组
        expect(r.run(`Intl.${name}.supportedLocalesOf([]).length`), name).to.equal(0);
        expect(r.run(`Intl.${name}.supportedLocalesOf().length`), name).to.equal(0);
        const err = r.run(`(function () { try { Intl.${name}.supportedLocalesOf('not a locale!'); return null; } catch (e) { return e.name; } })()`);
        expect(err, name + ' invalid locale').to.equal('RangeError');
      }
    });

    it('supportedLocalesOf 不改变 this 语义：从构造器摘出后与原生行为一致', function () {
      const r = makeIntlRealm(cfg(JA));
      let hostRes;
      try { hostRes = { ok: Intl.DateTimeFormat.supportedLocalesOf.call({}, ['ja-JP']).join(',') }; } catch (e) { hostRes = { err: e.name }; }
      const res = r.run(`(function () {
        var fn = Intl.DateTimeFormat.supportedLocalesOf;
        var out = { err: null };
        try { out.ok = fn.call({}, ['ja-JP']).join(','); } catch (e) { out.err = e.name; }
        out.direct = fn.call(Intl.DateTimeFormat, ['ja-JP']).join(',');
        return out;
      })()`);
      expect(res.direct).to.equal('ja-JP');
      if (hostRes.err) expect(res.err).to.equal(hostRes.err);
      else { expect(res.err).to.equal(null); expect(res.ok).to.equal(hostRes.ok); }
    });
  });

  describe('小数偏移 → IANA 别名：Intl 真格式化 UTC+5:30 等', function () {
    const cases = [
      { tz: 9, aliases: ['Etc/GMT-9'], fmt: '09:00', offset: null },
      { tz: -5, aliases: ['Etc/GMT+5'], fmt: '19:00', offset: null },
      { tz: 0, aliases: ['Etc/GMT', 'UTC'], fmt: '00:00', offset: null },
      { tz: 5.5, aliases: ['Asia/Kolkata', 'Asia/Calcutta'], fmt: '05:30', offset: 'GMT+5:30' },
      { tz: 5.75, aliases: ['Asia/Kathmandu', 'Asia/Katmandu'], fmt: '05:45', offset: 'GMT+5:45' },
      { tz: 9.5, aliases: ['Australia/Darwin'], fmt: '09:30', offset: 'GMT+9:30' },
      { tz: -9.5, aliases: ['Pacific/Marquesas'], fmt: '14:30', offset: 'GMT-9:30' }
    ];
    for (const c of cases) {
      it(`tzOffset=${c.tz}：resolvedOptions().timeZone 为 ${c.aliases[0]}，format 得到 ${c.fmt}`, function () {
        const r = makeIntlRealm(cfg({ tzOffset: c.tz }));
        const res = r.run(`(function () {
          var d = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
          var ro = d.resolvedOptions();
          var parts = new Intl.DateTimeFormat('en-US', { timeZoneName: 'shortOffset' }).formatToParts(new Date(1704067200000));
          var tzName = null;
          for (var i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') tzName = parts[i].value;
          // 用 2024-01-01T00:00:00Z 而非 epoch 0：尼泊尔 1986 年才从 +5:30 改为 +5:45，历史日期会得到旧偏移
          return { tz: ro.timeZone, fmt: d.format(new Date(1704067200000)), tzName: tzName, locale: ro.locale };
        })()`);
        expect(c.aliases).to.include(res.tz);
        expect(res.fmt).to.equal(c.fmt);
        if (c.tz !== 0) expect(res.tz).to.not.equal('UTC');
        if (c.offset) {
          // ICU 可能输出 GMT+05:30 或 GMT+5:30，这里去掉小时前导零后比较
          expect(res.tzName.replace(/^GMT([+-])0(\d)/, 'GMT$1$2')).to.equal(c.offset);
        }
        expect(res.locale).to.equal('en-GB');
      });
    }

    it('显式 timeZone 优先于伪时区（+5.5 配置下显式 UTC 仍为 00:00）', function () {
      const r = makeIntlRealm(cfg({ tzOffset: 5.5 }));
      const res = r.run(`(function () {
        var a = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hour12: false });
        var b = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
        return { a: a.format(new Date(0)), aTz: a.resolvedOptions().timeZone, b: b.format(new Date(0)), bTz: b.resolvedOptions().timeZone };
      })()`);
      expect(res.a).to.equal('00:00');
      expect(res.aTz).to.equal('UTC');
      expect(res.b).to.equal('05:30');
      expect(['Asia/Kolkata', 'Asia/Calcutta']).to.include(res.bTz);
    });

    it('别名表之外的小数偏移（+5.25）：回落 UTC 且不抛错', function () {
      const r = makeIntlRealm(cfg({ tzOffset: 5.25 }));
      const res = r.run(`(function () {
        var d = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
        return { tz: d.resolvedOptions().timeZone, fmt: d.format(new Date(0)) };
      })()`);
      expect(res.tz).to.equal('UTC');
      expect(res.fmt).to.equal('00:00');
      // Date 侧仍按 +5:15 平移本地挂钟
      expect(r.run('new Date(0).getHours()')).to.equal(5);
      expect(r.run('new Date(0).getMinutes()')).to.equal(15);
    });
  });

  describe('locale 轴与错误语义', function () {
    it('localeOn + geoOn：DateTimeFormat 默认 locale/时区均被注入，与 Date.toLocaleDateString 一致', function () {
      const r = makeIntlRealm(cfg(JA));
      const res = r.run(`(function () {
        var intl = new Intl.DateTimeFormat().format(new Date(0));
        var date = new Date(0).toLocaleDateString();
        var explicit = new Intl.DateTimeFormat('en-GB').format(new Date(0));
        return { intl: intl, date: date, explicit: explicit, loc: new Intl.DateTimeFormat().resolvedOptions().locale };
      })()`);
      expect(res.intl).to.equal('1970/1/1');
      expect(res.date).to.equal(res.intl);
      expect(res.loc).to.equal('ja-JP');
      expect(res.explicit).to.equal('01/01/1970');
    });

    it('非法 locale / 非法 timeZone 仍抛原生 RangeError（不被伪注入吞掉）', function () {
      const r = makeIntlRealm(cfg(JA));
      const res = r.run(`(function () {
        var out = {};
        try { new Intl.NumberFormat('not a locale!'); out.badLocale = null; } catch (e) { out.badLocale = e.name; }
        try { new Intl.DateTimeFormat('en', { timeZone: 'Mars/Olympus' }); out.badTz = null; } catch (e) { out.badTz = e.name; }
        try { new Intl.DateTimeFormat('not a locale!'); out.badDtfLocale = null; } catch (e) { out.badDtfLocale = e.name; }
        try { new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' }); out.good = 'ok'; } catch (e) { out.good = e.name; }
        return out;
      })()`);
      expect(res.badLocale).to.equal('RangeError');
      expect(res.badTz).to.equal('RangeError');
      expect(res.badDtfLocale).to.equal('RangeError');
      expect(res.good).to.equal('ok');
    });

    it('显式空数组 [] 视为默认请求注入伪 locale；显式非法空串 "" 保留原生 RangeError', function () {
      const r = makeIntlRealm(cfg(JA));
      expect(r.run('new Intl.NumberFormat([]).resolvedOptions().locale')).to.equal('ja-JP');
      const err = r.run('(function () { try { new Intl.NumberFormat(""); return null; } catch (e) { return e.name; } })()');
      expect(err).to.equal('RangeError');
    });
  });

  describe('未启用 / 仅 locale 时的边界', function () {
    it('enabled=false 且 localeEnabled=false：Intl 构造器保持原生对象', function () {
      const r = makeIntlRealm({ enabled: false, localeEnabled: false, workerEnabled: false });
      for (const name of INTL_NAMES) {
        if (typeof r.before.ctors[name] !== 'function') continue;
        expect(r.run(`Intl.${name}`), name).to.equal(r.before.ctors[name]);
      }
      expect(r.run('Intl.DateTimeFormat.prototype.resolvedOptions')).to.equal(r.before.roNative);
      expect(r.run('new Intl.DateTimeFormat().resolvedOptions().timeZone')).to.equal(r.before.realTimeZone);
      expect(r.run('new Intl.DateTimeFormat().resolvedOptions().locale')).to.equal(r.before.defaultLocale);
    });

    it('仅 localeEnabled=true（enabled=false）：locale 注入生效但 timeZone 不伪装', function () {
      const r = makeIntlRealm({ enabled: false, localeEnabled: true, locale: 'ja-JP', workerEnabled: false });
      const res = r.run(`(function () {
        var a = new Intl.DateTimeFormat();
        return { locale: a.resolvedOptions().locale, tz: a.resolvedOptions().timeZone, fmt: a.format(new Date(0)), nf: new Intl.NumberFormat().resolvedOptions().locale };
      })()`);
      expect(res.locale).to.equal('ja-JP');
      expect(res.tz).to.equal(r.before.realTimeZone);
      expect(res.fmt).to.equal(new Intl.DateTimeFormat('ja-JP').format(new Date(0)));
      expect(res.nf).to.equal('ja-JP');
    });
  });
});
