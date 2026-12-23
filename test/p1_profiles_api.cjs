'use strict';
// P1 数据层 API：
//   P1-ZO-02 SwitchProfile 规则补齐（updateSwitchRule）
//   P1-ZO-03 条件类型补齐（True/False、`|` 多模式、getSwitchConditionTypes）
//   P1-ZO-05 FixedProfile：https scheme、按协议分设 proxyForHttp/Https/Ftp、按协议凭据
//   P1-ZO-06 renameProfile/replaceRef 引用改写（含 siteProxyRules）与 color
//   P1-ZO-15 VirtualProfile 默认目标
//   P1-ZO-16 单 profile 导出/导入、exportRuleList 薄封装
const { expect } = require('chai');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');
const OmegaPac = require('omega-pac');

const getError = async (fn) => {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
};

const fixedWithBranches = () => Object.assign(
  {
    name: 'mine', profileType: 'FixedProfile', color: '#7fb2f0',
    fallbackProxy: { scheme: 'http', host: '1.2.3.4', port: 8080 },
    bypassList: [{ conditionType: 'BypassCondition', pattern: 'localhost' }]
  },
  {
    proxyForHttp: { scheme: 'http', host: 'h.test', port: 3128 },
    proxyForHttps: { scheme: 'http', host: 's.test', port: 443 },
    proxyForFtp: { scheme: 'socks5', host: 'f.test', port: 1080 },
    auth: {
      fallbackProxy: { username: 'u0', password: 'p0' },
      proxyForHttp: { username: 'u1', password: 'p1' },
      proxyForHttps: { username: 'u2', password: 'p2' },
      proxyForFtp: { username: 'u3', password: 'p3' },
      all: { username: 'ua', password: 'pa' }
    }
  }
);

const baseOptions = () => ({
  '+direct': { name: 'direct', profileType: 'DirectProfile', builtin: true },
  '+system': { name: 'system', profileType: 'SystemProfile', builtin: true },
  '+mine': {
    name: 'mine', profileType: 'FixedProfile', color: '#7fb2f0',
    fallbackProxy: { scheme: 'http', host: '1.2.3.4', port: 8080 },
    bypassList: [{ conditionType: 'BypassCondition', pattern: 'localhost' }]
  },
  '+auto switch': {
    name: 'auto switch', profileType: 'SwitchProfile', color: '#99dd99',
    rules: [
      { condition: { conditionType: 'HostWildcardCondition', pattern: '*.example.com' }, profileName: 'mine' }
    ],
    defaultProfileName: 'direct'
  },
  siteProxyRules: []
});

const newOptions = (options = {}) => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = Object.assign(baseOptions(), options);
  return opts;
};

describe('P1-ZO-03 条件类型补齐', () => {
  it('getSwitchConditionTypes 返回 12 种类型，仅恒真/恒假允许空模式', () => {
    const types = newOptions().getSwitchConditionTypes();
    expect(types).to.have.length(12);
    const byType = {};
    for (const t of types) { byType[t.conditionType] = t; }
    expect(Object.keys(byType)).to.have.members([
      'HostWildcardCondition', 'UrlWildcardCondition', 'HostRegexCondition', 'UrlRegexCondition',
      'KeywordCondition', 'BypassCondition', 'IpCondition', 'HostLevelsCondition',
      'WeekdayCondition', 'TimeCondition', 'TrueCondition', 'FalseCondition'
    ]);
    for (const t of types) {
      expect(t.allowEmpty, t.conditionType).to.equal(t.conditionType === 'TrueCondition' || t.conditionType === 'FalseCondition');
    }
  });

  it('TrueCondition 允许空模式并保存为无 pattern 的恒真条件', async () => {
    const opts = newOptions();
    const res = await opts.addSwitchRule('auto switch', 'TrueCondition', '', 'direct');
    expect(res.index).to.equal(1);
    expect(res.conditionType).to.equal('TrueCondition');
    expect(res.pattern).to.equal('');
    expect(res.profileName).to.equal('direct');
    expect(res.text).to.be.a('string').and.not.equal('');
    const rule = opts._options['+auto switch'].rules[res.index];
    expect(rule.condition).to.deep.equal({ conditionType: 'TrueCondition' });
    expect(rule.profileName).to.equal('direct');
    expect(opts._storage._items['+auto switch'].rules).to.have.length(2);
  });

  it('FalseCondition 允许空模式且只保留条件类型', async () => {
    const opts = newOptions();
    const res = await opts.addSwitchRule('auto switch', 'FalseCondition', '   ', 'mine');
    expect(res.conditionType).to.equal('FalseCondition');
    expect(res.pattern).to.equal('');
    const rule = opts._options['+auto switch'].rules[res.index];
    expect(rule.condition).to.deep.equal({ conditionType: 'FalseCondition' });
  });

  it('恒真/恒假以外的条件类型仍拒绝空模式', async () => {
    const opts = newOptions();
    const strict = ['HostWildcardCondition', 'UrlWildcardCondition', 'HostRegexCondition', 'UrlRegexCondition',
      'KeywordCondition', 'BypassCondition', 'IpCondition', 'HostLevelsCondition', 'WeekdayCondition', 'TimeCondition'];
    for (const type of strict) {
      const err = await getError(() => opts.addSwitchRule('auto switch', type, '  ', 'direct'));
      expect(err, type).to.be.an('error');
    }
    expect(opts._options['+auto switch'].rules).to.have.length(1);
  });

  it('HostWildcard/UrlWildcard 支持 | 分隔多模式并规整空白', async () => {
    const opts = newOptions();
    const host = await opts.addSwitchRule('auto switch', 'HostWildcardCondition', ' *.a.com |  *.b.com || *.c.com ', 'mine');
    expect(host.pattern).to.equal('*.a.com|*.b.com|*.c.com');
    expect(opts._options['+auto switch'].rules[host.index].condition.pattern).to.equal('*.a.com|*.b.com|*.c.com');
    const url = await opts.addSwitchRule('auto switch', 'UrlWildcardCondition', ' http://a.test/* | https://b.test/* ', 'direct');
    expect(url.pattern).to.equal('http://a.test/*|https://b.test/*');
    const onlyEmpty = await getError(() => opts.addSwitchRule('auto switch', 'HostWildcardCondition', ' | | ', 'direct'));
    expect(onlyEmpty).to.be.an('error');
  });

  it('HostRegex/UrlRegex 中的 | 是正则分支，不被拆分', async () => {
    const opts = newOptions();
    const res = await opts.addSwitchRule('auto switch', 'HostRegexCondition', '^a\\.com$|^b\\.com$', 'direct');
    expect(res.pattern).to.equal('^a\\.com$|^b\\.com$');
    expect(opts._options['+auto switch'].rules[res.index].condition).to.deep.equal({
      conditionType: 'HostRegexCondition', pattern: '^a\\.com$|^b\\.com$'
    });
  });
});

