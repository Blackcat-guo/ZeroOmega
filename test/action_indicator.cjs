'use strict';
/* P1-X01 跨域 badge / title / icon 单一状态机测试：
   - composeIndicator 表驱动（≥8 组）：badgeText 优先级、GeoSpoof 三色、总关回落、title 合成
   - applyIndicator：唯一写入器，null 通道不写、空标题不写、图标兜底
   - ActionIndicator 协调器：setTab/processTab/setInspect/setErrorCount/setProxyBadge/
     setGeoConfig/markInjected/hydrate/removeTab/getGeoStatus 全链路
   - 范围判定镜像：geoHostMatches / geoFiltersInScope / isRestrictedGeoUrl（仅决定 badge 颜色） */
const { expect } = require('chai');

const A = require('../src/omega-target-chromium-extension/src/coffee/action_indicator.coffee');
const { composeIndicator, applyIndicator, ActionIndicator } = A;

const GREEN = [52, 199, 89, 255];
const GREY = [91, 112, 131, 255];
const ORANGE = [255, 149, 0, 255];

function hexToRgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), 255];
}

function makeActionMock() {
  const calls = [];
  const api = {};
  for (const name of ['setIcon', 'setBadgeText', 'setBadgeBackgroundColor', 'setTitle']) {
    api[name] = function (params) {
      calls.push({ name, params: Object.assign({}, params) });
      if (params && typeof params === 'object') return Promise.resolve();
      return Promise.resolve();
    };
  }
  api.calls = calls;
  api.last = function (name) {
    for (let i = calls.length - 1; i >= 0; i--) if (calls[i].name === name) return calls[i].params;
    return undefined;
  };
  api.forTab = function (tabId) {
    return calls.filter((c) => c.params && c.params.tabId === tabId);
  };
  api.clear = function () { calls.length = 0; };
  return api;
}

/* ============================ composeIndicator 表驱动 ============================ */

