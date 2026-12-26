'use strict';

// 站点代理弹窗：读取当前标签页，调用后台 Options 的 siteProxyRules API。
// P1-ZO-08：proxyNotControllable 提示条；P1-ZO-09：加入自动切换、外部配置区块、导出日志/反馈/重载。
// P1-ZO-10：加载失败资源提示（计数/告警/帮助/按失败域名加入自动切换/跳转网络检测设置）；
// P1-ZO-11：本站点临时规则（展示 getPageInfo().tempRuleProfileName，可设置/切换/清除）。
(function () {
  var doc = document;
  var state = {
    host: '', path: '', pageUrl: '', rules: [], profiles: [], busy: false,
    notControllable: '', externalProfile: null, showExternalProfile: true,
    canAddCondition: false, conditionTargets: [], currentProfileName: '',
    tabId: null, pageInfo: null, tempDomain: '', tempRuleProfileName: '', tempBusy: false,
    errorCount: 0, summary: {}, requestPort: null,
    // P3-X01：界面语言设置（'' = 跟随浏览器）与解析后的生效 locale。
    uiLanguage: '', uiLocale: 'zh_CN',
    // C1：全局情景模式切换（内置 + 自定义）、快捷切换列表与刷新选项。
    isSystemProfile: false, quickSwitchProfiles: [], refreshOnProfileChange: false,
    profileBusy: false, conditionType: 'HostWildcardCondition', conditionLevel: 0,
    selectedDomains: {}, externalBusy: false
  };

  // zh_CN 文案（与 src/omega-locales/zh_CN/LC_MESSAGES/omega-web.po 的 popup_* 词条一致）。
  // 扩展页优先用 chrome.i18n.getMessage，缺失时回落到这里；jsdom 测试无 chrome.i18n 也能工作。
  var MESSAGES = {
    popup_proxyNotControllable_app: '其他应用正在控制代理设置。请禁用或者卸载发生冲突的应用。',
    popup_proxyNotControllable_policy: '代理设置被本地策略强制指定，无法修改。请联系系统管理员。',
    popup_proxyNotControllable_unknown: '无法设置代理设置。请检查系统和浏览器设置。',
    popup_proxyNotControllable_disabled: '在其他应用或扩展的要求下，OmegaGeo 已经禁用代理设置。',
    popup_proxyNotControllable_upgrade: '代理设置现在由新版本的 OmegaGeo 控制。',
    popup_proxyNotControllableDetails: '如果不解决以上问题，则无法使用 OmegaGeo 切换代理。',
    popup_proxyNotControllableDetails_upgrade: '两个不同版本的 OmegaGeo （如稳定版和测试版）不能共存。请禁用其中之一。',
    popup_proxyNotControllableManage: '管理扩展',
    popup_externalProfile: '(外部情景模式)',
    popup_externalProfileName: '配置名称',
    popup_addCondition: '加入自动切换',
    popup_addConditionTo: '添加条件到情景模式',
    popup_reload: '重启插件',
    popup_reportIssues: '反馈问题',
    popup_errorLog: '保存错误日志',
    popup_requestErrorCount: '$COUNT$ 个外部资源加载失败',
    popup_requestErrorHeading: '部分外部资源未成功加载',
    popup_requestErrorWarning: '检测到本页有外部资源（如图片、广告、统计脚本）未成功加载。常见原因是该资源服务器不可达、被网络或广告拦截阻断，或跨域访问被网站自身拒绝。',
    popup_requestErrorWarningHelp: '本站主页面已正常打开；这通常不代表站点代理或扩展失效，扩展也没有拦截这些请求。若页面功能正常，可以忽略本提示。',
    popup_requestErrorAddCondition: '若某个域名需要走代理才能加载，可将它加入自动切换：',
    popup_requestErrorCannotAddCondition: '在使用自动切换情景时，才可以将这些资源添加为切换条件。',
    popup_configureMonitorWebRequests: '设置网络检测选项',
    popup_tempRuleCurrentLabel: '当前临时规则：',
    popup_tempRuleNone: '未设置',
    popup_tempRuleSet: '设为临时规则',
    popup_tempRuleClear: '清除临时规则',
    popup_tempRuleApplied: '已设置临时规则：',
    popup_tempRuleCleared: '已清除临时规则'
  };

  function t(key, fallback) {
    try {
      // P3-X01/C4：i18n.js 随页面加载时总是优先取词（locale 由 uiLanguage 或浏览器语言解析）。
      // 扩展页内的 chrome.i18n.getMessage 只作为次级来源；两者都缺失时回落到本地 zh_CN 文案。
      var lib = (typeof window !== 'undefined' && (window.ZeroOmegaI18n || window.OmegaI18n)) || null;
      if (lib) {
        var translated = lib.t(key, state.uiLocale || 'zh_CN');
        if (translated && translated !== key) return translated;
      }
      if (typeof chrome !== 'undefined' && chrome.i18n &&
          typeof chrome.i18n.getMessage === 'function') {
        var message = chrome.i18n.getMessage(key);
        if (message) return message;
      }
    } catch (e) {}
    return fallback || MESSAGES[key] || key;
  }

  function browserLanguage() {
    try {
      var nav = window.navigator || {};
      return nav.language || (nav.languages && nav.languages[0]) || '';
    } catch (e) {
      return '';
    }
  }

  // 应用界面语言到静态 data-i18n 节点；未设置 uiLanguage 时按浏览器语言解析。
  function applyPopupLanguage() {
    var lib = (typeof window !== 'undefined' && (window.ZeroOmegaI18n || window.OmegaI18n)) || null;
    if (!lib) return;
    state.uiLocale = lib.resolveLanguage(state.uiLanguage, browserLanguage());
    lib.apply(doc, state.uiLocale);
  }

  // 读取常规设置里的 uiLanguage 与快捷切换列表；后台未提供或读取失败时保持默认（跟随浏览器）。
  async function loadUiLanguage() {
    var setting = '';
    var gs = null;
    try {
      gs = await send('getGeneralSettings');
      if (gs && typeof gs.uiLanguage === 'string') setting = gs.uiLanguage;
    } catch (e) { /* 旧后台或无设置时保持默认 */ }
    state.uiLanguage = setting;
    if (gs && Array.isArray(gs.quickSwitchProfiles)) {
      state.quickSwitchProfiles = gs.quickSwitchProfiles.slice();
    }
    state.refreshOnProfileChange = !!(gs && gs.refreshOnProfileChange === true);
    applyPopupLanguage();
  }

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

  function queryActiveTab() {
    return new Promise(function (resolve, reject) {
      try {
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          var lastError = chrome.runtime.lastError;
          if (lastError) return reject(new Error(lastError.message));
          if (!tabs || !tabs.length) return reject(new Error('没有找到活动标签页'));
          resolve(tabs[0]);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function showToast(text, tone) {
    var toast = $('toast');
    toast.textContent = text;
    toast.className = 'toast ' + (tone || '');
    toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(function () { toast.hidden = true; }, 2800);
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

  function ruleMatchesHost(rule, host) {
    if (!rule || !rule.site) return false;
    if (rule.site === host) return true;
    return rule.coverSubdomain === true && host.slice(-(rule.site.length + 1)) === '.' + rule.site;
  }

  function renderProfiles(preferred) {
    var select = $('profile');
    select.textContent = '';
    state.profiles.forEach(function (profile) {
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name;
      if (profile.profileType) option.title = profile.profileType;
      select.appendChild(option);
    });
    var names = state.profiles.map(function (profile) { return profile.name; });
    var target = preferred;
    if (!target || names.indexOf(target) < 0) {
      target = names.indexOf('direct') >= 0 ? 'direct' : names[0];
    }
    if (target) select.value = target;
    select.disabled = names.length === 0;
  }

  // ── C1（ZO 7.1）：全局情景模式切换列表 ─────────────────────────────────────
  // 数据来源：getSiteProxyProfiles 已回传内置（direct/system，builtin=true）与全部自定义 profile 的
  // name/profileType/color；隐藏 "_" 前缀（内部/临时）与不可作为全局结果的类型。
  var SWITCHABLE_PROFILE_TYPES = [
    'SystemProfile', 'DirectProfile', 'FixedProfile', 'SwitchProfile',
    'VirtualProfile', 'PacProfile', 'RuleListProfile'
  ];
  var PROFILE_TYPE_ORDER = {
    SystemProfile: 0, DirectProfile: 1, FixedProfile: 2, PacProfile: 3,
    VirtualProfile: 4, SwitchProfile: 5, RuleListProfile: 6
  };

  function switchableProfiles() {
    var seen = {};
    var out = [];
    (state.profiles || []).forEach(function (profile) {
      if (!profile || !profile.name) return;
      if (profile.name.charAt(0) === '_') return;
      if (seen[profile.name]) return;
      var type = profile.profileType || '';
      var builtinName = profile.name === 'direct' || profile.name === 'system';
      if (SWITCHABLE_PROFILE_TYPES.indexOf(type) < 0 && !(builtinName && profile.builtin !== false)) return;
      seen[profile.name] = true;
      out.push(profile);
    });
    out.sort(function (a, b) {
      var ta = PROFILE_TYPE_ORDER[a.profileType] != null ? PROFILE_TYPE_ORDER[a.profileType] : 99;
      var tb = PROFILE_TYPE_ORDER[b.profileType] != null ? PROFILE_TYPE_ORDER[b.profileType] : 99;
      if (ta !== tb) return ta - tb;
      return String(a.name) < String(b.name) ? -1 : (String(a.name) > String(b.name) ? 1 : 0);
    });
    return out;
  }

  function isActiveProfile(profile) {
    var isSystem = profile.profileType === 'SystemProfile' || profile.name === 'system';
    if (state.isSystemProfile) return isSystem;
    if (isSystem) return false;
    return !!state.currentProfileName && state.currentProfileName === profile.name;
  }

  // 生效但未直接应用：系统代理激活时，名义 currentProfileName 指向的结果 profile（上游 isEffective 语义）。
  function isEffectiveProfile(profile) {
    var isSystem = profile.profileType === 'SystemProfile' || profile.name === 'system';
    if (!state.isSystemProfile || isSystem) return false;
    return !!state.currentProfileName && state.currentProfileName === profile.name;
  }

  function renderSwitcher() {
    var section = $('profile-switcher');
    var list = $('profile-list');
    if (!section || !list) return;
    var profiles = switchableProfiles();
    list.textContent = '';
    profiles.forEach(function (profile) {
      var button = doc.createElement('button');
      button.type = 'button';
      button.className = 'profile-item';
      button.setAttribute('data-profile', profile.name);
      button.setAttribute('data-profile-type', profile.profileType || '');
      if (profile.profileType) button.title = profile.profileType;
      var dot = doc.createElement('span');
      dot.className = 'dot';
      dot.setAttribute('aria-hidden', 'true');
      if (profile.color) dot.style.background = profile.color;
      button.appendChild(dot);
      var label = doc.createElement('span');
      label.className = 'profile-name';
      label.textContent = profile.name;
      button.appendChild(label);
      var active = isActiveProfile(profile);
      var effective = isEffectiveProfile(profile);
      if (active) button.classList.add('active');
      if (effective) button.classList.add('effective');
      if (active) button.setAttribute('aria-current', 'true');
      button.disabled = state.profileBusy === true;
      list.appendChild(button);
    });
    section.hidden = profiles.length === 0;
    var empty = $('profile-empty');
    if (empty) empty.hidden = profiles.length > 0;
  }

  function adoptFreshState(result) {
    if (!result || typeof result !== 'object') return;
    state.notControllable = result.proxyNotControllable || '';
    state.externalProfile = result.externalProfile || null;
    state.showExternalProfile = result.showExternalProfile !== false;
    state.canAddCondition = result.currentProfileCanAddRule === true;
    state.currentProfileName = result.currentProfileName || '';
    state.isSystemProfile = result.isSystemProfile === true;
    state.conditionTargets = Array.isArray(result.validResultProfiles)
      ? result.validResultProfiles.slice() : [];
    renderNotControllable();
    renderExternalProfile();
    renderSwitcher();
    renderConditionTargets();
    renderAutoSwitch();
    renderTempRule();
    renderRequestError();
  }

  function stateQuery() {
    return {
      proxyNotControllable: null,
      externalProfile: null,
      showExternalProfile: true,
      currentProfileCanAddRule: false,
      currentProfileName: '',
      isSystemProfile: false,
      validResultProfiles: []
    };
  }

  // 点击弹窗顶部情景模式 / 数字快捷键 → 全局切换；受 -refreshOnProfileChange 控制是否刷新当前页。
  async function applyProfileByName(name) {
    if (state.profileBusy || !name) return;
    var profile = null;
    (state.profiles || []).forEach(function (item) { if (item && item.name === name) profile = item; });
    var isSystem = name === 'system' || !!(profile && profile.profileType === 'SystemProfile');
    state.profileBusy = true;
    renderSwitcher();
    try {
      await send('applyProfile', name);
      // 先乐观更新，使 await 返回后立刻反映；随后用后端真实状态校正（真实 Options 会同步 state）。
      state.currentProfileName = name;
      state.isSystemProfile = isSystem;
      showToast(t('popup_profileApplied', '已切换到情景模式：') + name, 'ok');
      try {
        var fresh = await send('getState', stateQuery());
        if (fresh && (fresh.currentProfileName === name ||
            (isSystem && fresh.isSystemProfile === true))) {
          state.profileBusy = false;
          adoptFreshState(fresh);
          if (isSystem || fresh.currentProfileName === name) {
            // adoptFreshState 内部已重绘；这里只补刷新动作。
          }
        }
      } catch (e) { /* 后台未返回新状态时保留乐观更新 */ }
      if (state.refreshOnProfileChange && state.tabId != null && chrome.tabs &&
          typeof chrome.tabs.reload === 'function') {
        try { chrome.tabs.reload(state.tabId); } catch (e) {}
      }
    } catch (error) {
      showToast((error && error.message) || t('popup_profileApplyFailed', '切换情景模式失败'), 'err');
      try {
        var fallback = await send('getState', stateQuery());
        if (fallback) adoptFreshState(fallback);
      } catch (e) {}
    } finally {
      state.profileBusy = false;
      renderSwitcher();
    }
  }

  // ── C1（ZO 7.2/7.3/7.4）：键盘快捷键与帮助层 ───────────────────────────────

  function popupKeysLib() {
    return (typeof window !== 'undefined' && window.ZeroOmegaPopupKeys) || null;
  }

  function keyboardHelpDialog() { return $('keyboard-help'); }

  function isKeyboardHelpOpen() {
    var dialog = keyboardHelpDialog();
    return !!(dialog && (dialog.hasAttribute('open') || dialog.open === true));
  }

  function renderKeyboardHelp() {
    var lib = popupKeysLib();
    var list = $('keyboard-help-list');
    if (!lib || !list) return;
    list.textContent = '';
    lib.helpEntries().forEach(function (entry) {
      var dt = doc.createElement('dt');
      if (entry.action === 'quick') {
        var range = doc.createElement('kbd');
        range.textContent = '1 – 9';
        range.setAttribute('data-key', '1-9');
        dt.appendChild(range);
      } else {
        entry.keys.forEach(function (key) {
          var kbd = doc.createElement('kbd');
          kbd.textContent = key;
          kbd.setAttribute('data-key', key);
          dt.appendChild(kbd);
        });
      }
      var dd = doc.createElement('dd');
      dd.setAttribute('data-help', entry.help);
      dd.textContent = t(entry.help, entry.keys.join('/'));
      list.appendChild(dt);
      list.appendChild(dd);
    });
  }

  function openKeyboardHelp() {
    var dialog = keyboardHelpDialog();
    if (!dialog) return;
    renderKeyboardHelp();
    if (typeof dialog.showModal === 'function') {
      try { dialog.showModal(); } catch (e) { dialog.setAttribute('open', ''); }
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeKeyboardHelp() {
    var dialog = keyboardHelpDialog();
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open === true) {
      try { dialog.close(); } catch (e) { dialog.removeAttribute('open'); }
      if (dialog.hasAttribute('open')) dialog.removeAttribute('open');
    } else {
      dialog.removeAttribute('open');
    }
  }

  function toggleKeyboardHelp() {
    if (isKeyboardHelpOpen()) {
      closeKeyboardHelp();
    } else {
      $('external-save-hint'); // no-op 占位：保持函数副作用仅限帮助层
      openKeyboardHelp();
    }
  }

  function moveProfileFocus(step) {
    var buttons = doc.querySelectorAll ? doc.querySelectorAll('#profile-list button[data-profile]') : [];
    if (!buttons || !buttons.length) return;
    var current = -1;
    for (var i = 0; i < buttons.length; i++) {
      if (buttons[i] === doc.activeElement) { current = i; break; }
    }
    var next = current < 0
      ? (step >= 0 ? 0 : buttons.length - 1)
      : (current + step + buttons.length) % buttons.length;
    try { buttons[next].focus(); } catch (e) {}
  }

  function focusTempRule() {
    var section = $('temp-rule');
    if (!section || section.hidden) return;
    var target = $('temp-rule-target');
    if (!target) return;
    if (typeof target.scrollIntoView === 'function') {
      try { target.scrollIntoView({ block: 'nearest' }); } catch (e) {}
    }
    try { target.focus(); } catch (e) {}
  }

  function focusRequestInfo() {
    var section = $('request-error');
    if (!section || section.hidden) {
      showToast(t('popup_noRequestErrors', '当前页面没有加载失败的资源。'), '');
      return;
    }
    var button = $('configure-monitor');
    if (!button) return;
    if (typeof button.scrollIntoView === 'function') {
      try { button.scrollIntoView({ block: 'nearest' }); } catch (e) {}
    }
    try { button.focus(); } catch (e) {}
  }

  // 帮助层打开时只响应 ?（关闭），其余快捷键不穿透到页面操作。
  function handleShortcut(entry, event) {
    if (!entry) return;
    if (isKeyboardHelpOpen()) {
      if (entry.action === 'help') {
        if (event && event.preventDefault) event.preventDefault();
        closeKeyboardHelp();
      }
      return;
    }
    var action = entry.action;
    if (action === 'help') {
      if (event && event.preventDefault) event.preventDefault();
      openKeyboardHelp();
    } else if (action === 'direct') {
      applyProfileByName('direct');
    } else if (action === 'system') {
      applyProfileByName('system');
    } else if (action === 'quick') {
      var name = state.quickSwitchProfiles[entry.index - 1];
      if (name) {
        applyProfileByName(name);
      } else {
        showToast(t('popup_quickSwitchMissing', '快捷切换列表未配置第 {index} 项')
          .replace(/\{index\}/g, String(entry.index)), '');
      }
    } else if (action === 'external') {
      var external = $('external-profile');
      if (external && !external.hidden) saveExternalProfile();
    } else if (action === 'addRule') {
      var add = $('add');
      if ($('workspace') && !$('workspace').hidden && add && !add.disabled) addRule();
    } else if (action === 'tempRule') {
      focusTempRule();
    } else if (action === 'requestInfo') {
      focusRequestInfo();
    } else if (action === 'options') {
      var options = $('open-options');
      if (options) options.click();
    } else if (action === 'move') {
      moveProfileFocus(entry.step >= 0 ? 1 : -1);
    }
  }

  function initKeyboard() {
    var lib = popupKeysLib();
    var helpButton = $('open-keyboard-help');
    if (!lib) {
      // jsdom 旧测试只加载 popup.js；真实页面总会加载 popup_keys.js。缺失时隐藏入口而不报错。
      if (helpButton) helpButton.hidden = true;
      return;
    }
    renderKeyboardHelp();
    if (typeof lib.install === 'function') lib.install(doc, handleShortcut);
  }

  function makeChip(text) {
    var chip = doc.createElement('span');
    chip.className = 'chip';
    chip.textContent = text;
    return chip;
  }

  function renderRule(rule) {
    var item = doc.createElement('li');
    item.className = 'rule';

    var head = doc.createElement('div');
    head.className = 'rule-head';
    var site = doc.createElement('strong');
    site.textContent = rule.site;
    head.appendChild(site);
    if (rule.coverSubdomain) head.appendChild(makeChip('含子域名'));
    if (rule.paths && rule.paths.length) head.appendChild(makeChip('子路径'));

    var remove = doc.createElement('button');
    remove.type = 'button';
    remove.className = 'danger small';
    remove.textContent = '删除';
    remove.setAttribute('data-id', rule.id);
    head.appendChild(remove);
    item.appendChild(head);

    var meta = doc.createElement('div');
    meta.className = 'rule-meta';
    meta.textContent = '代理：' + rule.profileName +
      (rule.paths && rule.paths.length ? ' · ' + rule.paths.join('、') : ' · 全部路径');
    item.appendChild(meta);
    return item;
  }

  function renderRules() {
    var list = $('rules');
    var matching = state.rules.filter(function (rule) { return ruleMatchesHost(rule, state.host); });
    matching.sort(function (a, b) {
      if (a.site === b.site) return 0;
      return a.site === state.host ? -1 : 1;
    });
    list.textContent = '';
    matching.forEach(function (rule) { list.appendChild(renderRule(rule)); });
    $('count').textContent = matching.length ? matching.length + ' 条' : '';
    $('empty').hidden = matching.length > 0;
  }

  function preferredProfile() {
    var rule = state.rules.filter(function (item) { return ruleMatchesHost(item, state.host); })[0];
    return rule ? rule.profileName : '';
  }

  async function reloadRules() {
    state.rules = (await send('getSiteProxyRules')) || [];
    renderRules();
  }

  // ── P1-ZO-08: proxyNotControllable 提示条 ─────────────────────────────────

  var NOT_CONTROLLABLE_KINDS = ['app', 'policy', 'disabled', 'upgrade', 'unknown'];

  function renderNotControllable() {
    var banner = $('not-controllable');
    if (!state.notControllable) {
      banner.hidden = true;
      return;
    }
    var kind = NOT_CONTROLLABLE_KINDS.indexOf(state.notControllable) >= 0
      ? state.notControllable : 'unknown';
    banner.setAttribute('data-kind', kind);
    banner.hidden = false;
    $('not-controllable-text').textContent = t('popup_proxyNotControllable_' + kind);
    $('not-controllable-detail').textContent = t('popup_proxyNotControllableDetails');
    var upgrade = $('not-controllable-upgrade');
    if (kind === 'upgrade') {
      upgrade.textContent = t('popup_proxyNotControllableDetails_upgrade');
      upgrade.hidden = false;
    } else {
      upgrade.textContent = '';
      upgrade.hidden = true;
    }
    $('not-controllable-details').hidden = false;
    var manage = $('manage-extensions');
    if (manage) manage.textContent = t('popup_proxyNotControllableManage');
  }

  function openExtensionsPage() {
    try {
      if (typeof chrome !== 'undefined' && chrome.tabs &&
          typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url: 'chrome://extensions/' });
      }
    } catch (e) {}
  }

  // ── P1-ZO-09: 外部配置区块 ────────────────────────────────────────────────

  function renderExternalProfile() {
    var section = $('external-profile');
    var profile = state.externalProfile;
    if (!profile || state.showExternalProfile === false) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    $('external-profile-label').textContent = t('popup_externalProfile');
    var name = $('external-profile-name');
    var suggested = profile.name || '';
    name.value = suggested;
    // 兼容旧断言：历史上该节点是 <strong>，测试读取 textContent；input 的 textContent 不随 value 变化，故同步镜像。
    name.textContent = suggested;
    name.title = t('popup_externalProfileName');
    var save = $('save-external-profile');
    save.disabled = state.externalBusy;
    save.textContent = t('popup_externalSave', '保存为情景模式');
    $('external-save-hint').hidden = true;
  }

  function externalNameError(rawName) {
    var name = String(rawName == null ? '' : rawName).trim();
    if (!name) return 'popup_externalNameEmpty';
    if (name.charAt(0) === '_') return 'popup_externalNameReserved';
    if (name === 'direct' || name === 'system') return 'popup_externalNameTaken';
    var names = state.profiles.map(function (item) { return item && item.name; });
    if (names.indexOf(name) >= 0) return 'popup_externalNameTaken';
    return '';
  }

  // C1（ZO 5.3）：把外部程序/扩展提供的代理配置命名保存为自定义情景模式，并立即应用。
  // 上游 saveExternal：addProfile(profile) → applyProfile(name)；后端 addProfile 校验名称唯一与 profileType。
  async function saveExternalProfile() {
    if (state.externalBusy) return;
    var profile = state.externalProfile;
    if (!profile) return;
    var input = $('external-profile-name');
    var hint = $('external-save-hint');
    var name = String(input.value == null ? '' : input.value).trim();
    var reason = externalNameError(name);
    if (reason) {
      hint.textContent = t(reason);
      hint.hidden = false;
      return;
    }
    hint.hidden = true;
    var payload = {};
    Object.keys(profile).forEach(function (key) { payload[key] = profile[key]; });
    payload.name = name;
    state.externalBusy = true;
    renderExternalProfile();
    input.value = name;
    try {
      await send('addProfile', payload);
      await send('applyProfile', name);
      state.currentProfileName = name;
      state.isSystemProfile = payload.profileType === 'SystemProfile';
      showToast(t('popup_externalSaved') + name, 'ok');
    } catch (error) {
      hint.textContent = (error && error.message) || t('popup_externalSaveFailed');
      hint.hidden = false;
    } finally {
      state.externalBusy = false;
      var save = $('save-external-profile');
      if (save) save.disabled = false;
    }
  }

  // ── P1-ZO-09: 加入自动切换 ────────────────────────────────────────────────

  function canAddNow() {
    return !!(state.canAddCondition && state.host && state.conditionTargets.length > 0);
  }

  function syncButtons() {
    $('add').disabled = state.busy;
    $('add-condition').disabled = state.busy || !canAddNow();
    var domainButtons = doc.querySelectorAll ? doc.querySelectorAll('#request-error-domains button[data-add-domain]') : [];
    Array.prototype.forEach.call(domainButtons, function (button) {
      button.disabled = state.busy || !canAddFailedDomain();
    });
    syncBatchAddButton();
  }

  function renderConditionTargets() {
    var select = $('add-condition-target');
    select.textContent = '';
    state.conditionTargets.forEach(function (name) {
      var option = doc.createElement('option');
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    });
    if (state.conditionTargets.length > 0) {
      select.value = state.conditionTargets[0];
    }
    select.disabled = state.conditionTargets.length === 0;
  }

  // C1（ZO 7.6）：条件类型 + 当前域名，按子域层级轮换生成条件 pattern。
  // HostWildcard：*.host（含自身与子域）→ **.host（仅子域）→ host（仅自身）→ 循环。
  // UrlWildcard 用同样的前缀嵌入 *://…/*；HostRegex 用等价的正则写法；Keyword 固定为域名本身。
  var CONDITION_TYPES = ['HostWildcardCondition', 'UrlWildcardCondition', 'KeywordCondition', 'HostRegexCondition'];
  var SUBDOMAIN_LEVELS = 3;

  function escapeHostRegex(host) {
    return String(host).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeConditionLevel(level) {
    var n = Number(level) || 0;
    return ((n % SUBDOMAIN_LEVELS) + SUBDOMAIN_LEVELS) % SUBDOMAIN_LEVELS;
  }

  function hostPatternForLevel(host, level) {
    var lv = normalizeConditionLevel(level);
    if (lv === 0) return '*.' + host;
    if (lv === 1) return '**.' + host;
    return String(host);
  }

  function suggestConditionPattern(host, type, level) {
    var lv = normalizeConditionLevel(level);
    if (type === 'UrlWildcardCondition') return '*://' + hostPatternForLevel(host, lv) + '/*';
    if (type === 'HostRegexCondition') {
      var escaped = escapeHostRegex(host);
      if (lv === 0) return '(^|\\.)' + escaped + '$';
      if (lv === 1) return '\\.' + escaped + '$';
      return '^' + escaped + '$';
    }
    if (type === 'KeywordCondition') return String(host);
    return hostPatternForLevel(host, lv);
  }

  function renderConditionHelp() {
    var panel = $('condition-help-panel');
    var button = $('condition-help');
    if (!panel || !button) return;
    var open = !panel.hidden;
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) {
      panel.textContent = '';
      return;
    }
    panel.textContent = t('condition_help_' + state.conditionType, '');
  }

  function renderAutoSwitch() {
    var section = $('auto-switch');
    if (!state.host) {
      section.hidden = true;
      syncButtons();
      return;
    }
    section.hidden = false;
    var typeSelect = $('condition-type');
    if (typeSelect && CONDITION_TYPES.indexOf(state.conditionType) < 0) state.conditionType = CONDITION_TYPES[0];
    if (typeSelect) typeSelect.value = state.conditionType;
    state.conditionLevel = normalizeConditionLevel(state.conditionLevel);
    var pattern = suggestConditionPattern(state.host, state.conditionType, state.conditionLevel);
    $('condition-pattern').textContent = pattern;
    $('condition-pattern').setAttribute('data-condition-type', state.conditionType);
    var levelButton = $('subdomain-level');
    if (levelButton) {
      levelButton.textContent = hostPatternForLevel(state.host, state.conditionLevel);
      levelButton.setAttribute('data-level', String(state.conditionLevel));
    }
    var helpPanel = $('condition-help-panel');
    // 词条按当前条件类型取；面板打开时切换类型会同步刷新。
    renderConditionHelp();
    var hint = $('add-condition-hint');
    var message = '';
    if (!state.canAddCondition) {
      message = t('popup_requestErrorCannotAddCondition');
    } else if (state.conditionTargets.length === 0) {
      message = t('popup_noConditionTargets', '当前没有可用的目标情景模式。');
    }
    hint.textContent = message;
    hint.hidden = !message;
    syncButtons();
  }

  function toggleConditionHelp(force) {
    var panel = $('condition-help-panel');
    if (!panel) return;
    var open = typeof force === 'boolean' ? force : panel.hidden;
    panel.hidden = !open;
    renderConditionHelp();
  }

  async function addConditionRule() {
    if (state.busy || !canAddNow()) return;
    var target = $('add-condition-target').value;
    if (!target) return;
    var pattern = suggestConditionPattern(state.host, state.conditionType, state.conditionLevel);
    var condition = { conditionType: state.conditionType, pattern: pattern };
    state.busy = true;
    syncButtons();
    try {
      await send('addCondition', condition, target);
      showToast(t('popup_addConditionApplied', '已加入自动切换：') + condition.pattern + ' → ' + target, 'ok');
    } catch (error) {
      showToast(error.message || t('popup_addConditionFailed', '加入自动切换失败'), 'err');
    } finally {
      state.busy = false;
      syncButtons();
    }
  }

  // ── P1-ZO-10: 加载失败资源提示 ────────────────────────────────────────────

  function canAddFailedDomain() {
    return !!(state.canAddCondition && state.currentProfileName);
  }

  function failedDomains() {
    var items = [];
    var summary = state.summary && typeof state.summary === 'object' ? state.summary : {};
    Object.keys(summary).forEach(function (key) {
      var item = summary[key];
      if (!item) return;
      var count = Number(item.errorCount) || 0;
      if (count <= 0) return;
      items.push({ baseDomain: item.baseDomain || key, errorCount: count });
    });
    items.sort(function (a, b) {
      if (b.errorCount !== a.errorCount) return b.errorCount - a.errorCount;
      return String(a.baseDomain).localeCompare(String(b.baseDomain));
    });
    return items;
  }

  function selectedFailedDomains() {
    return failedDomains().filter(function (item) {
      return state.selectedDomains[item.baseDomain] === true;
    });
  }

  function syncBatchAddButton() {
    var button = $('request-error-add-selected');
    if (!button) return;
    var checked = selectedFailedDomains();
    var targetSelect = $('request-error-target');
    var hasTarget = !!(targetSelect && targetSelect.value);
    button.disabled = state.busy || !state.canAddCondition || !hasTarget || checked.length === 0;
    button.textContent = t('popup_requestErrorAddSelected', '将所选域名加入自动切换');
    var count = $('request-error-selected-count');
    if (count) {
      count.textContent = checked.length
        ? t('popup_requestErrorSelectedCount', '已选 {count} 个域名').replace(/\{count\}/g, String(checked.length))
        : '';
    }
  }

  function renderRequestErrorTargets() {
    var select = $('request-error-target');
    if (!select) return;
    var previous = select.value;
    select.textContent = '';
    var targets = state.conditionTargets.slice();
    targets.forEach(function (name) {
      var option = doc.createElement('option');
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    });
    if (targets.indexOf(previous) >= 0) {
      select.value = previous;
    } else if (targets.indexOf(state.currentProfileName) >= 0) {
      select.value = state.currentProfileName;
    } else if (targets.length > 0) {
      select.value = targets[0];
    }
    select.disabled = state.busy || targets.length === 0;
  }

  function renderRequestError() {
    var section = $('request-error');
    var count = Number(state.errorCount) || 0;
    if (!state.host || count <= 0) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    section.setAttribute('data-error-count', String(count));
    $('request-error-heading').textContent = t('popup_requestErrorHeading');
    $('request-error-count').textContent =
      t('popup_requestErrorCount', '$COUNT$ 个外部资源加载失败').replace(/\$COUNT\$/g, String(count));
    $('request-error-warning').textContent = t('popup_requestErrorWarning');
    $('request-error-help').textContent = t('popup_requestErrorWarningHelp');
    $('request-error-add').textContent = t('popup_requestErrorAddCondition');
    $('configure-monitor').textContent = t('popup_configureMonitorWebRequests');

    var can = canAddFailedDomain();
    var cannot = $('request-error-cannot');
    cannot.hidden = can;
    cannot.textContent = can ? '' : t('popup_requestErrorCannotAddCondition');

    var items = failedDomains();
    // 只保留仍然失败且已勾选的域名；列表刷新（端口推送）时不让勾选状态丢失。
    var present = {};
    items.forEach(function (item) { present[item.baseDomain] = true; });
    Object.keys(state.selectedDomains).forEach(function (domain) {
      if (!present[domain]) delete state.selectedDomains[domain];
    });

    var list = $('request-error-domains');
    list.textContent = '';
    list.hidden = items.length === 0;
    items.forEach(function (item) {
      var li = doc.createElement('li');
      li.className = 'domain-row';
      li.setAttribute('data-domain', item.baseDomain);
      var checkbox = doc.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'domain-check';
      checkbox.setAttribute('data-domain', item.baseDomain);
      checkbox.setAttribute('aria-label', item.baseDomain);
      checkbox.checked = state.selectedDomains[item.baseDomain] === true;
      // 批量加入需要当前情景模式可加规则且有可选目标；否则复选框禁用。
      checkbox.disabled = state.busy || !state.canAddCondition;
      li.appendChild(checkbox);
      var name = doc.createElement('code');
      name.textContent = item.baseDomain;
      li.appendChild(name);
      var badge = doc.createElement('span');
      badge.className = 'muted';
      badge.textContent = '失败 ' + item.errorCount + ' 次';
      li.appendChild(badge);
      var button = doc.createElement('button');
      button.type = 'button';
      button.className = 'small';
      button.textContent = t('popup_addCondition');
      button.setAttribute('data-add-domain', item.baseDomain);
      button.disabled = state.busy || !can;
      if (can) button.title = state.currentProfileName;
      li.appendChild(button);
      list.appendChild(li);
    });

    // C1（ZO 7.7）：区块级目标下拉 + 批量按钮。只有当前自动切换情景可加条件且存在结果 profile 时显示。
    var batch = $('request-error-batch');
    if (batch) {
      var batchAvailable = state.canAddCondition && state.conditionTargets.length > 0;
      batch.hidden = !batchAvailable;
      if (batchAvailable) {
        renderRequestErrorTargets();
        syncBatchAddButton();
      }
    }
  }

  // 勾选多个失败域名后，一次性把它们作为 HostWildcardCondition 加入所选结果情景模式。
  // 后端 addCondition 接受条件数组（options.coffee addCondition），一次调用原子写入。
  async function addSelectedDomainConditions() {
    if (state.busy || !state.canAddCondition) return;
    var targetSelect = $('request-error-target');
    var target = targetSelect ? targetSelect.value : '';
    if (!target) return;
    var conditions = selectedFailedDomains().map(function (item) {
      return { conditionType: 'HostWildcardCondition', pattern: item.baseDomain };
    });
    if (!conditions.length) return;
    state.busy = true;
    syncButtons();
    renderRequestError();
    try {
      await send('addCondition', conditions, target);
      state.selectedDomains = {};
      var text = conditions.map(function (item) { return item.pattern; }).join('、');
      showToast(t('popup_addConditionApplied', '已加入自动切换：') + text + ' → ' + target, 'ok');
    } catch (error) {
      showToast(error.message || t('popup_addConditionFailed', '加入自动切换失败'), 'err');
    } finally {
      state.busy = false;
      syncButtons();
      renderRequestError();
    }
  }

  async function addFailedDomainCondition(domain) {
    if (state.busy || !domain || !canAddFailedDomain()) return;
    var target = state.currentProfileName;
    var condition = { conditionType: 'HostWildcardCondition', pattern: domain };
    state.busy = true;
    syncButtons();
    renderRequestError();
    try {
      await send('addCondition', condition, target);
      showToast('已加入自动切换：' + domain + ' → ' + target, 'ok');
    } catch (error) {
      showToast(error.message || '加入自动切换失败', 'err');
    } finally {
      state.busy = false;
      syncButtons();
      renderRequestError();
    }
  }

  // 读取当前标签页信息：tempRuleProfileName 供 P1-ZO-11 展示，errorCount / summary 供 P1-ZO-10 展示。
  async function loadPageInfo() {
    if (!state.host) return;
    var info = null;
    try {
      info = await send('getPageInfo', { tabId: state.tabId, url: state.pageUrl || '' });
    } catch (error) {
      info = null;
    }
    state.pageInfo = info || null;
    state.tempRuleProfileName = (info && info.tempRuleProfileName) || '';
    state.tempDomain = (info && info.domain) || state.host;
    if (info && typeof info.errorCount === 'number') {
      state.errorCount = info.errorCount;
    }
    if (info && info.summary && typeof info.summary === 'object') {
      state.summary = info.summary;
    }
    renderTempRule();
    renderRequestError();
  }

  // 订阅 tabRequestInfo 端口：后台在请求失败统计变化时推送 {errorCount, summary}。
  function connectRequestInfo() {
    if (state.tabId == null) return;
    if (typeof chrome === 'undefined' || !chrome.runtime ||
        typeof chrome.runtime.connect !== 'function') return;
    try {
      var port = chrome.runtime.connect({ name: 'tabRequestInfo' });
      state.requestPort = port;
      if (port.onMessage && typeof port.onMessage.addListener === 'function') {
        port.onMessage.addListener(function (msg) {
          if (!msg || typeof msg !== 'object') return;
          if (typeof msg.errorCount === 'number') state.errorCount = msg.errorCount;
          if (msg.summary && typeof msg.summary === 'object') state.summary = msg.summary;
          renderRequestError();
        });
      }
      if (port.onDisconnect && typeof port.onDisconnect.addListener === 'function') {
        port.onDisconnect.addListener(function () {
          if (state.requestPort === port) state.requestPort = null;
        });
      }
      port.postMessage({ tabId: state.tabId });
    } catch (error) {
      state.requestPort = null;
    }
  }

  function openMonitorPage() {
    try {
      var query = state.tabId != null ? '?tabId=' + encodeURIComponent(String(state.tabId)) : '';
      var path = 'popup/network/index.html' + query;
      var url = (chrome.runtime && typeof chrome.runtime.getURL === 'function')
        ? chrome.runtime.getURL(path) : 'network/index.html' + query;
      if (chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url: url });
      }
    } catch (error) {}
  }

  // ── P1-ZO-11: 本站点临时规则 ──────────────────────────────────────────────

  function renderTempRule() {
    var section = $('temp-rule');
    if (!state.host) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    var current = state.tempRuleProfileName || '';
    $('temp-rule-current-label').textContent = t('popup_tempRuleCurrentLabel');
    var name = $('temp-rule-profile');
    name.textContent = current || t('popup_tempRuleNone');
    name.className = 'temp-name' + (current ? '' : ' muted');
    section.setAttribute('data-temp-profile', current);

    var select = $('temp-rule-target');
    var previous = select.value;
    select.textContent = '';
    var names = [];
    state.profiles.forEach(function (profile) {
      if (!profile || !profile.name) return;
      names.push(profile.name);
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name;
      if (profile.profileType) option.title = profile.profileType;
      select.appendChild(option);
    });
    var desired = current || previous || preferredProfile();
    if (!desired || names.indexOf(desired) < 0) {
      desired = names.indexOf('direct') >= 0 ? 'direct' : names[0];
    }
    if (desired) select.value = desired;
    select.disabled = state.tempBusy || names.length === 0;

    var apply = $('temp-rule-apply');
    apply.textContent = t('popup_tempRuleSet');
    apply.disabled = state.tempBusy || names.length === 0;
    var clear = $('temp-rule-clear');
    clear.textContent = t('popup_tempRuleClear');
    clear.hidden = !current;
    clear.disabled = state.tempBusy;
  }

  async function applyTempRule() {
    if (state.tempBusy || !state.host) return;
    var target = $('temp-rule-target').value;
    if (!target) return;
    var domain = state.tempDomain || state.host;
    state.tempBusy = true;
    renderTempRule();
    try {
      // toggle=1：强制添加/切换为所选情景模式（同模式时后台直接返回）。
      await send('addTempRule', domain, target, 1);
      state.tempRuleProfileName = target;
      showToast(t('popup_tempRuleApplied') + target, 'ok');
    } catch (error) {
      showToast(error.message || '设置临时规则失败', 'err');
    } finally {
      state.tempBusy = false;
      renderTempRule();
    }
  }

  async function clearTempRule() {
    if (state.tempBusy || !state.host) return;
    var name = state.tempRuleProfileName;
    if (!name) return;
    var domain = state.tempDomain || state.host;
    state.tempBusy = true;
    renderTempRule();
    try {
      // -1 强制删除临时规则。数据层 addTempRule 会先用 byName(profileName) 解析
      // 情景模式，传 null 会被 ProfileNotExistError 拒绝，因此传该规则现有的情景模式名。
      await send('addTempRule', domain, name, -1);
      state.tempRuleProfileName = '';
      showToast(t('popup_tempRuleCleared'), 'ok');
    } catch (error) {
      showToast(error.message || '清除临时规则失败', 'err');
    } finally {
      state.tempBusy = false;
      renderTempRule();
    }
  }

  // ── 站点代理规则（原有行为） ──────────────────────────────────────────────

  async function addRule() {
    if (state.busy || !state.host) return;
    var profileName = $('profile').value;
    if (!profileName) {
      showToast('请选择一个代理', 'err');
      return;
    }
    var rule = {
      site: state.host,
      coverSubdomain: $('cover-subdomain').checked,
      paths: parsePaths($('paths').value),
      profileName: profileName
    };
    state.busy = true;
    syncButtons();
    try {
      await send('addSiteProxyRule', rule);
      $('paths').value = '';
      await reloadRules();
      showToast('已添加：' + rule.site + ' → ' + profileName, 'ok');
    } catch (error) {
      showToast(error.message || '添加失败', 'err');
    } finally {
      state.busy = false;
      syncButtons();
    }
  }

  async function removeRule(id) {
    var rule = state.rules.filter(function (item) { return item.id === id; })[0];
    if (!rule) return;
    if (!confirm('删除规则：' + rule.site + ' → ' + rule.profileName + '？')) return;
    try {
      await send('removeSiteProxyRule', id);
      await reloadRules();
      showToast('已删除', 'ok');
    } catch (error) {
      showToast(error.message || '删除失败', 'err');
    }
  }

  // ── 状态读取 ─────────────────────────────────────────────────────────────

  async function loadState() {
    var keys = {
      proxyNotControllable: null,
      externalProfile: null,
      showExternalProfile: true,
      currentProfileCanAddRule: false,
      currentProfileName: '',
      isSystemProfile: false,
      validResultProfiles: []
    };
    try {
      var result = (await send('getState', keys)) || {};
      state.notControllable = result.proxyNotControllable || '';
      state.externalProfile = result.externalProfile || null;
      state.showExternalProfile = result.showExternalProfile !== false;
      state.canAddCondition = result.currentProfileCanAddRule === true;
      state.currentProfileName = result.currentProfileName || '';
      state.isSystemProfile = result.isSystemProfile === true;
      state.conditionTargets = Array.isArray(result.validResultProfiles)
        ? result.validResultProfiles.slice() : [];
    } catch (e) {
      // 后台未提供 getState 或读取失败时保持默认值（banner 隐藏、按钮禁用），不影响原有功能。
    }
    renderNotControllable();
    renderExternalProfile();
    renderSwitcher();
    renderConditionTargets();
    renderAutoSwitch();
    renderTempRule();
    renderRequestError();
  }

  // ── 导出日志 / 反馈问题 / 重启插件 ────────────────────────────────────────

  async function exportLog() {
    if (state.busy) return;
    state.busy = true;
    syncButtons();
    try {
      var debug = window.OmegaDebug;
      if (debug && typeof debug.downloadLog === 'function' &&
          typeof window.JSZip === 'function' && typeof window.saveAs === 'function') {
        // 与右键菜单一致：复用 OmegaDebug.downloadLog（JSZip + FileSaver 可用时）。
        await debug.downloadLog();
        showToast('已导出日志', 'ok');
        return;
      }
      // 本包未随带 JSZip/FileSaver 时，从同一 log-store 读日志并以纯文本下载。
      var idb = window.idbKeyval;
      var entries = [];
      if (idb && typeof idb.entries === 'function' && typeof idb.createStore === 'function') {
        entries = (await idb.entries(idb.createStore('log-store', 'log-store'))) || [];
      }
      var lines = [];
      entries.forEach(function (entry) {
        if (!entry || entry[0] === 'lastError') return;
        var value = entry[1] || {};
        lines.push('===== ' + (value.date || entry[0]) + ' =====');
        lines.push(String(value.val == null ? '' : value.val));
      });
      if (!lines.length) lines.push('没有日志');
      var blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
      var url = window.URL && typeof window.URL.createObjectURL === 'function'
        ? window.URL.createObjectURL(blob) : null;
      if (url) {
        var link = doc.createElement('a');
        link.href = url;
        link.download = 'OmegaGeoLog_' + new Date().toISOString().replace(/[:.]/g, '-') + '.txt';
        doc.body.appendChild(link);
        link.click();
        doc.body.removeChild(link);
        setTimeout(function () {
          try { window.URL.revokeObjectURL(url); } catch (e) {}
        }, 0);
      }
      showToast('已导出日志', 'ok');
    } catch (error) {
      showToast((error && error.message) || '导出日志失败', 'err');
    } finally {
      state.busy = false;
      syncButtons();
    }
  }

  function reportIssue() {
    var debug = window.OmegaDebug;
    if (debug && typeof debug.reportIssue === 'function') {
      // 与右键菜单一致：复用 OmegaDebug.reportIssue（带 issue 模板）。
      try { debug.reportIssue(); } catch (error) {
        showToast((error && error.message) || '反馈问题失败', 'err');
      }
    } else {
      showToast('反馈功能不可用', 'err');
    }
  }

  function reloadExtension() {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime &&
          typeof chrome.runtime.reload === 'function') {
        chrome.runtime.reload();
      }
    } catch (e) {}
  }

  // ── 初始化 ───────────────────────────────────────────────────────────────

  async function init() {
    await loadUiLanguage();
    var tab;
    try {
      tab = await queryActiveTab();
    } catch (error) {
      showToast(error.message || '无法读取当前标签页', 'err');
      $('site-host').textContent = '当前页面';
      $('unsupported').hidden = false;
      await loadState();
      return;
    }
    state.tabId = tab && tab.id != null ? tab.id : null;

    var url = null;
    try { url = new URL(tab.url || ''); } catch (error) { url = null; }
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      // 非 http(s) 页面（chrome://、扩展页等）没有可代理的站点，不把内部 hostname 当站点展示。
      $('site-host').textContent = '当前页面';
      $('unsupported').hidden = false;
      await loadState();
      return;
    }

    state.host = url.hostname.toLowerCase();
    state.path = url.pathname || '/';
    state.pageUrl = url.href;
    $('site-host').textContent = state.host;
    $('site-path').textContent = state.path;
    $('subdomain-hint').textContent = '*.' + state.host;

    try {
      var results = await Promise.all([send('getSiteProxyRules'), send('getSiteProxyProfiles')]);
      state.rules = results[0] || [];
      state.profiles = results[1] || [];
      await loadState();
      renderProfiles(preferredProfile());
      renderRules();
      $('workspace').hidden = false;
    } catch (error) {
      showToast(error.message || '读取站点代理配置失败', 'err');
      await loadState();
      $('workspace').hidden = false;
    }
    renderTempRule();
    await loadPageInfo();
    connectRequestInfo();
  }

  doc.addEventListener('DOMContentLoaded', function () {
    $('add').addEventListener('click', function () { addRule(); });
    $('rules').addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-id]') : null;
      if (button) removeRule(button.getAttribute('data-id'));
    });
    $('open-options').addEventListener('click', function () {
      if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
    });
    $('manage-extensions').addEventListener('click', openExtensionsPage);
    $('add-condition').addEventListener('click', function () { addConditionRule(); });
    $('request-error-domains').addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-add-domain]') : null;
      if (button) addFailedDomainCondition(button.getAttribute('data-add-domain'));
    });
    $('configure-monitor').addEventListener('click', function () { openMonitorPage(); });
    $('temp-rule-apply').addEventListener('click', function () { applyTempRule(); });
    $('temp-rule-clear').addEventListener('click', function () { clearTempRule(); });
    $('export-log').addEventListener('click', function () { exportLog(); });
    $('report-issue').addEventListener('click', function () { reportIssue(); });
    $('reload-extension').addEventListener('click', function () { reloadExtension(); });
    init();
  });
})();
