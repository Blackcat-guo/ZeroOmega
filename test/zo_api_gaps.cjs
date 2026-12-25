'use strict';
// t6（A1）ZeroOmega 数据层内核剩余缺口：
//   (a) deleteProfile 引用保护（Switch / Virtual / RuleList / 传递引用）
//   (b) deleteProfile 清理 startup / quickSwitch / temp / site 规则
//   (c) __ 保留名拒绝、_ 单下划线隐藏标记（addProfile / renameProfile / getAll）
//   (d) updateProfileProxy extra.proxyDNS 往返与消费者接线
//   (e) getGeneralSettings / setGeneralSettings 补键（downloadInterval 等）
//   (f) clearTempRules 只清临时规则
//   (g) getGeoSpoofConfig / setGeoSpoofConfig：IANA timezone 与精度字段
const fs = require('fs');
const path = require('path');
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

const fixed = (name, extra = {}) => Object.assign({
  name,
  profileType: 'FixedProfile',
  color: '#7fb2f0',
  fallbackProxy: { scheme: 'socks5', host: '1.2.3.4', port: 1080 },
  bypassList: [{ conditionType: 'BypassCondition', pattern: 'localhost' }]
}, extra);

const baseOptions = () => ({
  '+direct': { name: 'direct', profileType: 'DirectProfile', builtin: true },
  '+system': { name: 'system', profileType: 'SystemProfile', builtin: true },
  '+mine': fixed('mine'),
  '+spare': fixed('spare', { fallbackProxy: { scheme: 'http', host: '5.6.7.8', port: 8080 } }),
  '+auto switch': {
    name: 'auto switch', profileType: 'SwitchProfile', color: '#99dd99',
    rules: [
      { condition: { conditionType: 'HostWildcardCondition', pattern: '*.example.com' }, profileName: 'mine' }
    ],
    defaultProfileName: 'direct'
  },
  '-startupProfileName': '',
  '-quickSwitchProfiles': [],
  '-downloadInterval': 1440,
  siteProxyRules: []
});

const newOptions = (options = {}) => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = Object.assign(baseOptions(), options);
  opts._currentProfileName = 'direct';
  opts.proxyImpl = { applyProfile: () => Promise.resolve() };
  return opts;
};

describe('A1 deleteProfile 引用保护（ZO 5.4）', () => {
  it('被 SwitchProfile 规则引用时拒绝删除，错误码 PROFILE_REFERENCED 带 args 名单，配置原样不变', async () => {
    const opts = newOptions();
    const before = JSON.stringify(opts._options);
    const err = await getError(() => opts.deleteProfile('mine'));
    expect(err).to.be.instanceOf(Error);
    expect(err.code).to.equal('PROFILE_REFERENCED');
    expect(err.name).to.equal('PROFILE_REFERENCED');
    expect(err.args).to.be.an('array');
    expect(err.args[0]).to.equal('mine');
    expect(err.args[1]).to.include('auto switch');
    expect(err.message).to.include('auto switch');
    expect(JSON.stringify(opts._options)).to.equal(before);
  });

  it('被 VirtualProfile 的 defaultProfileName 引用时同样拒绝', async () => {
    const opts = newOptions({
      '+virt': { name: 'virt', profileType: 'VirtualProfile', defaultProfileName: 'mine' }
    });
    const err = await getError(() => opts.deleteProfile('mine'));
    expect(err.code).to.equal('PROFILE_REFERENCED');
    expect(err.args[1]).to.include('virt');
    expect(opts._options['+mine']).to.be.an('object');
  });

  it('被 RuleListProfile 的 matchProfileName 引用时同样拒绝', async () => {
    const opts = newOptions({
      '+rl': {
        name: 'rl', profileType: 'RuleListProfile', format: 'AutoProxy',
        ruleText: '', matchProfileName: 'mine', defaultProfileName: 'direct'
      }
    });
    const err = await getError(() => opts.deleteProfile('mine'));
    expect(err.code).to.equal('PROFILE_REFERENCED');
    expect(err.args[1]).to.include('rl');
  });

  it('传递引用（另一 Switch 引用引用者）也列入拒绝名单', async () => {
    const opts = newOptions({
      '+outer': {
        name: 'outer', profileType: 'SwitchProfile',
        rules: [{ condition: { conditionType: 'TrueCondition' }, profileName: 'auto switch' }],
        defaultProfileName: 'direct'
      }
    });
    const err = await getError(() => opts.deleteProfile('mine'));
    expect(err.code).to.equal('PROFILE_REFERENCED');
    expect(err.args[1]).to.include('auto switch');
    expect(err.args[1]).to.include('outer');
  });

  it('解除引用后允许删除；引用者改指其它目标即可', async () => {
    const opts = newOptions();
    await opts.updateSwitchRule('auto switch', 0, { conditionType: 'HostWildcardCondition', pattern: '*.example.com', targetName: 'spare' });
    const res = await opts.deleteProfile('mine');
    expect(res.removed).to.equal('mine');
    expect(opts._options['+mine']).to.equal(undefined);
    expect(OmegaPac.Profiles.byName('mine', opts._options)).to.equal(undefined);
  });

  it('内置 profile 仍拒绝删除', async () => {
    const opts = newOptions();
    const err = await getError(() => opts.deleteProfile('direct'));
    expect(err).to.be.instanceOf(Error);
    expect(err.code).to.not.equal('PROFILE_REFERENCED');
  });
});

