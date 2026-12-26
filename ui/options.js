'use strict';

// 选项页：左侧导航 + 右侧内容。代理、站点规则、位置伪装共用一个后台 Options。
(function () {
  var doc = document;
  var state = {
    rules: [],
    profiles: [],
    editingId: null,
    editingProfile: null,
    busy: false,
    enabled: true,
    filter: '',
    currentProfile: '',
    currentProfileCanAddRule: false,
    editingSwitchIndex: null,
    editingAuth: null,
    authDraft: {},
    authEditingProto: null,
    replaceRefBusy: false,
    restoreBusy: false,
    savingProfile: false,
    pacMeta: {},
    pacUpdating: false,
    ruleListUpdating: false,
    ruleListMeta: {},
    downloadInterval: 1440,
    syncState: {},
    syncBusy: false,
    switchBusy: false,
    switchProfiles: [],
    // W1/B0：自动切换规则集导入 / 导出（#switch-ruleset-card）状态。
    ruleImportBusy: false,
    // t7：从仓库地址（https）导入规则集（#switch-ruleset-url-*）状态。
    ruleUrlImportBusy: false,
    ruleExportBusy: false,
    ruleImportProfile: null,
    ruleExportFormat: '',
    generalSettings: {},
    favorites: [],
    favoritesBusy: false,
    renamingFavoriteId: null,
    renameDraft: null,
    geoSpoof: null,
    signals: null,
    // P3-GEO-06：每站点位置可视化编辑器状态（独立于主表单；文本 textarea 仍为兼容输入）。
    siteLocEditor: null,
    siteLocFilter: 'all',
    siteLocSearchBusy: false,
    siteLocSaving: false,
    geoSpoofLoaded: false,
    geoNeedsRefresh: false,
    knownGeositeGroups: {},
    pane: 'general',
    // P3-X01：界面语言设置（'' = 跟随浏览器）与解析后的生效 locale。
    uiLanguage: '',
    uiLocale: 'zh_CN'
  };

  // 选项页支持编辑的情景模式类型（与后台 IMPORTABLE_PROFILE_TYPES 对齐）。
  var PROFILE_TYPES = ['FixedProfile', 'PacProfile', 'SwitchProfile', 'VirtualProfile', 'RuleListProfile'];
  var PROTOCOLS = ['http', 'https', 'ftp'];
  var PROTOCOL_LABELS = { http: 'HTTP', https: 'HTTPS', ftp: 'FTP' };

  function $(id) { return doc.getElementById(id); }

  // ---- P3-X01：界面国际化（ui/i18n.js） ----
  function i18nLib() {
    return (typeof window !== 'undefined' && (window.ZeroOmegaI18n || window.OmegaI18n)) || null;
  }

  function browserLanguage() {
    try {
      var nav = window.navigator || {};
      return nav.language || (nav.languages && nav.languages[0]) || '';
    } catch (e) {
      return '';
    }
  }

  // 取词辅助：未加载 i18n 模块时回退到调用方给出的中文原文。
  function tr(key, params) {
    var lib = i18nLib();
    if (!lib) return '';
    var text = lib.t(key, state.uiLocale, params);
    return text === key ? '' : text;
  }

  // 应用界面语言：setting 为空时按浏览器语言解析；静态文案改写 data-i18n 节点。
  function applyUiLanguage(setting) {
    var lib = i18nLib();
    state.uiLanguage = typeof setting === 'string' ? setting : '';
    if (!lib) return state.uiLocale;
    var locale = lib.resolveLanguage(state.uiLanguage, browserLanguage());
    state.uiLocale = locale;
    lib.apply(doc, locale);
    return locale;
  }
  window.OmegaUiLanguage = {
    apply: applyUiLanguage,
    current: function () { return state.uiLocale; },
    setting: function () { return state.uiLanguage; }
  };

  function toError(payload) {
    var message = (payload && (payload.message || payload.reason)) || '操作失败';
    var error = new Error(message);
    if (payload && payload.name) error.name = payload.name;
    // P3-GEO-06：结构化错误码与 ownerId（background encodeError 透传 code / ownerId；t27 同时把 name 设为错误码兜底）。
    if (payload && payload.code) error.code = payload.code;
    if (payload && payload.ownerId != null) error.ownerId = payload.ownerId;
    if (!error.code && payload && payload.name && /^[A-Z][A-Z0-9_]+$/.test(payload.name)) error.code = payload.name;
    // W1/B0：规则集导入的逐行错误（background encodeError 透传 errors / args / line / reason），
    // UI 才能按结构化 errors 渲染错误行号；旧通道缺字段时保持 undefined。
    if (payload && Array.isArray(payload.errors)) error.errors = payload.errors;
    if (payload && Array.isArray(payload.args)) error.args = payload.args;
    if (payload && payload.line != null) error.line = payload.line;
    if (payload && payload.reason != null) error.reason = payload.reason;
    return error;
  }

  function send(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage({ method: method, args: args }, function (response) {
          var lastError = chrome.runtime.lastError;
          if (lastError) return reject(new Error(lastError.message));
          if (!response) return reject(new Error('后台没有响应'));
          if (response.error) return reject(toError(response.error));
          resolve(response.result);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function setStatus(id, text, tone) {
    var el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg ' + (tone || '');
  }

  // ---- P1-ZO-17：对话框文案字典（原版 dialog_* 文案的可本地化入口） ----
  var DIALOG = {
    dialog_deleteProfile: '删除代理「{name}」？',
    dialog_deleteProfileWithRules: '删除代理「{name}」？它正被 {rules} 条站点规则使用，这些规则会一并删除。',
    dialog_deleteRule: '删除规则：{name}？',
    dialog_deleteSwitchRule: '删除规则：{name}？',
    dialog_removeFavorite: '删除收藏地点「{name}」？'
  };

  function formatDialog(key, vars) {
    var text = DIALOG[key] || key;
    Object.keys(vars || {}).forEach(function (name) {
      text = text.split('{' + name + '}').join(String(vars[name]));
    });
    return text;
  }

  function askConfirm(message) {
    if (state.generalSettings && state.generalSettings.confirmDeletion === false) return true;
    return window.confirm(message) !== false;
  }

  // ---- P1-GEO-13：收藏的 8 条 aria 文案（favorites_*） ----
  var FAVORITES_TEXT = {
    favorites_rename: '重命名收藏',
    favorites_confirmRename: '确认重命名',
    favorites_delete: '删除收藏',
    favorites_atCapacity: '最多收藏 50 个地点',
    favorites_chipActiveAriaLabel: '当前坐标已收藏：{name}',
    favorites_optionsAriaLabel: '收藏地点操作',
    favorites_starAriaLabelSave: '收藏当前位置',
    favorites_starAriaLabelRemove: '取消收藏当前位置'
  };

  // ---- P1-GEO-12：坐标粘贴识别（纯函数，暴露到 window.OmegaCoords 以便测试） ----
  var COORDS_TEXT = {
    coords_invalidLat: '纬度必须是 -90 到 90 之间的数字',
    coords_invalidLon: '经度必须是 -180 到 180 之间的数字',
    coords_pasteFailed: '无法解析粘贴的坐标，请检查格式（支持“纬度, 经度”、度分秒、带 N/S/E/W 或 geohash）',
    coords_pasteHint: '可直接粘贴「纬度, 经度」、度分秒或 geohash，会自动识别并填入两个输入框；无法识别的文本按普通粘贴处理。'
  };

  var GEOHASH_ALPHABET = '0123456789bcdefghjkmnpqrstuvwxyz';

  function decodeGeohash(hash) {
    var value = String(hash || '').trim().toLowerCase();
    if (value.length < 5 || value.length > 12) return null;
    for (var i = 0; i < value.length; i++) {
      if (GEOHASH_ALPHABET.indexOf(value.charAt(i)) < 0) return null;
    }
    var even = true;
    var latMin = -90, latMax = 90, lngMin = -180, lngMax = 180;
    for (var c = 0; c < value.length; c++) {
      var cd = GEOHASH_ALPHABET.indexOf(value.charAt(c));
      for (var mask = 16; mask > 0; mask >>= 1) {
        if (even) {
          var lngMid = (lngMin + lngMax) / 2;
          if (cd & mask) lngMin = lngMid; else lngMax = lngMid;
        } else {
          var latMid = (latMin + latMax) / 2;
          if (cd & mask) latMin = latMid; else latMax = latMid;
        }
        even = !even;
      }
    }
    return { latitude: (latMin + latMax) / 2, longitude: (lngMin + lngMax) / 2 };
  }

  function isSeparatorsOnly(text) {
    return /^[\s,;\/|·]*$/.test(text || '');
  }

  function rightCoordinate(latitude, longitude) {
    if (!isFinite(latitude) || !isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90) return null;
    if (longitude < -180 || longitude > 180) return null;
    return { latitude: latitude, longitude: longitude };
  }

  function assignHemisphereCoordinates(first, second) {
    // first/second: {value, hemi}  hemi 为 N/S/E/W 或 ''
    if (!first || !second) return null;
    var h1 = first.hemi, h2 = second.hemi;
    if (h1 && h2) {
      var lat1 = h1 === 'N' || h1 === 'S';
      var lat2 = h2 === 'N' || h2 === 'S';
      if (lat1 === lat2) return null; // 两个都是纬度或都是经度
      var latTok = lat1 ? first : second;
      var lngTok = lat1 ? second : first;
      var lat = Math.abs(latTok.value) * (latTok.hemi === 'S' ? -1 : 1);
      var lng = Math.abs(lngTok.value) * (lngTok.hemi === 'W' ? -1 : 1);
      return rightCoordinate(lat, lng);
    }
    if (h1 || h2) {
      var h = h1 || h2;
      var withHemi = h1 ? first : second;
      var other = h1 ? second : first;
      var latVal, lngVal;
      if (h === 'N' || h === 'S') {
        latVal = Math.abs(withHemi.value) * (h === 'S' ? -1 : 1);
        lngVal = other.value;
      } else {
        lngVal = Math.abs(withHemi.value) * (h === 'W' ? -1 : 1);
        latVal = other.value;
      }
      return rightCoordinate(latVal, lngVal);
    }
    return rightCoordinate(first.value, second.value);
  }

  function scanCoordinateTokens(text, tokenRegex, toToken) {
    var tokens = [];
    var regex = new RegExp(tokenRegex.source, tokenRegex.flags.indexOf('g') >= 0 ? tokenRegex.flags : tokenRegex.flags + 'g');
    var match;
    var last = 0;
    while ((match = regex.exec(text)) !== null) {
      if (match[0].length === 0) { regex.lastIndex++; continue; }
      if (!isSeparatorsOnly(text.slice(last, match.index))) return null;
      var token = toToken(match);
      if (!token) return null;
      tokens.push(token);
      last = regex.lastIndex;
      if (tokens.length > 2) return null;
    }
    if (!isSeparatorsOnly(text.slice(last))) return null;
    return tokens.length === 2 ? tokens : null;
  }

  function parseCoordinates(text) {
    var raw = String(text == null ? '' : text).trim();
    if (!raw) return null;
    var s = raw
      .replace(/[，]/g, ', ')
      .replace(/[；]/g, '; ')
      .replace(/[°º˚]/g, '°')
      .replace(/[′’‘]/g, "'")
      .replace(/[″”"]/g, '"')
      .replace(/[（(]\s*/g, '')
      .replace(/\s*[）)]/g, '')
      .trim();

    // 1) geohash（5~12 位，排除纯数字）
    if (/^[0-9a-z]{5,12}$/i.test(s) && /[a-z]/i.test(s) && /^[0-9bcdefghjkmnpqrstuvwxyz]+$/i.test(s)) {
      var geo = decodeGeohash(s);
      if (geo) return geo;
    }

    // 2) 带度数符号的度分秒 / 十进制度：40°42'46"N 74°0'21"W 或 40.7128°N 74.006°W
    if (s.indexOf('°') >= 0) {
      var dmsRegex = /([NSEWnsew])?\s*([+-]?\d+(?:\.\d+)?)\s*°\s*(?:(\d+(?:\.\d+)?)\s*'\s*)?(?:(\d+(?:\.\d+)?)\s*"?\s*)?([NSEWnsew])?/g;
      var tokens = scanCoordinateTokens(s, dmsRegex, function (m) {
        var hemi = (m[1] || m[5] || '').toUpperCase();
        var deg = parseFloat(m[2]);
        var min = m[3] != null ? parseFloat(m[3]) : 0;
        var sec = m[4] != null ? parseFloat(m[4]) : 0;
        if (!isFinite(deg) || !isFinite(min) || !isFinite(sec)) return null;
        if (min < 0 || min >= 60 || sec < 0 || sec >= 60) return null;
        var sign = deg < 0 ? -1 : 1;
        return { value: sign * (Math.abs(deg) + min / 60 + sec / 3600), hemi: hemi };
      });
      if (!tokens) return null;
      return assignHemisphereCoordinates(tokens[0], tokens[1]);
    }

    // 3) 带 N/S/E/W 的十进制度：40.7128N 74.0060W / N40.7128 W74.0060
    if (/[NSEWnsew]/.test(s)) {
      var prefixed = s.replace(/(^|[\s,;])([NSEWnsew])\s*([+-]?\d+(?:\.\d+)?)/g, '$1$3$2');
      var hemiRegex = /([+-]?\d+(?:\.\d+)?)\s*([NSEWnsew])/g;
      var hemiTokens = scanCoordinateTokens(prefixed, hemiRegex, function (m) {
        var value = parseFloat(m[1]);
        if (!isFinite(value)) return null;
        return { value: value, hemi: m[2].toUpperCase() };
      });
      if (hemiTokens) return assignHemisphereCoordinates(hemiTokens[0], hemiTokens[1]);
      return null;
    }

    // 4) 纯十进制度对："40.7128, -74.0060" / "40.7128 -74.0060" / "40.7128; -74.0060"
    var plain = /^([+-]?\d+(?:\.\d+)?)\s*(?:[,;]\s*|\s+)([+-]?\d+(?:\.\d+)?)$/.exec(s.replace(/\s*,\s*$/, ''));
    if (plain) {
      return rightCoordinate(parseFloat(plain[1]), parseFloat(plain[2]));
    }
    return null;
  }

  function classifyCoordinatePaste(text) {
    var raw = String(text == null ? '' : text).trim();
    if (!raw) return { kind: 'passthrough' };
    var parsed = parseCoordinates(raw);
    if (parsed) return { kind: 'fill', latitude: parsed.latitude, longitude: parsed.longitude };
    var looksLikeCoordinates = /[\d]/.test(raw) && (
      /[,;，；]/.test(raw) ||
      /[°º˚′″]/.test(raw) ||
      /(?:^|[\s,;])[NSEWnsew]\s*[+-]?\d/.test(raw) ||
      /[+-]?\d(?:\.\d+)?\s*[NSEWnsew](?:$|[\s,;])/.test(raw)
    );
    if (looksLikeCoordinates) return { kind: 'error', message: COORDS_TEXT.coords_pasteFailed };
    return { kind: 'passthrough' };
  }

  window.OmegaCoords = {
    parseCoordinates: parseCoordinates,
    classifyCoordinatePaste: classifyCoordinatePaste,
    decodeGeohash: decodeGeohash,
    text: COORDS_TEXT
  };
  window.OmegaOptionsText = {
    dialog: DIALOG,
    favorites: FAVORITES_TEXT,
    coords: COORDS_TEXT
  };

  // ---- P1-GEO-14：主题与调试开关（本机 localStorage，不联网） ----
  var THEME_KEY = 'zeroomega-theme';
  var DEBUG_KEY = 'zeroomega-debug-logging';
  var VERBOSITY_KEY = 'zeroomega-verbosity-level';
  var VERBOSITY_LEVELS = ['ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'];
  var themeMediaQuery = null;

  function storageGet(key) {
    try { return window.localStorage ? window.localStorage.getItem(key) : null; }
    catch (error) { return null; }
  }

  function storageSet(key, value) {
    try { if (window.localStorage) window.localStorage.setItem(key, value); }
    catch (error) { /* 隐私模式等场景下忽略存储失败 */ }
  }

  function normalizeThemePreference(value) {
    return value === 'light' || value === 'dark' ? value : 'system';
  }

  function resolveTheme(preference) {
    if (preference === 'light' || preference === 'dark') return preference;
    try {
      if (typeof window.matchMedia === 'function') {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
    } catch (error) { /* ignore */ }
    return 'light';
  }

  function applyThemePreference(preference) {
    var pref = normalizeThemePreference(preference);
    storageSet(THEME_KEY, pref);
    var resolved = resolveTheme(pref);
    doc.documentElement.setAttribute('data-theme', resolved);
    if ($('theme-select')) $('theme-select').value = pref;
    return resolved;
  }

  function getThemePreference() {
    return normalizeThemePreference(storageGet(THEME_KEY));
  }

  function watchSystemTheme() {
    try {
      if (typeof window.matchMedia !== 'function') return;
      themeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function () {
        if (getThemePreference() === 'system') applyThemePreference('system');
      };
      if (themeMediaQuery.addEventListener) themeMediaQuery.addEventListener('change', onChange);
      else if (themeMediaQuery.addListener) themeMediaQuery.addListener(onChange);
    } catch (error) { /* ignore */ }
  }

  function normalizeDebugFlag(value) {
    return value === true || value === 'true' || value === '1' || value === 'on';
  }

  function normalizeVerbosity(value) {
    return VERBOSITY_LEVELS.indexOf(value) >= 0 ? value : 'INFO';
  }

  function applyDebugControls(logging, verbosity) {
    var enabled = normalizeDebugFlag(logging);
    var level = normalizeVerbosity(verbosity);
    storageSet(DEBUG_KEY, enabled ? 'true' : 'false');
    storageSet(VERBOSITY_KEY, level);
    if ($('debug-logging')) $('debug-logging').checked = enabled;
    if ($('verbosity-level')) $('verbosity-level').value = level;
    if ($('verbosity-level-field')) $('verbosity-level-field').hidden = !enabled;
    window.OmegaDebug = { logging: enabled, verbosity: level };
  }

  function initAppearance() {
    applyThemePreference(getThemePreference());
    watchSystemTheme();
    applyDebugControls(storageGet(DEBUG_KEY), storageGet(VERBOSITY_KEY));
  }

  // ---- 导航 ----
  var PANES = ['general', 'servers', 'rules', 'switch', 'location', 'signals', 'backup', 'about'];

  function showPane(name, options) {
    if (PANES.indexOf(name) < 0) name = 'general';
    state.pane = name;
    PANES.forEach(function (pane) {
      var el = $('pane-' + pane);
      if (el) el.hidden = pane !== name;
    });
    Array.prototype.forEach.call(doc.querySelectorAll('.nav-item'), function (item) {
      var active = item.getAttribute('data-pane') === name;
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    if (!options || options.scroll !== false) {
      var content = doc.querySelector('.content');
      if (content) content.scrollTop = 0;
    }
    if (history.replaceState) history.replaceState(null, '', '#' + name);
    // P1-GEO-14：切换面板后把焦点移到标题（h2 带 tabindex="-1"），便于键盘与读屏用户定位。
    if (!options || options.focus !== false) {
      var paneEl = $('pane-' + name);
      var heading = paneEl ? paneEl.querySelector('h2') : null;
      if (heading) {
        if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
        try { heading.focus(); } catch (error) { /* ignore */ }
      }
    }
  }

  function paneFromHash() {
    var hash = String(location.hash || '').replace(/^#/, '');
    return PANES.indexOf(hash) >= 0 ? hash : 'general';
  }

  // ---- 站点与路径归一化 ----
  function normalizeSite(raw) {
    var value = String(raw || '').trim().toLowerCase();
    if (!value) return '';
    if (value.indexOf('://') >= 0) {
      try { value = new URL(value).hostname; } catch (error) { return ''; }
    } else {
      value = value.split('/')[0].split('?')[0].split('#')[0];
    }
    if (value.charAt(0) === '[') return value;
    return value.replace(/:\d+$/, '').replace(/^\.+/, '').replace(/\.+$/, '');
  }

  function parsePaths(raw) {
    var seen = {};
    var paths = [];
    String(raw || '').split(/[\s,，;；]+/).forEach(function (part) {
      var path = part.trim().toLowerCase();
      if (!path) return;
      if (path.charAt(0) !== '/') path = '/' + path;
      if (seen[path]) return;
      seen[path] = true;
      paths.push(path);
    });
    return paths;
  }

  function parseBypass(raw) {
    var seen = {};
    var list = [];
    String(raw || '').split(/[\s,，;；]+/).forEach(function (part) {
      var pattern = part.trim().toLowerCase();
      if (!pattern) return;
      if (pattern.indexOf('://') >= 0) {
        try { pattern = new URL(pattern).hostname; } catch (error) { return; }
      }
      if (seen[pattern]) return;
      seen[pattern] = true;
      list.push(pattern);
    });
    return list;
  }

  // ---- 代理选择框 ----
  function fillProfileSelect(select, profiles, preferred) {
    select.textContent = '';
    profiles.forEach(function (profile) {
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name;
      if (profile.profileType) option.title = profile.profileType;
      select.appendChild(option);
    });
    var names = profiles.map(function (p) { return p.name; });
    var target = preferred;
    if (!target || names.indexOf(target) < 0) {
      target = names.indexOf('direct') >= 0 ? 'direct' : names[0];
    }
    if (target) select.value = target;
    select.disabled = names.length === 0;
  }

  function renderProfiles() {
    fillProfileSelect($('profile'), state.profiles, $('profile').value);
    fillProfileSelect($('global-profile'), state.profiles, state.currentProfile);
    if ($('profile-target')) {
      fillTargetOptions($('profile-target').value || 'direct', state.editingProfile);
    }
    $('badge-servers').textContent = String(state.profiles.length);
    renderBackupProfiles();
  }

  // P1-ZO-16：备份面板里的情景模式下拉（导出单个 profile / PAC / 旧规则列表共用）。
  function renderBackupProfiles() {
    var select = $('backup-profile-select');
    if (!select) return;
    var previous = select.value;
    select.textContent = '';
    state.profiles.forEach(function (profile) {
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name;
      select.appendChild(option);
    });
    var names = state.profiles.map(function (profile) { return profile.name; });
    if (previous && names.indexOf(previous) >= 0) select.value = previous;
    else if (names.indexOf(state.editingProfile || '') >= 0) select.value = state.editingProfile;
    else if (names.indexOf('proxy') >= 0) select.value = 'proxy';
    else if (names.length) select.value = names[0];
    select.disabled = names.length === 0;
  }

  function proxyOf(profile) {
    if (!profile) return null;
    if (profile.proxy) return profile.proxy;
    if (profile.fallbackProxy) return profile.fallbackProxy;
    if (profile.proxyForHttps) return profile.proxyForHttps;
    if (profile.proxyForHttp) return profile.proxyForHttp;
    return null;
  }

  function findProfile(name) {
    return state.profiles.filter(function (p) { return p.name === name; })[0] || null;
  }

  // 默认/兜底目标下拉：列出当前全部情景模式，可排除正在编辑的自己（避免自引用）。
  function fillTargetOptions(preferred, excludeName) {
    fillProfileSelectById('profile-target', preferred, excludeName);
  }

  // 通用情景模式下拉（RuleList 的「命中时使用 / 兜底时使用」复用）。
  function fillProfileSelectById(selectId, preferred, excludeName) {
    var select = $(selectId);
    if (!select) return;
    select.textContent = '';
    var names = [];
    state.profiles.forEach(function (profile) {
      if (excludeName && profile.name === excludeName) return;
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name;
      select.appendChild(option);
      names.push(profile.name);
    });
    var target = preferred;
    if (!target || names.indexOf(target) < 0) {
      target = names.indexOf('direct') >= 0 ? 'direct' : names[0];
    }
    if (target) select.value = target;
    select.disabled = names.length === 0;
  }

  function renderProfileList() {
    var list = $('profile-list');
    list.textContent = '';
    state.profiles.forEach(function (profile) {
      var item = doc.createElement('li');
      item.className = 'profile-item';

      if (profile.color && /^#[0-9a-fA-F]{6}$/.test(profile.color)) {
        var swatch = doc.createElement('span');
        swatch.className = 'pcolor';
        swatch.style.background = profile.color;
        swatch.setAttribute('aria-hidden', 'true');
        item.appendChild(swatch);
      }

      var name = doc.createElement('span');
      name.className = 'pname';
      name.textContent = profile.name;
      item.appendChild(name);

      // B1：单下划线前缀是「隐藏」标记（仍在配置里可用，只是从常用列表弱化显示）；双下划线为系统保留名，不允许创建。
      if (/^_/.test(profile.name) && !/^__/.test(profile.name)) {
        var hiddenTag = doc.createElement('span');
        hiddenTag.className = 'phidden';
        hiddenTag.setAttribute('data-tag', 'hidden');
        hiddenTag.title = '以单下划线开头：隐藏情景模式（不会出现在弹窗的常用切换列表）';
        hiddenTag.textContent = '隐藏';
        item.appendChild(hiddenTag);
      }

      if (profile.name === state.currentProfile) {
        var active = doc.createElement('span');
        active.className = 'pactive';
        active.textContent = '使用中';
        item.appendChild(active);
      }
      if (profile.builtin) {
        var tag = doc.createElement('span');
        tag.className = 'pbuiltin';
        tag.textContent = '内置';
        item.appendChild(tag);
      }

      var addr = doc.createElement('span');
      addr.className = 'paddr';
      var p = proxyOf(profile);
      if (profile.profileType === 'FixedProfile') {
        if (p) addr.textContent = p.scheme + '://' + p.host + ':' + p.port;
        else if (profile.proxyForHttps || profile.proxyForHttp || profile.proxyForFtp) addr.textContent = '仅按协议分设';
        else addr.textContent = '未设置地址';
      } else if (profile.profileType === 'PacProfile') {
        var pacMeta = state.pacMeta && state.pacMeta[profile.name];
        var pacUrl = (pacMeta ? pacMeta.pacUrl : profile.pacUrl) || '';
        addr.textContent = pacUrl ? 'PAC 脚本 · ' + pacUrl : 'PAC 脚本 · 本地脚本';
      } else if (profile.profileType === 'SwitchProfile') {
        addr.textContent = '自动切换 · 兜底 ' + (profile.defaultProfileName || 'direct');
      } else if (profile.profileType === 'VirtualProfile') {
        addr.textContent = '虚拟代理 → ' + (profile.defaultProfileName || 'direct');
      } else if (profile.profileType === 'RuleListProfile') {
        var rlMeta = state.ruleListMeta && state.ruleListMeta[profile.name];
        var rlFormat = profile.format || (rlMeta && rlMeta.format) || 'Switchy';
        var rlUrl = profile.sourceUrl || (rlMeta && rlMeta.sourceUrl) || '';
        addr.textContent = '规则列表 · ' + rlFormat + (rlUrl ? ' · ' + rlUrl : ' · 本地规则');
      } else {
        addr.textContent = profile.profileType;
      }
      item.appendChild(addr);

      var actions = doc.createElement('span');
      actions.className = 'pactions';
      if (!profile.builtin) {
        var exportBtn = doc.createElement('button');
        exportBtn.type = 'button';
        exportBtn.className = 'small';
        exportBtn.textContent = '导出';
        exportBtn.setAttribute('data-action', 'export-profile');
        exportBtn.setAttribute('data-name', profile.name);
        actions.appendChild(exportBtn);
      }
      if (!profile.builtin && PROFILE_TYPES.indexOf(profile.profileType) >= 0) {
        var edit = doc.createElement('button');
        edit.type = 'button';
        edit.className = 'small';
        edit.textContent = '编辑';
        edit.setAttribute('data-action', 'edit-profile');
        edit.setAttribute('data-name', profile.name);
        actions.appendChild(edit);
      }
      if (!profile.builtin) {
        var del = doc.createElement('button');
        del.type = 'button';
        del.className = 'danger small';
        del.textContent = '删除';
        del.setAttribute('data-action', 'delete-profile');
        del.setAttribute('data-name', profile.name);
        actions.appendChild(del);
      }
      item.appendChild(actions);
      list.appendChild(item);
    });
  }

  // ---- 站点规则表 ----
  function currentRules() {
    var term = state.filter.trim().toLowerCase();
    if (!term) return state.rules;
    return state.rules.filter(function (rule) {
      var paths = (rule.paths || []).join(' ');
      return (rule.site + ' ' + rule.profileName + ' ' + paths).toLowerCase().indexOf(term) >= 0;
    });
  }

  function renderTable() {
    var tbody = $('rule-rows');
    var rows = currentRules();
    tbody.textContent = '';
    rows.forEach(function (rule) {
      var row = doc.createElement('tr');

      var siteCell = doc.createElement('td');
      siteCell.className = 'site';
      siteCell.textContent = rule.site;
      row.appendChild(siteCell);

      var scopeCell = doc.createElement('td');
      scopeCell.textContent = rule.coverSubdomain ? '含子域名' : '仅本站';
      row.appendChild(scopeCell);

      var pathsCell = doc.createElement('td');
      pathsCell.className = 'paths';
      if (rule.paths && rule.paths.length) {
        var code = doc.createElement('code');
        code.textContent = rule.paths.join('、');
        pathsCell.appendChild(code);
      } else {
        pathsCell.textContent = '全部路径';
      }
      row.appendChild(pathsCell);

      var subCell = doc.createElement('td');
      subCell.className = 'subresource';
      var inherit = rule.subresource !== false;
      subCell.setAttribute('data-subresource', inherit ? 'inherit' : 'self');
      subCell.textContent = inherit ? '继承' : '不继承';
      row.appendChild(subCell);

      var profileCell = doc.createElement('td');
      profileCell.textContent = rule.profileName;
      row.appendChild(profileCell);

      var actionCell = doc.createElement('td');
      actionCell.className = 'actions';
      var edit = doc.createElement('button');
      edit.type = 'button';
      edit.className = 'small';
      edit.textContent = '编辑';
      edit.setAttribute('data-action', 'edit');
      edit.setAttribute('data-id', rule.id);
      var remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'small danger';
      remove.textContent = '删除';
      remove.setAttribute('data-action', 'delete');
      remove.setAttribute('data-id', rule.id);
      actionCell.appendChild(edit);
      actionCell.appendChild(remove);
      row.appendChild(actionCell);

      tbody.appendChild(row);
    });
    var empty = $('empty');
    empty.textContent = state.rules.length === 0 ? '还没有规则。' : '没有匹配的规则。';
    empty.hidden = rows.length > 0;
    $('count').textContent = (state.filter.trim() && state.rules.length)
      ? rows.length + ' / ' + state.rules.length + ' 条'
      : state.rules.length + ' 条';
    $('badge-rules').textContent = String(state.rules.length);
  }

  async function reloadRules() {
    state.rules = (await send('getSiteProxyRules')) || [];
    renderTable();
  }

  async function loadPacMeta() {
    var meta = {};
    var ruleMeta = {};
    try {
      var all = await send('getAll');
      if (all && typeof all['-downloadInterval'] === 'number') state.downloadInterval = all['-downloadInterval'];
      Object.keys(all || {}).forEach(function (key) {
        var raw = all[key];
        if (!raw || typeof raw !== 'object') return;
        var name = key.charAt(0) === '+' ? key.slice(1) : raw.name;
        if (!name) return;
        if (raw.profileType === 'RuleListProfile') {
          ruleMeta[name] = {
            format: typeof raw.format === 'string' ? raw.format : 'Switchy',
            sourceUrl: typeof raw.sourceUrl === 'string' ? raw.sourceUrl : '',
            ruleList: typeof raw.ruleList === 'string' ? raw.ruleList : '',
            matchProfileName: typeof raw.matchProfileName === 'string' ? raw.matchProfileName : 'direct',
            defaultProfileName: typeof raw.defaultProfileName === 'string' ? raw.defaultProfileName : 'direct',
            headers: Array.isArray(raw.headers) ? raw.headers : []
          };
          return;
        }
        if (raw.profileType !== 'PacProfile') return;
        meta[name] = {
          pacUrl: typeof raw.pacUrl === 'string' ? raw.pacUrl : '',
          pacScript: typeof raw.pacScript === 'string' ? raw.pacScript : ''
        };
      });
    } catch (error) { /* 读取不到元数据时列表退回通用文案 */ }
    state.pacMeta = meta;
    state.ruleListMeta = ruleMeta;
  }

  async function reloadProfiles() {
    state.profiles = (await send('getSiteProxyProfiles')) || [];
    await loadPacMeta();
    renderProfiles();
    renderProfileList();
    renderBackupProfiles();
  }

  // ---- 表单：站点规则 ----
  function resetForm() {
    state.editingId = null;
    $('site').value = '';
    $('cover-subdomain').checked = false;
    $('rule-subresource').checked = true;
    $('paths').value = '';
    $('rule-form-title').textContent = '添加规则';
    $('save').textContent = '添加规则';
    $('cancel').hidden = true;
  }

  function beginEdit(rule) {
    state.editingId = rule.id;
    $('site').value = rule.site;
    $('profile').value = rule.profileName;
    $('cover-subdomain').checked = rule.coverSubdomain === true;
    $('rule-subresource').checked = rule.subresource !== false;
    $('paths').value = (rule.paths || []).join('\n');
    $('rule-form-title').textContent = '编辑规则';
    $('save').textContent = '保存修改';
    $('cancel').hidden = false;
    setStatus('form-msg', '正在编辑：' + rule.site, '');
    $('site').focus();
    $('site').select();
  }

  async function saveRule(event) {
    event.preventDefault();
    if (state.busy) return;
    var site = normalizeSite($('site').value);
    if (!site) {
      setStatus('form-msg', '请填写站点，例如 example.com', 'err');
      $('site').focus();
      return;
    }
    var profileName = $('profile').value;
    if (!profileName) {
      setStatus('form-msg', '没有可用的代理，请先在「代理服务器」里添加。', 'err');
      return;
    }
    var payload = {
      site: site,
      coverSubdomain: $('cover-subdomain').checked,
      subresource: $('rule-subresource').checked,
      paths: parsePaths($('paths').value),
      profileName: profileName
    };
    state.busy = true;
    $('save').disabled = true;
    try {
      var editingId = state.editingId;
      if (editingId) await send('updateSiteProxyRule', editingId, payload);
      else await send('addSiteProxyRule', payload);
      await reloadRules();
      // 后台在 system 状态下会自动切到规则的目标代理，这里同步回来，
      // 否则下拉框还停在 system，看着像没生效。
      await loadGlobalProfile();
      resetForm();
      setStatus('form-msg', '已保存：' + site + ' → ' + profileName, 'ok');
    } catch (error) {
      setStatus('form-msg', error.message || '保存失败', 'err');
    } finally {
      state.busy = false;
      $('save').disabled = false;
    }
  }

  async function removeRule(id) {
    var rule = state.rules.filter(function (item) { return item.id === id; })[0];
    if (!rule) return;
    if (!askConfirm(formatDialog('dialog_deleteRule', { name: rule.site + ' → ' + rule.profileName }))) return;
    try {
      await send('removeSiteProxyRule', id);
      if (state.editingId === id) resetForm();
      await reloadRules();
      setStatus('form-msg', '已删除：' + rule.site, 'ok');
    } catch (error) {
      setStatus('form-msg', error.message || '删除失败', 'err');
    }
  }

  // ---- 附加到当前 profile（仅当当前 profile 支持追加规则时可用） ----
  function attachableProfileName() {
    return state.currentProfileCanAddRule && state.currentProfile ? state.currentProfile : '';
  }

  function syncAttachButton() {
    var button = $('attach-current');
    if (!button) return;
    var can = !!attachableProfileName();
    button.hidden = !can;
    button.disabled = !can;
    var hint = $('attach-hint');
    if (hint) hint.hidden = !can;
    var label = $('attach-current-name');
    if (label) label.textContent = can ? state.currentProfile : '';
  }

  async function attachToCurrentProfile() {
    if (state.busy) return;
    var current = attachableProfileName();
    if (!current) {
      setStatus('form-msg', '当前全局 profile 不支持附加规则', 'err');
      return;
    }
    var site = normalizeSite($('site').value);
    if (!site) {
      setStatus('form-msg', '请先填写站点，例如 example.com', 'err');
      $('site').focus();
      return;
    }
    var profileName = $('profile').value;
    if (!profileName) {
      setStatus('form-msg', '没有可用的目标代理，请先在「代理服务器」里添加。', 'err');
      return;
    }
    var cover = $('cover-subdomain').checked;
    var pattern = cover ? '*.' + site : site;
    var condition = { conditionType: 'HostWildcardCondition', pattern: pattern };
    state.busy = true;
    $('attach-current').disabled = true;
    try {
      await send('addCondition', condition, profileName);
      await reloadProfiles();
      await loadSwitchProfiles();
      setStatus('form-msg', '已附加到 ' + current + '：' + pattern + ' → ' + profileName, 'ok');
    } catch (error) {
      setStatus('form-msg', error.message || '附加失败', 'err');
    } finally {
      state.busy = false;
      syncAttachButton();
    }
  }

  // ---- 自动切换（SwitchProfile） ----
  function currentSwitchProfile() {
    var name = $('switch-profile').value;
    return (state.switchProfiles || []).filter(function (p) { return p.name === name; })[0] || null;
  }

  function fillProfileOptions(select, preferred) {
    select.textContent = '';
    state.profiles.forEach(function (profile) {
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name;
      select.appendChild(option);
    });
    var names = state.profiles.map(function (p) { return p.name; });
    if (preferred && names.indexOf(preferred) >= 0) select.value = preferred;
    else if (names.length) select.value = names[0];
    select.disabled = names.length === 0;
  }

  function renderSwitchProfiles() {
    var select = $('switch-profile');
    var previous = select.value;
    select.textContent = '';
    (state.switchProfiles || []).forEach(function (sp) {
      var option = doc.createElement('option');
      option.value = sp.name;
      option.textContent = sp.name;
      select.appendChild(option);
    });
    var names = (state.switchProfiles || []).map(function (s) { return s.name; });
    if (previous && names.indexOf(previous) >= 0) select.value = previous;
    select.disabled = names.length === 0;
    renderSwitchRules();
  }

  function renderSwitchRules() {
    var sp = currentSwitchProfile();
    var tbody = $('switch-rows');
    tbody.textContent = '';
    if (!sp) {
      $('switch-empty').hidden = false;
      $('switch-empty').textContent = '没有 SwitchProfile。在「代理服务器」里新建一个 SwitchProfile 后才能用自动切换。';
      $('switch-default').disabled = true;
      if (state.editingSwitchIndex != null) resetSwitchForm();
      syncRuleSetPanel();
      return;
    }
    (sp.rules || []).forEach(function (rule) {
      var row = doc.createElement('tr');
      var cond = doc.createElement('td');
      cond.className = 'mono';
      cond.textContent = rule.text || (rule.conditionType + ' ' + rule.pattern);
      row.appendChild(cond);
      var target = doc.createElement('td');
      target.textContent = rule.profileName;
      row.appendChild(target);
      var actions = doc.createElement('td');
      actions.className = 'actions';
      var edit = doc.createElement('button');
      edit.type = 'button';
      edit.className = 'small';
      edit.textContent = '编辑';
      edit.setAttribute('data-action', 'edit-switch');
      edit.setAttribute('data-index', rule.index);
      var clone = doc.createElement('button');
      clone.type = 'button';
      clone.className = 'small';
      clone.textContent = '克隆';
      clone.setAttribute('data-action', 'clone-switch');
      clone.setAttribute('data-index', rule.index);
      var del = doc.createElement('button');
      del.type = 'button';
      del.className = 'small danger';
      del.textContent = '删除';
      del.setAttribute('data-action', 'delete-switch');
      del.setAttribute('data-index', rule.index);
      actions.appendChild(edit);
      actions.appendChild(clone);
      actions.appendChild(del);
      row.appendChild(actions);
      tbody.appendChild(row);
    });
    if (state.editingSwitchIndex != null && !(sp.rules || []).some(function (r) { return r.index === state.editingSwitchIndex; })) {
      resetSwitchForm();
    }
    $('switch-empty').hidden = (sp.rules || []).length > 0;
    $('switch-empty').textContent = '这个情景模式还没有规则。';
    $('badge-switch').textContent = String((state.switchProfiles || []).reduce(function (n, s) { return n + (s.rules || []).length; }, 0));
    fillProfileOptions($('switch-target'), $('switch-target').value);
    fillProfileOptions($('switch-default'), sp.defaultProfileName);
    $('switch-default').disabled = false;
    syncRuleSetPanel();
  }

  async function loadSwitchProfiles() {
    state.switchProfiles = (await send('getSwitchProfiles')) || [];
    renderSwitchProfiles();
  }

  function setSwitchType(conditionType) {
    var select = $('switch-type');
    select.value = conditionType;
    if (select.value === conditionType) return;
    // 数据层可能返回静态列表未覆盖的条件类型（如 TrueCondition/FalseCondition），
    // 编辑时临时补一个选项，避免下拉框把值吞掉。
    var temp = doc.querySelector('#switch-type option[data-dynamic="1"]');
    if (!temp) {
      temp = doc.createElement('option');
      temp.setAttribute('data-dynamic', '1');
      select.appendChild(temp);
    }
    temp.value = conditionType;
    temp.textContent = conditionType;
    select.value = conditionType;
  }

  function resetSwitchForm() {
    state.editingSwitchIndex = null;
    $('switch-type').value = 'HostWildcardCondition';
    $('switch-pattern').value = '';
    fillProfileOptions($('switch-target'), 'direct');
    $('switch-form-title').textContent = '添加自动切换规则';
    $('switch-add').textContent = '添加规则';
    $('switch-cancel').hidden = true;
  }

  function findSwitchRule(index) {
    var sp = currentSwitchProfile();
    if (!sp) return null;
    return (sp.rules || []).filter(function (r) { return r.index === Number(index); })[0] || null;
  }

  function beginEditSwitch(index) {
    var rule = findSwitchRule(index);
    if (!rule) return;
    state.editingSwitchIndex = rule.index;
    setSwitchType(rule.conditionType);
    $('switch-pattern').value = rule.pattern || '';
    fillProfileOptions($('switch-target'), rule.profileName);
    $('switch-form-title').textContent = '编辑自动切换规则';
    $('switch-add').textContent = '保存修改';
    $('switch-cancel').hidden = false;
    setStatus('switch-msg', '正在编辑：' + (rule.text || rule.conditionType), '');
    $('switch-pattern').focus();
  }

  function cloneSwitchRule(index) {
    var rule = findSwitchRule(index);
    if (!rule) return;
    state.editingSwitchIndex = null;
    setSwitchType(rule.conditionType);
    $('switch-pattern').value = rule.pattern || '';
    fillProfileOptions($('switch-target'), rule.profileName);
    $('switch-form-title').textContent = '添加自动切换规则';
    $('switch-add').textContent = '添加规则';
    $('switch-cancel').hidden = true;
    setStatus('switch-msg', '已克隆条件，可修改后添加为新规则', '');
    $('switch-pattern').focus();
  }

  async function createSwitchProfile() {
    if (state.switchBusy) return;
    var name = String($('switch-new-name').value || '').trim();
    if (!name) {
      setStatus('switch-create-msg', '请填写情景模式名称', 'err');
      $('switch-new-name').focus();
      return;
    }
    if (findProfile(name)) {
      setStatus('switch-create-msg', '名称已存在：' + name, 'err');
      return;
    }
    state.switchBusy = true;
    $('switch-create').disabled = true;
    try {
      await send('addProfile', { name: name, profileType: 'SwitchProfile' });
      await reloadProfiles();
      await loadSwitchProfiles();
      $('switch-profile').value = name;
      renderSwitchRules();
      $('switch-new-name').value = '';
      setStatus('switch-create-msg', '已新建 ' + name + '，可在下方添加规则', 'ok');
    } catch (error) {
      setStatus('switch-create-msg', error.message || '新建失败', 'err');
    } finally {
      state.switchBusy = false;
      $('switch-create').disabled = false;
    }
  }

  async function addSwitchRule(event) {
    event.preventDefault();
    if (state.switchBusy) return;
    var sp = currentSwitchProfile();
    if (!sp) { setStatus('switch-msg', '没有可用的 SwitchProfile', 'err'); return; }
    var conditionType = $('switch-type').value;
    var pattern = $('switch-pattern').value.trim();
    var target = $('switch-target').value;
    var editingIndex = state.editingSwitchIndex;
    state.switchBusy = true;
    try {
      if (editingIndex != null) {
        await send('updateSwitchRule', sp.name, editingIndex, {
          conditionType: conditionType,
          pattern: pattern,
          targetName: target
        });
        await loadSwitchProfiles();
        resetSwitchForm();
        setStatus('switch-msg', '已更新规则：' + pattern, 'ok');
      } else {
        await send('addSwitchRule', sp.name, conditionType, pattern, target);
        await loadSwitchProfiles();
        $('switch-pattern').value = '';
        setStatus('switch-msg', '已添加规则：' + pattern, 'ok');
      }
    } catch (error) {
      setStatus('switch-msg', error.message || (editingIndex != null ? '更新失败' : '添加失败'), 'err');
    } finally {
      state.switchBusy = false;
    }
  }

  async function removeSwitchRule(index) {
    if (state.switchBusy) return;
    var sp = currentSwitchProfile();
    if (!sp) return;
    var rule = sp.rules.filter(function (r) { return r.index === Number(index); })[0];
    if (!askConfirm(formatDialog('dialog_deleteSwitchRule', { name: rule ? rule.text : '' }))) return;
    state.switchBusy = true;
    try {
      await send('removeSwitchRule', sp.name, Number(index));
      await loadSwitchProfiles();
      setStatus('switch-msg', '已删除', 'ok');
    } catch (error) {
      setStatus('switch-msg', error.message || '删除失败', 'err');
    } finally {
      state.switchBusy = false;
    }
  }

  async function changeSwitchDefault() {
    var sp = currentSwitchProfile();
    if (!sp) return;
    try {
      await send('setDefaultProfile', sp.name, $('switch-default').value);
      await loadSwitchProfiles();
      setStatus('switch-msg', '默认代理已改为 ' + $('switch-default').value, 'ok');
    } catch (error) {
      setStatus('switch-msg', error.message || '修改失败', 'err');
    }
  }

  // ---- W1/B0：自动切换规则集导入 / 导出（#switch-ruleset-card） ----
  // 后台接口：send('importSwitchRules', profileName, {text, format, mode, strict, defaultTarget})
  //           send('exportSwitchRules', profileName, {format, defaultTarget})
  // 结构：{added, duplicates, skipped, errors:[{line, reason, code, message}]}。
  var RULESET_FORMAT_FALLBACK = {
    auto: '自动识别',
    switchy: 'Switchy 行格式',
    autoproxy: 'AutoProxy',
    omega: 'Omega JSON'
  };
  var RULESET_FORMAT_KEY = {
    auto: 'switch.ruleset.formatAuto',
    switchy: 'switch.ruleset.formatSwitchy',
    autoproxy: 'switch.ruleset.formatAutoProxy',
    omega: 'switch.ruleset.formatOmega'
  };
  var RULESET_REASON_FALLBACK = {
    unknown_condition_type: '不支持的条件类型',
    missing_pattern: '缺少匹配模式',
    invalid_pattern: '匹配模式无效',
    missing_target: '缺少目标代理',
    invalid_target: '目标代理名称无效',
    invalid_condition: '条件无效',
    unknown_target: '目标代理不存在',
    line_too_long: '行长度超过上限',
    invalid_entry: '规则条目无效',
    invalid_rule: '规则无效',
    unsupported_pattern: '该格式不支持此匹配模式',
    non_default_target: 'AutoProxy 只能导出目标为兜底代理的规则',
    unsupported_condition: '该格式不支持此条件类型'
  };

  function ruleSetFormatLabel(format) {
    var name = String(format || '');
    var key = RULESET_FORMAT_KEY[name];
    return (key && tr(key)) || RULESET_FORMAT_FALLBACK[name] || name;
  }

  function ruleSetReasonLabel(reason) {
    if (!reason) return '';
    return tr('switch.ruleset.reason.' + reason) || RULESET_REASON_FALLBACK[reason] || '';
  }

  // ---- t7：从仓库地址（https）导入规则集 ----
  // 后台接口：send('importRulesFromUrl', profileName, url, {mode, defaultTarget})
  // 不传 strict：URL 导入默认容错，无法表达的远端规则逐条进入 errors 并计入 skipped/unexpressible。
  // 返回结构：{added, skipped, duplicates, errors, total, parsed, unexpressible, mode, format,
  //            sourceFormat, decoded, encoding, url, requestedUrl, redirects, bytes,
  //            defaultTarget, exceptionTarget?}。
  var RULESET_URL_ERROR_FALLBACK = {
    INVALID_URL: '地址无效：请输入以 https:// 开头的完整规则集链接。',
    UNSUPPORTED_PROTOCOL: '仅支持 https 地址；不支持 http、file 等协议，也不会向非 https 重定向目标发请求。',
    TOO_MANY_REDIRECTS: '重定向次数过多（最多 5 次），请改用最终直链。',
    REDIRECT_ERROR: '重定向响应异常（缺少有效的 Location），建议改用最终直链。',
    TIMEOUT: '下载超时（超过 15 秒），请检查网络或换一个更快的镜像地址。',
    TOO_LARGE: '规则集超过 10 MiB 上限，请改用精简版规则集。',
    HTTP_ERROR: '服务器返回错误（非 2xx 状态），请确认地址可公开访问。',
    NETWORK: '网络请求失败，请检查网络连接，或该地址是否可被当前网络访问。',
    EMPTY: '地址返回了空内容，或内容中没有可导入的规则。',
    PARSE_ERROR: '规则内容无法解析或已损坏；支持 GFWList Base64、AutoProxy、Switchy 行格式与 Omega JSON。',
    UNKNOWN_PROFILE: '所选自动切换情景模式不存在，请重新选择。',
    NOT_SWITCH_PROFILE: '所选情景模式不是自动切换模式。',
    RULE_UNKNOWN_TARGET: '目标代理不存在，请重新选择目标代理，或检查当前配置的默认代理。',
    INVALID_IMPORT_MODE: '导入模式无效，请重新选择合并或替换。'
  };

  function ruleSetUrlErrorCode(error) {
    if (!error) return '';
    var code = String(error.code || error.name || '');
    if (/^[A-Z][A-Z0-9_]+$/.test(code)) return code;
    if (Array.isArray(error.args) && typeof error.args[0] === 'string' &&
        /^[A-Z][A-Z0-9_]+$/.test(error.args[0])) return error.args[0];
    return '';
  }

  function ruleSetUrlErrorMessage(error) {
    var code = ruleSetUrlErrorCode(error);
    var detail = (error && error.message) ? String(error.message) : '';
    var hint = '';
    if (code) hint = tr('switch.ruleset.urlError.' + code) || RULESET_URL_ERROR_FALLBACK[code] || '';
    if (hint) {
      // 错误码提示在前；后台更具体的说明（HTTP 状态、行号、重定向原因等）括注在后。
      if (detail && detail !== hint && detail.indexOf(hint) < 0) return hint + '（' + detail + '）';
      return hint;
    }
    return detail || tr('switch.ruleset.urlFailed') || '从地址导入失败';
  }

  function ruleSetUrlFormatLabel(result) {
    result = result || {};
    if (result.decoded || result.sourceFormat === 'gfwlist') {
      return tr('switch.ruleset.urlFormatGfwlist') || 'GFWList（Base64 → AutoProxy）';
    }
    var format = result.sourceFormat || result.format || '';
    var label = ruleSetFormatLabel(format);
    return label || '—';
  }

  function ruleSetUrlMeta(result) {
    result = result || {};
    var redirects = Number(result.redirects) || 0;
    if (redirects > 0 && result.url) {
      return tr('switch.ruleset.urlRedirected', { redirects: redirects, url: result.url })
        || ('已跟随 ' + redirects + ' 次重定向，最终地址：' + result.url);
    }
    return '';
  }

  // 结构化 errors → <li data-line data-reason data-code>。严格模式拒绝时 background
  // 的 encodeError 已透传 errors；这里只负责按行号/原因渲染，不解析 message 文本。
  function renderRuleSetErrorList(list, errors) {
    if (!list) return;
    list.textContent = '';
    var items = Array.isArray(errors) ? errors : [];
    items.forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      var line = (item.line != null && Number(item.line) > 0) ? Number(item.line) : null;
      var reason = item.reason != null ? String(item.reason) : '';
      var code = item.code != null ? String(item.code) : '';
      var message = item.message != null ? String(item.message) : '';
      var li = doc.createElement('li');
      li.setAttribute('data-line', line != null ? String(line) : '');
      li.setAttribute('data-reason', reason);
      if (code) li.setAttribute('data-code', code);
      var text = '';
      if (line != null) text += (tr('switch.ruleset.errorLine', { line: line }) || ('第 ' + line + ' 行')) + '：';
      var label = ruleSetReasonLabel(reason);
      text += label || reason || code || 'error';
      if (message && message !== label && message !== reason) text += '（' + message + '）';
      li.textContent = text;
      list.appendChild(li);
    });
  }

  function renderRuleSetSummary(report) {
    var summary = $('switch-ruleset-summary');
    if (!summary) return;
    report = report || {};
    summary.hidden = false;
    if ($('switch-ruleset-count-added')) $('switch-ruleset-count-added').textContent = String(report.added || 0);
    if ($('switch-ruleset-count-duplicates')) $('switch-ruleset-count-duplicates').textContent = String(report.duplicates || 0);
    if ($('switch-ruleset-count-skipped')) $('switch-ruleset-count-skipped').textContent = String(report.skipped || 0);
    renderRuleSetErrorList($('switch-ruleset-errors'), report.errors || []);
  }

  function renderRuleSetExportErrors(errors) {
    var list = $('switch-ruleset-export-errors');
    if (!list) return;
    var items = Array.isArray(errors) ? errors : [];
    list.hidden = items.length === 0;
    renderRuleSetErrorList(list, items);
  }

  // ---- t7：URL 导入结果摘要 / 加载进度 / 状态提示 ----
  function resetRuleUrlSummary() {
    var summary = $('switch-ruleset-url-summary');
    if (summary) {
      summary.hidden = true;
      summary.removeAttribute('data-state');
    }
    if ($('switch-ruleset-url-format')) $('switch-ruleset-url-format').textContent = '—';
    ['switch-ruleset-url-total', 'switch-ruleset-url-added', 'switch-ruleset-url-duplicates', 'switch-ruleset-url-skipped'].forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = '0';
    });
    var meta = $('switch-ruleset-url-meta');
    if (meta) { meta.textContent = ''; meta.hidden = true; }
    var errors = $('switch-ruleset-url-errors');
    if (errors) { errors.textContent = ''; errors.hidden = true; }
  }

  function renderRuleUrlSummary(report) {
    report = report || {};
    var summary = $('switch-ruleset-url-summary');
    if (!summary) return;
    summary.hidden = false;
    summary.setAttribute('data-state', report.state || 'ok');
    if ($('switch-ruleset-url-format')) $('switch-ruleset-url-format').textContent = report.formatLabel || '—';
    if ($('switch-ruleset-url-total')) $('switch-ruleset-url-total').textContent = String(Number(report.total) || 0);
    if ($('switch-ruleset-url-added')) $('switch-ruleset-url-added').textContent = String(Number(report.added) || 0);
    if ($('switch-ruleset-url-duplicates')) $('switch-ruleset-url-duplicates').textContent = String(Number(report.duplicates) || 0);
    if ($('switch-ruleset-url-skipped')) $('switch-ruleset-url-skipped').textContent = String(Number(report.skipped) || 0);
    var meta = $('switch-ruleset-url-meta');
    if (meta) {
      var metaText = report.meta ? String(report.meta) : '';
      meta.textContent = metaText;
      meta.hidden = !metaText;
    }
    var errors = Array.isArray(report.errors) ? report.errors : [];
    var list = $('switch-ruleset-url-errors');
    if (list) {
      renderRuleSetErrorList(list, errors);
      list.hidden = errors.length === 0;
    }
  }

  function setRuleUrlStatus(text, tone, code) {
    setStatus('switch-ruleset-url-msg', text, tone);
    var el = $('switch-ruleset-url-msg');
    if (!el) return;
    if (code) el.setAttribute('data-code', code);
    else el.removeAttribute('data-code');
  }

  function setRuleUrlProgress(visible, text) {
    var progress = $('switch-ruleset-url-progress');
    if (progress) progress.hidden = !visible;
    var label = $('switch-ruleset-url-progress-text');
    if (label && text != null) label.textContent = text;
    var btn = $('switch-ruleset-url-import');
    if (btn) {
      btn.setAttribute('aria-busy', visible ? 'true' : 'false');
      btn.disabled = visible || !currentSwitchProfile();
      btn.textContent = visible
        ? (tr('switch.ruleset.urlImporting') || '正在导入…')
        : (tr('switch.ruleset.urlImport') || '从地址导入');
    }
  }

  function resetRuleSetUrlOutput() {
    resetRuleUrlSummary();
    setRuleUrlStatus('', '', '');
    var input = $('switch-ruleset-url');
    if (input) input.value = '';
    var progress = $('switch-ruleset-url-progress');
    if (progress) progress.hidden = true;
  }

  function resetRuleSetOutput() {
    state.ruleImportProfile = null;
    state.ruleExportFormat = '';
    var summary = $('switch-ruleset-summary');
    if (summary) summary.hidden = true;
    ['switch-ruleset-count-added', 'switch-ruleset-count-duplicates', 'switch-ruleset-count-skipped'].forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = '0';
    });
    var errors = $('switch-ruleset-errors');
    if (errors) errors.textContent = '';
    var exportErrors = $('switch-ruleset-export-errors');
    if (exportErrors) { exportErrors.textContent = ''; exportErrors.hidden = true; }
    var exportText = $('switch-ruleset-export-text');
    if (exportText) exportText.value = '';
    setStatus('switch-ruleset-msg', '', '');
    setStatus('switch-ruleset-export-msg', '', '');
    // t7：切换情景模式时同步清空 URL 导入的地址、进度、摘要与提示。
    resetRuleSetUrlOutput();
  }

  // 当前选中 SwitchProfile 变化时：目标代理下拉回到该 profile 的兜底代理；
  // 其余情况保留用户选择（fillProfileOptions 在首选不存在时回退第一项）。
  function syncRuleSetPanel() {
    var sp = currentSwitchProfile();
    var hasProfile = !!sp;
    var ruleImportBusy = state.ruleImportBusy || state.ruleUrlImportBusy;
    var target = $('switch-ruleset-default-target');
    if (target) {
      if (hasProfile) {
        var preferred = state.ruleImportProfile === sp.name
          ? target.value
          : (sp.defaultProfileName || 'direct');
        fillProfileOptions(target, preferred);
        target.disabled = ruleImportBusy;
      } else {
        target.textContent = '';
        target.disabled = true;
      }
    }
    var defaultProfileEl = $('switch-ruleset-url-default-profile');
    if (defaultProfileEl) defaultProfileEl.textContent = hasProfile ? (sp.defaultProfileName || '—') : '—';
    if ($('switch-ruleset-import')) $('switch-ruleset-import').disabled = !hasProfile || ruleImportBusy;
    if ($('switch-ruleset-url-import')) $('switch-ruleset-url-import').disabled = !hasProfile || ruleImportBusy;
    if ($('switch-ruleset-export')) $('switch-ruleset-export').disabled = !hasProfile || state.ruleExportBusy;
    if ($('switch-ruleset-copy')) $('switch-ruleset-copy').disabled = !hasProfile;
    if ($('switch-ruleset-download')) $('switch-ruleset-download').disabled = !hasProfile;
    if ($('switch-ruleset-format')) $('switch-ruleset-format').disabled = !hasProfile || ruleImportBusy;
    if ($('switch-ruleset-mode')) $('switch-ruleset-mode').disabled = !hasProfile || ruleImportBusy;
    if ($('switch-ruleset-invalid')) $('switch-ruleset-invalid').disabled = !hasProfile || ruleImportBusy;
    if ($('switch-ruleset-export-format')) $('switch-ruleset-export-format').disabled = !hasProfile;
    if (hasProfile) state.ruleImportProfile = sp.name;
    else state.ruleImportProfile = null;
  }

  async function importRuleSetFromUi() {
    if (state.ruleImportBusy || state.ruleUrlImportBusy) return;
    var sp = currentSwitchProfile();
    if (!sp) {
      setStatus('switch-ruleset-msg', tr('switch.ruleset.noProfile') || '请先选择一个自动切换情景模式。', 'err');
      return;
    }
    var textEl = $('switch-ruleset-text');
    var text = textEl ? String(textEl.value || '') : '';
    if (!text.trim()) {
      setStatus('switch-ruleset-msg', tr('switch.ruleset.emptyText') || '请先粘贴要导入的规则文本。', 'err');
      if (textEl && textEl.focus) textEl.focus();
      return;
    }
    var format = $('switch-ruleset-format') ? ($('switch-ruleset-format').value || 'auto') : 'auto';
    var mode = $('switch-ruleset-mode') ? ($('switch-ruleset-mode').value || 'merge') : 'merge';
    var invalidMode = $('switch-ruleset-invalid') ? ($('switch-ruleset-invalid').value || 'strict') : 'strict';
    var targetEl = $('switch-ruleset-default-target');
    var defaultTarget = targetEl ? String(targetEl.value || '') : '';
    // 替换模式会清空旧规则：先确认，取消时不发送任何消息、不改任何状态。
    if (mode === 'replace') {
      var count = (sp.rules || []).length;
      var confirmText = tr('switch.ruleset.confirmReplace', { name: sp.name, count: count })
        || ('替换模式会清空「' + sp.name + '」当前的 ' + count + ' 条规则，并替换为导入文本中的规则。确定继续吗？');
      if (!askConfirm(confirmText)) {
        setStatus('switch-ruleset-msg', tr('switch.ruleset.replaceCancelled') || '已取消导入：替换模式需要确认。', '');
        return;
      }
    }
    var payload = { text: text, format: format, mode: mode, strict: invalidMode !== 'skip' };
    if (defaultTarget) payload.defaultTarget = defaultTarget;
    state.ruleImportBusy = true;
    if ($('switch-ruleset-import')) $('switch-ruleset-import').disabled = true;
    if ($('switch-ruleset-url-import')) $('switch-ruleset-url-import').disabled = true;
    setStatus('switch-ruleset-msg', tr('switch.ruleset.importing') || '正在导入规则集…', '');
    try {
      var result = (await send('importSwitchRules', sp.name, payload)) || {};
      var added = Number(result.added) || 0;
      var duplicates = Number(result.duplicates) || 0;
      var skipped = Number(result.skipped) || 0;
      var errors = Array.isArray(result.errors) ? result.errors : [];
      renderRuleSetSummary({ added: added, duplicates: duplicates, skipped: skipped, errors: errors });
      var formatLabel = ruleSetFormatLabel(result.format || format);
      var message;
      if (added > 0) {
        message = tr('switch.ruleset.imported', { added: added, duplicates: duplicates, skipped: skipped, format: formatLabel })
          || ('已导入 ' + added + ' 条规则（' + formatLabel + '），重复 ' + duplicates + ' 条，跳过 ' + skipped + ' 条。');
      } else {
        message = tr('switch.ruleset.importNoChange', { duplicates: duplicates, skipped: skipped })
          || ('没有新增规则（重复 ' + duplicates + ' 条，跳过 ' + skipped + ' 条）。');
      }
      // 导入成功后重渲染规则表与计数（loadSwitchProfiles → renderSwitchProfiles → renderSwitchRules）。
      await loadSwitchProfiles();
      setStatus('switch-ruleset-msg', message, errors.length ? '' : (added > 0 ? 'ok' : ''));
    } catch (error) {
      var failedErrors = (error && Array.isArray(error.errors)) ? error.errors.slice() : [];
      if (!failedErrors.length && error && error.line != null) {
        failedErrors.push({ line: error.line, reason: error.reason, code: error.code || error.name, message: error.message });
      }
      renderRuleSetSummary({ added: 0, duplicates: 0, skipped: failedErrors.length, errors: failedErrors });
      setStatus('switch-ruleset-msg', (error && error.message) || tr('switch.ruleset.importFailed') || '导入失败', 'err');
    } finally {
      state.ruleImportBusy = false;
      if ($('switch-ruleset-import')) $('switch-ruleset-import').disabled = !currentSwitchProfile();
      if ($('switch-ruleset-url-import')) $('switch-ruleset-url-import').disabled = !currentSwitchProfile();
      syncRuleSetPanel();
    }
  }

  // t7：从仓库地址（https）导入规则集。复用同一张卡片的模式（合并/替换）与目标代理下拉；
  // 替换前确认；URL 导入不传 strict，后台默认容错并报告无法表达的规则；失败时原规则保持不变。
  async function importRuleSetFromUrlFromUi() {
    if (state.ruleUrlImportBusy || state.ruleImportBusy) return;
    var sp = currentSwitchProfile();
    if (!sp) {
      setRuleUrlStatus(tr('switch.ruleset.noProfile') || '请先选择一个自动切换情景模式。', 'err', '');
      return;
    }
    var urlEl = $('switch-ruleset-url');
    var url = urlEl ? String(urlEl.value || '').trim() : '';
    if (!url) {
      setRuleUrlStatus(tr('switch.ruleset.urlEmpty') || '请先粘贴规则集地址（仅支持 https）。', 'err', 'EMPTY_URL');
      if (urlEl && urlEl.focus) urlEl.focus();
      return;
    }
    var mode = $('switch-ruleset-mode') ? ($('switch-ruleset-mode').value || 'merge') : 'merge';
    var targetEl = $('switch-ruleset-default-target');
    var defaultTarget = targetEl ? String(targetEl.value || '') : '';
    // 替换模式会清空旧规则：先确认；取消时不发消息、不改状态、不触碰规则。
    if (mode === 'replace') {
      var count = (sp.rules || []).length;
      var confirmText = tr('switch.ruleset.confirmReplaceUrl', { name: sp.name, count: count })
        || ('替换模式会清空「' + sp.name + '」当前的 ' + count + ' 条规则，并替换为从地址导入的规则。确定继续吗？');
      if (!askConfirm(confirmText)) {
        setRuleUrlStatus(tr('switch.ruleset.replaceCancelled') || '已取消导入：替换模式需要确认。', '', '');
        return;
      }
    }
    var payload = { mode: mode };
    if (defaultTarget) payload.defaultTarget = defaultTarget;
    // 注意：不传 strict —— URL 导入默认容错（无法表达的规则逐条报告，其余照常导入）。
    state.ruleUrlImportBusy = true;
    resetRuleUrlSummary();
    setRuleUrlStatus('', '', '');
    if ($('switch-ruleset-url-import')) $('switch-ruleset-url-import').disabled = true;
    if ($('switch-ruleset-import')) $('switch-ruleset-import').disabled = true;
    if ($('switch-ruleset-mode')) $('switch-ruleset-mode').disabled = true;
    if (targetEl) targetEl.disabled = true;
    setRuleUrlProgress(true, tr('switch.ruleset.urlLoading') || '正在从地址下载并解析规则集…');
    try {
      var result = (await send('importRulesFromUrl', sp.name, url, payload)) || {};
      var formatLabel = ruleSetUrlFormatLabel(result);
      var total = Number(result.total);
      if (!isFinite(total)) total = 0;
      var added = Number(result.added) || 0;
      var duplicates = Number(result.duplicates) || 0;
      var skipped = Number(result.skipped);
      if (!isFinite(skipped)) skipped = Number(result.unexpressible) || 0;
      var errors = Array.isArray(result.errors) ? result.errors : [];
      renderRuleUrlSummary({
        state: 'ok',
        formatLabel: formatLabel,
        total: total,
        added: added,
        duplicates: duplicates,
        skipped: skipped,
        errors: errors,
        meta: ruleSetUrlMeta(result)
      });
      var message;
      if (added > 0) {
        message = tr('switch.ruleset.urlImported', {
          total: total, added: added, duplicates: duplicates, skipped: skipped, format: formatLabel
        }) || ('已从地址导入：共 ' + total + ' 条规则（' + formatLabel + '），新增 ' + added + ' 条，重复 ' + duplicates + ' 条，跳过/无法表达 ' + skipped + ' 条。');
      } else {
        message = tr('switch.ruleset.urlImportNoChange', {
          total: total, duplicates: duplicates, skipped: skipped, format: formatLabel
        }) || ('没有新增规则：共 ' + total + ' 条规则（' + formatLabel + '），重复 ' + duplicates + ' 条，跳过/无法表达 ' + skipped + ' 条。');
      }
      // 导入成功后重渲染规则表与计数（loadSwitchProfiles → renderSwitchProfiles → renderSwitchRules）。
      await loadSwitchProfiles();
      setRuleUrlStatus(message, errors.length ? '' : (added > 0 ? 'ok' : ''), '');
    } catch (error) {
      // 后台原子写入：失败时原 profile/规则/revision 不变；这里只展示原因，不刷新或改写规则表。
      var failedCode = ruleSetUrlErrorCode(error);
      var failedErrors = (error && Array.isArray(error.errors)) ? error.errors.slice() : [];
      if (!failedErrors.length && error && error.line != null) {
        failedErrors.push({ line: error.line, reason: error.reason, code: error.code || error.name, message: error.message });
      }
      if (failedErrors.length) {
        renderRuleUrlSummary({
          state: 'error', formatLabel: '—', total: 0, added: 0, duplicates: 0,
          skipped: failedErrors.length, errors: failedErrors, meta: ''
        });
      } else {
        resetRuleUrlSummary();
      }
      setRuleUrlStatus(ruleSetUrlErrorMessage(error), 'err', failedCode || 'ERROR');
    } finally {
      state.ruleUrlImportBusy = false;
      setRuleUrlProgress(false, '');
      syncRuleSetPanel();
    }
  }

  function ruleSetExportFilename(name, format) {
    var safe = String(name || 'switch').replace(/[^\w\u4e00-\u9fff.-]/g, '_') || 'switch';
    if (format === 'omega') return 'SwitchRules_' + safe + '.json';
    return 'SwitchRules_' + safe + '.txt';
  }

  async function exportRuleSetFromUi() {
    if (state.ruleExportBusy) return;
    var sp = currentSwitchProfile();
    if (!sp) {
      setStatus('switch-ruleset-export-msg', tr('switch.ruleset.noProfile') || '请先选择一个自动切换情景模式。', 'err');
      return;
    }
    var format = $('switch-ruleset-export-format') ? ($('switch-ruleset-export-format').value || 'switchy') : 'switchy';
    var targetEl = $('switch-ruleset-default-target');
    var opts = { format: format };
    if (targetEl && targetEl.value) opts.defaultTarget = targetEl.value;
    state.ruleExportBusy = true;
    if ($('switch-ruleset-export')) $('switch-ruleset-export').disabled = true;
    setStatus('switch-ruleset-export-msg', tr('switch.ruleset.exporting') || '正在导出规则集…', '');
    try {
      var result = (await send('exportSwitchRules', sp.name, opts)) || {};
      var text = String(result.text || '');
      var actualFormat = String(result.format || format);
      state.ruleExportFormat = actualFormat;
      if ($('switch-ruleset-export-text')) $('switch-ruleset-export-text').value = text;
      var errors = Array.isArray(result.errors) ? result.errors : [];
      renderRuleSetExportErrors(errors);
      var count = Number(result.count) || 0;
      var label = ruleSetFormatLabel(actualFormat);
      var message = tr('switch.ruleset.exported', { count: count, format: label })
        || ('已导出 ' + count + ' 条规则（' + label + '）。');
      var skipped = Number(result.skipped) || 0;
      if (skipped > 0) {
        message += ' ' + (tr('switch.ruleset.exportSkipped', { skipped: skipped })
          || ('有 ' + skipped + ' 条规则无法用该格式表达，已跳过。'));
      }
      setStatus('switch-ruleset-export-msg', message, skipped > 0 ? '' : 'ok');
    } catch (error) {
      state.ruleExportFormat = '';
      if ($('switch-ruleset-export-text')) $('switch-ruleset-export-text').value = '';
      var exportErrors = (error && Array.isArray(error.errors)) ? error.errors : [];
      renderRuleSetExportErrors(exportErrors);
      setStatus('switch-ruleset-export-msg', (error && error.message) || tr('switch.ruleset.exportFailed') || '导出失败', 'err');
    } finally {
      state.ruleExportBusy = false;
      if ($('switch-ruleset-export')) $('switch-ruleset-export').disabled = !currentSwitchProfile();
    }
  }

  function copyRuleSetExport() {
    var textEl = $('switch-ruleset-export-text');
    var text = textEl ? String(textEl.value || '') : '';
    if (!text) {
      setStatus('switch-ruleset-export-msg', tr('switch.ruleset.nothingToExport') || '请先点击「导出当前规则集」。', 'err');
      return;
    }
    var done = function () {
      setStatus('switch-ruleset-export-msg', tr('switch.ruleset.copied') || '已复制到剪贴板。', 'ok');
    };
    var fallback = function () {
      if (textEl && textEl.focus) textEl.focus();
      if (textEl && textEl.select) textEl.select();
      try {
        if (doc.execCommand('copy')) return done();
      } catch (error) { /* ignore */ }
      setStatus('switch-ruleset-export-msg', tr('switch.ruleset.copyFailed') || '复制失败，请手动全选复制。', 'err');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  function downloadRuleSetExport() {
    try {
      var textEl = $('switch-ruleset-export-text');
      var text = textEl ? String(textEl.value || '') : '';
      if (!text) {
        setStatus('switch-ruleset-export-msg', tr('switch.ruleset.nothingToExport') || '请先点击「导出当前规则集」。', 'err');
        return;
      }
      var sp = currentSwitchProfile();
      var format = state.ruleExportFormat
        || ($('switch-ruleset-export-format') ? $('switch-ruleset-export-format').value : 'switchy')
        || 'switchy';
      var filename = ruleSetExportFilename(sp ? sp.name : 'switch', format);
      var mime = format === 'omega' ? 'application/json' : 'text/plain';
      var blob = new Blob([text], { type: mime + ';charset=utf-8' });
      var url = '';
      try {
        if (window.URL && typeof window.URL.createObjectURL === 'function') {
          url = window.URL.createObjectURL(blob);
        }
      } catch (error) { url = ''; }
      var isBlobUrl = !!url;
      if (!url) url = 'data:' + mime + ';charset=utf-8,' + encodeURIComponent(text);
      var anchor = doc.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = 'none';
      doc.body.appendChild(anchor);
      anchor.click();
      doc.body.removeChild(anchor);
      if (isBlobUrl) {
        setTimeout(function () {
          try { window.URL.revokeObjectURL(url); } catch (error) { /* ignore */ }
        }, 0);
      }
      setStatus('switch-ruleset-export-msg', tr('switch.ruleset.downloaded', { filename: filename })
        || ('已生成规则文件：' + filename), 'ok');
    } catch (error) {
      setStatus('switch-ruleset-export-msg', (tr('switch.ruleset.downloadFailed', { message: (error && error.message) || '' })
        || ('文件下载失败：' + ((error && error.message) || ''))), 'err');
    }
  }

  function bindRuleSetUi() {
    if ($('switch-ruleset-import')) $('switch-ruleset-import').addEventListener('click', importRuleSetFromUi);
    if ($('switch-ruleset-url-import')) $('switch-ruleset-url-import').addEventListener('click', importRuleSetFromUrlFromUi);
    if ($('switch-ruleset-url')) $('switch-ruleset-url').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        importRuleSetFromUrlFromUi();
      }
    });
    if ($('switch-ruleset-export')) $('switch-ruleset-export').addEventListener('click', exportRuleSetFromUi);
    if ($('switch-ruleset-copy')) $('switch-ruleset-copy').addEventListener('click', copyRuleSetExport);
    if ($('switch-ruleset-download')) $('switch-ruleset-download').addEventListener('click', downloadRuleSetExport);
  }

  // ---- 表单：代理服务器 ----
  function normalizePort(raw) {
    var port = Number(String(raw || '').trim());
    if (!isFinite(port) || port < 1 || port > 65535 || Math.floor(port) !== port) return null;
    return port;
  }

  function normalizeHost(raw) {
    var host = String(raw || '').trim().toLowerCase();
    if (!host) return '';
    if (host.indexOf('://') >= 0) {
      try { host = new URL(host).hostname; } catch (error) { return ''; }
    }
    host = host.split('/')[0].split('?')[0].split('#')[0];
    return host.replace(/:\d+$/, '');
  }

  function currentFormType() {
    var select = $('profile-type');
    return select ? select.value : 'FixedProfile';
  }

  function selectedColor() {
    var custom = $('profile-color-custom');
    var customValue = custom ? String(custom.value || '').trim() : '';
    if (customValue) return /^#[0-9a-fA-F]{6}$/.test(customValue) ? customValue.toLowerCase() : '';
    var checked = doc.querySelector('#profile-color-swatches input[name="profile-color"]:checked');
    return checked ? checked.value : '';
  }

  function setSelectedColor(color) {
    var value = color || '';
    var inputs = doc.querySelectorAll('#profile-color-swatches input[name="profile-color"]');
    var matched = false;
    Array.prototype.forEach.call(inputs, function (input) { if (input.value === value) matched = true; });
    Array.prototype.forEach.call(inputs, function (input) {
      input.checked = matched ? input.value === value : input.value === '';
    });
    if ($('profile-color-custom')) $('profile-color-custom').value = value && !matched ? value : '';
  }

  // ---- B1：按协议分支的凭据草稿与 Virtual 继承色 ----
  function propForProto(proto) {
    return proto === 'http' ? 'proxyForHttp' : proto === 'https' ? 'proxyForHttps' : 'proxyForFtp';
  }

  function resetAuthDraft(profile) {
    state.authDraft = {};
    state.authEditingProto = null;
    if (profile && profile.auth) {
      PROTOCOLS.forEach(function (proto) {
        var item = profile.auth[propForProto(proto)];
        if (item) state.authDraft[proto] = { username: item.username || '', password: item.password || '' };
      });
    }
    if ($('auth-dialog')) $('auth-dialog').hidden = true;
    if ($('auth-dialog-msg')) setStatus('auth-dialog-msg', '', '');
    updateAuthButtons();
  }

  function updateAuthButtons() {
    PROTOCOLS.forEach(function (proto) {
      var btn = $('profile-' + proto + '-auth-btn');
      if (!btn) return;
      var has = !!(state.authDraft && state.authDraft[proto]);
      btn.textContent = has ? '已设凭据' : '凭据';
      btn.classList.toggle('has-auth', has);
      btn.setAttribute('aria-label', PROTOCOL_LABELS[proto] + ' 分支凭据' + (has ? '（已设置）' : '（未设置）'));
      btn.title = PROTOCOL_LABELS[proto] + ' 分支' + (has ? '已设置凭据，点击修改或清除' : '未设置凭据，点击添加');
    });
  }

  function openAuthDialog(proto) {
    if (PROTOCOLS.indexOf(proto) < 0 || !$('auth-dialog')) return;
    state.authEditingProto = proto;
    var draft = state.authDraft && state.authDraft[proto];
    $('auth-dialog-user').value = draft ? draft.username : '';
    $('auth-dialog-pass').value = draft ? draft.password : '';
    $('auth-dialog-proto-note').textContent = '为 ' + PROTOCOL_LABELS[proto] + ' 分支（' + propForProto(proto) + '）单独设置代理认证；留空用户名与密码后保存或点「清除该分支凭据」会移除该分支凭据，不影响其他分支。';
    setStatus('auth-dialog-msg', '', '');
    $('auth-dialog').hidden = false;
    $('auth-dialog-user').focus();
  }

  function closeAuthDialog() {
    state.authEditingProto = null;
    if ($('auth-dialog')) $('auth-dialog').hidden = true;
    if ($('auth-dialog-msg')) setStatus('auth-dialog-msg', '', '');
  }

  function saveAuthDialog() {
    var proto = state.authEditingProto;
    if (!proto) return;
    var user = String($('auth-dialog-user').value || '');
    var pass = String($('auth-dialog-pass').value || '');
    state.authDraft = state.authDraft || {};
    if (!user && pass) {
      setStatus('auth-dialog-msg', '填写密码前请先填写认证用户名', 'err');
      $('auth-dialog-user').focus();
      return;
    }
    if (!user) delete state.authDraft[proto];
    else state.authDraft[proto] = { username: user, password: pass };
    closeAuthDialog();
    updateAuthButtons();
    setStatus('profile-msg', user ? '已记录 ' + PROTOCOL_LABELS[proto] + ' 分支凭据，保存代理后生效' : '已清除 ' + PROTOCOL_LABELS[proto] + ' 分支凭据，保存代理后生效', '');
  }

  function clearAuthDialog() {
    var proto = state.authEditingProto;
    if (!proto) return;
    if (state.authDraft) delete state.authDraft[proto];
    closeAuthDialog();
    updateAuthButtons();
    setStatus('profile-msg', '已清除 ' + PROTOCOL_LABELS[proto] + ' 分支凭据，保存代理后生效', '');
  }

  // VirtualProfile 没有自身颜色时显示目标代理的颜色（只读继承，不写回自身）。
  function inheritedVirtualColor(profile) {
    if (!profile || profile.color) return null;
    var targetName = profile.defaultProfileName || ($('profile-target') ? $('profile-target').value : '');
    var target = targetName ? findProfile(targetName) : null;
    if (!target) return null;
    if (target.profileType === 'VirtualProfile' && !target.color) {
      // 跟随一层虚拟目标，防止循环引用。
      var nextName = target.defaultProfileName;
      var next = nextName && nextName !== target.name ? findProfile(nextName) : null;
      target = next || null;
    }
    if (!target || !target.color || !/^#[0-9a-fA-F]{6}$/.test(target.color)) return null;
    return { name: target.name, color: target.color };
  }

  function updateInheritedColorNote() {
    var note = $('profile-color-inherited');
    if (!note) return;
    var profile = state.editingProfile ? findProfile(state.editingProfile) : null;
    var inherited = profile && profile.profileType === 'VirtualProfile' ? inheritedVirtualColor(profile) : null;
    if (!inherited) {
      note.hidden = true;
      note.textContent = '';
      note.removeAttribute('data-color');
      note.removeAttribute('data-from');
      return;
    }
    note.hidden = false;
    note.setAttribute('data-color', inherited.color);
    note.setAttribute('data-from', inherited.name);
    note.textContent = '继承目标色：当前未设置自定义颜色，将继承「' + inherited.name + '」的颜色 ' + inherited.color + '；选择上方色块或填写自定义颜色可覆盖。';
  }

  function setProtocolRow(proto, endpoint) {
    $('profile-' + proto + '-scheme').value = (endpoint && endpoint.scheme) || 'http';
    $('profile-' + proto + '-host').value = (endpoint && endpoint.host) || '';
    $('profile-' + proto + '-port').value = (endpoint && endpoint.port) || '';
  }

  function setProtocolRows(profile) {
    PROTOCOLS.forEach(function (proto) {
      var prop = proto === 'http' ? 'proxyForHttp' : proto === 'https' ? 'proxyForHttps' : 'proxyForFtp';
      setProtocolRow(proto, profile ? profile[prop] : null);
    });
  }

  function readProtocolRows() {
    var perProtocol = {};
    for (var i = 0; i < PROTOCOLS.length; i++) {
      var proto = PROTOCOLS[i];
      var host = normalizeHost($('profile-' + proto + '-host').value);
      var portRaw = String($('profile-' + proto + '-port').value || '').trim();
      if (!host && !portRaw) {
        perProtocol[proto] = null;
        continue;
      }
      if (!host) {
        return { error: PROTOCOL_LABELS[proto] + ' 分支需要填写主机，例如 127.0.0.1' };
      }
      var port = normalizePort(portRaw);
      if (!port) {
        return { error: PROTOCOL_LABELS[proto] + ' 分支的端口需为 1 ~ 65535 的整数' };
      }
      perProtocol[proto] = {
        scheme: $('profile-' + proto + '-scheme').value,
        host: host,
        port: port
      };
    }
    return { perProtocol: perProtocol };
  }

  // 根据所选情景模式类型展示对应字段；编辑已有 PAC 时只允许改名与颜色。
  function syncProfileTypeFields() {
    var type = currentFormType();
    var isFixed = type === 'FixedProfile';
    var isPac = type === 'PacProfile';
    var isSwitch = type === 'SwitchProfile';
    var isVirtual = type === 'VirtualProfile';
    var isRuleList = type === 'RuleListProfile';
    $('profile-fixed-fields').hidden = !isFixed;
    $('profile-pac-fields').hidden = !isPac;
    if ($('profile-rulelist-fields')) $('profile-rulelist-fields').hidden = !isRuleList;
    $('profile-per-protocol').hidden = !isFixed;
    $('profile-auth-fields').hidden = !isFixed;
    $('profile-target-fields').hidden = !(isSwitch || isVirtual);
    if ($('profile-target-label')) {
      $('profile-target-label').textContent = isSwitch ? '兜底目标代理（规则都不命中时）' : '默认目标代理';
    }
    if ($('profile-target-note')) {
      $('profile-target-note').textContent = isSwitch
        ? '自动切换时所有规则都不命中便使用这个代理；规则可在「自动切换」页维护。'
        : '虚拟代理把请求转发到另一个代理；可选 direct 或任意已存在的代理。';
    }
    if ($('profile-replace-btn')) {
      var canReplace = !!(isVirtual && state.editingProfile && PROFILE_TYPES.indexOf((findProfile(state.editingProfile) || {}).profileType) >= 0);
      $('profile-replace-btn').hidden = !canReplace;
    }
    if (!isVirtual && $('replace-ref-panel')) $('replace-ref-panel').hidden = true;
    if (!isFixed && $('auth-dialog')) $('auth-dialog').hidden = true;
    var typeSelect = $('profile-type');
    if (typeSelect) {
      // 后台没有「转换已有情景模式类型」的接口：编辑态锁定类型，避免选了别的类型却被静默忽略。
      typeSelect.disabled = !!state.editingProfile;
      typeSelect.title = state.editingProfile ? '已有情景模式暂不支持转换类型' : '';
    }
    var pacInput = $('profile-pac-url');
    if (pacInput) {
      pacInput.disabled = false;
      pacInput.title = '';
    }
    var pacScript = $('profile-pac-script');
    if (pacScript) pacScript.disabled = false;
    if ($('profile-pac-update')) {
      var pacEditable = !!(isPac && state.editingProfile && !state.pacUpdating);
      $('profile-pac-update').disabled = !pacEditable;
      $('profile-pac-update').title = pacEditable
        ? '从上方 PAC 地址重新下载脚本（下载失败时保留原有脚本）'
        : (isPac && state.editingProfile ? '正在更新…' : '保存 PAC 情景模式后可用');
    }
    if ($('profile-rulelist-update')) {
      var rlEditable = !!(isRuleList && state.editingProfile && !state.ruleListUpdating);
      $('profile-rulelist-update').disabled = !rlEditable;
      $('profile-rulelist-update').title = rlEditable
        ? '从订阅地址重新下载规则列表（下载失败时保留原有规则）'
        : (isRuleList && state.editingProfile ? '正在更新…' : '保存规则列表情景模式后可用');
    }
    if (isRuleList) {
      fillProfileSelectById('profile-match-profile', $('profile-match-profile') ? $('profile-match-profile').value || 'direct' : 'direct', state.editingProfile);
      fillProfileSelectById('profile-default-profile', $('profile-default-profile') ? $('profile-default-profile').value || 'direct' : 'direct', state.editingProfile);
    }
    if (isSwitch || isVirtual) {
      fillTargetOptions(state.pendingTarget || $('profile-target').value || 'direct', state.editingProfile);
    }
  }

  function resetProfileForm() {
    state.editingProfile = null;
    state.editingAuth = null;
    state.pendingTarget = null;
    $('profile-name').value = '';
    $('profile-name').disabled = false;
    if ($('profile-type')) $('profile-type').value = 'FixedProfile';
    $('profile-scheme').value = 'http';
    $('profile-host').value = '';
    $('profile-port').value = '';
    $('profile-bypass').value = '';
    if ($('profile-pac-url')) $('profile-pac-url').value = '';
    if ($('profile-pac-script')) $('profile-pac-script').value = '';
    state.pacUpdating = false;
    setStatus('profile-pac-msg', '', '');
    state.ruleListUpdating = false;
    if ($('profile-source-url')) $('profile-source-url').value = '';
    if ($('profile-format')) $('profile-format').value = 'Switchy';
    if ($('profile-rule-text')) $('profile-rule-text').value = '';
    if ($('profile-headers')) $('profile-headers').value = '';
    if ($('profile-match-profile')) $('profile-match-profile').value = 'direct';
    if ($('profile-default-profile')) $('profile-default-profile').value = 'direct';
    setStatus('profile-rulelist-msg', '', '');
    setProtocolRows(null);
    if ($('proxy-dns')) $('proxy-dns').checked = true;
    $('profile-auth-user').value = '';
    $('profile-auth-pass').value = '';
    if ($('profile-auth-toggle')) {
      $('profile-auth-toggle').textContent = '显示密码';
      $('profile-auth-toggle').setAttribute('aria-pressed', 'false');
    }
    $('profile-auth-pass').type = 'password';
    resetAuthDraft(null);
    setSelectedColor('');
    if ($('profile-color-inherited')) {
      $('profile-color-inherited').hidden = true;
      $('profile-color-inherited').textContent = '';
    }
    if ($('replace-ref-panel')) $('replace-ref-panel').hidden = true;
    if ($('replace-ref-msg')) setStatus('replace-ref-msg', '', '');
    if ($('profile-target')) fillTargetOptions('direct', null);
    $('profile-form-title').textContent = '添加代理';
    $('profile-save').textContent = '保存代理';
    $('profile-cancel').hidden = true;
    syncProfileTypeFields();
  }

  async function beginEditProfile(name) {
    var profile = findProfile(name);
    if (!profile) return;
    state.editingProfile = name;
    state.editingAuth = profile.auth || null;
    state.pendingTarget = profile.defaultProfileName || 'direct';
    var type = PROFILE_TYPES.indexOf(profile.profileType) >= 0 ? profile.profileType : 'FixedProfile';
    resetAuthDraft(type === 'FixedProfile' ? profile : null);
    $('profile-name').value = profile.name;
    // 编辑态放开名称：保存时若改名会调用 renameProfile 并同步引用。
    $('profile-name').disabled = false;
    if ($('profile-type')) $('profile-type').value = type;
    if (type === 'FixedProfile') {
      var p = profile.proxy || { scheme: 'http', host: '', port: '' };
      $('profile-scheme').value = p.scheme || 'http';
      $('profile-host').value = p.host || '';
      $('profile-port').value = p.port || '';
      $('profile-bypass').value = (profile.bypass || []).join('\n');
      setProtocolRows(profile);
      var fallbackAuth = profile.auth && profile.auth.fallbackProxy;
      $('profile-auth-user').value = fallbackAuth ? (fallbackAuth.username || '') : '';
      $('profile-auth-pass').value = fallbackAuth ? (fallbackAuth.password || '') : '';
      $('profile-auth-pass').type = 'password';
      if ($('profile-auth-toggle')) {
        $('profile-auth-toggle').textContent = '显示密码';
        $('profile-auth-toggle').setAttribute('aria-pressed', 'false');
      }
      if ($('proxy-dns')) $('proxy-dns').checked = profile.proxyDNS !== false;
      updateAuthButtons();
    } else if (type === 'PacProfile') {
      $('profile-pac-url').value = '';
      if ($('profile-pac-script')) $('profile-pac-script').value = '';
      setStatus('profile-pac-msg', '', '');
      try {
        var all = await send('getAll');
        if (state.editingProfile !== name) return;
        var raw = all && all['+' + name];
        if (raw && raw.pacUrl) $('profile-pac-url').value = raw.pacUrl;
        if (raw && typeof raw.pacScript === 'string' && $('profile-pac-script')) {
          $('profile-pac-script').value = raw.pacScript;
        }
      } catch (error) { /* 读取不到字段时留空即可 */ }
    } else if (type === 'RuleListProfile') {
      if ($('profile-source-url')) $('profile-source-url').value = profile.sourceUrl || '';
      if ($('profile-format')) $('profile-format').value = profile.format || 'Switchy';
      if ($('profile-rule-text')) $('profile-rule-text').value = '';
      if ($('profile-headers')) $('profile-headers').value = '';
      if ($('profile-match-profile')) $('profile-match-profile').value = profile.matchProfileName || 'direct';
      if ($('profile-default-profile')) $('profile-default-profile').value = profile.defaultProfileName || 'direct';
      setStatus('profile-rulelist-msg', '', '');
      try {
        var allRule = await send('getAll');
        if (state.editingProfile !== name) return;
        var rawRule = allRule && allRule['+' + name];
        if (rawRule) {
          if (typeof rawRule.sourceUrl === 'string' && $('profile-source-url')) $('profile-source-url').value = rawRule.sourceUrl;
          if (typeof rawRule.format === 'string' && $('profile-format')) $('profile-format').value = rawRule.format;
          if (typeof rawRule.ruleList === 'string' && $('profile-rule-text')) $('profile-rule-text').value = rawRule.ruleList;
          if (Array.isArray(rawRule.headers) && $('profile-headers')) {
            $('profile-headers').value = rawRule.headers.map(function (h) {
              return (h && h.name ? h.name + ': ' + (h.value || '') : '');
            }).filter(function (line) { return line; }).join('\n');
          }
          if (typeof rawRule.matchProfileName === 'string' && $('profile-match-profile')) $('profile-match-profile').value = rawRule.matchProfileName;
          if (typeof rawRule.defaultProfileName === 'string' && $('profile-default-profile')) $('profile-default-profile').value = rawRule.defaultProfileName;
        }
      } catch (error) { /* 读取不到字段时退回列表条目已有信息 */ }
    } else if (type === 'SwitchProfile' || type === 'VirtualProfile') {
      state.pendingTarget = profile.defaultProfileName || 'direct';
    }
    setSelectedColor(profile.color || '');
    $('profile-form-title').textContent = '编辑情景模式';
    $('profile-save').textContent = '保存修改';
    $('profile-cancel').hidden = false;
    syncProfileTypeFields();
    updateInheritedColorNote();
    state.pendingTarget = null;
    setStatus('profile-msg', '正在编辑：' + profile.name, '');
    if (type === 'FixedProfile') {
      $('profile-host').focus();
    } else {
      $('profile-name').focus();
    }
  }

  // ---- P2-ZO-01：PacProfile 下载错误分类与「立即更新」 ----
  var PAC_DOWNLOAD_ERRORS = {
    NetworkError: { key: 'profileDownloadError_NetworkError', label: '网络不可用或连接失败' },
    HttpError: { key: 'profileDownloadError_HttpError', label: 'HTTP 请求失败' },
    HttpNotFoundError: { key: 'profileDownloadError_HttpNotFoundError', label: 'PAC 地址不存在（404）' },
    HttpServerError: { key: 'profileDownloadError_HttpServerError', label: 'PAC 服务器错误（5xx）' },
    ContentTypeRejectedError: { key: 'profileDownloadError_ContentTypeRejectedError', label: '返回内容不是 PAC 脚本' }
  };

  function classifyPacDownloadError(error) {
    var name = error && error.name ? String(error.name) : '';
    var info = PAC_DOWNLOAD_ERRORS[name];
    if (info) return { key: info.key, label: info.label, name: name, message: (error && error.message) || '' };
    return {
      key: 'profileDownloadError',
      label: 'PAC 下载失败',
      name: name || 'Error',
      message: (error && error.message) || ''
    };
  }

  function formatPacDownloadError(error) {
    var info = classifyPacDownloadError(error);
    var text = '下载失败：' + info.label + '（' + info.key + '）';
    if (info.message) text += ' — ' + info.message;
    return text + '；已保留原有 PAC 脚本';
  }

  // updateProfile 的结果是 {key: profile|Error}；经后台 encodeError 后 Error 变成普通对象。
  function pacErrorFromValue(value) {
    if (!value || typeof value !== 'object') return null;
    if (value instanceof Error) return value;
    if (value._error === 'error') {
      var decoded = new Error(value.message || 'PAC 下载失败');
      if (value.name) decoded.name = value.name;
      return decoded;
    }
    if (value.name && value.message && typeof value.profileType === 'undefined') {
      var plain = new Error(value.message);
      plain.name = value.name;
      return plain;
    }
    return null;
  }

  function firstUpdateError(results) {
    if (!results) return null;
    if (results instanceof Error) return results;
    if (typeof results !== 'object') return null;
    var keys = Object.keys(results);
    for (var i = 0; i < keys.length; i++) {
      var error = pacErrorFromValue(results[keys[i]]);
      if (error) return error;
    }
    return null;
  }

  function pacProfileFromResults(results, name) {
    if (!results || typeof results !== 'object') return null;
    var direct = results['+' + name];
    if (direct && typeof direct === 'object' && direct.profileType === 'PacProfile') return direct;
    var keys = Object.keys(results);
    for (var i = 0; i < keys.length; i++) {
      var value = results[keys[i]];
      if (value && typeof value === 'object' && value.profileType === 'PacProfile' && value.name === name) return value;
    }
    return null;
  }

  async function updatePacProfile() {
    var editing = state.editingProfile;
    if (!editing || state.pacUpdating) return;
    var url = String($('profile-pac-url').value || '').trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setStatus('profile-pac-msg', '请先填写 http/https 的 PAC 脚本地址', 'err');
      $('profile-pac-url').focus();
      return;
    }
    var script = String($('profile-pac-script') ? $('profile-pac-script').value : '');
    state.pacUpdating = true;
    syncProfileTypeFields();
    setStatus('profile-pac-msg', '正在下载 PAC 脚本…', '');
    try {
      // 先把表单当前内容落盘，保证「更新」针对的是用户刚填写的地址与脚本；
      // 表单没有变化时跳过写入，避免无谓推进 revision。
      var stored = state.pacMeta && state.pacMeta[editing];
      var unchanged = !!stored && stored.pacUrl === url && stored.pacScript === script;
      if (!unchanged) {
        await send('updateProfilePac', editing, { pacUrl: url, pacScript: script });
      }
      var results = await send('updateProfile', editing, true);
      var error = firstUpdateError(results);
      if (error) {
        setStatus('profile-pac-msg', formatPacDownloadError(error), 'err');
        await reloadProfiles();
        return;
      }
      var updated = pacProfileFromResults(results, editing);
      if (updated) {
        if (typeof updated.pacUrl === 'string') $('profile-pac-url').value = updated.pacUrl;
        if (typeof updated.pacScript === 'string' && $('profile-pac-script')) {
          $('profile-pac-script').value = updated.pacScript;
        }
      }
      await reloadProfiles();
      setStatus('profile-pac-msg', '已更新 ' + editing + ' 的 PAC 脚本', 'ok');
    } catch (error) {
      setStatus('profile-pac-msg', formatPacDownloadError(error), 'err');
    } finally {
      state.pacUpdating = false;
      syncProfileTypeFields();
    }
  }

  // ---- P3-ZO-01：RuleListProfile 订阅与规则列表 ----
  var RULE_LIST_FORMATS = ['Switchy', 'AutoProxy', 'Omega'];

  function parseRuleHeaders(text) {
    var headers = [];
    var lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i].trim();
      if (!line) continue;
      var idx = line.indexOf(':');
      if (idx <= 0) return { error: '第 ' + (i + 1) + ' 行请求头格式应为 Name: Value', headers: [] };
      var hName = line.slice(0, idx).trim();
      if (/[\r\n]/.test(hName)) return { error: '第 ' + (i + 1) + ' 行请求头名称不合法', headers: [] };
      headers.push({ name: hName, value: line.slice(idx + 1).trim() });
    }
    return { error: '', headers: headers };
  }

  function readRuleListForm() {
    var sourceUrl = String($('profile-source-url') ? $('profile-source-url').value : '').trim();
    var format = $('profile-format') ? $('profile-format').value : 'Switchy';
    if (RULE_LIST_FORMATS.indexOf(format) < 0) format = 'Switchy';
    var ruleText = String($('profile-rule-text') ? $('profile-rule-text').value : '');
    var parsed = parseRuleHeaders($('profile-headers') ? $('profile-headers').value : '');
    return {
      sourceUrl: sourceUrl,
      format: format,
      ruleText: ruleText,
      matchProfileName: $('profile-match-profile') ? ($('profile-match-profile').value || 'direct') : 'direct',
      defaultProfileName: $('profile-default-profile') ? ($('profile-default-profile').value || 'direct') : 'direct',
      headers: parsed.headers,
      headersError: parsed.error
    };
  }

  function validateRuleListForm(form) {
    if (/^file:/i.test(form.sourceUrl)) {
      return '订阅地址不可用：file:// 地址不受支持，请改用 http/https 地址或直接粘贴规则文本';
    }
    if (form.sourceUrl && !/^https?:\/\/\S+$/i.test(form.sourceUrl)) {
      return '订阅地址需为 http/https URL（例如 https://example.com/rules.txt）';
    }
    if (!form.sourceUrl && !form.ruleText.trim()) {
      return '订阅地址与规则文本不能同时为空：请填写订阅地址或粘贴规则列表';
    }
    if (form.headersError) return form.headersError;
    if (RULE_LIST_FORMATS.indexOf(form.format) < 0) return '规则列表格式仅支持 Switchy / AutoProxy / Omega';
    return '';
  }

  function formatRuleListDownloadError(error) {
    var info = classifyPacDownloadError(error);
    return '下载失败：' + info.label + '（' + info.key + '）' + (info.message ? ' — ' + info.message : '') + '；已保留原有规则列表';
  }

  function ruleListFromResults(results, name) {
    if (!results) return null;
    var key = '+' + name;
    var cand = results[key] || null;
    if (!cand) {
      Object.keys(results).forEach(function (k) {
        var v = results[k];
        if (!cand && v && v.profileType === 'RuleListProfile' && v.name === name) cand = v;
      });
    }
    if (!cand || cand instanceof Error || cand._error === 'error') return null;
    return cand.profileType === 'RuleListProfile' ? cand : null;
  }

  async function updateRuleListProfile() {
    var editing = state.editingProfile;
    if (!editing || state.ruleListUpdating) return;
    if (currentFormType() !== 'RuleListProfile') return;
    var form = readRuleListForm();
    if (!form.sourceUrl) {
      setStatus('profile-rulelist-msg', '请先填写订阅地址（http/https URL）', 'err');
      if ($('profile-source-url')) $('profile-source-url').focus();
      return;
    }
    var problem = validateRuleListForm(form);
    if (problem) {
      setStatus('profile-rulelist-msg', problem, 'err');
      if ($('profile-source-url')) $('profile-source-url').focus();
      return;
    }
    state.ruleListUpdating = true;
    syncProfileTypeFields();
    setStatus('profile-rulelist-msg', '正在下载规则列表…', '');
    try {
      // 先把表单当前内容落盘，保证「更新」针对的是用户刚填写的地址与选项；
      // 表单没有变化时跳过写入，避免无谓推进 revision。
      var cfg = {
        format: form.format,
        ruleText: form.ruleText,
        sourceUrl: form.sourceUrl,
        matchProfileName: form.matchProfileName,
        defaultProfileName: form.defaultProfileName,
        headers: form.headers
      };
      var stored = state.ruleListMeta && state.ruleListMeta[editing];
      var unchanged = !!stored && stored.sourceUrl === form.sourceUrl && stored.format === form.format &&
        stored.ruleList === form.ruleText && (stored.matchProfileName || 'direct') === form.matchProfileName &&
        (stored.defaultProfileName || 'direct') === form.defaultProfileName &&
        JSON.stringify(stored.headers || []) === JSON.stringify(form.headers);
      if (!unchanged) await send('updateProfileRuleList', editing, cfg);
      var results = await send('updateProfile', editing, true);
      var error = firstUpdateError(results);
      if (error) {
        setStatus('profile-rulelist-msg', formatRuleListDownloadError(error), 'err');
        await reloadProfiles();
        return;
      }
      var updated = ruleListFromResults(results, editing);
      if (updated) {
        if (typeof updated.ruleList === 'string' && $('profile-rule-text')) $('profile-rule-text').value = updated.ruleList;
        if (typeof updated.sourceUrl === 'string' && $('profile-source-url')) $('profile-source-url').value = updated.sourceUrl;
        if (typeof updated.format === 'string' && $('profile-format')) $('profile-format').value = updated.format;
      }
      await reloadProfiles();
      setStatus('profile-rulelist-msg', '已更新 ' + editing + ' 的规则列表', 'ok');
    } catch (error) {
      setStatus('profile-rulelist-msg', formatRuleListDownloadError(error), 'err');
    } finally {
      state.ruleListUpdating = false;
      syncProfileTypeFields();
    }
  }

  async function saveProfileDownloadInterval() {
    var input = $('profile-download-interval');
    if (!input) return;
    var minutes = Number(input.value);
    if (!isFinite(minutes) || minutes < 0 || Math.floor(minutes) !== minutes || minutes > 10080) {
      input.value = String(state.downloadInterval);
      setStatus('profile-rulelist-msg', '定时更新周期需为 0 ~ 10080 的整数分钟', 'err');
      return;
    }
    if (minutes === state.downloadInterval) return;
    try {
      await send('setGeneralSettings', { downloadInterval: minutes });
      state.downloadInterval = minutes;
      setStatus('profile-rulelist-msg', minutes === 0 ? '已关闭自动更新（0 分钟）' : '定时更新周期已设为 ' + minutes + ' 分钟', 'ok');
    } catch (error) {
      input.value = String(state.downloadInterval);
      setStatus('profile-rulelist-msg', error.message || '保存更新周期失败', 'err');
    }
  }

  async function saveProfile(event) {
    event.preventDefault();
    if (state.savingProfile) return;
    var editing = state.editingProfile;
    var existing = editing ? findProfile(editing) : null;
    var type = currentFormType();
    var name = String($('profile-name').value || '').trim();
    var color = selectedColor();
    var proxy = null;
    var bypass = [];
    var extra = {};
    var pacUrl = '';
    var pacScript = '';
    var ruleForm = null;
    var target = '';

    if (!name) { setStatus('profile-msg', '请填写代理名称', 'err'); $('profile-name').focus(); return; }
    if (/^__/.test(name)) {
      setStatus('profile-msg', '名称不能以两个下划线（__）开头：该前缀保留给系统使用，请换一个名称。', 'err');
      $('profile-name').focus();
      return;
    }
    var customColorRaw = $('profile-color-custom') ? String($('profile-color-custom').value || '').trim() : '';
    if (customColorRaw && !/^#[0-9a-fA-F]{6}$/.test(customColorRaw)) {
      setStatus('profile-msg', '自定义颜色格式应为 #rrggbb（例如 #0a84ff）', 'err');
      $('profile-color-custom').focus();
      return;
    }
    if (!editing && findProfile(name)) {
      setStatus('profile-msg', '名称已存在：' + name, 'err');
      return;
    }

    if (type === 'FixedProfile') {
      var host = normalizeHost($('profile-host').value);
      var port = normalizePort($('profile-port').value);
      var scheme = $('profile-scheme').value;
      if (!host) { setStatus('profile-msg', '请填写主机，例如 127.0.0.1', 'err'); $('profile-host').focus(); return; }
      if (!port) { setStatus('profile-msg', '端口需为 1 ~ 65535 的整数', 'err'); $('profile-port').focus(); return; }
      proxy = { scheme: scheme, host: host, port: port };
      bypass = parseBypass($('profile-bypass').value);
      var protoResult = readProtocolRows();
      if (protoResult.error) { setStatus('profile-msg', protoResult.error, 'err'); return; }
      extra.perProtocol = protoResult.perProtocol;
      var authUser = String($('profile-auth-user').value || '');
      var authPass = String($('profile-auth-pass').value || '');
      if (!authUser && authPass) {
        setStatus('profile-msg', '填写密码前请先填写认证用户名', 'err');
        $('profile-auth-user').focus();
        return;
      }
      // B1：主端点凭据与按协议分支凭据合并写入同一 extra.auth；各分支缺省写 null 表示清除该分支，互不覆盖。
      var mergedAuth = {};
      if (authUser) mergedAuth.fallbackProxy = { username: authUser, password: authPass };
      else if (editing && existing && existing.auth && existing.auth.fallbackProxy) mergedAuth.fallbackProxy = null;
      PROTOCOLS.forEach(function (proto) {
        var draft = state.authDraft && state.authDraft[proto];
        mergedAuth[propForProto(proto)] = draft ? { username: draft.username, password: draft.password } : null;
      });
      extra.auth = mergedAuth;
      // B2：proxyDNS 显式写入布尔值（默认开启）；由监听模式 / Firefox 消费者读取。
      extra.proxyDNS = $('proxy-dns') ? $('proxy-dns').checked !== false : true;
      if (color) extra.color = color;
    } else if (type === 'PacProfile') {
      pacUrl = String($('profile-pac-url').value || '').trim();
      var rawPacScript = String($('profile-pac-script') ? $('profile-pac-script').value : '');
      pacScript = rawPacScript.trim() ? rawPacScript : '';
      if (/^file:/i.test(pacUrl)) {
        setStatus('profile-msg', 'PAC 地址不可用：file:// 地址不受支持，请改用 http/https 地址，或把脚本粘贴到「PAC 脚本内容」', 'err');
        $('profile-pac-url').focus();
        return;
      }
      if (pacUrl && !/^https?:\/\/\S+$/i.test(pacUrl)) {
        setStatus('profile-msg', '请填写 PAC 脚本地址（http/https URL）', 'err');
        $('profile-pac-url').focus();
        return;
      }
      if (!pacUrl && !pacScript) {
        setStatus('profile-msg', 'PAC 地址与 PAC 脚本不能同时为空：请填写远程地址或粘贴本地脚本', 'err');
        $('profile-pac-url').focus();
        return;
      }
    } else if (type === 'RuleListProfile') {
      ruleForm = readRuleListForm();
      var ruleProblem = validateRuleListForm(ruleForm);
      if (ruleProblem) {
        setStatus('profile-msg', ruleProblem, 'err');
        if ($('profile-source-url')) $('profile-source-url').focus();
        return;
      }
    } else if (type === 'SwitchProfile' || type === 'VirtualProfile') {
      target = $('profile-target').value;
      if (!target) {
        setStatus('profile-msg', type === 'SwitchProfile' ? '请选择兜底目标代理' : '请选择默认目标代理', 'err');
        return;
      }
      if (type === 'VirtualProfile' && editing && target === editing && name === editing) {
        setStatus('profile-msg', '虚拟代理不能指向自己', 'err');
        return;
      }
    }

    state.savingProfile = true;
    $('profile-save').disabled = true;
    try {
      var finalName = name;
      if (editing) {
        if (name !== editing) {
          await send('renameProfile', editing, name);
          finalName = name;
          if (state.currentProfile === editing) state.currentProfile = name;
        }
        if (type === 'FixedProfile') {
          await send('updateProfileProxy', finalName, proxy, bypass, extra);
        } else if (type === 'PacProfile') {
          await send('updateProfilePac', finalName, { pacUrl: pacUrl, pacScript: pacScript });
          if (color) await send('setProfileColor', finalName, color);
        } else if (type === 'SwitchProfile') {
          await send('setDefaultProfile', finalName, target);
          if (color) await send('setProfileColor', finalName, color);
        } else if (type === 'VirtualProfile') {
          await send('updateProfileVirtual', finalName, { defaultProfileName: target });
          if (color) await send('setProfileColor', finalName, color);
        } else if (type === 'RuleListProfile') {
          await send('updateProfileRuleList', finalName, {
            format: ruleForm.format,
            ruleText: ruleForm.ruleText,
            sourceUrl: ruleForm.sourceUrl,
            matchProfileName: ruleForm.matchProfileName,
            defaultProfileName: ruleForm.defaultProfileName,
            headers: ruleForm.headers
          });
          if (color) await send('setProfileColor', finalName, color);
        }
      } else if (type === 'FixedProfile') {
        var payload = {
          name: finalName,
          profileType: 'FixedProfile',
          fallbackProxy: proxy,
          bypassList: bypass.map(function (pattern) {
            return { conditionType: 'BypassCondition', pattern: pattern };
          })
        };
        if (extra.perProtocol) {
          if (extra.perProtocol.http) payload.proxyForHttp = extra.perProtocol.http;
          if (extra.perProtocol.https) payload.proxyForHttps = extra.perProtocol.https;
          if (extra.perProtocol.ftp) payload.proxyForFtp = extra.perProtocol.ftp;
        }
        payload.auth = {};
        Object.keys(extra.auth || {}).forEach(function (key) {
          if (extra.auth[key]) payload.auth[key] = extra.auth[key];
        });
        payload.proxyDNS = extra.proxyDNS !== false;
        if (color) payload.color = color;
        await send('addProfile', payload);
      } else if (type === 'PacProfile') {
        var pacPayload = { name: finalName, profileType: 'PacProfile', pacUrl: pacUrl, pacScript: pacScript };
        if (color) pacPayload.color = color;
        await send('addProfile', pacPayload);
      } else if (type === 'SwitchProfile') {
        var swPayload = { name: finalName, profileType: 'SwitchProfile', defaultProfileName: target };
        if (color) swPayload.color = color;
        await send('addProfile', swPayload);
      } else if (type === 'VirtualProfile') {
        var vPayload = { name: finalName, profileType: 'VirtualProfile', defaultProfileName: target };
        if (color) vPayload.color = color;
        await send('addProfile', vPayload);
      } else if (type === 'RuleListProfile') {
        var rlPayload = {
          name: finalName,
          profileType: 'RuleListProfile',
          format: ruleForm.format,
          sourceUrl: ruleForm.sourceUrl,
          ruleList: ruleForm.ruleText,
          matchProfileName: ruleForm.matchProfileName,
          defaultProfileName: ruleForm.defaultProfileName,
          headers: ruleForm.headers
        };
        if (color) rlPayload.color = color;
        await send('addProfile', rlPayload);
      }
      if (editing && name !== editing) await reloadRules();
      await reloadProfiles();
      await loadSwitchProfiles();
      setStatus('profile-msg', editing ? '已更新 ' + finalName : '已添加 ' + name, 'ok');
      resetProfileForm();
    } catch (error) {
      setStatus('profile-msg', error.message || '保存失败', 'err');
    } finally {
      state.savingProfile = false;
      $('profile-save').disabled = false;
    }
  }

  async function deleteProfile(name) {
    var used = state.rules.filter(function (rule) { return rule.profileName === name; }).length;
    var hint = used
      ? formatDialog('dialog_deleteProfileWithRules', { name: name, rules: used })
      : formatDialog('dialog_deleteProfile', { name: name });
    if (!askConfirm(hint)) return;
    try {
      var result = await send('deleteProfile', name);
      await reloadProfiles();
      await reloadRules();
      var dropped = result && result.removedRules;
      setStatus('profile-msg', '已删除 ' + name + (dropped ? '，同时移除了 ' + dropped + ' 条规则' : ''), 'ok');
      if (state.editingProfile === name) resetProfileForm();
    } catch (error) {
      if (error && error.code === 'PROFILE_REFERENCED') {
        var refs = error.args && error.args[1];
        if (typeof refs === 'string') refs = refs.split(/\s*,\s*/);
        if (!Array.isArray(refs) || !refs.length) refs = String(error.message || '').split(/\s*,\s*/).filter(Boolean);
        setStatus('profile-msg', '无法删除「' + name + '」：它仍被以下情景模式引用：' + refs.join('、') + '。请先在这些情景模式中改掉引用（或编辑一个虚拟代理并用「以本代理取代…」），再删除。', 'err');
        return;
      }
      if (error && error.code === 'PROFILE_NAME_RESERVED') {
        setStatus('profile-msg', '名称不符合要求：' + (error.message || '不能以两个下划线开头'), 'err');
        return;
      }
      setStatus('profile-msg', error.message || '删除失败', 'err');
    }
  }

  // ---- B1：「以本代理取代…」引用重定向 ----
  function openReplaceRefPanel() {
    var current = state.editingProfile;
    var panel = $('replace-ref-panel');
    if (!current || !panel) return;
    var select = $('replace-ref-from');
    select.textContent = '';
    state.profiles.forEach(function (profile) {
      if (profile.name === current) return;
      if (/^__/.test(profile.name)) return;
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name + (profile.builtin ? '（内置）' : '');
      select.appendChild(option);
    });
    if ($('replace-ref-target-name')) $('replace-ref-target-name').textContent = current;
    setStatus('replace-ref-msg', '', '');
    panel.hidden = false;
  }

  async function confirmReplaceRef() {
    if (state.replaceRefBusy) return;
    var from = $('replace-ref-from') ? $('replace-ref-from').value : '';
    var to = state.editingProfile;
    if (!from || !to) {
      setStatus('replace-ref-msg', '请选择要被取代的源代理', 'err');
      return;
    }
    state.replaceRefBusy = true;
    var confirmBtn = $('replace-ref-confirm');
    if (confirmBtn) confirmBtn.disabled = true;
    try {
      var result = await send('replaceRef', from, to);
      var replaced = result && typeof result.replaced === 'number' ? result.replaced : (result && result.count != null ? result.count : null);
      setStatus('replace-ref-msg', '已将指向「' + from + '」的引用改为指向「' + to + '」' + (replaced != null ? '（' + replaced + ' 处）' : '') + '。', 'ok');
      setStatus('profile-msg', '已用「' + to + '」取代「' + from + '」的引用。', 'ok');
      await reloadProfiles();
      await reloadRules();
      await loadSwitchProfiles();
      await loadGlobalProfile();
      if ($('replace-ref-panel')) $('replace-ref-panel').hidden = true;
    } catch (error) {
      setStatus('replace-ref-msg', error.message || '取代引用失败', 'err');
    } finally {
      state.replaceRefBusy = false;
      if (confirmBtn) confirmBtn.disabled = false;
    }
  }

  // ---- 常规：全局代理与开关 ----
  async function loadGlobalProfile() {
    try {
      var st = await send('getState', {
        currentProfileName: '',
        isSystemProfile: false,
        currentProfileCanAddRule: false
      });
      state.currentProfile = (st && st.currentProfileName) || '';
      state.currentProfileCanAddRule = !!(st && st.currentProfileCanAddRule);
      syncAttachButton();
      renderProfiles();
      if (state.currentProfile === 'system') {
        setStatus('global-msg', '当前是 system：代理交还给浏览器，站点规则不会生效。请选择具体代理。', 'err');
      } else {
        setStatus('global-msg', '', '');
      }
    } catch (error) {
      // 读取不到状态时宁可不显示「附加到当前 profile」，避免误导。
      state.currentProfileCanAddRule = false;
      syncAttachButton();
      setStatus('global-msg', error.message || '读取当前代理失败', 'err');
    }
  }

  async function changeGlobalProfile() {
    var name = $('global-profile').value;
    if (!name) return;
    try {
      await send('applyProfile', name);
      state.currentProfile = name;
      await loadGlobalProfile();
      setStatus('global-msg', name === 'system'
        ? '已切换为 system：站点规则将不会生效'
        : '已切换为 ' + name, name === 'system' ? 'err' : 'ok');
    } catch (error) {
      setStatus('global-msg', error.message || '切换失败', 'err');
      renderProfiles();
    }
  }

  async function toggleEnabled() {
    var input = $('site-proxy-enabled');
    var enabled = input.checked;
    try {
      state.enabled = (await send('setSiteProxyEnabled', enabled)) !== false;
      input.checked = state.enabled;
      setStatus('enabled-msg', state.enabled ? '已启用站点代理白名单' : '已关闭，所有站点走全局代理', 'ok');
    } catch (error) {
      input.checked = !enabled;
      setStatus('enabled-msg', error.message || '切换失败', 'err');
    }
  }

  async function toggleSubresource() {
    var input = $('subresource-enabled');
    var enabled = input.checked;
    try {
      var result = await send('setSiteProxySubresourceEnabled', enabled);
      input.checked = result !== false;
      setStatus('enabled-msg', input.checked
        ? '已开启：第三方资源沿用页面命中的代理'
        : '已关闭：子资源按自身域名重新匹配规则', 'ok');
    } catch (error) {
      input.checked = !enabled;
      setStatus('enabled-msg', error.message || '切换失败', 'err');
    }
  }

  // ---- 其他设置（原版选项开关）----
  function renderQuickSwitch(gs) {
    var select = $('quick-switch-profiles');
    if (!select) return;
    select.textContent = '';
    var saved = Array.isArray(gs.quickSwitchProfiles) ? gs.quickSwitchProfiles : [];
    var known = state.profiles.map(function (profile) { return profile.name; });
    var selected = [];
    saved.forEach(function (name) {
      if (known.indexOf(name) >= 0 && selected.indexOf(name) < 0) selected.push(name);
    });
    var ordered = selected.concat(known.filter(function (name) { return selected.indexOf(name) < 0; }));
    ordered.forEach(function (name) {
      var option = doc.createElement('option');
      option.value = name;
      option.textContent = name;
      option.selected = selected.indexOf(name) >= 0;
      select.appendChild(option);
    });
  }

  function applyCustomCss(css) {
    var style = $('custom-css-style');
    if (!style) {
      style = doc.createElement('style');
      style.id = 'custom-css-style';
      (doc.head || doc.documentElement).appendChild(style);
    }
    style.textContent = css || '';
  }

  function selectedQuickSwitchNames() {
    var select = $('quick-switch-profiles');
    if (!select) return [];
    return Array.prototype.slice.call(select.options)
      .filter(function (option) { return option.selected; })
      .map(function (option) { return option.value; });
  }

  async function moveQuickSwitch(delta) {
    var select = $('quick-switch-profiles');
    if (!select) return;
    // 多选下拉没有独立的“光标”概念：把最后一个已选中的选项视为当前要移动的项。
    // 注意不能改写 selectedIndex —— 那会把多选的其他已选项取消掉。
    var from = -1;
    for (var i = 0; i < select.options.length; i++) {
      if (select.options[i].selected) from = i;
    }
    if (from < 0) return;
    var to = from + delta;
    if (to < 0 || to >= select.options.length) return;
    var option = select.options[from];
    var reference = delta < 0 ? select.options[to] : select.options[to].nextSibling;
    select.removeChild(option);
    select.insertBefore(option, reference || null);
    option.selected = true;
    if (select.focus) { try { select.focus(); } catch (error) { /* ignore */ } }
    await saveGeneralSettings({ quickSwitchProfiles: selectedQuickSwitchNames() });
  }

  async function updateQuickSwitchSelection() {
    await saveGeneralSettings({ quickSwitchProfiles: selectedQuickSwitchNames() });
  }

  async function loadShortcuts() {
    var list = $('shortcut-list');
    if (!list) return;
    var render = function (items) {
      list.textContent = '';
      items.forEach(function (item) {
        var li = doc.createElement('li');
        var label = item.description || item.name || '未命名命令';
        var key = item.shortcut || '未设置';
        li.textContent = label + '：' + key;
        list.appendChild(li);
      });
    };
    try {
      if (chrome.commands && typeof chrome.commands.getAll === 'function') {
        chrome.commands.getAll(function (commands) {
          var items = (commands || []).map(function (cmd) {
            var desc = cmd.description || cmd.name || '';
            var map = { 'open-popup': '打开弹出面板', 'open-options': '打开选项页', 'quick-switch': '快捷切换代理' };
            return { name: cmd.name, description: map[cmd.name] || desc || cmd.name, shortcut: cmd.shortcut };
          });
          if (items.length) render(items);
          else { list.textContent = ''; list.appendChild(doc.createElement('li')); list.firstChild.textContent = '尚未注册任何快捷键，可在 chrome://extensions/shortcuts 中查看或设置。'; }
        });
      } else {
        render([{ description: '当前环境不提供 chrome.commands 信息', shortcut: '请在 chrome://extensions/shortcuts 中查看' }]);
      }
    } catch (error) {
      render([{ description: '读取快捷键失败', shortcut: error.message || '请在 chrome://extensions/shortcuts 中查看' }]);
    }
  }

  function openShortcuts() {
    try {
      if (chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
        setStatus('general-settings-msg', '已打开快捷键设置页', 'ok');
        return;
      }
    } catch (error) { /* 落入下方提示 */ }
    setStatus('general-settings-msg', '请手动在地址栏打开 chrome://extensions/shortcuts 设置快捷键', 'err');
  }

  async function loadGeneralSettings() {
    try {
      var gs = (await send('getGeneralSettings')) || {};
      state.generalSettings = gs;
      if ($('ui-language')) $('ui-language').value = typeof gs.uiLanguage === 'string' ? gs.uiLanguage : '';
      applyUiLanguage(typeof gs.uiLanguage === 'string' ? gs.uiLanguage : '');
      var select = $('startup-profile');
      select.textContent = '';
      var none = doc.createElement('option');
      none.value = '';
      none.textContent = tr('general.startupNone') || '不设置（保持当前）';
      select.appendChild(none);
      state.profiles.forEach(function (profile) {
        var option = doc.createElement('option');
        option.value = profile.name;
        option.textContent = profile.name;
        select.appendChild(option);
      });
      select.value = gs.startupProfileName || '';
      $('refresh-on-change').checked = gs.refreshOnProfileChange !== false;
      $('badge-text').checked = gs.showResultProfileOnActionBadgeText === true;
      if ($('enable-quick-switch')) $('enable-quick-switch').checked = gs.enableQuickSwitch === true;
      if ($('show-inspect-menu')) $('show-inspect-menu').checked = gs.showInspectMenu !== false;
      if ($('add-conditions-bottom')) $('add-conditions-bottom').checked = gs.addConditionsToBottom === true;
      if ($('revert-proxy-changes')) $('revert-proxy-changes').checked = gs.revertProxyChanges !== false;
      if ($('confirm-deletion')) $('confirm-deletion').checked = gs.confirmDeletion !== false;
      if ($('show-external-profile')) $('show-external-profile').checked = gs.showExternalProfile !== false;
      if ($('custom-css')) $('custom-css').value = gs.customCss || '';
      if ($('profile-download-interval')) $('profile-download-interval').value = typeof state.downloadInterval === 'number' ? state.downloadInterval : 1440;
      applyCustomCss(gs.customCss || '');
      renderQuickSwitch(gs);
      loadShortcuts();
    } catch (error) {
      setStatus('general-settings-msg', error.message || '读取设置失败', 'err');
    }
  }

  async function saveGeneralSettings(patch) {
    try {
      var gs = (await send('setGeneralSettings', patch)) || {};
      state.generalSettings = gs;
      if ($('custom-css') && Object.prototype.hasOwnProperty.call(patch, 'customCss')) {
        $('custom-css').value = gs.customCss || '';
        applyCustomCss(gs.customCss || '');
      }
      setStatus('general-settings-msg', '已保存', 'ok');
      return true;
    } catch (error) {
      setStatus('general-settings-msg', error.message || '保存失败', 'err');
      loadGeneralSettings();
      return false;
    }
  }

  async function saveCustomCss() {
    if (!$('custom-css')) return;
    await saveGeneralSettings({ customCss: $('custom-css').value || '' });
  }

  async function clearCustomCss() {
    if ($('custom-css')) $('custom-css').value = '';
    await saveGeneralSettings({ customCss: '' });
  }

  // ---- 位置与时区 ----
  function formatSiteLocations(list) {
    return (list || []).map(function (loc) {
      var parts = [(loc.patterns || []).join(','), loc.lat, loc.lng, loc.tzOffset, loc.accuracy, loc.label || ''];
      // P3-GEO-06：IANA 时区作为可选第 7 列；旧六列文本不变（无时区时不追加尾部分隔符）。
      if (loc.timezone) parts.push(loc.timezone);
      return parts.join(' | ');
    }).join('\n');
  }

  function parseSiteLocations(text) {
    var out = [];
    var lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var parts = line.split('|').map(function (s) { return s.trim(); });
      if (parts.length < 4) {
        throw new Error('第 ' + (i + 1) + ' 行格式不对：站点 | 纬度 | 经度 | 时区偏移 | 精度 | 标签');
      }
      var entry = {
        id: 'loc-' + i,
        patterns: parts[0].split(',').map(function (s) { return s.trim(); }).filter(Boolean),
        lat: Number(parts[1]),
        lng: Number(parts[2]),
        tzOffset: Number(parts[3]),
        accuracy: parts[4] === undefined || parts[4] === '' ? 10 : Number(parts[4]),
        label: parts[5] || ''
      };
      if (parts[6]) entry.timezone = parts[6];
      out.push(entry);
    }
    return out;
  }

  function setGeoValidity(element, message) {
    if (!element) return;
    try { element.setCustomValidity(message || ''); } catch (error) { /* ignore */ }
  }

  function updateCoordsHint(text, stateName) {
    var hint = $('coordsPasteHint');
    if (!hint) return;
    hint.textContent = text;
    hint.setAttribute('data-state', stateName || '');
  }

  // 校验纬度/经度输入；返回 {lat, lng} 或 {error}（同时用 setCustomValidity 写入浏览器校验提示）。
  function readGeoCoordinateInputs() {
    var latEl = $('geo-lat');
    var lngEl = $('geo-lng');
    var lat = Number(latEl.value);
    var lng = Number(lngEl.value);
    if (String(latEl.value).trim() === '' || !isFinite(lat) || lat < -90 || lat > 90) {
      setGeoValidity(latEl, COORDS_TEXT.coords_invalidLat);
      setGeoValidity(lngEl, '');
      updateCoordsHint(COORDS_TEXT.coords_invalidLat, 'error');
      return { error: COORDS_TEXT.coords_invalidLat };
    }
    if (String(lngEl.value).trim() === '' || !isFinite(lng) || lng < -180 || lng > 180) {
      setGeoValidity(latEl, '');
      setGeoValidity(lngEl, COORDS_TEXT.coords_invalidLon);
      updateCoordsHint(COORDS_TEXT.coords_invalidLon, 'error');
      return { error: COORDS_TEXT.coords_invalidLon };
    }
    setGeoValidity(latEl, '');
    setGeoValidity(lngEl, '');
    return { lat: lat, lng: lng };
  }

  // ---- B3（GEO 11.1 / 11.3 / 14.1 / 9.5）：精度卡片、accuracy 三态、令牌校验 ----
  var GEO_DEFAULT_ACCURACY_M = 45;
  var PRECISION_CHOICES = [
    { value: 'off', meters: 0 }, { value: '100m', meters: 100 }, { value: '200m', meters: 200 },
    { value: '500m', meters: 500 }, { value: '1km', meters: 1000 }, { value: '2km', meters: 2000 },
    { value: '5km', meters: 5000 }, { value: '10km', meters: 10000 }
  ];
  var PRECISION_CADENCES = ['never', 'session', 'hour', 'day'];
  // 与 src/omega-target-chromium-extension/src/module/site_groups.js FEATURED_SITE_GROUPS 保持一致（目录未下载时的已知组）。
  var FEATURED_GEOSITE_GROUPS = ['google', 'youtube', 'netflix', 'openai', 'anthropic', 'category-ai-!cn',
    'github', 'microsoft', 'apple', 'amazon', 'primevideo', 'disney', 'hbo', 'bbc', 'spotify', 'tiktok',
    'x', 'meta', 'twitch', 'telegram', 'cn', 'geolocation-!cn'];

  function geoTokensApi() {
    return window.GeoSpoofTokens || (typeof GeoSpoofTokens !== 'undefined' ? GeoSpoofTokens : null);
  }

  function mergeKnownGeositeGroups(names) {
    state.knownGeositeGroups = state.knownGeositeGroups || {};
    FEATURED_GEOSITE_GROUPS.forEach(function (name) { state.knownGeositeGroups[name] = true; });
    (names || []).forEach(function (name) {
      var key = String(name || '').trim().toLowerCase();
      if (key) state.knownGeositeGroups[key] = true;
    });
  }

  // 读取后台缓存的站点组目录（chrome.storage.local.siteGroupCatalog），仅用于「未知 geosite 组」提示，不发起任何网络请求。
  function refreshKnownGeositeCatalog() {
    mergeKnownGeositeGroups([]);
    try {
      var area = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
      if (!area || typeof area.get !== 'function') return;
      area.get(['siteGroupCatalog'], function (items) {
        var catalog = items && items.siteGroupCatalog;
        if (!catalog || typeof catalog !== 'object') return;
        var groups = catalog.groups || catalog.lists || {};
        var names = Array.isArray(groups) ? groups.map(function (g) { return g && (g.name || g.id || g); }) : Object.keys(groups || {});
        mergeKnownGeositeGroups(names);
      });
    } catch (error) { /* 测试或受限环境没有 storage.local 时只用内置已知组 */ }
  }

  function classifyScopeToken(raw) {
    var token = String(raw == null ? '' : raw).trim();
    var api = geoTokensApi();
    if (!token || !api || typeof api.classifyToken !== 'function') return null;
    if (typeof api.isTokenLike === 'function' && !api.isTokenLike(token)) return null;
    return api.classifyToken(token);
  }

  function validateScopeTokens(list) {
    var errors = [];
    var warnings = [];
    mergeKnownGeositeGroups([]);
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var token = String(raw == null ? '' : raw).trim();
      if (!token) return;
      var api = geoTokensApi();
      if (!api) return;
      var parsed = classifyScopeToken(token);
      if (!parsed) {
        // 非令牌的普通域名/通配符模式由后台按既有规则校验，这里不拦截。
        return;
      }
      if (!parsed.ok) {
        errors.push('作用范围令牌无效：' + token + '（' + (parsed.reason || parsed.error || '格式不正确') + '）');
        return;
      }
      if (parsed.kind === 'geosite' && !(state.knownGeositeGroups && state.knownGeositeGroups[parsed.name])) {
        warnings.push('未知站点组 ' + token + '：本地站点组目录中没有「' + parsed.name + '」，首次使用时会尝试下载；若组名拼写有误，该令牌不会命中任何站点');
      }
    });
    return { errors: errors, warnings: warnings };
  }

  function renderScopeWarnings(report) {
    var el = $('geo-scope-warnings');
    if (!el) return;
    var errors = (report && report.errors) || [];
    var warnings = (report && report.warnings) || [];
    if (!errors.length && !warnings.length) {
      el.hidden = true;
      el.textContent = '';
      el.className = 'field-note';
      return;
    }
    el.hidden = false;
    el.className = 'field-note ' + (errors.length ? 'err' : 'warn');
    el.textContent = errors.concat(warnings).join('；');
  }

  function precisionChoiceFromConfig(lp) {
    if (!lp || typeof lp !== 'object' || lp.mode !== 'approximate') return 'off';
    var radius = Number(lp.radiusMeters != null ? lp.radiusMeters : lp.radius);
    if (!isFinite(radius) || radius <= 0) return 'off';
    var best = 'off';
    var bestDiff = Infinity;
    PRECISION_CHOICES.forEach(function (choice) {
      if (!choice.meters) return;
      var diff = Math.abs(Math.log(radius / choice.meters));
      if (diff < bestDiff) { bestDiff = diff; best = choice.value; }
    });
    return best;
  }

  function updatePrecisionFields() {
    var modeEl = $('geo-accuracy-mode');
    var mode = modeEl ? modeEl.value : 'auto';
    if ($('geo-accuracy-value-field')) $('geo-accuracy-value-field').hidden = mode !== 'fixed';
    if ($('geo-accuracy-min-field')) $('geo-accuracy-min-field').hidden = mode !== 'range';
    if ($('geo-accuracy-max-field')) $('geo-accuracy-max-field').hidden = mode !== 'range';
    var summary = $('geo-precision-summary');
    if (!summary) return;
    var lpEl = $('geo-location-precision');
    var cadEl = $('geo-precision-cadence');
    var lpText = lpEl && lpEl.selectedIndex >= 0 ? lpEl.options[lpEl.selectedIndex].textContent : '关闭';
    var cadText = cadEl && cadEl.selectedIndex >= 0 ? cadEl.options[cadEl.selectedIndex].textContent : '不自动变化';
    var accText;
    if (mode === 'fixed') accText = '固定 ' + ($('geo-accuracy-value') ? $('geo-accuracy-value').value : '') + ' 米';
    else if (mode === 'range') accText = '范围 ' + ($('geo-accuracy-min') ? $('geo-accuracy-min').value : '') + ' ~ ' + ($('geo-accuracy-max') ? $('geo-accuracy-max').value : '') + ' 米';
    else accText = '自动（按位置与设备类型推断）';
    summary.textContent = '当前：位置精度 ' + lpText + '；重新随机化节拍 ' + cadText + '；上报精度 ' + accText + '。';
  }

  function fillPrecisionFields(cfg) {
    cfg = cfg || {};
    if ($('geo-location-precision')) $('geo-location-precision').value = precisionChoiceFromConfig(cfg.locationPrecision);
    if ($('geo-precision-cadence')) $('geo-precision-cadence').value = PRECISION_CADENCES.indexOf(cfg.precisionCadence) >= 0 ? cfg.precisionCadence : 'never';
    var as = cfg.accuracySetting && typeof cfg.accuracySetting === 'object' ? cfg.accuracySetting : { mode: 'auto' };
    var mode = ['auto', 'fixed', 'range'].indexOf(as.mode) >= 0 ? as.mode : 'auto';
    if ($('geo-accuracy-mode')) $('geo-accuracy-mode').value = mode;
    var base = cfg.accuracy != null && isFinite(Number(cfg.accuracy)) ? Number(cfg.accuracy) : GEO_DEFAULT_ACCURACY_M;
    if ($('geo-accuracy-value')) $('geo-accuracy-value').value = mode === 'fixed' && as.meters != null ? as.meters : base;
    if ($('geo-accuracy-min')) $('geo-accuracy-min').value = mode === 'range' && as.min != null ? as.min : 20;
    if ($('geo-accuracy-max')) $('geo-accuracy-max').value = mode === 'range' && as.max != null ? as.max : 100;
    updatePrecisionFields();
  }

  function readAccuracySetting() {
    var mode = $('geo-accuracy-mode') ? $('geo-accuracy-mode').value : 'auto';
    if (mode === 'fixed') {
      var raw = String($('geo-accuracy-value') ? $('geo-accuracy-value').value : '').trim();
      var meters = Number(raw);
      if (!raw || !isFinite(meters) || meters < 1 || meters > 10000) return { error: '固定上报精度需为 1 ~ 10000 的整数（米）' };
      return { setting: { mode: 'fixed', meters: Math.round(meters) } };
    }
    if (mode === 'range') {
      var rawMin = String($('geo-accuracy-min') ? $('geo-accuracy-min').value : '').trim();
      var rawMax = String($('geo-accuracy-max') ? $('geo-accuracy-max').value : '').trim();
      var min = Number(rawMin);
      var max = Number(rawMax);
      if (!rawMin || !rawMax || !isFinite(min) || !isFinite(max) || min < 1 || max > 10000 || min > max) {
        return { error: '上报精度范围需满足 1 ≤ 最小 ≤ 最大 ≤ 10000（米）' };
      }
      return { setting: { mode: 'range', min: Math.round(min), max: Math.round(max) } };
    }
    return { setting: { mode: 'auto' } };
  }

  function fillGeoSpoof(cfg) {
    cfg = cfg || {};
    state.geoSpoof = cfg;
    state.geoSpoofLoaded = true;
    $('geo-enabled').checked = cfg.enabled === true;
    $('geo-lat').value = cfg.lat != null ? cfg.lat : 0;
    $('geo-lng').value = cfg.lng != null ? cfg.lng : 0;
    $('geo-accuracy').value = cfg.accuracy != null ? cfg.accuracy : GEO_DEFAULT_ACCURACY_M;
    $('geo-timezone').value = cfg.tzOffset != null ? cfg.tzOffset : 0;
    $('geo-scope-mode').value = cfg.scopeMode || 'all';
    $('geo-scope-list').value = (cfg.scopeList || []).join('\n');
    $('geo-site-locations').value = formatSiteLocations(cfg.siteLocations || []);
    fillPrecisionFields(cfg);
    renderScopeWarnings(validateScopeTokens(cfg.scopeList || []));
    if (Array.isArray(cfg.favorites)) state.favorites = cfg.favorites;
    syncFavoriteStar();
    renderSiteLocations();
    renderSiteLocFavorites();
    updateGeoWarnings();
  }

  async function loadGeoSpoof() {
    try {
      state.geoSpoof = await send('getGeoSpoofConfig');
      fillGeoSpoof(state.geoSpoof);
      await loadFavorites();
      refreshVpnSyncStatus();
    } catch (error) {
      setStatus('geo-msg', error.message || '读取位置设置失败', 'err');
    }
  }

  async function saveGeoSpoof() {
    var coords = readGeoCoordinateInputs();
    if (coords.error) {
      setStatus('geo-msg', coords.error, 'err');
      return;
    }
    var accuracyResult = readAccuracySetting();
    if (accuracyResult.error) {
      setStatus('geo-msg', accuracyResult.error, 'err');
      return;
    }
    var payload = {
      enabled: $('geo-enabled').checked,
      lat: coords.lat,
      lng: coords.lng,
      accuracy: Number($('geo-accuracy').value),
      tzOffset: Number($('geo-timezone').value),
      scopeMode: $('geo-scope-mode').value,
      scopeList: $('geo-scope-list').value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean),
      // B3：精度与随机化设置（字段名与后端 getGeoSpoofConfig/setGeoSpoofConfig 对齐）。
      accuracySetting: accuracyResult.setting,
      locationPrecision: $('geo-location-precision') ? $('geo-location-precision').value : 'off',
      precisionCadence: $('geo-precision-cadence') ? $('geo-precision-cadence').value : 'never'
    };
    var scopeReport = validateScopeTokens(payload.scopeList);
    renderScopeWarnings(scopeReport);
    if (scopeReport.errors.length) {
      setStatus('geo-msg', scopeReport.errors[0], 'err');
      return;
    }
    try {
      payload.siteLocations = parseSiteLocations($('geo-site-locations').value);
    } catch (error) {
      setStatus('geo-msg', error.message || '每站点位置格式不对', 'err');
      return;
    }
    try {
      state.geoSpoof = await send('setGeoSpoofConfig', payload);
      fillGeoSpoof(state.geoSpoof);
      renderFavorites();
      syncFavoriteStar();
      state.geoNeedsRefresh = true;
      updateGeoWarnings();
      var savedMsg = state.geoSpoof.enabled ? '已保存并启用，刷新网页后生效' : '已保存（未启用）';
      if (scopeReport.warnings.length) savedMsg += ' 注意：' + scopeReport.warnings[0];
      setStatus('geo-msg', savedMsg, scopeReport.warnings.length ? 'warn' : 'ok');
    } catch (error) {
      var info = siteLocErrorInfo(error);
      var message = SITE_LOC_ERROR_CODES.indexOf(info.code) >= 0 ? siteLocErrorText(info) : (error.message || '保存失败');
      setStatus('geo-msg', message, 'err');
      if (SITE_LOC_ERROR_CODES.indexOf(info.code) >= 0 && $('geo-msg')) $('geo-msg').setAttribute('data-code', info.code);
    }
  }

  async function clearGeoSpoof() {
    try {
      state.geoSpoof = await send('setGeoSpoofConfig', { enabled: false, lat: 0, lng: 0, accuracy: GEO_DEFAULT_ACCURACY_M, tzOffset: 0 });
      fillGeoSpoof(state.geoSpoof);
      renderFavorites();
      state.geoNeedsRefresh = true;
      updateGeoWarnings();
      setStatus('geo-msg', '已清除并关闭伪装', 'ok');
    } catch (error) {
      setStatus('geo-msg', error.message || '清除失败', 'err');
    }
  }

  // ---- P1-GEO-12：坐标粘贴（只监听 paste 事件，不读取系统剪贴板权限） ----
  function handleCoordinatePaste(event) {
    var clipboard = event.clipboardData || window.clipboardData;
    if (!clipboard || typeof clipboard.getData !== 'function') return;
    var text = clipboard.getData('text/plain') || clipboard.getData('text') || '';
    if (!text) return;
    var result = classifyCoordinatePaste(text);
    var latEl = $('geo-lat');
    var lngEl = $('geo-lng');
    if (result.kind === 'fill') {
      event.preventDefault();
      latEl.value = result.latitude.toFixed(6);
      lngEl.value = result.longitude.toFixed(6);
      setGeoValidity(latEl, '');
      setGeoValidity(lngEl, '');
      updateCoordsHint('已识别粘贴的坐标：' + latEl.value + ', ' + lngEl.value, 'ok');
      syncFavoriteStar();
    } else if (result.kind === 'error') {
      event.preventDefault();
      setGeoValidity(latEl, result.message || COORDS_TEXT.coords_pasteFailed);
      setGeoValidity(lngEl, result.message || COORDS_TEXT.coords_pasteFailed);
      updateCoordsHint(result.message || COORDS_TEXT.coords_pasteFailed, 'error');
    } else {
      updateCoordsHint('粘贴的内容不是可识别的坐标，已按普通文本处理。', '');
    }
  }

  function bindCoordinatePaste() {
    ['geo-lat', 'geo-lng'].forEach(function (id) {
      var input = $(id);
      if (!input) return;
      input.addEventListener('paste', handleCoordinatePaste);
      input.addEventListener('input', function () {
        setGeoValidity(input, '');
        syncFavoriteStar();
      });
    });
  }

  // ---- P1-GEO-13：常用位置收藏 ----
  var MAX_FAVORITES = 50;

  function favoriteCoordinates(favorite) {
    return { lat: Number(favorite.latitude), lng: Number(favorite.longitude) };
  }

  function currentInputCoordinates() {
    var lat = Number($('geo-lat').value);
    var lng = Number($('geo-lng').value);
    return { lat: lat, lng: lng };
  }

  function sameCoordinates(lat, lng, favorite) {
    var pair = favoriteCoordinates(favorite);
    return isFinite(lat) && isFinite(lng) && isFinite(pair.lat) && isFinite(pair.lng) &&
      Math.abs(pair.lat - lat) < 1e-6 && Math.abs(pair.lng - lng) < 1e-6;
  }

  function favoriteAt(lat, lng) {
    var favorites = Array.isArray(state.favorites) ? state.favorites : [];
    for (var i = 0; i < favorites.length; i++) {
      if (sameCoordinates(lat, lng, favorites[i])) return favorites[i];
    }
    return null;
  }

  function favoriteDisplayName(favorite) {
    if (!favorite) return '';
    if (favorite.label) return favorite.label;
    if (favorite.displayName) return favorite.displayName;
    if (favorite.city) return favorite.city;
    return Number(favorite.latitude).toFixed(4) + ', ' + Number(favorite.longitude).toFixed(4);
  }

  async function loadFavorites() {
    try {
      var list = await send('getFavorites');
      if (Array.isArray(list)) state.favorites = list;
    } catch (error) {
      // 收藏读取失败不影响位置配置本身，只在收藏区域提示。
      setStatus('favorites-msg', error.message || '读取收藏失败', 'err');
    }
    renderFavorites();
    syncFavoriteStar();
  }

  function syncFavoriteStar() {
    var star = $('favorite-star');
    if (!star) return;
    var coords = currentInputCoordinates();
    var pressed = !!favoriteAt(coords.lat, coords.lng);
    star.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    star.textContent = pressed ? '★ 已收藏当前位置' : '☆ 收藏当前位置';
    star.setAttribute('aria-label', pressed ? FAVORITES_TEXT.favorites_starAriaLabelRemove : FAVORITES_TEXT.favorites_starAriaLabelSave);
  }

  function renderFavorites() {
    var chips = $('favorites-chips');
    if (!chips) return;
    chips.textContent = '';
    var favorites = Array.isArray(state.favorites) ? state.favorites : [];
    if ($('favorites-count')) $('favorites-count').textContent = favorites.length + ' / ' + MAX_FAVORITES;
    if ($('favorites-empty')) $('favorites-empty').hidden = favorites.length > 0;
    var coords = currentInputCoordinates();
    favorites.forEach(function (favorite) {
      var chip = doc.createElement('div');
      chip.className = 'fav-chip';
      chip.setAttribute('role', 'listitem');
      chip.setAttribute('data-id', String(favorite.id));
      var active = sameCoordinates(coords.lat, coords.lng, favorite);
      if (active) chip.className += ' active';
      var name = favoriteDisplayName(favorite);

      if (state.renamingFavoriteId === favorite.id) {
        var input = doc.createElement('input');
        input.type = 'text';
        input.className = 'fav-rename-input';
        input.setAttribute('aria-label', FAVORITES_TEXT.favorites_rename);
        input.value = favorite.label || favorite.displayName || name;
        state.renameDraft = input.value;
        input.addEventListener('input', function () { state.renameDraft = input.value; });
        input.addEventListener('keydown', function (event) {
          if (event.key === 'Enter') { event.preventDefault(); confirmFavoriteRename(favorite.id); }
          else if (event.key === 'Escape') { event.preventDefault(); cancelFavoriteRename(); }
        });
        chip.appendChild(input);
        var confirmBtn = doc.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'small';
        confirmBtn.textContent = '✓';
        confirmBtn.setAttribute('data-action', 'rename-confirm');
        confirmBtn.setAttribute('data-id', String(favorite.id));
        confirmBtn.setAttribute('aria-label', FAVORITES_TEXT.favorites_confirmRename);
        chip.appendChild(confirmBtn);
        var cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'small';
        cancelBtn.textContent = '✕';
        cancelBtn.setAttribute('data-action', 'rename-cancel');
        cancelBtn.setAttribute('data-id', String(favorite.id));
        cancelBtn.setAttribute('aria-label', '取消重命名');
        chip.appendChild(cancelBtn);
      } else {
        var applyBtn = doc.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'fav-chip-label';
        applyBtn.setAttribute('data-action', 'apply-favorite');
        applyBtn.setAttribute('data-id', String(favorite.id));
        applyBtn.textContent = (active ? '★ ' : '') + name;
        applyBtn.setAttribute('aria-label', active
          ? FAVORITES_TEXT.favorites_chipActiveAriaLabel.split('{name}').join(name)
          : '应用收藏地点：' + name);
        applyBtn.title = '应用并保存这个收藏地点';
        chip.appendChild(applyBtn);
        var optionsWrap = doc.createElement('span');
        optionsWrap.className = 'fav-chip-options';
        optionsWrap.setAttribute('role', 'group');
        optionsWrap.setAttribute('aria-label', FAVORITES_TEXT.favorites_optionsAriaLabel);
        var renameBtn = doc.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'small';
        renameBtn.textContent = '✎';
        renameBtn.setAttribute('data-action', 'rename-favorite');
        renameBtn.setAttribute('data-id', String(favorite.id));
        renameBtn.setAttribute('aria-label', FAVORITES_TEXT.favorites_rename);
        renameBtn.title = FAVORITES_TEXT.favorites_rename;
        optionsWrap.appendChild(renameBtn);
        var deleteBtn = doc.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'small fav-chip-delete';
        deleteBtn.textContent = '×';
        deleteBtn.setAttribute('data-action', 'delete-favorite');
        deleteBtn.setAttribute('data-id', String(favorite.id));
        deleteBtn.setAttribute('aria-label', FAVORITES_TEXT.favorites_delete);
        deleteBtn.title = FAVORITES_TEXT.favorites_delete;
        optionsWrap.appendChild(deleteBtn);
        chip.appendChild(optionsWrap);
      }
      chips.appendChild(chip);
    });
  }

  function findFavorite(id) {
    return (state.favorites || []).filter(function (favorite) { return String(favorite.id) === String(id); })[0] || null;
  }

  async function toggleFavorite() {
    if (state.favoritesBusy) return;
    var coords = currentInputCoordinates();
    if (!isFinite(coords.lat) || !isFinite(coords.lng) || coords.lat < -90 || coords.lat > 90 || coords.lng < -180 || coords.lng > 180) {
      setStatus('favorites-msg', '请先填写有效的纬度与经度', 'err');
      return;
    }
    state.favoritesBusy = true;
    try {
      var existing = favoriteAt(coords.lat, coords.lng);
      if (existing) {
        state.favorites = (await send('removeFavorite', existing.id)) || [];
        setStatus('favorites-msg', '已取消收藏', 'ok');
      } else {
        if (state.favorites.length >= MAX_FAVORITES) {
          setStatus('favorites-msg', FAVORITES_TEXT.favorites_atCapacity, 'err');
          return;
        }
        state.favorites = (await send('saveFavorite', { latitude: coords.lat, longitude: coords.lng })) || [];
        setStatus('favorites-msg', '已收藏当前位置', 'ok');
      }
      renderFavorites();
    } catch (error) {
      var message = error.message || '操作失败';
      if (/最多收藏|50/.test(message)) message = FAVORITES_TEXT.favorites_atCapacity;
      setStatus('favorites-msg', message, 'err');
    } finally {
      state.favoritesBusy = false;
      syncFavoriteStar();
    }
  }

  async function applyFavorite(id) {
    var favorite = findFavorite(id);
    if (!favorite) return;
    $('geo-lat').value = favorite.latitude;
    $('geo-lng').value = favorite.longitude;
    setGeoValidity($('geo-lat'), '');
    setGeoValidity($('geo-lng'), '');
    await saveGeoSpoof();
    renderFavorites();
    syncFavoriteStar();
    setStatus('favorites-msg', '已应用收藏：' + favoriteDisplayName(favorite), 'ok');
  }

  function startFavoriteRename(id) {
    var favorite = findFavorite(id);
    if (!favorite) return;
    state.renamingFavoriteId = favorite.id;
    state.renameDraft = favorite.label || favorite.displayName || favoriteDisplayName(favorite);
    renderFavorites();
    var chips = $('favorites-chips');
    var input = chips ? chips.querySelector('.fav-rename-input') : null;
    if (input) {
      try { input.focus(); input.select(); } catch (error) { /* ignore */ }
    }
  }

  function cancelFavoriteRename() {
    state.renamingFavoriteId = null;
    state.renameDraft = null;
    renderFavorites();
  }

  async function confirmFavoriteRename(id) {
    if (state.favoritesBusy) return;
    var favorite = findFavorite(id);
    if (!favorite) return;
    var chips = $('favorites-chips');
    var input = chips ? chips.querySelector('.fav-rename-input') : null;
    var label = String(state.renameDraft != null ? state.renameDraft : (input ? input.value : '')).trim();
    state.favoritesBusy = true;
    try {
      state.favorites = (await send('renameFavorite', id, label)) || [];
      state.renamingFavoriteId = null;
      state.renameDraft = null;
      renderFavorites();
      setStatus('favorites-msg', label ? '已重命名为：' + label : '已清除自定义名称', 'ok');
    } catch (error) {
      setStatus('favorites-msg', error.message || '重命名失败', 'err');
    } finally {
      state.favoritesBusy = false;
    }
  }

  async function deleteFavorite(id) {
    var favorite = findFavorite(id);
    if (!favorite) return;
    if (!askConfirm(formatDialog('dialog_removeFavorite', { name: favoriteDisplayName(favorite) }))) return;
    try {
      state.favorites = (await send('removeFavorite', id)) || [];
      if (state.renamingFavoriteId === id) state.renamingFavoriteId = null;
      renderFavorites();
      syncFavoriteStar();
      setStatus('favorites-msg', '已删除收藏', 'ok');
    } catch (error) {
      setStatus('favorites-msg', error.message || '删除收藏失败', 'err');
    }
  }

  function bindFavorites() {
    var chips = $('favorites-chips');
    if (chips) {
      chips.addEventListener('click', function (event) {
        var button = event.target.closest ? event.target.closest('button[data-action]') : null;
        if (!button) return;
        var action = button.getAttribute('data-action');
        var id = button.getAttribute('data-id');
        if (action === 'apply-favorite') applyFavorite(id);
        else if (action === 'rename-favorite') startFavoriteRename(id);
        else if (action === 'rename-confirm') confirmFavoriteRename(id);
        else if (action === 'rename-cancel') cancelFavoriteRename();
        else if (action === 'delete-favorite') deleteFavorite(id);
      });
    }
    if ($('favorite-star')) $('favorite-star').addEventListener('click', toggleFavorite);
  }

  // ---- P3-GEO-06：每站点位置可视化编辑器（列表屏 / Sites 多 chip / Location 复用搜索与收藏 / 8 错误码 / 每行状态） ----
  var SITE_LOC_MAX = 50;
  var SITE_LOC_MAX_PATTERNS = 10;
  var SITE_LOC_ERROR_TEXT = {
    INVALID_PATTERN: '站点格式无效：请检查域名、通配符、geosite: 或 list: 令牌的写法',
    PATTERN_IN_USE: '该站点已被其他每站点位置使用',
    AT_CAPACITY: '每站点位置最多 50 条',
    TOO_MANY_PATTERNS: '每个每站点位置最多 10 个站点',
    INVALID_LOCATION: '位置无效：请检查纬度、经度、精度与时区偏移',
    TIMEZONE_UNAVAILABLE: 'IANA 时区不可用：请填写可解析的时区名（如 Asia/Tokyo）',
    STORAGE_ERROR: '保存每站点位置失败：浏览器存储写入出错',
    SUPERSEDED: '设置已被其他页面更新，请刷新列表后重试'
  };
  var SITE_LOC_ERROR_CODES = ['INVALID_PATTERN', 'PATTERN_IN_USE', 'AT_CAPACITY', 'TOO_MANY_PATTERNS', 'INVALID_LOCATION', 'TIMEZONE_UNAVAILABLE', 'STORAGE_ERROR', 'SUPERSEDED'];

  function siteLocList() {
    return state.geoSpoof && Array.isArray(state.geoSpoof.siteLocations) ? state.geoSpoof.siteLocations : [];
  }

  function siteLocErrorInfo(error) {
    var rawCode = error && (error.code || error.name) ? String(error.code || error.name) : '';
    var detail = error && error.message ? String(error.message) : '';
    var ownerId = error && error.ownerId != null ? String(error.ownerId) : '';
    if (!ownerId) {
      var ownerMatch = /ownerId:\s*([^）)\s]+)/.exec(detail);
      if (ownerMatch) ownerId = ownerMatch[1];
    }
    var code = SITE_LOC_ERROR_TEXT[rawCode] ? rawCode : '';
    if (!code) {
      // 降级：老通道只带 message 时按文案推断结构化错误码。
      if (/最多\s*50\s*条|每站点位置最多/.test(detail)) code = 'AT_CAPACITY';
      else if (/最多\s*10\s*个站点|最多\s*\d+\s*个站点/.test(detail)) code = 'TOO_MANY_PATTERNS';
      else if (/已被其他每站点位置使用/.test(detail)) code = 'PATTERN_IN_USE';
      else if (/SUPERSEDED|已被其他页面更新/i.test(detail)) code = 'SUPERSEDED';
      else if (/TIMEZONE_UNAVAILABLE|时区不可用|无法解析.{0,6}时区|未知时区/.test(detail)) code = 'TIMEZONE_UNAVAILABLE';
      else if (/STORAGE_ERROR|存储|写入失败/.test(detail)) code = 'STORAGE_ERROR';
      else if (/纬度|经度|精度|时区偏移|选择一个地点|每站点位置不存在|格式不正确/.test(detail)) code = 'INVALID_LOCATION';
      else if (/站点|模式|域名|令牌|geosite|list:/.test(detail)) code = 'INVALID_PATTERN';
    }
    if (!code) code = rawCode || 'ERROR';
    var text = SITE_LOC_ERROR_TEXT[code] || detail || '操作失败';
    return { code: code, text: text, detail: detail, ownerId: ownerId };
  }

  function siteLocErrorText(info) {
    var text = '[' + info.code + '] ' + info.text;
    if (info.ownerId) text += '（占用条目：' + info.ownerId + '）';
    if (info.detail && info.detail !== info.text) text += ' — ' + info.detail;
    return text;
  }

  function showSiteLocError(error, targetId) {
    var info = siteLocErrorInfo(error);
    var el = $(targetId || 'site-loc-msg');
    if (el) {
      el.textContent = siteLocErrorText(info);
      el.className = 'msg err';
      el.setAttribute('data-code', info.code);
      el.setAttribute('data-owner-id', info.ownerId || '');
    }
    return info;
  }

  function setSiteLocListStatus(text, kind) {
    var el = $('site-loc-list-status');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg' + (kind ? ' ' + kind : '');
    if (!kind) el.removeAttribute('data-code');
  }

  function formatSiteLocUtc(offset) {
    var n = Number(offset);
    if (!isFinite(n)) return 'UTC';
    var sign = n >= 0 ? '+' : '-';
    var abs = Math.abs(n);
    var hours = Math.floor(abs);
    var minutes = Math.round((abs - hours) * 60);
    return 'UTC' + sign + hours + (minutes ? ':' + ('0' + minutes).slice(-2) : '');
  }

  function siteLocStatusFor(loc) {
    var cfg = state.geoSpoof || {};
    var enabled = cfg.enabled === true;
    var scopeMode = cfg.scopeMode || 'all';
    var patterns = (loc && Array.isArray(loc.patterns)) ? loc.patterns : [];
    var isEntry = patterns.some(function (p) { return /^(geosite:|list:|https?:\/\/)/i.test(String(p || '')); });
    var statusKey = 'statusSite';
    var statusLabel = '已生效';
    var statusKind = 'ok';
    if (!enabled) { statusKey = 'notUsed'; statusLabel = '未启用（总开关关闭）'; statusKind = 'warn'; }
    else if (scopeMode !== 'all') { statusKey = 'somePages'; statusLabel = '部分页面（受作用范围限制）'; statusKind = 'warn'; }
    return {
      statusKey: statusKey,
      statusLabel: statusLabel,
      statusKind: statusKind,
      sourceKey: isEntry ? 'srcEntry' : 'srcSite',
      sourceLabel: isEntry ? '条目' : '独立位置'
    };
  }

  function renderSiteLocFavorites() {
    var select = $('site-loc-favorite');
    if (!select) return;
    var previous = select.value;
    select.textContent = '';
    var none = doc.createElement('option');
    none.value = '';
    none.textContent = '不使用收藏';
    select.appendChild(none);
    var favorites = Array.isArray(state.favorites) ? state.favorites : [];
    favorites.forEach(function (favorite) {
      var option = doc.createElement('option');
      option.value = String(favorite.id);
      var name = favoriteDisplayName(favorite);
      var lat = Number(favorite.latitude);
      var lng = Number(favorite.longitude);
      option.textContent = name + '（' + (isFinite(lat) ? lat.toFixed(4) : '?') + ', ' + (isFinite(lng) ? lng.toFixed(4) : '?') + '）';
      select.appendChild(option);
    });
    select.value = previous && select.querySelector('option[value="' + String(previous).replace(/"/g, '\\"') + '"]') ? previous : '';
  }

  function renderSiteLocations() {
    var listEl = $('site-loc-list');
    if (!listEl) return;
    var list = siteLocList();
    if ($('site-loc-count')) $('site-loc-count').textContent = list.length + ' / ' + SITE_LOC_MAX;
    var mainCfg = state.geoSpoof || {};
    var mainState = (function () {
      var enabled = mainCfg.enabled === true;
      var scopeMode = mainCfg.scopeMode || 'all';
      if (!enabled) return { key: 'notUsed', label: '未启用', kind: 'warn' };
      if (scopeMode !== 'all') return { key: 'somePages', label: '部分页面', kind: 'warn' };
      return { key: 'statusSite', label: '已生效', kind: 'ok' };
    })();
    if ($('site-loc-main-status')) {
      $('site-loc-main-status').textContent = mainState.label;
      $('site-loc-main-status').className = 'chip site-loc-status ' + mainState.kind;
      $('site-loc-main-status').setAttribute('data-status-key', mainState.key);
    }
    listEl.textContent = '';
    var filter = state.siteLocFilter || 'all';
    var visible = 0;
    list.forEach(function (loc, index) {
      var st = siteLocStatusFor(loc);
      if (filter !== 'all') {
        if (filter === 'active' && st.statusKey !== 'statusSite') return;
        if (filter === 'some' && st.statusKey !== 'somePages') return;
        if (filter === 'unused' && st.statusKey !== 'notUsed') return;
      }
      visible += 1;
      var li = doc.createElement('li');
      li.className = 'site-loc-row';
      li.setAttribute('role', 'listitem');
      li.setAttribute('data-id', String(loc.id));
      li.setAttribute('data-index', String(index));
      li.setAttribute('data-status', st.statusKey);
      li.setAttribute('data-source', st.sourceKey);
      var patternsEl = doc.createElement('div');
      patternsEl.className = 'site-loc-patterns';
      (loc.patterns || []).forEach(function (pattern) {
        var chip = doc.createElement('span');
        chip.className = 'site-loc-pattern';
        chip.textContent = pattern;
        patternsEl.appendChild(chip);
      });
      li.appendChild(patternsEl);
      var locEl = doc.createElement('div');
      locEl.className = 'site-loc-location';
      var title = doc.createElement('strong');
      title.textContent = loc.label || ('位置 ' + (Number(loc.lat).toFixed(5)) + ', ' + Number(loc.lng).toFixed(5));
      locEl.appendChild(title);
      var coordsText = ' · ' + Number(loc.lat).toFixed(5) + ', ' + Number(loc.lng).toFixed(5) +
        ' · 精度 ' + loc.accuracy + ' m · 时区 ' + (loc.timezone || formatSiteLocUtc(loc.tzOffset));
      if (loc.timezone) coordsText += '（' + formatSiteLocUtc(loc.tzOffset) + '）';
      locEl.appendChild(doc.createTextNode(coordsText));
      li.appendChild(locEl);
      var badges = doc.createElement('div');
      badges.className = 'site-loc-badges';
      var source = doc.createElement('span');
      source.className = 'chip site-loc-source';
      source.setAttribute('data-source-key', st.sourceKey);
      source.textContent = st.sourceLabel;
      badges.appendChild(source);
      var status = doc.createElement('span');
      status.className = 'chip site-loc-status ' + st.statusKind;
      status.setAttribute('data-status-key', st.statusKey);
      status.textContent = st.statusLabel;
      badges.appendChild(status);
      li.appendChild(badges);
      var actions = doc.createElement('div');
      actions.className = 'site-loc-row-actions';
      var editBtn = doc.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'small';
      editBtn.setAttribute('data-action', 'edit-site-loc');
      editBtn.setAttribute('data-index', String(index));
      editBtn.setAttribute('aria-label', '编辑站点位置 ' + (loc.label || loc.id));
      editBtn.textContent = '编辑';
      actions.appendChild(editBtn);
      var delBtn = doc.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'small danger';
      delBtn.setAttribute('data-action', 'delete-site-loc');
      delBtn.setAttribute('data-index', String(index));
      delBtn.setAttribute('aria-label', '删除站点位置 ' + (loc.label || loc.id));
      delBtn.textContent = '删除';
      actions.appendChild(delBtn);
      li.appendChild(actions);
      listEl.appendChild(li);
    });
    var empty = $('site-loc-empty');
    if (empty) {
      empty.hidden = visible > 0;
      empty.textContent = list.length === 0
        ? '还没有每站点位置。点击「添加站点位置」为特定站点设置独立的位置与时区。'
        : '当前筛选没有匹配的每站点位置。';
    }
  }

  function renderSiteLocChips() {
    var chipsEl = $('site-loc-chips');
    var ed = state.siteLocEditor;
    if (!chipsEl || !ed) return;
    chipsEl.textContent = '';
    ed.patterns.forEach(function (pattern, index) {
      var chip = doc.createElement('span');
      chip.className = 'site-loc-chip';
      chip.setAttribute('role', 'listitem');
      var text = doc.createElement('span');
      text.textContent = pattern;
      chip.appendChild(text);
      var remove = doc.createElement('button');
      remove.type = 'button';
      remove.setAttribute('data-action', 'remove-site-chip');
      remove.setAttribute('data-index', String(index));
      remove.setAttribute('aria-label', '移除站点 ' + pattern);
      remove.textContent = '×';
      chip.appendChild(remove);
      chipsEl.appendChild(chip);
    });
    var countEl = $('site-loc-sites-count');
    if (countEl) {
      countEl.textContent = ed.patterns.length + ' / ' + SITE_LOC_MAX_PATTERNS + ' 个站点';
      countEl.className = 'field-note' + (ed.patterns.length > SITE_LOC_MAX_PATTERNS ? ' err' : '');
    }
  }

  function splitSiteChipText(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (!text) return [];
    var out = [];
    text.split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line) return;
      // list: / http(s) 地址可整体作为一个 token（URL 内的逗号不拆分）。
      if (/^(list:|https?:\/\/)/i.test(line)) { out.push(line); return; }
      line.split(/[,，]/).forEach(function (part) {
        var token = part.trim();
        if (token) out.push(token);
      });
    });
    return out;
  }

  function addSiteChipFromInput() {
    var input = $('site-loc-sites-input');
    var ed = state.siteLocEditor;
    if (!input || !ed) return;
    var tokens = splitSiteChipText(input.value);
    if (!tokens.length) return;
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      // B3：每站点编辑器的 geosite:/list: 令牌与作用范围同样校验；普通域名/通配符仍交由后台校验。
      var parsedToken = classifyScopeToken(token);
      if (parsedToken && !parsedToken.ok) {
        showSiteLocError({ code: parsedToken.error || 'INVALID_PATTERN', message: '站点模式无效：' + token + '（' + (parsedToken.reason || '格式不正确') + '）' });
        continue;
      }
      if (parsedToken && parsedToken.kind === 'geosite' && !(state.knownGeositeGroups && state.knownGeositeGroups[parsedToken.name])) {
        setStatus('site-loc-msg', '未知站点组 ' + token + '：本地站点组目录中没有「' + parsedToken.name + '」，首次使用时会尝试下载；若组名拼写有误，该令牌不会命中任何站点', 'warn');
      }
      var dup = ed.patterns.some(function (p) { return p.toLowerCase() === token.toLowerCase(); });
      if (dup) continue;
      if (ed.patterns.length >= SITE_LOC_MAX_PATTERNS) {
        showSiteLocError({ code: 'TOO_MANY_PATTERNS', message: '每个每站点位置最多 10 个站点' });
        break;
      }
      ed.patterns.push(token);
    }
    input.value = '';
    renderSiteLocChips();
  }

  function openSiteLocEditor(index) {
    var list = siteLocList();
    var loc = index >= 0 && list[index] ? list[index] : null;
    state.siteLocEditor = {
      index: loc ? index : -1,
      editingId: loc ? loc.id : null,
      patterns: loc ? (loc.patterns || []).slice() : []
    };
    var editor = $('site-loc-editor');
    if (!editor) return;
    editor.hidden = false;
    $('site-loc-editor-title').textContent = loc ? ('编辑站点位置：' + (loc.label || loc.id)) : '添加站点位置';
    $('site-loc-sites-input').value = '';
    $('site-loc-lat').value = loc ? loc.lat : '';
    $('site-loc-lng').value = loc ? loc.lng : '';
    $('site-loc-accuracy').value = loc && loc.accuracy != null ? loc.accuracy : 10;
    $('site-loc-tz-offset').value = loc && loc.tzOffset != null ? loc.tzOffset : 0;
    $('site-loc-timezone').value = loc && loc.timezone ? loc.timezone : '';
    $('site-loc-label').value = loc && loc.label ? loc.label : '';
    $('site-loc-search-input').value = '';
    $('site-loc-search-results').textContent = '';
    $('site-loc-search-status').textContent = '';
    state.siteLocSearchResults = [];
    var msg = $('site-loc-msg');
    if (msg) { msg.textContent = ''; msg.className = 'msg'; msg.removeAttribute('data-code'); msg.removeAttribute('data-owner-id'); }
    renderSiteLocFavorites();
    $('site-loc-favorite').value = '';
    renderSiteLocChips();
    try { $('site-loc-sites-input').focus(); } catch (error) { /* ignore */ }
  }

  function closeSiteLocEditor() {
    state.siteLocEditor = null;
    state.siteLocSearchResults = [];
    var editor = $('site-loc-editor');
    if (editor) editor.hidden = true;
    var results = $('site-loc-search-results');
    if (results) results.textContent = '';
    if ($('site-loc-search-status')) $('site-loc-search-status').textContent = '';
    if ($('site-loc-search-input')) $('site-loc-search-input').value = '';
  }

  async function refreshGeoSpoofAfterSiteLoc() {
    state.geoSpoof = await send('getGeoSpoofConfig');
    fillGeoSpoof(state.geoSpoof);
    state.geoNeedsRefresh = true;
    updateGeoWarnings();
    updateGeoCoverageStatuses();
  }

  async function saveSiteLocEditor() {
    if (state.siteLocSaving) return;
    var ed = state.siteLocEditor;
    if (!ed) return;
    addSiteChipFromInput();
    if (!ed.patterns.length) {
      showSiteLocError({ code: 'INVALID_PATTERN', message: '请至少添加一个站点' });
      return;
    }
    if (ed.patterns.length > SITE_LOC_MAX_PATTERNS) {
      showSiteLocError({ code: 'TOO_MANY_PATTERNS', message: '每个每站点位置最多 10 个站点' });
      return;
    }
    var latRaw = String($('site-loc-lat').value == null ? '' : $('site-loc-lat').value).trim();
    var lngRaw = String($('site-loc-lng').value == null ? '' : $('site-loc-lng').value).trim();
    var lat = Number(latRaw);
    var lng = Number(lngRaw);
    if (latRaw === '' || lngRaw === '' || !isFinite(lat) || !isFinite(lng)) {
      showSiteLocError({ code: 'INVALID_LOCATION', message: '请为每站点位置选择一个地点（填写有效的纬度与经度）' });
      return;
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      showSiteLocError({ code: 'INVALID_LOCATION', message: '每站点位置纬度需在 -90 ~ 90、经度需在 -180 ~ 180 之间' });
      return;
    }
    var accuracyRaw = String($('site-loc-accuracy').value == null ? '' : $('site-loc-accuracy').value).trim();
    var accuracy = accuracyRaw === '' ? 10 : Number(accuracyRaw);
    var tzRaw = String($('site-loc-tz-offset').value == null ? '' : $('site-loc-tz-offset').value).trim();
    var tzOffset = tzRaw === '' ? 0 : Number(tzRaw);
    if (!isFinite(accuracy) || accuracy < 0 || !isFinite(tzOffset) || tzOffset < -12 || tzOffset > 14) {
      showSiteLocError({ code: 'INVALID_LOCATION', message: '每站点位置精度需为非负数、时区偏移需在 -12 ~ 14 之间' });
      return;
    }
    var payload = {
      sites: ed.patterns.slice(),
      lat: lat,
      lng: lng,
      accuracy: accuracy,
      tzOffset: tzOffset,
      label: String($('site-loc-label').value || '').trim(),
      revision: state.geoSpoof && state.geoSpoof.revision != null ? state.geoSpoof.revision : 0
    };
    var timezone = String($('site-loc-timezone').value || '').trim();
    if (timezone) payload.timezone = timezone;
    if (ed.editingId) payload.id = ed.editingId;
    state.siteLocSaving = true;
    if ($('site-loc-save')) $('site-loc-save').disabled = true;
    try {
      await send('saveSiteLocation', payload);
      await refreshGeoSpoofAfterSiteLoc();
      closeSiteLocEditor();
      setSiteLocListStatus('已保存站点位置，刷新网页后生效', 'ok');
    } catch (error) {
      var info = showSiteLocError(error, 'site-loc-msg');
      if (info.code === 'SUPERSEDED') {
        try { await refreshGeoSpoofAfterSiteLoc(); } catch (refreshError) { /* ignore */ }
        setSiteLocListStatus(siteLocErrorText(info), 'err');
      }
    } finally {
      state.siteLocSaving = false;
      if ($('site-loc-save')) $('site-loc-save').disabled = false;
    }
  }

  async function deleteSiteLocByIndex(index) {
    var list = siteLocList();
    var loc = list[index];
    if (!loc) return;
    try {
      await send('removeSiteLocation', loc.id, state.geoSpoof && state.geoSpoof.revision != null ? state.geoSpoof.revision : 0);
      await refreshGeoSpoofAfterSiteLoc();
      if (state.siteLocEditor && state.siteLocEditor.editingId === loc.id) closeSiteLocEditor();
      setSiteLocListStatus('已删除站点位置：' + (loc.label || loc.id) + '（该站点回落主位置）', 'ok');
    } catch (error) {
      var info = siteLocErrorInfo(error);
      setSiteLocListStatus(siteLocErrorText(info), 'err');
      var statusEl = $('site-loc-list-status');
      if (statusEl) statusEl.setAttribute('data-code', info.code);
      if (info.code === 'SUPERSEDED') {
        try { await refreshGeoSpoofAfterSiteLoc(); } catch (refreshError) { /* ignore */ }
      }
    }
  }

  function siteLocSearchClient() {
    if (!state.siteLocClient) {
      var api = window.GeoSpoofSearch;
      if (!api || typeof api.createClient !== 'function') return null;
      state.siteLocClient = api.createClient();
    }
    return state.siteLocClient;
  }

  async function runSiteLocSearch() {
    var input = $('site-loc-search-input');
    var status = $('site-loc-search-status');
    var resultsEl = $('site-loc-search-results');
    if (!input || !status || !resultsEl) return;
    var query = input.value.trim();
    if (query.length < 3) {
      status.textContent = '至少输入 3 个字符再搜索';
      resultsEl.textContent = '';
      state.siteLocSearchResults = [];
      return;
    }
    if (state.siteLocSearchBusy) return;
    var client = siteLocSearchClient();
    if (!client) { status.textContent = '城市搜索模块不可用'; return; }
    state.siteLocSearchBusy = true;
    if ($('site-loc-search-btn')) $('site-loc-search-btn').disabled = true;
    status.textContent = '正在搜索…';
    resultsEl.textContent = '';
    state.siteLocSearchResults = [];
    try {
      var list = await client.search(query);
      state.siteLocSearchResults = Array.isArray(list) ? list : [];
      state.siteLocSearchResults.forEach(function (r, index) {
        var li = doc.createElement('li');
        li.className = 'geo-result-item';
        var btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'geo-result';
        btn.setAttribute('data-action', 'pick-site-loc-search');
        btn.setAttribute('data-index', String(index));
        var name = doc.createElement('span');
        name.className = 'geo-result-name';
        name.textContent = r.displayName || r.name;
        btn.appendChild(name);
        var coords = doc.createElement('span');
        coords.className = 'geo-result-coords';
        coords.textContent = Number(r.lat).toFixed(5) + ', ' + Number(r.lon).toFixed(5);
        btn.appendChild(coords);
        li.appendChild(btn);
        resultsEl.appendChild(li);
      });
      status.textContent = state.siteLocSearchResults.length
        ? '找到 ' + state.siteLocSearchResults.length + ' 个结果，点击填入站点位置坐标'
        : '没有找到匹配的城市';
    } catch (error) {
      var api = window.GeoSpoofSearch;
      var text = api && typeof api.errorText === 'function' ? api.errorText(error) : ((error && error.message) || '网络错误');
      status.textContent = '搜索失败：' + text;
    } finally {
      state.siteLocSearchBusy = false;
      if ($('site-loc-search-btn')) $('site-loc-search-btn').disabled = false;
    }
  }

  function pickSiteLocSearchResult(index) {
    var r = state.siteLocSearchResults && state.siteLocSearchResults[index];
    if (!r) return;
    $('site-loc-lat').value = Number(r.lat).toFixed(6);
    $('site-loc-lng').value = Number(r.lon).toFixed(6);
    if (r.name) $('site-loc-label').value = r.name;
    $('site-loc-search-results').textContent = '';
    state.siteLocSearchResults = [];
    $('site-loc-search-status').textContent = '已填入坐标：' + Number(r.lat).toFixed(5) + ', ' + Number(r.lon).toFixed(5) + '，可继续填写时区后保存。';
    try { $('site-loc-timezone').focus(); } catch (error) { /* ignore */ }
  }

  function bindSiteLocEditor() {
    if (!$('site-loc-card')) return;
    if ($('site-loc-add')) $('site-loc-add').addEventListener('click', function () { openSiteLocEditor(-1); });
    if ($('site-loc-list')) {
      $('site-loc-list').addEventListener('click', function (event) {
        var button = event.target && event.target.closest ? event.target.closest('button[data-action]') : null;
        if (!button) return;
        var action = button.getAttribute('data-action');
        var index = Number(button.getAttribute('data-index'));
        if (!isFinite(index)) return;
        if (action === 'edit-site-loc') openSiteLocEditor(index);
        else if (action === 'delete-site-loc') deleteSiteLocByIndex(index);
      });
    }
    if ($('site-loc-filter')) {
      $('site-loc-filter').addEventListener('change', function () {
        state.siteLocFilter = $('site-loc-filter').value || 'all';
        renderSiteLocations();
      });
    }
    if ($('site-loc-sites-input')) {
      $('site-loc-sites-input').addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); addSiteChipFromInput(); return; }
        if ((event.key === ',' || event.key === '，') && !/^(list:|https?:\/\/)/i.test(String($('site-loc-sites-input').value || '').trim())) {
          event.preventDefault();
          addSiteChipFromInput();
        }
      });
    }
    if ($('site-loc-chip-add')) $('site-loc-chip-add').addEventListener('click', addSiteChipFromInput);
    if ($('site-loc-chips')) {
      $('site-loc-chips').addEventListener('click', function (event) {
        var button = event.target && event.target.closest ? event.target.closest('button[data-action="remove-site-chip"]') : null;
        if (!button || !state.siteLocEditor) return;
        var index = Number(button.getAttribute('data-index'));
        if (index >= 0 && index < state.siteLocEditor.patterns.length) {
          state.siteLocEditor.patterns.splice(index, 1);
          renderSiteLocChips();
        }
      });
    }
    if ($('site-loc-cancel')) $('site-loc-cancel').addEventListener('click', closeSiteLocEditor);
    if ($('site-loc-save')) $('site-loc-save').addEventListener('click', saveSiteLocEditor);
    if ($('site-loc-use-main')) {
      $('site-loc-use-main').addEventListener('click', function () {
        if ($('geo-lat')) $('site-loc-lat').value = $('geo-lat').value;
        if ($('geo-lng')) $('site-loc-lng').value = $('geo-lng').value;
        if ($('geo-accuracy')) $('site-loc-accuracy').value = $('geo-accuracy').value;
        if ($('geo-timezone')) $('site-loc-tz-offset').value = $('geo-timezone').value;
        if ($('site-loc-msg')) { $('site-loc-msg').textContent = '已填入主位置坐标，可继续调整后保存。'; $('site-loc-msg').className = 'msg'; $('site-loc-msg').removeAttribute('data-code'); }
      });
    }
    if ($('site-loc-favorite')) {
      $('site-loc-favorite').addEventListener('change', function () {
        var id = $('site-loc-favorite').value;
        if (!id) return;
        var favorite = findFavorite(id);
        if (!favorite) return;
        $('site-loc-lat').value = Number(favorite.latitude).toFixed(6);
        $('site-loc-lng').value = Number(favorite.longitude).toFixed(6);
        $('site-loc-label').value = favorite.label || favorite.displayName || favorite.city || '';
      });
    }
    if ($('site-loc-search-btn')) $('site-loc-search-btn').addEventListener('click', runSiteLocSearch);
    if ($('site-loc-search-input')) {
      $('site-loc-search-input').addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); runSiteLocSearch(); }
      });
    }
    if ($('site-loc-search-results')) {
      $('site-loc-search-results').addEventListener('click', function (event) {
        var button = event.target && event.target.closest ? event.target.closest('button[data-action="pick-site-loc-search"]') : null;
        if (!button) return;
        pickSiteLocSearchResult(Number(button.getAttribute('data-index')));
      });
    }
  }

  // ---- P3-GEO-07：main 四项告警、details 覆盖清单（8 组 71 项）、settings 三分组状态 ----
  var GEO_COVERAGE_GROUPS = [
    { id: 'geolocation', title: 'Geolocation', items: ['Geolocation.getCurrentPosition', 'Geolocation.watchPosition', 'Geolocation.clearWatch', 'Geolocation', 'GeolocationPosition', 'GeolocationPosition.timestamp', 'Coordinates.latitude', 'Coordinates.longitude', 'Coordinates.accuracy', 'Coordinates.altitude', 'Coordinates.altitudeAccuracy', 'Coordinates.heading', 'Coordinates.speed', 'Coordinates', 'GeolocationPositionError', 'Permissions.query(geolocation)'] },
    { id: 'dateTime', title: 'Date / Time', items: ['Date', 'Date.parse', 'Date.UTC', 'Date.prototype.getTimezoneOffset', 'Date.prototype.getFullYear', 'Date.prototype.getMonth', 'Date.prototype.getDate', 'Date.prototype.getHours', 'Date.prototype.getMinutes', 'Date.prototype.getSeconds', 'Date.prototype.toLocaleString', 'Date.prototype.toLocaleDateString', 'Date.prototype.toLocaleTimeString'] },
    { id: 'temporal', title: 'Temporal', items: ['Temporal.Now.instant', 'Temporal.Now.zonedDateTimeISO', 'Temporal.Now.plainDateTimeISO', 'Temporal.Now.plainDateISO', 'Temporal.Now.plainTimeISO'] },
    { id: 'xslt', title: 'XSLT / DOM', items: ['XSLTProcessor.prototype.transformToDocument', 'XSLTProcessor.prototype.transformToFragment', 'Document.prototype.lastModified'] },
    { id: 'workers', title: 'Workers', items: ['Worker', 'SharedWorker'] },
    { id: 'locale', title: 'Locale', items: ['navigator.language', 'navigator.languages', 'Number.prototype.toLocaleString', 'BigInt.prototype.toLocaleString', 'Array.prototype.toLocaleString', 'String.prototype.localeCompare', 'String.prototype.toLocaleUpperCase', 'String.prototype.toLocaleLowerCase', 'Intl.DateTimeFormat', 'Intl.NumberFormat', 'Intl.Collator', 'Intl.PluralRules', 'Intl.RelativeTimeFormat', 'Intl.ListFormat', 'Intl.DisplayNames', 'Intl.Segmenter', 'Intl.Locale', 'Intl.getCanonicalLocales', 'Intl.supportedValuesOf', 'Intl.DateTimeFormat.prototype.formatRange'] },
    { id: 'webrtc', title: 'WebRTC', items: ['RTCPeerConnection', 'RTCPeerConnection.getStats', 'webkitRTCPeerConnection'] },
    { id: 'antifingerprint', title: 'Anti-fingerprint', items: ['Function.prototype.toString', 'Function.prototype.name', 'Function.prototype.length', 'Error.stack frames', 'window error event sanitizer', 'Object.getOwnPropertyDescriptor accessor shape', 'Reflect.construct non-constructible methods', 'navigator accessor shape', 'crypto.getRandomValues safe-random'] }
  ];

  function renderGeoCoverage() {
    var groupsEl = $('geo-coverage-groups');
    if (!groupsEl) return;
    groupsEl.textContent = '';
    var total = 0;
    GEO_COVERAGE_GROUPS.forEach(function (group) {
      total += group.items.length;
      var details = doc.createElement('details');
      details.className = 'coverage-group';
      details.setAttribute('role', 'listitem');
      details.setAttribute('data-group', group.id);
      details.setAttribute('data-count', String(group.items.length));
      var summary = doc.createElement('summary');
      summary.textContent = group.title + '（' + group.items.length + ' 项）';
      var statusChip = doc.createElement('span');
      statusChip.className = 'chip';
      statusChip.id = 'geo-coverage-status-' + group.id;
      statusChip.textContent = '未启用';
      summary.appendChild(statusChip);
      details.appendChild(summary);
      var ul = doc.createElement('ul');
      ul.className = 'coverage-items';
      group.items.forEach(function (item) {
        var li = doc.createElement('li');
        li.textContent = item;
        ul.appendChild(li);
      });
      details.appendChild(ul);
      groupsEl.appendChild(details);
    });
    if ($('geo-coverage-count')) $('geo-coverage-count').textContent = total + ' / 71 项';
    updateGeoCoverageStatuses();
  }

  function updateGeoCoverageStatuses() {
    var cfg = state.geoSpoof || {};
    var signals = state.signals || {};
    var enabled = cfg.enabled === true;
    GEO_COVERAGE_GROUPS.forEach(function (group) {
      var chip = $('geo-coverage-status-' + group.id);
      if (!chip) return;
      var on = enabled;
      var label = '已启用';
      if (!enabled) { label = '总开关关闭'; }
      else if (group.id === 'locale') { on = signals.localeEnabled === true; label = on ? '已启用' : '语言未开启'; }
      else if (group.id === 'workers') { on = signals.workerEnabled !== false; label = on ? '已启用' : '未开启'; }
      else if (group.id === 'webrtc') { on = signals.webrtcEnabled === true; label = on ? '已启用' : '未开启'; }
      else if (group.id === 'antifingerprint') { on = signals.antiFingerprint !== false; label = on ? '已启用' : '未开启'; }
      chip.textContent = label;
      chip.className = 'chip ' + (on ? 'ok' : 'warn');
    });
  }

  function updateGeoWarnings() {
    var cfg = state.geoSpoof || {};
    var enabled = cfg.enabled === true;
    var latNum = Number(cfg.lat);
    var lngNum = Number(cfg.lng);
    var noLocation = enabled && (!isFinite(latNum) || !isFinite(lngNum) || cfg.lat === '' || cfg.lng === '' || cfg.lat == null || cfg.lng == null || (latNum === 0 && lngNum === 0));
    if ($('warning-no-location')) $('warning-no-location').hidden = !noLocation;
    if ($('warning-refresh')) $('warning-refresh').hidden = state.geoNeedsRefresh !== true;
    var scopeMode = cfg.scopeMode || 'all';
    var scopeList = Array.isArray(cfg.scopeList) ? cfg.scopeList : [];
    var injectionWarning = enabled && ((scopeMode === 'allowlist' && scopeList.length === 0) || state.geoInjectionFailed === true);
    if ($('injection-warning')) $('injection-warning').hidden = !injectionWarning;
    updateGeoCoverageStatuses();
  }

  function bindGeoWarnings() {
    if ($('warning-no-location-action')) {
      $('warning-no-location-action').addEventListener('click', function () {
        showPane('location', { scroll: false, focus: false });
        if ($('geo-lat')) { try { $('geo-lat').focus(); } catch (error) { /* ignore */ } }
      });
    }
  }

  // ---- P3-GEO-08：Onboarding <dialog> 三步引导 + onboardingCompleted / dismissed 持久化 ----
  var ONBOARDING_STORAGE_KEY = 'zeroomega-onboarding';
  var onboardingStep = 1;

  function readOnboardingState() {
    try {
      var raw = window.localStorage ? window.localStorage.getItem(ONBOARDING_STORAGE_KEY) : null;
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        return {
          onboardingCompleted: parsed.onboardingCompleted === true,
          dismissed: parsed.dismissed === true
        };
      }
    } catch (error) { /* ignore */ }
    return { onboardingCompleted: false, dismissed: false };
  }

  function writeOnboardingState(patch) {
    var current = readOnboardingState();
    var next = {
      onboardingCompleted: patch && Object.prototype.hasOwnProperty.call(patch, 'onboardingCompleted') ? patch.onboardingCompleted === true : current.onboardingCompleted,
      dismissed: patch && Object.prototype.hasOwnProperty.call(patch, 'dismissed') ? patch.dismissed === true : current.dismissed
    };
    try {
      if (window.localStorage) window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(next));
    } catch (error) { /* ignore */ }
    state.onboardingCompleted = next.onboardingCompleted;
    state.onboardingDismissed = next.dismissed;
    return next;
  }

  function renderOnboardingStep() {
    for (var i = 1; i <= 3; i++) {
      var stepEl = $('onboarding-step-' + i);
      if (stepEl) stepEl.hidden = i !== onboardingStep;
    }
    if ($('onboarding-step-index')) $('onboarding-step-index').textContent = String(onboardingStep);
    if ($('onboarding-prev')) $('onboarding-prev').hidden = onboardingStep === 1;
    if ($('onboarding-next')) $('onboarding-next').hidden = onboardingStep === 3;
    if ($('onboarding-done')) $('onboarding-done').hidden = onboardingStep !== 3;
  }

  function finishOnboarding() {
    var dialog = $('onboarding-dialog');
    var next = writeOnboardingState({ onboardingCompleted: true, dismissed: true });
    if (dialog) {
      var open = dialog.hasAttribute('open') || dialog.open === true;
      if (open) {
        if (typeof dialog.close === 'function') {
          try { dialog.close(); } catch (error) { dialog.removeAttribute('open'); }
        } else {
          dialog.removeAttribute('open');
        }
      }
    }
    return next;
  }

  function bindOnboarding() {
    var dialog = $('onboarding-dialog');
    if (!dialog) return;
    onboardingStep = 1;
    renderOnboardingStep();
    if ($('onboarding-next')) {
      $('onboarding-next').addEventListener('click', function () {
        if (onboardingStep < 3) { onboardingStep += 1; renderOnboardingStep(); }
      });
    }
    if ($('onboarding-prev')) {
      $('onboarding-prev').addEventListener('click', function () {
        if (onboardingStep > 1) { onboardingStep -= 1; renderOnboardingStep(); }
      });
    }
    if ($('onboarding-skip')) $('onboarding-skip').addEventListener('click', finishOnboarding);
    if ($('onboarding-done')) $('onboarding-done').addEventListener('click', finishOnboarding);
    // 原生 Escape / 浏览器关闭都触发 close；任何关闭方式都算完成。
    dialog.addEventListener('close', function () { writeOnboardingState({ onboardingCompleted: true, dismissed: true }); });
    dialog.addEventListener('cancel', function () { writeOnboardingState({ onboardingCompleted: true, dismissed: true }); });
    // 无原生 showModal 的环境（如旧 jsdom）也支持 Escape 关闭。
    dialog.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !(dialog.open === true)) {
        event.preventDefault();
        finishOnboarding();
      }
    });
  }

  function maybeOpenOnboarding() {
    var dialog = $('onboarding-dialog');
    if (!dialog) return false;
    var st = readOnboardingState();
    state.onboardingCompleted = st.onboardingCompleted;
    state.onboardingDismissed = st.dismissed;
    if (st.onboardingCompleted || st.dismissed) return false;
    if (dialog.open === true || dialog.hasAttribute('open')) return false;
    onboardingStep = 1;
    renderOnboardingStep();
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
        return true;
      } catch (error) {
        dialog.setAttribute('open', '');
        return true;
      }
    }
    dialog.setAttribute('open', '');
    return true;
  }

  // ---- 信号伪装 ----
  function fillSignals(cfg) {
    cfg = cfg || {};
    var mode = (cfg.localeMode === 'match' || cfg.localeMode === 'custom' || cfg.localeMode === 'off')
      ? cfg.localeMode : (cfg.localeEnabled === true ? 'custom' : 'off');
    // P3-GEO-09：checkbox 是总开关，select 选 match / custom；off 时开关关闭。
    $('locale-enabled').checked = mode !== 'off';
    if ($('locale-mode')) $('locale-mode').value = mode === 'match' ? 'match' : 'custom';
    $('locale-value').value = cfg.locale || '';
    $('worker-enabled').checked = cfg.workerEnabled !== false;
    $('webrtc-enabled').checked = cfg.webrtcEnabled === true;
    $('antifp-enabled').checked = cfg.antiFingerprint !== false;
  }

  async function loadSignals() {
    try {
      state.signals = await send('getSignalSpoofConfig');
      fillSignals(state.signals);
      updateGeoCoverageStatuses();
    } catch (error) {
      setStatus('signals-msg', error.message || '读取信号设置失败', 'err');
    }
  }

  async function saveSignals() {
    var localeEnabled = $('locale-enabled').checked;
    var mode = !localeEnabled ? 'off' : ((($('locale-mode') && $('locale-mode').value) === 'match') ? 'match' : 'custom');
    var payload = {
      localeEnabled: localeEnabled && mode === 'custom',
      localeMode: mode,
      locale: String($('locale-value').value || '').trim(),
      workerEnabled: $('worker-enabled').checked,
      webrtcEnabled: $('webrtc-enabled').checked,
      antiFingerprint: $('antifp-enabled').checked
    };
    if (mode === 'custom' && payload.locale && !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(payload.locale)) {
      setStatus('signals-msg', '语言标签格式不正确：' + payload.locale + '；应为 BCP-47 形式，例如 zh-CN、en-US、ja-JP', 'err');
      $('locale-value').focus();
      return;
    }
    try {
      state.signals = await send('setSignalSpoofConfig', payload);
      fillSignals(state.signals);
      // Accept-Language 只能由网络层改写；在保存时下发一次，而不是每个页面都发。
      // 只有 custom 模式写请求头：match 模式的语言因站点而异，逐站点请求头改写不在 DNR 能力内。
      await send('setAcceptLanguage', {
        enabled: state.signals.localeMode === 'custom' && state.signals.localeEnabled && !!state.signals.locale,
        locale: state.signals.locale
      }).catch(function () {});
      state.geoNeedsRefresh = true;
      updateGeoWarnings();
      setStatus('signals-msg', '已保存，刷新网页后生效', 'ok');
    } catch (error) {
      if (error && error.code === 'INVALID_LANGUAGE') {
        setStatus('signals-msg', '不支持的语言标签：' + (payload.locale || '（空）') + '；请使用 BCP-47 形式（例如 zh-CN、en-US、ja-JP）', 'err');
        $('locale-value').focus();
        return;
      }
      setStatus('signals-msg', error.message || '保存失败', 'err');
    }
  }

  // ---- 备份 ----
  async function exportAll() {
    try {
      var payload = await send('exportAll');
      $('backup').value = JSON.stringify(payload, null, 2);
      setStatus('backup-msg', '已生成 JSON，可复制或下载保存。', 'ok');
      return payload;
    } catch (error) {
      setStatus('backup-msg', error.message || '导出失败', 'err');
      return null;
    }
  }

  function copyAll() {
    var text = $('backup').value.trim();
    if (!text) {
      setStatus('backup-msg', '先点「导出全部」或粘贴 JSON。', 'err');
      return;
    }
    var done = function () { setStatus('backup-msg', '已复制到剪贴板。', 'ok'); };
    var fallback = function () {
      $('backup').focus();
      $('backup').select();
      try {
        if (doc.execCommand('copy')) return done();
      } catch (error) { /* ignore */ }
      setStatus('backup-msg', '复制失败，请手动全选复制。', 'err');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  // 导入结果分类提示：格式错误 / 成功并部分跳过 / 全部应用。
  function formatImportReport(report) {
    var rules = report.rules || {};
    var profiles = report.profiles || {};
    var settings = report.settings || {};
    var added = rules.added || 0;
    var skippedRules = rules.skipped || 0;
    var parts = ['新增 ' + added + ' 条规则'];
    if (skippedRules) parts.push('跳过 ' + skippedRules + ' 条规则');
    if (profiles.imported || profiles.skipped) {
      parts.push('情景模式 新增 ' + (profiles.imported || 0) + (profiles.skipped ? '、跳过 ' + profiles.skipped : ''));
    }
    if (settings.applied || settings.skipped) {
      parts.push('设置 应用 ' + (settings.applied || 0) + (settings.skipped ? '、跳过 ' + settings.skipped : ''));
    }
    var extraSkipped = 0;
    if (report.geoSpoof && report.geoSpoof.error) parts.push('位置配置未应用（' + report.geoSpoof.error + '）');
    if (report.signalSpoof && report.signalSpoof.error) parts.push('信号配置未应用（' + report.signalSpoof.error + '）');
    (report.skipped || []).forEach(function (item) {
      if (item && (item.kind === 'payload' || item.kind === 'profile' || item.kind === 'setting' || item.kind === 'rule')) {
        if (item.kind === 'payload') extraSkipped++;
      }
    });
    var totalSkipped = skippedRules + (profiles.skipped || 0) + (settings.skipped || 0) + extraSkipped;
    var applied = added + (profiles.imported || 0) + (settings.applied || 0) + (report.geoSpoof && report.geoSpoof.applied ? 1 : 0) + (report.signalSpoof && report.signalSpoof.applied ? 1 : 0);
    var message = '导入完成：' + parts.join('；') + '。';
    if (totalSkipped) message += ' 共跳过 ' + totalSkipped + ' 项（部分内容因格式、重名或不支持被跳过）。';
    return { message: message, tone: applied ? 'ok' : 'err', applied: applied, skipped: totalSkipped };
  }

  async function refreshAfterImport() {
    var steps = [reloadRules, reloadProfiles, loadSwitchProfiles, loadGeoSpoof, loadSignals, loadGeneralSettings, loadGlobalProfile];
    for (var i = 0; i < steps.length; i++) {
      try { await steps[i](); } catch (error) { /* 单项刷新失败不阻断其他刷新 */ }
    }
  }

  async function importBackup(statusId) {
    var text = $('backup').value.trim();
    if (!text) {
      setStatus(statusId, '先粘贴要导入的 JSON。', 'err');
      return false;
    }
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      setStatus(statusId, '格式错误：JSON 解析失败：' + error.message, 'err');
      return false;
    }
    if (!parsed || typeof parsed !== 'object') {
      setStatus(statusId, '格式错误：备份内容必须是一个 JSON 对象。', 'err');
      return false;
    }
    var report;
    try {
      report = await send('importAll', parsed);
    } catch (error) {
      setStatus(statusId, '格式错误：' + (error.message || '导入失败'), 'err');
      return false;
    }
    if (!report || report.ok === false) {
      var reason = report && report.skipped && report.skipped[0] && report.skipped[0].reason;
      setStatus(statusId, '格式错误：' + (reason || '备份内容无法导入'), 'err');
      return false;
    }
    var summary = formatImportReport(report);
    setStatus(statusId, summary.message, summary.tone);
    await refreshAfterImport();
    return true;
  }

  async function importAll() {
    await importBackup('backup-msg');
  }

  function downloadBackup() {
    try {
      var text = $('backup').value.trim();
      if (!text) {
        setStatus('backup-file-msg', '请先点「导出全部」生成 JSON 再下载。', 'err');
        return;
      }
      var stamp = new Date().toISOString().slice(0, 10);
      var filename = 'zeroomega-backup-' + stamp + '.json';
      var blob = new Blob([text], { type: 'application/json' });
      var url = '';
      try {
        if (window.URL && typeof window.URL.createObjectURL === 'function') {
          url = window.URL.createObjectURL(blob);
        }
      } catch (error) { url = ''; }
      var isBlobUrl = !!url;
      if (!url) url = 'data:application/json;charset=utf-8,' + encodeURIComponent(text);
      var anchor = doc.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = 'none';
      doc.body.appendChild(anchor);
      anchor.click();
      doc.body.removeChild(anchor);
      if (isBlobUrl) {
        setTimeout(function () {
          try { window.URL.revokeObjectURL(url); } catch (error) { /* ignore */ }
        }, 0);
      }
      setStatus('backup-file-msg', '已生成备份文件：' + filename, 'ok');
    } catch (error) {
      setStatus('backup-file-msg', '文件下载失败：' + (error.message || '未知错误'), 'err');
    }
  }

  function chooseImportFile() {
    var input = $('import-file');
    if (!input) return;
    input.value = '';
    input.click();
  }

  function readImportFile() {
    var input = $('import-file');
    var file = input && input.files && input.files[0];
    if (!file) return;
    var onLoaded = function (text) {
      $('backup').value = String(text || '');
      importBackup('backup-file-msg');
    };
    var onFailed = function (message) {
      setStatus('backup-file-msg', '文件读取失败：' + (message || '无法读取所选文件'), 'err');
    };
    try {
      if (typeof FileReader !== 'undefined') {
        var reader = new FileReader();
        reader.onload = function () { onLoaded(reader.result); };
        reader.onerror = function () { onFailed(reader.error && reader.error.message); };
        reader.readAsText(file, 'utf-8');
      } else if (typeof file.text === 'function') {
        file.text().then(onLoaded, function (error) { onFailed(error && error.message); });
      } else {
        onFailed('当前环境不支持读取文件');
      }
    } catch (error) {
      onFailed(error.message);
    }
  }

  // ---- P1-ZO-16：单个情景模式导出 / 导入、PAC、旧规则列表 ----
  function backupProfileName() {
    var select = $('backup-profile-select');
    return select ? select.value : '';
  }

  async function exportOneProfile(name) {
    if (!name) {
      setStatus('profile-export-msg', '请先选择或填写要导出的情景模式。', 'err');
      return null;
    }
    try {
      var profile = await send('exportProfile', name);
      var json = JSON.stringify(profile, null, 2);
      $('backup').value = json;
      setStatus('profile-export-msg', '已导出情景模式「' + name + '」的 JSON。', 'ok');
      return profile;
    } catch (error) {
      setStatus('profile-export-msg', error.message || '导出情景模式失败', 'err');
      return null;
    }
  }

  async function exportSelectedProfile() {
    var name = backupProfileName();
    if (!name) {
      setStatus('profile-export-msg', '请选择要导出的情景模式。', 'err');
      return;
    }
    await exportOneProfile(name);
  }

  async function exportPacForSelected() {
    var name = backupProfileName();
    if (!name) {
      setStatus('profile-export-msg', '请选择要导出 PAC 的情景模式。', 'err');
      return;
    }
    try {
      var all = await send('getAll');
      var profile = all && all['+' + name] ? all['+' + name] : findProfile(name);
      if (!profile) {
        // 内置直接连接 / 系统代理不在自定义 profile 存储里，构造最小对象交给 PAC 生成器。
        if (name === 'direct') profile = { name: 'direct', profileType: 'DirectProfile' };
        else if (name === 'system') profile = { name: 'system', profileType: 'SystemProfile' };
      }
      if (!profile) throw new Error('找不到情景模式：' + name);
      var pac = await send('pacForProfile', profile, false);
      $('backup').value = String(pac || '');
      setStatus('profile-export-msg', '已为「' + name + '」生成 PAC 脚本。', 'ok');
    } catch (error) {
      setStatus('profile-export-msg', error.message || '导出 PAC 失败', 'err');
    }
  }

  // B2（ZO 4.3）：按 #pac-compress 选项生成 PAC 并以 Blob 下载为 OmegaProfile_<name>.pac。
  function triggerTextDownload(text, mime, filename) {
    var blob = new Blob([text], { type: mime });
    var url = '';
    try {
      if (window.URL && typeof window.URL.createObjectURL === 'function') url = window.URL.createObjectURL(blob);
    } catch (error) { url = ''; }
    var isBlobUrl = !!url;
    if (!url) url = 'data:' + mime + ';charset=utf-8,' + encodeURIComponent(text);
    var anchor = doc.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    doc.body.appendChild(anchor);
    anchor.click();
    doc.body.removeChild(anchor);
    if (isBlobUrl) {
      setTimeout(function () {
        try { window.URL.revokeObjectURL(url); } catch (error) { /* ignore */ }
      }, 0);
    }
  }

  async function resolveProfileForExport(name) {
    var all = await send('getAll');
    var profile = all && all['+' + name] ? all['+' + name] : findProfile(name);
    if (!profile) {
      if (name === 'direct') profile = { name: 'direct', profileType: 'DirectProfile' };
      else if (name === 'system') profile = { name: 'system', profileType: 'SystemProfile' };
    }
    if (!profile) throw new Error('找不到情景模式：' + name);
    return profile;
  }

  async function downloadPacForSelected() {
    var name = backupProfileName();
    if (!name) {
      setStatus('profile-export-msg', '请选择要下载 PAC 的情景模式。', 'err');
      return;
    }
    var compress = $('pac-compress') ? $('pac-compress').checked === true : false;
    try {
      var profile = await resolveProfileForExport(name);
      var pac = await send('pacForProfile', profile, compress);
      var text = String(pac || '');
      if (!text) throw new Error('后台返回了空的 PAC 脚本');
      var safeName = String(name).replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'profile';
      var filename = 'OmegaProfile_' + safeName + '.pac';
      triggerTextDownload(text, 'application/x-ns-proxy-autoconfig', filename);
      setStatus('profile-export-msg', '已下载 ' + filename + '（' + (compress ? '压缩' : '未压缩') + '，' + text.length + ' 字符）。', 'ok');
    } catch (error) {
      setStatus('profile-export-msg', '下载 PAC 失败：' + (error.message || '未知错误'), 'err');
    }
  }

  // B2（ZO 4.5）：在线恢复备份 URL —— 仅 http/https、10 秒超时；下载与 JSON 校验通过前不改动本机配置。
  function restoreTimeoutSignal(ms) {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return { signal: AbortSignal.timeout(ms), cleanup: function () {} };
    }
    if (typeof AbortController !== 'undefined') {
      var controller = new AbortController();
      var timer = setTimeout(function () { try { controller.abort(); } catch (error) { /* ignore */ } }, ms);
      return { signal: controller.signal, cleanup: function () { clearTimeout(timer); } };
    }
    return { signal: undefined, cleanup: function () {} };
  }

  async function restoreBackupFromUrl() {
    if (state.restoreBusy) return;
    var input = $('backup-restore-url');
    var url = String(input ? input.value : '').trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setStatus('restore-online-msg', '请输入 http:// 或 https:// 开头的备份文件地址（不支持 file:// 等本地协议）', 'err');
      return;
    }
    if (typeof fetch !== 'function') {
      setStatus('restore-online-msg', '当前环境不支持网络请求，无法在线恢复', 'err');
      return;
    }
    state.restoreBusy = true;
    var btn = $('restore-online');
    if (btn) btn.disabled = true;
    setStatus('restore-online-msg', '正在下载备份（10 秒超时）…', '');
    var timeout = restoreTimeoutSignal(10000);
    try {
      var response;
      try {
        response = await fetch(url, { method: 'GET', credentials: 'omit', signal: timeout.signal, cache: 'no-store' });
      } catch (error) {
        var errName = String((error && error.name) || '');
        if (errName === 'TimeoutError' || errName === 'AbortError') {
          setStatus('restore-online-msg', '请求超时（10 秒）：无法获取备份文件，本机配置未改动', 'err');
        } else {
          setStatus('restore-online-msg', '网络错误：无法访问该地址，本机配置未改动（' + ((error && error.message) || errName || '未知错误') + '）', 'err');
        }
        return;
      }
      if (!response || !response.ok) {
        var status = response ? response.status : '?';
        setStatus('restore-online-msg', '下载失败：HTTP ' + status + '，本机配置未改动', 'err');
        return;
      }
      var text = String(await response.text()).trim();
      if (!text) {
        setStatus('restore-online-msg', '格式错误：远程返回了空内容，本机配置未改动', 'err');
        return;
      }
      var parsed;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        setStatus('restore-online-msg', '格式错误：远程内容不是有效的 JSON（' + error.message + '），本机配置未改动', 'err');
        return;
      }
      if (!parsed || typeof parsed !== 'object') {
        setStatus('restore-online-msg', '格式错误：备份内容必须是一个 JSON 对象，本机配置未改动', 'err');
        return;
      }
      $('backup').value = text;
      var ok = await importBackup('restore-online-msg');
      if (ok) setStatus('restore-online-msg', '在线恢复完成：已从链接下载并导入备份。', 'ok');
    } catch (error) {
      setStatus('restore-online-msg', '在线恢复失败：' + ((error && error.message) || '未知错误'), 'err');
    } finally {
      timeout.cleanup();
      state.restoreBusy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function exportRuleListForSelected() {
    var name = backupProfileName();
    if (!name) {
      setStatus('profile-export-msg', '请选择要导出旧规则列表的情景模式。', 'err');
      return;
    }
    try {
      var text = await send('exportRuleList', name, {});
      $('backup').value = String(text || '');
      setStatus('profile-export-msg', '已为「' + name + '」导出旧规则列表。', 'ok');
    } catch (error) {
      setStatus('profile-export-msg', error.message || '导出旧规则列表失败', 'err');
    }
  }

  async function importProfileFromPaste() {
    var text = $('profile-import-text') ? $('profile-import-text').value.trim() : '';
    if (!text) {
      setStatus('profile-import-msg', '请先粘贴单个情景模式的 JSON。', 'err');
      return;
    }
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      setStatus('profile-import-msg', '格式错误：JSON 解析失败：' + error.message, 'err');
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setStatus('profile-import-msg', '格式错误：请粘贴单个情景模式的 JSON 对象。', 'err');
      return;
    }
    try {
      var imported = await send('importProfile', parsed);
      var name = (imported && imported.name) || parsed.name || '';
      setStatus('profile-import-msg', '导入完成：已新增情景模式「' + name + '」。', 'ok');
      await refreshAfterImport();
    } catch (error) {
      var message = error.message || '导入情景模式失败';
      if (/already taken|已存在|重名/i.test(message)) {
        setStatus('profile-import-msg', '导入失败：同名情景模式已存在，请先改名或删除原情景模式。（' + message + '）', 'err');
      } else {
        setStatus('profile-import-msg', '导入失败：' + message, 'err');
      }
    }
  }

  // ---- 关于 ----
  async function loadAbout() {
    try {
      var manifest = chrome.runtime.getManifest();
      $('version-line').textContent = 'v' + manifest.version;
      $('about-version').textContent = manifest.version;
      var all = await send('getAll');
      $('about-schema').textContent = 'schemaVersion ' + (all.schemaVersion != null ? all.schemaVersion : '—');
      $('about-rules').textContent = state.rules.length + ' 条站点规则';
      var features = await send('getState', { proxyImplFeatures: null });
      $('about-impl').textContent = (features && features.proxyImplFeatures)
        ? features.proxyImplFeatures.join(', ')
        : '未知';
    } catch (error) {
      $('version-line').textContent = '版本未知';
    }
  }

  // ---- P1-ZO-17：输入框「×」清除按钮（#search / #site / #profile-host） ----
  function syncClearButtons() {
    Array.prototype.forEach.call(doc.querySelectorAll('.clear-btn[data-clear]'), function (button) {
      var target = $(button.getAttribute('data-clear'));
      button.hidden = !(target && String(target.value || '').length > 0);
    });
  }

  function bindClearButtons() {
    Array.prototype.forEach.call(doc.querySelectorAll('.clear-btn[data-clear]'), function (button) {
      button.addEventListener('click', function () {
        var target = $(button.getAttribute('data-clear'));
        if (!target) return;
        target.value = '';
        try { target.dispatchEvent(new Event('input', { bubbles: true })); } catch (error) { /* ignore */ }
        syncClearButtons();
        try { target.focus(); } catch (error) { /* ignore */ }
      });
    });
    doc.addEventListener('input', syncClearButtons);
    syncClearButtons();
  }

  // ---- 外部变更同步 ----
  function watchExternalChanges() {
    if (!chrome.storage || !chrome.storage.onChanged) return;
    chrome.storage.onChanged.addListener(function (changes) {
      if (changes.siteProxyRules) {
        state.rules = (changes.siteProxyRules.newValue || []);
        renderTable();
      }
      if (changes.siteProxyEnabled) {
        state.enabled = changes.siteProxyEnabled.newValue !== false;
        $('site-proxy-enabled').checked = state.enabled;
      }
      if (changes.siteProxySubresourceEnabled) {
        $('subresource-enabled').checked = changes.siteProxySubresourceEnabled.newValue !== false;
      }
      var profileKeys = Object.keys(changes).filter(function (key) { return key.charAt(0) === '+'; });
      if (profileKeys.length) {
        reloadProfiles().catch(function () {});
        loadSwitchProfiles().catch(function () {});
      }
      if (changes.geoSpoof) {
        state.geoSpoof = changes.geoSpoof.newValue || null;
        fillGeoSpoof(state.geoSpoof);
          renderFavorites();
        syncFavoriteStar();
      }
      if (changes.signalSpoof) {
        state.signals = changes.signalSpoof.newValue || null;
        fillSignals(state.signals);
      }
    });
  }

  // ---- P2-GEO-04：城市搜索（Nominatim）UI 由 ui/geospoof-search.js 挂载，这里只负责把结果写回坐标输入框 ----
  function bindCitySearch() {
    var api = window.GeoSpoofSearch;
    if (!api || typeof api.mount !== 'function') return;
    api.mount({
      onPick: function (lat, lng, displayName) {
        var latEl = $('geo-lat');
        var lngEl = $('geo-lng');
        if (!latEl || !lngEl) return;
        latEl.value = lat.toFixed(6);
        lngEl.value = lng.toFixed(6);
        setGeoValidity(latEl, '');
        setGeoValidity(lngEl, '');
        updateCoordsHint('已从城市搜索填入坐标：' + lat.toFixed(5) + ', ' + lng.toFixed(5) + '（' + displayName + '）。请按需调整时区偏移后保存。', 'ok');
        syncFavoriteStar();
      }
    });
  }

  // ---- P3-ZO-02：同步三后端（Gist / WebDAV / 内置 storage.sync） ----
  var SYNC_STATE_TEXT = {
    pristine: '未启用同步（尚未配置）',
    sync: '同步已启用',
    conflict: '检测到冲突：远端与本机都有更新',
    disabled: '同步已关闭（本机配置保留）',
    unsupported: '当前环境不支持配置同步'
  };

  var SYNC_BACKEND_LABELS = { gist: 'Gist', webdav: 'WebDAV', builtin: '内置 storage.sync' };

  // B2（ZO 6.7）：把后端错误串分类成可读提示；后端错误格式本身不改，只在此处映射。
  function classifySyncError(error) {
    var message = String((error && error.message) || '');
    var code = String((error && (error.code || error.name)) || '');
    var status = error && error.status != null ? String(error.status) : '';
    var raw = code + ' ' + status + ' ' + message;
    if (/conflict/i.test(message)) return '检测到冲突：远端与本机都有更新。请选择「从远端恢复」或「强制以本机覆盖远端」';
    if (/GIST_UNAUTHORIZED|GIST_FORBIDDEN|UNAUTHORIZED|FORBIDDEN/i.test(code) || /(^|\D)(401|403)(\D|$)/.test(raw) || /Unauthorized|Bad credentials|invalid token|permission denied/i.test(raw)) {
      return '凭据无效或无权限（401/403）：请检查 Token / 用户名密码' + (message ? '；' + message : '');
    }
    if (/GIST_NOT_FOUND/i.test(code) || /(^|\D)404(\D|$)/.test(raw) || /not found/i.test(raw)) {
      return '资源不存在（Gist ID/文件）：请检查 Gist ID 或 WebDAV 路径' + (message ? '；' + message : '');
    }
    if (/Failed to fetch|NetworkError|network|ENOTFOUND|ECONN|ETIMEDOUT|timed? ?out|网络不可|离线/i.test(raw)) {
      return '网络不可达，请重试' + (message ? '；' + message : '');
    }
    return message || '同步操作失败';
  }

  function syncBackendOf(st) {
    if (st && st.syncBackendType === 'webdav') return 'webdav';
    if (st && (st.syncBackendType === 'builtin' || st.useBuiltInSync === true)) return 'builtin';
    return 'gist';
  }

  function syncSyncBackendFields() {
    var backend = $('sync-backend') ? $('sync-backend').value : 'gist';
    // 内置 storage.sync 仍通过 Gist 后端传输配置，所以 builtin 也显示 Gist ID / Token 字段；仅 WebDAV 隐藏它们。
    if ($('sync-gist-fields')) $('sync-gist-fields').hidden = backend === 'webdav';
    if ($('sync-webdav-fields')) $('sync-webdav-fields').hidden = backend !== 'webdav';
  }

  function syncArgsFromForm(extra) {
    var backend = $('sync-backend') ? $('sync-backend').value : 'gist';
    var saved = state.syncState || {};
    var args;
    if (backend === 'webdav') {
      args = {
        gistId: String($('sync-webdav-uri') ? $('sync-webdav-uri').value : '').trim(),
        gistToken: String($('sync-webdav-pass') ? $('sync-webdav-pass').value : ''),
        username: String($('sync-webdav-user') ? $('sync-webdav-user').value : '').trim(),
        syncBackendType: 'webdav'
      };
      if (!args.gistToken) args.gistToken = saved.gistToken || '';
    } else if (backend === 'builtin') {
      // B2：内置分支明确标记 builtin + useBuiltInSync；表单里填了 Gist 凭据时一并带上（OptionsSync 的传输仍是 Gist 后端），
      // 未填时省略 gistId/gistToken 键，不因缺少 Gist 字段而在本地校验阶段抛错。
      args = { syncBackendType: 'builtin', useBuiltInSync: true };
      var builtinId = String($('sync-gist-id') ? $('sync-gist-id').value : '').trim();
      var builtinToken = String($('sync-gist-token') ? $('sync-gist-token').value : '');
      if (!builtinToken) builtinToken = saved.gistToken || '';
      if (builtinId) args.gistId = builtinId;
      if (builtinToken) args.gistToken = builtinToken;
    } else {
      args = {
        gistId: String($('sync-gist-id') ? $('sync-gist-id').value : '').trim(),
        gistToken: String($('sync-gist-token') ? $('sync-gist-token').value : ''),
        syncBackendType: 'gist'
      };
      if (!args.gistToken) args.gistToken = saved.gistToken || '';
    }
    if (extra) {
      Object.keys(extra).forEach(function (key) { args[key] = extra[key]; });
    }
    return args;
  }

  function renderSyncState() {
    var st = state.syncState || {};
    var opt = st.syncOptions || '';
    var label = SYNC_STATE_TEXT[opt] || '—';
    if (opt === 'sync' || opt === 'conflict') label += ' · 后端 ' + (SYNC_BACKEND_LABELS[syncBackendOf(st)] || syncBackendOf(st));
    if (st.lastGistCommit) label += ' · 最近提交 ' + st.lastGistCommit;
    if (opt === 'conflict') label += '。可「从远端恢复」覆盖本机，或「强制以本机覆盖远端」。';
    if ($('sync-status')) $('sync-status').textContent = label;
    if ($('sync-force')) $('sync-force').hidden = opt !== 'conflict';
    if ($('sync-enable')) $('sync-enable').disabled = !!state.syncBusy;
    if ($('sync-pull')) $('sync-pull').disabled = !!state.syncBusy;
    if ($('sync-reset')) $('sync-reset').disabled = !!state.syncBusy || opt === 'unsupported';
    if ($('sync-disable')) $('sync-disable').disabled = !!state.syncBusy || (opt !== 'sync' && opt !== 'conflict');
  }

  async function loadSyncUi() {
    try {
      var st = await send('getState', {
        syncOptions: '',
        syncBackendType: '',
        gistId: '',
        gistToken: '',
        syncUsername: '',
        lastGistCommit: ''
      });
      state.syncState = st || {};
      var backend = syncBackendOf(state.syncState);
      if ($('sync-backend')) $('sync-backend').value = backend;
      if ($('sync-gist-id')) $('sync-gist-id').value = state.syncState.gistId || '';
      if ($('sync-gist-token')) $('sync-gist-token').value = '';
      if ($('sync-webdav-uri')) $('sync-webdav-uri').value = backend === 'webdav' ? (state.syncState.gistId || '') : '';
      if ($('sync-webdav-user')) $('sync-webdav-user').value = state.syncState.syncUsername || '';
      if ($('sync-webdav-pass')) $('sync-webdav-pass').value = '';
    } catch (error) { /* 读不到同步状态时保持占位文案 */ }
    syncSyncBackendFields();
    renderSyncState();
  }

  async function enableSync(force) {
    if (state.syncBusy) return;
    var args = syncArgsFromForm(force ? { force: true } : null);
    var backend = args.syncBackendType;
    if (backend === 'webdav') {
      if (!/^https?:\/\/\S+$/i.test(args.gistId)) { setStatus('sync-msg', 'WebDAV 地址需为 http/https URL', 'err'); return; }
      if (!args.username) { setStatus('sync-msg', '请填写 WebDAV 用户名', 'err'); return; }
      if (!args.gistToken) { setStatus('sync-msg', '请填写 WebDAV 密码或 Token（留空时沿用已保存的凭据）', 'err'); return; }
    } else if (backend === 'gist') {
      if (!args.gistId) { setStatus('sync-msg', '请填写 Gist ID', 'err'); return; }
      if (!args.gistToken) { setStatus('sync-msg', '请填写 GitHub Token（留空时沿用已保存的 Token）', 'err'); return; }
    }
    // builtin：按约定不做 Gist 字段本地校验，直接交给后台 setOptionsSync（args 已带 syncBackendType:'builtin' 与 useBuiltInSync:true）。
    state.syncBusy = true;
    renderSyncState();
    setStatus('sync-msg', '正在启用同步…', '');
    try {
      await send('setOptionsSync', true, args);
      await loadSyncUi();
      setStatus('sync-msg', '同步已启用并已推送本机配置', 'ok');
    } catch (error) {
      var message = String((error && error.message) || '');
      if (/conflict/i.test(message)) {
        state.syncState = state.syncState || {};
        state.syncState.syncOptions = 'conflict';
        renderSyncState();
        setStatus('sync-msg', '检测到冲突：远端与本机都有更新。请选择「从远端恢复」或「强制以本机覆盖远端」', 'err');
      } else {
        setStatus('sync-msg', classifySyncError(error), 'err');
      }
    } finally {
      state.syncBusy = false;
      renderSyncState();
    }
  }

  async function pullFromRemote() {
    if (state.syncBusy) return;
    if (!askConfirm('从远端恢复：会用远端配置覆盖本机当前配置（不可撤销）。确定继续吗？')) return;
    state.syncBusy = true;
    renderSyncState();
    setStatus('sync-msg', '正在从远端拉取…', '');
    try {
      if ((state.syncState || {}).syncOptions === 'sync') {
        // 已启用同步时不能重复 init，改为触发一次变更检查（远端有更新会拉取）。
        await send('checkOptionsSyncChange');
        setStatus('sync-msg', '已请求检查远端更新', 'ok');
      } else {
        await send('setOptionsSync', true, syncArgsFromForm({ force: true }));
        setStatus('sync-msg', '已从远端恢复配置', 'ok');
      }
      await loadSyncUi();
    } catch (error) {
      setStatus('sync-msg', classifySyncError(error), 'err');
    } finally {
      state.syncBusy = false;
      renderSyncState();
    }
  }

  async function forceOverwriteRemote() {
    if (state.syncBusy) return;
    if (!askConfirm('强制以本机覆盖远端：会先清空远端同步存储，再用本机当前配置重新初始化同步。远端数据将被覆盖且不可撤销，确定继续吗？')) return;
    state.syncBusy = true;
    renderSyncState();
    setStatus('sync-msg', '正在覆盖远端…', '');
    try {
      var args = syncArgsFromForm();
      await send('resetOptionsSync', args);
      await send('setOptionsSync', true, args);
      await loadSyncUi();
      setStatus('sync-msg', '已用本机配置覆盖远端', 'ok');
    } catch (error) {
      setStatus('sync-msg', classifySyncError(error), 'err');
    } finally {
      state.syncBusy = false;
      renderSyncState();
    }
  }

  async function disableSync() {
    if (state.syncBusy) return;
    state.syncBusy = true;
    renderSyncState();
    setStatus('sync-msg', '正在关闭同步…', '');
    try {
      await send('setOptionsSync', false);
      await loadSyncUi();
      setStatus('sync-msg', '已关闭同步（本机配置保留）', 'ok');
    } catch (error) {
      setStatus('sync-msg', (error && error.message) || '关闭同步失败', 'err');
    } finally {
      state.syncBusy = false;
      renderSyncState();
    }
  }

  async function resetSync() {
    if (state.syncBusy) return;
    if (!askConfirm('重置同步：会清空远端同步存储并把同步状态恢复为初始（不可撤销）。确定继续吗？')) return;
    state.syncBusy = true;
    renderSyncState();
    setStatus('sync-msg', '正在重置同步…', '');
    try {
      var st = state.syncState || {};
      await send('resetOptionsSync', {
        gistId: st.gistId || '',
        gistToken: st.gistToken || '',
        username: st.syncUsername || '',
        syncBackendType: st.syncBackendType || 'gist'
      });
      await loadSyncUi();
      setStatus('sync-msg', '已重置同步', 'ok');
    } catch (error) {
      setStatus('sync-msg', (error && error.message) || '重置同步失败', 'err');
    } finally {
      state.syncBusy = false;
      renderSyncState();
    }
  }

  function bindSyncUi() {
    if ($('sync-backend')) $('sync-backend').addEventListener('change', syncSyncBackendFields);
    if ($('sync-enable')) $('sync-enable').addEventListener('click', function () { enableSync(false); });
    if ($('sync-pull')) $('sync-pull').addEventListener('click', pullFromRemote);
    if ($('sync-force')) $('sync-force').addEventListener('click', forceOverwriteRemote);
    if ($('sync-disable')) $('sync-disable').addEventListener('click', disableSync);
    if ($('sync-reset')) $('sync-reset').addEventListener('click', resetSync);
    syncSyncBackendFields();
  }

  async function init() {
    // P3-X01：先按默认（跟随浏览器）应用界面语言，读取设置后再按 uiLanguage 覆盖。
    applyUiLanguage('');
    try {
      var results = await Promise.all([
        send('getSiteProxyRules'),
        send('getSiteProxyProfiles'),
        send('getSiteProxyEnabled'),
        send('getSiteProxySubresourceEnabled')
      ]);
      state.rules = results[0] || [];
      state.profiles = results[1] || [];
      state.enabled = results[2] !== false;
      $('site-proxy-enabled').checked = state.enabled;
      $('subresource-enabled').checked = results[3] !== false;
      await loadPacMeta();
      initAppearance();
      bindCoordinatePaste();
      bindFavorites();
      bindCitySearch();
      // P3-GEO-06/07/08：每站点位置可视化编辑器、告警、details 覆盖清单、onboarding 绑定。
      bindSiteLocEditor();
      bindGeoWarnings();
      renderGeoCoverage();
      bindOnboarding();
      bindClearButtons();
      resetProfileForm();
      renderProfiles();
      renderTable();
      renderProfileList();
      renderBackupProfiles();
      renderFavorites();
      watchExternalChanges();
      showPane(paneFromHash(), { scroll: false, focus: false });
      await loadGlobalProfile();
      refreshKnownGeositeCatalog();
      await loadGeoSpoof();
      await loadSignals();
      await loadSwitchProfiles();
      await loadGeneralSettings();
      await loadSyncUi();
      await loadAbout();
      // P3-GEO-08：首次打开（未完成且未跳过）显示三步引导；其他加载失败不影响后面调用。
      maybeOpenOnboarding();
    } catch (error) {
      setStatus('global-msg', error.message || '读取配置失败，请重新打开本页。', 'err');
    }
  }

  // ---- P3-GEO-02：VPN 同步（独立函数块，只改 #pane-location 的 VPN 同步区） ----
  var VPN_SYNC_ERROR_TEXT = {
    IP_DETECTION_FAILED: '公网 IP 检测失败，请检查网络或代理设置。',
    GEOLOCATION_FAILED: '地理位置查询失败，请稍后重试。',
    IP_BLOCKED: '检测端点限流，请稍后再试。',
    NETWORK: '网络请求失败，请检查网络连接。'
  };

  function vpnSyncEls() {
    return {
      enabled: $('geo-vpn-sync-enabled'),
      now: $('geo-vpn-sync-now'),
      resync: $('geo-vpn-resync'),
      disable: $('geo-vpn-sync-disable'),
      ip: $('geo-vpn-sync-ip'),
      msg: $('geo-vpn-sync-msg')
    };
  }

  function renderVpnSyncStatus(status) {
    var els = vpnSyncEls();
    if (!els.enabled) return;
    var enabled = !!(status && status.enabled);
    els.enabled.checked = enabled;
    if (els.ip) els.ip.textContent = '检测到的出口 IP：' + ((status && status.lastSyncedIp) || '—');
    if (els.now) els.now.hidden = enabled && !!(status && status.lastSyncedIp);
    if (els.resync) els.resync.hidden = !(enabled && !!(status && status.lastSyncedIp));
    if (status && status.lastError && status.lastError.code) {
      setStatus('geo-vpn-sync-msg', VPN_SYNC_ERROR_TEXT[status.lastError.code] || status.lastError.message || 'VPN 同步失败', 'err');
    }
  }

  async function refreshVpnSyncStatus() {
    if (!$('geo-vpn-sync-enabled')) return null;
    try {
      var status = await send('vpnSyncStatus');
      renderVpnSyncStatus(status || {});
      return status;
    } catch (error) {
      return null;
    }
  }

  async function runVpnSync(payload) {
    var els = vpnSyncEls();
    if (!els.enabled) return;
    [els.now, els.resync, els.enabled, els.disable].forEach(function (el) { if (el) el.disabled = true; });
    setStatus('geo-vpn-sync-msg', '正在检测公网 IP 并同步位置…', '');
    try {
      var result = await send('SYNC_VPN', payload || {});
      if (result && result.ok) {
        setStatus('geo-vpn-sync-msg', '已同步：' + (result.locationName || '') + '（' + (result.lat != null ? Number(result.lat).toFixed(4) : '?') + ', ' + (result.lng != null ? Number(result.lng).toFixed(4) : '?') + '）', 'ok');
        try {
          state.geoSpoof = await send('getGeoSpoofConfig');
          fillGeoSpoof(state.geoSpoof);
        } catch (e) { /* 忽略刷新失败 */ }
      } else if (result && result.skipped === 'SUPERSEDED') {
        setStatus('geo-vpn-sync-msg', '同步期间位置已被手动修改，本次结果未应用。', '');
      } else {
        var code = (result && result.code) || 'NETWORK';
        setStatus('geo-vpn-sync-msg', VPN_SYNC_ERROR_TEXT[code] || (result && result.message) || 'VPN 同步失败', 'err');
      }
    } catch (error) {
      setStatus('geo-vpn-sync-msg', error.message || 'VPN 同步失败', 'err');
    } finally {
      [els.now, els.resync, els.enabled, els.disable].forEach(function (el) { if (el) el.disabled = false; });
      await refreshVpnSyncStatus();
    }
  }

  async function disableVpnSyncFromUi() {
    var els = vpnSyncEls();
    if (!els.enabled) return;
    try {
      await send('DISABLE_VPN_SYNC');
      setStatus('geo-vpn-sync-msg', '已关闭 VPN 同步并清除缓存。', 'ok');
      try {
        state.geoSpoof = await send('getGeoSpoofConfig');
        fillGeoSpoof(state.geoSpoof);
      } catch (e) { /* ignore */ }
    } catch (error) {
      setStatus('geo-vpn-sync-msg', error.message || '关闭 VPN 同步失败', 'err');
    }
    await refreshVpnSyncStatus();
  }

  function bindVpnSync() {
    var els = vpnSyncEls();
    if (!els.enabled) return;
    els.enabled.addEventListener('change', function () {
      if (this.checked) {
        runVpnSync({ enableVpnSync: true, forceRefresh: false });
      } else {
        disableVpnSyncFromUi();
      }
    });
    if (els.now) els.now.addEventListener('click', function () { runVpnSync({ enableVpnSync: true, forceRefresh: false }); });
    if (els.resync) els.resync.addEventListener('click', function () { runVpnSync({ enableVpnSync: true, forceRefresh: true }); });
    if (els.disable) els.disable.addEventListener('click', disableVpnSyncFromUi);
    try {
      if (chrome && chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
        chrome.runtime.onMessage.addListener(function (message) {
          if (message && message.method === 'vpnSyncUpdated') refreshVpnSyncStatus();
        });
      }
    } catch (e) { /* 测试/旧环境无 runtime.onMessage 时忽略 */ }
  }

  // 真实浏览器只会派发一次 DOMContentLoaded；测试环境可能同时收到 jsdom 原生事件与手动派发，
  // 这里做幂等保护，避免同一控件被重复绑定监听器（例如上移按钮一次点击被处理两次）。
  var booted = false;
  doc.addEventListener('DOMContentLoaded', function () {
    if (booted) return;
    booted = true;
    Array.prototype.forEach.call(doc.querySelectorAll('.nav-item'), function (item) {
      item.addEventListener('click', function () { showPane(item.getAttribute('data-pane')); });
    });
    addEventListener('hashchange', function () { showPane(paneFromHash()); });

    $('rule-form').addEventListener('submit', saveRule);
    $('cancel').addEventListener('click', function () {
      resetForm();
      setStatus('form-msg', '已取消编辑', '');
    });
    $('search').addEventListener('input', function () {
      state.filter = this.value;
      renderTable();
    });
    $('site-proxy-enabled').addEventListener('change', toggleEnabled);
    $('subresource-enabled').addEventListener('change', toggleSubresource);
    $('global-profile').addEventListener('change', changeGlobalProfile);

    $('profile-form').addEventListener('submit', saveProfile);
    if ($('profile-type')) $('profile-type').addEventListener('change', syncProfileTypeFields);
    if ($('profile-pac-update')) $('profile-pac-update').addEventListener('click', updatePacProfile);
    if ($('profile-rulelist-update')) $('profile-rulelist-update').addEventListener('click', updateRuleListProfile);
    if ($('profile-download-interval')) $('profile-download-interval').addEventListener('change', saveProfileDownloadInterval);
    $('attach-current').addEventListener('click', attachToCurrentProfile);
    $('switch-profile').addEventListener('change', function () {
      resetSwitchForm();
      resetRuleSetOutput();
      renderSwitchRules();
    });
    $('switch-form').addEventListener('submit', addSwitchRule);
    $('switch-default').addEventListener('change', changeSwitchDefault);
    $('switch-create').addEventListener('click', createSwitchProfile);
    $('switch-cancel').addEventListener('click', function () {
      resetSwitchForm();
      setStatus('switch-msg', '已取消编辑', '');
    });
    $('switch-rows').addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-action]') : null;
      if (!button) return;
      var action = button.getAttribute('data-action');
      var index = button.getAttribute('data-index');
      if (action === 'edit-switch') beginEditSwitch(index);
      else if (action === 'clone-switch') cloneSwitchRule(index);
      else if (action === 'delete-switch') removeSwitchRule(index);
    });
    // W1/B0：规则集导入 / 导出卡片按钮（#switch-ruleset-*）。
    bindRuleSetUi();
    // B1：按协议凭据面板、密码显隐、自定义颜色、Virtual「以本代理取代…」。
    PROTOCOLS.forEach(function (proto) {
      var btn = $('profile-' + proto + '-auth-btn');
      if (btn) btn.addEventListener('click', function () { openAuthDialog(proto); });
    });
    if ($('profile-auth-toggle')) $('profile-auth-toggle').addEventListener('click', function () {
      var pass = $('profile-auth-pass');
      var show = pass.type === 'password';
      pass.type = show ? 'text' : 'password';
      this.textContent = show ? '隐藏密码' : '显示密码';
      this.setAttribute('aria-pressed', show ? 'true' : 'false');
    });
    if ($('auth-dialog-save')) $('auth-dialog-save').addEventListener('click', saveAuthDialog);
    if ($('auth-dialog-clear')) $('auth-dialog-clear').addEventListener('click', clearAuthDialog);
    if ($('auth-dialog-cancel')) $('auth-dialog-cancel').addEventListener('click', closeAuthDialog);
    if ($('profile-color-custom')) $('profile-color-custom').addEventListener('input', function () {
      var value = String(this.value || '').trim();
      if (!value) return;
      Array.prototype.forEach.call(doc.querySelectorAll('#profile-color-swatches input[name="profile-color"]'), function (input) { input.checked = false; });
    });
    Array.prototype.forEach.call(doc.querySelectorAll('#profile-color-swatches input[name="profile-color"]'), function (input) {
      input.addEventListener('change', function () { if ($('profile-color-custom')) $('profile-color-custom').value = ''; });
    });
    if ($('profile-target')) $('profile-target').addEventListener('change', function () { updateInheritedColorNote(); });
    if ($('profile-replace-btn')) $('profile-replace-btn').addEventListener('click', openReplaceRefPanel);
    if ($('replace-ref-confirm')) $('replace-ref-confirm').addEventListener('click', confirmReplaceRef);
    if ($('replace-ref-cancel')) $('replace-ref-cancel').addEventListener('click', function () {
      if ($('replace-ref-panel')) $('replace-ref-panel').hidden = true;
      setStatus('replace-ref-msg', '', '');
    });
    $('profile-cancel').addEventListener('click', function () {
      resetProfileForm();
      setStatus('profile-msg', '已取消编辑', '');
    });
    $('profile-list').addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-action]') : null;
      if (!button) return;
      var name = button.getAttribute('data-name');
      var action = button.getAttribute('data-action');
      if (action === 'edit-profile') beginEditProfile(name);
      else if (action === 'export-profile') exportOneProfile(name);
      else deleteProfile(name);
    });

    $('rule-rows').addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-action]') : null;
      if (!button) return;
      var id = button.getAttribute('data-id');
      if (button.getAttribute('data-action') === 'edit') {
        var rule = state.rules.filter(function (item) { return item.id === id; })[0];
        if (rule) beginEdit(rule);
      } else {
        removeRule(id);
      }
    });

    $('geo-save').addEventListener('click', saveGeoSpoof);
    $('geo-clear').addEventListener('click', clearGeoSpoof);
    $('geo-enabled').addEventListener('change', saveGeoSpoof);
    // B3：精度卡片控件变化时即时刷新摘要与字段显隐。
    ['geo-location-precision', 'geo-precision-cadence', 'geo-accuracy-mode', 'geo-accuracy-value', 'geo-accuracy-min', 'geo-accuracy-max'].forEach(function (id) {
      if ($(id)) {
        $(id).addEventListener('change', updatePrecisionFields);
        $(id).addEventListener('input', updatePrecisionFields);
      }
    });
    if ($('geo-scope-list')) $('geo-scope-list').addEventListener('change', function () {
      renderScopeWarnings(validateScopeTokens(this.value.split(/\r?\n/)));
    });
    $('signals-save').addEventListener('click', saveSignals);
    // P3-GEO-02：VPN 同步控件（独立绑定块）。
    bindSyncUi();
    bindVpnSync();

    $('startup-profile').addEventListener('change', function () {
      saveGeneralSettings({ startupProfileName: $('startup-profile').value });
    });
    // P3-X01：界面语言切换立即生效；保存失败时回滚到上一个生效值。
    if ($('ui-language')) $('ui-language').addEventListener('change', async function () {
      var value = $('ui-language').value || '';
      var previous = state.uiLanguage || '';
      applyUiLanguage(value);
      var saved = await saveGeneralSettings({ uiLanguage: value });
      if (!saved) {
        applyUiLanguage(previous);
        if ($('ui-language')) $('ui-language').value = previous;
      }
    });
    $('refresh-on-change').addEventListener('change', function () {
      saveGeneralSettings({ refreshOnProfileChange: $('refresh-on-change').checked });
    });
    $('badge-text').addEventListener('change', function () {
      saveGeneralSettings({ showResultProfileOnActionBadgeText: $('badge-text').checked });
    });
    // B2：三个原版布尔设置（-enableQuickSwitch / -showInspectMenu / -addConditionsToBottom）绑定到 get/setGeneralSettings。
    if ($('enable-quick-switch')) $('enable-quick-switch').addEventListener('change', function () {
      saveGeneralSettings({ enableQuickSwitch: this.checked });
    });
    if ($('show-inspect-menu')) $('show-inspect-menu').addEventListener('change', function () {
      saveGeneralSettings({ showInspectMenu: this.checked });
    });
    if ($('add-conditions-bottom')) $('add-conditions-bottom').addEventListener('change', function () {
      saveGeneralSettings({ addConditionsToBottom: this.checked });
    });
    if ($('revert-proxy-changes')) $('revert-proxy-changes').addEventListener('change', function () {
      saveGeneralSettings({ revertProxyChanges: $('revert-proxy-changes').checked });
    });
    if ($('confirm-deletion')) $('confirm-deletion').addEventListener('change', function () {
      saveGeneralSettings({ confirmDeletion: $('confirm-deletion').checked });
    });
    if ($('show-external-profile')) $('show-external-profile').addEventListener('change', function () {
      saveGeneralSettings({ showExternalProfile: $('show-external-profile').checked });
    });
    if ($('quick-switch-profiles')) {
      $('quick-switch-profiles').addEventListener('change', updateQuickSwitchSelection);
      if ($('quick-switch-up')) $('quick-switch-up').addEventListener('click', function () { moveQuickSwitch(-1); });
      if ($('quick-switch-down')) $('quick-switch-down').addEventListener('click', function () { moveQuickSwitch(1); });
    }
    if ($('custom-css-save')) $('custom-css-save').addEventListener('click', saveCustomCss);
    if ($('custom-css-clear')) $('custom-css-clear').addEventListener('click', clearCustomCss);
    if ($('custom-css')) $('custom-css').addEventListener('change', saveCustomCss);
    if ($('open-shortcuts')) $('open-shortcuts').addEventListener('click', openShortcuts);
    if ($('theme-select')) $('theme-select').addEventListener('change', function () {
      var resolved = applyThemePreference($('theme-select').value);
      setStatus('appearance-msg', '主题已切换为' + ($('theme-select').value === 'system' ? '跟随系统（当前 ' + (resolved === 'dark' ? '深色' : '浅色') + '）' : ($('theme-select').value === 'dark' ? '深色' : '浅色')), 'ok');
    });
    if ($('debug-logging')) $('debug-logging').addEventListener('change', function () {
      applyDebugControls($('debug-logging').checked, $('verbosity-level') ? $('verbosity-level').value : 'INFO');
      setStatus('appearance-msg', $('debug-logging').checked ? '已开启调试日志（仅保存在本机）' : '已关闭调试日志', 'ok');
    });
    if ($('verbosity-level')) $('verbosity-level').addEventListener('change', function () {
      applyDebugControls($('debug-logging') ? $('debug-logging').checked : false, $('verbosity-level').value);
      setStatus('appearance-msg', '日志详细程度已设为 ' + $('verbosity-level').value, 'ok');
    });

    $('export-all').addEventListener('click', exportAll);
    $('copy-all').addEventListener('click', copyAll);
    $('import-all').addEventListener('click', importAll);
    if ($('download-backup')) $('download-backup').addEventListener('click', downloadBackup);
    if ($('import-file-btn')) $('import-file-btn').addEventListener('click', chooseImportFile);
    if ($('import-file')) $('import-file').addEventListener('change', readImportFile);
    if ($('export-profile')) $('export-profile').addEventListener('click', exportSelectedProfile);
    if ($('export-pac')) $('export-pac').addEventListener('click', exportPacForSelected);
    if ($('download-pac')) $('download-pac').addEventListener('click', downloadPacForSelected);
    if ($('restore-online')) $('restore-online').addEventListener('click', restoreBackupFromUrl);
    if ($('backup-restore-url')) $('backup-restore-url').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); restoreBackupFromUrl(); }
    });
    if ($('export-rulelist')) $('export-rulelist').addEventListener('click', exportRuleListForSelected);
    if ($('import-profile')) $('import-profile').addEventListener('click', importProfileFromPaste);

    init();
  });
})();
