/* GeoSpoof P3-GEO-04 Worker relay（页面主世界，document_start 由 content script 注入）。
 *
 * 页面在设置到达前创建的 blob:/data: dedicated worker 先由本层接住：页面拿到的是真正的
 * 原生 Worker（跑一段很小的中继脚本），中继先记住页面源码；等 geospoof-page.js 注入并
 * 构建好 worker 载荷前缀后调用 window.__zoGeoSpoofRelay.flush(prefix)，中继再在内部
 * 以 [prefix, 页面源码] 嵌套启动真正的页面 worker，并双向转发消息。
 * 3000ms 设置未到：页面侧 give-up，用空前缀启动未打补丁的页面代码（不阻塞页面）。
 */
(function () {
  'use strict';
  var SETTINGS_WAIT_TIMEOUT = 3000;
  var SELF_TIMEOUT = SETTINGS_WAIT_TIMEOUT + 500;
  var ABORT_EVENT = 'zo-geo-relay-abort';
  var win = typeof window !== 'undefined' ? window : null;
  if (!win) return;
  try { if (win.__zoGeoSpoofRelay) return; } catch (e) { return; }
  var NativeWorker = win.Worker;
  if (typeof NativeWorker !== 'function' || !NativeWorker.prototype) return;
  var NativeBlob = win.Blob;
  var NativeURL = win.URL;
  if (typeof NativeBlob !== 'function' || typeof NativeURL !== 'function' || typeof NativeURL.createObjectURL !== 'function') return;
  var nativeCreateObjectURL = NativeURL.createObjectURL;
  var nativeRevokeObjectURL = typeof NativeURL.revokeObjectURL === 'function' ? NativeURL.revokeObjectURL : null;
  var nativePostMessage = NativeWorker.prototype.postMessage;
  var ReflectApply = Reflect.apply;
  var nativeSetTimeout = win.setTimeout;
  var nativeClearTimeout = win.clearTimeout;
  var nativeAddEventListener = win.addEventListener;

  var active = true;
  var flushed = false;
  var held = [];
  var trackedBlobs = new Map();
  var relayBlobUrl = null;
  var relayDataUrl = null;
  var key = 'zoRelay' + Math.floor(Math.random() * 0x7fffffff).toString(36);

  // 跟踪页面通过 URL.createObjectURL 登记的 Blob：早于 relay 的 URL 无法追踪，按原生放行。
  try {
    Object.defineProperty(NativeURL, 'createObjectURL', {
      value: function createObjectURL(obj) {
        var url = ReflectApply(nativeCreateObjectURL, NativeURL, arguments);
        try { if (obj && typeof obj === 'object' && typeof obj.size === 'number') trackedBlobs.set(String(url), obj); } catch (e) {}
        return url;
      },
      writable: true, enumerable: false, configurable: true
    });
    if (nativeRevokeObjectURL) {
      Object.defineProperty(NativeURL, 'revokeObjectURL', {
        value: function revokeObjectURL(url) {
          try { trackedBlobs.delete(String(url)); } catch (e) {}
          return ReflectApply(nativeRevokeObjectURL, NativeURL, arguments);
        },
        writable: true, enumerable: false, configurable: true
      });
    }
  } catch (e) {}

  /* 中继脚本本体（序列化后在原生 Worker 内运行）。只用 self / Blob / URL / atob / TextDecoder。 */
  function zoWorkerRelayMain() {
    var key = null;
    var gotInit = false;
    var codeReady = false;
    var pageCode = '';
    var codeWaiters = [];
    var queued = [];
    var child = null;
    var started = false;
    var NativeWorker = self.Worker;
    var NativeBlob = self.Blob;
    var NativeURL = self.URL;
    var nativeSetTimeout = self.setTimeout;
    function withCode(cb) {
      if (codeReady) { try { cb(); } catch (e) {} return; }
      codeWaiters.push(cb);
    }
    function setCode(text) {
      if (codeReady) return;
      pageCode = typeof text === 'string' ? text : '';
      codeReady = true;
      var list = codeWaiters; codeWaiters = [];
      for (var i = 0; i < list.length; i++) { try { list[i](); } catch (e) {} }
    }
    function decodeDataUrl(u) {
      var comma = u.indexOf(',');
      if (comma < 0) return '';
      var meta = u.slice(5, comma);
      var data = u.slice(comma + 1);
      if (/;base64/i.test(meta)) {
        var bin = atob(data.replace(/\s+/g, ''));
        var len = bin.length;
        if (typeof TextDecoder === 'function' && typeof Uint8Array === 'function') {
          var bytes = new Uint8Array(len);
          for (var i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i) & 255;
          return new TextDecoder('utf-8').decode(bytes);
        }
        return decodeURIComponent(escape(bin));
      }
      return decodeURIComponent(data);
    }
    function startNested(prefix) {
      if (started) return;
      started = true;
      withCode(function () {
        try {
          var full = (prefix || '') + (prefix ? '\n' : '') + pageCode;
          var blob = new NativeBlob([full], { type: 'text/javascript' });
          var url = NativeURL.createObjectURL(blob);
          child = new NativeWorker(url);
          child.onmessage = function (e) { try { self.postMessage(e.data); } catch (err) {} };
          child.onmessageerror = function (e) { try { self.postMessage(e.data); } catch (err) {} };
          child.onerror = function (e) {
            try {
              self.postMessage({ __zoRelayError: true, message: e && e.message ? String(e.message) : 'worker error', filename: e && e.filename ? String(e.filename) : '' });
            } catch (err) {}
          };
          var pending = queued; queued = [];
          for (var i = 0; i < pending.length; i++) {
            try { child.postMessage(pending[i].data, pending[i].ports || []); } catch (err) {}
          }
        } catch (e) {
          // 嵌套启动失败：若还来得及，直接以原生方式启动页面代码（未打补丁，但页面不挂）。
          try {
            child = new NativeWorker(NativeURL.createObjectURL(new NativeBlob([pageCode], { type: 'text/javascript' })));
            var p2 = queued; queued = [];
            for (var j = 0; j < p2.length; j++) { try { child.postMessage(p2[j].data, p2[j].ports || []); } catch (err2) {} }
          } catch (e2) {}
        }
      });
    }
    self.onmessage = function (e) {
      var d = e.data;
      try {
        if (!gotInit) {
          gotInit = true;
          key = d && typeof d === 'object' ? d.k : null;
          if (d && d.kind === 'blob' && d.blob && typeof d.blob.text === 'function') {
            d.blob.text().then(function (t) { setCode(t); }, function () { setCode(''); });
          } else if (d && d.kind === 'data' && typeof d.url === 'string') {
            try { setCode(decodeDataUrl(d.url)); } catch (err) { setCode(''); }
          } else {
            setCode('');
          }
          return;
        }
        if (key && d && typeof d === 'object' && Object.prototype.hasOwnProperty.call(d, key)) {
          var prefix = typeof d.payload === 'string' ? d.payload : '';
          startNested(prefix);
          return;
        }
        if (!started) { queued.push({ data: d, ports: e.ports ? Array.prototype.slice.call(e.ports) : null }); return; }
        if (child) { try { child.postMessage(d, e.ports ? Array.prototype.slice.call(e.ports) : []); } catch (err) {} }
      } catch (err) {}
    };
    nativeSetTimeout(function () { if (!started) startNested(''); }, 3500);
  }

  var relaySource = null;
  try { relaySource = Function.prototype.toString.call(zoWorkerRelayMain); } catch (e) { relaySource = null; }
  if (!relaySource) return;
  var relayCode = '(' + relaySource + ')();';

  function getRelayUrl(kind) {
    if (kind === 'data') {
      if (!relayDataUrl) relayDataUrl = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(relayCode);
      return relayDataUrl;
    }
    if (!relayBlobUrl) {
      var blob = new NativeBlob([relayCode], { type: 'text/javascript' });
      relayBlobUrl = ReflectApply(nativeCreateObjectURL, NativeURL, [blob]);
    }
    return relayBlobUrl;
  }

  function giveUp() {
    flush('');
  }

  function flush(payload) {
    if (flushed) return false;
    flushed = true;
    active = false;
    var prefix = typeof payload === 'string' ? payload : '';
    var list = held; held = [];
    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      try { nativeClearTimeout(rec.timer); } catch (e) {}
      try {
        var go = {};
        go[key] = 1;
        go.payload = prefix;
        ReflectApply(nativePostMessage, rec.worker, [go]);
      } catch (e) {}
    }
    return true;
  }

  function RelayWorker(url, options) {
    var newTarget = new.target;
    if (newTarget === undefined) return NativeWorker(url, options); // 原生 TypeError（需要 new）
    function passthrough() { return Reflect.construct(NativeWorker, [url, options], newTarget); }
    if (!active) return passthrough();
    try {
      if (options && typeof options === 'object' && options.type === 'module') return passthrough();
      var kind = null, source = null;
      if (typeof url === 'string' && /^data:/i.test(url)) { kind = 'data'; source = url; }
      else {
        var abs = '';
        try { abs = String(url); } catch (e) { abs = ''; }
        if (/^blob:/i.test(abs)) {
          source = trackedBlobs.get(abs) || trackedBlobs.get(url);
          if (!source) return passthrough();
          kind = 'blob';
        } else {
          return passthrough();
        }
      }
      var relayUrl = getRelayUrl(kind);
      var relayWorker = Reflect.construct(NativeWorker, [relayUrl, undefined], newTarget);
      var rec = { worker: relayWorker, timer: null };
      rec.timer = nativeSetTimeout(function () { if (active && !flushed) giveUp(); }, SETTINGS_WAIT_TIMEOUT);
      held.push(rec);
      var init = { k: key, kind: kind };
      if (kind === 'blob') init.blob = source; else init.url = source;
      ReflectApply(nativePostMessage, relayWorker, [init]);
      return relayWorker;
    } catch (e) {
      try { return passthrough(); } catch (e2) { throw e2; }
    }
  }
  try {
    Object.defineProperty(RelayWorker, 'prototype', {
      value: NativeWorker.prototype, writable: false, enumerable: false, configurable: false
    });
    Object.setPrototypeOf(RelayWorker, Object.getPrototypeOf(NativeWorker));
    Object.defineProperty(RelayWorker, 'name', { value: 'Worker', configurable: true });
    Object.defineProperty(RelayWorker, 'length', { value: NativeWorker.length, configurable: true });
  } catch (e) {}
  try {
    Object.defineProperty(win, 'Worker', { value: RelayWorker, writable: true, enumerable: false, configurable: true });
  } catch (e) { return; }

  var api = {
    key: key,
    timeout: SETTINGS_WAIT_TIMEOUT,
    flush: flush,
    giveUp: giveUp,
    get flushed() { return flushed; },
    get pending() { return held.length; }
  };
  try { Object.defineProperty(win, '__zoGeoSpoofRelay', { value: api, writable: false, enumerable: false, configurable: true }); } catch (e) {}
  // 设置到达但本页不启用伪装 / worker 关闭：content script 通知立即放行（不必等 3000ms）。
  try {
    nativeAddEventListener.call(win, ABORT_EVENT, function () { if (active && !flushed) flush(''); }, false);
  } catch (e) {}
  void SELF_TIMEOUT;
})();
