'use strict';
/*
 * P2-GEO-03（后台部分）：外链列表（`list:https://…`）下载、缓存与求值。
 *
 * 复用 ui/geospoof-listformats.js：parseListLink / fetchListLink / compileListEntries /
 * matchesListEntries（仅 https、无凭据、≤10MB、≤5 次重定向、30s 超时、手动重定向）。
 *
 * ── 缓存（chrome.storage.local，单键）────────────────────────────────────────
 *   geoSpoofListLinks = {
 *     version: 1,
 *     entries: { "<list:https://…>": { link, url, ok, entries:[patterns], count, format,
 *                                      bytes, skipped, skippedByType, updatedAt,
 *                                      lastCheckedAt, lastError, errorMessage } },
 *     status:  { state, updatedAt, lastCheckedAt, lastError, errorMessage,
 *                linkCount, okCount, failedCount, storageFull }
 *   }
 *   惰性加载（首次求值/查询时才读）。没有任何常驻 setInterval。
 *
 * ── 节流与失败降级 ──────────────────────────────────────────────────────────
 *   - 成功副本在 TTL（默认 24h）内直接复用，不发请求；过期后下次用到时按需刷新。
 *   - 下载失败/超时/超限/非法内容：旧副本保留（entries 与 updatedAt 不动），只记
 *     lastError / lastCheckedAt；TTL 过期后的失败副本仍可继续匹配（stale=true）。
 *   - 失败后冷却期（默认 5 分钟）内不重复请求同一链接，避免网络差时反复打。
 *   - 首次就失败（无旧副本）：记录 ok:false，unavailable=true 不命中；冷却期满再试。
 *   - 写存储失败（STORAGE_FULL/配额）：不抛出、不崩溃；内存副本继续可用，status.storageFull=true。
 */

const Parser = require('../../../../ui/geospoof-listformats.js');

const LIST_LINKS_STORAGE_KEY = 'geoSpoofListLinks';
const LIST_LINKS_TTL_MS = 24 * 60 * 60 * 1000;
const LIST_LINKS_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_LIST_LINKS = 32;
const MAX_LINK_BYTES = Parser.MAX_LINK_BYTES;
const MAX_REDIRECTS = Parser.MAX_REDIRECTS;
const FETCH_TIMEOUT_MS = Parser.FETCH_TIMEOUT_MS;
const LIST_LINKS_REFRESH_PERIOD_MINUTES = 1440;

function defaultStatus() {
  return {
    state: 'idle',
    updatedAt: 0,
    lastCheckedAt: 0,
    lastError: null,
    errorMessage: '',
    linkCount: 0,
    okCount: 0,
    failedCount: 0,
    storageFull: false,
  };
}

function normalizeStatus(raw) {
  const s = defaultStatus();
  if (!raw || typeof raw !== 'object') return s;
  if (typeof raw.state === 'string') s.state = raw.state;
  for (const k of ['updatedAt', 'lastCheckedAt']) {
    if (typeof raw[k] === 'number' && isFinite(raw[k])) s[k] = raw[k];
  }
  if (typeof raw.lastError === 'string' && raw.lastError) s.lastError = raw.lastError;
  if (typeof raw.errorMessage === 'string') s.errorMessage = raw.errorMessage;
  for (const k of ['linkCount', 'okCount', 'failedCount']) {
    if (typeof raw[k] === 'number' && isFinite(raw[k])) s[k] = raw[k];
  }
  s.storageFull = raw.storageFull === true;
  return s;
}

/* 存储异常分类：配额满（STORAGE_FULL）与其它错误区分，均不抛出。 */
function storageErrorCode(err) {
  const text = err && (err.message || err.name) ? String(err.message || err.name) : String(err || '');
  if (/QUOTA|quota|STORAGE_FULL|storage full|MAX_WRITE_OPERATIONS|MAX_ITEMS|exceeded/i.test(text)) {
    return 'STORAGE_FULL';
  }
  return 'STORAGE_ERROR';
}

