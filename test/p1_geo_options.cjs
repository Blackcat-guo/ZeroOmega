'use strict';
// P1 t2 数据层：GeoSpoof revision / pattern 校验 / 收藏、通用设置、导出与导入全部选项。
const { expect } = require('chai');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');

const newOptions = (seed) => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = seed || {};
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

const baseGeo = { enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 15, tzOffset: 9 };

describe('P1-GEO-09 spoof config revision', () => {
  it('未保存过时保持旧结构：不含 revision / favorites', () => {
    const opts = newOptions();
    const cfg = opts.getGeoSpoofConfig();
    expect(Object.keys(cfg).sort()).to.deep.equal(
      ['accuracy', 'enabled', 'lat', 'lng', 'scopeList', 'scopeMode', 'siteLocations', 'tzOffset']);
    expect('revision' in cfg).to.equal(false);
    const sig = opts.getSignalSpoofConfig();
    expect('revision' in sig).to.equal(false);
  });

  it('旧数据没有 revision 时视为 0，仍可读', () => {
    const opts = newOptions({
      geoSpoof: { enabled: true, lat: 1, lng: 2, accuracy: 10, tzOffset: 0 },
      signalSpoof: { localeEnabled: true, locale: 'ja-JP', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true },
    });
    expect(opts.getGeoSpoofConfig().revision).to.equal(0);
    expect(opts.getGeoSpoofConfig().favorites).to.deep.equal([]);
    expect(opts.getSignalSpoofConfig().revision).to.equal(0);
    expect(opts.getSignalSpoofConfig().locale).to.equal('ja-JP');
  });

  it('保存 geoSpoof 会推进 revision（数字，严格递增）', async () => {
    const opts = newOptions();
    const first = await opts.setGeoSpoofConfig(baseGeo);
    expect(first.revision).to.be.a('number');
    expect(first.revision).to.be.greaterThan(0);
    const second = await opts.setGeoSpoofConfig({ ...baseGeo, lat: 1 });
    expect(second.revision).to.be.greaterThan(first.revision);
    expect(opts.getGeoSpoofConfig().revision).to.equal(second.revision);
  });

  it('携带过期 revision 的写入被拒绝（STALE_REVISION），且不覆盖新值', async () => {
    const opts = newOptions();
    const saved = await opts.setGeoSpoofConfig(baseGeo);
    const err = await rejects(opts.setGeoSpoofConfig({ ...baseGeo, lat: -10, revision: saved.revision - 1 }));
    expect(err.code).to.equal('STALE_REVISION');
    expect(opts.getGeoSpoofConfig().lat).to.equal(baseGeo.lat);
  });

  it('携带当前或更新 revision 的写入被接受并继续递增', async () => {
    const opts = newOptions();
    const saved = await opts.setGeoSpoofConfig(baseGeo);
    const next = await opts.setGeoSpoofConfig({ ...baseGeo, lat: 10, revision: saved.revision });
    expect(next.lat).to.equal(10);
    expect(next.revision).to.be.greaterThan(saved.revision);
  });

  it('保存 signalSpoof 同样推进 revision，过期写入被拒绝', async () => {
    const opts = newOptions();
    const first = await opts.setSignalSpoofConfig({ localeEnabled: true, locale: 'zh-CN', webrtcEnabled: true });
    expect(first.revision).to.be.a('number');
    expect(first.localeEnabled).to.equal(true);
    expect(first.locale).to.equal('zh-CN');
    const second = await opts.setSignalSpoofConfig({ localeEnabled: true, locale: 'en-US', revision: first.revision });
    expect(second.revision).to.be.greaterThan(first.revision);
    const err = await rejects(opts.setSignalSpoofConfig({ localeEnabled: false, revision: second.revision - 1 }));
    expect(err.code).to.equal('STALE_REVISION');
    expect(opts.getSignalSpoofConfig().locale).to.equal('en-US');
  });

  it('getSpoofConfig 一并返回两侧 revision', async () => {
    const opts = newOptions();
    const geo = await opts.setGeoSpoofConfig(baseGeo);
    const sig = await opts.setSignalSpoofConfig({ locale: 'ja-JP' });
    const both = opts.getSpoofConfig();
    expect(both.geo.revision).to.equal(geo.revision);
    expect(both.signals.revision).to.equal(sig.revision);
  });
});

