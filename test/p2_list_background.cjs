'use strict';
/* P2-GEO-03 后台：外链列表（list:https://…）下载、缓存、失败保旧与范围求值接线。
   全部用注入的假 storage/fetch/now，不触网、不依赖 chrome.*。 */

const { expect } = require('chai');
const {
  ListLinksManager,
  LIST_LINKS_STORAGE_KEY,
  LIST_LINKS_TTL_MS,
  LIST_LINKS_RETRY_COOLDOWN_MS,
  MAX_LIST_LINKS,
} = require('../src/omega-target-chromium-extension/src/module/list_links.js');
const SiteGroups = require('../src/omega-target-chromium-extension/src/module/site_groups.js');
const { SiteGroupsManager, createChromeManager } = SiteGroups;

const T0 = 1700000000000;
const LINK_A = 'list:https://lists.example/a.txt';
const LINK_B = 'list:https://lists.example/b.list';

function makeStorage(initial) {
  const store = initial ? JSON.parse(JSON.stringify(initial)) : {};
  return {
    store,
    failOn: null,
    reads: 0,
    writes: 0,
    async get(keys) {
      this.reads++;
      const out = {};
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(store, key)) out[key] = JSON.parse(JSON.stringify(store[key]));
      }
      return out;
    },
    async set(items) {
      if (typeof this.failOn === 'function' && this.failOn(items)) {
        throw new Error('QUOTA_BYTES quota exceeded');
      }
      this.writes++;
      for (const key of Object.keys(items)) store[key] = JSON.parse(JSON.stringify(items[key]));
    },
  };
}

/* routes: url → string（200 文本）| {status, headers, text} | Error | function(url, init) */
function makeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    let r = routes[url];
    if (typeof r === 'function') r = r(url, init);
    if (r instanceof Error) throw r;
    if (r === undefined) return { ok: false, status: 404, headers: {}, text: async () => 'not found' };
    if (typeof r === 'string') return { ok: true, status: 200, headers: {}, text: async () => r };
    return {
      ok: r.ok === true || (typeof r.status === 'number' && r.status >= 200 && r.status < 300),
      status: r.status || 200,
      headers: r.headers || {},
      text: async () => r.text || '',
      arrayBuffer: r.bytes ? async () => r.bytes : undefined,
    };
  };
  fn.calls = calls;
  return fn;
}

function makeManager(opts) {
  opts = opts || {};
  const storage = opts.storage || makeStorage();
  const fetchImpl = opts.fetchImpl || makeFetch({});
  const clock = { now: T0 };
  let geo = opts.geo || { scopeMode: 'allowlist', scopeList: [LINK_A] };
  const mgr = new ListLinksManager(
    { storage, fetchImpl: opts.wrapFetch ? opts.wrapFetch(fetchImpl) : fetchImpl, now: () => clock.now },
    { getGeoConfig: () => geo, ttlMs: opts.ttlMs, retryCooldownMs: opts.retryCooldownMs, timeoutMs: opts.timeoutMs }
  );
  return { mgr, storage, fetchImpl, clock, setGeo: (g) => { geo = g; } };
}

function makeScoped(opts) {
  opts = opts || {};
  const storage = opts.storage || makeStorage();
  const fetchImpl = opts.fetchImpl || makeFetch({});
  const clock = { now: T0 };
  let geo = opts.geo || { scopeMode: 'allowlist', scopeList: [LINK_A], listLinks: [] };
  const sg = new SiteGroupsManager(
    { storage, fetchImpl, now: () => clock.now },
    { getGeoConfig: () => geo }
  );
  return { sg, storage, fetchImpl, clock, setGeo: (g) => { geo = g; } };
}