describe('P1-X01 composeIndicator — 纯函数状态表', function () {
  const T = 'Omega: Proxy => 日本';

  // 每组都校验 {icon,text,color,title} 四通道
  const table = [
    {
      name: 'G1 代理不可控 = 与 GeoSpoof 生效（绿）：badgeText 仍为 =，颜色归 GeoSpoof',
      state: {
        proxy: { badge: { text: '=', color: '#da4f49' }, title: T, badgeText: '日本', color: '#123456' },
        geo: { enabled: true, status: 'confirmed', label: '东京', lat: 35.68, lng: 139.76, tzOffset: 9 },
      },
      expect: { text: '=', color: '#34c759', title: T + '\nGeoSpoof：生效（东京 · UTC+9）' },
    },
    {
      name: 'G2 请求错误计数 3 与 GeoSpoof 出范围（灰蓝）：text 为 3，颜色灰蓝',
      state: {
        proxy: { errorCount: 3, title: T, badgeText: '日本' },
        geo: { enabled: true, status: 'outOfScope' },
      },
      expect: { text: '3', color: '#5b7083', title: T + '\nGeoSpoof：不在作用范围' },
    },
    {
      name: 'G3 GeoSpoof 注入未确认（橙）：无 receipt 时橙，text 为空',
      state: {
        proxy: { title: T },
        geo: { enabled: true, status: 'unconfirmed', lat: 1, lng: 2, tzOffset: 8 },
      },
      expect: { text: '', color: '#ff9500', title: T + '\nGeoSpoof：注入未确认' },
    },
    {
      name: 'G4 总关：color null（回落 ZeroOmega/Chrome 默认），text 走结果名，title 不追加',
      state: {
        proxy: { title: T, badgeText: '日本', color: '#123456' },
        geo: { enabled: false, status: 'confirmed', label: '东京' },
      },
      expect: { text: '日本', color: '#123456', title: T },
    },
    {
      name: 'G5 优先级：全局 badge(=) > errorCount > inspect(#) > 结果名',
      state: {
        proxy: {
          badge: { text: '=', color: '#da4f49' },
          errorCount: 7,
          inspect: { text: '#', color: '#abcdef', title: 'Inspect' },
          badgeText: '日本',
          title: T,
        },
        geo: { enabled: false },
      },
      expect: { text: '=', color: '#da4f49', title: 'Inspect' },
    },
    {
      name: 'G6 优先级：errorCount > inspect > 结果名；errorCount 颜色 #f0ad4e（总关）',
      state: {
        proxy: {
          errorCount: 12,
          inspect: { text: '#', color: '#abcdef' },
          badgeText: '日本',
          color: '#123456',
          title: T,
        },
        geo: { enabled: false },
      },
      expect: { text: '12', color: '#f0ad4e', title: T },
    },
    {
      name: 'G7 优先级：inspect(#) > 结果名；检查标题优先于主标题（总关）',
      state: {
        proxy: {
          inspect: { text: '#', color: '#ff0000', title: 'Inspect: example.com' },
          badgeText: '日本',
          title: T,
        },
        geo: { enabled: false },
      },
      expect: { text: '#', color: '#ff0000', title: 'Inspect: example.com' },
    },
    {
      name: 'G8 结果名入 badgeText 截断 4 字符（-showResultProfileOnActionBadgeText 开）',
      state: {
        proxy: { title: T, badgeText: 'ProxyJapan', color: '#123456' },
        geo: { enabled: false },
      },
      expect: { text: 'Prox', color: '#123456', title: T },
    },
    {
      name: 'G9 全空：text 空、color null、title 空',
      state: { proxy: {}, geo: {} },
      expect: { text: '', color: null, title: '' },
    },
    {
      name: 'G10 生效但无 label：以 ≥6 位小数坐标替代；小数时区偏移 UTC-3:30',
      state: {
        proxy: { title: T },
        geo: { enabled: true, status: 'confirmed', label: '', lat: 1.25, lng: -2.5, tzOffset: -3.5 },
      },
      expect: { text: '', color: '#34c759', title: T + '\nGeoSpoof：生效（1.250000, -2.500000 · UTC-3:30）' },
    },
    {
      name: 'G11 生效 + 检查态：text 为 #，颜色仍归 GeoSpoof（绿），title = 检查标题 + 状态行',
      state: {
        proxy: { inspect: { text: '#', color: '#ff0000', title: 'Inspect: foo' }, title: T },
        geo: { enabled: true, status: 'confirmed', label: '大阪', tzOffset: 8 },
      },
      expect: { text: '#', color: '#34c759', title: 'Inspect: foo\nGeoSpoof：生效（大阪 · UTC+8）' },
    },
    {
      name: 'G12 全局 badge X（external API disabled）与 GeoSpoof 出范围：text X，颜色灰蓝',
      state: {
        proxy: { badge: { text: 'X', color: '#5ab432' }, title: T },
        geo: { enabled: true, status: 'outOfScope' },
      },
      expect: { text: 'X', color: '#5b7083', title: T + '\nGeoSpoof：不在作用范围' },
    },
  ];

  table.forEach((c) => {
    it(c.name, function () {
      const r = composeIndicator(c.state);
      expect(r).to.have.all.keys('icon', 'text', 'color', 'title');
      expect(r.text, 'text').to.equal(c.expect.text);
      expect(r.color, 'color').to.equal(c.expect.color);
      expect(r.title, 'title').to.equal(c.expect.title);
      expect(r.icon, 'icon').to.equal(null);
    });
  });

  it('三色与计划 §4 的 RGBA 完全对应（#34c759/#5b7083/#ff9500）', function () {
    expect(hexToRgb(A.GEO_COLORS.confirmed)).to.deep.equal(GREEN);
    expect(hexToRgb(A.GEO_COLORS.outOfScope)).to.deep.equal(GREY);
    expect(hexToRgb(A.GEO_COLORS.unconfirmed)).to.deep.equal(ORANGE);
  });

  it('formatUtcOffset：整数/小数/负偏移/0', function () {
    expect(A.formatUtcOffset(8)).to.equal('UTC+8');
    expect(A.formatUtcOffset(5.5)).to.equal('UTC+5:30');
    expect(A.formatUtcOffset(5.75)).to.equal('UTC+5:45');
    expect(A.formatUtcOffset(-9.5)).to.equal('UTC-9:30');
    expect(A.formatUtcOffset(0)).to.equal('UTC+0');
    expect(A.formatUtcOffset(14)).to.equal('UTC+14');
    expect(A.formatUtcOffset(-12)).to.equal('UTC-12');
  });

  it('未知/缺失 status 归一为 unconfirmed', function () {
    expect(A.normalizeGeoStatus(undefined)).to.equal('unconfirmed');
    expect(A.normalizeGeoStatus('bogus')).to.equal('unconfirmed');
    expect(A.normalizeGeoStatus('confirmed')).to.equal('confirmed');
    expect(A.normalizeGeoStatus('outOfScope')).to.equal('outOfScope');
  });

  it('geo.enabled 仅接受严格 true：1/"true"/缺省不接管颜色', function () {
    for (const enabled of [1, 'true', undefined, null, false]) {
      const r = composeIndicator({ proxy: { title: T, badgeText: 'ab', color: '#111111' }, geo: { enabled } });
      expect(r.color, String(enabled)).to.equal('#111111');
      expect(r.title).to.equal(T);
    }
  });
});