describe('P1-GEO-11 GeoSpoof pattern 校验', () => {
  const saveScope = (list) => newOptions().setGeoSpoofConfig({ ...baseGeo, scopeList: list });

  it('scopeList 规范化：小写、去空白、保留通配与路径', async () => {
    const opts = newOptions();
    const c = await opts.setGeoSpoofConfig({ ...baseGeo, scopeMode: 'allowlist',
      scopeList: [' Example.COM ', '*.Example.com', '=Mail.Example.com', 'https://Example.com:8443/App/*', '*.ru', '*', 'example.com/app/*'] });
    expect(c.scopeList).to.deep.equal(['example.com', '*.example.com', '=mail.example.com',
      'https://example.com:8443/App/*', '*.ru', '*', 'example.com/app/*']);
  });

  it('IDN 归一化为 punycode', async () => {
    const c = await saveScope(['例子.测试']);
    expect(c.scopeList[0]).to.match(/^xn--/);
  });

  it('非法 scopeList 模式被显式拒绝', async () => {
    for (const bad of ['^example\\.com$', 'foo.*.com', 'example.com?a=1', 'example.com#x', 'ftp://example.com', '::1', 'exa mple.com', 'example.com:99999', '', 'a'.repeat(2049)]) {
      const err = await rejects(saveScope([bad]));
      expect(err.code, JSON.stringify(bad)).to.equal('INVALID_PATTERN');
    }
  });

  it('scopeList 非数组被拒绝', async () => {
    const err = await rejects(saveScope('example.com'));
    expect(err.code).to.equal('INVALID_PATTERN');
  });

  it('siteLocations 允许域、子域通配、精确、端口、协议，拒绝裸 * 与路径', async () => {
    const ok = await newOptions().setGeoSpoofConfig({ ...baseGeo, siteLocations: [
      { patterns: ['Example.com', '*.example.org', '=mail.example.net', 'example.com:8080', 'https://secure.example.com'], lat: 1, lng: 2 },
    ] });
    expect(ok.siteLocations[0].patterns).to.deep.equal(
      ['example.com', '*.example.org', '=mail.example.net', 'example.com:8080', 'https://secure.example.com']);
    for (const bad of ['*', 'example.com/app', 'foo.*.com']) {
      const err = await rejects(newOptions().setGeoSpoofConfig({ ...baseGeo, siteLocations: [{ patterns: [bad], lat: 1, lng: 2 }] }));
      expect(err.code, bad).to.equal('INVALID_PATTERN');
    }
  });

  it('每个站点位置最多 10 个站点（TOO_MANY_PATTERNS）', async () => {
    const patterns = [];
    for (let i = 0; i < 11; i++) patterns.push('s' + i + '.example.com');
    const err = await rejects(newOptions().setGeoSpoofConfig({ ...baseGeo, siteLocations: [{ patterns, lat: 1, lng: 2 }] }));
    expect(err.code).to.equal('TOO_MANY_PATTERNS');
    const ok = await newOptions().setGeoSpoofConfig({ ...baseGeo, siteLocations: [{ patterns: patterns.slice(0, 10), lat: 1, lng: 2 }] });
    expect(ok.siteLocations[0].patterns).to.have.length(10);
  });

  it('每站点位置最多 50 个（AT_CAPACITY）', async () => {
    const many = [];
    for (let i = 0; i < 51; i++) many.push({ patterns: ['s' + i + '.example.com'], lat: 1, lng: 2 });
    const err = await rejects(newOptions().setGeoSpoofConfig({ ...baseGeo, siteLocations: many }));
    expect(err.code).to.equal('AT_CAPACITY');
    const ok = await newOptions().setGeoSpoofConfig({ ...baseGeo, siteLocations: many.slice(0, 50) });
    expect(ok.siteLocations).to.have.length(50);
  });

  it('跨站点位置重复的站点被拒绝（PATTERN_IN_USE），大小写/尾点归一后判重', async () => {
    const err = await rejects(newOptions().setGeoSpoofConfig({ ...baseGeo, siteLocations: [
      { patterns: ['Example.com.'], lat: 1, lng: 2 }, { patterns: ['example.com'], lat: 3, lng: 4 },
    ] }));
    expect(err.code).to.equal('PATTERN_IN_USE');
  });

  it('空 patterns 被拒绝；越界纬度仍是 INVALID_LOCATION 且消息含「纬度」', async () => {
    const empty = await rejects(newOptions().setGeoSpoofConfig({ ...baseGeo, siteLocations: [{ patterns: [], lat: 1, lng: 2 }] }));
    expect(empty.code).to.equal('INVALID_PATTERN');
    const lat = await rejects(newOptions().setGeoSpoofConfig({ ...baseGeo, siteLocations: [{ patterns: ['a.com'], lat: 999, lng: 2 }] }));
    expect(lat.code).to.equal('INVALID_LOCATION');
    expect(lat.message).to.match(/纬度/);
  });
});

