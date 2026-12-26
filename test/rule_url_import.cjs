'use strict';
// t4 — 从 https 仓库地址导入规则集（离线测试，全部 fetch 均为本地 mock，不访问外网）。
//   ui/rule-import.js  : validateRuleUrl / tryBase64Decode / classifyRuleContent / fetchRuleText
//   options.coffee     : importRulesFromUrl（抓取 → 识别 → GFWList/AutoProxy 转 Condition →
//                        复用 importSwitchRules 的校验、去重、原子写入与 revision 递增）
const { expect } = require('chai');
const RuleImport = require('../ui/rule-import.js');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');
const OmegaPac = require('omega-pac');

const GFW_URL = 'https://fastly.jsdelivr.net/gh/gfwlist/gfwlist/gfwlist.txt';
const FINAL_URL = 'https://cdn.jsdelivr.net/gh/gfwlist/gfwlist/gfwlist.txt';

const getError = async (fn) => {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
};

/* ------------------------------------------------------------------ fixtures */

// GFWList gfwlist.txt 的形态：Base64（常按 76 列折行），解码后以 [AutoProxy] 开头。
// 这里使用本地构造的样本，包含域名后缀、URL 前缀/精确、正则、关键词、@@ 例外、
// $ 选项以及本扩展无法表达的域名模式，覆盖转换与“不可表达规则计数报告”。
const GFW_TEXT = [
  '[AutoProxy]',
  '! GFWList-shaped offline fixture, no network involved',
  '||google.com^',
  '||www.google.com^',
  '||youtube.com^',
  '||twitter.com^',
  '||ads.example^$third-party',
  '@@||example.cn^',
  '@@|http://direct.example/allow',
  '|http://prefix.example/path',
  '|https://exact.example/end|',
  '/^https?:\\/\\/regex\\.example\\/[a-z]+/',
  'keyword-tracker',
  '||bad/path^'
].join('\n');

const wrap = (text, width) => (text.match(new RegExp('.{1,' + width + '}', 'g')) || []).join('\n') + '\n';
const GFW_BASE64 = Buffer.from(GFW_TEXT, 'utf8').toString('base64');
const GFW_BASE64_WRAPPED = wrap(GFW_BASE64, 76);

const EXPECTED_GFW_RULES = [
  { conditionType: 'HostWildcardCondition', pattern: '*.example.cn', targetName: 'direct', note: '' },
  { conditionType: 'UrlWildcardCondition', pattern: 'http://direct.example/allow*', targetName: 'direct', note: '' },
  { conditionType: 'HostWildcardCondition', pattern: '*.google.com', targetName: 'mine', note: '' },
  { conditionType: 'HostWildcardCondition', pattern: '*.www.google.com', targetName: 'mine', note: '' },
  { conditionType: 'HostWildcardCondition', pattern: '*.youtube.com', targetName: 'mine', note: '' },
  { conditionType: 'HostWildcardCondition', pattern: '*.twitter.com', targetName: 'mine', note: '' },
  { conditionType: 'HostWildcardCondition', pattern: '*.ads.example', targetName: 'mine', note: '' },
  { conditionType: 'UrlWildcardCondition', pattern: 'http://prefix.example/path*', targetName: 'mine', note: '' },
  { conditionType: 'UrlWildcardCondition', pattern: 'https://exact.example/end', targetName: 'mine', note: '' },
  { conditionType: 'UrlRegexCondition', pattern: '^https?:\\/\\/regex\\.example\\/[a-z]+', targetName: 'mine', note: '' },
  { conditionType: 'KeywordCondition', pattern: 'keyword-tracker', targetName: 'mine', note: '' }
];

/* ------------------------------------------------------------ Options harness */

const baseOptions = () => ({
  '+direct': { name: 'direct', profileType: 'DirectProfile', builtin: true },
  '+system': { name: 'system', profileType: 'SystemProfile', builtin: true },
  '+mine': {
    name: 'mine', profileType: 'FixedProfile', color: '#7fb2f0',
    fallbackProxy: { scheme: 'http', host: '1.2.3.4', port: 8080 },
    bypassList: []
  },
  '+other': {
    name: 'other', profileType: 'FixedProfile', color: '#f0b27f',
    fallbackProxy: { scheme: 'http', host: '2.2.2.2', port: 8080 },
    bypassList: []
  },
  '+proxy b': {
    name: 'proxy b', profileType: 'FixedProfile', color: '#7ff0b2',
    fallbackProxy: { scheme: 'socks5', host: '3.3.3.3', port: 1080 },
    bypassList: []
  },
  '+auto switch': {
    name: 'auto switch', profileType: 'SwitchProfile', color: '#99dd99',
    rules: [
      { condition: { conditionType: 'HostWildcardCondition', pattern: '*.example.com' }, profileName: 'mine' }
    ],
    defaultProfileName: 'direct'
  },
  '+virt': {
    name: 'virt', profileType: 'VirtualProfile', color: '#123456',
    defaultProfileName: 'mine', rules: []
  },
  siteProxyRules: []
});

const newOptions = (extra) => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = Object.assign(baseOptions(), extra || {});
  opts.proxyImpl = { applyProfile: () => Promise.resolve() };
  return opts;
};

const snapshot = (opts) => JSON.stringify(opts.getAll());

const summarizeStored = (rules) => rules.map((rule) => ({
  conditionType: rule.condition.conditionType,
  pattern: rule.condition.pattern,
  targetName: rule.profileName,
  note: rule.note || ''
}));

// 使用仓库自带的 OmegaPac 匹配器验证转换后的规则真实可用（而不是只看字段）。
const matchInfo = (profile, url) => {
  const request = OmegaPac.Conditions.requestFromUrl(url);
  const res = OmegaPac.Profiles.match(profile, request);
  if (Array.isArray(res)) {
    return { matched: false, profileName: String(res[0]).replace(/^\+/, ''), condition: null };
  }
  return { matched: true, profileName: res.profileName, condition: res.condition };
};

/* --------------------------------------------------------------- fetch mocks */

const makeFetch = (handler) => {
  const calls = [];
  const fetchImpl = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve().then(() => handler(url, init, calls.length));
  };
  fetchImpl.calls = calls;
  return fetchImpl;
};

const expectFetchInit = (call) => {
  expect(call.init.method).to.equal('GET');
  expect(call.init.credentials).to.equal('omit');
  expect(call.init.redirect).to.equal('manual');
  expect(call.init.referrerPolicy).to.equal('no-referrer');
  expect(call.init.cache).to.equal('no-store');
  expect(call.init.signal).to.be.ok;
};

const expectUnchanged = async (opts, run, code) => {
  const before = snapshot(opts);
  const beforeRev = opts._options['+auto switch'].revision;
  const err = await getError(run);
  expect(err, 'expected rejection ' + code).to.be.instanceOf(Error);
  expect(err.code).to.equal(code);
  expect(snapshot(opts)).to.equal(before);
  expect(opts._options['+auto switch'].revision).to.equal(beforeRev);
  return err;
};

/* ======================================================================== */
/* Pure module: URL validation                                              */
/* ======================================================================== */

