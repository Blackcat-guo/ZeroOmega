'use strict';

// C1（t8）：弹窗键盘快捷键的纯函数表 + 安装器。
// - KEYS：event.key（单字符）→ { action, group, help, index? }；帮助层与按键分发共用同一张表，避免漂移。
// - helpEntries()：按 ORDER 合并同一帮助键的按键（如 j/k、1-9），供 <dialog id="keyboard-help"> 渲染。
// - lookup(event)：输入框 / 可编辑区域 / 带 Ctrl·Alt·Meta 修饰的组合键一律不响应。
// UMD：浏览器挂到 window.ZeroOmegaPopupKeys；Node 测试可直接 require。
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ZeroOmegaPopupKeys = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  // 帮助层的显示顺序（按 action 首次出现的顺序分组）。
  var ORDER = ['direct', 'system', 'quick', 'external', 'move', 'addRule', 'tempRule', 'requestInfo', 'options', 'help'];

  var KEYS = {
    '0': { action: 'direct', group: 'profiles', help: 'popup_key_direct' },
    's': { action: 'system', group: 'profiles', help: 'popup_key_system' },
    'e': { action: 'external', group: 'profiles', help: 'popup_key_external' },
    'j': { action: 'move', step: 1, group: 'profiles', help: 'popup_key_move' },
    'k': { action: 'move', step: -1, group: 'profiles', help: 'popup_key_move' },
    'a': { action: 'addRule', group: 'rules', help: 'popup_key_addRule' },
    '+': { action: 'addRule', group: 'rules', help: 'popup_key_addRule' },
    '=': { action: 'addRule', group: 'rules', help: 'popup_key_addRule' },
    't': { action: 'tempRule', group: 'rules', help: 'popup_key_tempRule' },
    'r': { action: 'requestInfo', group: 'navigation', help: 'popup_key_requestInfo' },
    'o': { action: 'options', group: 'navigation', help: 'popup_key_options' },
    '?': { action: 'help', group: 'help', help: 'popup_key_help' },
    '/': { action: 'help', group: 'help', help: 'popup_key_help' }
  };

  for (var i = 1; i <= 9; i++) {
    KEYS[String(i)] = { action: 'quick', index: i, group: 'profiles', help: 'popup_key_quick' };
  }

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  function isEditable(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    var tag = String(target.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  // 规范化 event.key：字母统一小写（Shift+S 等同 s）；其余单字符原样返回。
  function normalizeKey(key) {
    if (typeof key !== 'string') return '';
    if (key.length === 1 && /[A-Za-z]/.test(key)) return key.toLowerCase();
    return key;
  }

  // 返回命中的按键项副本（含 key 字段）；不命中或应忽略时返回 null。
  function lookup(event) {
    if (!event) return null;
    if (event.ctrlKey || event.metaKey || event.altKey) return null;
    if (isEditable(event.target)) return null;
    var key = normalizeKey(event.key);
    if (!key || !hasOwn(KEYS, key)) return null;
    var entry = KEYS[key];
    var copy = { key: key, action: entry.action, group: entry.group, help: entry.help };
    if (entry.index != null) copy.index = entry.index;
    if (entry.step != null) copy.step = entry.step;
    return copy;
  }

  // 帮助层数据：[{ action, keys: ['j','k'], help, group }]，按 ORDER 顺序。
  function helpEntries() {
    var buckets = {};
    Object.keys(KEYS).forEach(function (key) {
      var entry = KEYS[key];
      var bucket = buckets[entry.help];
      if (!bucket) {
        bucket = buckets[entry.help] = { action: entry.action, keys: [], help: entry.help, group: entry.group };
      }
      bucket.keys.push(key);
    });
    var out = [];
    ORDER.forEach(function (action) {
      var seen = {};
      Object.keys(buckets).forEach(function (help) {
        var bucket = buckets[help];
        if (bucket.action !== action || seen[help]) return;
        seen[help] = true;
        // 数字键 1-9 在帮助层显示为连续范围提示 "1 – 9"（仍逐键列出全部 9 个）。
        out.push(bucket);
      });
    });
    return out;
  }

  // 在 doc 上安装 keydown 监听；onAction(entry, event) 由弹窗实现。返回卸载函数。
  function install(doc, onAction) {
    if (!doc || typeof doc.addEventListener !== 'function') return function () {};
    function onKeyDown(event) {
      var entry = lookup(event);
      if (!entry) return;
      if (typeof onAction === 'function') onAction(entry, event);
    }
    doc.addEventListener('keydown', onKeyDown);
    return function uninstall() { doc.removeEventListener('keydown', onKeyDown); };
  }

  return {
    KEYS: KEYS,
    ORDER: ORDER.slice(),
    normalizeKey: normalizeKey,
    isEditable: isEditable,
    lookup: lookup,
    helpEntries: helpEntries,
    install: install
  };
});
