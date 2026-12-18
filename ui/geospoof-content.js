'use strict';
/* ZeroOmega 地理位置 + 时区伪装（隔离世界 content script） */
(function () {
  var DEF = { enabled: false, lat: 0, lng: 0, accuracy: 10, tzOffset: 0 };

  function toNum(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : d;
  }

  function normalize(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: raw.enabled === true,
      lat: toNum(raw.lat, DEF.lat),
      lng: toNum(raw.lng, DEF.lng),
      accuracy: toNum(raw.accuracy, DEF.accuracy),
      tzOffset: toNum(raw.tzOffset, DEF.tzOffset)
    };
  }

  // 优先读取页面中已有的 #zeroomega-geo-config；没有则返回 null。
  function readDomConfig() {
    var el = document.getElementById('zeroomega-geo-config');
    if (!el || !el.textContent) return null;
    try {
      return normalize(JSON.parse(el.textContent));
    } catch (e) {
      return null;
    }
  }

  function getRuntime() {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime) return chrome.runtime;
    } catch (e) {}
    try {
      if (typeof browser !== 'undefined' && browser.runtime) return browser.runtime;
    } catch (e) {}
    return null;
  }

  function apply(cfg, rt) {
    if (!cfg.enabled || !rt || typeof rt.getURL !== 'function') return;
    // 写入配置节点，主世界脚本启动时读取
    var el = document.getElementById('zeroomega-geo-config');
    if (!el) {
      el = document.createElement('script');
      el.id = 'zeroomega-geo-config';
      el.type = 'application/json';
      (document.documentElement || document).appendChild(el);
    }
    el.textContent = JSON.stringify(cfg);

    // 以 web_accessible_resources 外链方式注入，规避页面 CSP 对内联脚本的限制
    var script = document.createElement('script');
    script.src = rt.getURL('geospoof-page.js');
    script.setAttribute('data-zeroomega-geo', '1');
    script.onload = function () {
      if (script.parentNode) script.parentNode.removeChild(script);
    };
    (document.documentElement || document).appendChild(script);
  }

  var cfg = readDomConfig();
  var rt = getRuntime();
  if (cfg) {
    apply(cfg, rt);
    return;
  }
  if (!rt || typeof rt.sendMessage !== 'function') return;

  // 通过后台 Options API 获取配置
  try {
    var result = rt.sendMessage({ method: 'getGeoSpoofConfig' });
    if (result && typeof result.then === 'function') {
      result.then(function (resp) {
        var data = resp && resp.result ? resp.result : resp;
        apply(normalize(data), rt);
      }).catch(function () {});
    } else if (typeof rt.sendMessage === 'function') {
      rt.sendMessage({ method: 'getGeoSpoofConfig' }, function (resp) {
        var data = resp && resp.result ? resp.result : resp;
        apply(normalize(data), rt);
      });
    }
  } catch (e) {}
})();
