'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TARGET = process.env.TARGET || process.argv[2] || 'firefox';
const DIST = path.join(ROOT, TARGET === 'chrome' ? 'dist-chrome' : 'dist');
const problems = [];
const checks = [];

function check(condition, message) {
  checks.push(message);
  if (!condition) problems.push(message);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function exists(relativePath) {
  return fs.existsSync(path.join(DIST, relativePath));
}

if (!fs.existsSync(path.join(DIST, 'manifest.json'))) {
  console.error('VALIDATE FAILED: dist/manifest.json is missing. Run npm run build first.');
  process.exit(1);
}

const manifest = readJson(path.join(DIST, 'manifest.json'));

check(manifest.manifest_version === 3, 'manifest_version is 3');
check(typeof manifest.name === 'string' && manifest.name.length > 0, 'name is present');
check(/^\d+\.\d+\.\d+/.test(String(manifest.version || '')), 'version looks valid');
check(typeof manifest.description === 'string', 'description is present');

const popup = manifest.action && manifest.action.default_popup;
check(typeof popup === 'string' && exists(popup), 'action.default_popup resolves');

const optionsPage = manifest.options_ui && manifest.options_ui.page;
check(typeof optionsPage === 'string' && exists(optionsPage), 'options_ui.page resolves');

if (TARGET === 'chrome') {
  const worker = manifest.background && manifest.background.service_worker;
  check(typeof worker === 'string' && worker.length > 0, 'background.service_worker is present');
  check(exists(worker || ''), 'background service worker exists: ' + worker);
} else {
  const backgroundScripts = manifest.background && manifest.background.scripts;
  check(Array.isArray(backgroundScripts) && backgroundScripts.length > 0, 'background.scripts is non-empty');
  for (const script of backgroundScripts || []) {
    check(exists(script), 'background script exists: ' + script);
  }
}

for (const [size, iconPath] of Object.entries(manifest.icons || {})) {
  check(exists(iconPath), 'icon ' + size + ' resolves');
}

const permissions = manifest.permissions || [];
const requiredPermissions = TARGET === 'chrome'
  ? ['proxy', 'tabs', 'storage', 'webRequest', 'webRequestAuthProvider', 'declarativeNetRequest', 'debugger']
  : ['proxy', 'tabs', 'storage', 'webRequest', 'webRequestBlocking'];
for (const permission of requiredPermissions) {
  check(permissions.includes(permission), 'permission present: ' + permission);
}
check((manifest.host_permissions || []).includes('<all_urls>'), 'host permission <all_urls>');

if (TARGET === 'chrome') {
  check(!manifest.browser_specific_settings, 'chrome manifest has no browser_specific_settings');
  check(manifest.background && manifest.background.type === 'module', 'chrome background is a module service worker');
  // P2-GEO-01：debugger 为必选权限（Chrome 不允许 optional debugger）；webNavigation 仅在用户开启引擎级时区时按需申请。
  check(Array.isArray(manifest.optional_permissions) && manifest.optional_permissions.includes('webNavigation'),
    'optional permission present: webNavigation');
  check(exists('js/geo_debugger.js'), 'geo debugger script emitted');
  check(permissions.includes('debugger'), 'permission present: debugger');
  // P3-GEO-02：idle 为可选权限（仅活动触发 resync 需要；未授权降级为无活动触发）。
  check(Array.isArray(manifest.optional_permissions) && manifest.optional_permissions.includes('idle'),
    'optional permission present: idle');
  check(exists('js/vpn_sync.js'), 'vpn sync script emitted');
} else {
  const gecko = manifest.browser_specific_settings && manifest.browser_specific_settings.gecko;
  check(!!gecko && typeof gecko.id === 'string' && /^[^@]+@[^@]+$/.test(gecko.id), 'gecko id is email-like');
}

const defaultLocale = manifest.default_locale;
const localeDir = path.join(DIST, '_locales', String(defaultLocale || ''));
check(!!defaultLocale && fs.existsSync(path.join(localeDir, 'messages.json')), 'default_locale messages.json exists');

const messageKeys = new Set();
const manifestJsonText = JSON.stringify(manifest);
const msgPattern = /__MSG_([A-Za-z0-9_@]+)__/g;
let match;
while ((match = msgPattern.exec(manifestJsonText))) {
  const key = match[1];
  if (messageKeys.has(key)) continue;
  messageKeys.add(key);
  const messages = readJson(path.join(localeDir, 'messages.json'));
  check(Object.prototype.hasOwnProperty.call(messages, key), 'manifest message key defined: ' + key);
}

for (const entry of fs.readdirSync(path.join(DIST, '_locales'))) {
  const file = path.join(DIST, '_locales', entry, 'messages.json');
  if (!fs.existsSync(file)) {
    problems.push('locale ' + entry + ' has no messages.json');
    continue;
  }
  try {
    const messages = JSON.parse(fs.readFileSync(file, 'utf8'));
    check(Object.keys(messages).length > 0, 'locale ' + entry + ' has messages');
  } catch (error) {
    problems.push('locale ' + entry + ' messages.json is invalid JSON: ' + error.message);
  }
}

function checkPage(htmlPath, scriptName) {
  if (!exists(htmlPath)) {
    problems.push('missing page: ' + htmlPath);
    return;
  }
  const html = fs.readFileSync(path.join(DIST, htmlPath), 'utf8');
  check(html.includes('src="' + scriptName + '"'), htmlPath + ' references ' + scriptName);
  const scriptPath = path.posix.join(path.posix.dirname(htmlPath), scriptName);
  check(exists(scriptPath), 'page script exists: ' + scriptPath);
  const script = fs.readFileSync(path.join(DIST, scriptPath), 'utf8');
  check(!/\bonclick=|\bonchange=/.test(html), htmlPath + ' has no inline event handlers');
  check(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), htmlPath + ' has no inline scripts');
  return script;
}