describe('P2-GEO-03 外链列表后台：常量与配置收集', () => {
  it('常量：存储键 / TTL 24h / 失败冷却 5min / 上限', () => {
    expect(LIST_LINKS_STORAGE_KEY).to.equal('geoSpoofListLinks');
    expect(LIST_LINKS_TTL_MS).to.equal(24 * 60 * 60 * 1000);
    expect(LIST_LINKS_RETRY_COOLDOWN_MS).to.equal(5 * 60 * 1000);
    expect(MAX_LIST_LINKS).to.equal(32);
  });

  it('configuredLinks：listLinks + scopeList 的 list: 令牌，规范化去重、封顶、丢弃非法', () => {
    const { mgr } = makeManager({
      geo: {
        scopeMode: 'allowlist',
        scopeList: [LINK_A, 'geosite:google', '=example.com', 'list:http://insecure.example/x.txt', 'list:https://lists.example/noext', 'not a link'],
        listLinks: ['https://lists.example/a.txt', LINK_B],
      },
    });
    const links = mgr.configuredLinks();
    expect(links).to.deep.equal([LINK_A, LINK_B]);
  });

  it('configuredLinks：非法链接不触发任何请求；http 链接被拒（仅 https）', async () => {
    const fetchImpl = makeFetch({});
    const { mgr } = makeManager({ fetchImpl });
    const bad = [
      { method: 'noop' },
    ];
    await mgr.load();
    const r = await mgr.ensureEntry('list:http://insecure.example/a.txt');
    expect(r.ok).to.equal(false);
    expect(r.unavailable).to.equal(true);
    expect(r.lastError).to.equal('LINK_NOT_HTTPS');
    const r2 = await mgr.ensureEntry('not a url');
    expect(r2.unavailable).to.equal(true);
    expect(fetchImpl.calls.length).to.equal(0);
    expect(bad.length).to.equal(1);
  });
});

