'use strict';
/* GeoSpoof P1-GEO-10 / P1-GEO-11（content script 部分）测试：
   - hostMatches 重写：* / *.domain / =host / :port / scheme / /path / IDN / 上限校验
   - 模式编译：URLPattern 四组件 + compiledPatternCache + 无 URLPattern 时的手工兜底
   - compareSiteLocation 显式比较器与 pickSiteLocation 最具体匹配
   - 受限 URL（顶层 URL）不注入、作用域 Filters 用标签页顶层 URL
   - 解析顺序：总开关 → 受限 URL → Filters → 最具体 site location →（逐页变换交给 page.js）
   - 注入：每文档单次幂等、label 透传、geoSpoofInjected 回执只在脚本加载成功且 geoOn 时发一次
   - 顶层 URL：顶层 frame / 同源 iframe / 跨源 iframe 经后台 geoSpoofTopUrl / 后台缺失时回退当前 frame URL
   纯函数直接 require（Node 下不自动启动）；启动路径用 node:vm 建独立上下文执行整份脚本。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-content.js'), 'utf8');
const content = require('../ui/geospoof-content.js');

const CONFIG_ID = 'zeroomega-geo-config';
const INJECT_FLAG = 'data-zeroomega-geo-injected';

/* ============================ 纯函数测试 ============================ */

