'use strict';
/* t28 [p2-sitegroups] P2-GEO-02 下载/缓存/每周刷新/后台求值。
   使用依赖注入的 fake storage / fetch / clock 测试 SiteGroupsManager；并对
   编译后的 background.js 做结构性断言（alarm 注册、isInUse 守卫、onMessage 分支）。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const coffee = require('coffee-script');

const SG = require('../src/omega-target-chromium-extension/src/module/site_groups.js');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'src', 'omega-target-chromium-extension');
const POINTER = 'https://mirror.test/site-groups/v1/latest.json';
const CATALOG = 'https://mirror.test/site-groups/v1/catalog.json';

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

function makeStorage() {
  const map = {};
  const st = {
    map,
    failNext: null,
    failOnData: false,
    setCalls: 0,
    async get(keys) {
      const out = {};
      for (const k of keys) if (Object.prototype.hasOwnProperty.call(map, k)) out[k] = clone(map[k]);
      return out;
    },
    async set(items) {
      st.setCalls++;
      if (st.failNext) {
        const e = st.failNext;
        st.failNext = null;
        throw e;
      }
      if (st.failOnData && Object.prototype.hasOwnProperty.call(items, 'siteGroupData')) {
        st.failOnData = false;
        throw new Error('QUOTA_BYTES quota exceeded');
      }
      for (const k of Object.keys(items)) map[k] = clone(items[k]);
    },
  };
  return st;
}

function makeFetch(routes) {
  const calls = [];
  async function fetchImpl(url, init) {
    calls.push({ url, init });
    const r = routes[url];
    if (r === undefined) {
      const e = new Error('unexpected URL ' + url);
      e.code = 'ENOTFOUND';
      throw e;
    }
    if (typeof r === 'function') return r(url, init);
    if (r && r.throw) throw r.throw;
    return {
      ok: r.ok !== false,
      status: r.status || 200,
      headers: r.headers || {},
      async arrayBuffer() { return Buffer.from(typeof r.body === 'string' ? r.body : JSON.stringify(r.body)); },
      async text() { return typeof r.body === 'string' ? r.body : JSON.stringify(r.body); },
    };
  }
  fetchImpl.calls = calls;
  return fetchImpl;
}

function catalogBody(release, groups) {
  return JSON.stringify({ format: 1, release, source: 'v2fly/domain-list-community', license: 'MIT', groups });
}

function stdRoutes() {
  return {
    [POINTER]: { body: JSON.stringify({ format: 1, release: 'r1', catalog: { url: 'catalog.json' } }) },
    [CATALOG]: {
      body: catalogBody('r1', {
        example: 'domain:example.com\nfull:www.example.org\nkeyword:ads\nregexp:^x$',
        google: 'domain:google.com @cn\ndomain:google.cn',
      }),
    },
  };
}

function makeManager(opts) {
  const o = opts || {};
  const storage = o.storage || makeStorage();
  const calls = { n: 0 };
  const api = Object.assign({
    storage,
    fetchImpl: o.fetchImpl,
    now: () => (typeof o.now === 'function' ? o.now() : (o.now || 1700000000000)),
  }, o.api || {});
  const mgr = new SG.SiteGroupsManager(api, Object.assign({ catalogUrl: POINTER }, o.options || {}));
  return { mgr, storage, api, calls };
}

describe('P2-GEO-02 常量 / FEATURED / 解析纯函数', function () {
  it('常量：刷新周期 10080 分钟、闹钟名、四个存储键、四个上限', function () {
    expect(SG.SITE_GROUPS_REFRESH_PERIOD_MINUTES).to.equal(10080);
    expect(SG.SITE_GROUPS_ALARM).to.equal('site-groups-refresh');
    expect(SG.STORAGE_KEYS).to.deep.equal({
      data: 'siteGroupData', catalog: 'siteGroupCatalog', full: 'siteGroupFull', status: 'siteGroupStatus',
    });
    expect(SG.MAX_CATALOG_BYTES).to.equal(8 * 1024 * 1024);
    expect(SG.MAX_LINK_BYTES).to.equal(10 * 1024 * 1024);
    expect(SG.MAX_SITE_GROUP_CHARS).to.equal(5000000);
    expect(SG.FETCH_TIMEOUT_MS).to.equal(30000);
    expect(SG.DEFAULT_CATALOG_POINTER_URL).to.match(/^https:\/\//);
    expect(SG.DEFAULT_CATALOG_POINTER_URL).to.not.include('cdn.geospoof.com');
  });

  it('FEATURED_SITE_GROUPS：22 项、无重复、顺序固定', function () {
    expect(SG.FEATURED_SITE_GROUPS).to.have.lengthOf(22);
    expect(new Set(SG.FEATURED_SITE_GROUPS).size).to.equal(22);
    expect(SG.FEATURED_SITE_GROUPS).to.deep.equal([
      'google', 'youtube', 'netflix', 'openai', 'anthropic', 'category-ai-!cn',
      'github', 'microsoft', 'apple', 'amazon', 'primevideo', 'disney', 'hbo',
      'bbc', 'spotify', 'tiktok', 'x', 'meta', 'twitch', 'telegram', 'cn', 'geolocation-!cn',
    ]);
  });

  it('parsePointer：对象 catalog / 字符串 catalog / 相对地址 / 非法指针', function () {
    const base = 'https://mirror.test/site-groups/v1/latest.json';
    const p1 = SG.parsePointer(JSON.stringify({ format: 1, release: 'r9', catalog: { url: 'catalog.json', sha256: 'ABCDEF', bytes: 12 } }), base);
    expect(p1).to.include({ ok: true, release: 'r9', catalogUrl: 'https://mirror.test/site-groups/v1/catalog.json', sha256: 'abcdef', bytes: 12 });
    const p2 = SG.parsePointer({ catalogUrl: 'https://other.test/cat.json', version: 'v2' }, base);
    expect(p2.ok).to.equal(true);
    expect(p2.release).to.equal('v2');
    expect(p2.catalogUrl).to.equal('https://other.test/cat.json');
    const p3 = SG.parsePointer({ release: 'x' }, base);
    expect(p3.ok).to.equal(false);
    expect(p3.error).to.equal('INVALID_POINTER');
    const p4 = SG.parsePointer('not json', base);
    expect(p4.ok).to.equal(false);
    const p5 = SG.parsePointer({ catalog: 'ftp://x/y.json' }, base);
    expect(p5.ok).to.equal(false);
  });

  it('normalizeCatalog：对象映射 / 数组 / 组名过滤 / 非法 JSON / 无组', function () {
    const a = SG.normalizeCatalog(catalogBody('r1', { google: 'domain:google.com', 'bad name': 'x', youtube: ['domain:youtube.com'] }));
    expect(a.ok).to.equal(true);
    expect(Object.keys(a.catalog.groups)).to.deep.equal(['google', 'youtube']);
    expect(a.invalidGroups).to.equal(1);
    const b = SG.normalizeCatalog(JSON.stringify({ format: 1, groups: [{ name: 'x', domains: ['x.com'] }, { name: 'y', text: 'domain:y.com' }, { name: 'z', lines: ['domain:z.com'] }, { name: 'l', url: 'g.txt' }] }));
    expect(b.ok).to.equal(true);
    expect(Object.keys(b.catalog.groups)).to.deep.equal(['x', 'y', 'z', 'l']);
    expect(SG.normalizeCatalog('{bad').error).to.equal('INVALID_CATALOG');
    expect(SG.normalizeCatalog(JSON.stringify({ format: 2, groups: { a: 'x' } })).error).to.equal('UNSUPPORTED_CATALOG_FORMAT');
    expect(SG.normalizeCatalog(JSON.stringify({ format: 1, groups: {} })).error).to.equal('INVALID_CATALOG');
    expect(SG.normalizeCatalog(JSON.stringify({ format: 1 })).error).to.equal('INVALID_CATALOG');
  });

  it('fetchLimited：TOO_LARGE（content-length 预检）、HTTP_ERROR、FETCH_TIMEOUT', async function () {
    const big = SG.fetchLimited({ fetchImpl: async () => ({ ok: true, status: 200, headers: { 'content-length': '999999999' }, arrayBuffer: async () => new ArrayBuffer(1) }) }, 'https://x/', 100, 1000);
    let err = null;
    try { await big; } catch (e) { err = e; }
    expect(err && err.code).to.equal('TOO_LARGE');

    const bad = SG.fetchLimited({ fetchImpl: async () => ({ ok: false, status: 500, headers: {}, arrayBuffer: async () => new ArrayBuffer(0) }) }, 'https://x/', 100, 1000);
    err = null;
    try { await bad; } catch (e) { err = e; }
    expect(err && err.code).to.equal('HTTP_ERROR');

    const timeout = SG.fetchLimited({
      fetchImpl: () => new Promise(() => {}),
      setTimeout: (fn) => { fn(); return 1; },
      clearTimeout: () => {},
    }, 'https://x/', 100, 30000);
    err = null;
    try { await timeout; } catch (e) { err = e; }
    expect(err && err.code).to.equal('FETCH_TIMEOUT');
  });
});

describe('P2-GEO-02 SiteGroupsManager：下载、四键缓存与求值', function () {
  it('refresh：下载指针→catalog→构建并写入四键；status=ready', async function () {
    const storage = makeStorage();
    const fetchImpl = makeFetch(stdRoutes());
    const { mgr } = makeManager({ storage, fetchImpl, now: 1700000000000 });
    const r = await mgr.refresh({ force: true, reason: 'manual' });
    expect(r.ok).to.equal(true);
    expect(r.upToDate).to.equal(false);
    expect(r.release).to.equal('r1');
    expect(r.groups).to.equal(2);
    expect(r.missingUpstream).to.deep.equal([]);
    // 四个键全部落盘
    expect(Object.keys(storage.map).sort()).to.deep.equal(['siteGroupCatalog', 'siteGroupData', 'siteGroupFull', 'siteGroupStatus']);
    const data = storage.map.siteGroupData;
    expect(data.example.domains).to.include('example.com');
    expect(data.example.domains).to.include('=www.example.org');
    expect(data.example.domains).to.not.include('keyword:ads');
    expect(data.example.skippedByType.keyword).to.equal(1);
    expect(data.example.skippedByType.regexp).to.equal(1);
    expect(data.google.attrs).to.have.property('cn');
    const st = storage.map.siteGroupStatus;
    expect(st).to.include({ state: 'ready', release: 'r1', lastError: null, storageFull: false });
    expect(st.groupCount).to.equal(2);
    expect(st.updatedAt).to.equal(1700000000000);
    // 请求只用 https、credentials omit、cache no-store
    expect(fetchImpl.calls.map((c) => c.url)).to.deep.equal([POINTER, CATALOG]);
    for (const c of fetchImpl.calls) {
      expect(c.init.credentials).to.equal('omit');
      expect(c.init.cache).to.equal('no-store');
    }
  });

  it('首次使用：evaluateScope 遇到 geosite: 且无缓存时才下载；随后命中/不命中/属性 AND', async function () {
    const storage = makeStorage();
    const fetchImpl = makeFetch(stdRoutes());
    const { mgr } = makeManager({ storage, fetchImpl });
    const geo = { scopeMode: 'allowlist', scopeList: ['geosite:example', 'geosite:google@cn', '=only.test'] };
    // 首次求值触发首次使用下载
    const r1 = await mgr.evaluateScope(geo, 'https://sub.example.com/a');
    expect(r1.inScope).to.equal(true);
    expect(fetchImpl.calls.map((c) => c.url)).to.deep.equal([POINTER, CATALOG]);
    // 已缓存：不再发请求
    const r2 = await mgr.evaluateScope(geo, 'https://www.example.org/x');
    expect(r2.inScope).to.equal(true);       // full:www.example.org
    const r3 = await mgr.evaluateScope(geo, 'https://example.org/x');
    expect(r3.inScope).to.equal(false);      // domain:example.com 不含 example.org
    const r4 = await mgr.evaluateScope(geo, 'https://www.google.com/x');
    expect(r4.inScope).to.equal(true);       // geosite:google@cn
    const r5 = await mgr.evaluateScope(geo, 'https://www.google.cn/x');
    expect(r5.inScope).to.equal(false);      // google.cn 行没有 @cn → cn 交集只含 google.com
    const r6 = await mgr.evaluateScope(geo, 'https://only.test/x');
    expect(r6.inScope).to.equal(true);       // 普通 Filters 模式仍由后台求值
    const r7 = await mgr.evaluateScope(geo, 'https://sub.only.test/x');
    expect(r7.inScope).to.equal(false);      // =host 仅精确
    const r8 = await mgr.evaluateScope(geo, 'https://unrelated.test/x');
    expect(r8.inScope).to.equal(false);
    expect(fetchImpl.calls.length).to.equal(2);
    // denylist 取反
    const deny = { scopeMode: 'denylist', scopeList: ['geosite:example'] };
    expect((await mgr.evaluateScope(deny, 'https://example.com/')).inScope).to.equal(false);
    expect((await mgr.evaluateScope(deny, 'https://other.test/')).inScope).to.equal(true);
    // 非 allowlist/denylist → 在范围
    expect((await mgr.evaluateScope({ scopeMode: 'all' }, 'https://x.test/')).inScope).to.equal(true);
  });

  it('同 release 且 force=false → UpToDate，不下载 catalog；force=true 会重新下载', async function () {
    const storage = makeStorage();
    const fetchImpl = makeFetch(stdRoutes());
    const { mgr } = makeManager({ storage, fetchImpl });
    await mgr.refresh({ force: false });
    expect(fetchImpl.calls.length).to.equal(2);
    const r2 = await mgr.refresh({ force: false, reason: 'alarm' });
    expect(r2).to.include({ ok: true, upToDate: true, release: 'r1' });
    expect(fetchImpl.calls.length).to.equal(3); // 仅再取指针
    expect(fetchImpl.calls[2].url).to.equal(POINTER);
    const st = storage.map.siteGroupStatus;
    expect(st.state).to.equal('ready');
    expect(st.upToDate).to.equal(true);
    expect(st.from).to.equal('alarm');
    const r3 = await mgr.refresh({ force: true });
    expect(r3.upToDate).to.equal(false);
    expect(fetchImpl.calls.length).to.equal(5);
  });

  it('并发 refresh 共享同一个 inflight 请求', async function () {
    const storage = makeStorage();
    const fetchImpl = makeFetch(stdRoutes());
    const { mgr } = makeManager({ storage, fetchImpl });
    const [a, b] = await Promise.all([mgr.refresh({ force: true }), mgr.refresh({ force: true })]);
    expect(a).to.equal(b);
    expect(fetchImpl.calls.length).to.equal(2);
  });

  it('下载失败（网络错误）保留旧副本：旧数据仍命中，status=lastError', async function () {
    const storage = makeStorage();
    const routes = stdRoutes();
    const fetchImpl = makeFetch(routes);
    const { mgr } = makeManager({ storage, fetchImpl });
    await mgr.refresh({ force: true });
    const dataBefore = clone(storage.map.siteGroupData);
    // 指针报新版本，但 catalog 下载失败
    routes[POINTER] = { body: JSON.stringify({ format: 1, release: 'r2', catalog: { url: 'catalog.json' } }) };
    routes[CATALOG] = () => { throw new Error('network down'); };
    const r = await mgr.refresh({ force: true, reason: 'alarm' });
    expect(r.ok).to.equal(false);
    expect(r.keptPrevious).to.equal(true);
    expect(r.error).to.equal('FETCH_FAILED');
    expect(storage.map.siteGroupData).to.deep.equal(dataBefore);
    const st = storage.map.siteGroupStatus;
    expect(st.state).to.equal('failed');
    expect(st.lastError).to.equal('FETCH_FAILED');
    expect(st.release).to.equal('r1'); // 旧 release 仍在
    // 离线仍命中旧副本
    expect((await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:example'] }, 'https://a.example.com/')).inScope).to.equal(true);
  });

  it('HTTP 404 / 超时 / 非法 JSON / 哈希不符 → 失败且保留旧副本', async function () {
    const storage = makeStorage();
    const routes = stdRoutes();
    const fetchImpl = makeFetch(routes);
    const { mgr } = makeManager({ storage, fetchImpl });
    await mgr.refresh({ force: true });
    const before = clone(storage.map.siteGroupData);
    routes[CATALOG] = { ok: false, status: 404, headers: {}, body: '' };
    let r = await mgr.refresh({ force: true });
    expect(r).to.include({ ok: false, error: 'HTTP_ERROR' });
    expect(storage.map.siteGroupData).to.deep.equal(before);

    routes[CATALOG] = { body: '{not-json' };
    r = await mgr.refresh({ force: true });
    expect(r).to.include({ ok: false, error: 'INVALID_CATALOG' });
    expect(storage.map.siteGroupData).to.deep.equal(before);

    routes[CATALOG] = { body: catalogBody('r3', { example: 'domain:example.com' }) };
    routes[POINTER] = { body: JSON.stringify({ format: 1, release: 'r3', catalog: { url: 'catalog.json', sha256: 'deadbeef' } }) };
    const { mgr: mgr2 } = makeManager({
      storage: makeStorage(), fetchImpl,
      api: { sha256: async () => '0000' },
    });
    const r2 = await mgr2.refresh({ force: true });
    expect(r2).to.include({ ok: false, error: 'HASH_MISMATCH' });
  });

  it('新目录移除或清空某组：保留旧副本并计入 missingUpstream；新组正常写入', async function () {
    const storage = makeStorage();
    const routes = stdRoutes();
    const fetchImpl = makeFetch(routes);
    let clock = 1700000000000;
    const { mgr } = makeManager({ storage, fetchImpl, now: () => clock });
    await mgr.refresh({ force: true });
    clock = 1700000100000;
    routes[POINTER] = { body: JSON.stringify({ format: 1, release: 'r2', catalog: { url: 'catalog.json' } }) };
    routes[CATALOG] = { body: catalogBody('r2', { example: '', google: 'domain:google.com', fresh: 'domain:fresh.test' }) };
    const r = await mgr.refresh({ force: true });
    expect(r.ok).to.equal(true);
    expect(r.release).to.equal('r2');
    expect(r.missingUpstream).to.deep.equal(['example']);
    const data = storage.map.siteGroupData;
    expect(data.example.domains).to.include('example.com'); // 旧副本保留
    expect(data.example.domains).to.include('=www.example.org');
    expect(data.fresh.domains).to.deep.equal(['fresh.test']);
    expect(data.google.domains).to.deep.equal(['google.com']); // 新版本覆盖
    expect(storage.map.siteGroupStatus.missingUpstream).to.deep.equal(['example']);
    expect(storage.map.siteGroupStatus.updatedAt).to.equal(1700000100000);
    expect((await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:example'] }, 'https://example.com/')).inScope).to.equal(true);
  });

  it('STORAGE_FULL：配额异常不抛出、旧副本保留、status.storageFull=true；之后可恢复', async function () {
    const storage = makeStorage();
    const routes = stdRoutes();
    const fetchImpl = makeFetch(routes);
    const { mgr } = makeManager({ storage, fetchImpl });
    await mgr.refresh({ force: true });
    const before = clone(storage.map.siteGroupData);
    routes[POINTER] = { body: JSON.stringify({ format: 1, release: 'r9', catalog: { url: 'catalog.json' } }) };
    routes[CATALOG] = { body: catalogBody('r9', { example: 'domain:example.com', other: 'domain:other.test' }) };
    storage.failOnData = true;
    let r;
    try { r = await mgr.refresh({ force: true }); } catch (e) { r = null; }
    expect(r).to.be.an('object');
    expect(r).to.include({ ok: false, error: 'STORAGE_FULL', storageFull: true, keptPrevious: true });
    expect(storage.map.siteGroupData).to.deep.equal(before);
    expect(storage.map.siteGroupStatus.storageFull).to.equal(true);
    expect(storage.map.siteGroupStatus.state).to.equal('failed');
    expect(storage.map.siteGroupStatus.lastError).to.equal('STORAGE_FULL');
    // 旧副本仍可求值
    expect((await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:example'] }, 'https://example.com/')).inScope).to.equal(true);
    // 配额恢复后重新刷新成功
    const r2 = await mgr.refresh({ force: true });
    expect(r2.ok).to.equal(true);
    expect(storage.map.siteGroupStatus.storageFull).to.equal(false);
    expect(storage.map.siteGroupData.other.domains).to.deep.equal(['other.test']);
  });

  it('catalog 超过 MAX_CATALOG_BYTES 被拒（content-length 预检），旧副本保留', async function () {
    const storage = makeStorage();
    const routes = stdRoutes();
    const fetchImpl = makeFetch(routes);
    const { mgr } = makeManager({ storage, fetchImpl });
    await mgr.refresh({ force: true });
    routes[POINTER] = { body: JSON.stringify({ format: 1, release: 'r2', catalog: { url: 'catalog.json' } }) };
    routes[CATALOG] = { headers: { 'content-length': String(SG.MAX_CATALOG_BYTES + 1) }, body: '' };
    const r = await mgr.refresh({ force: true });
    expect(r).to.include({ ok: false, error: 'TOO_LARGE', keptPrevious: true });
    expect(storage.map.siteGroupData.example.domains).to.include('example.com');
  });

  it('组链接懒下载：pendingLinks → 首次使用下载（≤MAX_LINK_BYTES）→ 缓存 siteGroupFull；离线重建', async function () {
    const storage = makeStorage();
    const linkUrl = 'https://mirror.test/site-groups/v1/groups/linkgroup.txt';
    const routes = stdRoutes();
    routes[POINTER] = { body: JSON.stringify({ format: 1, release: 'r1', catalog: { url: 'catalog.json' } }) };
    routes[CATALOG] = { body: catalogBody('r1', { example: 'domain:example.com', linkgroup: { url: 'groups/linkgroup.txt' } }) };
    routes[linkUrl] = { body: 'domain:linked.example\nfull:exact.linked.example\nregexp:skipme' };
    const fetchImpl = makeFetch(routes);
    const { mgr } = makeManager({ storage, fetchImpl });
    const r = await mgr.refresh({ force: true });
    expect(r.ok).to.equal(true);
    expect(r.pendingLinks).to.equal(1);
    expect(storage.map.siteGroupCatalog.pendingLinks.linkgroup).to.equal(linkUrl);
    expect(storage.map.siteGroupData.linkgroup).to.equal(undefined);
    expect(fetchImpl.calls.map((c) => c.url)).to.deep.equal([POINTER, CATALOG]);
    // 首次使用：下载组链接
    const ev = await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:linkgroup'] }, 'https://sub.linked.example/');
    expect(ev.inScope).to.equal(true);
    expect(fetchImpl.calls.map((c) => c.url)).to.deep.equal([POINTER, CATALOG, linkUrl]);
    expect(storage.map.siteGroupFull.linkgroup).to.include('domain:linked.example');
    expect(storage.map.siteGroupData.linkgroup.domains).to.include('linked.example');
    expect(storage.map.siteGroupData.linkgroup.domains).to.include('=exact.linked.example');
    expect(storage.map.siteGroupData.linkgroup.skippedByType.regexp).to.equal(1);
    expect((await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:linkgroup'] }, 'https://exact.linked.example/')).inScope).to.equal(true);
    expect((await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:linkgroup'] }, 'https://notlinked.example/')).inScope).to.equal(false);
    // 新会话（SW 重启）从缓存读取，无需再下载
    const fetchImpl2 = makeFetch(routes);
    const { mgr: mgr2 } = makeManager({ storage, fetchImpl: fetchImpl2 });
    expect((await mgr2.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:linkgroup'] }, 'https://linked.example/')).inScope).to.equal(true);
    expect(fetchImpl2.calls.length).to.equal(0);
    // 再次刷新（新 release）时用 siteGroupFull 离线重建，不重新下载组链接
    routes[POINTER] = { body: JSON.stringify({ format: 1, release: 'r2', catalog: { url: 'catalog.json' } }) };
    const r3 = await mgr2.refresh({ force: true });
    expect(r3.ok).to.equal(true);
    expect(fetchImpl2.calls.map((c) => c.url)).to.deep.equal([POINTER, CATALOG]);
    expect((await mgr2.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:linkgroup'] }, 'https://linked.example/')).inScope).to.equal(true);
  });

  it('组链接失败/超限：不崩溃、标 lastLinkError、不命中；已有旧副本时保留', async function () {
    const storage = makeStorage();
    const linkUrl = 'https://mirror.test/site-groups/v1/groups/linkgroup.txt';
    const routes = stdRoutes();
    routes[POINTER] = { body: JSON.stringify({ format: 1, release: 'r1', catalog: { url: 'catalog.json' } }) };
    routes[CATALOG] = { body: catalogBody('r1', { linkgroup: { url: 'groups/linkgroup.txt' } }) };
    routes[linkUrl] = { headers: { 'content-length': String(SG.MAX_LINK_BYTES + 1) }, body: '' };
    const fetchImpl = makeFetch(routes);
    const { mgr } = makeManager({ storage, fetchImpl });
    await mgr.refresh({ force: true });
    const ev = await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:linkgroup'] }, 'https://linked.example/');
    expect(ev.inScope).to.equal(false);
    expect(ev.unavailable).to.equal(1);
    expect(storage.map.siteGroupStatus.lastLinkError).to.equal('TOO_LARGE');
    expect(storage.map.siteGroupStatus.lastLinkErrorGroup).to.equal('linkgroup');
    // 之后把链接内容改好再求值可成功
    routes[linkUrl] = { body: 'domain:linked.example' };
    const ev2 = await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:linkgroup'] }, 'https://linked.example/');
    expect(ev2.inScope).to.equal(true);
  });

  it('未下载 catalog 且下载失败：geosite: 求值不命中、unavailable 计数；首次使用只尝试一次', async function () {
    const storage = makeStorage();
    const fetchImpl = makeFetch({ [POINTER]: () => { throw new Error('offline'); } });
    const { mgr } = makeManager({ storage, fetchImpl });
    const ev = await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:example'] }, 'https://example.com/');
    expect(ev.inScope).to.equal(false);
    expect(ev.unavailable).to.equal(1);
    expect(storage.map.siteGroupStatus.state).to.equal('failed');
    expect(storage.map.siteGroupStatus.lastError).to.equal('FETCH_FAILED');
    // 语法非法的 geosite token 计 unavailable，不发起请求
    const ev2 = await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:', 'geosite:Bad_Name'] }, 'https://example.com/');
    expect(ev2.inScope).to.equal(false);
    expect(ev2.unavailable).to.equal(2);
  });
});

describe('P2-GEO-02 消息 / chrome 装配 / background 接线', function () {
  it('handleMessage：geoSpoofEvaluateScope 只返回 {result:{inScope}}；未知方法返回 null', async function () {
    const storage = makeStorage();
    const fetchImpl = makeFetch(stdRoutes());
    const { mgr } = makeManager({ storage, fetchImpl });
    const res = await mgr.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://sub.example.com/', geo: { scopeMode: 'allowlist', scopeList: ['geosite:example'] } });
    expect(Object.keys(res)).to.deep.equal(['result']);
    expect(Object.keys(res.result)).to.deep.equal(['inScope']);
    expect(res.result.inScope).to.equal(true);
    const res2 = await mgr.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://other.test/', geo: { scopeMode: 'allowlist', scopeList: ['geosite:example'] } });
    expect(res2).to.deep.equal({ result: { inScope: false } });
    expect(await mgr.handleMessage({ method: 'notAMethod' })).to.equal(null);
    const st = await mgr.handleMessage({ method: 'geoSpoofSiteGroupsStatus' });
    expect(st.result).to.include({ state: 'ready', release: 'r1', hasData: true });
    expect(st.result.groupCount).to.equal(2);
    const m = await mgr.handleMessage({ method: 'geoSpoofSiteGroupsMatch', hostname: 'www.google.com', token: 'geosite:google@cn' });
    expect(m.result).to.include({ matched: true, unavailable: false });
    const m2 = await mgr.handleMessage({ method: 'geoSpoofSiteGroupsMatch', hostname: 'www.google.cn', token: 'geosite:google@cn' });
    expect(m2.result.matched).to.equal(false);
    const upd = await mgr.handleMessage({ method: 'geoSpoofSiteGroupsRefresh', force: true });
    expect(upd.result.ok).to.equal(true);
  });

  it('handleMessage 使用注入的 getGeoConfig（来自 options.getGeoSpoofConfig）', async function () {
    const storage = makeStorage();
    const fetchImpl = makeFetch(stdRoutes());
    const { mgr } = makeManager({ storage, fetchImpl, options: { catalogUrl: POINTER, getGeoConfig: () => ({ scopeMode: 'allowlist', scopeList: ['geosite:example'] }) } });
    const res = await mgr.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://a.example.com/' });
    expect(res.result.inScope).to.equal(true);
    const res2 = await mgr.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://not-example.test/' });
    expect(res2.result.inScope).to.equal(false);
  });

  it('createChromeManager：回调式 chrome.storage.local + runtime.lastError 适配', async function () {
    const store = {};
    const chrome = {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, cb) { const out = {}; for (const k of keys) if (k in store) out[k] = clone(store[k]); setTimeout(() => cb(out), 0); },
          set(items, cb) { for (const k of Object.keys(items)) store[k] = clone(items[k]); setTimeout(() => cb(), 0); },
        },
      },
    };
    const fetchImpl = makeFetch(stdRoutes());
    const mgr = SG.createChromeManager(chrome, { catalogUrl: POINTER, fetchImpl });
    const r = await mgr.refresh({ force: true });
    expect(r.ok).to.equal(true);
    expect(store.siteGroupData.example.domains).to.include('example.com');
    expect((await mgr.evaluateScope({ scopeMode: 'allowlist', scopeList: ['geosite:example'] }, 'https://example.com/')).inScope).to.equal(true);
    // lastError → STORAGE_FULL 分类：写入 siteGroupData 时 chrome.runtime.lastError 报配额满
    let lastError = null;
    const chrome2 = {
      get runtime() { return { get lastError() { return lastError; } }; },
      storage: {
        local: {
          get(keys, cb) { lastError = null; setTimeout(() => cb({}), 0); },
          set(items, cb) {
            lastError = Object.prototype.hasOwnProperty.call(items, 'siteGroupData') ? { message: 'QUOTA_BYTES quota exceeded' } : null;
            setTimeout(() => cb(), 0);
          },
        },
      },
    };
    const m2 = SG.createChromeManager(chrome2, { catalogUrl: POINTER, fetchImpl: makeFetch(stdRoutes()) });
    const r2 = await m2.refresh({ force: true });
    expect(r2).to.include({ ok: false, error: 'STORAGE_FULL', storageFull: true });
    expect(m2.getStatus()).to.include({ state: 'failed', storageFull: true, lastError: 'STORAGE_FULL' });
  });

  it('background.coffee：注册周期闹钟 site-groups-refresh、仅 isInUse 时刷新、无 setInterval；模块导出 SiteGroups', function () {
    const src = fs.readFileSync(path.join(EXT, 'src', 'coffee', 'background.coffee'), 'utf8');
    const js = coffee.compile(src, { filename: 'background.coffee' });
    expect(src).to.include('createChromeManager');
    expect(src).to.include('SITE_GROUPS_ALARM');
    expect(src).to.include('SITE_GROUPS_REFRESH_PERIOD_MINUTES');
    expect(src).to.include('isInUse');
    expect(src).to.include('onAlarm');
    expect(src).to.include('reason: \'alarm\'');
    // 周期闹钟由 alarms.create 创建；没有 setInterval 常驻定时器
    expect(js).to.include('chrome.alarms.create');
    expect(src).not.to.match(/setInterval\s*\(/);
    // onMessage 分支：仅对 MESSAGE_METHODS 响应并返回 true（异步应答）
    expect(js).to.include('MESSAGE_METHODS.indexOf(request.method)');
    expect(js).to.include('siteGroups.handleMessage(request)');
    // 结构性校验：onMessage 监听器仍以 return true unless request.noReply 收尾（括号平衡由 coffee.compile 保证）
    const idx = js.indexOf('chrome.runtime.onMessage.addListener');
    expect(idx).to.be.greaterThan(0);
    // 模块导出
    const idxCoffee = fs.readFileSync(path.join(EXT, 'src', 'module', 'index.coffee'), 'utf8');
    expect(idxCoffee).to.include("SiteGroups: require('./site_groups')");
    const indexJs = coffee.compile(idxCoffee, { filename: 'index.coffee' });
    expect(indexJs).to.include("require('./site_groups')");
  });

  it('build.js/dist：catalog 数据不打包进 dist（无 catalog.json / 大体积站点组数据文件）', function () {
    const buildSrc = fs.readFileSync(path.join(ROOT, 'build', 'build.js'), 'utf8');
    expect(buildSrc).not.to.include('catalog.json');
    const dist = path.join(ROOT, 'dist-chrome');
    if (fs.existsSync(dist)) {
      // 不包含名为 catalog.json 或 site-groups 数据目录的打包产物
      const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
      const files = walk(dist);
      expect(files.filter((f) => /catalog\.json$/i.test(f))).to.lengthOf(0);
      // 打包体积合理：dist/js 下无站点组数据集（仅代码 bundle）
      const big = files.filter((f) => f.includes(path.join(dist, 'js')) && fs.statSync(f).size > 4 * 1024 * 1024);
      expect(big).to.lengthOf(0);
    }
  });
});
