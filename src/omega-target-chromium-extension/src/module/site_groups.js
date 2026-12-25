'use strict';
/*
 * P2-GEO-02 site groups：下载、缓存、每周刷新与后台求值。
 *
 * 纯逻辑 + 依赖注入（storage / fetch / 时钟 / 加密均可由 opts 替换），
 * 不直接引用 chrome.* —— 由 createChromeManager(chrome) 在后台装配。
 *
 * ── 发布端格式（v1，文档化于此；catalog 不打包进 dist）──────────────────────
 * 指针 latest.json：
 *   { "format": 1, "release": "20261108011013",
 *     "catalog": { "url": "catalog.json", "sha256": "<hex, 可选>", "bytes": 1930000 } }
 *   （也接受 catalog 为字符串 / catalogUrl / url 字段；release 可为 version / tag）
 * catalog.json（≤ MAX_CATALOG_BYTES）：
 *   { "format": 1, "release": "…", "generatedAt": "…", "source": "v2fly/domain-list-community",
 *     "license": "MIT",
 *     "groups": { "<name>": "<v2fly raw text>" | ["raw line", …] | { "domains": […], "attrs": {…} }
 *                              | { "url": "groups/<name>.txt", "chars": 12345 } } }
 *   groups 也可为 [{ name, domains|text|lines|raw|url }] 数组；组级 url 为相对 catalog 的链接，
 *   首次使用时才下载（≤ MAX_LINK_BYTES，原文字符数 ≤ MAX_SITE_GROUP_CHARS），结果缓存进
 *   siteGroupFull（原文）与 siteGroupData（已构建）。
 *
 * ── 四个 storage.local 键 ─────────────────────────────────────────────────────
 *   siteGroupData    已构建的组数据 { name: {domains, attrs, attrNames, skipped, skippedByType} }
 *   siteGroupCatalog 规范化后的目录（含 pendingLinks：尚未下载的组链接）
 *   siteGroupFull    组链接原文缓存 { name: rawText }
 *   siteGroupStatus  { state, from, upToDate, release, updatedAt, lastCheckedAt,
 *                      lastError, errorMessage, storageFull, missingUpstream, groupCount, domainCount,
 *                      lastLinkError, lastLinkErrorGroup }
 * 另有可配置地址键 siteGroupCatalogUrl（默认 DEFAULT_CATALOG_POINTER_URL，不照抄上游 CDN）。
 *
 * 失败降级：下载/超时/超限/哈希不符/非法 JSON/写存储失败 → 保留上一次可用数据（prev 不被覆盖），
 * 只更新 siteGroupStatus（lastError / storageFull / state='failed'）；新目录移除或清空的组也保留
 * 旧副本并计入 missingUpstream。STORAGE_FULL（配额）不抛出，不崩溃，旧副本继续可用。
 */

const Parser = require('../../../../ui/geospoof-sitegroups.js');
const ListParser = require('../../../../ui/geospoof-listformats.js');
const { geoHostMatches } = require('../coffee/action_indicator');
const listLinksModule = require('./list_links.js');
const { ListLinksManager } = listLinksModule;

const SITE_GROUPS_REFRESH_PERIOD_MINUTES = 10080;
const SITE_GROUPS_ALARM = 'site-groups-refresh';
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
const MAX_LINK_BYTES = 10 * 1024 * 1024;
const MAX_SITE_GROUP_CHARS = 5000000;
const FETCH_TIMEOUT_MS = 30000;
const STORAGE_KEYS = {
  data: 'siteGroupData',
  catalog: 'siteGroupCatalog',
  full: 'siteGroupFull',
  status: 'siteGroupStatus',
};
const CATALOG_URL_STORAGE_KEY = 'siteGroupCatalogUrl';
/* 默认指针：本仓库 GitHub Pages 镜像位（可被 siteGroupCatalogUrl / opts.catalogUrl 覆盖）。
   不照抄上游 cdn.geospoof.com；仅当用户实际使用 geosite: 规则或点「立即更新」时才发请求。 */
const DEFAULT_CATALOG_POINTER_URL = 'https://blackcat-guo.github.io/ZeroOmega/site-groups/v1/latest.json';

/* 热门置顶 22 项（顺序即展示顺序；名称与 v2fly geosite 组名一致）。 */
const FEATURED_SITE_GROUPS = [
  'google', 'youtube', 'netflix', 'openai', 'anthropic', 'category-ai-!cn',
  'github', 'microsoft', 'apple', 'amazon', 'primevideo', 'disney', 'hbo',
  'bbc', 'spotify', 'tiktok', 'x', 'meta', 'twitch', 'telegram', 'cn',
  'geolocation-!cn',
];

const MESSAGE_METHODS = [
  'geoSpoofEvaluateScope',
  /* E 包（t10）：内容脚本一次批量解析作用域/站点位置里的 geosite:/list: 令牌。 */
  'geoSpoofResolveScope',
  'geoSpoofSiteGroupsMatch',
  'geoSpoofSiteGroupsStatus',
  'geoSpoofSiteGroupsRefresh',
  /* P2-GEO-03：外链列表（list:https://…）状态查询与按需刷新。 */
  'geoSpoofListLinksStatus',
  'geoSpoofListLinksRefresh',
];

const GROUP_NAME_RE = /^[a-z0-9!-]{1,64}$/;

function makeError(code, message, extra) {
  const e = new Error(message || code);
  e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}

function normalizeGroupName(name) {
  if (typeof name !== 'string') return '';
  const n = name.trim().toLowerCase();
  return GROUP_NAME_RE.test(n) ? n : '';
}

function hasDomains(data) {
  return !!(data && Array.isArray(data.domains) && data.domains.length > 0);
}

function storageErrorCode(error) {
  const msg = String((error && error.message) || error || '');
  if (/QUOTA_BYTES|QUOTA_EXCEEDED|STORAGE_FULL|quota|storage[^\n]*full/i.test(msg)) return 'STORAGE_FULL';
  return 'STORAGE_ERROR';
}

function normalizeErrorCode(error) {
  if (error && typeof error.code === 'string' && error.code) return error.code;
  const msg = String((error && error.message) || error || '');
  if (/abort/i.test(msg)) return 'FETCH_TIMEOUT';
  if (/timeout|timed out/i.test(msg)) return 'FETCH_TIMEOUT';
  return 'FETCH_FAILED';
}

