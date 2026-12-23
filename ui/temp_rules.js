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
        rules.push({ domain: String(domain), profileName: item.profileName ? String(item.profileName) : '' });
      });
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function (domain) {
        var item = raw[domain];
        if (!item || typeof item !== 'object') return;
        rules.push({
          domain: String(domain),
          profileName: item.profileName ? String(item.profileName) : ''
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
      main.appendChild(meta);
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

  function init() {
    var refresh = $('refresh');
    if (refresh) refresh.addEventListener('click', function () { load(); });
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
