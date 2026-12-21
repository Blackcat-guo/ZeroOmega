'use strict';
// 回归测试：Chrome 端两处站点白名单缺陷。
// 1) Direct/Fixed profile 下站点规则曾被静默忽略（不走 PAC）；
// 2) 规则或总开关变化后不会重新下发 PAC，要等切换 profile 才生效。
const { expect } = require('chai');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');

const direct = () => ({ name: 'direct', profileType: 'DirectProfile', revision: 1 });
const fixed = () => ({
  name: 'myproxy',
  profileType: 'FixedProfile',
  revision: 1,
  fallbackProxy: { scheme: 'http', host: '1.2.3.4', port: 8080 },
  bypassList: []
});
const optionsWith = (rules, enabled = true) => ({
  defaultProfileName: 'direct',
  '+direct': direct(),
  '+myproxy': fixed(),
  siteProxyEnabled: enabled,
  siteProxyRules: rules
});

describe('SettingsProxyImpl#applyProfile 与站点规则', () => {
  let SettingsProxyImpl = null;
  let impl = null;
  let applied = [];
  let cleared = 0;

  before(() => {
    global.OmegaPac = require('omega-pac');
    global.chrome = {
      runtime: { lastError: null },
      proxy: {
        settings: {
          set: (args, cb) => { applied.push(args.value); cb(); },
          clear: (args, cb) => { cleared += 1; cb(); },
          get: (args, cb) => cb({ value: { mode: 'system' } })
        }
      }
    };
    SettingsProxyImpl = require('../src/omega-target-chromium-extension/src/module/proxy/proxy_impl_settings.coffee');
    impl = new SettingsProxyImpl({ method() {}, error() {}, warn() {} });
    impl.setProxyAuth = () => Promise.resolve();
  });

  after(() => {
    delete global.chrome;
    delete global.OmegaPac;
  });

  beforeEach(() => { applied = []; cleared = 0; });

  it('Direct profile + 有效站点规则时改走 PAC，而不是 mode=direct', async () => {
    const options = optionsWith([{ site: 'example.com', coverSubdomain: false, paths: [], profileName: 'myproxy' }]);
    await impl.applyProfile(direct(), direct(), options);
    expect(applied).to.have.length(1);
    expect(applied[0].mode).to.equal('pac_script');
    expect(applied[0].pacScript.data).to.contain('example.com');
  });

  it('Fixed profile + 有效站点规则时改走 PAC，而不是 fixed_servers', async () => {
    const options = optionsWith([{ site: 'example.com', coverSubdomain: false, paths: [], profileName: 'myproxy' }]);
    await impl.applyProfile(fixed(), fixed(), options);
    expect(applied[0].mode).to.equal('pac_script');
    expect(applied[0].pacScript.data).to.contain('PROXY 1.2.3.4:8080');
  });

  it('无站点规则时仍用原生模式（Direct→direct，Fixed→fixed_servers）', async () => {
    const options = optionsWith([]);
    await impl.applyProfile(direct(), direct(), options);
    await impl.applyProfile(fixed(), fixed(), options);
    expect(applied[0].mode).to.equal('direct');
    expect(applied[1].mode).to.equal('fixed_servers');
  });

  it('总开关关闭时不改走 PAC，规则被忽略', async () => {
    const options = optionsWith([{ site: 'example.com', coverSubdomain: false, paths: [], profileName: 'myproxy' }], false);
    await impl.applyProfile(direct(), direct(), options);
    expect(applied[0].mode).to.equal('direct');
  });

  it('缺 profileName 或 site 的脏规则不触发 PAC', async () => {
    const options = optionsWith([{ site: 'example.com' }, { profileName: 'myproxy' }]);
    await impl.applyProfile(direct(), direct(), options);
    expect(applied[0].mode).to.equal('direct');
  });

  it('SystemProfile 始终 clear，不受站点规则影响', async () => {
    const options = optionsWith([{ site: 'example.com', coverSubdomain: false, paths: [], profileName: 'myproxy' }]);
    await impl.applyProfile({ name: 'system', profileType: 'SystemProfile' }, null, options);
    expect(cleared).to.equal(1);
    expect(applied).to.have.length(0);
  });
});

describe('Options#_setOptions 站点规则变化触发重新下发', () => {
  const newOptions = (options = {}) => {
    const opts = new Options(new Storage(), new Storage(), Log);
    opts._options = options;
    return opts;
  };

  it('siteProxyRules 变化后重新 applyProfile 当前 profile', async () => {
    const opts = newOptions({ '+direct': { name: 'direct', profileType: 'DirectProfile' }, siteProxyRules: [] });
    const calls = [];
    opts.applyProfile = (name, args) => calls.push([name, args]);
    opts._watchingProfiles = {};
    opts._currentProfileName = 'direct';
    await opts._setOptions({ siteProxyRules: [{ site: 'a.com', profileName: 'direct' }] }, { persist: false });
    expect(calls).to.have.length(1);
    expect(calls[0][0]).to.equal('direct');
    expect(calls[0][1]).to.deep.equal({ update: false });
  });

  it('siteProxyEnabled / siteProxySubresourceEnabled 变化同样触发', async () => {
    for (const key of ['siteProxyEnabled', 'siteProxySubresourceEnabled']) {
      const opts = newOptions({ '+direct': { name: 'direct', profileType: 'DirectProfile' } });
      const calls = [];
      opts.applyProfile = (name, args) => calls.push([name, args]);
      opts._watchingProfiles = {};
      opts._currentProfileName = 'direct';
      await opts._setOptions({ [key]: false }, { persist: false });
      expect(calls, key).to.have.length(1);
    }
  });

  it('无关 key 变化不触发重新下发', async () => {
    const opts = newOptions({ '+direct': { name: 'direct', profileType: 'DirectProfile' } });
    const calls = [];
    opts.applyProfile = (name, args) => calls.push([name, args]);
    opts._watchingProfiles = {};
    opts._currentProfileName = 'direct';
    await opts._setOptions({ schemaVersion: 3 }, { persist: false });
    expect(calls).to.have.length(0);
  });
});