function defaultStatus() {
  return {
    state: 'idle',
    from: 'cache',
    upToDate: false,
    release: null,
    updatedAt: null,
    lastCheckedAt: null,
    lastError: null,
    errorMessage: null,
    storageFull: false,
    missingUpstream: [],
    groupCount: 0,
    domainCount: 0,
    lastLinkError: null,
    lastLinkErrorGroup: null,
  };
}

function normalizeStatus(raw) {
  const base = defaultStatus();
  if (!raw || typeof raw !== 'object') return base;
  for (const key of Object.keys(base)) {
    if (raw[key] !== undefined && raw[key] !== null) base[key] = raw[key];
  }
  if (!Array.isArray(base.missingUpstream)) base.missingUpstream = [];
  return base;
}

function countDomains(map) {
  let total = 0;
  if (map && typeof map === 'object') {
    for (const name of Object.keys(map)) {
      if (hasDomains(map[name])) total += map[name].domains.length;
    }
  }
  return total;
}

function readHeader(res, name) {
  try {
    if (res && res.headers && typeof res.headers.get === 'function') {
      const v = res.headers.get(name);
      if (v != null) return v;
    }
    if (res && res.headers && typeof res.headers === 'object') {
      const key = Object.keys(res.headers).find((k) => k.toLowerCase() === name.toLowerCase());
      if (key != null) return res.headers[key];
    }
  } catch (e) {}
  return null;
}

function decodeUtf8(bytes) {
  if (typeof bytes === 'string') return bytes;
  if (bytes instanceof Uint8Array || bytes instanceof ArrayBuffer) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(u8);
    let out = '';
    for (let i = 0; i < u8.length; i++) out += String.fromCharCode(u8[i]);
    return out;
  }
  return String(bytes == null ? '' : bytes);
}

function hexOf(buffer) {
  const u8 = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < u8.length; i++) out += (u8[i] < 16 ? '0' : '') + u8[i].toString(16);
  return out;
}

/* 单个 HTTP GET：超时（Promise.race，不依赖 fetch 是否尊重 abort）、体积上限、无凭据。
   返回 Uint8Array（或 text 兜底）。错误带 code：FETCH_TIMEOUT / HTTP_ERROR / TOO_LARGE / FETCH_FAILED。 */
function fetchLimited(api, url, maxBytes, timeoutMs) {
  const fetchImpl = api.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (typeof fetchImpl !== 'function') return Promise.reject(makeError('FETCH_FAILED', 'fetch is unavailable'));
  const AbortCtor = api.AbortController || (typeof AbortController !== 'undefined' ? AbortController : null);
  let ctrl = null;
  try { if (AbortCtor) ctrl = new AbortCtor(); } catch (e) { ctrl = null; }
  let attempt;
  try {
    const init = { credentials: 'omit', cache: 'no-store', redirect: 'follow' };
    if (ctrl) init.signal = ctrl.signal;
    attempt = Promise.resolve(fetchImpl(url, init)).then((res) => {
      if (!res || typeof res !== 'object') throw makeError('FETCH_FAILED', 'empty response');
      const status = Number(res.status || 0);
      if (res.ok === false || (status && (status < 200 || status >= 300))) {
        throw makeError('HTTP_ERROR', 'HTTP ' + status, { status });
      }
      const lenHeader = readHeader(res, 'content-length');
      if (lenHeader != null && Number(lenHeader) > maxBytes) {
        try { if (res.body && typeof res.body.cancel === 'function') res.body.cancel(); } catch (e) {}
        throw makeError('TOO_LARGE', 'content-length ' + lenHeader + ' exceeds ' + maxBytes);
      }
      if (typeof res.arrayBuffer === 'function') {
        return res.arrayBuffer().then((buf) => {
          const u8 = new Uint8Array(buf);
          if (u8.length > maxBytes) throw makeError('TOO_LARGE', 'body ' + u8.length + ' exceeds ' + maxBytes);
          return u8;
        });
      }
      if (typeof res.text === 'function') {
        return res.text().then((text) => {
          if (text.length > maxBytes) throw makeError('TOO_LARGE', 'body chars ' + text.length + ' exceeds ' + maxBytes);
          return text;
        });
      }
      throw makeError('FETCH_FAILED', 'response has no body reader');
    });
  } catch (e) {
    attempt = Promise.reject(e);
  }
  /* 防止超时后 attempt 的迟到拒绝成为未处理拒绝。 */
  attempt.catch(() => {});
  const setT = api.setTimeout || (typeof setTimeout === 'function' ? setTimeout : null);
  const clearT = api.clearTimeout || (typeof clearTimeout === 'function' ? clearTimeout : null);
  if (typeof setT !== 'function') return attempt;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setT(() => {
      try { if (ctrl && typeof ctrl.abort === 'function') ctrl.abort(); } catch (e) {}
      reject(makeError('FETCH_TIMEOUT', 'request timed out after ' + timeoutMs + 'ms'));
    }, timeoutMs);
  });
  return Promise.race([attempt, timeout]).then(
    (v) => { if (timer != null && typeof clearT === 'function') clearT(timer); return v; },
    (e) => { if (timer != null && typeof clearT === 'function') clearT(timer); throw e; }
  );
}