describe('A1 deleteProfile 清理 startup / quickSwitch / temp / site 规则', () => {
  const unreferencedOptions = () => {
    const opts = newOptions({
      '-startupProfileName': 'mine',
      '-quickSwitchProfiles': ['mine', 'direct', 'spare'],
      siteProxyRules: [
        { pattern: 'a.example.com', profileName: 'mine' },
        { pattern: 'keep.example.com', profileName: 'direct' }
      ]
    });
    // 去掉唯一引用 mine 的 Switch 规则，使 mine 只剩非 profile 间引用（启动/快速切换/临时/站点规则）。
    delete opts._options['+auto switch'];
    return opts;
  };

  it('无引用时删除成功，返回清理结果并回读持久状态', async () => {
    const opts = unreferencedOptions();
    await opts.addTempRule('temp-one.example', 'mine', 1);
    await opts.addTempRule('temp-two.example', 'mine', 1);
    await opts.addTempRule('temp-keep.example', 'direct', 1);
    const res = await opts.deleteProfile('mine');
    expect(res.removed).to.equal('mine');
    expect(res.clearedStartup).to.equal(true);
    expect(res.clearedQuickSwitch).to.equal(true);
    expect(res.removedSiteRules).to.equal(1);
    expect(res.removedRules).to.equal(1);
    expect(res.removedTempRules).to.equal(2);
    expect(opts._options['-startupProfileName']).to.equal('');
    expect(opts._options['-quickSwitchProfiles']).to.deep.equal(['direct', 'spare']);
    expect(opts.getSiteProxyRules()).to.deep.equal([
      { pattern: 'keep.example.com', profileName: 'direct' }
    ]);
    expect(Object.keys(opts.getTempRules())).to.deep.equal(['temp-keep.example']);
    expect(opts._tempProfile.rules).to.have.length(1);
    expect(opts._tempProfile.rules[0].profileName).to.equal('direct');
  });

  it('未被引用且无相关清理时返回假值且不影响其它 profile', async () => {
    const opts = newOptions();
    const res = await opts.deleteProfile('spare');
    expect(res.removed).to.equal('spare');
    expect(res.clearedStartup).to.equal(false);
    expect(res.clearedQuickSwitch).to.equal(false);
    expect(res.removedSiteRules).to.equal(0);
    expect(res.removedTempRules).to.equal(0);
    expect(opts._options['+mine']).to.be.an('object');
    expect(opts._options['-startupProfileName']).to.equal('');
    expect(opts._options['-quickSwitchProfiles']).to.deep.equal([]);
  });

  it('删除不存在的 profile 仍抛 ProfileNotExistError', async () => {
    const opts = newOptions();
    const err = await getError(() => opts.deleteProfile('nobody'));
    expect(err).to.be.instanceOf(Options.ProfileNotExistError);
    expect(err.profileName).to.equal('nobody');
  });
});

