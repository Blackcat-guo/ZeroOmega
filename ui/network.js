'use strict';

// P1-ZO-10 + C2（t15）：网络监视器页面。
// 连接后台的 network-inspect 端口，按 tabInfo 的结构渲染当前标签页的请求统计与请求表格；
// 同时提供 -monitorWebRequests 开关（关闭后后台销毁 _requestMonitor）。
// C2 新增：序号/时间、远端 IP、状态码、大小、缓存、方法等列；表头点击排序（sortRows）；
// 文本 / 状态码 / 类型等列过滤（filterRows）；URL 复制（clipboard → execCommand 回退）；
// 行点击展开请求详情面板；#tab-selector 切换已观察到的标签页；详情内「加为规则」。
// 后台未采集的字段（状态码 / 远端 IP / fromCache / 请求头等）显示 "—"，不伪造数据。
(function (root) {
  var doc = typeof document !== 'undefined' ? document : null;
  var MAX_ROWS = 500;

  var state = {
    tabId: null,
    port: null,
    connected: false,
    hasSnapshot: false,
    monitorEnabled: true,
    toggling: false,
    info: emptyInfo(),
    rows: [],
    knownTabs: [],
    sort: { key: 'time', dir: 'desc' },
    filters: { text: '', statusCode: '', type: '', method: '', host: '', ip: '', cache: '', profile: '' },
    selectedId: null,
    detailShownId: null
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

  var FILTER_KEYS = ['text', 'statusCode', 'type', 'method', 'host', 'ip', 'cache', 'profile'];

  function $(id) { return doc ? doc.getElementById(id) : null; }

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

  // 允许 0 的数值字段（content-length: 0、状态码等）；缺失或非法返回 null。
  function numberOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    var n = Number(value);
    return isFinite(n) && n >= 0 ? n : null;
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

  // ── 纯函数（可单测：window.ZeroOmegaNetwork / require） ─────────────────────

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

  function pad(value, width) {
    var text = String(value);
    while (text.length < width) text = '0' + text;
    return text;
  }

  // 本地时间 HH:MM:SS.mmm；无效时间返回 '—'。
  function formatClock(timestamp) {
    var n = Number(timestamp);
    if (!isFinite(n) || n <= 0) return '—';
    var date = new Date(n);
    if (isNaN(date.getTime())) return '—';
    return pad(date.getHours(), 2) + ':' + pad(date.getMinutes(), 2) + ':' +
      pad(date.getSeconds(), 2) + '.' + pad(date.getMilliseconds(), 3);
  }

  // 字节大小格式化；缺失返回 '—'（不把未知当成 0）。
  function formatSize(value) {
    var n = numberOrNull(value);
    if (n === null) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  // 把后台 tabInfo 转成扁平的渲染/排序/过滤行模型。
  function normalizeRequests(info) {
    var source = info && typeof info === 'object' ? info : emptyInfo();
    var requests = source.requests && typeof source.requests === 'object' ? source.requests : {};
    var statuses = source.requestStatus && typeof source.requestStatus === 'object' ? source.requestStatus : {};
    var rows = Object.keys(requests).map(function (id, index) {
      var request = requests[id] && typeof requests[id] === 'object' ? requests[id] : {};
      var statusKey = statuses[id] || 'start';
      var status = STATUS[statusKey] || { text: statusKey, cls: '' };
      var statusInfo = request.statusInfo || {};
      var startedAt = Number(statusInfo.start) || Number(request.timeStamp) || 0;
      var doneAt = Number(statusInfo.done) || Number(statusInfo.error) || Number(statusInfo.timeout) ||
        Number(statusInfo.timeoutAbort) || 0;
      var duration = doneAt > 0 && startedAt > 0 && doneAt >= startedAt ? doneAt - startedAt : null;
      var size = numberOrNull(request.contentLength);
      var statusCode = numberOrNull(request.statusCode);
      var fromCache = typeof request.fromCache === 'boolean' ? request.fromCache : null;
      return {
        id: id,
        index: index,
        request: request,
        url: request.url ? String(request.url) : '',
        host: hostnameOf(request.url) || (request.host ? String(request.host) : ''),
        type: request.type ? String(request.type) : '',
        method: request.method ? String(request.method).toUpperCase() : '',
        statusKey: statusKey,
        statusText: status.text,
        statusCls: status.cls,
        statusCode: statusCode,
        ip: request.ip ? String(request.ip) : '',
        size: size,
        contentType: request.contentType ? String(request.contentType) : '',
        fromCache: fromCache,
        cacheText: fromCache === true ? '是' : (fromCache === false ? '否' : '—'),
        profile: profileOf(request),
        startedAt: startedAt,
        duration: duration,
        error: request.error ? String(request.error) : ''
      };
    });
    return rows;
  }

  function sortValue(row, key) {
    if (!row) return null;
    if (key === 'statusCode') return numberOrNull(row.statusCode);
    if (key === 'size') return numberOrNull(row.size);
    if (key === 'duration') return numberOrNull(row.duration);
    // 'time' / 'seq' / 缺省：按开始时间排序（序号即时间倒序下的展示顺序）。
    return Number(row.startedAt) || 0;
  }

  // 排序：key ∈ time|seq|statusCode|size|duration；dir ∈ asc|desc。
  // 缺失值（null）无论升降序都排在最后；值相同则按时间倒序、id 升序稳定回退。
  function sortRows(rows, key, dir) {
    var list = (Array.isArray(rows) ? rows : []).slice();
    var sortKey = key || 'time';
    var direction = dir === 'asc' ? 'asc' : 'desc';
    list.sort(function (a, b) {
      var va = sortValue(a, sortKey);
      var vb = sortValue(b, sortKey);
      var aMissing = va === null || va === undefined || (typeof va === 'number' && !isFinite(va));
      var bMissing = vb === null || vb === undefined || (typeof vb === 'number' && !isFinite(vb));
      if (aMissing && bMissing) return tieBreak(a, b);
      if (aMissing) return 1;
      if (bMissing) return -1;
      var cmp = va < vb ? -1 : (va > vb ? 1 : 0);
      if (cmp !== 0) return direction === 'asc' ? cmp : -cmp;
      return tieBreak(a, b);
    });
    return list;
  }

  function tieBreak(a, b) {
    var ta = Number(a && a.startedAt) || 0;
    var tb = Number(b && b.startedAt) || 0;
    if (ta !== tb) return tb - ta;
    var ia = String(a && a.id != null ? a.id : '');
    var ib = String(b && b.id != null ? b.id : '');
    return ia < ib ? -1 : (ia > ib ? 1 : 0);
  }

  function contains(value, needle) {
    return String(value == null ? '' : value).toLowerCase().indexOf(needle) >= 0;
  }

  function cacheHaystack(row) {
    var parts = [row.cacheText];
    if (row.fromCache === true) parts.push('cached yes true 1 缓存');
    else if (row.fromCache === false) parts.push('uncached no false 0');
    return parts.join(' ');
  }

  // 过滤：filters = { text, statusCode, type, method, host, ip, cache, profile }（均可缺省）。
  // text 为跨字段模糊搜索；其余字段大小写不敏感子串匹配。
  function filterRows(rows, filters) {
    var f = filters && typeof filters === 'object' ? filters : {};
    var text = String(f.text == null ? '' : f.text).trim().toLowerCase();
    var source = Array.isArray(rows) ? rows : [];
    return source.filter(function (row) {
      if (!row) return false;
      if (text) {
        var haystack = [row.url, row.host, row.ip, row.type, row.method, row.profile,
          row.statusText, row.statusKey, row.statusCode, row.error, row.contentType].join(' ');
        if (!contains(haystack, text)) return false;
      }
      var statusNeedle = String(f.statusCode == null ? '' : f.statusCode).trim();
      if (statusNeedle) {
        var statusText = row.statusCode === null || row.statusCode === undefined ? '' : String(row.statusCode);
        if (!contains(statusText, statusNeedle)) return false;
      }
      var fields = ['type', 'method', 'host', 'ip', 'profile'];
      for (var i = 0; i < fields.length; i++) {
        var key = fields[i];
        var needle = String(f[key] == null ? '' : f[key]).trim().toLowerCase();
        if (!needle) continue;
        if (!contains(row[key], needle)) return false;
      }
      var cacheNeedle = String(f.cache == null ? '' : f.cache).trim().toLowerCase();
      if (cacheNeedle && !contains(cacheHaystack(row), cacheNeedle)) return false;
      return true;
    });
  }

  function formatHeaders(headers) {
    if (!headers) return '—';
    if (Array.isArray(headers)) {
      if (headers.length === 0) return '—';
      var lines = [];
      headers.forEach(function (header) {
        if (!header || header.name == null) return;
        lines.push(String(header.name) + ': ' + String(header.value == null ? '' : header.value));
      });
      return lines.length ? lines.join('\n') : '—';
    }
    if (typeof headers === 'object') {
      var keys = Object.keys(headers);
      if (!keys.length) return '—';
      return keys.map(function (name) { return name + ': ' + String(headers[name]); }).join('\n');
    }
    return String(headers);
  }

  function fallbackCopy(text) {
    try {
      if (!doc || !doc.body) return false;
      var area = doc.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      doc.body.appendChild(area);
      try { area.focus(); area.select(); } catch (e) {}
      try { if (typeof area.setSelectionRange === 'function') area.setSelectionRange(0, text.length); } catch (e) {}
      var ok = false;
      try { ok = typeof doc.execCommand === 'function' && doc.execCommand('copy'); } catch (e) { ok = false; }
      try { doc.body.removeChild(area); } catch (e) {}
      return !!ok;
    } catch (error) {
      return false;
    }
  }

  // 复制文本：优先 navigator.clipboard.writeText；不可用或被拒绝时回退 execCommand('copy')。
  function copyText(text) {
    var value = String(text == null ? '' : text);
    if (!value) return Promise.resolve(false);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard &&
          typeof navigator.clipboard.writeText === 'function') {
        return Promise.resolve(navigator.clipboard.writeText(value)).then(function () {
          return true;
        }, function () {
          return fallbackCopy(value);
        });
      }
    } catch (error) {
      return Promise.resolve(fallbackCopy(value));
    }
    return Promise.resolve(fallbackCopy(value));
  }

  // ── 端口与标签页 ─────────────────────────────────────────────────────────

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

  function noteTab(tabId) {
    if (tabId == null || tabId === '') return;
    var text = String(tabId);
    if (!/^\d+$/.test(text)) return;
    if (state.knownTabs.indexOf(text) < 0) {
      state.knownTabs.push(text);
      state.knownTabs.sort(function (a, b) { return Number(a) - Number(b); });
    }
  }

  function renderTabSelector() {
    var select = $('tab-selector');
    if (!select) return;
    noteTab(state.tabId);
    var current = state.tabId != null ? String(state.tabId) : '';
    select.textContent = '';
    state.knownTabs.forEach(function (id) {
      var option = doc.createElement('option');
      option.value = id;
      option.textContent = '标签页 #' + id;
      select.appendChild(option);
    });
    if (current) select.value = current;
    if (select.value !== current && current) select.value = current;
    select.disabled = state.knownTabs.length <= 1;
    var wrap = $('tab-selector-wrap');
    if (wrap) wrap.hidden = state.knownTabs.length === 0;
  }

  function switchTab(rawTabId) {
    var next = parseInt(rawTabId, 10);
    if (!isFinite(next) || next <= 0 || next === state.tabId) return;
    state.tabId = next;
    state.info = emptyInfo();
    state.rows = [];
    state.hasSnapshot = false;
    closeDetail();
    renderAll();
    renderConnection();
    if (state.port) {
      try { state.port.postMessage({ type: 'init', tabId: state.tabId }); } catch (error) {}
    }
  }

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
        Object.keys(data).forEach(noteTab);
        var info = data[state.tabId];
        if (info === undefined) info = data[String(state.tabId)];
        if (info === undefined && state.tabId == null) {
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
        if (payload.tabId !== undefined && payload.tabId !== null) {
          noteTab(payload.tabId);
          if (state.tabId != null && String(payload.tabId) !== String(state.tabId)) {
            renderTabSelector();
            return;
          }
        }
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
    renderTabSelector();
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

  function refreshSortIndicators() {
    if (!doc) return;
    var headers = doc.querySelectorAll('#requests-table thead th[data-key]');
    for (var i = 0; i < headers.length; i++) {
      var th = headers[i];
      var key = th.getAttribute('data-key');
      var active = key === state.sort.key;
      th.setAttribute('aria-sort', active ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
      var arrow = th.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = active ? (state.sort.dir === 'asc' ? '▲' : '▼') : '↕';
      if (active) th.classList.add('sorted');
      else th.classList.remove('sorted');
    }
  }

  function toggleSort(key) {
    if (!key) return;
    if (state.sort.key === key) {
      state.sort.dir = state.sort.dir === 'desc' ? 'asc' : 'desc';
    } else {
      state.sort = { key: key, dir: key === 'time' ? 'desc' : 'asc' };
    }
    renderRequests();
  }

  function makeCell(className, text) {
    var cell = doc.createElement('td');
    if (className) cell.className = className;
    cell.textContent = text == null || text === '' ? '—' : String(text);
    return cell;
  }

  function renderRequests() {
    if (!doc) return;
    var info = state.info;
    var body = $('requests-body');
    if (!body) return;
    body.textContent = '';
    var allRows = normalizeRequests(info);
    state.rows = allRows;
    // 序号：按时间倒序（默认视图）中的位置，便于对照「第 N 条请求」。
    var seqMap = {};
    sortRows(allRows, 'time', 'desc').forEach(function (row, index) { seqMap[row.id] = index + 1; });

    var filtered = filterRows(allRows, state.filters);
    var sorted = sortRows(filtered, state.sort.key, state.sort.dir);
    var visible = sorted.slice(0, MAX_ROWS);

    visible.forEach(function (row) {
      var tr = doc.createElement('tr');
      tr.className = 'request-row' + (state.selectedId === row.id ? ' selected' : '');
      tr.setAttribute('data-request-id', row.id);
      tr.setAttribute('data-status', row.statusKey);
      if (row.statusCode !== null) tr.setAttribute('data-status-code', String(row.statusCode));

      var timeCell = doc.createElement('td');
      timeCell.className = 'time';
      var seq = doc.createElement('span');
      seq.className = 'seq';
      seq.textContent = '#' + (seqMap[row.id] || '—');
      timeCell.appendChild(seq);
      var clock = doc.createElement('span');
      clock.className = 'clock';
      clock.textContent = formatClock(row.startedAt);
      timeCell.appendChild(clock);
      tr.appendChild(timeCell);

      var statusCell = doc.createElement('td');
      statusCell.className = 'status-cell';
      var badge = doc.createElement('span');
      badge.className = 'status ' + row.statusCls;
      badge.textContent = row.statusText;
      statusCell.appendChild(badge);
      tr.appendChild(statusCell);

      tr.appendChild(makeCell('status-code', row.statusCode === null ? '—' : String(row.statusCode)));
      tr.appendChild(makeCell('type', row.type || '—'));
      tr.appendChild(makeCell('method', row.method || '—'));
      var hostCell = makeCell('host', row.host || '—');
      hostCell.title = row.host || '';
      tr.appendChild(hostCell);

      var urlCell = doc.createElement('td');
      urlCell.className = 'url-cell';
      var url = doc.createElement('span');
      url.className = 'url';
      url.textContent = row.url;
      url.title = row.url;
      urlCell.appendChild(url);
      if (row.url) {
        var copy = doc.createElement('button');
        copy.type = 'button';
        copy.className = 'link subtle copy-url';
        copy.setAttribute('data-copy-url', row.url);
        copy.setAttribute('aria-label', '复制地址 ' + row.url);
        copy.title = '复制地址';
        copy.textContent = '复制';
        urlCell.appendChild(copy);
      }
      tr.appendChild(urlCell);

      tr.appendChild(makeCell('ip', row.ip || '—'));
      tr.appendChild(makeCell('size', formatSize(row.size)));
      tr.appendChild(makeCell('cache', row.cacheText));
      var profileCell = makeCell('profile', row.profile || '—');
      profileCell.title = row.profile || '';
      tr.appendChild(profileCell);

      body.appendChild(tr);
    });

    refreshSortIndicators();

    var countText = '';
    if (allRows.length !== filtered.length) {
      countText = '显示 ' + visible.length + ' / 筛选后 ' + filtered.length + ' / 共 ' + allRows.length + ' 条';
    } else if (allRows.length > MAX_ROWS) {
      countText = '显示最近 ' + MAX_ROWS + ' / ' + allRows.length + ' 条';
    } else {
      countText = allRows.length ? allRows.length + ' 条' : '';
    }
    setText('request-count', countText);

    var empty = $('requests-empty');
    if (empty) {
      empty.hidden = visible.length > 0;
      if (visible.length === 0) {
        if (allRows.length > 0) {
          empty.textContent = '没有符合过滤条件的请求。';
        } else {
          empty.textContent = state.monitorEnabled
            ? '暂无请求。打开或刷新标签页后，这里会显示该标签页的网络请求。'
            : '网络检测已关闭，没有可显示的请求。开启后将重新收集。';
        }
      }
    }

    // 选中的请求已不在当前快照中（如切换标签页/监视器重置）→ 关闭详情。
    if (state.selectedId && !rowWithId(state.selectedId)) {
      state.selectedId = null;
    }
    renderDetail();
  }

  function rowWithId(id) {
    for (var i = 0; i < state.rows.length; i++) {
      if (state.rows[i].id === id) return state.rows[i];
    }
    return null;
  }

  // ── 详情面板 ─────────────────────────────────────────────────────────────

  function detailFields(row) {
    var started = row.startedAt
      ? new Date(row.startedAt).toLocaleString() + ' · ' + formatClock(row.startedAt)
      : '—';
    return [
      ['地址', row.url || '—'],
      ['域名', row.host || '—'],
      ['状态', row.statusText + (row.statusKey && row.statusKey !== row.statusText ? '（' + row.statusKey + '）' : '')],
      ['状态码', row.statusCode === null ? '—' : String(row.statusCode)],
      ['类型', row.type || '—'],
      ['方法', row.method || '—'],
      ['远端 IP', row.ip || '—'],
      ['大小', row.size === null ? '—' : formatSize(row.size) + '（' + row.size + ' 字节）'],
      ['Content-Type', row.contentType || '—'],
      ['缓存', row.cacheText],
      ['情景模式', row.profile || '—'],
      ['开始时间', started],
      ['耗时', row.duration === null ? '—' : row.duration + ' ms'],
      ['请求 ID', row.id],
      ['错误 / 拒绝原因', row.error || '—'],
      ['请求头', formatHeaders(row.request ? row.request.requestHeaders : null)],
      ['响应头', formatHeaders(row.request ? row.request.responseHeaders : null)]
    ];
  }

  function renderDetail() {
    if (!doc) return;
    var panel = $('request-detail');
    if (!panel) return;
    var row = state.selectedId ? rowWithId(state.selectedId) : null;
    if (!row) {
      panel.hidden = true;
      state.selectedId = null;
      state.detailShownId = null;
      return;
    }
    panel.hidden = false;
    setText('detail-title', '请求详情 · ' + (row.url || row.id));
    if (state.detailShownId !== row.id) {
      state.detailShownId = row.id;
      setText('detail-add-rule-status', '');
    }
    var list = $('detail-list');
    if (!list) return;
    list.textContent = '';
    detailFields(row).forEach(function (pair) {
      var dt = doc.createElement('dt');
      dt.textContent = pair[0];
      var dd = doc.createElement('dd');
      dd.textContent = pair[1];
      dd.setAttribute('data-field', pair[0]);
      list.appendChild(dt);
      list.appendChild(dd);
    });
  }

  function selectRequest(id) {
    if (!id) return;
    if (state.selectedId === id) {
      closeDetail();
      return;
    }
    state.selectedId = id;
    renderRequests();
  }

  function closeDetail() {
    state.selectedId = null;
    state.detailShownId = null;
    setText('detail-add-rule-status', '');
    if (doc) {
      var panel = $('request-detail');
      if (panel) panel.hidden = true;
    }
  }

  function setStatusMessage(id, text, tone) {
    var node = $(id);
    if (!node) return;
    node.textContent = text || '';
    if (tone) node.setAttribute('data-tone', tone);
    else node.removeAttribute('data-tone');
  }

  function copyUrl(url) {
    return copyText(url).then(function (ok) {
      setStatusMessage('copy-status', ok ? '已复制地址' : '复制失败', ok ? 'ok' : 'err');
      return ok;
    });
  }

  async function addDetailAsRule() {
    var row = state.selectedId ? rowWithId(state.selectedId) : null;
    if (!row) return;
    var button = $('detail-add-rule');
    if (!row.host) {
      setStatusMessage('detail-add-rule-status', '没有可用的域名，无法加入自动切换规则。', 'err');
      return;
    }
    if (button) button.disabled = true;
    setStatusMessage('detail-add-rule-status', '正在加入自动切换…', '');
    try {
      // 后台通用消息通道（background.coffee 直接分发到 Options 方法）：
      // getState 取当前可加规则的情景模式，addCondition 把该域名加入 HostWildcardCondition。
      var current = await send('getState', { currentProfileName: '', currentProfileCanAddRule: false });
      if (!current || !current.currentProfileCanAddRule || !current.currentProfileName) {
        setStatusMessage('detail-add-rule-status', '当前情景模式不支持加入自动切换规则。', 'err');
        return;
      }
      await send('addCondition', { conditionType: 'HostWildcardCondition', pattern: row.host }, current.currentProfileName);
      setStatusMessage('detail-add-rule-status', '已加入自动切换：' + row.host + ' → ' + current.currentProfileName, 'ok');
    } catch (error) {
      setStatusMessage('detail-add-rule-status', '加入自动切换失败：' + ((error && error.message) || '未知错误'), 'err');
    } finally {
      if (button) button.disabled = false;
    }
  }

  // ── 交互绑定 ─────────────────────────────────────────────────────────────

  function onTableClick(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var sortHeader = target.closest('th[data-key], [data-sort]');
    if (sortHeader) {
      toggleSort(sortHeader.getAttribute('data-key') || sortHeader.getAttribute('data-sort'));
      return;
    }
    var copyButton = target.closest('button[data-copy-url]');
    if (copyButton) {
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      copyUrl(copyButton.getAttribute('data-copy-url'));
      return;
    }
    var row = target.closest('tr.request-row');
    if (row) selectRequest(row.getAttribute('data-request-id'));
  }

  function bindFilterInputs() {
    FILTER_KEYS.forEach(function (key) {
      var input = $('col-filter-' + key);
      if (!input) return;
      input.addEventListener('input', function () {
        state.filters[key] = input.value || '';
        renderRequests();
      });
    });
    var clear = $('clear-filters');
    if (clear) {
      clear.addEventListener('click', function () {
        FILTER_KEYS.forEach(function (key) {
          state.filters[key] = '';
          var input = $('col-filter-' + key);
          if (input) input.value = '';
        });
        renderRequests();
      });
    }
  }

  function bindEvents() {
    var toggle = $('monitor-toggle');
    if (toggle) toggle.addEventListener('change', function () { toggleMonitor(toggle.checked); });
    var table = $('requests-table');
    if (table) table.addEventListener('click', onTableClick);
    bindFilterInputs();
    var tabSelector = $('tab-selector');
    if (tabSelector) {
      tabSelector.addEventListener('change', function () { switchTab(tabSelector.value); });
    }
    var close = $('detail-close');
    if (close) close.addEventListener('click', function () { closeDetail(); });
    var detailCopy = $('detail-copy-url');
    if (detailCopy) {
      detailCopy.addEventListener('click', function () {
        var row = state.selectedId ? rowWithId(state.selectedId) : null;
        if (row && row.url) copyUrl(row.url);
      });
    }
    var addRule = $('detail-add-rule');
    if (addRule) addRule.addEventListener('click', function () { addDetailAsRule(); });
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

  // ── 导出（单测用） ───────────────────────────────────────────────────────

  var api = {
    sortRows: sortRows,
    filterRows: filterRows,
    normalizeRequests: normalizeRequests,
    formatSize: formatSize,
    formatClock: formatClock,
    formatHeaders: formatHeaders,
    hostnameOf: hostnameOf,
    copyText: copyText
  };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.ZeroOmegaNetwork = api;

  // ── 初始化 ───────────────────────────────────────────────────────────────

  // C4（t16）：静态文案先按浏览器语言应用 i18n；后台可读时再按用户 uiLanguage 设置覆盖。
  function applyPageLanguage() {
    var lib = root && (root.ZeroOmegaI18n || root.OmegaI18n);
    if (!lib || !doc) return;
    var nav = (root && root.navigator) || {};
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

  async function init() {
    if (!doc) return;
    applyPageLanguage();
    bindEvents();
    try {
      state.tabId = await resolveTabId();
    } catch (error) {
      state.tabId = null;
    }
    noteTab(state.tabId);
    renderConnection();
    renderAll();
    await loadMonitorOption();
    connectPort();
  }

  if (doc) {
    if (doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
