'use strict';
/* t10 [geo-scope-gaps] 集成验收：
   A. ui/geospoof-tokens.js 纯函数（令牌分类/规范化/isKnownToken/Accept-Language 决策与 DNR 规则）
   B. 后台 SiteGroupsManager.resolveScopeTokens / geoSpoofResolveScope（真 manager + fake catalog/fetch）
   C. 内容脚本 E2E 式 vm 集成：geosite:/list: 作用域、denylist 反向、未知令牌 unknownToken 回执、
      站点位置优先级（typed > 组/列表，组/列表条目少者优先）、geoSpoofUpdate 热更新（重写 #geo-config +
      dispatch geospoof:config、单次注入、不重复回执、失活写 {}）、WebRTC-only 激活、IANA 时区 match 语言、
      Accept-Language match 回执与热更新通知、广播先于 storage 回包的竞态。
   约束：无 setInterval；同一文档只追加一次 geospoof-page.js。 */
const { expect } = require('chai');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const Tokens = require('../ui/geospoof-tokens.js');
const SiteGroups = require('../ui/geospoof-sitegroups.js');
const ListFormats = require('../ui/geospoof-listformats.js');
const content = require('../ui/geospoof-content.js');
const SG = require('../src/omega-target-chromium-extension/src/module/site_groups.js');

const CONTENT_SRC = fs.readFileSync(path.join(ROOT, 'ui/geospoof-content.js'), 'utf8');
const TOKENS_SRC = fs.readFileSync(path.join(ROOT, 'ui/geospoof-tokens.js'), 'utf8');
const CONFIG_ID = 'zeroomega-geo-config';
const INJECT_FLAG = 'data-zeroomega-geo-injected';

/* ============================ A. 纯函数：ui/geospoof-tokens.js ============================ */