describe('P2-GEO-03 ListLinksManager：下载、缓存、TTL 与并发', () => {
  it('首次求值触发下载并写入 geoSpoofListLinks；缓存命中后 TTL 内不再请求', async () => {
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': 'example.com\nfull:exact.test\n# comment\n' });
    const { mgr, storage, clock } = makeManager({ fetchImpl });
    const r1 = await mgr.match('www.example.com', LINK_A);
    expect(r1.matched).to.equal(true);
    expect(r1.unavailable).to.equal(false);
    expect(fetchImpl.calls.length).to.equal(1);
    expect(fetchImpl.calls[0].init.credentials).to.equal('omit');
    expect(fetchImpl.calls[0].init.redirect).to.equal('manual');
    const saved = storage.store[LIST_LINKS_STORAGE_KEY];
    expect(saved.entries[LINK_A].entries).to.deep.equal(['=exact.test', 'example.com']);
    expect(saved.entries[LINK_A].ok).to.equal(true);
    expect(saved.status.state).to.equal('ready');
    expect(saved.status.linkCount).to.equal(1);
    expect(saved.status.okCount).to.equal(1);
    expect(saved.entries[LINK_A].count).to.equal(2);

    clock.now += 60 * 1000;
    const r2 = await mgr.match('sub.example.com', LINK_A);
    expect(r2.matched).to.equal(true);
    expect(r2.stale).to.equal(false);
    expect(fetchImpl.calls.length).to.equal(1);
    const r3 = await mgr.match('exact.test', LINK_A);
    expect(r3.matched).to.equal(true);
    const r4 = await mgr.match('sub.exact.test', LINK_A);
    expect(r4.matched).to.equal(false);
    expect(r4.unavailable).to.equal(false);
  });

  it('并发求值共享同一个 inflight 请求', async () => {
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': 'example.com\n' });
    const { mgr } = makeManager({ fetchImpl });
    const [a, b, c] = await Promise.all([
      mgr.match('a.example.com', LINK_A), mgr.match('b.example.com', LINK_A), mgr.match('c.example.com', LINK_A),
    ]);
    expect(a.matched && b.matched && c.matched).to.equal(true);
    expect(fetchImpl.calls.length).to.equal(1);
  });

  it('重新打开（新实例）从存储读缓存：TTL 内 0 请求；过期后失败仍用旧副本（stale=true）', async () => {
    const storage = makeStorage();
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': 'example.com\n' });
    const first = makeManager({ storage, fetchImpl });
    expect((await first.mgr.match('example.com', LINK_A)).matched).to.equal(true);
    expect(fetchImpl.calls.length).to.equal(1);

    const second = makeManager({ storage, fetchImpl });
    second.clock.now = T0 + 60 * 1000;
    expect((await second.mgr.match('example.com', LINK_A)).matched).to.equal(true);
    expect(fetchImpl.calls.length).to.equal(1);

    fetchImpl.calls.length = 0;
    const routes = fetchImpl;
    // 让下一次抓取失败：替换路由为抛错函数
    const failing = makeFetch({ 'https://lists.example/a.txt': new Error('network down') });
    const third = new ListLinksManager(
      { storage, fetchImpl: failing, now: () => T0 + LIST_LINKS_TTL_MS + 1 },
      { getGeoConfig: () => ({ scopeMode: 'allowlist', scopeList: [LINK_A], listLinks: [] }) }
    );
    const r = await third.match('example.com', LINK_A);
    expect(r.matched).to.equal(true);
    expect(r.stale).to.equal(true);
    expect(r.error).to.equal('LINK_FAILED');
    expect(failing.calls.length).to.equal(1);
    const saved = storage.store[LIST_LINKS_STORAGE_KEY];
    // 旧副本仍在：entries/updatedAt 不变，仅记录失败
    expect(saved.entries[LINK_A].entries).to.deep.equal(['example.com']);
    expect(saved.entries[LINK_A].updatedAt).to.equal(T0);
    expect(saved.entries[LINK_A].lastError).to.equal('LINK_FAILED');
    const st = await third.getStatus();
    expect(st.state).to.equal('ready');
    expect(st.okCount).to.equal(1);
    void routes;
    void second;
  });

  it('首次下载失败：unavailable 不命中；冷却期内不重复打；冷却后可重试成功', async () => {
    let mode = 'fail';
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': () => (mode === 'fail' ? new Error('network down') : 'example.com\n') });
    const { mgr, clock, storage } = makeManager({ fetchImpl });
    const r1 = await mgr.match('example.com', LINK_A);
    expect(r1).to.deep.equal({ matched: false, unavailable: true, error: 'LINK_FAILED', link: LINK_A, stale: true, count: 0 });
    expect(fetchImpl.calls.length).to.equal(1);
    expect(storage.store[LIST_LINKS_STORAGE_KEY].status.state).to.equal('failed');
    expect(storage.store[LIST_LINKS_STORAGE_KEY].status.failedCount).to.equal(1);

    clock.now += 60 * 1000; // 冷却期内
    const r2 = await mgr.match('example.com', LINK_A);
    expect(r2.unavailable).to.equal(true);
    expect(fetchImpl.calls.length).to.equal(1);

    clock.now += LIST_LINKS_RETRY_COOLDOWN_MS + 1;
    mode = 'ok';
    const r3 = await mgr.match('example.com', LINK_A);
    expect(r3.matched).to.equal(true);
    expect(r3.unavailable).to.equal(false);
    expect(fetchImpl.calls.length).to.equal(2);
    const saved = storage.store[LIST_LINKS_STORAGE_KEY];
    expect(saved.status.state).to.equal('ready');
    expect(saved.entries[LINK_A].ok).to.equal(true);
  });

  it('HTTP 404 / 非法内容 / 超时 都映射为 lastError 且不命中（无旧副本）', async () => {
    const notFound = makeFetch({});
    const a = makeManager({ fetchImpl: notFound });
    const ra = await a.mgr.match('example.com', LINK_A);
    expect(ra.unavailable).to.equal(true);
    expect(ra.error).to.equal('LINK_FAILED');

    const garbage = makeFetch({ 'https://lists.example/a.txt': '   \n# only comments\n' });
    const b = makeManager({ fetchImpl: garbage });
    const rb = await b.mgr.match('example.com', LINK_A);
    // 空列表（合法但 0 条）：可用但不命中
    expect(rb.unavailable).to.equal(false);
    expect(rb.matched).to.equal(false);
    expect(rb.count).to.equal(0);

    const c = makeManager({ fetchImpl: makeFetch({ 'https://lists.example/a.txt': 'example.com' }), timeoutMs: 5 });
    let sawAbort = false;
    const slowFetch = (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => { sawAbort = true; const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
    });
    const d = new ListLinksManager({ storage: makeStorage(), fetchImpl: slowFetch, now: () => T0 }, { getGeoConfig: () => ({}), timeoutMs: 5 });
    const rd = await d.match('example.com', LINK_A);
    expect(sawAbort).to.equal(true);
    expect(rd.unavailable).to.equal(true);
    expect(rd.error).to.equal('LINK_FAILED');
    void c;
  });
});