describe('A1 __ 保留名与 _ 隐藏标记（ZO 5.6）', () => {
  it('addProfile 拒绝双下划线前缀（PROFILE_NAME_RESERVED），不写入配置', async () => {
    const opts = newOptions();
    const before = JSON.stringify(opts._options);
    const err = await getError(() => opts.addProfile(fixed('__internal')));
    expect(err.code).to.equal('PROFILE_NAME_RESERVED');
    expect(err.name).to.equal('PROFILE_NAME_RESERVED');
    expect(JSON.stringify(opts._options)).to.equal(before);
  });

  it('renameProfile 拒绝改成双下划线前缀，原 profile 不变', async () => {
    const opts = newOptions();
    const err = await getError(() => opts.renameProfile('spare', '__hidden'));
    expect(err.code).to.equal('PROFILE_NAME_RESERVED');
    expect(opts._options['+spare'].name).to.equal('spare');
    expect(opts._options['+__hidden']).to.equal(undefined);
  });

  it('单下划线开头的 addProfile 允许创建，并在 getAll 中标记 hidden:true', async () => {
    const opts = newOptions();
    await opts.addProfile(fixed('_private'));
    const all = opts.getAll();
    expect(all['+_private']).to.be.an('object');
    expect(all['+_private'].hidden).to.equal(true);
    expect(all['+_private'].profileType).to.equal('FixedProfile');
    // 普通自定义 profile 不带 hidden
    expect(all['+spare'].hidden).to.equal(undefined);
    expect(all['+mine'].hidden).to.equal(undefined);
  });

  it('renameProfile 改名为 _ 前缀会标记 hidden，再改回普通名会移除 hidden', async () => {
    const opts = newOptions();
    await opts.renameProfile('spare', '_renamed');
    expect(opts.getAll()['+_renamed'].hidden).to.equal(true);
    await opts.renameProfile('_renamed', 'visible');
    const all = opts.getAll();
    expect(all['+visible']).to.be.an('object');
    expect(all['+visible'].hidden).to.equal(undefined);
    expect(all['+_renamed']).to.equal(undefined);
  });
});

