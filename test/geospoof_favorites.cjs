'use strict';
// P1-GEO-13 数据层断言：Favorite 模型、增删改、上限 MAX_FAVORITES=50、AT_CAPACITY / STORAGE_ERROR。
// 说明：本文件只覆盖 Options API 一侧；chip 渲染、星标按钮、内联重命名、删除确认与
// favorites_* aria 文案由 UI 任务追加，不要覆盖本文件。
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

describe('P1-GEO-13 favorites 模型与增删改（数据层）', () => {
  it('默认空数组；保存后生成数字串 id，字段齐全，label 缺省 null', async () => {
    const opts = newOptions();
    expect(opts.getFavorites()).to.deep.equal([]);
    const list = await opts.saveFavorite({
      latitude: 39.9042, longitude: 116.4074, city: 'Beijing', country: 'CN', displayName: 'Beijing, CN',
    });
    expect(list).to.have.length(1);
    expect(list[0].id).to.match(/^\d+$/);
    expect(list[0]).to.include({ latitude: 39.9042, longitude: 116.4074, city: 'Beijing', country: 'CN', displayName: 'Beijing, CN', label: null });
    expect(opts.getFavorites()).to.deep.equal(list);
  });

  it('label 非空覆盖显示名，null/空白回退 city；displayName 缺省回退 city', async () => {
    const opts = newOptions();
    let list = await opts.saveFavorite({ latitude: 1, longitude: 2, city: 'Tokyo', label: '  Home  ' });
    expect(list[0].label).to.equal('Home');
    expect(list[0].displayName).to.equal('Tokyo');
    const id = list[0].id;
    list = await opts.saveFavorite({ id, latitude: 1, longitude: 2, city: 'Tokyo', label: null });
    expect(list[0].label).to.equal(null);
    expect(list[0].displayName).to.equal('Tokyo');
    list = await opts.saveFavorite({ latitude: 3, longitude: 4 });
    expect(list[1].displayName).to.equal('3.0000, 4.0000');
  });

  it('按 id 更新已有收藏而不新增', async () => {
    const opts = newOptions();
    const first = await opts.saveFavorite({ latitude: 10, longitude: 20, city: 'A' });
    const id = first[0].id;
    const list = await opts.saveFavorite({ id, latitude: -10, longitude: -20, city: 'B' });
    expect(list).to.have.length(1);
    expect(list[0]).to.include({ id, city: 'B', latitude: -10, longitude: -20 });
  });

  it('重命名后 label 覆盖；空值回退；未知 id 返回 NOT_FOUND', async () => {
    const opts = newOptions();
    const saved = await opts.saveFavorite({ latitude: 1, longitude: 2, city: 'Paris' });
    const id = saved[0].id;
    const renamed = await opts.renameFavorite(id, 'Office');
    expect(renamed[0].label).to.equal('Office');
    expect(opts.getFavorites()[0].label).to.equal('Office');
    const cleared = await opts.renameFavorite(id, '   ');
    expect(cleared[0].label).to.equal(null);
    const err = await rejects(opts.renameFavorite('missing', 'X'));
    expect(err.code).to.equal('NOT_FOUND');
  });

  it('删除后 favorites 长度减 1；再次删除返回 NOT_FOUND', async () => {
    const opts = newOptions();
    const a = await opts.saveFavorite({ latitude: 1, longitude: 2, city: 'A' });
    const b = await opts.saveFavorite({ latitude: 3, longitude: 4, city: 'B' });
    expect(b).to.have.length(2);
    const left = await opts.removeFavorite(a[0].id);
    expect(left).to.have.length(1);
    expect(left[0].id).to.equal(b[1].id);
    expect(opts.getFavorites()).to.have.length(1);
    const err = await rejects(opts.removeFavorite(a[0].id));
    expect(err.code).to.equal('NOT_FOUND');
  });

  it('非法坐标返回 INVALID_LOCATION，且不写入', async () => {
    const opts = newOptions();
    for (const bad of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: 181 }, { latitude: 'x', longitude: 0 }, { longitude: 1 }, null]) {
      const err = await rejects(opts.saveFavorite(bad));
      expect(err.code).to.equal('INVALID_LOCATION');
    }
    expect(opts.getFavorites()).to.deep.equal([]);
  });
});

describe('P1-GEO-13 favorites 上限与存储错误（数据层）', () => {
  it('保存 50 个成功；第 51 个返回 AT_CAPACITY；更新已有不受上限影响', async () => {
    const opts = newOptions();
    for (let i = 0; i < 50; i++) {
      await opts.saveFavorite({ latitude: i * 0.1, longitude: 0, city: 'C' + i });
    }
    expect(opts.getFavorites()).to.have.length(50);
    const err = await rejects(opts.saveFavorite({ latitude: 1, longitude: 2, city: 'Overflow' }));
    expect(err.code).to.equal('AT_CAPACITY');
    expect(opts.getFavorites()).to.have.length(50);
    const id = opts.getFavorites()[10].id;
    const updated = await opts.saveFavorite({ id, latitude: 5, longitude: 5, city: 'Updated' });
    expect(updated).to.have.length(50);
    expect(updated.find((f) => f.id === id).city).to.equal('Updated');
  });

  it('setGeoSpoofConfig 携带 51 个收藏返回 AT_CAPACITY', async () => {
    const many = [];
    for (let i = 0; i < 51; i++) many.push({ latitude: 1, longitude: 2 });
    const err = await rejects(newOptions().setGeoSpoofConfig({ ...baseGeo, favorites: many }));
    expect(err.code).to.equal('AT_CAPACITY');
  });

  it('存储写入失败时返回 STORAGE_ERROR', async () => {
    const opts = newOptions();
    opts._setOptions = () => Promise.reject(new Error('quota exceeded'));
    const err = await rejects(opts.saveFavorite({ latitude: 1, longitude: 2, city: 'A' }));
    expect(err.code).to.equal('STORAGE_ERROR');
    expect(err.message).to.contain('quota exceeded');
  });

  it('收藏随 geoSpoof 持久化并推进 revision；保存地理配置不丢收藏', async () => {
    const opts = newOptions();
    const saved = await opts.saveFavorite({ latitude: 1, longitude: 2, city: 'Paris' });
    const rev = opts._options.geoSpoof.revision;
    expect(rev).to.be.a('number');
    expect(opts._options.geoSpoof.favorites).to.deep.equal(saved);
    const cfg = await opts.setGeoSpoofConfig({ ...baseGeo, revision: rev });
    expect(cfg.favorites).to.deep.equal(saved);
    expect(cfg.revision).to.be.greaterThan(rev);
  });
});