function asString(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/* 解析 latest.json 指针。返回 {ok, release, catalogUrl, sha256, bytes} 或 {ok:false,error,reason}。 */
function parsePointer(raw, pointerUrl) {
  let p = raw;
  if (typeof raw === 'string') {
    try { p = JSON.parse(raw); } catch (e) { return { ok: false, error: 'INVALID_POINTER', reason: 'latest.json is not valid JSON' }; }
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    return { ok: false, error: 'INVALID_POINTER', reason: 'pointer must be an object' };
  }
  const release = asString(p.release) || asString(p.version) || asString(p.tag) || null;
  const ref = p.catalog !== undefined ? p.catalog : (p.catalogUrl !== undefined ? p.catalogUrl : p.url);
  let catalogRef = null, sha256 = null, bytes = null;
  if (typeof ref === 'string') catalogRef = ref;
  else if (ref && typeof ref === 'object') {
    catalogRef = ref.url || ref.href || null;
    sha256 = asString(ref.sha256);
    if (ref.bytes != null && isFinite(Number(ref.bytes))) bytes = Number(ref.bytes);
    else if (ref.size != null && isFinite(Number(ref.size))) bytes = Number(ref.size);
  }
  if (!catalogRef || typeof catalogRef !== 'string') {
    return { ok: false, error: 'INVALID_POINTER', reason: 'catalog url missing' };
  }
  let catalogUrl;
  try { catalogUrl = new URL(catalogRef, pointerUrl).href; } catch (e) {
    return { ok: false, error: 'INVALID_POINTER', reason: 'catalog url is not resolvable' };
  }
  if (!/^https?:\/\//i.test(catalogUrl)) {
    return { ok: false, error: 'INVALID_POINTER', reason: 'catalog url must be http(s)' };
  }
  return { ok: true, release, catalogUrl, sha256: sha256 ? sha256.toLowerCase() : null, bytes };
}

function normalizeSpec(value) {
  if (typeof value === 'string') return { type: 'raw', text: value };
  if (Array.isArray(value)) return { type: 'raw', lines: value };
  if (value && typeof value === 'object') {
    if (typeof value.url === 'string') return { type: 'link', url: value.url };
    if (typeof value.text === 'string') return { type: 'raw', text: value.text };
    if (typeof value.raw === 'string') return { type: 'raw', text: value.raw };
    if (Array.isArray(value.lines)) return { type: 'raw', lines: value.lines };
    if (Array.isArray(value.domains)) return { type: 'built', data: value };
    if (Array.isArray(value.list)) return { type: 'built', data: value };
    if (value.data != null) return normalizeSpec(value.data);
  }
  return { type: 'invalid' };
}

/* 规范化 catalog.json。groups 可为对象映射或数组。返回 {ok:true, catalog:{…, groups:map}, invalidGroups}。 */
function normalizeCatalog(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch (e) { return { ok: false, error: 'INVALID_CATALOG', reason: 'catalog is not valid JSON' }; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'INVALID_CATALOG', reason: 'catalog must be an object' };
  }
  const format = obj.format == null ? 1 : Number(obj.format);
  if (format !== 1) return { ok: false, error: 'UNSUPPORTED_CATALOG_FORMAT', reason: 'unsupported catalog format ' + obj.format };
  const entries = obj.groups !== undefined ? obj.groups : obj.lists;
  if (entries == null || typeof entries !== 'object') {
    return { ok: false, error: 'INVALID_CATALOG', reason: 'catalog.groups missing' };
  }
  const groups = {};
  let invalidGroups = 0;
  const add = (name, value) => {
    const n = normalizeGroupName(name);
    if (!n) { invalidGroups++; return; }
    groups[n] = value;
  };
  if (Array.isArray(entries)) {
    for (const item of entries) {
      if (!item || typeof item !== 'object') { invalidGroups++; continue; }
      const name = item.name;
      let value = item;
      if (item.value !== undefined) value = item.value;
      else if (item.text !== undefined) value = { text: item.text };
      else if (item.raw !== undefined) value = { raw: item.raw };
      else if (item.lines !== undefined) value = { lines: item.lines };
      else if (item.url !== undefined) value = { url: item.url };
      add(name, value);
    }
  } else {
    for (const key of Object.keys(entries)) add(key, entries[key]);
  }
  if (!Object.keys(groups).length) {
    return { ok: false, error: 'INVALID_CATALOG', reason: 'catalog has no valid groups' };
  }
  return {
    ok: true,
    invalidGroups,
    catalog: {
      format: 1,
      release: asString(obj.release) || asString(obj.version) || asString(obj.tag) || null,
      generatedAt: asString(obj.generatedAt) || null,
      source: asString(obj.source) || null,
      license: asString(obj.license) || null,
      groups,
    },
  };
}

/* 组链接原文的字符数（字符串或行数组）。 */
function rawCharCount(spec) {
  if (spec.type !== 'raw') return 0;
  if (typeof spec.text === 'string') return spec.text.length;
  if (Array.isArray(spec.lines)) {
    let n = 0;
    for (const line of spec.lines) if (typeof line === 'string') n += line.length;
    return n;
  }
  return 0;
}

function emptySkipped() {
  return { regexp: 0, keyword: 0, include: 0, invalid: 0, unsupported: 0 };
}

function addSkipped(target, src) {
  if (!src) return;
  target.regexp += src.regexp || 0;
  target.keyword += src.keyword || 0;
  target.include += src.include || 0;
  target.invalid += src.invalid || 0;
  target.unsupported += src.unsupported || 0;
}

/* ───────────────────────────── 协调器 ───────────────────────────── */

class SiteGroupsManager {
  constructor(api, options) {
    this._api = api || {};
    this._options = options || {};
    this._data = {};
    this._catalog = null;
    this._full = {};
    this._status = defaultStatus();
    this._storedCatalogUrl = '';
    this._loaded = false;
    this._loading = null;
    this._inflight = null;
    this._compiled = new Map();
    this._used = false;
    /* P2-GEO-03：外链列表下载/缓存/匹配（同源注入 api：storage/fetchImpl/now）。 */
    const llOptions = Object.assign({}, (options && options.listLinksOptions) || {});
    if (typeof llOptions.getGeoConfig !== 'function') {
      if (typeof this._options.getGeoConfig === 'function') llOptions.getGeoConfig = this._options.getGeoConfig;
      else if (typeof this._api.getGeoConfig === 'function') llOptions.getGeoConfig = this._api.getGeoConfig;
    }
    this._listLinks = (options && options.listLinks) || (api && api.listLinks) || new ListLinksManager(this._api, llOptions);
  }

  _now() {
    if (typeof this._api.now === 'function') return this._api.now();
    return Date.now();
  }