describe('P1-ZO-02 SwitchProfile 规则编辑', () => {
  it('addProfile 创建 SwitchProfile 时补齐默认字段', async () => {
    const opts = newOptions();
    await opts.addProfile({ name: 'auto2', profileType: 'SwitchProfile' });
    const p = opts._options['+auto2'];
    expect(p.defaultProfileName).to.equal('direct');
    expect(p.rules).to.deep.equal([]);
    expect(opts._storage._items['+auto2'].defaultProfileName).to.equal('direct');
  });

  it('addSwitchRule 返回条件类型/模式/目标等完整字段', async () => {
    const opts = newOptions();
    const res = await opts.addSwitchRule('auto switch', 'KeywordCondition', ' ads ', 'mine');
    expect(res.index).to.equal(1);
    expect(res.conditionType).to.equal('KeywordCondition');
    expect(res.pattern).to.equal('ads');
    expect(res.profileName).to.equal('mine');
    expect(res.text).to.contain('Keyword');
    expect(res.text).to.contain('ads');
  });

  it('updateSwitchRule 按位置参数改条件与目标并持久化', async () => {
    const opts = newOptions();
    const before = opts._options['+auto switch'].revision;
    const res = await opts.updateSwitchRule('auto switch', 0, 'HostWildcardCondition', '*.changed.com', 'mine');
    expect(res.index).to.equal(0);
    expect(res.conditionType).to.equal('HostWildcardCondition');
    expect(res.pattern).to.equal('*.changed.com');
    expect(res.profileName).to.equal('mine');
    const rule = opts._options['+auto switch'].rules[0];
    expect(rule.condition).to.deep.equal({ conditionType: 'HostWildcardCondition', pattern: '*.changed.com' });
    expect(rule.profileName).to.equal('mine');
    expect(opts._options['+auto switch'].revision).to.not.equal(before);
    expect(opts._storage._items['+auto switch'].rules[0].condition.pattern).to.equal('*.changed.com');
  });

  it('updateSwitchRule 支持对象字段：只改目标时保留条件', async () => {
    const opts = newOptions();
    const res = await opts.updateSwitchRule('auto switch', 0, { targetName: 'direct' });
    expect(res.conditionType).to.equal('HostWildcardCondition');
    expect(res.pattern).to.equal('*.example.com');
    expect(res.profileName).to.equal('direct');
    expect(opts._options['+auto switch'].rules[0].condition.pattern).to.equal('*.example.com');
  });

  it('updateSwitchRule 支持只改模式（沿用原条件类型）', async () => {
    const opts = newOptions();
    const res = await opts.updateSwitchRule('auto switch', 0, { pattern: '*.only.com' });
    expect(res.conditionType).to.equal('HostWildcardCondition');
    expect(res.pattern).to.equal('*.only.com');
    expect(res.profileName).to.equal('mine');
  });

  it('updateSwitchRule 可把规则改为恒真（空模式）', async () => {
    const opts = newOptions();
    const res = await opts.updateSwitchRule('auto switch', 0, 'TrueCondition', '', 'direct');
    expect(res.conditionType).to.equal('TrueCondition');
    expect(res.pattern).to.equal('');
    expect(opts._options['+auto switch'].rules[0].condition).to.deep.equal({ conditionType: 'TrueCondition' });
  });

  it('updateSwitchRule 拒绝越界索引、坏条件与不存在的目标，且不改动原规则', async () => {
    const opts = newOptions();
    const original = JSON.parse(JSON.stringify(opts._options['+auto switch'].rules[0]));
    const cases = [
      [5, 'HostWildcardCondition', 'a', 'direct'],
      [-1, 'HostWildcardCondition', 'a', 'direct'],
      ['x', 'HostWildcardCondition', 'a', 'direct'],
      [0, 'NopeCondition', 'a', 'direct'],
      [0, 'HostWildcardCondition', '', 'direct'],
      [0, 'TimeCondition', '99~1', 'direct'],
      [0, 'HostWildcardCondition', 'a', 'missing']
    ];
    for (const [index, type, pattern, target] of cases) {
      const err = await getError(() => opts.updateSwitchRule('auto switch', index, type, pattern, target));
      expect(err, JSON.stringify([index, type, pattern, target])).to.exist;
      // ProfileNotExistError 继承自 Error（CoffeeScript 1.x 下 instanceof Error 可能为 false），两者都算拒绝。
      expect(err instanceof Error || err instanceof Options.ProfileNotExistError, String(index)).to.equal(true);
    }
    expect(opts._options['+auto switch'].rules[0]).to.deep.equal(original);
  });

  it('updateSwitchRule 拒绝非 SwitchProfile 与不存在的 profile', async () => {
    const opts = newOptions();
    let err = await getError(() => opts.updateSwitchRule('mine', 0, 'HostWildcardCondition', 'a', 'direct'));
    expect(err).to.be.an('error');
    expect(err.message).to.contain('SwitchProfile');
    err = await getError(() => opts.updateSwitchRule('nope', 0, 'HostWildcardCondition', 'a', 'direct'));
    expect(err).to.be.an.instanceof(Options.ProfileNotExistError);
  });
});

