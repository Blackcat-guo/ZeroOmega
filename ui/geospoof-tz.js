'use strict';
/* GeoSpoof D2：IANA 时区纯函数模块（无 DOM / 无 timer / 不联网 / 不缓存跨 realm 可变全局）。
   供 geospoof-page.js（主世界）、geospoof-page.js 内联的 Worker 载荷与测试共用。
   所有计算基于调用方传入的原生 Intl.DateTimeFormat / Date；结果按 (zone, epoch) 单条缓存，
   不在模块里读被页面改写的 Date.now（时间一律由调用方传入）。
   UMD：Node require → module.exports；页面/Worker → GeoSpoofTz。 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.GeoSpoofTz = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  var WEEKDAY_TO_NUMBER = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  var MINUTE_MS = 60000;
  var FIXED_ZONE_RE = /^(?:UTC|GMT|Etc\/GMT|Etc\/UTC)$/i;

  function resolveIntl(intl) {
    try { if (intl && typeof intl.DateTimeFormat === 'function') return intl; } catch (e) {}
    try { if (typeof Intl !== 'undefined' && Intl && typeof Intl.DateTimeFormat === 'function') return Intl; } catch (e) {}
    return null;
  }

  /* 真实引擎时区 id（非 IANA 规范名时回退 UTC）。 */
  function getRealTimeZoneId(intl) {
    var I = resolveIntl(intl);
    try {
      if (I) {
        var ro = new I.DateTimeFormat().resolvedOptions();
        var z = ro && typeof ro.timeZone === 'string' ? ro.timeZone : '';
        if (z) return z;
      }
    } catch (e) {}
    return 'UTC';
  }

  /* 引擎是否原生认可该时区 id（new Intl.DateTimeFormat 不抛）。 */
  function isValidZone(id, intl) {
    if (typeof id !== 'string' || !id || id.length > 64) return false;
    var I = resolveIntl(intl);
    if (!I) return false;
    try { new I.DateTimeFormat('en-US', { timeZone: id }); return true; } catch (e) { return false; }
  }

  /* 是否为真实地区型 IANA 时区（排除 Etc/GMT±N、UTC/GMT 与纯数字偏移）。 */
  function isRegionZone(id, intl) {
    if (typeof id !== 'string' || !id) return false;
    var s = id.trim();
    if (FIXED_ZONE_RE.test(s) || /^[+-]?\d/.test(s) || /^etc\//i.test(s)) return false;
    return isValidZone(s, intl);
  }

  /* 引擎规范化后的时区 id（别名如 Asia/Kolkata → 引擎规范名）；非法返回 ''。 */
  function canonicalZoneId(id, intl) {
    if (!isValidZone(id, intl)) return '';
    var I = resolveIntl(intl);
    try { return new I.DateTimeFormat('en-US', { timeZone: id }).resolvedOptions().timeZone || ''; } catch (e) { return ''; }
  }

  /* 引擎原生默认时区是否已等于 id（别名等价：Asia/Calcutta ≡ Asia/Kolkata）。 */
  function engineReportsZone(id, intl, realId) {
    if (typeof id !== 'string' || !id) return false;
    var I = resolveIntl(intl);
    if (!I) return false;
    try {
      var real = typeof realId === 'string' && realId ? realId : getRealTimeZoneId(I);
      var nativeZone = new I.DateTimeFormat().resolvedOptions().timeZone || '';
      var a = String(nativeZone).toLowerCase(), b = String(id).toLowerCase();
      if (a === b) return true;
      var target = new I.DateTimeFormat('en-US', { timeZone: id }).resolvedOptions().timeZone || '';
      var c = String(real).toLowerCase(), d = String(target).toLowerCase();
      return !!target && c === d;
    } catch (e) { return false; }
  }

  /* "GMT+5:30" / "GMT-9:59:36" / "GMT+09:18:59" / "GMT" / "UTC" → 东经为正的分钟数（LMT 可带小数秒）。 */
  function parseGMTOffset(text) {
    if (typeof text !== 'string') return null;
    var s = text.trim();
    if (s === 'GMT' || s === 'UTC') return 0;
    var m = /^GMT([+-])(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?$/.exec(s);
    if (!m) return null;
    var sign = m[1] === '-' ? -1 : 1;
    return sign * (Number(m[2]) * 60 + Number(m[3] || 0) + Number(m[4] || 0) / 60);
  }

  /* 东经为正的分钟数 → "GMT±HHMM"（整分钟向零截断；1879 Tokyo +9:18:59 打印 GMT+0918）。 */
  function formatGMTOffset(offsetMinutes) {
    var whole = Math.trunc(offsetMinutes);
    var sign = whole < 0 ? '-' : '+';
    var abs = Math.abs(whole);
    var h = Math.floor(abs / 60), m = abs % 60;
    return 'GMT' + sign + (h < 10 ? '0' + h : '' + h) + (m < 10 ? '0' + m : '' + m);
  }

  /* 单条缓存：同一 (zone, epochMs) 重复查询不再调 Intl（Chrome 对历史 LMT 的 shortOffset 不稳定）。 */
  var offsetCache = { zone: null, epoch: null, value: null, has: false };

  /* 按 epoch 查目标时区的东经偏移（分钟，LMT 可为小数）。fallback 在 Intl 失败时返回。
     返回 null 仅当 Intl 失败且未给 fallback。 */
  function offsetMinutesFor(zone, epochMs, fallback, intl) {
    if (typeof zone !== 'string' || !zone) return fallback === undefined ? null : fallback;
    var epoch = Number(epochMs);
    if (!isFinite(epoch)) return fallback === undefined ? null : fallback;
    var fb = fallback === undefined ? null : fallback;
    var I = resolveIntl(intl);
    if (!I) return fb;
    if (offsetCache.has && offsetCache.zone === zone && offsetCache.epoch === epoch) return offsetCache.value;
    var value = null;
    try {
      var fmt = new I.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
      var parts = fmt.formatToParts(new Date(epoch));
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === 'timeZoneName') { value = parseGMTOffset(parts[i].value); break; }
      }
    } catch (e) { value = null; }
    if (value === null) {
      try {
        var fmt2 = new I.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' });
        var parts2 = fmt2.formatToParts(new Date(epoch));
        for (var j = 0; j < parts2.length; j++) {
          if (parts2[j].type === 'timeZoneName') { value = parseGMTOffset(parts2[j].value); break; }
        }
      } catch (e2) { value = null; }
    }
    if (value === null) return fb;
    offsetCache.zone = zone; offsetCache.epoch = epoch; offsetCache.value = value; offsetCache.has = true;
    return value;
  }

  /* 当前（给定时刻）的主偏移（分钟）。非法 id → null。 */
  function primaryOffsetMinutes(zone, nowMs, intl) {
    if (!isValidZone(zone, intl)) return null;
    var epoch = Number(nowMs);
    if (!isFinite(epoch)) epoch = 0;
    var v = offsetMinutesFor(zone, epoch, null, intl);
    return v === null ? null : v;
  }

  /* 长时区名（"Japan Standard Time" / "Eastern Daylight Time"），失败回退 id。 */
  function formatLongName(zone, epochMs, locale, intl) {
    var I = resolveIntl(intl);
    if (!I || !isValidZone(zone, intl)) return zone;
    try {
      var fmt = new I.DateTimeFormat(locale || 'en-US', { timeZone: zone, timeZoneName: 'long' });
      var parts = fmt.formatToParts(new Date(Number(epochMs)));
      for (var i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') return parts[i].value;
    } catch (e) {}
    return zone;
  }

  /* 短时区名（"GMT+9" / "JST" 视引擎），失败回退 id。 */
  function abbrevName(zone, epochMs, locale, intl) {
    var I = resolveIntl(intl);
    if (!I || !isValidZone(zone, intl)) return zone;
    try {
      var fmt = new I.DateTimeFormat(locale || 'en-US', { timeZone: zone, timeZoneName: 'short' });
      var parts = fmt.formatToParts(new Date(Number(epochMs)));
      for (var i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') return parts[i].value;
    } catch (e) {}
    return zone;
  }

  /* 旧数值 tzOffset（小时，东经为正，可为小数）→ 固定偏移描述；或合成 Etc/GMT±N id（整小时）。
     返回 { kind:'iana'|'fixed', id, offsetMinutes }：整小时且范围 [-12,+14] 给 IANA 合成 id，其余给 fixed。 */
  function fromFractionalOffset(hours) {
    var h = Number(hours);
    if (!isFinite(h)) h = 0;
    var mins = Math.round(h * 60 * 1000) / 1000;
    var isWholeHour = Math.abs(mins - Math.round(mins / 60) * 60) < 1e-9;
    var wholeH = Math.round(mins / 60);
    if (mins === 0) return { kind: 'iana', id: 'Etc/GMT', offsetMinutes: 0 };
    if (isWholeHour && wholeH >= -12 && wholeH <= 14) {
      return { kind: 'iana', id: 'Etc/GMT' + (wholeH > 0 ? '-' : '+') + Math.abs(wholeH), offsetMinutes: mins };
    }
    return { kind: 'fixed', id: '', offsetMinutes: mins };
  }

  /* 日期字符串是否无显式时区（引擎按本地时区解释）。YYYY-MM-DD 纯日期按 UTC 不算歧义。 */
  function isAmbiguousDateString(str) {
    if (typeof str !== 'string') return false;
    var s = str.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var hasExplicitTz = /Z$/i.test(s) || /\b(?:UTC|GMT)\b/i.test(s) || /[+-]\d{2}(?::?\d{2})?$/.test(s);
    return !hasExplicitTz;
  }

  /* 给定 epoch 在 zone 的本地挂钟（按 Date.UTC 语义合成 ms；用于歧义消解）。 */
  function wallAt(zone, epochMs, fallbackOffsetMinutes, intl) {
    var off = offsetMinutesFor(zone, epochMs, fallbackOffsetMinutes, intl);
    var shifted = new Date(epochMs + Math.round(off * MINUTE_MS));
    return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(),
      shifted.getUTCHours(), shifted.getUTCMinutes(), shifted.getUTCSeconds(), shifted.getUTCMilliseconds());
  }

  /* 多参构造器分量（按伪时区本地挂钟）→ epoch ms。前 2 个必需，其余默认 0（与 Date.UTC 一致）。 */
  function epochFromLocalComponents(args, zone, fallbackOffsetMinutes, intl) {
    var n = args.length;
    if (n < 2) return NaN;
    var y = Number(args[0]), mo = Number(args[1]);
    var d = n > 2 ? Number(args[2]) : 1;
    var h = n > 3 ? Number(args[3]) : 0;
    var mi = n > 4 ? Number(args[4]) : 0;
    var s = n > 5 ? Number(args[5]) : 0;
    var ms = n > 6 ? Number(args[6]) : 0;
    if (!isFinite(y) || !isFinite(mo) || !isFinite(d) || !isFinite(h) || !isFinite(mi) || !isFinite(s) || !isFinite(ms)) return NaN;
    // 与规范一致：先按「本地挂钟当作 UTC」组合，再按目标时区在候选时刻的偏移反解 epoch。
    var wallAsUtc = Date.UTC(y, mo, d, h, mi, s, ms);
    if (!isFinite(wallAsUtc)) return NaN;
    var fb = isFinite(fallbackOffsetMinutes) ? fallbackOffsetMinutes : 0;
    if (typeof zone !== 'string' || !zone) return wallAsUtc - Math.round(fb * MINUTE_MS);
    // 收集候选偏移（含前后各一天的偏移，覆盖 DST 切换两侧）→ 能还原同一挂钟的候选即有效：
    // 回拨重叠取较早瞬间；全无效 = 春季跳变缺口，取较晚候选（跳变前偏移，Temporal 'compatible'）。
    var probeOffsets = [fb];
    var baseOff = offsetMinutesFor(zone, wallAsUtc - Math.round(fb * MINUTE_MS), fb, intl);
    probeOffsets.push(baseOff);
    probeOffsets.push(offsetMinutesFor(zone, wallAsUtc - Math.round(baseOff * MINUTE_MS), fb, intl));
    probeOffsets.push(offsetMinutesFor(zone, wallAsUtc - 86399999, fb, intl));
    probeOffsets.push(offsetMinutesFor(zone, wallAsUtc + 86400000, fb, intl));
    var valid = [], all = [];
    for (var pi = 0; pi < probeOffsets.length; pi++) {
      var po = probeOffsets[pi];
      if (typeof po !== 'number' || !isFinite(po)) continue;
      var pc = wallAsUtc - Math.round(po * MINUTE_MS);
      if (all.indexOf(pc) >= 0) continue;
      all.push(pc);
      if (wallAt(zone, pc, fb, intl) === wallAsUtc) valid.push(pc);
    }
    if (valid.length) return Math.min.apply(Math, valid);
    if (all.length) return Math.max.apply(Math, all);
    return wallAsUtc - Math.round(fb * MINUTE_MS);
  }

  return {
    WEEKDAY_TO_NUMBER: WEEKDAY_TO_NUMBER,
    getRealTimeZoneId: getRealTimeZoneId,
    isValidZone: isValidZone,
    isRegionZone: isRegionZone,
    canonicalZoneId: canonicalZoneId,
    engineReportsZone: engineReportsZone,
    parseGMTOffset: parseGMTOffset,
    formatGMTOffset: formatGMTOffset,
    offsetMinutesFor: offsetMinutesFor,
    primaryOffsetMinutes: primaryOffsetMinutes,
    formatLongName: formatLongName,
    abbrevName: abbrevName,
    fromFractionalOffset: fromFractionalOffset,
    isAmbiguousDateString: isAmbiguousDateString,
    epochFromLocalComponents: epochFromLocalComponents
  };
});
