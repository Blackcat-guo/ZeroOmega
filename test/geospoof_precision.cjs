'use strict';
/* GeoSpoof P3-GEO-01：精度与位置随机化（纯函数 + Options 持久化 + content 透传）。 */
const { expect } = require('chai');
const P = require('../ui/geospoof-precision.js');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');
const content = require('../ui/geospoof-content.js');

const newOptions = () => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = {};
  opts._setOptions = (changes) => {
    opts._options = Object.assign({}, opts._options, changes);
    return Promise.resolve();
  };
  return opts;
};

describe('GeoSpoof P3-GEO-01 — 精度确定性（xmur3/mulberry32/quantize）', function () {
  it('xmur3 / mulberry32 / hash01 确定且输出范围正确', () => {
    const a = P.xmur3('seed-a');
    const b = P.xmur3('seed-a');
    const c = P.xmur3('seed-b');
    expect(a()).to.equal(b());
    expect(a()).to.not.equal(c());
    const rnd = P.mulberry32(12345);
    const rnd2 = P.mulberry32(12345);
    for (let i = 0; i < 20; i++) {
      const v = rnd();
      expect(v).to.equal(rnd2());
      expect(v).to.be.at.least(0);
      expect(v).to.be.below(1);
    }
    const h = P.hash01('abc|1.2|3.4');
    expect(h).to.equal(P.hash01('abc|1.2|3.4'));
    expect(h).to.be.at.least(0);
    expect(h).to.be.below(1);
  });

  it('quantize 按 ACCURACY_GRID_DP 网格取整', () => {
    expect(P.ACCURACY_GRID_DP).to.equal(1);
    expect(P.quantize(54.67, 1)).to.equal(54.7);
    expect(P.quantize(54.67, 0)).to.equal(55);
    expect(P.accuracyHash01(1, 35.6762, 139.6503)).to.equal(P.accuracyHash01(1, 35.67624, 139.65034));
    expect(P.accuracyHash01(1, 35.6762, 139.6503)).to.equal(P.accuracyHash01(1, 35.6762, 139.6503));
    expect(P.accuracyHash01(1, 35.6762, 139.6503)).to.not.equal(P.accuracyHash01(2, 35.6762, 139.6503));
  });

  it('DEFAULT_ACCURACY_M 为 45', () => {
    expect(P.DEFAULT_ACCURACY_M).to.equal(45);
    expect(P.MIN_PRECISION_RADIUS_M).to.equal(50);
    expect(P.MAX_PRECISION_RADIUS_M).to.equal(50000);
    expect(P.RANDOMIZE_DISTANCES_M).to.deep.equal([100, 200, 500, 1000, 2000, 5000, 10000]);
  });
});

