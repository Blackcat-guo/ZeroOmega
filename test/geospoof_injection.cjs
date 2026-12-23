'use strict';
/* GeoSpoof P1-GEO-01 注入层测试：Geolocation.prototype / WebIDL / WeakMap 槽对象模型 /
   toJSON 键序 / preserveGeolocationPrompt / permissions.query。
   用 node:vm 建立独立 realm（自带 Date/Intl/Object 等内建），在页面主世界语义下执行
   ui/geospoof-page.js，再用 fake timers 验证随机延迟。 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0';

function createClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  function add(fn, delay) {
    const id = nextId++;
    const d = Number(delay) || 0;
    timers.set(id, { fn, due: now + d, delay: d });
    return id;
  }
  return {
    setTimeout: add,
    clearTimeout(id) { timers.delete(id); },
    setInterval: add,
    clearInterval(id) { timers.delete(id); },
    pending() {
      return Array.from(timers.entries()).map(([id, t]) => ({ id, delay: t.delay, due: t.due }));
    },
    // 只触发最早的一个定时器（用于精确计数 watch 回调）。
    step() {
      let pick = null;
      for (const [id, t] of timers) {
        if (!pick || t.due < pick.t.due || (t.due === pick.t.due && id < pick.id)) pick = { id, t };
      }
      if (!pick) return null;
      timers.delete(pick.id);
      now = pick.t.due;
      pick.t.fn();
      return pick.t;
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let pick = null;
        for (const [id, t] of timers) {
          if (t.due <= target && (!pick || t.due < pick.t.due || (t.due === pick.t.due && id < pick.id))) pick = { id, t };
        }
        if (!pick) break;
        timers.delete(pick.id);
        now = pick.t.due;
        pick.t.fn();
      }
      now = target;
    },
    now() { return now; }
  };
}

function makeGeoRealm(config, options) {
  options = options || {};
  const clock = createClock();
  const ua = options.userAgent || CHROME_UA;

  /* ---------- 仿原生 Geolocation 平台对象（带 brand-checked 访问器） ---------- */
  const nativeCoords = new WeakMap();
  const nativePos = new WeakMap();
  const nativeCalls = { getCurrentPosition: [], watchPosition: [], clearWatch: [] };

  class GeolocationCoordinates {}
  for (const key of ['latitude', 'longitude', 'accuracy', 'altitude', 'altitudeAccuracy', 'heading', 'speed']) {
    Object.defineProperty(GeolocationCoordinates.prototype, key, {
      get() {
        const s = nativeCoords.get(this);
        if (!s) throw new TypeError('Illegal invocation');
        return s[key];
      },
      enumerable: true,
      configurable: true
    });
  }
  Object.defineProperty(GeolocationCoordinates.prototype, 'toJSON', {
    value: function toJSON() {
      const s = nativeCoords.get(this);
      if (!s) throw new TypeError('Illegal invocation');
      return {
        accuracy: s.accuracy, latitude: s.latitude, longitude: s.longitude, altitude: s.altitude,
        altitudeAccuracy: s.altitudeAccuracy, heading: s.heading, speed: s.speed
      };
    },
    writable: true, enumerable: true, configurable: true
  });
  Object.defineProperty(GeolocationCoordinates.prototype, Symbol.toStringTag, { value: 'GeolocationCoordinates', configurable: true });

  class GeolocationPosition {}
  Object.defineProperty(GeolocationPosition.prototype, 'coords', {
    get() {
      const s = nativePos.get(this);
      if (!s) throw new TypeError('Illegal invocation');
      return s.coords;
    },
    enumerable: true, configurable: true
  });
  Object.defineProperty(GeolocationPosition.prototype, 'timestamp', {
    get() {
      const s = nativePos.get(this);
      if (!s) throw new TypeError('Illegal invocation');
      return s.timestamp;
    },
    enumerable: true, configurable: true
  });
  Object.defineProperty(GeolocationPosition.prototype, 'toJSON', {
    value: function toJSON() {
      const s = nativePos.get(this);
      if (!s) throw new TypeError('Illegal invocation');
      // 仿 Blink：先 timestamp 后 coords；coords 用原生 toJSON 的键序。
      return { timestamp: s.timestamp, coords: GeolocationCoordinates.prototype.toJSON.call(s.coords) };
    },
    writable: true, enumerable: true, configurable: true
  });
  Object.defineProperty(GeolocationPosition.prototype, Symbol.toStringTag, { value: 'GeolocationPosition', configurable: true });

  function makeNativePosition(lat, lng, ts) {
    const coords = Object.create(GeolocationCoordinates.prototype);
    nativeCoords.set(coords, { latitude: lat, longitude: lng, accuracy: 5, altitude: null, altitudeAccuracy: null, heading: null, speed: null });
    const pos = Object.create(GeolocationPosition.prototype);
    nativePos.set(pos, { coords, timestamp: ts });
    return pos;
  }

  class Geolocation {}
  const geoBrand = new WeakSet();
  // WebIDL 形状：形参个数与 Chrome 原生一致（length === 1），其余参数经 arguments 读取。
  Object.defineProperty(Geolocation.prototype, 'getCurrentPosition', {
    value: function getCurrentPosition(successCallback) {
      const errorCallback = arguments[1];
      const options = arguments[2];
      if (!geoBrand.has(this)) throw new TypeError("Failed to execute 'getCurrentPosition' on 'Geolocation': Illegal invocation.");
      if (typeof successCallback !== 'function') throw new TypeError("Failed to execute 'getCurrentPosition' on 'Geolocation': parameter 1 is not of type 'Function'.");
      if (errorCallback !== undefined && errorCallback !== null && typeof errorCallback !== 'function') throw new TypeError("Failed to execute 'getCurrentPosition' on 'Geolocation': parameter 2 is not of type 'Function'.");
      if (options !== undefined && options !== null && typeof options !== 'object') throw new TypeError("Failed to execute 'getCurrentPosition' on 'Geolocation': The provided value is not of type 'GeolocationPositionOptions'.");
      nativeCalls.getCurrentPosition.push({ self: this, successCallback, errorCallback, options });
    },
    writable: true, enumerable: true, configurable: true
  });
  Object.defineProperty(Geolocation.prototype, 'watchPosition', {
    value: function watchPosition(successCallback) {
      const errorCallback = arguments[1];
      const options = arguments[2];
      if (!geoBrand.has(this)) throw new TypeError("Failed to execute 'watchPosition' on 'Geolocation': Illegal invocation.");
      if (typeof successCallback !== 'function') throw new TypeError("Failed to execute 'watchPosition' on 'Geolocation': parameter 1 is not of type 'Function'.");
      if (errorCallback !== undefined && errorCallback !== null && typeof errorCallback !== 'function') throw new TypeError("Failed to execute 'watchPosition' on 'Geolocation': parameter 2 is not of type 'Function'.");
      if (options !== undefined && options !== null && typeof options !== 'object') throw new TypeError("Failed to execute 'watchPosition' on 'Geolocation': The provided value is not of type 'GeolocationPositionOptions'.");
      const id = 100 + nativeCalls.watchPosition.length + 1;
      nativeCalls.watchPosition.push({ id, self: this, successCallback, errorCallback, options });
      return id;
    },
    writable: true, enumerable: true, configurable: true
  });
  Object.defineProperty(Geolocation.prototype, 'clearWatch', {
    value: function clearWatch(watchId) {
      if (!geoBrand.has(this)) throw new TypeError("Failed to execute 'clearWatch' on 'Geolocation': Illegal invocation.");
      if (typeof watchId === 'symbol') throw new TypeError("Failed to execute 'clearWatch' on 'Geolocation': Cannot convert a Symbol value to a number.");
      nativeCalls.clearWatch.push({ self: this, watchId });
    },
    writable: true, enumerable: true, configurable: true
  });
  Object.defineProperty(Geolocation.prototype, Symbol.toStringTag, { value: 'Geolocation', configurable: true });

  const geoInstance = new Geolocation();
  geoBrand.add(geoInstance);
  const originals = {
    getCurrentPosition: Geolocation.prototype.getCurrentPosition,
    watchPosition: Geolocation.prototype.watchPosition,
    clearWatch: Geolocation.prototype.clearWatch
  };

  /* ---------- 仿原生 Permissions / PermissionStatus ---------- */
  const nativePS = new WeakMap();
  const nativePermissionCalls = [];
  class PermissionStatus {}
  Object.defineProperty(PermissionStatus.prototype, 'state', {
    get() {
      const s = nativePS.get(this);
      if (!s) throw new TypeError('Illegal invocation');
      return s.state;
    },
    enumerable: true, configurable: true
  });
  Object.defineProperty(PermissionStatus.prototype, 'name', {
    get() {
      const s = nativePS.get(this);
      if (!s) throw new TypeError('Illegal invocation');
      return s.name;
    },
    enumerable: true, configurable: true
  });
  Object.defineProperty(PermissionStatus.prototype, Symbol.toStringTag, { value: 'PermissionStatus', configurable: true });

  class Permissions {}
  Object.defineProperty(Permissions.prototype, 'query', {
    value: function query(descriptor) {
      if (!(this instanceof Permissions)) {
        return Promise.reject(new TypeError("Failed to execute 'query' on 'Permissions': Illegal invocation"));
      }
      nativePermissionCalls.push({ self: this, descriptor });
      const status = Object.create(PermissionStatus.prototype);
      nativePS.set(status, { state: options.nativePermissionState || 'prompt', name: descriptor && descriptor.name });
      return Promise.resolve(status);
    },
    writable: true, enumerable: true, configurable: true
  });
  const permissionsInstance = new Permissions();

  const navigator = {
    userAgent: ua,
    language: 'en-US',
    languages: ['en-US'],
    geolocation: geoInstance,
    permissions: permissionsInstance
  };

  const ctx = {
    document: {
      getElementById(id) {
        return id === 'zeroomega-geo-config' ? { textContent: JSON.stringify(config) } : null;
      }
    },
    navigator,
    Geolocation,
    GeolocationCoordinates,
    GeolocationPosition,
    Permissions,
    PermissionStatus,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval
  };
  vm.createContext(ctx);
  vm.runInContext(PAGE_SRC, ctx);

  return {
    ctx,
    clock,
    nativeCalls,
    nativePermissionCalls,
    makeNativePosition,
    Geolocation,
    GeolocationCoordinates,
    GeolocationPosition,
    Permissions,
    PermissionStatus,
    geoInstance,
    permissionsInstance,
    originals,
    run(code) { return vm.runInContext(code, ctx); }
  };
}

