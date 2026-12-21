'use strict';
// 代理 profile 管理 API：全新安装后必须能填入自己的代理地址，否则站点规则无处可选。
const { expect } = require('chai');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');

const newOptions = (options = {}) => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = Object.assign({
    '+direct': { name: 'direct', profileType: 'DirectProfile', builtin: true },
    '+system': { name: 'system', profileType: 'SystemProfile', builtin: true },
    siteProxyRules: []
  }, options);
  return opts;
};

const makeFixed = (name, scheme, host, port) => ({
  name,
  profileType: 'FixedProfile',
  color: '#7fb2f0',
  fallbackProxy: { scheme, host, port },
  bypassList: []
});

describe('Options#updateProfileProxy', () => {
  it('修改固定代理的地址并保留其他字段', async () => {
    const opts = newOptions({
      '+mine': Object.assign(makeFixed('mine', 'http', '1.2.3.4', 8080), {
        bypassList: [{ conditionType: 'BypassCondition', pattern: 'localhost' }]
      })
    });
    const updated = await opts.updateProfileProxy('mine', { scheme: 'socks5', host: '10.0.0.1', port: 1080 });
    expect(updated.fallbackProxy).to.deep.equal({ scheme: 'socks5', host: '10.0.0.1', port: 1080 });
    expect(updated.bypassList).to.have.length(1);
    expect(updated.color).to.equal('#7fb2f0');
    expect(opts._options['+mine'].fallbackProxy.host).to.equal('10.0.0.1');
  });

  it('清掉按协议单独设置的旧分支，避免覆盖新地址', async () => {
    const opts = newOptions({
      '+mine': Object.assign(makeFixed('mine', 'http', '1.2.3.4', 8080), {
        proxyForHttp: { scheme: 'http', host: 'old.example', port: 3128 },
        proxyForHttps: { scheme: 'http', host: 'old.example', port: 3128 }
      })
    });
    await opts.updateProfileProxy('mine', { scheme: 'http', host: '9.9.9.9', port: 8888 });
    expect(opts._options['+mine'].proxyForHttp).to.equal(undefined);
    expect(opts._options['+mine'].proxyForHttps).to.equal(undefined);
    expect(opts._options['+mine'].fallbackProxy.host).to.equal('9.9.9.9');
  });

  it('拒绝不存在的代理', async () => {
    const opts = newOptions();
    let error = null;
    try { await opts.updateProfileProxy('nope', { scheme: 'http', host: 'a', port: 1 }); }
    catch (e) { error = e; }
    expect(error).to.be.an.instanceof(Options.ProfileNotExistError);
  });

  it('拒绝非固定代理', async () => {
    const opts = newOptions();
    let error = null;
    try { await opts.updateProfileProxy('direct', { scheme: 'http', host: 'a', port: 1 }); }
    catch (e) { error = e; }
    expect(error).to.be.an('error');
    expect(error.message).to.match(/FixedProfile/);
  });

  it('校验协议、主机与端口', async () => {
    const opts = newOptions({ '+mine': makeFixed('mine', 'http', '1.2.3.4', 8080) });
    const bad = [
      { scheme: 'ftp', host: 'a', port: 80 },
      { scheme: 'http', host: '', port: 80 },
      { scheme: 'http', host: 'a', port: 0 },
      { scheme: 'http', host: 'a', port: 70000 }
    ];
    for (const proxy of bad) {
      let error = null;
      try { await opts.updateProfileProxy('mine', proxy); } catch (e) { error = e; }
      expect(error, JSON.stringify(proxy)).to.be.an('error');
    }
    expect(opts._options['+mine'].fallbackProxy.host).to.equal('1.2.3.4');
  });
});