const popupScript = checkPage('popup/index.html', 'js/popup.js');
const optionsScript = checkPage('options.html', 'options.js');
check(popupScript && popupScript.includes('getSiteProxyRules'), 'popup uses getSiteProxyRules');
check(popupScript && popupScript.includes('getSiteProxyProfiles'), 'popup uses getSiteProxyProfiles');
check(optionsScript && optionsScript.includes('updateSiteProxyRule'), 'options uses updateSiteProxyRule');
check(optionsScript && optionsScript.includes('addSiteProxyRule'), 'options uses addSiteProxyRule');

// P3-X01：界面国际化（ui/i18n.js）——字典自检、静态引用完整性、页面接线与语言选择器。
const i18n = require(path.join(ROOT, 'ui', 'i18n.js'));
const i18nReport = i18n.validate();
check(i18nReport.ok, 'i18n zh_CN / en key sets match and placeholders align');
// C4（t16）口径①：LOCALES 必须与随包真正提供字典的语言一一对应，不得列出无字典的语言。
check(i18nReport.locales.length === 2 && i18nReport.locales.every((locale) => !!i18n.getDictionary(locale)),
  'i18n LOCALES matches shipped dictionaries (' + i18nReport.locales.join(', ') + ')');
check(exists('js/i18n.js') && exists('popup/js/i18n.js'), 'i18n script copied for options and popup');
const popupHtmlText = fs.readFileSync(path.join(DIST, 'popup/index.html'), 'utf8');
const optionsHtmlText = fs.readFileSync(path.join(DIST, 'options.html'), 'utf8');
check(optionsHtmlText.includes('src="js/i18n.js"'), 'options page loads i18n script');
check(popupHtmlText.includes('src="js/i18n.js"'), 'popup page loads i18n script');
check(optionsHtmlText.includes('id="ui-language"'), 'options general pane exposes uiLanguage selector');
const subpageHtmls = ['popup/network/index.html', 'popup/temp_rules/index.html'].map((rel) => fs.readFileSync(path.join(DIST, rel), 'utf8'));
check(subpageHtmls.every((html) => html.includes('src="../js/i18n.js"') && html.indexOf('src="../js/i18n.js"') < html.search(/src="js\/(network|temp_rules)\.js"/)),
  'network and temp_rules pages load ../js/i18n.js before their page script');
const i18nRefs = new Set();
for (const html of [popupHtmlText, optionsHtmlText, ...subpageHtmls]) {
  const re = /data-i18n(?:-[a-z-]+)?="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) i18nRefs.add(m[1]);
}
const missingI18nRefs = [...i18nRefs].filter((key) => !i18n.has(key, 'zh_CN') || !i18n.has(key, 'en'));
check(missingI18nRefs.length === 0, 'all data-i18n references exist in zh_CN and en' + (missingI18nRefs.length ? ': ' + missingI18nRefs.join(', ') : ''));
check(i18nRefs.size >= 40, 'pages expose data-i18n references (' + i18nRefs.size + ')');
check(optionsScript && optionsScript.includes('ZeroOmegaI18n') && optionsScript.includes('setGeneralSettings'), 'options wires uiLanguage to general settings and i18n');
check(popupScript && popupScript.includes('ZeroOmegaI18n') && popupScript.includes('getGeneralSettings'), 'popup follows uiLanguage via general settings and i18n');