describe('P1-ZO-05 FixedProfile 协议与凭据', () => {
  it('支持 https 作为代理端点协议', async () => {
    const opts = newOptions();
    const updated = await opts.updateProfileProxy('mine', { scheme: 'https', host: 'proxy.test', port: 443 }, undefined, {});
    expect(updated.fallbackProxy).to.deep.equal({ scheme: 'https', host: 'proxy.test', port: 443 });
    expect(opts._options['+mine'].fallbackProxy.scheme).to.equal('https');
    expect(opts._storage._items['+mine'].fallbackProxy.host).to.equal('proxy.test');
  });

  it('按协议分设 proxyForHttp/proxyForHttps/proxyForFtp', async () => {
    const opts = newOptions();
    const updated = await opts.updateProfileProxy('mine', { scheme: 'http', host: '1.1.1.1', port: 80 }, undefined, {
      perProtocol: {
        http: { scheme: 'http', host: 'h.test', port: 3128 },
        https: { scheme: 'https', host: 's.test', port: 8443 },
        ftp: { scheme: 'socks5', host: 'f.test', port: 1080 }
      }
    });
    expect(updated.fallbackProxy).to.deep.equal({ scheme: 'http', host: '1.1.1.1', port: 80 });
    expect(updated.proxyForHttp).to.deep.equal({ scheme: 'http', host: 'h.test', port: 3128 });
    expect(updated.proxyForHttps).to.deep.equal({ scheme: 'https', host: 's.test', port: 8443 });
    expect(updated.proxyForFtp).to.deep.equal({ scheme: 'socks5', host: 'f.test', port: 1080 });
    expect(opts._options['+mine'].proxyForHttps.host).to.equal('s.test');
    expect(opts._storage._items['+mine'].proxyForFtp.port).to.equal(1080);
  });

  it('perProtocol 是完整映射：null 或未列出的分支被删除，其遗留凭据一并清理', async () => {
    const opts = newOptions({ '+mine': fixedWithBranches() });
    const updated = await opts.updateProfileProxy('mine', null, undefined, {
      perProtocol: { https: { scheme: 'http', host: 's2.test', port: 8443 }, ftp: null }
    });
    // proxy 省略时保留原 fallbackProxy
    expect(updated.fallbackProxy).to.deep.equal({ scheme: 'http', host: '1.2.3.4', port: 8080 });
    expect(updated.proxyForHttp).to.equal(undefined);
    expect(updated.proxyForHttps).to.deep.equal({ scheme: 'http', host: 's2.test', port: 8443 });
    expect(updated.proxyForFtp).to.equal(undefined);
    expect(updated.auth.proxyForHttp).to.equal(undefined);
    expect(updated.auth.proxyForFtp).to.equal(undefined);
    expect(updated.auth.proxyForHttps).to.deep.equal({ username: 'u2', password: 'p2' });
    expect(updated.auth.all).to.deep.equal({ username: 'ua', password: 'pa' });
    expect(updated.auth.fallbackProxy).to.deep.equal({ username: 'u0', password: 'p0' });
  });

  it('传 extra 但不传 perProtocol/auth 时保留已有分支与凭据', async () => {
    const opts = newOptions({ '+mine': fixedWithBranches() });
    const updated = await opts.updateProfileProxy('mine', { scheme: 'socks5', host: '5.5.5.5', port: 1080 }, undefined, {});
    expect(updated.fallbackProxy).to.deep.equal({ scheme: 'socks5', host: '5.5.5.5', port: 1080 });
    expect(updated.proxyForHttp).to.deep.equal({ scheme: 'http', host: 'h.test', port: 3128 });
    expect(updated.proxyForHttps).to.deep.equal({ scheme: 'http', host: 's.test', port: 443 });
    expect(updated.proxyForFtp).to.deep.equal({ scheme: 'socks5', host: 'f.test', port: 1080 });
    expect(updated.auth.fallbackProxy).to.deep.equal({ username: 'u0', password: 'p0' });
    expect(updated.auth.proxyForHttps).to.deep.equal({ username: 'u2', password: 'p2' });
  });

  it('auth 按协议分支写入凭据，支持协议别名与 fallbackProxy 简写', async () => {
    const opts = newOptions();
    const updated = await opts.updateProfileProxy('mine', { scheme: 'http', host: '1.1.1.1', port: 80 }, undefined, {
      perProtocol: { https: { scheme: 'https', host: 's.test', port: 443 } },
      auth: {
        username: 'main-user', password: 'main-pass',
        https: { username: 'https-user', password: 'https-pass' },
        all: { username: 'any', password: 'anypass' }
      }
    });
    expect(updated.auth.fallbackProxy).to.deep.equal({ username: 'main-user', password: 'main-pass' });
    expect(updated.auth.proxyForHttps).to.deep.equal({ username: 'https-user', password: 'https-pass' });
    expect(updated.auth.all).to.deep.equal({ username: 'any', password: 'anypass' });
    expect(updated.auth.proxyForHttp).to.equal(undefined);
    expect(opts._options['+mine'].auth.all.username).to.equal('any');
  });

  it('只更新传入的凭据键，其余已有凭据保留', async () => {
    const opts = newOptions({ '+mine': fixedWithBranches() });
    const updated = await opts.updateProfileProxy('mine', { scheme: 'http', host: '1.2.3.4', port: 8080 }, undefined, {
      auth: { proxyForHttps: { username: 'new-u', password: 'new-p' } }
    });
    expect(updated.auth.proxyForHttps).to.deep.equal({ username: 'new-u', password: 'new-p' });
    expect(updated.auth.fallbackProxy).to.deep.equal({ username: 'u0', password: 'p0' });
    expect(updated.auth.proxyForHttp).to.deep.equal({ username: 'u1', password: 'p1' });
    expect(updated.auth.proxyForFtp).to.deep.equal({ username: 'u3', password: 'p3' });
    expect(updated.auth.all).to.deep.equal({ username: 'ua', password: 'pa' });
  });

  it('auth 键置 null 删除单个分支凭据，auth:null 清空全部', async () => {
    const opts = newOptions({ '+mine': fixedWithBranches() });
    let updated = await opts.updateProfileProxy('mine', { scheme: 'http', host: '1.2.3.4', port: 8080 }, undefined, { auth: { http: null } });
    expect(updated.auth.proxyForHttp).to.equal(undefined);
    expect(updated.auth.proxyForHttps).to.deep.equal({ username: 'u2', password: 'p2' });
    updated = await opts.updateProfileProxy('mine', { scheme: 'http', host: '1.2.3.4', port: 8080 }, undefined, { auth: null });
    expect(updated.auth).to.equal(undefined);
    expect(opts._options['+mine'].auth).to.equal(undefined);
  });

  it('用户名为空时拒绝带密码的凭据；空用户名空密码视为清除', async () => {
    const opts = newOptions({ '+mine': fixedWithBranches() });
    const err = await getError(() => opts.updateProfileProxy('mine', { scheme: 'http', host: '1.2.3.4', port: 8080 }, undefined, {
      auth: { fallbackProxy: { username: '', password: 'x' } }
    }));
    expect(err).to.be.an('error');
    expect(opts._options['+mine'].auth.fallbackProxy).to.deep.equal({ username: 'u0', password: 'p0' });
    const updated = await opts.updateProfileProxy('mine', { scheme: 'http', host: '1.2.3.4', port: 8080 }, undefined, {
      auth: { fallbackProxy: { username: '', password: '' } }
    });
    expect(updated.auth.fallbackProxy).to.equal(undefined);
    expect(updated.auth.all).to.deep.equal({ username: 'ua', password: 'pa' });
  });

  it('拒绝未知的认证分支与非法 auth 类型', async () => {
    const opts = newOptions();
    let err = await getError(() => opts.updateProfileProxy('mine', { scheme: 'http', host: '1.2.3.4', port: 8080 }, undefined, {
      auth: { socks: { username: 'a', password: 'b' } }
    }));
    expect(err).to.be.an('error');
    err = await getError(() => opts.updateProfileProxy('mine', { scheme: 'http', host: '1.2.3.4', port: 8080 }, undefined, { auth: 'nope' }));
    expect(err).to.be.an('error');
    expect(opts._options['+mine'].auth).to.equal(undefined);
  });

  it('extra.color 校验 #rrggbb 并写入', async () => {
    const opts = newOptions();
    const updated = await opts.updateProfileProxy('mine', { scheme: 'http', host: '1.2.3.4', port: 8080 }, undefined, { color: '#A1B2C3' });
    expect(updated.color).to.equal('#A1B2C3');
    const err = await getError(() => opts.updateProfileProxy('mine', { scheme: 'http', host: '1.2.3.4', port: 8080 }, undefined, { color: 'red' }));
    expect(err).to.be.an('error');
    expect(opts._options['+mine'].color).to.equal('#A1B2C3');
  });

  it('非法的按协议端点被拒绝且不写入任何改动', async () => {
    const opts = newOptions();
    const before = JSON.parse(JSON.stringify(opts._options['+mine']));
    const bads = [
      { http: { scheme: 'ftp', host: 'a', port: 80 } },
      { https: { scheme: 'http', host: '', port: 443 } },
      { ftp: { scheme: 'socks5', host: 'a', port: 0 } },
      { https: { scheme: 'http', host: 'a', port: 99999 } }
    ];
    for (const bad of bads) {
      const err = await getError(() => opts.updateProfileProxy('mine', { scheme: 'socks5', host: '9.9.9.9', port: 1080 }, undefined, { perProtocol: bad }));
      expect(err, JSON.stringify(bad)).to.be.an('error');
    }
    expect(opts._options['+mine']).to.deep.equal(before);
  });

  it('getSiteProxyProfiles 回传按协议分支、凭据、颜色与默认目标', () => {
    const opts = newOptions({
      '+mine': fixedWithBranches(),
      '+virt': { name: 'virt', profileType: 'VirtualProfile', defaultProfileName: 'mine', rules: [], color: '#123456' }
    });
    const byName = {};
    for (const p of opts.getSiteProxyProfiles()) { byName[p.name] = p; }
    const mine = byName['mine'];
    expect(mine.color).to.equal('#7fb2f0');
    expect(mine.proxy).to.deep.equal({ scheme: 'http', host: '1.2.3.4', port: 8080 });
    expect(mine.proxyForHttp).to.deep.equal({ scheme: 'http', host: 'h.test', port: 3128 });
    expect(mine.proxyForHttps).to.deep.equal({ scheme: 'http', host: 's.test', port: 443 });
    expect(mine.proxyForFtp).to.deep.equal({ scheme: 'socks5', host: 'f.test', port: 1080 });
    expect(mine.auth.fallbackProxy).to.deep.equal({ username: 'u0', password: 'p0' });
    expect(mine.auth.all).to.deep.equal({ username: 'ua', password: 'pa' });
    expect(byName['virt'].defaultProfileName).to.equal('mine');
    expect(byName['virt'].color).to.equal('#123456');
    expect(byName['direct'].proxyForHttps).to.equal(null);
    expect(byName['direct'].auth).to.equal(null);
    expect(byName['direct'].defaultProfileName).to.equal(null);
  });
});