describe('GeoSpoof P3-GEO-01 — accuracySetting 三种模式', function () {
  it('fixed 取整并夹取到 [1, 10000]', () => {
    expect(P.clampAccuracy(0)).to.equal(1);
    expect(P.clampAccuracy(10001)).to.equal(10000);
    expect(P.clampAccuracy(54.6)).to.equal(55);
    expect(P.normalizeAccuracySetting({ mode: 'fixed', meters: 0 })).to.deep.equal({ mode: 'fixed', meters: 1 });
    expect(P.normalizeAccuracySetting({ mode: 'fixed', meters: 10001 })).to.deep.equal({ mode: 'fixed', meters: 10000 });
    expect(P.resolveAccuracy({ mode: 'fixed', meters: 0 }, 1, 0, 0, 'desktop')).to.equal(1);
    expect(P.resolveAccuracy({ mode: 'fixed', meters: 99999 }, 1, 0, 0, 'desktop')).to.equal(10000);
    expect(P.resolveAccuracy({ mode: 'fixed', meters: 55.4 }, 123, 1, 2, 'desktop')).to.equal(55);
  });

  it('range 归一化无序边界并夹取，非法输入回退 auto', () => {
    expect(P.normalizeAccuracySetting({ mode: 'range', min: 500, max: 100 })).to.deep.equal({ mode: 'range', min: 100, max: 500 });
    expect(P.normalizeAccuracySetting({ mode: 'range', min: -5, max: 20000 })).to.deep.equal({ mode: 'range', min: 1, max: 10000 });
    expect(P.normalizeAccuracySetting({ mode: 'bogus' })).to.deep.equal({ mode: 'auto' });
    expect(P.normalizeAccuracySetting(null)).to.deep.equal({ mode: 'auto' });
    for (const seed of [1, 2, 3, 42, 99999]) {
      const v = P.resolveAccuracy({ mode: 'range', min: 100, max: 500 }, seed, 35.6762, 139.6503, 'desktop');
      expect(v).to.be.at.least(100);
      expect(v).to.be.at.most(500);
      expect(P.quantize(v, 1)).to.equal(v);
    }
  });

  it('auto 按设备档位（桌面 35-100，移动 5-15）确定性取值', () => {
    expect(P.BANDS.desktop).to.deep.equal({ min: 35, max: 100 });
    expect(P.BANDS.mobile).to.deep.equal({ min: 5, max: 15 });
    const d1 = P.resolveAccuracy({ mode: 'auto' }, 77, 35.6762, 139.6503, 'desktop');
    const d2 = P.resolveAccuracy({ mode: 'auto' }, 77, 35.6762, 139.6503, 'desktop');
    expect(d1).to.equal(d2);
    expect(d1).to.be.at.least(35);
    expect(d1).to.be.at.most(100);
    const m = P.resolveAccuracy({ mode: 'auto' }, 77, 35.6762, 139.6503, 'mobile');
    expect(m).to.be.at.least(5);
    expect(m).to.be.at.most(15);
    expect(P.quantize(m, 1)).to.equal(m);
  });

  it('detectDeviceClass 优先 userAgentData.mobile，其次 UA + 触摸点', () => {
    expect(P.detectDeviceClass({ userAgentData: { mobile: true }, userAgent: 'X', maxTouchPoints: 0 })).to.equal('mobile');
    expect(P.detectDeviceClass({ userAgentData: { mobile: false }, userAgent: 'Android Mobile', maxTouchPoints: 5 })).to.equal('desktop');
    expect(P.detectDeviceClass({ userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile', maxTouchPoints: 5 })).to.equal('mobile');
    expect(P.detectDeviceClass({ userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile', maxTouchPoints: 0 })).to.equal('desktop');
    expect(P.detectDeviceClass({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)', maxTouchPoints: 0 })).to.equal('desktop');
    expect(P.detectDeviceClass(null)).to.equal('desktop');
  });
});

describe('GeoSpoof P3-GEO-01 — locationPrecision 精确/近似', function () {
  it('exact 夹取纬度、环绕经度，不移动位置', () => {
    expect(P.clampLatitude(100)).to.equal(90);
    expect(P.clampLatitude(-100)).to.equal(-90);
    expect(P.wrapLongitude(190)).to.equal(-170);
    expect(P.wrapLongitude(-190)).to.equal(170);
    expect(P.wrapLongitude(540)).to.equal(-180);
    const r = P.applyLocationPrecision(35.6762, 139.6503, { mode: 'exact' }, 9);
    expect(r.applied).to.equal(false);
    expect(r.lat).to.equal(35.6762);
    expect(r.lng).to.equal(139.6503);
  });

  it('radius 夹取到 [50, 50000]，最近档位为七档', () => {
    expect(P.clampRadius(10)).to.equal(50);
    expect(P.clampRadius(999999)).to.equal(50000);
    expect(P.clampRadius('abc')).to.equal(1000);
    expect(P.nearestRandomizeDistance(140)).to.equal(100);
    expect(P.nearestRandomizeDistance(900)).to.equal(1000);
    expect(P.nearestRandomizeDistance(4400)).to.equal(5000);
    expect(P.normalizeLocationPrecision({ mode: 'approximate', radiusMeters: 1 })).to.deep.equal({ mode: 'approximate', radiusMeters: 50 });
    expect(P.normalizeLocationPrecision({ mode: 'bogus', radiusMeters: 100 })).to.deep.equal({ mode: 'exact' });
  });

  it('approximate 用 periodSeed 确定性移动；同种子重复结果相同，不同种子不同', () => {
    const a = P.applyLocationPrecision(35.6762, 139.6503, { mode: 'approximate', radiusMeters: 1000 }, 12345);
    const b = P.applyLocationPrecision(35.6762, 139.6503, { mode: 'approximate', radiusMeters: 1000 }, 12345);
    const c = P.applyLocationPrecision(35.6762, 139.6503, { mode: 'approximate', radiusMeters: 1000 }, 54321);
    expect(a).to.deep.equal(b);
    expect(a.applied).to.equal(true);
    expect(a.radiusMeters).to.equal(1000);
    expect(a.distanceMeters).to.be.at.least(0);
    expect(a.distanceMeters).to.be.at.most(1000);
    expect(a.lat).to.not.equal(35.6762);
    expect(c.lat === a.lat && c.lng === a.lng).to.equal(false);
  });

  it('1000 次采样的平均位移约等于 2r/3（均匀圆盘）', () => {
    const r = 1000;
    let sum = 0;
    for (let i = 1; i <= 1000; i++) {
      const p = P.applyLocationPrecision(35.6762, 139.6503, { mode: 'approximate', radiusMeters: r }, i * 2654435761);
      sum += p.distanceMeters;
      expect(p.distanceMeters).to.be.at.least(0);
      expect(p.distanceMeters).to.be.at.most(r);
    }
    const avg = sum / 1000;
    // 理论均值 2r/3≈666.7；抽样误差容许 ±30（仍明显区分圆盘、中心聚集 r/2 与圆周 r）。
    expect(avg).to.be.within((2 * r / 3) - 30, (2 * r / 3) + 30);
    expect(avg).to.be.above(620);
    expect(avg).to.be.below(720);
  });
});

describe('GeoSpoof P3-GEO-01 — 显示单位（公制/英制）', function () {
  it('按系统时区选择英制或公制', () => {
    expect(P.unitsForTimeZone('America/New_York')).to.equal('imperial');
    expect(P.unitsForTimeZone('Pacific/Los_Angeles')).to.equal('imperial');
    expect(P.unitsForTimeZone('Asia/Rangoon')).to.equal('imperial');
    expect(P.unitsForTimeZone('Africa/Monrovia')).to.equal('imperial');
    expect(P.unitsForTimeZone('Europe/London')).to.equal('metric');
    expect(P.unitsForTimeZone('Asia/Tokyo')).to.equal('metric');
    expect(P.unitsForTimeZone(null)).to.equal('metric');
  });

  it('公制/英制标签符合规则', () => {
    expect(P.metricDisplay(100)).to.equal('100 m');
    expect(P.metricDisplay(1000)).to.equal('1 km');
    expect(P.metricDisplay(1500)).to.equal('1.5 km');
    expect(P.IMPERIAL_DISPLAY).to.deep.equal({ 100: '330 ft', 200: '660 ft', 500: '0.3 mi', 1000: '0.6 mi', 2000: '1.2 mi', 5000: '3.1 mi', 10000: '6.2 mi' });
    expect(P.formatDistanceLabel(100, 'metric')).to.equal('100 m');
    expect(P.formatDistanceLabel(100, 'imperial')).to.equal('330 ft');
    expect(P.formatDistanceLabel(500, 'imperial')).to.equal('0.3 mi');
    expect(P.formatDistanceLabel(10000, 'imperial')).to.equal('6.2 mi');
    for (const v of [100, 200, 500, 1000, 2000, 5000, 10000]) {
      expect(P.formatDistanceLabel(v, 'imperial')).to.equal(P.IMPERIAL_DISPLAY[v]);
      expect(P.formatDistanceLabel(v, 'metric')).to.equal(P.metricDisplay(v));
    }
  });
});

describe('GeoSpoof P3-GEO-01 — precisionCadence 四档与一次性闹钟', function () {
  it('normalizeCadence 与周期', () => {
    expect(P.PRECISION_ALARM).to.equal('precision-rollover');
    expect(P.PRECISION_CADENCES).to.deep.equal(['never', 'session', 'hour', 'day']);
    expect(P.normalizeCadence('hour')).to.equal('hour');
    expect(P.normalizeCadence('bogus')).to.equal('never');
    expect(P.periodMs('never')).to.equal(0);
    expect(P.periodMs('session')).to.equal(0);
    expect(P.periodMs('hour')).to.equal(3600000);
    expect(P.periodMs('day')).to.equal(86400000);
  });

  it('hour 档位按固定时钟桶确定 periodSeed，跨桶更换', () => {
    const seed = 123456789;
    const P_ms = 3600000;
    const phase = P.phaseFor(seed, 'hour');
    expect(phase).to.equal(seed % P_ms);
    const now = 1700000000000;
    const bucket = P.bucketFor(seed, 'hour', now);
    expect(bucket).to.equal(Math.floor((now - phase) / P_ms));
    const bucketStart = phase + bucket * P_ms;
    expect(P.bucketFor(seed, 'hour', bucketStart + 1)).to.equal(bucket);
    expect(P.bucketFor(seed, 'hour', bucketStart + P_ms)).to.equal(bucket + 1);
    const s1 = P.periodSeedFor(seed, 'hour', bucketStart + 1);
    expect(s1).to.equal(P.periodSeedFor(seed, 'hour', bucketStart + P_ms - 1));
    expect(s1).to.equal(P.derivePeriodSeed(seed, 'hour', bucket));
    const s2 = P.periodSeedFor(seed, 'hour', bucketStart + P_ms + 1);
    expect(s2).to.equal(P.derivePeriodSeed(seed, 'hour', bucket + 1));
    expect(s2).to.not.equal(s1);
    expect(P.nextRolloverAt(seed, 'hour', bucketStart + 1)).to.equal(bucketStart + P_ms);
    expect(P.nextRolloverAt(seed, 'hour', bucketStart + P_ms)).to.equal(bucketStart + 2 * P_ms);
  });

  it('day 档位与 hour 档位互不混淆', () => {
    const seed = 987654321;
    const now = 1700000000000;
    const bucket = P.bucketFor(seed, 'day', now);
    expect(bucket).to.equal(Math.floor((now - P.phaseFor(seed, 'day')) / 86400000));
    const start = P.phaseFor(seed, 'day') + bucket * 86400000;
    expect(P.periodSeedFor(seed, 'day', start + 5)).to.equal(P.periodSeedFor(seed, 'day', start + 86399000));
    expect(P.periodSeedFor(seed, 'day', start + 5)).to.not.equal(P.periodSeedFor(seed, 'day', start + 86400000 + 5));
    expect(P.periodSeedFor(seed, 'day', now)).to.not.equal(P.periodSeedFor(seed, 'hour', now));
    expect(P.nextRolloverAt(seed, 'day', start + 5)).to.equal(start + 86400000);
  });

  it('never 使用 precisionSeed；session 由会话 id 派生，跨桶时间稳定、换会话即换点', () => {
    const seed = 42;
    expect(P.periodSeedFor(seed, 'never', 1, 's1')).to.equal(seed);
    expect(P.periodSeedFor(seed, 'never', 999999999, 's2')).to.equal(seed);
    const a = P.periodSeedFor(seed, 'session', 1000, 'sess-a');
    const b = P.periodSeedFor(seed, 'session', 999999999, 'sess-a');
    const c = P.periodSeedFor(seed, 'session', 1000, 'sess-b');
    expect(a).to.equal(b);
    expect(a).to.equal(P.derivePeriodSeed(seed, 'session', 'sess-a'));
    expect(a).to.not.equal(c);
    expect(P.nextRolloverAt(seed, 'session', 1000)).to.equal(null);
    expect(P.nextRolloverAt(seed, 'never', 1000)).to.equal(null);
  });

  it('OVERDUE_GRACE_MS = 120000；超时才视为过期', () => {
    expect(P.OVERDUE_GRACE_MS).to.equal(120000);
    expect(P.isRolloverOverdue(1000000, 1000000 + 120001)).to.equal(true);
    expect(P.isRolloverOverdue(1000000, 1000000 + 120000)).to.equal(false);
    expect(P.isRolloverOverdue(1000000, 1000000 + 60000)).to.equal(false);
    expect(P.isRolloverOverdue(null, 1000000)).to.equal(true);
  });

  it('resolvePrecision 组合输出精度/坐标/周期种子', () => {
    const cfg = { lat: 35.6762, lng: 139.6503, accuracySetting: { mode: 'fixed', meters: 25 }, accuracySeed: 1,
      precisionSeed: 99, locationPrecision: { mode: 'approximate', radiusMeters: 200 }, precisionCadence: 'hour' };
    const r1 = P.resolvePrecision(cfg, 1700000000000, { userAgentData: { mobile: false }, maxTouchPoints: 0 });
    const r2 = P.resolvePrecision(cfg, 1700000000000, { userAgentData: { mobile: false }, maxTouchPoints: 0 });
    expect(r1).to.deep.equal(r2);
    expect(r1.accuracy).to.equal(25);
    expect(r1.applied).to.equal(true);
    expect(r1.cadence).to.equal('hour');
    expect(r1.lat).to.not.equal(35.6762);
  });
});

describe('GeoSpoof P3-GEO-01 — Options 持久化与校验', function () {
  it('全新配置仍是 8 个旧键，默认 accuracy=45', () => {
    const c = newOptions().getGeoSpoofConfig();
    expect(Object.keys(c).sort()).to.deep.equal(['accuracy', 'enabled', 'lat', 'lng', 'scopeList', 'scopeMode', 'siteLocations', 'tzOffset']);
    expect(c.accuracy).to.equal(45);
  });

  it('accuracy 夹取到 [1, 10000] 整数，非法值拒绝', async () => {
    const opts = newOptions();
    let c = await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 0, tzOffset: 0 });
    expect(c.accuracy).to.equal(1);
    c = await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 10001, tzOffset: 0 });
    expect(c.accuracy).to.equal(10000);
    c = await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 54.6, tzOffset: 0 });
    expect(c.accuracy).to.equal(55);
    let err = null;
    try { await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 'abc', tzOffset: 0 }); } catch (e) { err = e; }
    expect(!!err).to.equal(true);
  });

  it('保存 accuracySetting/accuracySeed/precisionSeed/locationPrecision/precisionCadence 并读回（归一化）', async () => {
    const opts = newOptions();
    const c = await opts.setGeoSpoofConfig({ enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 45, tzOffset: 9,
      accuracySetting: { mode: 'range', min: 500, max: 100 }, accuracySeed: 123456, precisionSeed: 0,
      locationPrecision: { mode: 'approximate', radiusMeters: 99999 }, precisionCadence: 'hour' });
    expect(c.accuracySetting).to.deep.equal({ mode: 'range', min: 100, max: 500 });
    expect(c.accuracySeed).to.equal(123456);
    expect(c.precisionSeed).to.equal(0);
    expect(c.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 50000 });
    expect(c.precisionCadence).to.equal('hour');
  });

  it('部分保存不丢已有精度字段/种子；非法设置回退安全默认', async () => {
    const opts = newOptions();
    await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 30, tzOffset: 0,
      accuracySetting: { mode: 'fixed', meters: 0 }, accuracySeed: 777, precisionSeed: 888,
      locationPrecision: { mode: 'approximate', radiusMeters: 500 }, precisionCadence: 'day' });
    const c = await opts.setGeoSpoofConfig({ enabled: true, lat: 5, lng: 6, accuracy: 10, tzOffset: 0 });
    expect(c.lat).to.equal(5);
    expect(c.accuracySetting).to.deep.equal({ mode: 'fixed', meters: 1 });
    expect(c.accuracySeed).to.equal(777);
    expect(c.precisionSeed).to.equal(888);
    expect(c.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 500 });
    expect(c.precisionCadence).to.equal('day');
    const d = await opts.setGeoSpoofConfig({ enabled: true, lat: 1, lng: 2, accuracy: 10, tzOffset: 0,
      accuracySetting: { mode: 'bogus' }, locationPrecision: { mode: 'bogus', radiusMeters: 1 }, precisionCadence: 'bogus' });
    expect(d.accuracySetting).to.deep.equal({ mode: 'auto' });
    expect(d.locationPrecision).to.deep.equal({ mode: 'exact' });
    expect(d.precisionCadence).to.equal('never');
  });
});

