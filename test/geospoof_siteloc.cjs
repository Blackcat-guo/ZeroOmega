'use strict';
// P3 t27 数据层断言：每站点位置的保存 / 删除 / 重校验、8 个结构化错误码、
// Sites 多 chip（≤10）、Location 必填、IANA 时区解析（TIMEZONE_UNAVAILABLE），
// 以及既有 #geo-site-locations 文本协议存储结构兼容。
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
const tokyo = { lat: 35.6762, lng: 139.6503, accuracy: 15, tzOffset: 9, label: '东京' };

const ERROR_CODES = ['INVALID_PATTERN', 'PATTERN_IN_USE', 'AT_CAPACITY', 'TOO_MANY_PATTERNS',
  'INVALID_LOCATION', 'TIMEZONE_UNAVAILABLE', 'STORAGE_ERROR', 'SUPERSEDED'];

describe('P3 t27 每站点位置数据层与错误码', () => {
  it('导出 8 个结构化错误码清单', () => {
    expect(Options.SITE_LOCATION_ERROR_CODES).to.deep.equal(ERROR_CODES);
    expect(Options.SITE_LOCATION_ERROR_CODES).to.have.length(8);
  });

  it('结构化错误码同时写入 err.name 与 err.code（background encodeError 只透传 name/message）', async () => {
    const err = await rejects(newOptions().saveSiteLocation({ sites: [], ...tokyo }));
    expect(err.code).to.equal('INVALID_PATTERN');
    expect(err.name).to.equal('INVALID_PATTERN');
    expect(err.message).to.be.a('string').and.not.equal('');
  });

  describe('saveSiteLocation：保存与规范化', () => {
    it('新增一条：站点 chip（字符串）与 Location 保存到 geoSpoof.siteLocations，revision 推进', async () => {
      const opts = newOptions();
      const before = opts.getGeoSpoofConfig();
      const saved = await opts.saveSiteLocation({
        sites: 'example.com, *.example.org, =exact.example.net',
        ...tokyo,
      });
      expect(saved).to.have.length(1);
      const loc = saved[0];
      expect(loc.id).to.be.a('string').and.match(/^loc-/);
      expect(loc.patterns).to.deep.equal(['example.com', '*.example.org', '=exact.example.net']);
      expect(loc.lat).to.equal(35.6762);
      expect(loc.lng).to.equal(139.6503);
      expect(loc.accuracy).to.equal(15);
      expect(loc.tzOffset).to.equal(9);
      expect(loc.label).to.equal('东京');
      expect(opts.getGeoSpoofConfig().revision).to.be.greaterThan(before.revision || 0);
      expect(opts.getGeoSpoofConfig().siteLocations).to.deep.equal(saved);
      expect(opts.getGeoSpoofConfig().lat).to.equal(0); // 主位置未被改动
    });

    it('sites 数组逐条 chip；支持 geosite: 站点组与 list: 外链 token，且去重', async () => {
      const opts = newOptions();
      const saved = await opts.saveSiteLocation({
        sites: ['a.example.com', 'A.EXAMPLE.COM', 'geosite:cn@cn', 'list:https://example.com/rules.txt'],
        ...tokyo,
      });
      expect(saved[0].patterns).to.deep.equal([
        'a.example.com',
        'geosite:cn@cn',
        'list:https://example.com/rules.txt',
      ]);
    });

    it('按 id 更新：保留 id、替换字段，不产生新条目', async () => {
      const opts = newOptions();
      const first = await opts.saveSiteLocation({ sites: ['old.example.com'], ...tokyo });
      const id = first[0].id;
      const updated = await opts.saveSiteLocation({
        id,
        sites: ['new.example.com', 'two.example.com'],
        lat: 51.5074,
        lng: -0.1278,
        accuracy: 20,
        tzOffset: 0,
        label: '伦敦',
      });
      expect(updated).to.have.length(1);
      expect(updated[0].id).to.equal(id);
      expect(updated[0].patterns).to.deep.equal(['new.example.com', 'two.example.com']);
      expect(updated[0].label).to.equal('伦敦');
      expect(updated[0].tzOffset).to.equal(0);
    });

    it('多条并存：新增第二条不影响第一条，id 不重复', async () => {
      const opts = newOptions();
      await opts.saveSiteLocation({ sites: ['a.example.com'], ...tokyo });
      const saved = await opts.saveSiteLocation({ sites: ['b.example.com'], ...tokyo });
      expect(saved).to.have.length(2);
      expect(saved[0].id).to.not.equal(saved[1].id);
      expect(saved[1].patterns).to.deep.equal(['b.example.com']);
    });

    it('嵌套 location 对象 + latitude/longitude 别名可用', async () => {
      const opts = newOptions();
      const saved = await opts.saveSiteLocation({
        sites: ['nested.example.com'],
        location: { latitude: 48.8566, longitude: 2.3522, accuracy: 30, tzOffset: 1, label: '巴黎', timezone: 'Europe/Paris' },
      });
      expect(saved[0].lat).to.equal(48.8566);
      expect(saved[0].lng).to.equal(2.3522);
      expect(saved[0].label).to.equal('巴黎');
      expect(saved[0].timezone).to.equal('Europe/Paris');
    });
  });

  describe('Sites 多 chip 校验（≤10）', () => {
    it('空站点（空串 / 空数组 / 缺省）拒绝：INVALID_PATTERN', async () => {
      for (const sites of ['', ' , , ', [], undefined, null]) {
        const err = await rejects(newOptions().saveSiteLocation({ sites, ...tokyo }));
        expect(err.code, JSON.stringify(sites)).to.equal('INVALID_PATTERN');
      }
    });

    it('11 个站点拒绝：TOO_MANY_PATTERNS；10 个允许', async () => {
      const chips = Array.from({ length: 11 }, (_, i) => `s${i}.example.com`);
      const err = await rejects(newOptions().saveSiteLocation({ sites: chips, ...tokyo }));
      expect(err.code).to.equal('TOO_MANY_PATTERNS');
      const saved = await newOptions().saveSiteLocation({ sites: chips.slice(0, 10), ...tokyo });
      expect(saved[0].patterns).to.have.length(10);
    });

    it('非法语法拒绝：裸 *、带路径、查询串、非法 geosite token 均为 INVALID_PATTERN', async () => {
      for (const bad of ['*', 'example.com/path', 'example.com?x=1', 'geosite:', 'geosite:Bad_Name', 'ftp://example.com']) {
        const err = await rejects(newOptions().saveSiteLocation({ sites: [bad], ...tokyo }));
        expect(err.code, bad).to.equal('INVALID_PATTERN');
      }
    });

    it('IDN 模式规范化为 punycode', async () => {
      const saved = await newOptions().saveSiteLocation({ sites: ['例え.jp'], ...tokyo });
      expect(saved[0].patterns).to.deep.equal(['xn--r8jz45g.jp']);
    });
  });

  describe('Location 必填与范围校验', () => {
    it('缺少 lat 或 lng：INVALID_LOCATION（提示需选择地点）', async () => {
      const err1 = await rejects(newOptions().saveSiteLocation({ sites: ['a.example.com'], lng: 1 }));
      expect(err1.code).to.equal('INVALID_LOCATION');
      expect(err1.message).to.contain('地点');
      const err2 = await rejects(newOptions().saveSiteLocation({ sites: ['a.example.com'], lat: 1 }));
      expect(err2.code).to.equal('INVALID_LOCATION');
      const err3 = await rejects(newOptions().saveSiteLocation({ sites: ['a.example.com'], lat: '', lng: 1 }));
      expect(err3.code).to.equal('INVALID_LOCATION');
    });

    it('经纬度越界 / 精度为负 / 时区偏移越界：INVALID_LOCATION', async () => {
      let err = await rejects(newOptions().saveSiteLocation({ sites: ['a.example.com'], lat: 91, lng: 0 }));
      expect(err.code).to.equal('INVALID_LOCATION');
      err = await rejects(newOptions().saveSiteLocation({ sites: ['a.example.com'], lat: 0, lng: -181 }));
      expect(err.code).to.equal('INVALID_LOCATION');
      err = await rejects(newOptions().saveSiteLocation({ sites: ['a.example.com'], lat: 0, lng: 0, accuracy: -1 }));
      expect(err.code).to.equal('INVALID_LOCATION');
      err = await rejects(newOptions().saveSiteLocation({ sites: ['a.example.com'], lat: 0, lng: 0, tzOffset: 15 }));
      expect(err.code).to.equal('INVALID_LOCATION');
    });
  });

  describe('IANA 时区解析与时区不可用', () => {
    it('合法 IANA 时区被规范化保存（Asia/Tokyo）', async () => {
      const saved = await newOptions().saveSiteLocation({ sites: ['a.example.com'], ...tokyo, timezone: 'Asia/Tokyo' });
      expect(saved[0].timezone).to.equal('Asia/Tokyo');
      expect(newOptions().getGeoSpoofConfig().siteLocations).to.deep.equal([]);
    });

    it('未提供 timezone 时不写入该字段（兼容旧结构）', async () => {
      const opts = newOptions();
      await opts.saveSiteLocation({ sites: ['a.example.com'], ...tokyo });
      expect('timezone' in opts._options.geoSpoof.siteLocations[0]).to.equal(false);
    });

    it('无法解析的时区名、固定偏移 fallback（Etc/GMT+9、纯数字）→ TIMEZONE_UNAVAILABLE 且不落盘', async () => {
      for (const bad of ['Not/AZone', 'Asia/Atlantis', 'Etc/GMT+9', 'Etc/GMT-9', '+09:00', '9']) {
        const opts = newOptions();
        const err = await rejects(opts.saveSiteLocation({ sites: ['a.example.com'], ...tokyo, timezone: bad }));
        expect(err.code, bad).to.equal('TIMEZONE_UNAVAILABLE');
        expect(opts._options.geoSpoof).to.equal(undefined);
      }
    });
  });

  describe('冲突、容量、并发与存储错误', () => {
    it('跨条目重复站点：PATTERN_IN_USE 且带 ownerId（大小写归一后判重）', async () => {
      const opts = newOptions();
      const first = await opts.saveSiteLocation({ sites: ['dup.example.com'], ...tokyo });
      const err = await rejects(opts.saveSiteLocation({ sites: ['DUP.example.com'], ...tokyo }));
      expect(err.code).to.equal('PATTERN_IN_USE');
      expect(err.name).to.equal('PATTERN_IN_USE');
      expect(err.ownerId).to.equal(first[0].id);
      expect(err.message).to.contain('ownerId: ' + first[0].id);
      expect(opts.getGeoSpoofConfig().siteLocations).to.have.length(1);
    });

    it('更新自身时不含自身冲突；换成别条已占用的站点则拒绝', async () => {
      const opts = newOptions();
      const a = await opts.saveSiteLocation({ sites: ['a.example.com'], ...tokyo });
      await opts.saveSiteLocation({ sites: ['b.example.com'], ...tokyo });
      const same = await opts.saveSiteLocation({ id: a[0].id, sites: ['a.example.com', 'c.example.com'], ...tokyo });
      expect(same[0].patterns).to.deep.equal(['a.example.com', 'c.example.com']);
      const err = await rejects(opts.saveSiteLocation({ id: a[0].id, sites: ['b.example.com'], ...tokyo }));
      expect(err.code).to.equal('PATTERN_IN_USE');
    });

    it('第 51 条：AT_CAPACITY；50 条允许', async () => {
      const opts = newOptions();
      const many = Array.from({ length: 50 }, (_, i) => i).map((i) => ({
        id: `loc-${i}`, patterns: [`s${i}.example.com`], lat: 1, lng: 2, accuracy: 10, tzOffset: 0, label: '',
      }));
      await opts.setGeoSpoofConfig({ ...baseGeo, siteLocations: many });
      const err = await rejects(opts.saveSiteLocation({ sites: ['one-more.example.com'], ...tokyo }));
      expect(err.code).to.equal('AT_CAPACITY');
      // 更新已有不占新容量
      const updated = await opts.saveSiteLocation({ id: 'loc-0', sites: ['s0b.example.com'], ...tokyo });
      expect(updated).to.have.length(50);
    });

    it('携带过期 revision：SUPERSEDED 且不覆盖（保存与删除）', async () => {
      const opts = newOptions();
      const saved = await opts.setGeoSpoofConfig({ ...baseGeo, siteLocations: [{ patterns: ['a.example.com'], ...tokyo }] });
      const stale = saved.revision - 1;
      const err = await rejects(opts.saveSiteLocation({ sites: ['b.example.com'], ...tokyo, revision: stale }));
      expect(err.code).to.equal('SUPERSEDED');
      const rem = await rejects(opts.removeSiteLocation('loc-0', stale));
      expect(rem.code).to.equal('SUPERSEDED');
      expect(opts.getGeoSpoofConfig().siteLocations).to.have.length(1);
    });

    it('写入失败映射为 STORAGE_ERROR', async () => {
      const opts = newOptions();
      opts._setOptions = () => Promise.reject(new Error('QUOTA_BYTES exceeded'));
      const err = await rejects(opts.saveSiteLocation({ sites: ['a.example.com'], ...tokyo }));
      expect(err.code).to.equal('STORAGE_ERROR');
      expect(err.message).to.contain('QUOTA_BYTES exceeded');
    });
  });

  describe('removeSiteLocation：删除与回落', () => {
    it('删除指定条目并推进 revision；其余条目保留', async () => {
      const opts = newOptions();
      await opts.saveSiteLocation({ sites: ['a.example.com'], ...tokyo });
      const two = await opts.saveSiteLocation({ sites: ['b.example.com'], ...tokyo });
      const before = opts.getGeoSpoofConfig().revision;
      const after = await opts.removeSiteLocation(two[1].id);
      expect(after).to.have.length(1);
      expect(after[0].patterns).to.deep.equal(['a.example.com']);
      expect(opts.getGeoSpoofConfig().revision).to.be.greaterThan(before);
    });

    it('删除全部后 siteLocations 为空数组（回落主位置）', async () => {
      const opts = newOptions();
      const one = await opts.saveSiteLocation({ sites: ['a.example.com'], ...tokyo });
      const after = await opts.removeSiteLocation(one[0].id);
      expect(after).to.deep.equal([]);
      expect(opts.getGeoSpoofConfig().siteLocations).to.deep.equal([]);
    });

    it('删除不存在的 id：INVALID_LOCATION', async () => {
      const err = await rejects(newOptions().removeSiteLocation('nope'));
      expect(err.code).to.equal('INVALID_LOCATION');
    });
  });

  describe('revalidateSiteLocations：后台重校验（不写回）', () => {
    it('全部合法：ok=true、issues 为空、返回规范化条目（含 timezone）', async () => {
      const opts = newOptions();
      await opts.saveSiteLocation({ sites: ['a.example.com', 'geosite:cn@cn'], ...tokyo, timezone: 'Asia/Tokyo' });
      const before = JSON.stringify(opts._options);
      const result = await opts.revalidateSiteLocations();
      expect(result.ok).to.equal(true);
      expect(result.issues).to.deep.equal([]);
      expect(result.siteLocations).to.have.length(1);
      expect(result.siteLocations[0].timezone).to.equal('Asia/Tokyo');
      expect(result.siteLocations[0].patterns).to.deep.equal(['a.example.com', 'geosite:cn@cn']);
      expect(JSON.stringify(opts._options)).to.equal(before); // 只读
    });

    it('逐条报告结构化 issue：越界经纬度 / 坏时区 / 非法站点 / 重复站点 / 重复 id', async () => {
      const opts = newOptions({
        geoSpoof: {
          ...baseGeo, revision: 5,
          siteLocations: [
            { id: 'ok', patterns: ['ok.example.com'], ...tokyo, timezone: 'Asia/Tokyo' },
            { id: 'badlat', patterns: ['lat.example.com'], lat: 999, lng: 2 },
            { id: 'badtz', patterns: ['tz.example.com'], lat: 1, lng: 2, timezone: 'Etc/GMT+9' },
            { id: 'badpat', patterns: ['*'], lat: 1, lng: 2 },
            { id: 'duppat', patterns: ['OK.example.com'], lat: 1, lng: 2 },
            { id: 'ok', patterns: ['second.example.com'], lat: 1, lng: 2 },
            { id: 'many', patterns: Array.from({ length: 11 }, (_, i) => `m${i}.example.com`), lat: 1, lng: 2 },
          ],
        },
      });
      const result = await opts.revalidateSiteLocations();
      expect(result.ok).to.equal(false);
      expect(result.revision).to.equal(5);
      expect(result.siteLocations.map((l) => l.id)).to.deep.equal(['ok']);
      const codes = result.issues.map((i) => `${i.id}:${i.code}`);
      expect(codes).to.deep.equal([
        'badlat:INVALID_LOCATION',
        'badtz:TIMEZONE_UNAVAILABLE',
        'badpat:INVALID_PATTERN',
        'duppat:PATTERN_IN_USE',
        'ok:INVALID_LOCATION',
        'many:TOO_MANY_PATTERNS',
      ]);
    });

    it('从未保存过：ok=true、空列表、revision=0', async () => {
      const result = await newOptions().revalidateSiteLocations();
      expect(result).to.deep.equal({ ok: true, siteLocations: [], issues: [], revision: 0 });
    });
  });

  describe('#geo-site-locations 文本协议与存储结构兼容', () => {
    it('旧文本协议的六字段条目仍可保存（不新增 timezone 字段）', async () => {
      const opts = newOptions();
      // 与 ui/options.js parseSiteLocations 相同的形状：id/patterns/lat/lng/tzOffset/accuracy/label
      const legacy = [{
        id: 'loc-0', patterns: ['site-a.localtest.me', '*.site-b.example'],
        lat: 35.6762, lng: 139.6503, tzOffset: 9, accuracy: 10, label: '东京',
      }];
      const saved = await opts.setGeoSpoofConfig({ ...baseGeo, siteLocations: legacy });
      expect(saved.siteLocations).to.deep.equal(legacy);
      expect(Object.keys(opts._options.geoSpoof.siteLocations[0]).sort()).to.deep.equal(
        ['accuracy', 'id', 'label', 'lat', 'lng', 'patterns', 'tzOffset']);
      expect('timezone' in opts._options.geoSpoof.siteLocations[0]).to.equal(false);
      expect(await opts.revalidateSiteLocations()).to.include({ ok: true });
    });

    it('setGeoSpoofConfig 保留并校验条目 timezone；非法时区 TIMEZONE_UNAVAILABLE', async () => {
      const opts = newOptions();
      const saved = await opts.setGeoSpoofConfig({
        ...baseGeo,
        siteLocations: [{ id: 'loc-0', patterns: ['a.example.com'], ...tokyo, timezone: 'Asia/Tokyo' }],
      });
      expect(saved.siteLocations[0].timezone).to.equal('Asia/Tokyo');
      // getGeoSpoofConfig → 再存一次仍保留 timezone（UI 整表单往返）
      const roundtrip = await opts.setGeoSpoofConfig({ ...saved });
      expect(roundtrip.siteLocations[0].timezone).to.equal('Asia/Tokyo');
      const err = await rejects(opts.setGeoSpoofConfig({
        ...baseGeo,
        siteLocations: [{ id: 'loc-0', patterns: ['a.example.com'], ...tokyo, timezone: 'Mars/Olympus' }],
      }));
      expect(err.code).to.equal('TIMEZONE_UNAVAILABLE');
    });

    it('setGeoSpoofConfig 重复站点同样带 ownerId 且 err.name 为错误码', async () => {
      const opts = newOptions();
      const err = await rejects(opts.setGeoSpoofConfig({
        ...baseGeo,
        siteLocations: [
          { id: 'loc-0', patterns: ['a.example.com'], lat: 1, lng: 2 },
          { id: 'loc-1', patterns: ['A.example.com'], lat: 1, lng: 2 },
        ],
      }));
      expect(err.code).to.equal('PATTERN_IN_USE');
      expect(err.name).to.equal('PATTERN_IN_USE');
      expect(err.ownerId).to.equal('loc-0');
      expect(err.message).to.contain('ownerId: loc-0');
    });

    it('setGeoSpoofConfig 的 siteLocations 也接受 geosite:/list: token 作为站点', async () => {
      const opts = newOptions();
      const saved = await opts.setGeoSpoofConfig({
        ...baseGeo,
        siteLocations: [{ id: 'loc-0', patterns: ['geosite:cn@cn', 'list:https://example.com/a.txt'], ...tokyo }],
      });
      expect(saved.siteLocations[0].patterns).to.deep.equal(['geosite:cn@cn', 'list:https://example.com/a.txt']);
    });

    it('未保存过 geoSpoof 时 getGeoSpoofConfig 仍保持旧的 8 字段结构；saveSiteLocation 不破坏 favorites 等既有字段', async () => {
      const opts = newOptions();
      expect(Object.keys(opts.getGeoSpoofConfig()).sort()).to.deep.equal(
        ['accuracy', 'enabled', 'lat', 'lng', 'scopeList', 'scopeMode', 'siteLocations', 'tzOffset']);
      await opts.saveFavorite({ latitude: 1, longitude: 2, city: 'Tokyo' });
      await opts.saveSiteLocation({ sites: ['a.example.com'], ...tokyo });
      const cfg = opts.getGeoSpoofConfig();
      expect(cfg.favorites).to.have.length(1);
      expect(cfg.favorites[0].city).to.equal('Tokyo');
      expect(cfg.siteLocations).to.have.length(1);
    });
  });
});