describe('A1 updateProfileProxy extra.proxyDNS（ZO 3.5）', () => {
  it('写入 proxyDNS:false 后可从 getAll 与 getSiteProxyProfiles 回读', async () => {
    const opts = newOptions();
    const updated = await opts.updateProfileProxy('mine', { scheme: 'socks5', host: '1.2.3.4', port: 1080 }, undefined, { proxyDNS: false });
    expect(updated.proxyDNS).to.equal(false);
    expect(opts._options['+mine'].proxyDNS).to.equal(false);
    const entry = opts.getSiteProxyProfiles().filter((p) => p.name === 'mine')[0];
    expect(entry.proxyDNS).to.equal(false);
    expect(entry.proxy.scheme).to.equal('socks5');
  });

  it('未写入时默认视为开启；之后不传 proxyDNS 的更新保留旧值', async () => {
    const opts = newOptions();
    let entry = opts.getSiteProxyProfiles().filter((p) => p.name === 'mine')[0];
    expect(entry.proxyDNS).to.equal(true);
    await opts.updateProfileProxy('mine', { scheme: 'socks5', host: '1.2.3.4', port: 1080 }, undefined, { proxyDNS: false });
    // 仅更新 bypass / auth 时不应把 proxyDNS 重置
    await opts.updateProfileProxy('mine', { scheme: 'socks5', host: '9.9.9.9', port: 1080 }, ['localhost'], { auth: { username: 'u', password: 'p' } });
    expect(opts._options['+mine'].proxyDNS).to.equal(false);
    entry = opts.getSiteProxyProfiles().filter((p) => p.name === 'mine')[0];
    expect(entry.proxyDNS).to.equal(false);
    // 显式改回 true
    await opts.updateProfileProxy('mine', { scheme: 'socks5', host: '9.9.9.9', port: 1080 }, undefined, { proxyDNS: true });
    expect(opts._options['+mine'].proxyDNS).to.equal(true);
    entry = opts.getSiteProxyProfiles().filter((p) => p.name === 'mine')[0];
    expect(entry.proxyDNS).to.equal(true);
  });

  it('非布尔 proxyDNS 被拒绝且不落盘', async () => {
    const opts = newOptions();
    const err = await getError(() => opts.updateProfileProxy('mine', { scheme: 'socks5', host: '1.2.3.4', port: 1080 }, undefined, { proxyDNS: 'no' }));
    expect(err).to.be.instanceOf(Error);
    expect(err.message).to.include('proxyDNS');
    expect(opts._options['+mine'].proxyDNS).to.equal(undefined);
  });

  it('PAC 文本对 socks5 输出 SOCKS5 协议；proxyDNS 由监听器/Firefox/webext 代理脚本消费', async () => {
    const opts = newOptions();
    await opts.updateProfileProxy('mine', { scheme: 'socks5', host: '1.2.3.4', port: 1080 }, undefined, { proxyDNS: false });
    const pac = await opts.pacForProfile('mine');
    const text = typeof pac === 'string' ? pac : (pac && (pac.data || pac.script)) || '';
    expect(text).to.include('SOCKS5 1.2.3.4:1080');
    const root = path.resolve(__dirname, '..');
    const listener = fs.readFileSync(path.join(root, 'src/omega-target-chromium-extension/src/module/proxy/proxy_impl_listener.coffee'), 'utf8');
    expect(listener).to.include('profile.proxyDNS');
    const firefox = fs.readFileSync(path.join(root, 'src/omega-target-chromium-extension/src/module/proxy/proxy_impl_firefox.coffee'), 'utf8');
    expect(firefox).to.include('profile.proxyDNS');
    const webext = fs.readFileSync(path.join(root, 'src/omega-target-chromium-extension/src/js/omega_webext_proxy_script.js'), 'utf8');
    expect(webext).to.include('profile.proxyDNS !== false');
  });
});

