/* perf 基准专用探针（只在 tools/e2e/perf-bench.js 的临时 dist 副本里加载，不进入产物）。
 * 由 x-background.js 的首行 import 提前执行：在其它模块求值之前包装 chrome.* 与定时器，
 * 只计数、不改语义，计数结果挂在 Service Worker 的 globalThis.__zoPerf 上供 CDP 读取。 */
(function () {
  'use strict';
  var g = globalThis;
  if (g.__zoPerf) return;
  var now = function () { return performance.now(); };
  var P = {
    t0: now(),
    marks: {},
    api: {},
    listeners: { runtimeOnMessage: 0, runtimeOnConnect: 0, runtimeOnConnectExternal: 0 },
    messages: {},
    webRequest: { listeners: {}, events: {} },
    timers: {
      timeoutsScheduled: 0, timeoutsFired: 0, timeoutsCleared: 0,
      intervalsCreated: 0, intervalsCleared: 0, intervalTicks: 0,
      pendingTimeouts: 0, activeIntervals: 0,
      intervalSites: {}, timeoutSites: {}, longTimeouts: []
    },
    errors: []
  };
  g.__zoPerf = P;

  function bump(map, key, n) { map[key] = (map[key] || 0) + (n == null ? 1 : n); }
  function site() {
    try {
      var lines = String(new Error().stack || '').split('\n');
      for (var i = 1; i < lines.length; i++) {
        var m = /([^\/\\()\s]+\.js):(\d+):(\d+)/.exec(lines[i]);
        if (m && m[1] !== 'zo_perf_probe.js') return m[1] + ':' + m[2];
      }
    } catch (e) {}
    return 'unknown';
  }

  /* ---------- 定时器：统计常驻 interval 与长延时 timeout ---------- */
  var nativeSetTimeout = g.setTimeout;
  var nativeClearTimeout = g.clearTimeout;
  var nativeSetInterval = g.setInterval;
  var nativeClearInterval = g.clearInterval;
  var liveTimeouts = new Map();
  var liveIntervals = new Map();
  g.setTimeout = function (fn, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    var d = Number(delay) || 0;
    var where = site();
    var rec = { delay: d, where: where, fired: false };
    P.timers.timeoutsScheduled++;
    P.timers.pendingTimeouts++;
    bump(P.timers.timeoutSites, where + '@' + d);
    if (d >= 10000) P.timers.longTimeouts.push({ delay: d, where: where });
    var wrapped = function () {
      if (!rec.fired) {
        rec.fired = true;
        liveTimeouts.delete(id);
        P.timers.pendingTimeouts--;
        P.timers.timeoutsFired++;
      }
      return typeof fn === 'function' ? fn.apply(g, args) : undefined;
    };
    var id = nativeSetTimeout.call(g, wrapped, delay);
    rec.id = id;
    liveTimeouts.set(id, rec);
    return id;
  };
  g.clearTimeout = function (id) {
    var rec = liveTimeouts.get(id);
    if (rec && !rec.fired) {
      rec.fired = true;
      liveTimeouts.delete(id);
      P.timers.pendingTimeouts--;
      P.timers.timeoutsCleared++;
    }
    return nativeClearTimeout.call(g, id);
  };
  g.setInterval = function (fn, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    var where = site();
    P.timers.intervalsCreated++;
    P.timers.activeIntervals++;
    bump(P.timers.intervalSites, where + '@' + (Number(delay) || 0));
    var wrapped = function () { P.timers.intervalTicks++; return typeof fn === 'function' ? fn.apply(g, args) : undefined; };
    var id = nativeSetInterval.call(g, wrapped, delay);
    liveIntervals.set(id, { where: where, delay: Number(delay) || 0 });
    return id;
  };
  g.clearInterval = function (id) {
    if (liveIntervals.has(id)) {
      liveIntervals.delete(id);
      P.timers.activeIntervals--;
      P.timers.intervalsCleared++;
    }
    return nativeClearInterval.call(g, id);
  };

  /* ---------- chrome.* 包装 ---------- */
  function wrapMethod(obj, name, label, opts) {
    opts = opts || {};
    if (!obj || typeof obj[name] !== 'function') return;
    var orig = obj[name];
    try {
      obj[name] = function () {
        P.api[label] = (P.api[label] || 0) + 1;
        if (opts.detail) opts.detail(arguments);
        try {
          var ret = orig.apply(this, arguments);
          if (ret && typeof ret.then === 'function' && typeof ret.catch === 'function') {
            ret.catch(function (e) { if (P.errors.length < 40) P.errors.push('reject ' + label + ': ' + (e && e.message)); });
          }
          return ret;
        } catch (e) {
          if (P.errors.length < 40) P.errors.push('call ' + label + ': ' + e.message);
          throw e;
        }
      };
    } catch (e) { P.errors.push('wrap ' + label + ': ' + e.message); }
  }
  function areaLabel(area) { return 'storage.' + area; }
  try {
    var st = g.chrome && g.chrome.storage;
    if (st) {
      ['local', 'sync', 'session'].forEach(function (area) {
        var a = st[area];
        if (!a) return;
        ['get', 'set', 'remove', 'clear'].forEach(function (m) {
          wrapMethod(a, m, areaLabel(area) + '.' + m, {
            detail: function (args) {
              if (m === 'get') {
                var k = args[0];
                var keys = k == null ? 'ALL' : (Array.isArray(k) ? k.join(',') : (typeof k === 'string' ? k : Object.keys(k).join(',')));
                bump(P.storageGets || (P.storageGets = {}), area + ':' + keys);
              } else if (m === 'set') {
                var obj = args[0];
                bump(P.storageSets || (P.storageSets = {}), area + ':' + Object.keys(obj || {}).join(','));
              }
            }
          });
        });
      });
    }
  } catch (e) { P.errors.push('storage ' + e.message); }
  try {
    var tabs = g.chrome && g.chrome.tabs;
    if (tabs) {
      wrapMethod(tabs, 'sendMessage', 'tabs.sendMessage', {
        detail: function (args) { bump(P.tabMessages || (P.tabMessages = {}), String(args[0])); }
      });
      wrapMethod(tabs, 'query', 'tabs.query');
      wrapMethod(tabs, 'get', 'tabs.get');
      wrapMethod(tabs, 'update', 'tabs.update');
      wrapMethod(tabs, 'reload', 'tabs.reload');
      wrapMethod(tabs, 'create', 'tabs.create');
    }
    var action = g.chrome && g.chrome.action;
    if (action) {
      ['setBadgeText', 'setBadgeBackgroundColor', 'setTitle', 'setIcon', 'setPopup'].forEach(function (m) {
        wrapMethod(action, m, 'action.' + m);
      });
    }
    var alarms = g.chrome && g.chrome.alarms;
    if (alarms) { wrapMethod(alarms, 'create', 'alarms.create'); wrapMethod(alarms, 'clear', 'alarms.clear'); }
    var dnr = g.chrome && g.chrome.declarativeNetRequest;
    if (dnr) {
      wrapMethod(dnr, 'updateDynamicRules', 'dnr.updateDynamicRules');
      wrapMethod(dnr, 'updateSessionRules', 'dnr.updateSessionRules');
    }
    var cm = g.chrome && g.chrome.contextMenus;
    if (cm) { wrapMethod(cm, 'create', 'contextMenus.create'); wrapMethod(cm, 'removeAll', 'contextMenus.removeAll'); wrapMethod(cm, 'remove', 'contextMenus.remove'); wrapMethod(cm, 'update', 'contextMenus.update'); }
    var rt = g.chrome && g.chrome.runtime;
    if (rt) {
      wrapMethod(rt, 'getURL', 'runtime.getURL');
      wrapMethod(rt, 'getManifest', 'runtime.getManifest');
      if (rt.onMessage && typeof rt.onMessage.addListener === 'function') {
        var origAdd = rt.onMessage.addListener.bind(rt.onMessage);
        rt.onMessage.addListener = function (fn) {
          P.listeners.runtimeOnMessage++;
          var wrapped = function (request, sender, respond) {
            var method = request && request.method ? String(request.method) : '(none)';
            bump(P.messages, method);
            return fn.apply(this, arguments);
          };
          return origAdd(wrapped);
        };
      }
      ['onConnect', 'onConnectExternal'].forEach(function (ev) {
        var e = rt[ev];
        if (e && typeof e.addListener === 'function') {
          var orig = e.addListener.bind(e);
          e.addListener = function (fn) { P.listeners['runtime' + ev[0].toUpperCase() + ev.slice(1)]++; return orig(fn); };
        }
      });
    }
    var wr = g.chrome && g.chrome.webRequest;
    if (wr) {
      ['onBeforeRequest', 'onHeadersReceived', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred', 'onBeforeSendHeaders', 'onSendHeaders', 'onResponseStarted', 'onAuthRequired'].forEach(function (ev) {
        var e = wr[ev];
        if (!e || typeof e.addListener !== 'function') return;
        var rawAdd = e.addListener;
        var wrappedOf = new WeakMap();
        var origRemove = typeof e.removeListener === 'function' ? e.removeListener.bind(e) : null;
        e.addListener = function (fn) {
          P.webRequest.listeners[ev] = (P.webRequest.listeners[ev] || 0) + 1;
          /* 注意：Chrome 的 webRequest 事件按回调形参个数校验签名，必须声明 1 个形参。 */
          var wrapped = function (details) {
            P.webRequest.events[ev] = (P.webRequest.events[ev] || 0) + 1;
            return fn.apply(this, arguments);
          };
          try { wrappedOf.set(fn, wrapped); } catch (err) {}
          /* 原样透传 filter / extraInfoSpec 等其余实参（只替换回调）。 */
          var args = Array.prototype.slice.call(arguments);
          args[0] = wrapped;
          return rawAdd.apply(e, args);
        };
        if (origRemove) {
          e.removeListener = function (fn) {
            var w = null;
            try { w = wrappedOf.get(fn) || null; } catch (err) {}
            if (w) P.webRequest.removed = (P.webRequest.removed || 0) + 1;
            return origRemove(w || fn);
          };
        }
      });
    }
  } catch (e) { P.errors.push('chrome ' + e.message); }

  /* ---------- 启动里程碑：用访问器记录全局赋值时刻（不改被观测模块） ---------- */
  function markGlobal(name, label) {
    var val;
    try {
      Object.defineProperty(g, name, {
        configurable: true,
        enumerable: true,
        get: function () { return val; },
        set: function (v) { val = v; if (!P.marks[label]) P.marks[label] = now() - P.t0; }
      });
    } catch (e) { P.errors.push('mark ' + name + ': ' + e.message); }
  }
  ['zeroInspectMenuControl', 'zeroPrecision', 'zeroGeoFanout', 'zeroVpnSync', 'OmegaPac', 'OmegaTarget', 'OmegaTargetChromium', 'drawOmega', 'zeroBackground'].forEach(function (n) { markGlobal(n, n); });

  P.snapshot = function () {
    return {
      t: now() - P.t0,
      marks: P.marks,
      api: P.api,
      listeners: P.listeners,
      messages: P.messages,
      storageGets: P.storageGets || {},
      storageSets: P.storageSets || {},
      tabMessages: P.tabMessages || {},
      webRequest: P.webRequest,
      timers: {
        timeoutsScheduled: P.timers.timeoutsScheduled,
        timeoutsFired: P.timers.timeoutsFired,
        timeoutsCleared: P.timers.timeoutsCleared,
        intervalsCreated: P.timers.intervalsCreated,
        intervalsCleared: P.timers.intervalsCleared,
        intervalTicks: P.timers.intervalTicks,
        pendingTimeouts: P.timers.pendingTimeouts,
        activeIntervals: P.timers.activeIntervals,
        intervalSites: P.timers.intervalSites,
        timeoutSites: P.timers.timeoutSites,
        longTimeouts: P.timers.longTimeouts.slice(0, 20)
      },
      liveTimeouts: Array.from(liveTimeouts.values()).map(function (r) { return { delay: r.delay, where: r.where }; }),
      errors: P.errors
    };
  };
  P.resetWindow = function () {
    P.windowStart = now();
    P.win = JSON.parse(JSON.stringify(P.snapshot()));
    P.win.t = undefined;
  };
  P.window = function () {
    var s = P.snapshot();
    var w = P.win || {};
    function diff(a, b) {
      a = a || {}; b = b || {}; var out = {};
      Object.keys(b).forEach(function (k) { var d = (b[k] || 0) - (a[k] || 0); if (d) out[k] = d; });
      return out;
    }
    var t = P.timers;
    return {
      elapsedMs: P.windowStart != null ? now() - P.windowStart : null,
      api: diff(w.api, s.api),
      messages: diff(w.messages, s.messages),
      storageGets: diff(w.storageGets, s.storageGets),
      storageSets: diff(w.storageSets, s.storageSets),
      tabMessages: diff(w.tabMessages, s.tabMessages),
      webRequestEvents: diff(w.webRequest && w.webRequest.events, s.webRequest.events),
      webRequestListeners: s.webRequest.listeners,
      timers: {
        timeoutsScheduled: t.timeoutsScheduled - (w.timers ? w.timers.timeoutsScheduled : 0),
        timeoutsFired: t.timeoutsFired - (w.timers ? w.timers.timeoutsFired : 0),
        timeoutsCleared: t.timeoutsCleared - (w.timers ? w.timers.timeoutsCleared : 0),
        intervalsCreated: t.intervalsCreated - (w.timers ? w.timers.intervalsCreated : 0),
        intervalsCleared: t.intervalsCleared - (w.timers ? w.timers.intervalsCleared : 0),
        intervalTicks: t.intervalTicks - (w.timers ? w.timers.intervalTicks : 0),
        pendingTimeouts: t.pendingTimeouts,
        activeIntervals: t.activeIntervals,
        intervalSites: t.intervalSites,
        timeoutSites: t.timeoutSites,
        longTimeouts: t.longTimeouts,
        liveTimeouts: s.liveTimeouts
      }
    };
  };
})();
