'use strict';
/* GeoSpoof D2：IANA 时区纯函数模块 + 页面层真实时区（夏令时 / 亚分钟 LMT / Date.parse / setter / toLocale* / Temporal）。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const TZ = require('../ui/geospoof-tz.js');
const TZ_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-tz.js'), 'utf8');
const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const CONFIG_ID = 'zeroomega-geo-config';
const UA140 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const UA156 = UA140.replace('Chrome/140', 'Chrome/156');
const BASE = {
  enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 20, tzOffset: 9,
  localeEnabled: false, locale: '', workerEnabled: false, webrtcEnabled: false, antiFingerprint: true
};

function makeRealm(extra, opts) {
  opts = opts || {};
  const config = Object.assign({}, BASE, extra || {});
  const el = { id: CONFIG_ID, textContent: JSON.stringify(config) };
  const ctx = {
    document: { getElementById(id) { return id === el.id ? el : null; } },
    navigator: { userAgent: opts.ua || UA140, language: 'en-US', languages: ['en-US'] },
    setTimeout, clearTimeout
  };
  vm.createContext(ctx);
  vm.runInContext('this.window = this; this.self = this;' + (opts.keepTemporal ? '' : ' delete this.Temporal;'), ctx);
  vm.runInContext(TZ_SRC, ctx);
  vm.runInContext(PAGE_SRC, ctx);
  return { ctx, el, run: (code) => vm.runInContext(code, ctx) };
}

describe('D2 GeoSpoofTz 纯函数（无 DOM / 无 timer）', function () {
  it('getRealTimeZoneId / isValidZone / isRegionZone / canonicalZoneId', function () {
    expect(TZ.getRealTimeZoneId()).to.equal(new Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(TZ.isValidZone('America/New_York')).to.equal(true);
    expect(TZ.isValidZone('Invalid/Zone')).to.equal(false);
    expect(TZ.isValidZone('')).to.equal(false);
    expect(TZ.isRegionZone('Asia/Tokyo')).to.equal(true);
    expect(TZ.isRegionZone('Etc/GMT-9')).to.equal(false);
    expect(TZ.isRegionZone('UTC')).to.equal(false);
    expect(TZ.isRegionZone('+05:30')).to.equal(false);
    expect(TZ.canonicalZoneId('Asia/Kolkata')).to.be.a('string').and.not.equal('');
    expect(TZ.canonicalZoneId('Invalid/Zone')).to.equal('');
  });

  it('engineReportsZone：同一 id 或其规范别名等价', function () {
    const real = TZ.getRealTimeZoneId();
    expect(TZ.engineReportsZone(real, null, real)).to.equal(true);
    expect(TZ.engineReportsZone('America/New_York', null, 'Asia/Tokyo')).to.equal(false);
    // Asia/Kolkata 与 Asia/Calcutta 在 ICU 中规范化为同一个 id
    expect(TZ.engineReportsZone('Asia/Kolkata', null, 'Asia/Calcutta')).to.equal(true);
  });

  it('parseGMTOffset / formatGMTOffset：整分钟与 LMT 亚分钟（秒级）', function () {
    expect(TZ.parseGMTOffset('GMT')).to.equal(0);
    expect(TZ.parseGMTOffset('UTC')).to.equal(0);
    expect(TZ.parseGMTOffset('GMT+9')).to.equal(540);
    expect(TZ.parseGMTOffset('GMT-04:00')).to.equal(-240);
    expect(TZ.parseGMTOffset('GMT+5:30')).to.equal(330);
    expect(TZ.parseGMTOffset('GMT+9:18:59')).to.be.closeTo(558.9833333333333, 1e-9);
    expect(TZ.parseGMTOffset('bogus')).to.equal(null);
    expect(TZ.formatGMTOffset(540)).to.equal('GMT+0900');
    expect(TZ.formatGMTOffset(-240)).to.equal('GMT-0400');
    expect(TZ.formatGMTOffset(330)).to.equal('GMT+0530');
    expect(TZ.formatGMTOffset(558.9833)).to.equal('GMT+0918');
    expect(TZ.formatGMTOffset(-296.0333)).to.equal('GMT-0456');
    expect(TZ.formatGMTOffset(-17.5)).to.equal('GMT-0017');
  });

  it('offsetMinutesFor：冬/夏 DST、半小时与 45 分钟偏移、LMT 亚分钟、非法 id 返回回退', function () {
    expect(TZ.offsetMinutesFor('America/New_York', Date.UTC(2024, 0, 15, 12))).to.equal(-300);
    expect(TZ.offsetMinutesFor('America/New_York', Date.UTC(2024, 6, 15, 12))).to.equal(-240);
    expect(TZ.offsetMinutesFor('Australia/Lord_Howe', Date.UTC(2024, 0, 1))).to.equal(660);
    expect(TZ.offsetMinutesFor('Australia/Lord_Howe', Date.UTC(2024, 6, 1))).to.equal(630);
    expect(TZ.offsetMinutesFor('Asia/Kathmandu', Date.UTC(2024, 0, 1))).to.equal(345);
    expect(TZ.offsetMinutesFor('Asia/Kathmandu', 0)).to.equal(330); // 1986 年前尼泊尔为 +5:30
    expect(TZ.offsetMinutesFor('Asia/Tokyo', Date.UTC(1879, 0, 1, 12))).to.be.closeTo(558.9833333333333, 1e-9);
    expect(TZ.offsetMinutesFor('Invalid/Zone', 0, 123)).to.equal(123);
    expect(TZ.offsetMinutesFor('Invalid/Zone', 0)).to.equal(null);
    expect(TZ.primaryOffsetMinutes('Asia/Tokyo', 0)).to.equal(540);
    expect(TZ.primaryOffsetMinutes('Invalid/Zone', 0)).to.equal(null);
  });

  it('formatLongName / abbrevName 与 Intl 原生输出一致', function () {
    expect(TZ.formatLongName('America/New_York', Date.UTC(2024, 0, 15, 12))).to.equal('Eastern Standard Time');
    expect(TZ.formatLongName('America/New_York', Date.UTC(2024, 6, 15, 12))).to.equal('Eastern Daylight Time');
    expect(TZ.formatLongName('Invalid/Zone', 0)).to.equal('Invalid/Zone');
    expect(TZ.abbrevName('Asia/Tokyo', 0)).to.equal('GMT+9');
  });

  it('fromFractionalOffset：旧 tzOffset(小时) → 合成 IANA id 或固定偏移', function () {
    expect(TZ.fromFractionalOffset(9)).to.deep.equal({ kind: 'iana', id: 'Etc/GMT-9', offsetMinutes: 540 });
    expect(TZ.fromFractionalOffset(-5)).to.deep.equal({ kind: 'iana', id: 'Etc/GMT+5', offsetMinutes: -300 });
    expect(TZ.fromFractionalOffset(0)).to.deep.equal({ kind: 'iana', id: 'Etc/GMT', offsetMinutes: 0 });
    expect(TZ.fromFractionalOffset(5.5)).to.deep.equal({ kind: 'fixed', id: '', offsetMinutes: 330 });
    expect(Number.isFinite(TZ.fromFractionalOffset(NaN).offsetMinutes)).to.equal(true);
  });

  it('isAmbiguousDateString：纯日期按 UTC，显式时区不算歧义', function () {
    expect(TZ.isAmbiguousDateString('2024-01-01')).to.equal(false);
    expect(TZ.isAmbiguousDateString('2024-01-01T00:00:00Z')).to.equal(false);
    expect(TZ.isAmbiguousDateString('2024-01-01T00:00:00+09:00')).to.equal(false);
    expect(TZ.isAmbiguousDateString('2024-01-01 00:00:00 UTC')).to.equal(false);
    expect(TZ.isAmbiguousDateString('2024-01-01T00:00:00')).to.equal(true);
    expect(TZ.isAmbiguousDateString('Mon, 01 Jan 2024 00:00:00')).to.equal(true);
  });

  it('epochFromLocalComponents：普通时刻、春季缺口（compatible）、秋季重叠取较早、LMT', function () {
    expect(TZ.epochFromLocalComponents([2024, 0, 1], 'Asia/Tokyo', 540)).to.equal(Date.UTC(2023, 11, 31, 15));
    expect(TZ.epochFromLocalComponents([2024, 0, 15, 12, 0, 0], 'America/New_York', -300)).to.equal(Date.UTC(2024, 0, 15, 17));
    expect(TZ.epochFromLocalComponents([2024, 6, 15, 12, 0, 0], 'America/New_York', -300)).to.equal(Date.UTC(2024, 6, 15, 16));
    // 缺口：2024-03-10 02:30 纽约不存在 → 前移为 03:30 EDT（与 V8 Date(2024,2,10,2,30) 一致）
    expect(TZ.epochFromLocalComponents([2024, 2, 10, 2, 30], 'America/New_York', -300)).to.equal(Date.UTC(2024, 2, 10, 7, 30));
    // 重叠：2024-11-03 01:30 纽约出现两次 → 取较早（EDT，05:30Z）
    expect(TZ.epochFromLocalComponents([2024, 10, 3, 1, 30], 'America/New_York', -300)).to.equal(Date.UTC(2024, 10, 3, 5, 30));
    // Lord Howe 半小时 DST：2024-10-06 02:15 不存在 → 02:45 (+11:00)
    expect(TZ.epochFromLocalComponents([2024, 9, 6, 2, 15], 'Australia/Lord_Howe', 630)).to.equal(Date.UTC(2024, 9, 5, 15, 45));
    // 1879 东京 LMT +9:18:59：1879-01-01 00:00:00 本地 → 1878-12-31T14:41:01Z
    expect(TZ.epochFromLocalComponents([1879, 0, 1, 0, 0, 0], 'Asia/Tokyo', 558.9833)).to.equal(Date.UTC(1878, 11, 31, 14, 41, 1));
    expect(Number.isNaN(TZ.epochFromLocalComponents([2024], 'Asia/Tokyo', 540))).to.equal(true);
  });
});

describe('D2 页面层 IANA 时区（cfg.timezone 优先于 tzOffset）', function () {
  it('纽约冬/夏：getTimezoneOffset、getHours、toString 长时区名随 epoch 变化', function () {
    const r = makeRealm({ timezone: 'America/New_York', tzOffset: -5 });
    expect(r.run('new Date(2024,0,15,12).getTimezoneOffset()')).to.equal(300);
    expect(r.run('new Date(2024,0,15,12).getHours()')).to.equal(12);
    expect(r.run('new Date(2024,0,15,12).toString()')).to.equal('Mon Jan 15 2024 12:00:00 GMT-0500 (Eastern Standard Time)');
    expect(r.run('new Date(Date.UTC(2024,6,15,12)).getTimezoneOffset()')).to.equal(240);
    expect(r.run('new Date(Date.UTC(2024,6,15,12)).getHours()')).to.equal(8);
    expect(r.run('new Date(Date.UTC(2024,6,15,12)).toString()')).to.equal('Mon Jul 15 2024 08:00:00 GMT-0400 (Eastern Daylight Time)');
    expect(r.run('new Date(Date.UTC(2024,6,15,12)).toTimeString()')).to.contain('08:00:00 GMT-0400 (Eastern Daylight Time)');
    expect(r.run('new Intl.DateTimeFormat().resolvedOptions().timeZone')).to.equal('America/New_York');
  });

  it('旧固定偏移配置保持兼容：tzOffset 9 → Etc/GMT-9，+9 小时', function () {
    const r = makeRealm({ tzOffset: 9 });
    expect(r.run('new Date(Date.UTC(2024,5,1,3)).getHours()')).to.equal(12);
    expect(r.run('new Date(Date.UTC(2024,5,1,3)).getTimezoneOffset()')).to.equal(-540);
    expect(r.run('new Date(Date.UTC(2024,5,1,3)).toString()')).to.contain('GMT+0900');
  });

  it('非法 timezone 名回退旧 tzOffset 固定偏移（不抛错）', function () {
    const r = makeRealm({ timezone: 'Not/AZone', tzOffset: 9 });
    expect(r.run('new Date(Date.UTC(2024,5,1,3)).getHours()')).to.equal(12);
    expect(r.run('new Date(Date.UTC(2024,5,1,3)).getTimezoneOffset()')).to.equal(-540);
  });

  it('多参构造器：纽约夏季按本地挂钟 → UTC；缺口 compatible；重叠取较早', function () {
    const r = makeRealm({ timezone: 'America/New_York', tzOffset: -5 });
    expect(r.run('new Date(2024,6,15,12).toISOString()')).to.equal('2024-07-15T16:00:00.000Z');
    expect(r.run('new Date(2024,6,15,12).getHours()')).to.equal(12);
    expect(r.run('new Date(2024,2,10,2,30).toISOString()')).to.equal('2024-03-10T07:30:00.000Z');
    expect(r.run('new Date(2024,2,10,2,30).getHours()')).to.equal(3);
    expect(r.run('new Date(2024,10,3,1,30).toISOString()')).to.equal('2024-11-03T05:30:00.000Z');
    expect(r.run('new Date(2024,10,3,1,30).getHours()')).to.equal(1);
    expect(r.run('new Date(2024,10,3,1,30).getTimezoneOffset()')).to.equal(240);
  });

  it('Date.parse：无时区字符串按伪时区解释，显式 Z/偏移与纯日期不变', function () {
    const r = makeRealm({ timezone: 'America/New_York', tzOffset: -5 });
    // 无时区 → 视作纽约本地 12:00（EDT）→ 16:00Z
    expect(r.run('new Date("2024-07-15T12:00:00").toISOString()')).to.equal('2024-07-15T16:00:00.000Z');
    expect(r.run('new Date("2024-07-15T12:00:00").getHours()')).to.equal(12);
    // 显式时区原样透传
    expect(r.run('new Date("2024-07-15T12:00:00Z").toISOString()')).to.equal('2024-07-15T12:00:00.000Z');
    expect(r.run('new Date("2024-07-15T12:00:00+02:00").toISOString()')).to.equal('2024-07-15T10:00:00.000Z');
    // 纯日期按 UTC
    expect(r.run('new Date("2024-07-15").toISOString()')).to.equal('2024-07-15T00:00:00.000Z');
  });

  it('setters 跨 DST：setHours 后按新挂钟所在偏移换算', function () {
    const r = makeRealm({ timezone: 'America/New_York', tzOffset: -5 });
    const out = r.run(`(function () {
      var d = new Date(Date.UTC(2024, 2, 10, 6, 30)); // 01:30 EST
      var before = d.getHours();
      d.setHours(3); // 03:30 EDT 存在
      return { before: before, iso: d.toISOString(), hours: d.getHours(), gto: d.getTimezoneOffset() };
    })()`);
    expect(out.before).to.equal(1);
    expect(out.iso).to.equal('2024-03-10T07:30:00.000Z');
    expect(out.hours).to.equal(3);
    expect(out.gto).to.equal(240);
  });

  it('getters/setters 名称与掩码保持原生形状（含 IANA 路径）', function () {
    const r = makeRealm({ timezone: 'America/New_York', tzOffset: -5 });
    const shape = r.run(`(function () {
      var out = {};
      ['getFullYear','getMonth','getDate','getDay','getHours','getMinutes','getSeconds','getMilliseconds','getTimezoneOffset','getYear','setFullYear','setMonth','setDate','setHours','setMinutes','setSeconds','setMilliseconds','toString','toDateString','toTimeString'].forEach(function (n) {
        var d = Object.getOwnPropertyDescriptor(Date.prototype, n);
        out[n] = { str: d.value.toString(), name: d.value.name, ownProto: Object.prototype.hasOwnProperty.call(d.value, 'prototype') };
      });
      return out;
    })()`);
    Object.keys(shape).forEach((n) => {
      expect(shape[n].str, n).to.equal('function ' + n + '() { [native code] }');
      expect(shape[n].name, n).to.equal(n);
      expect(shape[n].ownProto, n).to.equal(false);
    });
  });

  it('亚分钟 LMT（1879 东京 +9:18:59）：getters 保留秒，toString 打印 GMT+0918；时差偏移可取整或保留小数', function () {
    const r = makeRealm({ timezone: 'Asia/Tokyo', tzOffset: 540 }, { ua: UA140 });
    const t = Date.UTC(1879, 0, 15, 13);
    const out = r.run(`(function () {
      var d = new Date(${t});
      return { gto: d.getTimezoneOffset(), hours: d.getHours(), minutes: d.getMinutes(), seconds: d.getSeconds(),
        str: d.toString(), time: d.toTimeString(), date: d.toDateString() };
    })()`);
    // getters 始终保留秒级 LMT（22:18:59 = 13:00Z + 9:18:59）
    expect(out.hours).to.equal(22);
    expect(out.minutes).to.equal(18);
    expect(out.seconds).to.equal(59);
    expect(out.str).to.contain('GMT+0918');
    expect(out.time).to.contain('22:18:59 GMT+0918');
    // 引擎探针在本机（宿主取整）→ 截断；若宿主保留小数则同样接受
    expect(out.gto === -558 || Math.abs(out.gto + 558.9833333333333) < 1e-6, 'gto=' + out.gto).to.equal(true);
    const r2 = makeRealm({ timezone: 'Asia/Tokyo', tzOffset: 540 }, { ua: UA156 });
    const gto156 = r2.run('new Date(' + t + ').getTimezoneOffset()');
    expect(gto156 === -558 || Math.abs(gto156 + 558.9833333333333) < 1e-6).to.equal(true);
    expect(r2.run('new Date(' + t + ').getSeconds()')).to.equal(59);
    expect(r2.run('new Date(' + t + ').toString()')).to.contain('GMT+0918');
  });

  it('toLocale* 默认时区为伪 IANA 时区；显式 timeZone 不被覆盖', function () {
    const r = makeRealm({ timezone: 'America/New_York', tzOffset: -5 });
    const epoch = Date.UTC(2024, 0, 15, 12);
    const expectedDefault = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York' }).format(new Date(epoch));
    const fields = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' };
    const expectedFieldsNy = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'America/New_York' }, fields)).format(new Date(epoch));
    const expectedFieldsUtc = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'UTC' }, fields)).format(new Date(epoch));
    expect(r.run('new Date(' + epoch + ').toLocaleString("en-US")')).to.equal(expectedFieldsNy);
    expect(r.run('new Date(' + epoch + ').toLocaleString("en-US", { timeZone: "UTC" })')).to.equal(expectedFieldsUtc);
    // 带显式字段选项：默认时区为纽约 → 07:00；显式 UTC → 12:00
    expect(r.run('new Date(' + epoch + ').toLocaleString("en-US", { hour: "numeric", timeZoneName: "short" })')).to.contain('7 AM').and.to.contain('EST');
    expect(r.run('new Date(' + epoch + ').toLocaleString("en-US", { hour: "numeric", timeZoneName: "short", timeZone: "UTC" })')).to.contain('12 PM').and.to.contain('UTC');
    expect(r.run('new Intl.DateTimeFormat("en-US").resolvedOptions().timeZone')).to.equal('America/New_York');
    expect(r.run('new Intl.DateTimeFormat("en-US", { timeZone: "UTC" }).resolvedOptions().timeZone')).to.equal('UTC');
    expect(r.run('new Intl.DateTimeFormat("en-US").format(new Date(' + epoch + '))')).to.equal(expectedDefault);
    expect(r.run('new Intl.DateTimeFormat("en-US", { hour: "numeric", timeZoneName: "short" }).format(new Date(' + epoch + '))')).to.equal('7 AM EST');
  });

  it('Temporal：timeZoneId 返回 IANA id；其余入口可用且名字掩码（引擎提供 Temporal 时）', function () {
    const r = makeRealm({ timezone: 'America/New_York', tzOffset: -5 }, { keepTemporal: true });
    if (r.run('typeof Temporal') !== 'object') this.skip();
    expect(r.run('Temporal.Now.timeZoneId()')).to.equal('America/New_York');
    expect(r.run('Temporal.Now.timeZoneId.toString()')).to.equal('function timeZoneId() { [native code] }');
    expect(r.run('Temporal.Now.instant.toString()')).to.equal('function instant() { [native code] }');
    expect(r.run('typeof Temporal.Now.plainDateTimeISO')).to.equal('function');
    expect(r.run('typeof Temporal.Now.plainDateISO')).to.equal('function');
    expect(r.run('typeof Temporal.Now.plainTimeISO')).to.equal('function');
    expect(r.run('typeof Temporal.Now.zonedDateTimeISO')).to.equal('function');
    // 同一时刻的纽约偏移
    expect(r.run("Temporal.Instant.from('2024-07-15T12:00:00Z').toZonedDateTimeISO(Temporal.Now.timeZoneId()).offset")).to.equal('-04:00');
    expect(r.run("Temporal.Instant.from('2024-01-15T12:00:00Z').toZonedDateTimeISO(Temporal.Now.timeZoneId()).offset")).to.equal('-05:00');
    // zonedDateTimeISO() 默认伪时区
    expect(/^-0[45]:00$/.test(r.run('Temporal.Now.zonedDateTimeISO().offset'))).to.equal(true);
    // 显式时区参数原样透传
    expect(r.run("Temporal.Now.plainDateISO('UTC').toString()")).to.equal(new Date().toISOString().slice(0, 10));
    // plainDateTimeISO() 的日期分量与纽约当下一致（允许跨日由时区差异导致，只校验格式）
    expect(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(r.run('Temporal.Now.plainDateTimeISO().toString()'))).to.equal(true);
    // ZonedDateTime.prototype.offset / offsetNanoseconds 掩码且值原样（不量化）
    const z = r.run(`(function () {
      var proto = Temporal.ZonedDateTime.prototype;
      var od = Object.getOwnPropertyDescriptor(proto, 'offset');
      var nd = Object.getOwnPropertyDescriptor(proto, 'offsetNanoseconds');
      var zdt = Temporal.Instant.from('2024-07-15T12:00:00Z').toZonedDateTimeISO('America/New_York');
      return { oStr: String(od.get), nStr: String(nd.get), offset: zdt.offset, ns: zdt.offsetNanoseconds };
    })()`);
    expect(z.oStr).to.match(/native code/);
    expect(z.nStr).to.match(/native code/);
    expect(z.offset).to.equal('-04:00');
    expect(z.ns % 60000000000 === 0).to.equal(true);
  });
});