describe('P1-GEO-13 favorites', () => {
  it('默认空数组；保存后生成数字串 id，label 缺省为 null', async () => {
    const opts = newOptions();
    expect(opts.getFavorites()).to.deep.equal([]);
    const list = await opts.saveFavorite({ latitude: 39.9042, longitude: 116.4074, city: 'Beijing', country: 'CN', displayName: 'Beijing, CN' });
    expect(list).to.have.length(1);
    expect(list[0].id).to.match(/^\d+$/);
    expect(list[0].latitude).to.equal(39.9042);
    expect(list[0].longitude).to.equal(116.4074);
    expect(list[0].city).to.equal('Beijing');
    expect(list[0].country).to.equal('CN');
    expect(list[0].displayName).to.equal('Beijing, CN');
    expect(list[0].label).to.equal(null);
    expect(opts.getFavorites()).to.deep.equal(list);
  });

  it('displayName 缺省回退 city；label 非空覆盖显示名，空白回退 null', async () => {
    const opts = newOptions();
    let list = await opts.saveFavorite({ latitude: 1, longitude: 2, city: 'Tokyo', label: '  Home  ' });
    expect(list[0].displayName).to.equal('Tokyo');
    expect(list[0].label).to.equal('Home');
    list = await opts.saveFavorite({ latitude: 3, longitude: 4 });
    expect(list[1].displayName).to.equal('3.0000, 4.0000');
    list = await opts.saveFavorite({ id: list[0].id, latitude: 1, longitude: 2, city: 'Tokyo', label: '   ' });
    expect(list[0].label).to.equal(null);
    expect(list).to.have.length(2);
  });

  it('按 id 更新已有收藏而不新增', async () => {
    const opts = newOptions();
    const first = await opts.saveFavorite({ latitude: 10, longitude: 20, city: 'A' });
    const id = first[0].id;
    const list = await opts.saveFavorite({ id, latitude: -10, longitude: -20, city: 'B' });
    expect(list).to.have.length(1);
    expect(list[0].id).to.equal(id);
    expect(list[0].city).to.equal('B');
    expect(list[0].latitude).to.equal(-10);
  });

  it('非法坐标被拒绝（INVALID_LOCATION）', async () => {
    const opts = newOptions();
    for (const bad of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: 181 }, { latitude: 'x', longitude: 0 }, { longitude: 1 }, null]) {
      const err = await rejects(opts.saveFavorite(bad));
      expect(err.code).to.equal('INVALID_LOCATION');
    }
    expect(opts.getFavorites()).to.deep.equal([]);
  });

  it('重命名：设置 label；空值回退 city（null）；未知 id 拒绝 NOT_FOUND', async () => {
    const opts = newOptions();
    const saved = await opts.saveFavorite({ latitude: 1, longitude: 2, city: 'Paris' });
    const id = saved[0].id;
    let list = await opts.renameFavorite(id, 'Office');
    expect(list[0].label).to.equal('Office');
    list = await opts.renameFavorite(id, '   ');
    expect(list[0].label).to.equal(null);
    expect(list[0].displayName).to.equal('Paris');
    const err = await rejects(opts.renameFavorite('nope', 'X'));
    expect(err.code).to.equal('NOT_FOUND');
  });

  it('删除收藏；未知 id 拒绝 NOT_FOUND', async () => {
    const opts = newOptions();
    const saved = await opts.saveFavorite({ latitude: 1, longitude: 2, city: 'Paris' });
    const id = saved[0].id;
    const left = await opts.removeFavorite(id);
    expect(left).to.deep.equal([]);
    const err = await rejects(opts.removeFavorite(id));
    expect(err.code).to.equal('NOT_FOUND');
  });

  it('上限 50：第 51 个新收藏被拒绝 AT_CAPACITY，但更新已有仍允许', async () => {
    const many = [];
    for (let i = 0; i < 50; i++) many.push({ id: 'f' + i, latitude: i * 0.1, longitude: 0, city: 'C' + i });
    const opts = newOptions({ geoSpoof: { favorites: many } });
    expect(opts.getFavorites()).to.have.length(50);
    const err = await rejects(opts.saveFavorite({ latitude: 1, longitude: 2, city: 'New' }));
    expect(err.code).to.equal('AT_CAPACITY');
    const list = await opts.saveFavorite({ id: 'f10', latitude: 5, longitude: 5, city: 'Updated' });
    expect(list).to.have.length(50);
    expect(list.find((f) => f.id === 'f10').city).to.equal('Updated');
  });

  it('保存收藏写入 geoSpoof.favorites 并推进 revision；保存地理配置不会丢收藏', async () => {
    const opts = newOptions();
    const saved = await opts.saveFavorite({ latitude: 1, longitude: 2, city: 'Paris' });
    const rev = opts._options.geoSpoof.revision;
    expect(rev).to.be.a('number');
    expect(opts._options.geoSpoof.favorites).to.have.length(1);
    const cfg = await opts.setGeoSpoofConfig({ ...baseGeo, revision: rev });
    expect(cfg.favorites).to.deep.equal(saved);
    expect(cfg.revision).to.be.greaterThan(rev);
  });

  it('存储写入失败时收藏操作返回 STORAGE_ERROR', async () => {
    const opts = newOptions();
    opts._setOptions = () => Promise.reject(new Error('quota exceeded'));
    const err = await rejects(opts.saveFavorite({ latitude: 1, longitude: 2, city: 'A' }));
    expect(err.code).to.equal('STORAGE_ERROR');
    expect(err.message).to.contain('quota exceeded');
  });

  it('setGeoSpoofConfig 可携带 favorites（严格校验：非法/超限被拒绝）', async () => {
    const ok = await newOptions().setGeoSpoofConfig({ ...baseGeo, favorites: [{ latitude: 1, longitude: 2, city: 'A', label: 'L' }] });
    expect(ok.favorites).to.have.length(1);
    expect(ok.favorites[0].label).to.equal('L');
    const bad = await rejects(newOptions().setGeoSpoofConfig({ ...baseGeo, favorites: [{ latitude: 100, longitude: 0 }] }));
    expect(bad.code).to.equal('INVALID_LOCATION');
    const many = [];
    for (let i = 0; i < 51; i++) many.push({ latitude: 1, longitude: 2 });
    const cap = await rejects(newOptions().setGeoSpoofConfig({ ...baseGeo, favorites: many }));
    expect(cap.code).to.equal('AT_CAPACITY');
  });
});

