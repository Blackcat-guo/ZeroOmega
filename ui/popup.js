'use strict';

// 站点代理弹窗：读取当前标签页，调用后台 Options 的 siteProxyRules API。
(function () {
  var doc = document;
  var state = { host: '', path: '', rules: [], profiles: [], busy: false };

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
    $('add').disabled = true;
    try {
      await send('addSiteProxyRule', rule);
      $('paths').value = '';
      await reloadRules();
      showToast('已添加：' + rule.site + ' → ' + profileName, 'ok');
    } catch (error) {
      showToast(error.message || '添加失败', 'err');
    } finally {
      state.busy = false;
      $('add').disabled = false;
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

  async function init() {
    var tab;
    try {
      tab = await queryActiveTab();
    } catch (error) {
      showToast(error.message || '无法读取当前标签页', 'err');
      $('site-host').textContent = '当前页面';
      $('unsupported').hidden = false;
      return;
    }

    var url = null;
    try { url = new URL(tab.url || ''); } catch (error) { url = null; }
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      // 非 http(s) 页面（chrome://、扩展页等）没有可代理的站点，不把内部 hostname 当站点展示。
      $('site-host').textContent = '当前页面';
      $('unsupported').hidden = false;
      return;
    }

    state.host = url.hostname.toLowerCase();
    state.path = url.pathname || '/';
    $('site-host').textContent = state.host;
    $('site-path').textContent = state.path;
    $('subdomain-hint').textContent = '*.' + state.host;

    try {
      var results = await Promise.all([send('getSiteProxyRules'), send('getSiteProxyProfiles')]);
      state.rules = results[0] || [];
      state.profiles = results[1] || [];
      renderProfiles(preferredProfile());
      renderRules();
      $('workspace').hidden = false;
    } catch (error) {
      showToast(error.message || '读取站点代理配置失败', 'err');
      $('workspace').hidden = false;
    }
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
    init();
  });
})();