describe('P1-ZO-06 renameProfile / replaceRef / color', () => {
  const renameFixture = () => newOptions({
    '-startupProfileName': 'mine',
    '-quickSwitchProfiles': ['direct', 'mine'],
    '+backup': { name: 'backup', profileType: 'FixedProfile', fallbackProxy: { scheme: 'http', host: '2.2.2.2', port: 8080 }, bypassList: [] },
    siteProxyRules: [
      { id: 'a', site: 'a.com', coverSubdomain: false, paths: [], profileName: 'mine' },
      { id: 'b', site: 'b.com', coverSubdomain: false, paths: [], profileName: 'direct' }
    ],
    '+auto2': {
      name: 'auto2', profileType: 'SwitchProfile', defaultProfileName: 'mine',
      rules: [{ condition: { conditionType: 'HostWildcardCondition', pattern: '*.x.com' }, profileName: 'mine' }]
    }
  });

  it('renameProfile 改写站点规则、启动/快速切换、自动切换与虚拟代理中的引用', async () => {
    const opts = renameFixture();
    await opts.renameProfile('mine', 'work');
    expect(opts._options['+mine']).to.equal(undefined);
    expect(opts._options['+work'].name).to.equal('work');
    expect(opts._options['+work'].fallbackProxy.host).to.equal('1.2.3.4');
    expect(opts._options['siteProxyRules'].map(r => r.profileName)).to.deep.equal(['work', 'direct']);
    expect(opts._options['-startupProfileName']).to.equal('work');
    expect(opts._options['-quickSwitchProfiles']).to.deep.equal(['direct', 'work']);
    expect(opts._options['+auto switch'].rules[0].profileName).to.equal('work');
    expect(opts._options['+auto2'].rules[0].profileName).to.equal('work');
    expect(opts._options['+auto2'].defaultProfileName).to.equal('work');
    expect(opts._storage._items['+work'].name).to.equal('work');
    expect(opts._storage._items['siteProxyRules'].map(r => r.profileName)).to.deep.equal(['work', 'direct']);
  });

  it('renameProfile 目标重名时报错包含真实的新名称', async () => {
    const opts = renameFixture();
    const err = await getError(() => opts.renameProfile('mine', 'direct'));
    expect(err).to.be.an('error');
    expect(err.message).to.contain('direct');
    expect(err.message).to.not.contain('undefined');
    expect(opts._options['+mine']).to.exist;
    expect(opts._options['siteProxyRules'][0].profileName).to.equal('mine');
  });

  it('renameProfile 拒绝重命名内置代理与空名称', async () => {
    const opts = renameFixture();
    let err = await getError(() => opts.renameProfile('direct', 'mydirect'));
    expect(err).to.be.an('error');
    err = await getError(() => opts.renameProfile('mine', '   '));
    expect(err).to.be.an('error');
    expect(opts._options['+mine']).to.exist;
  });

  it('缺少 -quickSwitchProfiles / siteProxyRules 时 renameProfile 仍可用', async () => {
    const opts = newOptions();
    await opts.renameProfile('mine', 'work');
    expect(opts._options['+work']).to.exist;
    expect(opts._options['-quickSwitchProfiles']).to.equal(undefined);
    expect(opts._options['+auto switch'].rules[0].profileName).to.equal('work');
  });

  it('renameProfile 同步改写内存中的临时规则引用', async () => {
    const opts = renameFixture();
    opts._currentProfileName = 'direct';
    opts.applyProfile = () => Promise.resolve();
    await opts.addTempRule('tmp.test', 'mine', 1);
    expect(opts._tempProfile.rules[0].profileName).to.equal('mine');
    await opts.renameProfile('mine', 'work');
    expect(opts._tempProfile.rules[0].profileName).to.equal('work');
    expect(opts._tempProfileRules['tmp.test'].profileName).to.equal('work');
    expect(opts._tempProfileRulesByProfile['+work']).to.have.length(1);
    expect(opts._tempProfileRulesByProfile['+mine']).to.equal(undefined);
  });

  it('replaceRef 改写站点规则等全部引用但保留被替换的 profile', async () => {
    const opts = renameFixture();
    await opts.replaceRef('mine', 'backup');
    expect(opts._options['+mine']).to.exist;
    expect(opts._options['siteProxyRules'].map(r => r.profileName)).to.deep.equal(['backup', 'direct']);
    expect(opts._options['-startupProfileName']).to.equal('backup');
    expect(opts._options['-quickSwitchProfiles']).to.deep.equal(['direct', 'backup']);
    expect(opts._options['+auto switch'].rules[0].profileName).to.equal('backup');
    expect(opts._options['+auto2'].defaultProfileName).to.equal('backup');
    expect(opts._options['+auto2'].rules[0].profileName).to.equal('backup');
    expect(opts._options['+direct'].name).to.equal('direct');
  });

  it('setProfileColor 写入合法颜色并持久化', async () => {
    const opts = newOptions();
    const updated = await opts.setProfileColor('mine', '#a1b2c3');
    expect(updated.color).to.equal('#a1b2c3');
    expect(opts._options['+mine'].color).to.equal('#a1b2c3');
    expect(opts._storage._items['+mine'].color).to.equal('#a1b2c3');
  });

  it('setProfileColor 拒绝非法颜色、内置代理与不存在的代理', async () => {
    const opts = newOptions();
    for (const bad of ['red', '#12345', '#1234567', '#gggggg', '', null, 123]) {
      const err = await getError(() => opts.setProfileColor('mine', bad));
      expect(err, String(bad)).to.be.an('error');
    }
    expect(opts._options['+mine'].color).to.equal('#7fb2f0');
    let err = await getError(() => opts.setProfileColor('direct', '#112233'));
    expect(err).to.be.an('error');
    err = await getError(() => opts.setProfileColor('nope', '#112233'));
    expect(err).to.be.an.instanceof(Options.ProfileNotExistError);
  });
});

