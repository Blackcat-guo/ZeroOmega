'use strict';
/* P3-GEO-09 Reported Language match 模式：
   - ui/geospoof-locale-map.js 静态表：时区/偏移 → 语言；未知时区不改写
   - options.coffee：signalSpoof.localeMode 三态 off / match / custom 的读写与校验（旧 localeEnabled 兼容）
   - ui/geospoof-content.js：match 由伪时区推语言，站点位置时区参与（3.5.5） */
const { expect } = require('chai');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');
const content = require('../ui/geospoof-content.js');
const LocaleMap = require('../ui/geospoof-locale-map.js');

const newOptions = (initial) => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = initial || {};
  opts._setOptions = (changes) => {
    opts._options = Object.assign({}, opts._options, changes);
    return Promise.resolve();
  };
  return opts;
};

describe('P3-GEO-09 locale map：时区 → 语言（静态表）', () => {
  it('Tokyo → ja-JP，New York → en-US，Paris → fr-FR', () => {
    expect(LocaleMap.localeForTimezone('Asia/Tokyo')).to.equal('ja-JP');
    expect(LocaleMap.localeForTimezone('America/New_York')).to.equal('en-US');
    expect(LocaleMap.localeForTimezone('Europe/Paris')).to.equal('fr-FR');
  });

  it('未知时区返回空串（调用方据此不改写）', () => {
    expect(LocaleMap.localeForTimezone('Mars/Phobos')).to.equal('');
    expect(LocaleMap.localeForTimezone('')).to.equal('');
    expect(LocaleMap.localeForTimezone(null)).to.equal('');
    expect(LocaleMap.localeForTimezone('../../etc/passwd')).to.equal('');
  });

  it('旧名/别名归一到规范名', () => {
    expect(LocaleMap.localeForTimezone('Asia/Calcutta')).to.equal('en-IN');
    expect(LocaleMap.localeForTimezone('Europe/Kiev')).to.equal('uk-UA');
    expect(LocaleMap.localeForTimezone('US/Eastern')).to.equal('en-US');
    expect(LocaleMap.localeForTimezone('asia/tokyo')).to.equal('ja-JP');
  });

  it('偏移（小时）按代表时区推断：9 → ja-JP，-5 → en-US，1 → fr-FR', () => {
    expect(LocaleMap.localeForOffset(9)).to.equal('ja-JP');
    expect(LocaleMap.localeForOffset(-5)).to.equal('en-US');
    expect(LocaleMap.localeForOffset(1)).to.equal('fr-FR');
    expect(LocaleMap.localeForOffset(8)).to.equal('zh-CN');
  });

  it('没有代表时区的偏移返回空串', () => {
    expect(LocaleMap.localeForOffset(13.25)).to.equal('');
    expect(LocaleMap.localeForOffset(NaN)).to.equal('');
    expect(LocaleMap.localeForOffset(undefined)).to.equal('');
  });

  it('resolveLocale 优先用 IANA 时区，其次用偏移', () => {
    expect(LocaleMap.resolveLocale({ timezone: 'Europe/Paris', tzOffset: 9 })).to.equal('fr-FR');
    expect(LocaleMap.resolveLocale({ timezone: 'Unknown/Zone', tzOffset: 9 })).to.equal('ja-JP');
    expect(LocaleMap.resolveLocale({ tzOffset: 9 })).to.equal('ja-JP');
    expect(LocaleMap.resolveLocale({ timezone: 'Unknown/Zone', tzOffset: 13.25 })).to.equal('');
    expect(LocaleMap.resolveLocale({})).to.equal('');
  });

  it('表里每个值都是合法语言标签', () => {
    for (const zone of Object.keys(LocaleMap.TIMEZONE_LOCALE)) {
      expect(LocaleMap.TIMEZONE_LOCALE[zone], zone).to.match(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
    }
  });
});

describe('P3-GEO-09 Options：localeMode 三态', () => {
  it('默认 off；旧数据 localeEnabled=true 视为 custom', () => {
    expect(newOptions().getSignalSpoofConfig().localeMode).to.equal('off');
    const opts = newOptions({ signalSpoof: { localeEnabled: true, locale: 'ja-JP' } });
    const cfg = opts.getSignalSpoofConfig();
    expect(cfg.localeMode).to.equal('custom');
    expect(cfg.localeEnabled).to.equal(true);
    expect(cfg.locale).to.equal('ja-JP');
  });

  it('保存 match 后读回 match，且不需要手填语言标签', async () => {
    const opts = newOptions();
    const cfg = await opts.setSignalSpoofConfig({ localeMode: 'match', workerEnabled: true });
    expect(cfg.localeMode).to.equal('match');
    expect(cfg.locale).to.equal('');
    expect(cfg.localeEnabled).to.equal(false);
    expect(opts.getSignalSpoofConfig().localeMode).to.equal('match');
  });

  it('保存 off 后读回 off', async () => {
    const opts = newOptions();
    const cfg = await opts.setSignalSpoofConfig({ localeMode: 'off', localeEnabled: true, locale: 'ja-JP' });
    expect(cfg.localeMode).to.equal('off');
    expect(cfg.localeEnabled).to.equal(false);
  });

  it('custom 模式保留手填标签', async () => {
    const opts = newOptions();
    const cfg = await opts.setSignalSpoofConfig({ localeMode: 'custom', locale: 'fr-FR' });
    expect(cfg.localeMode).to.equal('custom');
    expect(cfg.localeEnabled).to.equal(true);
    expect(cfg.locale).to.equal('fr-FR');
  });

  it('非法 localeMode 被拒绝', async () => {
    const opts = newOptions();
    let err = null;
    try { await opts.setSignalSpoofConfig({ localeMode: 'auto' }); } catch (e) { err = e; }
    expect(!!err).to.equal(true);
    expect(err.message).to.contain('off、match、custom');
    expect(opts.getSignalSpoofConfig().localeMode).to.equal('off');
  });

  it('custom 模式仍校验语言标签格式', async () => {
    const opts = newOptions();
    let err = null;
    try { await opts.setSignalSpoofConfig({ localeMode: 'custom', locale: 'not a tag' }); } catch (e) { err = e; }
    expect(!!err).to.equal(true);
  });
});

describe('P3-GEO-09 content：match 由伪时区推语言', () => {
  const baseGeo = (patch) => Object.assign({
    enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 20, tzOffset: 9,
    scopeMode: 'all', scopeList: [], siteLocations: []
  }, patch || {});

  it('normalizeLocaleMode：localeMode 优先，旧 localeEnabled 兼容', () => {
    expect(content.normalizeLocaleMode({ localeMode: 'match' })).to.equal('match');
    expect(content.normalizeLocaleMode({ localeMode: 'custom', localeEnabled: false })).to.equal('custom');
    expect(content.normalizeLocaleMode({ localeEnabled: true, locale: 'ja-JP' })).to.equal('custom');
    expect(content.normalizeLocaleMode({ localeEnabled: false })).to.equal('off');
    expect(content.normalizeLocaleMode({})).to.equal('off');
    expect(content.normalizeLocaleMode(null)).to.equal('off');
  });

  it('match + 偏移 9 → ja-JP，localeEnabled=true', () => {
    const cfg = content.resolveConfig(baseGeo(), { localeMode: 'match' }, 'https://example.com/');
    expect(cfg.localeMode).to.equal('match');
    expect(cfg.locale).to.equal('ja-JP');
    expect(cfg.localeEnabled).to.equal(true);
  });

  it('match + 偏移 -5 → en-US（New York 代表时区）', () => {
    const cfg = content.resolveConfig(baseGeo({ tzOffset: -5 }), { localeMode: 'match' }, 'https://example.com/');
    expect(cfg.locale).to.equal('en-US');
  });

  it('match + 未知偏移 13.25 → 不改写（locale 清空、localeEnabled=false）', () => {
    const cfg = content.resolveConfig(baseGeo({ tzOffset: 13.25 }), { localeMode: 'match' }, 'https://example.com/');
    expect(cfg.locale).to.equal('');
    expect(cfg.localeEnabled).to.equal(false);
    expect(content.isActive(cfg)).to.equal(true); // geo 仍开启
  });

  it('仅 match（geo 关闭）+ 无法推断 → 不激活、不注入', () => {
    const geo = baseGeo({ enabled: false, tzOffset: 13.25 });
    expect(content.resolveConfig(geo, { localeMode: 'match' }, 'https://example.com/')).to.equal(null);
  });

  it('仅 match（geo 关闭）+ 可推断 → 注入 locale，geo 仍关', () => {
    const geo = baseGeo({ enabled: false });
    const cfg = content.resolveConfig(geo, { localeMode: 'match' }, 'https://example.com/');
    expect(cfg.enabled).to.equal(false);
    expect(cfg.localeEnabled).to.equal(true);
    expect(cfg.locale).to.equal('ja-JP');
  });

  it('custom 模式不受 match 推断影响，保留手填标签', () => {
    const cfg = content.resolveConfig(baseGeo(), { localeMode: 'custom', localeEnabled: true, locale: 'de-DE' }, 'https://example.com/');
    expect(cfg.localeMode).to.equal('custom');
    expect(cfg.locale).to.equal('de-DE');
    expect(cfg.localeEnabled).to.equal(true);
  });

  it('match 下不受旧 locale 字段干扰（即使残留 ja-JP，仍按当前时区推）', () => {
    const cfg = content.resolveConfig(baseGeo({ tzOffset: 1 }), { localeMode: 'match', locale: 'ja-JP' }, 'https://example.com/');
    expect(cfg.locale).to.equal('fr-FR');
  });

  it('站点位置时区参与 match：两个站点推得不同语言（3.5.5）', () => {
    const geo = baseGeo({
      tzOffset: 8,
      siteLocations: [
        { id: 'loc-jp', patterns: ['jp.example.com'], lat: 35.68, lng: 139.65, tzOffset: 9, accuracy: 20, label: 'Tokyo' },
        { id: 'loc-fr', patterns: ['fr.example.com'], lat: 48.86, lng: 2.35, tzOffset: 1, accuracy: 20, label: 'Paris', timezone: 'Europe/Paris' }
      ]
    });
    const a = content.resolveConfig(geo, { localeMode: 'match' }, 'https://jp.example.com/');
    const b = content.resolveConfig(geo, { localeMode: 'match' }, 'https://fr.example.com/');
    const c = content.resolveConfig(geo, { localeMode: 'match' }, 'https://other.example.com/');
    expect(a.locale).to.equal('ja-JP');
    expect(b.locale).to.equal('fr-FR');
    expect(b.timezone).to.equal('Europe/Paris');
    expect(c.locale).to.equal('zh-CN');
  });

  it('站点位置的 IANA 时区优先于其偏移（即使偏移不准）', () => {
    const geo = baseGeo({
      tzOffset: 8,
      siteLocations: [
        { id: 'loc-us', patterns: ['us.example.com'], lat: 40.7, lng: -74, tzOffset: 9, accuracy: 20, timezone: 'America/New_York' }
      ]
    });
    const cfg = content.resolveConfig(geo, { localeMode: 'match' }, 'https://us.example.com/');
    expect(cfg.locale).to.equal('en-US');
    expect(cfg.timezone).to.equal('America/New_York');
  });

  it('自定义语言标签模式下站点位置时区不改变 locale', () => {
    const geo = baseGeo({
      tzOffset: 9,
      siteLocations: [{ id: 'loc-fr', patterns: ['fr.example.com'], lat: 48.86, lng: 2.35, tzOffset: 1, accuracy: 20, timezone: 'Europe/Paris' }]
    });
    const cfg = content.resolveConfig(geo, { localeMode: 'custom', localeEnabled: true, locale: 'de-DE' }, 'https://fr.example.com/');
    expect(cfg.locale).to.equal('de-DE');
  });
});

describe('D2 IANA 细化：ICU 全时区覆盖与引擎规范化回退', () => {
  it('Intl.supportedValuesOf("timeZone") 的每个时区都能映射到合法语言标签（418/418）', () => {
    const zones = Intl.supportedValuesOf('timeZone');
    expect(zones.length).to.be.at.least(400);
    const missing = zones.filter((z) => !LocaleMap.localeForTimezone(z));
    expect(missing, 'missing: ' + missing.join(',')).to.deep.equal([]);
    for (const z of zones) {
      expect(LocaleMap.localeForTimezone(z), z).to.match(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
    }
  });

  it('新补时区的地区主语言正确（America/Coyhaique、Pacific/Kanton、阿根廷内陆、不丹、南极、阿达克）', () => {
    expect(LocaleMap.localeForTimezone('America/Coyhaique')).to.equal('es-CL');
    expect(LocaleMap.localeForTimezone('Pacific/Kanton')).to.equal('en-KI');
    expect(LocaleMap.localeForTimezone('America/Argentina/Catamarca')).to.equal('es-AR');
    expect(LocaleMap.localeForTimezone('America/Argentina/Ushuaia')).to.equal('es-AR');
    expect(LocaleMap.localeForTimezone('Asia/Thimphu')).to.equal('dz-BT');
    expect(LocaleMap.localeForTimezone('Antarctica/Troll')).to.equal('nb-NO');
    expect(LocaleMap.localeForTimezone('America/Adak')).to.equal('en-US');
    expect(LocaleMap.localeForTimezone('America/Godthab')).to.equal('kl-GL');
    expect(LocaleMap.localeForTimezone('Pacific/Pitcairn')).to.equal('en-PN');
    expect(LocaleMap.localeForTimezone('Europe/Mariehamn')).to.equal('sv-AX');
    expect(LocaleMap.localeForTimezone('Indian/Kerguelen')).to.equal('fr-TF');
  });

  it('别名经引擎 ICU 规范化后回表：Asia/Kolkata → Asia/Calcutta → en-IN；America/Nuuk/America/Godthab → kl-GL', () => {
    expect(LocaleMap.canonicalIanaName('Asia/Kolkata')).to.be.a('string').and.not.equal('');
    expect(LocaleMap.localeForTimezone('Asia/Kolkata')).to.equal('en-IN');
    expect(LocaleMap.localeForTimezone('America/Nuuk')).to.equal('kl-GL');
    expect(LocaleMap.localeForTimezone('America/Godthab')).to.equal('kl-GL');
    expect(LocaleMap.localeForTimezone('Asia/Ho_Chi_Minh')).to.equal('vi-VN');
    expect(LocaleMap.localeForTimezone('asia/ho_chi_minh')).to.equal('vi-VN');
    expect(LocaleMap.localeForTimezone('Asia/Saigon')).to.equal('vi-VN');
    expect(LocaleMap.localeForTimezone('Asia/Calcutta')).to.equal('en-IN');
  });

  it('固定偏移 id 与未知 id 不当作 IANA 依据：Etc/GMT-9、UTC、纯偏移、Mars/Phobos 返回空串', () => {
    for (const z of ['Etc/GMT-9', 'Etc/GMT+5', 'Etc/UTC', 'UTC', 'GMT', '+05:30', '-03:00', 'Mars/Phobos', 'Invalid/Zone', '', null]) {
      expect(LocaleMap.localeForTimezone(z), String(z)).to.equal('');
      expect(LocaleMap.isKnownIanaZone(z), String(z)).to.equal(false);
    }
    expect(LocaleMap.isKnownIanaZone('Asia/Tokyo')).to.equal(true);
    expect(LocaleMap.isKnownIanaZone('America/Coyhaique')).to.equal(true);
    expect(LocaleMap.canonicalIanaName('Mars/Phobos')).to.equal('');
    expect(LocaleMap.canonicalIanaName('Etc/GMT-9')).to.equal('');
  });

  it('resolveLocale({timezone,tzOffset}) 语义不变：IANA 优先，未知 IANA 时回退偏移代表时区', () => {
    expect(LocaleMap.resolveLocale({ timezone: 'America/Coyhaique', tzOffset: 9 })).to.equal('es-CL');
    expect(LocaleMap.resolveLocale({ timezone: 'Asia/Kolkata', tzOffset: -5 })).to.equal('en-IN');
    expect(LocaleMap.resolveLocale({ timezone: 'Etc/GMT-9', tzOffset: 9 })).to.equal('ja-JP');
    expect(LocaleMap.resolveLocale({ timezone: 'Unknown/Zone' })).to.equal('');
  });
});