describe('A1 getGeneralSettings / setGeneralSettings 补键（ZO 2.5 / §12）', () => {
  it('默认值：downloadInterval 1440、enableQuickSwitch false、showInspectMenu true、addConditionsToBottom false', () => {
    const opts = newOptions();
    const gs = opts.getGeneralSettings();
    expect(gs.downloadInterval).to.equal(1440);
    expect(gs.enableQuickSwitch).to.equal(false);
    expect(gs.showInspectMenu).to.equal(true);
    expect(gs.addConditionsToBottom).to.equal(false);
    expect(gs.exportLegacyRuleList).to.equal(false);
    expect(gs.monitorWebRequests).to.equal(true);
  });

  it('setGeneralSettings({downloadInterval:60}) 写入 -downloadInterval 并回读一致', async () => {
    const opts = newOptions();
    const saved = await opts.setGeneralSettings({ downloadInterval: 60 });
    expect(opts._options['-downloadInterval']).to.equal(60);
    expect(opts.getAll()['-downloadInterval']).to.equal(60);
    expect(saved.downloadInterval).to.equal(60);
    expect(opts.getGeneralSettings().downloadInterval).to.equal(60);
  });

  it('downloadInterval 边界值 0 与 10080 接受，数字字符串也接受并转为整数', async () => {
    const opts = newOptions();
    await opts.setGeneralSettings({ downloadInterval: 0 });
    expect(opts.getGeneralSettings().downloadInterval).to.equal(0);
    await opts.setGeneralSettings({ downloadInterval: 10080 });
    expect(opts.getGeneralSettings().downloadInterval).to.equal(10080);
    await opts.setGeneralSettings({ downloadInterval: ' 120 ' });
    expect(opts.getGeneralSettings().downloadInterval).to.equal(120);
  });

  it('非法 downloadInterval（负数/超上限/小数/非数字）拒绝 INVALID_DOWNLOAD_INTERVAL 且不写入', async () => {
    for (const bad of [-1, 10081, 1.5, 'abc', '', null, NaN]) {
      const opts = newOptions();
      const err = await getError(() => opts.setGeneralSettings({ downloadInterval: bad }));
      expect(err, String(bad)).to.be.instanceOf(Error);
      expect(err.code, String(bad)).to.equal('INVALID_DOWNLOAD_INTERVAL');
      expect(opts._options['-downloadInterval'], String(bad)).to.equal(1440);
    }
  });

  it('布尔项 enableQuickSwitch / showInspectMenu / addConditionsToBottom / exportLegacyRuleList / monitorWebRequests 往返', async () => {
    const opts = newOptions();
    const saved = await opts.setGeneralSettings({
      enableQuickSwitch: true,
      showInspectMenu: false,
      addConditionsToBottom: true,
      exportLegacyRuleList: true,
      monitorWebRequests: false
    });
    expect(saved.enableQuickSwitch).to.equal(true);
    expect(saved.showInspectMenu).to.equal(false);
    expect(saved.addConditionsToBottom).to.equal(true);
    expect(saved.exportLegacyRuleList).to.equal(true);
    expect(saved.monitorWebRequests).to.equal(false);
    expect(opts._options['-enableQuickSwitch']).to.equal(true);
    expect(opts._options['-showInspectMenu']).to.equal(false);
    expect(opts._options['-addConditionsToBottom']).to.equal(true);
    expect(opts._options['-exportLegacyRuleList']).to.equal(true);
    expect(opts._options['-monitorWebRequests']).to.equal(false);
    // 只改其中一项时其余保持不变
    const again = await opts.setGeneralSettings({ enableQuickSwitch: false });
    expect(again.enableQuickSwitch).to.equal(false);
    expect(again.showInspectMenu).to.equal(false);
    expect(again.addConditionsToBottom).to.equal(true);
  });

  it('空配置为无操作并返回当前设置', async () => {
    const opts = newOptions();
    const before = JSON.stringify(opts._options);
    const gs = await opts.setGeneralSettings({});
    expect(gs.downloadInterval).to.equal(1440);
    expect(JSON.stringify(opts._options)).to.equal(before);
  });
});

describe('A1 clearTempRules（ZO 10.2）', () => {
  it('清空全部临时规则，只影响临时层，已保存 profile 与站点规则不变', async () => {
    const opts = newOptions({
      siteProxyRules: [{ pattern: 'keep.example.com', profileName: 'mine' }]
    });
    await opts.addTempRule('one.example', 'mine', 1);
    await opts.addTempRule('two.example', 'spare', 1);
    expect(Object.keys(opts.getTempRules()).sort()).to.deep.equal(['one.example', 'two.example']);
    expect(opts._tempProfile.rules).to.have.length(2);
    const profilesBefore = JSON.stringify([opts._options['+mine'], opts._options['+spare']]);
    const siteBefore = JSON.stringify(opts.getSiteProxyRules());
    const res = await opts.clearTempRules();
    expect(res.count).to.equal(2);
    expect(res.removed.sort()).to.deep.equal(['one.example', 'two.example']);
    expect(opts.getTempRules()).to.deep.equal({});
    expect(opts._tempProfile).to.equal(null);
    expect(opts._tempProfileActive).to.equal(false);
    expect(opts._tempProfileRulesByProfile).to.deep.equal({});
    expect(JSON.stringify([opts._options['+mine'], opts._options['+spare']])).to.equal(profilesBefore);
    expect(JSON.stringify(opts.getSiteProxyRules())).to.equal(siteBefore);
  });

  it('没有临时规则时返回空列表且不报错', async () => {
    const opts = newOptions();
    const res = await opts.clearTempRules();
    expect(res).to.deep.equal({ removed: [], count: 0 });
  });
});