  async load() {
    if (this._loaded) return this;
    if (this._loading) return this._loading;
    const storage = this._api.storage;
    if (!storage || typeof storage.get !== 'function') {
      this._loaded = true;
      return this;
    }
    this._loading = (async () => {
      let items = {};
      try {
        items = (await storage.get([
          STORAGE_KEYS.data, STORAGE_KEYS.catalog, STORAGE_KEYS.full,
          STORAGE_KEYS.status, CATALOG_URL_STORAGE_KEY,
        ])) || {};
      } catch (e) {
        items = {};
      }
      const data = items[STORAGE_KEYS.data];
      this._data = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
      const catalog = items[STORAGE_KEYS.catalog];
      this._catalog = catalog && typeof catalog === 'object' && !Array.isArray(catalog) ? catalog : null;
      const full = items[STORAGE_KEYS.full];
      this._full = full && typeof full === 'object' && !Array.isArray(full) ? full : {};
      this._status = normalizeStatus(items[STORAGE_KEYS.status]);
      const cu = items[CATALOG_URL_STORAGE_KEY];
      this._storedCatalogUrl = typeof cu === 'string' ? cu.trim() : '';
      if (typeof this._status.groupCount !== 'number' || !this._status.groupCount) {
        this._status.groupCount = Object.keys(this._data).length;
      }
      if (typeof this._status.domainCount !== 'number' || !this._status.domainCount) {
        this._status.domainCount = countDomains(this._data);
      }
      this._loaded = true;
      return this;
    })();
    try {
      await this._loading;
    } finally {
      this._loading = null;
    }
    return this;
  }

  getStatus() {
    const s = this._status || defaultStatus();
    return {
      state: s.state,
      from: s.from,
      upToDate: !!s.upToDate,
      release: s.release || null,
      updatedAt: s.updatedAt != null ? s.updatedAt : null,
      lastCheckedAt: s.lastCheckedAt != null ? s.lastCheckedAt : null,
      lastError: s.lastError || null,
      errorMessage: s.errorMessage || null,
      storageFull: !!s.storageFull,
      missingUpstream: Array.isArray(s.missingUpstream) ? s.missingUpstream.slice() : [],
      groupCount: s.groupCount || 0,
      domainCount: s.domainCount || 0,
      lastLinkError: s.lastLinkError || null,
      lastLinkErrorGroup: s.lastLinkErrorGroup || null,
      hasData: this._hasUsableData(),
      pendingLinks: this._pendingLinks().length,
      catalogRelease: (this._catalog && this._catalog.release) || s.release || null,
    };
  }

  _hasUsableData() {
    return Object.keys(this._data || {}).some((name) => hasDomains(this._data[name]));
  }

  _pendingLinks() {
    const pending = (this._catalog && this._catalog.pendingLinks) || {};
    return Object.keys(pending).filter((name) => !hasDomains(this._data[name]));
  }

  /* 只在存储里写 siteGroupStatus（小对象）；失败静默（配额满时也要尽量留下状态）。 */
  async _safeWriteStatusOnly() {
    const storage = this._api.storage;
    if (!storage || typeof storage.set !== 'function') return false;
    try {
      await storage.set({ [STORAGE_KEYS.status]: this._status });
      return true;
    } catch (e) {
      return false;
    }
  }

  async _resolvePointerUrl() {
    let configured = this._options.catalogUrl;
    if (typeof configured === 'function') {
      try { configured = configured(); } catch (e) { configured = null; }
    }
    if (typeof configured === 'string' && configured.trim()) return configured.trim();
    if (this._storedCatalogUrl) return this._storedCatalogUrl;
    return DEFAULT_CATALOG_POINTER_URL;
  }

  async _sha256Hex(bytes) {
    if (typeof this._api.sha256 === 'function') {
      try { return String(await this._api.sha256(bytes)).toLowerCase(); } catch (e) { return null; }
    }
    const c = this._api.crypto || (typeof crypto !== 'undefined' ? crypto : null);
    if (!c || !c.subtle || typeof c.subtle.digest !== 'function') return null;
    try {
      const buf = bytes instanceof Uint8Array ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes;
      const digest = await c.subtle.digest('SHA-256', buf);
      return hexOf(digest);
    } catch (e) {
      return null;
    }
  }