describe('Rule URL import — validateRuleUrl / limits', () => {
  it('导出下载限制常量：≤5 跳重定向、15s 超时、10MiB 上限', () => {
    expect(RuleImport.MAX_REDIRECTS).to.equal(5);
    expect(RuleImport.FETCH_TIMEOUT_MS).to.equal(15000);
    expect(RuleImport.MAX_DOWNLOAD_BYTES).to.equal(10 * 1024 * 1024);
    expect(RuleImport.URL_MAX_RULES).to.be.a('number').and.above(RuleImport.MAX_RULES);
  });

  it('仅接受 https，返回规范化后的 href', () => {
    expect(RuleImport.validateRuleUrl(GFW_URL)).to.deep.equal({ ok: true, url: GFW_URL });
    expect(RuleImport.validateRuleUrl('  HTTPS://Example.COM:443/a/../b?x=1#frag  '))
      .to.deep.equal({ ok: true, url: 'https://example.com/b?x=1#frag' });
    expect(RuleImport.validateRuleUrl('https://example.test:8443/list.txt').ok).to.equal(true);
  });

  it('非字符串/空/畸形/含内嵌凭据 → INVALID_URL', () => {
    for (const bad of [null, undefined, 123, {}, [], '', '   ', 'not a url', '/relative/list.txt',
      'https://', 'https://user:pass@example.test/list.txt', 'https://user@example.test/list.txt',
      'https://exa mple.test/list.txt']) {
      const r = RuleImport.validateRuleUrl(bad);
      expect(r.ok, String(bad)).to.equal(false);
      expect(r.code, String(bad)).to.equal('INVALID_URL');
    }
  });

  it('http/file/javascript/data/ftp/blob 等协议 → UNSUPPORTED_PROTOCOL', () => {
    const cases = [
      'http://fastly.jsdelivr.net/gh/gfwlist/gfwlist/gfwlist.txt',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/plain,[AutoProxy]',
      'ftp://example.test/list.txt',
      'blob:https://example.test/1234',
      'ws://example.test/list.txt'
    ];
    for (const url of cases) {
      const r = RuleImport.validateRuleUrl(url);
      expect(r.ok, url).to.equal(false);
      expect(r.code, url).to.equal('UNSUPPORTED_PROTOCOL');
      expect(r.protocol, url).to.be.a('string').and.match(/:$/);
    }
  });
});

/* ======================================================================== */
/* Pure module: Base64 + content classification                             */
/* ======================================================================== */

describe('Rule URL import — tryBase64Decode', () => {
  it('解码 ASCII 与 UTF-8 文本，忽略折行/空白', () => {
    const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
    expect(RuleImport.tryBase64Decode(b64('||中文.test^\n'))).to.equal('||中文.test^\n');
    expect(RuleImport.tryBase64Decode('aGVsbG8=')).to.equal('hello');
    const raw = b64('x'.repeat(300));
    const wrapped = raw.replace(/(.{20})/g, '$1\r\n');
    expect(RuleImport.tryBase64Decode('  ' + wrapped + ' \n')).to.equal('x'.repeat(300));
  });

  it('非法 Base64 / 非法 UTF-8 → null（不抛异常）', () => {
    for (const bad of ['', '   ', 'abc', 'abcde', 'ab$d', '====', 'W0F1dG9Qcm94!!!',
      '////', null, undefined]) {
      expect(RuleImport.tryBase64Decode(bad), String(bad)).to.equal(null);
    }
  });
});

describe('Rule URL import — classifyRuleContent 自动识别', () => {
  it('GFWList Base64（折行/单行/BOM 前缀）→ 解码为 AutoProxy', () => {
    for (const raw of [GFW_BASE64_WRAPPED, GFW_BASE64, '\uFEFF  ' + GFW_BASE64_WRAPPED]) {
      const c = RuleImport.classifyRuleContent(raw);
      expect(c).to.include({ format: 'autoproxy', decoded: true, encoding: 'base64', sourceFormat: 'gfwlist' });
      expect(c.text).to.equal(GFW_TEXT);
    }
  });

  it('明文 [AutoProxy] 与无头 AutoProxy 均识别为 autoproxy（不 Base64 解码）', () => {
    let c = RuleImport.classifyRuleContent(GFW_TEXT);
    expect(c).to.include({ format: 'autoproxy', decoded: false, encoding: 'identity', sourceFormat: 'autoproxy' });
    expect(c.text).to.equal(GFW_TEXT);

    c = RuleImport.classifyRuleContent('! comment\n||plain.test^\n@@||allow.test^\n|http://plain.test/x\n');
    expect(c).to.include({ format: 'autoproxy', decoded: false, encoding: 'identity', sourceFormat: 'autoproxy' });
  });

  it('Switchy 文本（带/不带 [SwitchyOmega Conditions] 头）识别为 switchy', () => {
    let c = RuleImport.classifyRuleContent('[SwitchyOmega Conditions]\n*.a.test +mine\n');
    expect(c).to.include({ format: 'switchy', decoded: false, encoding: 'identity', sourceFormat: 'switchy' });
    c = RuleImport.classifyRuleContent('*.a.test +mine\nhost.test +direct\n');
    expect(c).to.include({ format: 'switchy', decoded: false, encoding: 'identity', sourceFormat: 'switchy' });
  });

  it('Omega JSON 数组或 {rules:[...]} 识别为 omega', () => {
    for (const doc of [
      [{ conditionType: 'HostWildcardCondition', pattern: '*.a.test', targetName: 'mine' }],
      { rules: [{ condition: { conditionType: 'TrueCondition' }, profileName: 'direct' }] }
    ]) {
      const c = RuleImport.classifyRuleContent(JSON.stringify(doc));
      expect(c).to.include({ format: 'omega', decoded: false, encoding: 'identity', sourceFormat: 'omega' });
      expect(c.text).to.equal(JSON.stringify(doc));
    }
  });

  it('损坏的 Base64 → PARSE_ERROR，不当作规则文本', async () => {
    const corrupt = [
      GFW_BASE64_WRAPPED.slice(0, 400) + '@@@@',
      GFW_BASE64.slice(0, -1),
      'W0F1dG9Qcm94' + '!not-base64!'
    ];
    for (const raw of corrupt) {
      const err = await getError(() => RuleImport.classifyRuleContent(raw));
      expect(err, raw.slice(0, 24)).to.be.instanceOf(Error);
      expect(err.code).to.equal('PARSE_ERROR');
    }
  });

  it('合法 Base64 但解码结果不是 [AutoProxy] 的长文本 / 普通散文 → PARSE_ERROR', async () => {
    const prose = 'this is definitely not an autoproxy list, just plain prose repeated repeated repeated.';
    const blob = Buffer.from(prose, 'utf8').toString('base64');
    expect(blob.length).to.be.at.least(64);
    let err = await getError(() => RuleImport.classifyRuleContent(blob));
    expect(err.code).to.equal('PARSE_ERROR');
    err = await getError(() => RuleImport.classifyRuleContent('hello world, just some prose\nwithout any rules'));
    expect(err.code).to.equal('PARSE_ERROR');
  });

  it('空内容/纯注释 → EMPTY', async () => {
    for (const raw of ['', '   \n\t', '\uFEFF  ', '! only comments\n# hash\n']) {
      const err = await getError(() => RuleImport.classifyRuleContent(raw));
      expect(err, JSON.stringify(raw)).to.be.instanceOf(Error);
      expect(err.code, JSON.stringify(raw)).to.equal('EMPTY');
    }
  });
});

/* ======================================================================== */
/* Pure module: fetchRuleText                                               */
/* ======================================================================== */

