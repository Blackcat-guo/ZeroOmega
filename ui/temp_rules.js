'use strict';

// P1-ZO-11：临时规则管理器页面。
// 通过 getTempRules 读取当前会话的临时规则并渲染；删除调用 addTempRule(domain, profileName, -1)。
(function () {
  var doc = document;
  var state = { rules: [], busy: false, loaded: false };

  function $(id) { return doc.getElementById(id); }

  function setStatus(text, tone) {
    var status = $('status');
    if (!status) return;
    status.textContent = text || '';
    status.className = 'status' + (tone ? ' ' + tone : '');
  }

  function send(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage({ method: method, args: args }, function (response) {
          var lastError = chrome.runtime.lastError;
          if (lastError) return reject(new Error(lastError.message));
          if (!response) return reject(new Error('后台没有响应'));
          if (response.error) {
            var error = new Error(response.error.message || response.error.reason || '操作失败');
            if (response.error.name) error.name = response.error.name;
            return reject(error);
          }
          resolve(response.result);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  // C3（t15）：从规则对象提取 pattern 或条件摘要；后台未给出条件时返回 ''（渲染为 "—"）。
  function patternOf(item) {
    if (!item || typeof item !== 'object') return '';
    if (typeof item.pattern === 'string' && item.pattern) return item.pattern;
    if (typeof item.pattern === 'string' && item.pattern === '' && item.conditionType) return String(item.conditionType);
    var condition = item.condition;
    if (typeof condition === 'string' && condition) return condition;
    if (condition && typeof condition === 'object') {
      var type = condition.conditionType ? String(condition.conditionType) : '';
      var pattern = typeof condition.pattern === 'string' ? condition.pattern : '';
      if (type && pattern) return type + ' · ' + pattern;
      if (pattern) return pattern;
      if (type) return type;
      // 其它条件类型（如 HostRegexCondition 等）直接摘要其 pattern/invert 之外的键。
      var keys = Object.keys(condition);
      if (keys.length) {
        try { return JSON.stringify(condition); } catch (e) { return ''; }
      }
    }
    if (item.conditionType) return String(item.conditionType);
    return '';
  }

  // 后台返回的 _tempProfileRules 是 {domain: {condition, profileName, ...}}；
  // 同时兼容数组形式，便于测试与其他实现。
  function normalizeRules(raw) {
    var rules = [];
    if (Array.isArray(raw)) {
      raw.forEach(function (item) {
        if (!item || typeof item !== 'object') return;
        var domain = item.domain || item.host ||
          (item.condition && item.condition.pattern) || '';
        if (!domain) return;
        rules.push({
          domain: String(domain),
          profileName: item.profileName ? String(item.profileName) : '',
          pattern: patternOf(item)
        });
      });
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function (domain) {
        var item = raw[domain];
        if (!item || typeof item !== 'object') return;
        rules.push({
          domain: String(domain),
          profileName: item.profileName ? String(item.profileName) : '',
          pattern: patternOf(item)
        });
      });
    }
    rules.sort(function (a, b) { return a.domain.localeCompare(b.domain); });
    return rules;
  }

  function render() {
    var list = $('rules');
    list.textContent = '';
    state.rules.forEach(function (rule) {
      var li = doc.createElement('li');
      li.className = 'rule';
      li.setAttribute('data-domain', rule.domain);

      var main = doc.createElement('div');
      main.className = 'rule-main';
      var domain = doc.createElement('strong');
      domain.className = 'rule-domain';
      domain.textContent = rule.domain;
      main.appendChild(domain);
      var meta = doc.createElement('span');
      meta.className = 'rule-meta';
      meta.appendChild(doc.createTextNode('代理：'));
      var profile = doc.createElement('strong');
      profile.className = 'rule-profile';
      profile.textContent = rule.profileName || '未指定';
      meta.appendChild(profile);
      // C3（t15）：Pattern 列 / 条件摘要（后台 getTempRules 的 condition.pattern）。
      var meta2 = doc.createElement('span');
      meta2.className = 'rule-meta rule-pattern-row';
      meta2.appendChild(doc.createTextNode('Pattern：'));
      var pattern = doc.createElement('code');
      pattern.className = 'rule-pattern';
      pattern.textContent = rule.pattern || '—';
      if (rule.pattern) pattern.title = rule.pattern;
      meta2.appendChild(pattern);
      main.appendChild(meta);
      main.appendChild(meta2);
      li.appendChild(main);

      var remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'danger small';
      remove.setAttribute('data-action', 'delete-temp-rule');
      remove.setAttribute('data-domain', rule.domain);
      remove.textContent = '删除';
      remove.disabled = state.busy;
      li.appendChild(remove);

      list.appendChild(li);
    });
    var count = $('count');
    if (count) count.textContent = state.rules.length ? state.rules.length + ' 条' : '';
    var empty = $('empty');
    if (empty) empty.hidden = !state.loaded || state.rules.length > 0;
    var clearAll = $('clear-all-temp');
    if (clearAll) clearAll.disabled = state.busy || !state.loaded || state.rules.length === 0;
  }

  async function load() {
    if (state.busy) return;
    setStatus('正在读取临时规则…', '');
    try {
      var raw = await send('getTempRules');
      state.rules = normalizeRules(raw);
      state.loaded = true;
      setStatus('', '');
    } catch (error) {
      state.loaded = true;
      setStatus('读取临时规则失败：' + ((error && error.message) || '未知错误'), 'err');
    }
    render();
  }

  async function removeRule(domain, profileName) {
    if (state.busy || !domain) return;
    state.busy = true;
    render();
    setStatus('正在删除临时规则…', '');
    try {
      // -1 表示强制删除临时规则。数据层 addTempRule 会先用 byName(profileName)
      // 解析情景模式，因此这里必须传该规则当前的情景模式名，而不是 null。
      await send('addTempRule', domain, profileName || null, -1);
      state.rules = state.rules.filter(function (rule) { return rule.domain !== domain; });
      setStatus('已删除临时规则：' + domain, 'ok');
    } catch (error) {
      setStatus('删除临时规则失败：' + ((error && error.message) || '未知错误'), 'err');
    } finally {
      state.busy = false;
      render();
    }
  }

  // C3（t15）：是否后台不认识 clearTempRules（A1 尚未提供时退回逐条删除）。
  function isNoSuchMethod(error) {
    if (!error) return false;
    var text = String(error.message || '') + ' ' + String(error.name || '');
    return /noSuchMethod|no such method|not a function|is not a function|undefined/i.test(text);
  }

  // 逐条删除回退：对每条规则调用 addTempRule(domain, profileName, -1)。
  // 返回 {removed: [domain...], failed: [{domain, message}...]}。
  async function removeEveryRule(rules) {
    var removed = [];
    var failed = [];
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      try {
        await send('addTempRule', rule.domain, rule.profileName || null, -1);
        removed.push(rule.domain);
        state.rules = state.rules.filter(function (item) { return item.domain !== rule.domain; });
        render();
      } catch (error) {
        failed.push({ domain: rule.domain, message: (error && error.message) || '未知错误' });
      }
    }
    return { removed: removed, failed: failed };
  }

  // 清空全部临时规则：二次确认 → 优先 send('clearTempRules')（A1 后台方法）；
  // 若后台返回 noSuchMethod（该方法尚未上线），退回现有逐条 addTempRule(...,-1) 删除。
  async function clearAllRules() {
    if (state.busy) return;
    var targets = state.rules.slice();
    if (!targets.length) {
      setStatus('当前没有临时规则。', '');
      return;
    }
    var question = '确定要清空全部 ' + targets.length + ' 条临时规则吗？此操作不可撤销。';
    if (typeof confirm === 'function') {
      var confirmed = false;
      try { confirmed = confirm(question); } catch (e) { confirmed = false; }
      if (!confirmed) {
        setStatus('已取消清空临时规则。', '');
        return;
      }
    }
    state.busy = true;
    render();
    setStatus('正在清空全部临时规则…', '');
    try {
      var removed = [];
      var failed = [];
      var batchOk = false;
      try {
        var result = await send('clearTempRules');
        batchOk = true;
        removed = result && Array.isArray(result.removed)
          ? result.removed.slice()
          : targets.map(function (rule) { return rule.domain; });
        state.rules = [];
      } catch (error) {
        if (!isNoSuchMethod(error)) throw error;
        // 回退路径：逐条删除。
        var fallback = await removeEveryRule(targets);
        removed = fallback.removed;
        failed = fallback.failed;
      }
      render();
      if (failed.length) {
        setStatus('已清空 ' + removed.length + ' 条临时规则，' + failed.length + ' 条删除失败：' +
          failed.map(function (item) { return item.domain + '（' + item.message + '）'; }).join('、'), 'err');
      } else {
        setStatus('已清空全部临时规则（' + removed.length + ' 条）', 'ok');
      }
    } catch (error) {
      setStatus('清空临时规则失败：' + ((error && error.message) || '未知错误'), 'err');
    } finally {
      state.busy = false;
      render();
    }
  }

  // C4（t16）：静态文案按浏览器语言应用 i18n；读到用户 uiLanguage 设置后再覆盖。
  function applyPageLanguage() {
    var lib = (typeof window !== 'undefined' && (window.ZeroOmegaI18n || window.OmegaI18n)) ||
      (typeof globalThis !== 'undefined' && (globalThis.ZeroOmegaI18n || globalThis.OmegaI18n)) || null;
    if (!lib || !doc) return;
    var nav = (typeof navigator !== 'undefined' && navigator) || {};
    var browserLanguage = (nav.languages && nav.languages[0]) || nav.language || '';
    try {
      lib.apply(doc, lib.resolveLanguage('', browserLanguage));
    } catch (error) { /* i18n 失败不影响页面功能 */ }
    try {
      var pending = send('getGeneralSettings');
      if (pending && typeof pending.then === 'function') {
        pending.then(function (settings) {
          var setting = settings && typeof settings.uiLanguage === 'string' ? settings.uiLanguage : '';
          if (setting) lib.apply(doc, lib.resolveLanguage(setting, browserLanguage));
        }).catch(function () {});
      }
    } catch (error) { /* 后台不可用时保持浏览器语言 */ }
  }

  function init() {
    applyPageLanguage();
    var refresh = $('refresh');
    if (refresh) refresh.addEventListener('click', function () { load(); });
    var clearAll = $('clear-all-temp');
    if (clearAll) clearAll.addEventListener('click', function () { clearAllRules(); });
    var list = $('rules');
    if (list) {
      list.addEventListener('click', function (event) {
        var target = event.target;
        var button = target && target.closest ? target.closest('button[data-action="delete-temp-rule"]') : null;
        if (!button) return;
        var domain = button.getAttribute('data-domain');
        var rule = state.rules.filter(function (item) { return item.domain === domain; })[0];
        if (rule) removeRule(rule.domain, rule.profileName);
      });
    }
    load();
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
