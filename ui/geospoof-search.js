/*
 * GeoSpoof P2-GEO-04：Nominatim 城市搜索（正向 / 反向）。
 *
 * 设计约束（见 docs/FEATURE_PLAN_FULL.md §5.2）：
 *  - 仅在用户点击「搜索」或选中结果时才访问 https://nominatim.openstreetmap.org；
 *  - 固定 User-Agent: GeoSpoof-Extension/1.0，正向 limit=10 / addressdetails=1，查询 <3 字符直接返回 []；
 *  - 客户端串行限速 ≤1 请求/秒；单次超时 GEOCODING_TIMEOUT=5000ms；失败重试 MAX_RETRIES=2（1s / 2s 退避）；
 *  - 错误统一映射为 code = 'TIMEOUT' | 'NETWORK'；失败时保留手工 #geo-lat / #geo-lng 输入；
 *  - 反向结果按坐标 4 位小数（约 11m）缓存在 chrome.storage.session 的 reverseGeo: 键；
 *  - 搜索 UI：每个结果是真 <button>（键盘可达），显示名称 + 5 位小数坐标，状态区 role=status / aria-live=polite。
 *
 * 本文件不申请任何新权限，不读取系统剪贴板；仅用户主动触发时向 Nominatim 发起请求。
 * 暴露 window.GeoSpoofSearch 供 ui/options.js 挂载；纯函数与 createClient 可直接在 Node 中测试。
 */
