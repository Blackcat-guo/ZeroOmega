'use strict';
// SwitchProfile（自动切换）规则编辑 API。
const { expect } = require('chai');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');

const newOptions = (options = {}) => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = Object.assign({
    '+direct': { name: 'direct', profileType: 'DirectProfile', builtin: true },
    '+mine': { name: 'mine', profileType: 'FixedProfile', fallbackProxy: { scheme: 'http', host: '1.2.3.4', port: 8080 }, bypassList: [] },
    '+auto switch': {
      name: 'auto switch', profileType: 'SwitchProfile', color: '#99dd99',
      rules: [
        { condition: { conditionType: 'HostWildcardCondition', pattern: '*.example.com' }, profileName: 'mine' }
      ],
      defaultProfileName: 'direct'
    },
    siteProxyRules: []
  }, options);
  return opts;
};

describe('Options#getSwitchProfiles', () => {
  it('列出 SwitchProfile 及其规则', () => {
    const list = newOptions().getSwitchProfiles();
    expect(list).to.have.length(1);
    expect(list[0].name).to.equal('auto switch');
    expect(list[0].defaultProfileName).to.equal('direct');
    expect(list[0].rules[0].pattern).to.equal('*.example.com');
    expect(list[0].rules[0].profileName).to.equal('mine');
    expect(list[0].rules[0].text).to.contain('example.com');
  });
});

describe('Options#addSwitchRule / removeSwitchRule', () => {
  it('添加一条 HostWildcard 规则并持久化', async () => {
    const opts = newOptions();
    const res = await opts.addSwitchRule('auto switch', 'HostWildcardCondition', '*.test.com', 'direct');
    expect(res.index).to.equal(1);
    expect(opts._options['+auto switch'].rules).to.have.length(2);
    expect(opts._options['+auto switch'].rules[1].condition.pattern).to.equal('*.test.com');
    expect(opts._options['+auto switch'].rules[1].profileName).to.equal('direct');
    expect(opts._storage._items['+auto switch'].rules).to.have.length(2);
  });

  it('删除指定索引的规则', async () => {
    const opts = newOptions();
    await opts.removeSwitchRule('auto switch', 0);
    expect(opts._options['+auto switch'].rules).to.have.length(0);
  });

  it('拒绝不支持的条件类型、空模式、不存在的目标代理', async () => {
    const opts = newOptions();
    for (const [type, pattern, target] of [
      ['NopeCondition', 'a', 'direct'],
      ['HostWildcardCondition', '', 'direct'],
      ['HostWildcardCondition', 'a', 'missing']
    ]) {
      let err = null;
      try { await opts.addSwitchRule('auto switch', type, pattern, target); } catch (e) { err = e; }
      expect(!!err, JSON.stringify([type, pattern, target])).to.equal(true);
      expect(String(err && err.message)).to.be.a('string');
    }
    expect(opts._options['+auto switch'].rules).to.have.length(1);
  });

  it('拒绝非 SwitchProfile', async () => {
    const opts = newOptions();
    let err = null;
    try { await opts.addSwitchRule('mine', 'HostWildcardCondition', 'a', 'direct'); } catch (e) { err = e; }
    expect(!!err).to.equal(true);
    expect(err.message).to.contain('SwitchProfile');
  });
});