describe('GeoSpoof content script — hostMatches (P1-GEO-11)', function () {
  beforeEach(function () {
    content.clearCompiledPatternCache();
  });

  function check(table) {
    for (const [pattern, target, expected] of table) {
      const actual = content.hostMatches(pattern, target);
      expect(actual, JSON.stringify(pattern) + ' vs ' + JSON.stringify(target)).to.equal(expected);
    }
  }

  it('裸域名匹配 apex 与任意层级子域，不做后缀误配', function () {
    check([
      ['example.com', 'example.com', true],
      ['example.com', 'https://example.com/x', true],
      ['example.com', 'https://www.example.com/', true],
      ['example.com', 'https://a.b.example.com/', true],
      ['example.com', 'https://badexample.com/', false],
      ['example.com', 'https://example.com.evil.com/', false],
      ['example.com', 'https://example.com.evil/', false]
    ]);
  });

  it('*.domain 只匹配子域，不匹配 apex；*.ru 之类 TLD 边界正确', function () {
    check([
      ['*.example.com', 'https://a.example.com/', true],
      ['*.example.com', 'https://a.b.example.com/', true],
      ['*.example.com', 'https://example.com/', false],
      ['*.example.com', 'https://notexample.com/', false],
      ['*.ru', 'https://x.ru/', true],
      ['*.ru', 'https://a.x.ru/', true],
      ['*.ru', 'https://ru/', false],
      ['*.ru', 'https://xru/', false]
    ]);
  });

  it('=host 精确主机，不带子域', function () {
    check([
      ['=mail.example.com', 'https://mail.example.com/', true],
      ['=mail.example.com', 'https://x.mail.example.com/', false],
      ['=mail.example.com', 'https://other.example.com/', false]
    ]);
  });

  it('裸 * 仅作为作用域模式允许；*:// 与缺省协议只放行 http/https', function () {
    check([
      ['*', 'https://anything.tld/', true],
      ['*', 'anything.tld', true],
      ['*', '', false],
      ['*/checkout/*', 'https://shop.example/checkout/1', true],
      ['*/checkout/*', 'https://shop.example/checkout/a/b', true],
      ['*/checkout/*', 'https://shop.example/cart', false],
      ['*/checkout/*', 'shop.example', false],
      ['https://example.com', 'https://example.com/', true],
      ['https://example.com', 'http://example.com/', false],
      ['*://example.com', 'ftp://example.com/', true],
      ['example.com', 'ftp://example.com/', false],
      ['example.com', 'wss://example.com/', false]
    ]);
  });

  it(':port 支持任意端口、默认端口与 URL 归一（https 默认 443 / http 默认 80）', function () {
    check([
      ['example.com:8443', 'https://example.com:8443/a', true],
      ['example.com:8443', 'http://example.com:8443/', true],
      ['example.com:8443', 'https://example.com/', false],
      ['example.com:8080', 'https://example.com:8080/x', true],
      ['example.com:443', 'https://example.com/', true],
      ['example.com:443', 'https://example.com:443/', true],
      ['example.com:443', 'http://example.com/', false],
      ['example.com:80', 'http://example.com/', true],
      ['example.com:80', 'http://example.com:80/', true],
      ['example.com:80', 'https://example.com/', false],
      ['https://example.com:443', 'https://example.com/', true],
      ['example.com', 'https://example.com:8443/', true]
    ]);
  });

  it('路径模式：/app/* 匹配子路径，/checkout 精确且大小写敏感', function () {
    check([
      ['example.com/app/*', 'https://example.com/app/x/y', true],
      ['example.com/app/*', 'https://example.com/app/', true],
      ['example.com/app/*', 'https://example.com/app', false],
      ['example.com/app/*', 'https://example.com/APP/x', false],
      ['example.com/checkout', 'https://example.com/checkout', true],
      ['example.com/checkout', 'https://example.com/checkout/x', false],
      ['example.com/checkout', 'https://example.com/checkoutx', false],
      ['example.com', 'https://example.com/anything/here', true]
    ]);
  });

  it('IDN：Unicode 与 punycode 双向匹配；末尾点被归一；www. 不被剥离', function () {
    check([
      ['例え.jp', 'https://xn--r8jz45g.jp/', true],
      ['xn--r8jz45g.jp', 'https://例え.jp/', true],
      ['*.例え.jp', 'https://xn--r8jz45g.jp/', false],
      ['*.例え.jp', 'https://www.xn--r8jz45g.jp/', true],
      ['example.com.', 'https://example.com/', true],
      ['EXAMPLE.COM', 'https://example.com/', true],
      ['www.example.com', 'https://example.com/', false],
      ['www.example.com', 'https://www.example.com/', true]
    ]);
  });

  it('非法模式一律不匹配：空白/查询/片段/正则/IPv6/非法端口/非 http(s) 协议/超限/非法标签', function () {
    const invalid = [
      '', '   ', 'exa mple.com', 'example.com?x=1', 'example.com#x', 'example.com/x?y=1',
      'ap*.example.com', 'example.*', '*.example.*', 'regex(.*)', 'a+b.example.com',
      '[::1]', '::1', ':0', 'example.com:0', 'example.com:65536', 'example.com:abc',
      'example.com:80:80', 'ftp://example.com', 'file://example.com',
      'a'.repeat(64) + '.com', 'bad_host.com', '-bad.com', 'bad-.com', 'a..b.com',
      'x'.repeat(2049) + '.com'
    ];
    for (const bad of invalid) {
      expect(content.hostMatches(bad, 'https://example.com/'), JSON.stringify(bad)).to.equal(false);
    }
  });

  it('上限常量与主机名长度校验（≤253）', function () {
    expect(content.MAX_PATTERN_LENGTH).to.equal(2048);
    expect(content.MAX_HOST_LENGTH).to.equal(253);
    expect(content.MAX_LABEL_LENGTH).to.equal(63);
    // 4 个 63 字符标签 + 3 个点 = 255 > 253 → 拒绝
    const tooLong = [ 'a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(63) ].join('.');
    expect(tooLong.length).to.equal(255);
    expect(content.hostMatches(tooLong, 'https://x.example/')).to.equal(false);
    // 3 个 63 字符标签 + 2 个点 = 191 ≤ 253 → 合法
    const okLong = [ 'a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63) ].join('.');
    expect(content.hostMatches(okLong, 'https://' + okLong + '/')).to.equal(true);
  });

  it('parseTarget 支持字符串（完整 URL / 裸主机）与四组件对象；matchCompiled 手工路径可用', function () {
    const p = content.parseTarget('https://Example.COM:8443/app/x?q=1');
    expect(p.full).to.equal(true);
    expect(p.protocol).to.equal('https:');
    expect(p.hostname).to.equal('example.com');
    expect(p.port).to.equal('8443');
    expect(p.pathname).to.equal('/app/x');

    const bare = content.parseTarget('example.com:8443/app/x');
    expect(bare.full).to.equal(false);
    expect(bare.hostname).to.equal('example.com');
    expect(bare.port).to.equal('8443');
    expect(bare.pathname).to.equal('/app/x');

    const hostOnly = content.parseTarget('example.com');
    expect(hostOnly.full).to.equal(false);
    expect(hostOnly.hostname).to.equal('example.com');
    expect(hostOnly.port).to.equal('');

    const compiled = content.compilePattern('https://example.com:8443/app/*', { allowPath: true, allowBareStar: true });
    expect(compiled.ok).to.equal(true);
    // 对象目标（无完整 URL）走手工四组件匹配
    expect(content.matchCompiled(compiled, { protocol: 'https:', hostname: 'example.com', port: '8443', pathname: '/app/x' })).to.equal(true);
    expect(content.matchCompiled(compiled, { protocol: 'http:', hostname: 'example.com', port: '8443', pathname: '/app/x' })).to.equal(false);
    expect(content.matchCompiled(compiled, { protocol: 'https:', hostname: 'example.com', port: '8443', pathname: '/other' })).to.equal(false);
    expect(content.matchCompiled(compiled, { protocol: 'https:', hostname: 'example.com', pathname: '/app/x' })).to.equal(false);
  });
});

describe('GeoSpoof content script — compilePattern / compiledPatternCache (P1-GEO-11)', function () {
  beforeEach(function () {
    content.clearCompiledPatternCache();
  });

  it('编译为 URLPattern 四组件：协议、主机、端口、路径', function () {
    const c = content.compilePattern('https://example.com:8443/app/*', { allowPath: true, allowBareStar: true });
    expect(c.ok).to.equal(true);
    expect(c.pattern).to.equal('https://example.com:8443/app/*');
    expect(c.components).to.deep.equal({ protocol: 'https', hostname: '{*.}?example.com', port: '8443', pathname: '/app/*' });
    expect(c.hostKind).to.equal('domain');
    expect(c.labels).to.equal(2);
    expect(c.schemeExplicit).to.equal(1);
    expect(c.portExplicit).to.equal(1);
    expect(c.urlPatterns.length).to.equal(2);
    expect(c.urlPatterns[0].hostname).to.equal('example.com');
    expect(c.urlPatterns[1].hostname).to.equal('*.example.com');
  });

  it('缺省协议 → (http|https)；缺省端口/路径 → 任意；exact/wildcard/any 的主机 pattern 形状', function () {
    const d = content.compilePattern('example.com');
    expect(d.components.protocol).to.equal('(http|https)');
    expect(d.components.hostname).to.equal('{*.}?example.com');
    expect(d.components.port).to.equal('*');
    expect(d.components.pathname).to.equal('*');
    expect(d.hostKind).to.equal('domain');
    expect(d.hostKindRank).to.equal(0);

    const w = content.compilePattern('*.example.com');
    expect(w.components.hostname).to.equal('*.example.com');
    expect(w.hostKind).to.equal('wildcard');
    expect(w.hostKindRank).to.equal(1);
    expect(w.labels).to.equal(2);
    expect(w.urlPatterns.length).to.equal(1);

    const e = content.compilePattern('=mail.example.com');
    expect(e.components.hostname).to.equal('mail.example.com');
    expect(e.hostKind).to.equal('exact');
    expect(e.hostKindRank).to.equal(2);
    expect(e.labels).to.equal(3);
    expect(e.components.port).to.equal('*');
    expect(e.portExplicit).to.equal(0);

    const any = content.compilePattern('*', { allowPath: true, allowBareStar: true });
    expect(any.ok).to.equal(true);
    expect(any.hostKind).to.equal('any');
    expect(any.components.hostname).to.equal('*');
    expect(any.labels).to.equal(0);

    const s = content.compilePattern('*://example.com');
    expect(s.ok).to.equal(true);
    expect(s.schemeExplicit).to.equal(1);
    expect(s.components.protocol).to.equal('*');
  });

  it('每站点位置模式（GEO §3.5.6）：不支持路径与裸 *；作用域模式（GEO §3.2）两者都支持', function () {
    expect(content.compilePattern('example.com/x', { allowPath: false, allowBareStar: false }).ok).to.equal(false);
    expect(content.compilePattern('*', { allowPath: false, allowBareStar: false }).ok).to.equal(false);
    expect(content.compilePattern('*', { allowPath: true, allowBareStar: false }).ok).to.equal(false);
    expect(content.compilePattern('example.com', { allowPath: false, allowBareStar: false }).ok).to.equal(true);
    expect(content.compilePattern('*.example.com', { allowPath: false, allowBareStar: false }).ok).to.equal(true);
    expect(content.compilePattern('=example.com', { allowPath: false, allowBareStar: false }).ok).to.equal(true);
    expect(content.compilePattern('example.com:8443', { allowPath: false, allowBareStar: false }).ok).to.equal(true);
    expect(content.compilePattern('*', { allowPath: true, allowBareStar: true }).ok).to.equal(true);
    expect(content.compilePattern('example.com/x', { allowPath: true, allowBareStar: true }).ok).to.equal(true);
  });

  it('compiledPatternCache：重复编译返回同一对象；作用域/站点两种模式不串缓存；失败也缓存；clear 后重建', function () {
    expect(content.compiledPatternCache.size).to.equal(0);
    const a = content.compilePattern('example.com/x', { allowPath: true, allowBareStar: true });
    expect(a.ok).to.equal(true);
    const b = content.compilePattern('example.com/x', { allowPath: true, allowBareStar: true });
    expect(b).to.equal(a);
    expect(content.compiledPatternCache.size).to.equal(1);

    // 同一文本在每站点位置模式下非法：不能复用作用域模式的合法编译结果
    const c = content.compilePattern('example.com/x', { allowPath: false, allowBareStar: false });
    expect(c.ok).to.equal(false);
    expect(content.compiledPatternCache.size).to.equal(2);
    const c2 = content.compilePattern('example.com/x', { allowPath: false, allowBareStar: false });
    expect(c2).to.equal(c);

    // 裸 * 同理
    const starScope = content.compilePattern('*', { allowPath: true, allowBareStar: true });
    expect(starScope.ok).to.equal(true);
    const starSite = content.compilePattern('*', { allowPath: false, allowBareStar: false });
    expect(starSite.ok).to.equal(false);
    expect(starSite).to.not.equal(starScope);

    content.clearCompiledPatternCache();
    expect(content.compiledPatternCache.size).to.equal(0);
    const d = content.compilePattern('example.com/x', { allowPath: true, allowBareStar: true });
    expect(d.ok).to.equal(true);
    expect(d).to.not.equal(a);
  });

  it('无 URLPattern 时编译仍成功且由手工四组件匹配器兜底（含端口/路径/IDN）', function () {
    const saved = globalThis.URLPattern;
    try {
      globalThis.URLPattern = undefined;
      content.clearCompiledPatternCache();
      const c = content.compilePattern('https://example.com:8443/app/*', { allowPath: true, allowBareStar: true });
      expect(c.ok).to.equal(true);
      expect(c.urlPattern).to.equal(null);
      expect(c.urlPatterns).to.deep.equal([]);
      expect(c.components).to.deep.equal({ protocol: 'https', hostname: '{*.}?example.com', port: '8443', pathname: '/app/*' });
      expect(content.hostMatches('https://example.com:8443/app/*', 'https://example.com:8443/app/x')).to.equal(true);
      expect(content.hostMatches('https://example.com:8443/app/*', 'http://example.com:8443/app/x')).to.equal(false);
      expect(content.hostMatches('https://example.com:8443/app/*', 'https://example.com:8443/other')).to.equal(false);
      expect(content.hostMatches('https://example.com:8443/app/*', 'https://example.com/app/x')).to.equal(false);
      expect(content.hostMatches('*.example.com', 'https://a.example.com/')).to.equal(true);
      expect(content.hostMatches('*.example.com', 'https://example.com/')).to.equal(false);
      expect(content.hostMatches('example.com/chk', 'https://example.com/chk')).to.equal(true);
      expect(content.hostMatches('example.com/chk', 'https://example.com/chk/')).to.equal(false);
      expect(content.hostMatches('=example.com', 'https://example.com/')).to.equal(true);
      expect(content.hostMatches('=example.com', 'https://a.example.com/')).to.equal(false);
      expect(content.hostMatches('example.com:443', 'https://example.com/')).to.equal(true);
      expect(content.hostMatches('example.com', 'ftp://example.com/')).to.equal(false);
    } finally {
      globalThis.URLPattern = saved;
      content.clearCompiledPatternCache();
    }
  });
});

/* ============================ 比较器 / 站点位置 ============================ */

describe('GeoSpoof content script — compareSiteLocation / pickSiteLocation (P1-GEO-11)', function () {
  const cmp = content.compareSiteLocation;
  const cand = (over) => Object.assign({
    typed: 1, entries: 1, labels: 2, hostKind: 0, scheme: 0, port: 0, updatedAt: 0, id: 'loc'
  }, over);

  it('6 级比较器：typed > entries 少 > labels 多 > hostKind > scheme 显式 > port 显式', function () {
    // typed（每站点位置）优先于任意组条目
    expect(cmp(cand({ typed: 1, labels: 1, hostKind: 0 }), cand({ typed: 0, entries: 2, labels: 9, hostKind: 2, scheme: 1, port: 1 }))).to.be.below(0);
    expect(cmp(cand({ typed: 0, labels: 9, hostKind: 2 }), cand({ typed: 1, labels: 1, hostKind: 0 }))).to.be.above(0);
    // 组条目少者优先于 labels/hostKind 更高的组
    expect(cmp(cand({ typed: 0, entries: 2, labels: 100 }), cand({ typed: 0, entries: 5, labels: 1 }))).to.be.below(0);
    expect(cmp(cand({ typed: 0, entries: 5, labels: 1 }), cand({ typed: 0, entries: 2, labels: 100 }))).to.be.above(0);
    // labels 多者优先
    expect(cmp(cand({ labels: 3, hostKind: 0, scheme: 0, port: 0 }), cand({ labels: 2, hostKind: 2, scheme: 1, port: 1 }))).to.be.below(0);
    // hostKind：= exact > *. > 裸域 > *
    expect(cmp(cand({ hostKind: 2 }), cand({ hostKind: 1 }))).to.be.below(0);
    expect(cmp(cand({ hostKind: 1 }), cand({ hostKind: 0 }))).to.be.below(0);
    expect(cmp(cand({ hostKind: 0 }), cand({ hostKind: -1 }))).to.be.below(0);
    expect(cmp(cand({ hostKind: -1 }), cand({ hostKind: 0 }))).to.be.above(0);
    // scheme 显式优先
    expect(cmp(cand({ hostKind: 1, scheme: 1, port: 0 }), cand({ hostKind: 1, scheme: 0, port: 1 }))).to.be.below(0);
    // port 显式优先
    expect(cmp(cand({ hostKind: 1, scheme: 0, port: 1 }), cand({ hostKind: 1, scheme: 0, port: 0 }))).to.be.below(0);
    // 完全同级的候选返回 0
    expect(cmp(cand({}), cand({}))).to.equal(0);
  });

  it('完全并列时 updatedAt 新者优先，其次 id 字典序小者优先', function () {
    expect(cmp(cand({ id: 'z', updatedAt: 10 }), cand({ id: 'a', updatedAt: 5 }))).to.be.below(0);
    expect(cmp(cand({ id: 'a', updatedAt: 5 }), cand({ id: 'z', updatedAt: 10 }))).to.be.above(0);
    expect(cmp(cand({ id: 'a', updatedAt: 5 }), cand({ id: 'b', updatedAt: 5 }))).to.be.below(0);
    expect(cmp(cand({ id: 'b', updatedAt: 5 }), cand({ id: 'a', updatedAt: 5 }))).to.be.above(0);
    expect(cmp(cand({ id: 'a', updatedAt: 5 }), cand({ id: 'a', updatedAt: 5 }))).to.equal(0);
  });

  it('pickSiteLocation：最具体候选胜出（精确子域 > 精确 apex > *.子域 > 裸域 > 裸 *），与声明顺序无关', function () {
    const locs = [
      { id: 'any', patterns: ['*'], lat: 1, tzOffset: 1, label: 'any' },
      { id: 'domain', patterns: ['example.com'], lat: 2, tzOffset: 2, label: 'domain' },
      { id: 'wild', patterns: ['*.example.com'], lat: 3, tzOffset: 3, label: 'wild' },
      { id: 'exact-a', patterns: ['=a.example.com'], lat: 4, tzOffset: 4, label: 'exact-a' },
      { id: 'exact-apex', patterns: ['=example.com'], lat: 5, tzOffset: 5, label: 'exact-apex' }
    ];
    const pick = (l, url) => {
      const r = content.pickSiteLocation({ siteLocations: l }, url);
      return r ? r.id : null;
    };
    expect(pick(locs, 'https://a.example.com/x')).to.equal('exact-a');
    expect(pick(locs, 'https://example.com/')).to.equal('exact-apex');
    expect(pick(locs, 'https://b.example.com/')).to.equal('wild');
    // 倒序声明结果不变
    expect(pick(locs.slice().reverse(), 'https://a.example.com/x')).to.equal('exact-a');
    expect(pick(locs.slice().reverse(), 'https://b.example.com/')).to.equal('wild');

    // 同级 hostKind/labels 下，scheme 显式优先于缺省协议
    const schemeLocs = [
      { id: 'bare', patterns: ['example.com'], lat: 1 },
      { id: 'https', patterns: ['https://example.com'], lat: 2 }
    ];
    expect(pick(schemeLocs, 'https://example.com/')).to.equal('https');
    expect(pick(schemeLocs, 'http://example.com/')).to.equal('bare');
    expect(pick(schemeLocs.slice().reverse(), 'https://example.com/')).to.equal('https');

    // 同级 hostKind/labels/scheme 下，port 显式优先
    const portLocs = [
      { id: 'any-port', patterns: ['https://example.com'], lat: 1 },
      { id: 'port', patterns: ['https://example.com:8443'], lat: 2 }
    ];
    expect(pick(portLocs, 'https://example.com:8443/')).to.equal('port');
    expect(pick(portLocs, 'https://example.com/')).to.equal('any-port');
    expect(pick(portLocs.slice().reverse(), 'https://example.com:8443/')).to.equal('port');

    // hostKind 高于 scheme：精确子域胜过带显式协议的 *. 通配
    const kindLocs = [
      { id: 'https-wild', patterns: ['https://*.example.com'], lat: 1 },
      { id: 'exact', patterns: ['=a.example.com'], lat: 2 }
    ];
    expect(pick(kindLocs, 'https://a.example.com/')).to.equal('exact');
    expect(pick(kindLocs, 'https://b.example.com/')).to.equal('https-wild');

    // 站点位置不匹配路径与裸 * 不应命中（用只有非法模式的集合验证）
    expect(content.pickSiteLocation({ siteLocations: [ { id: 'bad-path', patterns: ['example.com/x'], lat: 1 } ] }, 'https://example.com/x')).to.equal(null);
    expect(content.pickSiteLocation({ siteLocations: [ { id: 'bad-star', patterns: ['*'], lat: 1 } ] }, 'https://example.com/')).to.equal(null);
  });

  it('pickSiteLocation：同模式平局按 updatedAt 新者、再按 id 小者；候选带 label/location/id/typed', function () {
    const geo = { siteLocations: [
      { id: 'b', patterns: ['example.com'], lat: 9, updatedAt: 100 },
      { id: 'a', patterns: ['example.com'], lat: 8, updatedAt: 100 }
    ] };
    const r = content.pickSiteLocation(geo, 'https://example.com/');
    expect(r.id).to.equal('a');
    expect(r.typed).to.equal(1);
    expect(r.entries).to.equal(1);
    expect(r.hostKind).to.equal(0);
    expect(r.labels).to.equal(2);
    expect(r.location.lat).to.equal(8);

    const geo2 = { siteLocations: [
      { id: 'a', patterns: ['example.com'], lat: 8, updatedAt: 100 },
      { id: 'z', patterns: ['example.com'], lat: 9, updatedAt: 200 }
    ] };
    expect(content.pickSiteLocation(geo2, 'https://example.com/').id).to.equal('z');

    // 缺省 id → loc-<index>；缺省 updatedAt → 0
    const geo3 = { siteLocations: [ { patterns: ['example.com'], lat: 1 } ] };
    const r3 = content.pickSiteLocation(geo3, 'https://example.com/');
    expect(r3.id).to.equal('loc-0');
    expect(r3.updatedAt).to.equal(0);

    // 无站点位置（或全部不命中）→ null
    expect(content.pickSiteLocation({ siteLocations: [] }, 'https://example.com/')).to.equal(null);
    expect(content.pickSiteLocation({}, 'https://example.com/')).to.equal(null);
    expect(content.pickSiteLocation({ siteLocations: [ { id: 'x', patterns: ['other.com'], lat: 1 } ] }, 'https://example.com/')).to.equal(null);
  });
});

describe('GeoSpoof content script — inScope / isRestrictedUrl (P1-GEO-10)', function () {
  it('inScope：all 恒真；allowlist 命中才真；denylist 命中则假；无模式/非法模式不命中', function () {
    expect(content.inScope({}, 'https://example.com/')).to.equal(true);
    expect(content.inScope({ scopeMode: 'all', scopeList: [] }, 'https://example.com/')).to.equal(true);
    expect(content.inScope({ scopeMode: 'allowlist', scopeList: ['example.com'] }, 'https://example.com/a')).to.equal(true);
    expect(content.inScope({ scopeMode: 'allowlist', scopeList: ['example.com'] }, 'https://other.com/')).to.equal(false);
    expect(content.inScope({ scopeMode: 'denylist', scopeList: ['example.com'] }, 'https://example.com/')).to.equal(false);
    expect(content.inScope({ scopeMode: 'denylist', scopeList: ['example.com'] }, 'https://other.com/')).to.equal(true);
    expect(content.inScope({ scopeMode: 'allowlist', scopeList: [] }, 'https://example.com/')).to.equal(false);
    expect(content.inScope({ scopeMode: 'allowlist', scopeList: ['bad host'] }, 'https://example.com/')).to.equal(false);
    expect(content.inScope({ scopeMode: 'denylist', scopeList: ['bad host'] }, 'https://example.com/')).to.equal(true);
    // 作用域模式支持 :port / scheme / path / 裸 * / IDN
    expect(content.inScope({ scopeMode: 'allowlist', scopeList: ['https://example.com:8443/app/*'] }, 'https://example.com:8443/app/x')).to.equal(true);
    expect(content.inScope({ scopeMode: 'allowlist', scopeList: ['https://example.com:8443/app/*'] }, 'https://example.com:8443/other')).to.equal(false);
    expect(content.inScope({ scopeMode: 'allowlist', scopeList: ['*'] }, 'https://anything.tld/')).to.equal(true);
    expect(content.inScope({ scopeMode: 'allowlist', scopeList: ['*.例え.jp'] }, 'https://www.xn--r8jz45g.jp/')).to.equal(true);
  });

  it('isRestrictedUrl：受限协议前缀、扩展商店域（含子域）与无法解析/非 http(s) 一律受限', function () {
    for (const u of ['about:blank', 'chrome://settings', 'chrome-extension://abc/options.html', 'chrome-search://x',
      'chrome-untrusted://x', 'chrome-devtools://x', 'devtools://x', 'edge://x', 'edge-extension://x', 'resource://x',
      'view-source:https://example.com/', 'data:text/html,hi', 'blob:https://example.com/uuid', 'filesystem:https://example.com/t',
      'javascript:void(0)', 'file:///C:/a.html', 'moz-extension://abc/page.html', 'safari-extension://x', 'opera://x',
      'brave://x', 'vivaldi://x', 'ftp://example.com/', 'not a url', '', null, undefined]) {
      expect(content.isRestrictedUrl(u), String(u)).to.equal(true);
    }
    for (const u of ['https://chromewebstore.google.com/detail/abc', 'https://chromewebstore.google.com/', 'https://chrome.google.com/webstore/detail/x',
      'https://microsoftedge.microsoft.com/addons/detail/x', 'https://addons.mozilla.org/en-US/firefox/', 'https://addons.opera.com/x',
      'https://accounts.firefox.com/x', 'https://support.mozilla.org/x']) {
      expect(content.isRestrictedUrl(u), u).to.equal(true);
    }
    for (const u of ['https://example.com/', 'http://example.com/', 'https://chromewebstore.google.com.evil.com/',
      'https://evilchromewebstore.google.com/', 'https://example.com/chrome.google.com', 'https://www.example.org/a?b=1#c']) {
      expect(content.isRestrictedUrl(u), u).to.equal(false);
    }
  });
});

describe('GeoSpoof content script — resolveConfig 解析顺序 / label 透传 (P1-GEO-10/11)', function () {
  const geoBase = () => ({
    enabled: true, lat: 10, lng: 20, accuracy: 30, tzOffset: 1,
    scopeMode: 'all', scopeList: [],
    siteLocations: [
      { id: 'loc-tokyo', patterns: ['example.com'], lat: 35.6762, lng: 139.6503, accuracy: 25, tzOffset: 9, label: '东京办公室' }
    ]
  });
  const sig = () => ({ localeEnabled: true, locale: 'ja-JP', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true });

  it('总开关 → 受限 URL → Filters → 最具体 site location；通过时返回完整规范配置', function () {
    const cfg = content.resolveConfig(geoBase(), sig(), 'https://www.example.com/app');
    expect(cfg).to.be.an('object');
    expect(cfg.enabled).to.equal(true);
    expect(cfg.lat).to.equal(35.6762);
    expect(cfg.lng).to.equal(139.6503);
    expect(cfg.accuracy).to.equal(25);
    expect(cfg.tzOffset).to.equal(9);
    expect(cfg.localeEnabled).to.equal(true);
    expect(cfg.locale).to.equal('ja-JP');
    expect(cfg.label).to.equal('东京办公室');
    expect(cfg.siteLocationId).to.equal('loc-tokyo');
    expect(cfg.preserveGeolocationPrompt).to.equal(false);

    // 无 site 命中：保留全局位置，label 为空
    const none = content.resolveConfig({ enabled: true, lat: 1, lng: 2, accuracy: 3, tzOffset: 4, siteLocations: [] }, {}, 'https://example.com/');
    expect(none.lat).to.equal(1);
    expect(none.tzOffset).to.equal(4);
    expect(none.label).to.equal('');
    expect(none.siteLocationId).to.equal('');
  });

  it('① 总开关关闭 → null（即使 URL 合法、有 site location）', function () {
    const geo = geoBase(); geo.enabled = false;
    expect(content.resolveConfig(geo, { localeEnabled: false }, 'https://example.com/')).to.equal(null);
    expect(content.resolveConfig({}, {}, 'https://example.com/')).to.equal(null);
    expect(content.resolveConfig(null, null, 'https://example.com/')).to.equal(null);
  });

  it('② 受限 URL 优先于 Filters 与站点位置：顶层受限 → null', function () {
    const geo = geoBase(); geo.scopeMode = 'allowlist'; geo.scopeList = ['*'];
    expect(content.resolveConfig(geo, sig(), 'https://chromewebstore.google.com/detail/x')).to.equal(null);
    expect(content.resolveConfig(geo, sig(), 'about:blank')).to.equal(null);
    expect(content.resolveConfig(geo, sig(), 'chrome-extension://abc/options.html')).to.equal(null);
    expect(content.resolveConfig(geo, sig(), 'file:///C:/a.html')).to.equal(null);
    expect(content.resolveConfig(geo, sig(), 'not a url')).to.equal(null);
  });

  it('③ Filters 不通过 → null；allowlist/denylist 用顶层 URL 判定', function () {
    const geo = geoBase(); geo.scopeMode = 'allowlist'; geo.scopeList = ['allowed.example'];
    expect(content.resolveConfig(geo, sig(), 'https://other.example/')).to.equal(null);
    expect(content.resolveConfig(geo, sig(), 'https://allowed.example/x')).to.be.an('object');

    const deny = geoBase(); deny.scopeMode = 'denylist'; deny.scopeList = ['blocked.example'];
    expect(content.resolveConfig(deny, sig(), 'https://blocked.example/')).to.equal(null);
    expect(content.resolveConfig(deny, sig(), 'https://other.example/')).to.be.an('object');
  });

  it('④ 最具体 site location 覆盖 lat/lng/accuracy/tzOffset 与 label；未提供的字段保留全局值', function () {
    const geo = geoBase();
    geo.siteLocations.push({ id: 'loc-partial', patterns: ['=partial.example'], lat: 7, lng: 8, label: '部分覆盖' });
    const cfg = content.resolveConfig(geo, sig(), 'https://partial.example/');
    expect(cfg.lat).to.equal(7);
    expect(cfg.lng).to.equal(8);
    expect(cfg.accuracy).to.equal(30);
    expect(cfg.tzOffset).to.equal(1);
    expect(cfg.label).to.equal('部分覆盖');
    expect(cfg.siteLocationId).to.equal('loc-partial');
  });

  it('仅语言伪装开启（geo.enabled=false, localeEnabled=true）仍注入但 enabled=false；preserveGeolocationPrompt 透传', function () {
    const geo = { enabled: false, lat: 1, lng: 2, accuracy: 3, tzOffset: 0 };
    const cfg = content.resolveConfig(geo, { localeEnabled: true, locale: 'ja-JP', preserveGeolocationPrompt: true }, 'https://example.com/');
    expect(cfg).to.be.an('object');
    expect(cfg.enabled).to.equal(false);
    expect(cfg.localeEnabled).to.equal(true);
    expect(cfg.locale).to.equal('ja-JP');
    expect(cfg.preserveGeolocationPrompt).to.equal(true);
    // geo 上的同名字段也可透传
    const cfg2 = content.resolveConfig({ enabled: true, preserveGeolocationPrompt: true }, {}, 'https://example.com/');
    expect(cfg2.preserveGeolocationPrompt).to.equal(true);
  });

  it('fromStored 接受 {geoSpoof, signalSpoof} 存储形状并走完整解析', function () {
    const stored = { geoSpoof: geoBase(), signalSpoof: sig() };
    const cfg = content.fromStored(stored, 'https://www.example.com/');
    expect(cfg.label).to.equal('东京办公室');
    expect(cfg.locale).to.equal('ja-JP');
    expect(content.fromStored({}, 'https://example.com/')).to.equal(null);
  });
});

/* ============================ 注入 / 启动（vm 独立上下文） ============================ */

function createHarness(opts) {
  opts = opts || {};
  const appended = [];
  const removed = [];
  const messages = [];
  const pendingLoads = [];
  const attrs = {};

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
    }
  };

  const loc = { href: opts.frameUrl || opts.url || 'https://example.com/' };
  const win = { location: loc };
  if (opts.topHref != null) {
    win.top = { location: { href: opts.topHref } };
  } else if (opts.crossOrigin) {
    win.top = {};
    Object.defineProperty(win.top, 'location', { get() { throw new Error('SecurityError'); } });
  } else {
    win.top = win;
  }

  const runtime = {
    lastError: null,
    getURL(p) { return 'chrome-extension://fake/' + p; },
    sendMessage(msg, cb) {
      messages.push(msg);
      if (msg && msg.method === 'geoSpoofTopUrl') {
        if (opts.bgNoReply) return undefined;
        if (typeof cb === 'function') {
          if (opts.bgTopReply !== undefined) cb(opts.bgTopReply);
          else if (opts.bgTopUrl !== undefined) cb({ result: { url: opts.bgTopUrl } });
          else cb({ error: { reason: 'noSuchMethod' } });
        }
        return undefined;
      }
      if (msg && msg.method === 'getSpoofConfig') {
        if (typeof cb === 'function') cb(opts.spoofConfigReply || { error: { reason: 'noSuchMethod' } });
        return undefined;
      }
      return undefined;
    }
  };
  const chrome = { runtime };
  if (!opts.noStorage) {
    chrome.storage = {
      local: {
        get(keys, cb) {
          if (opts.lastError) runtime.lastError = 'storage failed';
          cb(opts.stored || {});
        }
      }
    };
  }

  const sandbox = {
    URL,
    URLPattern: opts.noURLPattern ? undefined : globalThis.URLPattern,
    chrome,
    document,
    location: loc,
    window: win
  };
  const context = vm.createContext(sandbox);
  const script = new vm.Script(CONTENT_SRC, { filename: 'ui/geospoof-content.js' });

  const harness = {
    sandbox, appended, removed, messages, pendingLoads, attrs, docEl, document,
    runtime,
    run() { script.runInContext(context); },
    fireLoads() { while (pendingLoads.length) { const el = pendingLoads.shift(); if (typeof el.onload === 'function') el.onload(); } },
    configEl() { return appended.filter((el) => el.id === CONFIG_ID)[0] || null; },
    config() { const el = harness.configEl(); return el ? JSON.parse(el.textContent) : null; },
    pageScripts() { return appended.concat(removed).filter((el) => el.tagName === 'SCRIPT' && el.src && el.src.indexOf('geospoof-page.js') >= 0); },
    receipts() { return messages.filter((m) => m && m.method === 'geoSpoofInjected'); },
    topUrlRequests() { return messages.filter((m) => m && m.method === 'geoSpoofTopUrl'); }
  };
  return harness;
}

