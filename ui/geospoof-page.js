(function geospoofBootstrap() {
  'use strict';
  /* 位置 / 时区 / 语言 / 反指纹伪装（页面主世界）。
     覆盖：Geolocation.prototype + WebIDL 校验 + WeakMap 槽对象模型 + toJSON 键序 +
     preserveGeolocationPrompt + permissions.query；Date 构造器 / parse / getter / setter /
     格式化方法 / sub-minute LMT 探针；Intl 9 个构造器（真构造 + resolvedOptions +
     new.target + supportedLocalesOf 透传）；Temporal.Now；navigator.language(s) 访问器；
     Number/BigInt/Array/String 的 locale 方法；Worker/SharedWorker 载荷；WebRTC；
     XSLTProcessor / Document.lastModified；函数 toString 掩码与 8 项 stealth 形状。 */

  var config = {};
  try {
    var el = document.getElementById('zeroomega-geo-config');
    if (el && el.textContent) config = JSON.parse(el.textContent) || {};
  } catch (e) { config = {}; }

  /* P3/D1：可变状态集中在 cfg 与下列变量上；applyConfig() 可整体替换（页面热更新）。 */
  var cfg = config || {};
  var geoOn = false;
  var localeOn = false;
  var webrtcOn = false;
  var bootActive = cfg.enabled === true || cfg.localeEnabled === true || cfg.webrtcEnabled === true;
  if (!bootActive) return;

  var HOUR = 3600000;
  var DAY = 86400000;

  function toNum(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : d;
  }

  var lat = toNum(cfg.lat, 0);
  var lng = toNum(cfg.lng, 0);
  var acc = toNum(cfg.accuracy, 45);
  var off = toNum(cfg.tzOffset, 0);
  var locale = typeof cfg.locale === 'string' ? cfg.locale : '';
  var antiFp = cfg.antiFingerprint !== false;
  var preservePrompt = cfg.preserveGeolocationPrompt === true;
  /* D2：IANA 时区（优先）或旧的固定小数偏移；zoneId 为真实/合成 id，zoneIsIana 决定是否按 epoch 查表。 */
  var zoneId = '';
  var zoneIsIana = false;
  var tzApi = null;
  try {
    tzApi = (typeof GeoSpoofTz !== 'undefined' && GeoSpoofTz) ||
      (typeof window !== 'undefined' && window.GeoSpoofTz) || null;
  } catch (e) { tzApi = null; }
  var nativeIntl = null;

  /* ---------- 原生引用：任何覆盖安装之前捕获 ---------- */
  var NativeDate = Date;
  var NativeDateTimeFormat = Intl.DateTimeFormat;
  var nativeFunctionToString = Function.prototype.toString;
  var nativeGetCanonicalLocales = Intl.getCanonicalLocales;
  var nativeDateParse = NativeDate.parse;
  var NativeUint32Array = typeof Uint32Array === 'function' ? Uint32Array : null;
  var nativeCryptoGetRandomValues = null;
  var nativeMathRandom = Math.random;
  try {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') {
      nativeCryptoGetRandomValues = crypto.getRandomValues.bind(crypto);
    }
  } catch (e) {}
  var globalObj = typeof window !== 'undefined' ? window
    : (typeof self !== 'undefined' ? self : globalThis);
  /* P3-GEO-03 F7/F8：父页面把同一份注入脚本以 iframe 自己的 realm 求值（contentWindow/contentDocument
     访问器触发），iframe 里创建的覆盖函数天然继承 iframe 的 Function.prototype、Worker 也由 iframe
     自己那份脚本包装。同一 realm 只引导一次，避免与 iframe 自己的 content script 重复安装。 */
  var BOOT_SYM = typeof Symbol === 'function' ? Symbol.for('geospoof.page.bootstrapped') : '__geospoofPageBootstrapped';
  try { if (globalObj[BOOT_SYM]) return; } catch (e) {}
  try { Object.defineProperty(globalObj, BOOT_SYM, { value: true, configurable: false }); } catch (e) {}
  var configEl = el || null;
  var CONFIG_ELEMENT_ID = configEl && configEl.id ? configEl.id : 'zeroomega-geo-config';
  var realTimeZoneId = 'UTC';
  try {
    realTimeZoneId = new NativeDateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (e) {}

  /* ---------- P3-GEO-01 / D1：精度与位置随机化（确定性，纯函数来自 geospoof-precision.js） ----------
     构建时 geospoof-precision.js / geospoof-tz.js 会内联到本脚本之前，因此主世界全局可直接取用。
     模块缺失（旧测试环境/单独加载本文件）时保持旧行为：原始 accuracy 与坐标；时区退回固定偏移。 */
  var precisionApi = null;
  try {
    precisionApi = (typeof GeoSpoofPrecision !== 'undefined' && GeoSpoofPrecision) ||
      (typeof window !== 'undefined' && window.GeoSpoofPrecision) || null;
  } catch (e) { precisionApi = null; }
  nativeIntl = { DateTimeFormat: NativeDateTimeFormat };
  var padded = null;                 // geolocation 填充坐标缓存（配置变化 / 换点桶边界时失效）
  var precisionTimer = null;         // 页内换点节拍（setTimeout；不使用 setInterval）
  var nativeFractionalOffset = true; // 由 installTimezone 的探针/引擎规则决定
  var workerShimSource = null;
  var workerScopeInstalled = false;
  var workerShimWanted = false;
  var tzOffsetCache = { zone: null, epoch: null, value: null, has: false };

  /* 引擎是否原生认可该时区 id。 */
  function tzIsValidZone(id) {
    if (typeof id !== 'string' || !id || id.length > 64) return false;
    if (tzApi && typeof tzApi.isValidZone === 'function') {
      try { return tzApi.isValidZone(id, nativeIntl); } catch (e) {}
    }
    try { new NativeDateTimeFormat('en-US', { timeZone: id }); return true; } catch (e) { return false; }
  }

  /* 旧配置（无 timezone）：整数偏移 → Etc/GMT±N；小数偏移 → IANA 别名表；其余 UTC。 */
  var FRACTIONAL_TZ_ALIASES = {
    '210': 'Asia/Tehran',
    '270': 'Asia/Kabul',
    '330': 'Asia/Kolkata',
    '345': 'Asia/Kathmandu',
    '390': 'Asia/Yangon',
    '525': 'Australia/Eucla',
    '570': 'Australia/Darwin',
    '-570': 'Pacific/Marquesas'
  };
  function legacyTzNameFor(mins) {
    if (mins === 0) return 'Etc/GMT';
    if (mins % 60 === 0) {
      var h = mins / 60;
      if (h > 14 || h < -12) return 'UTC';
      return 'Etc/GMT' + (h > 0 ? '-' : '+') + Math.abs(h);
    }
    return FRACTIONAL_TZ_ALIASES[String(mins)] || 'UTC';
  }

  /* 配置 → 时区状态：cfg.timezone（真实 IANA）优先；非法/缺省回退旧 tzOffset 固定偏移。 */
  function deriveZoneState(c) {
    var tz = typeof c.timezone === 'string' ? c.timezone.trim() : '';
    var offH = toNum(c.tzOffset, 0);
    if (tz && tzIsValidZone(tz)) {
      return { zone: tz, iana: true, offMinutes: offH * 60, tzName: tz };
    }
    var mins = offH * 60;
    return { zone: '', iana: false, offMinutes: mins, tzName: legacyTzNameFor(Math.round(mins)) };
  }

  /* 精确偏移（分钟，东经为正；LMT 可为小数）：优先纯函数模块，否则内联等价实现。 */
  function lookupOffsetForZone(zone, epoch) {
    if (typeof zone !== 'string' || !zone) return null;
    var e = Number(epoch);
    if (!isFinite(e)) return null;
    if (tzApi && typeof tzApi.offsetMinutesFor === 'function') {
      try {
        var v = tzApi.offsetMinutesFor(zone, e, null, nativeIntl);
        if (v !== null && v !== undefined && isFinite(v)) return v;
      } catch (err) {}
    }
    if (tzOffsetCache.has && tzOffsetCache.zone === zone && tzOffsetCache.epoch === e) return tzOffsetCache.value;
    var names = ['longOffset', 'shortOffset'];
    for (var n = 0; n < names.length; n++) {
      try {
        var fmt = new NativeDateTimeFormat('en-US', { timeZone: zone, timeZoneName: names[n] });
        var parts = fmt.formatToParts(new NativeDate(e));
        for (var i = 0; i < parts.length; i++) {
          if (parts[i].type === 'timeZoneName') {
            var parsed = parseGmtOffsetString(parts[i].value);
            if (parsed !== null) {
              tzOffsetCache.zone = zone; tzOffsetCache.epoch = e; tzOffsetCache.value = parsed; tzOffsetCache.has = true;
              return parsed;
            }
          }
        }
      } catch (err2) {}
    }
    return null;
  }

  /* 给定 epoch 的目标时区偏移（分钟）；固定偏移/无 IANA 时返回常量 offMinutes。 */
  function offsetAtEpoch(epoch) {
    if (!(zoneIsIana && zoneId)) return offMinutes;
    var e = Number(epoch);
    if (!isFinite(e)) return offMinutes;
    var v = lookupOffsetForZone(zoneId, e);
    return v === null ? offMinutes : v;
  }
  function shiftAtEpoch(epoch) { return Math.round(offsetAtEpoch(epoch) * 60000); }

  /* 本地挂钟（当作 UTC 的毫秒）→ epoch：固定偏移直接平移；IANA 走两探针（含 DST 缺口/重叠规则）。 */
  function wallToLocalEpoch(y, mo, d, h, mi, s, ms) {
    var probe = new NativeDate(0);
    probe.setUTCFullYear(y, mo, d);
    probe.setUTCHours(h, mi, s, ms);
    return probe.getTime();
  }
  function wallFieldsOf(epochMs) {
    var w = new NativeDate(epochMs);
    return [w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), w.getUTCHours(), w.getUTCMinutes(), w.getUTCSeconds(), w.getUTCMilliseconds()];
  }
  function epochFromWallMs(wallMs) {
    if (wallMs !== wallMs) return NaN;
    if (!(zoneIsIana && zoneId)) return wallMs - shiftMs;
    var f = wallFieldsOf(wallMs);
    return epochFromLocalFields(f[0], f[1], f[2], f[3], f[4], f[5], f[6]);
  }
  function epochFromLocalFields(y, mo, d, h, mi, s, ms) {
    var wall = wallToLocalEpoch(y, mo, d, h, mi, s, ms);
    if (wall !== wall) return NaN;
    if (!(zoneIsIana && zoneId)) return wall - shiftMs;
    // 与 geospoof-tz.js epochFromLocalComponents 同一算法：收集候选偏移 → 能还原同一挂钟的
    // 候选即有效（回拨重叠取较早瞬间）；全无效 = 春季跳变缺口，取较晚候选（跳变前偏移，compatible）。
    function wallAt(ep) {
      var off = offsetAtEpoch(ep);
      return wallToLocalEpoch.apply(null, wallFieldsOf(ep + Math.round(off * 60000)));
    }
    var probeOffsets = [offMinutes];
    var baseOff = offsetAtEpoch(wall - Math.round(offMinutes * 60000));
    probeOffsets.push(baseOff);
    probeOffsets.push(offsetAtEpoch(wall - baseOff * 60000));
    probeOffsets.push(offsetAtEpoch(wall - DAY));
    probeOffsets.push(offsetAtEpoch(wall + DAY));
    var valid = [], all = [];
    for (var pi = 0; pi < probeOffsets.length; pi++) {
      var po = probeOffsets[pi];
      if (!isFinite(po)) continue;
      var pc = wall - Math.round(po * 60000);
      if (all.indexOf(pc) >= 0) continue;
      all.push(pc);
      if (wallAt(pc) === wall) valid.push(pc);
    }
    if (valid.length) return Math.min.apply(Math, valid);
    if (all.length) return Math.max.apply(Math, all);
    return wall - Math.round(offMinutes * 60000);
  }
  /* 多参构造器参数数组（Date.UTC 语义：缺省 day=1，其余 0）→ epoch。 */
  function epochFromConstructorArgs(args) {
    var n = args.length;
    var a = [];
    for (var i = 0; i < n; i++) a.push(args[i]);
    var nums = [0, 0, 1, 0, 0, 0, 0];
    for (var j = 0; j < a.length && j < 7; j++) nums[j] = Number(a[j]);
    for (var k = 0; k < 7; k++) if (!isFinite(nums[k])) return NaN;
    var wall = NativeDate.UTC.apply(NativeDate, a);
    if (wall !== wall) return NaN;
    if (!(zoneIsIana && zoneId)) return wall - shiftMs;
    var f = wallFieldsOf(wall);
    return epochFromLocalFields(f[0], f[1], f[2], f[3], f[4], f[5], f[6]);
  }

  /* 应用精度/随机化（基于配置原始中心；可重复调用，换点桶变化时重算）。 */
  function applyPrecisionAt(nowMs) {
    padded = null;
    if (!precisionApi || !geoOn) return;
    try {
      var hasPrecisionConfig = !!(cfg.accuracySetting || cfg.locationPrecision || cfg.precisionCadence);
      if (!hasPrecisionConfig) return;
      var cadence = precisionApi.normalizeCadence(cfg.precisionCadence);
      var periodSeed = precisionApi.periodSeedFor(cfg.precisionSeed, cadence, nowMs, cfg.precisionSessionId);
      var rawLat = toNum(cfg.lat, 0);
      var rawLng = toNum(cfg.lng, 0);
      acc = toNum(cfg.accuracy, 45);
      if (cfg.accuracySetting) {
        acc = precisionApi.resolveAccuracy(cfg.accuracySetting, cfg.accuracySeed, rawLat, rawLng, null,
          (typeof navigator !== 'undefined' ? navigator : null));
      }
      var loc = precisionApi.applyLocationPrecision(rawLat, rawLng, cfg.locationPrecision, periodSeed);
      lat = loc.lat;
      lng = loc.lng;
    } catch (e) {}
  }

  /* D1：页内换点节拍。仅 hour/day 且存在精度/准确度派生时挂一个 setTimeout 到下一桶边界；
     applyConfig 改变档位时 clear 重建；never/session 不设节拍；不使用 setInterval。 */
  function schedulePrecisionRollover() {
    if (precisionTimer !== null) {
      try { if (typeof clearTimeout === 'function') clearTimeout(precisionTimer); } catch (e) {}
      precisionTimer = null;
    }
    if (!precisionApi || !geoOn || typeof setTimeout !== 'function') return;
    try {
      var cadence = precisionApi.normalizeCadence(cfg.precisionCadence);
      if (cadence !== 'hour' && cadence !== 'day') return;
      if (!cfg.locationPrecision && !cfg.accuracySetting) return;
      var seed = precisionApi.toUint32(cfg.precisionSeed);
      var now = NativeDate.now();
      var next = precisionApi.nextRolloverAt(seed, cadence, now);
      if (next === null || !isFinite(next)) return;
      var delay = Math.max(1, next - now + 25);
      precisionTimer = setTimeout(function geospoofRollover() {
        precisionTimer = null;
        if (!geoOn || !precisionApi) return;
        applyPrecisionAt(NativeDate.now());
        schedulePrecisionRollover();
      }, delay);
    } catch (e) {}
  }

  /* ---------- safe-random：模块加载时捕获 crypto.getRandomValues（P1-GEO-07） ---------- */
  // 两个 Uint32 的 27+26 高位合成 53 位均匀实数 [0,1)；getRandomValues 缺失/抛错时用加载时
  // 捕获的原生 Math.random 兜底（不读被页面改写的 Math.random）。
  function randomUnit() {
    if (nativeCryptoGetRandomValues && NativeUint32Array) {
      try {
        var words = new NativeUint32Array(2);
        nativeCryptoGetRandomValues(words);
        var hi = words[0] >>> 5;   // 27 bits
        var lo = words[1] >>> 6;   // 26 bits
        return (hi * 67108864 + lo) / 9007199254740992; // 2^53
      } catch (e) {}
    }
    return nativeMathRandom();
  }

  /* ---------- locale 引擎支持探测（P1-GEO-04） ---------- */
  function canonicalizeLocaleTag(tag) {
    if (typeof tag !== 'string') return '';
    try {
      var arr = Reflect.apply(nativeGetCanonicalLocales, Intl, [tag]);
      return arr && arr[0] ? String(arr[0]) : '';
    } catch (e) { return ''; }
  }
  function engineSupportsLocale(tag) {
    var canon = canonicalizeLocaleTag(tag);
    if (!canon) return false;
    try {
      var ro = new NativeDateTimeFormat(tag).resolvedOptions();
      var resolved = canonicalizeLocaleTag(ro && ro.locale) || String((ro && ro.locale) || '');
      var a = canon.split('-')[0].toLowerCase();
      var b = resolved.split('-')[0].toLowerCase();
      return !!a && a === b;
    } catch (e) { return false; }
  }
  /* 以下派生变量由 applyConfig() 维护（初值占位，安装前由 applyConfig(cfg) 赋值）。 */
  var offMinutes = off * 60;            // 东经为正的分钟数（可为小数）
  var shiftMs = Math.round(off * HOUR); // 本地挂钟相对 UTC 的平移毫秒（固定偏移路径）
  var tzName = 'UTC';
  var engineTimezone = cfg.engineTimezone === true;
  var engineReportsZone = false;
  var injectTimezone = false;

  /* P2-GEO-01：引擎级时区回退（GEO 2.4.5）。载荷只带布尔标记；每个 frame 自己比对
     原生引擎时区与目标时区。一致 → Date/Intl/Temporal 保持原生；不一致或未稳定 → 注入覆盖。 */
  function sameTimezoneId(a, b) {
    var x = String(a || '').toLowerCase(), y = String(b || '').toLowerCase();
    if (x === y) return true;
    // Chrome 对零偏移可能报 "UTC"，与 "Etc/GMT" 等价。
    var utcA = x === 'utc' || x === 'etc/gmt' || x === 'etc/utc' || x === 'gmt';
    var utcB = y === 'utc' || y === 'etc/gmt' || y === 'etc/utc' || y === 'gmt';
    return utcA && utcB;
  }
  function engineReportsTargetZone(zone) {
    try {
      if (tzApi && typeof tzApi.engineReportsZone === 'function') {
        return !!tzApi.engineReportsZone(zone, nativeIntl, realTimeZoneId);
      }
    } catch (e) {}
    if (sameTimezoneId(realTimeZoneId, zone)) return true;
    try {
      var canon = new NativeDateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone || '';
      return sameTimezoneId(realTimeZoneId, canon);
    } catch (e2) { return false; }
  }
  /* 位置/时区覆盖是否生效（geoOn 且未被引擎级时区接管）。 */
  function geoOverrideActive() { return geoOn && injectTimezone; }

  /* ---------- 通用工具：函数形状 / 描述符 / 掩码（P1-GEO-07） ---------- */
  // 覆盖注册表：WeakMap（O(1)，被覆盖函数作为键，GC 可回收）。
  var masked = new WeakMap();
  var EXT_FRAME_RE = /(?:chrome-extension|moz-extension|safari-web-extension):\/\//;

  function nameFunction(fn, name, length) {
    try {
      if (typeof name === 'string' && fn.name !== name) {
        Object.defineProperty(fn, 'name', { value: name, configurable: true });
      }
    } catch (e) {}
    try {
      if (typeof length === 'number' && fn.length !== length) {
        Object.defineProperty(fn, 'length', { value: length, configurable: true });
      }
    } catch (e) {}
  }

  function stripExtensionFramesFromStack(stack) {
    if (typeof stack !== 'string' || !EXT_FRAME_RE.test(stack)) return stack;
    var lines = stack.split('\n');
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      if (EXT_FRAME_RE.test(lines[i])) continue;
      out.push(lines[i]);
    }
    return out.join('\n');
  }

  function sanitizeError(err) {
    if (!err || typeof err !== 'object') return err;
    try {
      var st = err.stack;
      if (typeof st === 'string' && EXT_FRAME_RE.test(st)) {
        Object.defineProperty(err, 'stack', {
          value: stripExtensionFramesFromStack(st), configurable: true, writable: true
        });
      }
    } catch (e) {}
    return err;
  }

  // stripConstruct：以方法简写承载实现 —— 无 own prototype、无 [[Construct]]，保 name/length；
  // 调用出错时剥掉扩展帧再 rethrow（堆栈清洗）。
  // iframe realm 求值窗口：stripConstruct 产出的方法/访问器改挂到该 realm 的 Function.prototype（F7）。
  var adoptTargetFunctionProto = null;

  function stripConstruct(impl, name, length) {
    var holder = {
      f() {
        try {
          return impl.apply(this, arguments);
        } catch (err) {
          sanitizeError(err);
          throw err;
        }
      }
    };
    var fn = holder.f;
    if (adoptTargetFunctionProto) {
      try { Object.setPrototypeOf(fn, adoptTargetFunctionProto); } catch (e) {}
    }
    nameFunction(fn, typeof name === 'string' ? name : '', length);
    return fn;
  }

  // 覆盖数据属性：复制目标原有描述符的 enumerable/writable/configurable，函数自动去构造器形状。
  // options.constructible=true 用于 Date/Intl/Worker/RTCPeerConnection 等构造器（保 [[Construct]]）。
  function def(obj, name, value, options) {
    try {
      var d = Object.getOwnPropertyDescriptor(obj, name);
      var asCtor = !!(options && options.constructible);
      if (typeof value === 'function') {
        var nativeLen = d && typeof d.value === 'function' ? d.value.length : undefined;
        var keepShape = !!(options && options.preserveShape);
        if (!asCtor && antiFp && !keepShape) value = stripConstruct(value, typeof name === 'string' ? name : '', nativeLen);
        else if (!masked.has(value)) nameFunction(value, name, nativeLen);
      }
      Object.defineProperty(obj, name, {
        value: value,
        configurable: d ? !!d.configurable : true,
        writable: d && 'writable' in d ? !!d.writable : true,
        enumerable: d ? !!d.enumerable : false
      });
      if (antiFp && typeof value === 'function' && !masked.has(value)) masked.set(value, String(name));
      return true;
    } catch (e) { return false; }
  }

  // 访问器 shape（installScrubbedAccessor）：getter/setter 为无 [[Construct]] 的方法形状，
  // 找到真正持有该属性的对象（多为原型）并保持原生描述符 flags；不可数据化。
  function installScrubbedAccessor(obj, name, getter, setter) {
    try {
      var owner = obj;
      var d = null;
      while (owner && owner !== Object.prototype) {
        d = Object.getOwnPropertyDescriptor(owner, name);
        if (d) break;
        owner = Object.getPrototypeOf(owner);
      }
      if (!owner || owner === Object.prototype) { owner = obj; d = Object.getOwnPropertyDescriptor(obj, name); }
      var label = String(name);
      var g = getter;
      if (g && antiFp) g = stripConstruct(g, 'get ' + label, 0);
      else if (g) nameFunction(g, 'get ' + label, 0);
      var s = setter;
      if (s && antiFp) s = stripConstruct(s, 'set ' + label, 1);
      else if (s) nameFunction(s, 'set ' + label, 1);
      var desc = {
        get: g,
        configurable: d ? !!d.configurable : true,
        enumerable: d ? !!d.enumerable : true
      };
      if (s) desc.set = s;
      else if (d && typeof d.set === 'function') desc.set = d.set;
      Object.defineProperty(owner, name, desc);
      if (antiFp) {
        if (g) masked.set(g, 'get ' + label);
        if (s) masked.set(s, 'set ' + label);
      }
      return true;
    } catch (e) { return false; }
  }
  function defGetter(obj, name, getter) { return installScrubbedAccessor(obj, name, getter); }

  /* ---------- 反指纹：Function.prototype.toString ---------- */
  if (antiFp) {
    try {
      var nativeToString = Function.prototype.toString;
      var fakeToString = stripConstruct(function toString() {
        var tag = masked.get(this);
        if (tag !== undefined) return 'function ' + tag + '() { [native code] }';
        return nativeToString.call(this);
      }, 'toString', 0);
      masked.set(fakeToString, 'toString');
      Object.defineProperty(Function.prototype, 'toString', {
        value: fakeToString, configurable: true, writable: true, enumerable: false
      });
    } catch (e) {}
  }

  // 未捕获错误上报清洗：抑制带扩展帧的 error 事件，重派清洗后的孪生事件。
  function installErrorReportSanitizerOn(win) {
    if (!win || typeof win.addEventListener !== 'function' || typeof win.dispatchEvent !== 'function') return;
    try {
      win.addEventListener('error', function (event) {
        try {
          var err = event && event.error;
          var stack = null;
          try { stack = err && err.stack; } catch (e) {}
          if (typeof stack !== 'string' || !EXT_FRAME_RE.test(stack)) return;
          if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
          var clean = new Error(String((err && err.message) || event.message || ''));
          try { clean.name = err.name || 'Error'; } catch (e) {}
          try { clean.stack = stripExtensionFramesFromStack(stack); } catch (e) {}
          var clone = null;
          try {
            var init = { message: String(event.message || clean.message), error: clean };
            clone = new win.ErrorEvent('error', init);
          } catch (e2) {
            try { clone = new ErrorEvent('error', { message: String(event.message || clean.message), error: clean }); } catch (e3) { return; }
          }
          win.dispatchEvent(clone);
        } catch (e) {}
      }, true);
    } catch (e) {}
  }
  if (antiFp) installErrorReportSanitizerOn(globalObj);

  /* ---------- 引擎识别 ---------- */
  function readUserAgent() {
    try { return String(navigator.userAgent || ''); } catch (e) { return ''; }
  }
  function detectEngine() {
    var ua = readUserAgent();
    if (/Firefox\//.test(ua)) return 'gecko';
    if (/Chrome\//.test(ua) || /Chromium\//.test(ua) || /Edg\//.test(ua)) return 'blink';
    if (/AppleWebKit\//.test(ua)) return 'webkit';
    return 'blink';
  }
  var engine = detectEngine();

  /* ---------- 构造器形状镜像（P1-GEO-03 与 Date 共用） ---------- */
  function mirrorConstructorShape(override, native, replace) {
    var nativeProto = native.prototype;
    try {
      var protoDesc = Object.getOwnPropertyDescriptor(native, 'prototype');
      Object.defineProperty(override, 'prototype', {
        value: nativeProto,
        writable: protoDesc ? !!protoDesc.writable : false,
        enumerable: protoDesc ? !!protoDesc.enumerable : false,
        configurable: protoDesc ? !!protoDesc.configurable : false
      });
    } catch (e) {}
    var keys;
    try { keys = Reflect.ownKeys(native); } catch (e) { keys = []; }
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key === 'length' || key === 'name' || key === 'prototype') continue;
      var desc = Object.getOwnPropertyDescriptor(native, key);
      if (!desc) continue;
      try {
        if (typeof key === 'string' && replace && Object.prototype.hasOwnProperty.call(replace, key)) {
          Object.defineProperty(override, key, {
            value: replace[key],
            writable: !!desc.writable,
            enumerable: !!desc.enumerable,
            configurable: !!desc.configurable
          });
        } else {
          Object.defineProperty(override, key, desc);
        }
      } catch (e) {}
    }
    try { Object.setPrototypeOf(override, Object.getPrototypeOf(native)); } catch (e) {}
    if (nativeProto) {
      try {
        var ctorDesc = Object.getOwnPropertyDescriptor(nativeProto, 'constructor');
        if (ctorDesc && 'value' in ctorDesc && ctorDesc.value === native) {
          Object.defineProperty(nativeProto, 'constructor', {
            value: override,
            writable: !!ctorDesc.writable,
            enumerable: !!ctorDesc.enumerable,
            configurable: !!ctorDesc.configurable
          });
        }
      } catch (e) {}
    }
  }

  /* ======================================================================
   * P1-GEO-01 Geolocation
   * ==================================================================== */
  var coordsSlots = new WeakMap();
  var positionSlots = new WeakMap();

  // 坐标 6 位小数填充：在 1e-8 精度上加 ±5e-8 抖动并保证末位非零（文本至少 6 位小数）。
  function padCoordinate(raw) {
    var scaled = Math.round(raw * 1e8);
    var jitter = Math.floor(randomUnit() * 11) - 5;
    var v = scaled + jitter;
    if (v % 10 === 0) v += 1;
    return v / 1e8;
  }

  function installGeolocation() {
    var navGeo = null;
    try { navGeo = navigator.geolocation; } catch (e) {}
    if (!navGeo) return;

    var GeoCtor = typeof Geolocation === 'function' ? Geolocation : null;
    var geoProto = GeoCtor && GeoCtor.prototype ? GeoCtor.prototype : Object.getPrototypeOf(navGeo);
    var CoordsCtor = typeof GeolocationCoordinates === 'function' ? GeolocationCoordinates : null;
    var PosCtor = typeof GeolocationPosition === 'function' ? GeolocationPosition : null;
    var coordsProto = CoordsCtor ? CoordsCtor.prototype : null;
    var posProto = PosCtor ? PosCtor.prototype : null;
    if (!geoProto) return;

    // 捕获原生方法（覆盖之前）。
    var nativeGetCurrentPosition = geoProto.getCurrentPosition;
    var nativeWatchPosition = geoProto.watchPosition;
    var nativeClearWatch = geoProto.clearWatch;
    if (typeof nativeGetCurrentPosition !== 'function' || typeof nativeWatchPosition !== 'function' ||
        typeof nativeClearWatch !== 'function') return;
    var origGetCurrentPosition = nativeGetCurrentPosition;
    var origWatchPosition = nativeWatchPosition;
    var origClearWatch = nativeClearWatch;

    var nativeCoordsToJSON = coordsProto && typeof coordsProto.toJSON === 'function' ? coordsProto.toJSON : null;
    var nativePositionToJSON = posProto && typeof posProto.toJSON === 'function' ? posProto.toJSON : null;

    // WebIDL this 品牌校验：只有真正的 Geolocation 平台对象（navigator.geolocation）。
    var geoInstances = new WeakSet();
    try { geoInstances.add(navGeo); } catch (e) {}
    function isGeolocation(self) {
      if (self === null || (typeof self !== 'object' && typeof self !== 'function')) return false;
      return geoInstances.has(self);
    }

    function geoNoop() {}
    // 非法 this / 参数：交给原生方法抛出真正的 TypeError；若原生宽容则自行抛出。
    function geoFail(self, nativeMethod, args, fallbackMessage) {
      var argv = [];
      for (var i = 0; i < args.length; i++) argv.push(typeof args[i] === 'function' ? geoNoop : args[i]);
      Reflect.apply(nativeMethod, self, argv);
      throw new TypeError(fallbackMessage || 'Illegal invocation');
    }

    function validErrorCallback(cb) { return cb === undefined || cb === null || typeof cb === 'function'; }
    function validOptions(opts) { return opts === undefined || opts === null || typeof opts === 'object' || typeof opts === 'function'; }

    // 精度：填充坐标缓存 padded 在脚本外层（applyConfig / 换点节拍时置空失效）。
    function getPaddedCoords() {
      if (padded === null) {
        padded = {
          latitude: padCoordinate(lat),
          longitude: padCoordinate(lng),
          accuracy: acc,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null
        };
      }
      return padded;
    }

    function buildPosition() {
      var v = getPaddedCoords();
      var coords = coordsProto ? Object.create(coordsProto) : {};
      coordsSlots.set(coords, {
        latitude: v.latitude,
        longitude: v.longitude,
        accuracy: v.accuracy,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null
      });
      var pos = posProto ? Object.create(posProto) : {};
      positionSlots.set(pos, { coords: coords, timestamp: NativeDate.now() });
      return pos;
    }

    /* ---- Coordinates / Position 原型访问器（WeakMap 槽，零自有属性） ---- */
    var COORD_KEYS = ['latitude', 'longitude', 'accuracy', 'altitude', 'altitudeAccuracy', 'heading', 'speed'];
    if (coordsProto) {
      COORD_KEYS.forEach(function (key) {
        var d = Object.getOwnPropertyDescriptor(coordsProto, key);
        var nativeGet = d && d.get;
        if (typeof nativeGet !== 'function') return;
        defGetter(coordsProto, key, function () {
          var slot = coordsSlots.get(this);
          if (slot !== undefined) return slot[key];
          return nativeGet.call(this);
        });
      });
    }
    if (posProto) {
      var dCoords = Object.getOwnPropertyDescriptor(posProto, 'coords');
      var nativeCoordsGet = dCoords && dCoords.get;
      if (typeof nativeCoordsGet === 'function') {
        defGetter(posProto, 'coords', function () {
          var slot = positionSlots.get(this);
          if (slot !== undefined) return slot.coords;
          return nativeCoordsGet.call(this);
        });
      }
      var dTs = Object.getOwnPropertyDescriptor(posProto, 'timestamp');
      var nativeTsGet = dTs && dTs.get;
      if (typeof nativeTsGet === 'function') {
        defGetter(posProto, 'timestamp', function () {
          var slot = positionSlots.get(this);
          if (slot !== undefined) return slot.timestamp;
          return nativeTsGet.call(this);
        });
      }
    }

    /* ---- toJSON：按引擎键序（Blink / Gecko / WebKit），preserve 模式可运行时采样 ---- */
    var COORDS_ORDER_BLINK = ['accuracy', 'latitude', 'longitude', 'altitude', 'altitudeAccuracy', 'heading', 'speed'];
    var COORDS_ORDER_GECKO_WEBKIT = ['latitude', 'longitude', 'altitude', 'accuracy', 'altitudeAccuracy', 'heading', 'speed'];
    var POSITION_ORDER_BLINK = ['timestamp', 'coords'];
    var POSITION_ORDER_GECKO_WEBKIT = ['coords', 'timestamp'];
    var sampledCoordsOrder = null;
    var sampledPositionOrder = null;

    function coordsOrder() {
      return sampledCoordsOrder || (engine === 'blink' ? COORDS_ORDER_BLINK : COORDS_ORDER_GECKO_WEBKIT);
    }
    function positionOrder() {
      return sampledPositionOrder || (engine === 'blink' ? POSITION_ORDER_BLINK : POSITION_ORDER_GECKO_WEBKIT);
    }

    var COORD_KEY_SET = {};
    for (var cki = 0; cki < COORDS_ORDER_BLINK.length; cki++) COORD_KEY_SET[COORDS_ORDER_BLINK[cki]] = true;
    function sameKeySet(keys, expected) {
      if (!keys || keys.length !== expected.length) return false;
      var seen = {};
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (!Object.prototype.hasOwnProperty.call(expected, k) || seen[k]) return false;
        seen[k] = true;
      }
      for (var j = 0; j < expected.length; j++) {
        if (!Object.prototype.hasOwnProperty.call(seen, expected[j])) return false;
      }
      return true;
    }
    function sampleNativeToJsonOrder(realPosition) {
      try {
        if (!realPosition || typeof realPosition !== 'object') return;
        // 只在尚未采样时读取一次（首次真实位置决定键序，之后不再抖动）。
        if (sampledCoordsOrder && sampledPositionOrder) return;
        var json = realPosition.toJSON();
        if (!json || typeof json !== 'object') return;
        var pk = Object.keys(json);
        if (!sampledPositionOrder && pk.length === 2 &&
            ((pk[0] === 'timestamp' && pk[1] === 'coords') || (pk[0] === 'coords' && pk[1] === 'timestamp'))) {
          sampledPositionOrder = pk;
        }
        var cj = json.coords;
        if (!sampledCoordsOrder && cj && typeof cj === 'object') {
          var ck = Object.keys(cj);
          if (ck.length === 7 && sameKeySet(ck, COORD_KEY_SET)) sampledCoordsOrder = ck;
        }
      } catch (e) {}
    }

    if (coordsProto && nativeCoordsToJSON) {
      def(coordsProto, 'toJSON', function toJSON() {
        var slot = coordsSlots.get(this);
        if (slot === undefined) return nativeCoordsToJSON.call(this);
        var order = coordsOrder();
        var out = {};
        for (var i = 0; i < order.length; i++) out[order[i]] = slot[order[i]];
        return out;
      });
    }
    if (posProto && nativePositionToJSON) {
      def(posProto, 'toJSON', function toJSON() {
        var slot = positionSlots.get(this);
        if (slot === undefined) return nativePositionToJSON.call(this);
        var order = positionOrder();
        var out = {};
        for (var i = 0; i < order.length; i++) {
          var k = order[i];
          out[k] = k === 'coords' ? coordsProto.toJSON.call(slot.coords) : slot[k];
        }
        return out;
      });
    }

    // Symbol.toStringTag：确保三个原型可被 Object.prototype.toString 正确识别。
    function ensureTag(proto, tag) {
      if (!proto) return;
      try {
        if (proto[Symbol.toStringTag] !== tag) {
          Object.defineProperty(proto, Symbol.toStringTag, { value: tag, configurable: true });
        }
      } catch (e) {}
    }
    ensureTag(geoProto, 'Geolocation');
    ensureTag(coordsProto, 'GeolocationCoordinates');
    ensureTag(posProto, 'GeolocationPosition');

    /* ---- 随机延迟与 watch 管理 ---- */
    function geoDelay() { return 10 + randomUnit() * 40; }            // 10–50ms
    function watchInterval() { return 1000 + randomUnit() * 1000; }   // 1–2s

    function deliver(callback, arg, delay) {
      // 回调作为独立任务入口执行：抛错时栈只含页面帧。
      setTimeout(function () { callback(arg); }, delay);
    }

    var watchers = new Map();
    var watchSeq = 1;

    function getCurrentPosition(successCallback, errorCallback, options) {
      var self = this;
      if (!isGeolocation(self)) {
        return geoFail(self, nativeGetCurrentPosition, arguments,
          "Failed to execute 'getCurrentPosition' on 'Geolocation': Illegal invocation.");
      }
      if (typeof successCallback !== 'function' || !validErrorCallback(errorCallback) || !validOptions(options)) {
        return geoFail(self, nativeGetCurrentPosition, arguments,
          "Failed to execute 'getCurrentPosition' on 'Geolocation': parameter 1 is not of type 'Function'.");
      }
      if (!geoOn) {
        // 热更新关闭位置伪装：回到原生实现（不再返回伪坐标）。
        return Reflect.apply(origGetCurrentPosition, self, arguments);
      }
      if (preservePrompt) {
        // 先走原生授权流程（真实提示），授权后用伪坐标替换结果；拒绝则原样转发错误。
        return Reflect.apply(origGetCurrentPosition, self, [function (realPosition) {
          try { sampleNativeToJsonOrder(realPosition); } catch (e) {}
          var pos = buildPosition();
          deliver(successCallback, pos, 0);
        }, errorCallback, options]);
      }
      deliver(successCallback, buildPosition(), geoDelay());
      return undefined;
    }

    function watchPosition(successCallback, errorCallback, options) {
      var self = this;
      if (!isGeolocation(self)) {
        return geoFail(self, nativeWatchPosition, arguments,
          "Failed to execute 'watchPosition' on 'Geolocation': Illegal invocation.");
      }
      if (typeof successCallback !== 'function' || !validErrorCallback(errorCallback) || !validOptions(options)) {
        return geoFail(self, nativeWatchPosition, arguments,
          "Failed to execute 'watchPosition' on 'Geolocation': parameter 1 is not of type 'Function'.");
      }
      if (!geoOn) return Reflect.apply(origWatchPosition, self, arguments);
      if (preservePrompt) {
        return Reflect.apply(origWatchPosition, self, [function (realPosition) {
          try { sampleNativeToJsonOrder(realPosition); } catch (e) {}
          var pos = buildPosition();
          deliver(successCallback, pos, 0);
        }, errorCallback, options]);
      }
      var id = watchSeq++;
      var entry = { timer: null };
      watchers.set(id, entry);
      var fire = function () {
        entry.timer = null;
        if (!watchers.has(id)) return;
        if (!geoOn) { watchers.delete(id); return; }
        var pos = buildPosition();
        try {
          successCallback(pos);
        } catch (e) {
          watchers.delete(id);
          throw e;
        }
        if (watchers.has(id)) {
          entry.timer = setTimeout(fire, watchInterval());
        }
      };
      entry.timer = setTimeout(fire, geoDelay());
      return id;
    }

    function toLong(value) {
      if (typeof value === 'bigint') throw new TypeError('Cannot convert a BigInt value to a number');
      var n = Number(value);
      if (!isFinite(n) || n === 0) return 0;
      n = Math.trunc(n);
      n = n % 4294967296;
      if (n < 0) n += 4294967296;
      if (n >= 2147483648) n -= 4294967296;
      return n;
    }

    function clearWatch(watchId) {
      var self = this;
      if (!isGeolocation(self)) {
        return geoFail(self, nativeClearWatch, arguments,
          "Failed to execute 'clearWatch' on 'Geolocation': Illegal invocation.");
      }
      var id;
      try {
        id = toLong(watchId);
      } catch (e) {
        return geoFail(self, nativeClearWatch, arguments,
          "Failed to execute 'clearWatch' on 'Geolocation': The provided value cannot be converted to a number.");
      }
      var entry = watchers.get(id);
      if (entry) {
        watchers.delete(id);
        if (entry.timer !== null) clearTimeout(entry.timer);
        return undefined;
      }
      // 未知 id（或 preserve 模式下的原生 watch id）：交给原生（对未知 id 为无害 no-op）。
      return Reflect.apply(origClearWatch, self, [id]);
    }

    // 补丁打在 Geolocation.prototype 上（不是实例）：实例上无自有属性。
    def(geoProto, 'getCurrentPosition', getCurrentPosition);
    def(geoProto, 'watchPosition', watchPosition);
    def(geoProto, 'clearWatch', clearWatch);
  }

  /* ======================================================================
   * P1-GEO-01 Permissions.query（geolocation → granted；preserve 模式回报真实态）
   * ==================================================================== */
  function installPermissions() {
    var perms = null;
    try { perms = navigator.permissions; } catch (e) {}
    if (!perms) return;
    var PermCtor = typeof Permissions === 'function' ? Permissions : null;
    var permProto = PermCtor && PermCtor.prototype ? PermCtor.prototype : Object.getPrototypeOf(perms);
    var origQuery = permProto && permProto.query;
    if (typeof origQuery !== 'function') return;
    var PS = typeof PermissionStatus === 'function' ? PermissionStatus : null;

    function createStatus(name, state) {
      if (!PS || !PS.prototype) return null;
      var status = Object.create(PS.prototype);
      var onchangeHandler = null;
      Object.defineProperty(status, 'state', { value: state, writable: false, enumerable: true, configurable: false });
      Object.defineProperty(status, 'name', { value: name, writable: false, enumerable: true, configurable: false });
      Object.defineProperty(status, 'onchange', {
        get: function () { return onchangeHandler; },
        set: function (v) { onchangeHandler = v; },
        enumerable: true,
        configurable: true
      });
      return status;
    }

    function permissionsQuery(descriptor) {
      var self = this;
      var brandOk = true;
      if (PermCtor) {
        try { brandOk = self instanceof PermCtor; } catch (e) { brandOk = false; }
      }
      if (!brandOk) {
        // query 是 Promise 返回的 WebIDL 操作：外来 this 交给原生以真实 rejection 结束。
        return Reflect.apply(origQuery, self, arguments);
      }
      var name;
      try {
        name = descriptor && typeof descriptor === 'object' ? descriptor.name : undefined;
      } catch (e) {
        return Reflect.apply(origQuery, self, arguments);
      }
      if (name === 'geolocation' && geoOn && !preservePrompt) {
        try {
          var status = createStatus('geolocation', 'granted');
          if (status) return Promise.resolve(status);
        } catch (e) {}
      }
      return Reflect.apply(origQuery, self, arguments);
    }

    def(permProto, 'query', permissionsQuery);
  }

  /* ======================================================================
   * P1-GEO-02 Date
   * ==================================================================== */
  var SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  // 东经为正的分钟数 → "GMT±HHMM"（整分钟向零截断，同原生 toString）。
  function formatGmtOffset(minutesEast) {
    var whole = Math.trunc(minutesEast);
    var sign = whole < 0 ? '-' : '+';
    var abs = Math.abs(whole);
    var h = Math.floor(abs / 60);
    var m = abs % 60;
    return 'GMT' + sign + pad2(h) + pad2(m);
  }

  // "GMT+5:30" / "GMT-9:59:36" / "GMT+08:05:43" → 东经为正的分钟数（可为小数）。
  function parseGmtOffsetString(value) {
    if (typeof value !== 'string') return null;
    var m = /^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?)?$/.exec(value);
    if (!m) return null;
    if (!m[1]) return 0;
    var sign = m[1] === '-' ? -1 : 1;
    return sign * (Number(m[2]) * 60 + Number(m[3] || 0) + Number(m[4] || 0) / 60);
  }

  function intlOffsetMinutes(epochMs, tzId) {
    // D2：longOffset 先给完整秒级 LMT（GMT+09:18:59），不支持时退回 shortOffset。
    var kinds = ['longOffset', 'shortOffset'];
    for (var k = 0; k < kinds.length; k++) {
      try {
        var fmt = new NativeDateTimeFormat('en-US', { timeZone: tzId, timeZoneName: kinds[k] });
        var parts = fmt.formatToParts(new NativeDate(epochMs));
        for (var i = 0; i < parts.length; i++) {
          if (parts[i].type === 'timeZoneName') {
            var v = parseGmtOffsetString(parts[i].value);
            if (v !== null) return v;
          }
        }
      } catch (e) {}
    }
    return null;
  }

  function longTimezoneName(epochMs, tzId) {
    try {
      var fmt = new NativeDateTimeFormat('en-US', { timeZone: tzId, timeZoneName: 'long' });
      var parts = fmt.formatToParts(new NativeDate(epochMs));
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === 'timeZoneName') return parts[i].value;
      }
    } catch (e) {}
    return tzId;
  }

  // 无显式时区指示的日期字符串（引擎按本地时区解释）。
  function isAmbiguousDateString(str) {
    var s = str.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; // ISO date-only → UTC
    var hasExplicitTz = /Z$/i.test(s) || /\b(?:UTC|GMT)\b/i.test(str) || /[+-]\d{2}(?::?\d{2})?$/.test(s);
    return !hasExplicitTz;
  }

  function installTimezone() {
    var DP = NativeDate.prototype;

    // 捕获原生 Date 表面（任何覆盖之前）。
    var origGetTime = DP.getTime;
    var origSetTime = DP.setTime;
    var origGetTZO = DP.getTimezoneOffset;
    var origGetFullYear = DP.getFullYear;
    var origGetMonth = DP.getMonth;
    var origGetDate = DP.getDate;
    var origGetHours = DP.getHours;
    var origGetMinutes = DP.getMinutes;
    var origGetSeconds = DP.getSeconds;
    var origGetMilliseconds = DP.getMilliseconds;
    var origGetYear = typeof DP.getYear === 'function' ? DP.getYear : null;
    var origSetFullYear = DP.setFullYear;
    var origSetMonth = DP.setMonth;
    var origSetDate = DP.setDate;
    var origSetHours = DP.setHours;
    var origSetMinutes = DP.setMinutes;
    var origSetSeconds = DP.setSeconds;
    var origSetMilliseconds = DP.setMilliseconds;
    var origGetUTCFullYear = DP.getUTCFullYear;
    var origGetUTCMonth = DP.getUTCMonth;
    var origGetUTCDate = DP.getUTCDate;
    var origGetUTCDay = DP.getUTCDay;
    var origGetUTCHours = DP.getUTCHours;
    var origGetUTCMinutes = DP.getUTCMinutes;
    var origGetUTCSeconds = DP.getUTCSeconds;
    var origGetUTCMilliseconds = DP.getUTCMilliseconds;
    var origSetUTCFullYear = DP.setUTCFullYear;
    var origSetUTCMonth = DP.setUTCMonth;
    var origSetUTCDate = DP.setUTCDate;
    var origSetUTCHours = DP.setUTCHours;
    var origSetUTCMinutes = DP.setUTCMinutes;
    var origSetUTCSeconds = DP.setUTCSeconds;
    var origSetUTCMilliseconds = DP.setUTCMilliseconds;
    var origToString = DP.toString;
    var origToDateString = DP.toDateString;
    var origToTimeString = DP.toTimeString;
    var nativeParse = NativeDate.parse;
    var nativeUTC = NativeDate.UTC;

    /* ---- sub-minute LMT 探针（1800-01-01 12:00 UTC，所有时区仍在 LMT） ---- */
    var OFFSET_PROBE_EPOCH_MS = -5364619200000;

    function probeNativeOffsetPrecision() {
      try {
        var d = new NativeDate(OFFSET_PROBE_EPOCH_MS);
        var gto = origGetTZO.call(d);
        var localAsUtc = nativeUTC.call(NativeDate,
          origGetFullYear.call(d), origGetMonth.call(d), origGetDate.call(d),
          origGetHours.call(d), origGetMinutes.call(d), origGetSeconds.call(d), origGetMilliseconds.call(d));
        if (!isFinite(gto) || !isFinite(localAsUtc)) return 'inconclusive';
        var westMs = OFFSET_PROBE_EPOCH_MS - localAsUtc;
        if (westMs % 60000 === 0) return 'inconclusive';
        if (Math.round(gto * 60000) === westMs) return 'fractional';
        if (gto === Math.trunc(westMs / 60000)) return 'truncated';
        return 'inconclusive';
      } catch (e) { return 'inconclusive'; }
    }

    function decideFractionalOffset() {
      var verdict = probeNativeOffsetPrecision();
      if (verdict === 'fractional') return true;
      if (verdict === 'truncated') return false;
      // 探针不确定（真实时区在探测时刻无秒级偏移）：按引擎已知行为回落。
      var ua = readUserAgent();
      if (/Firefox\//.test(ua)) return true;                                   // SpiderMonkey：保留小数
      if (/AppleWebKit\//.test(ua) && !/Chrome\//.test(ua) && !/Chromium\//.test(ua)) return false; // JSC：截断
      var m = /Chrome\/(\d+)\./.exec(ua);
      if (!m) return true;
      return parseInt(m[1], 10) >= 156;                                        // V8：Chrome 156+ 保留小数
    }

    nativeFractionalOffset = decideFractionalOffset();

    /* ---- getTimezoneOffset（D2：按 epoch 查目标时区偏移；LMT 亚分钟按引擎规则保留/截断） ---- */
    def(DP, 'getTimezoneOffset', function getTimezoneOffset() {
      var epoch = origGetTime.call(this); // 原生 brand check
      if (epoch !== epoch) return NaN;
      if (!geoOverrideActive()) return origGetTZO.call(this);
      var raw = -offsetAtEpoch(epoch); // getTimezoneOffset 的符号与东经相反
      var result = nativeFractionalOffset ? raw : Math.trunc(raw);
      return result === 0 ? 0 : result; // 归一化 -0 → +0
    });

    /* ---- 本地时间 getter（按 epoch 取偏移，读平移后的挂钟；时钟已由引擎接管时走原生） ---- */
    function localGet(utcFn, nativeFn) {
      return function () {
        var t = origGetTime.call(this);
        if (t !== t) return NaN;
        if (!geoOverrideActive()) return nativeFn.call(this);
        return utcFn.call(new NativeDate(t + shiftAtEpoch(t)));
      };
    }
    def(DP, 'getFullYear', localGet(origGetUTCFullYear, origGetFullYear));
    def(DP, 'getMonth', localGet(origGetUTCMonth, origGetMonth));
    def(DP, 'getDate', localGet(origGetUTCDate, origGetDate));
    def(DP, 'getDay', localGet(origGetUTCDay, DP.getDay));
    def(DP, 'getHours', localGet(origGetUTCHours, origGetHours));
    def(DP, 'getMinutes', localGet(origGetUTCMinutes, origGetMinutes));
    def(DP, 'getSeconds', localGet(origGetUTCSeconds, origGetSeconds));
    def(DP, 'getMilliseconds', localGet(origGetUTCMilliseconds, origGetMilliseconds));

    def(DP, 'getYear', function getYear() {
      var t = origGetTime.call(this);
      if (t !== t) return NaN;
      if (!geoOverrideActive()) return origGetYear ? origGetYear.call(this) : origGetUTCFullYear.call(this) - 1900;
      return origGetUTCFullYear.call(new NativeDate(t + shiftAtEpoch(t))) - 1900;
    });

    /* ---- 本地时间 setter：先按当前偏移还原挂钟分量，修改后由目标时区反解 epoch（含 DST） ---- */
    function localSet(utcFn, nativeSetter) {
      return function () {
        var t = origGetTime.call(this);
        if (t !== t) return NaN;
        if (!geoOverrideActive()) return nativeSetter.apply(this, arguments);
        var tmp = new NativeDate(t + shiftAtEpoch(t));
        utcFn.apply(tmp, arguments);
        var nt = tmp.getTime();
        if (nt !== nt) {
          origSetTime.call(this, NaN);
          return NaN;
        }
        var epoch = epochFromWallMs(nt);
        if (epoch !== epoch) {
          origSetTime.call(this, NaN);
          return NaN;
        }
        return origSetTime.call(this, epoch);
      };
    }
    def(DP, 'setFullYear', localSet(origSetUTCFullYear, origSetFullYear));
    def(DP, 'setMonth', localSet(origSetUTCMonth, origSetMonth));
    def(DP, 'setDate', localSet(origSetUTCDate, origSetDate));
    def(DP, 'setHours', localSet(origSetUTCHours, origSetHours));
    def(DP, 'setMinutes', localSet(origSetUTCMinutes, origSetMinutes));
    def(DP, 'setSeconds', localSet(origSetUTCSeconds, origSetSeconds));
    def(DP, 'setMilliseconds', localSet(origSetUTCMilliseconds, origSetMilliseconds));

    /* ---- 格式化方法：按 epoch 的偏移；GMT±HHMM 向零截断到分钟 ---- */
    function longNameFor(epoch, gmtOffset) {
      // 固定偏移且回落 UTC 时用偏移串本身作为伪时区名，保持自洽；IANA 给真实地区名。
      if (tzName === 'UTC') return gmtOffset;
      var name = longTimezoneName(epoch, tzName);
      return name || gmtOffset;
    }

    def(DP, 'toDateString', function toDateString() {
      var epoch = origGetTime.call(this);
      if (epoch !== epoch) return origToDateString.call(this);
      if (!geoOverrideActive()) return origToDateString.call(this);
      var local = new NativeDate(epoch + shiftAtEpoch(epoch));
      return SHORT_DAYS[local.getUTCDay()] + ' ' + SHORT_MONTHS[local.getUTCMonth()] + ' ' +
        pad2(local.getUTCDate()) + ' ' + local.getUTCFullYear();
    });

    def(DP, 'toTimeString', function toTimeString() {
      var epoch = origGetTime.call(this);
      if (epoch !== epoch) return origToTimeString.call(this);
      if (!geoOverrideActive()) return origToTimeString.call(this);
      var local = new NativeDate(epoch + shiftAtEpoch(epoch));
      var gmtOffset = formatGmtOffset(offsetAtEpoch(epoch));
      return pad2(local.getUTCHours()) + ':' + pad2(local.getUTCMinutes()) + ':' + pad2(local.getUTCSeconds()) +
        ' ' + gmtOffset + ' (' + longNameFor(epoch, gmtOffset) + ')';
    });

    def(DP, 'toString', function toString() {
      var epoch = origGetTime.call(this);
      if (epoch !== epoch) return origToString.call(this);
      if (!geoOverrideActive()) return origToString.call(this);
      var local = new NativeDate(epoch + shiftAtEpoch(epoch));
      var gmtOffset = formatGmtOffset(offsetAtEpoch(epoch));
      return SHORT_DAYS[local.getUTCDay()] + ' ' + SHORT_MONTHS[local.getUTCMonth()] + ' ' +
        pad2(local.getUTCDate()) + ' ' + local.getUTCFullYear() + ' ' +
        pad2(local.getUTCHours()) + ':' + pad2(local.getUTCMinutes()) + ':' + pad2(local.getUTCSeconds()) + ' ' +
        gmtOffset + ' (' + longNameFor(epoch, gmtOffset) + ')';
    });

    /* ---- Date.parse 偏移调整 + Date 构造器替换 ---- */
    function realEastAt(epochMs) {
      var v = intlOffsetMinutes(epochMs, realTimeZoneId);
      if (v !== null) return v;
      return -origGetTZO.call(new NativeDate(epochMs));
    }

    /* D2：真实时区解释出的 epoch → 伪时区同一挂钟；IANA 时区按候选时刻的真实偏移（含 DST）收敛。 */
    function computeEpochAdjustment(parsedEpoch) {
      var realEast = realEastAt(parsedEpoch);
      if (!isFinite(realEast)) realEast = -origGetTZO.call(new NativeDate(parsedEpoch));
      if (!(zoneIsIana && zoneId)) {
        return Math.round((realEast - offMinutes) * 60000);
      }
      // 与上游 timezone-helpers.computeEpochAdjustment 同构：realWest 为 getTimezoneOffset 约定；
      // 结果 = parsedEpoch + (realEast − spoofedEast) 分钟。
      var realWest = -realEast;
      var utcEpoch = parsedEpoch + realWest * 60000;
      var probe = utcEpoch - offMinutes * 60000;
      var spoofed = offsetAtEpoch(probe);
      if (spoofed !== offMinutes) spoofed = offsetAtEpoch(utcEpoch - spoofed * 60000);
      return Math.round((realEast - spoofed) * 60000);
    }

    var dateParseOverride = function parse(text) {
      var t = Reflect.apply(nativeParse, NativeDate, [text]);
      if (t !== t) return NaN;
      if (typeof text !== 'string') return t;
      if (!geoOverrideActive()) return t;
      if (!isAmbiguousDateString(text)) return t;
      try {
        return t + computeEpochAdjustment(t);
      } catch (e) {
        return t;
      }
    };
    if (antiFp) {
      dateParseOverride = stripConstruct(dateParseOverride, 'parse', 1);
      masked.set(dateParseOverride, 'parse');
    }

    var DateOverride = function (year, month, date, hours, minutes, seconds, ms) {
      var n = arguments.length;
      var newTarget = new.target;
      if (newTarget === undefined) {
        if (!geoOverrideActive()) return Reflect.apply(NativeDate, this, arguments);
        // Date(...) 作为函数：忽略参数，返回当前时间的伪时区字符串。
        return new NativeDate().toString();
      }
      if (!geoOverrideActive()) return Reflect.construct(NativeDate, Array.prototype.slice.call(arguments), newTarget);
      if (n === 0) return Reflect.construct(NativeDate, [], newTarget);
      if (n === 1) {
        var v = year;
        if (typeof v === 'string') return Reflect.construct(NativeDate, [dateParseOverride(v)], newTarget);
        return Reflect.construct(NativeDate, [v], newTarget);
      }
      // 多参形式：分量按伪时区本地挂钟解释（IANA 时区含 DST 消解）。
      var utcArgs = [];
      for (var i = 0; i < n; i++) utcArgs.push(arguments[i]);
      var epoch = epochFromConstructorArgs(utcArgs);
      return Reflect.construct(NativeDate, [epoch], newTarget);
    };
    nameFunction(DateOverride, 'Date', 7);
    mirrorConstructorShape(DateOverride, NativeDate, { parse: dateParseOverride });
    def(globalThis, 'Date', DateOverride, { constructible: true });
  }

  /* ---- toLocale*：locale 与 timeZone 两轴在同一 wrapper 内解析，避免互相矛盾 ---- */
  function isDefaultLocaleRequest(locales) {
    if (locales === undefined) return true;
    if (typeof locales === 'string' || locales === null) return false;
    if (typeof locales !== 'object') return false;
    try {
      if (Object.prototype.toString.call(locales) === '[object Intl.Locale]') return false;
      var length = Number(locales.length);
      return !(length > 0);
    } catch (e) { return false; }
  }

  function resolveEffectiveLocales(locales) {
    if (!localeOn || !locale) return locales;
    return isDefaultLocaleRequest(locales) ? locale : locales;
  }

  function hasExplicitTimezone(options) {
    if (options === undefined || options === null) return false;
    if (typeof options !== 'object' && typeof options !== 'function') return false;
    try { return options.timeZone !== undefined; } catch (e) { return false; }
  }

  function withTimezone(options, tz) {
    var copy = {};
    if (options && typeof options === 'object') {
      var keys = Object.keys(options);
      for (var i = 0; i < keys.length; i++) copy[keys[i]] = options[keys[i]];
    }
    copy.timeZone = tz;
    return copy;
  }

  function installDateLocaleFormatters() {
    var DP = NativeDate.prototype;
    var names = ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'];
    names.forEach(function (name) {
      var nativeFn = DP[name];
      if (typeof nativeFn !== 'function') return;
      def(DP, name, function (locales, options) {
        var effLocales = resolveEffectiveLocales(locales);
        var effOptions = options;
        if (injectTimezone && !hasExplicitTimezone(options)) effOptions = withTimezone(options, tzName);
        if (effLocales === locales && effOptions === options) {
          return Reflect.apply(nativeFn, this, arguments);
        }
        try {
          return Reflect.apply(nativeFn, this, [effLocales, effOptions]);
        } catch (e) {
          return Reflect.apply(nativeFn, this, arguments);
        }
      });
    });
  }

  /* ======================================================================
   * P1-GEO-03 Intl
   * ==================================================================== */
  var injectedLocaleTags = new WeakMap();

  function installIntl() {
    var INTL_NAMES = ['DateTimeFormat', 'NumberFormat', 'Collator', 'RelativeTimeFormat', 'ListFormat',
      'PluralRules', 'DisplayNames', 'Segmenter', 'DurationFormat'];

    function patchResolvedOptions(proto) {
      try {
        var d = Object.getOwnPropertyDescriptor(proto, 'resolvedOptions');
        if (!d || typeof d.value !== 'function') return;
        var nativeResolved = d.value;
        def(proto, 'resolvedOptions', function resolvedOptions() {
          var ro = Reflect.apply(nativeResolved, this, arguments);
          var tag = injectedLocaleTags.get(this);
          if (tag !== undefined && ro && typeof ro === 'object') {
            try { ro.locale = tag; } catch (e) {}
          }
          return ro;
        });
      } catch (e) {}
    }

    function patchConstructor(name) {
      var Native = Intl[name];
      if (typeof Native !== 'function') return;
      var nativeProto = Native.prototype;
      var forceTimezone = name === 'DateTimeFormat';

      var Override = function (locales, options) {
        // 保真 new.target：子类 / Reflect.construct 保留各自的 prototype；无 new 调用回落 Native。
        var newTarget = new.target || Native;
        var effLocales = resolveEffectiveLocales(locales);
        var effOptions = options;
        if (forceTimezone && injectTimezone && !hasExplicitTimezone(options)) {
          effOptions = withTimezone(options, tzName);
        }
        var instance;
        try {
          instance = Reflect.construct(Native, [effLocales, effOptions], newTarget);
        } catch (e) {
          if (effLocales === locales && effOptions === options) throw e;
          // 伪 tag / 伪时区不应破坏页面原本能完成的构造：用调用方原始参数重试。
          instance = Reflect.construct(Native, [locales, options], newTarget);
          return instance;
        }
        if (effLocales !== locales && instance && (typeof instance === 'object' || typeof instance === 'function')) {
          try { injectedLocaleTags.set(instance, effLocales); } catch (e) {}
        }
        return instance;
      };

      nameFunction(Override, name, Native.length);
      mirrorConstructorShape(Override, Native);
      def(Intl, name, Override, { constructible: true });
      patchResolvedOptions(nativeProto);
    }

    for (var i = 0; i < INTL_NAMES.length; i++) {
      try { patchConstructor(INTL_NAMES[i]); } catch (e) {}
    }
  }

  /* ======================================================================
   * P1-GEO-02 Temporal.Now（若存在）
   * ==================================================================== */
  function installTemporal() {
    if (typeof Temporal !== 'object' || Temporal === null || !Temporal.Now) return;
    var TNow = Temporal.Now;

    function bound(name) {
      try {
        return typeof TNow[name] === 'function' ? TNow[name].bind(TNow) : null;
      } catch (e) { return null; }
    }

    var origInstant = bound('instant');
    var origTimeZoneId = bound('timeZoneId');
    var origPlainDateTimeISO = bound('plainDateTimeISO');
    var origPlainDateISO = bound('plainDateISO');
    var origPlainTimeISO = bound('plainTimeISO');
    var origZonedDateTimeISO = bound('zonedDateTimeISO');

    // instant 是绝对时刻（无时区），仅登记掩码并透传（绝不传伪时区参数）。
    if (origInstant) {
      def(TNow, 'instant', function instant() { return origInstant(); });
    }
    if (origTimeZoneId) {
      def(TNow, 'timeZoneId', function timeZoneId() {
        return geoOverrideActive() ? tzName : origTimeZoneId();
      });
    }
    /* 带时区参数的入口：未传时用当前伪时区（真实 IANA id 优先）；显式传入透传；
       引擎级时区接管或位置关闭时保持原生。 */
    function installTzEntry(name, orig) {
      if (!orig) return;
      def(TNow, name, function (tzLike) {
        if (tzLike === undefined && geoOverrideActive()) return orig(tzName);
        return orig.apply(null, arguments);
      });
    }
    installTzEntry('plainDateTimeISO', origPlainDateTimeISO);
    installTzEntry('plainDateISO', origPlainDateISO);
    installTzEntry('plainTimeISO', origPlainTimeISO);
    installTzEntry('zonedDateTimeISO', origZonedDateTimeISO);
    // 非 ISO 入口（若引擎提供）：同样以伪时区为默认。
    ['plainDateTime', 'plainDate', 'plainTime', 'zonedDateTime'].forEach(function (name) {
      installTzEntry(name, bound(name));
    });

    // ZonedDateTime.prototype.offset / offsetNanoseconds：透传原生值，仅做函数掩码。
    try {
      var ZDT = Temporal.ZonedDateTime;
      var proto = ZDT && ZDT.prototype;
      if (proto) {
        ['offsetNanoseconds', 'offset'].forEach(function (key) {
          var d = Object.getOwnPropertyDescriptor(proto, key);
          if (!d || typeof d.get !== 'function') return;
          var nativeGet = d.get;
          defGetter(proto, key, function () { return nativeGet.call(this); });
        });
      }
    } catch (e) {}
  }

  /* ======================================================================
   * P1-GEO-04 语言：7 个新 toLocale* 方法
   * ==================================================================== */
  function installLocaleMethods() {
    // Number.prototype.toLocaleString(locales, options) / BigInt 同形
    var numberTargets = [Number.prototype, typeof BigInt === 'function' ? BigInt.prototype : null];
    numberTargets.forEach(function (proto) {
      if (!proto || typeof proto.toLocaleString !== 'function') return;
      var nativeFn = proto.toLocaleString;
      def(proto, 'toLocaleString', function toLocaleString(locales, options) {
        if (!localeOn || !locale || !isDefaultLocaleRequest(locales)) {
          return Reflect.apply(nativeFn, this, arguments);
        }
        return Reflect.apply(nativeFn, this, [locale, options]);
      });
    });
    // Array.prototype.toLocaleString：仅在请求为默认 locale 时注入，逐元素走各自 toLocaleString。
    if (Array.prototype && typeof Array.prototype.toLocaleString === 'function') {
      var nativeArray = Array.prototype.toLocaleString;
      def(Array.prototype, 'toLocaleString', function toLocaleString(locales, options) {
        if (!localeOn || !locale || !isDefaultLocaleRequest(locales)) {
          return Reflect.apply(nativeArray, this, arguments);
        }
        return Reflect.apply(nativeArray, this, [locale, options]);
      });
    }
    // String.prototype.localeCompare(that, locales, options) —— locales 是第 2 个参数
    if (typeof String.prototype.localeCompare === 'function') {
      var nativeCompare = String.prototype.localeCompare;
      def(String.prototype, 'localeCompare', function localeCompare(that, locales, options) {
        if (!localeOn || !locale || !isDefaultLocaleRequest(locales)) {
          return Reflect.apply(nativeCompare, this, arguments);
        }
        return Reflect.apply(nativeCompare, this, [that, locale, options]);
      });
    }
    ['toLocaleUpperCase', 'toLocaleLowerCase'].forEach(function (name) {
      var nativeFn = String.prototype[name];
      if (typeof nativeFn !== 'function') return;
      def(String.prototype, name, function (locales) {
        if (!localeOn || !locale || !isDefaultLocaleRequest(locales)) {
          return Reflect.apply(nativeFn, this, arguments);
        }
        return Reflect.apply(nativeFn, this, [locale]);
      });
    });
  }

  /* ======================================================================
   * P1-GEO-08 DOM：XSLTProcessor 结果改写 + Document.lastModified
   * ==================================================================== */
  var ISO_DATETIME_RE = /\b(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})\b/g;
  var NOW_THRESHOLD_MS = 10000;

  function formatIsoOffset(minutesEast) {
    var whole = Math.trunc(minutesEast);
    if (whole === 0) return 'Z';
    var sign = whole < 0 ? '-' : '+';
    var abs = Math.abs(whole);
    return sign + pad2(Math.floor(abs / 60)) + ':' + pad2(abs % 60);
  }

  // 把「距当前 ≤10s 的 ISO datetime」改写为伪时区同一瞬间的挂钟表示。
  function rewriteIsoDateTimeText(text) {
    if (typeof text !== 'string' || text.indexOf('T') < 0) return text;
    if (!geoOverrideActive()) return text;
    return text.replace(ISO_DATETIME_RE, function (match, y, mo, d, h, mi, s, frac, tz) {
      var epoch = Reflect.apply(nativeDateParse, NativeDate, [match]);
      if (!isFinite(epoch)) return match;
      if (Math.abs(epoch - NativeDate.now()) > NOW_THRESHOLD_MS) return match;
      var zoneOffset = offsetAtEpoch(epoch);
      var local = new NativeDate(epoch + Math.round(zoneOffset * 60000));
      var out = local.getUTCFullYear() + '-' + pad2(local.getUTCMonth() + 1) + '-' + pad2(local.getUTCDate()) +
        'T' + pad2(local.getUTCHours()) + ':' + pad2(local.getUTCMinutes()) + ':' + pad2(local.getUTCSeconds());
      if (frac) out += '.' + frac;
      return out + formatIsoOffset(zoneOffset);
    });
  }

  function rewriteTextNode(node) {
    try {
      var v = node && node.nodeValue;
      if (typeof v !== 'string' || v.indexOf('T') < 0) return;
      var nv = rewriteIsoDateTimeText(v);
      if (nv !== v) node.nodeValue = nv;
    } catch (e) {}
  }

  function walkResultTextNodes(root) {
    if (!root || typeof root !== 'object') return;
    // createTreeWalker(root, SHOW_TEXT=4) 路径（真实 DOM；覆盖 Document 与 DocumentFragment）
    if (typeof root.createTreeWalker === 'function') {
      try {
        var walker = root.createTreeWalker(root, 4, null);
        var n;
        while ((n = walker.nextNode())) rewriteTextNode(n);
        return;
      } catch (e) {}
    }
    var stack = [root];
    var guard = 0;
    while (stack.length && guard++ < 200000) {
      var node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (node.nodeType === 3) { rewriteTextNode(node); continue; }
      var kids = node.childNodes;
      if (kids && typeof kids.length === 'number') {
        for (var i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      } else if (node.firstChild) {
        stack.push(node.firstChild);
      }
    }
  }

  function installXsltOverridesOn(ProcessorCtor) {
    var proto = ProcessorCtor && ProcessorCtor.prototype;
    if (!proto) return;
    ['transformToFragment', 'transformToDocument'].forEach(function (name) {
      var d = Object.getOwnPropertyDescriptor(proto, name);
      if (!d || typeof d.value !== 'function') return;
      var nativeFn = d.value;
      def(proto, name, function (source, stylesheet) {
        var result = Reflect.apply(nativeFn, this, arguments);
        try { walkResultTextNodes(result); } catch (e) {}
        return result;
      });
    });
  }

  // "MM/DD/YYYY HH:MM:SS" → 用给定东经偏移（分钟）反解 epoch
  function parseNativeLastModified(str, eastMinutes) {
    if (typeof str !== 'string') return NaN;
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ ,]+(\d{1,2}):(\d{2}):(\d{2})$/.exec(str.trim());
    if (!m) return NaN;
    var wall = nativeDateUTC.call(NativeDate,
      Number(m[3]), Number(m[1]) - 1, Number(m[2]), Number(m[4]), Number(m[5]), Number(m[6]));
    if (!isFinite(wall)) return NaN;
    return wall - Math.round(eastMinutes * 60000);
  }

  // 最近一次探测到的 OS 时区偏移（东经分钟）；null 表示未探测/不可用。
  var emulatedOsOffset = null;

  function probeEmulatedOsOffset(nativeLastModifiedGet, engineEastMinutes) {
    try {
      var impl = document && document.implementation;
      if (!impl || typeof impl.createHTMLDocument !== 'function') return null;
      var blank = impl.createHTMLDocument('');
      var raw = nativeLastModifiedGet.call(blank);
      var now = NativeDate.now();
      var epoch = parseNativeLastModified(raw, 0); // 先按 UTC 读取挂钟
      if (!isFinite(epoch)) return null;
      var east = Math.round((epoch - now) / 60000);
      if (!isFinite(east)) return null;
      // 秒级截断导致 ±1 分钟内误差：舍入后与引擎真实偏移比较，仅当确属不同区时采用 OS 偏移。
      return east;
    } catch (e) { return null; }
  }

  function installLastModifiedOverride() {
    var DocCtor = typeof Document === 'function' ? Document : (document && document.constructor);
    var proto = DocCtor && DocCtor.prototype;
    if (!proto) return;
    var d = Object.getOwnPropertyDescriptor(proto, 'lastModified');
    if (!d || typeof d.get !== 'function') return;
    var nativeLastModifiedGet = d.get;
    var engineEast = -nativeGetTimezoneOffset.call(new NativeDate(NativeDate.now()));
    var osEast = probeEmulatedOsOffset(nativeLastModifiedGet, engineEast);
    if (osEast !== null && Math.abs(osEast - engineEast) > 1) emulatedOsOffset = osEast;
    var parseEast = emulatedOsOffset !== null ? emulatedOsOffset : engineEast;
    installScrubbedAccessor(proto, 'lastModified', function () {
      var raw = nativeLastModifiedGet.call(this); // 原生 brand check
      if (!geoOverrideActive()) return raw;
      var epoch = parseNativeLastModified(raw, parseEast);
      if (epoch !== epoch) return raw;
      var zoneOffset = offsetAtEpoch(epoch);
      var local = new NativeDate(epoch + Math.round(zoneOffset * 60000));
      return pad2(local.getUTCMonth() + 1) + '/' + pad2(local.getUTCDate()) + '/' + local.getUTCFullYear() +
        ' ' + pad2(local.getUTCHours()) + ':' + pad2(local.getUTCMinutes()) + ':' + pad2(local.getUTCSeconds());
    });
  }
  var nativeGetTimezoneOffset = NativeDate.prototype.getTimezoneOffset;
  var nativeDateUTC = NativeDate.UTC;

  /* ======================================================================
   * P1-GEO-06 Worker / SharedWorker：blob URL 缓存 + data URL 解码
   * ==================================================================== */
  var MAX_DATA_URL = 2000000;

  // Worker 内自包含载荷（序列化为源码注入）：解析配置 → 支持探测 → Date/Intl/Temporal/
  // toLocale* 家族 → navigator.language(s) → toString 掩码（SPOOF_LOCALE_CORE）。
  function spoofWorkerMain(zo) {
    'use strict';
    var g = typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this);
    var geoOn = zo.enabled === true;
    var localeOn = zo.localeEnabled === true && !!zo.locale;
    var antiFp = zo.antiFingerprint !== false;
    var locale = String(zo.locale || '');
    var tzOffset = Number(zo.tzOffset) || 0;
    if (!isFinite(tzOffset)) tzOffset = 0;
    var offMinutes = tzOffset * 60;
    var RealDate = g.Date;
    var NativeDTF = g.Intl && g.Intl.DateTimeFormat;
    var nativeFTS = g.Function.prototype.toString;
    var EXTM = /(?:chrome-extension|moz-extension|safari-web-extension):\/\//;
    /* SPOOF_LOCALE_CORE */
    function pad2(n) { return n < 10 ? '0' + n : '' + n; }
    var FRACTIONAL = { '210': 'Asia/Tehran', '270': 'Asia/Kabul', '330': 'Asia/Kolkata', '345': 'Asia/Kathmandu', '390': 'Asia/Yangon', '525': 'Australia/Eucla', '570': 'Australia/Darwin', '-570': 'Pacific/Marquesas' };
    function tzNameForMinutes(mins) {
      if (mins === 0) return 'UTC';
      if (mins % 60 === 0) {
        var h = Math.floor(Math.abs(mins) / 60);
        return 'Etc/GMT' + (mins > 0 ? '-' : '+') + h;
      }
      var alias = FRACTIONAL[String(mins)];
      return alias || 'UTC';
    }
    function workerZoneValid(id) {
      if (typeof id !== 'string' || !id || id.length > 64) return false;
      if (typeof NativeDTF !== 'function') return false;
      try { new NativeDTF('en-US', { timeZone: id }); return true; } catch (e) { return false; }
    }
    /* D2：载荷携带 IANA id（zo.timezone）时按 epoch 查偏移（含 DST）；否则退回旧固定偏移。 */
    var zoneIana = geoOn && workerZoneValid(zo.timezone);
    var zoneId = zoneIana ? zo.timezone : '';
    var tzName = geoOn ? (zoneIana ? zoneId : tzNameForMinutes(Math.round(tzOffset * 60))) : 'UTC';
    var fractionalAllowed = zo.fractionalOffset !== false;
    // P2-GEO-01：Worker 同样自行比对引擎时区与载荷时区（含别名/ICU 规范化）；一致则保持原生时间，仅做 locale 伪装。
    var workerEngineTimezone = zo.engineTimezone === true;
    var workerEngineReportsZone = false;
    var injectTimezone = geoOn;
    if (geoOn && workerEngineTimezone && typeof NativeDTF === 'function') {
      try {
        var engineTz = new NativeDTF().resolvedOptions().timeZone || '';
        var eq = function (a, b) {
          a = String(a || '').toLowerCase(); b = String(b || '').toLowerCase();
          if (a === b) return true;
          var ua = a === 'utc' || a === 'etc/gmt' || a === 'etc/utc' || a === 'gmt';
          var ub = b === 'utc' || b === 'etc/gmt' || b === 'etc/utc' || b === 'gmt';
          return ua && ub;
        };
        workerEngineReportsZone = eq(engineTz, tzName);
        if (!workerEngineReportsZone && zoneIana) {
          try { workerEngineReportsZone = eq(engineTz, new NativeDTF('en-US', { timeZone: zoneId }).resolvedOptions().timeZone || ''); } catch (e2) {}
        }
        injectTimezone = geoOn && !workerEngineReportsZone;
      } catch (e) { workerEngineReportsZone = false; injectTimezone = geoOn; }
    }
    // 引擎支持探测：不支持则整个 locale 视为 off
    if (localeOn) {
      try {
        if (typeof NativeDTF !== 'function') localeOn = false;
        else {
          var ro0 = new NativeDTF(locale).resolvedOptions();
          var want = locale.split('-')[0].toLowerCase();
          var got = String(ro0.locale || '').split('-')[0].toLowerCase();
          if (!want || want !== got) localeOn = false;
        }
      } catch (e) { localeOn = false; }
    }
    if (!geoOn && !localeOn) return;

    var masked = new WeakMap();
    function nameFn(fn, name, len) {
      try { if (typeof name === 'string' && fn.name !== name) Object.defineProperty(fn, 'name', { value: name, configurable: true }); } catch (e) {}
      try { if (typeof len === 'number' && fn.length !== len) Object.defineProperty(fn, 'length', { value: len, configurable: true }); } catch (e) {}
    }
    function strip(impl, name, len) {
      var holder = {
        f() {
          try { return impl.apply(this, arguments); }
          catch (err) {
            try {
              if (err && typeof err.stack === 'string' && EXTM.test(err.stack)) {
                err.stack = err.stack.split('\n').filter(function (l) { return !EXTM.test(l); }).join('\n');
              }
            } catch (e) {}
            throw err;
          }
        }
      };
      var fn = holder.f;
      nameFn(fn, name, len);
      return fn;
    }
    function def(obj, name, value, ctor) {
      try {
        var d = Object.getOwnPropertyDescriptor(obj, name);
        if (typeof value === 'function') {
          var len = d && typeof d.value === 'function' ? d.value.length : undefined;
          if (!ctor && antiFp) value = strip(value, name, len); else nameFn(value, name, len);
        }
        Object.defineProperty(obj, name, {
          value: value,
          configurable: d ? !!d.configurable : true,
          writable: d && 'writable' in d ? !!d.writable : true,
          enumerable: d ? !!d.enumerable : false
        });
        if (antiFp && typeof value === 'function') masked.set(value, String(name));
        return true;
      } catch (e) { return false; }
    }
    function getter(obj, name, getFn) {
      try {
        var owner = obj, d = null;
        while (owner && owner !== Object.prototype) { d = Object.getOwnPropertyDescriptor(owner, name); if (d) break; owner = Object.getPrototypeOf(owner); }
        if (!owner || owner === Object.prototype) { owner = obj; d = Object.getOwnPropertyDescriptor(obj, name); }
        var gfn = strip(getFn, 'get ' + name, 0);
        var desc = { get: gfn, configurable: d ? !!d.configurable : true, enumerable: d ? !!d.enumerable : true };
        if (d && typeof d.set === 'function') desc.set = d.set;
        Object.defineProperty(owner || obj, name, desc);
        if (antiFp) masked.set(gfn, 'get ' + name);
        return true;
      } catch (e) { return false; }
    }
    if (antiFp) {
      try {
        var fakeToString = strip(function toString() {
          var tag = masked.get(this);
          if (tag !== undefined) return 'function ' + tag + '() { [native code] }';
          return nativeFTS.call(this);
        }, 'toString', 0);
        masked.set(fakeToString, 'toString');
        Object.defineProperty(g.Function.prototype, 'toString', { value: fakeToString, configurable: true, writable: true, enumerable: false });
      } catch (e) {}
    }
    function hasExplicitTimezone(options) {
      if (options === undefined || options === null) return false;
      if (typeof options !== 'object' && typeof options !== 'function') return false;
      try { return options.timeZone !== undefined; } catch (e) { return false; }
    }
    function withTimezone(options, tz) {
      var copy = {};
      if (options && typeof options === 'object') {
        var keys = Object.keys(options);
        for (var i = 0; i < keys.length; i++) copy[keys[i]] = options[keys[i]];
      }
      copy.timeZone = tz;
      return copy;
    }
    function isDefaultLocaleRequest(locales) {
      if (locales === undefined) return true;
      if (typeof locales === 'string' || locales === null) return false;
      if (typeof locales !== 'object') return false;
      try { return !(Number(locales.length) > 0); } catch (e) { return false; }
    }
    // ---- Date 本地时间（引擎已稳定提供目标时区时跳过，避免双重偏移） ----
    if (injectTimezone) {
      var DP = RealDate.prototype;
      var O = {};
      ['getTime', 'getFullYear', 'getMonth', 'getDate', 'getDay', 'getHours', 'getMinutes', 'getSeconds', 'getMilliseconds',
        'getUTCFullYear', 'getUTCMonth', 'getUTCDate', 'getUTCDay', 'getUTCHours', 'getUTCMinutes', 'getUTCSeconds', 'getUTCMilliseconds',
        'getTimezoneOffset', 'setTime', 'setFullYear', 'setMonth', 'setDate', 'setHours', 'setMinutes', 'setSeconds', 'setMilliseconds',
        'setUTCFullYear', 'setUTCMonth', 'setUTCDate', 'setUTCHours', 'setUTCMinutes', 'setUTCSeconds', 'setUTCMilliseconds',
        'toString', 'toDateString', 'toTimeString'].forEach(function (n) { O[n] = DP[n]; });
      var OParse = RealDate.parse, OUTC = RealDate.UTC, ONOW = RealDate.now;
      var SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      var SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      var wCache = { zone: null, epoch: null, value: null, has: false };
      function parseGmt(text) {
        if (typeof text !== 'string') return null;
        var s = text.trim();
        if (s === 'GMT' || s === 'UTC') return 0;
        var m = /^GMT([+-])(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?$/.exec(s);
        if (!m) return null;
        return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0) + Number(m[4] || 0) / 60);
      }
      function offsetAt(epoch) {
        if (!zoneIana || !zoneId) return offMinutes;
        var e = Number(epoch);
        if (!isFinite(e)) return offMinutes;
        if (wCache.has && wCache.zone === zoneId && wCache.epoch === e) return wCache.value;
        var kinds = ['longOffset', 'shortOffset'];
        for (var k = 0; k < kinds.length; k++) {
          try {
            var f = new NativeDTF('en-US', { timeZone: zoneId, timeZoneName: kinds[k] });
            var parts = f.formatToParts(new RealDate(e));
            for (var i = 0; i < parts.length; i++) {
              if (parts[i].type === 'timeZoneName') {
                var v = parseGmt(parts[i].value);
                if (v !== null) { wCache.zone = zoneId; wCache.epoch = e; wCache.value = v; wCache.has = true; return v; }
              }
            }
          } catch (err) {}
        }
        return offMinutes;
      }
      function shiftAt(epoch) { return Math.round(offsetAt(epoch) * 60000); }
      function wallToEpoch(y, mo, d, h, mi, s, ms) {
        var probe = new RealDate(0);
        probe.setUTCFullYear(y, mo, d);
        probe.setUTCHours(h, mi, s, ms);
        return probe.getTime();
      }
      function epochFromWall(wallMs) {
        if (wallMs !== wallMs) return NaN;
        if (!zoneIana || !zoneId) return wallMs - shiftAt(wallMs);
        var w = new RealDate(wallMs);
        var y = w.getUTCFullYear(), mo = w.getUTCMonth(), d = w.getUTCDate(), h = w.getUTCHours(), mi = w.getUTCMinutes(), s = w.getUTCSeconds(), ms = w.getUTCMilliseconds();
        var wall = wallToEpoch(y, mo, d, h, mi, s, ms);
        var off1 = offsetAt(wall - Math.round(offMinutes * 60000));
        var cand = wall - Math.round(off1 * 60000);
        var off2 = offsetAt(cand);
        var cand2 = wall - Math.round(off2 * 60000);
        if (cand2 === cand) return cand;
        function wallAt(ep) {
          var ww = new RealDate(ep + Math.round(offsetAt(ep) * 60000));
          return wallToEpoch(ww.getUTCFullYear(), ww.getUTCMonth(), ww.getUTCDate(), ww.getUTCHours(), ww.getUTCMinutes(), ww.getUTCSeconds(), ww.getUTCMilliseconds());
        }
        var w1 = wallAt(cand), w2 = wallAt(cand2);
        if (w1 === wall && w2 === wall) return Math.min(cand, cand2);
        if (w1 === wall) return cand;
        if (w2 === wall) return cand2;
        return wall - Math.round(off1 * 60000);
      }
      function epochFromArgs(args) {
        var a = [];
        for (var i = 0; i < args.length; i++) a.push(args[i]);
        var wall = OUTC.apply(RealDate, a);
        if (wall !== wall) return NaN;
        return epochFromWall(wall);
      }
      function formatGmtOffset(minutesEast) {
        var whole = Math.trunc(minutesEast);
        var sign = whole < 0 ? '-' : '+';
        var abs = Math.abs(whole);
        return 'GMT' + sign + pad2(Math.floor(abs / 60)) + pad2(abs % 60);
      }
      function longNameFor(epoch, gmtOffset) {
        if (tzName === 'UTC') return gmtOffset;
        try {
          var f = new NativeDTF('en-US', { timeZone: tzName, timeZoneName: 'long' });
          var parts = f.formatToParts(new RealDate(epoch));
          for (var i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') return parts[i].value;
        } catch (e) {}
        return gmtOffset;
      }
      function realEastAt(epochMs) {
        var v = null;
        try {
          var f = new NativeDTF('en-US', { timeZone: new NativeDTF().resolvedOptions().timeZone, timeZoneName: 'longOffset' });
          var parts = f.formatToParts(new RealDate(epochMs));
          for (var i = 0; i < parts.length; i++) if (parts[i].type === 'timeZoneName') { v = parseGmt(parts[i].value); break; }
        } catch (e) {}
        if (v === null) return -O.getTimezoneOffset.call(new RealDate(epochMs));
        return v;
      }
      function isAmbiguousDateString(str) {
        var s = str.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
        var hasTz = /Z$/i.test(s) || /\b(?:UTC|GMT)\b/i.test(str) || /[+-]\d{2}(?::?\d{2})?$/.test(s);
        return !hasTz;
      }
      function computeAdjustment(parsedEpoch) {
        var realEast = realEastAt(parsedEpoch);
        if (!zoneIana || !zoneId) return Math.round((realEast - offMinutes) * 60000);
        var realWest = -realEast;
        var utcEpoch = parsedEpoch + realWest * 60000;
        var spoofed = offsetAt(utcEpoch - offMinutes * 60000);
        if (spoofed !== offMinutes) spoofed = offsetAt(utcEpoch - spoofed * 60000);
        return Math.round((realEast - spoofed) * 60000);
      }
      function parseWithShift(text) {
        var t = Reflect.apply(OParse, RealDate, [text]);
        if (t !== t || typeof text !== 'string' || !isAmbiguousDateString(text)) return t;
        try { return t + computeAdjustment(t); } catch (e) { return t; }
      }
      var getterMap = { getFullYear: 'getUTCFullYear', getMonth: 'getUTCMonth', getDate: 'getUTCDate', getDay: 'getUTCDay', getHours: 'getUTCHours', getMinutes: 'getUTCMinutes', getSeconds: 'getUTCSeconds', getMilliseconds: 'getUTCMilliseconds' };
      Object.keys(getterMap).forEach(function (name) {
        var utc = getterMap[name];
        def(DP, name, function () {
          var t = O.getTime.call(this);
          if (t !== t) return NaN;
          return new RealDate(t + shiftAt(t))[utc]();
        });
      });
      def(DP, 'getYear', function getYear() {
        var t = O.getTime.call(this);
        if (t !== t) return NaN;
        return new RealDate(t + shiftAt(t)).getUTCFullYear() - 1900;
      });
      def(DP, 'getTimezoneOffset', function getTimezoneOffset() {
        var t = O.getTime.call(this);
        if (t !== t) return NaN;
        var r = -offsetAt(t);
        if (!fractionalAllowed) r = Math.trunc(r);
        return r === 0 ? 0 : r;
      });
      var setterMap = { setFullYear: 'setUTCFullYear', setMonth: 'setUTCMonth', setDate: 'setUTCDate', setHours: 'setUTCHours', setMinutes: 'setUTCMinutes', setSeconds: 'setUTCSeconds', setMilliseconds: 'setUTCMilliseconds' };
      Object.keys(setterMap).forEach(function (name) {
        var utc = setterMap[name];
        def(DP, name, function () {
          var t = O.getTime.call(this);
          if (t !== t) return NaN;
          var tmp = new RealDate(t + shiftAt(t));
          tmp[utc].apply(tmp, arguments);
          var nt = tmp.getTime();
          if (nt !== nt) { O.setTime.call(this, NaN); return NaN; }
          var epoch = epochFromWall(nt);
          if (epoch !== epoch) { O.setTime.call(this, NaN); return NaN; }
          return O.setTime.call(this, epoch);
        });
      });
      def(DP, 'toDateString', function toDateString() {
        var epoch = O.getTime.call(this);
        if (epoch !== epoch) return O.toDateString.call(this);
        var local = new RealDate(epoch + shiftAt(epoch));
        return SHORT_DAYS[local.getUTCDay()] + ' ' + SHORT_MONTHS[local.getUTCMonth()] + ' ' + pad2(local.getUTCDate()) + ' ' + local.getUTCFullYear();
      });
      def(DP, 'toTimeString', function toTimeString() {
        var epoch = O.getTime.call(this);
        if (epoch !== epoch) return O.toTimeString.call(this);
        var local = new RealDate(epoch + shiftAt(epoch));
        var gmtOffset = formatGmtOffset(offsetAt(epoch));
        return pad2(local.getUTCHours()) + ':' + pad2(local.getUTCMinutes()) + ':' + pad2(local.getUTCSeconds()) + ' ' + gmtOffset + ' (' + longNameFor(epoch, gmtOffset) + ')';
      });
      def(DP, 'toString', function toString() {
        var epoch = O.getTime.call(this);
        if (epoch !== epoch) return O.toString.call(this);
        var local = new RealDate(epoch + shiftAt(epoch));
        var gmtOffset = formatGmtOffset(offsetAt(epoch));
        return SHORT_DAYS[local.getUTCDay()] + ' ' + SHORT_MONTHS[local.getUTCMonth()] + ' ' + pad2(local.getUTCDate()) + ' ' + local.getUTCFullYear() + ' ' +
          pad2(local.getUTCHours()) + ':' + pad2(local.getUTCMinutes()) + ':' + pad2(local.getUTCSeconds()) + ' ' + gmtOffset + ' (' + longNameFor(epoch, gmtOffset) + ')';
      });
      var parseOverride = function parse(text) {
        var t = Reflect.apply(OParse, RealDate, [text]);
        if (t !== t || typeof text !== 'string' || !isAmbiguousDateString(text)) return t;
        try { return t + computeAdjustment(t); } catch (e) { return t; }
      };
      if (antiFp) { parseOverride = strip(parseOverride, 'parse', 1); masked.set(parseOverride, 'parse'); }
      var DateOverride = function (year, month, date, hours, minutes, seconds, ms) {
        var n = arguments.length;
        var newTarget = new.target;
        if (newTarget === undefined) return new RealDate().toString();
        if (n === 0) return Reflect.construct(RealDate, [], newTarget);
        if (n === 1) {
          var v = year;
          if (typeof v === 'string') return Reflect.construct(RealDate, [parseWithShift(v)], newTarget);
          return Reflect.construct(RealDate, [v], newTarget);
        }
        var args = [];
        for (var i = 0; i < n; i++) args.push(arguments[i]);
        return Reflect.construct(RealDate, [epochFromArgs(args)], newTarget);
      };
      nameFn(DateOverride, 'Date', 7);
      // mirror Date 形状
      try {
        Object.defineProperty(DateOverride, 'prototype', { value: RealDate.prototype, writable: false, enumerable: false, configurable: false });
        Object.defineProperty(RealDate.prototype, 'constructor', { value: DateOverride, writable: true, enumerable: false, configurable: true });
        Object.setPrototypeOf(DateOverride, Object.getPrototypeOf(RealDate));
        Object.defineProperty(DateOverride, 'parse', { value: parseOverride, writable: true, enumerable: false, configurable: true });
        Object.defineProperty(DateOverride, 'UTC', { value: function UTC() { return OUTC.apply(RealDate, arguments); }, writable: true, enumerable: false, configurable: true });
        Object.defineProperty(DateOverride, 'now', { value: function now() { return ONOW.call(RealDate); }, writable: true, enumerable: false, configurable: true });
      } catch (e) {}
      def(g, 'Date', DateOverride, true);
    }
    // ---- Date 的 toLocale*（locale / timeZone 两轴） ----
    var DPE = RealDate.prototype;
    ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].forEach(function (name) {
      var nativeFn = DPE[name];
      if (typeof nativeFn !== 'function') return;
      def(DPE, name, function (locales, options) {
        var effLocales = (localeOn && locale && isDefaultLocaleRequest(locales)) ? locale : locales;
        var effOptions = options;
        if (injectTimezone && !hasExplicitTimezone(options)) effOptions = withTimezone(options, tzName);
        if (effLocales === locales && effOptions === options) return Reflect.apply(nativeFn, this, arguments);
        try { return Reflect.apply(nativeFn, this, [effLocales, effOptions]); } catch (e) { return Reflect.apply(nativeFn, this, arguments); }
      });
    });
    // ---- 其余 locale 方法 ----
    if (localeOn && locale) {
      [g.Number && g.Number.prototype, typeof g.BigInt === 'function' ? g.BigInt.prototype : null].forEach(function (proto) {
        if (!proto || typeof proto.toLocaleString !== 'function') return;
        var nativeFn = proto.toLocaleString;
        def(proto, 'toLocaleString', function toLocaleString(locales, options) {
          if (!isDefaultLocaleRequest(locales)) return Reflect.apply(nativeFn, this, arguments);
          return Reflect.apply(nativeFn, this, [locale, options]);
        });
      });
      if (g.Array && typeof g.Array.prototype.toLocaleString === 'function') {
        var nativeArr = g.Array.prototype.toLocaleString;
        def(g.Array.prototype, 'toLocaleString', function toLocaleString(locales, options) {
          if (!isDefaultLocaleRequest(locales)) return Reflect.apply(nativeArr, this, arguments);
          return Reflect.apply(nativeArr, this, [locale, options]);
        });
      }
      if (typeof g.String.prototype.localeCompare === 'function') {
        var nativeCmp = g.String.prototype.localeCompare;
        def(g.String.prototype, 'localeCompare', function localeCompare(that, locales, options) {
          if (!isDefaultLocaleRequest(locales)) return Reflect.apply(nativeCmp, this, arguments);
          return Reflect.apply(nativeCmp, this, [that, locale, options]);
        });
      }
      ['toLocaleUpperCase', 'toLocaleLowerCase'].forEach(function (name) {
        var nativeFn = g.String.prototype[name];
        if (typeof nativeFn !== 'function') return;
        def(g.String.prototype, name, function (locales) {
          if (!isDefaultLocaleRequest(locales)) return Reflect.apply(nativeFn, this, arguments);
          return Reflect.apply(nativeFn, this, [locale]);
        });
      });
    }
    // ---- Intl.DateTimeFormat ----
    if (typeof NativeDTF === 'function') {
      var injectedLocaleTags = new WeakMap(); // 仅默认 locale 请求构造出的实例才回填 resolvedOptions().locale
      var DateTimeFormatOverride = function DateTimeFormat(locales, options) {
        var newTarget = new.target || DateTimeFormatOverride;
        var defaultLocaleReq = !!(localeOn && locale && isDefaultLocaleRequest(locales));
        var effLocales = defaultLocaleReq ? locale : locales;
        var effOptions = options;
        if (injectTimezone && !hasExplicitTimezone(options)) effOptions = withTimezone(options, tzName);
        var inst = Reflect.construct(NativeDTF, [effLocales, effOptions], newTarget);
        if (defaultLocaleReq) {
          try { injectedLocaleTags.set(inst, locale); } catch (e) {}
        }
        return inst;
      };
      nameFn(DateTimeFormatOverride, 'DateTimeFormat', NativeDTF.length);
      try {
        Object.defineProperty(DateTimeFormatOverride, 'prototype', { value: NativeDTF.prototype, writable: false, enumerable: false, configurable: false });
        Object.defineProperty(NativeDTF.prototype, 'constructor', { value: DateTimeFormatOverride, writable: true, enumerable: false, configurable: true });
        Object.setPrototypeOf(DateTimeFormatOverride, Object.getPrototypeOf(NativeDTF));
        Object.defineProperty(DateTimeFormatOverride, 'supportedLocalesOf', { value: function supportedLocalesOf(locales, options) { return NativeDTF.supportedLocalesOf(locales, options); }, writable: true, enumerable: false, configurable: true });
      } catch (e) {}
      def(g.Intl, 'DateTimeFormat', DateTimeFormatOverride, true);
      // resolvedOptions().locale → 注入 locale
      try {
        var roNative = NativeDTF.prototype.resolvedOptions;
        def(NativeDTF.prototype, 'resolvedOptions', function resolvedOptions() {
          var ro = Reflect.apply(roNative, this, arguments);
          var tag = null;
          try { tag = injectedLocaleTags.get(this); } catch (e) {}
          if (tag && ro && typeof ro === 'object') { try { ro.locale = tag; } catch (e) {} }
          return ro;
        });
      } catch (e) {}
    }
    // ---- Temporal.Now（D2：真实 IANA id；instant 仅掩码透传不传时区；补齐全部入口） ----
    if (injectTimezone && g.Temporal && g.Temporal.Now && typeof g.Temporal.Now === 'object') {
      var TNow = g.Temporal.Now;
      var origNowTemporal = {};
      ['instant', 'timeZoneId', 'plainDateTime', 'plainDateTimeISO', 'plainDate', 'plainDateISO',
        'plainTime', 'plainTimeISO', 'zonedDateTime', 'zonedDateTimeISO'].forEach(function (name) {
        var nativeFn = TNow[name];
        if (typeof nativeFn !== 'function') return;
        origNowTemporal[name] = nativeFn;
        if (name === 'instant') {
          def(TNow, 'instant', function instant() { return nativeFn(); });
        } else if (name === 'timeZoneId') {
          def(TNow, 'timeZoneId', function timeZoneId() { return tzName; });
        } else {
          def(TNow, name, function (timeZoneLike) {
            return timeZoneLike === undefined ? Reflect.apply(nativeFn, TNow, [tzName]) : Reflect.apply(nativeFn, TNow, arguments);
          });
        }
      });
      try {
        var ZDTw = g.Temporal.ZonedDateTime;
        var zproto = ZDTw && ZDTw.prototype;
        if (zproto) {
          ['offsetNanoseconds', 'offset'].forEach(function (key) {
            var d = Object.getOwnPropertyDescriptor(zproto, key);
            if (!d || typeof d.get !== 'function') return;
            var nativeGet = d.get;
            getter(zproto, key, function () { return nativeGet.call(this); });
          });
        }
      } catch (e) {}
    }
    // ---- navigator.language(s) ----
    if (localeOn && locale) {
      var langs = [locale];
      var primary = locale.split('-')[0];
      if (primary && primary !== locale) langs.push(primary);
      var nav = g.navigator;
      if (nav) {
        var navOwner = Object.getPrototypeOf(nav);
        var owners = navOwner && navOwner !== Object.prototype ? [navOwner, nav] : [nav];
        for (var ni = 0; ni < owners.length; ni++) {
          if (getter(owners[ni], 'language', function () { return locale; })) {
            getter(owners[ni], 'languages', function () { return langs.slice(); });
            break;
          }
        }
      }
    }
  }

  // eTLD+1 近似（无 PSL 依赖）：常见二级后缀取三段，其余取两段；IP / localhost 为单主机。
  var SECOND_LEVEL_SUFFIXES = {
    'co.uk': 1, 'org.uk': 1, 'ac.uk': 1, 'gov.uk': 1, 'co.jp': 1, 'ne.jp': 1, 'or.jp': 1, 'ac.jp': 1,
    'com.cn': 1, 'net.cn': 1, 'org.cn': 1, 'gov.cn': 1, 'com.au': 1, 'net.au': 1, 'org.au': 1,
    'com.br': 1, 'com.tw': 1, 'com.hk': 1, 'com.sg': 1, 'co.kr': 1, 'co.in': 1, 'co.nz': 1, 'co.za': 1,
    'com.mx': 1, 'com.tr': 1, 'com.ru': 1, 'com.ar': 1, 'co.id': 1, 'co.th': 1, 'com.vn': 1, 'com.my': 1
  };
  function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch (e) { return ''; }
  }
  function etldPlus1(host) {
    if (!host) return '';
    if (/^[\d.]+$/.test(host) || host.indexOf(':') >= 0 || host === 'localhost') return host;
    var labels = host.split('.');
    if (labels.length <= 2) return host;
    var last2 = labels.slice(-2).join('.');
    if (SECOND_LEVEL_SUFFIXES[last2] && labels.length >= 3) return labels.slice(-3).join('.');
    return last2;
  }
  function isSameEtldPlus1(a, b) {
    var ha = hostOf(a), hb = hostOf(b);
    if (!ha || !hb) return false;
    if (ha === hb) return true;
    return etldPlus1(ha) === etldPlus1(hb);
  }

  /* D1：按当前 state 生成 Worker 载荷前缀（热更新时重建；已安装的 wrapper 读取最新 workerShimSource）。 */
  function buildWorkerShimSource() {
    var payload = JSON.stringify({
      enabled: geoOn, lat: lat, lng: lng, accuracy: acc, tzOffset: off, timezone: (zoneIsIana && zoneId) ? zoneId : '',
      localeEnabled: localeOn, locale: locale, antiFingerprint: antiFp, engineTimezone: engineTimezone,
      fractionalOffset: nativeFractionalOffset !== false
    });
    return '(function(zo){(' + nativeFunctionToString.call(spoofWorkerMain) + ')(zo);})(' + payload + ');\n';
  }
  var invalidateWorkerUrlCache = null;
  /* 刷新已安装 Worker 包装层的载荷（不重复包装 URL/Worker）；缓存失效，下一次构造重新合成。 */
  function refreshWorkerShim() {
    if (!workerScopeInstalled) return false;
    workerShimWanted = !!(cfg.workerEnabled !== false && (geoOn || localeOn));
    workerShimSource = workerShimWanted ? buildWorkerShimSource() : null;
    try { if (invalidateWorkerUrlCache) invalidateWorkerUrlCache(); } catch (e) {}
    return true;
  }

  function installWorkerScopeShim(win) {
    win = win || globalObj;
    workerShimSource = buildWorkerShimSource();
    workerShimWanted = true;
    if (workerScopeInstalled) return;
    var NativeBlob = typeof win.Blob === 'function' ? win.Blob : null;
    var NativeURL = typeof win.URL === 'function' ? win.URL : null;
    var NativeUint8Array = typeof win.Uint8Array === 'function' ? win.Uint8Array : null;
    var nativeAtob = typeof win.atob === 'function' ? win.atob : null;
    if (!NativeBlob || !NativeURL || typeof NativeURL.createObjectURL !== 'function') return;
    workerScopeInstalled = true;

    var pageHref = 'about:blank';
    try { pageHref = win.location.href; } catch (e) {}

    // 跟踪 page 通过 URL.createObjectURL 登记的 Blob，便于后续以 [shim, originalBlob] 拼接。
    var trackedBlobUrls = new Map();
    var composedBlobUrls = new Map();
    var nativeCreateObjectURL = NativeURL.createObjectURL;
    var nativeRevokeObjectURL = typeof NativeURL.revokeObjectURL === 'function' ? NativeURL.revokeObjectURL : null;
    def(NativeURL, 'createObjectURL', function createObjectURL(blob) {
      var url = Reflect.apply(nativeCreateObjectURL, NativeURL, arguments);
      try { trackedBlobUrls.set(String(url), blob); } catch (e) {}
      return url;
    });
    if (nativeRevokeObjectURL) {
      def(NativeURL, 'revokeObjectURL', function revokeObjectURL(url) {
        try {
          trackedBlobUrls.delete(String(url));
          var composed = composedBlobUrls.get(String(url));
          if (composed !== undefined) {
            composedBlobUrls.delete(String(url));
            // 同时失效 worker URL 缓存中指向该合成 URL 的条目（下一次构造重新合成）。
            workerUrlCache.forEach(function (cachedUrl, rawUrl) {
              if (String(cachedUrl) === String(url)) workerUrlCache.delete(rawUrl);
            });
            return Reflect.apply(nativeRevokeObjectURL, NativeURL, [url]);
          }
        } catch (e) {}
        return Reflect.apply(nativeRevokeObjectURL, NativeURL, arguments);
      });
    }

    // data: URL → 同步解码为 Blob（base64 / percent-encoded），前置 shim。
    function dataUrlToBlob(rawUrl) {
      if (rawUrl.length > MAX_DATA_URL) return null;
      var m = /^data:([^,]*),([\s\S]*)$/i.exec(rawUrl);
      if (!m) return null;
      var meta = m[1] || '';
      var data = m[2];
      var isBase64 = /;base64\s*$/i.test(meta);
      var mime = meta.replace(/;base64\s*$/i, '').split(';')[0] || 'text/javascript';
      if (!/javascript|ecmascript/i.test(mime)) return null;
      try {
        if (isBase64) {
          var decoder = nativeAtob;
          if (!decoder || !NativeUint8Array) return null;
          var bin = decoder.call(win, decodeURIComponent(data.replace(/\s+/g, '')));
          var bytes = new NativeUint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) & 255;
          return new NativeBlob([workerShimSource, bytes], { type: 'text/javascript' });
        }
        var text = decodeURIComponent(data);
        return new NativeBlob([workerShimSource, text], { type: 'text/javascript' });
      } catch (e) { return null; }
    }

    var workerUrlCache = new Map();
    invalidateWorkerUrlCache = function () { workerUrlCache.clear(); };
    // 返回可直接交给原生 Worker 的 URL；null 表示不包装（走原生）。
    function resolvePatchedWorkerUrl(rawUrl) {
      if (typeof rawUrl !== 'string') return null;
      if (workerUrlCache.has(rawUrl)) return workerUrlCache.get(rawUrl);
      var abs;
      try { abs = new NativeURL(rawUrl, pageHref).href; } catch (e) { return null; }
      if (/^data:/i.test(abs)) {
        var dataBlob = dataUrlToBlob(abs);
        if (!dataBlob) return null;
        var dataUrl = Reflect.apply(nativeCreateObjectURL, NativeURL, [dataBlob]);
        workerUrlCache.set(rawUrl, dataUrl);
        trackedBlobUrls.set(String(dataUrl), dataBlob);
        composedBlobUrls.set(String(dataUrl), dataBlob); // revoke 时识别为合成 URL 并失效缓存
        return dataUrl;
      }
      if (/^blob:/i.test(abs)) {
        // blob URL 缓存：仅对可追溯来源的 page blob 拼接 shim；否则原样放行。
        var tracked = trackedBlobUrls.get(abs) || trackedBlobUrls.get(rawUrl);
        if (!tracked) return null;
        var composed = new NativeBlob([workerShimSource, tracked], { type: 'text/javascript' });
        var composedUrl = Reflect.apply(nativeCreateObjectURL, NativeURL, [composed]);
        workerUrlCache.set(rawUrl, composedUrl);
        composedBlobUrls.set(String(composedUrl), composed);
        trackedBlobUrls.set(String(composedUrl), composed);
        return composedUrl;
      }
      if (/^https?:/i.test(abs)) {
        // 显式同站判定：跨站 worker 一律原生（不碰跨源脚本）；同站网络 URL 不再同步 XHR 拉源码，
        // 直接原生（Chromium 无 filterResponseData，网络 URL worker 不在本层改写范围）。
        if (!isSameEtldPlus1(pageHref, abs)) return null;
        return null;
      }
      return null;
    }

    function wrapWorkerCtor(name) {
      var Native = win[name];
      if (typeof Native !== 'function') return;
      var Wrapped = function (url, options) {
        var newTarget = new.target;
        if (newTarget === undefined) return Native(url, options); // 保留原生 TypeError
        if (!workerShimWanted || !workerShimSource) return Reflect.construct(Native, [url, options], newTarget);
        // module worker 依赖相对 import，blob 化会破坏解析 → 原样放行。
        if (options && typeof options === 'object' && options.type === 'module') {
          return Reflect.construct(Native, [url, options], newTarget);
        }
        try {
          var patchedUrl = resolvePatchedWorkerUrl(url);
          if (patchedUrl) return Reflect.construct(Native, [patchedUrl, options], newTarget);
        } catch (e) {}
        return Reflect.construct(Native, [url, options], newTarget);
      };
      try { mirrorConstructorShape(Wrapped, Native); } catch (e) {}
      def(win, name, Wrapped, { constructible: true });
    }
    wrapWorkerCtor('Worker');
    wrapWorkerCtor('SharedWorker');
    flushWorkerRelay(workerShimSource);
  }

  /* P3-GEO-04：设置到达前由 geospoof-worker-relay.js 接住的早 Worker，现在收到载荷前缀并嵌套启动页面代码。 */
  function flushWorkerRelay(payload) {
    try {
      var api = globalObj.__zoGeoSpoofRelay;
      if (!api || typeof api.flush !== 'function' || api.flushed === true) return;
      api.flush(typeof payload === 'string' ? payload : '');
    } catch (e) {}
  }

  /* ======================================================================
   * P1-GEO-05 WebRTC：iceServers 清空 + relay + getStats 地址剥离 + webkit 别名
   * ==================================================================== */
  /* 配置节点读取：DOM 是 content script 写入的唯一来源；解析失败回退内存 cfg。 */
  function parseConfigJson(text) {
    if (typeof text !== 'string' || !text) return null;
    try {
      var p = JSON.parse(text);
      return p && typeof p === 'object' ? p : {};
    } catch (e) { return null; }
  }
  function readConfigText() {
    try {
      var doc = (typeof document !== 'undefined' && document) ? document : null;
      var cur = doc && typeof doc.getElementById === 'function' ? doc.getElementById(CONFIG_ELEMENT_ID) : null;
      if (cur && typeof cur.textContent === 'string') return cur.textContent;
    } catch (e) {}
    return null;
  }
  function readLiveConfig() {
    var parsed = parseConfigJson(readConfigText());
    if (parsed !== null) return parsed;
    return cfg;
  }
  function syncConfigDom() {
    try {
      var doc = (typeof document !== 'undefined' && document) ? document : null;
      var cur = doc && typeof doc.getElementById === 'function' ? doc.getElementById(CONFIG_ELEMENT_ID) : null;
      if (cur && typeof cur === 'object') cur.textContent = JSON.stringify(cfg);
    } catch (e) {}
  }
  function webrtcEnabledNow() {
    try {
      var live = readConfigJsonOrNull();
      if (live !== null && typeof live.webrtcEnabled === 'boolean') return live.webrtcEnabled === true;
      return cfg.webrtcEnabled === true;
    } catch (e) { return false; }
  }
  function readConfigJsonOrNull() { return parseConfigJson(readConfigText()); }

  function buildBlockingConfig(configuration) {
    var conf = {};
    if (configuration && typeof configuration === 'object') {
      var keys = Object.keys(configuration);
      for (var i = 0; i < keys.length; i++) conf[keys[i]] = configuration[keys[i]];
    }
    conf.iceServers = [];
    conf.iceTransportPolicy = 'relay';
    return conf;
  }

  /* D3 geo 7.1：getStats 全类脱敏。
     - local-candidate 一律剥离地址字段（保留 port/candidateType/protocol）；
     - candidate-pair 自身若内嵌地址字段也剥离；
     - remote-inbound-rtp / remote-outbound-rtp 的 ip/address 清空；
     - remote-candidate：被任一 candidate-pair（localCandidateId/remoteCandidateId）引用的条目剥离地址
       （未被引用的独立 remote-candidate 保持原样，兼容既有行为断言）。 */
  var STRIP_STATS_FIELDS = ['address', 'ip', 'relatedAddress', 'relatedIp', 'remoteAddress', 'localAddress'];
  var STATS_ALWAYS_SCRUB_TYPES = { 'local-candidate': true, 'candidate-pair': true, 'remote-inbound-rtp': true, 'remote-outbound-rtp': true };
  function scrubCandidateStat(stat, referenced) {
    if (!stat || typeof stat !== 'object') return stat;
    var type = stat.type;
    var shouldScrub = STATS_ALWAYS_SCRUB_TYPES[type] === true;
    if (!shouldScrub && type === 'remote-candidate' && referenced === true) shouldScrub = true;
    if (!shouldScrub) return stat;
    var stillHas = false;
    for (var i = 0; i < STRIP_STATS_FIELDS.length; i++) {
      var k = STRIP_STATS_FIELDS[i];
      try { if (k in stat) delete stat[k]; } catch (e) {}
      if (k in stat) stillHas = true;
    }
    if (!stillHas) return stat;
    var copy = {};
    for (var key in stat) {
      if (Object.prototype.hasOwnProperty.call(stat, key) && STRIP_STATS_FIELDS.indexOf(key) < 0) copy[key] = stat[key];
    }
    return copy;
  }
  function scrubStatsReport(report) {
    if (!report || typeof report !== 'object') return report;
    var entries = [];
    try {
      if (typeof report.forEach === 'function') report.forEach(function (value, key) { entries.push([key, value]); });
      else {
        var keys = Object.keys(report);
        for (var i = 0; i < keys.length; i++) entries.push([keys[i], report[keys[i]]]);
      }
    } catch (e) { return report; }
    // 第一遍：收集被 candidate-pair 引用的候选 id。
    var referencedIds = {};
    for (var a = 0; a < entries.length; a++) {
      var st = entries[a][1];
      if (!st || typeof st !== 'object' || st.type !== 'candidate-pair') continue;
      try {
        if (typeof st.localCandidateId === 'string' && st.localCandidateId) referencedIds[st.localCandidateId] = true;
        if (typeof st.remoteCandidateId === 'string' && st.remoteCandidateId) referencedIds[st.remoteCandidateId] = true;
      } catch (e) {}
    }
    var fallback = null;
    for (var j = 0; j < entries.length; j++) {
      var key = entries[j][0], stat = entries[j][1];
      if (!stat || typeof stat !== 'object') continue;
      var statId = '';
      try { statId = typeof stat.id === 'string' ? stat.id : String(key); } catch (e) {}
      var cleaned = scrubCandidateStat(stat, referencedIds[statId] === true || referencedIds[key] === true);
      if (cleaned !== stat) {
        var replaced = false;
        try {
          if (typeof report.set === 'function') {
            report.set(key, cleaned);
            replaced = typeof report.get === 'function' ? report.get(key) === cleaned : true;
          }
        } catch (e) {}
        if (!replaced) {
          if (!fallback) {
            fallback = new Map();
            for (var q = 0; q < entries.length; q++) fallback.set(entries[q][0], entries[q][1]);
          }
          fallback.set(key, cleaned);
        }
      }
    }
    return fallback || report;
  }

  function installWebRTC() {
    var win = globalObj;
    var NativeRTC = null;
    try { NativeRTC = win.RTCPeerConnection || win.webkitRTCPeerConnection; } catch (e) {}
    if (typeof NativeRTC !== 'function') return;

    // getStats：实例方法挂在 NativeRTC.prototype 上，返回的 Promise 解析后再剥地址。
    try {
      var proto = NativeRTC.prototype;
      var d = proto && Object.getOwnPropertyDescriptor(proto, 'getStats');
      if (d && typeof d.value === 'function') {
        var nativeGetStats = d.value;
        // F4：getStats 原生为 async function —— 覆盖实现保持 AsyncFunction 形状（[object AsyncFunction]、
        // 继承 AsyncFunction.prototype、无 own prototype、不可 new），只改返回值内容。
        var wrappedGetStats = async function getStats() {
          if (!webrtcEnabledNow()) return Reflect.apply(nativeGetStats, this, arguments);
          var result = Reflect.apply(nativeGetStats, this, arguments);
          var report = result && typeof result.then === 'function' ? await result : result;
          return scrubStatsReport(report);
        };
        def(proto, 'getStats', wrappedGetStats, { preserveShape: true });
      }
    } catch (e) {}

    var WrappedRTC = function RTCPeerConnection(configuration, constraints) {
      var newTarget = new.target;
      if (newTarget === undefined) return NativeRTC(configuration, constraints); // 原生 TypeError
      if (!webrtcEnabledNow()) return Reflect.construct(NativeRTC, arguments, newTarget);
      var conf = buildBlockingConfig(configuration);
      return Reflect.construct(NativeRTC, [conf, constraints], newTarget);
    };
    try { mirrorConstructorShape(WrappedRTC, NativeRTC); } catch (e) {}
    def(win, 'RTCPeerConnection', WrappedRTC, { constructible: true });
    // webkit 别名指向同一个 wrapper（存在时才覆盖）
    try {
      if ('webkitRTCPeerConnection' in win) def(win, 'webkitRTCPeerConnection', WrappedRTC, { constructible: true });
    } catch (e) {}
  }

  /* ======================================================================
   * P3-GEO-03 F6/F7/F8：contentWindow / contentDocument 访问器 + iframe realm 引导
   * ==================================================================== */
  var selfSourceCache = null;
  function patchIframeWindow(win) {
    if (!win || win === globalObj) return;
    try {
      var doc = win.document;
      if (!doc) return;
      var docEl = doc.documentElement;
      if (!docEl) return;
      var flag = 'data-geospoof-geo-injected';
      if (typeof docEl.hasAttribute === 'function' && docEl.hasAttribute(flag)) return;
      var cfgEl = typeof doc.getElementById === 'function' ? doc.getElementById(CONFIG_ELEMENT_ID) : null;
      if (!cfgEl) {
        cfgEl = doc.createElement('script');
        cfgEl.id = CONFIG_ELEMENT_ID;
        cfgEl.type = 'application/json';
        if (typeof docEl.appendChild === 'function') docEl.appendChild(cfgEl);
      }
      cfgEl.textContent = JSON.stringify(readLiveConfig());
      if (typeof docEl.setAttribute === 'function') docEl.setAttribute(flag, '1');
      if (typeof win.eval !== 'function') return;
      if (!selfSourceCache) {
        try { selfSourceCache = nativeFunctionToString.call(geospoofBootstrap); } catch (e) { selfSourceCache = null; }
      }
      if (!selfSourceCache) return;
      // 在 iframe 自己的 realm 求值：所有覆盖函数继承 iframe 的 Function.prototype（F7），
      // iframe 自己的 Worker/SharedWorker 也被同一段脚本包装（F8）。
      win.eval('(' + selfSourceCache + ')()');
    } catch (e) { /* 跨源（SecurityError）/ CSP 禁止 eval：交给 iframe 自己的 content script */ }
  }

  function installFrameAccessors() {
    try {
      var IF = globalObj.HTMLIFrameElement;
      var proto = IF && IF.prototype;
      if (!proto) return;
      ['contentWindow', 'contentDocument'].forEach(function (name) {
        var owner = proto, d = null;
        while (owner && owner !== Object.prototype) {
          d = Object.getOwnPropertyDescriptor(owner, name);
          if (d) break;
          owner = Object.getPrototypeOf(owner);
        }
        if (!d || typeof d.get !== 'function') return;
        var origGet = d.get;
        installScrubbedAccessor(proto, name, function () {
          var value = Reflect.apply(origGet, this, []);
          try {
            if (name === 'contentWindow') {
              if (value) patchIframeWindow(value);
            } else if (value && value.defaultView) {
              patchIframeWindow(value.defaultView);
            }
          } catch (e) {}
          return value;
        });
      });
      // 已存在的同源 iframe：主动触碰一次访问器完成引导（跨源异常静默跳过）。
      try {
        var frames = document.getElementsByTagName ? document.getElementsByTagName('iframe') : null;
        if (frames && frames.length) {
          for (var i = 0; i < frames.length; i++) {
            try { var w = frames[i].contentWindow; if (w) { if (w.document) { /* 触发 contentDocument 引导 */ } } } catch (e) {}
          }
        }
      } catch (e) {}
    } catch (e) {}
  }

  /* ======================================================================
   * P3-GEO-05 DOM 插入包装（GEO 1.9.2）：9 个入口 + MutationObserver 兜底
   * ==================================================================== */
  var geoDomObserver = null;
  function installDomInsertionWrapping() {
    var win = globalObj;
    if (!geoOn || !win) return;
    /* D3 geo 8.5：插入后同步扫描子树中的 iframe 并 patch（不再等页面首次访问 contentWindow）；
       随后仍做 XSLT ISO 文本改写。 */
    function patchIframeElement(el) {
      if (!el || typeof el !== 'object') return;
      try {
        var w = el.contentWindow;
        if (w) patchIframeWindow(w);
      } catch (e) {}
    }
    function scanIframes(root) {
      if (!root || typeof root !== 'object') return;
      var rootTag = '';
      try { rootTag = root.tagName ? String(root.tagName).toUpperCase() : ''; } catch (e) {}
      if (rootTag === 'IFRAME') patchIframeElement(root);
      var list = null;
      try { if (typeof root.querySelectorAll === 'function') list = root.querySelectorAll('iframe'); } catch (e) {}
      if (list && typeof list.length === 'number') {
        for (var i = 0; i < list.length; i++) patchIframeElement(list[i]);
        return;
      }
      // 精简 DOM（无 querySelectorAll）：深度优先找到所有 iframe 元素。
      var stack = [root];
      var guard = 0;
      while (stack.length && guard++ < 200000) {
        var node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        var tag = '';
        try { tag = node.tagName ? String(node.tagName).toUpperCase() : ''; } catch (e) {}
        if (node !== root && tag === 'IFRAME') { patchIframeElement(node); continue; }
        var kids = node.childNodes;
        if (kids && typeof kids.length === 'number') {
          for (var k = kids.length - 1; k >= 0; k--) stack.push(kids[k]);
        }
      }
    }
    function scan(root) {
      try { scanIframes(root); } catch (e) {}
      try { walkResultTextNodes(root); } catch (e) {}
    }
    function callAfter(obj, name, after) {
      try {
        var d = Object.getOwnPropertyDescriptor(obj, name);
        if (!d || typeof d.value !== 'function') return;
        var orig = d.value;
        def(obj, name, function () {
          var r = Reflect.apply(orig, this, arguments);
          try { after.call(this, r, arguments); } catch (e) {}
          return r;
        });
      } catch (e) {}
    }
    var NodeCtor = win.Node;
    var np = NodeCtor && NodeCtor.prototype;
    if (np) {
      callAfter(np, 'appendChild', function (result) { scan(result || this); });
      callAfter(np, 'insertBefore', function (result) { scan(result || arguments[0]); });
      callAfter(np, 'replaceChild', function (result, args) { scan(args && args[0]); });
    }
    var ElementCtor = win.Element;
    var ep = ElementCtor && ElementCtor.prototype;
    if (ep) {
      callAfter(ep, 'append', function () { scan(this); });
      callAfter(ep, 'prepend', function () { scan(this); });
      callAfter(ep, 'replaceWith', function () { scan(this.parentNode || this); });
      callAfter(ep, 'insertAdjacentElement', function (result, args) {
        var pos = String(args && args[0] || '').toLowerCase();
        scan(result || ((pos === 'beforebegin' || pos === 'afterend') ? this.parentNode : this));
      });
      callAfter(ep, 'insertAdjacentHTML', function (result, args) {
        var pos = String(args && args[0] || '').toLowerCase();
        scan((pos === 'beforebegin' || pos === 'afterend') ? this.parentNode : this);
      });
      // innerHTML setter：保留原生 getter 与描述符 flags，仅包 setter（名称/掩码 "set innerHTML"）。
      try {
        var d = Object.getOwnPropertyDescriptor(ep, 'innerHTML');
        if (d && typeof d.set === 'function') {
          var origSet = d.set;
          var wrappedSet = function (value) {
            Reflect.apply(origSet, this, [value]);
            scan(this);
          };
          if (antiFp) wrappedSet = stripConstruct(wrappedSet, 'set innerHTML', 1);
          Object.defineProperty(ep, 'innerHTML', {
            get: d.get,
            set: wrappedSet,
            enumerable: !!d.enumerable,
            configurable: !!d.configurable
          });
          if (antiFp) masked.set(wrappedSet, 'set innerHTML');
        }
      } catch (e) {}
    }
    // MutationObserver 兜底：漏网的插入/文本变更（含 characterData）在下一微任务被扫描。
    try {
      var MO = win.MutationObserver || win.WebKitMutationObserver;
      if (typeof MO === 'function' && document && document.documentElement) {
        var observer = new MO(function (records) {
          try {
            for (var i = 0; i < records.length; i++) {
              var rec = records[i];
              if (rec.type === 'characterData') { rewriteTextNode(rec.target); continue; }
              var added = rec.addedNodes;
              if (!added) continue;
              for (var j = 0; j < added.length; j++) scan(added[j]);
            }
          } catch (e) {}
        });
        observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
        geoDomObserver = observer;
      }
    } catch (e) {}
  }

  /* ======================================================================
   * D1：热更新 —— applyConfig 整体应用新配置（boot 一次；geospoof:config 事件再次调用）
   * ==================================================================== */
  var geoInstallAttempted = false;
  var localeInstallAttempted = false;
  var localeMethodAttempted = false;

  function installGeoLayerOnce() {
    if (geoInstallAttempted) return;
    geoInstallAttempted = true;
    try { installGeolocation(); } catch (e) {}
    try { installPermissions(); } catch (e) {}
    // 引擎级时区接管与否在覆盖内部按 geoOverrideActive() 动态判断（支持热更新切换）。
    try { installTimezone(); } catch (e) {}
    try { installTemporal(); } catch (e) {}
    try { installLastModifiedOverride(); } catch (e) {}
    try {
      var XsltCtor = typeof XSLTProcessor === 'function' ? XSLTProcessor : null;
      if (XsltCtor) installXsltOverridesOn(XsltCtor);
    } catch (e) {}
    try { installDomInsertionWrapping(); } catch (e) {}
  }
  function installLocaleLayerOnce() {
    if (localeInstallAttempted) return;
    localeInstallAttempted = true;
    try { installDateLocaleFormatters(); } catch (e) {}
    try { installIntl(); } catch (e) {}
  }
  function installLocaleMethodLayerOnce() {
    if (localeMethodAttempted) return;
    localeMethodAttempted = true;
    try { installLocaleMethods(); } catch (e) {}
    try {
      if (typeof navigator !== 'undefined' && navigator) {
        installScrubbedAccessor(navigator, 'language', function () { return locale; });
        installScrubbedAccessor(navigator, 'languages', function () {
          var out = [locale];
          var primary = locale.split('-')[0];
          if (primary && primary !== locale) out.push(primary);
          return out;
        });
      }
    } catch (e) {}
  }

  /* 可选：cfg.precisionCadence 为 hour/day 时页内节拍在 applyConfig 中建立；session 由广播驱动。 */
  function applyConfig(nextCfg, opts) {
    var c = (nextCfg && typeof nextCfg === 'object') ? nextCfg : {};
    cfg = c;
    geoOn = c.enabled === true;
    localeOn = c.localeEnabled === true;
    webrtcOn = c.webrtcEnabled === true;
    antiFp = c.antiFingerprint !== false;
    preservePrompt = c.preserveGeolocationPrompt === true;
    locale = typeof c.locale === 'string' ? c.locale : '';
    if (localeOn && (!locale || !engineSupportsLocale(locale))) localeOn = false;
    engineTimezone = c.engineTimezone === true;
    var zs = deriveZoneState(c);
    zoneId = zs.zone; zoneIsIana = zs.iana; offMinutes = zs.offMinutes; tzName = zs.tzName;
    off = offMinutes / 60;
    shiftMs = Math.round(off * HOUR);
    tzOffsetCache.has = false;
    padded = null;
    lat = toNum(c.lat, 0);
    lng = toNum(c.lng, 0);
    acc = toNum(c.accuracy, 45);
    engineReportsZone = !!(geoOn && engineTimezone && engineReportsTargetZone(tzName));
    injectTimezone = geoOn && !engineReportsZone;
    // 精度/随机化从配置中心重算；小时/每日档重挂页内节拍到下一桶边界。
    applyPrecisionAt(NativeDate.now());
    schedulePrecisionRollover();
    if (!opts || opts.syncDom !== false) syncConfigDom();
    // 安装/刷新各覆盖层（幂等；首次热激活也可安装）。
    if (geoOn) installGeoLayerOnce();
    if (geoOn || localeOn) installLocaleLayerOnce();
    if (localeOn && locale) installLocaleMethodLayerOnce();
    // Worker 包装层：需要时安装或刷新载荷；已安装但关闭时置空载荷（wrapper 透传原生）。
    var wantWorker = cfg.workerEnabled !== false && (geoOn || localeOn);
    if (wantWorker) {
      if (!workerScopeInstalled) { try { installWorkerScopeShim(); } catch (e) {} }
      else refreshWorkerShim();
    } else if (workerScopeInstalled) {
      refreshWorkerShim();
    } else {
      // 不伪装 worker：也要放行设置到达前被中继接住的早 Worker（以未打补丁的页面代码启动）。
      try { flushWorkerRelay(''); } catch (e) {}
    }
    return cfg;
  }

  /* 内容脚本写入新 #geo-config 文本后 dispatch CustomEvent('geospoof:config')（detail.cfg 可选）。 */
  function handleConfigEvent(ev) {
    var next = null;
    try {
      if (ev && ev.detail && ev.detail.cfg && typeof ev.detail.cfg === 'object') next = ev.detail.cfg;
    } catch (e) {}
    if (!next) {
      var parsed = parseConfigJson(readConfigText());
      if (parsed !== null) next = parsed;
    }
    if (!next) next = readLiveConfig();
    try { applyConfig(next, { hot: true, syncDom: false }); } catch (e) {}
  }
  if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
    try { document.addEventListener('geospoof:config', handleConfigEvent, false); } catch (e) {}
    try { document.addEventListener('geospoof:apply', handleConfigEvent, false); } catch (e) {}
  }
  try {
    Object.defineProperty(globalObj, '__zoGeoSpoof', {
      value: {
        applyConfig: function (next) { return applyConfig(next, { hot: true }); },
        getConfig: function () { return cfg; }
      },
      writable: false, enumerable: false, configurable: true
    });
  } catch (e) {}

  /* ======================================================================
   * 安装顺序（masking/toString 已在顶部安装）
   * ==================================================================== */
  try { applyConfig(cfg, { initial: true, syncDom: false }); } catch (e) {}

  /* ---------- WebRTC（P1-GEO-05 / D3）：始终安装 wrapper，开关按连接懒读（WebRTC-only 也可激活） ---------- */
  try { installWebRTC(); } catch (e) {}

  /* ---------- P3-GEO-03：iframe realm 引导（F6 访问器名 / F7 继承 / F8 iframe Worker） ---------- */
  try { installFrameAccessors(); } catch (e) {}
})();
