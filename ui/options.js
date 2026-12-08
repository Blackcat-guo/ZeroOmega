'use strict';

// 站点代理白名单管理页：复用后台 Options 的 siteProxyRules API。
(function () {
  var doc = document;
  var state = { rules: [], profiles: [], editingId: null, busy: false };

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

  function normalizeSite(raw) {
    var value = String(raw || '').trim().toLowerCase();
    if (!value) return '';
    if (value.indexOf('://') >= 0) {
      try { value = new URL(value).hostname; } catch (error) { return ''; }
    } else {
      value = value.split('/')[0].split('?')[0].split('#')[0];
    }
    if (value.charAt(0) === '[') return value;
    return value.replace(/:\d+$/, '').replace(/^\.+/, '').replace(/\.+$/, '');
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

  function setMessage(text, tone) {
    var msg = $('form-msg');
    msg.textContent = text || '';
    msg.className = 'msg ' + (tone || '');
  }

  function renderProfiles() {
    var select = $('profile');
    select.textContent = '';
    state.profiles.forEach(function (profile) {
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name;
      if (profile.profileType) option.title = profile.profileType;
      select.appendChild(option);
    });
    if (state.profiles.some(function (profile) { return profile.name === 'direct'; })) {
      select.value = 'direct';
    } else if (state.profiles.length) {
      select.value = state.profiles[0].name;
    }
    select.disabled = state.profiles.length === 0;
  }

  function renderTable() {
    var tbody = $('rule-rows');
    tbody.textContent = '';
    state.rules.forEach(function (rule) {
      var row = doc.createElement('tr');

      var siteCell = doc.createElement('td');
      siteCell.className = 'site';
      siteCell.textContent = rule.site;
      row.appendChild(siteCell);

      var scopeCell = doc.createElement('td');
      scopeCell.textContent = rule.coverSubdomain ? '含子域名' : '仅本站';
      row.appendChild(scopeCell);

      var pathsCell = doc.createElement('td');
      pathsCell.className = 'paths';
      if (rule.paths && rule.paths.length) {
        var code = doc.createElement('code');
        code.textContent = rule.paths.join('、');
        pathsCell.appendChild(code);
      } else {
        pathsCell.textContent = '全部路径';
      }
      row.appendChild(pathsCell);

      var profileCell = doc.createElement('td');
      profileCell.textContent = rule.profileName;
      row.appendChild(profileCell);

      var actionCell = doc.createElement('td');
      actionCell.className = 'actions';
      var edit = doc.createElement('button');
      edit.type = 'button';
      edit.className = 'small';
      edit.textContent = '编辑';
      edit.setAttribute('data-action', 'edit');
      edit.setAttribute('data-id', rule.id);
      var remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'small danger';
      remove.textContent = '删除';
      remove.setAttribute('data-action', 'delete');
      remove.setAttribute('data-id', rule.id);
      actionCell.appendChild(edit);
      actionCell.appendChild(remove);
      row.appendChild(actionCell);

      tbody.appendChild(row);
    });
    $('empty').hidden = state.rules.length > 0;
    $('count').textContent = state.rules.length ? state.rules.length + ' 条规则' : '0 条规则';
  }

  async function reloadRules() {
    state.rules = (await send('getSiteProxyRules')) || [];
    renderTable();
  }

  function resetForm() {
    state.editingId = null;
    $('site').value = '';
    $('cover-subdomain').checked = false;
    $('paths').value = '';
    $('form-title').textContent = '添加规则';
    $('save').textContent = '添加规则';
    $('cancel').hidden = true;
  }

  function beginEdit(rule) {
    state.editingId = rule.id;
    $('site').value = rule.site;
    $('profile').value = rule.profileName;
    $('cover-subdomain').checked = rule.coverSubdomain === true;
    $('paths').value = (rule.paths || []).join('\n');
    $('form-title').textContent = '编辑规则';
    $('save').textContent = '保存修改';
    $('cancel').hidden = false;
    setMessage('正在编辑：' + rule.site, '');
    $('site').focus();
    $('site').select();
  }

  async function saveRule(event) {
    event.preventDefault();
    if (state.busy) return;
    var site = normalizeSite($('site').value);
    if (!site) {
      setMessage('请填写站点，例如 example.com', 'err');
      $('site').focus();
      return;
    }
    var profileName = $('profile').value;
    if (!profileName) {
      setMessage('没有可用的代理，请先在 ZeroOmega 中创建 profile。', 'err');
      return;
    }
    var payload = {
      site: site,
      coverSubdomain: $('cover-subdomain').checked,
      paths: parsePaths($('paths').value),
      profileName: profileName
    };

    state.busy = true;
    $('save').disabled = true;
    try {
      var editingId = state.editingId;
      if (editingId) {
        await send('updateSiteProxyRule', editingId, payload);
      } else {
        await send('addSiteProxyRule', payload);
      }
      await reloadRules();
      resetForm();
      setMessage('已保存：' + site + ' → ' + profileName, 'ok');
    } catch (error) {
      setMessage(error.message || '保存失败', 'err');
    } finally {
      state.busy = false;
      $('save').disabled = false;
    }
  }

  async function removeRule(id) {
    var rule = state.rules.filter(function (item) { return item.id === id; })[0];
    if (!rule) return;
    if (!confirm('删除规则：' + rule.site + ' → ' + rule.profileName + '？')) return;
    try {
      await send('removeSiteProxyRule', id);
      if (state.editingId === id) resetForm();
      await reloadRules();
      setMessage('已删除：' + rule.site, 'ok');
    } catch (error) {
      setMessage(error.message || '删除失败', 'err');
    }
  }

  async function init() {
    try {
      var results = await Promise.all([send('getSiteProxyRules'), send('getSiteProxyProfiles')]);
      state.rules = results[0] || [];
      state.profiles = results[1] || [];
      renderProfiles();
      renderTable();
    } catch (error) {
      setMessage(error.message || '读取配置失败，请打开 ZeroOmega 后台后重试。', 'err');
    }
  }

  doc.addEventListener('DOMContentLoaded', function () {
    $('rule-form').addEventListener('submit', saveRule);
    $('cancel').addEventListener('click', function () {
      resetForm();
      setMessage('已取消编辑', '');
    });
    $('rule-rows').addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-action]') : null;
      if (!button) return;
      var id = button.getAttribute('data-id');
      if (button.getAttribute('data-action') === 'edit') {
        var rule = state.rules.filter(function (item) { return item.id === id; })[0];
        if (rule) beginEdit(rule);
      } else {
        removeRule(id);
      }
    });
    init();
  });
})();