describe('P2-GEO-03 ListLinksManager：大小上限、重定向与失败保旧', () => {
  it('content-length 超过 10MB → LINK_TOO_LARGE，保留旧副本', async () => {
    let big = false;
    const fetchImpl = makeFetch({
      'https://lists.example/a.txt': () => (big ? { status: 200, headers: { 'content-length': String(10 * 1024 * 1024 + 1) }, text: 'x' } : 'example.com\n'),
    });
    const { mgr, clock, storage } = makeManager({ fetchImpl });
    expect((await mgr.match('example.com', LINK_A)).matched).to.equal(true);
    big = true;
    clock.now += LIST_LINKS_TTL_MS + 1;
    const r = await mgr.match('example.com', LINK_A);
    expect(r.matched).to.equal(true);
    expect(r.stale).to.equal(true);
    expect(r.error).to.equal('LINK_TOO_LARGE');
    expect(storage.store[LIST_LINKS_STORAGE_KEY].entries[LINK_A].entries).to.deep.equal(['example.com']);
  });

  it('重定向：302 → https 目标跟随（≤5 跳）；302 → http 目标被拒 LINK_NOT_HTTPS', async () => {
    const hops = makeFetch({
      'https://lists.example/a.txt': { status: 302, headers: { location: 'https://cdn.example/final.txt' } },
      'https://cdn.example/final.txt': 'redirected.example\n',
    });
    const a = makeManager({ fetchImpl: hops });
    const ra = await a.mgr.match('redirected.example', LINK_A);
    expect(ra.matched).to.equal(true);
    expect(hops.calls.map((c) => c.url)).to.deep.equal(['https://lists.example/a.txt', 'https://cdn.example/final.txt']);

    const insecure = makeFetch({
      'https://lists.example/a.txt': { status: 302, headers: { location: 'http://insecure.example/final.txt' } },
    });
    const b = makeManager({ fetchImpl: insecure });
    const rb = await b.mgr.match('whatever.example', LINK_A);
    expect(rb.unavailable).to.equal(true);
    expect(rb.error).to.equal('LINK_NOT_HTTPS');
    expect(insecure.calls.length).to.equal(1);

    let loopCalls = 0;
    const loopFetch = async () => {
      loopCalls++;
      return { ok: false, status: 302, headers: { location: 'https://lists.example/a.txt' } };
    };
    const c = makeManager({ fetchImpl: loopFetch });
    const rc = await c.mgr.match('whatever.example', LINK_A);
    expect(rc.unavailable).to.equal(true);
    expect(rc.error).to.equal('LINK_FAILED');
    expect(loopCalls).to.equal(6); // 首次 + 5 次重定向，第 6 跳被拒
  });

  it('STORAGE_FULL：写存储配额异常不抛出、status.storageFull=true、内存副本仍可求值；恢复后清除标记', async () => {
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': 'example.com\n' });
    const { mgr, storage } = makeManager({ fetchImpl });
    storage.failOn = (items) => Object.prototype.hasOwnProperty.call(items, LIST_LINKS_STORAGE_KEY);
    const r = await mgr.match('example.com', LINK_A);
    expect(r.matched).to.equal(true);
    const st = await mgr.getStatus();
    expect(st.storageFull).to.equal(true);
    expect(st.state).to.equal('ready');
    expect(st.lastError).to.equal('STORAGE_FULL');
    expect(storage.store[LIST_LINKS_STORAGE_KEY]).to.equal(undefined);

    storage.failOn = null;
    const rr = await mgr.refresh({ force: true });
    expect(rr.ok).to.equal(true);
    expect(rr.storageFull).to.equal(false);
    expect(storage.store[LIST_LINKS_STORAGE_KEY].status.storageFull).to.equal(false);
    expect(storage.store[LIST_LINKS_STORAGE_KEY].entries[LINK_A].entries).to.deep.equal(['example.com']);
  });

  it('刷新新内容写存储失败时旧持久副本保留，内存用新内容', async () => {
    let text = 'old.example\n';
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': () => text });
    const { mgr, storage } = makeManager({ fetchImpl });
    expect((await mgr.match('old.example', LINK_A)).matched).to.equal(true);
    text = 'new.example\n';
    storage.failOn = (items) => Object.prototype.hasOwnProperty.call(items, LIST_LINKS_STORAGE_KEY);
    const rr = await mgr.refresh({ force: true });
    expect(rr.storageFull).to.equal(true);
    // 存储里还是旧副本
    expect(storage.store[LIST_LINKS_STORAGE_KEY].entries[LINK_A].entries).to.deep.equal(['old.example']);
    // 内存里已经是新副本
    expect((await mgr.match('new.example', LINK_A)).matched).to.equal(true);
    expect((await mgr.match('old.example', LINK_A)).matched).to.equal(false);

    // 新实例从存储恢复：旧副本仍可用
    storage.failOn = null;
    const revived = makeManager({ storage, fetchImpl: makeFetch({ 'https://lists.example/a.txt': new Error('offline') }), fetchImplX: 1 });
    revived.clock.now = T0 + 60 * 1000;
    expect((await revived.mgr.match('old.example', LINK_A)).matched).to.equal(true);
  });
});

