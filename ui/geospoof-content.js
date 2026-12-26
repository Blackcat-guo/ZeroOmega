'use strict';
/* 位置 / 时区 / 语言伪装：隔离世界 content script。
   负责读配置、解析作用范围（顶层 URL）、选出最具体的每站点位置，
   把结果交给主世界脚本，并在脚本加载成功后向后台回执注入结果。 */
(function (root) {
  var DEF = {
    enabled: false, lat: 0, lng: 0, accuracy: 45, tzOffset: 0,
    localeEnabled: false, locale: '',
    workerEnabled: true, webrtcEnabled: false, antiFingerprint: true
  };
  var CONFIG_ID = 'zeroomega-geo-config';
  var INJECT_FLAG = 'data-zeroomega-geo-injected';

  /* 与 options.coffee normalizeGeoPattern 对齐的常量（GEO §3.2.10 / G13）。 */
  var MAX_PATTERN_LENGTH = 2048;
  var MAX_HOST_LENGTH = 253;
  var MAX_LABEL_LENGTH = 63;

  /* hostKind 分值：精确 `=` > 通配 `*.` > 裸域（apex + 子域）；`*` 仅 Filters 可用。 */
  var HOST_KIND_RANK = { exact: 2, wildcard: 1, domain: 0, any: -1 };

  /* 受限 URL 前缀（GEO §3.1.5）：浏览器内部页 / 扩展页 / 本地文件 / 注入型 URL 一律不注入。 */
  var RESTRICTED_URL_PREFIXES = [
    'about:', 'moz-extension:', 'chrome:', 'chrome-extension:', 'chrome-search:',
    'chrome-untrusted:', 'chrome-devtools:', 'devtools:', 'edge:', 'edge-extension:',
    'resource:', 'view-source:', 'data:', 'blob:', 'filesystem:', 'javascript:',
    'file:', 'safari-extension:', 'opera:', 'brave:', 'vivaldi:'
  ];
  /* 受限域（扩展商店 / 账户 / 支持站点）。命中域本身或其子域即不注入。 */
  var RESTRICTED_HOSTS = [
    'addons.mozilla.org', 'accounts.firefox.com', 'support.mozilla.org',
    'chrome.google.com', 'chromewebstore.google.com',
    'microsoftedge.microsoft.com', 'addons.opera.com'
  ];

  /* 已编译模式缓存：key = 语法模式 + 规范化原文。只新增缓存，不新增轮询。 */
  var compiledPatternCache = new Map();

  function toNum(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : d;
  }

  /* P3-GEO-09：localeMode 三态 off / match / custom。旧数据只有 localeEnabled：
     true → custom，其余 → off。 */
  function normalizeLocaleMode(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    if (raw.localeMode === 'match' || raw.localeMode === 'custom' || raw.localeMode === 'off') return raw.localeMode;
    return raw.localeEnabled === true ? 'custom' : 'off';
  }

  /* P3-GEO-09：match 模式的静态映射表（时区 → 语言）。内容脚本由清单按顺序先行加载
     同世界的 geospoof-locale-map.js；Node 单测里该模块挂在 globalThis 上或直接 require。 */
  function localeMapApi() {
    var api = null;
    try { api = (typeof GeoSpoofLocaleMap !== 'undefined' && GeoSpoofLocaleMap) || null; } catch (e) { api = null; }
    if (!api && typeof require === 'function') {
      try { api = require('./geospoof-locale-map.js'); } catch (e) { api = null; }
    }
    return api || null;
  }

  function resolveMatchLocale(cfg) {
    var api = localeMapApi();
    if (!api || typeof api.resolveLocale !== 'function') return '';
    try { return api.resolveLocale({ timezone: cfg.timezone || '', tzOffset: cfg.tzOffset }) || ''; } catch (e) { return ''; }
  }

  /* E 包（t10）：令牌模块（geospoof-tokens.js）由 manifest 在内容脚本之前加载；
     Node 单测直接 require；缺失时用最小兜底识别令牌族，避免把 geosite:/list: 误当普通模式。 */
  function tokensApi() {
    var api = null;
    try { api = (typeof GeoSpoofTokens !== 'undefined' && GeoSpoofTokens) || null; } catch (e) { api = null; }
    if (!api && typeof require === 'function') {
      try { api = require('./geospoof-tokens.js'); } catch (e) { api = null; }
    }
    return api || null;
  }

  function classifyScopeToken(raw) {
    var api = tokensApi();
    if (api && typeof api.classifyToken === 'function') {
      try { return api.classifyToken(raw); } catch (e) { /* fall through */ }
    }
    if (typeof raw !== 'string') return { ok: false, kind: 'invalid', error: 'INVALID_TOKEN', reason: '令牌必须是字符串' };
    var text = raw.trim();
    if (!text) return { ok: false, kind: 'invalid', error: 'EMPTY_TOKEN', reason: '令牌不能为空' };
    if (/^geosite:/i.test(text)) return { ok: true, kind: 'geosite', token: 'geosite:' + text.slice(8).toLowerCase() };
    var hadPrefix = /^list:/i.test(text);
    if (hadPrefix || /^https?:\/\//i.test(text)) {
      var body = hadPrefix ? text.slice(5).trim() : text;
      if (/^https:\/\//i.test(body) && /\.(?:txt|list|conf|ya?ml)(?:[?#]|$)/i.test(body)) {
        try {
          var u = new URL(body);
          if (u.protocol === 'https:') return { ok: true, kind: 'list', token: 'list:' + u.href, url: u.href };
        } catch (e) {}
      }
      if (hadPrefix) return { ok: false, kind: 'list', error: 'LINK_INVALID', reason: '列表链接无效' };
    }
    return { ok: false, kind: 'pattern', error: 'NOT_TOKEN', reason: '不是令牌' };
  }

  /* 只返回「有效 geosite/list 令牌」的规范串（去重）；非法/普通模式不在此列。 */
  function collectScopeTokens(geo) {
    geo = geo && typeof geo === 'object' ? geo : {};
    var out = [];
    function scan(raw) {
      var c = classifyScopeToken(raw);
      if (c && c.ok === true && (c.kind === 'geosite' || c.kind === 'list') && out.indexOf(c.token) < 0) out.push(c.token);
    }
    if (geo.scopeMode === 'allowlist' || geo.scopeMode === 'denylist') {
      var scope = Array.isArray(geo.scopeList) ? geo.scopeList : [];
      for (var i = 0; i < scope.length; i++) scan(scope[i]);
      var links = Array.isArray(geo.listLinks) ? geo.listLinks : [];
      for (var li = 0; li < links.length; li++) scan(links[li]);
    }
    var sites = Array.isArray(geo.siteLocations) ? geo.siteLocations : [];
    for (var j = 0; j < sites.length; j++) {
      var loc = sites[j];
      var pats = loc && Array.isArray(loc.patterns) ? loc.patterns : [];
      for (var k = 0; k < pats.length; k++) scan(pats[k]);
    }
    return out;
  }

  /* 后台 resolve 回包 → 规范化决策表（key = 规范令牌）。接受数组或对象映射；
     无法识别的条目忽略（调用方按 unavailable 处理）。 */
  function normalizeTokenDecisions(raw) {
    var list = raw;
    if (list && typeof list === 'object' && !Array.isArray(list)) {
      if (Array.isArray(list.tokens)) list = list.tokens;
      else if (list.result && Array.isArray(list.result.tokens)) list = list.result.tokens;
      else if (list.result && list.result.tokens && typeof list.result.tokens === 'object') list = list.result.tokens;
    }
    var map = Object.create(null);
    if (Array.isArray(list)) {
      for (var i = 0; i < list.length; i++) {
        var d = list[i];
        if (d && typeof d === 'object' && typeof d.token === 'string' && d.token) map[d.token] = d;
      }
    } else if (list && typeof list === 'object') {
      for (var key in list) {
        if (!Object.prototype.hasOwnProperty.call(list, key)) continue;
        var v = list[key];
        if (v && typeof v === 'object') {
          var copy = {};
          for (var f in v) copy[f] = v[f];
          if (typeof copy.token !== 'string' || !copy.token) copy.token = key;
          map[key] = copy;
        }
      }
    }
    return map;
  }

  function lookupTokenDecision(decisions, canonical, raw) {
    if (!decisions || typeof decisions !== 'object') return null;
    if (decisions[canonical]) return decisions[canonical];
    if (raw != null && decisions[raw]) return decisions[raw];
    // Map 实例支持
    if (typeof decisions.get === 'function') {
      try {
        var byCanon = decisions.get(canonical);
        if (byCanon) return byCanon;
        if (raw != null) return decisions.get(raw) || null;
      } catch (e) {}
    }
    return null;
  }

  function acceptLanguageFor(cfg) {
    var api = tokensApi();
    if (api && typeof api.acceptLanguageDecision === 'function') {
      try { return api.acceptLanguageDecision(cfg); } catch (e) {}
    }
    var mode = cfg && (cfg.localeMode === 'match' || cfg.localeMode === 'custom' || cfg.localeMode === 'off')
      ? cfg.localeMode : (cfg && cfg.localeEnabled === true ? 'custom' : 'off');
    var locale = cfg && typeof cfg.locale === 'string' ? cfg.locale.trim() : '';
    var enabled = mode !== 'off' && !!(cfg && cfg.localeEnabled === true && locale);
    var value = '';
    if (enabled) {
      var primary = locale.split('-')[0];
      value = primary && primary !== locale ? locale + ',' + primary + ';q=0.9' : locale;
    }
    return { enabled: enabled, mode: enabled ? mode : 'off', locale: enabled ? locale : '', value: value };
  }

  function normalize(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var preserve = raw.preserveGeolocationPrompt;
    return {
      enabled: raw.enabled === true,
      lat: toNum(raw.lat, DEF.lat),
      lng: toNum(raw.lng, DEF.lng),
      accuracy: toNum(raw.accuracy, DEF.accuracy),
      tzOffset: toNum(raw.tzOffset, DEF.tzOffset),
      localeEnabled: raw.localeEnabled === true,
      localeMode: normalizeLocaleMode(raw),
      timezone: typeof raw.timezone === 'string' ? raw.timezone.trim() : '',
      locale: typeof raw.locale === 'string' ? raw.locale : '',
      workerEnabled: raw.workerEnabled !== false,
      webrtcEnabled: raw.webrtcEnabled === true,
      antiFingerprint: raw.antiFingerprint !== false,
      preserveGeolocationPrompt: preserve === true,
      /* 每站点位置的显示名（P1-GEO-11 label 透传）；无站点命中时为空串。 */
      label: typeof raw.label === 'string' ? raw.label : '',
      siteLocationId: typeof raw.siteLocationId === 'string' ? raw.siteLocationId : '',
      /* P2-GEO-01：引擎级时区模式（debuggerModeEnabled）下，页面自行比对引擎时区与载荷时区。 */
      engineTimezone: raw.engineTimezone === true,
      /* P3-GEO-01：精度与位置随机化设置透传给页面，由页面按确定性算法解析。
         未保存过的新字段保持 null/缺省，兼容旧配置与旧测试。 */
      accuracySetting: raw.accuracySetting && typeof raw.accuracySetting === 'object' ? raw.accuracySetting : null,
      accuracySeed: toNum(raw.accuracySeed, 0) >>> 0,
      precisionSeed: toNum(raw.precisionSeed, 0) >>> 0,
      locationPrecision: raw.locationPrecision && typeof raw.locationPrecision === 'object' ? raw.locationPrecision : null,
      precisionCadence: typeof raw.precisionCadence === 'string' ? raw.precisionCadence : 'never',
      precisionSessionId: typeof raw.precisionSessionId === 'string' ? raw.precisionSessionId : ''
    };
  }

  /* P3-GEO-07/GEO 7.3：位置、语言或 WebRTC 任一开启都要注入（WebRTC-only 也要包装）。 */
  function isActive(cfg) {
    return !!(cfg && (cfg.enabled === true || cfg.localeEnabled === true || cfg.webrtcEnabled === true));
  }

  /* v2 性能：原始存储项是否可能激活（与 resolveConfigDetailed 的归一化口径一致，不读作用域/令牌）。
     位置、语言、WebRTC 全关时最终 cfg 必为 null；内容脚本据此在 storage 回包后立即返回：
     不解析顶层 URL、不发 geoSpoofTopUrl / geoSpoofResolveScope、不注入 relay/page。 */
  function isRawActive(geo, signals) {
    geo = geo && typeof geo === 'object' ? geo : {};
    signals = signals && typeof signals === 'object' ? signals : {};
    return geo.enabled === true || normalizeLocaleMode(signals) !== 'off' || signals.webrtcEnabled === true;
  }

  /* ======================= 模式解析 / 编译（GEO §3.2） ======================= */

  function patternFail(reason) {
    return { ok: false, reason: reason };
  }

  /* 把通配路径 /app/* 编译成锚定正则；`*` 匹配任意字符（含 `/`）。 */
  function pathToRegExp(path) {
    var out = '';
    for (var i = 0; i < path.length; i++) {
      var ch = path.charAt(i);
      if (ch === '*') out += '.*';
      else if ('\\^$.*+?()[]{}|/'.indexOf(ch) >= 0) out += '\\' + ch;
      else out += ch;
    }
    try { return new RegExp('^' + out + '$'); } catch (e) { return null; }
  }

  function parsePatternText(text, allowPath, allowBareStar) {
    if (text.length > MAX_PATTERN_LENGTH) return patternFail('匹配模式过长（最多 ' + MAX_PATTERN_LENGTH + ' 个字符）');
    if (/[\s\u0000-\u001f]/.test(text)) return patternFail('匹配模式不能包含空白或控制字符');
    if (/[?#]/.test(text)) return patternFail('匹配模式不支持查询参数（?）或片段（#）');
    if (/[\^$()\[\]{}|\\]/.test(text)) return patternFail('匹配模式不支持正则表达式语法');

    var scheme = '';
    var rest = text;
    var schemeMatch = /^(\*|https?):\/\//i.exec(text);
    if (schemeMatch) {
      scheme = schemeMatch[1].toLowerCase();
      rest = text.slice(schemeMatch[0].length);
    } else if (text.indexOf('://') >= 0) {
      return patternFail('仅支持 http、https 或 * 协议');
    }

    var path = '';
    var slash = rest.indexOf('/');
    if (slash >= 0) {
      if (!allowPath) return patternFail('每站点位置的匹配模式不支持路径');
      path = rest.slice(slash);
      rest = rest.slice(0, slash);
    }

    var hostPort = rest;
    if (!hostPort) return patternFail('缺少主机名');
    var port = '';
    var colon = hostPort.lastIndexOf(':');
    if (colon >= 0) {
      if (hostPort.indexOf(':') !== colon) return patternFail('不支持 IPv6 地址');
      var portStr = hostPort.slice(colon + 1);
      hostPort = hostPort.slice(0, colon);
      if (!/^[0-9]{1,5}$/.test(portStr)) return patternFail('端口需为 1 ~ 65535 的整数');
      var portNum = parseInt(portStr, 10);
      if (!(portNum >= 1 && portNum <= 65535)) return patternFail('端口需为 1 ~ 65535 的整数');
      port = String(portNum);
    }
    if (!hostPort) return patternFail('缺少主机名');
    if (hostPort.indexOf('[') >= 0 || hostPort.indexOf(']') >= 0) return patternFail('不支持 IPv6 地址');

    var host;
    try { host = hostPort.normalize('NFC').toLowerCase().replace(/\.$/, ''); }
    catch (e) { host = hostPort.toLowerCase().replace(/\.$/, ''); }
    if (!host) return patternFail('缺少主机名');

    var hostKind = 'domain';
    var wildcard = '';
    var base = '';

    if (host === '*') {
      if (!allowBareStar) return patternFail('每站点位置的匹配模式不支持裸 * 通配');
      hostKind = 'any';
      wildcard = '*';
    } else {
      if (host.indexOf('*') >= 0) {
        if (host.slice(0, 2) === '*.') {
          wildcard = '*.';
          host = host.slice(2);
          hostKind = 'wildcard';
        } else {
          return patternFail('通配符只能作为最左侧的 *. 标签使用');
        }
        if (!host) return patternFail('缺少主机名');
        if (host.indexOf('*') >= 0) return patternFail('通配符只能位于最左侧标签');
      } else if (host.charAt(0) === '=') {
        wildcard = '=';
        host = host.slice(1);
        hostKind = 'exact';
        if (!host) return patternFail('缺少主机名');
        if (host.indexOf('*') >= 0) return patternFail('通配符只能位于最左侧标签');
      } else {
        if (host.indexOf('*') >= 0) return patternFail('通配符只能位于最左侧标签');
        hostKind = 'domain';
      }
      base = host;
      /* IDN：Unicode 主机转 punycode（与 options 的 new URL 归一一致）。 */
      if (/[^\x00-\x7f]/.test(base)) {
        try {
          base = new URL('http://' + base + '/').hostname.replace(/\.$/, '');
        } catch (e) {
          return patternFail('域名格式不正确：' + host);
        }
        if (!base) return patternFail('域名格式不正确：' + host);
      }
      if (base.length > MAX_HOST_LENGTH) return patternFail('域名过长（最多 ' + MAX_HOST_LENGTH + ' 个字符）');
      var labels = base.split('.');
      for (var i = 0; i < labels.length; i++) {
        var label = labels[i];
        if (!label.length) return patternFail('域名标签不能为空');
        if (label.length > MAX_LABEL_LENGTH) return patternFail('域名标签过长（最多 ' + MAX_LABEL_LENGTH + ' 个字符）');
        if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return patternFail('域名格式不正确：' + host);
      }
    }

    var hostCanonical = hostKind === 'any' ? '*' : wildcard + base;
    var canonical = (scheme ? scheme + '://' : '') + hostCanonical + (port ? ':' + port : '') + path;

    /* URLPattern 四组件（GEO §3.2.12）。缺省协议只允许 http/https；缺省端口任意；缺省路径任意。 */
    var protocolPattern = scheme === '' ? '(http|https)' : (scheme === '*' ? '*' : scheme);
    var hostnamePattern;
    if (hostKind === 'any') hostnamePattern = '*';
    else if (hostKind === 'exact') hostnamePattern = base;
    else if (hostKind === 'wildcard') hostnamePattern = '*.' + base;
    else hostnamePattern = '{*.}?' + base;
    var components = {
      protocol: protocolPattern,
      hostname: hostnamePattern,
      port: port || '*',
      pathname: path || '*'
    };

    var urlPattern = null;
    var urlPatterns = [];
    if (typeof URLPattern === 'function') {
      try {
        if (hostKind === 'domain') {
          /* 裸域名 = apex + 任意子域：拆成两条 URLPattern，避免依赖可选组语法。 */
          var apexPattern = new URLPattern({
            protocol: protocolPattern, hostname: base, port: components.port, pathname: components.pathname
          });
          var subPattern = new URLPattern({
            protocol: protocolPattern, hostname: '*.' + base, port: components.port, pathname: components.pathname
          });
          urlPatterns = [apexPattern, subPattern];
          urlPattern = apexPattern;
        } else {
          urlPattern = new URLPattern(components);
          urlPatterns = [urlPattern];
        }
      } catch (e) {
        urlPattern = null;
        urlPatterns = [];
      }
    }

    var compiled = {
      ok: true,
      pattern: canonical,
      hostKind: hostKind,
      hostKindRank: HOST_KIND_RANK[hostKind],
      host: hostKind === 'any' ? '*' : base,
      labels: hostKind === 'any' ? 0 : base.split('.').length,
      scheme: scheme,
      schemeExplicit: scheme ? 1 : 0,
      port: port,
      portExplicit: port ? 1 : 0,
      path: path,
      pathRegex: path ? pathToRegExp(path) : null,
      typed: true,
      entries: 1,
      components: components,
      urlPattern: urlPattern,
      urlPatterns: urlPatterns
    };
    return compiled;
  }

  /* 编译匹配模式。opts.allowPath / opts.allowBareStar：
     Filters（作用范围）允许路径与裸 `*`；每站点位置两者都不允许。 */
  function compilePattern(raw, opts) {
    opts = opts || {};
    var allowPath = opts.allowPath === true;
    var allowBareStar = opts.allowBareStar === true;
    if (typeof raw !== 'string') return patternFail('匹配模式不能为空');
    var text = raw.trim();
    if (!text) return patternFail('匹配模式不能为空');
    var cacheKey = (allowPath ? 'p' : 'n') + (allowBareStar ? 'b' : 'n') + '\n' + text;
    if (compiledPatternCache.has(cacheKey)) return compiledPatternCache.get(cacheKey);
    var result = parsePatternText(text, allowPath, allowBareStar);
    compiledPatternCache.set(cacheKey, result);
    return result;
  }

  function clearCompiledPatternCache() {
    compiledPatternCache.clear();
  }

  /* ======================= URL 目标解析 ======================= */

  function normalizeTargetHost(host) {
    if (typeof host !== 'string') return '';
    var h = host.trim();
    if (!h) return '';
    if (h.indexOf(':') >= 0 || /[\[\]]/.test(h)) return h.toLowerCase();
    try { h = h.normalize('NFC').toLowerCase(); } catch (e) { h = h.toLowerCase(); }
    h = h.replace(/\.$/, '');
    if (/[^\x00-\x7f]/.test(h)) {
      try { h = new URL('http://' + h + '/').hostname.replace(/\.$/, ''); }
      catch (e) { return ''; }
    }
    return h;
  }

  /* 接受完整 URL、裸主机（host[:port][/path]）或 {protocol,hostname,port,pathname}。
     返回 {full, url, protocol, hostname, port, pathname} 或 null。 */
  function parseTarget(target) {
    if (target && typeof target === 'object') {
      if (typeof target.href === 'string' && target.hostname == null) return parseTarget(target.href);
      if (typeof target.url === 'string' && target.hostname == null) return parseTarget(target.url);
      var oh = target.hostname != null ? target.hostname : target.host;
      var oHost = normalizeTargetHost(oh == null ? '' : String(oh));
      if (!oHost) return null;
      var oPort = target.port == null ? '' : String(target.port);
      return {
        full: false,
        url: '',
        protocol: String(target.protocol || '').toLowerCase(),
        hostname: oHost,
        port: oPort,
        pathname: target.pathname == null ? undefined : String(target.pathname)
      };
    }
    if (typeof target !== 'string') return null;
    var s = target.trim();
    if (!s) return null;
    /* 只有带 `://` 的才按完整 URL 解析；`example.com:8443` 是主机:端口而不是 scheme。 */
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
      var u;
      try { u = new URL(s); } catch (e) { return null; }
      var uh = normalizeTargetHost(u.hostname);
      if (!uh) return null;
      return {
        full: true,
        url: s,
        protocol: u.protocol.toLowerCase(),
        hostname: uh,
        port: u.port || '',
        pathname: u.pathname || '/'
      };
    }
    var rest = s;
    var pathname;
    var slash = rest.indexOf('/');
    if (slash >= 0) {
      pathname = rest.slice(slash);
      rest = rest.slice(0, slash);
    }
    var port = '';
    var colon = rest.lastIndexOf(':');
    if (colon >= 0 && /^[0-9]+$/.test(rest.slice(colon + 1))) {
      port = rest.slice(colon + 1);
      rest = rest.slice(0, colon);
    }
    var host = normalizeTargetHost(rest);
    if (!host) return null;
    return { full: false, url: '', protocol: '', hostname: host, port: port, pathname: pathname };
  }

  function defaultPort(protocol) {
    if (protocol === 'http:') return '80';
    if (protocol === 'https:') return '443';
    return '';
  }

  function protocolAllows(compiled, target) {
    var p = target.protocol || '';
    if (!p) return true; /* 仅主机名目标：协议未知，不据此拒绝 */
    if (p.charAt(p.length - 1) !== ':') p += ':';
    if (compiled.scheme === '*') return true;
    if (compiled.scheme === '') return p === 'http:' || p === 'https:';
    return p === compiled.scheme + ':';
  }

  function hostAllows(compiled, host) {
    if (compiled.hostKind === 'any') return !!host;
    var base = compiled.host;
    if (!base) return false;
    if (compiled.hostKind === 'exact') return host === base;
    if (compiled.hostKind === 'wildcard') {
      return host.length > base.length + 1 && host.slice(-(base.length + 1)) === '.' + base;
    }
    if (compiled.hostKind === 'domain') {
      return host === base || (host.length > base.length && host.slice(-(base.length + 1)) === '.' + base);
    }
    return false;
  }

  /* 在已解析目标上执行已编译模式。优先用 URLPattern（四组件）；无 URLPattern 或
     目标是裸主机时用等价的四组件手工匹配器兜底。 */
  function matchCompiled(compiled, target) {
    if (!compiled || compiled.ok !== true || !target) return false;
    if (target.full && compiled.urlPatterns && compiled.urlPatterns.length) {
      for (var u = 0; u < compiled.urlPatterns.length; u++) {
        try {
          if (compiled.urlPatterns[u].test(target.url)) return true;
        } catch (e) {}
      }
      /* URLPattern 未命中时不直接返回 false：协议为通配组且显式写了默认端口
         （如 example.com:443 对 https://example.com/）时 URLPattern 比较规范化后的空端口，
         会漏判；继续走按有效端口计算的手工四组件匹配器兜底。 */
    }
    if (!protocolAllows(compiled, target)) return false;
    if (!hostAllows(compiled, target.hostname || '')) return false;
    if (compiled.port) {
      var eff = target.port || defaultPort(target.protocol || '');
      if (eff !== compiled.port) return false;
    }
    if (compiled.path) {
      if (target.pathname == null) return false;
      if (!compiled.pathRegex || !compiled.pathRegex.test(target.pathname)) return false;
    }
    return true;
  }

  /* Filters / 兼容入口：pattern 可为 `*`、scheme、:port、/path、IDN 等完整语法。
     target 可为完整 URL 或裸主机名。非法 pattern 内联拒绝（返回 false）。 */
  function hostMatches(pattern, target) {
    var compiled = compilePattern(pattern, { allowPath: true, allowBareStar: true });
    if (!compiled.ok) return false;
    var parsed = parseTarget(target);
    if (!parsed) return false;
    return matchCompiled(compiled, parsed);
  }

  /* ======================= 每站点位置优先级（GEO §3.5） ======================= */

  function makeCandidate(loc, compiled, index) {
    return {
      location: loc,
      pattern: compiled,
      typed: compiled.typed === false ? 0 : 1,
      labels: toNum(compiled.labels, 0),
      hostKind: toNum(compiled.hostKindRank, 0),
      scheme: compiled.schemeExplicit ? 1 : 0,
      port: compiled.portExplicit ? 1 : 0,
      entries: toNum(compiled.entries, 1) > 0 ? toNum(compiled.entries, 1) : 1,
      updatedAt: toNum(loc.updatedAt, 0),
      id: String(loc.id == null ? ('loc-' + index) : loc.id)
    };
  }

  /* 显式 6 级比较器：返回 <0 表示 a 更具体（a 胜）。级别：
     ① typed 胜 group/list；② 组内条目少者胜；
     ③ labels 多者胜；④ hostKind（= > *. > 裸域）；⑤ 显式 scheme 胜；⑥ 显式 port 胜；
     平局：updatedAt 大者胜 → id 字典序小者胜（与列表顺序无关）。 */
  function compareSiteLocation(a, b) {
    a = a || {};
    b = b || {};
    var aTyped = toNum(a.typed, 1) ? 1 : 0;
    var bTyped = toNum(b.typed, 1) ? 1 : 0;
    if (aTyped !== bTyped) return aTyped > bTyped ? -1 : 1;

    var aEntries = toNum(a.entries, 1);
    var bEntries = toNum(b.entries, 1);
    if (aEntries !== bEntries) return aEntries < bEntries ? -1 : 1;

    var aLabels = toNum(a.labels, 0);
    var bLabels = toNum(b.labels, 0);
    if (aLabels !== bLabels) return aLabels > bLabels ? -1 : 1;

    var aHost = toNum(a.hostKind, 0);
    var bHost = toNum(b.hostKind, 0);
    if (aHost !== bHost) return aHost > bHost ? -1 : 1;

    var aScheme = toNum(a.scheme, 0);
    var bScheme = toNum(b.scheme, 0);
    if (aScheme !== bScheme) return aScheme > bScheme ? -1 : 1;

    var aPort = toNum(a.port, 0);
    var bPort = toNum(b.port, 0);
    if (aPort !== bPort) return aPort > bPort ? -1 : 1;

    var aUpdated = toNum(a.updatedAt, 0);
    var bUpdated = toNum(b.updatedAt, 0);
    if (aUpdated !== bUpdated) return aUpdated > bUpdated ? -1 : 1;

    var aId = String(a.id == null ? '' : a.id);
    var bId = String(b.id == null ? '' : b.id);
    if (aId !== bId) return aId < bId ? -1 : 1;
    return 0;
  }

  /* 选出 target（顶层 URL）命中的最具体站点位置。站点模式不允许路径 / 裸 `*`。
     返回候选 {location, pattern, typed, labels, hostKind, scheme, port, entries, updatedAt, id} 或 null。 */
  function makeTokenCandidate(loc, tok, entries, index) {
    var n = toNum(entries, 1);
    if (!(n > 0)) n = 1;
    return {
      location: loc,
      pattern: { ok: true, token: tok.token, kind: tok.kind, typed: false, entries: n },
      token: tok.token,
      kind: tok.kind,
      typed: 0,
      labels: 0,
      hostKind: 0,
      scheme: 0,
      port: 0,
      entries: n,
      updatedAt: toNum(loc.updatedAt, 0),
      id: String(loc.id == null ? ('loc-' + index) : loc.id)
    };
  }

  /* 选出 target（顶层 URL）命中的最具体站点位置。普通模式不允许路径 / 裸 `*`；
     geosite:/list: 令牌由后台 resolve 的 decisions 判定（typed=0，entries=组/列表条目数）。
     decisions 省略时令牌一律不命中并记入 unknownTokens。
     返回 {candidate, unknownTokens}；公开的 pickSiteLocation 只返回 candidate。 */
  function pickSiteLocationDetailed(geo, target, decisions) {
    var list = geo && Array.isArray(geo.siteLocations) ? geo.siteLocations : [];
    var parsed = parseTarget(target);
    var unknown = [];
    if (!parsed) return { candidate: null, unknownTokens: unknown };
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var loc = list[i];
      if (!loc || typeof loc !== 'object') continue;
      var pats = Array.isArray(loc.patterns) ? loc.patterns : [];
      for (var j = 0; j < pats.length; j++) {
        var raw = pats[j];
        var tok = classifyScopeToken(raw);
        if (tok && (tok.kind === 'geosite' || tok.kind === 'list')) {
          if (tok.ok !== true) { unknown.push(typeof raw === 'string' ? raw.trim() : String(raw)); continue; }
          var d = lookupTokenDecision(decisions, tok.token, typeof raw === 'string' ? raw.trim() : raw);
          if (!d) { unknown.push(tok.token); continue; }
          if (d.unavailable === true) { unknown.push(tok.token); continue; }
          if (d.matched !== true) continue;
          var tcand = makeTokenCandidate(loc, tok, d.entries, i);
          if (!best || compareSiteLocation(tcand, best) < 0) best = tcand;
          continue;
        }
        var compiled = compilePattern(raw, { allowPath: false, allowBareStar: false });
        if (!compiled.ok) continue;
        if (!matchCompiled(compiled, parsed)) continue;
        var cand = makeCandidate(loc, compiled, i);
        if (!best || compareSiteLocation(cand, best) < 0) best = cand;
      }
    }
    return { candidate: best, unknownTokens: uniqueStrings(unknown) };
  }

  function pickSiteLocation(geo, target, decisions) {
    return pickSiteLocationDetailed(geo, target, decisions).candidate;
  }

  function uniqueStrings(list) {
    var out = [];
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (typeof s === 'string' && s && out.indexOf(s) < 0) out.push(s);
    }
    return out;
  }

  /* ======================= 作用范围 / 受限 URL（GEO §3.1） ======================= */

  /* 单条作用域模式求值：geosite:/list: 令牌看后台 decisions；普通模式走本地编译。
     返回 {hit, unknown?, token?, error?}。 */
  function scopePatternDecision(raw, target, decisions) {
    if (typeof raw !== 'string') return { hit: false };
    var text = raw.trim();
    if (!text) return { hit: false };
    var tok = classifyScopeToken(text);
    if (tok && (tok.kind === 'geosite' || tok.kind === 'list')) {
      if (tok.ok !== true) return { hit: false, unknown: true, token: text, error: tok.error };
      var d = lookupTokenDecision(decisions, tok.token, text);
      if (!d || d.unavailable === true) {
        return { hit: false, unknown: true, token: tok.token, error: (d && d.error) || 'UNAVAILABLE' };
      }
      return { hit: d.matched === true, token: tok.token, error: d.error || null };
    }
    return { hit: hostMatches(text, target) };
  }

  /* 返回 {inScope, unknownTokens}：未知/下载失败的令牌按「不命中」处理并记入 unknownTokens。 */
  function evaluateScope(geo, target, decisions) {
    var mode = geo && geo.scopeMode;
    var unknown = [];
    if (mode !== 'allowlist' && mode !== 'denylist') return { inScope: true, unknownTokens: unknown };
    var entries = [];
    var list = geo && Array.isArray(geo.scopeList) ? geo.scopeList : [];
    for (var i = 0; i < list.length; i++) entries.push(list[i]);
    /* 与后台 evaluateScope 对齐：allowlist/denylist 时 listLinks 也作为范围条目。 */
    var links = geo && Array.isArray(geo.listLinks) ? geo.listLinks : [];
    for (var k = 0; k < links.length; k++) entries.push(links[k]);
    var hit = false;
    for (var j = 0; j < entries.length; j++) {
      var res = scopePatternDecision(entries[j], target, decisions);
      if (res.unknown) unknown.push(res.token);
      if (res.hit) hit = true;
    }
    return { inScope: mode === 'allowlist' ? hit : !hit, unknownTokens: uniqueStrings(unknown) };
  }

  function inScope(geo, target, decisions) {
    return evaluateScope(geo, target, decisions).inScope;
  }

  /* 受限 URL：前缀（about:/chrome:/chrome-extension:/file:/data:/blob:…）或受限域。
     无法解析的 URL 视为受限（不注入）。file: 同样受限。 */
  function isRestrictedUrl(url) {
    if (typeof url !== 'string') return true;
    var s = url.trim();
    if (!s) return true;
    var lower = s.toLowerCase();
    for (var i = 0; i < RESTRICTED_URL_PREFIXES.length; i++) {
      if (lower.indexOf(RESTRICTED_URL_PREFIXES[i]) === 0) return true;
    }
    var u;
    try { u = new URL(s); } catch (e) { return true; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
    var host = normalizeTargetHost(u.hostname);
    if (!host) return true;
    for (var j = 0; j < RESTRICTED_HOSTS.length; j++) {
      var r = RESTRICTED_HOSTS[j];
      if (host === r || (host.length > r.length && host.slice(-(r.length + 1)) === '.' + r)) return true;
    }
    return false;
  }

  /* ======================= 解析顺序（GEO §3.5.4） ======================= */

  /* 纯函数：总开关 → 受限 URL → Filters → 最具体 site location → （逐页变换交给 page.js）。
     任一步不通过返回 null；通过返回规范化后的注入配置。
     decisions 为后台 geoSpoofResolveScope 的令牌决策表（可选）；缺省时令牌不命中并记 unknownToken。 */
  function resolveConfig(geo, signals, topUrl, runtime, decisions) {
    return resolveConfigDetailed(geo, signals, topUrl, runtime, decisions).cfg;
  }

  function resolveConfigDetailed(geo, signals, topUrl, runtime, decisions) {
    geo = geo && typeof geo === 'object' ? geo : {};
    signals = signals && typeof signals === 'object' ? signals : {};

    var preserve = signals.preserveGeolocationPrompt;
    if (preserve == null) preserve = geo.preserveGeolocationPrompt;

    var localeMode = normalizeLocaleMode(signals);
    var cfg = normalize({
      enabled: geo.enabled === true,
      lat: geo.lat, lng: geo.lng, accuracy: geo.accuracy, tzOffset: geo.tzOffset,
      localeEnabled: localeMode !== 'off',
      localeMode: localeMode,
      timezone: geo.timezone,
      locale: signals.locale || '',
      workerEnabled: signals.workerEnabled !== false,
      webrtcEnabled: signals.webrtcEnabled === true,
      antiFingerprint: signals.antiFingerprint !== false,
      preserveGeolocationPrompt: preserve === true,
      engineTimezone: geo.debuggerModeEnabled === true,
      accuracySetting: geo.accuracySetting,
      accuracySeed: geo.accuracySeed,
      precisionSeed: geo.precisionSeed,
      locationPrecision: geo.locationPrecision,
      precisionCadence: geo.precisionCadence,
      precisionSessionId: runtime && runtime.sessionId != null ? String(runtime.sessionId) : ''
    });

    /* ① 总开关：位置伪装、语言伪装或 WebRTC 任一开启才注入。 */
    if (!isActive(cfg)) return { cfg: null, unknownTokens: [] };
    /* ② 受限 URL：顶层页面受限时，tab 内任何 frame 都不注入。 */
    if (isRestrictedUrl(topUrl)) return { cfg: null, unknownTokens: [] };
    /* ③ Filters：按标签页顶层 URL 判定 allowlist / denylist（含 geosite:/list: 令牌）。 */
    var scopeResult = evaluateScope(geo, topUrl, decisions);
    var unknown = scopeResult.unknownTokens.slice();
    if (!scopeResult.inScope) return { cfg: null, unknownTokens: unknown };
    /* ④ 最具体的每站点位置：只替换 location / timezone / label，其余仍为全局值。 */
    var picked = pickSiteLocationDetailed(geo, topUrl, decisions);
    unknown = uniqueStrings(unknown.concat(picked.unknownTokens));
    if (picked.candidate) applySiteLocation(cfg, picked.candidate);
    /* ④b P3-GEO-09：match 模式在站点时区应用之后再推语言 —— 每站点位置时区不同，
       两个站点看到的 navigator.language 也就不同。推不出语言时保持不改写（清空 locale）。 */
    if (cfg.localeMode === 'match') {
      var matched = resolveMatchLocale(cfg);
      cfg.locale = matched || '';
      cfg.localeEnabled = !!matched;
      // 推不出语言且位置伪装与 WebRTC 也都关着：整体不激活、不注入。
      if (!cfg.enabled && !cfg.localeEnabled && !cfg.webrtcEnabled) return { cfg: null, unknownTokens: unknown };
    }
    /* ⑤ 逐页变换：在 geospoof-page.js 主世界脚本内按 cfg 执行。 */
    return { cfg: cfg, unknownTokens: unknown };
  }

  function applySiteLocation(cfg, cand) {
    var loc = cand && cand.location ? cand.location : cand;
    if (!loc || typeof loc !== 'object') return cfg;
    if (loc.lat != null) { var lat = Number(loc.lat); if (isFinite(lat)) cfg.lat = lat; }
    if (loc.lng != null) { var lng = Number(loc.lng); if (isFinite(lng)) cfg.lng = lng; }
    if (loc.accuracy != null) { var acc = Number(loc.accuracy); if (isFinite(acc)) cfg.accuracy = acc; }
    if (loc.tzOffset != null) { var tz = Number(loc.tzOffset); if (isFinite(tz)) cfg.tzOffset = tz; }
    var tzName = (typeof loc.timezone === 'string' && loc.timezone.trim()) ? loc.timezone.trim()
      : ((cand && typeof cand.timezone === 'string' && cand.timezone.trim()) ? cand.timezone.trim() : '');
    if (tzName) cfg.timezone = tzName;
    cfg.label = typeof loc.label === 'string' ? loc.label : '';
    if (cand && cand.id != null) cfg.siteLocationId = String(cand.id);
    else if (loc.id != null) cfg.siteLocationId = String(loc.id);
    else cfg.siteLocationId = '';
    return cfg;
  }

  function fromStored(items, topUrl) {
    var geo = (items && items.geoSpoof) || {};
    var signals = (items && items.signalSpoof) || {};
    return resolveConfig(geo, signals, topUrl);
  }

  /* ======================= 顶层 URL 解析 / 注入 ======================= */

  function extractTopUrl(resp) {
    if (!resp) return '';
    if (typeof resp === 'string') return resp;
    if (typeof resp.result === 'string') return resp.result;
    if (resp.result && typeof resp.result.url === 'string') return resp.result.url;
    if (resp.result && typeof resp.result.topUrl === 'string') return resp.result.topUrl;
    if (typeof resp.url === 'string') return resp.url;
    if (typeof resp.topUrl === 'string') return resp.topUrl;
    return '';
  }

  /* 顶层 frame：location.href；同源 iframe：window.top.location.href；
     跨源 iframe：向后台发 geoSpoofTopUrl 取 sender.tab.url（由 chrome-core 实现），
     后台不可用 / 无应答时回退到当前 frame 的 location.href。 */
  function resolveTopUrl(rt, win, loc, cb) {
    var frameUrl = '';
    try { frameUrl = loc && loc.href != null ? String(loc.href) : ''; } catch (e) {}
    var isTop = false;
    try { isTop = !!(win && win.top === win); } catch (e) { isTop = false; }
    if (isTop) { cb(frameUrl, 'self'); return; }
    try {
      var topHref = win && win.top && win.top.location ? win.top.location.href : '';
      if (typeof topHref === 'string' && topHref) { cb(topHref, 'top'); return; }
    } catch (e) {}
    if (!rt || typeof rt.sendMessage !== 'function') { cb(frameUrl, 'frame-fallback'); return; }
    var done = false;
    function finish(url) {
      if (done) return;
      done = true;
      if (typeof url === 'string' && url) cb(url, 'background');
      else cb(frameUrl, 'frame-fallback');
    }
    try {
      var pending = rt.sendMessage({ method: 'geoSpoofTopUrl' }, function (resp) {
        // 读取 lastError 以消费通道关闭/无接收端，否则浏览器报 Unchecked runtime.lastError。
        try { if (rt.lastError || (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError)) { finish(null); return; } } catch (e) {}
        finish(extractTopUrl(resp));
      });
      if (pending && typeof pending.then === 'function') {
        pending.then(function (resp) { finish(extractTopUrl(resp)); }, function () { finish(''); });
      }
    } catch (e) { finish(''); }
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

  /* 回执类消息是 fire-and-forget：回调里必须读取 lastError 消费通道关闭，
     否则 Chrome 会在扩展错误页记录 Unchecked runtime.lastError。 */
  function sendQuietMessage(rt, msg) {
    try {
      var p = rt.sendMessage(msg, function () {
        try { if (rt.lastError) { /* consume */ } } catch (e) {}
      });
      if (p && typeof p.then === 'function') p.then(function () {}, function () {});
    } catch (e) {}
  }

  function sendInjected(rt, cfg, meta) {
    if (!rt || typeof rt.sendMessage !== 'function') return;
    var msg = { method: 'geoSpoofInjected', noReply: true };
    if (cfg && typeof cfg.label === 'string' && cfg.label) msg.label = cfg.label;
    if (cfg && cfg.siteLocationId) msg.siteLocationId = cfg.siteLocationId;
    if (meta && Array.isArray(meta.unknownTokens) && meta.unknownTokens.length) msg.reason = 'unknownToken';
    /* GEO 5.4 / G6：match 模式的语言由内容脚本逐页解析（站点时区/全局时区），
       经回执交给后台按 tab 下发 Accept-Language 会话规则；custom/off 沿用后台全局规则 9001。 */
    if (cfg && cfg.localeMode === 'match') {
      var al = acceptLanguageFor(cfg);
      msg.acceptLanguage = {
        mode: al.enabled ? 'match' : 'off',
        locale: al.enabled ? al.locale : '',
        value: al.enabled ? al.value : ''
      };
    }
    sendQuietMessage(rt, msg);
  }

  /* 热更新（已注入文档）：只同步 Accept-Language 决策，不算作新注入；
     后台据此更新/移除该 tab 的会话规则而不重复记注入回执。 */
  function sendAcceptLanguageUpdate(rt, cfg) {
    if (!rt || typeof rt.sendMessage !== 'function') return;
    var al = cfg ? acceptLanguageFor(cfg) : { enabled: false, locale: '', value: '' };
    var enabled = !!(cfg && cfg.localeMode === 'match' && al.enabled);
    var msg = {
      method: 'geoSpoofInjected',
      noReply: true,
      update: true,
      acceptLanguage: { mode: enabled ? 'match' : 'off', locale: enabled ? al.locale : '', value: enabled ? al.value : '' }
    };
    sendQuietMessage(rt, msg);
  }

  /* P3-GEO-04：仅在原始配置可能激活时按需给页面装 Worker relay（v2 性能：关闭状态零主世界注入）。 */
  function injectWorkerRelay(rt) {
    try {
      if (!rt || typeof rt.getURL !== 'function') return false;
      // 仅真实文档（document_start 时 readyState === 'loading'）才挂中继 <script>；
      // 精简测试桩没有 readyState 时保持原有注入计数（config + page）不变。
      if (typeof document.readyState !== 'string') return false;
      var docEl = document.documentElement || document;
      if (!docEl || typeof docEl.appendChild !== 'function') return false;
      var flag = 'data-geospoof-relay-injected';
      if (typeof docEl.hasAttribute === 'function' && docEl.hasAttribute(flag)) return false;
      var s = document.createElement('script');
      s.src = rt.getURL('geospoof-worker-relay.js');
      s.setAttribute(flag, '1');
      try { s.async = false; } catch (e) {}
      s.onload = function () {
        try { if (s.parentNode && typeof s.parentNode.removeChild === 'function') s.parentNode.removeChild(s); } catch (e) {}
      };
      docEl.appendChild(s);
      /* 幂等旗标同时写在文档根上，重复调用 injectWorkerRelay 不再追加第二份中继。 */
      if (typeof docEl.setAttribute === 'function') docEl.setAttribute(flag, '1');
      return true;
    } catch (e) { return false; }
  }
  function abortWorkerRelay() {
    try {
      if (typeof window.dispatchEvent !== 'function') return;
      var ev = null;
      try { ev = new CustomEvent('zo-geo-relay-abort'); } catch (e) {}
      if (!ev && typeof Event === 'function') ev = new Event('zo-geo-relay-abort');
      if (ev) window.dispatchEvent(ev);
    } catch (e) {}
  }

  function findConfigElement() {
    return typeof document.getElementById === 'function' ? document.getElementById(CONFIG_ID) : null;
  }

  function createConfigElement(docEl) {
    var el = document.createElement('script');
    el.id = CONFIG_ID;
    el.type = 'application/json';
    docEl.appendChild(el);
    return el;
  }

  /* 通知主世界页面脚本重读配置（与 geo-inject 约定：document 上冒泡的 CustomEvent 'geospoof:config'）。 */
  function dispatchConfigEvent(cfg) {
    if (!document || typeof document.dispatchEvent !== 'function') return;
    var ev = null;
    try { if (typeof CustomEvent === 'function') ev = new CustomEvent('geospoof:config', { detail: { cfg: cfg } }); } catch (e) { ev = null; }
    if (!ev) {
      try { if (typeof Event === 'function') ev = new Event('geospoof:config'); } catch (e) { ev = null; }
    }
    try {
      if (ev) document.dispatchEvent(ev);
      else document.dispatchEvent({ type: 'geospoof:config', detail: { cfg: cfg } });
    } catch (e) {}
  }

  /* 后台 resolve 回包 → 决策表。tokens 来自 geospoofResolveScope；失败/缺项按不可用处理（调用方记 unknownToken）。 */
  function requestTokenDecisions(tokens, topUrl, rt, cb) {
    if (!Array.isArray(tokens) || !tokens.length) { cb(Object.create(null)); return; }
    if (!rt || typeof rt.sendMessage !== 'function') { cb(Object.create(null)); return; }
    var done = false;
    function finish(resp) {
      if (done) return;
      done = true;
      var raw = resp;
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) { cb(Object.create(null)); return; }
      } catch (e) {}
      if (raw && raw.error) { cb(Object.create(null)); return; }
      if (raw && raw.result !== undefined && raw.result !== null) raw = raw.result;
      cb(normalizeTokenDecisions(raw));
    }
    try {
      var pending = rt.sendMessage({ method: 'geoSpoofResolveScope', tokens: tokens.slice(), url: topUrl || '' }, function (resp) {
        finish(resp);
      });
      if (pending && typeof pending.then === 'function') {
        pending.then(function (resp) { finish(resp); }, function () { finish(null); });
      }
    } catch (e) { finish(null); }
  }

  /* 把配置写入 JSON 节点并注入主世界脚本。同一文档只注入一次（data-geospoof-injected）。
     回执只在脚本 onload 成功且 geoOn（cfg.enabled === true）时发送一次；加载失败不发。 */
  function inject(cfg, rt, meta) {
    if (!isActive(cfg) || !rt || typeof rt.getURL !== 'function') return false;
    var docEl = document.documentElement || document;
    if (!docEl) return false;
    if (typeof docEl.hasAttribute === 'function' && docEl.hasAttribute(INJECT_FLAG)) return false;

    var el = findConfigElement();
    if (!el) el = createConfigElement(docEl);
    el.textContent = JSON.stringify(cfg);

    var script = document.createElement('script');
    script.src = rt.getURL('geospoof-page.js');
    script.setAttribute(INJECT_FLAG, '1');
    var receiptSent = false;
    script.onload = function () {
      try {
        if (script.parentNode && typeof script.parentNode.removeChild === 'function') script.parentNode.removeChild(script);
      } catch (e) {}
      if (!receiptSent && cfg.enabled === true) {
        receiptSent = true;
        sendInjected(rt, cfg, meta);
      }
    };
    docEl.appendChild(script);
    if (typeof docEl.setAttribute === 'function') docEl.setAttribute(INJECT_FLAG, '1');
    return true;
  }

  /* 首次注入走 inject()；已注入文档的热更新只重写 #geo-config 文本并 dispatch 'geospoof:config'，
     不重新追加 geospoof-page.js、不重复发注入回执。 */
  function applyResolvedConfig(cfg, rt, meta) {
    var docEl = document.documentElement || document;
    if (!docEl) return false;
    var injected = typeof docEl.hasAttribute === 'function' && docEl.hasAttribute(INJECT_FLAG);
    if (!injected) return inject(cfg, rt, meta);
    var el = findConfigElement();
    if (!el) el = createConfigElement(docEl);
    el.textContent = JSON.stringify(cfg);
    dispatchConfigEvent(cfg);
    return true;
  }

  /* 热更新后不再激活（作用域移出/开关关闭/受限）：已注入文档写 '{}' 并通知页面停用；
     未注入过则不触碰 DOM。 */
  function deactivateAppliedConfig() {
    var docEl = document.documentElement || document;
    if (!docEl) return false;
    var injected = typeof docEl.hasAttribute === 'function' && docEl.hasAttribute(INJECT_FLAG);
    var el = findConfigElement();
    if (!injected && !el) return false;
    if (!el) el = createConfigElement(docEl);
    el.textContent = '{}';
    dispatchConfigEvent({});
    return true;
  }

  function boot(rt) {
    var seq = 0;
    var lastCfg = null;
    var updateSeen = false;
    var relayRequested = false;

    /* v2 性能：只有原始配置可能激活、且页面 Worker 伪装未被显式关闭时，才按需装主世界中继。
       关闭状态不再向每个 frame 注入 geospoof-worker-relay.js（不改写主世界 Worker/URL）。 */
    function ensureWorkerRelay(signals) {
      if (relayRequested) return false;
      if (signals && signals.workerEnabled === false) return false;
      var ok = false;
      try { ok = injectWorkerRelay(rt) === true; } catch (e) { ok = false; }
      if (ok) relayRequested = true;
      return ok;
    }

    /* 关闭 / 作用域外 / 受限页 / match 推不出语言：撤销可能存在的注入并清状态；
       从未注入过时不触碰 DOM、不发消息。 */
    function applyInactive(isUpdate) {
      if (relayRequested) {
        relayRequested = false;
        try { abortWorkerRelay(); } catch (e) {}
      }
      var wasMatch = !!(lastCfg && lastCfg.localeMode === 'match');
      try { deactivateAppliedConfig(); } catch (e) {}
      lastCfg = null;
      if (isUpdate && wasMatch) sendAcceptLanguageUpdate(rt, null);
    }

    function applyItems(items, isUpdate) {
      var my = ++seq;
      var geo = (items && items.geoSpoof) || {};
      var signals = (items && items.signalSpoof) || {};
      /* v2 性能快速路径：三项全关时最终 cfg 必为 null（resolveConfigDetailed 第一步）。
         直接返回：跨源 frame 不再发 geoSpoofTopUrl，不解析令牌，不扫描作用域，不注入任何脚本。 */
      if (!isRawActive(geo, signals)) {
        applyInactive(isUpdate);
        return;
      }
      ensureWorkerRelay(signals);
      resolveTopUrl(rt, window, location, function (topUrl) {
        if (my !== seq) return;
        var runtime = items && items.geoSpoofPrecision && typeof items.geoSpoofPrecision === 'object' ? items.geoSpoofPrecision : null;
        /* F5：geosite:/list: 令牌一次批量交给后台解析（已缓存组/列表不会重复下载；普通模式零额外消息）。 */
        var tokenList = collectScopeTokens(geo);
        requestTokenDecisions(tokenList, topUrl, rt, function (decisions) {
          if (my !== seq) return;
          var detailed = resolveConfigDetailed(geo, signals, topUrl, runtime, decisions);
          var cfg = detailed.cfg;
          var meta = { unknownTokens: uniqueStrings(detailed.unknownTokens) };
          if (!cfg) {
            applyInactive(isUpdate);
            return;
          }
          if (cfg.workerEnabled === false && relayRequested) {
            relayRequested = false;
            try { abortWorkerRelay(); } catch (e) {}
          }
          var prevMatch = !!(lastCfg && lastCfg.localeMode === 'match');
          applyResolvedConfig(cfg, rt, meta);
          lastCfg = cfg;
          if (isUpdate) {
            if (cfg.localeMode === 'match') sendAcceptLanguageUpdate(rt, cfg);
            else if (prevMatch) sendAcceptLanguageUpdate(rt, null);
          }
        });
      });
    }

    function handle(items) { applyItems(items, false); }
    function onUpdate(items) { applyItems(items, true); }

    /* F1 内容脚本端：后台广播 {method:'geoSpoofUpdate', items:{geoSpoof,signalSpoof,geospoofPrecision}}
       → 重算作用域/站点位置/语言并热更新当前已打开标签页（无需刷新）。不占用响应通道。 */
    if (rt && rt.onMessage && typeof rt.onMessage.addListener === 'function') {
      try {
        rt.onMessage.addListener(function (request) {
          try {
            if (!request || request.method !== 'geoSpoofUpdate') return;
            updateSeen = true;
            var items = request.items && typeof request.items === 'object' ? request.items : {};
            onUpdate(items);
          } catch (e) {}
        });
      } catch (e) {}
    }

    /* v2 性能：不再在 storage 读取前无条件注入 relay。配置到达并判定可能激活后，才在
       applyItems 内按需注入 relay / 页面脚本；默认关闭时每帧只保留一次 storage.local.get。 */

    /* 直接读 chrome.storage.local：每个页面不再发一条消息，不会把 Service Worker
       反复唤醒。只有 storage 不可用时才回退到消息。 */
    var storage = null;
    try { if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) storage = chrome.storage.local; } catch (e) {}
    if (storage) {
      try {
        storage.get(['geoSpoof', 'signalSpoof', 'geoSpoofPrecision'], function (items) {
          try {
            if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) return;
          } catch (e) {}
          /* 广播先于 storage 回包到达时以广播为准，避免旧存储覆盖新配置。 */
          if (updateSeen) return;
          handle(items || {});
        });
        return;
      } catch (e) {}
    }

    if (typeof rt.sendMessage !== 'function') return;
    try {
      var pending = rt.sendMessage({ method: 'getSpoofConfig' }, function (resp) {
        try { if (rt.lastError || (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError)) return; } catch (e) {}
        var data = resp && resp.result ? resp.result : resp;
        if (!data) return;
        if (updateSeen) return;
        handle({ geoSpoof: data.geo, signalSpoof: data.signals });
      });
      if (pending && typeof pending.then === 'function') pending.then(function () {}, function () {});
    } catch (e) {}
  }

  var api = {
    normalize: normalize,
    normalizeLocaleMode: normalizeLocaleMode,
    resolveMatchLocale: resolveMatchLocale,
    isActive: isActive,
    isRawActive: isRawActive,
    compilePattern: compilePattern,
    clearCompiledPatternCache: clearCompiledPatternCache,
    compiledPatternCache: compiledPatternCache,
    parseTarget: parseTarget,
    matchCompiled: matchCompiled,
    hostMatches: hostMatches,
    compareSiteLocation: compareSiteLocation,
    pickSiteLocation: pickSiteLocation,
    pickSiteLocationDetailed: pickSiteLocationDetailed,
    inScope: inScope,
    evaluateScope: evaluateScope,
    collectScopeTokens: collectScopeTokens,
    normalizeTokenDecisions: normalizeTokenDecisions,
    requestTokenDecisions: requestTokenDecisions,
    isRestrictedUrl: isRestrictedUrl,
    resolveConfig: resolveConfig,
    resolveConfigDetailed: resolveConfigDetailed,
    acceptLanguageFor: acceptLanguageFor,
    applySiteLocation: applySiteLocation,
    fromStored: fromStored,
    extractTopUrl: extractTopUrl,
    resolveTopUrl: resolveTopUrl,
    inject: inject,
    applyResolvedConfig: applyResolvedConfig,
    deactivateAppliedConfig: deactivateAppliedConfig,
    dispatchConfigEvent: dispatchConfigEvent,
    injectWorkerRelay: injectWorkerRelay,
    abortWorkerRelay: abortWorkerRelay,
    sendInjected: sendInjected,
    sendAcceptLanguageUpdate: sendAcceptLanguageUpdate,
    HOST_KIND_RANK: HOST_KIND_RANK,
    MAX_PATTERN_LENGTH: MAX_PATTERN_LENGTH,
    MAX_HOST_LENGTH: MAX_HOST_LENGTH,
    MAX_LABEL_LENGTH: MAX_LABEL_LENGTH,
    RESTRICTED_URL_PREFIXES: RESTRICTED_URL_PREFIXES,
    RESTRICTED_HOSTS: RESTRICTED_HOSTS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  /* 浏览器内容脚本环境才自动运行；Node require 只导出纯函数。 */
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  var rt = getRuntime();
  if (!rt) return;
  boot(rt);
})(typeof globalThis !== 'undefined' ? globalThis : this);
