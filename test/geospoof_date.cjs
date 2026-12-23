'use strict';
/* GeoSpoof P1-GEO-02 注入层测试：Date 构造器替换 / Date.parse 偏移调整 /
   6 个格式化方法 / sub-minute LMT 探针 / Temporal.Now / 小数偏移别名。
   在 node:vm realm 中执行 ui/geospoof-page.js；host 的 Date 保持原生，用作期望值参照。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const HOUR = 3600000;

function makeDateRealm(config, extras) {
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
  const before = {
    Date: run('Date'),
    Temporal: run('typeof Temporal'),
    DateProtoToString: run('Date.prototype.toString'),
    DateNow: run('Date.now'),
    DateUTC: run('Date.UTC'),
    DateParse: run('Date.parse')
  };
  vm.runInContext(PAGE_SRC, ctx);
  return { ctx, run, before };
}

const BASE = {
  enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 20,
  tzOffset: 9, localeEnabled: false, locale: '', workerEnabled: false, antiFingerprint: true
};
function cfg(extra) { return Object.assign({}, BASE, extra || {}); }

// 用宿主未打补丁的 Intl 计算 Date.prototype.toLocale* 默认字段集的期望值。
// 注意：新 V8 的 Intl.DateTimeFormat 默认仅输出日期，因此这里显式给出数值字段。
function intlExpect(kind, locale, tz) {
  const o = {};
  if (kind === 'full' || kind === 'date') { o.year = 'numeric'; o.month = 'numeric'; o.day = 'numeric'; }
  if (kind === 'full' || kind === 'time') { o.hour = 'numeric'; o.minute = 'numeric'; o.second = 'numeric'; }
  if (tz !== undefined) o.timeZone = tz;
  return new Intl.DateTimeFormat(locale, o).format(new Date(0));
}

function isTypeError(fn) {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  return err !== null && err.name === 'TypeError';
}

describe('GeoSpoof P1-GEO-02 Date 注入层', function () {
  describe('Date 构造器表面与 new.target 保真', function () {
    it('全局 Date 被替换但 name/length/prototype.constructor 与原生一致', function () {
      const r = makeDateRealm(cfg());
      expect(r.run('Date.name')).to.equal('Date');
      expect(r.run('Date.length')).to.equal(7);
      expect(r.run('Date.prototype.constructor === Date')).to.equal(true);
      expect(r.run('Object.getPrototypeOf(Date) === Function.prototype')).to.equal(true);
      expect(r.run('typeof Date')).to.equal('function');
      expect(r.run('Date.UTC(2024, 0, 1)')).to.equal(Date.UTC(2024, 0, 1));
      expect(r.run('Date.UTC.length')).to.equal(7);
    });

    it('被覆盖的 Date / Date.parse 与透传的 now/UTC 均掩码为 [native code]', function () {
      const r = makeDateRealm(cfg());
      expect(r.run('Date.toString()')).to.equal('function Date() { [native code] }');
      expect(r.run('Date.parse.toString()')).to.equal('function parse() { [native code] }');
      expect(r.run('Date.parse.name')).to.equal('parse');
      expect(r.run('Date.parse.length')).to.equal(1);
      expect(r.run('Date.now.toString()')).to.equal('function now() { [native code] }');
      expect(r.run('Date.UTC.toString()')).to.equal('function UTC() { [native code] }');
    });

    it('Date.now 透传且接近宿主当前时间', function () {
      const r = makeDateRealm(cfg());
      const before = Date.now();
      const got = r.run('Date.now()');
      const after = Date.now();
      expect(got).to.be.at.least(before);
      expect(got).to.be.at.most(after);
    });

    it('无 new 调用 Date(...) 返回伪时区当前时间字符串，忽略参数', function () {
      const r = makeDateRealm(cfg());
      expect(r.run('typeof Date()')).to.equal('string');
      expect(r.run('typeof Date(0)')).to.equal('string');
      const s = r.run('Date(2000, 1, 1)');
      expect(s).to.match(/^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{2} \d{4} \d{2}:\d{2}:\d{2} GMT\+0900 \(.+\)$/);
    });

    it('class X extends Date：实例 instanceof X 与 Date，方法/时区均生效', function () {
      const r = makeDateRealm(cfg());
      const res = r.run(`
        class X extends Date { tag() { return 'x'; } }
        var x = new X(2024, 0, 1);
        ({
          isX: x instanceof X,
          isDate: x instanceof Date,
          proto: Object.getPrototypeOf(x) === X.prototype,
          ctor: X.prototype.constructor === X,
          superProto: Object.getPrototypeOf(X) === Date,
          hours: x.getHours(),
          tzo: x.getTimezoneOffset(),
          time: x.getTime(),
          iso: x.toISOString(),
          tag: x.tag(),
          fromReflect: Reflect.construct(Date, [0], X) instanceof X,
          plainIsNotX: (new Date(0)) instanceof X,
          nowIsX: (new X()) instanceof X
        })
      `);
      expect(res.isX).to.equal(true);
      expect(res.isDate).to.equal(true);
      expect(res.proto).to.equal(true);
      expect(res.ctor).to.equal(true);
      expect(res.superProto).to.equal(true);
      expect(res.hours).to.equal(0);
      expect(res.tzo).to.equal(-540);
      expect(res.time).to.equal(Date.UTC(2024, 0, 1) - 9 * HOUR);
      expect(res.iso).to.equal('2023-12-31T15:00:00.000Z');
      expect(res.tag).to.equal('x');
      expect(res.fromReflect).to.equal(true);
      expect(res.plainIsNotX).to.equal(false); // new Date(0) 不是子类 X 的实例
      expect(res.nowIsX).to.equal(true);
    });

    it('多参构造按伪时区本地挂钟解释（= Date.UTC(分量) − 偏移）', function () {
      const r = makeDateRealm(cfg());
      expect(r.run('new Date(2024, 0, 1).getTime()')).to.equal(Date.UTC(2024, 0, 1) - 9 * HOUR);
      expect(r.run('new Date(2024, 0, 1, 12, 30, 15, 250).getTime()')).to.equal(Date.UTC(2024, 0, 1, 12, 30, 15, 250) - 9 * HOUR);
      expect(r.run('new Date(2024, 0).getTime()')).to.equal(r.run('new Date(2024, 0, 1).getTime()'));
      const local = r.run('({ y: new Date(2024, 0, 1).getFullYear(), m: new Date(2024, 0, 1).getMonth(), d: new Date(2024, 0, 1).getDate(), h: new Date(2024, 0, 1).getHours(), wd: new Date(2024, 0, 1).getDay() })');
      expect(local).to.deep.equal({ y: 2024, m: 0, d: 1, h: 0, wd: 1 });
      // 分量溢出按原生规则归一化
      expect(r.run('new Date(2024, 12, 1).getFullYear()')).to.equal(2025);
      expect(r.run('new Date(2024, 12, 1).getMonth()')).to.equal(0);
      expect(r.run('new Date(2024, 0, 32).getMonth()')).to.equal(1);
      expect(r.run('new Date(2024, 0, 32).getDate()')).to.equal(1);
      // 0–99 年映射到 1900+
      expect(r.run('new Date(99, 0, 1).getFullYear()')).to.equal(1999);
      // 负数偏移：分量按 -5 本地挂钟解释
      const rn = makeDateRealm(cfg({ tzOffset: -5 }));
      expect(rn.run('new Date(2024, 0, 1).getTime()')).to.equal(Date.UTC(2024, 0, 1) + 5 * HOUR);
      expect(rn.run('new Date(2024, 0, 1).getHours()')).to.equal(0);
    });

    it('单参构造：数字按 epoch、字符串按偏移调整、undefined/NaN 得 Invalid Date', function () {
      const r = makeDateRealm(cfg());
      expect(r.run('new Date(0).getTime()')).to.equal(0);
      expect(r.run('new Date(0).getHours()')).to.equal(9);
      expect(r.run('new Date(1704067200000).getUTCHours()')).to.equal(0);
      expect(r.run('new Date(1704067200000).getHours()')).to.equal(9);
      expect(r.run("new Date('2024-01-01T00:00:00').getTime()")).to.equal(Date.UTC(2024, 0, 1) - 9 * HOUR);
      // 仅日期形式按规范解释为 UTC 时刻；本地显示 +9 → 09:00
      expect(r.run("new Date('2024-01-01').getTime()")).to.equal(Date.UTC(2024, 0, 1));
      expect(r.run("new Date('2024-01-01').getHours()")).to.equal(9);
      expect(r.run("new Date('2024-01-01T00:00:00Z').getTime()")).to.equal(Date.UTC(2024, 0, 1));
      expect(r.run('Number.isNaN(new Date(undefined).getTime())')).to.equal(true);
      expect(r.run('Number.isNaN(new Date(NaN).getTime())')).to.equal(true);
      expect(r.run("Number.isNaN(new Date('').getTime())")).to.equal(true);
      expect(r.run('new Date(null).getTime()')).to.equal(0);
    });

    it('原型替换不产生可枚举泄漏：Date 的静态键序与原生一致', function () {
      const r = makeDateRealm(cfg());
      const patchedKeys = r.run('Reflect.ownKeys(Date)');
      const clean = vm.createContext({});
      const nativeKeys = vm.runInContext('Reflect.ownKeys(Date)', clean);
      expect(patchedKeys).to.deep.equal(nativeKeys);
      expect(r.run('Object.getOwnPropertyDescriptor(Date, "parse").enumerable')).to.equal(false);
      expect(r.run('Object.getOwnPropertyDescriptor(Date, "parse").writable')).to.equal(true);
      expect(r.run('Object.getOwnPropertyDescriptor(Date, "parse").configurable')).to.equal(true);
    });
  });

  describe('getTimezoneOffset 与本地时间 getter', function () {
    it('tzOffset=9：getTimezoneOffset() === -540，本地 getter 读平移后的挂钟', function () {
      const r = makeDateRealm(cfg());
      const v = r.run(`(function () {
        var d = new Date(0);
        return {
          tzo: d.getTimezoneOffset(),
          y: d.getFullYear(), mo: d.getMonth(), da: d.getDate(), wd: d.getDay(),
          h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds(), ms: d.getMilliseconds(),
          gy: d.getYear(),
          utcH: d.getUTCHours(), utcY: d.getUTCFullYear(), utcD: d.getUTCDate(), utcWd: d.getUTCDay()
        };
      })()`);
      expect(v).to.deep.equal({ tzo: -540, y: 1970, mo: 0, da: 1, wd: 4, h: 9, mi: 0, s: 0, ms: 0, gy: 70, utcH: 0, utcY: 1970, utcD: 1, utcWd: 4 });
    });

    it('跨日/跨年/闰日边界按伪时区切分', function () {
      const r = makeDateRealm(cfg());
      const a = r.run('({ y: new Date(Date.UTC(2023, 11, 31, 15, 0, 0)).getFullYear(), m: new Date(Date.UTC(2023, 11, 31, 15, 0, 0)).getMonth(), d: new Date(Date.UTC(2023, 11, 31, 15, 0, 0)).getDate(), h: new Date(Date.UTC(2023, 11, 31, 15, 0, 0)).getHours(), wd: new Date(Date.UTC(2023, 11, 31, 15, 0, 0)).getDay() })');
      expect(a).to.deep.equal({ y: 2024, m: 0, d: 1, h: 0, wd: 1 });
      const b = r.run('({ y: new Date(Date.UTC(2024, 1, 29, 23, 59, 59)).getFullYear(), m: new Date(Date.UTC(2024, 1, 29, 23, 59, 59)).getMonth(), d: new Date(Date.UTC(2024, 1, 29, 23, 59, 59)).getDate(), h: new Date(Date.UTC(2024, 1, 29, 23, 59, 59)).getHours(), mi: new Date(Date.UTC(2024, 1, 29, 23, 59, 59)).getMinutes(), s: new Date(Date.UTC(2024, 1, 29, 23, 59, 59)).getSeconds(), wd: new Date(Date.UTC(2024, 1, 29, 23, 59, 59)).getDay() })');
      expect(b).to.deep.equal({ y: 2024, m: 2, d: 1, h: 8, mi: 59, s: 59, wd: 5 });
    });

    it('负偏移与零偏移', function () {
      const rn = makeDateRealm(cfg({ tzOffset: -5 }));
      expect(rn.run('new Date(0).getTimezoneOffset()')).to.equal(300);
      expect(rn.run('({ y: new Date(0).getFullYear(), m: new Date(0).getMonth(), d: new Date(0).getDate(), h: new Date(0).getHours(), wd: new Date(0).getDay() })')).to.deep.equal({ y: 1969, m: 11, d: 31, h: 19, wd: 3 });
      const rz = makeDateRealm(cfg({ tzOffset: 0 }));
      expect(rz.run('new Date(0).getTimezoneOffset()')).to.equal(0);
      expect(rz.run('new Date(0).getHours()')).to.equal(0);
      expect(rz.run('new Date(Date.UTC(2024, 5, 15, 12, 0, 0)).getHours()')).to.equal(12);
      // -0 归一化为 +0
      expect(Object.is(rz.run('new Date(0).getTimezoneOffset()'), 0)).to.equal(true);
    });

    it('小数偏移：+5.5 / +5.75 / +9.5 / −9.5 的小时与分钟', function () {
      const r55 = makeDateRealm(cfg({ tzOffset: 5.5 }));
      expect(r55.run('new Date(0).getTimezoneOffset()')).to.equal(-330);
      expect(r55.run('({ h: new Date(0).getHours(), mi: new Date(0).getMinutes() })')).to.deep.equal({ h: 5, mi: 30 });
      const r575 = makeDateRealm(cfg({ tzOffset: 5.75 }));
      expect(r575.run('({ h: new Date(0).getHours(), mi: new Date(0).getMinutes(), tzo: new Date(0).getTimezoneOffset() })')).to.deep.equal({ h: 5, mi: 45, tzo: -345 });
      const r95 = makeDateRealm(cfg({ tzOffset: 9.5 }));
      expect(r95.run('({ h: new Date(0).getHours(), mi: new Date(0).getMinutes(), tzo: new Date(0).getTimezoneOffset() })')).to.deep.equal({ h: 9, mi: 30, tzo: -570 });
      const rm95 = makeDateRealm(cfg({ tzOffset: -9.5 }));
      expect(rm95.run('({ y: new Date(0).getFullYear(), m: new Date(0).getMonth(), d: new Date(0).getDate(), h: new Date(0).getHours(), mi: new Date(0).getMinutes(), tzo: new Date(0).getTimezoneOffset() })')).to.deep.equal({ y: 1969, m: 11, d: 31, h: 14, mi: 30, tzo: 570 });
    });

    it('Invalid Date 的 getter 返回 NaN；brand 校验非法 this 抛 TypeError', function () {
      const r = makeDateRealm(cfg());
      const res = r.run('({ h: new Date(NaN).getHours(), tzo: new Date(NaN).getTimezoneOffset(), y: new Date(NaN).getFullYear(), d: new Date(NaN).getDate() })');
      for (const k of ['h', 'tzo', 'y', 'd']) expect(Number.isNaN(res[k]), k).to.equal(true);
      expect(isTypeError(() => r.run('Date.prototype.getHours.call({})'))).to.equal(true);
      expect(isTypeError(() => r.run('Date.prototype.getTimezoneOffset.call({})'))).to.equal(true);
      expect(isTypeError(() => r.run('Date.prototype.getFullYear.call(Date.prototype)'))).to.equal(true);
    });

    it('getter 被掩码且形状同原生（name/length）', function () {
      const r = makeDateRealm(cfg());
      expect(r.run('Date.prototype.getHours.toString()')).to.equal('function getHours() { [native code] }');
      expect(r.run('Date.prototype.getHours.name')).to.equal('getHours');
      expect(r.run('Date.prototype.getHours.length')).to.equal(0);
      expect(r.run('Date.prototype.getTimezoneOffset.toString()')).to.equal('function getTimezoneOffset() { [native code] }');
      expect(r.run('Date.prototype.getFullYear.toString()')).to.equal('function getFullYear() { [native code] }');
      expect(r.run('Date.prototype.getMilliseconds.toString()')).to.equal('function getMilliseconds() { [native code] }');
    });
  });

  describe('本地时间 setter（含 setMilliseconds 保留决策）', function () {
    it('setHours / setMinutes / setSeconds 按伪时区挂钟修改并返回新 epoch', function () {
      const r = makeDateRealm(cfg());
      const res = r.run(`(function () {
        var d = new Date(Date.UTC(2024, 0, 1, 0, 0, 0));
        var r1 = d.setHours(10);
        var out = { r1: r1, t1: d.getTime(), h: d.getHours(), utcH: d.getUTCHours() };
        var r2 = d.setMinutes(30);
        out.r2 = r2; out.t2 = d.getTime(); out.mi = d.getMinutes(); out.utcMi = d.getUTCMinutes();
        var r3 = d.setSeconds(45);
        out.r3 = r3; out.t3 = d.getTime(); out.s = d.getSeconds();
        return out;
      })()`);
      expect(res.r1).to.equal(Date.UTC(2024, 0, 1, 1, 0, 0));
      expect(res.t1).to.equal(Date.UTC(2024, 0, 1, 1, 0, 0));
      expect(res.h).to.equal(10);
      expect(res.utcH).to.equal(1);
      expect(res.t2).to.equal(Date.UTC(2024, 0, 1, 1, 30, 0));
      expect(res.mi).to.equal(30);
      expect(res.utcMi).to.equal(30);
      expect(res.t3).to.equal(Date.UTC(2024, 0, 1, 1, 30, 45));
      expect(res.s).to.equal(45);
    });

    it('setFullYear / setMonth / setDate 的溢出归一化与跨年', function () {
      const r = makeDateRealm(cfg());
      const res = r.run(`(function () {
        var a = new Date(Date.UTC(2024, 0, 15, 0, 0, 0)); // 本地 2024-01-15 09:00
        a.setFullYear(2025);
        var b = new Date(Date.UTC(2024, 0, 31, 0, 0, 0));
        b.setMonth(1); // 2 月 31 日 → 3 月 2/3 日
        var c = new Date(Date.UTC(2024, 0, 31, 0, 0, 0));
        c.setDate(32); // → 2 月 1 日
        return { a: [a.getFullYear(), a.getMonth(), a.getDate(), a.getHours(), a.getTime()], b: [b.getMonth(), b.getDate()], c: [c.getMonth(), c.getDate()] };
      })()`);
      expect(res.a).to.deep.equal([2025, 0, 15, 9, Date.UTC(2025, 0, 15, 0, 0, 0)]);
      expect(res.b[0]).to.equal(2);
      expect(res.b[1]).to.be.at.least(2);
      expect(res.c).to.deep.equal([1, 1]);
    });

    it('setMilliseconds 保留但无行为偏差：毫秒与时区无关', function () {
      const r = makeDateRealm(cfg());
      const res = r.run(`(function () {
        var d = new Date(0);
        var ret = d.setMilliseconds(500);
        var out = { ret: ret, t: d.getTime(), ms: d.getMilliseconds(), s: d.getSeconds(), h: d.getHours() };
        var e = new Date(0);
        out.ret2 = e.setMilliseconds(1500);
        out.t2 = e.getTime();
        out.ms2 = e.getMilliseconds();
        return out;
      })()`);
      expect(res.ret).to.equal(500);
      expect(res.t).to.equal(500);
      expect(res.ms).to.equal(500);
      expect(res.s).to.equal(0);
      expect(res.h).to.equal(9);
      expect(res.ret2).to.equal(1500);
      expect(res.t2).to.equal(1500);
      expect(res.ms2).to.equal(500);
      expect(r.run('Date.prototype.setMilliseconds.toString()')).to.equal('function setMilliseconds() { [native code] }');
    });

    it('Invalid Date 上 setter 返回 NaN 且保持 Invalid；非法 this 抛 TypeError', function () {
      const r = makeDateRealm(cfg());
      expect(r.run('Number.isNaN(new Date(NaN).setHours(1))')).to.equal(true);
      expect(r.run('Number.isNaN(new Date(NaN).setHours(1).valueOf ? NaN : new Date(NaN).getTime())')).to.equal(true);
      expect(r.run('(function () { var d = new Date(NaN); d.setHours(1); return Number.isNaN(d.getTime()); })()')).to.equal(true);
      expect(isTypeError(() => r.run('Date.prototype.setHours.call({}, 1)'))).to.equal(true);
      expect(isTypeError(() => r.run('Date.prototype.setFullYear.call({}, 2024)'))).to.equal(true);
      expect(isTypeError(() => r.run('Date.prototype.setMilliseconds.call({}, 1)'))).to.equal(true);
      expect(r.run('Date.prototype.setHours.toString()')).to.equal('function setHours() { [native code] }');
    });
  });

  describe('Date.parse：无时区后缀按偏移差调整，显式时区原样', function () {
    it('本地时间串被重解释为伪时区同一挂钟', function () {
      const r = makeDateRealm(cfg());
      expect(r.run("Date.parse('2024-01-01T00:00:00')")).to.equal(Date.UTC(2024, 0, 1) - 9 * HOUR);
      expect(r.run("Date.parse('2024-01-01T00:00:00')")).to.equal(r.run("new Date('2024-01-01T00:00:00').getTime()"));
      expect(r.run("Date.parse('2024-01-01 00:00:00')")).to.equal(Date.UTC(2024, 0, 1) - 9 * HOUR);
      expect(r.run("Date.parse('2024-06-15T12:30:00')")).to.equal(Date.UTC(2024, 5, 15, 12, 30, 0) - 9 * HOUR);
      expect(r.run("Date.parse('2024-06-15T12:30:00.250')")).to.equal(Date.UTC(2024, 5, 15, 12, 30, 0) + 250 - 9 * HOUR);
      // 伪时区本地 getter 还原原始分量
      const back = r.run("(function () { var d = new Date(Date.parse('2024-06-15T12:30:00')); return [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]; })()");
      expect(Array.from(back)).to.deep.equal([2024, 5, 15, 12, 30]);
    });

    it('显式时区（Z / ±HH:MM / ±HHMM / GMT / UTC）与仅日期形式不调整', function () {
      const r = makeDateRealm(cfg());
      const cases = [
        ["'2024-01-01T00:00:00Z'", Date.UTC(2024, 0, 1)],
        ["'2024-01-01T00:00:00z'", Date.UTC(2024, 0, 1)],
        ["'2024-01-01T00:00:00+00:00'", Date.UTC(2024, 0, 1)],
        ["'2024-01-01T00:00:00+09:00'", Date.UTC(2023, 11, 31, 15)],
        ["'2024-01-01T00:00:00+0900'", Date.UTC(2023, 11, 31, 15)],
        ["'2024-01-01T00:00:00-05:00'", Date.UTC(2024, 0, 1, 5)],
        ["'Mon, 01 Jan 2024 00:00:00 GMT'", Date.UTC(2024, 0, 1)],
        ["'2024-01-01'", Date.UTC(2024, 0, 1)]
      ];
      for (const [expr, expected] of cases) {
        expect(r.run('Date.parse(' + expr + ')'), expr).to.equal(expected);
        expect(r.run('Date.parse(' + expr + ')'), expr).to.equal(Date.parse(eval(expr)));
      }
    });

    it('无效输入返回 NaN；Date.parse 结果为 number', function () {
      const r = makeDateRealm(cfg());
      expect(r.run("Number.isNaN(Date.parse('not a date'))")).to.equal(true);
      expect(r.run('Number.isNaN(Date.parse(undefined))')).to.equal(true);
      expect(r.run('Number.isNaN(Date.parse())')).to.equal(true);
      expect(r.run('typeof Date.parse("2024-01-01T00:00:00")')).to.equal('number');
    });

    it('偏移差随伪时区变化：+5.5 / −5 / 0', function () {
      const r55 = makeDateRealm(cfg({ tzOffset: 5.5 }));
      expect(r55.run("Date.parse('2024-01-01T00:00:00')")).to.equal(Date.UTC(2024, 0, 1) - 5.5 * HOUR);
      expect(r55.run("new Date('2024-01-01T00:00:00').getMinutes()")).to.equal(0);
      expect(r55.run("new Date('2024-01-01T00:00:00').getHours()")).to.equal(0);
      const rm = makeDateRealm(cfg({ tzOffset: -5 }));
      expect(rm.run("Date.parse('2024-01-01T00:00:00')")).to.equal(Date.UTC(2024, 0, 1) + 5 * HOUR);
      const rz = makeDateRealm(cfg({ tzOffset: 0 }));
      expect(rz.run("Date.parse('2024-01-01T00:00:00')")).to.equal(Date.UTC(2024, 0, 1));
    });
  });

  describe('6 个格式化方法', function () {
    it('tzOffset=9：toString / toDateString / toTimeString 使用伪时区与偏移', function () {
      const r = makeDateRealm(cfg());
      const s = r.run('new Date(0).toString()');
      expect(s).to.match(/^Thu Jan 01 1970 09:00:00 GMT\+0900 \(.+\)$/);
      expect(r.run('new Date(0).toDateString()')).to.equal('Thu Jan 01 1970');
      expect(r.run('new Date(0).toTimeString()')).to.match(/^09:00:00 GMT\+0900 \(.+\)$/);
      expect(s).to.equal(r.run('new Date(0).toDateString()') + ' ' + r.run('new Date(0).toTimeString()'));
      expect(String(r.run('new Date(0)'))).to.equal(s);
      expect(r.run('`${new Date(0)}`')).to.equal(s);
      // 真实时区的 +8 不会泄漏进字符串
      expect(s).to.not.contain('GMT+0800');
    });

    it('跨日/跨月/闰日与 Invalid Date', function () {
      const r = makeDateRealm(cfg());
      const s = r.run('new Date(Date.UTC(2024, 1, 29, 23, 59, 59)).toString()');
      expect(s).to.match(/^Fri Mar 01 2024 08:59:59 GMT\+0900 \(.+\)$/);
      expect(r.run('new Date(Date.UTC(2024, 1, 29, 23, 59, 59)).toDateString()')).to.equal('Fri Mar 01 2024');
      expect(r.run('new Date(NaN).toString()')).to.equal('Invalid Date');
      expect(r.run('new Date(NaN).toDateString()')).to.equal('Invalid Date');
      expect(r.run('new Date(NaN).toTimeString()')).to.equal('Invalid Date');
    });

    it('负偏移与零偏移的格式化', function () {
      const rn = makeDateRealm(cfg({ tzOffset: -5 }));
      expect(rn.run('new Date(0).toString()')).to.match(/^Wed Dec 31 1969 19:00:00 GMT-0500 \(.+\)$/);
      expect(rn.run('new Date(0).toDateString()')).to.equal('Wed Dec 31 1969');
      expect(rn.run('new Date(0).toTimeString()')).to.match(/^19:00:00 GMT-0500 \(.+\)$/);
      const rz = makeDateRealm(cfg({ tzOffset: 0 }));
      expect(rz.run('new Date(0).toString()')).to.match(/^Thu Jan 01 1970 00:00:00 GMT\+0000 \(.+\)$/);
      expect(rz.run('new Date(0).toTimeString()')).to.match(/^00:00:00 GMT\+0000 \(.+\)$/);
    });

    it('小数偏移：+5.5 → GMT+0530 且长名为真实 IANA 名称；+5.75 / +9.5 / −9.5', function () {
      const r55 = makeDateRealm(cfg({ tzOffset: 5.5 }));
      const s55 = r55.run('new Date(0).toString()');
      expect(s55).to.match(/^Thu Jan 01 1970 05:30:00 GMT\+0530 \(.+\)$/);
      expect(s55).to.not.contain('(UTC)');
      expect(r55.run('new Date(0).toTimeString()')).to.match(/^05:30:00 GMT\+0530 \(.+\)$/);
      expect(r55.run('new Date(0).toDateString()')).to.equal('Thu Jan 01 1970');

      const r575 = makeDateRealm(cfg({ tzOffset: 5.75 }));
      const s575 = r575.run('new Date(0).toString()');
      expect(s575).to.match(/^Thu Jan 01 1970 05:45:00 GMT\+0545 \(.+\)$/);
      expect(s575).to.not.contain('(UTC)');

      const r95 = makeDateRealm(cfg({ tzOffset: 9.5 }));
      const s95 = r95.run('new Date(0).toString()');
      expect(s95).to.match(/^Thu Jan 01 1970 09:30:00 GMT\+0930 \(.+\)$/);
      expect(s95).to.not.contain('(UTC)');

      const rm95 = makeDateRealm(cfg({ tzOffset: -9.5 }));
      const sm95 = rm95.run('new Date(0).toString()');
      expect(sm95).to.match(/^Wed Dec 31 1969 14:30:00 GMT-0930 \(.+\)$/);
      expect(sm95).to.not.contain('(UTC)');
    });

    it('未知小数偏移（不在别名表）：GMT 偏移串按整分钟向零截断，不抛错', function () {
      const r = makeDateRealm(cfg({ tzOffset: 9.3 })); // +09:18
      const s = r.run('new Date(0).toString()');
      expect(s).to.match(/^Thu Jan 01 1970 09:18:00 GMT\+0918 \(.+\)$/);
      expect(r.run('new Date(0).toTimeString()')).to.match(/^09:18:00 GMT\+0918 \(.+\)$/);
      expect(r.run('new Date(0).getHours()')).to.equal(9);
      expect(r.run('new Date(0).getMinutes()')).to.equal(18);
      const rn = makeDateRealm(cfg({ tzOffset: -9.3 }));
      expect(rn.run('new Date(0).toTimeString()')).to.match(/^14:42:00 GMT-0918 \(.+\)$/);
    });

    it('三个方法被掩码、形状同原生，且品牌校验非法 this 抛 TypeError', function () {
      const r = makeDateRealm(cfg());
      for (const name of ['toString', 'toDateString', 'toTimeString']) {
        expect(r.run('Date.prototype.' + name + '.toString()'), name).to.equal('function ' + name + '() { [native code] }');
        expect(r.run('Date.prototype.' + name + '.name'), name).to.equal(name);
        expect(r.run('Date.prototype.' + name + '.length'), name).to.equal(0);
        const flags = r.run('(function () { var d = Object.getOwnPropertyDescriptor(Date.prototype, "' + name + '"); return [d.writable, d.enumerable, d.configurable]; })()');
        expect(Array.from(flags), name).to.deep.equal([true, false, true]);
      }
      expect(isTypeError(() => r.run('Date.prototype.toString.call({})'))).to.equal(true);
      expect(isTypeError(() => r.run('Date.prototype.toDateString.call({})'))).to.equal(true);
      expect(isTypeError(() => r.run('Date.prototype.toTimeString.call({})'))).to.equal(true);
    });
  });

  describe('sub-minute LMT 探针（OFFSET_PROBE_EPOCH_MS = -5364619200000）', function () {
    it('探针结论与宿主引擎一致：tzOffset=9.301 的 getTimezoneOffset 按引擎保留或截断小数分钟', function () {
      const PROBE = -5364619200000;
      const host = new Date(PROBE);
      const gto = host.getTimezoneOffset();
      const localAsUtc = Date.UTC(host.getFullYear(), host.getMonth(), host.getDate(), host.getHours(), host.getMinutes(), host.getSeconds(), host.getMilliseconds());
      const westMs = PROBE - localAsUtc;
      let verdict = 'inconclusive';
      if (westMs % 60000 !== 0) {
        if (Math.round(gto * 60000) === westMs) verdict = 'fractional';
        else if (gto === Math.trunc(westMs / 60000)) verdict = 'truncated';
      }
      const expectFractional = verdict === 'inconclusive' ? false : verdict === 'fractional'; // Chrome/140 UA 回落为截断
      const r = makeDateRealm(cfg({ tzOffset: 9.301 }));
      const got = r.run('new Date(0).getTimezoneOffset()');
      if (expectFractional) {
        expect(got).to.be.closeTo(-558.06, 1e-9);
      } else {
        expect(got).to.equal(-558);
      }
      // 同一时刻无论小数是否保留，GMT 偏移串都按整分钟输出
      // 9.301h = 09:18:03.6：挂钟秒真实可见，GMT 偏移串只取整分钟
      expect(r.run('new Date(0).toTimeString()')).to.match(/^09:18:03 GMT\+0918 \(.+\)$/);
      expect(r.run('new Date(0).toString()')).to.match(/GMT\+0918 \(.+\)$/);
      // 整数分钟偏移不受分支影响
      expect(r.run('new Date(0).getTimezoneOffset()')).to.not.equal(0);
      const r9 = makeDateRealm(cfg({ tzOffset: 9 }));
      expect(r9.run('new Date(-5364619200000).getTimezoneOffset()')).to.equal(-540);
    });
  });

  describe('toLocale* 注入 timeZone / locale（与 Intl 同一 wrapper 解析）', function () {
    it('geoOn：默认注入伪时区；显式 timeZone 不被覆盖', function () {
      const r = makeDateRealm(cfg());
      expect(r.run("new Date(0).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })")).to.equal('09:00');
      expect(r.run("new Date(0).toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hour12: false })")).to.equal('00:00');
      expect(r.run("new Date(Date.UTC(2024, 0, 1, 20)).toLocaleDateString('en-GB')")).to.equal('02/01/2024');
      expect(r.run("new Date(Date.UTC(2024, 0, 1, 20)).toLocaleDateString('en-GB', { timeZone: 'UTC' })")).to.equal('01/01/2024');
      // 宿主未打补丁的 Intl 作为参照（显式数值选项 = toLocaleString 的默认字段集）
      expect(r.run("new Date(0).toLocaleString('en-GB', { timeZone: 'UTC' })")).to.equal(intlExpect('full', 'en-GB', 'UTC'));
      expect(r.run("new Date(0).toLocaleString('en-GB')")).to.equal(intlExpect('full', 'en-GB', 'Etc/GMT-9'));
      expect(r.run("new Date(0).toLocaleString('en-GB')")).to.equal('01/01/1970, 09:00:00');
    });

    it('未指定 locales 时保持引擎默认 locale，但 timeZone 仍注入', function () {
      const r = makeDateRealm(cfg());
      expect(r.run('new Date(0).toLocaleString()')).to.equal(intlExpect('full', undefined, 'Etc/GMT-9'));
      expect(r.run('new Date(0).toLocaleDateString()')).to.equal(intlExpect('date', undefined, 'Etc/GMT-9'));
      expect(r.run('new Date(0).toLocaleTimeString()')).to.equal(intlExpect('time', undefined, 'Etc/GMT-9'));
      // 与真实时区（+8）的同一时刻结果不同
      expect(r.run('new Date(0).toLocaleString()')).to.not.equal(intlExpect('full', undefined, undefined));
    });

    it('localeOn：默认 locale 被替换为伪 locale，显式 locales 保留；timeZone 轴独立生效', function () {
      const r = makeDateRealm(cfg({ localeEnabled: true, locale: 'ja-JP' }));
      expect(r.run('new Date(0).toLocaleString()')).to.equal(intlExpect('full', 'ja-JP', 'Etc/GMT-9'));
      expect(r.run('new Date(0).toLocaleString()')).to.equal(r.run("new Intl.DateTimeFormat('ja-JP', { timeZone: 'Etc/GMT-9', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).format(new Date(0))"));
      expect(r.run("new Date(0).toLocaleString('en-GB')")).to.equal(intlExpect('full', 'en-GB', 'Etc/GMT-9'));
      expect(r.run("new Date(0).toLocaleString('en-GB', { timeZone: 'UTC' })")).to.equal(intlExpect('full', 'en-GB', 'UTC'));
      expect(r.run("new Date(0).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })")).to.equal('09:00');
      expect(r.run('new Date(0).toLocaleDateString()')).to.equal(intlExpect('date', 'ja-JP', 'Etc/GMT-9'));
      // 仅 localeOn（未启用地理伪装）：不注入 timeZone，只换 locale
      const rl = makeDateRealm({ enabled: false, localeEnabled: true, locale: 'ja-JP', workerEnabled: false });
      expect(rl.run('new Date(0).toLocaleString()')).to.equal(intlExpect('full', 'ja-JP', undefined));
    });

    it('小数偏移经 toLocale* 真实格式化（+5.5 → 05:30）', function () {
      const r = makeDateRealm(cfg({ tzOffset: 5.5 }));
      expect(r.run("new Date(0).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })")).to.equal('05:30');
      expect(r.run("new Date(0).toLocaleString('en-GB')")).to.equal(intlExpect('full', 'en-GB', 'Asia/Kolkata'));
      expect(r.run("new Date(0).toLocaleString('en-GB')")).to.equal('01/01/1970, 05:30:00');
      expect(r.run("new Date(0).toLocaleString('en-GB', { timeZone: 'UTC' })")).to.equal(intlExpect('full', 'en-GB', 'UTC'));
    });

    it('不修改调用方 options 对象；非法 options/timeZone/locales 抛原生错误', function () {
      const r = makeDateRealm(cfg());
      const res = r.run(`(function () {
        var opts = { hour: '2-digit', minute: '2-digit', hour12: false };
        var s = new Date(0).toLocaleTimeString('en-GB', opts);
        var keys = Object.keys(opts).join(',');
        var tzAfter = opts.timeZone;
        var errTz = null; try { new Date(0).toLocaleTimeString('en-GB', { timeZone: 'Mars/Olympus' }); } catch (e) { errTz = e.name; }
        var errLoc = null; try { new Date(0).toLocaleString('not a locale!'); } catch (e) { errLoc = e.name; }
        return { s: s, keys: keys, tzUndefined: tzAfter === undefined, errTz: errTz, errLoc: errLoc };
      })()`);
      expect(res.s).to.equal('09:00');
      expect(res.keys).to.equal('hour,minute,hour12');
      expect(res.tzUndefined).to.equal(true);
      expect(res.errTz).to.equal('RangeError');
      expect(res.errLoc).to.equal('RangeError');
    });

    it('三个方法被掩码、length 同原生（0），非法 this 抛 TypeError', function () {
      const r = makeDateRealm(cfg());
      for (const name of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
        expect(r.run('Date.prototype.' + name + '.toString()'), name).to.equal('function ' + name + '() { [native code] }');
        expect(r.run('Date.prototype.' + name + '.name'), name).to.equal(name);
        expect(r.run('Date.prototype.' + name + '.length'), name).to.equal(0);
        expect(isTypeError(() => r.run('Date.prototype.' + name + '.call({})')), name).to.equal(true);
      }
    });
  });

  describe('Temporal.Now 与 ZonedDateTime.offset（若引擎提供 Temporal）', function () {
    it('Node 26 的 vm realm 暴露真实 Temporal：Now 5 个方法按伪时区返回', function () {
      const r = makeDateRealm(cfg());
      if (r.before.Temporal !== 'object') {
        // 引擎无 Temporal：脚本不应抛错，也不应伪造全局
        expect(r.run('typeof Temporal')).to.equal('undefined');
        return;
      }
      expect(r.run('Temporal.Now.timeZoneId()')).to.equal('Etc/GMT-9');
      expect(r.run('Temporal.Now.timeZoneId.toString()')).to.equal('function timeZoneId() { [native code] }');
      expect(r.run('Temporal.Now.timeZoneId.name')).to.equal('timeZoneId');
      expect(r.run('Temporal.Now.instant.toString()')).to.equal('function instant() { [native code] }');
      // instant 是绝对时刻：透传原生，接近宿主当前时间
      expect(r.run('Temporal.Now.instant() instanceof Temporal.Instant')).to.equal(true);
      expect(r.run('typeof Temporal.Now.instant().epochNanoseconds')).to.equal('bigint');
      const instStr = r.run('Temporal.Now.instant().toString()');
      expect(instStr).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
      const instNs = Temporal.Instant.from(instStr).epochNanoseconds;
      const nowNs = BigInt(Date.now()) * 1000000n;
      expect(instNs > nowNs - 5000000000n && instNs < nowNs + 5000000000n).to.equal(true);
      // 用宿主未打补丁的 Temporal 计算期望区间（容忍跨秒/跨分）
      const hostBefore = String(Temporal.Now.plainDateTimeISO('Etc/GMT-9'));
      const pdt = String(r.run('Temporal.Now.plainDateTimeISO()'));
      const hostAfter = String(Temporal.Now.plainDateTimeISO('Etc/GMT-9'));
      expect(pdt).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
      const pdtHour = Number(pdt.slice(11, 13));
      const allowedHours = [Number(hostBefore.slice(11, 13)), Number(hostAfter.slice(11, 13))];
      expect(allowedHours).to.include(pdtHour);
      // 与真实时区（Asia/Shanghai，+8）不同：+9 与 +8 的挂钟小时恒相差 1
      const real = String(Temporal.Now.plainDateTimeISO());
      expect(pdt.slice(0, 13)).to.not.equal(real.slice(0, 13));

      const dateBefore = String(Temporal.Now.plainDateISO('Etc/GMT-9'));
      const pd = String(r.run('Temporal.Now.plainDateISO()'));
      const dateAfter = String(Temporal.Now.plainDateISO('Etc/GMT-9'));
      expect([dateBefore, dateAfter]).to.include(pd);

      const timeBefore = String(Temporal.Now.plainTimeISO('Etc/GMT-9'));
      const pt = String(r.run('Temporal.Now.plainTimeISO()'));
      const timeAfter = String(Temporal.Now.plainTimeISO('Etc/GMT-9'));
      expect(pt).to.match(/^\d{2}:\d{2}:\d{2}/);
      expect([timeBefore.slice(0, 8), timeAfter.slice(0, 8)]).to.include(pt.slice(0, 8));

      const z = r.run('Temporal.Now.zonedDateTimeISO()');
      const zStr = String(z);
      expect(zStr).to.match(/\+09:00\[Etc\/GMT-9\]$/);
      const zHost = Temporal.ZonedDateTime.from(zStr);
      expect(zHost.timeZoneId).to.equal('Etc/GMT-9');
      expect(zHost.offset).to.equal('+09:00');
      expect(zHost.offsetNanoseconds).to.equal(9 * 3600 * 1e9);
    });

    it('显式时区参数原样透传；方法均被掩码', function () {
      const r = makeDateRealm(cfg());
      if (r.before.Temporal !== 'object') return;
      const ptUtc = String(r.run("Temporal.Now.plainTimeISO('UTC')"));
      const h = Number(ptUtc.slice(0, 2));
      const utcH = new Date().getUTCHours();
      expect([utcH, (utcH + 1) % 24]).to.include(h);
      const pd = String(r.run("Temporal.Now.plainDateTimeISO('UTC')"));
      expect(pd).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
      for (const name of ['instant', 'timeZoneId', 'plainDateTimeISO', 'plainDateISO', 'plainTimeISO', 'zonedDateTimeISO']) {
        expect(r.run('Temporal.Now.' + name + '.toString()'), name).to.equal('function ' + name + '() { [native code] }');
      }
      // ZonedDateTime.prototype.offset / offsetNanoseconds：getter 被掩码、形状同原生
      // （注意：直接在原型上读 .offset 原生也会抛 TypeError，因此经描述符取 getter 函数检查）
      const getterInfo = r.run(`(function () {
        var out = {};
        ['offset', 'offsetNanoseconds'].forEach(function (k) {
          var d = Object.getOwnPropertyDescriptor(Temporal.ZonedDateTime.prototype, k);
          out[k] = { kind: typeof d.get, src: d.get.toString(), name: d.get.name, len: d.get.length, enumerable: d.enumerable, configurable: d.configurable, hasValue: 'value' in d };
        });
        return out;
      })()`);
      for (const k of ['offset', 'offsetNanoseconds']) {
        expect(getterInfo[k].kind, k).to.equal('function');
        expect(getterInfo[k].src, k).to.equal('function get ' + k + '() { [native code] }');
        expect(getterInfo[k].name, k).to.equal('get ' + k);
        expect(getterInfo[k].len, k).to.equal(0);
        expect(getterInfo[k].enumerable, k).to.equal(false);
        expect(getterInfo[k].configurable, k).to.equal(true);
        expect(getterInfo[k].hasValue, k).to.equal(false);
      }
      // 原型上的原生 getter 同样拒绝非实例 receiver（包装后行为一致）
      expect(isTypeError(() => r.run('Object.getOwnPropertyDescriptor(Temporal.ZonedDateTime.prototype, "offset").get.call({})'))).to.equal(true);
      // 真实 ZonedDateTime 实例（原生槽，非伪造对象）仍返回原生 offset 值
      const zres = r.run(`(function () {
        var z = Temporal.Now.zonedDateTimeISO('Asia/Tokyo');
        return [z.offset, z.offsetNanoseconds, z.timeZoneId];
      })()`);
      expect(Array.from(zres)).to.deep.equal(['+09:00', 32400 * 1e9, 'Asia/Tokyo']);
    });

    it('小数偏移别名传入 Temporal.Now（+5.5 → Asia/Kolkata，+5.75 → Asia/Kathmandu）', function () {
      const r55 = makeDateRealm(cfg({ tzOffset: 5.5 }));
      if (r55.before.Temporal !== 'object') return;
      expect(r55.run('Temporal.Now.timeZoneId()')).to.equal('Asia/Kolkata');
      const z55 = String(r55.run('Temporal.Now.zonedDateTimeISO()'));
      expect(z55).to.match(/\+05:30\[Asia\/Kolkata\]$/);
      const parsed = Temporal.ZonedDateTime.from(z55);
      expect(parsed.timeZoneId).to.equal('Asia/Kolkata');
      expect(parsed.offset).to.equal('+05:30');
      expect(parsed.offsetNanoseconds).to.equal(5.5 * 3600 * 1e9);
      const pt55 = String(r55.run('Temporal.Now.plainTimeISO()'));
      const host55a = String(Temporal.Now.plainTimeISO('Asia/Kolkata'));
      const host55b = String(Temporal.Now.plainTimeISO('Asia/Kolkata'));
      expect([host55a.slice(0, 8), host55b.slice(0, 8)]).to.include(pt55.slice(0, 8));

      const r575 = makeDateRealm(cfg({ tzOffset: 5.75 }));
      expect(r575.run('Temporal.Now.timeZoneId()')).to.equal('Asia/Kathmandu');
      const z575 = String(r575.run('Temporal.Now.zonedDateTimeISO()'));
      expect(z575).to.match(/\+05:45\[Asia\/Kathmandu\]$/);
      const parsed2 = Temporal.ZonedDateTime.from(z575);
      expect(parsed2.offset).to.equal('+05:45');
      expect(parsed2.offsetNanoseconds).to.equal(5.75 * 3600 * 1e9);
    });
  });

  describe('未启用时不动 Date', function () {
    it('enabled=false 且 localeEnabled=false：Date 与 Date.prototype 保持原生对象', function () {
      const r = makeDateRealm({ enabled: false, localeEnabled: false, workerEnabled: false });
      expect(r.run('Date')).to.equal(r.before.Date);
      expect(r.run('Date.parse')).to.equal(r.before.DateParse);
      expect(r.run('Date.prototype.toString')).to.equal(r.before.DateProtoToString);
      // 原生时区（宿主 +8）未被伪装
      expect(r.run('new Date(0).getTimezoneOffset()')).to.equal(new Date(0).getTimezoneOffset());
    });
  });
});
