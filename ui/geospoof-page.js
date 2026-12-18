(function () {
  'use strict';
  /* ZeroOmega 地理位置 + 时区伪装（页面主世界） */
  var config = {};
  try {
    var el = document.getElementById('zeroomega-geo-config');
    if (el && el.textContent) config = JSON.parse(el.textContent) || {};
  } catch (e) { config = {}; }

  // 数值兜底
  function toNum(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : d;
  }

  // 统一覆盖入口：失败静默跳过
  function def(obj, name, value) {
    try {
      Object.defineProperty(obj, name, {
        value: value,
        configurable: true,
        writable: true
      });
    } catch (e) {}
  }

  var cfg = config || {};
  if (cfg.enabled !== true) {
    return;
  }

  var lat = toNum(cfg.lat, 0);
  var lng = toNum(cfg.lng, 0);
  var acc = toNum(cfg.accuracy, 10);
  var off = toNum(cfg.tzOffset, 0);

  /* ---------- 地理位置 ---------- */
  var geo = null;
  try {
    geo = navigator.geolocation;
  } catch (e) {}

  if (geo) {
    // 构造 Position 对象
    var makePos = function () {
      return {
        coords: {
          latitude: lat,
          longitude: lng,
          accuracy: acc,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null
        },
        timestamp: Date.now()
      };
    };

    var watchTimers = {};
    var watchSeq = 0;

    // 单次定位：异步回调
    var getPos = function (success, error, options) {
      if (typeof success !== 'function') {
        return;
      }
      var pos = makePos();
      setTimeout(function () {
        try {
          success(pos);
        } catch (e) {}
      }, 0);
    };

    // 持续定位：返回自定义 id，内部定时器
    var watchPos = function (success, error, options) {
      var id = ++watchSeq;
      if (typeof success !== 'function') {
        return id;
      }
      watchTimers[id] = setInterval(function () {
        try {
          success(makePos());
        } catch (e) {}
      }, 1000);
      return id;
    };

    // 取消监听
    var clearW = function (id) {
      var t = watchTimers[id];
      if (t) {
        clearInterval(t);
        delete watchTimers[id];
      }
    };

    def(geo, 'getCurrentPosition', getPos);
    def(geo, 'watchPosition', watchPos);
    def(geo, 'clearWatch', clearW);
  }

  /* ---------- 时区 ---------- */
  var HOUR = 3600000;
  var shift = off * HOUR;
  var DP = Date.prototype;

  // 保留原生 UTC getter 引用
  var gFullYear = DP.getUTCFullYear;
  var gMonth = DP.getUTCMonth;
  var gDate = DP.getUTCDate;
  var gDay = DP.getUTCDay;
  var gHours = DP.getUTCHours;
  var gMinutes = DP.getUTCMinutes;
  var gSeconds = DP.getUTCSeconds;
  var gMs = DP.getUTCMilliseconds;

  // 本地时间偏移（分钟，符号与原生一致）
  def(DP, 'getTimezoneOffset', function () {
    return -off * 60;
  });

  // 本地 getter：按 时间戳 + 偏移 的 UTC 值计算
  var localGet = function (fn) {
    return function () {
      var t = this.getTime();
      if (t !== t) {
        return NaN;
      }
      return fn.call(new Date(t + shift));
    };
  };

  def(DP, 'getFullYear', localGet(gFullYear));
  def(DP, 'getMonth', localGet(gMonth));
  def(DP, 'getDate', localGet(gDate));
  def(DP, 'getDay', localGet(gDay));
  def(DP, 'getHours', localGet(gHours));
  def(DP, 'getMinutes', localGet(gMinutes));
  def(DP, 'getSeconds', localGet(gSeconds));
  def(DP, 'getMilliseconds', localGet(gMs));

  // 已废弃但仍有页面使用
  def(DP, 'getYear', function () {
    return this.getFullYear() - 1900;
  });

  // 本地 setter：先换算成 UTC 设值，再减回偏移
  var localSet = function (fn) {
    return function () {
      var args = Array.prototype.slice.call(arguments);
      var t = this.getTime();
      if (t !== t) {
        return fn.apply(this, args);
      }
      var tmp = new Date(t + shift);
      fn.apply(tmp, args);
      var nt = tmp.getTime();
      if (nt !== nt) {
        this.setTime(NaN);
        return NaN;
      }
      return this.setTime(nt - shift);
    };
  };

  def(DP, 'setFullYear', localSet(DP.setUTCFullYear));
  def(DP, 'setMonth', localSet(DP.setUTCMonth));
  def(DP, 'setDate', localSet(DP.setUTCDate));
  def(DP, 'setHours', localSet(DP.setUTCHours));
  def(DP, 'setMinutes', localSet(DP.setUTCMinutes));
  def(DP, 'setSeconds', localSet(DP.setUTCSeconds));
  def(DP, 'setMilliseconds', localSet(DP.setUTCMilliseconds));

  /* ---------- Intl.DateTimeFormat ---------- */
  // Etc/GMT 的符号与 UTC 偏移相反：UTC+8 => Etc/GMT-8
  var tzName = 'UTC';
  if (off === 0) {
    tzName = 'Etc/GMT';
  } else if (Math.floor(Math.abs(off)) === Math.abs(off)) {
    tzName = 'Etc/GMT' + (off > 0 ? '-' : '+') + Math.abs(off);
  }

  try {
    if (typeof Intl === 'object' &&
        typeof Intl.DateTimeFormat === 'function' &&
        typeof Proxy === 'function') {
      var NativeDTF = Intl.DateTimeFormat;

      // 复制 options，强制 timeZone=UTC
      var buildFmt = function (args) {
        var opts = {};
        var raw = args[1];
        if (raw && typeof raw === 'object') {
          for (var k in raw) {
            if (Object.prototype.hasOwnProperty.call(raw, k)) {
              opts[k] = raw[k];
            }
          }
        }
        opts.timeZone = 'UTC';
        var inst = new NativeDTF(args[0], opts);
        try {
          Object.defineProperty(inst, 'resolvedOptions', {
            value: function () {
              var ro = NativeDTF.prototype.resolvedOptions.call(inst);
              if (ro) {
                ro.timeZone = tzName;
              }
              return ro;
            },
            configurable: true,
            writable: true
          });
        } catch (e) {}
        return inst;
      };

      var dtfProxy = new Proxy(NativeDTF, {
        construct: function (target, args) {
          return buildFmt(args);
        },
        apply: function (target, thisArg, args) {
          return buildFmt(args);
        },
        get: function (target, prop) {
          var v = target[prop];
          if (typeof v === 'function') {
            return v.bind(target);
          }
          return v;
        }
      });

      def(Intl, 'DateTimeFormat', dtfProxy);
    }
  } catch (e) {}
})();