describe('Rule URL import — fetchRuleText 下载语义', () => {
  it('GET + credentials omit + manual redirect；流式读取 UTF-8 正文并返回元数据', async () => {
    const body = '[AutoProxy]\n||例子.test^\n';
    const fetchImpl = makeFetch(() => new Response(body, {
      status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }
    }));
    const out = await RuleImport.fetchRuleText(GFW_URL, { fetchImpl });
    expect(out).to.include({
      text: body, url: GFW_URL, requestedUrl: GFW_URL, redirects: 0,
      bytes: Buffer.byteLength(body, 'utf8'), contentType: 'text/plain; charset=utf-8'
    });
    expect(fetchImpl.calls).to.have.length(1);
    expect(fetchImpl.calls[0].url).to.equal(GFW_URL);
    expectFetchInit(fetchImpl.calls[0]);
  });

  it('兼容仅有 arrayBuffer()/text() 的响应对象与普通对象头', async () => {
    const encoded = new TextEncoder().encode('||arr.test^\n');
    const arrayFetch = makeFetch(() => ({
      ok: true, status: 200, headers: { 'Content-Type': 'text/plain' },
      arrayBuffer: async () => encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength)
    }));
    let out = await RuleImport.fetchRuleText(GFW_URL, { fetchImpl: arrayFetch });
    expect(out.text).to.equal('||arr.test^\n');
    expect(out.bytes).to.equal(encoded.length);
    expect(out.contentType).to.equal('text/plain');

    const textFetch = makeFetch(() => ({
      ok: true, status: 200, headers: {},
      text: async () => '||txt.test^\n'
    }));
    out = await RuleImport.fetchRuleText(GFW_URL, { fetchImpl: textFetch });
    expect(out.text).to.equal('||txt.test^\n');
    expect(out.bytes).to.equal(Buffer.byteLength('||txt.test^\n', 'utf8'));
  });

  it('非 https / 非法地址在调用 fetch 之前拒绝', async () => {
    const fetchImpl = makeFetch(() => { throw new Error('must not fetch'); });
    const cases = [
      ['http://fastly.jsdelivr.net/gh/gfwlist/gfwlist/gfwlist.txt', 'UNSUPPORTED_PROTOCOL'],
      ['file:///etc/passwd', 'UNSUPPORTED_PROTOCOL'],
      ['javascript:alert(1)', 'UNSUPPORTED_PROTOCOL'],
      ['data:text/plain,[AutoProxy]', 'UNSUPPORTED_PROTOCOL'],
      ['ftp://example.test/list.txt', 'UNSUPPORTED_PROTOCOL'],
      ['blob:https://example.test/123', 'UNSUPPORTED_PROTOCOL'],
      ['not a url', 'INVALID_URL'],
      ['', 'INVALID_URL'],
      [null, 'INVALID_URL'],
      ['https://user:pass@example.test/list.txt', 'INVALID_URL']
    ];
    for (const [url, code] of cases) {
      const err = await getError(() => RuleImport.fetchRuleText(url, { fetchImpl }));
      expect(err, String(url)).to.be.instanceOf(Error);
      expect(err.code, String(url)).to.equal(code);
    }
    expect(fetchImpl.calls).to.have.length(0);
  });

  it('HTTP 非 2xx → HTTP_ERROR（带 status/url），不读取正文', async () => {
    for (const status of [304, 400, 401, 403, 404, 429, 500, 502, 503]) {
      const fetchImpl = makeFetch(() => new Response(null, { status }));
      const err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
      expect(err, 'HTTP ' + status).to.be.instanceOf(Error);
      expect(err.code, 'HTTP ' + status).to.equal('HTTP_ERROR');
      expect(err.status).to.equal(status);
      expect(err.url).to.equal(GFW_URL);
      expect(err.message).to.contain(String(status));
      expect(fetchImpl.calls).to.have.length(1);
    }
  });

  it('跟随相对/跨域 https 重定向（301/302/303/307/308），每一跳都带安全参数', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const fetchImpl = makeFetch((url) => {
        if (url === GFW_URL) return new Response(null, { status, headers: { location: '/mirror/gfwlist.txt' } });
        if (url === 'https://fastly.jsdelivr.net/mirror/gfwlist.txt') {
          return new Response(null, { status: 302, headers: { location: FINAL_URL } });
        }
        if (url === FINAL_URL) return new Response('||final.test^\n', { status: 200 });
        throw new Error('unexpected url ' + url);
      });
      const out = await RuleImport.fetchRuleText(GFW_URL, { fetchImpl });
      expect(out).to.include({ text: '||final.test^\n', url: FINAL_URL, requestedUrl: GFW_URL, redirects: 2 });
      expect(fetchImpl.calls.map((c) => c.url)).to.deep.equal([
        GFW_URL, 'https://fastly.jsdelivr.net/mirror/gfwlist.txt', FINAL_URL
      ]);
      fetchImpl.calls.forEach(expectFetchInit);
    }
  });

  it('重定向到非 https（http/file/javascript/data）→ UNSUPPORTED_PROTOCOL，且不向该目标发请求', async () => {
    for (const location of ['http://insecure.example.test/list.txt', 'file:///etc/passwd',
      'javascript:alert(1)', 'data:text/plain,[AutoProxy]']) {
      const fetchImpl = makeFetch(() => new Response(null, { status: 302, headers: { location } }));
      const err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
      expect(err, location).to.be.instanceOf(Error);
      expect(err.code, location).to.equal('UNSUPPORTED_PROTOCOL');
      expect(err.protocol).to.match(/:$/);
      expect(fetchImpl.calls).to.have.length(1);
      expect(fetchImpl.calls[0].url).to.equal(GFW_URL);
    }
  });

  it('重定向目标含凭据/畸形 → INVALID_URL；缺少 Location/opaqueredirect → REDIRECT_ERROR', async () => {
    let fetchImpl = makeFetch(() => new Response(null, {
      status: 302, headers: { location: 'https://user:pass@cdn.example.test/list.txt' }
    }));
    let err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('INVALID_URL');
    expect(fetchImpl.calls).to.have.length(1);

    fetchImpl = makeFetch(() => new Response(null, { status: 302, headers: { location: 'http://[::1' } }));
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('INVALID_URL');
    expect(fetchImpl.calls).to.have.length(1);

    fetchImpl = makeFetch(() => new Response(null, { status: 302 }));
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('REDIRECT_ERROR');
    expect(err.message).to.contain('Location');
    expect(fetchImpl.calls).to.have.length(1);

    fetchImpl = makeFetch(() => ({ type: 'opaqueredirect', status: 0, ok: false, headers: new Headers(), body: null }));
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('REDIRECT_ERROR');
    expect(err.message).to.contain('opaqueredirect');
    expect(fetchImpl.calls).to.have.length(1);
  });

  it('重定向跳数：5 跳允许、第 6 跳 TOO_MANY_REDIRECTS；maxRedirects 可收紧', async () => {
    const chain = (redirects) => makeFetch((url, init, callNo) => {
      if (callNo <= redirects) return new Response(null, { status: 302, headers: { location: '/hop' + callNo } });
      return new Response('||ok.test^\n', { status: 200 });
    });

    let fetchImpl = chain(5);
    let out = await RuleImport.fetchRuleText(GFW_URL, { fetchImpl });
    expect(out.redirects).to.equal(5);
    expect(out.url).to.equal('https://fastly.jsdelivr.net/hop5');
    expect(fetchImpl.calls).to.have.length(6);

    fetchImpl = chain(6);
    let err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('TOO_MANY_REDIRECTS');
    expect(err.maxRedirects).to.equal(5);
    expect(err.redirects).to.equal(6);
    expect(fetchImpl.calls).to.have.length(6);

    fetchImpl = chain(1);
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl, maxRedirects: 0 }));
    expect(err.code).to.equal('TOO_MANY_REDIRECTS');
    expect(err.maxRedirects).to.equal(0);
    expect(fetchImpl.calls).to.have.length(1);

    fetchImpl = chain(2);
    out = await RuleImport.fetchRuleText(GFW_URL, { fetchImpl, maxRedirects: 2 });
    expect(out.redirects).to.equal(2);
    expect(fetchImpl.calls).to.have.length(3);

    fetchImpl = chain(3);
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl, maxRedirects: 2 }));
    expect(err.code).to.equal('TOO_MANY_REDIRECTS');
    expect(fetchImpl.calls).to.have.length(3);
  });

  it('超大：默认 10MiB（Content-Length 预检）与自定义流式上限都报 TOO_LARGE', async () => {
    // 默认上限：仅声明超大 Content-Length，不实际分配 10MiB 正文。
    const declared = String(RuleImport.MAX_DOWNLOAD_BYTES + 1);
    let fetchImpl = makeFetch(() => ({
      ok: true, status: 200, headers: new Headers({ 'content-length': declared }),
      text: async () => 'tiny'
    }));
    let err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('TOO_LARGE');
    expect(err.maxBytes).to.equal(RuleImport.MAX_DOWNLOAD_BYTES);
    expect(err.length).to.equal(RuleImport.MAX_DOWNLOAD_BYTES + 1);
    expect(fetchImpl.calls).to.have.length(1);

    // 流式正文：累计超过自定义 maxBytes 立即取消读取。
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('12345'));
        controller.enqueue(new TextEncoder().encode('67890'));
        controller.enqueue(new TextEncoder().encode('abcde'));
      },
      cancel() { cancelled = true; }
    });
    fetchImpl = makeFetch(() => new Response(stream, { status: 200 }));
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl, maxBytes: 8 }));
    expect(err.code).to.equal('TOO_LARGE');
    expect(err.maxBytes).to.equal(8);
    expect(err.length).to.be.greaterThan(8);
    expect(cancelled).to.equal(true);

    // arrayBuffer()/text() 回退路径同样执行字节上限（UTF-8 多字节按真实字节数）。
    fetchImpl = makeFetch(() => ({
      ok: true, status: 200, headers: {},
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5]).buffer
    }));
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl, maxBytes: 4 }));
    expect(err.code).to.equal('TOO_LARGE');
    expect(err.length).to.equal(5);

    fetchImpl = makeFetch(() => ({ ok: true, status: 200, headers: {}, text: async () => '中文中文' }));
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl, maxBytes: 6 }));
    expect(err.code).to.equal('TOO_LARGE');
    expect(err.length).to.equal(12);
  });

  it('大小边界：恰好等于 maxBytes 允许通过', async () => {
    const fetchImpl = makeFetch(() => new Response('0123456789', { status: 200 }));
    const out = await RuleImport.fetchRuleText(GFW_URL, { fetchImpl, maxBytes: 10 });
    expect(out.text).to.equal('0123456789');
    expect(out.bytes).to.equal(10);
  });

  it('超时：总超时覆盖所有跳数，触发 Abort 并报 TIMEOUT（不等待 15s 默认值）', async () => {
    let seenSignal = null;
    let fetchImpl = makeFetch((url, init) => {
      seenSignal = init.signal;
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('The operation was aborted.');
          e.name = 'AbortError';
          reject(e);
        });
      });
    });
    let started = Date.now();
    let err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl, timeoutMs: 30 }));
    expect(err.code).to.equal('TIMEOUT');
    expect(err.timeoutMs).to.equal(30);
    expect(seenSignal.aborted).to.equal(true);
    expect(fetchImpl.calls).to.have.length(1);
    expect(Date.now() - started).to.be.below(2000);

    // 即使 fetch 实现忽略 abort 信号，计时器本身也会拒绝 TIMEOUT。
    fetchImpl = makeFetch(() => new Promise(() => {}));
    started = Date.now();
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl, timeoutMs: 20 }));
    expect(err.code).to.equal('TIMEOUT');
    expect(Date.now() - started).to.be.below(2000);

    // 同一计时器跨重定向跳数：第一跳成功后第二跳卡住仍按总超时拒绝。
    fetchImpl = makeFetch((url) => {
      if (url === GFW_URL) return new Response(null, { status: 302, headers: { location: FINAL_URL } });
      return new Promise(() => {});
    });
    started = Date.now();
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl, timeoutMs: 30 }));
    expect(err.code).to.equal('TIMEOUT');
    expect(fetchImpl.calls).to.have.length(2);
    expect(Date.now() - started).to.be.below(2000);
  });

  it('网络错误：fetch 拒绝/返回空/正文读取失败 → NETWORK，保留原始 cause', async () => {
    const boom = new TypeError('fetch failed');
    let fetchImpl = makeFetch(() => { throw boom; });
    let err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('NETWORK');
    expect(err.message).to.contain('fetch failed');
    expect(err.cause).to.equal(boom);
    expect(err.url).to.equal(GFW_URL);

    fetchImpl = makeFetch(() => null);
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('NETWORK');

    const readBoom = new Error('stream exploded');
    fetchImpl = makeFetch(() => ({
      ok: true, status: 200, headers: {},
      arrayBuffer: async () => { throw readBoom; }
    }));
    err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('NETWORK');
    expect(err.message).to.contain('stream exploded');
    expect(err.cause).to.equal(readBoom);
  });

  it('200 但正文为空/仅空白或 BOM → EMPTY', async () => {
    for (const body of ['', '   \n\t', '\uFEFF  \n']) {
      let fetchImpl = makeFetch(() => new Response(body, { status: 200 }));
      let err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
      expect(err, JSON.stringify(body)).to.be.instanceOf(Error);
      expect(err.code, JSON.stringify(body)).to.equal('EMPTY');
      expect(err.url).to.equal(GFW_URL);
    }
    const fetchImpl = makeFetch(() => ({ ok: true, status: 200, headers: {}, text: async () => ' \n ' }));
    const err = await getError(() => RuleImport.fetchRuleText(GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('EMPTY');
  });
});

