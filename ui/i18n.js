'use strict';

// P3-X01：界面国际化（i18n）纯函数模块。
// - 13 个受支持的界面语言名；当前随包提供 zh_CN（基准）与 en 两套字典，其余语言按回退链取词。
// - uiLanguage 为空 = 跟随浏览器；中文按 script/地区归一（hant、zh-HK/MO/TW → zh_TW，其余 → zh_CN）。
// - 页面静态文案通过 data-i18n / data-i18n-html / data-i18n-title / data-i18n-placeholder /
//   data-i18n-aria-label 标记；脚本动态文案通过 t(key, locale, params) 取词。
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.ZeroOmegaI18n = api;
    root.OmegaI18n = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  var LOCALES = ['de', 'en', 'es', 'fr', 'id', 'ja', 'nl', 'pt_BR', 'ru', 'sv', 'vi', 'zh_CN', 'zh_TW'];

  // 各语言的本地名称（选择器直接展示，不随界面语言翻译）。
  var LOCALE_NAMES = {
    de: 'Deutsch',
    en: 'English',
    es: 'Español',
    fr: 'Français',
    id: 'Bahasa Indonesia',
    ja: '日本語',
    nl: 'Nederlands',
    pt_BR: 'Português (Brasil)',
    ru: 'Русский',
    sv: 'Svenska',
    vi: 'Tiếng Việt',
    zh_CN: '简体中文',
    zh_TW: '繁體中文'
  };

  // zh_CN 为基准字典；key 与 8 个设置 pane + 弹窗对齐。
  var ZH = {
    'app.title': 'ZeroOmega · 站点代理与位置伪装',
    'app.tagline': '站点代理 · 位置伪装',
    'app.navAria': '主导航',
    'nav.group.proxy': '代理',
    'nav.group.location': '位置',
    'nav.group.other': '其他',
    'nav.general': '常规',
    'nav.servers': '代理服务器',
    'nav.rules': '站点规则',
    'nav.switch': '自动切换',
    'nav.location': '位置与时区',
    'nav.signals': '信号伪装',
    'nav.backup': '备份与迁移',
    'nav.about': '关于',
    'nav.versionLoading': '读取版本…',
    'pane.general.title': '常规',
    'pane.general.subtitle': '选择当前生效的代理，并控制站点规则与子资源继承。没有命中站点规则的请求走这里的全局代理。',
    'pane.servers.title': '代理服务器',
    'pane.servers.subtitle': '填写自己的代理地址。支持 HTTP、HTTPS、SOCKS4、SOCKS5，可只对特定协议生效。',
    'pane.rules.title': '站点规则',
    'pane.rules.subtitle': '为指定站点选择代理，优先级高于全局代理与自动切换规则。',
    'pane.switch.title': '自动切换',
    'pane.switch.subtitle': 'SwitchProfile 的规则：按条件匹配请求并选择代理。命中的规则优先于默认代理，但仍排在站点规则之后。',
    'pane.location.title': '位置与时区',
    'pane.location.subtitle': '让网页读到的地理位置、时区与语言与你选择的地区一致，避免与代理出口 IP 冲突。',
    'pane.signals.title': '信号伪装',
    'pane.signals.subtitle': '位置之外，浏览器还会通过语言、Worker、WebRTC 等渠道泄露真实地区。这里逐项对齐。',
    'pane.backup.title': '备份与迁移',
    'pane.backup.subtitle': '导出全部配置（代理、站点规则、位置伪装）为 JSON；粘贴后导入，无效项自动跳过。',
    'pane.about.title': '关于',
    'pane.about.subtitle': '站点代理 + 位置伪装合并版。',
    'rules.priorityNote': '优先级：<strong>站点规则 &gt; 自动切换规则 &gt; 全局代理</strong>。站点命中这里的一条规则后，不再查看自动切换规则；都没有命中时才走全局代理。',
    'switch.priorityNote': '优先级：<strong>站点规则 &gt; 自动切换规则 &gt; 全局代理</strong>。某站点若已命中「站点规则」页里的规则，这里的自动切换规则对该站点不生效；这里按顺序匹配，全部不命中时使用下方兜底代理。',
    'general.globalProxy.title': '全局代理',
    'general.currentProfile.label': '当前使用的代理',
    'general.globalProxy.footnote': '选「system」会把代理控制权交还给浏览器，此时站点规则不会生效。',
    'general.switches.title': '开关',
    'general.siteProxyEnabled.label': '启用站点代理白名单',
    'general.siteProxyEnabled.sub': '关闭后所有站点走全局代理',
    'general.subresource.label': '子资源继承代理',
    'general.subresource.sub': '页面引用的第三方脚本、样式、图片沿用页面命中的代理',
    'general.other.title': '其他设置',
    'general.startupProfile.label': '启动时使用的代理',
    'general.startupNone': '不设置（保持当前）',
    'general.refreshOnChange.label': '切换代理后刷新当前页',
    'general.refreshOnChange.sub': '原版 -refreshOnProfileChange',
    'general.badgeText.label': '图标角标显示代理名',
    'general.badgeText.sub': '原版 -showResultProfileOnActionBadgeText',
    'general.quickSwitch.title': '快捷切换列表',
    'general.quickSwitch.hint': '弹出面板中按此顺序显示（可多选）',
    'general.quickSwitch.ariaLabel': '快捷切换代理列表（多选，顺序即保存顺序）',
    'general.quickSwitch.up': '上移',
    'general.quickSwitch.down': '下移',
    'general.quickSwitch.note': '按住 Ctrl / ⌘ 可多选；只有选中的代理会出现在弹出面板的快捷切换里，列表顺序即显示顺序。选中一项后可用「上移 / 下移」调整。',
    'general.revertProxyChanges.label': '切换代理后还原临时修改',
    'general.revertProxyChanges.sub': '原版 -revertProxyChanges',
    'general.confirmDeletion.label': '删除前弹出确认',
    'general.confirmDeletion.sub': '关闭后删除代理、规则或收藏不再询问；原版 -confirmDeletion',
    'general.showExternalProfile.label': '在弹出面板显示外部配置开关',
    'general.showExternalProfile.sub': '原版 -showExternalProfile',
    'general.customCss.label': '自定义 CSS',
    'general.customCss.hint': '原版 -customCss，仅保存在本机',
    'general.customCss.placeholder': '例如：.card { border-radius: 16px; }',
    'general.customCss.save': '保存自定义 CSS',
    'general.customCss.clear': '清空自定义 CSS',
    'general.shortcuts.title': '键盘快捷键',
    'general.shortcuts.open': '打开浏览器快捷键设置',
    'general.language.label': '界面语言',
    'general.language.hint': '选择界面显示语言；更改立即生效。「跟随浏览器」会根据浏览器语言自动选择。',
    'general.language.auto': '跟随浏览器',
    'general.appearance.title': '外观与调试',
    'general.theme.label': '主题',
    'general.theme.system': '跟随系统',
    'general.theme.light': '浅色',
    'general.theme.dark': '深色',
    'general.theme.note': '默认跟随系统的浅色 / 深色设置；手动选择后会记住在本机。',
    'general.debugLogging.label': '记录调试日志',
    'general.debugLogging.sub': '写入本机浏览器存储，不会上传或联网；日志只用于排查问题',
    'general.verbosity.label': '日志详细程度',
    'servers.save': '保存代理',
    'servers.cancel': '取消',
    'rules.save': '添加规则',
    'rules.cancel': '取消',
    'rules.attachCurrent': '附加到当前 profile',
    'switch.create': '新建 SwitchProfile',
    'switch.add': '添加规则',
    'switch.cancel': '取消',
    'location.search': '搜索',
    'location.searchClear': '清空结果',
    'location.save': '保存',
    'location.clearSpoof': '清除伪装',
    'location.siteLocAdd': '＋ 添加站点位置',
    'location.siteLocSave': '保存站点位置',
    'location.siteLocCancel': '取消',
    'signals.save': '保存',
    'backup.exportAll': '导出全部',
    'backup.copyAll': '复制',
    'backup.importAll': '导入',
    'backup.downloadFile': '下载备份文件',
    'backup.importFile': '选择文件导入',
    'backup.exportProfile': '导出此情景模式（JSON）',
    'backup.exportPac': '导出 PAC',
    'backup.exportRuleList': '导出旧规则列表',
    'backup.importProfile': '导入粘贴的情景模式',
    'backup.syncEnable': '启用同步并推送',
    'backup.syncPull': '从远端恢复',
    'backup.syncForce': '强制以本机覆盖远端',
    'backup.syncDisable': '关闭同步',
    'backup.syncReset': '重置同步',
    'popup_title': '站点代理',
    'popup_loading': '读取中…',
    'popup_unsupported': '当前页面不支持站点代理，仅对 http / https 网站生效。',
    'popup_externalHint': '当前代理设置由外部程序或扩展控制，未保存在 ZeroOmega 的情景模式中。',
    'popup_details': '查看详情',
    'popup_proxyNotControllable_app': '其他应用正在控制代理设置。请禁用或者卸载发生冲突的应用。',
    'popup_proxyNotControllable_policy': '代理设置被本地策略强制指定，无法修改。请联系系统管理员。',
    'popup_proxyNotControllable_unknown': '无法设置代理设置。请检查系统和浏览器设置。',
    'popup_proxyNotControllable_disabled': '在其他应用或扩展的要求下，ZeroOmega 已经禁用代理设置。',
    'popup_proxyNotControllable_upgrade': '代理设置现在由新版本的 ZeroOmega 控制。',
    'popup_proxyNotControllableDetails': '如果不解决以上问题，则无法使用ZeroOmega切换代理。',
    'popup_proxyNotControllableDetails_upgrade': '两个不同版本的 ZeroOmega （如稳定版和测试版）不能共存。请禁用其中之一。',
    'popup_proxyNotControllableManage': '管理扩展',
    'popup_externalProfile': '(外部情景模式)',
    'popup_externalProfileName': '配置名称',
    'popup_addCondition': '加入自动切换',
    'popup_addConditionTo': '添加条件到情景模式',
    'popup_reload': '重启插件',
    'popup_reportIssues': '反馈问题',
    'popup_errorLog': '保存错误日志',
    'popup_requestErrorCount': '$COUNT$个资源未加载',
    'popup_requestErrorHeading': '加载失败的资源列表',
    'popup_requestErrorWarning': '由于网络原因，此页面部分资源加载失败。这些问题可能是由您的网络、代理服务器或网站本身引起的。',
    'popup_requestErrorWarningHelp': '这些问题并非由 ZeroOmega 自身导致，它只不过检测并报告了错误而已。',
    'popup_requestErrorAddCondition': '您可以查看以下域名，并根据实际情况确定是否对其使用代理。',
    'popup_requestErrorCannotAddCondition': '在使用自动切换情景时，才可以将这些资源添加为切换条件。',
    'popup_configureMonitorWebRequests': '设置网络检测选项',
    'popup_tempRuleCurrentLabel': '当前临时规则：',
    'popup_tempRuleNone': '未设置',
    'popup_tempRuleSet': '设为临时规则',
    'popup_tempRuleClear': '清除临时规则',
    'popup_tempRuleApplied': '已设置临时规则：',
    'popup_tempRuleCleared': '已清除临时规则',
    'popup_headingProxy': '为当前站点指定代理',
    'popup_labelProxy': '代理',
    'popup_coverSubdomain': '包含子域名',
    'popup_pathsLabel': '子路径（可选）',
    'popup_pathsHint': '留空表示站点全部路径；多个路径用逗号分隔，<code>*</code> 匹配任意段。',
    'popup_addSiteProxy': '添加站点代理',
    'popup_siteRules': '本站点规则',
    'popup_empty': '还没有针对本站点配置代理。',
    'popup_tempHeading': '本站点临时规则',
    'popup_tempHint': '临时规则仅在本次浏览器会话内生效，重启浏览器后自动清除；适合临时为某个站点指定代理。',
    'popup_targetProfile': '目标情景模式',
    'popup_autoSwitchHeading': '加入自动切换',
    'popup_autoSwitchHintBefore': '将当前站点（',
    'popup_autoSwitchHintAfter': '）加入当前自动切换情景模式的规则。',
    'popup_addConditionButton': '加入自动切换',
    'popup_manageAll': '管理全部站点代理 →',
    'popup_exportLog': '导出日志',
    'popup_reportIssue': '反馈问题',
    'popup_reloadExtension': '重启插件',
    'popup_proxyLabel': '代理',
    'popup_pathsLabelShort': '子路径（可选）'
  };

  var EN = {
    'app.title': 'ZeroOmega · Site Proxy & Location Spoofing',
    'app.tagline': 'Site Proxy · Location Spoofing',
    'app.navAria': 'Main navigation',
    'nav.group.proxy': 'Proxy',
    'nav.group.location': 'Location',
    'nav.group.other': 'Other',
    'nav.general': 'General',
    'nav.servers': 'Proxy Servers',
    'nav.rules': 'Site Rules',
    'nav.switch': 'Auto Switch',
    'nav.location': 'Location & Timezone',
    'nav.signals': 'Signal Spoofing',
    'nav.backup': 'Backup & Migration',
    'nav.about': 'About',
    'nav.versionLoading': 'Reading version…',
    'pane.general.title': 'General',
    'pane.general.subtitle': 'Choose the active proxy and control site rules and subresource inheritance. Requests that match no site rule use the global proxy here.',
    'pane.servers.title': 'Proxy Servers',
    'pane.servers.subtitle': 'Enter your own proxy addresses. HTTP, HTTPS, SOCKS4, and SOCKS5 are supported, and each can be limited to specific protocols.',
    'pane.rules.title': 'Site Rules',
    'pane.rules.subtitle': 'Choose a proxy for specific sites. Site rules take precedence over the global proxy and auto switch rules.',
    'pane.switch.title': 'Auto Switch',
    'pane.switch.subtitle': 'SwitchProfile rules match requests by condition and select a proxy. Matched rules take precedence over the default profile but still rank below site rules.',
    'pane.location.title': 'Location & Timezone',
    'pane.location.subtitle': 'Make the geolocation, timezone, and language a page sees match your chosen region, avoiding conflicts with the proxy exit IP.',
    'pane.signals.title': 'Signal Spoofing',
    'pane.signals.subtitle': 'Beyond location, browsers also leak your real region through language, Workers, WebRTC, and more. Align each channel here.',
    'pane.backup.title': 'Backup & Migration',
    'pane.backup.subtitle': 'Export all settings (proxies, site rules, location spoofing) as JSON, or paste a backup to import; invalid entries are skipped automatically.',
    'pane.about.title': 'About',
    'pane.about.subtitle': 'Site proxy and location spoofing combined.',
    'rules.priorityNote': 'Priority: <strong>Site Rules &gt; Auto Switch Rules &gt; Global Proxy</strong>. Once a site matches a rule here, auto switch rules are no longer consulted; the global proxy is used only when nothing matches.',
    'switch.priorityNote': 'Priority: <strong>Site Rules &gt; Auto Switch Rules &gt; Global Proxy</strong>. If a site already matches a rule on the Site Rules page, auto switch rules here do not apply to it. Rules are matched in order, and the fallback proxy below is used when none matches.',
    'general.globalProxy.title': 'Global Proxy',
    'general.currentProfile.label': 'Current proxy',
    'general.globalProxy.footnote': 'Choosing “system” hands proxy control back to the browser; site rules will not take effect.',
    'general.switches.title': 'Switches',
    'general.siteProxyEnabled.label': 'Enable site proxy allowlist',
    'general.siteProxyEnabled.sub': 'When off, every site uses the global proxy',
    'general.subresource.label': 'Subresources inherit proxy',
    'general.subresource.sub': 'Third-party scripts, styles, and images loaded by a page use the proxy matched by that page',
    'general.other.title': 'Other Settings',
    'general.startupProfile.label': 'Proxy at startup',
    'general.startupNone': 'Not set (keep current)',
    'general.refreshOnChange.label': 'Reload current page after switching proxy',
    'general.refreshOnChange.sub': 'Legacy -refreshOnProfileChange',
    'general.badgeText.label': 'Show profile name on icon badge',
    'general.badgeText.sub': 'Legacy -showResultProfileOnActionBadgeText',
    'general.quickSwitch.title': 'Quick switch list',
    'general.quickSwitch.hint': 'Shown in this order in the popup (multi-select)',
    'general.quickSwitch.ariaLabel': 'Quick switch proxy list (multi-select; saved in this order)',
    'general.quickSwitch.up': 'Move up',
    'general.quickSwitch.down': 'Move down',
    'general.quickSwitch.note': 'Hold Ctrl / ⌘ to select multiple. Only selected profiles appear in the popup quick switch, in this order. Select an item and use Move up / Move down to reorder.',
    'general.revertProxyChanges.label': 'Revert temporary changes after switching proxy',
    'general.revertProxyChanges.sub': 'Legacy -revertProxyChanges',
    'general.confirmDeletion.label': 'Confirm before deleting',
    'general.confirmDeletion.sub': 'When off, deleting proxies, rules, or favorites no longer asks; legacy -confirmDeletion',
    'general.showExternalProfile.label': 'Show external profile switch in popup',
    'general.showExternalProfile.sub': 'Legacy -showExternalProfile',
    'general.customCss.label': 'Custom CSS',
    'general.customCss.hint': 'Legacy -customCss, stored locally only',
    'general.customCss.placeholder': 'e.g. .card { border-radius: 16px; }',
    'general.customCss.save': 'Save custom CSS',
    'general.customCss.clear': 'Clear custom CSS',
    'general.shortcuts.title': 'Keyboard shortcuts',
    'general.shortcuts.open': 'Open browser shortcut settings',
    'general.language.label': 'Interface language',
    'general.language.hint': 'Choose the interface language; changes apply immediately. “Follow browser” selects it automatically from the browser language.',
    'general.language.auto': 'Follow browser',
    'general.appearance.title': 'Appearance & Debugging',
    'general.theme.label': 'Theme',
    'general.theme.system': 'Follow system',
    'general.theme.light': 'Light',
    'general.theme.dark': 'Dark',
    'general.theme.note': 'Follows the system light / dark setting by default; a manual choice is remembered locally.',
    'general.debugLogging.label': 'Record debug logs',
    'general.debugLogging.sub': 'Stored in local browser storage; never uploaded or sent over the network. Logs are only for troubleshooting',
    'general.verbosity.label': 'Log verbosity',
    'servers.save': 'Save proxy',
    'servers.cancel': 'Cancel',
    'rules.save': 'Add rule',
    'rules.cancel': 'Cancel',
    'rules.attachCurrent': 'Attach to current profile',
    'switch.create': 'New SwitchProfile',
    'switch.add': 'Add rule',
    'switch.cancel': 'Cancel',
    'location.search': 'Search',
    'location.searchClear': 'Clear results',
    'location.save': 'Save',
    'location.clearSpoof': 'Clear spoofing',
    'location.siteLocAdd': '＋ Add site location',
    'location.siteLocSave': 'Save site location',
    'location.siteLocCancel': 'Cancel',
    'signals.save': 'Save',
    'backup.exportAll': 'Export all',
    'backup.copyAll': 'Copy',
    'backup.importAll': 'Import',
    'backup.downloadFile': 'Download backup file',
    'backup.importFile': 'Import from file',
    'backup.exportProfile': 'Export this profile (JSON)',
    'backup.exportPac': 'Export PAC',
    'backup.exportRuleList': 'Export legacy rule list',
    'backup.importProfile': 'Import pasted profile',
    'backup.syncEnable': 'Enable sync and push',
    'backup.syncPull': 'Restore from remote',
    'backup.syncForce': 'Force local over remote',
    'backup.syncDisable': 'Disable sync',
    'backup.syncReset': 'Reset sync',
    'popup_title': 'Site Proxy',
    'popup_loading': 'Loading…',
    'popup_unsupported': 'This page does not support site proxy. Site proxy only works on http / https websites.',
    'popup_externalHint': 'Proxy settings are currently controlled by an external application or extension and are not stored in ZeroOmega profiles.',
    'popup_details': 'Details',
    'popup_proxyNotControllable_app': 'Another application is controlling proxy settings. Disable or uninstall the conflicting application.',
    'popup_proxyNotControllable_policy': 'Proxy settings are enforced by local policy and cannot be changed. Contact your system administrator.',
    'popup_proxyNotControllable_unknown': 'Unable to set proxy settings. Check your system and browser settings.',
    'popup_proxyNotControllable_disabled': 'ZeroOmega has had proxy settings disabled at the request of another application or extension.',
    'popup_proxyNotControllable_upgrade': 'Proxy settings are now controlled by a different version of ZeroOmega.',
    'popup_proxyNotControllableDetails': 'Proxy switching in ZeroOmega is unavailable until the issue above is resolved.',
    'popup_proxyNotControllableDetails_upgrade': 'Two different versions of ZeroOmega (for example stable and beta) cannot coexist. Disable one of them.',
    'popup_proxyNotControllableManage': 'Manage extensions',
    'popup_externalProfile': '(External profile)',
    'popup_externalProfileName': 'Profile name',
    'popup_addCondition': 'Add to auto switch',
    'popup_addConditionTo': 'Add condition to profile',
    'popup_reload': 'Reload extension',
    'popup_reportIssues': 'Report an issue',
    'popup_errorLog': 'Save error log',
    'popup_requestErrorCount': '$COUNT$ resources failed to load',
    'popup_requestErrorHeading': 'Failed resources',
    'popup_requestErrorWarning': 'Some resources on this page failed to load due to network issues. These may be caused by your network, proxy server, or the website itself.',
    'popup_requestErrorWarningHelp': 'These problems are not caused by ZeroOmega; it only detected and reported the errors.',
    'popup_requestErrorAddCondition': 'Review the domains below and decide whether to route them through a proxy.',
    'popup_requestErrorCannotAddCondition': 'Failed resources can only be added as conditions while an auto switch profile is active.',
    'popup_configureMonitorWebRequests': 'Network monitor options',
    'popup_tempRuleCurrentLabel': 'Temporary rule: ',
    'popup_tempRuleNone': 'Not set',
    'popup_tempRuleSet': 'Set temporary rule',
    'popup_tempRuleClear': 'Clear temporary rule',
    'popup_tempRuleApplied': 'Temporary rule set: ',
    'popup_tempRuleCleared': 'Temporary rule cleared',
    'popup_headingProxy': 'Choose a proxy for this site',
    'popup_labelProxy': 'Proxy',
    'popup_coverSubdomain': 'Include subdomains',
    'popup_pathsLabel': 'Subpaths (optional)',
    'popup_pathsHint': 'Leave empty for all paths on the site; separate multiple paths with commas. <code>*</code> matches any segment.',
    'popup_addSiteProxy': 'Add site proxy',
    'popup_siteRules': 'Rules for this site',
    'popup_empty': 'No proxy is configured for this site yet.',
    'popup_tempHeading': 'Temporary rule for this site',
    'popup_tempHint': 'Temporary rules last only for this browser session and are cleared when the browser restarts. Use them to assign a proxy to a site temporarily.',
    'popup_targetProfile': 'Target profile',
    'popup_autoSwitchHeading': 'Add to auto switch',
    'popup_autoSwitchHintBefore': 'Add this site (',
    'popup_autoSwitchHintAfter': ') to the rules of the current auto switch profile.',
    'popup_addConditionButton': 'Add to auto switch',
    'popup_manageAll': 'Manage all site proxies →',
    'popup_exportLog': 'Export logs',
    'popup_reportIssue': 'Report an issue',
    'popup_reloadExtension': 'Reload extension',
    'popup_proxyLabel': 'Proxy',
    'popup_pathsLabelShort': 'Subpaths (optional)'
  };

  var DICT = { zh_CN: ZH, en: EN };

  // 回退链：没有独立字典的语言回退到英文（其余拉丁/非中文语言）或基准中文（繁体中文）。
  var FALLBACKS = {
    zh_CN: ['en'],
    zh_TW: ['zh_CN', 'en'],
    en: ['zh_CN']
  };

  function normalizeKey(key) {
    return key == null ? '' : String(key);
  }

  // 将浏览器语言、uiLanguage 值或变体归一为 13 个 canonical 名之一；无法识别返回 ''。
  function normalizeUILanguage(value) {
    if (value == null) return '';
    var raw = String(value).trim();
    if (!raw) return '';
    var tag = raw.replace(/_/g, '-').toLowerCase();
    // 中文按 script / 地区归一：hant、zh-hk/mo/tw → zh_TW；zh、zh-cn/sg、hans → zh_CN。
    if (tag === 'zh' || tag.indexOf('zh-') === 0) {
      if (/hant/.test(tag)) return 'zh_TW';
      if (/(^|-)hk($|-)|(^|-)mo($|-)|(^|-)tw($|-)/.test(tag)) return 'zh_TW';
      return 'zh_CN';
    }
    if (tag === 'pt' || tag.indexOf('pt-') === 0) return 'pt_BR';
    var base = tag.split('-')[0];
    return LOCALES.indexOf(base) >= 0 ? base : '';
  }

  // uiLanguage 为空时跟随浏览器语言；浏览器语言不受支持时回落默认中文。
  function detectBrowserLanguage(browserLanguage) {
    var lang = browserLanguage;
    if (!lang && root && root.navigator) {
      lang = root.navigator.language || (root.navigator.languages && root.navigator.languages[0]) || '';
    }
    var normalized = normalizeUILanguage(lang);
    return normalized || 'zh_CN';
  }

  function resolveLanguage(setting, browserLanguage) {
    var explicit = normalizeUILanguage(setting);
    return explicit || detectBrowserLanguage(browserLanguage);
  }

  function isSupported(locale) {
    return LOCALES.indexOf(locale) >= 0;
  }

  function getDictionary(locale) {
    return DICT[locale] || null;
  }

  function keys(locale) {
    var dict = DICT[locale];
    return dict ? Object.keys(dict) : [];
  }

  function has(key, locale) {
    var dict = DICT[locale];
    return !!(dict && Object.prototype.hasOwnProperty.call(dict, key));
  }

  function format(text, params) {
    if (!params || typeof text !== 'string') return text;
    return text.replace(/\{(\w+)\}|\$([A-Z0-9_]+)\$/g, function (match, brace, dollar) {
      var name = brace != null ? brace : dollar;
      if (Object.prototype.hasOwnProperty.call(params, name)) return String(params[name]);
      var lower = String(name).toLowerCase();
      if (Object.prototype.hasOwnProperty.call(params, lower)) return String(params[lower]);
      return match;
    });
  }

  // 取词：locale → 回退链 → 基准中文 → key 本身。返回值总是字符串。
  function t(key, locale, params) {
    key = normalizeKey(key);
    if (!key) return '';
    var chain = [locale].concat(FALLBACKS[locale] || (locale && locale !== 'zh_CN' && locale !== 'en' ? ['en', 'zh_CN'] : []), ['zh_CN', 'en']);
    for (var i = 0; i < chain.length; i++) {
      var dict = DICT[chain[i]];
      if (dict && Object.prototype.hasOwnProperty.call(dict, key)) return format(dict[key], params);
    }
    return key;
  }

  var ATTRIBUTE_TARGETS = [
    ['data-i18n-title', 'title'],
    ['data-i18n-placeholder', 'placeholder'],
    ['data-i18n-aria-label', 'aria-label']
  ];

  // 应用静态文案到 rootNode（默认 document）。不修改未标记的节点。
  function apply(rootNode, locale) {
    var docNode = rootNode || (root && root.document);
    if (!docNode || typeof docNode.querySelectorAll !== 'function') return locale;
    var lang = isSupported(locale) ? locale : 'zh_CN';
    var nodes = docNode.querySelectorAll('[data-i18n], [data-i18n-html]');
    var count = 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var htmlKey = el.getAttribute('data-i18n-html');
      if (htmlKey) {
        el.innerHTML = t(htmlKey, lang);
        count++;
        continue;
      }
      var textKey = el.getAttribute('data-i18n');
      if (textKey) {
        el.textContent = t(textKey, lang);
        count++;
      }
    }
    for (var a = 0; a < ATTRIBUTE_TARGETS.length; a++) {
      var attr = ATTRIBUTE_TARGETS[a][0];
      var target = ATTRIBUTE_TARGETS[a][1];
      var list = docNode.querySelectorAll('[' + attr + ']');
      for (var j = 0; j < list.length; j++) {
        var item = list[j];
        item.setAttribute(target, t(item.getAttribute(attr), lang));
        count++;
      }
    }
    var documentElement = docNode.documentElement || (docNode.documentElement === null ? null : null);
    if (documentElement) {
      documentElement.setAttribute('lang', lang.replace('_', '-'));
      documentElement.setAttribute('data-ui-locale', lang);
    }
    return lang;
  }

  // 字典自检：zh_CN 与 en 键集合一致、无缺键、占位符一致。
  function validate() {
    var zhKeys = keys('zh_CN').slice().sort();
    var enKeys = keys('en').slice().sort();
    var missingInEn = zhKeys.filter(function (k) { return enKeys.indexOf(k) < 0; });
    var missingInZh = enKeys.filter(function (k) { return zhKeys.indexOf(k) < 0; });
    var placeholderMismatch = [];
    var placeholderRe = /\{(\w+)\}|\$([A-Z0-9_]+)\$/g;
    function placeholders(text) {
      var out = [];
      var m;
      placeholderRe.lastIndex = 0;
      while ((m = placeholderRe.exec(text)) !== null) out.push(m[1] != null ? m[1] : m[2]);
      return out.sort();
    }
    for (var i = 0; i < zhKeys.length; i++) {
      var k = zhKeys[i];
      if (!has(k, 'en')) continue;
      var a = placeholders(String(ZH[k]));
      var b = placeholders(String(EN[k]));
      if (a.length !== b.length || a.some(function (name, index) { return name !== b[index]; })) {
        placeholderMismatch.push(k);
      }
    }
    return {
      ok: missingInEn.length === 0 && missingInZh.length === 0 && placeholderMismatch.length === 0,
      locales: LOCALES.slice(),
      zhCount: zhKeys.length,
      enCount: enKeys.length,
      missingInEn: missingInEn,
      missingInZh: missingInZh,
      placeholderMismatch: placeholderMismatch
    };
  }

  return {
    LOCALES: LOCALES.slice(),
    LOCALE_NAMES: LOCALE_NAMES,
    normalizeUILanguage: normalizeUILanguage,
    detectBrowserLanguage: detectBrowserLanguage,
    resolveLanguage: resolveLanguage,
    isSupported: isSupported,
    getDictionary: getDictionary,
    keys: keys,
    has: has,
    format: format,
    t: t,
    translate: t,
    apply: apply,
    validate: validate
  };
});