describe('P1-ZO-15 VirtualProfile', () => {
  it('addProfile 创建 VirtualProfile 时补齐默认字段', async () => {
    const opts = newOptions();
    await opts.addProfile({ name: 'virt', profileType: 'VirtualProfile' });
    const p = opts._options['+virt'];
    expect(p.profileType).to.equal('VirtualProfile');
    expect(p.defaultProfileName).to.equal('direct');
    expect(p.rules).to.deep.equal([]);
    expect(opts._storage._items['+virt'].defaultProfileName).to.equal('direct');
  });

  it('updateProfileVirtual 设置默认目标并持久化（字符串或对象参数）', async () => {
    const opts = newOptions();
    await opts.addProfile({ name: 'virt', profileType: 'VirtualProfile' });
    const before = opts._options['+virt'].revision;
    const updated = await opts.updateProfileVirtual('virt', 'mine');
    expect(updated.defaultProfileName).to.equal('mine');
    expect(opts._options['+virt'].defaultProfileName).to.equal('mine');
    expect(opts._options['+virt'].revision).to.not.equal(before);
    expect(opts._storage._items['+virt'].defaultProfileName).to.equal('mine');
    const again = await opts.updateProfileVirtual('virt', { defaultProfileName: 'auto switch' });
    expect(again.defaultProfileName).to.equal('auto switch');
  });

  it('updateProfileVirtual 拒绝自引用、不存在目标、非 VirtualProfile 与不存在的 profile', async () => {
    const opts = newOptions();
    await opts.addProfile({ name: 'virt', profileType: 'VirtualProfile' });
    let err = await getError(() => opts.updateProfileVirtual('virt', 'virt'));
    expect(err).to.be.an('error');
    err = await getError(() => opts.updateProfileVirtual('virt', 'missing'));
    expect(err).to.be.an.instanceof(Options.ProfileNotExistError);
    err = await getError(() => opts.updateProfileVirtual('mine', 'direct'));
    expect(err).to.be.an('error');
    err = await getError(() => opts.updateProfileVirtual('nope', 'direct'));
    expect(err).to.be.an.instanceof(Options.ProfileNotExistError);
    expect(opts._options['+virt'].defaultProfileName).to.equal('direct');
  });
});