describe('P2-GEO-03 ListLinksManager：按需刷新与状态', () => {
  it('refresh：force 刷新多条链接，聚合 total/okCount/failedCount 与逐条结果；未过期不重复抓（force:false）', async () => {
    const fetchImpl = makeFetch({
      'https://lists.example/a.txt': 'a.example\n',
      'https://lists.example/b.list': 'b.example\n',
    });
    const { mgr, setGeo } = makeManager({ geo: { listLinks: [], scopeList: [] } });
    void setGeo;
    const m = new ListLinksManager(
      { storage: makeStorage(), fetchImpl, now: () => T0 },
      { getGeoConfig: () => ({ listLinks: [LINK_A, LINK_B], scopeList: [] }) }
    );
    const r1 = await m.refresh({ force: true, reason: 'manual' });
    expect(r1).to.include({ ok: true, state: 'ready', total: 2, okCount: 2, failedCount: 0, storageFull: false, reason: 'manual' });
    expect(r1.links.map((x) => x.link)).to.deep.equal([LINK_A, LINK_B]);
    expect(fetchImpl.calls.length).to.equal(2);
    const r2 = await m.refresh({ force: false, reason: 'alarm' });
    expect(r2.ok).to.equal(true);
    expect(fetchImpl.calls.length).to.equal(2); // 未过期，不重复请求

    const st = await m.getStatus();
    expect(st.state).to.equal('ready');
    expect(st.linkCount).to.equal(2);
    expect(st.links.length).to.equal(2);
    expect(st.links[0]).to.include({ link: LINK_A, ok: true, count: 1 });

    // 部分失败
    const mixed = new ListLinksManager(
      { storage: makeStorage(), fetchImpl: makeFetch({ 'https://lists.example/a.txt': 'a.example\n' }), now: () => T0 },
      { getGeoConfig: () => ({ listLinks: [LINK_A, LINK_B], scopeList: [] }) }
    );
    const r3 = await mixed.refresh({ force: true });
    expect(r3.ok).to.equal(false);
    expect(r3.state).to.equal('partial');
    expect(r3.okCount).to.equal(1);
    expect(r3.failedCount).to.equal(1);
    const st3 = await mixed.getStatus();
    expect(st3.state).to.equal('partial');
    expect(st3.lastError).to.equal('LINK_FAILED');
    void mgr;
  });
});

