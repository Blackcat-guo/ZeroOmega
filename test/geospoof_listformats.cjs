'use strict';
// P2-GEO-03：list from link —— 链接校验、四种列表格式解析、上限、匹配与下载约束。
const { expect } = require('chai');
const LF = require('../ui/geospoof-listformats.js');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');

const newOptions = () => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = {};
  opts._setOptions = (changes) => {
    opts._options = Object.assign({}, opts._options, changes);
    return Promise.resolve(opts._options);
  };
  return opts;
};
const rejects = async (promise) => {
  try { await promise; } catch (e) { return e; }
  throw new Error('should reject');
};
const baseGeo = { enabled: true, lat: 35, lng: 139, accuracy: 15, tzOffset: 9 };

describe('P2-GEO-03 list from link', () => {
  describe('列表链接校验', () => {
    it('接受 list:https 与裸 https，限定扩展名并输出规范形式', () => {
      for (const ext of ['txt', 'list', 'conf', 'yaml', 'yml']) {
        const r = LF.parseListLink(`list:https://Lists.Example/Rules.${ext.toUpperCase()}`);
        expect(r.ok, ext).to.equal(true);
        expect(r.link).to.equal(`list:https://lists.example/Rules.${ext.toUpperCase()}`);
        expect(r.extension).to.equal('.' + ext);
        expect(r.hostname).to.equal('lists.example');
      }
      const bare = LF.parseListLink('https://example.com/a.txt?x=1');
      expect(bare.ok).to.equal(true);
      expect(bare.link).to.equal('list:https://example.com/a.txt?x=1');
      expect(LF.normalizeListLink(' https://example.com/a.yml ')).to.equal('list:https://example.com/a.yml');
      expect(LF.normalizeListLink('https://example.com/a.json')).to.equal(null);
      expect(LF.isListLink('https://example.com/a.txt')).to.equal(true);
      expect(LF.isListLink('example.com/a.txt')).to.equal(false);
    });

    it('仅 https：http / ftp / 无协议均拒绝', () => {
      expect(LF.parseListLink('http://example.com/a.txt').error).to.equal('LINK_NOT_HTTPS');
      expect(LF.parseListLink('list:http://example.com/a.txt').error).to.equal('LINK_NOT_HTTPS');
      expect(LF.parseListLink('ftp://example.com/a.txt').error).to.equal('LINK_NOT_HTTPS');
      expect(LF.parseListLink('example.com/a.txt').error).to.equal('LINK_INVALID');
      expect(LF.parseListLink('list:').error).to.equal('LINK_EMPTY');
      expect(LF.parseListLink('   ').error).to.equal('LINK_EMPTY');
      expect(LF.parseListLink(null).error).to.equal('LINK_EMPTY');
      expect(LF.parseListLink('https://example.com/a.txt').extension).to.equal('.txt');
    });

    it('不得内嵌凭据；空格/控制字符/反斜杠拒绝', () => {
      expect(LF.parseListLink('https://user:pass@example.com/a.txt').error).to.equal('LINK_CREDENTIALS');
      expect(LF.parseListLink('https://user@example.com/a.txt').error).to.equal('LINK_CREDENTIALS');
      expect(LF.parseListLink('list:https://user@example.com/a.txt').error).to.equal('LINK_CREDENTIALS');
      expect(LF.parseListLink('https://example.com/a b.txt').error).to.equal('LINK_INVALID');
      expect(LF.parseListLink('https://example.com/a\nb.txt').error).to.equal('LINK_INVALID');
      expect(LF.parseListLink('https://example.com\\a.txt').error).to.equal('LINK_INVALID');
      expect(LF.parseListLink('list:https:///a.txt').ok).to.equal(false);
    });

    it('长度上限 2048：2048 接受，2049 拒绝', () => {
      const prefix = 'https://example.com/';
      const maxName = 'a'.repeat(2048 - prefix.length - 4) + '.txt';
      expect(prefix.length + maxName.length).to.equal(2048);
      const ok = LF.parseListLink(prefix + maxName);
      expect(ok.ok).to.equal(true);
      expect(LF.parseListLink(prefix + 'a' + maxName).error).to.equal('LINK_TOO_LONG');
    });

    it('不支持/缺失扩展名被拒绝', () => {
      expect(LF.parseListLink('https://example.com/dir/a.json').error).to.equal('LINK_EXTENSION');
      expect(LF.parseListLink('https://example.com/a.txt.gz').error).to.equal('LINK_EXTENSION');
      expect(LF.parseListLink('https://example.com/').error).to.equal('LINK_EXTENSION');
      expect(LF.parseListLink('https://example.com/a.bin').error).to.equal('LINK_EXTENSION');
      expect(LF.parseListLink('https://example.com/.txt').error).to.equal('LINK_EXTENSION');
    });
  });

  describe('四种列表格式解析', () => {
    it('plain：忽略注释/空行，裸域匹配自身与子域', () => {
      const r = LF.parseListText('# comment\nplain.example\n\nsub.plain.example # inline\n');
      expect(r.ok).to.equal(true);
      expect(r.format).to.equal('plain');
      expect(r.entries).to.deep.equal(['plain.example', 'sub.plain.example']);
      expect(r.skipped).to.equal(0);
      expect(LF.matchesList('plain.example', r)).to.equal(true);
      expect(LF.matchesList('a.plain.example', r)).to.equal(true);
      expect(LF.matchesList('notplain.example', r)).to.equal(false);
    });

    it('v2fly：domain: 域+子域，full: 仅精确；regexp/keyword 跳过计数', () => {
      const text = [
        'domain:example.com',
        'full:www.exact.example',
        'regexp:^ads?\\.example\\.net$',
        'keyword:doubleclick',
        'domain:Bad Host'
      ].join('\n');
      const r = LF.parseListText(text);
      expect(r.ok).to.equal(true);
      expect(r.format).to.equal('v2fly');
      expect(r.entries).to.deep.equal(['=www.exact.example', 'example.com']);
      expect(r.skippedByType.regexp).to.equal(1);
      expect(r.skippedByType.keyword).to.equal(1);
      expect(r.skippedByType.invalid).to.equal(1);
      expect(r.skipped).to.equal(3);
      expect(LF.matchesList('example.com', r)).to.equal(true);
      expect(LF.matchesList('a.b.example.com', r)).to.equal(true);
      expect(LF.matchesList('www.exact.example', r)).to.equal(true);
      expect(LF.matchesList('sub.www.exact.example', r)).to.equal(false);
      expect(LF.matchesList('exact.example', r)).to.equal(false);
      expect(LF.matchesList('example.net', r)).to.equal(false);
    });

    it('Clash：DOMAIN-SUFFIX/DOMAIN，其余规则与 IP-CIDR 跳过计数', () => {
      const text = [
        'DOMAIN-SUFFIX,clash.example,PROXY',
        'DOMAIN,exact.example,DIRECT',
        'DOMAIN-KEYWORD,kw,PROXY',
        'DOMAIN-REGEX,^re.*,PROXY',
        'DOMAIN-WILDCARD,*.wild.example,PROXY',
        'IP-CIDR,10.0.0.0/8,DIRECT',
        'IP-CIDR6,2001:db8::/32,DIRECT',
        'GEOIP,CN,DIRECT',
        'DOMAIN-SUFFIX,bad host,DIRECT',
        'DOMAIN-SUFFIX,extra.example,PROXY,no-resolve'
      ].join('\n');
      const r = LF.parseListText(text);
      expect(r.ok).to.equal(true);
      expect(r.format).to.equal('clash');
      expect(r.entries).to.deep.equal(['=exact.example', 'clash.example', 'extra.example']);
      expect(r.skippedByType.keyword).to.equal(1);
      expect(r.skippedByType.regexp).to.equal(1);
      expect(r.skippedByType.wildcard).to.equal(1);
      expect(r.skippedByType.cidr).to.equal(2);
      expect(r.skippedByType.rule).to.equal(1);
      expect(r.skippedByType.invalid).to.equal(1);
      expect(r.skipped).to.equal(7);
      expect(LF.matchesList('www.clash.example', r)).to.equal(true);
      expect(LF.matchesList('exact.example', r)).to.equal(true);
      expect(LF.matchesList('sub.exact.example', r)).to.equal(false);
    });

    it('mihomo：+. 后缀语义；含 +. 时裸域仅精确匹配', () => {
      const text = [
        '+.mihomo.example',
        'exact-only.example',
        'another.example',
        '*.wild.example',
        '192.168.0.0/16',
        '127.0.0.1'
      ].join('\n');
      const r = LF.parseListText(text);
      expect(r.ok).to.equal(true);
      expect(r.format).to.equal('mihomo');
      expect(r.mihomo).to.equal(true);
      expect(r.entries).to.deep.equal(['=another.example', '=exact-only.example', 'mihomo.example']);
      expect(r.skippedByType.wildcard).to.equal(1);
      expect(r.skippedByType.cidr).to.equal(1);
      expect(r.skippedByType.invalid).to.equal(1);
      expect(LF.matchesList('mihomo.example', r)).to.equal(true);
      expect(LF.matchesList('a.b.mihomo.example', r)).to.equal(true);
      expect(LF.matchesList('exact-only.example', r)).to.equal(true);
      expect(LF.matchesList('sub.exact-only.example', r)).to.equal(false);
      expect(LF.matchesList('another.example', r)).to.equal(true);
      expect(LF.matchesList('sub.another.example', r)).to.equal(false);
      // 没有 +. 标记的普通文件：裸域仍按域+子域处理
      expect(LF.matchesList('sub.plain.example', LF.parseListText('plain.example'))).to.equal(true);
    });

    it('YAML payload 列表（单双引号/注释/规则值）；inline flow 也可解析', () => {
      const text = [
        'payload:',
        "  - 'DOMAIN-SUFFIX,yaml.example,PROXY'",
        '  - "DOMAIN,yaml-exact.example,DIRECT"',
        '  - DOMAIN-SUFFIX,second.example # trailing comment',
        '  # comment line',
        "  - 'DOMAIN-KEYWORD,skipme,PROXY'",
        'rules:',
        "  - 'DOMAIN-SUFFIX,ignored.example,PROXY'"
      ].join('\n');
      const r = LF.parseListText(text);
      expect(r.ok).to.equal(true);
      expect(r.format).to.equal('yaml');
      expect(r.yaml).to.equal(true);
      expect(r.entries).to.deep.equal(['=yaml-exact.example', 'second.example', 'yaml.example']);
      expect(r.skippedByType.keyword).to.equal(1);
      expect(LF.matchesList('www.yaml.example', r)).to.equal(true);
      expect(LF.matchesList('ignored.example', r)).to.equal(false);
      const flow = LF.parseListText("payload: ['DOMAIN,flow.example,DIRECT', 'DOMAIN-SUFFIX,flow-suffix.example,PROXY']");
      expect(flow.ok).to.equal(true);
      expect(flow.entries).to.deep.equal(['=flow.example', 'flow-suffix.example']);
      expect(flow.format).to.equal('yaml');
    });

    it('纯 regexp/keyword 文件不产出条目；通配与非法 host 计数', () => {
      const r = LF.parseListText('regexp:^a$\nkeyword:k\n*.wild.example\nbad host\nhttp://x.example\n');
      expect(r.ok).to.equal(true);
      expect(r.entries).to.deep.equal([]);
      expect(r.count).to.equal(0);
      expect(r.skippedByType.regexp).to.equal(1);
      expect(r.skippedByType.keyword).to.equal(1);
      expect(r.skippedByType.wildcard).to.equal(1);
      expect(r.skippedByType.invalid).to.equal(2);
      expect(r.skipped).to.equal(5);
    });
  });

  describe('上限', () => {
    it('MAX_LIST_ENTRIES = 250000；超过条目数上限整体拒绝', () => {
      expect(LF.MAX_LIST_ENTRIES).to.equal(250000);
      const r = LF.parseListText('a.example\nb.example\nc.example\nd.example\n', { maxEntries: 3 });
      expect(r.ok).to.equal(false);
      expect(r.error).to.equal('TOO_MANY_ENTRIES');
      expect(r.entries).to.deep.equal([]);
      const ok = LF.parseListText('a.example\nb.example\nc.example\n', { maxEntries: 3 });
      expect(ok.ok).to.equal(true);
      expect(ok.count).to.equal(3);
      // 重复出现的合法条目同样计入条目上限
      const dup = LF.parseListText('a.example\na.example\na.example\na.example\n', { maxEntries: 3 });
      expect(dup.ok).to.equal(false);
      expect(dup.error).to.equal('TOO_MANY_ENTRIES');
    });

    it('MAX_LINK_BYTES = 10MB；超过字节上限拒绝（文本与字节输入）', () => {
      expect(LF.MAX_LINK_BYTES).to.equal(10 * 1024 * 1024);
      const big = 'a'.repeat(LF.MAX_LINK_BYTES + 1);
      const r = LF.parseListText(big);
      expect(r.ok).to.equal(false);
      expect(r.error).to.equal('TOO_LARGE');
      const bytes = new Uint8Array(LF.MAX_LINK_BYTES + 1);
      const rb = LF.parseListData(bytes);
      expect(rb.ok).to.equal(false);
      expect(rb.error).to.equal('TOO_LARGE');
    });

    it('parseListData 接受 Buffer/TypedArray 文本', () => {
      const fromBuffer = LF.parseListData(Buffer.from('domain:buffer.example\nfull:exact.example\n'));
      expect(fromBuffer.ok).to.equal(true);
      expect(fromBuffer.entries).to.deep.equal(['=exact.example', 'buffer.example']);
      const typed = LF.parseListData(new TextEncoder().encode('domain:typed.example'));
      expect(typed.entries).to.deep.equal(['typed.example']);
      expect(LF.parseListData(42).ok).to.equal(false);
    });
  });

  describe('匹配器', () => {
    const built = LF.parseListText('domain:example.com\nfull:www.exact.example\n+.mihomo.example\n');
    it('大小写/尾点/IDN 归一，非法 host 不命中', () => {
      expect(LF.matchesList('WWW.EXAMPLE.COM', built)).to.equal(true);
      expect(LF.matchesList('example.com.', built)).to.equal(true);
      for (const bad of ['', '   ', 'bad host', 'http://example.com/', 'a..b', 'example.com:8080', null, 42]) {
        expect(LF.matchesList(bad, built), String(bad)).to.equal(false);
      }
      const idn = LF.parseListText('domain:例え.jp');
      expect(LF.matchesList('例え.jp', idn)).to.equal(true);
      expect(LF.matchesList('xn--r8jz45g.jp', idn)).to.equal(true);
      expect(LF.matchesList('sub.xn--r8jz45g.jp', idn)).to.equal(true);
      expect(LF.matchesListText('a.example.com', 'example.com')).to.equal(true);
      expect(LF.matchesListText('other.test', 'example.com')).to.equal(false);
    });

    it('compileListEntries 支持数组/parsed/通配；matchesAnyList 多列表', () => {
      const compiled = LF.compileListEntries(['example.com', '=only.test']);
      expect(compiled.size).to.equal(2);
      expect(LF.matchesListEntries('api.example.com', compiled)).to.equal(true);
      expect(LF.matchesListEntries('only.test', compiled)).to.equal(true);
      expect(LF.matchesListEntries('x.only.test', compiled)).to.equal(false);
      expect(LF.matchesListEntries('anything.invalid', ['*'])).to.equal(true);
      expect(LF.matchesListEntries('example.com', [])).to.equal(false);
      expect(LF.matchesAnyList('a.second.example', [built, LF.parseListText('second.example')])).to.equal(true);
      expect(LF.matchesAnyList('nope.test', [built, LF.parseListText('second.example')])).to.equal(false);
      LF.clearListCache();
      expect(LF.matchesList('api.example.com', compiled)).to.equal(true);
    });
  });

  describe('下载约束（mock fetch）', () => {
    function planFetch(steps) {
      const calls = [];
      const fetchImpl = async (url, init) => {
        calls.push({ url, init });
        const step = steps.shift();
        if (!step) throw new Error('unexpected fetch');
        if (typeof step === 'function') return step(url, init);
        return step;
      };
      return { calls, fetchImpl };
    }
    const textResponse = (text, extra) => Object.assign({
      ok: true, status: 200, headers: {}, text: async () => text
    }, extra || {});

    it('GET + credentials:omit + redirect:manual + referrerPolicy:no-referrer；解析响应', async () => {
      const { calls, fetchImpl } = planFetch([textResponse('domain:remote.example\nfull:www.exact.example\n')]);
      const out = await LF.fetchListLink('https://lists.example/rules.txt', { fetchImpl });
      expect(calls).to.have.length(1);
      expect(calls[0].url).to.equal('https://lists.example/rules.txt');
      expect(calls[0].init.credentials).to.equal('omit');
      expect(calls[0].init.redirect).to.equal('manual');
      expect(calls[0].init.referrerPolicy).to.equal('no-referrer');
      expect(calls[0].init.cache).to.equal('no-store');
      expect(calls[0].init.method).to.equal('GET');
      expect(out.ok).to.equal(true);
      expect(out.entries).to.deep.equal(['=www.exact.example', 'remote.example']);
      expect(out.url).to.equal('https://lists.example/rules.txt');
      expect(out.link).to.equal('list:https://lists.example/rules.txt');
      expect(out.redirects).to.equal(0);
      expect(out.bytes).to.be.a('number').above(0);
    });

    it('https 重定向被跟随并保留 https；最终链接与地址来自最终 URL', async () => {
      const { calls, fetchImpl } = planFetch([
        { ok: false, status: 302, headers: { location: 'https://cdn.example/final.list' } },
        textResponse('remote.example\n')
      ]);
      const out = await LF.fetchListLink('list:https://lists.example/start.txt', { fetchImpl });
      expect(out.ok).to.equal(true);
      expect(calls.map((c) => c.url)).to.deep.equal(['https://lists.example/start.txt', 'https://cdn.example/final.list']);
      expect(out.redirects).to.equal(1);
      expect(out.url).to.equal('https://cdn.example/final.list');
      expect(out.link).to.equal('list:https://cdn.example/final.list');
      expect(out.entries).to.deep.equal(['remote.example']);
    });

    it('重定向到 http 或带凭据被拒；不会请求非 https 目标', async () => {
      const a = planFetch([{ ok: false, status: 302, headers: { location: 'http://insecure.example/list.txt' } }]);
      const out = await LF.fetchListLink('https://lists.example/start.txt', { fetchImpl: a.fetchImpl });
      expect(out.ok).to.equal(false);
      expect(out.error).to.equal('LINK_NOT_HTTPS');
      expect(a.calls).to.have.length(1);
      const b = planFetch([{ ok: false, status: 302, headers: { location: 'https://user:pass@cdn.example/list.txt' } }]);
      const out2 = await LF.fetchListLink('https://lists.example/start.txt', { fetchImpl: b.fetchImpl });
      expect(out2.ok).to.equal(false);
      expect(out2.error).to.equal('LINK_CREDENTIALS');
      expect(b.calls).to.have.length(1);
      const c = planFetch([{ ok: false, status: 302, headers: {} }]);
      const out3 = await LF.fetchListLink('https://lists.example/start.txt', { fetchImpl: c.fetchImpl });
      expect(out3.ok).to.equal(false);
      expect(out3.error).to.equal('LINK_FAILED');
    });

    it('重定向次数过多、HTTP 错误与网络异常返回失败', async () => {
      const loop = planFetch([
        { ok: false, status: 301, headers: { location: 'https://lists.example/next.txt' } },
        { ok: false, status: 301, headers: { location: 'https://lists.example/next.txt' } },
        { ok: false, status: 301, headers: { location: 'https://lists.example/next.txt' } }
      ]);
      const out = await LF.fetchListLink('https://lists.example/start.txt', { fetchImpl: loop.fetchImpl, maxRedirects: 1 });
      expect(out.ok).to.equal(false);
      expect(out.error).to.equal('LINK_FAILED');
      expect(loop.calls).to.have.length(2);
      const notFound = planFetch([{ ok: false, status: 404, headers: {}, text: async () => 'nope' }]);
      expect((await LF.fetchListLink('https://lists.example/a.txt', { fetchImpl: notFound.fetchImpl })).error).to.equal('LINK_FAILED');
      const boom = planFetch([new Error('offline')]);
      const failed = await LF.fetchListLink('https://lists.example/a.txt', { fetchImpl: boom.fetchImpl });
      expect(failed.ok).to.equal(false);
      expect(failed.error).to.equal('LINK_FAILED');
      const none = await LF.fetchListLink('http://lists.example/a.txt', { fetchImpl: boom.fetchImpl });
      expect(none.error).to.equal('LINK_NOT_HTTPS');
      expect(boom.calls.length).to.be.at.least(1);
    });

    it('超过大小上限：Content-Length 预检、读取后超限、流式读取超限均拒绝', async () => {
      const byHeader = planFetch([textResponse('a.example\n', { headers: { 'content-length': String(LF.MAX_LINK_BYTES + 1) } })]);
      expect((await LF.fetchListLink('https://lists.example/a.txt', { fetchImpl: byHeader.fetchImpl })).error).to.equal('LINK_TOO_LARGE');
      const byText = planFetch([textResponse('a'.repeat(100))]);
      expect((await LF.fetchListLink('https://lists.example/a.txt', { fetchImpl: byText.fetchImpl, maxBytes: 20 })).error).to.equal('LINK_TOO_LARGE');
      const byStream = planFetch([{
        ok: true, status: 200, headers: {},
        body: { getReader() {
          const chunks = [new TextEncoder().encode('1234567890'), new TextEncoder().encode('1234567890')];
          return { read: async () => chunks.length ? { done: false, value: chunks.shift() } : { done: true }, cancel: async () => {} };
        } }
      }]);
      expect((await LF.fetchListLink('https://lists.example/a.txt', { fetchImpl: byStream.fetchImpl, maxBytes: 10 })).error).to.equal('LINK_TOO_LARGE');
      const streamOk = planFetch([{
        ok: true, status: 200, headers: {},
        body: { getReader() {
          const chunks = [new TextEncoder().encode('domain:' ), new TextEncoder().encode('stream.example\n')];
          return { read: async () => chunks.length ? { done: false, value: chunks.shift() } : { done: true } };
        } }
      }]);
      const out = await LF.fetchListLink('https://lists.example/a.txt', { fetchImpl: streamOk.fetchImpl });
      expect(out.ok).to.equal(true);
      expect(out.entries).to.deep.equal(['stream.example']);
    });

    it('解析结果也受条目上限约束（fetch 传播错误）', async () => {
      const { fetchImpl } = planFetch([textResponse('a.example\nb.example\nc.example\n')]);
      const out = await LF.fetchListLink('https://lists.example/a.txt', { fetchImpl, maxEntries: 2 });
      expect(out.ok).to.equal(false);
      expect(out.error).to.equal('TOO_MANY_ENTRIES');
      expect(out.url).to.equal('https://lists.example/a.txt');
    });
  });

  describe('options.coffee listLinks 校验与持久化', () => {
    it('未保存过时不凭空增加 listLinks 字段', () => {
      const opts = newOptions();
      expect('listLinks' in opts.getGeoSpoofConfig()).to.equal(false);
    });

    it('保存时规范化链接为 list:https://…；非数组/非法链接返回 INVALID_PATTERN', async () => {
      const opts = newOptions();
      const saved = await opts.setGeoSpoofConfig({
        ...baseGeo,
        listLinks: ['https://Lists.Example/rules.txt', ' list:https://lists.example/extra.YAML ']
      });
      expect(saved.listLinks).to.deep.equal([
        'list:https://lists.example/rules.txt',
        'list:https://lists.example/extra.YAML'
      ]);
      expect(opts.getGeoSpoofConfig().listLinks).to.deep.equal(saved.listLinks);
      const fresh = newOptions();
      for (const bad of [
        'http://lists.example/a.txt',
        'list:http://lists.example/a.txt',
        'ftp://lists.example/a.txt',
        'https://user:pass@lists.example/a.txt',
        'https://lists.example/a.json',
        'lists.example/a.txt',
        'list:',
        42,
        null
      ]) {
        const err = await rejects(fresh.setGeoSpoofConfig({ ...baseGeo, listLinks: [bad] }));
        expect(err.code, String(bad)).to.equal('INVALID_PATTERN');
      }
      const notArray = await rejects(fresh.setGeoSpoofConfig({ ...baseGeo, listLinks: 'https://lists.example/a.txt' }));
      expect(notArray.code).to.equal('INVALID_PATTERN');
    });

    it('后续保存未传 listLinks 时保留旧值；显式传 [] 清空；旧数据保持无字段', async () => {
      const opts = newOptions();
      const first = await opts.setGeoSpoofConfig({ ...baseGeo, listLinks: ['https://lists.example/a.txt'] });
      expect(first.listLinks).to.deep.equal(['list:https://lists.example/a.txt']);
      const second = await opts.setGeoSpoofConfig({ ...baseGeo, lat: 1 });
      expect(second.listLinks).to.deep.equal(['list:https://lists.example/a.txt']);
      const third = await opts.setGeoSpoofConfig({ ...baseGeo, listLinks: [] });
      expect(third.listLinks).to.deep.equal([]);
      const legacy = newOptions();
      await legacy.setGeoSpoofConfig(baseGeo);
      expect('listLinks' in legacy.getGeoSpoofConfig()).to.equal(false);
    });

    it('scopeList 接受 list:https / 裸 https 列表地址并规范化为 list: 令牌；list:http 拒绝', async () => {
      const opts = newOptions();
      const saved = await opts.setGeoSpoofConfig({
        ...baseGeo,
        scopeMode: 'allowlist',
        scopeList: ['list:https://Lists.Example/a.txt', 'https://lists.example/b.yaml?x=1', 'example.com', '*.example.org']
      });
      expect(saved.scopeList).to.deep.equal([
        'list:https://lists.example/a.txt',
        'list:https://lists.example/b.yaml?x=1',
        'example.com',
        '*.example.org'
      ]);
      const fresh = newOptions();
      for (const bad of [
        'list:http://lists.example/a.txt',
        'http://lists.example/a.txt',
        'list:https://user:pass@lists.example/a.txt',
        'list:https://lists.example/a.json',
        'list:'
      ]) {
        const err = await rejects(fresh.setGeoSpoofConfig({ ...baseGeo, scopeMode: 'allowlist', scopeList: [bad] }));
        expect(err.code, bad).to.equal('INVALID_PATTERN');
      }
    });

    it('scopeList 接受 geosite:name[@attr] 并规范化（属性去重升序）；非法 token 拒绝', async () => {
      const opts = newOptions();
      const saved = await opts.setGeoSpoofConfig({
        ...baseGeo,
        scopeMode: 'allowlist',
        scopeList: ['geosite:google', ' geosite:google@us@cn@us ', 'geosite:category-ai-!cn@cn-1', 'geosite:geolocation-!cn']
      });
      expect(saved.scopeList).to.deep.equal([
        'geosite:google',
        'geosite:google@cn@us',
        'geosite:category-ai-!cn@cn-1',
        'geosite:geolocation-!cn'
      ]);
      const fresh = newOptions();
      for (const bad of [
        'geosite:', 'geosite:Google', 'geosite:goo_gle', 'geosite:google@', 'geosite:google@@cn',
        'geosite:google@CN', 'geosite:google@cn_us', 'geosite:' + 'a'.repeat(65),
        'geosite:g@' + 'a'.repeat(33), 'GEOSITE:google'
      ]) {
        const err = await rejects(fresh.setGeoSpoofConfig({ ...baseGeo, scopeMode: 'allowlist', scopeList: [bad] }));
        expect(err.code, bad).to.equal('INVALID_PATTERN');
      }
    });
  });
});