describe('P1-ZO-07 general settings', () => {
  it('默认值补齐', () => {
    const gs = newOptions().getGeneralSettings();
    expect(gs.quickSwitchProfiles).to.deep.equal([]);
    expect(gs.revertProxyChanges).to.equal(true);
    expect(gs.confirmDeletion).to.equal(true);
    expect(gs.showExternalProfile).to.equal(true);
    expect(gs.customCss).to.equal('');
  });

  it('保存并读回全部新增字段，写入 - 前缀键', async () => {
    const opts = newOptions({
      '+mine': { name: 'mine', profileType: 'FixedProfile' },
      '+auto switch': { name: 'auto switch', profileType: 'SwitchProfile', defaultProfileName: 'direct', rules: [] },
    });
    const gs = await opts.setGeneralSettings({
      quickSwitchProfiles: ['auto switch', 'mine'],
      revertProxyChanges: false,
      confirmDeletion: false,
      showExternalProfile: false,
      customCss: 'body { color: red; }',
    });
    expect(gs.quickSwitchProfiles).to.deep.equal(['auto switch', 'mine']);
    expect(gs.revertProxyChanges).to.equal(false);
    expect(gs.confirmDeletion).to.equal(false);
    expect(gs.showExternalProfile).to.equal(false);
    expect(gs.customCss).to.equal('body { color: red; }');
    expect(opts._options['-quickSwitchProfiles']).to.deep.equal(['auto switch', 'mine']);
    expect(opts._options['-revertProxyChanges']).to.equal(false);
    expect(opts._options['-confirmDeletion']).to.equal(false);
    expect(opts._options['-showExternalProfile']).to.equal(false);
    expect(opts._options['-customCss']).to.equal('body { color: red; }');
  });

  it('quickSwitchProfiles 去重、去空白、丢弃空项并保持顺序', async () => {
    const opts = newOptions({
      '+mine': { name: 'mine', profileType: 'FixedProfile' },
      '+auto switch': { name: 'auto switch', profileType: 'SwitchProfile', defaultProfileName: 'direct', rules: [] },
    });
    const gs = await opts.setGeneralSettings({ quickSwitchProfiles: ['mine', ' mine ', '', null, 'auto switch', 'mine'] });
    expect(gs.quickSwitchProfiles).to.deep.equal(['mine', 'auto switch']);
  });

  it('quickSwitchProfiles 含不存在的代理或非数组时被拒绝', async () => {
    const opts = newOptions({ '+mine': { name: 'mine', profileType: 'FixedProfile' } });
    const err = await rejects(opts.setGeneralSettings({ quickSwitchProfiles: ['mine', 'ghost'] }));
    expect(!!err).to.equal(true);
    const err2 = await rejects(opts.setGeneralSettings({ quickSwitchProfiles: 'mine' }));
    expect(!!err2).to.equal(true);
    expect(opts._options['-quickSwitchProfiles']).to.equal(undefined);
  });

  it('customCss 传 null 归一为空白字符串', async () => {
    const opts = newOptions();
    const gs = await opts.setGeneralSettings({ customCss: null });
    expect(gs.customCss).to.equal('');
    expect(opts._options['-customCss']).to.equal('');
  });

  it('读取时过滤已失效的快速切换代理', () => {
    const opts = newOptions({ '+mine': { name: 'mine', profileType: 'FixedProfile' }, '-quickSwitchProfiles': ['ghost', 'mine', 'mine'] });
    expect(opts.getGeneralSettings().quickSwitchProfiles).to.deep.equal(['mine']);
  });
});