describe('t10-A ui/geospoof-tokens.js 令牌 / Accept-Language 纯函数', function () {
  it('UMD：无 DOM/chrome 依赖，可在 vm 中作为内容脚本前置加载并挂 GeoSpoofTokens', function () {
    const sandbox = { URL };
    vm.createContext(sandbox);
    new vm.Script(TOKENS_SRC, { filename: 'ui/geospoof-tokens.js' }).runInContext(sandbox);
    expect(sandbox.GeoSpoofTokens).to.be.an('object');
    expect(sandbox.OmegaGeoSpoofTokens).to.equal(sandbox.GeoSpoofTokens);
    expect(sandbox.GeoSpoofTokens.normalizeToken(' geosite:OpenAI@CN ')).to.equal('geosite:openai@cn');
    expect(TOKENS_SRC).to.not.match(/setInterval\s*\(/);
  });

  it('geosite 令牌：规范名/属性排序去重、大写前缀归一，非法名/属性/长度被拒', function () {
    const r = Tokens.classifyToken('  geosite:OpenAI@CN@ai@CN ');
    expect(r).to.include({ ok: true, kind: 'geosite', name: 'openai', token: 'geosite:openai@ai@cn' });
    expect(r.attrs).to.deep.equal(['ai', 'cn']);
    expect(Tokens.normalizeToken('geosite:google')).to.equal('geosite:google');
    expect(Tokens.groupNameOf('geosite:category-ai-!cn@cn')).to.equal('category-ai-!cn');

    expect(Tokens.classifyToken('geosite:')).to.include({ ok: false, kind: 'geosite', error: 'EMPTY_GROUP' });
    expect(Tokens.classifyToken('geosite:Bad_Name')).to.include({ ok: false, error: 'INVALID_NAME' });
    expect(Tokens.classifyToken('geosite:ok@')).to.include({ ok: false, error: 'EMPTY_GROUP' });
    expect(Tokens.classifyToken('geosite:ok@Bad_')).to.include({ ok: false, error: 'INVALID_ATTR' });
    expect(Tokens.classifyToken('geosite:ok@' + 'a'.repeat(33))).to.include({ ok: false, error: 'ATTR_TOO_LONG' });
    expect(Tokens.classifyToken('geosite:' + 'a'.repeat(65))).to.include({ ok: false, error: 'NAME_TOO_LONG' });
    const many = 'geosite:ok' + Array.from({ length: 34 }, (_, i) => '@' + 'a' + i).join('');
    expect(Tokens.classifyToken(many)).to.include({ ok: false, error: 'TOO_MANY_ATTRS' });
    /* 与 sitegroups 解析器对合法输入的规范令牌一致 */
    const parsed = SiteGroups.parseGeositeToken('geosite:google@cn');
    expect(parsed.ok).to.equal(true);
    expect(Tokens.normalizeToken('geosite:google@cn')).to.equal(parsed.token);
  });

  it('list 令牌：仅 https、无凭据、扩展名白名单、≤2048；裸列表地址也识别；与 listformats 一致', function () {
    const r = Tokens.classifyToken(' list:https://Lists.Example/a.txt ');
    expect(r.ok).to.equal(true);
    expect(r.kind).to.equal('list');
    expect(r.token).to.equal('list:https://lists.example/a.txt');
    expect(r.extension).to.equal('.txt');
    expect(Tokens.normalizeToken('https://lists.example/b.list')).to.equal('list:https://lists.example/b.list');
    expect(Tokens.normalizeToken('list:https://lists.example/c.yaml')).to.equal('list:https://lists.example/c.yaml');

    expect(Tokens.classifyToken('list:http://lists.example/a.txt')).to.include({ ok: false, kind: 'list', error: 'LINK_NOT_HTTPS' });
    expect(Tokens.classifyToken('list:https://user:pw@lists.example/a.txt')).to.include({ ok: false, error: 'LINK_CREDENTIALS' });
    expect(Tokens.classifyToken('list:https://lists.example/a.json')).to.include({ ok: false, error: 'LINK_EXTENSION' });
    expect(Tokens.classifyToken('list:')).to.include({ ok: false, error: 'LINK_EMPTY' });
    expect(Tokens.classifyToken('list:https://lists.example/a.txt ' + 'x')).to.include({ ok: false, error: 'LINK_INVALID' });
    expect(Tokens.classifyToken('list:https://lists.example/' + 'a'.repeat(2050) + '.txt')).to.include({ ok: false, error: 'LINK_TOO_LONG' });
    const lf = ListFormats.parseListLink('list:https://lists.example/a.txt');
    expect(lf.ok).to.equal(true);
    expect(Tokens.normalizeToken('list:https://lists.example/a.txt')).to.equal(lf.token);
    /* 裸 URL 但非列表扩展名 → 普通模式，不是令牌 */
    expect(Tokens.classifyToken('https://example.com/path')).to.include({ ok: false, kind: 'pattern', error: 'NOT_TOKEN' });
    expect(Tokens.classifyToken('example.com')).to.include({ ok: false, kind: 'pattern' });
    expect(Tokens.classifyToken('')).to.include({ ok: false, kind: 'invalid', error: 'EMPTY_TOKEN' });
  });

  it('isKnownToken(raw, knownGroups)：合法令牌；给目录时校验 geosite 组名；普通模式/非法令牌 false', function () {
    expect(Tokens.isKnownToken('geosite:openai')).to.equal(true);
    expect(Tokens.isKnownToken('geosite:openai@cn')).to.equal(true);
    expect(Tokens.isKnownToken('list:https://lists.example/a.txt')).to.equal(true);
    expect(Tokens.isKnownToken('geosite:')).to.equal(false);
    expect(Tokens.isKnownToken('list:http://insecure.example/a.txt')).to.equal(false);
    expect(Tokens.isKnownToken('example.com')).to.equal(false);
    expect(Tokens.isKnownToken('https://example.com/path')).to.equal(false);

    expect(Tokens.isKnownToken('geosite:openai', ['openai', 'google'])).to.equal(true);
    expect(Tokens.isKnownToken('geosite:nosuch', ['openai'])).to.equal(false);
    expect(Tokens.isKnownToken('geosite:openai', new Set(['google']))).to.equal(false);
    expect(Tokens.isKnownToken('geosite:openai', { openai: {} })).to.equal(true);
    expect(Tokens.isKnownToken('geosite:openai', { google: {} })).to.equal(false);
    expect(Tokens.isKnownToken('geosite:openai', (n) => n === 'openai')).to.equal(true);
    expect(Tokens.isKnownToken('list:https://lists.example/a.txt', ['openai'])).to.equal(true);
  });

  it('acceptLanguageValue：full,primary;q=0.9（与既有 custom 规则同形）；单段语言原样；非法空', function () {
    expect(Tokens.acceptLanguageValue('ja-JP')).to.equal('ja-JP,ja;q=0.9');
    expect(Tokens.acceptLanguageValue('zh-Hans-CN')).to.equal('zh-Hans-CN,zh;q=0.9');
    expect(Tokens.acceptLanguageValue('fr')).to.equal('fr');
    expect(Tokens.acceptLanguageValue('')).to.equal('');
    expect(Tokens.acceptLanguageValue('not a locale')).to.equal('');
    expect(Tokens.acceptLanguageValue('1x')).to.equal('');
    expect(Tokens.acceptLanguageValue(null)).to.equal('');
  });

  it('acceptLanguageDecision：match 仅在解析出 locale 时启用；custom 看 localeEnabled；off 关闭', function () {
    expect(Tokens.acceptLanguageDecision({ localeMode: 'match', localeEnabled: true, locale: 'ja-JP' }))
      .to.deep.equal({ enabled: true, mode: 'match', locale: 'ja-JP', value: 'ja-JP,ja;q=0.9' });
    expect(Tokens.acceptLanguageDecision({ localeMode: 'match', localeEnabled: false, locale: '' }))
      .to.deep.equal({ enabled: false, mode: 'off', locale: '', value: '' });
    expect(Tokens.acceptLanguageDecision({ localeMode: 'custom', localeEnabled: true, locale: 'de-DE' }))
      .to.deep.equal({ enabled: true, mode: 'custom', locale: 'de-DE', value: 'de-DE,de;q=0.9' });
    expect(Tokens.acceptLanguageDecision({ localeMode: 'custom', localeEnabled: false, locale: 'de-DE' }))
      .to.deep.equal({ enabled: false, mode: 'off', locale: '', value: '' });
    expect(Tokens.acceptLanguageDecision({ localeMode: 'off', localeEnabled: false, locale: 'ja-JP' }).enabled).to.equal(false);
    /* 旧配置无 localeMode：localeEnabled=true 视为 custom */
    expect(Tokens.acceptLanguageDecision({ localeEnabled: true, locale: 'fr' }))
      .to.deep.equal({ enabled: true, mode: 'custom', locale: 'fr', value: 'fr' });
    expect(Tokens.acceptLanguageDecision(null).enabled).to.equal(false);
  });

  it('buildAcceptLanguageRule：modifyHeaders set accept-language；tabIds 会话规则与全局 urlFilter 形态；无效返回 null', function () {
    const globalRule = Tokens.buildAcceptLanguageRule({ id: 9001, locale: 'ja-JP' });
    expect(globalRule.id).to.equal(9001);
    expect(globalRule.action).to.deep.equal({ type: 'modifyHeaders', requestHeaders: [{ header: 'accept-language', operation: 'set', value: 'ja-JP,ja;q=0.9' }] });
    expect(globalRule.condition.urlFilter).to.equal('*');
    expect(globalRule.condition.resourceTypes).to.include('main_frame');
    expect(globalRule.condition).to.not.have.property('tabIds');

    const tabRule = Tokens.buildAcceptLanguageRule({ id: 10000 + 7, locale: 'fr-FR', tabIds: [7], priority: 2 });
    expect(tabRule.id).to.equal(10007);
    expect(tabRule.priority).to.equal(2);
    expect(tabRule.condition.tabIds).to.deep.equal([7]);
    expect(tabRule.condition).to.not.have.property('urlFilter');
    expect(tabRule.action.requestHeaders[0].value).to.equal('fr-FR,fr;q=0.9');

    expect(Tokens.buildAcceptLanguageRule({ id: 1, locale: '' })).to.equal(null);
    expect(Tokens.buildAcceptLanguageRule({ id: 1, locale: 'bad locale' })).to.equal(null);
  });
});

/* ============================ B. 后台：resolveScopeTokens ============================ */

function makeBg(opts) {
  opts = opts || {};
  const POINTER = 'https://mirror.test/site-groups/v1/latest.json';
  const CATALOG = 'https://mirror.test/site-groups/v1/catalog.json';
  const LIST = 'https://lists.example/block.txt';
  const routes = Object.assign({
    [POINTER]: { body: JSON.stringify({ format: 1, release: 'r-t10', catalog: { url: 'catalog.json' } }) },
    [CATALOG]: { body: JSON.stringify({
      format: 1, release: 'r-t10', source: 'test', license: 'MIT',
      groups: {
        openai: 'domain:openai.com\ndomain:chatgpt.com\nfull:auth.openai.com',
        google: 'domain:google.com @cn\ndomain:google.cn',
        'category-ai-!cn': 'domain:anthropic.com\ndomain:openai.com',
      },
    }) },
    [LIST]: { body: 'listed.test\nsub.listed.example\n' },
  }, opts.routes || {});
  const map = {};
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const storage = {
    async get(keys) { const out = {}; for (const k of keys) if (Object.prototype.hasOwnProperty.call(map, k)) out[k] = clone(map[k]); return out; },
    async set(items) { for (const k of Object.keys(items)) map[k] = clone(items[k]); },
  };
  const calls = [];
  async function fetchImpl(url) {
    calls.push(url);
    const r = routes[url];
    if (!r) { const e = new Error('unexpected URL ' + url); e.code = 'ENOTFOUND'; throw e; }
    if (r.throw) throw r.throw;
    return {
      ok: r.ok !== false, status: r.status || 200, headers: r.headers || {},
      async arrayBuffer() { return Buffer.from(typeof r.body === 'string' ? r.body : JSON.stringify(r.body)); },
      async text() { return typeof r.body === 'string' ? r.body : JSON.stringify(r.body); },
    };
  }
  const mgr = new SG.SiteGroupsManager({ storage, fetchImpl, now: () => 1700000000000 }, { catalogUrl: POINTER });
  return { mgr, calls, POINTER, CATALOG, LIST };
}

describe('t10-B 后台 SiteGroupsManager.resolveScopeTokens / geoSpoofResolveScope', function () {
  it('MESSAGE_METHODS 含 geoSpoofResolveScope，保留旧方法；evaluateScope 返回形状不变', async function () {
    expect(SG.MESSAGE_METHODS).to.include('geoSpoofResolveScope');
    expect(SG.MESSAGE_METHODS).to.include('geoSpoofEvaluateScope');
    const { mgr } = makeBg();
    const ev = await mgr.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://chatgpt.com/', geo: { scopeMode: 'allowlist', scopeList: ['geosite:openai'] } });
    expect(Object.keys(ev.result)).to.deep.equal(['inScope']);
    expect(ev.result.inScope).to.equal(true);
    const ev2 = await mgr.handleMessage({ method: 'geoSpoofEvaluateScope', url: 'https://example.test/', geo: { scopeMode: 'allowlist', scopeList: ['geosite:openai'] } });
    expect(ev2).to.deep.equal({ result: { inScope: false } });
    expect(await mgr.handleMessage({ method: 'geoSpoofResolveScopeX' })).to.equal(null);
  });

  it('批量返回逐令牌 {token,kind,matched,entries,unavailable,error}：组命中/不命中/未知组/非法/外链列表', async function () {
    const { mgr, LIST } = makeBg();
    const res = await mgr.handleMessage({
      method: 'geoSpoofResolveScope',
      url: 'https://chatgpt.com/',
      tokens: ['geosite:openai', 'geosite:google', 'geosite:nosuch', 'geosite:', 'geosite:Bad_Name', 'list:' + LIST, 'geosite:OPENAI'],
    });
    expect(Object.keys(res)).to.deep.equal(['result']);
    const list = res.result.tokens;
    expect(list.map((d) => d.token)).to.deep.equal([
      'geosite:openai', 'geosite:google', 'geosite:nosuch', 'geosite:', 'geosite:bad_name', 'list:' + LIST,
    ]);
    const by = {}; for (const d of list) by[d.token] = d;
    expect(by['geosite:openai']).to.include({ kind: 'geosite', matched: true, unavailable: false, error: null });
    expect(by['geosite:openai'].entries).to.be.greaterThan(0);
    expect(by['geosite:google']).to.include({ kind: 'geosite', matched: false, unavailable: false, error: null });
    expect(by['geosite:google'].entries).to.be.greaterThan(0);
    expect(by['geosite:nosuch']).to.include({ kind: 'geosite', matched: false, unavailable: true, error: 'GROUP_UNAVAILABLE' });
    expect(by['geosite:']).to.include({ kind: 'geosite', matched: false, unavailable: true, error: 'EMPTY_GROUP' });
    expect(by['geosite:bad_name']).to.include({ kind: 'geosite', matched: false, unavailable: true, error: 'INVALID_NAME' });
    expect(by['list:' + LIST]).to.include({ kind: 'list', matched: false, unavailable: false, error: null });
    expect(by['list:' + LIST].entries).to.equal(2);
  });

  it('外链列表命中/列表下载失败（unavailable）/属性过滤空组（GROUP_EMPTY）', async function () {
    const { mgr, LIST } = makeBg();
    const hit = await mgr.resolveScopeTokens(['list:' + LIST], 'https://sub.listed.example/');
    expect(hit.tokens[0]).to.include({ token: 'list:' + LIST, kind: 'list', matched: true, unavailable: false });
    const miss = await mgr.resolveScopeTokens(['list:' + LIST], 'https://not-listed.example/');
    expect(miss.tokens[0].matched).to.equal(false);
    expect(miss.tokens[0].unavailable).to.equal(false);

    const broken = makeBg({ routes: { [LIST]: { throw: Object.assign(new Error('offline'), { code: 'ENOTFOUND' }) } } });
    const fail1 = await broken.mgr.resolveScopeTokens(['list:' + LIST], 'https://listed.test/');
    expect(fail1.tokens[0].matched).to.equal(false);
    expect(fail1.tokens[0].unavailable).to.equal(true);
    expect(fail1.tokens[0].error).to.be.a('string').and.not.equal('');

    const emptyAttr = await mgr.resolveScopeTokens(['geosite:google@nosuchattr'], 'https://google.com/');
    expect(emptyAttr.tokens[0]).to.include({ matched: false, unavailable: true, error: 'GROUP_EMPTY' });
    const cnAttr = await mgr.resolveScopeTokens(['geosite:google@cn'], 'https://www.google.com/');
    expect(cnAttr.tokens[0].matched).to.equal(true);
  });

  it('重复求值复用组缓存与列表缓存：不重复下载 catalog/列表', async function () {
    const { mgr, calls, LIST } = makeBg();
    const r1 = await mgr.resolveScopeTokens(['geosite:openai', 'list:' + LIST], 'https://chatgpt.com/');
    expect(r1.tokens[0].matched).to.equal(true);
    const n1 = calls.length;
    const r2 = await mgr.resolveScopeTokens(['geosite:openai', 'list:' + LIST], 'https://auth.openai.com/');
    expect(r2.tokens[0].matched).to.equal(true);
    expect(calls.length).to.equal(n1);
    /* 同一次调用内重复令牌去重 */
    const r3 = await mgr.resolveScopeTokens(['geosite:openai', ' geosite:openai '], 'https://chatgpt.com/');
    expect(r3.tokens).to.have.length(1);
  });
});

/* ============================ C. 内容脚本 vm 集成 ============================ */

function createHarness(opts) {
  opts = opts || {};
  const appended = [];
  const removed = [];
  const messages = [];
  const pendingLoads = [];
  const attrs = {};
  const events = [];
  const tokenRequests = [];
  const listeners = [];
  let pendingStorage = null;

  const docEl = {
    appendChild(el) {
      el.parentNode = docEl;
      appended.push(el);
      if (el.tagName === 'SCRIPT' && el.src) {
        if (opts.loadMode === 'manual') pendingLoads.push(el);
        else if (opts.loadMode !== 'fail' && typeof el.onload === 'function') el.onload();
      }
      return el;
    },
    removeChild(el) {
      const i = appended.indexOf(el);
      removed.push(el);
      if (i >= 0) appended.splice(i, 1);
      el.parentNode = null;
      return el;
    },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; }
  };
  const document = {
    documentElement: docEl,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(), id: '', type: '', src: '', textContent: '',
        parentNode: null, onload: null,
        setAttribute(k, v) { this[k] = String(v); },
        getAttribute(k) { return this[k]; }
      };
    },
    getElementById(id) {
      for (const el of appended) if (el.id === id) return el;
      const r = removed.filter((el) => el.id === id);
      return r.length ? r[0] : null;
    },
    dispatchEvent(ev) { events.push(ev); return true; }
  };
  const loc = { href: opts.url || 'https://chatgpt.com/' };
  const win = { location: loc };
  if (opts.topHref != null) win.top = { location: { href: opts.topHref } };
  else if (opts.crossOrigin) { win.top = {}; Object.defineProperty(win.top, 'location', { get() { throw new Error('SecurityError'); } }); }
  else win.top = win;

  const runtime = {
    lastError: null,
    getURL(p) { return 'chrome-extension://fake/' + p; },
    onMessage: { addListener(fn) { listeners.push(fn); } },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (msg && msg.method === 'geoSpoofTopUrl') {
        if (opts.bgNoReply) return undefined;
        if (typeof cb === 'function') cb(opts.bgTopReply !== undefined ? opts.bgTopReply : { result: { url: opts.bgTopUrl || loc.href } });
        return undefined;
      }
      if (msg && msg.method === 'getSpoofConfig') {
        if (typeof cb === 'function') cb(opts.spoofConfigReply || { error: { reason: 'noSuchMethod' } });
        return undefined;
      }
      if (msg && msg.method === 'geoSpoofResolveScope') {
        tokenRequests.push(msg);
        let reply = { result: { tokens: [] } };
        if (typeof opts.resolveReply === 'function') reply = opts.resolveReply(msg);
        else if (opts.resolveReply !== undefined) reply = opts.resolveReply;
        if (reply && reply.throw) { if (typeof cb === 'function') cb(undefined); return undefined; }
        if (typeof cb === 'function') cb(reply);
        return undefined;
      }
      return undefined;
    }
  };
  const chrome = { runtime };
  if (!opts.noStorage) {
    chrome.storage = { local: { get(keys, cb) { if (opts.deferStorage) pendingStorage = () => cb(opts.stored || {}); else cb(opts.stored || {}); } } };
  }
  class FakeEvent {
    constructor(type, init) { this.type = type; this.detail = init && init.detail; }
  }
  const sandbox = {
    URL, URLPattern: opts.noURLPattern ? undefined : globalThis.URLPattern,
    chrome, document, location: loc, window: win,
    CustomEvent: globalThis.CustomEvent || FakeEvent,
    Event: globalThis.Event || FakeEvent
  };
  if (!opts.noTokensGlobal) sandbox.GeoSpoofTokens = Tokens;
  /* 浏览器 manifest 在 content 之前加载 locale-map；vm 无 require，用全局注入模拟。 */
  if (!opts.noLocaleMap) sandbox.GeoSpoofLocaleMap = require('../ui/geospoof-locale-map.js');
  const context = vm.createContext(sandbox);
  const harness = {
    sandbox, appended, removed, messages, pendingLoads, attrs, docEl, document, runtime, events, tokenRequests, listeners,
    run() { new vm.Script(CONTENT_SRC, { filename: 'ui/geospoof-content.js' }).runInContext(context); },
    fireLoads() { while (pendingLoads.length) { const el = pendingLoads.shift(); if (typeof el.onload === 'function') el.onload(); } },
    configEl() { return appended.filter((el) => el.id === CONFIG_ID)[0] || null; },
    config() { const el = harness.configEl(); return el ? JSON.parse(el.textContent) : null; },
    pageScripts() { return appended.concat(removed).filter((el) => el.tagName === 'SCRIPT' && el.src && el.src.indexOf('geospoof-page.js') >= 0); },
    receipts() { return messages.filter((m) => m && m.method === 'geoSpoofInjected' && m.update !== true); },
    updates() { return messages.filter((m) => m && m.method === 'geoSpoofInjected' && m.update === true); },
    emitUpdate(items) { for (const fn of listeners) fn({ method: 'geoSpoofUpdate', items: items }, {}, function () {}); },
    emitOther(msg) { for (const fn of listeners) fn(msg, {}, function () {}); },
    flushStorage() { if (pendingStorage) { const f = pendingStorage; pendingStorage = null; f(); } }
  };
  return harness;
}