const BASE_CONFIG = {
  enabled: true,
  lat: 35.6762,
  lng: 139.6503,
  accuracy: 20,
  tzOffset: 9,
  localeEnabled: false,
  locale: '',
  workerEnabled: false,
  antiFingerprint: true
};

function cfgWith(extra) {
  return Object.assign({}, BASE_CONFIG, extra || {});
}

describe('GeoSpoof P1-GEO-01 注入层', function () {
  describe('补丁落点：Geolocation.prototype 而非实例', function () {
    it('实例上没有任何自有方法属性，方法来自 Geolocation.prototype', function () {
      const r = makeGeoRealm(cfgWith());
      expect(Object.getOwnPropertyNames(r.geoInstance)).to.deep.equal([]);
      expect(Object.prototype.hasOwnProperty.call(r.geoInstance, 'getCurrentPosition')).to.equal(false);
      expect(Object.getOwnPropertyDescriptor(r.geoInstance, 'watchPosition')).to.equal(undefined);
      expect(r.run('navigator.geolocation.getCurrentPosition === Geolocation.prototype.getCurrentPosition')).to.equal(true);
    });

    it('原型方法的描述符 flags 与原生 WebIDL 一致（writable/enumerable/configurable 均 true）', function () {
      const r = makeGeoRealm(cfgWith());
      for (const name of ['getCurrentPosition', 'watchPosition', 'clearWatch']) {
        const d = Object.getOwnPropertyDescriptor(r.Geolocation.prototype, name);
        expect(d, name).to.be.an('object');
        expect(d.writable, name).to.equal(true);
        expect(d.enumerable, name).to.equal(true);
        expect(d.configurable, name).to.equal(true);
      }
    });

    it('被覆盖的函数 toString 仍为 [native code]，且 name/length 对齐原生', function () {
      const r = makeGeoRealm(cfgWith());
      expect(r.run('Geolocation.prototype.getCurrentPosition.toString()')).to.equal('function getCurrentPosition() { [native code] }');
      expect(r.run('Geolocation.prototype.watchPosition.toString()')).to.equal('function watchPosition() { [native code] }');
      expect(r.run('Geolocation.prototype.clearWatch.toString()')).to.equal('function clearWatch() { [native code] }');
      expect(r.run('Geolocation.prototype.getCurrentPosition.name')).to.equal('getCurrentPosition');
      expect(r.run('Geolocation.prototype.getCurrentPosition.length')).to.equal(1);
      expect(r.run('Geolocation.prototype.watchPosition.length')).to.equal(1);
      expect(r.run('Geolocation.prototype.clearWatch.length')).to.equal(1);
    });
  });

  describe('WebIDL this / 参数校验', function () {
    it('非法 this 调用 getCurrentPosition / watchPosition / clearWatch 抛 TypeError，且不进入原生实现', function () {
      const r = makeGeoRealm(cfgWith());
      for (const name of ['getCurrentPosition', 'watchPosition', 'clearWatch']) {
        for (const expr of [
          `Geolocation.prototype.${name}.call({}, function () {})`,
          `Geolocation.prototype.${name}.call(null, function () {})`,
          `Geolocation.prototype.${name}.call(Object.create(Geolocation.prototype), function () {})`
        ]) {
          let err = null;
          try { r.run(expr); } catch (e) { err = e; }
          expect(err && err.name, expr).to.equal('TypeError');
        }
      }
      expect(r.nativeCalls.getCurrentPosition.length).to.equal(0);
      expect(r.nativeCalls.watchPosition.length).to.equal(0);
      expect(r.nativeCalls.clearWatch.length).to.equal(0);
    });

    it('合法 this 但参数非法时抛原生 TypeError，回调不会被调用', function () {
      const r = makeGeoRealm(cfgWith());
      r.run('globalThis.__cbCount = 0; globalThis.__cb = function () { globalThis.__cbCount++; };');
      const bad = [
        'navigator.geolocation.getCurrentPosition()',
        "navigator.geolocation.getCurrentPosition('not-a-function')",
        'navigator.geolocation.getCurrentPosition(__cb, 123)',
        'navigator.geolocation.getCurrentPosition(__cb, __cb, 5)',
        'navigator.geolocation.watchPosition()',
        "navigator.geolocation.watchPosition('x')",
        'navigator.geolocation.watchPosition(__cb, {}, {})'
      ];
      for (const expr of bad) {
        let err = null;
        try { r.run(expr); } catch (e) { err = e; }
        expect(err && err.name, expr).to.equal('TypeError');
      }
      r.clock.advance(5000);
      expect(r.run('__cbCount')).to.equal(0);
    });

    it('合法组合（errorCallback 为 null/undefined/函数、options 为 null/undefined/对象）被接受', function () {
      const r = makeGeoRealm(cfgWith());
      expect(() => r.run('navigator.geolocation.getCurrentPosition(function () {})')).to.not.throw();
      expect(() => r.run('navigator.geolocation.getCurrentPosition(function () {}, null)')).to.not.throw();
      expect(() => r.run('navigator.geolocation.getCurrentPosition(function () {}, function () {})')).to.not.throw();
      expect(() => r.run('navigator.geolocation.getCurrentPosition(function () {}, null, null)')).to.not.throw();
      expect(() => r.run('navigator.geolocation.getCurrentPosition(function () {}, undefined, { timeout: 2000 })')).to.not.throw();
    });

    it('clearWatch 对未知 id 不抛错并委托原生；非法数值（Symbol）抛 TypeError', function () {
      const r = makeGeoRealm(cfgWith());
      expect(() => r.run('navigator.geolocation.clearWatch(999)')).to.not.throw();
      expect(r.nativeCalls.clearWatch.length).to.equal(1);
      expect(r.nativeCalls.clearWatch[0].watchId).to.equal(999);
      let err = null;
      try { r.run('navigator.geolocation.clearWatch(Symbol("x"))'); } catch (e) { err = e; }
      expect(err && err.name).to.equal('TypeError');
      expect(err.message).to.contain('Symbol');
      expect(r.nativeCalls.clearWatch.length).to.equal(1);
    });
  });

  describe('随机延迟与 watch 间隔（fake timers）', function () {
    it('getCurrentPosition 回调延迟 ∈ [10, 50] ms，调用后立即返回且不阻塞', function () {
      const r = makeGeoRealm(cfgWith());
      r.run('globalThis.__got = []; navigator.geolocation.getCurrentPosition(function (p) { __got.push(p); });');
      expect(r.run('__got.length')).to.equal(0);
      const pending = r.clock.pending();
      expect(pending.length).to.equal(1);
      expect(pending[0].delay).to.be.at.least(10);
      expect(pending[0].delay).to.be.at.most(50);
      r.clock.advance(pending[0].delay);
      expect(r.run('__got.length')).to.equal(1);
    });

    it('多次调用延迟都在 10–50ms 区间内且并非恒定值', function () {
      const r = makeGeoRealm(cfgWith());
      const delays = [];
      for (let i = 0; i < 30; i++) {
        r.run(`navigator.geolocation.getCurrentPosition(function () {});`);
        const p = r.clock.pending();
        delays.push(p[p.length - 1].delay);
        r.clock.advance(p[p.length - 1].delay);
      }
      for (const d of delays) {
        expect(d).to.be.at.least(10);
        expect(d).to.be.at.most(50);
      }
      expect(new Set(delays).size).to.be.greaterThan(1);
    });

    it('watchPosition 两次回调间隔 ∈ [1000, 2000] ms，clearWatch 后停止', function () {
      const r = makeGeoRealm(cfgWith());
      r.run('globalThis.__watch = []; globalThis.__wid = navigator.geolocation.watchPosition(function (p) { __watch.push(p); });');
      expect(r.run('__wid')).to.be.a('number');
      // 第一次回调：初始延迟 10–50ms
      const t1 = r.clock.step();
      expect(t1.delay).to.be.at.least(10);
      expect(t1.delay).to.be.at.most(50);
      expect(r.run('__watch.length')).to.equal(1);
      // 第二次回调：与上一次间隔 1–2s
      const t2 = r.clock.step();
      expect(t2.delay).to.be.at.least(1000);
      expect(t2.delay).to.be.at.most(2000);
      expect(r.run('__watch.length')).to.equal(2);
      const t3 = r.clock.step();
      expect(t3.delay).to.be.at.least(1000);
      expect(t3.delay).to.be.at.most(2000);
      expect(r.run('__watch.length')).to.equal(3);
      // clearWatch 停止后续回调
      r.run('navigator.geolocation.clearWatch(__wid)');
      expect(r.clock.pending().length).to.equal(0);
      r.clock.advance(10000);
      expect(r.run('__watch.length')).to.equal(3);
    });

    it('多次 watchPosition 分配递增 id，互不干扰', function () {
      const r = makeGeoRealm(cfgWith());
      const a = r.run('navigator.geolocation.watchPosition(function () {})');
      const b = r.run('navigator.geolocation.watchPosition(function () {})');
      expect(a).to.be.a('number');
      expect(b).to.be.a('number');
      expect(b).to.not.equal(a);
      expect(r.clock.pending().length).to.equal(2);
    });
  });

  describe('Position / Coordinates：WeakMap 槽 + 访问器（零自有属性）', function () {
    it('position 与 coords 没有任何自有属性，键序/值由原型访问器提供', function () {
      const r = makeGeoRealm(cfgWith());
      r.run('globalThis.__pos = null; navigator.geolocation.getCurrentPosition(function (p) { __pos = p; });');
      r.clock.advance(60);
      expect(r.run('Object.getOwnPropertyNames(__pos).length')).to.equal(0);
      expect(r.run('Object.keys(__pos).length')).to.equal(0);
      expect(r.run('Object.getOwnPropertyNames(__pos.coords).length')).to.equal(0);
      expect(r.run('Object.keys(__pos.coords).length')).to.equal(0);
      expect(r.run('Object.getOwnPropertySymbols(__pos).length')).to.equal(0);
      expect(r.run('Object.getPrototypeOf(__pos) === GeolocationPosition.prototype')).to.equal(true);
      expect(r.run('Object.getPrototypeOf(__pos.coords) === GeolocationCoordinates.prototype')).to.equal(true);
      expect(r.run('__pos instanceof GeolocationPosition')).to.equal(true);
      expect(r.run('__pos.coords instanceof GeolocationCoordinates')).to.equal(true);
      expect(r.run('Object.prototype.toString.call(__pos)')).to.equal('[object GeolocationPosition]');
      expect(r.run('Object.prototype.toString.call(__pos.coords)')).to.equal('[object GeolocationCoordinates]');
    });

    it('坐标值接近配置、精度保留、其余可选字段为 null，timestamp 为当前毫秒', function () {
      const r = makeGeoRealm(cfgWith());
      const before = Date.now();
      r.run('globalThis.__pos = null; navigator.geolocation.getCurrentPosition(function (p) { __pos = p; });');
      r.clock.advance(60);
      const c = r.run('({ lat: __pos.coords.latitude, lng: __pos.coords.longitude, acc: __pos.coords.accuracy, alt: __pos.coords.altitude, altAcc: __pos.coords.altitudeAccuracy, heading: __pos.coords.heading, speed: __pos.coords.speed, ts: __pos.timestamp })');
      expect(Math.abs(c.lat - 35.6762)).to.be.below(1e-6);
      expect(Math.abs(c.lng - 139.6503)).to.be.below(1e-6);
      expect(c.acc).to.equal(20);
      expect(c.alt).to.equal(null);
      expect(c.altAcc).to.equal(null);
      expect(c.heading).to.equal(null);
      expect(c.speed).to.equal(null);
      expect(c.ts).to.be.at.least(before);
      expect(c.ts).to.be.at.most(Date.now());
    });

    it('坐标至少填充到 6 位小数（文本表示）且同实例重复读取稳定', function () {
      const r = makeGeoRealm(cfgWith({ lat: 35.6762, lng: 139.6503 }));
      r.run('globalThis.__pos = null; navigator.geolocation.getCurrentPosition(function (p) { __pos = p; });');
      r.clock.advance(60);
      const s = r.run('({ lat: String(__pos.coords.latitude), lng: String(__pos.coords.longitude), again: __pos.coords.latitude === __pos.coords.latitude, sameCoords: __pos.coords === __pos.coords })');
      const decimals = (x) => (x.split('.')[1] || '').length;
      expect(decimals(s.lat), s.lat).to.be.at.least(6);
      expect(decimals(s.lng), s.lng).to.be.at.least(6);
      expect(s.again).to.equal(true);
      expect(s.sameCoords).to.equal(true);
      // 同一次 getCurrentPosition 的 pos 与 coords 是同一对象引用
      expect(r.run('__pos.coords === __pos.coords')).to.equal(true);
    });

    it('原型访问器是 getter（非数据属性）、toString 为 [native code]；对非品牌对象抛 TypeError', function () {
      const r = makeGeoRealm(cfgWith());
      const d = Object.getOwnPropertyDescriptor(r.GeolocationCoordinates.prototype, 'latitude');
      expect(d.get).to.be.a('function');
      expect(d.set).to.equal(undefined);
      expect(d.enumerable).to.equal(true);
      expect(d.configurable).to.equal(true);
      expect(r.run("Object.getOwnPropertyDescriptor(GeolocationCoordinates.prototype, 'latitude').get.toString()")).to.equal('function get latitude() { [native code] }');
      expect(r.run("Object.getOwnPropertyDescriptor(GeolocationPosition.prototype, 'coords').get.toString()")).to.equal('function get coords() { [native code] }');
      expect(r.run("Object.getOwnPropertyDescriptor(GeolocationCoordinates.prototype, 'latitude').get.name")).to.equal('get latitude');
      for (const expr of [
        "Object.getOwnPropertyDescriptor(GeolocationCoordinates.prototype, 'latitude').get.call({})",
        "Object.getOwnPropertyDescriptor(GeolocationPosition.prototype, 'coords').get.call({})",
        "Object.getOwnPropertyDescriptor(GeolocationPosition.prototype, 'timestamp').get.call({})"
      ]) {
        let err = null;
        try { r.run(expr); } catch (e) { err = e; }
        expect(err, expr).to.be.instanceOf(Error);
        expect(err.name, expr).to.equal('TypeError');
      }
    });

    it('真实原生对象（非 WeakMap 槽）仍回退到原生 getter / toJSON', function () {
      const r = makeGeoRealm(cfgWith());
      const real = r.makeNativePosition(1.5, 2.5, 1234);
      r.ctx.__real = real;
      expect(r.run('__real.coords.latitude')).to.equal(1.5);
      expect(r.run('__real.timestamp')).to.equal(1234);
      expect(r.run('JSON.stringify(__real)')).to.equal('{"timestamp":1234,"coords":{"accuracy":5,"latitude":1.5,"longitude":2.5,"altitude":null,"altitudeAccuracy":null,"heading":null,"speed":null}}');
      expect(r.run('Object.prototype.toString.call(__real)')).to.equal('[object GeolocationPosition]');
    });
  });

  describe('toJSON 键序按引擎分支', function () {
    it('Blink（Chrome UA）：position 为 [timestamp, coords]，coords 以 accuracy 开头', function () {
      const r = makeGeoRealm(cfgWith(), { userAgent: CHROME_UA });
      r.run('globalThis.__pos = null; navigator.geolocation.getCurrentPosition(function (p) { __pos = p; });');
      r.clock.advance(60);
      expect(r.run('Object.keys(__pos.toJSON()).join(",")')).to.equal('timestamp,coords');
      expect(r.run('Object.keys(__pos.coords.toJSON()).join(",")')).to.equal('accuracy,latitude,longitude,altitude,altitudeAccuracy,heading,speed');
      const parsed = JSON.parse(r.run('JSON.stringify(__pos)'));
      expect(Object.keys(parsed)).to.deep.equal(['timestamp', 'coords']);
      expect(Object.keys(parsed.coords)).to.deep.equal(['accuracy', 'latitude', 'longitude', 'altitude', 'altitudeAccuracy', 'heading', 'speed']);
      expect(parsed.coords.latitude).to.equal(r.run('__pos.coords.latitude'));
      expect(parsed.timestamp).to.equal(r.run('__pos.timestamp'));
    });

    it('Gecko（Firefox UA）：position 为 [coords, timestamp]，coords 以 latitude 开头', function () {
      const r = makeGeoRealm(cfgWith(), { userAgent: FIREFOX_UA });
      r.run('globalThis.__pos = null; navigator.geolocation.getCurrentPosition(function (p) { __pos = p; });');
      r.clock.advance(60);
      expect(r.run('Object.keys(__pos.toJSON()).join(",")')).to.equal('coords,timestamp');
      expect(r.run('Object.keys(__pos.coords.toJSON()).join(",")')).to.equal('latitude,longitude,altitude,accuracy,altitudeAccuracy,heading,speed');
    });

    it('toJSON 方法与 toJSON 自身被掩码为 [native code]', function () {
      const r = makeGeoRealm(cfgWith());
      expect(r.run('GeolocationPosition.prototype.toJSON.toString()')).to.equal('function toJSON() { [native code] }');
      expect(r.run('GeolocationCoordinates.prototype.toJSON.toString()')).to.equal('function toJSON() { [native code] }');
    });
  });

  describe('permissions.query 与 PermissionStatus.prototype 链', function () {
    it('geolocation 返回 granted，状态对象在 PermissionStatus.prototype 链上且 tag 正确', async function () {
      const r = makeGeoRealm(cfgWith());
      r.run('globalThis.__permP = navigator.permissions.query({ name: "geolocation" });');
      const status = await r.run('__permP');
      expect(status.state).to.equal('granted');
      expect(status.name).to.equal('geolocation');
      expect(Object.getPrototypeOf(status)).to.equal(r.PermissionStatus.prototype);
      expect(status instanceof r.PermissionStatus).to.equal(true);
      expect(r.run('globalThis.__st = null; __permP.then(function (s) { __st = s; }); true')).to.equal(true);
      await r.run('__permP');
      expect(r.run('Object.prototype.toString.call(__st)')).to.equal('[object PermissionStatus]');
      expect(r.run('__st.onchange')).to.equal(null);
      expect(r.run('(function () { var f = function () {}; __st.onchange = f; return __st.onchange === f; })()')).to.equal(true);
      expect(r.nativePermissionCalls.length).to.equal(0);
    });

    it('非 geolocation 权限原样透传给原生 query', async function () {
      const r = makeGeoRealm(cfgWith());
      const status = await r.run('navigator.permissions.query({ name: "notifications" })');
      expect(r.nativePermissionCalls.length).to.equal(1);
      expect(r.nativePermissionCalls[0].descriptor).to.deep.equal({ name: 'notifications' });
      expect(status.state).to.equal('prompt');
    });

    it('query 是原型方法：navigator.permissions 实例上没有自有 query 属性', function () {
      const r = makeGeoRealm(cfgWith());
      expect(Object.prototype.hasOwnProperty.call(r.permissionsInstance, 'query')).to.equal(false);
      expect(r.run('navigator.permissions.query === Permissions.prototype.query')).to.equal(true);
      const d = Object.getOwnPropertyDescriptor(r.Permissions.prototype, 'query');
      expect(d.enumerable).to.equal(true);
      expect(d.writable).to.equal(true);
      expect(d.configurable).to.equal(true);
      expect(r.run('Permissions.prototype.query.toString()')).to.equal('function query() { [native code] }');
      expect(r.run('Permissions.prototype.query.length')).to.equal(1);
    });

    it('非法 this 调 query 以 TypeError rejection 结束（委托原生真实拒绝）', async function () {
      const r = makeGeoRealm(cfgWith());
      let rejected = null;
      try {
        await r.run('Permissions.prototype.query.call({}, { name: "geolocation" })');
      } catch (e) { rejected = e; }
      expect(rejected).to.be.instanceOf(Error);
      expect(rejected.name).to.equal('TypeError');
    });
  });

  describe('preserveGeolocationPrompt 开关', function () {
    it('关闭（默认）：直接返回伪坐标，不触发原生 API', function () {
      const r = makeGeoRealm(cfgWith());
      r.run('globalThis.__got = null; navigator.geolocation.getCurrentPosition(function (p) { __got = p; });');
      r.clock.advance(60);
      expect(r.nativeCalls.getCurrentPosition.length).to.equal(0);
      expect(r.run('__got !== null')).to.equal(true);
    });

    it('开启：先调用原生 API（真实授权提示），授权后用伪坐标替换结果', function () {
      const r = makeGeoRealm(cfgWith({ preserveGeolocationPrompt: true }));
      r.run('globalThis.__got = null; globalThis.__err = null; navigator.geolocation.getCurrentPosition(function (p) { __got = p; }, function (e) { __err = e; }, { timeout: 5000 });');
      // 原生被真实调用（页面尚未拿到位置）
      expect(r.nativeCalls.getCurrentPosition.length).to.equal(1);
      expect(r.nativeCalls.getCurrentPosition[0].options).to.deep.equal({ timeout: 5000 });
      expect(r.run('__got')).to.equal(null);
      const real = r.makeNativePosition(10, 20, 777);
      // 浏览器授权后把真实位置交给包装回调
      r.nativeCalls.getCurrentPosition[0].successCallback(real);
      r.clock.advance(10);
      expect(r.run('__err')).to.equal(null);
      const got = r.run('({ lat: __got.coords.latitude, lng: __got.coords.longitude, ts: __got.timestamp })');
      expect(Math.abs(got.lat - 35.6762)).to.be.below(1e-6);
      expect(Math.abs(got.lng - 139.6503)).to.be.below(1e-6);
      expect(got.ts).to.not.equal(777);
      // preserve 模式下 toJSON 键序从真实对象采样（Blink 顺序）
      expect(r.run('Object.keys(__got.toJSON()).join(",")')).to.equal('timestamp,coords');
    });

    it('开启：原生拒绝时把真实错误对象转发给页面 errorCallback', function () {
      const r = makeGeoRealm(cfgWith({ preserveGeolocationPrompt: true }));
      r.run('globalThis.__got = null; globalThis.__err = null; navigator.geolocation.getCurrentPosition(function (p) { __got = p; }, function (e) { __err = e; });');
      expect(r.nativeCalls.getCurrentPosition.length).to.equal(1);
      const fakeErr = { code: 1, message: 'User denied Geolocation' };
      r.nativeCalls.getCurrentPosition[0].errorCallback(fakeErr);
      expect(r.run('__err')).to.equal(fakeErr);
      expect(r.run('__got')).to.equal(null);
    });

    it('开启：permissions.query 回报原生真实状态（不伪装 granted）', async function () {
      const r = makeGeoRealm(cfgWith({ preserveGeolocationPrompt: true }), { nativePermissionState: 'prompt' });
      const status = await r.run('navigator.permissions.query({ name: "geolocation" })');
      expect(status.state).to.equal('prompt');
      expect(r.nativePermissionCalls.length).to.equal(1);
    });
  });

  describe('未启用地理伪装时不动 Geolocation', function () {
    it('enabled=false 且 localeEnabled=false：脚本直接返回，原型保持原生', function () {
      const r = makeGeoRealm({ enabled: false, localeEnabled: false, workerEnabled: false });
      // 原型方法仍是进入脚本前捕获的同一个原生函数对象（未被包装/替换）
      expect(r.Geolocation.prototype.getCurrentPosition).to.equal(r.originals.getCurrentPosition);
      expect(r.Geolocation.prototype.watchPosition).to.equal(r.originals.watchPosition);
      expect(r.Geolocation.prototype.clearWatch).to.equal(r.originals.clearWatch);
      expect(r.run('typeof navigator.geolocation.getCurrentPosition')).to.equal('function');
      // 原生实现仍被直接调用（没有包装层）
      r.run('navigator.geolocation.getCurrentPosition(function () {})');
      expect(r.nativeCalls.getCurrentPosition.length).to.equal(1);
    });
  });
});