describe('P2-GEO-03 作用范围求值接线（SiteGroupsManager.evaluateScope / handleMessage）', () => {
  it('allowlist + scopeList 的 list: 令牌：命中→inScope true；未命中→false；geosite 与普通模式可混用', async () => {
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': 'example.com\nfull:exact.test\n' });
    const { sg } = makeScoped({ fetchImpl, geo: { scopeMode: 'allowlist', scopeList: ['list:https://lists.example/a.txt', '=plain.test'], listLinks: [] } });
    const r1 = await sg.evaluateScope({ scopeMode: 'allowlist', scopeList: [LINK_A] }, 'https://www.example.com/x');
    expect(r1.inScope).to.equal(true);
    expect(r1.matched).to.equal(true);
    expect(r1.listLinks).to.deep.equal({ evaluated: 1, matched: 1, unavailable: 0 });
    const r2 = await sg.evaluateScope({ scopeMode: 'allowlist', scopeList: [LINK_A] }, 'https://exact.test/');
    expect(r2.inScope).to.equal(true);
    const r3 = await sg.evaluateScope({ scopeMode: 'allowlist', scopeList: [LINK_A] }, 'https://sub.exact.test/');
    expect(r3.inScope).to.equal(false);
    expect(r3.matched).to.equal(false);
    const r4 = await sg.evaluateScope({ scopeMode: 'allowlist', scopeList: [LINK_A, '=plain.test'] }, 'https://plain.test/');
    expect(r4.inScope).to.equal(true);
    expect(fetchImpl.calls.length).to.equal(1); // 多次求值共用缓存
  });

  it('denylist：命中列表→inScope false；未命中→true', async () => {
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': 'blocked.example\n' });
    const { sg } = makeScoped({ fetchImpl, geo: { scopeMode: 'denylist', scopeList: [LINK_A], listLinks: [] } });
    const r1 = await sg.evaluateScope({ scopeMode: 'denylist', scopeList: [LINK_A] }, 'https://y.blocked.example/');
    expect(r1.inScope).to.equal(false);
    expect(r1.matched).to.equal(true);
    const r2 = await sg.evaluateScope({ scopeMode: 'denylist', scopeList: [LINK_A] }, 'https://allowed.example/');
    expect(r2.inScope).to.equal(true);
    expect(r2.matched).to.equal(false);
  });

  it('geoSpoof.listLinks 作为范围条目合并：scopeList 为空、仅 listLinks 时也参与 allowlist 求值', async () => {
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': 'example.com\n', 'https://lists.example/b.list': 'other.example\n' });
    const geo = { scopeMode: 'allowlist', scopeList: [], listLinks: [LINK_A, LINK_B] };
    const { sg } = makeScoped({ fetchImpl, geo });
    const r1 = await sg.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://m.other.example/', geo });
    expect(r1).to.deep.equal({ result: { inScope: true } });
    const r2 = await sg.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://nope.example/', geo });
    expect(r2).to.deep.equal({ result: { inScope: false } });
    expect(fetchImpl.calls.length).to.equal(2);
  });

  it('scopeMode=all 时 inScope 恒 true；但配置了 listLinks 会按 TTL 惰性预热缓存', async () => {
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': 'example.com\n' });
    const geo = { scopeMode: 'all', scopeList: [], listLinks: [LINK_A] };
    const { sg, storage } = makeScoped({ fetchImpl, geo });
    const r1 = await sg.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://anything.example/' });
    expect(r1).to.deep.equal({ result: { inScope: true } });
    expect(fetchImpl.calls.length).to.equal(1);
    expect(storage.store[LIST_LINKS_STORAGE_KEY].entries[LINK_A].ok).to.equal(true);
    await sg.evaluateScope(geo, 'https://anything.example/');
    expect(fetchImpl.calls.length).to.equal(1);
  });

  it('列表不可用（首次失败）：allowlist 不命中；listLinks.unavailable 计数；geosite/普通条目仍照常求值', async () => {
    const fetchImpl = makeFetch({
      'https://lists.example/a.txt': new Error('offline'),
    });
    const { sg } = makeScoped({ fetchImpl, geo: { scopeMode: 'allowlist', scopeList: [LINK_A, '=plain.test'], listLinks: [] } });
    const geo = { scopeMode: 'allowlist', scopeList: [LINK_A, '=plain.test'] };
    const r1 = await sg.evaluateScope(geo, 'https://example.com/');
    expect(r1.inScope).to.equal(false);
    expect(r1.listLinks).to.deep.equal({ evaluated: 0, matched: 0, unavailable: 1 });
    const r2 = await sg.evaluateScope(geo, 'https://plain.test/');
    expect(r2.inScope).to.equal(true);
    expect(r2.matched).to.equal(true);
  });

  it('非法 list: 令牌（解析失败）计入 unavailable 且不命中', async () => {
    const fetchImpl = makeFetch({});
    const { sg } = makeScoped({ fetchImpl, geo: { scopeMode: 'allowlist', scopeList: ['list:http://insecure.example/a.txt'], listLinks: [] } });
    const r = await sg.evaluateScope({ scopeMode: 'allowlist', scopeList: ['list:http://insecure.example/a.txt'] }, 'https://example.com/');
    expect(r.inScope).to.equal(false);
    expect(r.unavailable).to.equal(1);
    expect(r.listLinks.unavailable).to.equal(1);
    expect(fetchImpl.calls.length).to.equal(0);
  });

  it('消息：geoSpoofListLinksStatus / geoSpoofListLinksRefresh 可用；geoSpoofEvaluateScope 仍只回 {inScope}', async () => {
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': 'example.com\n' });
    const geo = { scopeMode: 'allowlist', scopeList: [LINK_A], listLinks: [LINK_A] };
    const { sg } = makeScoped({ fetchImpl, geo });
    const ev = await sg.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://example.com/' });
    expect(Object.keys(ev.result)).to.deep.equal(['inScope']);
    expect(ev).to.deep.equal({ result: { inScope: true } });

    const st1 = await sg.handleMessage({ method: 'geoSpoofListLinksStatus' });
    expect(st1.result.state).to.equal('ready');
    expect(st1.result.linkCount).to.equal(1);
    expect(st1.result.links[0]).to.include({ link: LINK_A, ok: true, count: 1 });

    const rr = await sg.handleMessage({ method: 'geoSpoofListLinksRefresh', force: true });
    expect(rr.result).to.include({ ok: true, total: 1, okCount: 1, failedCount: 0 });
    expect(fetchImpl.calls.length).to.equal(2);

    expect(await sg.handleMessage({ method: 'unknownMethod' })).to.equal(null);
  });

  it('失败保旧贯穿求值：TTL 过期后网络失败，旧列表副本仍让 allowlist 命中（不闪断）', async () => {
    let fail = false;
    const fetchImpl = makeFetch({ 'https://lists.example/a.txt': () => (fail ? new Error('network down') : 'example.com\n') });
    const geo = { scopeMode: 'allowlist', scopeList: [LINK_A], listLinks: [] };
    const { sg, clock } = makeScoped({ fetchImpl, geo });
    expect((await sg.evaluateScope(geo, 'https://example.com/')).inScope).to.equal(true);
    fail = true;
    clock.now += LIST_LINKS_TTL_MS + 1;
    const r = await sg.evaluateScope(geo, 'https://example.com/');
    expect(r.inScope).to.equal(true);
    expect(fetchImpl.calls.length).to.equal(2);
    const st = await sg._listLinks.getStatus();
    expect(st.links[0].ok).to.equal(true);
    expect(st.links[0].lastError).to.equal('LINK_FAILED');
    // 冷却期内再次求值不重复请求
    clock.now += 1000;
    expect((await sg.evaluateScope(geo, 'https://example.com/')).inScope).to.equal(true);
    expect(fetchImpl.calls.length).to.equal(2);
  });

  it('createChromeManager 装配后同样带外链列表能力（模块导出与结构检查）', () => {
    expect(SiteGroups.ListLinksManager).to.equal(ListLinksManager);
    expect(SiteGroups.LIST_LINKS_STORAGE_KEY).to.equal('geoSpoofListLinks');
    expect(SiteGroups.MESSAGE_METHODS).to.include('geoSpoofListLinksStatus');
    expect(SiteGroups.MESSAGE_METHODS).to.include('geoSpoofListLinksRefresh');
    expect(SiteGroups.MESSAGE_METHODS).to.include('geoSpoofEvaluateScope');
    expect(typeof createChromeManager).to.equal('function');
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..');
    const src = fs.readFileSync(path.join(root, 'src/omega-target-chromium-extension/src/module/list_links.js'), 'utf8');
    expect(src).to.not.match(/setInterval\s*\(/);
    expect(src).to.include('fetchListLink');
    expect(src).to.include('MAX_LINK_BYTES');
    const sgSrc = fs.readFileSync(path.join(root, 'src/omega-target-chromium-extension/src/module/site_groups.js'), 'utf8');
    expect(sgSrc).to.include("require('./list_links.js')");
    expect(sgSrc).to.include('geoSpoofListLinksRefresh');
    // 后台 onMessage 通过 MESSAGE_METHODS 统一分派（background.coffee 无需为新方法加特判）
    const bg = fs.readFileSync(path.join(root, 'src/omega-target-chromium-extension/src/coffee/background.coffee'), 'utf8');
    expect(bg).to.include('MESSAGE_METHODS.indexOf');
    expect(bg).to.include('siteGroups.handleMessage');
  });
});
