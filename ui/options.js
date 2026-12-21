'use strict';

// 站点代理白名单管理页：复用后台 Options 的 siteProxyRules API。
(function () {
  var doc = document;
  var state = { rules: [], profiles: [], editingId: null, busy: false, enabled: true, filter: '' };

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

  function currentRules() {
    var term = state.filter.trim().toLowerCase();
    if (!term) return state.rules;
    return state.rules.filter(function (rule) {
      var paths = (rule.paths || []).join(' ');
      return (rule.site + ' ' + rule.profileName + ' ' + paths).toLowerCase().indexOf(term) >= 0;
    });
  }

  function renderTable() {
    var tbody = $('rule-rows');
    var rows = currentRules();
    tbody.textContent = '';
    rows.forEach(function (rule) {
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
    var empty = $('empty');
    if (state.rules.length === 0) {
      empty.textContent = '还没有规则。在上方添加第一条站点代理规则。';
    } else {
      empty.textContent = '没有匹配的规则。';
    }
    empty.hidden = rows.length > 0;
    if (state.filter.trim() && state.rules.length) {
      $('count').textContent = rows.length + ' / ' + state.rules.length + ' 条规则';
    } else {
      $('count').textContent = state.rules.length ? state.rules.length + ' 条规则' : '0 条规则';
    }
  }

  async function reloadRules() {
    state.rules = (await send('getSiteProxyRules')) || [];
    renderTable();
  }

  // 规则也可能被弹窗或另一个选项页改动，监听存储变化后同步视图。
  function watchExternalChanges() {
    if (!chrome.storage || !chrome.storage.onChanged) return;
    chrome.storage.onChanged.addListener(function (changes) {
      if (changes.siteProxyRules) {
        state.rules = (changes.siteProxyRules.newValue || []);
        renderTable();
      }
      if (changes.siteProxyEnabled) {
        state.enabled = changes.siteProxyEnabled.newValue !== false;
        $('site-proxy-enabled').checked = state.enabled;
      }
      if (changes.siteProxySubresourceEnabled) {
        $('subresource-enabled').checked = changes.siteProxySubresourceEnabled.newValue !== false;
      }
      if (changes['+direct'] || changes['+system'] || changes.profiles) {
        send('getSiteProxyProfiles').then(function (profiles) {
          state.profiles = profiles || [];
          renderProfiles();
        }).catch(function () {});
      }
    });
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

  function setStatus(id, text, tone) {
    var el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg ' + (tone || '');
  }

  async function toggleEnabled() {
    var input = $('site-proxy-enabled');
    var enabled = input.checked;
    try {
      state.enabled = (await send('setSiteProxyEnabled', enabled)) !== false;
      input.checked = state.enabled;
      setStatus('enabled-msg', state.enabled ? '已启用站点代理白名单' : '已关闭，所有站点走默认代理链', 'ok');
    } catch (error) {
      input.checked = !enabled;
      setStatus('enabled-msg', error.message || '切换失败', 'err');
    }
  }

  function exportRules() {
    $('backup').value = JSON.stringify(state.rules, null, 2);
    setStatus('backup-msg', '已生成 JSON，可复制保存。', 'ok');
  }

  function copyRules() {
    var text = $('backup').value.trim();
    if (!text) {
      setStatus('backup-msg', '先点「导出」或粘贴 JSON。', 'err');
      return;
    }
    var done = function () { setStatus('backup-msg', '已复制到剪贴板。', 'ok'); };
    var fallback = function () {
      $('backup').focus();
      $('backup').select();
      try {
        if (doc.execCommand('copy')) return done();
      } catch (error) { /* ignore */ }
      setStatus('backup-msg', '复制失败，请手动全选复制。', 'err');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  async function importRules() {
    var text = $('backup').value.trim();
    if (!text) {
      setStatus('backup-msg', '先粘贴要导入的 JSON。', 'err');
      return;
    }
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      setStatus('backup-msg', 'JSON 解析失败：' + error.message, 'err');
      return;
    }
    if (!Array.isArray(parsed)) {
      setStatus('backup-msg', 'JSON 必须是规则数组。', 'err');
      return;
    }
    var added = 0;
    var skipped = 0;
    var existing = {};
    state.rules.forEach(function (rule) {
      existing[rule.site + '|' + (rule.coverSubdomain ? '1' : '0') + '|' + (rule.paths || []).join(',') + '|' + rule.profileName] = true;
    });
    for (var i = 0; i < parsed.length; i++) {
      var item = parsed[i] || {};
      var site = normalizeSite(item.site);
      var profileName = String(item.profileName || '').trim();
      if (!site || !profileName) { skipped++; continue; }
      var cover = item.coverSubdomain === true;
      var paths = parsePaths(Array.isArray(item.paths) ? item.paths.join(' ') : item.paths);
      var key = site + '|' + (cover ? '1' : '0') + '|' + paths.join(',') + '|' + profileName;
      if (existing[key]) { skipped++; continue; }
      try {
        await send('addSiteProxyRule', {
          site: site,
          coverSubdomain: cover,
          paths: paths,
          profileName: profileName
        });
        existing[key] = true;
        added++;
      } catch (error) {
        skipped++;
      }
    }
    await reloadRules();
    setStatus('backup-msg', '导入完成：新增 ' + added + ' 条，跳过 ' + skipped + ' 条。', added ? 'ok' : 'err');
  }

  async function addPreset(name, scheme, port) {
    if (state.profiles.some(function (profile) { return profile.name === name; })) {
      setStatus('preset-msg', '已存在：' + name, 'err');
      return;
    }
    try {
      await send('addProfile', {
        name: name,
        profileType: 'FixedProfile',
        color: '#7fb2f0',
        fallbackProxy: { scheme: scheme, host: '127.0.0.1', port: port }
      });
      state.profiles = (await send('getSiteProxyProfiles')) || [];
      renderProfiles();
      $('profile').value = name;
      setStatus('preset-msg', '已添加 ' + name + '，可在目标代理中选择。', 'ok');
    } catch (error) {
      setStatus('preset-msg', error.message || '添加失败', 'err');
    }
  }

  async function toggleSubresource() {
    var input = $('subresource-enabled');
    var enabled = input.checked;
    try {
      var result = await send('setSiteProxySubresourceEnabled', enabled);
      input.checked = result !== false;
      setStatus('subresource-msg', input.checked ? '已开启：页面引用的第三方资源自动沿用该页面命中的代理' : '已关闭：子资源按自身域名重新匹配规则', 'ok');
    } catch (error) {
      input.checked = !enabled;
      setStatus('subresource-msg', error.message || '切换失败', 'err');
    }
  }

  function fillGeoSpoof(cfg) {
    cfg = cfg || {};
    $('geo-enabled').checked = cfg.enabled === true;
    $('geo-lat').value = cfg.lat != null ? cfg.lat : 0;
    $('geo-lng').value = cfg.lng != null ? cfg.lng : 0;
    $('geo-accuracy').value = cfg.accuracy != null ? cfg.accuracy : 10;
    $('geo-timezone').value = cfg.tzOffset != null ? cfg.tzOffset : 0;
  }

  async function loadGeoSpoof() {
    try {
      fillGeoSpoof(await send('getGeoSpoofConfig'));
    } catch (error) {
      setStatus('geo-msg', error.message || '读取位置设置失败', 'err');
    }
  }

  async function saveGeoSpoof() {
    var payload = {
      enabled: $('geo-enabled').checked,
      lat: Number($('geo-lat').value),
      lng: Number($('geo-lng').value),
      accuracy: Number($('geo-accuracy').value),
      tzOffset: Number($('geo-timezone').value)
    };
    try {
      var saved = await send('setGeoSpoofConfig', payload);
      fillGeoSpoof(saved);
      setStatus('geo-msg', saved.enabled ? '已保存并启用位置与时区伪装' : '已保存（未启用）', 'ok');
    } catch (error) {
      setStatus('geo-msg', error.message || '保存失败', 'err');
    }
  }

  async function clearGeoSpoof() {
    try {
      fillGeoSpoof(await send('setGeoSpoofConfig', { enabled: false, lat: 0, lng: 0, accuracy: 10, tzOffset: 0 }));
      setStatus('geo-msg', '已清除并关闭伪装', 'ok');
    } catch (error) {
      setStatus('geo-msg', error.message || '清除失败', 'err');
    }
  }

  async function init() {
    try {
      var results = await Promise.all([
        send('getSiteProxyRules'),
        send('getSiteProxyProfiles'),
        send('getSiteProxyEnabled'),
        send('getSiteProxySubresourceEnabled')
      ]);
      state.rules = results[0] || [];
      state.profiles = results[1] || [];
      state.enabled = results[2] !== false;
      $('site-proxy-enabled').checked = state.enabled;
      $('subresource-enabled').checked = results[3] !== false;
      renderProfiles();
      renderTable();
      watchExternalChanges();
      await loadGeoSpoof();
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
    $('search').addEventListener('input', function () {
      state.filter = this.value;
      renderTable();
    });
    $('site-proxy-enabled').addEventListener('change', toggleEnabled);
    $('subresource-enabled').addEventListener('change', toggleSubresource);
    $('geo-save').addEventListener('click', saveGeoSpoof);
    $('geo-clear').addEventListener('click', clearGeoSpoof);
    $('geo-enabled').addEventListener('change', saveGeoSpoof);
    $('export-rules').addEventListener('click', exportRules);
    $('copy-rules').addEventListener('click', copyRules);
    $('import-rules').addEventListener('click', importRules);
    $('preset-http').addEventListener('click', function () { addPreset('v2rayNG HTTP', 'http', 10809); });
    $('preset-socks').addEventListener('click', function () { addPreset('v2rayNG SOCKS5', 'socks5', 10808); });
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