  /* 从已规范化的 catalog 构建组数据（内联 raw/built 立即构建；组链接登记 pendingLinks，
     若 siteGroupFull 已有原文则直接重建，离线可用）。 */
  _buildCatalog(catalog, baseUrl) {
    const map = {};
    const pendingLinks = {};
    const stats = emptySkipped();
    let tooLarge = 0;
    let invalid = 0;
    const prevFull = this._full || {};
    for (const name of Object.keys(catalog.groups)) {
      const spec = normalizeSpec(catalog.groups[name]);
      if (spec.type === 'invalid') { invalid++; continue; }
      if (spec.type === 'link') {
        let linkUrl;
        try { linkUrl = new URL(spec.url, baseUrl).href; } catch (e) { invalid++; continue; }
        if (!/^https?:\/\//i.test(linkUrl)) { invalid++; continue; }
        pendingLinks[name] = linkUrl;
        if (typeof prevFull[name] === 'string' && prevFull[name].length <= MAX_SITE_GROUP_CHARS) {
          const data = Parser.buildGroupData(prevFull[name]);
          map[name] = data;
          addSkipped(stats, data.skippedByType);
        }
        continue;
      }
      if (spec.type === 'raw') {
        const chars = rawCharCount(spec);
        if (chars > MAX_SITE_GROUP_CHARS) { tooLarge++; continue; }
        const data = Parser.buildGroupData(spec.text != null ? spec.text : spec.lines);
        map[name] = data;
        addSkipped(stats, data.skippedByType);
        continue;
      }
      if (spec.type === 'built') {
        const data = Parser.buildGroupData(spec.data);
        map[name] = data;
        addSkipped(stats, data.skippedByType);
      }
    }
    return { map, pendingLinks, stats, tooLarge, invalid };
  }

  /* 下载/刷新目录。force=false 时同 release 直接 UpToDate；并发调用共享同一个 inflight。 */
  refresh(opts) {
    if (this._inflight) return this._inflight;
    const options = opts || {};
    this._inflight = this._doRefresh(options).catch((e) => {
      /* _doRefresh 已处理所有已知错误；这里兜底不让异常逃逸。 */
      return { ok: false, error: normalizeErrorCode(e), message: String((e && e.message) || e), keptPrevious: this._hasUsableData() };
    });
    const clear = () => { this._inflight = null; };
    this._inflight.then(clear, clear);
    return this._inflight;
  }

  updateNow(force) {
    return this.refresh({ force: force !== false, reason: 'manual' });
  }

  async _doRefresh(options) {
    await this.load();
    const force = options.force === true;
    const reason = options.reason || 'manual';
    const prev = { data: this._data, catalog: this._catalog, full: this._full };
    const ptrUrl = await this._resolvePointerUrl();
    if (!/^https?:\/\//i.test(ptrUrl)) {
      this._status = Object.assign({}, this._status, {
        state: 'failed', from: reason, lastError: 'INVALID_POINTER_URL', errorMessage: 'catalog pointer must be http(s)',
        lastCheckedAt: this._now(), upToDate: false, storageFull: false,
      });
      await this._safeWriteStatusOnly();
      return { ok: false, error: 'INVALID_POINTER_URL', keptPrevious: this._hasUsableData() };
    }
    this._status = Object.assign({}, this._status, { state: 'updating', from: reason, lastError: null, errorMessage: null, upToDate: false });
    await this._safeWriteStatusOnly();
    try {
      const ptrBytes = await fetchLimited(this._api, ptrUrl, MAX_CATALOG_BYTES, FETCH_TIMEOUT_MS);
      const pointer = parsePointer(decodeUtf8(ptrBytes), ptrUrl);
      if (!pointer.ok) throw makeError(pointer.error, pointer.reason || pointer.error);
      const lastRelease = this._status.release || (this._catalog && this._catalog.release) || null;
      if (!force && pointer.release && lastRelease === pointer.release && this._hasUsableData()) {
        this._status = Object.assign({}, this._status, {
          state: 'ready', from: reason, upToDate: true, release: lastRelease,
          lastCheckedAt: this._now(), lastError: null, errorMessage: null, storageFull: false,
        });
        await this._safeWriteStatusOnly();
        return { ok: true, upToDate: true, release: lastRelease, groups: this._status.groupCount, domains: this._status.domainCount };
      }
      if (pointer.bytes != null && pointer.bytes > MAX_CATALOG_BYTES) {
        throw makeError('TOO_LARGE', 'catalog bytes ' + pointer.bytes + ' exceeds ' + MAX_CATALOG_BYTES);
      }
      const catBytes = await fetchLimited(this._api, pointer.catalogUrl, MAX_CATALOG_BYTES, FETCH_TIMEOUT_MS);
      if (pointer.sha256) {
        const computed = await this._sha256Hex(catBytes);
        if (computed && computed !== pointer.sha256) throw makeError('HASH_MISMATCH', 'catalog sha256 mismatch');
      }
      const norm = normalizeCatalog(decodeUtf8(catBytes));
      if (!norm.ok) throw makeError(norm.error, norm.reason || norm.error);
      const catalog = norm.catalog;
      catalog.release = catalog.release || pointer.release || null;
      catalog.pointerUrl = ptrUrl;
      catalog.catalogUrl = pointer.catalogUrl;
      catalog.invalidGroups = norm.invalidGroups || 0;
      const built = this._buildCatalog(catalog, pointer.catalogUrl);
      /* 合并：新数据优先；新目录缺失/清空的组保留旧副本（last usable copy）并记 missingUpstream。 */
      const merged = {};
      const missing = [];
      const prevData = prev.data || {};
      for (const name of Object.keys(built.map)) {
        const d = built.map[name];
        if (hasDomains(d)) merged[name] = d;
        else if (hasDomains(prevData[name])) { merged[name] = prevData[name]; missing.push(name); }
        else merged[name] = d;
      }
      for (const name of Object.keys(prevData)) {
        if (!Object.prototype.hasOwnProperty.call(built.map, name) && hasDomains(prevData[name])) {
          merged[name] = prevData[name];
          missing.push(name);
        }
      }
      catalog.pendingLinks = built.pendingLinks;
      const now = this._now();
      const domainCount = countDomains(merged);
      const groupCount = Object.keys(merged).length;
      const newStatus = {
        state: 'ready', from: reason, upToDate: false,
        release: catalog.release || pointer.release || null,
        updatedAt: now, lastCheckedAt: now, lastError: null, errorMessage: null, storageFull: false,
        missingUpstream: missing, groupCount, domainCount,
        lastLinkError: null, lastLinkErrorGroup: null,
      };
      const payload = {
        [STORAGE_KEYS.data]: merged,
        [STORAGE_KEYS.catalog]: catalog,
        [STORAGE_KEYS.full]: prev.full || {},
        [STORAGE_KEYS.status]: newStatus,
      };
      try {
        if (!this._api.storage || typeof this._api.storage.set !== 'function') throw makeError('STORAGE_ERROR', 'storage unavailable');
        await this._api.storage.set(payload);
      } catch (e) {
        const code = storageErrorCode(e);
        /* 写失败：内存与持久化都保留旧副本，只把状态写成失败（尽量落盘）。 */
        this._data = prev.data; this._catalog = prev.catalog; this._full = prev.full;
        const failedStatus = Object.assign({}, this._status, {
          state: 'failed', from: reason, lastError: code, errorMessage: String((e && e.message) || e),
          storageFull: code === 'STORAGE_FULL', lastCheckedAt: now, upToDate: false,
          missingUpstream: [], groupCount: Object.keys(prev.data || {}).length, domainCount: countDomains(prev.data),
        });
        this._status = failedStatus;
        await this._safeWriteStatusOnly();
        return { ok: false, error: code, storageFull: code === 'STORAGE_FULL', keptPrevious: this._hasUsableData(), message: failedStatus.errorMessage };
      }
      this._data = merged; this._catalog = catalog; this._full = prev.full || {};
      this._status = newStatus; this._compiled.clear(); this._used = true;
      return {
        ok: true, upToDate: false, release: newStatus.release,
        groups: groupCount, domains: domainCount, missingUpstream: missing.slice(),
        invalidGroups: norm.invalidGroups || 0, tooLargeGroups: built.tooLarge, invalidGroupSpecs: built.invalid,
        skipped: built.stats.regexp + built.stats.keyword + built.stats.include + built.stats.invalid + built.stats.unsupported,
        skippedByType: built.stats, pendingLinks: Object.keys(built.pendingLinks).length,
      };
    } catch (e) {
      const code = normalizeErrorCode(e);
      const kept = this._hasUsableData();
      this._status = Object.assign({}, this._status, {
        state: 'failed', from: reason, lastError: code, errorMessage: String((e && e.message) || e),
        lastCheckedAt: this._now(), upToDate: false, storageFull: false,
        missingUpstream: [], groupCount: Object.keys(prev.data || {}).length, domainCount: countDomains(prev.data),
      });
      await this._safeWriteStatusOnly();
      return { ok: false, error: code, message: String((e && e.message) || e), keptPrevious: kept };
    }
  }

  /* 取某组已构建数据；无数据时：先尝试首次使用下载（无 catalog），再按 pendingLink 懒下载原文。 */
  async ensureGroupData(name) {
    await this.load();
    const key = normalizeGroupName(name);
    if (!key) return null;
    this._used = true;
    if (hasDomains(this._data[key])) return this._data[key];
    if (!this._catalog) {
      await this.refresh({ force: false, reason: 'first-use' });
      if (hasDomains(this._data[key])) return this._data[key];
    }
    const pending = (this._catalog && this._catalog.pendingLinks) || {};
    const linkUrl = pending[key];
    if (!linkUrl) return hasDomains(this._data[key]) ? this._data[key] : null;
    try {
      const bytes = await fetchLimited(this._api, linkUrl, MAX_LINK_BYTES, FETCH_TIMEOUT_MS);
      const text = decodeUtf8(bytes);
      if (text.length > MAX_SITE_GROUP_CHARS) throw makeError('TOO_LARGE', 'group text exceeds ' + MAX_SITE_GROUP_CHARS + ' chars');
      const data = Parser.buildGroupData(text);
      if (!hasDomains(data)) throw makeError('EMPTY_GROUP_DATA', 'group ' + key + ' has no usable domains');
      const newData = Object.assign({}, this._data); newData[key] = data;
      const newFull = Object.assign({}, this._full); newFull[key] = text;
      const newStatus = Object.assign({}, this._status, {
        state: this._status.state === 'updating' ? 'ready' : this._status.state,
        groupCount: Object.keys(newData).length, domainCount: countDomains(newData),
        lastLinkError: null, lastLinkErrorGroup: null,
      });
      try {
        await this._api.storage.set({
          [STORAGE_KEYS.data]: newData,
          [STORAGE_KEYS.full]: newFull,
          [STORAGE_KEYS.status]: newStatus,
        });
      } catch (e) {
        const code = storageErrorCode(e);
        this._status = Object.assign({}, this._status, { lastLinkError: code, lastLinkErrorGroup: key, storageFull: code === 'STORAGE_FULL' });
        await this._safeWriteStatusOnly();
        return hasDomains(this._data[key]) ? this._data[key] : null;
      }
      this._data = newData; this._full = newFull; this._status = newStatus; this._compiled.clear();
      return data;
    } catch (e) {
      const code = normalizeErrorCode(e);
      this._status = Object.assign({}, this._status, { lastLinkError: code, lastLinkErrorGroup: key });
      await this._safeWriteStatusOnly();
      return hasDomains(this._data[key]) ? this._data[key] : null;
    }
  }

  _compiledForToken(parsed, data) {
    const cached = this._compiled.get(parsed.token);
    if (cached) return cached;
    const domains = Parser.resolveDomainList(data, parsed.attrs);
    const compiled = Parser.compileDomainList(domains);
    this._compiled.set(parsed.token, compiled);
    return compiled;
  }

  /* 后台求值：allowlist / denylist 下按顶层 URL 判定是否在范围。
     普通 Filters 模式（`=host`/`*.host`/路径/端口…）用与内容脚本同语义的 geoHostMatches；
     `geosite:<name>[@attr]` 在后台查已缓存（或懒下载）的组数据并匹配 hostname。
     返回给页面只需 {inScope}（见 handleMessage）。 */
  async evaluateScope(geo, target) {
    await this.load();
    const g = geo && typeof geo === 'object' ? geo : {};
    const mode = g.scopeMode;
    if (mode !== 'allowlist' && mode !== 'denylist') {
      /* 范围=全部时无需判定；但若配置了外链列表（listLinks），顺手按 TTL 惰性预热缓存。 */
      if (Array.isArray(g.listLinks)) {
        for (const raw of g.listLinks) {
          const p = ListParser.parseListLink(raw);
          if (!p.ok) continue;
          this._used = true;
          try { await this._listLinks.ensureEntry(p.link, {}); } catch (e) { /* 失败已记录在副本状态里 */ }
        }
      }
      return { inScope: true, matched: false, mode: 'all', evaluated: 0, unavailable: 0 };
    }
    let url = '';
    let hostname = '';
    if (typeof target === 'string' && target.trim()) {
      const raw = target.trim();
      try {
        const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'http://' + raw + '/');
        if (u.protocol === 'http:' || u.protocol === 'https:') { url = u.href; hostname = u.hostname; }
      } catch (e) { url = ''; hostname = ''; }
    }
    const scopeList = Array.isArray(g.scopeList) ? g.scopeList : [];
    /* P2-GEO-03：geoSpoof.listLinks 里的外链列表同样是范围条目（与 scopeList 合并去重）。
       list: 条目 → 后台下载/缓存的列表 entries 匹配；geosite: → 站点组；其它 → geoHostMatches。 */
    const configuredListLinks = Array.isArray(g.listLinks) ? g.listLinks : [];
    const seenEntries = Object.create(null);
    const list = [];
    for (const raw of scopeList.concat(configuredListLinks)) {
      if (typeof raw !== 'string') continue;
      const text = raw.trim();
      if (!text || seenEntries[text]) continue;
      seenEntries[text] = true;
      list.push(text);
    }
    let hit = false, evaluated = 0, unavailable = 0;
    let listEvaluated = 0, listMatched = 0, listUnavailable = 0;
    for (const pattern of list) {
      const isListToken = /^list:/i.test(pattern);
      const looksLikeUrl = /^https?:\/\//i.test(pattern);
      const parsedList = isListToken || looksLikeUrl ? ListParser.parseListLink(pattern) : null;
      if (isListToken || (parsedList && parsedList.ok)) {
        this._used = true;
        if (!parsedList.ok) { unavailable++; listUnavailable++; continue; }
        if (!hostname) continue;
        const r = await this._listLinks.match(hostname, parsedList.link);
        if (r.unavailable) { unavailable++; listUnavailable++; continue; }
        listEvaluated++; evaluated++;
        if (r.matched) { hit = true; listMatched++; break; }
        continue;
      }
      if (/^geosite:/i.test(pattern)) {
        this._used = true;
        const parsed = Parser.parseGeositeToken(pattern);
        if (!parsed.ok) { unavailable++; continue; }
        let compiled = this._compiled.get(parsed.token);
        if (!compiled) {
          const data = await this.ensureGroupData(parsed.name);
          if (!data) { unavailable++; continue; }
          compiled = Parser.compileDomainList(Parser.resolveDomainList(data, parsed.attrs));
          if (!compiled || compiled.size === 0) { unavailable++; this._compiled.set(parsed.token, compiled || Parser.compileDomainList([])); continue; }
          this._compiled.set(parsed.token, compiled);
        }
        if (!compiled || compiled.size === 0) continue;
        evaluated++;
        if (hostname && Parser.matchesDomainList(hostname, compiled)) { hit = true; break; }
      } else {
        if (!url) continue;
        evaluated++;
        if (geoHostMatches(pattern, url)) { hit = true; break; }
      }
    }
    return {
      inScope: mode === 'allowlist' ? hit : !hit, matched: hit, mode, evaluated, unavailable,
      listLinks: { evaluated: listEvaluated, matched: listMatched, unavailable: listUnavailable },
    };
  }

