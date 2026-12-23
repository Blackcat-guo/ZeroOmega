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
    savingProfile: false,
    pacMeta: {},
    pacUpdating: false,
    switchBusy: false,
    switchProfiles: [],
    generalSettings: {},
    favorites: [],
    favoritesBusy: false,
    renamingFavoriteId: null,
    renameDraft: null,
    geoSpoof: null,
    signals: null,
    pane: 'general'
  };

  // 选项页支持编辑的情景模式类型（与后台 IMPORTABLE_PROFILE_TYPES 对齐）。
  var PROFILE_TYPES = ['FixedProfile', 'PacProfile', 'SwitchProfile', 'VirtualProfile'];
  var PROTOCOLS = ['http', 'https', 'ftp'];
  var PROTOCOL_LABELS = { http: 'HTTP', https: 'HTTPS', ftp: 'FTP' };

  function $(id) { return doc.getElementById(id); }

  function toError(payload) {
    var message = (payload && (payload.message || payload.reason)) || '操作失败';
    var error = new Error(message);
    if (payload && payload.name) error.name = payload.name;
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
    var select = $('profile-target');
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
    try {
      var all = await send('getAll');
      Object.keys(all || {}).forEach(function (key) {
        var raw = all[key];
        if (!raw || raw.profileType !== 'PacProfile') return;
        var name = key.charAt(0) === '+' ? key.slice(1) : raw.name;
        if (!name) return;
        meta[name] = {
          pacUrl: typeof raw.pacUrl === 'string' ? raw.pacUrl : '',
          pacScript: typeof raw.pacScript === 'string' ? raw.pacScript : ''
        };
      });
    } catch (error) { /* 读取不到元数据时列表退回通用文案 */ }
    state.pacMeta = meta;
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
    $('profile-fixed-fields').hidden = !isFixed;
    $('profile-pac-fields').hidden = !isPac;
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
    setProtocolRows(null);
    $('profile-auth-user').value = '';
    $('profile-auth-pass').value = '';
    setSelectedColor('');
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
    } else if (type === 'SwitchProfile' || type === 'VirtualProfile') {
      state.pendingTarget = profile.defaultProfileName || 'direct';
    }
    setSelectedColor(profile.color || '');
    $('profile-form-title').textContent = '编辑情景模式';
    $('profile-save').textContent = '保存修改';
    $('profile-cancel').hidden = false;
    syncProfileTypeFields();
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
    var target = '';

    if (!name) { setStatus('profile-msg', '请填写代理名称', 'err'); $('profile-name').focus(); return; }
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
      if (authUser) {
        extra.auth = { fallbackProxy: { username: authUser, password: authPass } };
      } else if (editing && existing && existing.auth && existing.auth.fallbackProxy) {
        // 只清除主端点凭据；按协议分设分支的凭据保持原样。
        extra.auth = { fallbackProxy: null };
      } else {
        extra.auth = {};
      }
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
        if (extra.auth && extra.auth.fallbackProxy) {
          payload.auth = { fallbackProxy: extra.auth.fallbackProxy };
        }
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
      setStatus('profile-msg', error.message || '删除失败', 'err');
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
      var select = $('startup-profile');
      select.textContent = '';
      var none = doc.createElement('option');
      none.value = '';
      none.textContent = '不设置（保持当前）';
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
      if ($('revert-proxy-changes')) $('revert-proxy-changes').checked = gs.revertProxyChanges !== false;
      if ($('confirm-deletion')) $('confirm-deletion').checked = gs.confirmDeletion !== false;
      if ($('show-external-profile')) $('show-external-profile').checked = gs.showExternalProfile !== false;
      if ($('custom-css')) $('custom-css').value = gs.customCss || '';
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
      return [(loc.patterns || []).join(','), loc.lat, loc.lng, loc.tzOffset, loc.accuracy, loc.label || ''].join(' | ');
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
      out.push({
        id: 'loc-' + i,
        patterns: parts[0].split(',').map(function (s) { return s.trim(); }).filter(Boolean),
        lat: Number(parts[1]),
        lng: Number(parts[2]),
        tzOffset: Number(parts[3]),
        accuracy: parts[4] === undefined || parts[4] === '' ? 10 : Number(parts[4]),
        label: parts[5] || ''
      });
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

  function fillGeoSpoof(cfg) {
    cfg = cfg || {};
    $('geo-enabled').checked = cfg.enabled === true;
    $('geo-lat').value = cfg.lat != null ? cfg.lat : 0;
    $('geo-lng').value = cfg.lng != null ? cfg.lng : 0;
    $('geo-accuracy').value = cfg.accuracy != null ? cfg.accuracy : 10;
    $('geo-timezone').value = cfg.tzOffset != null ? cfg.tzOffset : 0;
    $('geo-scope-mode').value = cfg.scopeMode || 'all';
    $('geo-scope-list').value = (cfg.scopeList || []).join('\n');
    $('geo-site-locations').value = formatSiteLocations(cfg.siteLocations || []);
    if (Array.isArray(cfg.favorites)) state.favorites = cfg.favorites;
    syncFavoriteStar();
  }

  async function loadGeoSpoof() {
    try {
      state.geoSpoof = await send('getGeoSpoofConfig');
      fillGeoSpoof(state.geoSpoof);
      await loadFavorites();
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
    var payload = {
      enabled: $('geo-enabled').checked,
      lat: coords.lat,
      lng: coords.lng,
      accuracy: Number($('geo-accuracy').value),
      tzOffset: Number($('geo-timezone').value),
      scopeMode: $('geo-scope-mode').value,
      scopeList: $('geo-scope-list').value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean)
    };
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
      setStatus('geo-msg', state.geoSpoof.enabled ? '已保存并启用' : '已保存（未启用）', 'ok');
    } catch (error) {
      setStatus('geo-msg', error.message || '保存失败', 'err');
    }
  }

  async function clearGeoSpoof() {
    try {
      state.geoSpoof = await send('setGeoSpoofConfig', { enabled: false, lat: 0, lng: 0, accuracy: 10, tzOffset: 0 });
      fillGeoSpoof(state.geoSpoof);
      renderFavorites();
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

  // ---- 信号伪装 ----
  function fillSignals(cfg) {
    cfg = cfg || {};
    $('locale-enabled').checked = cfg.localeEnabled === true;
    $('locale-value').value = cfg.locale || '';
    $('worker-enabled').checked = cfg.workerEnabled !== false;
    $('webrtc-enabled').checked = cfg.webrtcEnabled === true;
    $('antifp-enabled').checked = cfg.antiFingerprint !== false;
  }

  async function loadSignals() {
    try {
      state.signals = await send('getSignalSpoofConfig');
      fillSignals(state.signals);
      await loadDebuggerOptions();
    } catch (error) {
      setStatus('signals-msg', error.message || '读取信号设置失败', 'err');
    }
  }

  async function saveSignals() {
    var payload = {
      localeEnabled: $('locale-enabled').checked,
      locale: String($('locale-value').value || '').trim(),
      workerEnabled: $('worker-enabled').checked,
      webrtcEnabled: $('webrtc-enabled').checked,
      antiFingerprint: $('antifp-enabled').checked
    };
    try {
      state.signals = await send('setSignalSpoofConfig', payload);
      fillSignals(state.signals);
      // Accept-Language 只能由网络层改写；在保存时下发一次，而不是每个页面都发。
      await send('setAcceptLanguage', {
        enabled: state.signals.localeEnabled && !!state.signals.locale,
        locale: state.signals.locale
      }).catch(function () {});
      setStatus('signals-msg', '已保存，刷新网页后生效', 'ok');
    } catch (error) {
      setStatus('signals-msg', error.message || '保存失败', 'err');
    }
  }

  // ---- P2-GEO-01：引擎级时区（Chrome debugger / CDP） ----
  // 帮助条文案键名沿用计划中的 i18n key；本页 UI 为中文直写，其他语言回退由浏览器处理。
  var DEBUGGER_BANNER_TEXT = {
    debuggerBannerHelp_text: '引擎级时区需要 Chrome 的调试器权限。开启后，浏览器顶部会持续显示「已开始调试此浏览器」提示条；这是浏览器行为，关闭此开关后提示即消失。该功能仅覆盖时区，地理位置、语言与 WebRTC 仍由注入层伪装。',
    debuggerBannerHelp_link: '了解详情',
    debuggerBannerHelp_closeAria: '关闭引擎级时区帮助提示'
  };
  window.OmegaGeoSpoofDebuggerText = DEBUGGER_BANNER_TEXT;

  function permissionCall(method, permissions) {
    return new Promise(function (resolve) {
      var api = (typeof chrome !== 'undefined' && chrome.permissions) ? chrome.permissions : null;
      if (!api || typeof api[method] !== 'function') { resolve(null); return; }
      var settled = false;
      function done(value) {
        if (settled) return;
        settled = true;
        resolve(value === true);
      }
      try {
        var ret = api[method]({ permissions: permissions }, function (granted) { done(granted === true); });
        if (ret && typeof ret.then === 'function') {
          ret.then(done, function () { done(false); });
        }
      } catch (e) { done(false); }
    });
  }

  async function updateGeoDebuggerConfig(patch) {
    // setGeoSpoofConfig 的 enabled 等字段是无条件写入的，因此必须提交完整当前配置合并补丁。
    var cfg = await send('getGeoSpoofConfig');
    var merged = {};
    Object.keys(cfg || {}).forEach(function (key) { merged[key] = cfg[key]; });
    Object.keys(patch || {}).forEach(function (key) { merged[key] = patch[key]; });
    return await send('setGeoSpoofConfig', merged);
  }

  function fillDebuggerOptions(cfg) {
    cfg = cfg || {};
    var checkbox = $('geo-debugger-enabled');
    if (!checkbox) return;
    checkbox.checked = cfg.debuggerModeEnabled === true;
    var help = $('geo-debugger-help');
    if (help) help.hidden = cfg.debuggerBannerHelpDismissed === true;
    if ($('geo-debugger-help-text')) $('geo-debugger-help-text').textContent = DEBUGGER_BANNER_TEXT.debuggerBannerHelp_text;
    if ($('geo-debugger-help-link')) $('geo-debugger-help-link').textContent = DEBUGGER_BANNER_TEXT.debuggerBannerHelp_link;
    if ($('geo-debugger-help-dismiss')) $('geo-debugger-help-dismiss').setAttribute('aria-label', DEBUGGER_BANNER_TEXT.debuggerBannerHelp_closeAria);
    var msg = $('geo-debugger-msg');
    if (!msg) return;
    msg.className = 'msg status-row';
    if (cfg.debuggerModeEnabled !== true) {
      msg.textContent = '引擎级时区未启用（HTTP 时间头与 DNS 层不在范围）';
    } else if (cfg.enabled !== true) {
      msg.textContent = '引擎级时区已开启，但位置伪装总开关未打开；开启位置伪装后生效。';
    } else {
      msg.textContent = '引擎级时区已启用；浏览器顶部会显示「已开始调试此浏览器」，关闭此开关后提示消失。';
    }
  }

  async function loadDebuggerOptions() {
    try {
      var cfg = await send('getGeoSpoofConfig');
      fillDebuggerOptions(cfg);
    } catch (error) {
      setStatus('geo-debugger-msg', error.message || '读取引擎级时区设置失败', 'err');
    }
  }

  async function saveDebuggerMode(enabled) {
    var permissionNote = '';
    if (enabled) {
      // webNavigation 是可选权限：仅在用户开启引擎级时区时按需申请；拒绝不影响根时区，自动回退 tabs.onUpdated。
      var granted = await permissionCall('contains', ['webNavigation']);
      if (granted === false) granted = await permissionCall('request', ['webNavigation']);
      if (granted === false) permissionNote = '（webNavigation 未授权，已回退到 tabs.onUpdated）';
    }
    try {
      var saved = await updateGeoDebuggerConfig({ debuggerModeEnabled: enabled === true });
      state.geoSpoof = saved;
      fillDebuggerOptions(saved);
      if (!enabled) {
        // 关闭时归还可选权限；失败不影响关闭结果。
        permissionCall('remove', ['webNavigation']);
      }
      setStatus('geo-debugger-msg',
        (enabled ? '已开启引擎级时区，刷新网页或重新打开标签后生效' : '已关闭引擎级时区，恢复注入层时区伪装') + permissionNote,
        'ok');
    } catch (error) {
      try { fillDebuggerOptions(await send('getGeoSpoofConfig')); } catch (e) { /* ignore */ }
      setStatus('geo-debugger-msg', (error.message || '保存失败') + '（引擎级时区未更改）', 'err');
    }
  }

  async function dismissDebuggerHelp() {
    try {
      var saved = await updateGeoDebuggerConfig({ debuggerBannerHelpDismissed: true });
      state.geoSpoof = saved;
      fillDebuggerOptions(saved);
      if ($('geo-debugger-help')) $('geo-debugger-help').hidden = true;
      setStatus('geo-debugger-msg', saved.debuggerModeEnabled === true ? '已关闭帮助提示；引擎级时区保持开启' : '已关闭帮助提示', 'ok');
    } catch (error) {
      setStatus('geo-debugger-msg', '保存帮助提示状态失败：' + (error.message || ''), 'err');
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
      return;
    }
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      setStatus(statusId, '格式错误：JSON 解析失败：' + error.message, 'err');
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      setStatus(statusId, '格式错误：备份内容必须是一个 JSON 对象。', 'err');
      return;
    }
    var report;
    try {
      report = await send('importAll', parsed);
    } catch (error) {
      setStatus(statusId, '格式错误：' + (error.message || '导入失败'), 'err');
      return;
    }
    if (!report || report.ok === false) {
      var reason = report && report.skipped && report.skipped[0] && report.skipped[0].reason;
      setStatus(statusId, '格式错误：' + (reason || '备份内容无法导入'), 'err');
      return;
    }
    var summary = formatImportReport(report);
    setStatus(statusId, summary.message, summary.tone);
    await refreshAfterImport();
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
        fillDebuggerOptions(state.geoSpoof);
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

  async function init() {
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
      await loadGeoSpoof();
      await loadSignals();
      await loadSwitchProfiles();
      await loadGeneralSettings();
      await loadAbout();
    } catch (error) {
      setStatus('global-msg', error.message || '读取配置失败，请重新打开本页。', 'err');
    }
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
    $('attach-current').addEventListener('click', attachToCurrentProfile);
    $('switch-profile').addEventListener('change', function () {
      resetSwitchForm();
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
    $('signals-save').addEventListener('click', saveSignals);
    if ($('geo-debugger-enabled')) {
      $('geo-debugger-enabled').addEventListener('change', function () { saveDebuggerMode(this.checked); });
    }
    if ($('geo-debugger-help-dismiss')) {
      $('geo-debugger-help-dismiss').addEventListener('click', dismissDebuggerHelp);
    }

    $('startup-profile').addEventListener('change', function () {
      saveGeneralSettings({ startupProfileName: $('startup-profile').value });
    });
    $('refresh-on-change').addEventListener('change', function () {
      saveGeneralSettings({ refreshOnProfileChange: $('refresh-on-change').checked });
    });
    $('badge-text').addEventListener('change', function () {
      saveGeneralSettings({ showResultProfileOnActionBadgeText: $('badge-text').checked });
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
    if ($('export-rulelist')) $('export-rulelist').addEventListener('click', exportRuleListForSelected);
    if ($('import-profile')) $('import-profile').addEventListener('click', importProfileFromPaste);

    init();
  });
})();