function stored(geoExtra, signalExtra, precision) {
  const base = {
    geoSpoof: Object.assign({ enabled: true, lat: 10, lng: 20, accuracy: 30, tzOffset: 0, scopeMode: 'all', scopeList: [], siteLocations: [] }, geoExtra || {}),
    signalSpoof: Object.assign({ localeEnabled: false, locale: '', localeMode: 'off' }, signalExtra || {})
  };
  if (precision !== undefined) base.geoSpoofPrecision = precision;
  return base;
}

function tokensReply(map) {
  return (msg) => ({ result: { tokens: (msg.tokens || []).map((token) => Object.assign(
    { token, kind: /^list:/.test(token) ? 'list' : 'geosite', matched: false, entries: 0, unavailable: false, error: null },
    typeof map === 'function' ? (map(token, msg) || {}) : ((map && map[token]) || {})
  )) } });
}

describe('t10-C 内容脚本：geosite:/list: 作用域 / 站点位置令牌', function () {
  it('allowlist geosite:openai：命中 chatgpt.com 注入，未命中 example.test 不注入；一次批量消息含 url/tokens', function () {
    const reply = (msg) => ({ result: { tokens: [{ token: 'geosite:openai', kind: 'geosite', matched: msg.url === 'https://chatgpt.com/', entries: 3, unavailable: false, error: null }] } });
    const hit = createHarness({ url: 'https://chatgpt.com/', stored: stored({ scopeMode: 'allowlist', scopeList: ['geosite:openai'] }), resolveReply: reply });
    hit.run();
    expect(hit.pageScripts()).to.have.length(1);
    expect(hit.config()).to.include({ lat: 10, lng: 20, enabled: true });
    expect(hit.tokenRequests).to.have.length(1);
    expect(hit.tokenRequests[0]).to.deep.equal({ method: 'geoSpoofResolveScope', tokens: ['geosite:openai'], url: 'https://chatgpt.com/' });
    expect(hit.receipts()).to.have.length(1);
    expect(hit.receipts()[0]).to.not.have.property('reason');

    const miss = createHarness({ url: 'https://example.test/', stored: stored({ scopeMode: 'allowlist', scopeList: ['geosite:openai'] }), resolveReply: reply });
    miss.run();
    expect(miss.pageScripts()).to.have.length(0);
    expect(miss.configEl()).to.equal(null);
    expect(miss.receipts()).to.have.length(0);
    /* 未命中时后台仍是按当前 URL 求值（同一 stub 按 token 回 matched，但真实后台会按 host 判） */
    expect(miss.tokenRequests[0].url).to.equal('https://example.test/');
  });

  it('allowlist list:<url>：外链列表令牌按后台决策命中注入', function () {
    const link = 'list:https://lists.example/block.txt';
    const h = createHarness({ url: 'https://listed.test/', stored: stored({ scopeMode: 'allowlist', scopeList: [link] }), resolveReply: tokensReply({ [link]: { matched: true, entries: 2 } }) });
    h.run();
    expect(h.tokenRequests[0].tokens).to.deep.equal([link]);
    expect(h.pageScripts()).to.have.length(1);

    const h2 = createHarness({ url: 'https://not-listed.test/', stored: stored({ scopeMode: 'allowlist', scopeList: [link] }), resolveReply: tokensReply({ [link]: { matched: false, entries: 2 } }) });
    h2.run();
    expect(h2.pageScripts()).to.have.length(0);
  });

  it('denylist 反向：geosite 命中→不注入；未命中→注入', function () {
    const reply = tokensReply({ 'geosite:openai': { matched: true, entries: 3 } });
    const blocked = createHarness({ url: 'https://chatgpt.com/', stored: stored({ scopeMode: 'denylist', scopeList: ['geosite:openai'] }), resolveReply: reply });
    blocked.run();
    expect(blocked.pageScripts()).to.have.length(0);

    const allowed = createHarness({ url: 'https://other.test/', stored: stored({ scopeMode: 'denylist', scopeList: ['geosite:openai'] }), resolveReply: tokensReply({ 'geosite:openai': { matched: false, entries: 3 } }) });
    allowed.run();
    expect(allowed.pageScripts()).to.have.length(1);
    expect(allowed.receipts()).to.have.length(1);
  });

  it('allowlist 混排：普通模式仍本地判定；geosite/list 令牌走后台；token 识别失败时走 content 兜底解析', function () {
    const link = 'list:https://lists.example/block.txt';
    const h = createHarness({
      url: 'https://plain.test/',
      stored: stored({ scopeMode: 'allowlist', scopeList: ['=plain.test', 'geosite:openai', link, '*.never.test'] }),
      resolveReply: tokensReply({ 'geosite:openai': { matched: false, entries: 3 }, [link]: { matched: false, entries: 2 } })
    });
    h.run();
    expect(h.tokenRequests[0].tokens).to.deep.equal(['geosite:openai', link]);
    expect(h.pageScripts()).to.have.length(1);

    /* 不提供 GeoSpoofTokens 全局（manifest 缺文件的最坏情形）：兜底仍识别令牌并请求后台 */
    const fb = createHarness({
      url: 'https://chatgpt.com/', noTokensGlobal: true,
      stored: stored({ scopeMode: 'allowlist', scopeList: ['geosite:openai'] }),
      resolveReply: tokensReply({ 'geosite:openai': { matched: true, entries: 3 } })
    });
    fb.run();
    expect(fb.tokenRequests[0].tokens).to.deep.equal(['geosite:openai']);
    expect(fb.pageScripts()).to.have.length(1);
  });

  it('普通模式 scope 不触发 geoSpoofResolveScope 消息（零额外开销），行为与旧版一致', function () {
    const h = createHarness({ url: 'https://a.example.com/', stored: stored({ scopeMode: 'allowlist', scopeList: ['*.example.com', '=exact.test'] }) });
    h.run();
    expect(h.tokenRequests).to.have.length(0);
    expect(h.pageScripts()).to.have.length(1);
    const h2 = createHarness({ url: 'https://no.test/', stored: stored({ scopeMode: 'allowlist', scopeList: ['*.example.com'] }) });
    h2.run();
    expect(h2.pageScripts()).to.have.length(0);
  });

  it('未知令牌：按不命中处理；其它规则让页面激活时回执 reason=unknownToken（组未知/语法非法/后台不可用）', function () {
    const openaiUnknown = { 'geosite:nosuch': { unavailable: true, error: 'GROUP_UNAVAILABLE' } };
    /* 1) 仅未知令牌 + 另一条普通模式命中 → 注入且回执 reason */
    const h1 = createHarness({
      url: 'https://chatgpt.com/',
      stored: stored({ scopeMode: 'allowlist', scopeList: ['geosite:nosuch', 'chatgpt.com'] }),
      resolveReply: tokensReply(openaiUnknown)
    });
    h1.run();
    expect(h1.pageScripts()).to.have.length(1);
    expect(h1.receipts()).to.have.length(1);
    expect(h1.receipts()[0].reason).to.equal('unknownToken');

    /* 2) denylist 未知令牌不命中 → 放行注入，回执 reason */
    const h2 = createHarness({
      url: 'https://other.test/',
      stored: stored({ scopeMode: 'denylist', scopeList: ['geosite:nosuch'] }),
      resolveReply: tokensReply(openaiUnknown)
    });
    h2.run();
    expect(h2.pageScripts()).to.have.length(1);
    expect(h2.receipts()[0].reason).to.equal('unknownToken');

    /* 3) 语法非法令牌（无法发后台）→ unknownToken；denylist 放行 */
    const h3 = createHarness({ url: 'https://other.test/', stored: stored({ scopeMode: 'denylist', scopeList: ['geosite:Bad_Name', 'list:http://insecure.example/a.txt'] }) });
    h3.run();
    expect(h3.tokenRequests).to.have.length(0);
    expect(h3.pageScripts()).to.have.length(1);
    expect(h3.receipts()[0].reason).to.equal('unknownToken');

    /* 4) 后台报错/无应答：geosite 令牌不命中、状态不可用 → allowlist 不注入 */
    const h4 = createHarness({
      url: 'https://chatgpt.com/',
      stored: stored({ scopeMode: 'allowlist', scopeList: ['geosite:openai'] }),
      resolveReply: { error: { reason: 'noSuchMethod', message: 'unknown method' } }
    });
    h4.run();
    expect(h4.pageScripts()).to.have.length(0);
    expect(h4.receipts()).to.have.length(0);

    /* 5) 后台回包缺失该 token（未返回）→ 视为不可用 */
    const h5 = createHarness({
      url: 'https://chatgpt.com/',
      stored: stored({ scopeMode: 'allowlist', scopeList: ['geosite:openai', 'chatgpt.com'] }),
      resolveReply: { result: { tokens: [] } }
    });
    h5.run();
    expect(h5.pageScripts()).to.have.length(1);
    expect(h5.receipts()[0].reason).to.equal('unknownToken');
  });

  it('站点位置优先级：普通模式 typed 胜过组/列表令牌；同为令牌时 entries 少者优先（组 vs 列表）', function () {
    const link = 'list:https://lists.example/small.txt';
    const siteLocations = [
      { id: 'wild', patterns: ['*.example.com'], lat: 11, lng: 12, accuracy: 20, tzOffset: 1, label: 'wild', timezone: 'Asia/Tokyo' },
      { id: 'grp', patterns: ['geosite:example'], lat: 22, lng: 23, accuracy: 25, tzOffset: 2, label: 'group', timezone: 'Europe/Paris' },
      { id: 'lst', patterns: [link], lat: 33, lng: 34, accuracy: 28, tzOffset: 3, label: 'list', timezone: 'America/New_York' }
    ];
    const reply = tokensReply({ 'geosite:example': { matched: true, entries: 5 }, [link]: { matched: true, entries: 2 } });
    /* wild（普通模式 typed=1）胜过组/列表（typed=0） */
    const h1 = createHarness({ url: 'https://sub.example.com/', stored: stored({ siteLocations }), resolveReply: reply });
    h1.run();
    expect(h1.config()).to.include({ lat: 11, lng: 12, label: 'wild', timezone: 'Asia/Tokyo', siteLocationId: 'wild' });
    expect(h1.tokenRequests[0].tokens).to.deep.equal(['geosite:example', link]);

    /* other.test：只有 group/list 命中 → list entries=2 < group entries=5 → list 胜 */
    const h2 = createHarness({ url: 'https://other.test/', stored: stored({ siteLocations }), resolveReply: reply });
    h2.run();
    expect(h2.config()).to.include({ lat: 33, lng: 34, label: 'list', timezone: 'America/New_York', siteLocationId: 'lst' });

    /* entries 反转：group 2 < list 5 → group 胜 */
    const reply2 = tokensReply({ 'geosite:example': { matched: true, entries: 2 }, [link]: { matched: true, entries: 5 } });
    const h3 = createHarness({ url: 'https://other.test/', stored: stored({ siteLocations }), resolveReply: reply2 });
    h3.run();
    expect(h3.config()).to.include({ lat: 22, lng: 23, label: 'group', timezone: 'Europe/Paris', siteLocationId: 'grp' });

    /* 站点令牌未知：不匹配该站点；回执 reason=unknownToken；仍用主位置 */
    const h4 = createHarness({
      url: 'https://other.test/',
      stored: stored({ lat: 44, lng: 45, siteLocations: [{ id: 'bad', patterns: ['geosite:nosuch'], lat: 99, lng: 99, accuracy: 10, tzOffset: 0 }] }),
      resolveReply: tokensReply({ 'geosite:nosuch': { unavailable: true, error: 'GROUP_UNAVAILABLE' } })
    });
    h4.run();
    expect(h4.config()).to.include({ lat: 44, lng: 45 });
    expect(h4.receipts()[0].reason).to.equal('unknownToken');
  });

  it('resolveConfig 纯函数：令牌决策直接传入；IANA 时区透传 + match 语言随站点时区；WebRTC-only 激活', function () {
    const geo = { enabled: true, lat: 1, lng: 2, accuracy: 30, tzOffset: 0, timezone: 'Asia/Tokyo', scopeMode: 'allowlist', scopeList: ['geosite:openai'], siteLocations: [] };
    const d = content.resolveConfigDetailed(geo, { localeMode: 'match' }, 'https://chatgpt.com/', null, { 'geosite:openai': { matched: true, entries: 3 } });
    expect(d.unknownTokens).to.deep.equal([]);
    expect(d.cfg).to.include({ timezone: 'Asia/Tokyo', locale: 'ja-JP', localeEnabled: true, localeMode: 'match' });
    /* 缺 decisions → 令牌不命中且记 unknownToken */
    const d2 = content.resolveConfigDetailed(geo, { localeMode: 'match' }, 'https://chatgpt.com/', null, null);
    expect(d2.cfg).to.equal(null);
    expect(d2.unknownTokens).to.deep.equal(['geosite:openai']);
    /* 语言 match 空结果且位置关、WebRTC 开 → 仍激活 */
    const webrtc = content.resolveConfig({ enabled: false, lat: 0, lng: 0, accuracy: 30, tzOffset: 0, timezone: 'UTC', scopeMode: 'all', scopeList: [], siteLocations: [] }, { localeMode: 'match', webrtcEnabled: true }, 'https://example.com/', null);
    expect(webrtc).to.be.an('object');
    expect(webrtc).to.include({ enabled: false, webrtcEnabled: true });
    expect(content.isActive({ webrtcEnabled: true })).to.equal(true);
    expect(content.isActive({ enabled: false, localeEnabled: false, webrtcEnabled: false })).to.equal(false);
    /* 全局 tzOffset 旧路径（无 IANA tz）不回归 */
    const legacy = content.resolveConfig({ enabled: true, lat: 1, lng: 2, accuracy: 30, tzOffset: 9, scopeMode: 'all', scopeList: [], siteLocations: [] }, { localeMode: 'match' }, 'https://example.com/', null);
    expect(legacy.locale).to.equal('ja-JP');
  });
});

