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

describe('Options#addSwitchRule 复杂条件类型', () => {
  it('IpCondition 解析 CIDR', async () => {
    const opts = newOptions();
    await opts.addSwitchRule('auto switch', 'IpCondition', '10.0.0.0/24', 'direct');
    const c = opts._options['+auto switch'].rules.slice(-1)[0].condition;
    expect(c.conditionType).to.equal('IpCondition');
    expect(c.ip).to.equal('10.0.0.0');
    expect(c.prefixLength).to.equal(24);
  });

  it('HostLevelsCondition 解析 min~max', async () => {
    const opts = newOptions();
    await opts.addSwitchRule('auto switch', 'HostLevelsCondition', '2~4', 'direct');
    const c = opts._options['+auto switch'].rules.slice(-1)[0].condition;
    expect(c.minValue).to.equal(2);
    expect(c.maxValue).to.equal(4);
  });

  it('WeekdayCondition 的 days 是 7 位串', async () => {
    const opts = newOptions();
    await opts.addSwitchRule('auto switch', 'WeekdayCondition', '1,2,3', 'direct');
    const c = opts._options['+auto switch'].rules.slice(-1)[0].condition;
    expect(c.days).to.have.length(7);
    expect(c.days[1]).to.equal('1');
    expect(c.days[0]).to.equal('0');
  });

  it('TimeCondition 解析 start~end', async () => {
    const opts = newOptions();
    await opts.addSwitchRule('auto switch', 'TimeCondition', '9~18', 'direct');
    const c = opts._options['+auto switch'].rules.slice(-1)[0].condition;
    expect(c.startHour).to.equal(9);
    expect(c.endHour).to.equal(18);
  });

  it('格式不对的复杂条件被拒绝', async () => {
    const opts = newOptions();
    for (const [type, pattern] of [['IpCondition', 'abc'], ['HostLevelsCondition', '4~2'], ['TimeCondition', '99~1']]) {
      let err = null;
      try { await opts.addSwitchRule('auto switch', type, pattern, 'direct'); } catch (e) { err = e; }
      expect(!!err, type + ' ' + pattern).to.equal(true);
    }
  });
});

describe('Options#getGeneralSettings / setGeneralSettings', () => {
  it('默认值', () => {
    const gs = newOptions().getGeneralSettings();
    expect(gs.startupProfileName).to.equal('');
    expect(gs.refreshOnProfileChange).to.equal(true);
    expect(gs.showResultProfileOnActionBadgeText).to.equal(false);
  });

  it('保存并读回', async () => {
    const opts = newOptions();
    const gs = await opts.setGeneralSettings({ startupProfileName: 'mine', refreshOnProfileChange: false, showResultProfileOnActionBadgeText: true });
    expect(gs.startupProfileName).to.equal('mine');
    expect(gs.refreshOnProfileChange).to.equal(false);
    expect(gs.showResultProfileOnActionBadgeText).to.equal(true);
    expect(opts._options['-startupProfileName']).to.equal('mine');
  });

  it('不存在的启动 profile 被拒绝', async () => {
    const opts = newOptions();
    let err = null;
    try { await opts.setGeneralSettings({ startupProfileName: 'nope' }); } catch (e) { err = e; }
    expect(!!err).to.equal(true);
  });
});