describe('GeoSpoof P3-GEO-01 — content resolveConfig 透传精度字段', function () {
  it('默认 accuracy 45，透传精度设置与 runtime.sessionId', () => {
    const base = { enabled: true, lat: 35.6762, lng: 139.6503, tzOffset: 9 };
    const c0 = content.resolveConfig(base, null, 'https://example.com/');
    expect(c0.accuracy).to.equal(45);
    expect(c0.accuracySetting).to.equal(null);
    expect(c0.precisionSessionId).to.equal('');
    const geo = Object.assign({}, base, {
      accuracy: 45, accuracySetting: { mode: 'fixed', meters: 25 }, accuracySeed: 7, precisionSeed: 9,
      locationPrecision: { mode: 'approximate', radiusMeters: 1000 }, precisionCadence: 'session'
    });
    const c = content.resolveConfig(geo, null, 'https://example.com/', { sessionId: 'sess-xyz' });
    expect(c.accuracySetting).to.deep.equal({ mode: 'fixed', meters: 25 });
    expect(c.accuracySeed).to.equal(7);
    expect(c.precisionSeed).to.equal(9);
    expect(c.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 1000 });
    expect(c.precisionCadence).to.equal('session');
    expect(c.precisionSessionId).to.equal('sess-xyz');
    expect(c.engineTimezone).to.equal(false);
  });
});