(function (root, factory) {
  'use strict';
  var api = factory(root || {});
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GeoSpoofSearch = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (root) {
  'use strict';

  var NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
  var NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';
  var USER_AGENT = 'GeoSpoof-Extension/1.0';
  var GEOCODING_TIMEOUT = 5000;
  var MAX_RETRIES = 2;
  var BACKOFF_BASE_MS = 1000;
  var MIN_QUERY_LENGTH = 3;
  var MAX_RESULTS = 5;
  var RATE_LIMIT_MS = 1000;
  var REVERSE_CACHE_PREFIX = 'reverseGeo:';
  var REVERSE_CACHE_PRECISION = 4;

  var SEARCH_TEXT = {
    tooShort: '请输入至少 3 个字符后再搜索。',
    loading: '正在搜索…',
    found: '找到 {n} 个结果，已按相关度排序（最多显示 5 个）。点击结果可填入坐标。',
    empty: '没有找到匹配的城市，请换个关键词，或手工填写坐标。'
  };

  function normalizeQuery(query) {
    return String(query == null ? '' : query).replace(/\s+/g, ' ').trim();
  }

  function toFiniteNumber(value) {
    var n = typeof value === 'number' ? value : parseFloat(String(value == null ? '' : value));
    return isFinite(n) ? n : NaN;
  }

  function buildSearchUrl(query) {
    var q = normalizeQuery(query);
    return NOMINATIM_SEARCH_URL + '?q=' + encodeURIComponent(q) +
      '&format=json&limit=10&addressdetails=1';
  }

  function buildReverseUrl(lat, lng) {
    return NOMINATIM_REVERSE_URL + '?format=json&lat=' + encodeURIComponent(String(Number(lat))) +
      '&lon=' + encodeURIComponent(String(Number(lng))) + '&zoom=10&addressdetails=1';
  }

  function reverseCacheKey(lat, lng) {
    return REVERSE_CACHE_PREFIX + Number(lat).toFixed(REVERSE_CACHE_PRECISION) + ',' +
      Number(lng).toFixed(REVERSE_CACHE_PRECISION);
  }

  /*
   * 结果打分（docs/audit/gap-matrix-geospoof.md §6.1.2）：
   *   city +10、type city +20、type town +15、type administrative +10、
   *   class place / boundary +5、road / street −20、building / house −20、
   *   highway −15、amenity −10、importance × 10。
   */
  function scoreResult(item) {
    if (!item || typeof item !== 'object') return 0;
    var address = item.address && typeof item.address === 'object' ? item.address : {};
    var type = String(item.type || '');
    var category = String(item['class'] || item.category || '');
    var score = 0;

    if (address.city) score += 10;
    if (type === 'city') score += 20;
    else if (type === 'town') score += 15;
    else if (type === 'administrative') score += 10;

    if (category === 'place' || category === 'boundary') score += 5;
    if (category === 'road' || category === 'street' || type === 'road' || type === 'street') score -= 20;
    if (category === 'building' || type === 'building' || type === 'house') score -= 20;
    if (category === 'highway') score -= 15;
    if (category === 'amenity') score -= 10;

    var importance = Number(item.importance);
    if (isFinite(importance)) score += importance * 10;
    return score;
  }

  function normalizeResult(item) {
    item = item && typeof item === 'object' ? item : {};
    var address = item.address && typeof item.address === 'object' ? item.address : {};
    var lat = toFiniteNumber(item.lat);
    var lon = toFiniteNumber(item.lon != null ? item.lon : item.lng);
    var displayName = String(item.display_name || item.name || '').trim();
    if (!displayName) {
      displayName = isFinite(lat) && isFinite(lon) ? lat.toFixed(5) + ', ' + lon.toFixed(5) : '';
    }
    var shortName = String(item.name || address.city || address.town || address.village || displayName);
    return {
      displayName: displayName,
      name: shortName,
      lat: lat,
      lon: lon,
      type: String(item.type || ''),
      category: String(item['class'] || item.category || ''),
      importance: isFinite(Number(item.importance)) ? Number(item.importance) : 0,
      address: address,
      score: scoreResult(item)
    };
  }

  // 打分排序后取前 MAX_RESULTS（5）；分数相同按 importance 降序，再按名称稳定排序。
  function rankResults(items) {
    if (!Array.isArray(items)) return [];
    return items
      .map(normalizeResult)
      .filter(function (r) { return isFinite(r.lat) && isFinite(r.lon); })
      .sort(function (a, b) {
        if (b.score !== a.score) return b.score - a.score;
        if (b.importance !== a.importance) return b.importance - a.importance;
        return a.displayName < b.displayName ? -1 : (a.displayName > b.displayName ? 1 : 0);
      })
      .slice(0, MAX_RESULTS);
  }

  function makeError(code, cause) {
    var message = code === 'TIMEOUT'
      ? 'Nominatim 请求超时（TIMEOUT）'
      : (code === 'NETWORK' ? 'Nominatim 请求失败（NETWORK）' : '坐标无效（' + code + '）');
    var error = new Error(message);
    error.name = 'GeocodeError';
    error.code = code;
    if (cause) error.cause = cause;
    return error;
  }

  function errorText(error) {
    var code = error && error.code;
    if (code === 'TIMEOUT') {
      return '搜索超时（TIMEOUT）：Nominatim 5 秒内没有响应，已重试 2 次。请稍后再试，或手工填写坐标。';
    }
    if (code === 'NETWORK') {
      return '网络不可用（NETWORK）：无法连接 Nominatim。请检查网络后重试，或手工填写坐标。';
    }
    return '搜索失败：' + ((error && error.message) || '未知错误');
  }

  // chrome.storage.session 适配；不可用时静默降级为无缓存（不影响搜索/手工输入）。
  function defaultSession() {
    try {
      var chromeApi = root && root.chrome;
      var session = chromeApi && chromeApi.storage && chromeApi.storage.session;
      if (session && typeof session.get === 'function' && typeof session.set === 'function') {
        return {
          get: function (key) {
            return new Promise(function (resolve) {
              try {
                session.get([key], function (items) {
                  try { void (chromeApi.runtime && chromeApi.runtime.lastError); } catch (e) {}
                  resolve(items && items[key]);
                });
              } catch (e) { resolve(undefined); }
            });
          },
          set: function (key, value) {
            return new Promise(function (resolve) {
              try {
                var payload = {};
                payload[key] = value;
                session.set(payload, function () {
                  try { void (chromeApi.runtime && chromeApi.runtime.lastError); } catch (e) {}
                  resolve();
                });
              } catch (e) { resolve(); }
            });
          }
        };
      }
    } catch (e) {}
    return {
      get: function () { return Promise.resolve(undefined); },
      set: function () { return Promise.resolve(); }
    };
  }

  /*
   * 创建 Nominatim 客户端。deps 可注入（测试用）：
   *   fetch(url, init), now(), sleep(ms), setTimeout(fn, ms), clearTimeout(id), AbortController,
   *   session: { get(key)=>Promise<value|undefined>, set(key,value)=>Promise },
   *   timeoutMs, backoffBaseMs, rateLimitMs（可调小以测试；默认取规范常量）。
   */
  function createClient(deps) {
    deps = deps || {};
    var fetchFn = deps.fetch || function (url, init) {
      if (!root || typeof root.fetch !== 'function') return Promise.reject(new TypeError('fetch unavailable'));
      return root.fetch(url, init);
    };
    var now = typeof deps.now === 'function' ? deps.now : function () { return Date.now(); };
    var sleep = typeof deps.sleep === 'function' ? deps.sleep : function (ms) {
      return new Promise(function (resolve) { root.setTimeout(resolve, ms); });
    };
    var setT = typeof deps.setTimeout === 'function' ? deps.setTimeout : function (fn, ms) { return root.setTimeout(fn, ms); };
    var clearT = typeof deps.clearTimeout === 'function' ? deps.clearTimeout : function (id) { root.clearTimeout(id); };
    var AbortCtl = deps.AbortController || (root && root.AbortController) || null;
    var session = deps.session || defaultSession();
    var timeoutMs = deps.timeoutMs > 0 ? deps.timeoutMs : GEOCODING_TIMEOUT;
    var backoffBaseMs = deps.backoffBaseMs >= 0 ? deps.backoffBaseMs : BACKOFF_BASE_MS;
    var rateLimitMs = deps.rateLimitMs >= 0 ? deps.rateLimitMs : RATE_LIMIT_MS;
    var lastRequestAt = -Infinity;

    function waitForSlot() {
      var wait = lastRequestAt + rateLimitMs - now();
      if (wait > 0) return Promise.resolve(sleep(wait));
      return Promise.resolve();
    }

    function fetchOnce(url) {
      return new Promise(function (resolve, reject) {
        var controller = AbortCtl ? new AbortCtl() : null;
        var settled = false;
        var timer = setT(function () {
          if (settled) return;
          settled = true;
          try { if (controller && typeof controller.abort === 'function') controller.abort(); } catch (e) {}
          reject(makeError('TIMEOUT'));
        }, timeoutMs);
        function finish(err, value) {
          if (settled) return;
          settled = true;
          try { clearT(timer); } catch (e) {}
          if (err) reject(err); else resolve(value);
        }
        var init = {
          method: 'GET',
          headers: { 'Accept': 'application/json', 'User-Agent': USER_AGENT },
          credentials: 'omit',
          cache: 'no-store'
        };
        if (controller) init.signal = controller.signal;
        Promise.resolve()
          .then(function () { return fetchFn(url, init); })
          .then(function (res) {
            if (!res || !res.ok) throw makeError('NETWORK');
            return Promise.resolve().then(function () { return res.json(); }).catch(function () { throw makeError('NETWORK'); });
          })
          .then(function (data) { finish(null, data); }, function (err) {
            finish(err && err.code ? err : makeError('NETWORK', err));
          });
      });
    }

    async function request(url) {
      var lastError = null;
      for (var attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        await waitForSlot();
        lastRequestAt = now();
        try {
          return await fetchOnce(url);
        } catch (err) {
          lastError = err && err.code ? err : makeError('NETWORK', err);
          if (attempt < MAX_RETRIES) {
            await sleep(backoffBaseMs * Math.pow(2, attempt)); // 1s / 2s
          }
        }
      }
      throw lastError || makeError('NETWORK');
    }

    async function search(query) {
      var q = normalizeQuery(query);
      if (q.length < MIN_QUERY_LENGTH) return [];
      var data = await request(buildSearchUrl(q));
      return rankResults(data);
    }

    async function reverse(lat, lng) {
      var latitude = toFiniteNumber(lat);
      var longitude = toFiniteNumber(lng);
      if (!isFinite(latitude) || !isFinite(longitude) ||
          latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        throw makeError('INVALID_COORDINATES');
      }
      var key = reverseCacheKey(latitude, longitude);
      var cached;
      try { cached = await session.get(key); } catch (e) { cached = undefined; }
      if (cached && typeof cached === 'object' && cached.displayName) return cached;

      var data = await request(buildReverseUrl(latitude, longitude));
      if (!data || typeof data !== 'object' || data.error) throw makeError('NETWORK');
      var result = normalizeResult(data);
      // 反向接口在只给坐标时 lat/lon 字段通常回传；缺失时用请求坐标补全。
      if (!isFinite(result.lat)) result.lat = latitude;
      if (!isFinite(result.lon)) result.lon = longitude;
      try { await session.set(key, result); } catch (e) {}
      return result;
    }

    return {
      search: search,
      reverse: reverse,
      constants: {
        GEOCODING_TIMEOUT: GEOCODING_TIMEOUT,
        MAX_RETRIES: MAX_RETRIES,
        BACKOFF_BASE_MS: BACKOFF_BASE_MS,
        MIN_QUERY_LENGTH: MIN_QUERY_LENGTH,
        MAX_RESULTS: MAX_RESULTS,
        RATE_LIMIT_MS: RATE_LIMIT_MS,
        REVERSE_CACHE_PREFIX: REVERSE_CACHE_PREFIX,
        REVERSE_CACHE_PRECISION: REVERSE_CACHE_PRECISION
      }
    };
  }

  // 默认懒加载客户端：只有真正调用 search / reverse 时才取 window.fetch 等运行时引用。
  var defaultClient = null;
  function getDefaultClient() {
    if (!defaultClient) defaultClient = createClient({});
    return defaultClient;
  }

  /*
   * 挂载搜索 UI（#geo-search-form 等）。由 ui/options.js 在 init 时调用一次。
   * opts: { onPick(lat, lon, displayName), client?, document? }
   * 幂等：同一 document 重复 mount 直接返回。
   */
  var mountedDocs = typeof WeakSet === 'function' ? new WeakSet() : null;
  function mount(opts) {
    opts = opts || {};
    var doc = opts.document || (root && root.document);
    if (!doc || typeof doc.getElementById !== 'function') return null;
    if (mountedDocs) {
      if (mountedDocs.has(doc)) return null;
      mountedDocs.add(doc);
    } else if (doc.__geospoofSearchMounted) {
      return null;
    } else {
      doc.__geospoofSearchMounted = true;
    }
    var form = doc.getElementById('geo-search-form');
    var input = doc.getElementById('geo-search');
    var submitBtn = doc.getElementById('geo-search-submit');
    var clearBtn = doc.getElementById('geo-search-clear');
    var statusEl = doc.getElementById('geo-search-status');
    var list = doc.getElementById('geo-search-results');
    if (!form || !input || !submitBtn || !statusEl || !list) return null;

    var client = opts.client || getDefaultClient();
    var searchSeq = 0;
    var reverseSeq = 0;

    function setStatus(text) {
      if (statusEl) statusEl.textContent = text;
    }

    function renderResults(results) {
      list.textContent = '';
      results.forEach(function (r) {
        var li = doc.createElement('li');
        li.className = 'geo-result-item';
        var button = doc.createElement('button');
        button.setAttribute('type', 'button');
        button.className = 'geo-result';
        button.setAttribute('data-lat', r.lat.toFixed(6));
        button.setAttribute('data-lon', r.lon.toFixed(6));
        var nameSpan = doc.createElement('span');
        nameSpan.className = 'geo-result-name';
        nameSpan.textContent = r.displayName;
        var coordsSpan = doc.createElement('span');
        coordsSpan.className = 'geo-result-coords';
        coordsSpan.textContent = r.lat.toFixed(5) + ', ' + r.lon.toFixed(5);
        button.appendChild(nameSpan);
        button.appendChild(coordsSpan);
        button.addEventListener('click', function () { pick(r); });
        li.appendChild(button);
        list.appendChild(li);
      });
    }

    function pick(r) {
      var my = ++reverseSeq;
      var summary = r.displayName + '（' + r.lat.toFixed(5) + ', ' + r.lon.toFixed(5) + '）';
      if (typeof opts.onPick === 'function') {
        try { opts.onPick(r.lat, r.lon, r.displayName); } catch (e) {}
      }
      setStatus('已填入坐标：' + summary + '。可继续调整时区偏移后保存。');
      // 反向解析仅用于补充显示名称；失败不影响已填入的坐标（降级要求）。
      Promise.resolve()
        .then(function () { return client.reverse(r.lat, r.lon); })
        .then(function (rev) {
          if (my !== reverseSeq || !rev) return;
          setStatus('已填入坐标：' + summary + '；反向解析：' + (rev.displayName || r.displayName));
        })
        .catch(function () { /* 保留已填入坐标与提示 */ });
    }

    async function doSearch() {
      var q = normalizeQuery(input.value);
      if (q.length < MIN_QUERY_LENGTH) {
        searchSeq++;
        renderResults([]);
        setStatus(SEARCH_TEXT.tooShort);
        return;
      }
      var my = ++searchSeq;
      submitBtn.disabled = true;
      setStatus(SEARCH_TEXT.loading);
      try {
        var results = await client.search(q);
        if (my !== searchSeq) return;
        renderResults(results);
        setStatus(results.length ? SEARCH_TEXT.found.replace('{n}', String(results.length)) : SEARCH_TEXT.empty);
      } catch (err) {
        if (my !== searchSeq) return;
        renderResults([]);
        setStatus(errorText(err));
      } finally {
        if (my === searchSeq) submitBtn.disabled = false;
      }
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      doSearch();
    });
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        searchSeq++;
        reverseSeq++;
        submitBtn.disabled = false;
        input.value = '';
        renderResults([]);
        setStatus('');
        if (typeof input.focus === 'function') input.focus();
      });
    }

    return { client: client, search: doSearch };
  }

  return {
    constants: {
      NOMINATIM_SEARCH_URL: NOMINATIM_SEARCH_URL,
      NOMINATIM_REVERSE_URL: NOMINATIM_REVERSE_URL,
      USER_AGENT: USER_AGENT,
      GEOCODING_TIMEOUT: GEOCODING_TIMEOUT,
      MAX_RETRIES: MAX_RETRIES,
      BACKOFF_BASE_MS: BACKOFF_BASE_MS,
      MIN_QUERY_LENGTH: MIN_QUERY_LENGTH,
      MAX_RESULTS: MAX_RESULTS,
      RATE_LIMIT_MS: RATE_LIMIT_MS,
      REVERSE_CACHE_PREFIX: REVERSE_CACHE_PREFIX,
      REVERSE_CACHE_PRECISION: REVERSE_CACHE_PRECISION
    },
    SEARCH_TEXT: SEARCH_TEXT,
    normalizeQuery: normalizeQuery,
    buildSearchUrl: buildSearchUrl,
    buildReverseUrl: buildReverseUrl,
    reverseCacheKey: reverseCacheKey,
    scoreResult: scoreResult,
    normalizeResult: normalizeResult,
    rankResults: rankResults,
    errorText: errorText,
    createClient: createClient,
    mount: mount
  };
});
