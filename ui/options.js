'use strict';

// 选项页：左侧导航 + 右侧内容。代理、站点规则、位置伪装共用一个后台 Options。
(function () {
  var doc = document;
  var state = {
    rules: [],
    profiles: [],
    editingId: null,
    editingProfile: null,
    busy: false,
    enabled: true,
    filter: '',
    currentProfile: '',
    geoSpoof: null,
    signals: null,
    pane: 'general'
  };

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

  function setStatus(id, text, tone) {
    var el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg ' + (tone || '');
  }

  // ---- 导航 ----
  var PANES = ['general', 'servers', 'rules', 'switch', 'location', 'signals', 'backup', 'about'];

  function showPane(name, options) {
    if (PANES.indexOf(name) < 0) name = 'general';
    state.pane = name;
    PANES.forEach(function (pane) {
      var el = $('pane-' + pane);
      if (el) el.hidden = pane !== name;
    });
    Array.prototype.forEach.call(doc.querySelectorAll('.nav-item'), function (item) {
      var active = item.getAttribute('data-pane') === name;
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    if (!options || options.scroll !== false) {
      var content = doc.querySelector('.content');
      if (content) content.scrollTop = 0;
    }
    if (history.replaceState) history.replaceState(null, '', '#' + name);
  }

  function paneFromHash() {
    var hash = String(location.hash || '').replace(/^#/, '');
    return PANES.indexOf(hash) >= 0 ? hash : 'general';
  }

  // ---- 站点与路径归一化 ----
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

  function parseBypass(raw) {
    var seen = {};
    var list = [];
    String(raw || '').split(/[\s,，;；]+/).forEach(function (part) {
      var pattern = part.trim().toLowerCase();
      if (!pattern) return;
      if (pattern.indexOf('://') >= 0) {
        try { pattern = new URL(pattern).hostname; } catch (error) { return; }
      }
      if (seen[pattern]) return;
      seen[pattern] = true;
      list.push(pattern);
    });
    return list;
  }

  // ---- 代理选择框 ----
  function fillProfileSelect(select, profiles, preferred) {
    select.textContent = '';
    profiles.forEach(function (profile) {
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name;
      if (profile.profileType) option.title = profile.profileType;
      select.appendChild(option);
    });
    var names = profiles.map(function (p) { return p.name; });
    var target = preferred;
    if (!target || names.indexOf(target) < 0) {
      target = names.indexOf('direct') >= 0 ? 'direct' : names[0];
    }
    if (target) select.value = target;
    select.disabled = names.length === 0;
  }

  function renderProfiles() {
    fillProfileSelect($('profile'), state.profiles, $('profile').value);
    fillProfileSelect($('global-profile'), state.profiles, state.currentProfile);
    $('badge-servers').textContent = String(state.profiles.length);
  }

  function proxyOf(profile) {
    if (!profile) return null;
    if (profile.proxy) return profile.proxy;
    if (profile.fallbackProxy) return profile.fallbackProxy;
    if (profile.proxyForHttps) return profile.proxyForHttps;
    if (profile.proxyForHttp) return profile.proxyForHttp;
    return null;
  }

  function findProfile(name) {
    return state.profiles.filter(function (p) { return p.name === name; })[0] || null;
  }

  function renderProfileList() {
    var list = $('profile-list');
    list.textContent = '';
    state.profiles.forEach(function (profile) {
      var item = doc.createElement('li');
      item.className = 'profile-item';

      var name = doc.createElement('span');
      name.className = 'pname';
      name.textContent = profile.name;
      item.appendChild(name);

      if (profile.name === state.currentProfile) {
        var active = doc.createElement('span');
        active.className = 'pactive';
        active.textContent = '使用中';
        item.appendChild(active);
      }
      if (profile.builtin) {
        var tag = doc.createElement('span');
        tag.className = 'pbuiltin';
        tag.textContent = '内置';
        item.appendChild(tag);
      }

      var addr = doc.createElement('span');
      addr.className = 'paddr';
      var p = proxyOf(profile);
      if (p) addr.textContent = p.scheme + '://' + p.host + ':' + p.port;
      else if (profile.profileType === 'FixedProfile') addr.textContent = '未设置地址';
      else addr.textContent = profile.profileType;
      item.appendChild(addr);

      var actions = doc.createElement('span');
      actions.className = 'pactions';
      if (profile.profileType === 'FixedProfile') {
        var edit = doc.createElement('button');
        edit.type = 'button';
        edit.className = 'small';
        edit.textContent = '编辑';
        edit.setAttribute('data-action', 'edit-profile');
        edit.setAttribute('data-name', profile.name);
        actions.appendChild(edit);
      }
      if (!profile.builtin) {
        var del = doc.createElement('button');
        del.type = 'button';
        del.className = 'danger small';
        del.textContent = '删除';
        del.setAttribute('data-action', 'delete-profile');
        del.setAttribute('data-name', profile.name);
        actions.appendChild(del);
      }
      item.appendChild(actions);
      list.appendChild(item);
    });
  }

  // ---- 站点规则表 ----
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
    empty.textContent = state.rules.length === 0 ? '还没有规则。' : '没有匹配的规则。';
    empty.hidden = rows.length > 0;
    $('count').textContent = (state.filter.trim() && state.rules.length)
      ? rows.length + ' / ' + state.rules.length + ' 条'
      : state.rules.length + ' 条';
    $('badge-rules').textContent = String(state.rules.length);
  }

  async function reloadRules() {
    state.rules = (await send('getSiteProxyRules')) || [];
    renderTable();
  }

  async function reloadProfiles() {
    state.profiles = (await send('getSiteProxyProfiles')) || [];
    renderProfiles();
    renderProfileList();
  }

  // ---- 表单：站点规则 ----
  function resetForm() {
    state.editingId = null;
    $('site').value = '';
    $('cover-subdomain').checked = false;
    $('paths').value = '';
    $('rule-form-title').textContent = '添加规则';
    $('save').textContent = '添加规则';
    $('cancel').hidden = true;
  }

  function beginEdit(rule) {
    state.editingId = rule.id;
    $('site').value = rule.site;
    $('profile').value = rule.profileName;
    $('cover-subdomain').checked = rule.coverSubdomain === true;
    $('paths').value = (rule.paths || []).join('\n');
    $('rule-form-title').textContent = '编辑规则';
    $('save').textContent = '保存修改';
    $('cancel').hidden = false;
    setStatus('form-msg', '正在编辑：' + rule.site, '');
    $('site').focus();
    $('site').select();
  }

  async function saveRule(event) {
    event.preventDefault();
    if (state.busy) return;
    var site = normalizeSite($('site').value);
    if (!site) {
      setStatus('form-msg', '请填写站点，例如 example.com', 'err');
      $('site').focus();
      return;
    }
    var profileName = $('profile').value;
    if (!profileName) {
      setStatus('form-msg', '没有可用的代理，请先在「代理服务器」里添加。', 'err');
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
      if (editingId) await send('updateSiteProxyRule', editingId, payload);
      else await send('addSiteProxyRule', payload);
      await reloadRules();
      // 后台在 system 状态下会自动切到规则的目标代理，这里同步回来，
      // 否则下拉框还停在 system，看着像没生效。
      await loadGlobalProfile();
      resetForm();
      setStatus('form-msg', '已保存：' + site + ' → ' + profileName, 'ok');
    } catch (error) {
      setStatus('form-msg', error.message || '保存失败', 'err');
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
      setStatus('form-msg', '已删除：' + rule.site, 'ok');
    } catch (error) {
      setStatus('form-msg', error.message || '删除失败', 'err');
    }
  }

  // ---- 自动切换（SwitchProfile） ----
  function currentSwitchProfile() {
    var name = $('switch-profile').value;
    return (state.switchProfiles || []).filter(function (p) { return p.name === name; })[0] || null;
  }

  function fillProfileOptions(select, preferred) {
    select.textContent = '';
    state.profiles.forEach(function (profile) {
      var option = doc.createElement('option');
      option.value = profile.name;
      option.textContent = profile.name;
      select.appendChild(option);
    });
    var names = state.profiles.map(function (p) { return p.name; });
    if (preferred && names.indexOf(preferred) >= 0) select.value = preferred;
    else if (names.length) select.value = names[0];
    select.disabled = names.length === 0;
  }

  function renderSwitchProfiles() {
    var select = $('switch-profile');
    var previous = select.value;
    select.textContent = '';
    (state.switchProfiles || []).forEach(function (sp) {
      var option = doc.createElement('option');
      option.value = sp.name;
      option.textContent = sp.name;
      select.appendChild(option);
    });
    var names = (state.switchProfiles || []).map(function (s) { return s.name; });
    if (previous && names.indexOf(previous) >= 0) select.value = previous;
    select.disabled = names.length === 0;
    renderSwitchRules();
  }

  function renderSwitchRules() {
    var sp = currentSwitchProfile();
    var tbody = $('switch-rows');
    tbody.textContent = '';
    if (!sp) {
      $('switch-empty').hidden = false;
      $('switch-empty').textContent = '没有 SwitchProfile。在「代理服务器」里新建一个 SwitchProfile 后才能用自动切换。';
      $('switch-default').disabled = true;
      return;
    }
    (sp.rules || []).forEach(function (rule) {
      var row = doc.createElement('tr');
      var cond = doc.createElement('td');
      cond.className = 'mono';
      cond.textContent = rule.text || (rule.conditionType + ' ' + rule.pattern);
      row.appendChild(cond);
      var target = doc.createElement('td');
      target.textContent = rule.profileName;
      row.appendChild(target);
      var actions = doc.createElement('td');
      actions.className = 'actions';
      var del = doc.createElement('button');
      del.type = 'button';
      del.className = 'small danger';
      del.textContent = '删除';
      del.setAttribute('data-action', 'delete-switch');
      del.setAttribute('data-index', rule.index);
      actions.appendChild(del);
      row.appendChild(actions);
      tbody.appendChild(row);
    });
    $('switch-empty').hidden = (sp.rules || []).length > 0;
    $('switch-empty').textContent = '这个情景模式还没有规则。';
    $('badge-switch').textContent = String((state.switchProfiles || []).reduce(function (n, s) { return n + (s.rules || []).length; }, 0));
    fillProfileOptions($('switch-target'), $('switch-target').value);
    fillProfileOptions($('switch-default'), sp.defaultProfileName);
    $('switch-default').disabled = false;
  }

  async function loadSwitchProfiles() {
    state.switchProfiles = (await send('getSwitchProfiles')) || [];
    renderSwitchProfiles();
  }

  async function addSwitchRule(event) {
    event.preventDefault();
    if (state.switchBusy) return;
    var sp = currentSwitchProfile();
    if (!sp) { setStatus('switch-msg', '没有可用的 SwitchProfile', 'err'); return; }
    var pattern = $('switch-pattern').value.trim();
    if (!pattern) { setStatus('switch-msg', '请填写匹配模式，例如 *.example.com', 'err'); return; }
    state.switchBusy = true;
    try {
      await send('addSwitchRule', sp.name, $('switch-type').value, pattern, $('switch-target').value);
      await loadSwitchProfiles();
      $('switch-pattern').value = '';
      setStatus('switch-msg', '已添加规则：' + pattern, 'ok');
    } catch (error) {
      setStatus('switch-msg', error.message || '添加失败', 'err');
    } finally {
      state.switchBusy = false;
    }
  }

  async function removeSwitchRule(index) {
    if (state.switchBusy) return;
    var sp = currentSwitchProfile();
    if (!sp) return;
    var rule = sp.rules.filter(function (r) { return r.index === Number(index); })[0];
    if (!confirm('删除规则：' + (rule ? rule.text : '') + '？')) return;
    state.switchBusy = true;
    try {
      await send('removeSwitchRule', sp.name, Number(index));
      await loadSwitchProfiles();
      setStatus('switch-msg', '已删除', 'ok');
    } catch (error) {
      setStatus('switch-msg', error.message || '删除失败', 'err');
    } finally {
      state.switchBusy = false;
    }
  }

  async function changeSwitchDefault() {
    var sp = currentSwitchProfile();
    if (!sp) return;
    try {
      await send('setDefaultProfile', sp.name, $('switch-default').value);
      await loadSwitchProfiles();
      setStatus('switch-msg', '默认代理已改为 ' + $('switch-default').value, 'ok');
    } catch (error) {
      setStatus('switch-msg', error.message || '修改失败', 'err');
    }
  }

  // ---- 表单：代理服务器 ----
  function normalizePort(raw) {
    var port = Number(String(raw || '').trim());
    if (!isFinite(port) || port < 1 || port > 65535 || Math.floor(port) !== port) return null;
    return port;
  }

  function normalizeHost(raw) {
    var host = String(raw || '').trim().toLowerCase();
    if (!host) return '';
    if (host.indexOf('://') >= 0) {
      try { host = new URL(host).hostname; } catch (error) { return ''; }
    }
    host = host.split('/')[0].split('?')[0].split('#')[0];
    return host.replace(/:\d+$/, '');
  }

  function resetProfileForm() {
    state.editingProfile = null;
    $('profile-name').value = '';
    $('profile-name').disabled = false;
    $('profile-scheme').value = 'http';
    $('profile-host').value = '';
    $('profile-port').value = '';
    $('profile-bypass').value = '';
    $('profile-form-title').textContent = '添加代理';
    $('profile-save').textContent = '保存代理';
    $('profile-cancel').hidden = true;
  }

  function beginEditProfile(name) {
    var profile = findProfile(name);
    if (!profile) return;
    var p = proxyOf(profile) || { scheme: 'http', host: '', port: '' };
    state.editingProfile = name;
    $('profile-name').value = profile.name;
    $('profile-name').disabled = true;
    $('profile-scheme').value = p.scheme || 'http';
    $('profile-host').value = p.host || '';
    $('profile-port').value = p.port || '';
    $('profile-bypass').value = (profile.bypass || []).join('\n');
    $('profile-form-title').textContent = '编辑代理';
    $('profile-save').textContent = '保存修改';
    $('profile-cancel').hidden = false;
    setStatus('profile-msg', '正在编辑：' + profile.name, '');
    $('profile-host').focus();
  }

  async function saveProfile(event) {
    event.preventDefault();
    var editing = state.editingProfile;
    var name = String($('profile-name').value || '').trim();
    var host = normalizeHost($('profile-host').value);
    var port = normalizePort($('profile-port').value);
    var scheme = $('profile-scheme').value;
    var bypass = parseBypass($('profile-bypass').value);

    if (!name) { setStatus('profile-msg', '请填写代理名称', 'err'); $('profile-name').focus(); return; }
    if (!host) { setStatus('profile-msg', '请填写主机，例如 127.0.0.1', 'err'); $('profile-host').focus(); return; }
    if (!port) { setStatus('profile-msg', '端口需为 1 ~ 65535 的整数', 'err'); $('profile-port').focus(); return; }
    if (!editing && findProfile(name)) {
      setStatus('profile-msg', '名称已存在：' + name, 'err');
      return;
    }

    var proxy = { scheme: scheme, host: host, port: port };
    $('profile-save').disabled = true;
    try {
      if (editing) {
        await send('updateProfileProxy', editing, proxy, bypass);
      } else {
        await send('addProfile', {
          name: name,
          profileType: 'FixedProfile',
          color: '#7fb2f0',
          fallbackProxy: proxy,
          bypassList: bypass.map(function (pattern) {
            return { conditionType: 'BypassCondition', pattern: pattern };
          })
        });
      }
      await reloadProfiles();
      setStatus('profile-msg', editing ? '已更新 ' + editing : '已添加 ' + name, 'ok');
      resetProfileForm();
    } catch (error) {
      setStatus('profile-msg', error.message || '保存失败', 'err');
    } finally {
      $('profile-save').disabled = false;
    }
  }

  async function deleteProfile(name) {
    var used = state.rules.filter(function (rule) { return rule.profileName === name; }).length;
    var hint = used
      ? '删除代理「' + name + '」？它正被 ' + used + ' 条站点规则使用，这些规则会一并删除。'
      : '删除代理「' + name + '」？';
    if (!confirm(hint)) return;
    try {
      var result = await send('deleteProfile', name);
      await reloadProfiles();
      await reloadRules();
      var dropped = result && result.removedRules;
      setStatus('profile-msg', '已删除 ' + name + (dropped ? '，同时移除了 ' + dropped + ' 条规则' : ''), 'ok');
      if (state.editingProfile === name) resetProfileForm();
    } catch (error) {
      setStatus('profile-msg', error.message || '删除失败', 'err');
    }
  }

  // ---- 常规：全局代理与开关 ----
  async function loadGlobalProfile() {
    try {
      var st = await send('getState', { currentProfileName: '', isSystemProfile: false });
      state.currentProfile = (st && st.currentProfileName) || '';
      renderProfiles();
      if (state.currentProfile === 'system') {
        setStatus('global-msg', '当前是 system：代理交还给浏览器，站点规则不会生效。请选择具体代理。', 'err');
      } else {
        setStatus('global-msg', '', '');
      }
    } catch (error) {
      setStatus('global-msg', error.message || '读取当前代理失败', 'err');
    }
  }

  async function changeGlobalProfile() {
    var name = $('global-profile').value;
    if (!name) return;
    try {
      await send('applyProfile', name);
      state.currentProfile = name;
      renderProfiles();
      setStatus('global-msg', name === 'system'
        ? '已切换为 system：站点规则将不会生效'
        : '已切换为 ' + name, name === 'system' ? 'err' : 'ok');
    } catch (error) {
      setStatus('global-msg', error.message || '切换失败', 'err');
      renderProfiles();
    }
  }

  async function toggleEnabled() {
    var input = $('site-proxy-enabled');
    var enabled = input.checked;
    try {
      state.enabled = (await send('setSiteProxyEnabled', enabled)) !== false;
      input.checked = state.enabled;
      setStatus('enabled-msg', state.enabled ? '已启用站点代理白名单' : '已关闭，所有站点走全局代理', 'ok');
    } catch (error) {
      input.checked = !enabled;
      setStatus('enabled-msg', error.message || '切换失败', 'err');
    }
  }

  async function toggleSubresource() {
    var input = $('subresource-enabled');
    var enabled = input.checked;
    try {
      var result = await send('setSiteProxySubresourceEnabled', enabled);
      input.checked = result !== false;
      setStatus('enabled-msg', input.checked
        ? '已开启：第三方资源沿用页面命中的代理'
        : '已关闭：子资源按自身域名重新匹配规则', 'ok');
    } catch (error) {
      input.checked = !enabled;
      setStatus('enabled-msg', error.message || '切换失败', 'err');
    }
  }

  // ---- 其他设置（原版选项开关）----
  async function loadGeneralSettings() {
    try {
      var gs = await send('getGeneralSettings');
      state.generalSettings = gs || {};
      var select = $('startup-profile');
      select.textContent = '';
      var none = doc.createElement('option');
      none.value = '';
      none.textContent = '不设置（保持当前）';
      select.appendChild(none);
      state.profiles.forEach(function (profile) {
        var option = doc.createElement('option');
        option.value = profile.name;
        option.textContent = profile.name;
        select.appendChild(option);
      });
      select.value = gs.startupProfileName || '';
      $('refresh-on-change').checked = gs.refreshOnProfileChange !== false;
      $('badge-text').checked = gs.showResultProfileOnActionBadgeText === true;
    } catch (error) {
      setStatus('general-settings-msg', error.message || '读取设置失败', 'err');
    }
  }

  async function saveGeneralSettings(patch) {
    try {
      state.generalSettings = await send('setGeneralSettings', patch);
      setStatus('general-settings-msg', '已保存', 'ok');
    } catch (error) {
      setStatus('general-settings-msg', error.message || '保存失败', 'err');
      loadGeneralSettings();
    }
  }

  // ---- 位置与时区 ----
  function formatSiteLocations(list) {
    return (list || []).map(function (loc) {
      return [(loc.patterns || []).join(','), loc.lat, loc.lng, loc.tzOffset, loc.accuracy, loc.label || ''].join(' | ');
    }).join('\n');
  }

  function parseSiteLocations(text) {
    var out = [];
    var lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var parts = line.split('|').map(function (s) { return s.trim(); });
      if (parts.length < 4) {
        throw new Error('第 ' + (i + 1) + ' 行格式不对：站点 | 纬度 | 经度 | 时区偏移 | 精度 | 标签');
      }
      out.push({
        id: 'loc-' + i,
        patterns: parts[0].split(',').map(function (s) { return s.trim(); }).filter(Boolean),
        lat: Number(parts[1]),
        lng: Number(parts[2]),
        tzOffset: Number(parts[3]),
        accuracy: parts[4] === undefined || parts[4] === '' ? 10 : Number(parts[4]),
        label: parts[5] || ''
      });
    }
    return out;
  }

  function fillGeoSpoof(cfg) {
    cfg = cfg || {};
    $('geo-enabled').checked = cfg.enabled === true;
    $('geo-lat').value = cfg.lat != null ? cfg.lat : 0;
    $('geo-lng').value = cfg.lng != null ? cfg.lng : 0;
    $('geo-accuracy').value = cfg.accuracy != null ? cfg.accuracy : 10;
    $('geo-timezone').value = cfg.tzOffset != null ? cfg.tzOffset : 0;
    $('geo-scope-mode').value = cfg.scopeMode || 'all';
    $('geo-scope-list').value = (cfg.scopeList || []).join('\n');
    $('geo-site-locations').value = formatSiteLocations(cfg.siteLocations || []);
  }

  async function loadGeoSpoof() {
    try {
      state.geoSpoof = await send('getGeoSpoofConfig');
      fillGeoSpoof(state.geoSpoof);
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
      tzOffset: Number($('geo-timezone').value),
      scopeMode: $('geo-scope-mode').value,
      scopeList: $('geo-scope-list').value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean)
    };
    try {
      payload.siteLocations = parseSiteLocations($('geo-site-locations').value);
    } catch (error) {
      setStatus('geo-msg', error.message || '每站点位置格式不对', 'err');
      return;
    }
    try {
      state.geoSpoof = await send('setGeoSpoofConfig', payload);
      fillGeoSpoof(state.geoSpoof);
      setStatus('geo-msg', state.geoSpoof.enabled ? '已保存并启用' : '已保存（未启用）', 'ok');
    } catch (error) {
      setStatus('geo-msg', error.message || '保存失败', 'err');
    }
  }

  async function clearGeoSpoof() {
    try {
      state.geoSpoof = await send('setGeoSpoofConfig', { enabled: false, lat: 0, lng: 0, accuracy: 10, tzOffset: 0 });
      fillGeoSpoof(state.geoSpoof);
      setStatus('geo-msg', '已清除并关闭伪装', 'ok');
    } catch (error) {
      setStatus('geo-msg', error.message || '清除失败', 'err');
    }
  }

  // ---- 信号伪装 ----
  function fillSignals(cfg) {
    cfg = cfg || {};
    $('locale-enabled').checked = cfg.localeEnabled === true;
    $('locale-value').value = cfg.locale || '';
    $('worker-enabled').checked = cfg.workerEnabled !== false;
    $('webrtc-enabled').checked = cfg.webrtcEnabled === true;
    $('antifp-enabled').checked = cfg.antiFingerprint !== false;
  }

  async function loadSignals() {
    try {
      state.signals = await send('getSignalSpoofConfig');
      fillSignals(state.signals);
    } catch (error) {
      setStatus('signals-msg', error.message || '读取信号设置失败', 'err');
    }
  }

  async function saveSignals() {
    var payload = {
      localeEnabled: $('locale-enabled').checked,
      locale: String($('locale-value').value || '').trim(),
      workerEnabled: $('worker-enabled').checked,
      webrtcEnabled: $('webrtc-enabled').checked,
      antiFingerprint: $('antifp-enabled').checked
    };
    try {
      state.signals = await send('setSignalSpoofConfig', payload);
      fillSignals(state.signals);
      // Accept-Language 只能由网络层改写；在保存时下发一次，而不是每个页面都发。
      await send('setAcceptLanguage', {
        enabled: state.signals.localeEnabled && !!state.signals.locale,
        locale: state.signals.locale
      }).catch(function () {});
      setStatus('signals-msg', '已保存，刷新网页后生效', 'ok');
    } catch (error) {
      setStatus('signals-msg', error.message || '保存失败', 'err');
    }
  }

  // ---- 备份 ----
  async function exportAll() {
    try {
      var all = await send('getAll');
      var payload = {
        schemaVersion: all.schemaVersion,
        siteProxyRules: all.siteProxyRules || [],
        siteProxyEnabled: all.siteProxyEnabled !== false,
        siteProxySubresourceEnabled: all.siteProxySubresourceEnabled !== false,
        geoSpoof: all.geoSpoof || null,
        signalSpoof: all.signalSpoof || null,
        profiles: Object.keys(all)
          .filter(function (key) { return key.charAt(0) === '+'; })
          .map(function (key) { return all[key]; })
      };
      $('backup').value = JSON.stringify(payload, null, 2);
      setStatus('backup-msg', '已生成 JSON，可复制保存。', 'ok');
    } catch (error) {
      setStatus('backup-msg', error.message || '导出失败', 'err');
    }
  }

  function copyAll() {
    var text = $('backup').value.trim();
    if (!text) {
      setStatus('backup-msg', '先点「导出全部」或粘贴 JSON。', 'err');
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

  async function importAll() {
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
    var rules = Array.isArray(parsed) ? parsed : (parsed.siteProxyRules || []);
    if (!Array.isArray(rules)) {
      setStatus('backup-msg', 'JSON 里没有可导入的规则数组。', 'err');
      return;
    }
    var added = 0;
    var skipped = 0;
    var existing = {};
    state.rules.forEach(function (rule) {
      existing[rule.site + '|' + (rule.coverSubdomain ? '1' : '0') + '|' + (rule.paths || []).join(',') + '|' + rule.profileName] = true;
    });
    for (var i = 0; i < rules.length; i++) {
      var item = rules[i] || {};
      var site = normalizeSite(item.site);
      var profileName = String(item.profileName || '').trim();
      if (!site || !profileName) { skipped++; continue; }
      var cover = item.coverSubdomain === true;
      var paths = parsePaths(Array.isArray(item.paths) ? item.paths.join(' ') : item.paths);
      var key = site + '|' + (cover ? '1' : '0') + '|' + paths.join(',') + '|' + profileName;
      if (existing[key]) { skipped++; continue; }
      try {
        await send('addSiteProxyRule', { site: site, coverSubdomain: cover, paths: paths, profileName: profileName });
        existing[key] = true;
        added++;
      } catch (error) {
        skipped++;
      }
    }
    if (!Array.isArray(parsed) && parsed.geoSpoof) {
      try { state.geoSpoof = await send('setGeoSpoofConfig', parsed.geoSpoof); fillGeoSpoof(state.geoSpoof); }
      catch (error) { /* 位置配置无效时忽略 */ }
    }
    if (!Array.isArray(parsed) && parsed.signalSpoof) {
      try { state.signals = await send('setSignalSpoofConfig', parsed.signalSpoof); fillSignals(state.signals); }
      catch (error) { /* 信号配置无效时忽略 */ }
    }
    await reloadRules();
    setStatus('backup-msg', '导入完成：新增 ' + added + ' 条，跳过 ' + skipped + ' 条。', added ? 'ok' : 'err');
  }

  // ---- 关于 ----
  async function loadAbout() {
    try {
      var manifest = chrome.runtime.getManifest();
      $('version-line').textContent = 'v' + manifest.version;
      $('about-version').textContent = manifest.version;
      var all = await send('getAll');
      $('about-schema').textContent = 'schemaVersion ' + (all.schemaVersion != null ? all.schemaVersion : '—');
      $('about-rules').textContent = state.rules.length + ' 条站点规则';
      var features = await send('getState', { proxyImplFeatures: null });
      $('about-impl').textContent = (features && features.proxyImplFeatures)
        ? features.proxyImplFeatures.join(', ')
        : '未知';
    } catch (error) {
      $('version-line').textContent = '版本未知';
    }
  }

  // ---- 外部变更同步 ----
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
      var profileKeys = Object.keys(changes).filter(function (key) { return key.charAt(0) === '+'; });
      if (profileKeys.length) {
        reloadProfiles().catch(function () {});
        loadSwitchProfiles().catch(function () {});
      }
      if (changes.geoSpoof) {
        state.geoSpoof = changes.geoSpoof.newValue || null;
        fillGeoSpoof(state.geoSpoof);
      }
      if (changes.signalSpoof) {
        state.signals = changes.signalSpoof.newValue || null;
        fillSignals(state.signals);
      }
    });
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
      renderProfileList();
      watchExternalChanges();
      showPane(paneFromHash(), { scroll: false });
      await loadGlobalProfile();
      await loadGeoSpoof();
      await loadSignals();
      await loadSwitchProfiles();
      await loadGeneralSettings();
      await loadAbout();
    } catch (error) {
      setStatus('global-msg', error.message || '读取配置失败，请重新打开本页。', 'err');
    }
  }

  doc.addEventListener('DOMContentLoaded', function () {
    Array.prototype.forEach.call(doc.querySelectorAll('.nav-item'), function (item) {
      item.addEventListener('click', function () { showPane(item.getAttribute('data-pane')); });
    });
    addEventListener('hashchange', function () { showPane(paneFromHash()); });

    $('rule-form').addEventListener('submit', saveRule);
    $('cancel').addEventListener('click', function () {
      resetForm();
      setStatus('form-msg', '已取消编辑', '');
    });
    $('search').addEventListener('input', function () {
      state.filter = this.value;
      renderTable();
    });
    $('site-proxy-enabled').addEventListener('change', toggleEnabled);
    $('subresource-enabled').addEventListener('change', toggleSubresource);
    $('global-profile').addEventListener('change', changeGlobalProfile);

    $('profile-form').addEventListener('submit', saveProfile);
    $('switch-profile').addEventListener('change', renderSwitchRules);
    $('switch-form').addEventListener('submit', addSwitchRule);
    $('switch-default').addEventListener('change', changeSwitchDefault);
    $('switch-rows').addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-action="delete-switch"]') : null;
      if (button) removeSwitchRule(button.getAttribute('data-index'));
    });
    $('profile-cancel').addEventListener('click', function () {
      resetProfileForm();
      setStatus('profile-msg', '已取消编辑', '');
    });
    $('profile-list').addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('button[data-action]') : null;
      if (!button) return;
      var name = button.getAttribute('data-name');
      if (button.getAttribute('data-action') === 'edit-profile') beginEditProfile(name);
      else deleteProfile(name);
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

    $('geo-save').addEventListener('click', saveGeoSpoof);
    $('geo-clear').addEventListener('click', clearGeoSpoof);
    $('geo-enabled').addEventListener('change', saveGeoSpoof);
    $('signals-save').addEventListener('click', saveSignals);

    $('startup-profile').addEventListener('change', function () {
      saveGeneralSettings({ startupProfileName: $('startup-profile').value });
    });
    $('refresh-on-change').addEventListener('change', function () {
      saveGeneralSettings({ refreshOnProfileChange: $('refresh-on-change').checked });
    });
    $('badge-text').addEventListener('change', function () {
      saveGeneralSettings({ showResultProfileOnActionBadgeText: $('badge-text').checked });
    });

    $('export-all').addEventListener('click', exportAll);
    $('copy-all').addEventListener('click', copyAll);
    $('import-all').addEventListener('click', importAll);

    init();
  });
})();