describe('t10-C 内容脚本：geoSpoofUpdate 热更新（F1 接收端）', function () {
  function baseGeo(extra) {
    return Object.assign({ enabled: true, lat: 10, lng: 20, accuracy: 30, tzOffset: 0, scopeMode: 'all', scopeList: [], siteLocations: [] }, extra || {});
  }

  it('已注入文档：更新 #geo-config 文本并 dispatch geospoof:config（detail.cfg 新配置），不重复注入脚本、不重复回执', function () {
    const h = createHarness({ url: 'https://chatgpt.com/', stored: stored({ lat: 10 }) });
    h.run();
    expect(h.pageScripts()).to.have.length(1);
    expect(h.config().lat).to.equal(10);
    expect(h.receipts()).to.have.length(1);
    const scriptsBefore = h.pageScripts().length;
    const appendedBefore = h.appended.length;

    h.emitUpdate({ geoSpoof: baseGeo({ lat: 55, lng: 66, tzOffset: 9, accuracy: 12, label: 'Rome' }), signalSpoof: { localeMode: 'off', localeEnabled: false, locale: '' } });
    expect(h.config()).to.include({ lat: 55, lng: 66, tzOffset: 9, accuracy: 12 });
    expect(h.pageScripts()).to.have.length(scriptsBefore);
    expect(h.appended.length).to.equal(appendedBefore);
    expect(h.receipts()).to.have.length(1);
    expect(h.events).to.have.length(1);
    expect(h.events[0].type).to.equal('geospoof:config');
    expect(h.events[0].detail.cfg).to.include({ lat: 55, lng: 66 });
    /* 非本方法消息不触发任何动作 */
    h.emitOther({ method: 'somethingElse', items: {} });
    expect(h.events).to.have.length(1);

    /* 第二次更新仍复用同一 #geo-config 节点 */
    h.emitUpdate({ geoSpoof: baseGeo({ lat: 77 }), signalSpoof: { localeMode: 'off' } });
    expect(h.config().lat).to.equal(77);
    expect(h.events).to.have.length(2);
    expect(h.events[1].detail.cfg.lat).to.equal(77);
    expect(h.appended.filter((el) => el.id === CONFIG_ID)).to.have.length(1);
    expect(h.pageScripts()).to.have.length(1);
    expect(h.receipts()).to.have.length(1);
  });

  it('热更新作用域：allowlist 改为不含当前站点的令牌 → 写 {} 并 dispatch geospoof:config；再次命中重新写回配置', function () {
    let matched = true;
    const h = createHarness({
      url: 'https://chatgpt.com/',
      stored: stored({ scopeMode: 'allowlist', scopeList: ['geosite:openai'] }),
      resolveReply: (msg) => ({ result: { tokens: [{ token: 'geosite:openai', kind: 'geosite', matched, entries: 3, unavailable: false, error: null }] } })
    });
    h.run();
    expect(h.pageScripts()).to.have.length(1);
    expect(h.config().lat).to.equal(10);

    matched = false;
    h.emitUpdate({ geoSpoof: baseGeo({ lat: 10, scopeMode: 'allowlist', scopeList: ['geosite:openai'] }), signalSpoof: { localeMode: 'off' } });
    expect(h.configEl().textContent).to.equal('{}');
    expect(h.events).to.have.length(1);
    expect(h.events[0].type).to.equal('geospoof:config');
    expect(h.events[0].detail.cfg).to.deep.equal({});
    expect(h.pageScripts()).to.have.length(1);
    expect(h.receipts()).to.have.length(1);

    matched = true;
    h.emitUpdate({ geoSpoof: baseGeo({ lat: 88, scopeMode: 'allowlist', scopeList: ['geosite:openai'] }), signalSpoof: { localeMode: 'off' } });
    expect(h.config().lat).to.equal(88);
    expect(h.pageScripts()).to.have.length(1);
    expect(h.receipts()).to.have.length(1);
  });

  it('热更新把令牌换成新组：每次更新按最新作用域重新请求后台（含站点位置令牌）；未变更前的站点位置缓存不残留', function () {
    const h = createHarness({
      url: 'https://other.test/',
      stored: stored({ scopeMode: 'all', siteLocations: [] }),
      resolveReply: (msg) => ({ result: { tokens: msg.tokens.map((token) => ({ token, kind: 'geosite', matched: token === 'geosite:example', entries: 4, unavailable: false, error: null })) } })
    });
    h.run();
    expect(h.config().lat).to.equal(10);
    expect(h.tokenRequests).to.have.length(0);

    h.emitUpdate({ geoSpoof: baseGeo({ lat: 10, siteLocations: [{ id: 'g', patterns: ['geosite:example'], lat: 22, lng: 23, accuracy: 10, tzOffset: 0, label: 'grp' }] }), signalSpoof: { localeMode: 'off' } });
    expect(h.tokenRequests).to.have.length(1);
    expect(h.tokenRequests[0].tokens).to.deep.equal(['geosite:example']);
    expect(h.config()).to.include({ lat: 22, lng: 23, label: 'grp' });

    /* 移除站点位置 → 回到主位置；不再请求令牌 */
    h.emitUpdate({ geoSpoof: baseGeo({ lat: 10, siteLocations: [] }), signalSpoof: { localeMode: 'off' } });
    expect(h.tokenRequests).to.have.length(1);
    expect(h.config()).to.include({ lat: 10, lng: 20 });
    expect(h.config().label).to.equal('');
  });

  it('初始未激活（未注入）→ 广播激活：首次注入且只注入一次，回执一次', function () {
    const h = createHarness({ url: 'https://example.com/', stored: stored({ enabled: false }, { localeEnabled: false, localeMode: 'off' }) });
    h.run();
    expect(h.pageScripts()).to.have.length(0);
    expect(h.receipts()).to.have.length(0);
    expect(h.listeners).to.have.length(1);

    h.emitUpdate({ geoSpoof: baseGeo({ enabled: true, lat: 7, lng: 8 }), signalSpoof: { localeMode: 'off' } });
    expect(h.pageScripts()).to.have.length(1);
    expect(h.config()).to.include({ enabled: true, lat: 7, lng: 8 });
    expect(h.receipts()).to.have.length(1);
    expect(h.events).to.have.length(0);

    h.emitUpdate({ geoSpoof: baseGeo({ enabled: true, lat: 9, lng: 9 }), signalSpoof: { localeMode: 'off' } });
    expect(h.pageScripts()).to.have.length(1);
    expect(h.config().lat).to.equal(9);
    expect(h.events).to.have.length(1);
    expect(h.receipts()).to.have.length(1);
  });

  it('WebRTC-only 配置：isActive 认 webrtcEnabled，无位置/语言也注入；热更新关闭 WebRTC 后写 {}', function () {
    const h = createHarness({ url: 'https://example.com/', stored: stored({ enabled: false }, { localeMode: 'off', webrtcEnabled: true }) });
    h.run();
    expect(h.pageScripts()).to.have.length(1);
    expect(h.config()).to.include({ enabled: false, localeEnabled: false, webrtcEnabled: true });
    /* 语言/位置都关，badge 回执仍遵循旧规则（geoOn 才发） */
    expect(h.receipts()).to.have.length(0);

    h.emitUpdate({ geoSpoof: baseGeo({ enabled: false }), signalSpoof: { localeMode: 'off', webrtcEnabled: false } });
    expect(h.configEl().textContent).to.equal('{}');
    expect(h.events).to.have.length(1);
  });

  it('竞态：广播先于 storage.local.get 回包到达 → 以广播为准，不被旧存储覆盖', function () {
    const h = createHarness({ url: 'https://example.com/', deferStorage: true, stored: stored({ lat: 10 }), resolveReply: tokensReply({}) });
    h.run();
    expect(h.pageScripts()).to.have.length(0);
    h.emitUpdate({ geoSpoof: baseGeo({ enabled: true, lat: 77, lng: 78 }), signalSpoof: { localeMode: 'off' } });
    expect(h.pageScripts()).to.have.length(1);
    expect(h.config().lat).to.equal(77);
    h.flushStorage();
    expect(h.pageScripts()).to.have.length(1);
    expect(h.config().lat).to.equal(77);
    expect(h.receipts()).to.have.length(1);
  });

  it('回执/导出：单次注入仍满足旧结构（label/siteLocationId 存在时附加），无 setInterval 文本', function () {
    const h = createHarness({
      url: 'https://chatgpt.com/',
      stored: stored({ enabled: false }, { localeMode: 'custom', localeEnabled: true, locale: 'ja-JP' })
    });
    h.run();
    expect(h.pageScripts()).to.have.length(1);
    expect(h.receipts()).to.have.length(0); // cfg.enabled=false（仅语言）不发 badge 回执
    expect(h.config()).to.include({ enabled: false, locale: 'ja-JP', localeEnabled: true, localeMode: 'custom' });
    expect(CONTENT_SRC).to.not.match(/setInterval\s*\(/);
    expect(TOKENS_SRC).to.not.match(/setInterval\s*\(/);
    const sgSrc = fs.readFileSync(path.join(ROOT, 'src/omega-target-chromium-extension/src/module/site_groups.js'), 'utf8');
    expect(sgSrc).to.not.match(/setInterval\s*\(/);
  });
});

describe('t10-C Accept-Language match：内容脚本回执附决策，热更新只发 update 通知', function () {
  it('match + 命中：geoSpoofInjected 回执带 acceptLanguage:{mode:"match",locale,value}（custom/off 不带）', function () {
    const h = createHarness({
      url: 'https://example.com/',
      stored: stored({ enabled: true, timezone: 'Asia/Tokyo' }, { localeMode: 'match', localeEnabled: false, locale: '' })
    });
    h.run();
    expect(h.pageScripts()).to.have.length(1);
    expect(h.config()).to.include({ localeMode: 'match', locale: 'ja-JP', localeEnabled: true });
    expect(h.receipts()).to.have.length(1);
    expect(h.receipts()[0].acceptLanguage).to.deep.equal({ mode: 'match', locale: 'ja-JP', value: 'ja-JP,ja;q=0.9' });

    const custom = createHarness({ url: 'https://example.com/', stored: stored({ enabled: true }, { localeMode: 'custom', localeEnabled: true, locale: 'de-DE' }) });
    custom.run();
    expect(custom.receipts()).to.have.length(1);
    expect(custom.receipts()[0]).to.not.have.property('acceptLanguage');

    const off = createHarness({ url: 'https://example.com/', stored: stored({ enabled: true }, { localeMode: 'off' }) });
    off.run();
    expect(off.receipts()[0]).to.not.have.property('acceptLanguage');
  });

  it('match 站点时区：站点位置 timezone 决定 locale；热更新坐标/时区后仍为 match → 发 update:true 通知，不重复回执', function () {
    const sites = [
      { id: 'fr', patterns: ['fr.example'], lat: 48, lng: 2, accuracy: 20, tzOffset: 0, timezone: 'Europe/Paris', label: 'Paris' },
      { id: 'jp', patterns: ['jp.example'], lat: 35, lng: 139, accuracy: 20, tzOffset: 0, timezone: 'Asia/Tokyo', label: 'Tokyo' }
    ];
    const h = createHarness({
      url: 'https://fr.example/',
      stored: stored({ enabled: true, lat: 1, lng: 2, timezone: 'UTC', siteLocations: sites }, { localeMode: 'match', localeEnabled: false, locale: '' })
    });
    h.run();
    expect(h.config()).to.include({ timezone: 'Europe/Paris', locale: 'fr-FR', localeEnabled: true, localeMode: 'match', label: 'Paris' });
    expect(h.receipts()).to.have.length(1);
    expect(h.receipts()[0].acceptLanguage).to.deep.equal({ mode: 'match', locale: 'fr-FR', value: 'fr-FR,fr;q=0.9' });

    /* 热更新：站点列表把 fr.example 指到东京 → locale 变化，发 update 通知（后台更新该 tab 会话规则） */
    const tokyoOnly = [Object.assign({}, sites[0], { timezone: 'Asia/Tokyo', label: 'Tokyo', lat: 35, lng: 139 })];
    h.emitUpdate({
      geoSpoof: baseStoreGeo({ enabled: true, lat: 1, lng: 2, timezone: 'UTC', siteLocations: tokyoOnly }),
      signalSpoof: { localeMode: 'match', localeEnabled: false, locale: '' }
    });
    expect(h.config()).to.include({ locale: 'ja-JP', timezone: 'Asia/Tokyo', label: 'Tokyo' });
    expect(h.updates()).to.have.length(1);
    expect(h.updates()[0]).to.include({ method: 'geoSpoofInjected', noReply: true, update: true });
    expect(h.updates()[0].acceptLanguage).to.deep.equal({ mode: 'match', locale: 'ja-JP', value: 'ja-JP,ja;q=0.9' });
    expect(h.receipts()).to.have.length(1);

    /* 热更新关闭语言（match→off）→ 发 off 更新通知移除该 tab 会话规则 */
    h.emitUpdate({ geoSpoof: baseStoreGeo({ enabled: true, lat: 1, lng: 2, siteLocations: tokyoOnly }), signalSpoof: { localeMode: 'off' } });
    expect(h.updates()).to.have.length(2);
    expect(h.updates()[1].acceptLanguage).to.deep.equal({ mode: 'off', locale: '', value: '' });

    /* 再 hot 失活（enabled=false 且仍 match 但无法解析？这里用 scope 移出）→ 发 off 并写 {} */
    h.emitUpdate({ geoSpoof: baseStoreGeo({ enabled: true, lat: 1, lng: 2, siteLocations: tokyoOnly, scopeMode: 'allowlist', scopeList: ['never.example'] }), signalSpoof: { localeMode: 'match' } });
    // 无令牌 allowlist：普通模式 never.example 不命中 → 失活；上一个 cfg 是 off（非 match），不重复发 acceptLanguage off
    expect(h.configEl().textContent).to.equal('{}');
    expect(h.updates()).to.have.length(2);
  });

  it('match 推不出语言（偏移不在映射表）：位置关闭时不注入；位置开启时仍注入且回执 acceptLanguage=off', function () {
    const noMatch = createHarness({
      url: 'https://example.com/',
      stored: stored({ enabled: false, lat: 1, lng: 2, tzOffset: 0.25, scopeMode: 'all' }, { localeMode: 'match', localeEnabled: false, locale: '' })
    });
    noMatch.run();
    expect(noMatch.pageScripts()).to.have.length(0);
    expect(noMatch.receipts()).to.have.length(0);

    const posOn = createHarness({
      url: 'https://example.com/',
      stored: stored({ enabled: true, lat: 1, lng: 2, tzOffset: 0.25, scopeMode: 'all' }, { localeMode: 'match', localeEnabled: false, locale: '' })
    });
    posOn.run();
    expect(posOn.pageScripts()).to.have.length(1);
    expect(posOn.config()).to.include({ locale: '', localeEnabled: false, localeMode: 'match', enabled: true });
    expect(posOn.receipts()).to.have.length(1);
    expect(posOn.receipts()[0].acceptLanguage).to.deep.equal({ mode: 'off', locale: '', value: '' });

    expect(content.acceptLanguageFor({ localeMode: 'match', localeEnabled: false, locale: '' })).to.deep.equal({ enabled: false, mode: 'off', locale: '', value: '' });
  });
});

function baseStoreGeo(extra) {
  return Object.assign({ enabled: true, lat: 10, lng: 20, accuracy: 30, tzOffset: 0, scopeMode: 'all', scopeList: [], siteLocations: [] }, extra || {});
}
