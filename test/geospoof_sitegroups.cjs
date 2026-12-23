'use strict';
// P2-GEO-02 site groups：token 解析 / 数据构建 / matchesDomainList 匹配器。
const { expect } = require('chai');
const SG = require('../ui/geospoof-sitegroups.js');

describe('GeoSpoof P2-GEO-02 site groups 解析与匹配', () => {
  describe('geosite token 解析', () => {
    it('解析基本 token 并给出规范化形式', () => {
      const r = SG.parseGeositeToken('geosite:google');
      expect(r.ok).to.equal(true);
      expect(r.name).to.equal('google');
      expect(r.attrs).to.deep.equal([]);
      expect(r.token).to.equal('geosite:google');
      expect(r.type).to.equal('geosite');
    });

    it('单属性标签 @cn', () => {
      const r = SG.parseGeositeToken('geosite:google@cn');
      expect(r.ok).to.equal(true);
      expect(r.name).to.equal('google');
      expect(r.attrs).to.deep.equal(['cn']);
      expect(r.token).to.equal('geosite:google@cn');
    });

    it('多属性标签去重并升序排序，规范化 token', () => {
      const r = SG.parseGeositeToken('geosite:google@us@cn@cn');
      expect(r.ok).to.equal(true);
      expect(r.attrs).to.deep.equal(['cn', 'us']);
      expect(r.token).to.equal('geosite:google@cn@us');
    });

    it('名称与标签允许 ! 与 -（category-ai-!cn / geolocation-!cn）', () => {
      expect(SG.parseGeositeToken('geosite:category-ai-!cn').ok).to.equal(true);
      const r = SG.parseGeositeToken('geosite:geolocation-!cn');
      expect(r.ok).to.equal(true);
      expect(r.name).to.equal('geolocation-!cn');
      const t = SG.parseGeositeToken('geosite:google@!ads@cn-1');
      expect(t.ok).to.equal(true);
      expect(t.attrs).to.deep.equal(['!ads', 'cn-1']);
    });

    it('外层空白被忽略；非 geosite: 前缀被拒', () => {
      expect(SG.parseGeositeToken('  geosite:google  ').name).to.equal('google');
      const r = SG.parseGeositeToken('google');
      expect(r.ok).to.equal(false);
      expect(r.error).to.equal('NOT_GEOSITE');
      expect(SG.parseGeositeToken('GeoSite:google').ok).to.equal(false);
    });

    it('名称长度 64 接受，65 拒绝', () => {
      const ok = SG.parseGeositeToken('geosite:' + 'a'.repeat(64));
      expect(ok.ok).to.equal(true);
      expect(ok.name).to.have.length(64);
      const bad = SG.parseGeositeToken('geosite:' + 'a'.repeat(65));
      expect(bad.ok).to.equal(false);
      expect(bad.error).to.equal('NAME_TOO_LONG');
    });

    it('属性长度 32 接受，33 拒绝', () => {
      expect(SG.parseGeositeToken('geosite:g@' + 'a'.repeat(32)).ok).to.equal(true);
      const bad = SG.parseGeositeToken('geosite:g@' + 'a'.repeat(33));
      expect(bad.ok).to.equal(false);
      expect(bad.error).to.equal('ATTR_TOO_LONG');
    });

    it('32 个不同属性接受，33 个拒绝；重复属性先去重再计数', () => {
      const attrs32 = [];
      for (let i = 0; i < 32; i++) attrs32.push('a' + i);
      const r32 = SG.parseGeositeToken('geosite:g@' + attrs32.join('@'));
      expect(r32.ok).to.equal(true);
      expect(r32.attrs).to.have.length(32);
      const r33 = SG.parseGeositeToken('geosite:g@' + attrs32.concat(['z']).join('@'));
      expect(r33.ok).to.equal(false);
      expect(r33.error).to.equal('TOO_MANY_ATTRS');
      const dup = SG.parseGeositeToken('geosite:g@' + new Array(60).fill('cn').join('@'));
      expect(dup.ok).to.equal(true);
      expect(dup.attrs).to.deep.equal(['cn']);
    });

    it('空名称 / 空标签 / 连续 @ 被拒（EMPTY_GROUP）', () => {
      for (const bad of ['geosite:', 'geosite:google@', 'geosite:google@@cn', 'geosite:@cn', '']) {
        const r = SG.parseGeositeToken(bad);
        expect(r.ok, JSON.stringify(bad)).to.equal(false);
        expect(r.error).to.equal('EMPTY_GROUP');
      }
    });

    it('大写与非法字符被拒', () => {
      expect(SG.parseGeositeToken('geosite:Google').error).to.equal('INVALID_NAME');
      expect(SG.parseGeositeToken('geosite:goo_gle').error).to.equal('INVALID_NAME');
      expect(SG.parseGeositeToken('geosite:google@CN').error).to.equal('INVALID_ATTR');
      expect(SG.parseGeositeToken('geosite:google@cn_us').error).to.equal('INVALID_ATTR');
      expect(SG.parseGeositeToken('geosite:google@').error).to.equal('EMPTY_GROUP');
    });

    it('非字符串输入与 isGeositeToken / parseGeositeTokens', () => {
      expect(SG.parseGeositeToken(null).ok).to.equal(false);
      expect(SG.parseGeositeToken(42).ok).to.equal(false);
      expect(SG.isGeositeToken('geosite:google@cn')).to.equal(true);
      expect(SG.isGeositeToken('geosite:google@')).to.equal(false);
      expect(SG.isGeositeToken('example.com')).to.equal(false);
      const parsed = SG.parseGeositeTokens('geosite:google@cn, geosite:netflix geosite:bad@');
      expect(parsed.map((x) => x.ok)).to.deep.equal([true, true, false]);
    });
  });

  describe('数据构建', () => {
    const raw = [
      '# comment line',
      '',
      'domain:example.com',
      'domain:example.com',
      'full:www.example.com',
      'regexp:^ads?\\.example\\.net$',
      'keyword:doubleclick',
      'include:some-other-group',
      'domain:Bad Host',
      'unknown:foo'
    ].join('\n');

    it('domain: → 域+子域，full: → =host；regexp/keyword 丢弃计 skipped；去重排序', () => {
      const d = SG.buildGroupData(raw);
      expect(d.domains).to.deep.equal(['=www.example.com', 'example.com']);
      expect(d.skippedByType.regexp).to.equal(1);
      expect(d.skippedByType.keyword).to.equal(1);
      expect(d.skippedByType.include).to.equal(1);
      expect(d.skippedByType.invalid).to.equal(1);
      expect(d.skippedByType.unsupported).to.equal(1);
      expect(d.skipped).to.equal(5);
    });

    it('仅 regexp/keyword 时 skipped 精确等于丢弃条数', () => {
      const d = SG.buildGroupData('regexp:^a\nregexp:b$\nkeyword:k\nfull:ok.example\ndomain:ok2.example');
      expect(d.skipped).to.equal(3);
      expect(d.skippedByType).to.deep.equal({ regexp: 2, keyword: 1, include: 0, invalid: 0, unsupported: 0 });
      expect(d.domains).to.deep.equal(['=ok.example', 'ok2.example']);
    });

    it('行尾 @attr 标签进入 attrs 映射，多标签 AND 可解析', () => {
      const d = SG.buildGroupData([
        'domain:google.com',
        'domain:google.cn @cn',
        'domain:google.com.hk @cn @ads',
        'full:www.google.co.jp @ads @cn',
        'domain:google.co.jp @ads'
      ].join('\r\n'));
      expect(d.domains).to.include('google.com');
      expect(d.domains).to.include('google.cn');
      expect(d.attrNames).to.deep.equal(['ads', 'cn']);
      expect(d.attrs.cn).to.deep.equal(['=www.google.co.jp', 'google.cn', 'google.com.hk'].sort());
      expect(d.attrs.ads).to.deep.equal(['=www.google.co.jp', 'google.co.jp', 'google.com.hk'].sort());
      expect(SG.resolveDomainList(d, ['cn'])).to.deep.equal(d.attrs.cn);
      expect(SG.resolveDomainList(d, ['ads', 'cn'])).to.deep.equal(['=www.google.co.jp', 'google.com.hk']);
      expect(SG.resolveDomainList(d, ['cn', 'ads'])).to.deep.equal(['=www.google.co.jp', 'google.com.hk']);
      expect(SG.resolveDomainList(d, ['nope'])).to.deep.equal([]);
      expect(SG.resolveDomainList(d)).to.deep.equal(d.domains);
    });

    it('标签可连写 @cn@ads 或大小写混写（构建时归一）', () => {
      const d = SG.buildGroupData('domain:a.example @CN@ads\ndomain:b.example @cn\ndomain:c.example@US');
      expect(d.attrNames).to.deep.equal(['ads', 'cn', 'us']);
      expect(SG.resolveDomainList(d, ['cn'])).to.deep.equal(['a.example', 'b.example']);
      expect(SG.resolveDomainList(d, ['us'])).to.deep.equal(['c.example']);
    });

    it('接受预构建列表形式（=host / 裸域 / *.host / *）与结构化对象', () => {
      const fromStrings = SG.buildGroupData(['=a.example', 'b.example', '*.c.example', 'bad host']);
      expect(fromStrings.domains).to.deep.equal(['=a.example', 'b.example', 'c.example']);
      expect(fromStrings.skippedByType.invalid).to.equal(1);
      const objs = SG.buildGroupData([
        { pattern: '=d.example', attrs: ['x'] },
        { domain: 'e.example', attrs: 'x y' },
        { rule: 'full', value: 'f.example' },
        { type: 'regexp', value: '^g' }
      ]);
      expect(objs.domains).to.deep.equal(['=d.example', '=f.example', 'e.example']);
      expect(objs.attrs.x).to.deep.equal(['=d.example', 'e.example']);
      expect(objs.attrs.y).to.deep.equal(['e.example']);
      expect(objs.skippedByType.regexp).to.equal(1);
    });

    it('已构建组再次传入保持 domains 与 attrs', () => {
      const first = SG.buildGroupData('domain:a.example @cn\ndomain:b.example');
      const second = SG.buildGroupData(first);
      expect(second.domains).to.deep.equal(first.domains);
      expect(second.attrs.cn).to.deep.equal(['a.example']);
    });

    it('buildGroupsData 汇总各组与 skipped', () => {
      const all = SG.buildGroupsData({
        g1: 'domain:a.example\nregexp:foo',
        g2: 'full:b.example\nkeyword:bar'
      });
      expect(Object.keys(all.groups)).to.deep.equal(['g1', 'g2']);
      expect(all.groups.g1.domains).to.deep.equal(['a.example']);
      expect(all.groups.g2.domains).to.deep.equal(['=b.example']);
      expect(all.skipped).to.equal(2);
      expect(all.skippedByType.regexp).to.equal(1);
      expect(all.skippedByType.keyword).to.equal(1);
    });
  });

  describe('matchesDomainList 匹配器', () => {
    const built = SG.buildGroupData([
      'domain:example.com',
      'full:www.exact.example',
      'domain:google.cn @cn',
      'domain:google.com.hk @cn @ads',
      'domain:google.co.jp @ads'
    ].join('\n'));

    it('domain 条目匹配域本身、各级子域，不匹配同名后缀的他人域', () => {
      expect(SG.matchesDomainList('example.com', built)).to.equal(true);
      expect(SG.matchesDomainList('www.example.com', built)).to.equal(true);
      expect(SG.matchesDomainList('a.b.example.com', built)).to.equal(true);
      expect(SG.matchesDomainList('notexample.com', built)).to.equal(false);
      expect(SG.matchesDomainList('example.com.evil.test', built)).to.equal(false);
    });

    it('full: 条目（=host）仅匹配该主机，不含子域', () => {
      const list = ['=www.exact.example'];
      expect(SG.matchesDomainList('www.exact.example', list)).to.equal(true);
      expect(SG.matchesDomainList('sub.www.exact.example', list)).to.equal(false);
      expect(SG.matchesDomainList('exact.example', list)).to.equal(false);
      expect(SG.matchesDomainList('WWW.Exact.Example', list)).to.equal(true);
      expect(SG.matchesDomainList('www.exact.example.', list)).to.equal(true);
    });

    it('大小写与尾点归一；IDN Unicode 与 punycode 等价', () => {
      expect(SG.matchesDomainList('WWW.EXAMPLE.COM', built)).to.equal(true);
      expect(SG.matchesDomainList('example.com.', built)).to.equal(true);
      const idn = SG.buildGroupData('domain:例え.jp');
      expect(SG.matchesDomainList('例え.jp', idn)).to.equal(true);
      expect(SG.matchesDomainList('www.example.com', idn)).to.equal(false);
      expect(SG.matchesDomainList('xn--r8jz45g.jp', idn)).to.equal(true);
      expect(SG.matchesDomainList('sub.xn--r8jz45g.jp', idn)).to.equal(true);
    });

    it('非法 hostname 一律不命中', () => {
      for (const bad of ['', '   ', 'bad host', 'http://example.com/', 'a..b', 'example.com:8080', null, 42]) {
        expect(SG.matchesDomainList(bad, built), String(bad)).to.equal(false);
      }
    });

    it('属性 AND：geosite:name@attr 只命中带全部标签的条目', () => {
      expect(SG.matchesSiteGroup('google.cn', built, ['cn'])).to.equal(true);
      expect(SG.matchesSiteGroup('google.cn', built, ['ads'])).to.equal(false);
      expect(SG.matchesSiteGroup('google.co.jp', built, ['cn'])).to.equal(false);
      expect(SG.matchesSiteGroup('google.co.jp', built, ['ads'])).to.equal(true);
      expect(SG.matchesSiteGroup('www.google.com.hk', built, ['cn', 'ads'])).to.equal(true);
      expect(SG.matchesSiteGroup('www.google.com.hk', built, ['cn', 'nope'])).to.equal(false);
      expect(SG.matchesSiteGroup('google.cn', built, ['cn', 'ads'])).to.equal(false);
      expect(SG.matchesSiteGroup('google.cn', built)).to.equal(true);
    });

    it('resolveDomainList 支持 token 结果 attrs；字符串 attrs 也可', () => {
      const r = SG.parseGeositeToken('geosite:google@cn');
      const list = SG.resolveDomainList(built, r.attrs);
      expect(list).to.deep.equal(['google.cn', 'google.com.hk']);
      expect(SG.matchesDomainList('www.google.com.hk', list)).to.equal(true);
      expect(SG.matchesDomainList('google.co.jp', list)).to.equal(false);
      expect(SG.resolveDomainList(built, '@cn')).to.deep.equal(['google.cn', 'google.com.hk']);
    });

    it('接受编译索引、Set 与通配 *', () => {
      const compiled = SG.compileDomainList(['example.com', '=only.test']);
      expect(SG.matchesDomainList('api.example.com', compiled)).to.equal(true);
      expect(SG.matchesDomainList('only.test', compiled)).to.equal(true);
      expect(SG.matchesDomainList('x.only.test', compiled)).to.equal(false);
      expect(SG.matchesDomainList('a.example', new Set(['example']))).to.equal(true);
      expect(SG.matchesDomainList('anything.invalid', SG.buildGroupData('*'))).to.equal(true);
    });

    it('空列表 / 空组 / 原始文本组不命中', () => {
      expect(SG.matchesDomainList('example.com', [])).to.equal(false);
      expect(SG.matchesDomainList('example.com', null)).to.equal(false);
      expect(SG.matchesSiteGroup('example.com', SG.buildGroupData(''), [])).to.equal(false);
      expect(SG.matchesDomainList('www.example.com', 'domain:example.com')).to.equal(false);
    });
  });
});