/* ======================================================================== */
/* Options#importRulesFromUrl — conversion & matching                       */
/* ======================================================================== */

describe('Options#importRulesFromUrl — GFWList Base64 → SwitchProfile 规则', () => {
  it('jsDelivr gfwlist.txt 形态：解码、转换 11 条、报告 1 条不可表达、原子写入并 revision 递增', async () => {
    const opts = newOptions();
    await opts.applyProfile('auto switch');
    const beforeRev = opts._options['+auto switch'].revision;
    const beforeSnap = snapshot(opts);
    const fetchImpl = makeFetch(() => new Response(GFW_BASE64_WRAPPED, {
      status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }
    }));

    const result = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' });

    expect(result).to.include({
      added: 11, skipped: 1, duplicates: 0, mode: 'replace', format: 'autoproxy',
      profileName: 'auto switch', total: 12, parsed: 11, unexpressible: 1,
      decoded: true, encoding: 'base64', sourceFormat: 'gfwlist',
      url: GFW_URL, requestedUrl: GFW_URL, redirects: 0,
      bytes: Buffer.byteLength(GFW_BASE64_WRAPPED, 'utf8'),
      contentType: 'text/plain; charset=utf-8',
      defaultTarget: 'mine', exceptionTarget: 'direct'
    });
    expect(result.revision).to.be.a('string').and.not.equal(beforeRev);
    expect(OmegaPac.Revision.compare(result.revision, beforeRev)).to.equal(1);

    // 不可表达的规则不被静默丢弃：逐条带行号/原因/源码报告。
    expect(result.errors).to.have.length(1);
    expect(result.errors[0]).to.include({
      line: 14, reason: 'invalid_condition', code: 'RULE_INVALID_LINE', source: '||bad/path^'
    });
    expect(result.errors[0].message).to.contain('不支持的 AutoProxy 域名模式');

    // 下载语义：一次 GET，credentials omit。
    expect(fetchImpl.calls).to.have.length(1);
    expect(fetchImpl.calls[0].url).to.equal(GFW_URL);
    expectFetchInit(fetchImpl.calls[0]);

    const stored = opts._options['+auto switch'];
    expect(stored.defaultProfileName).to.equal('direct');
    expect(stored.revision).to.equal(result.revision);
    expect(summarizeStored(stored.rules)).to.deep.equal(EXPECTED_GFW_RULES);
    expect(opts._storage._items['+auto switch'].rules).to.have.length(11);
    expect(opts._storage._items['+auto switch'].revision).to.equal(result.revision);
    expect(snapshot(opts)).to.not.equal(beforeSnap);
    // replace 语义：旧规则 *.example.com +mine 已被整批替换。
    expect(JSON.stringify(stored.rules)).to.not.contain('*.example.com');

    // 用真实 OmegaPac 匹配器验证关键规则（HostWildcard/UrlWildcard/UrlRegex/Keyword/@@ 例外）。
    let m = matchInfo(stored, 'https://www.google.com/search?q=1');
    expect(m).to.include({ matched: true, profileName: 'mine' });
    expect(m.condition).to.deep.equal({ conditionType: 'HostWildcardCondition', pattern: '*.google.com' });
    expect(matchInfo(stored, 'https://google.com/')).to.include({ matched: true, profileName: 'mine' });
    expect(matchInfo(stored, 'https://mail.google.com/')).to.include({ matched: true, profileName: 'mine' });
    expect(matchInfo(stored, 'https://www.google.com.evil.test/')).to.include({ matched: false });
    m = matchInfo(stored, 'https://www.youtube.com/watch?v=abc');
    expect(m).to.include({ matched: true, profileName: 'mine' });
    expect(m.condition.pattern).to.equal('*.youtube.com');
    m = matchInfo(stored, 'https://ads.example/banner.js');
    expect(m).to.include({ matched: true, profileName: 'mine' });
    expect(m.condition.pattern).to.equal('*.ads.example');

    // @@ 例外优先命中并落到 profile 默认代理 direct（bypass 语义）。
    m = matchInfo(stored, 'https://example.cn/path');
    expect(m).to.include({ matched: true, profileName: 'direct' });
    expect(m.condition).to.deep.equal({ conditionType: 'HostWildcardCondition', pattern: '*.example.cn' });
    m = matchInfo(stored, 'http://direct.example/allow/page');
    expect(m).to.include({ matched: true, profileName: 'direct' });
    expect(m.condition).to.deep.equal({ conditionType: 'UrlWildcardCondition', pattern: 'http://direct.example/allow*' });
    m = matchInfo(stored, 'http://direct.example/other');
    expect(m).to.include({ matched: false, profileName: 'direct' });

    // URL 前缀（仅 http 前缀匹配同协议同前缀；https 不命中）。
    m = matchInfo(stored, 'http://prefix.example/path/more');
    expect(m).to.include({ matched: true, profileName: 'mine' });
    expect(m.condition).to.deep.equal({ conditionType: 'UrlWildcardCondition', pattern: 'http://prefix.example/path*' });
    expect(matchInfo(stored, 'https://prefix.example/path/more')).to.include({ matched: false });

    // |url| 精确锚定：只匹配完整 URL。
    m = matchInfo(stored, 'https://exact.example/end');
    expect(m).to.include({ matched: true, profileName: 'mine' });
    expect(m.condition).to.deep.equal({ conditionType: 'UrlWildcardCondition', pattern: 'https://exact.example/end' });
    expect(matchInfo(stored, 'https://exact.example/end/more')).to.include({ matched: false });
    expect(matchInfo(stored, 'https://exact.example/ending')).to.include({ matched: false });

    // 正则 → UrlRegexCondition（去掉 /.../ 定界符，保持现有匹配器语义）。
    m = matchInfo(stored, 'https://regex.example/abc');
    expect(m).to.include({ matched: true, profileName: 'mine' });
    expect(m.condition).to.deep.equal({
      conditionType: 'UrlRegexCondition', pattern: '^https?:\\/\\/regex\\.example\\/[a-z]+'
    });
    expect(matchInfo(stored, 'https://regex.example/123')).to.include({ matched: false });

    // 关键词 → KeywordCondition（现有匹配器仅对 http 生效，语义保持一致）。
    m = matchInfo(stored, 'http://portal.example.org/path/keyword-tracker/x');
    expect(m).to.include({ matched: true, profileName: 'mine' });
    expect(m.condition).to.deep.equal({ conditionType: 'KeywordCondition', pattern: 'keyword-tracker' });
    expect(matchInfo(stored, 'https://portal.example.org/path/keyword-tracker/x')).to.include({ matched: false });

    // 不可表达的规则没有进入规则表；未命中任何规则的 URL 走默认代理。
    expect(JSON.stringify(stored.rules)).to.not.contain('bad/path');
    expect(matchInfo(stored, 'https://unrelated.test/')).to.include({ matched: false, profileName: 'direct' });
  });

  it('明文 AutoProxy：defaultTarget 回落、@@ 例外目标、显式 exceptionTarget 覆盖', async () => {
    const text = [
      '! plaintext AutoProxy fixture',
      '||plain.test^',
      '@@||bypass.test^',
      '|https://exact-url.example/api|',
      '/regex\\.plain\\.test/'
    ].join('\n');
    const fetchImpl = makeFetch(() => new Response(text, { status: 200 }));
    const opts = newOptions();

    let r = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' });
    expect(r).to.include({
      added: 4, skipped: 0, duplicates: 0, mode: 'replace', format: 'autoproxy',
      total: 4, parsed: 4, unexpressible: 0, decoded: false, encoding: 'identity',
      sourceFormat: 'autoproxy', defaultTarget: 'mine', exceptionTarget: 'direct'
    });
    expect(r.errors).to.deep.equal([]);
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.bypass.test', targetName: 'direct', note: '' },
      { conditionType: 'HostWildcardCondition', pattern: '*.plain.test', targetName: 'mine', note: '' },
      { conditionType: 'UrlWildcardCondition', pattern: 'https://exact-url.example/api', targetName: 'mine', note: '' },
      { conditionType: 'UrlRegexCondition', pattern: 'regex\\.plain\\.test', targetName: 'mine', note: '' }
    ]);
    let stored = opts._options['+auto switch'];
    let m = matchInfo(stored, 'https://bypass.test/x');
    expect(m).to.include({ matched: true, profileName: 'direct' });
    expect(m.condition.pattern).to.equal('*.bypass.test');
    expect(matchInfo(stored, 'https://sub.plain.test/x')).to.include({ matched: true, profileName: 'mine' });
    // |url| 精确锚定：只有完整 URL 命中 UrlWildcard；其它 URL 回落到默认代理。
    m = matchInfo(stored, 'https://exact-url.example/api');
    expect(m).to.include({ matched: true, profileName: 'mine' });
    expect(m.condition).to.deep.equal({ conditionType: 'UrlWildcardCondition', pattern: 'https://exact-url.example/api' });
    expect(matchInfo(stored, 'https://exact-url.example/api/v1')).to.include({ matched: false, profileName: 'direct' });
    // 正则去掉 /.../ 定界符后直接匹配完整请求 URL。
    m = matchInfo(stored, 'http://cdn.test/regex.plain.test/x');
    expect(m).to.include({ matched: true, profileName: 'mine' });
    expect(m.condition).to.deep.equal({ conditionType: 'UrlRegexCondition', pattern: 'regex\\.plain\\.test' });

    // 用户显式指定目标与例外目标：普通规则 → other，@@ 例外 → mine。
    r = await opts.importRulesFromUrl('auto switch', GFW_URL, {
      fetchImpl, defaultTarget: 'other', exceptionTarget: 'mine'
    });
    expect(r).to.include({
      added: 4, defaultTarget: 'other', exceptionTarget: 'mine', format: 'autoproxy'
    });
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.bypass.test', targetName: 'mine', note: '' },
      { conditionType: 'HostWildcardCondition', pattern: '*.plain.test', targetName: 'other', note: '' },
      { conditionType: 'UrlWildcardCondition', pattern: 'https://exact-url.example/api', targetName: 'other', note: '' },
      { conditionType: 'UrlRegexCondition', pattern: 'regex\\.plain\\.test', targetName: 'other', note: '' }
    ]);

    // 未指定 defaultTarget/exceptionTarget：全部回落到 profile.defaultProfileName。
    r = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl });
    expect(r).to.include({ added: 4, defaultTarget: 'direct', exceptionTarget: 'direct' });
    expect(summarizeStored(opts._options['+auto switch'].rules).map((x) => x.targetName))
      .to.deep.equal(['direct', 'direct', 'direct', 'direct']);

    // profile 默认代理不是 direct 时同样生效（normal 与 @@ 都默认落到 other）。
    const custom = newOptions({
      '+auto switch': {
        name: 'auto switch', profileType: 'SwitchProfile', rules: [], defaultProfileName: 'other'
      }
    });
    r = await custom.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl });
    expect(r).to.include({ added: 4, defaultTarget: 'other', exceptionTarget: 'other' });
    expect(summarizeStored(custom._options['+auto switch'].rules).map((x) => x.targetName))
      .to.deep.equal(['other', 'other', 'other', 'other']);
  });
});