class ListLinksManager {
  constructor(api, options) {
    this._api = api || {};
    this._options = options || {};
    this._entries = Object.create(null);
    this._status = defaultStatus();
    this._loaded = false;
    this._loading = null;
    this._inflight = new Map();
    this._compiled = new Map();
    this._ttlMs = typeof this._options.ttlMs === 'number' && this._options.ttlMs >= 0
      ? this._options.ttlMs : LIST_LINKS_TTL_MS;
    this._retryCooldownMs = typeof this._options.retryCooldownMs === 'number' && this._options.retryCooldownMs >= 0
      ? this._options.retryCooldownMs : LIST_LINKS_RETRY_COOLDOWN_MS;
    this._timeoutMs = typeof this._options.timeoutMs === 'number' && this._options.timeoutMs >= 0
      ? this._options.timeoutMs : FETCH_TIMEOUT_MS;
    this._maxLinks = typeof this._options.maxLinks === 'number' && this._options.maxLinks > 0
      ? Math.floor(this._options.maxLinks) : MAX_LIST_LINKS;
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
        items = (await storage.get([LIST_LINKS_STORAGE_KEY])) || {};
      } catch (e) {
        items = {};
      }
      const raw = items[LIST_LINKS_STORAGE_KEY];
      const entries = raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object' && !Array.isArray(raw.entries)
        ? raw.entries : {};
      const next = Object.create(null);
      for (const key of Object.keys(entries)) {
        const rec = entries[key];
        if (!rec || typeof rec !== 'object') continue;
        next[key] = {
          link: typeof rec.link === 'string' ? rec.link : key,
          url: typeof rec.url === 'string' ? rec.url : '',
          ok: rec.ok !== false,
          entries: Array.isArray(rec.entries) ? rec.entries.filter((x) => typeof x === 'string') : [],
          count: typeof rec.count === 'number' ? rec.count : 0,
          format: typeof rec.format === 'string' ? rec.format : '',
          bytes: typeof rec.bytes === 'number' ? rec.bytes : 0,
          skipped: typeof rec.skipped === 'number' ? rec.skipped : 0,
          skippedByType: rec.skippedByType && typeof rec.skippedByType === 'object' ? rec.skippedByType : {},
          updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : 0,
          lastCheckedAt: typeof rec.lastCheckedAt === 'number' ? rec.lastCheckedAt : 0,
          lastError: typeof rec.lastError === 'string' && rec.lastError ? rec.lastError : null,
          errorMessage: typeof rec.errorMessage === 'string' ? rec.errorMessage : '',
        };
      }
      this._entries = next;
      this._status = normalizeStatus(raw && raw.status);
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

  _payload() {
    const entries = {};
    for (const key of Object.keys(this._entries)) entries[key] = this._entries[key];
    return {
      version: 1,
      entries,
      status: Object.assign({}, this._status),
      updatedAt: this._status.updatedAt || 0,
    };
  }

  async _persist() {
    const storage = this._api.storage;
    if (!storage || typeof storage.set !== 'function') return { ok: true, skipped: true };
    try {
      await storage.set({ [LIST_LINKS_STORAGE_KEY]: this._payload() });
      this._status.storageFull = false;
      return { ok: true };
    } catch (e) {
      const code = storageErrorCode(e);
      this._status.storageFull = code === 'STORAGE_FULL';
      this._status.lastError = code;
      this._status.errorMessage = e && e.message ? String(e.message) : String(e || '');
      return { ok: false, error: code };
    }
  }

