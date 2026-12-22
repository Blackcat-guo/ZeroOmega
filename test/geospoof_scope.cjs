'use strict';
// GeoSpoof 作用范围（allowlist/denylist）与每站点位置。
const { expect } = require('chai');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');

const newOptions = () => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = {};
  opts._setOptions = (changes) => {
    opts._options = Object.assign({}, opts._options, changes);
    return Promise.resolve();
  };
  return opts;
};

describe('Options#geoSpoof scope + siteLocations', () => {
  it('默认 scope 是 all，scopeList 和 siteLocations 为空', () => {
    const c = newOptions().getGeoSpoofConfig();
    expect(c.scopeMode).to.equal('all');
    expect(c.scopeList).to.deep.equal([]);
    expect(c.siteLocations).to.deep.equal([]);
  });

  it('保存 allowlist + scopeList 并读回', async () => {
    const opts = newOptions();
    const c = await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 10, tzOffset: 0, scopeMode: 'allowlist', scopeList: ['a.com', ' *.b.com '] });
    expect(c.scopeMode).to.equal('allowlist');
    expect(c.scopeList).to.deep.equal(['a.com', '*.b.com']);
  });

  it('保存 siteLocations 并读回', async () => {
    const opts = newOptions();
    const c = await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 10, tzOffset: 0,
      siteLocations: [{ patterns: ['twitch.tv', '*.twitch.tv'], lat: 19.43, lng: -99.13, tzOffset: -6, accuracy: 20, label: 'Mexico City' }] });
    expect(c.siteLocations).to.have.length(1);
    expect(c.siteLocations[0].patterns).to.deep.equal(['twitch.tv', '*.twitch.tv']);
    expect(c.siteLocations[0].lat).to.equal(19.43);
    expect(c.siteLocations[0].tzOffset).to.equal(-6);
    expect(c.siteLocations[0].label).to.equal('Mexico City');
  });

  it('保存部分字段不会丢掉已有 scope/siteLocations', async () => {
    const opts = newOptions();
    await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 10, tzOffset: 0,
      scopeMode: 'denylist', scopeList: ['x.com'],
      siteLocations: [{ patterns: ['t.com'], lat: 3, lng: 4, tzOffset: 1 }] });
    const c = await opts.setGeoSpoofConfig({ enabled: true, lat: 5, lng: 6, accuracy: 10, tzOffset: 0 });
    expect(c.scopeMode).to.equal('denylist');
    expect(c.scopeList).to.deep.equal(['x.com']);
    expect(c.siteLocations).to.have.length(1);
    expect(c.lat).to.equal(5);
  });

  it('非法 scopeMode / 非法 siteLocations 被拒绝', async () => {
    const opts = newOptions();
    let err = null;
    try { await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 10, tzOffset: 0, scopeMode: 'bogus' }); } catch (e) { err = e; }
    expect(!!err).to.equal(true);
    err = null;
    try { await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 10, tzOffset: 0, siteLocations: [{ patterns: ['a.com'], lat: 999, lng: 0, tzOffset: 0 }] }); } catch (e) { err = e; }
    expect(!!err).to.equal(true);
  });
});