describe('P1-ZO-13 exportAll / importAll', () => {
  const seed = async () => {
    const opts = newOptions({
      schemaVersion: 3,
      '+mine': { name: 'mine', profileType: 'FixedProfile', color: '#112233', fallbackProxy: { scheme: 'http', host: '1.2.3.4', port: 8080 }, bypassList: [], revision: 'abc' },
      '+auto switch': { name: 'auto switch', profileType: 'SwitchProfile', color: '#99dd99', defaultProfileName: 'direct', rules: [{ condition: { conditionType: 'HostWildcardCondition', pattern: '*.example.com' }, profileName: 'mine' }], revision: 'def' },
      siteProxyRules: [{ id: 'r1', site: 'example.com', coverSubdomain: true, paths: ['/a'], profileName: 'mine', subresource: true }],
      siteProxyEnabled: true,
      siteProxySubresourceEnabled: false,
    });
    await opts.setGeneralSettings({ startupProfileName: 'mine', quickSwitchProfiles: ['mine', 'auto switch'], revertProxyChanges: false, customCss: 'a{}' });
    await opts.setGeoSpoofConfig({ ...baseGeo, scopeMode: 'allowlist', scopeList: ['*.example.com'], favorites: [{ latitude: 1, longitude: 2, city: 'A' }] });
    await opts.setSignalSpoofConfig({ localeEnabled: true, locale: 'ja-JP', webrtcEnabled: true });
    return opts;
  };

  it('exportAll 包含 profiles、全部 - 键、站点规则与伪装配置，且是深拷贝', async () => {
    const opts = await seed();
    const out = opts.exportAll();
    expect(out.schemaVersion).to.equal(3);
    expect(out.profiles.map((p) => p.name).sort()).to.deep.equal(['auto switch', 'mine']);
    expect(out.profiles.find((p) => p.name === 'mine').fallbackProxy.host).to.equal('1.2.3.4');
    for (const key of ['-startupProfileName', '-refreshOnProfileChange', '-quickSwitchProfiles', '-revertProxyChanges', '-confirmDeletion', '-showExternalProfile', '-customCss', '-downloadInterval', '-enableQuickSwitch', '-showInspectMenu', '-addConditionsToBottom', '-showResultProfileOnActionBadgeText', '-monitorWebRequests']) {
      expect(Object.prototype.hasOwnProperty.call(out, key), key).to.equal(true);
    }
    expect(out['-startupProfileName']).to.equal('mine');
    expect(out['-quickSwitchProfiles']).to.deep.equal(['mine', 'auto switch']);
    expect(out['-revertProxyChanges']).to.equal(false);
    expect(out['-customCss']).to.equal('a{}');
    expect(out['-downloadInterval']).to.equal(1440);
    expect(out.siteProxyRules).to.have.length(1);
    expect(out.siteProxyEnabled).to.equal(true);
    expect(out.siteProxySubresourceEnabled).to.equal(false);
    expect(out.geoSpoof.revision).to.be.a('number');
    expect(out.geoSpoof.favorites).to.have.length(1);
    expect(out.signalSpoof.locale).to.equal('ja-JP');
    out.profiles[0].name = 'mutated';
    out.geoSpoof.lat = 999;
    expect(opts.exportAll().profiles.find((p) => p.name === 'mine')).to.not.equal(undefined);
    expect(opts.exportAll().geoSpoof.lat).to.equal(baseGeo.lat);
  });

  it('importAll 从 JSON 文本恢复 profiles、- 键、规则与伪装配置', async () => {
    const source = await seed();
    const text = JSON.stringify(source.exportAll());
    const target = newOptions();
    const report = await target.importAll(text);
    expect(report.ok).to.equal(true);
    expect(report.profiles).to.deep.equal({ imported: 2, skipped: 0 });
    expect(report.settings.applied).to.equal(17);
    expect(report.settings.skipped).to.equal(0);
    expect(report.rules).to.deep.equal({ added: 1, skipped: 0 });
    expect(report.geoSpoof.applied).to.equal(true);
    expect(report.signalSpoof.applied).to.equal(true);
    const mine = target._options['+mine'];
    expect(mine.profileType).to.equal('FixedProfile');
    expect(mine.fallbackProxy).to.deep.equal({ scheme: 'http', host: '1.2.3.4', port: 8080 });
    expect(mine.revision).to.be.a('string');
    expect(target._options['+auto switch'].rules).to.have.length(1);
    expect(target._options['-quickSwitchProfiles']).to.deep.equal(['mine', 'auto switch']);
    expect(target._options['-revertProxyChanges']).to.equal(false);
    expect(target._options['-customCss']).to.equal('a{}');
    expect(target._options['-startupProfileName']).to.equal('mine');
    expect(target._options['-downloadInterval']).to.equal(1440);
    expect(target._options.siteProxyEnabled).to.equal(true);
    expect(target._options.siteProxySubresourceEnabled).to.equal(false);
    expect(target.getSiteProxyEnabled()).to.equal(true);
    expect(target.getSiteProxySubresourceEnabled()).to.equal(false);
    expect(target.getSiteProxyRules()).to.have.length(1);
    expect(target.getSiteProxyRules()[0].site).to.equal('example.com');
    expect(target.getGeoSpoofConfig().lat).to.equal(baseGeo.lat);
    expect(target.getGeoSpoofConfig().favorites).to.have.length(1);
    expect(target.getGeoSpoofConfig().revision).to.be.a('number');
    expect(target.getSignalSpoofConfig().locale).to.equal('ja-JP');
  });

  it('importAll 规则默认按去重追加：重复导入不新增规则', async () => {
    const source = await seed();
    const payload = JSON.parse(JSON.stringify(source.exportAll()));
    const target = newOptions();
    await target.importAll(payload);
    const again = await target.importAll(payload);
    expect(again.ok).to.equal(true);
    expect(again.rules.added).to.equal(0);
    expect(again.rules.skipped).to.equal(1);
    expect(target.getSiteProxyRules()).to.have.length(1);
    expect(again.profiles.imported).to.equal(2);
  });

  it('importAll 的 replaceRules=true 用导入规则替换既有规则', async () => {
    const target = newOptions({ siteProxyRules: [{ id: 'old', site: 'old.com', coverSubdomain: false, paths: [], profileName: 'direct', subresource: true }] });
    const report = await target.importAll({ siteProxyRules: [{ site: 'new.com', coverSubdomain: false, paths: [], profileName: 'direct' }] }, { replaceRules: true });
    expect(report.rules.added).to.equal(1);
    expect(target.getSiteProxyRules()).to.have.length(1);
    expect(target.getSiteProxyRules()[0].site).to.equal('new.com');
  });

  it('importAll 兼容旧版规则数组', async () => {
    const target = newOptions();
    const report = await target.importAll([{ site: 'a.com', profileName: 'direct', paths: [] }]);
    expect(report.ok).to.equal(true);
    expect(report.rules.added).to.equal(1);
    expect(target.getSiteProxyRules()[0].site).to.equal('a.com');
  });

  it('importAll 跳过内置/非法 profile 与非法规则并写入报告', async () => {
    const target = newOptions();
    const report = await target.importAll({
      profiles: [
        { name: 'direct', profileType: 'FixedProfile' },
        { name: 'bad', profileType: 'NopeProfile' },
        { name: '', profileType: 'FixedProfile' },
        { name: 'ok', profileType: 'FixedProfile', fallbackProxy: { scheme: 'https', host: 'h', port: 443 }, builtin: true },
      ],
      siteProxyRules: [{ site: 'x.com', profileName: 'ghost', paths: [] }],
    });
    expect(report.ok).to.equal(true);
    expect(report.profiles).to.deep.equal({ imported: 1, skipped: 3 });
    expect(report.rules).to.deep.equal({ added: 0, skipped: 1 });
    expect(report.skipped.filter((s) => s.kind === 'profile')).to.have.length(3);
    expect(target._options['+ok'].builtin).to.equal(undefined);
    expect(target._options['+ok'].revision).to.be.a('string');
    expect(target._options['+direct']).to.equal(undefined);
  });

  it('importAll 跳过类型不合法的设置项，不影响其余恢复', async () => {
    const target = newOptions();
    const report = await target.importAll({
      '-revertProxyChanges': 'yes',
      '-confirmDeletion': 1,
      '-downloadInterval': -5,
      '-startupProfileName': 'ghost',
      '-quickSwitchProfiles': 'mine',
      '-customCss': 5,
      '-showExternalProfile': false,
    });
    expect(report.settings.applied).to.equal(1);
    expect(report.settings.skipped).to.equal(6);
    expect(target._options['-showExternalProfile']).to.equal(false);
    expect(target._options['-revertProxyChanges']).to.equal(undefined);
    expect(target.getGeneralSettings().showExternalProfile).to.equal(false);
  });

  it('importAll 跳过类型不合法的 siteProxyEnabled / siteProxySubresourceEnabled', async () => {
    const target = newOptions();
    const report = await target.importAll({ siteProxyEnabled: 'yes', siteProxySubresourceEnabled: 0 });
    expect(report.settings.applied).to.equal(0);
    expect(report.settings.skipped).to.equal(2);
    expect(target._options.siteProxyEnabled).to.equal(undefined);
    expect(target._options.siteProxySubresourceEnabled).to.equal(undefined);
    await target.importAll({ siteProxyEnabled: false, siteProxySubresourceEnabled: false });
    expect(target._options.siteProxyEnabled).to.equal(false);
    expect(target._options.siteProxySubresourceEnabled).to.equal(false);
  });

  it('importAll 对非法 JSON / 非对象负载给出 ok=false 报告', async () => {
    const target = newOptions();
    const bad = await target.importAll('{oops');
    expect(bad.ok).to.equal(false);
    expect(bad.skipped[0].kind).to.equal('payload');
    const nonObject = await target.importAll(42);
    expect(nonObject.ok).to.equal(false);
  });

  it('importAll 对 geoSpoof 校验失败只记录 error，不中断其余导入', async () => {
    const target = newOptions();
    const report = await target.importAll({
      profiles: [{ name: 'p1', profileType: 'FixedProfile' }],
      geoSpoof: { enabled: true, lat: 1, lng: 2, accuracy: 10, tzOffset: 0, siteLocations: [{ patterns: ['*'], lat: 1, lng: 2 }] },
      signalSpoof: { localeEnabled: true, locale: 'en-US' },
    });
    expect(report.ok).to.equal(true);
    expect(report.profiles.imported).to.equal(1);
    expect(report.geoSpoof.applied).to.equal(false);
    expect(report.geoSpoof.error).to.be.a('string');
    expect(report.signalSpoof.applied).to.equal(true);
    expect(target.getGeoSpoofConfig().enabled).to.equal(false);
    expect(target.getSignalSpoofConfig().locale).to.equal('en-US');
  });
});