function activeStored(extra) {
  return {
    geoSpoof: Object.assign({
      enabled: true, lat: 10, lng: 20, accuracy: 30, tzOffset: 1,
      scopeMode: 'all', scopeList: [], siteLocations: []
    }, extra && extra.geoSpoof),
    signalSpoof: Object.assign({ localeEnabled: false, locale: '' }, extra && extra.signalSpoof)
  };
}

describe('GeoSpoof content script — 注入与启动 (P1-GEO-10)', function () {
  it('模块导出齐全，启动逻辑只在浏览器环境自动执行（require 不触发 boot）', function () {
    for (const k of ['normalize', 'isActive', 'compilePattern', 'clearCompiledPatternCache', 'compiledPatternCache',
      'parseTarget', 'matchCompiled', 'hostMatches', 'compareSiteLocation', 'pickSiteLocation', 'inScope',
      'isRestrictedUrl', 'resolveConfig', 'applySiteLocation', 'fromStored', 'extractTopUrl', 'resolveTopUrl',
      'inject', 'sendInjected', 'HOST_KIND_RANK', 'MAX_PATTERN_LENGTH', 'MAX_HOST_LENGTH', 'MAX_LABEL_LENGTH',
      'RESTRICTED_URL_PREFIXES', 'RESTRICTED_HOSTS']) {
      expect(content, k).to.have.property(k);
    }
    expect(content.HOST_KIND_RANK.exact).to.be.above(content.HOST_KIND_RANK.wildcard);
    expect(content.HOST_KIND_RANK.wildcard).to.be.above(content.HOST_KIND_RANK.domain);
    expect(content.HOST_KIND_RANK.domain).to.be.above(content.HOST_KIND_RANK.any);
    expect(content.compiledPatternCache).to.be.instanceOf(Map);
    expect(content.isActive({ enabled: true })).to.equal(true);
    expect(content.isActive({ localeEnabled: true })).to.equal(true);
    expect(content.isActive({ enabled: false, localeEnabled: false })).to.equal(false);
  });

  it('顶层 frame：写入 JSON 配置 + 注入 geospoof-page.js，label 透传，onload 后回执一次并移除脚本节点', function () {
    const h = createHarness({
      frameUrl: 'https://www.example.com/app',
      stored: activeStored({
        geoSpoof: {
          siteLocations: [{ id: 'loc-tokyo', patterns: ['example.com'], lat: 35.6762, lng: 139.6503, accuracy: 25, tzOffset: 9, label: '东京办公室' }]
        },
        signalSpoof: { localeEnabled: true, locale: 'ja-JP', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true }
      })
    });
    h.run();

    // 配置节点：id/type 正确，内容含站点覆盖值与 label/siteLocationId
    const cfgEl = h.configEl();
    expect(cfgEl).to.be.an('object');
    expect(cfgEl.type).to.equal('application/json');
    const cfg = h.config();
    expect(cfg.enabled).to.equal(true);
    expect(cfg.lat).to.equal(35.6762);
    expect(cfg.lng).to.equal(139.6503);
    expect(cfg.accuracy).to.equal(25);
    expect(cfg.tzOffset).to.equal(9);
    expect(cfg.localeEnabled).to.equal(true);
    expect(cfg.locale).to.equal('ja-JP');
    expect(cfg.label).to.equal('东京办公室');
    expect(cfg.siteLocationId).to.equal('loc-tokyo');
    expect(cfg.workerEnabled).to.equal(true);
    expect(cfg.webrtcEnabled).to.equal(false);
    expect(cfg.antiFingerprint).to.equal(true);
    // 不把顶层 URL 写进主世界可见的 DOM 配置（隐私）
    expect(cfg).to.not.have.property('topUrl');

    // 页面脚本：src 指向 web_accessible 资源，带注入标记，onload 后已从文档移除
    const pages = h.pageScripts();
    expect(pages.length).to.equal(1);
    expect(pages[0].src).to.equal('chrome-extension://fake/geospoof-page.js');
    expect(pages[0].getAttribute(INJECT_FLAG)).to.equal('1');
    expect(h.removed).to.include(pages[0]);
    expect(pages[0].parentNode).to.equal(null);
    expect(h.appended.map((e) => e.id)).to.deep.equal([CONFIG_ID]);
    expect(h.attrs[INJECT_FLAG]).to.equal('1');

    // 回执：只在脚本加载成功后发一次，带 label/siteLocationId/noReply
    expect(h.topUrlRequests().length).to.equal(0);
    expect(h.receipts().length).to.equal(1);
    expect(h.receipts()[0]).to.deep.equal({ method: 'geoSpoofInjected', noReply: true, label: '东京办公室', siteLocationId: 'loc-tokyo' });
    expect(h.messages.length).to.equal(1);
  });

  it('幂等：同一文档二次执行不重复注入、不重复发回执', function () {
    const h = createHarness({ frameUrl: 'https://example.com/', stored: activeStored() });
    h.run();
    expect(h.pageScripts().length).to.equal(1);
    expect(h.receipts().length).to.equal(1);
    h.run();
    expect(h.pageScripts().length).to.equal(1);
    expect(h.receipts().length).to.equal(1);
    expect(h.appended.map((e) => e.id)).to.deep.equal([CONFIG_ID]);
    expect(h.attrs[INJECT_FLAG]).to.equal('1');
  });

  it('脚本加载失败（CSP 等）不发送回执，脚本节点保留、注入标记已置位防止重复尝试', function () {
    const h = createHarness({ frameUrl: 'https://example.com/', loadMode: 'fail', stored: activeStored() });
    h.run();
    expect(h.pageScripts().length).to.equal(1);
    expect(h.appended.length).to.equal(2);
    expect(h.removed.length).to.equal(0);
    expect(h.attrs[INJECT_FLAG]).to.equal('1');
    expect(h.receipts().length).to.equal(0);
    expect(h.messages.length).to.equal(0);
  });

  it('manual 加载：onload 前无回执，触发后回执一次并移除节点', function () {
    const h = createHarness({ frameUrl: 'https://example.com/', loadMode: 'manual', stored: activeStored() });
    h.run();
    expect(h.appended.length).to.equal(2);
    expect(h.receipts().length).to.equal(0);
    h.fireLoads();
    expect(h.receipts().length).to.equal(1);
    expect(h.appended.length).to.equal(1);
    expect(h.pageScripts().length).to.equal(1);
  });

  it('总开关关闭：不注入、不发消息', function () {
    const h = createHarness({ frameUrl: 'https://example.com/', stored: activeStored({ geoSpoof: { enabled: false }, signalSpoof: { localeEnabled: false } }) });
    h.run();
    expect(h.appended.length).to.equal(0);
    expect(h.messages.length).to.equal(0);
  });

  it('仅语言伪装（geo.enabled=false, signals.localeEnabled=true）：注入但 enabled=false，且不发 geoSpoofInjected（badge 只看 geoOn）', function () {
    const h = createHarness({ frameUrl: 'https://example.com/', stored: activeStored({ geoSpoof: { enabled: false }, signalSpoof: { localeEnabled: true, locale: 'ja-JP' } }) });
    h.run();
    expect(h.pageScripts().length).to.equal(1);
    const cfg = h.config();
    expect(cfg.enabled).to.equal(false);
    expect(cfg.localeEnabled).to.equal(true);
    expect(cfg.locale).to.equal('ja-JP');
    expect(h.receipts().length).to.equal(0);
    expect(h.messages.length).to.equal(0);
  });

  it('allowlist 未命中顶层 URL：不注入', function () {
    const h = createHarness({
      frameUrl: 'https://other.example/',
      stored: activeStored({ geoSpoof: { scopeMode: 'allowlist', scopeList: ['allowed.example'] } })
    });
    h.run();
    expect(h.appended.length).to.equal(0);
    expect(h.messages.length).to.equal(0);
  });

  it('denylist 命中顶层 URL：不注入', function () {
    const h = createHarness({
      frameUrl: 'https://blocked.example/',
      stored: activeStored({ geoSpoof: { scopeMode: 'denylist', scopeList: ['blocked.example'] } })
    });
    h.run();
    expect(h.appended.length).to.equal(0);
    expect(h.messages.length).to.equal(0);
  });

  it('顶层 URL 受限（chrome webstore）：整页不注入，即使 Filters 为 allowlist * 且有站点位置', function () {
    const h = createHarness({
      frameUrl: 'https://chromewebstore.google.com/detail/abc',
      stored: activeStored({
        geoSpoof: {
          scopeMode: 'allowlist', scopeList: ['*'],
          siteLocations: [{ id: 'x', patterns: ['chromewebstore.google.com'], lat: 1, lng: 2, tzOffset: 3, label: 'x' }]
        }
      })
    });
    h.run();
    expect(h.appended.length).to.equal(0);
    expect(h.messages.length).to.equal(0);

    // 顶层 about:blank 同样不注入
    const h2 = createHarness({ frameUrl: 'about:blank', stored: activeStored() });
    h2.run();
    expect(h2.appended.length).to.equal(0);
  });

  it('同源 iframe：用 window.top.location 的顶层 URL 判 Filters/站点位置，而不是 iframe 自身 URL', function () {
    const h = createHarness({
      frameUrl: 'https://ad.example.net/frame.html',
      topHref: 'https://allowed.example/app',
      stored: activeStored({
        geoSpoof: {
          scopeMode: 'allowlist', scopeList: ['allowed.example'],
          siteLocations: [{ id: 'loc-top', patterns: ['allowed.example'], lat: 11, lng: 22, accuracy: 33, tzOffset: 8, label: '顶层站点' }]
        }
      })
    });
    h.run();
    expect(h.topUrlRequests().length).to.equal(0); // 同源直接读 top.location，不打扰后台
    expect(h.pageScripts().length).to.equal(1);
    const cfg = h.config();
    expect(cfg.lat).to.equal(11);
    expect(cfg.lng).to.equal(22);
    expect(cfg.accuracy).to.equal(33);
    expect(cfg.tzOffset).to.equal(8);
    expect(cfg.label).to.equal('顶层站点');
    expect(cfg.siteLocationId).to.equal('loc-top');
    expect(h.receipts().length).to.equal(1);
    expect(h.receipts()[0].label).to.equal('顶层站点');
  });

  it('同源 iframe：顶层 URL 受限 → iframe 自身 URL 再合法也不注入（受限判定只看顶层）', function () {
    const h = createHarness({
      frameUrl: 'https://allowed.example/frame',
      topHref: 'https://chromewebstore.google.com/detail/x',
      stored: activeStored({ geoSpoof: { scopeMode: 'allowlist', scopeList: ['allowed.example'] } })
    });
    h.run();
    expect(h.appended.length).to.equal(0);
    expect(h.messages.length).to.equal(0);
  });

  it('同源 iframe：顶层 allowlist 未命中 → 不注入（即使 iframe 自身在 allowlist）', function () {
    const h = createHarness({
      frameUrl: 'https://frame-only.example/f',
      topHref: 'https://denied.example/',
      stored: activeStored({ geoSpoof: { scopeMode: 'allowlist', scopeList: ['frame-only.example'] } })
    });
    h.run();
    expect(h.appended.length).to.equal(0);
    expect(h.messages.length).to.equal(0);
  });

  it('跨源 iframe：向后台发 geoSpoofTopUrl，按返回的 sender.tab.url（顶层）判定并注入', function () {
    const h = createHarness({
      frameUrl: 'https://widget.example.net/embed',
      crossOrigin: true,
      bgTopUrl: 'https://allowed.example/app',
      stored: activeStored({
        geoSpoof: {
          scopeMode: 'allowlist', scopeList: ['allowed.example'],
          siteLocations: [{ id: 'loc-x', patterns: ['allowed.example'], lat: 3, lng: 4, accuracy: 5, tzOffset: 6, label: '跨源顶层' }]
        }
      })
    });
    h.run();
    const reqs = h.topUrlRequests();
    expect(reqs.length).to.equal(1);
    expect(reqs[0].method).to.equal('geoSpoofTopUrl');
    expect(h.pageScripts().length).to.equal(1);
    const cfg = h.config();
    expect(cfg.lat).to.equal(3);
    expect(cfg.label).to.equal('跨源顶层');
    expect(cfg.siteLocationId).to.equal('loc-x');
    expect(h.receipts().length).to.equal(1);
    expect(h.receipts()[0].label).to.equal('跨源顶层');
  });

  it('跨源 iframe：后台返回的顶层 URL 被 deny / 受限 → 不注入', function () {
    const h = createHarness({
      frameUrl: 'https://widget.example.net/embed',
      crossOrigin: true,
      bgTopUrl: 'https://denied.example/',
      stored: activeStored({ geoSpoof: { scopeMode: 'allowlist', scopeList: ['widget.example.net'] } })
    });
    h.run();
    expect(h.topUrlRequests().length).to.equal(1);
    expect(h.appended.length).to.equal(0);
    expect(h.messages.length).to.equal(1); // 只有 geoSpoofTopUrl，无回执

    const h2 = createHarness({
      frameUrl: 'https://widget.example.net/embed',
      crossOrigin: true,
      bgTopUrl: 'chrome-extension://abc/options.html',
      stored: activeStored()
    });
    h2.run();
    expect(h2.topUrlRequests().length).to.equal(1);
    expect(h2.appended.length).to.equal(0);
  });

  it('跨源 iframe：后台没有 geoSpoofTopUrl 处理器（noSuchMethod）→ 回退当前 frame URL 判定', function () {
    const h = createHarness({
      frameUrl: 'https://frame-only.example/x',
      crossOrigin: true,
      bgTopReply: { error: { reason: 'noSuchMethod' } },
      stored: activeStored({ geoSpoof: { scopeMode: 'allowlist', scopeList: ['frame-only.example'] } })
    });
    h.run();
    expect(h.topUrlRequests().length).to.equal(1);
    expect(h.pageScripts().length).to.equal(1);
    expect(h.config().label).to.equal('');
    expect(h.receipts().length).to.equal(1);
  });

  it('跨源 iframe：后台无应答（未回调）→ 不注入也不抛错', function () {
    const h = createHarness({
      frameUrl: 'https://frame-only.example/x',
      crossOrigin: true,
      bgNoReply: true,
      stored: activeStored({ geoSpoof: { scopeMode: 'allowlist', scopeList: ['frame-only.example'] } })
    });
    expect(() => h.run()).to.not.throw();
    expect(h.topUrlRequests().length).to.equal(1);
    expect(h.appended.length).to.equal(0);
  });

  it('storage 不可用时回退 getSpoofConfig 消息（{result:{geo,signals}}）并正常注入', function () {
    const h = createHarness({
      frameUrl: 'https://example.com/',
      noStorage: true,
      spoofConfigReply: { result: { geo: activeStored().geoSpoof, signals: { localeEnabled: true, locale: 'ja-JP' } } }
    });
    h.run();
    expect(h.messages.filter((m) => m.method === 'getSpoofConfig').length).to.equal(1);
    expect(h.pageScripts().length).to.equal(1);
    expect(h.config().locale).to.equal('ja-JP');
    expect(h.receipts().length).to.equal(1);
  });

  it('storage 读取报 chrome.runtime.lastError 时静默放弃，不注入也不发消息', function () {
    const h = createHarness({ frameUrl: 'https://example.com/', lastError: true, stored: activeStored() });
    expect(() => h.run()).to.not.throw();
    expect(h.appended.length).to.equal(0);
    expect(h.messages.length).to.equal(0);
  });

  it('extractTopUrl 容错多种后台返回形状；resolveTopUrl 自检顶层/同源/跨源', function () {
    expect(content.extractTopUrl('https://a.example/')).to.equal('https://a.example/');
    expect(content.extractTopUrl({ result: 'https://b.example/' })).to.equal('https://b.example/');
    expect(content.extractTopUrl({ result: { url: 'https://c.example/' } })).to.equal('https://c.example/');
    expect(content.extractTopUrl({ result: { topUrl: 'https://d.example/' } })).to.equal('https://d.example/');
    expect(content.extractTopUrl({ url: 'https://e.example/' })).to.equal('https://e.example/');
    expect(content.extractTopUrl({ topUrl: 'https://f.example/' })).to.equal('https://f.example/');
    expect(content.extractTopUrl(null)).to.equal('');
    expect(content.extractTopUrl({ error: { reason: 'noSuchMethod' } })).to.equal('');

    // 顶层：直接用 location.href，不调用后台
    let got = null;
    const rt = { sendMessage() { throw new Error('should not be called'); } };
    const selfWin = {}; selfWin.top = selfWin;
    content.resolveTopUrl(rt, selfWin, { href: 'https://self.example/' }, (u, src) => { got = { u, src }; });
    expect(got).to.deep.equal({ u: 'https://self.example/', src: 'self' });

    // 跨源且后台缺失：回退当前 frame URL
    const rt2 = { sendMessage(msg, cb) { cb({ error: { reason: 'noSuchMethod' } }); } };
    const frameWin = {}; frameWin.top = {};
    Object.defineProperty(frameWin.top, 'location', { get() { throw new Error('SecurityError'); } });
    got = null;
    content.resolveTopUrl(rt2, frameWin, { href: 'https://frame.example/' }, (u, src) => { got = { u, src }; });
    expect(got).to.deep.equal({ u: 'https://frame.example/', src: 'frame-fallback' });
  });
});