/* ============================ applyIndicator 唯一写入器 ============================ */

describe('P1-X01 applyIndicator — 唯一 action 写入器', function () {
  it('写入 text/color/title/icon 并带 tabId', function () {
    const api = makeActionMock();
    const icon = { 16: {}, 19: {} };
    const indicator = composeIndicator({
      proxy: { title: 'Omega: Proxy => 日本', icon },
      geo: { enabled: true, status: 'confirmed', label: '东京', tzOffset: 9 },
    });
    applyIndicator(api, indicator, 42);
    expect(api.last('setIcon')).to.deep.equal({ imageData: icon, tabId: 42 });
    expect(api.last('setBadgeText')).to.deep.equal({ text: '', tabId: 42 });
    expect(api.last('setBadgeBackgroundColor')).to.deep.equal({ color: '#34c759', tabId: 42 });
    expect(api.last('setTitle')).to.deep.equal({ title: 'Omega: Proxy => 日本\nGeoSpoof：生效（东京 · UTC+9）', tabId: 42 });
  });

  it('color=null 不写背景色；title 为空不写标题（保留 manifest 默认）', function () {
    const api = makeActionMock();
    applyIndicator(api, { icon: null, text: '', color: null, title: '' }, 7);
    const names = api.calls.map((c) => c.name);
    expect(names).to.deep.equal(['setBadgeText']);
  });

  it('全局（无 tabId）参数不带 tabId', function () {
    const api = makeActionMock();
    applyIndicator(api, { icon: null, text: '=', color: '#da4f49', title: 'Global' }, null);
    expect(api.last('setBadgeText')).to.deep.equal({ text: '=' });
    expect(api.last('setBadgeBackgroundColor')).to.deep.equal({ color: '#da4f49' });
    expect(api.last('setTitle')).to.deep.equal({ title: 'Global' });
  });

  it('setIcon 首次抛错时按 19/38 尺寸兜底重试', function () {
    let first = true;
    const calls = [];
    const api = {
      setIcon(params) {
        calls.push(params);
        if (first) { first = false; throw new Error('panic'); }
      },
      setBadgeText() {},
      setBadgeBackgroundColor() {},
      setTitle() {},
    };
    applyIndicator(api, { icon: { 16: 'a', 19: 'b', 38: 'c' }, text: '', color: null, title: '' }, 3);
    expect(calls.length).to.equal(2);
    expect(calls[1].imageData).to.deep.equal({ 19: 'b', 38: 'c' });
  });
});

/* ============================ 范围判定镜像（仅 badge 颜色分类） ============================ */

