'use strict';
/* 位置 / 时区 / 语言伪装：隔离世界 content script。
   负责读配置、把配置交给主世界脚本，并把语言注入到请求头。 */
(function () {
  var DEF = {
    enabled: false, lat: 0, lng: 0, accuracy: 10, tzOffset: 0,
    localeEnabled: false, locale: '',
    workerEnabled: true, webrtcEnabled: false, antiFingerprint: true
  };
  var CONFIG_ID = 'zeroomega-geo-config';
  var INJECT_FLAG = 'data-zeroomega-geo-injected';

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
      tzOffset: toNum(raw.tzOffset, DEF.tzOffset),
      localeEnabled: raw.localeEnabled === true,
      locale: typeof raw.locale === 'string' ? raw.locale : '',
      workerEnabled: raw.workerEnabled !== false,
      webrtcEnabled: raw.webrtcEnabled === true,
      antiFingerprint: raw.antiFingerprint !== false
    };
  }

  function isActive(cfg) {
    return cfg && (cfg.enabled === true || cfg.localeEnabled === true);
  }

  // GeoSpoof 的站点模式：all / allowlist / denylist。
  // 语法：example.com（含子域）、*.example.com（仅子域）、=mail.example.com（仅该地址）。
  function hostMatches(pattern, host) {
    pattern = String(pattern || '').trim().toLowerCase();
    host = String(host || '').toLowerCase();
    if (!pattern || !host) return false;
    if (pattern.charAt(0) === '=') return host === pattern.slice(1);
    if (pattern.indexOf('*.') === 0) {
      var suffix = pattern.slice(1);
      return host.length > suffix.length && host.slice(-suffix.length) === suffix;
    }
    if (pattern.indexOf('*') >= 0) return false;
    return host === pattern || (host.length > pattern.length && host.slice(-(pattern.length + 1)) === '.' + pattern);
  }

  function inScope(geo, host) {
    var mode = geo && geo.scopeMode;
    if (mode !== 'allowlist' && mode !== 'denylist') return true;
    var list = (geo && geo.scopeList) || [];
    var hit = false;
    for (var i = 0; i < list.length; i++) if (hostMatches(list[i], host)) { hit = true; break; }
    return mode === 'allowlist' ? hit : !hit;
  }

  function pickSiteLocation(geo, host) {
    var list = (geo && geo.siteLocations) || [];
    var best = null, bestScore = -1;
    for (var i = 0; i < list.length; i++) {
      var loc = list[i];
      var pats = (loc && loc.patterns) || [];
      for (var j = 0; j < pats.length; j++) {
        if (!hostMatches(pats[j], host)) continue;
        var p = String(pats[j]);
        var score = p.replace('=', '').length + (p.charAt(0) === '=' ? 1000 : 0) - (p.indexOf('*.') === 0 ? 1 : 0);
        if (score > bestScore) { bestScore = score; best = loc; }
      }
    }
    return best;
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

  // 按主语言回退：zh-CN -> zh
  function primaryLanguage(tag) {
    if (!tag) return '';
    var dash = tag.indexOf('-');
    return dash > 0 ? tag.slice(0, dash) : tag;
  }

  function inject(cfg, rt) {
    if (!isActive(cfg) || !rt || typeof rt.getURL !== 'function') return;
    // 同一个文档只注入一次，避免重复覆盖导致的性能与行为叠加。
    if (document.documentElement.hasAttribute(INJECT_FLAG)) return;

    var el = document.getElementById(CONFIG_ID);
    if (!el) {
      el = document.createElement('script');
      el.id = CONFIG_ID;
      el.type = 'application/json';
      (document.documentElement || document).appendChild(el);
    }
    el.textContent = JSON.stringify(cfg);

    var script = document.createElement('script');
    script.src = rt.getURL('geospoof-page.js');
    script.setAttribute(INJECT_FLAG, '1');
    script.onload = function () {
      if (script.parentNode) script.parentNode.removeChild(script);
    };
    (document.documentElement || document).appendChild(script);
    document.documentElement.setAttribute(INJECT_FLAG, '1');
  }

  var rt = getRuntime();
  if (!rt) return;

  function fromStored(items) {
    var geo = (items && items.geoSpoof) || {};
    var signals = (items && items.signalSpoof) || {};
    var host = '';
    try { host = String(location.hostname || '').toLowerCase(); } catch (e) {}
    if (!inScope(geo, host)) return null;
    var cfg = normalize({
      enabled: geo.enabled === true,
      lat: geo.lat, lng: geo.lng, accuracy: geo.accuracy, tzOffset: geo.tzOffset,
      localeEnabled: signals.localeEnabled === true,
      locale: signals.locale || '',
      workerEnabled: signals.workerEnabled !== false,
      webrtcEnabled: signals.webrtcEnabled === true,
      antiFingerprint: signals.antiFingerprint !== false
    });
    var site = pickSiteLocation(geo, host);
    if (site) {
      cfg.lat = Number(site.lat);
      cfg.lng = Number(site.lng);
      if (site.accuracy != null) cfg.accuracy = Number(site.accuracy);
      cfg.tzOffset = Number(site.tzOffset);
    }
    return cfg;
  }

  // 直接读 chrome.storage.local：每个页面不再发一条消息，不会把 Service Worker
  // 反复唤醒。只有 storage 不可用时才回退到消息。
  var storage = null;
  try { if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) storage = chrome.storage.local; } catch (e) {}
  if (storage) {
    try {
      storage.get(['geoSpoof', 'signalSpoof'], function (items) {
        if (chrome.runtime && chrome.runtime.lastError) return;
        inject(fromStored(items), rt);
      });
      return;
    } catch (e) {}
  }

  if (typeof rt.sendMessage !== 'function') return;
  try {
    var pending = rt.sendMessage({ method: 'getSpoofConfig' }, function (resp) {
      var data = resp && resp.result ? resp.result : resp;
      if (!data) return;
      inject(fromStored({ geoSpoof: data.geo, signalSpoof: data.signals }), rt);
    });
    if (pending && typeof pending.then === 'function') pending.catch(function () {});
  } catch (e) {}
})();