  _result(rec, stale) {
    const usable = !!rec && rec.ok !== false && Array.isArray(rec.entries);
    return {
      link: rec && rec.link ? rec.link : '',
      ok: usable,
      entries: usable ? rec.entries : null,
      count: rec && typeof rec.count === 'number' ? rec.count : 0,
      updatedAt: rec && rec.updatedAt ? rec.updatedAt : 0,
      lastCheckedAt: rec && rec.lastCheckedAt ? rec.lastCheckedAt : 0,
      lastError: rec && rec.lastError ? rec.lastError : null,
      errorMessage: rec && rec.errorMessage ? rec.errorMessage : '',
      stale: stale === true,
      unavailable: !usable,
    };
  }

  /* 当前配置里的外链列表：geoSpoof.listLinks 与 scopeList 中的 list: 令牌（规范化、去重、封顶）。 */
  configuredLinks(geo) {
    let g = geo;
    if (!g || typeof g !== 'object') {
      g = null;
      if (typeof this._options.getGeoConfig === 'function') {
        try { g = this._options.getGeoConfig(); } catch (e) { g = null; }
      }
      if (!g && typeof this._api.getGeoConfig === 'function') {
        try { g = this._api.getGeoConfig(); } catch (e) { g = null; }
      }
    }
    g = g && typeof g === 'object' ? g : {};
    const out = [];
    const seen = Object.create(null);
    const push = (raw) => {
      if (typeof raw !== 'string') return;
      const parsed = Parser.parseListLink(raw);
      if (!parsed.ok) return;
      if (seen[parsed.link]) return;
      if (out.length >= this._maxLinks) return;
      seen[parsed.link] = true;
      out.push(parsed.link);
    };
    const lists = Array.isArray(g.listLinks) ? g.listLinks : [];
    for (const raw of lists) push(raw);
    const scope = Array.isArray(g.scopeList) ? g.scopeList : [];
    for (const raw of scope) {
      if (typeof raw !== 'string') continue;
      if (/^list:/i.test(raw.trim()) || Parser.parseListLink(raw).ok) push(raw);
    }
    return out;
  }

  /* 取一条链接的可用副本：TTL 内复用；过期/强制时下载；失败保留旧副本并进入冷却。 */
  async ensureEntry(rawLink, opts) {
    opts = opts || {};
    const parsed = Parser.parseListLink(rawLink);
    if (!parsed.ok) {
      return {
        link: typeof rawLink === 'string' ? rawLink.trim() : '',
        ok: false, entries: null, count: 0, updatedAt: 0, lastCheckedAt: 0,
        lastError: parsed.error || 'LINK_INVALID', errorMessage: parsed.reason || '',
        stale: false, unavailable: true,
      };
    }
    const link = parsed.link;
    await this.load();
    const now = this._now();
    const force = opts.force === true;
    const prev = this._entries[link] || null;
    const hasCopy = !!(prev && prev.ok !== false && Array.isArray(prev.entries));

    if (!force && hasCopy) {
      const age = now - (prev.updatedAt || 0);
      if (age < this._ttlMs) return this._result(prev, false);
      if (prev.lastError && (now - (prev.lastCheckedAt || 0)) < this._retryCooldownMs) {
        return this._result(prev, true);
      }
    }
    if (!force && !hasCopy) {
      const ref = prev || null;
      const checked = ref ? (ref.lastCheckedAt || 0) : 0;
      if (checked && (now - checked) < this._retryCooldownMs) return this._result(ref, true);
    }
    if (this._inflight.has(link)) return this._inflight.get(link);
    const p = this._doFetch(link, parsed, prev).then((r) => r, (e) => {
      const msg = e && e.message ? String(e.message) : String(e || '');
      return this._result(prev, true);
    });
    this._inflight.set(link, p);
    try {
      return await p;
    } finally {
      this._inflight.delete(link);
    }
  }