describe('P1-X01 范围判定镜像 — geoHostMatches / geoFiltersInScope / isRestrictedGeoUrl', function () {
  const table = [
    ['*', 'https://example.com/', true],
    ['*', 'http://example.com/a/b', true],
    ['*.example.com', 'https://a.example.com/', true],
    ['*.example.com', 'https://a.b.example.com/', true],
    ['*.example.com', 'https://example.com/', false],
    ['*.example.com', 'https://notexample.com/', false],
    ['=example.com', 'https://example.com/', true],
    ['=example.com', 'https://sub.example.com/', false],
    ['example.com', 'https://sub.example.com/', true],
    ['example.com', 'https://notexample.com/', false],
    ['example.com:8443', 'https://example.com:8443/', true],
    ['example.com:8443', 'https://example.com/', false],
    ['https://example.com', 'http://example.com/', false],
    ['http://example.com', 'http://example.com/', true],
    ['example.com/checkout/*', 'https://example.com/checkout/a/b', true],
    ['example.com/checkout/*', 'https://example.com/other', false],
    ['例え.jp', 'https://xn--r8jz45g.jp/', true],
    ['xn--r8jz45g.jp', 'https://例え.jp/', true],
    ['', 'https://example.com/', false],
    ['exa mple.com', 'https://example.com/', false],
    ['example.com?x', 'https://example.com/', false],
    ['example.com:0', 'https://example.com/', false],
    ['example.com:70000', 'https://example.com/', false],
    ['*', 'chrome://settings/', false],
    ['*', 'not a url', false],
    ['a.*.com', 'https://a.b.com/', false],
  ];
  table.forEach(([pattern, url, expected]) => {
    it(`geoHostMatches(${JSON.stringify(pattern)}, ${JSON.stringify(url)}) === ${expected}`, function () {
      expect(A.geoHostMatches(pattern, url)).to.equal(expected);
    });
  });

  it('geoFiltersInScope：all/缺省在范围；allowlist 命中才在；denylist 命中才出范围', function () {
    const url = 'https://a.example.com/x';
    expect(A.geoFiltersInScope({ scopeMode: 'all', scopeList: [] }, url)).to.equal(true);
    expect(A.geoFiltersInScope({}, url)).to.equal(true);
    expect(A.geoFiltersInScope({ scopeMode: 'allowlist', scopeList: ['*.example.com'] }, url)).to.equal(true);
    expect(A.geoFiltersInScope({ scopeMode: 'allowlist', scopeList: ['*.other.com'] }, url)).to.equal(false);
    expect(A.geoFiltersInScope({ scopeMode: 'allowlist', scopeList: ['*'] }, url)).to.equal(true);
    expect(A.geoFiltersInScope({ scopeMode: 'denylist', scopeList: ['*.example.com'] }, url)).to.equal(false);
    expect(A.geoFiltersInScope({ scopeMode: 'denylist', scopeList: ['*.other.com'] }, url)).to.equal(true);
    expect(A.geoFiltersInScope({ scopeMode: 'bogus', scopeList: ['*.other.com'] }, url)).to.equal(true);
  });

  it('isRestrictedGeoUrl：内部页 / 商店域 / 非法 URL 视为受限（badge 灰蓝）', function () {
    expect(A.isRestrictedGeoUrl('chrome://extensions')).to.equal(true);
    expect(A.isRestrictedGeoUrl('about:blank')).to.equal(true);
    expect(A.isRestrictedGeoUrl('chrome-extension://abc/popup.html')).to.equal(true);
    expect(A.isRestrictedGeoUrl('file:///tmp/a.html')).to.equal(true);
    expect(A.isRestrictedGeoUrl('data:text/html,x')).to.equal(true);
    expect(A.isRestrictedGeoUrl('https://chromewebstore.google.com/detail/x')).to.equal(true);
    expect(A.isRestrictedGeoUrl('https://chrome.google.com/webstore/category/extensions')).to.equal(true);
    expect(A.isRestrictedGeoUrl('https://sub.chromewebstore.google.com/x')).to.equal(true);
    expect(A.isRestrictedGeoUrl('https://example.com/')).to.equal(false);
    expect(A.isRestrictedGeoUrl('http://a.example.com/path')).to.equal(false);
    expect(A.isRestrictedGeoUrl('https://notchromewebstore.google.com/')).to.equal(false);
    expect(A.isRestrictedGeoUrl(null)).to.equal(true);
    expect(A.isRestrictedGeoUrl('')).to.equal(true);
  });
});

/* ============================ ActionIndicator 协调器 ============================ */