  /* E 包（t10）：内容脚本专用批量令牌解析。与 evaluateScope 共用组缓存/列表缓存与懒下载，
     但不短路：逐个令牌返回 {token, kind, matched, entries, unavailable, error}。
     - entries：geosite 为属性过滤后组条目数（compiled.size），list 为列表条目数（用于站点位置优先级：条目少者优先）；
     - 未知组/下载失败/语法非法/空组 → matched:false, unavailable:true, error，不回抛（内容脚本记 unknownToken）；
     - geoSpoofEvaluateScope 的返回形状保持不变（{result:{inScope}}），供旧调用方/测试。 */
  async resolveScopeTokens(tokens, target) {
    await this.load();
    const list = Array.isArray(tokens) ? tokens : [];
    let url = '';
    let hostname = '';
    if (typeof target === 'string' && target.trim()) {
      const raw = target.trim();
      try {
        const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'http://' + raw + '/');
        if (u.protocol === 'http:' || u.protocol === 'https:') { url = u.href; hostname = u.hostname; }
      } catch (e) { url = ''; hostname = ''; }
    }
    const out = [];
    const seen = Object.create(null);
    for (const raw of list) {
      if (typeof raw !== 'string') continue;
      const text = raw.trim();
      if (!text) continue;
      /* geosite 组名/属性规范为小写：按规范令牌去重（geosite:OpenAI 与 geosite:openai 同一条）。 */
      const dedupeKey = /^geosite:/i.test(text) ? 'geosite:' + text.slice(8).toLowerCase() : text;
      if (seen[dedupeKey]) continue;
      seen[dedupeKey] = true;
      const isListToken = /^list:/i.test(text);
      const looksLikeUrl = /^https?:\/\//i.test(text);
      const parsedList = isListToken || looksLikeUrl ? ListParser.parseListLink(text) : null;
      if (isListToken || (parsedList && parsedList.ok)) {
        this._used = true;
        if (!parsedList || !parsedList.ok) {
          out.push({ token: text, kind: 'list', matched: false, entries: 0, unavailable: true,
            error: (parsedList && (parsedList.error || parsedList.code)) || 'LINK_INVALID', reason: (parsedList && parsedList.reason) || null });
          continue;
        }
        const linkToken = parsedList.link || parsedList.token || ('list:' + parsedList.url);
        if (!hostname) {
          out.push({ token: linkToken, kind: 'list', matched: false, entries: 0, unavailable: false, error: null });
          continue;
        }
        const r = await this._listLinks.match(hostname, parsedList.link || linkToken);
        const unavailable = r.unavailable === true;
        const entries = typeof r.count === 'number' && isFinite(r.count) ? r.count : 0;
        out.push({
          token: linkToken, kind: 'list', matched: r.matched === true && !unavailable, entries,
          unavailable, error: unavailable ? (r.error || r.lastError || 'LINK_UNAVAILABLE') : null,
        });
        continue;
      }
      if (/^geosite:/i.test(text)) {
        this._used = true;
        const norm = 'geosite:' + text.slice(8).toLowerCase();
        const parsed = Parser.parseGeositeToken(norm);
        if (!parsed.ok) {
          out.push({ token: norm, kind: 'geosite', matched: false, entries: 0, unavailable: true, error: parsed.error || 'INVALID_TOKEN' });
          continue;
        }
        let compiled = this._compiled.get(parsed.token);
        if (!compiled) {
          const data = await this.ensureGroupData(parsed.name);
          if (!data) {
            out.push({ token: parsed.token, kind: 'geosite', matched: false, entries: 0, unavailable: true, error: 'GROUP_UNAVAILABLE' });
            continue;
          }
          compiled = Parser.compileDomainList(Parser.resolveDomainList(data, parsed.attrs));
          if (!compiled) compiled = Parser.compileDomainList([]);
          this._compiled.set(parsed.token, compiled);
        }
        const entries = compiled.size || 0;
        if (!entries) {
          out.push({ token: parsed.token, kind: 'geosite', matched: false, entries: 0, unavailable: true, error: 'GROUP_EMPTY' });
          continue;
        }
        const matched = !!hostname && Parser.matchesDomainList(hostname, compiled);
        out.push({ token: parsed.token, kind: 'geosite', matched, entries, unavailable: false, error: null });
        continue;
      }
      /* 防御性支持普通模式（内容脚本只发送令牌，不发送普通模式）。 */
      out.push({ token: text, kind: 'pattern', matched: !!(url && geoHostMatches(text, url)), entries: 1, unavailable: false, error: null });
    }
    return { tokens: out, url, hostname };
  }

  /* 单个 geosite token 对 hostname 求值（供 UI 提示/测试；后台内部使用同一数据）。 */
  async matchToken(hostname, token) {
    await this.load();
    const parsed = Parser.parseGeositeToken(token);
    if (!parsed.ok) return { matched: false, error: parsed.error };
    this._used = true;
    const host = typeof hostname === 'string' ? hostname.trim() : '';
    if (!host) return { matched: false, error: 'INVALID_HOST' };
    const data = await this.ensureGroupData(parsed.name);
    if (!data) return { matched: false, unavailable: true, group: parsed.name, attrs: parsed.attrs };
    const compiled = this._compiledForToken(parsed, data);
    return { matched: Parser.matchesDomainList(host, compiled), group: parsed.name, attrs: parsed.attrs };
  }

  isInUse() {
    if (this._used) return true;
    if (this._listLinks && typeof this._listLinks.isInUse === 'function' && this._listLinks.isInUse()) return true;
    if (this._catalog) return true;
    return Object.keys(this._data || {}).length > 0;
  }

  listGroups() {
    if (!this._catalog || !this._catalog.groups) return [];
    const out = [];
    for (const name of Object.keys(this._catalog.groups)) {
      const data = this._data[name];
      out.push({ name, domains: hasDomains(data) ? data.domains.length : 0, pending: !hasDomains(data) && !!(this._catalog.pendingLinks && this._catalog.pendingLinks[name]) });
    }
    return out;
  }

  /* 返回给消息层的响应；非本模块方法返回 null。 */
  async handleMessage(request) {
    if (!request || typeof request.method !== 'string') return null;
    const method = request.method;
    if (MESSAGE_METHODS.indexOf(method) < 0) return null;
    switch (method) {
      case 'geoSpoofEvaluateScope': {
        let geo = request.geo && typeof request.geo === 'object' ? request.geo : null;
        if (!geo && typeof this._options.getGeoConfig === 'function') {
          try { geo = this._options.getGeoConfig(); } catch (e) { geo = null; }
        }
        if (!geo && typeof this._api.getGeoConfig === 'function') {
          try { geo = this._api.getGeoConfig(); } catch (e) { geo = null; }
        }
        const r = await this.evaluateScope(geo || {}, request.url || request.hostname || '');
        /* 页面只收「是否在范围」。 */
        return { result: { inScope: r.inScope === true } };
      }
      case 'geoSpoofResolveScope': {
        const r = await this.resolveScopeTokens(request.tokens || request.scopeList || [], request.url || request.hostname || '');
        return { result: r };
      }
      case 'geoSpoofSiteGroupsMatch': {
        const r = await this.matchToken(request.hostname || request.host || '', request.token || '');
        return { result: { matched: r.matched === true, unavailable: r.unavailable === true, error: r.error || null } };
      }
      case 'geoSpoofSiteGroupsStatus': {
        await this.load();
        return { result: this.getStatus() };
      }
      case 'geoSpoofSiteGroupsRefresh': {
        const r = await this.refresh({ force: request.force !== false, reason: request.reason || 'manual' });
        return { result: r };
      }
      /* P2-GEO-03：外链列表状态与按需刷新（惰性 TTL 之外的手动触发；不引入常驻定时器）。 */
      case 'geoSpoofListLinksStatus': {
        const s = await this._listLinks.getStatus();
        return { result: s };
      }
      case 'geoSpoofListLinksRefresh': {
        const geo = request.geo && typeof request.geo === 'object' ? request.geo : undefined;
        const r = await this._listLinks.refresh({ force: request.force !== false, reason: request.reason || 'manual', geo });
        return { result: r };
      }
      default:
        return null;
    }
  }
}