describe('P1-ZO-16 exportProfile / importProfile / exportRuleList', () => {
  it('exportProfile 返回去掉运行时字段的深拷贝', () => {
    const opts = newOptions({
      '+mine': Object.assign(fixedWithBranches(), { revision: 'abc123', lastUpdate: '2026-01-01T00:00:00.000Z' })
    });
    const exported = opts.exportProfile('mine');
    expect(exported.name).to.equal('mine');
    expect(exported.profileType).to.equal('FixedProfile');
    expect(exported.revision).to.equal(undefined);
    expect(exported.lastUpdate).to.equal(undefined);
    expect(exported.fallbackProxy).to.deep.equal({ scheme: 'http', host: '1.2.3.4', port: 8080 });
    expect(exported.proxyForHttps).to.deep.equal({ scheme: 'http', host: 's.test', port: 443 });
    expect(exported.auth.fallbackProxy).to.deep.equal({ username: 'u0', password: 'p0' });
    // 深拷贝：修改导出结果不影响已保存的 profile
    exported.fallbackProxy.host = '6.6.6.6';
    exported.auth.all.username = 'hacked';
    exported.bypassList.push({ conditionType: 'BypassCondition', pattern: 'evil.test' });
    expect(opts._options['+mine'].fallbackProxy.host).to.equal('1.2.3.4');
    expect(opts._options['+mine'].auth.all.username).to.equal('ua');
    expect(opts._options['+mine'].bypassList).to.have.length(1);
    expect(JSON.parse(JSON.stringify(exported)).name).to.equal('mine');
    // 导出不修改存储中的 revision
    expect(opts._options['+mine'].revision).to.equal('abc123');
  });

  it('exportProfile 对 RuleListProfile 去掉生成的 pacScript，对 PacProfile 保留 pacScript', () => {
    const opts = newOptions({
      '+rules': {
        name: 'rules', profileType: 'RuleListProfile', format: 'Switchy',
        defaultProfileName: 'direct', matchProfileName: 'direct', ruleList: '*.a.com',
        revision: 'r1', pacScript: 'function FindProxyForURL(){}'
      },
      '+pac': { name: 'pac', profileType: 'PacProfile', pacScript: 'function FindProxyForURL(url, host) { return "DIRECT"; }', revision: 'r2' }
    });
    const rules = opts.exportProfile('rules');
    expect(rules.ruleList).to.equal('*.a.com');
    expect(rules.pacScript).to.equal(undefined);
    expect(rules.revision).to.equal(undefined);
    const pac = opts.exportProfile('pac');
    expect(pac.pacScript).to.contain('FindProxyForURL');
  });

  it('exportProfile 拒绝内置代理与不存在的代理', () => {
    const opts = newOptions();
    expect(() => opts.exportProfile('direct')).to.throw(/内置代理/);
    expect(() => opts.exportProfile('nope')).to.throw(Options.ProfileNotExistError);
  });

  it('importProfile 接受 JSON 字符串并作为新 profile 保存（自动补默认值）', async () => {
    const opts = newOptions();
    const saved = await opts.importProfile(JSON.stringify({ name: 'imported', profileType: 'SwitchProfile', color: '#336699' }));
    expect(saved.name).to.equal('imported');
    expect(saved.profileType).to.equal('SwitchProfile');
    expect(saved.defaultProfileName).to.equal('direct');
    expect(saved.rules).to.deep.equal([]);
    expect(opts._options['+imported']).to.exist;
    expect(opts._storage._items['+imported'].color).to.equal('#336699');
    expect(opts._options['+imported'].revision).to.be.a('string');
  });

  it('importProfile 用 opts.name 改名导入，不覆盖同名已有 profile', async () => {
    const opts = newOptions();
    const exported = opts.exportProfile('mine');
    const err = await getError(() => opts.importProfile(exported));
    expect(err).to.be.an('error');
    expect(err.message).to.contain('mine');
    expect(opts._options['+mine'].fallbackProxy.host).to.equal('1.2.3.4');
    const copy = await opts.importProfile(JSON.stringify(exported), { name: 'mine copy' });
    expect(copy.name).to.equal('mine copy');
    expect(opts._options['+mine copy'].fallbackProxy.host).to.equal('1.2.3.4');
    expect(opts._options['+mine copy'].bypassList).to.have.length(1);
    expect(opts._options['+mine copy'].revision).to.be.a('string');
  });

  it('importProfile overwrite 覆盖同名自定义 profile，但拒绝覆盖内置代理', async () => {
    const opts = newOptions();
    const exported = opts.exportProfile('mine');
    exported.fallbackProxy = { scheme: 'socks5', host: '7.7.7.7', port: 1080 };
    exported.color = '#000000';
    const replaced = await opts.importProfile(exported, { overwrite: true });
    expect(replaced.fallbackProxy.host).to.equal('7.7.7.7');
    expect(opts._options['+mine'].fallbackProxy.host).to.equal('7.7.7.7');
    expect(opts._options['+mine'].color).to.equal('#000000');
    expect(opts._options['+mine'].revision).to.be.a('string');
    let err = await getError(() => opts.importProfile({ name: 'direct', profileType: 'DirectProfile' }, { overwrite: true }));
    expect(err).to.be.an('error');
    err = await getError(() => opts.importProfile({ name: 'direct', profileType: 'FixedProfile' }, { overwrite: true }));
    expect(err).to.be.an('error');
    expect(err.message).to.contain('内置代理');
  });

  it('importProfile 拒绝坏 JSON、非对象、缺类型或不支持的类型', async () => {
    const opts = newOptions();
    const bads = ['{not json', '[]', 'null', 42, null, [], {}, { name: 'x' },
      { name: 'x', profileType: 'DirectProfile' }, { profileType: 'FixedProfile' }, { name: '   ', profileType: 'FixedProfile' }];
    for (const bad of bads) {
      const err = await getError(() => opts.importProfile(bad));
      expect(err, JSON.stringify(bad)).to.be.an('error');
    }
    expect(Object.keys(opts._options).filter(k => k[0] === '+')).to.deep.equal(['+direct', '+system', '+mine', '+auto switch']);
  });

  it('importProfile 支持 RuleListProfile 并重新生成 pacScript', async () => {
    const opts = newOptions();
    const saved = await opts.importProfile({
      name: 'rules', profileType: 'RuleListProfile', format: 'Switchy',
      defaultProfileName: 'direct', matchProfileName: 'direct', ruleList: '*.a.com\n', pacScript: 'stale'
    });
    expect(saved.ruleList).to.equal('*.a.com\n');
    expect(opts._options['+rules'].pacScript).to.be.a('string').and.not.equal('stale');
    expect(opts.exportProfile('rules').pacScript).to.equal(undefined);
  });

  it('exportRuleList 对 SwitchProfile 调用 Switchy.compose 生成规则文本', async () => {
    const opts = newOptions();
    const text = await opts.exportRuleList('auto switch', { useExclusive: false });
    expect(text).to.be.a('string');
    expect(text).to.contain('*.example.com');
    const direct = OmegaPac.RuleList['Switchy'].compose({
      rules: opts._options['+auto switch'].rules,
      defaultProfileName: opts._options['+auto switch'].defaultProfileName
    }, { useExclusive: false });
    expect(text).to.equal(direct);
    const withResult = await opts.exportRuleList('auto switch', { withResult: true });
    expect(withResult).to.contain('+mine');
    expect(withResult).to.contain('+direct');
    // 不传 opts 时与 compose 默认参数一致
    const defaultText = await opts.exportRuleList('auto switch');
    expect(defaultText).to.equal(OmegaPac.RuleList['Switchy'].compose({
      rules: opts._options['+auto switch'].rules,
      defaultProfileName: opts._options['+auto switch'].defaultProfileName
    }));
  });

  it('exportRuleList 对 VirtualProfile 同样可用，对 RuleListProfile 原样返回 ruleList', async () => {
    const opts = newOptions({
      '+virt': { name: 'virt', profileType: 'VirtualProfile', defaultProfileName: 'mine', rules: [], color: '#123456' },
      '+rules': {
        name: 'rules', profileType: 'RuleListProfile', format: 'Switchy',
        defaultProfileName: 'direct', matchProfileName: 'direct', ruleList: '*.a.com\n'
      }
    });
    const virtText = await opts.exportRuleList('virt', { useExclusive: false });
    expect(virtText).to.be.a('string').and.to.contain('[SwitchyOmega Conditions]');
    const rulesText = await opts.exportRuleList('rules');
    expect(rulesText).to.equal('*.a.com\n');
  });

  it('exportRuleList 拒绝固定代理与不存在的 profile', async () => {
    const opts = newOptions();
    let err = await getError(() => opts.exportRuleList('mine'));
    expect(err).to.be.an('error');
    expect(err.message).to.contain('不支持');
    err = await getError(() => opts.exportRuleList('nope'));
    expect(err).to.be.an.instanceof(Options.ProfileNotExistError);
  });
});

