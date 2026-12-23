'use strict';
// P1-GEO-09 数据层断言：geoSpoof / signalSpoof 的 revision 字段与写入前比较。
// 说明：本文件只覆盖 Options API 一侧；ui/geospoof-page.js、ui/geospoof-content.js
// 的 storage.onChanged 与模块顺序断言由对应 UI/注入任务追加，不要覆盖本文件。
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

describe('P1-GEO-09 geoSpoof revision（数据层）', () => {
  it('从未保存过时旧结构不变：读取结果不含 revision', () => {
    const opts = newOptions();
    const cfg = opts.getGeoSpoofConfig();
    expect('revision' in cfg).to.equal(false);
    expect(Object.keys(cfg).sort()).to.deep.equal(
      ['accuracy', 'enabled', 'lat', 'lng', 'scopeList', 'scopeMode', 'siteLocations', 'tzOffset']);
  });

  it('旧数据没有 revision 时视为 0，仍可读', () => {
    const opts = newOptions({ geoSpoof: { enabled: true, lat: 1, lng: 2, accuracy: 10, tzOffset: 0 } });
    const cfg = opts.getGeoSpoofConfig();
    expect(cfg.revision).to.equal(0);
    expect(cfg.lat).to.equal(1);
    expect(cfg.favorites).to.deep.equal([]);
  });

  it('连续写入时 revision 严格递增（max(Date.now(), prev+1)）', async () => {
    const opts = newOptions();
    const first = await opts.setGeoSpoofConfig(baseGeo);
    expect(first.revision).to.be.a('number').and.greaterThan(0);
    const second = await opts.setGeoSpoofConfig({ ...baseGeo, lat: 1 });
    expect(second.revision).to.be.greaterThan(first.revision);
    const third = await opts.setGeoSpoofConfig({ ...baseGeo, lat: 2 });
    expect(third.revision).to.be.greaterThan(second.revision);
  });

  it('旧 revision 的写入被忽略（STALE_REVISION），不覆盖新值', async () => {
    const opts = newOptions();
    const saved = await opts.setGeoSpoofConfig(baseGeo);
    const err = await rejects(opts.setGeoSpoofConfig({ ...baseGeo, lat: -10, revision: saved.revision - 1 }));
    expect(err.code).to.equal('STALE_REVISION');
    expect(opts.getGeoSpoofConfig().lat).to.equal(baseGeo.lat);
    expect(opts.getGeoSpoofConfig().revision).to.equal(saved.revision);
  });

  it('携带当前或更大 revision 的写入被接受，并继续递增', async () => {
    const opts = newOptions();
    const saved = await opts.setGeoSpoofConfig(baseGeo);
    const current = await opts.setGeoSpoofConfig({ ...baseGeo, lat: 10, revision: saved.revision });
    expect(current.lat).to.equal(10);
    expect(current.revision).to.be.greaterThan(saved.revision);
    const ahead = await opts.setGeoSpoofConfig({ ...baseGeo, lat: 11, revision: current.revision + 1000 });
    expect(ahead.lat).to.equal(11);
    expect(ahead.revision).to.be.greaterThan(current.revision + 1000);
  });
});

describe('P1-GEO-09 signalSpoof revision（数据层）', () => {
  it('旧数据没有 revision 时视为 0', () => {
    const opts = newOptions({
      signalSpoof: { localeEnabled: true, locale: 'ja-JP', workerEnabled: true, webrtcEnabled: false, antiFingerprint: true },
    });
    expect(opts.getSignalSpoofConfig().revision).to.equal(0);
    expect(opts.getSignalSpoofConfig().locale).to.equal('ja-JP');
  });

  it('连续写入 revision 严格递增；旧 revision 写入被拒绝', async () => {
    const opts = newOptions();
    const first = await opts.setSignalSpoofConfig({ localeEnabled: true, locale: 'zh-CN', webrtcEnabled: true });
    expect(first.revision).to.be.a('number').and.greaterThan(0);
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