/* 用 chrome.* 装配一个后台管理器。storage.local 的 get/set 回调式包装为 Promise；
   fetch 用 SW 全局 fetch；错误时 chrome.runtime.lastError → reject(message)（配额满可被分类 STORAGE_FULL）。 */
function createChromeManager(chrome, overrides) {
  if (!chrome || !chrome.storage || !chrome.storage.local) {
    throw new Error('chrome.storage.local is unavailable');
  }
  const local = chrome.storage.local;
  const api = {
    storage: {
      get(keys) {
        return new Promise((resolve, reject) => {
          let done = false;
          const finish = (items, err) => {
            if (done) return;
            done = true;
            if (err) reject(err); else resolve(items || {});
          };
          try {
            const maybe = local.get(keys, (items) => {
              const le = chrome.runtime && chrome.runtime.lastError;
              finish(items, le ? new Error(le.message || String(le)) : null);
            });
            if (maybe && typeof maybe.then === 'function') {
              maybe.then((items) => finish(items, null), (e) => finish(null, e));
            }
          } catch (e) { finish(null, e); }
        });
      },
      set(items) {
        return new Promise((resolve, reject) => {
          let done = false;
          const finish = (err) => {
            if (done) return;
            done = true;
            if (err) reject(err); else resolve();
          };
          try {
            const maybe = local.set(items, () => {
              const le = chrome.runtime && chrome.runtime.lastError;
              finish(le ? new Error(le.message || String(le)) : null);
            });
            if (maybe && typeof maybe.then === 'function') {
              maybe.then(() => finish(null), (e) => finish(e));
            }
          } catch (e) { finish(e); }
        });
      },
    },
    fetchImpl: typeof fetch === 'function' ? (url, init) => fetch(url, init) : null,
  };
  if (overrides && typeof overrides.fetchImpl === 'function') api.fetchImpl = overrides.fetchImpl;
  const options = Object.assign({}, overrides || {});
  const mgr = new SiteGroupsManager(api, options);
  return mgr;
}