describe('A1 GeoSpoof 配置字段：IANA timezone 与精度随机化（GEO F2/F4）', () => {
  const baseGeo = () => ({ enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 45, tzOffset: 9 });

  it('timezone 往返；非法 IANA id 拒绝 INVALID_TIMEZONE 且不落盘', async () => {
    const opts = newOptions();
    await opts.setGeoSpoofConfig(Object.assign(baseGeo(), { timezone: 'Asia/Tokyo' }));
    expect(opts.getGeoSpoofConfig().timezone).to.equal('Asia/Tokyo');
    expect(opts._options['geoSpoof'].timezone).to.equal('Asia/Tokyo');
    const snapshot = JSON.stringify(opts._options['geoSpoof']);
    const err = await getError(() => opts.setGeoSpoofConfig({ timezone: 'Mars/Olympus_Mons' }));
    expect(err).to.be.instanceOf(Error);
    expect(err.code).to.equal('INVALID_TIMEZONE');
    expect(err.name).to.equal('INVALID_TIMEZONE');
    expect(JSON.stringify(opts._options['geoSpoof'])).to.equal(snapshot);
    // 空串清除顶层时区
    await opts.setGeoSpoofConfig({ timezone: '' });
    expect(opts.getGeoSpoofConfig().timezone).to.equal(undefined);
  });

  it('locationPrecision / precisionCadence / accuracySetting / precisionSeed 写入并回读（规范形式）', async () => {
    const opts = newOptions();
    const saved = await opts.setGeoSpoofConfig(Object.assign(baseGeo(), {
      locationPrecision: '2km',
      precisionCadence: 'hourly',
      accuracySetting: { mode: 'range', min: 20, max: 80 },
      precisionSeed: 123456789
    }));
    expect(saved.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 2000 });
    expect(saved.precisionCadence).to.equal('hour');
    expect(saved.accuracySetting).to.deep.equal({ mode: 'range', min: 20, max: 80 });
    expect(saved.precisionSeed).to.equal(123456789);
    const geo = opts.getGeoSpoofConfig();
    expect(geo.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 2000 });
    expect(geo.precisionCadence).to.equal('hour');
    expect(geo.accuracySetting).to.deep.equal({ mode: 'range', min: 20, max: 80 });
    expect(geo.precisionSeed).to.equal(123456789);
    expect(geo.accuracySeed).to.be.a('number');
  });

  it('精度别名与夹取：off/exact 回 exact，500m 回 approximate，fixed 准确度保留 meters', async () => {
    const opts = newOptions();
    let saved = await opts.setGeoSpoofConfig(Object.assign(baseGeo(), {
      locationPrecision: 'off', precisionCadence: 'daily', accuracySetting: { mode: 'fixed', meters: 120 }
    }));
    expect(saved.locationPrecision).to.deep.equal({ mode: 'exact' });
    expect(saved.precisionCadence).to.equal('day');
    expect(saved.accuracySetting).to.deep.equal({ mode: 'fixed', meters: 120 });
    saved = await opts.setGeoSpoofConfig({ locationPrecision: '500m', precisionCadence: 'browser' });
    expect(saved.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 500 });
    expect(saved.precisionCadence).to.equal('session');
    // 半径夹取到 [50, 50000]
    saved = await opts.setGeoSpoofConfig({ locationPrecision: { mode: 'approximate', radiusMeters: 10 } });
    expect(saved.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 50 });
    saved = await opts.setGeoSpoofConfig({ locationPrecision: { mode: 'approximate', radiusMeters: 999999 } });
    expect(saved.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 50000 });
  });

  it('每站点位置 timezone 与顶层结构一致并回读', async () => {
    const opts = newOptions();
    const saved = await opts.setGeoSpoofConfig(Object.assign(baseGeo(), {
      timezone: 'Asia/Tokyo',
      siteLocations: [
        { id: 'tokyo', patterns: ['example.jp'], lat: 35.68, lng: 139.76, accuracy: 30, tzOffset: 9, label: 'Tokyo', timezone: 'Asia/Tokyo' }
      ]
    }));
    expect(saved.timezone).to.equal('Asia/Tokyo');
    expect(saved.siteLocations[0].timezone).to.equal('Asia/Tokyo');
    const geo = opts.getGeoSpoofConfig();
    expect(geo.siteLocations[0].timezone).to.equal('Asia/Tokyo');
    expect(geo.siteLocations[0].label).to.equal('Tokyo');
  });
});