describe('Options#addSiteProxyRule 自动应用', () => {
  it('当前是 system 时，加规则会切到 direct（不能切到规则目标代理）', async () => {
    const opts = newOptions({
      '+mine': makeFixed('mine', 'http', '1.2.3.4', 8080),
      siteProxyRules: []
    });
    opts._currentProfileName = 'system';
    opts.proxyImpl = { applyProfile: () => Promise.resolve() };
    const applied = [];
    opts.applyProfile = (name) => { applied.push(name); opts._currentProfileName = name; return Promise.resolve(); };
    await opts.addSiteProxyRule({ site: 'a.com', coverSubdomain: false, paths: [], profileName: 'mine' });
    // _setOptions 自身也会因规则变化触发一次 applyProfile，这里只关心最终落点
    expect(applied).to.include('direct');
    expect(applied).to.not.include('mine');
    expect(opts._currentProfileName).to.equal('direct');
  });

  it('当前已是具体代理时不打扰用户的选择', async () => {
    const opts = newOptions({
      '+mine': makeFixed('mine', 'http', '1.2.3.4', 8080),
      siteProxyRules: []
    });
    opts._currentProfileName = 'direct';
    opts.proxyImpl = { applyProfile: () => Promise.resolve() };
    const applied = [];
    opts.applyProfile = (name) => { applied.push(name); return Promise.resolve(); };
    await opts.addSiteProxyRule({ site: 'a.com', coverSubdomain: false, paths: [], profileName: 'mine' });
    expect(applied).to.not.include('mine');
  });

  it('总开关关闭时不自动切换', async () => {
    const opts = newOptions({
      '+mine': makeFixed('mine', 'http', '1.2.3.4', 8080),
      siteProxyEnabled: false,
      siteProxyRules: []
    });
    opts._currentProfileName = 'system';
    opts.proxyImpl = { applyProfile: () => Promise.resolve() };
    const applied = [];
    opts.applyProfile = (name) => { applied.push(name); return Promise.resolve(); };
    await opts.addSiteProxyRule({ site: 'a.com', coverSubdomain: false, paths: [], profileName: 'mine' });
    expect(applied).to.not.include('mine');
  });
});

describe('Options#deleteProfile', () => {
  it('删除自定义代理并连带移除引用它的站点规则', async () => {
    const opts = newOptions({
      '+mine': makeFixed('mine', 'http', '1.2.3.4', 8080),
      siteProxyRules: [
        { id: 'a', site: 'a.com', coverSubdomain: false, paths: [], profileName: 'mine' },
        { id: 'b', site: 'b.com', coverSubdomain: false, paths: [], profileName: 'direct' }
      ]
    });
    const result = await opts.deleteProfile('mine');
    expect(result.removedRules).to.equal(1);
    expect(opts._options['+mine']).to.equal(undefined);
    expect(opts.getSiteProxyRules().map((r) => r.id)).to.deep.equal(['b']);
  });

  it('无规则引用时 removedRules 为 0', async () => {
    const opts = newOptions({ '+mine': makeFixed('mine', 'http', '1.2.3.4', 8080) });
    const result = await opts.deleteProfile('mine');
    expect(result.removedRules).to.equal(0);
    expect(opts._options['+mine']).to.equal(undefined);
  });

  it('拒绝删除内置代理', async () => {
    const opts = newOptions();
    let error = null;
    try { await opts.deleteProfile('direct'); } catch (e) { error = e; }
    expect(error).to.be.an('error');
    expect(error.message).to.match(/内置代理/);
    expect(opts._options['+direct']).to.exist;
  });

  it('拒绝删除当前正在使用的代理', async () => {
    const opts = newOptions({ '+mine': makeFixed('mine', 'http', '1.2.3.4', 8080) });
    opts._currentProfileName = 'mine';
    let error = null;
    try { await opts.deleteProfile('mine'); } catch (e) { error = e; }
    expect(error).to.be.an('error');
    expect(error.message).to.match(/当前正在使用/);
    expect(opts._options['+mine']).to.exist;
  });

  it('拒绝删除不存在的代理', async () => {
    const opts = newOptions();
    let error = null;
    try { await opts.deleteProfile('nope'); } catch (e) { error = e; }
    expect(error).to.be.an.instanceof(Options.ProfileNotExistError);
  });
});