module.exports = {
  SiteGroupsManager,
  createChromeManager,
  parsePointer,
  normalizeCatalog,
  normalizeGroupName,
  normalizeSpec,
  fetchLimited,
  storageErrorCode,
  DEFAULT_CATALOG_POINTER_URL,
  CATALOG_URL_STORAGE_KEY,
  STORAGE_KEYS,
  SITE_GROUPS_REFRESH_PERIOD_MINUTES,
  SITE_GROUPS_ALARM,
  MAX_CATALOG_BYTES,
  MAX_LINK_BYTES,
  MAX_SITE_GROUP_CHARS,
  FETCH_TIMEOUT_MS,
  FEATURED_SITE_GROUPS,
  MESSAGE_METHODS,
  /* P2-GEO-03 外链列表（list:https://…）：下载/缓存/匹配。 */
  ListLinksManager,
  ListLinks: listLinksModule,
  LIST_LINKS_STORAGE_KEY: listLinksModule.LIST_LINKS_STORAGE_KEY,
  LIST_LINKS_TTL_MS: listLinksModule.LIST_LINKS_TTL_MS,
  LIST_LINKS_RETRY_COOLDOWN_MS: listLinksModule.LIST_LINKS_RETRY_COOLDOWN_MS,
  LIST_LINKS_REFRESH_PERIOD_MINUTES: listLinksModule.LIST_LINKS_REFRESH_PERIOD_MINUTES,
};
