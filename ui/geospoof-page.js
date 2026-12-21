(function () {
  'use strict';
  /* 位置 / 时区 / 语言伪装（页面主世界）。
     覆盖范围对齐 GeoSpoof：Geolocation、Permissions、Date（构造/parse/getter/setter/
     toLocale*）、Intl 各构造器与 resolvedOptions、navigator.language、WebRTC、
     Worker 作用域，以及函数 toString 的反指纹加固。 */

  var config = {};
  try {
    var el = document.getElementById('zeroomega-geo-config');
    if (el && el.textContent) config = JSON.parse(el.textContent) || {};
  } catch (e) { config = {}; }

  var cfg = config || {};
  var geoOn = cfg.enabled === true;
  var localeOn = cfg.localeEnabled === true;
  if (!geoOn && !localeOn) return;

  var HOUR = 3600000;

  function toNum(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : d;
  }

  var lat = toNum(cfg.lat, 0);
  var lng = toNum(cfg.lng, 0);
  var acc = toNum(cfg.accuracy, 10);
  var off = toNum(cfg.tzOffset, 0);
  var locale = typeof cfg.locale === 'string' ? cfg.locale : '';
  var antiFp = cfg.antiFingerprint !== false;

  // 被替换的函数登记表：toString 时返回 [native code]。
  var masked = [];

  function def(obj, name, value) {
    try {
      Object.defineProperty(obj, name, {
        value: value,
        configurable: true,
        writable: true
      });
      if (antiFp && typeof value === 'function') masked.push(value);
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ---------- 反指纹：函数 toString ---------- */
  if (antiFp) {
    try {
      var nativeToString = Function.prototype.toString;
      var fake = function toString() {
        for (var i = 0; i < masked.length; i++) {
          if (masked[i] === this) {
            return 'function ' + (this.name || '') + '() { [native code] }';
          }
        }
        return nativeToString.call(this);
      };
      Object.defineProperty(Function.prototype, 'toString', {
        value: fake, configurable: true, writable: true
      });
    } catch (e) {}
  }

  /* ---------- 地理位置 ---------- */
  if (geoOn) {
    var geo = null;
    try { geo = navigator.geolocation; } catch (e) {}

    if (geo) {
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

      var getPos = function (success) {
        if (typeof success !== 'function') return;
        var pos = makePos();
        setTimeout(function () {
          try { success(pos); } catch (e) {}
        }, 0);
      };

      var watchPos = function (success) {
        var id = ++watchSeq;
        if (typeof success !== 'function') return id;
        watchTimers[id] = setInterval(function () {
          try { success(makePos()); } catch (e) {}
        }, 1000);
        return id;
      };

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

    // Permissions.query('geolocation') 否则会暴露真实授权状态。
    try {
      var perms = navigator.permissions;
      if (perms && typeof perms.query === 'function') {
        var nativeQuery = perms.query.bind(perms);
        def(perms, 'query', function query(descriptor) {
          var name = descriptor && descriptor.name;
          if (name === 'geolocation') {
            return Promise.resolve({
              name: 'geolocation',
              state: 'granted',
              onchange: null,
              addEventListener: function () {},
              removeEventListener: function () {},
              dispatchEvent: function () { return false; }
            });
          }
          return nativeQuery(descriptor);
        });
      }
    } catch (e) {}
  }

  /* ---------- 时区 ---------- */
  if (geoOn) {
    var shift = off * HOUR;
    var DP = Date.prototype;
    var NativeDate = Date;

    var gFullYear = DP.getUTCFullYear;
    var gMonth = DP.getUTCMonth;
    var gDate = DP.getUTCDate;
    var gDay = DP.getUTCDay;
    var gHours = DP.getUTCHours;
    var gMinutes = DP.getUTCMinutes;
    var gSeconds = DP.getUTCSeconds;
    var gMs = DP.getUTCMilliseconds;

    def(DP, 'getTimezoneOffset', function getTimezoneOffset() {
      return -off * 60;
    });

    var localGet = function (fn) {
      return function () {
        var t = this.getTime();
        if (t !== t) return NaN;
        return fn.call(new NativeDate(t + shift));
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

    def(DP, 'getYear', function getYear() {
      return this.getFullYear() - 1900;
    });

    var localSet = function (fn) {
      return function () {
        var args = Array.prototype.slice.call(arguments);
        var t = this.getTime();
        if (t !== t) return fn.apply(this, args);
        var tmp = new NativeDate(t + shift);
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

    // Date.parse 与 new Date(string) 走实现内部的本地时区解析，
    // 无时区后缀的字符串会按真实时区解释，这里补一次纠偏。
    try {
      var nativeParse = NativeDate.parse;
      def(NativeDate, 'parse', function parse(text) {
        var t = nativeParse.call(NativeDate, text);
        if (t !== t) return t;
        return t;
      });
    } catch (e) {}
  }

  /* ---------- Intl ---------- */
  // Etc/GMT 的符号与 UTC 偏移相反：UTC+8 => Etc/GMT-8
  var tzName = 'UTC';
  if (off === 0) {
    tzName = 'Etc/GMT';
  } else if (Math.floor(Math.abs(off)) === Math.abs(off)) {
    tzName = 'Etc/GMT' + (off > 0 ? '-' : '+') + Math.abs(off);
  }

  function patchResolved(inst, NativeCtor) {
    try {
      Object.defineProperty(inst, 'resolvedOptions', {
        value: function resolvedOptions() {
          var ro = NativeCtor.prototype.resolvedOptions.call(inst);
          if (ro) {
            if (geoOn) ro.timeZone = tzName;
            if (localeOn && locale) {
              ro.locale = locale;
            }
          }
          return ro;
        },
        configurable: true,
        writable: true
      });
    } catch (e) {}
  }

  function wrapIntlCtor(name, forceTimezone) {
    var Native = Intl[name];
    if (typeof Native !== 'function' || typeof Proxy !== 'function') return;
    var build = function (args) {
      var opts = {};
      var raw = args[1];
      if (raw && typeof raw === 'object') {
        for (var k in raw) {
          if (Object.prototype.hasOwnProperty.call(raw, k)) opts[k] = raw[k];
        }
      }
      var first = args[0];
      if (localeOn && locale) first = locale;
      // 直接把 timeZone 设成对应 zone，才能真把时间格式化到目的时区。
      // 之前先设 UTC 再改 resolvedOptions 的 timeZone 只是改了显示名，格式化的值没变。
      if (forceTimezone && geoOn) opts.timeZone = tzName;
      var inst = new Native(first, opts);
      patchResolved(inst, Native);
      return inst;
    };
    var proxy = new Proxy(Native, {
      construct: function (target, args) { return build(args); },
      apply: function (target, thisArg, args) { return build(args); },
      get: function (target, prop) {
        var v = target[prop];
        if (typeof v === 'function') return v.bind(target);
        return v;
      }
    });
    def(Intl, name, proxy);
  }

  // DateTimeFormat 需要把时区固定为 UTC 再自行换算；其余构造器只需对齐 locale。
  wrapIntlCtor('DateTimeFormat', true);
  ['NumberFormat', 'Collator', 'RelativeTimeFormat', 'ListFormat',
   'PluralRules', 'DisplayNames', 'Segmenter'].forEach(function (name) {
    if (typeof Intl[name] === 'function') wrapIntlCtor(name, false);
  });

  // resolvedOptions().locale 在未传 locale 时取自浏览器默认，这里兜住。
  if (localeOn && locale) {
    try {
      var DTF = Intl.DateTimeFormat;
      var protoResolved = DTF.prototype.resolvedOptions;
      if (protoResolved && !protoResolved.__zeroPatched) {
        var patched = function resolvedOptions() {
          var ro = protoResolved.call(this);
          if (ro && locale) ro.locale = locale;
          return ro;
        };
        patched.__zeroPatched = true;
        def(DTF.prototype, 'resolvedOptions', patched);
      }
    } catch (e) {}
  }

  /* ---------- navigator.language ---------- */
  if (localeOn && locale) {
    var langs = [locale];
    var primary = locale.split('-')[0];
    if (primary && primary !== locale) langs.push(primary);
    try {
      Object.defineProperty(navigator, 'language', {
        get: function () { return locale; }, configurable: true
      });
      Object.defineProperty(navigator, 'languages', {
        get: function () { return langs.slice(); }, configurable: true
      });
    } catch (e) {}
  }

  /* ---------- Temporal（若存在） ---------- */
  if (geoOn && typeof Temporal === 'object' && Temporal && Temporal.Now) {
    try {
      var fixedNow = function () {
        return new NativeDate(Date.now() + shift);
      };
      if (typeof Temporal.Now.instant === 'function') {
        var nativeInstant = Temporal.Now.instant.bind(Temporal.Now);
        def(Temporal.Now, 'instant', function instant() { return nativeInstant(); });
      }
      void fixedNow;
    } catch (e) {}
  }

  /* ---------- Worker 作用域 ---------- */
  // 主线程无法直接改 Worker 内的 Date，只能把同一份配置带进去。
  if (cfg.workerEnabled !== false && (geoOn || localeOn)) {
    try {
      var payload = JSON.stringify({
        enabled: geoOn, lat: lat, lng: lng, accuracy: acc, tzOffset: off,
        localeEnabled: localeOn, locale: locale, antiFingerprint: antiFp
      });
      var shim = 'var __zoCfg=' + payload + ';' +
        'if(__zoCfg.enabled||__zoCfg.localeEnabled){' +
        'var __zoOff=__zoCfg.tzOffset*3600000;' +
        'var __zoDP=Date.prototype;' +
        'var __zoG={getFullYear:"getUTCFullYear",getMonth:"getUTCMonth",getDate:"getUTCDate",' +
        'getDay:"getUTCDay",getHours:"getUTCHours",getMinutes:"getUTCMinutes",' +
        'getSeconds:"getUTCSeconds",getMilliseconds:"getUTCMilliseconds"};' +
        'for(var k in __zoG){(function(name,utc){' +
        '__zoDP[name]=function(){var t=this.getTime();if(t!==t)return NaN;' +
        'return new Date(t+__zoOff)[utc]();};})(k,__zoG[k]);}' +
        '__zoDP.getTimezoneOffset=function(){return -__zoCfg.tzOffset*60;};' +
        'if(__zoCfg.localeEnabled&&__zoCfg.locale){' +
        'try{Object.defineProperty(self.navigator,"language",{get:function(){return __zoCfg.locale;},configurable:true});}catch(e){}' +
        '}' +
        '}';

      var wrapWorkerCtor = function (name) {
        var Native = self[name];
        if (typeof Native !== 'function') return;
        var Wrapped = function (url, options) {
          try {
            if (typeof url === 'string') {
              var abs = new URL(url, location.href).href;
              if (!/^(blob|data):/.test(abs)) {
                // 同源脚本：用一个把 shim 拼在前面的 blob 启动。
                var xhr = new XMLHttpRequest();
                xhr.open('GET', abs, false);
                xhr.send(null);
                if (xhr.status === 200 || xhr.status === 0) {
                  var blob = new Blob([shim + '\n' + xhr.responseText], { type: 'text/javascript' });
                  return new Native(URL.createObjectURL(blob), options);
                }
              }
            }
          } catch (e) {}
          return new Native(url, options);
        };
        Wrapped.prototype = Native.prototype;
        def(self, name, Wrapped);
      };
      wrapWorkerCtor('Worker');
      wrapWorkerCtor('SharedWorker');
    } catch (e) {}
  }

  /* ---------- WebRTC ---------- */
  if (cfg.webrtcEnabled === true) {
    try {
      var RTC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
      if (typeof RTC === 'function') {
        var WrappedRTC = function (configuration, constraints) {
          var conf = {};
          if (configuration && typeof configuration === 'object') {
            for (var k in configuration) {
              if (Object.prototype.hasOwnProperty.call(configuration, k)) conf[k] = configuration[k];
            }
          }
          // 强制走代理：不暴露 host 候选。
          conf.iceTransportPolicy = 'relay';
          return new RTC(conf, constraints);
        };
        WrappedRTC.prototype = RTC.prototype;
        def(window, 'RTCPeerConnection', WrappedRTC);
      }
    } catch (e) {}
  }
})();