describe('P1-X01 ActionIndicator — 单一状态机协调器', function () {
  let api;
  let sessionData;
  let sessionSets;
  let sessionRemoves;
  let indicator;

  const GEO = {
    enabled: true,
    lat: 35.68,
    lng: 139.76,
    tzOffset: 9,
    scopeMode: 'allowlist',
    scopeList: ['*.example.com'],
    siteLocations: [],
  };

  beforeEach(function () {
    api = makeActionMock();
    sessionData = {};
    sessionSets = [];
    sessionRemoves = [];
    globalThis.chrome = {
      runtime: { lastError: null },
      storage: {
        session: {
          get(keys) {
            if (keys === null || keys === undefined) return Promise.resolve(Object.assign({}, sessionData));
            const out = {};
            for (const k of Array.isArray(keys) ? keys : [keys]) if (k in sessionData) out[k] = sessionData[k];
            return Promise.resolve(out);
          },
          set(payload) {
            sessionSets.push(Object.assign({}, payload));
            Object.assign(sessionData, payload);
            return Promise.resolve();
          },
          remove(keys) {
            sessionRemoves.push(keys);
            for (const k of Array.isArray(keys) ? keys : [keys]) delete sessionData[k];
            return Promise.resolve();
          },
        },
      },
    };
    indicator = new ActionIndicator(api, { ignoreError: undefined });
  });

  afterEach(function () {
    delete globalThis.chrome;
  });

  function paintState(tabId) {
    const all = api.forTab(tabId);
    const color = api.calls.filter((c) => c.name === 'setBadgeBackgroundColor' && c.params.tabId === tabId).pop();
    const text = api.calls.filter((c) => c.name === 'setBadgeText' && c.params.tabId === tabId).pop();
    const title = api.calls.filter((c) => c.name === 'setTitle' && c.params.tabId === tabId).pop();
    return {
      color: color ? hexToRgb(color.params.color) : null,
      colorHex: color ? color.params.color : null,
      text: text ? text.params.text : null,
      title: title ? title.params.title : null,
      calls: all,
    };
  }

  it('未确认 → 橙；收到注入回执 → 绿并写 session（按 tabId 去重）；label 进 title', function () {
    indicator.setGeoConfig(GEO);
    indicator.setTab(1, { url: 'https://a.example.com/page' });
    indicator.setTabAction(1, { title: 'Omega: A => 日本', badgeText: '日本', icon: null });
    let s = paintState(1);
    expect(s.color).to.deep.equal(ORANGE);
    expect(s.text).to.equal('日本');
    expect(s.title).to.equal('Omega: A => 日本\nGeoSpoof：注入未确认');

    api.clear();
    indicator.markInjected(1, { label: '东京', siteLocationId: 'loc-1' });
    s = paintState(1);
    expect(s.color).to.deep.equal(GREEN);
    expect(s.text).to.equal('日本');
    expect(s.title).to.equal('Omega: A => 日本\nGeoSpoof：生效（东京 · UTC+9）');
    expect(sessionSets.length).to.equal(1);
    expect(sessionData['geoBadge:1']).to.include({ label: '东京', siteLocationId: 'loc-1' });

    // 同一 tab 重复回执（多个 frame）不重复写 session
    api.clear();
    indicator.markInjected(1, { label: '东京', siteLocationId: 'loc-1' });
    expect(sessionSets.length).to.equal(1);
    expect(paintState(1).color).to.deep.equal(GREEN);

    const gs = indicator.getGeoStatus(1);
    expect(gs).to.include({ enabled: true, status: 'confirmed', label: '东京', siteLocationId: 'loc-1', color: '#34c759' });
    expect(gs.line).to.equal('GeoSpoof：生效（东京 · UTC+9）');
  });

  it('出范围（allowlist 未命中）→ 灰蓝；badgeText 仍归 ZeroOmega（错误计数 3）', function () {
    indicator.setGeoConfig(GEO);
    indicator.setTab(2, { url: 'https://other.com/' });
    indicator.setTabAction(2, { title: 'Omega: B', badgeText: '', icon: null });
    expect(paintState(2).color).to.deep.equal(GREY);
    expect(paintState(2).title).to.equal('Omega: B\nGeoSpoof：不在作用范围');

    api.clear();
    indicator.setErrorCount(2, 3);
    const s = paintState(2);
    expect(s.text).to.equal('3');
    expect(s.color).to.deep.equal(GREY);
    expect(s.title).to.equal('Omega: B\nGeoSpoof：不在作用范围');
    expect(indicator.getGeoStatus(2)).to.include({ status: 'outOfScope', color: '#5b7083' });
  });

  it('受限 URL（chrome:// 商店域）→ 灰蓝，不会 confirmed', function () {
    indicator.setGeoConfig(GEO);
    indicator.setTab(3, { url: 'https://chromewebstore.google.com/detail/x' });
    indicator.setTabAction(3, { title: 'Omega: C', badgeText: '', icon: null });
    expect(paintState(3).color).to.deep.equal(GREY);
    indicator.markInjected(3, { label: '东京' });
    expect(paintState(3).color).to.deep.equal(GREY);
    expect(indicator.getGeoStatus(3).status).to.equal('outOfScope');
  });

  it('denylist 命中 → 出范围灰蓝；总关 → color 不写（回落 nil）且 title 不追加', function () {
    indicator.setGeoConfig({ enabled: true, lat: 0, lng: 0, tzOffset: 0, scopeMode: 'denylist', scopeList: ['*.example.com'] });
    indicator.setTab(1, { url: 'https://a.example.com/' });
    indicator.setTabAction(1, { title: 'T', badgeText: 'ab', icon: null });
    expect(paintState(1).color).to.deep.equal(GREY);

    api.clear();
    indicator.setGeoConfig({ enabled: false });
    const s = paintState(1);
    expect(s.color).to.equal(null);
    expect(s.title).to.equal('T');
    expect(indicator.getGeoStatus(1)).to.deep.equal({ enabled: false, status: null, label: '', siteLocationId: '', color: null, line: null });
  });

  it('检查态：setInspect 写 # + 检查标题，颜色仍归 GeoSpoof；clearInspect 恢复结果名', function () {
    indicator.setGeoConfig(GEO);
    indicator.setTab(1, { url: 'https://a.example.com/', });
    indicator.setTabAction(1, { title: 'T', badgeText: '日本', icon: null });
    api.clear();
    indicator.setInspect(1, { text: '#', color: '#ff0000', title: 'Inspect: a.example.com\nOmega: ...' });
    let s = paintState(1);
    expect(s.text).to.equal('#');
    expect(s.color).to.deep.equal(GREEN === undefined ? null : ORANGE); // 未确认时橙
    expect(s.title).to.equal('Inspect: a.example.com\nOmega: ...\nGeoSpoof：注入未确认');

    indicator.markInjected(1, { label: '东京' });
    s = paintState(1);
    expect(s.color).to.deep.equal(GREEN);

    api.clear();
    indicator.clearInspect(1);
    s = paintState(1);
    expect(s.text).to.equal('日本');
    expect(s.title).to.equal('T\nGeoSpoof：生效（东京 · UTC+9）');
  });

  it('setProxyBadge：= 文本全局 + 逐 tab 重绘；清除后错误计数/结果名恢复', function () {
    indicator.setGeoConfig(GEO);
    indicator.setTab(1, { url: 'https://a.example.com/' });
    indicator.setTabAction(1, { title: 'T1', badgeText: '日本', icon: null });
    indicator.markInjected(1, { label: '东京' });
    indicator.setTab(2, { url: 'https://other.com/' });
    indicator.setTabAction(2, { title: 'T2', badgeText: '', icon: null });
    indicator.setErrorCount(2, 3);
    api.clear();

    indicator.setProxyBadge({ text: '=', color: '#da4f49' });
    const g = api.calls.filter((c) => c.name === 'setBadgeText' && c.params.tabId === undefined).pop();
    const gc = api.calls.filter((c) => c.name === 'setBadgeBackgroundColor' && c.params.tabId === undefined).pop();
    expect(g.params.text).to.equal('=');
    expect(gc.params.color).to.equal('#da4f49');
    expect(paintState(1).text).to.equal('=');
    expect(paintState(1).color).to.deep.equal(GREEN);
    expect(paintState(2).text).to.equal('=');
    expect(paintState(2).color).to.deep.equal(GREY);

    api.clear();
    indicator.setProxyBadge(null);
    expect(paintState(1).text).to.equal('日本');
    expect(paintState(1).color).to.deep.equal(GREEN);
    expect(paintState(2).text).to.equal('3');
    expect(paintState(2).color).to.deep.equal(GREY);
  });

  it('setGlobal：resetAll 的全局 title/icon 经协调器写入；图标通道只由 ZeroOmega 决定', function () {
    const icon = { 16: 'x', 19: 'y' };
    api.clear();
    indicator.setGlobal({ title: 'Omega: Direct', icon });
    expect(api.last('setTitle')).to.deep.equal({ title: 'Omega: Direct' });
    expect(api.last('setIcon').imageData).to.equal(icon);
    expect(api.last('setBadgeText')).to.deep.equal({ text: '' });
    expect(api.last('setBadgeBackgroundColor')).to.equal(undefined);
  });

  it('hydrate：SW 重启后从 storage.session 恢复回执；removeTab 清内存与 session', async function () {
    sessionData['geoBadge:9'] = { label: '京都', siteLocationId: 'loc-9', at: 1 };
    sessionData['otherKey'] = { label: 'nope' };
    await indicator.hydrate();
    indicator.setGeoConfig(GEO);
    indicator.setTab(9, { url: 'https://a.example.com/' });
    indicator.setTabAction(9, { title: 'T9', badgeText: '', icon: null });
    const s = paintState(9);
    expect(s.color).to.deep.equal(GREEN);
    expect(s.title).to.equal('T9\nGeoSpoof：生效（京都 · UTC+9）');

    indicator.removeTab(9);
    expect(sessionRemoves.length).to.equal(1);
    expect(sessionRemoves[0]).to.deep.equal(['geoBadge:9']);
    expect(sessionData['geoBadge:9']).to.equal(undefined);
    // 关闭的 tab 状态被移除：重新问到时是未知 tab（未确认），不报出范围
    expect(indicator.getGeoStatus(9)).to.include({ status: 'unconfirmed', label: '', siteLocationId: '' });
  });

  it('导航/刷新开始（reset:true）作废旧回执回到橙色并清 session；SPA 改 URL 不作废', function () {
    indicator.setGeoConfig(GEO);
    indicator.setTab(1, { url: 'https://a.example.com/one' });
    indicator.setTabAction(1, { title: 'T', badgeText: '', icon: null });
    indicator.markInjected(1, { label: '东京', siteLocationId: 'loc-1' });
    expect(paintState(1).color).to.deep.equal(GREEN);

    // SPA pushState：只换 URL，不重置注入态（文档未换，脚本仍生效）
    indicator.setTab(1, { url: 'https://a.example.com/two' });
    expect(paintState(1).color).to.deep.equal(GREEN);

    api.clear();
    indicator.setTab(1, { url: 'https://a.example.com/two', reset: true });
    expect(sessionRemoves.length).to.equal(1);
    expect(sessionData['geoBadge:1']).to.equal(undefined);
    expect(indicator.getGeoStatus(1)).to.include({ status: 'unconfirmed', label: '', siteLocationId: '' });

    api.clear();
    indicator.setTabAction(1, { title: 'T', badgeText: '' });
    expect(paintState(1).color).to.deep.equal(ORANGE);
    expect(paintState(1).title).to.equal('T\nGeoSpoof：注入未确认');

    indicator.markInjected(1, { label: '大阪' });
    expect(paintState(1).color).to.deep.equal(GREEN);
    expect(paintState(1).title).to.equal('T\nGeoSpoof：生效（大阪 · UTC+9）');
  });

  it('未知 tab 的 URL → 视为未确认（橙），不误报出范围', function () {
    indicator.setGeoConfig(GEO);
    indicator.setTabAction(5, { title: 'T5', badgeText: '', icon: null });
    expect(paintState(5).color).to.deep.equal(ORANGE);
    expect(indicator.getGeoStatus(5).status).to.equal('unconfirmed');
  });

  it('总关（enabled:false）：曾由 GeoSpoof 接管的 tab 回写 Chrome 默认透明底色 [0,0,0,0]，title 去掉状态行', function () {
    indicator.setGeoConfig(GEO);
    indicator.setTab(1, { url: 'https://a.example.com/x' });
    indicator.setTabAction(1, { title: 'T1', badgeText: '', icon: null });
    indicator.markInjected(1, { label: '东京' });
    api.clear();
    indicator.setGeoConfig({ enabled: false });
    const bg = api.calls.filter((c) => c.name === 'setBadgeBackgroundColor' && c.params.tabId === 1).pop();
    expect(bg).to.not.equal(undefined);
    expect(bg.params.color).to.deep.equal([0, 0, 0, 0]);
    const title = api.calls.filter((c) => c.name === 'setTitle' && c.params.tabId === 1).pop();
    expect(title.params.title).to.equal('T1');
    // 已释放后再次总关：不重复写底色（只有曾接管过的 tab 才回写一次）
    api.clear();
    indicator.setGeoConfig({ enabled: false });
    expect(api.calls.filter((c) => c.name === 'setBadgeBackgroundColor' && c.params.tabId === 1).length).to.equal(0);
  });
});