describe('Options#addProfile 校验（P1 补充）', () => {
  it('拒绝重名、内置名、空名称与不支持的类型', async () => {
    const opts = newOptions();
    const bads = [
      { name: 'mine', profileType: 'FixedProfile' },
      { name: 'direct', profileType: 'FixedProfile' },
      { name: '  ', profileType: 'FixedProfile' },
      { name: 'x', profileType: 'DirectProfile' },
      { name: 'x', profileType: 'NopeProfile' },
      { name: 'x' }
    ];
    for (const bad of bads) {
      const err = await getError(() => opts.addProfile(bad));
      expect(err, JSON.stringify(bad)).to.be.an('error');
    }
    expect(opts._options['+x']).to.equal(undefined);
  });

  it('创建 FixedProfile/PacProfile 时补齐类型默认值', async () => {
    const opts = newOptions();
    await opts.addProfile({ name: 'f2', profileType: 'FixedProfile', fallbackProxy: { scheme: 'https', host: 's.test', port: 443 } });
    expect(opts._options['+f2'].bypassList.map(c => c.pattern)).to.deep.equal(['127.0.0.1', '[::1]', 'localhost']);
    await opts.addProfile({ name: 'p2', profileType: 'PacProfile' });
    expect(opts._options['+p2'].pacScript).to.contain('FindProxyForURL');
  });
});
