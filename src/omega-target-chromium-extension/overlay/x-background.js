import zeroLocalStorage from "./localstorage-polyfill.js"
import ZeroIndexedDBFactory from './indexedDB.js'

import "./lib/zero-dependencies/compare-versions/compare-versions.js"
import "./js/background_preload.js"
import "./lib/zero-dependencies/idb-keyval/idb-keyval.js"
import "./lib/zero-dependencies/moment/moment-with-locales.js"
import "./lib/zero-dependencies/csso/csso.js"
import './log.js'
import "./js/log_error.js"
//import "./log.js"
//import "./lib/FileSaver/FileSaver.min.js"
import "./js/omega_debug.js"
// v2：不再加载 chrome.debugger 引擎级时区控制器（已彻底移除），只保留注入层时区伪装。
// P3-GEO-01：精度与位置随机化纯函数模块（供 background 的一次性换点闹钟使用）。
import "./geospoof-precision.js"
// P3-GEO-02：VPN 同步（必须在 background.js 之前加载；只用事件/一次性闸门，无 setInterval）。
import "./js/vpn_sync.js"
// T11（GEO F1/F2）：已打开标签页热更新广播 + 一次性精度节拍钟；须在 background.js 之前加载。
import "./js/geo_fanout.js"
import "./js/omega_pac.min.js"
import "./js/omega_target.min.js"
import "./js/omega_target_chromium_extension.min.js"
import "./img/icons/draw_omega.js"
import "./js/background.js" // zeroBackground

/**
 * author: suziwen1@gmail.com
 **/

const isFirefox = !!globalThis.localStorage

// 弹窗入口统一用自包含的单页 popup/index.html：旧 popup-iframe 依赖已被移除的 $script 加载器，
// 且多一层 iframe 会带来高度/错误上报问题。
globalThis.POPUPHTMLURL = './popup/index.html'
//if android, (eg. edge canary for android), use default popup/index.html
//https://github.com/zero-peak/ZeroOmega/issues/93
if (globalThis.navigator && /Android/i.test(globalThis.navigator.userAgent)){
  globalThis.POPUPHTMLURL = './popup/index.html'
}

// keepAlive 定时器已移除：它每 25 秒唤醒一次 Service Worker，
// 让扩展常驻内存，占用明显。MV3 的 Service Worker 会按事件自动唤醒，
// 顶层的 onMessage/tabs 监听器照常工作，不需要人为保活。

function detectPrivateMode(cb) {
  var db, tempMode,on, off;
  on = cb.bind(null, true);
  off = cb.bind(null, false);
  if (isFirefox) {
    // in private mode, localStorage will be erased when browser restart
    tempMode = localStorage.getItem('zeroOmega.isPrivateMode')
    if (tempMode) {
      tempMode == 'true' ? on() : off()
    } else {
      db = indexedDB.open("zeroOmega-test"), db.onerror = on, db.onsuccess = off
    }
  } else {
    off()
  }
}

detectPrivateMode(function (isPrivateMode) {
  if (isFirefox) {
    localStorage.setItem('zeroOmega.isPrivateMode', isPrivateMode ? 'true' : 'false')
  }

  if (isPrivateMode && isFirefox) {
    // fake indexedDB
    ZeroIndexedDBFactory()
  }
  const zeroStorage = isFirefox ? localStorage : zeroLocalStorage
  globalThis.zeroBackground(zeroStorage)
  console.log('is private mode: ' + isPrivateMode)
})