  async _doFetch(link, parsed, prev) {
    const fetchOpts = {
      fetchImpl: this._api.fetchImpl,
      maxBytes: MAX_LINK_BYTES,
      maxRedirects: MAX_REDIRECTS,
      timeoutMs: this._timeoutMs,
    };
    let res = null;
    try {
      res = await Parser.fetchListLink(link, fetchOpts);
    } catch (e) {
      res = { ok: false, error: 'LINK_FAILED', reason: '列表下载失败：' + (e && e.message ? e.message : String(e || '')) };
    }
    const at = this._now();
    if (res && res.ok === true) {
      const entries = Array.isArray(res.entries) ? res.entries.slice() : [];
      const rec = {
        link,
        url: typeof res.url === 'string' && res.url ? res.url : parsed.url || '',
        ok: true,
        entries,
        count: typeof res.count === 'number' ? res.count : entries.length,
        format: typeof res.format === 'string' ? res.format : '',
        bytes: typeof res.bytes === 'number' ? res.bytes : 0,
        skipped: typeof res.skipped === 'number' ? res.skipped : 0,
        skippedByType: res.skippedByType && typeof res.skippedByType === 'object' ? res.skippedByType : {},
        updatedAt: at,
        lastCheckedAt: at,
        lastError: null,
        errorMessage: '',
      };
      this._entries[link] = rec;
      this._recount(at, null, '');
      await this._persist();
      return this._result(rec, false);
    }

    const code = res && (res.error || res.code) ? String(res.error || res.code) : 'LINK_FAILED';
    const msg = res && res.reason ? String(res.reason) : '';
    if (prev && prev.ok !== false && Array.isArray(prev.entries)) {
      /* 失败保旧：entries 与 updatedAt 不变，仅记录失败信息（旧副本仍可匹配）。 */
      const kept = Object.assign({}, prev, { lastCheckedAt: at, lastError: code, errorMessage: msg });
      this._entries[link] = kept;
      this._recount(at, code, msg);
      await this._persist();
      return this._result(kept, true);
    }
    const failed = {
      link,
      url: parsed.url || '',
      ok: false,
      entries: [],
      count: 0,
      format: '',
      bytes: 0,
      skipped: 0,
      skippedByType: {},
      updatedAt: 0,
      lastCheckedAt: at,
      lastError: code,
      errorMessage: msg,
    };
    this._entries[link] = failed;
    this._recount(at, code, msg);
    await this._persist();
    return this._result(failed, true);
  }

  _recount(at, lastError, errorMessage) {
    const keys = Object.keys(this._entries);
    let okCount = 0;
    let failedCount = 0;
    for (const k of keys) {
      const rec = this._entries[k];
      if (rec && rec.ok !== false && Array.isArray(rec.entries)) okCount++;
      else failedCount++;
    }
    const s = this._status;
    s.linkCount = keys.length;
    s.okCount = okCount;
    s.failedCount = failedCount;
    s.lastCheckedAt = at;
    s.updatedAt = at;
    s.lastError = lastError || null;
    s.errorMessage = errorMessage || '';
    if (failedCount === 0) s.state = keys.length ? 'ready' : 'idle';
    else if (okCount > 0) s.state = 'partial';
    else s.state = 'failed';
  }

  /* hostname 是否命中该链接的副本。失败且无旧副本 → unavailable，不命中。 */
  async match(hostname, rawLink) {
    const parsed = Parser.parseListLink(rawLink);
    if (!parsed.ok) {
      return { matched: false, unavailable: true, error: parsed.error || 'LINK_INVALID', link: '' };
    }
    const link = parsed.link;
    const host = typeof hostname === 'string' ? hostname.trim() : '';
    if (!host) return { matched: false, unavailable: false, error: null, link };
    const rec = await this.ensureEntry(link, {});
    if (!rec || rec.unavailable || !Array.isArray(rec.entries)) {
      return {
        matched: false, unavailable: true, error: rec && rec.lastError ? rec.lastError : 'LINK_UNAVAILABLE',
        link, stale: true, count: rec ? rec.count : 0,
      };
    }
    let compiled = this._compiled.get(link);
    /* 以 entries 数组引用作版本戳：强制刷新即便发生在同一毫秒（updatedAt 相同）也会重建匹配器。 */
    if (!compiled || compiled.entries !== rec.entries || compiled.count !== rec.entries.length) {
      compiled = { entries: rec.entries, count: rec.entries.length, matcher: Parser.compileListEntries(rec.entries) };
      this._compiled.set(link, compiled);
    }
    const matched = Parser.matchesListEntries(host, compiled.matcher);
    return {
      matched: matched === true, unavailable: false, error: rec.lastError || rec.error || null,
      link, stale: rec.stale === true, count: rec.count || 0,
    };
  }

