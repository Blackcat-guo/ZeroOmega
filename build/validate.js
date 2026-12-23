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
