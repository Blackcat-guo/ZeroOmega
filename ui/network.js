'use strict';

// P1-ZO-10：网络监视器页面。
// 连接后台的 network-inspect 端口，按 tabInfo 的结构渲染当前标签页的请求统计与请求表格；
// 同时提供 -monitorWebRequests 开关（关闭后后台销毁 _requestMonitor）。
(function () {
  var doc = document;
  var MAX_ROWS = 500;

  var state = {
    tabId: null,
    port: null,
    connected: false,
    hasSnapshot: false,
    monitorEnabled: true,
    toggling: false,
    info: emptyInfo()
  };

  var STATUS = {
    start: { text: '进行中', cls: 'ongoing' },
    ongoing: { text: '进行中', cls: 'ongoing' },
    done: { text: '已完成', cls: 'done' },
    updated: { text: '更新中', cls: 'ongoing' },
    timeout: { text: '超时', cls: 'error' },
    timeoutAbort: { text: '超时', cls: 'error' },
    error: { text: '失败', cls: 'error' }
  };

  function $(id) { return doc.getElementById(id); }

  function setText(id, value) {
    var node = $(id);
    if (node) node.textContent = String(value == null ? '' : value);
  }

  function emptyInfo() {
    return {
      requests: {},
      requestCount: 0,
      requestStatus: {},
      ongoingCount: 0,
      errorCount: 0,
      doneCount: 0,
      summary: {}
    };
  }

  function toNumber(value) {
    var n = Number(value);
    return isFinite(n) && n > 0 ? n : 0;
  }

  // tabInfo 可能来自后台实时对象，也可能是空值；这里做一次浅规范化，渲染层不再判空。
  function normalizeInfo(raw) {
    var info = emptyInfo();
    if (!raw || typeof raw !== 'object') return info;
    info.requests = raw.requests && typeof raw.requests === 'object' ? raw.requests : {};
    info.requestStatus = raw.requestStatus && typeof raw.requestStatus === 'object' ? raw.requestStatus : {};
    info.summary = raw.summary && typeof raw.summary === 'object' ? raw.summary : {};
    info.requestCount = toNumber(raw.requestCount);
    info.ongoingCount = toNumber(raw.ongoingCount);
    info.errorCount = toNumber(raw.errorCount);
    info.doneCount = toNumber(raw.doneCount);
    return info;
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

  function parseTabId() {
    try {
      var params = new URLSearchParams(window.location.search || '');
      var raw = params.get('tabId') || params.get('activeTabId');
      if (raw == null || raw === '') return null;
      var value = parseInt(raw, 10);
      return isFinite(value) && value > 0 ? value : null;
    } catch (error) {
      return null;
    }
  }

  function resolveTabId() {
    var fromUrl = parseTabId();
    if (fromUrl != null) return Promise.resolve(fromUrl);
    return new Promise(function (resolve) {
      try {
        if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
          return resolve(null);
        }
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          var tab = tabs && tabs[0];
          resolve(tab && typeof tab.id === 'number' ? tab.id : null);
        });
      } catch (error) {
        resolve(null);
      }
    });
  }

  // ── 后台端口 ─────────────────────────────────────────────────────────────

  function connectPort() {
    if (state.tabId == null) return;
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.connect !== 'function') return;
    var port;
    try {
      port = chrome.runtime.connect({ name: 'network-inspect' });
    } catch (error) {
      state.connected = false;
      renderConnection();
      return;
    }
    state.port = port;
    if (port.onMessage && typeof port.onMessage.addListener === 'function') {
      port.onMessage.addListener(handleMessage);
    }
    if (port.onDisconnect && typeof port.onDisconnect.addListener === 'function') {
      port.onDisconnect.addListener(function () {
        if (state.port === port) {
          state.port = null;
          state.connected = false;
          renderConnection();
        }
      });
    }
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'connected':
        state.connected = true;
        renderConnection();
        // 连接建立后再请求初始快照，避免后台尚未挂好 onMessage 监听时丢包。
        try {
          state.port.postMessage({ type: 'init', tabId: state.tabId });
        } catch (error) {}
        break;
      case 'init': {
        var data = msg.data && typeof msg.data === 'object' ? msg.data : {};
        var info = data[state.tabId];
        if (info === undefined) info = data[String(state.tabId)];
        if (info === undefined) {
          var keys = Object.keys(data);
          if (keys.length > 0) info = data[keys[0]];
        }
        state.info = normalizeInfo(info);
        state.hasSnapshot = true;
        renderAll();
        break;
      }
      case 'update': {
        var payload = msg.data && typeof msg.data === 'object' ? msg.data : {};
        if (payload.tabId != null && state.tabId != null && String(payload.tabId) !== String(state.tabId)) return;
        state.info = normalizeInfo(payload.info);
        state.hasSnapshot = true;
        renderAll();
        break;
      }
      default:
        break;
    }
  }

  // ── -monitorWebRequests 开关 ─────────────────────────────────────────────

  function renderToggle() {
    var toggle = $('monitor-toggle');
    if (!toggle) return;
    toggle.checked = state.monitorEnabled;
    toggle.disabled = state.toggling;
  }

  function loadMonitorOption() {
    return send('getAll').then(function (options) {
      if (options && typeof options === 'object') {
        state.monitorEnabled = options['-monitorWebRequests'] !== false;
      }
      renderToggle();
      renderConnection();
    }).catch(function () {
      // 读不到选项时保持默认（开启），不阻塞请求表格。
      renderToggle();
    });
  }

  function toggleMonitor(enabled) {
    if (state.toggling) return;
    var previous = state.monitorEnabled;
    state.monitorEnabled = !!enabled;
    state.toggling = true;
    renderToggle();
    renderConnection();
    Promise.resolve()
      .then(function () { return send('getAll'); })
      .then(function (options) {
        var old = options && typeof options === 'object' ? options['-monitorWebRequests'] : undefined;
        var delta = {};
        // jsondiffpatch 0.1.x：既有布尔值用 [旧值, 新值] 表示替换；缺省项直接写入布尔值。
        delta['-monitorWebRequests'] = typeof old === 'boolean' ? [old, !!enabled] : !!enabled;
        return send('patch', delta);
      })
      .then(function () {
        state.toggling = false;
        renderToggle();
        renderConnection();
        if (!enabled) {
          // 后台已销毁监视器；保留最后一次快照供查看，但不再假装处于实时连接。
          state.connected = false;
          renderConnection();
        } else if (state.port) {
          // 重新开启会新建 _requestMonitor，重新拉取一次初始快照。
          state.connected = true;
          state.info = emptyInfo();
          state.hasSnapshot = false;
          try {
            state.port.postMessage({ type: 'init', tabId: state.tabId });
          } catch (error) {}
          renderAll();
        }
      })
      .catch(function (error) {
        state.toggling = false;
        state.monitorEnabled = previous;
        renderToggle();
        renderConnection();
        setText('conn-status', '保存网络检测开关失败：' + ((error && error.message) || '未知错误'));
        var status = $('conn-status');
        if (status) status.className = 'conn off';
      });
  }

  // ── 渲染 ─────────────────────────────────────────────────────────────────

  function renderConnection() {
    var status = $('conn-status');
    if (!status) return;
    if (!state.monitorEnabled) {
      status.textContent = state.hasSnapshot ? '网络检测已关闭 · 显示最后一次快照' : '网络检测已关闭';
      status.className = 'conn off';
    } else if (state.connected) {
      status.textContent = '实时监视中';
      status.className = 'conn live';
    } else {
      status.textContent = '正在连接…';
      status.className = 'conn';
    }
    setText('tab-label', state.tabId != null ? '标签页 #' + state.tabId : '当前标签页');
  }

  function errorDomains() {
    var items = [];
    var summary = state.info.summary || {};
    Object.keys(summary).forEach(function (key) {
      var item = summary[key];
      if (!item) return;
      var count = toNumber(item.errorCount);
      if (count <= 0) return;
      items.push({ baseDomain: item.baseDomain || key, errorCount: count });
    });
    items.sort(function (a, b) {
      if (b.errorCount !== a.errorCount) return b.errorCount - a.errorCount;
      return String(a.baseDomain).localeCompare(String(b.baseDomain));
    });
    return items;
  }

  function renderErrors() {
    var panel = $('error-panel');
    if (!panel) return;
    var items = errorDomains();
    if (items.length === 0) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    var total = 0;
    items.forEach(function (item) { total += item.errorCount; });
    setText('error-summary', '有 ' + items.length + ' 个域名加载失败，共失败 ' + total + ' 次。');
    setText('error-count', items.length + ' 个域名');
    var list = $('error-list');
    list.textContent = '';
    items.forEach(function (item) {
      var li = doc.createElement('li');
      li.className = 'error-item';
      li.setAttribute('data-domain', item.baseDomain);
      var code = doc.createElement('code');
      code.textContent = item.baseDomain;
      li.appendChild(code);
      var count = doc.createElement('span');
      count.className = 'count';
      count.textContent = '失败 ' + item.errorCount + ' 次';
      li.appendChild(count);
      list.appendChild(li);
    });
  }

  function hostnameOf(url) {
    try {
      return new URL(url).hostname || '';
    } catch (error) {
      return '';
    }
  }

  function profileOf(request) {
    var action = request && request.actionProfile;
    if (!action) return '';
    if (action.profile && action.profile.name) return String(action.profile.name);
    if (action.name) return String(action.name);
    if (action.currentName) return String(action.currentName);
    return '';
  }

  function sortedRequests(info) {
    var rows = Object.keys(info.requests || {}).map(function (id) {
      var request = info.requests[id] || {};
      return { id: id, request: request };
    });
    rows.forEach(function (row) {
      var request = row.request;
      var statusInfo = request.statusInfo || {};
      row.startedAt = Number(statusInfo.start) || Number(request.timeStamp) || 0;
    });
    rows.sort(function (a, b) { return b.startedAt - a.startedAt; });
    return rows;
  }

  function renderRequests() {
    var info = state.info;
    var body = $('requests-body');
    body.textContent = '';
    var rows = sortedRequests(info);
    var visible = rows.slice(0, MAX_ROWS);
    visible.forEach(function (row) {
      var request = row.request;
      var statusKey = info.requestStatus[row.id] || 'start';
      var status = STATUS[statusKey] || { text: statusKey, cls: '' };
      var tr = doc.createElement('tr');
      tr.className = 'request-row';
      tr.setAttribute('data-request-id', row.id);
      tr.setAttribute('data-status', statusKey);

      var statusCell = doc.createElement('td');
      var badge = doc.createElement('span');
      badge.className = 'status ' + status.cls;
      badge.textContent = status.text;
      statusCell.appendChild(badge);
      tr.appendChild(statusCell);

      var typeCell = doc.createElement('td');
      typeCell.className = 'type';
      typeCell.textContent = request.type || '—';
      tr.appendChild(typeCell);

      var host = hostnameOf(request.url);
      var hostCell = doc.createElement('td');
      hostCell.className = 'host';
      hostCell.textContent = host || '—';
      hostCell.title = host;
      tr.appendChild(hostCell);

      var urlCell = doc.createElement('td');
      urlCell.className = 'url';
      urlCell.textContent = request.url || '';
      urlCell.title = request.url || '';
      tr.appendChild(urlCell);

      var profileCell = doc.createElement('td');
      profileCell.className = 'profile';
      var profile = profileOf(request);
      profileCell.textContent = profile || '—';
      profileCell.title = profile;
      tr.appendChild(profileCell);

      body.appendChild(tr);
    });
    setText('request-count', rows.length > MAX_ROWS ? '显示最近 ' + MAX_ROWS + ' / ' + rows.length + ' 条' : (rows.length ? rows.length + ' 条' : ''));
    var empty = $('requests-empty');
    if (empty) {
      empty.hidden = rows.length > 0;
      if (rows.length === 0) {
        empty.textContent = state.monitorEnabled
          ? '暂无请求。打开或刷新标签页后，这里会显示该标签页的网络请求。'
          : '网络检测已关闭，没有可显示的请求。开启后将重新收集。';
      }
    }
  }

  function renderAll() {
    var info = state.info;
    setText('stat-total', info.requestCount);
    setText('stat-ongoing', info.ongoingCount);
    setText('stat-done', info.doneCount);
    setText('stat-error', info.errorCount);
    renderErrors();
    renderRequests();
    renderConnection();
  }

  // ── 初始化 ───────────────────────────────────────────────────────────────

  async function init() {
    try {
      state.tabId = await resolveTabId();
    } catch (error) {
      state.tabId = null;
    }
    renderConnection();
    renderAll();
    var toggle = $('monitor-toggle');
    if (toggle) {
      toggle.addEventListener('change', function () { toggleMonitor(toggle.checked); });
    }
    await loadMonitorOption();
    connectPort();
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