  /* 手动/按需刷新配置中的全部外链列表（force=false 时只用未过期的副本）。 */
  async refresh(opts) {
    opts = opts || {};
    const force = opts.force !== false;
    await this.load();
    const links = this.configuredLinks(opts.geo);
    const out = [];
    let okCount = 0;
    let failedCount = 0;
    for (const link of links) {
      const r = await this.ensureEntry(link, { force });
      const usable = r && r.ok === true;
      if (usable) okCount++; else failedCount++;
      out.push({
        link, ok: usable, count: r ? r.count || 0 : 0, stale: !!(r && r.stale),
        lastError: r ? r.lastError || null : 'LINK_FAILED', updatedAt: r ? r.updatedAt || 0 : 0,
      });
    }
    const at = this._now();
    const s = this._status;
    s.linkCount = links.length;
    s.okCount = okCount;
    s.failedCount = failedCount;
    s.lastCheckedAt = at;
    s.updatedAt = at;
    if (failedCount === 0) s.state = links.length ? 'ready' : 'idle';
    else if (okCount > 0) s.state = 'partial';
    else s.state = 'failed';
    const firstFailed = out.find((x) => !x.ok);
    s.lastError = firstFailed ? firstFailed.lastError : null;
    s.errorMessage = '';
    await this._persist();
    return {
      ok: failedCount === 0,
      state: s.state,
      total: links.length,
      okCount,
      failedCount,
      storageFull: s.storageFull === true,
      reason: opts.reason || 'manual',
      links: out,
    };
  }

  async getStatus() {
    await this.load();
    const s = normalizeStatus(this._status);
    const links = [];
    for (const link of Object.keys(this._entries)) {
      const rec = this._entries[link];
      links.push({
        link,
        ok: !!(rec && rec.ok !== false && Array.isArray(rec.entries)),
        count: rec && rec.count ? rec.count : 0,
        updatedAt: rec && rec.updatedAt ? rec.updatedAt : 0,
        lastCheckedAt: rec && rec.lastCheckedAt ? rec.lastCheckedAt : 0,
        lastError: rec && rec.lastError ? rec.lastError : null,
      });
    }
    return Object.assign({}, s, { links });
  }

  isInUse() {
    if (Object.keys(this._entries).length > 0) return true;
    if (typeof this._options.getGeoConfig === 'function') {
      try {
        const g = this._options.getGeoConfig();
        if (g && (Array.isArray(g.listLinks) && g.listLinks.length)) return true;
      } catch (e) { /* ignore */ }
    }
    return false;
  }

  /* 测试/后台用：清空内存副本（不动存储）。 */
  _resetMemory() {
    this._entries = Object.create(null);
    this._status = defaultStatus();
    this._compiled = new Map();
    this._loaded = false;
    this._loading = null;
    this._inflight = new Map();
  }
}

module.exports = {
  ListLinksManager,
  LIST_LINKS_STORAGE_KEY,
  LIST_LINKS_TTL_MS,
  LIST_LINKS_RETRY_COOLDOWN_MS,
  LIST_LINKS_REFRESH_PERIOD_MINUTES,
  MAX_LIST_LINKS,
  MAX_LINK_BYTES,
  MAX_REDIRECTS,
  FETCH_TIMEOUT_MS,
  storageErrorCode,
  defaultStatus,
};