/* ======================================================================== */
/* Options#importRulesFromUrl — Switchy / Omega JSON                        */
/* ======================================================================== */

describe('Options#importRulesFromUrl — Switchy 文本与 Omega JSON 继续走 importSwitchRules', () => {
  it('Switchy 文本 URL：全部条件与备注原样落库，目标引用照常校验', async () => {
    const text = [
      '[SwitchyOmega Conditions]',
      '@note from url',
      '*.switchy.test +mine',
      'KeywordCondition: promo +other',
      'HostRegexCondition: ^ad\\d+\\.tracker\\.test$ +proxy b'
    ].join('\n');
    const fetchImpl = makeFetch(() => new Response(text, { status: 200, headers: { 'content-type': 'text/plain' } }));
    const opts = newOptions();
    await opts.applyProfile('auto switch');
    const beforeRev = opts._options['+auto switch'].revision;

    const r = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl });

    expect(r).to.include({
      added: 3, skipped: 0, duplicates: 0, mode: 'replace', format: 'switchy',
      total: 3, parsed: 3, unexpressible: 0, decoded: false, encoding: 'identity',
      sourceFormat: 'switchy', profileName: 'auto switch'
    });
    expect(r.errors).to.deep.equal([]);
    expect(r).to.not.have.property('exceptionTarget');
    expect(OmegaPac.Revision.compare(r.revision, beforeRev)).to.equal(1);
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.switchy.test', targetName: 'mine', note: 'from url' },
      { conditionType: 'KeywordCondition', pattern: 'promo', targetName: 'other', note: '' },
      { conditionType: 'HostRegexCondition', pattern: '^ad\\d+\\.tracker\\.test$', targetName: 'proxy b', note: '' }
    ]);
    const stored = opts._options['+auto switch'];
    const mHost = matchInfo(stored, 'https://a.switchy.test/');
    expect(mHost).to.include({ matched: true, profileName: 'mine' });
    expect(mHost.condition).to.deep.equal({ conditionType: 'HostWildcardCondition', pattern: '*.switchy.test' });
    const mKeyword = matchInfo(stored, 'http://site.test/promo');
    expect(mKeyword).to.include({ matched: true, profileName: 'other' });
    expect(mKeyword.condition).to.deep.equal({ conditionType: 'KeywordCondition', pattern: 'promo' });
    // HostRegex 命中未被前面通配符覆盖的主机。
    const mRegex = matchInfo(stored, 'https://ad12.tracker.test/');
    expect(mRegex).to.include({ matched: true, profileName: 'proxy b' });
    expect(mRegex.condition).to.deep.equal({ conditionType: 'HostRegexCondition', pattern: '^ad\\d+\\.tracker\\.test$' });
    expect(matchInfo(stored, 'https://ad.tracker.test/')).to.include({ matched: false, profileName: 'direct' });

    // 无 [SwitchyOmega Conditions] 头的纯文本规则行同样自动识别为 switchy。
    const plain = makeFetch(() => new Response('*.plainurl.test +mine\n', { status: 200 }));
    const r2 = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl: plain });
    expect(r2).to.include({ added: 1, format: 'switchy', sourceFormat: 'switchy', total: 1, parsed: 1 });
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.plainurl.test', targetName: 'mine', note: '' }
    ]);
  });

  it('Omega JSON URL：存储形态/简写形态均解析，备注保留，真实匹配生效', async () => {
    const doc = [
      { condition: { conditionType: 'HostWildcardCondition', pattern: '*.sub.omega.test' }, profileName: 'other', note: 'from omega' },
      { conditionType: 'UrlWildcardCondition', pattern: 'https://api.omega.test/*', targetName: 'mine' }
    ];
    const fetchImpl = makeFetch(() => new Response(JSON.stringify(doc), {
      status: 200, headers: { 'content-type': 'application/json' }
    }));
    const opts = newOptions();

    const r = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl });

    expect(r).to.include({
      added: 2, skipped: 0, duplicates: 0, mode: 'replace', format: 'omega',
      total: 2, parsed: 2, unexpressible: 0, decoded: false, encoding: 'identity',
      sourceFormat: 'omega', profileName: 'auto switch'
    });
    expect(r.errors).to.deep.equal([]);
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.sub.omega.test', targetName: 'other', note: 'from omega' },
      { conditionType: 'UrlWildcardCondition', pattern: 'https://api.omega.test/*', targetName: 'mine', note: '' }
    ]);
    const stored = opts._options['+auto switch'];
    const m = matchInfo(stored, 'https://x.sub.omega.test/');
    expect(m).to.include({ matched: true, profileName: 'other' });
    expect(m.condition.pattern).to.equal('*.sub.omega.test');
    expect(matchInfo(stored, 'https://api.omega.test/v1')).to.include({ matched: true, profileName: 'mine' });
    expect(matchInfo(stored, 'https://api.omega.test.evil/v1')).to.include({ matched: false });

    // {rules:[...]} 形态与顶层数组等价（经同一 parseOmegaJson 路径）。
    const objFetch = makeFetch(() => new Response(JSON.stringify({ rules: doc }), { status: 200 }));
    const r2 = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl: objFetch, mode: 'replace' });
    expect(r2).to.include({ added: 2, format: 'omega', sourceFormat: 'omega' });
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.sub.omega.test', targetName: 'other', note: 'from omega' },
      { conditionType: 'UrlWildcardCondition', pattern: 'https://api.omega.test/*', targetName: 'mine', note: '' }
    ]);
  });
});

