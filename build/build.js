'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const TARGET = process.env.TARGET || process.argv[2] || 'firefox';
const DIST = path.join(ROOT, TARGET === 'chrome' ? 'dist-chrome' : 'dist');
const ZD = process.env.ZERO_DEPENDENCIES || path.join(ROOT, 'vendor/zero-dependencies');
const { buildLocales } = require('./locales');

function rmrf(p){ if(fs.existsSync(p)) fs.rmSync(p, {recursive:true, force:true}); }
function mkdirp(p){ fs.mkdirSync(p, {recursive:true}); }
function copyDir(src, dst){ mkdirp(dst); for(const e of fs.readdirSync(src,{withFileTypes:true})){ const s=path.join(src,e.name), d=path.join(dst,e.name); if(e.isDirectory()) copyDir(s,d); else fs.copyFileSync(s,d);} }
function copyFile(src,dst){ mkdirp(path.dirname(dst)); fs.copyFileSync(src,dst); }
// T11：可选的新模块（并行开发中可能尚未落地）。存在则复制到指定 dist 相对路径；
// 缺失时打印警告但不使构建失败，便于跨包集成时先验证其余产物。
function copyIfExists(relSrc, relDst){
  const src = path.join(ROOT, relSrc);
  if(!fs.existsSync(src)){ console.warn('WARN missing (skipped): ' + relSrc); return false; }
  copyFile(src, path.join(DIST, relDst));
  return true;
}

// ---------- 1. 清理 ----------
rmrf(DIST); mkdirp(DIST);

// ---------- 2. 编译扩展 coffee ----------
const coffee = require('coffee-script');
const extCoffeeDir = path.join(SRC,'omega-target-chromium-extension/src/coffee');
const jsDir = path.join(DIST,'js');
mkdirp(jsDir);
const compile = (coffeePath, outName) => {
  const src = fs.readFileSync(coffeePath,'utf8');
  const js = coffee.compile(src, { filename: coffeePath });
  fs.writeFileSync(path.join(jsDir, outName), js);
  console.log('compiled', outName);
};
compile(path.join(extCoffeeDir,'background_preload.coffee'), 'background_preload.js');
compile(path.join(extCoffeeDir,'omega_debug.coffee'), 'omega_debug.js');
// v2：chrome.debugger 引擎级时区已彻底移除（不再编译 geo_debugger.coffee）。
// P3-GEO-02：VPN 同步（公网 IP / 地理定位 / 九步闸门）；独立编译，由 x-background.js 在 background.js 前加载。
compile(path.join(extCoffeeDir,'vpn_sync.coffee'), 'vpn_sync.js');
// T11（GEO F1/F2）：已打开标签页热更新广播 + 一次性精度节拍钟；x-background.js 在 background.js 前加载。
compile(path.join(extCoffeeDir,'geo_fanout.coffee'), 'geo_fanout.js');
compile(path.join(extCoffeeDir,'background.coffee'), 'background.js');
compile(path.join(extCoffeeDir,'log_error.coffee'), 'log_error.js');

// ---------- 3. browserify 三 bundle ----------
const browserify = require('browserify');
function buildBundle(pkgDir, entry, aliasName, standalone, outName) {
  return new Promise((resolve, reject) => {
    const entryAbs = path.join(pkgDir, entry);
    const b = browserify({
      entries: [entryAbs],
      extensions: ['.coffee'],
      standalone: standalone,
      browserField: true,
    });
    b.transform('coffeeify');
    b.bundle((err, buf) => {
      if (err) { reject(err); return; }
      fs.writeFileSync(path.join(jsDir, outName), buf);
      console.log('bundled', outName, (buf.length/1024).toFixed(0)+'KB');
      resolve();
    });
  });
}