// P1-ZO-10：网络监控页（network-inspect 端口渲染 tabInfo；-monitorWebRequests 开关）
const networkScript = checkPage('popup/network/index.html', 'js/network.js');
check(networkScript && networkScript.includes('network-inspect'), 'network page connects network-inspect port');
check(networkScript && networkScript.includes('-monitorWebRequests'), 'network page toggles -monitorWebRequests');
// P1-ZO-11：临时规则页（getTempRules 渲染与删除）
const tempRulesScript = checkPage('popup/temp_rules/index.html', 'js/temp_rules.js');
check(tempRulesScript && tempRulesScript.includes('getTempRules'), 'temp rules page uses getTempRules');
check(tempRulesScript && tempRulesScript.includes('addTempRule'), 'temp rules page uses addTempRule');
// 弹窗的 P1-ZO-10/11 入口
check(popupScript && popupScript.includes('getPageInfo'), 'popup uses getPageInfo');
check(popupScript && popupScript.includes('popup/network/index.html'), 'popup links to network monitor page');
// 关闭网络监控时销毁 _requestMonitor（P1-ZO-10）
const extBundlePath = path.join(DIST, 'js', 'omega_target_chromium_extension.min.js');
if (fs.existsSync(extBundlePath)) {
  const extBundle = fs.readFileSync(extBundlePath, 'utf8');
  check(extBundle.includes('setMonitorWebRequests'), 'chromium bundle exposes setMonitorWebRequests');
  check(extBundle.includes('_requestMonitor'), 'chromium bundle tracks _requestMonitor for destroy on disable');
}
// P3-GEO-02：background 接线（手动同步 / 停用 / 状态查询）位于独立编译的 js/background.js（非 module bundle）。
const backgroundScriptPath = path.join(DIST, 'js', 'background.js');
if (fs.existsSync(backgroundScriptPath)) {
  const backgroundScript = fs.readFileSync(backgroundScriptPath, 'utf8');
  check(backgroundScript.includes('SYNC_VPN') && backgroundScript.includes('DISABLE_VPN_SYNC'),
    'background script wires SYNC_VPN / DISABLE_VPN_SYNC handlers');
  check(backgroundScript.includes('zeroVpnSync'), 'background script initializes zeroVpnSync');
}

// P3-GEO-02：VPN 同步（#pane-location VPN 区块 + options.js 独立绑定块 + 独立编译模块）
check(optionsHtmlText.includes('id="geo-vpn-sync-enabled"'), 'options page has VPN sync toggle');
check(optionsHtmlText.includes('id="geo-vpn-sync-now"') && optionsHtmlText.includes('id="geo-vpn-resync"'),
  'options page has VPN sync actions');
check(optionsHtmlText.includes('id="geo-vpn-sync-ip"'), 'options page shows detected exit IP');
check(optionsScript && optionsScript.includes('bindVpnSync') && optionsScript.includes('SYNC_VPN'),
  'options page binds VPN sync actions');
if (fs.existsSync(path.join(DIST, 'js', 'vpn_sync.js'))) {
  const vpnSyncScript = fs.readFileSync(path.join(DIST, 'js', 'vpn_sync.js'), 'utf8');
  check(vpnSyncScript.includes('RESYNC_DEBOUNCE_MS') && vpnSyncScript.includes('SWITCH_SETTLE_MS') &&
    vpnSyncScript.includes('ENDPOINT_COOLDOWN_MS'), 'vpn sync script emitted with gate constants');
  check(vpnSyncScript.includes('credentials') && vpnSyncScript.includes('no-store'),
    'vpn sync requests omit credentials and bypass cache');
  check(vpnSyncScript.includes('lastSyncedIp') && vpnSyncScript.includes('ipGeoCache'),
    'vpn sync implements session/local caches');
  check(!/setInterval\s*\(/.test(vpnSyncScript), 'vpn sync uses no setInterval timer');
}

const targetBundlePath = path.join(DIST, 'js', 'omega_target.min.js');
if (!fs.existsSync(targetBundlePath)) {
  problems.push('missing js/omega_target.min.js');
} else {
  const bundle = fs.readFileSync(targetBundlePath, 'utf8');
  for (const api of ['getSiteProxyRules', 'addSiteProxyRule', 'removeSiteProxyRule', 'updateSiteProxyRule', 'getSiteProxyProfiles']) {
    check(bundle.includes(api), 'bundle exposes ' + api);
  }
}

const leftover = path.join(DIST, '_locales', String(defaultLocale || ''), 'LC_MESSAGES');
check(!fs.existsSync(leftover), 'no raw LC_MESSAGES copied into dist');

if (problems.length > 0) {
  console.error('VALIDATE FAILED (' + problems.length + ' problem(s)):');
  for (const problem of problems) console.error(' - ' + problem);
  process.exit(1);
}

console.log('VALIDATE OK (' + TARGET + '): ' + checks.length + ' checks passed');
console.log('  manifest: MV' + manifest.manifest_version + ' ' + manifest.version + ' (' + manifest.name + ')');
console.log('  locales: ' + fs.readdirSync(path.join(DIST, '_locales')).length + ' (default ' + defaultLocale + ')');
console.log('  popup: ' + popup + ', options: ' + optionsPage);