/* ======================================================================== */
/* Options#importRulesFromUrl — errors, redirects, atomicity                */
/* ======================================================================== */

describe('Options#importRulesFromUrl — 下载错误、重定向与原子性', () => {
  it('profile 必须存在且为 SwitchProfile；非 https 在下载前拒绝，均不改动状态', async () => {
    const opts = newOptions();
    const before = snapshot(opts);
    const fetchImpl = makeFetch(() => { throw new Error('must not fetch'); });

    let err = await getError(() => opts.importRulesFromUrl('ghost', GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('UNKNOWN_PROFILE');
    expect(err.name).to.equal('UNKNOWN_PROFILE');
    err = await getError(() => opts.importRulesFromUrl('mine', GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('NOT_SWITCH_PROFILE');
    err = await getError(() => opts.importRulesFromUrl('virt', GFW_URL, { fetchImpl }));
    expect(err.code).to.equal('NOT_SWITCH_PROFILE');

    const cases = [
      ['http://fastly.jsdelivr.net/gh/gfwlist/gfwlist/gfwlist.txt', 'UNSUPPORTED_PROTOCOL'],
      ['file:///etc/passwd', 'UNSUPPORTED_PROTOCOL'],
      ['javascript:alert(1)', 'UNSUPPORTED_PROTOCOL'],
      ['data:text/plain,[AutoProxy]', 'UNSUPPORTED_PROTOCOL'],
      ['ftp://example.test/gfwlist.txt', 'UNSUPPORTED_PROTOCOL'],
      ['not a url', 'INVALID_URL'],
      ['', 'INVALID_URL'],
      [null, 'INVALID_URL'],
      ['https://user:pass@example.test/gfwlist.txt', 'INVALID_URL']
    ];
    for (const [url, code] of cases) {
      err = await getError(() => opts.importRulesFromUrl('auto switch', url, { fetchImpl }));
      expect(err, String(url)).to.be.instanceOf(Error);
      expect(err.code, String(url)).to.equal(code);
    }
    expect(fetchImpl.calls).to.have.length(0);
    expect(snapshot(opts)).to.equal(before);
  });

  it('跟随 https 重定向后成功导入，结果带 requestedUrl/url/redirects', async () => {
    const opts = newOptions();
    const fetchImpl = makeFetch((url) => {
      if (url === GFW_URL) return new Response(null, { status: 302, headers: { location: FINAL_URL } });
      if (url === FINAL_URL) return new Response(GFW_BASE64_WRAPPED, { status: 200 });
      throw new Error('unexpected url ' + url);
    });
    const r = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' });
    expect(r).to.include({
      added: 11, skipped: 1, unexpressible: 1, total: 12, parsed: 11,
      sourceFormat: 'gfwlist', decoded: true, encoding: 'base64',
      requestedUrl: GFW_URL, url: FINAL_URL, redirects: 1, defaultTarget: 'mine', exceptionTarget: 'direct'
    });
    expect(fetchImpl.calls.map((c) => c.url)).to.deep.equal([GFW_URL, FINAL_URL]);
    fetchImpl.calls.forEach(expectFetchInit);
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal(EXPECTED_GFW_RULES);
  });

  it('重定向到 http 不转发：UNSUPPORTED_PROTOCOL，仅请求原始 https 地址一次', async () => {
    const opts = newOptions();
    const fetchImpl = makeFetch(() => new Response(null, {
      status: 302, headers: { location: 'http://insecure.example.test/gfwlist.txt' }
    }));
    const err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }),
      'UNSUPPORTED_PROTOCOL');
    expect(err.protocol).to.equal('http:');
    expect(fetchImpl.calls).to.have.length(1);
    expect(fetchImpl.calls[0].url).to.equal(GFW_URL);
  });

  it('重定向超过 5 跳：TOO_MANY_REDIRECTS，不写入', async () => {
    const opts = newOptions();
    const fetchImpl = makeFetch((url, init, callNo) => new Response(null, {
      status: 302, headers: { location: '/hop' + callNo }
    }));
    const err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }),
      'TOO_MANY_REDIRECTS');
    expect(err.maxRedirects).to.equal(5);
    expect(fetchImpl.calls).to.have.length(6);
  });

  it('HTTP 404 → HTTP_ERROR（带 status/url），profile/存储/revision 原样', async () => {
    const opts = newOptions();
    const fetchImpl = makeFetch(() => new Response('not found', { status: 404, statusText: 'Not Found' }));
    const err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }),
      'HTTP_ERROR');
    expect(err.status).to.equal(404);
    expect(err.url).to.equal(GFW_URL);
    expect(err.message).to.contain('404');
    expect(fetchImpl.calls).to.have.length(1);
  });

  it('响应超过 maxBytes → TOO_LARGE，不解析也不写入', async () => {
    const opts = newOptions();
    const fetchImpl = makeFetch(() => new Response(GFW_BASE64_WRAPPED, { status: 200 }));
    const err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine', maxBytes: 64 }),
      'TOO_LARGE');
    expect(err.maxBytes).to.equal(64);
    expect(err.length).to.be.greaterThan(64);
  });

  it('超时 → TIMEOUT，中止请求且不写入', async () => {
    const opts = newOptions();
    let signal = null;
    const fetchImpl = makeFetch((url, init) => {
      signal = init.signal;
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    });
    const started = Date.now();
    const err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine', timeoutMs: 30 }),
      'TIMEOUT');
    expect(err.timeoutMs).to.equal(30);
    expect(signal.aborted).to.equal(true);
    expect(Date.now() - started).to.be.below(2000);
    expect(fetchImpl.calls).to.have.length(1);
  });

  it('网络失败 → NETWORK，不写入', async () => {
    const opts = newOptions();
    const fetchImpl = makeFetch(() => { throw new TypeError('fetch failed'); });
    const err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }),
      'NETWORK');
    expect(err.message).to.contain('fetch failed');
    expect(err.url).to.equal(GFW_URL);
    expect(fetchImpl.calls).to.have.length(1);
  });

  it('空响应 → EMPTY；[AutoProxy] 只有注释无规则 → EMPTY（保留 causeCode）', async () => {
    const opts = newOptions();
    let fetchImpl = makeFetch(() => new Response(' \r\n\t ', { status: 200 }));
    let err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }), 'EMPTY');
    expect(err.url).to.equal(GFW_URL);

    fetchImpl = makeFetch(() => new Response('[AutoProxy]\n! only comments\n', { status: 200 }));
    err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }), 'EMPTY');
    expect(err.causeCode).to.equal('RULE_EMPTY');
  });

  it('损坏的 Base64 / 非规则内容 → PARSE_ERROR，不写入', async () => {
    const opts = newOptions();
    const corrupt = GFW_BASE64_WRAPPED.slice(0, 400) + '@@@@';
    let fetchImpl = makeFetch(() => new Response(corrupt, { status: 200 }));
    let err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }), 'PARSE_ERROR');
    expect(err.message).to.contain('Base64');

    const prose = 'this is definitely not an autoproxy list, just plain prose repeated repeated repeated.';
    const blob = Buffer.from(prose, 'utf8').toString('base64');
    fetchImpl = makeFetch(() => new Response(blob, { status: 200 }));
    err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }), 'PARSE_ERROR');
    expect(err.message).to.contain('无法识别');
  });

  it('Omega 非法 JSON → PARSE_ERROR（causeCode=RULE_INVALID_JSON）；全非法 AutoProxy → PARSE_ERROR（RULE_NO_VALID_RULES）', async () => {
    const opts = newOptions();
    let fetchImpl = makeFetch(() => new Response('[not valid json', { status: 200 }));
    let err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }), 'PARSE_ERROR');
    expect(err.causeCode).to.equal('RULE_INVALID_JSON');
    expect(err.message).to.contain('JSON');
    expect(err.name).to.equal('PARSE_ERROR');

    fetchImpl = makeFetch(() => new Response('||bad/path^\n@@||also/bad^\n', { status: 200 }));
    err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' }), 'PARSE_ERROR');
    expect(err.causeCode).to.equal('RULE_NO_VALID_RULES');
    expect(err.errors).to.have.length(2);
    expect(err.errors.map((e) => e.line)).to.deep.equal([1, 2]);
    expect(err.errors.every((e) => e.reason === 'invalid_condition')).to.equal(true);
  });

  it('默认容错：远端列表含无法表达的规则时其余规则照常导入并逐条报告', async () => {
    const opts = newOptions();
    const fetchImpl = makeFetch(() => new Response(GFW_BASE64_WRAPPED, { status: 200 }));
    const r = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'mine' });
    expect(r).to.include({ added: 11, skipped: 1, unexpressible: 1, total: 12, parsed: 11 });
    expect(r.errors[0]).to.include({ line: 14, reason: 'invalid_condition', code: 'RULE_INVALID_LINE' });
  });

  it('严格模式（显式 strict:true）：任一不可表达/非法行整批拒绝，零写入且保留行号明细', async () => {
    const opts = newOptions();
    await opts.applyProfile('auto switch');
    const fetchImpl = makeFetch(() => new Response(GFW_BASE64_WRAPPED, { status: 200 }));
    const err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, {
        fetchImpl, defaultTarget: 'mine', strict: true
      }), 'PARSE_ERROR');
    expect(err.causeCode).to.equal('RULE_INVALID_LINE');
    expect(err.name).to.equal('PARSE_ERROR');
    expect(err.line).to.equal(14);
    expect(err.reason).to.equal('invalid_condition');
    expect(err.errors).to.have.length(1);
    expect(err.errors[0]).to.include({
      line: 14, reason: 'invalid_condition', code: 'RULE_INVALID_LINE', source: '||bad/path^'
    });
    expect(err.message).to.contain('规则导入失败');
    // 原规则 *.example.com 仍在（没有被部分替换）。
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.example.com', targetName: 'mine', note: '' }
    ]);
  });

  it('Switchy 文本默认容错报告未知目标；显式 strict:true 沿用 RULE_UNKNOWN_TARGET 拒绝', async () => {
    const text = '[SwitchyOmega Conditions]\n*.ok.test +mine\n*.bad.test +ghost\n';
    const opts = newOptions();
    const fetchImpl = makeFetch(() => new Response(text, { status: 200 }));
    const r = await opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl });
    expect(r).to.include({
      added: 1, skipped: 1, duplicates: 0, total: 2, parsed: 1, unexpressible: 1, format: 'switchy'
    });
    expect(r.errors).to.have.length(1);
    expect(r.errors[0]).to.include({
      line: 3, reason: 'unknown_target', code: 'RULE_UNKNOWN_TARGET', target: 'ghost'
    });
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.ok.test', targetName: 'mine', note: '' }
    ]);

    const strictOpts = newOptions();
    await strictOpts.applyProfile('auto switch');
    const err = await expectUnchanged(strictOpts,
      () => strictOpts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, strict: true }),
      'RULE_UNKNOWN_TARGET');
    expect(err.line).to.equal(3);
    expect(err.reason).to.equal('unknown_target');
    expect(err.errors).to.have.length(1);
    expect(err.errors[0]).to.include({ code: 'RULE_UNKNOWN_TARGET', target: 'ghost' });
  });

  it('目标引用校验沿用 importSwitchRules：未知 defaultTarget / exceptionTarget → RULE_UNKNOWN_TARGET，零写入', async () => {
    const opts = newOptions();
    const fetchImpl = makeFetch(() => new Response(GFW_BASE64_WRAPPED, { status: 200 }));
    let err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, { fetchImpl, defaultTarget: 'ghost' }),
      'RULE_UNKNOWN_TARGET');
    expect(err.args).to.deep.equal(['ghost']);
    expect(err.message).to.contain('ghost');

    err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, {
        fetchImpl, defaultTarget: 'mine', exceptionTarget: 'ghost-ex'
      }), 'RULE_UNKNOWN_TARGET');
    expect(err.args).to.deep.equal(['ghost-ex']);
    expect(err.message).to.contain('ghost-ex');
    expect(fetchImpl.calls).to.have.length(2);

    // 无效 mode 也由 importSwitchRules 校验，错误码原样透传。
    err = await expectUnchanged(opts,
      () => opts.importRulesFromUrl('auto switch', GFW_URL, {
        fetchImpl, defaultTarget: 'mine', mode: 'bogus'
      }), 'INVALID_IMPORT_MODE');
    expect(err.message).to.contain('bogus');
  });
});