(async () => {
  try {
    await buildBundle(path.join(SRC,'omega-pac'), 'index.coffee', 'OmegaPac', 'OmegaPac', 'omega_pac.min.js');
    await buildBundle(path.join(SRC,'omega-target'), 'index.coffee', 'OmegaTarget', 'OmegaTarget', 'omega_target.min.js');
    await buildBundle(path.join(SRC,'omega-target-chromium-extension'), 'index.coffee', 'OmegaTargetChromium', 'OmegaTargetChromium', 'omega_target_chromium_extension.min.js');

    // ---------- 4. overlay ----------
    const overlay = path.join(SRC,'omega-target-chromium-extension/overlay');
    for (const f of ['x-background.js','localstorage-polyfill.js','indexedDB.js','log.js','popup-iframe.html','popup-iframe.js']) {
      copyFile(path.join(overlay,f), path.join(DIST,f));
    }
    // manifest
    const manifestFile = TARGET === 'chrome' ? 'manifest-chrome.json' : 'manifest-firefox.json';
    const mf = JSON.parse(fs.readFileSync(path.join(overlay, manifestFile),'utf8'));
    mf.permissions = (mf.permissions||[]).filter(p => p !== 'downloads');
    fs.writeFileSync(path.join(DIST,'manifest.json'), JSON.stringify(mf, null, 2));

    // ---------- 5. zero-dependencies lib ----------
    const libDst = path.join(DIST,'lib','zero-dependencies');
    for (const d of ['compare-versions','idb-keyval','moment','csso','fake-indexeddb','iframeResizer']) {
      copyDir(path.join(ZD,d), path.join(libDst,d));
    }
    // script.js 桩：overlay/popup-iframe.html 引用的是 ./lib/script.js/script.min.js，
    // 旧版写到 lib/zero-dependencies 下会 404 导致 `$script is not defined`。
    mkdirp(path.join(DIST,'lib','script.js'));
    fs.writeFileSync(path.join(DIST,'lib','script.js','script.min.js'),
      "window.\$script=function(src,id,cb){var s=document.createElement('script');s.src=src;if(id)s.id=id;s.onload=function(){cb&&cb();};document.body.appendChild(s);};\n");

    // ---------- 6. 图标 ----------
    copyDir(path.join(ROOT,'src/omega-web-icons'), path.join(DIST,'img/icons'));

    // ---------- 7. _locales（PO -> messages.json） ----------
    const localeReport = buildLocales(path.join(SRC,'omega-locales'), path.join(DIST,'_locales'));
    console.log('locales', localeReport.join(' '));

    // ---------- 8. UI ----------
    copyFile(path.join(ROOT,'ui/popup.html'), path.join(DIST,'popup/index.html'));
    copyFile(path.join(ROOT,'ui/popup.js'), path.join(DIST,'popup/js/popup.js'));
    // T11（t8/C 包）：弹窗键盘快捷键纯函数表；popup.html 以 js/popup_keys.js 加载（仅 dist 下解析）。
    copyIfExists('ui/popup_keys.js', 'popup/js/popup_keys.js');
    // P3-X01：界面国际化（i18n）字典；选项页加载 js/i18n.js，弹窗加载 popup/js/i18n.js（同一份源码）。
    copyFile(path.join(ROOT,'ui/i18n.js'), path.join(DIST,'js/i18n.js'));
    copyFile(path.join(ROOT,'ui/i18n.js'), path.join(DIST,'popup/js/i18n.js'));
    // P1-ZO-10 / P1-ZO-11：右键菜单打开的独立页面（路径与 background_preload 菜单 URL 对齐）
    copyFile(path.join(ROOT,'ui/network.html'), path.join(DIST,'popup/network/index.html'));
    copyFile(path.join(ROOT,'ui/network.js'), path.join(DIST,'popup/network/js/network.js'));
    copyFile(path.join(ROOT,'ui/temp_rules.html'), path.join(DIST,'popup/temp_rules/index.html'));
    copyFile(path.join(ROOT,'ui/temp_rules.js'), path.join(DIST,'popup/temp_rules/js/temp_rules.js'));
    copyFile(path.join(ROOT,'ui/options.html'), path.join(DIST,'options.html'));
    copyFile(path.join(ROOT,'ui/options.js'), path.join(DIST,'options.js'));
    // T11（W1 自动切换规则集导入）：纯函数解析/导出模块（options.html 以 rule-import.js 加载；后台 options 也 require 同一份源码）。
    copyIfExists('ui/rule-import.js', 'rule-import.js');
    // P2-GEO-04：选项页城市搜索（Nominatim 客户端 + 结果 UI），由 options.html 在 options.js 之前加载
    copyFile(path.join(ROOT,'ui/geospoof-search.js'), path.join(DIST,'geospoof-search.js'));
    // T11（GEO F1/G3）：时区→语言映射表、令牌分类模块（由内容脚本清单按顺序先行加载）。
    copyFile(path.join(ROOT,'ui/geospoof-locale-map.js'), path.join(DIST,'geospoof-locale-map.js'));
    copyIfExists('ui/geospoof-tokens.js', 'geospoof-tokens.js');
    copyFile(path.join(ROOT,'ui/geospoof-content.js'), path.join(DIST,'geospoof-content.js'));
    // T11（GEO G4）：站点组 / 外链列表纯函数模块（后台模块 require 源码；dist 副本供选项页/诊断页直接加载）。
    copyIfExists('ui/geospoof-sitegroups.js', 'geospoof-sitegroups.js');
    copyIfExists('ui/geospoof-listformats.js', 'geospoof-listformats.js');
    // P3-GEO-01：精度纯函数模块（background import 与测试直接使用）；页面主世界脚本在构建时内联同一份源码。
    copyFile(path.join(ROOT,'ui/geospoof-precision.js'), path.join(DIST,'geospoof-precision.js'));
    // T11（GEO G3）：IANA 时区纯函数模块；同样内联进 geospoof-page.js（页面前缀顺序：precision → tz → page）。
    copyIfExists('ui/geospoof-tz.js', 'geospoof-tz.js');
    copyFile(path.join(ROOT,'ui/geospoof-worker-relay.js'), path.join(DIST,'geospoof-worker-relay.js'));
    const inlinePart = (rel) => {
      const p = path.join(ROOT, rel);
      return fs.existsSync(p) ? fs.readFileSync(p,'utf8') + '\n' : '';
    };
    fs.writeFileSync(path.join(DIST,'geospoof-page.js'),
      inlinePart('ui/geospoof-precision.js') +
      inlinePart('ui/geospoof-tz.js') +
      inlinePart('ui/geospoof-page.js'));

    console.log('\nBUILD OK (' + TARGET + ') ->', DIST);
  } catch (e) {
    console.error('BUILD FAILED:', e && e.message);
    console.error(e && e.stack);
    process.exit(1);
  }
})();
