'use strict';
/* P3-GEO-01 精度与位置随机化：纯函数模块（无 DOM / 无 timer / 不联网）。
   供 geospoof-page.js（主世界脚本）与 background（service worker）及测试共用。
   确定性：相同种子 + 相同网格/同一 cadence 桶 → 相同结果；不读随机源。 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.GeoSpoofPrecision = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  var DEFAULT_ACCURACY_M = 45;
  var ACCURACY_GRID_DP = 1;
  var MIN_ACCURACY_M = 1;
  var MAX_ACCURACY_M = 10000;
  var MIN_PRECISION_RADIUS_M = 50;
  var MAX_PRECISION_RADIUS_M = 50000;
  var RANDOMIZE_DISTANCES_M = [100, 200, 500, 1000, 2000, 5000, 10000];
  var BANDS = {
    desktop: { min: 35, max: 100 },
    mobile: { min: 5, max: 15 }
  };
  var EARTH_RADIUS_M = 6371000;
  var SALT_DISTANCE = 0x9e3779b9;
  var SALT_BEARING = 0x85ebca6b;
  var IMPERIAL_COUNTRIES = ['US', 'LR', 'MM'];
  var IMPERIAL_DISPLAY = {
    100: '330 ft', 200: '660 ft', 500: '0.3 mi', 1000: '0.6 mi',
    2000: '1.2 mi', 5000: '3.1 mi', 10000: '6.2 mi'
  };
  var HOUR_MS = 3600000;
  var DAY_MS = 86400000;
  var OVERDUE_GRACE_MS = 120000;
  var PRECISION_CADENCES = ['never', 'session', 'hour', 'day'];
  var PRECISION_ALARM = 'precision-rollover';
  var SESSION_CACHE_KEY = 'cache:precisionCadence:session';
  var BUCKET_CACHE_KEY = 'cache:precisionCadence:bucket';
  var DEFAULT_LOCATION_PRECISION = { mode: 'exact' };
  var DEFAULT_ACCURACY_SETTING = { mode: 'auto' };
  /* 美国时区（含常见别名）与 LR/MM 的 IANA 名称；仅这两类国家用英制。 */
  var US_ZONES = [
    'America/New_York', 'America/Detroit', 'America/Kentucky/Louisville', 'America/Kentucky/Monticello',
    'America/Indiana/Indianapolis', 'America/Indiana/Vincennes', 'America/Indiana/Winamac',
    'America/Indiana/Marengo', 'America/Indiana/Petersburg', 'America/Indiana/Vevay', 'America/Indiana/Tell_City',
    'America/Indiana/Knox', 'America/Chicago', 'America/Menominee', 'America/North_Dakota/Center',
    'America/North_Dakota/New_Salem', 'America/North_Dakota/Beulah', 'America/Denver', 'America/Boise',
    'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'America/Juneau', 'America/Sitka',
    'America/Metlakatla', 'America/Yakutat', 'America/Nome', 'America/Adak', 'America/Atka',
    'Pacific/Honolulu', 'America/Puerto_Rico', 'America/St_Thomas', 'America/Charlotte_Amalie',
    'Pacific/Guam', 'Pacific/Saipan', 'Pacific/Wake', 'America/Indianapolis', 'America/Knox_IN',
    'America/Louisville', 'America/Shiprock', 'America/Virgin', 'Pacific/Johnston',
    'US/Alaska', 'US/Arizona', 'US/Central', 'US/Eastern', 'US/Hawaii', 'US/Mountain', 'US/Pacific',
    'Pacific/Los_Angeles'
  ];
  var OTHER_IMPERIAL_ZONES = ['Africa/Monrovia', 'Asia/Yangon', 'Asia/Rangoon'];

  function toNum(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : d;
  }
  function toUint32(v) {
    var n = Number(v);
    if (!isFinite(n)) return 0;
    return (Math.trunc(n) >>> 0);
  }
  function quantize(value, dp) {
    var digits = dp == null ? ACCURACY_GRID_DP : dp;
    var factor = Math.pow(10, digits);
    return Math.round(toNum(value, 0) * factor) / factor;
  }

  /* ---------- 确定性 PRNG：xmur3 → mulberry32 → [0,1) ---------- */
  function xmur3(str) {
    var s = String(str);
    var h = 1779033703 ^ s.length;
    for (var i = 0; i < s.length; i++) {
      h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    return function () {
      h = Math.imul(h ^ (h >>> 16), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      h ^= h >>> 16;
      return h >>> 0;
    };
  }
  function mulberry32(a) {
    var state = toUint32(a);
    return function () {
      state = (state + 0x6D2B79F5) | 0;
      var t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /* 字符串/数字种子 → [0,1)。 */
  function hash01(input) {
    var seed = xmur3(String(input))();
    return mulberry32(seed)();
  }
  /* 精度派生：xmur3(seed|qLat|qLon) → mulberry32 → hash01。 */
  function accuracyHash01(seed, lat, lng) {
    var qLat = quantize(toNum(lat, 0), ACCURACY_GRID_DP);
    var qLon = quantize(toNum(lng, 0), ACCURACY_GRID_DP);
    return hash01(String(toUint32(seed)) + '|' + qLat + '|' + qLon);
  }
  /* 位置随机化派生：对全精度坐标 + salt 哈希。 */
  function offsetHash01(seed, lat, lng, salt) {
    var key = String(toUint32(seed)) + '|' + toNum(lat, 0) + '|' + toNum(lng, 0) + '|' + toUint32(salt);
    var state = xmur3(key)();
    return mulberry32(state)();
  }

  /* ---------- 精度设置 ---------- */
  function clampAccuracy(value) {
    var n = Math.round(toNum(value, DEFAULT_ACCURACY_M));
    if (!isFinite(n)) n = DEFAULT_ACCURACY_M;
    return Math.min(MAX_ACCURACY_M, Math.max(MIN_ACCURACY_M, n));
  }
  function normalizeAccuracySetting(setting) {
    if (!setting || typeof setting !== 'object') return { mode: 'auto' };
    var mode = setting.mode;
    if (mode === 'fixed') {
      var meters = setting.meters != null ? setting.meters : setting.value;
      if (meters != null && !isFinite(Number(meters))) return { mode: 'auto' };
      return { mode: 'fixed', meters: clampAccuracy(meters != null ? meters : DEFAULT_ACCURACY_M) };
    }
    if (mode === 'range') {
      var a = Number(setting.min);
      var b = Number(setting.max);
      if (!isFinite(a) || !isFinite(b)) return { mode: 'auto' };
      var lo = clampAccuracy(Math.min(a, b));
      var hi = clampAccuracy(Math.max(a, b));
      return { mode: 'range', min: lo, max: hi };
    }
    return { mode: 'auto' };
  }
  function detectDeviceClass(nav) {
    try {
      if (nav && nav.userAgentData && typeof nav.userAgentData.mobile === 'boolean') {
        return nav.userAgentData.mobile ? 'mobile' : 'desktop';
      }
    } catch (e) {}
    var ua = nav && typeof nav.userAgent === 'string' ? nav.userAgent : '';
    var mobileUa = /Android|iPhone|iPad|iPod|Mobile|Windows Phone|webOS|BlackBerry/i.test(ua);
    var touch = false;
    try { touch = !!(nav && typeof nav.maxTouchPoints === 'number' && nav.maxTouchPoints > 0); } catch (e) {}
    if (mobileUa && touch) return 'mobile';
    return 'desktop';
  }
  function bandForDeviceClass(deviceClass) {
    return deviceClass === 'mobile' ? BANDS.mobile : BANDS.desktop;
  }
  /* 解析精度（米）。setting 缺失/非法 → auto；fixed 四舍五入夹取 [1,10000]；
     auto/range 在带内按 seed|qLat|qLon 确定性派生。 */
  function resolveAccuracy(setting, seed, lat, lng, deviceClass, nav) {
    var norm = normalizeAccuracySetting(setting);
    if (norm.mode === 'fixed') return norm.meters;
    var lo, hi;
    if (norm.mode === 'range') {
      lo = norm.min; hi = norm.max;
    } else {
      var band = bandForDeviceClass(deviceClass || detectDeviceClass(nav));
      lo = band.min; hi = band.max;
    }
    var u = accuracyHash01(seed, lat, lng);
    var raw = lo + (hi - lo) * u;
    return clampAccuracy(quantize(raw, ACCURACY_GRID_DP));
  }

  /* ---------- 位置随机化（圆盘均匀采样） ---------- */
  function clampLatitude(value) {
    var n = toNum(value, 0);
    return Math.min(90, Math.max(-90, n));
  }
  function wrapLongitude(value) {
    var n = toNum(value, 0);
    // 区间内原值直通，避免浮点往返误差破坏 exact 模式的原始坐标；180 归一到 -180。
    if (n >= -180 && n < 180) return n;
    if (n === 180) return -180;
    var wrapped = ((n + 180) % 360 + 360) % 360 - 180;
    return wrapped === 180 ? -180 : wrapped;
  }
  function clampRadius(value) {
    var n = Number(value);
    if (!isFinite(n)) n = 1000;
    n = Math.round(n);
    return Math.min(MAX_PRECISION_RADIUS_M, Math.max(MIN_PRECISION_RADIUS_M, n));
  }
  function normalizeLocationPrecision(precision) {
    if (!precision || typeof precision !== 'object') return { mode: 'exact' };
    if (precision.mode !== 'approximate') return { mode: 'exact' };
    var radius = precision.radiusMeters != null ? precision.radiusMeters : precision.radius;
    return { mode: 'approximate', radiusMeters: clampRadius(radius) };
  }
  function nearestRandomizeDistance(meters) {
    var n = Number(meters);
    if (!isFinite(n)) return RANDOMIZE_DISTANCES_M[0];
    var best = RANDOMIZE_DISTANCES_M[0];
    var bestDiff = Math.abs(n - best);
    for (var i = 1; i < RANDOMIZE_DISTANCES_M.length; i++) {
      var diff = Math.abs(n - RANDOMIZE_DISTANCES_M[i]);
      if (diff < bestDiff) { best = RANDOMIZE_DISTANCES_M[i]; bestDiff = diff; }
    }
    return best;
  }
  /* 以锚点为圆心、均匀圆盘采样：distance = r·√u1、bearing = 2π·u2。 */
  function applyLocationPrecision(lat, lng, precision, periodSeed) {
    var baseLat = clampLatitude(lat);
    var baseLng = wrapLongitude(lng);
    var norm = normalizeLocationPrecision(precision);
    if (norm.mode !== 'approximate') {
      return { lat: baseLat, lng: baseLng, applied: false, radiusMeters: 0 };
    }
    var r = norm.radiusMeters;
    var u1 = offsetHash01(periodSeed, baseLat, baseLng, SALT_DISTANCE);
    var u2 = offsetHash01(periodSeed, baseLat, baseLng, SALT_BEARING);
    var distance = r * Math.sqrt(u1);
    var bearing = 2 * Math.PI * u2;
    var latRad = baseLat * Math.PI / 180;
    var dLat = (distance * Math.cos(bearing)) / EARTH_RADIUS_M * 180 / Math.PI;
    var cosLat = Math.cos(latRad);
    var dLng = 0;
    if (Math.abs(cosLat) > 1e-12) {
      dLng = (distance * Math.sin(bearing)) / (EARTH_RADIUS_M * cosLat) * 180 / Math.PI;
    }
    return {
      lat: clampLatitude(baseLat + dLat),
      lng: wrapLongitude(baseLng + dLng),
      applied: true,
      radiusMeters: r,
      distanceMeters: distance,
      bearingRadians: bearing
    };
  }

  /* ---------- 显示单位 ---------- */
  function unitsForTimeZone(timeZone) {
    var tz = typeof timeZone === 'string' ? timeZone : '';
    if (US_ZONES.indexOf(tz) >= 0 || OTHER_IMPERIAL_ZONES.indexOf(tz) >= 0) return 'imperial';
    return 'metric';
  }
  function metricDisplay(radiusMeters) {
    var r = toNum(radiusMeters, 0);
    if (r >= 1000) return (Math.round(r / 100) / 10) + ' km';
    return Math.round(r) + ' m';
  }
  function imperialLabelRule(radiusMeters) {
    var r = toNum(radiusMeters, 0);
    var feet = r * 3.280839895;
    if (feet < 1000) return (Math.round(feet / 10) * 10) + ' ft';
    var miles = r / 1609.344;
    return (Math.round(miles * 10) / 10).toFixed(1) + ' mi';
  }
  function formatDistanceLabel(radiusMeters, units) {
    var r = Math.round(toNum(radiusMeters, 0));
    if (units === 'imperial' || units === 'imperial-display') {
      return IMPERIAL_DISPLAY[r] || imperialLabelRule(r);
    }
    return metricDisplay(r);
  }

  /* ---------- 换点节奏 ---------- */
  function normalizeCadence(cadence) {
    return PRECISION_CADENCES.indexOf(cadence) >= 0 ? cadence : 'never';
  }
  function periodMs(cadence) {
    var c = normalizeCadence(cadence);
    if (c === 'hour') return HOUR_MS;
    if (c === 'day') return DAY_MS;
    return 0;
  }
  function phaseFor(precisionSeed, cadence) {
    var P = periodMs(cadence);
    if (!P) return 0;
    return toUint32(precisionSeed) % P;
  }
  function bucketFor(precisionSeed, cadence, nowMs) {
    var P = periodMs(cadence);
    if (!P) return 0;
    var now = Number(nowMs);
    if (!isFinite(now)) now = Date.now();
    return Math.floor((now - phaseFor(precisionSeed, cadence)) / P);
  }
  function derivePeriodSeed(precisionSeed, cadence, index) {
    var c = normalizeCadence(cadence);
    var key = String(toUint32(precisionSeed)) + '|' + c + '|' + String(index == null ? 0 : index);
    return xmur3(key)() >>> 0;
  }
  /* never → precisionSeed；session → sessionId 派生；hour/day → 当前桶派生。 */
  function periodSeedFor(precisionSeed, cadence, nowMs, sessionId) {
    var c = normalizeCadence(cadence);
    var seed = toUint32(precisionSeed);
    if (c === 'never') return seed;
    if (c === 'session') return derivePeriodSeed(seed, 'session', sessionId == null ? '0' : String(sessionId));
    return derivePeriodSeed(seed, c, bucketFor(seed, c, nowMs));
  }
  function nextRolloverAt(precisionSeed, cadence, nowMs) {
    var P = periodMs(cadence);
    if (!P) return null;
    var now = Number(nowMs);
    if (!isFinite(now)) now = Date.now();
    var phase = phaseFor(precisionSeed, cadence);
    var bucket = Math.floor((now - phase) / P);
    return phase + (bucket + 1) * P;
  }
  function isRolloverOverdue(lastRolledAt, nowMs) {
    var last = Number(lastRolledAt);
    var now = Number(nowMs);
    if (!isFinite(last) || !isFinite(now)) return true;
    return (now - last) > OVERDUE_GRACE_MS;
  }
  /* 供调用方一次性解析：返回实际用于 Geolocation 的精度/坐标与周期种子。 */
  function resolvePrecision(cfg, nowMs, nav, sessionId) {
    cfg = cfg && typeof cfg === 'object' ? cfg : {};
    var cadence = normalizeCadence(cfg.precisionCadence);
    var precisionSeed = toUint32(cfg.precisionSeed);
    var periodSeed = periodSeedFor(precisionSeed, cadence, nowMs, sessionId);
    var accuracy = resolveAccuracy(cfg.accuracySetting, cfg.accuracySeed, cfg.lat, cfg.lng, null, nav);
    var loc = applyLocationPrecision(cfg.lat, cfg.lng, cfg.locationPrecision, periodSeed);
    return {
      accuracy: accuracy,
      lat: loc.lat,
      lng: loc.lng,
      applied: loc.applied,
      cadence: cadence,
      periodSeed: periodSeed
    };
  }

  var api = {
    DEFAULT_ACCURACY_M: DEFAULT_ACCURACY_M,
    ACCURACY_GRID_DP: ACCURACY_GRID_DP,
    MIN_ACCURACY_M: MIN_ACCURACY_M,
    MAX_ACCURACY_M: MAX_ACCURACY_M,
    MIN_PRECISION_RADIUS_M: MIN_PRECISION_RADIUS_M,
    MAX_PRECISION_RADIUS_M: MAX_PRECISION_RADIUS_M,
    RANDOMIZE_DISTANCES_M: RANDOMIZE_DISTANCES_M,
    BANDS: BANDS,
    EARTH_RADIUS_M: EARTH_RADIUS_M,
    SALT_DISTANCE: SALT_DISTANCE,
    SALT_BEARING: SALT_BEARING,
    IMPERIAL_COUNTRIES: IMPERIAL_COUNTRIES,
    IMPERIAL_DISPLAY: IMPERIAL_DISPLAY,
    HOUR_MS: HOUR_MS,
    DAY_MS: DAY_MS,
    OVERDUE_GRACE_MS: OVERDUE_GRACE_MS,
    PRECISION_CADENCES: PRECISION_CADENCES,
    PRECISION_ALARM: PRECISION_ALARM,
    SESSION_CACHE_KEY: SESSION_CACHE_KEY,
    BUCKET_CACHE_KEY: BUCKET_CACHE_KEY,
    DEFAULT_LOCATION_PRECISION: DEFAULT_LOCATION_PRECISION,
    DEFAULT_ACCURACY_SETTING: DEFAULT_ACCURACY_SETTING,
    toNum: toNum,
    toUint32: toUint32,
    quantize: quantize,
    xmur3: xmur3,
    mulberry32: mulberry32,
    hash01: hash01,
    accuracyHash01: accuracyHash01,
    offsetHash01: offsetHash01,
    clampAccuracy: clampAccuracy,
    normalizeAccuracySetting: normalizeAccuracySetting,
    detectDeviceClass: detectDeviceClass,
    bandForDeviceClass: bandForDeviceClass,
    resolveAccuracy: resolveAccuracy,
    clampLatitude: clampLatitude,
    wrapLongitude: wrapLongitude,
    clampRadius: clampRadius,
    normalizeLocationPrecision: normalizeLocationPrecision,
    nearestRandomizeDistance: nearestRandomizeDistance,
    applyLocationPrecision: applyLocationPrecision,
    unitsForTimeZone: unitsForTimeZone,
    metricDisplay: metricDisplay,
    imperialLabelRule: imperialLabelRule,
    formatDistanceLabel: formatDistanceLabel,
    normalizeCadence: normalizeCadence,
    periodMs: periodMs,
    phaseFor: phaseFor,
    bucketFor: bucketFor,
    derivePeriodSeed: derivePeriodSeed,
    periodSeedFor: periodSeedFor,
    nextRolloverAt: nextRolloverAt,
    isRolloverOverdue: isRolloverOverdue,
    resolvePrecision: resolvePrecision
  };
  return api;
});