/* ======================================================================== */
/* Options#importRulesFromUrl — merge / 去重 / revision                     */
/* ======================================================================== */

describe('Options#importRulesFromUrl — merge 模式与 revision', () => {
  it('mode=merge 追加新规则、对既有与批内重复去重；全重复时不写入、revision 不变', async () => {
    const opts = newOptions();
    await opts.applyProfile('auto switch');
    const beforeRev = opts._options['+auto switch'].revision;
    const text = '||example.com^\n||new.test^\n||new.test^\n';
    const fetchImpl = makeFetch(() => new Response(text, { status: 200 }));

    let r = await opts.importRulesFromUrl('auto switch', GFW_URL, {
      fetchImpl, defaultTarget: 'mine', mode: 'merge'
    });
    // total 3：既有规则重复 1（example.com → mine）、批内重复 1（new.test 第二次）、新增 1。
    expect(r).to.include({
      added: 1, skipped: 0, duplicates: 2, mode: 'merge', format: 'autoproxy',
      total: 3, parsed: 2, unexpressible: 0, defaultTarget: 'mine', exceptionTarget: 'direct'
    });
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.example.com', targetName: 'mine', note: '' },
      { conditionType: 'HostWildcardCondition', pattern: '*.new.test', targetName: 'mine', note: '' }
    ]);
    const rev1 = opts._options['+auto switch'].revision;
    expect(r.revision).to.equal(rev1);
    expect(OmegaPac.Revision.compare(rev1, beforeRev)).to.equal(1);
    expect(opts._storage._items['+auto switch'].rules).to.have.length(2);
    expect(opts._storage._items['+auto switch'].revision).to.equal(rev1);

    // 再导入同一批：全部重复（批内 1 + 既有 2），不写存储、不推进 revision。
    const snap1 = snapshot(opts);
    r = await opts.importRulesFromUrl('auto switch', GFW_URL, {
      fetchImpl, defaultTarget: 'mine', mode: 'merge'
    });
    expect(r).to.include({ added: 0, skipped: 0, duplicates: 3, mode: 'merge', revision: rev1 });
    expect(opts._options['+auto switch'].revision).to.equal(rev1);
    expect(snapshot(opts)).to.equal(snap1);
    expect(opts._storage._items['+auto switch'].rules).to.have.length(2);

    // replace（默认）则整批替换，仅保留源列表中的规则。
    r = await opts.importRulesFromUrl('auto switch', GFW_URL, {
      fetchImpl, defaultTarget: 'mine', mode: 'replace'
    });
    expect(r).to.include({ added: 2, skipped: 0, duplicates: 1, mode: 'replace' });
    expect(summarizeStored(opts._options['+auto switch'].rules)).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: '*.example.com', targetName: 'mine', note: '' },
      { conditionType: 'HostWildcardCondition', pattern: '*.new.test', targetName: 'mine', note: '' }
    ]);
    expect(OmegaPac.Revision.compare(opts._options['+auto switch'].revision, rev1)).to.equal(1);
  });
});
