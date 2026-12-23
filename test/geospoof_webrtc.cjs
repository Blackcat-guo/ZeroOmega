'use strict';
/* GeoSpoof P1-GEO-05 注入层测试：WebRTC
   - iceServers 强制清空 + iceTransportPolicy: 'relay'
   - 开关懒读：下一次连接生效（运行期改配置元素）
   - getStats 的 local-candidate 剥离 address / ip / relatedAddress
   - webkitRTCPeerConnection 与 RTCPeerConnection 同一包装；构造器/方法形状掩码 */
const { expect } = require('chai');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PAGE_SRC = fs.readFileSync(path.join(__dirname, '..', 'ui', 'geospoof-page.js'), 'utf8');
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const BASE = {
  enabled: true, lat: 35.68, lng: 139.76, accuracy: 20, tzOffset: 9,
  localeEnabled: false, locale: '', workerEnabled: false,
  webrtcEnabled: false, antiFingerprint: true
};

const FAKE_RTC = `
  class FakeRTC {
    constructor(configuration, constraints) {
      this._configuration = configuration;
      this._constraints = constraints;
      this._stats = new Map([
        ['c1', { id: 'c1', type: 'local-candidate', address: '192.168.1.9', ip: '192.168.1.9', relatedAddress: '192.168.1.1', port: 55555, candidateType: 'host', protocol: 'udp' }],
        ['c2', { id: 'c2', type: 'remote-candidate', address: '203.0.113.5', ip: '203.0.113.5', relatedAddress: '203.0.113.1', port: 3478 }],
        ['p1', { id: 'p1', type: 'candidate-pair', state: 'succeeded', nominated: true }]
      ]);
    }
    getStats() { return Promise.resolve(this._stats); }
    addIceCandidate() { return Promise.resolve(); }
  }
  FakeRTC.generateCertificate = function generateCertificate() { return Promise.resolve({}); };
  window.RTCPeerConnection = FakeRTC;
  window.webkitRTCPeerConnection = FakeRTC;
`;

function makeRealm(extra) {
  const config = Object.assign({}, BASE, extra || {});
  const configEl = { textContent: JSON.stringify(config) };
  const ctx = {
    document: {
      getElementById(id) {
        return id === 'zeroomega-geo-config' ? configEl : null;
      }
    },
    navigator: { userAgent: CHROME_UA, language: 'en-US', languages: ['en-US'] }
  };
  vm.createContext(ctx);
  vm.runInContext('this.window = this;', ctx);
  vm.runInContext(FAKE_RTC, ctx);
  const NativeRTC = vm.runInContext('window.RTCPeerConnection', ctx);
  ctx.__nativeRTC = NativeRTC;
  vm.runInContext(PAGE_SRC, ctx);
  const run = (code) => vm.runInContext(code, ctx);
  const enable = () => { configEl.textContent = JSON.stringify(Object.assign({}, config, { webrtcEnabled: true })); };
  const disable = () => { configEl.textContent = JSON.stringify(Object.assign({}, config, { webrtcEnabled: false })); };
  return { ctx, run, NativeRTC, configEl, enable, disable, config };
}

describe('GeoSpoof P1-GEO-05 WebRTC', function () {
  it('构造器被包装：window.RTCPeerConnection 不再是原生引用，name/length/toString 掩码', function () {
    const r = makeRealm();
    const out = r.run(`(function () {
      var W = window.RTCPeerConnection;
      return {
        same: W === __nativeRTC,
        name: W.name, length: W.length, str: W.toString(),
        protoSame: W.prototype === __nativeRTC.prototype,
        ctorBack: W.prototype.constructor === W,
        staticCert: typeof W.generateCertificate,
        staticStr: W.generateCertificate.toString()
      };
    })()`);
    expect(out.same).to.equal(false);
    expect(out.name).to.equal('RTCPeerConnection');
    expect(out.length).to.equal(r.NativeRTC.length);
    expect(out.str).to.equal('function RTCPeerConnection() { [native code] }');
    expect(out.protoSame).to.equal(true);
    expect(out.ctorBack).to.equal(true);
    expect(out.staticCert).to.equal('function');
    expect(out.staticStr).to.contain('generateCertificate');
  });

  it('webkitRTCPeerConnection 别名与 RTCPeerConnection 是同一包装', function () {
    const r = makeRealm();
    expect(r.run('window.webkitRTCPeerConnection === window.RTCPeerConnection')).to.equal(true);
    expect(r.run('window.webkitRTCPeerConnection === window.__nativeRTC')).to.equal(false);
  });

  it('关闭时构造直通：不改 iceServers / iceTransportPolicy', async function () {
    const r = makeRealm();
    const W = r.run('window.RTCPeerConnection');
    const conn = await vm.runInContext(`(function () {
      var c = new window.RTCPeerConnection({ iceServers: [{ urls: 'stun:leak.example:3478' }], bundlePolicy: 'max-bundle' });
      return { servers: c._configuration.iceServers, policy: c._configuration.iceTransportPolicy, bundle: c._configuration.bundlePolicy, proto: Object.getPrototypeOf(c) };
    })()`, r.ctx);
    expect(conn.servers).to.be.an('array').with.lengthOf(1);
    expect(conn.servers[0].urls).to.equal('stun:leak.example:3478');
    expect(conn.policy).to.equal(undefined);
    expect(conn.bundle).to.equal('max-bundle');
    expect(conn.proto).to.equal(W.prototype);
  });

  it('开启时：iceServers 清空为 []，iceTransportPolicy=relay，其它字段保留，用户配置对象不被原地改', function () {
    const r = makeRealm({ webrtcEnabled: true });
    const out = r.run(`(function () {
      var user = { iceServers: [{ urls: 'stun:leak.example:3478' }, { urls: 'turn:leak.example', username: 'u', credential: 'c' }], bundlePolicy: 'max-bundle', iceCandidatePoolSize: 2 };
      var c = new window.RTCPeerConnection(user, {});
      return {
        servers: c._configuration.iceServers,
        isArray: Array.isArray(c._configuration.iceServers),
        policy: c._configuration.iceTransportPolicy,
        bundle: c._configuration.bundlePolicy,
        pool: c._configuration.iceCandidatePoolSize,
        userUntouched: user.iceServers.length,
        distinct: c._configuration !== user,
        constraints: c._constraints
      };
    })()`);
    expect(out.servers).to.deep.equal([]);
    expect(out.isArray).to.equal(true);
    expect(out.policy).to.equal('relay');
    expect(out.bundle).to.equal('max-bundle');
    expect(out.pool).to.equal(2);
    expect(out.userUntouched).to.equal(2);
    expect(out.distinct).to.equal(true);
    // constraints 原样透传（空对象经跨 realm 序列化后仍为对象）
    expect(out.constraints).to.be.an('object');
  });

  it('未传 config 也得到 relay 阻断配置', function () {
    const r = makeRealm({ webrtcEnabled: true });
    const out = r.run(`(function () { var c = new window.RTCPeerConnection(); return { servers: c._configuration.iceServers, policy: c._configuration.iceTransportPolicy }; })()`);
    expect(out.servers).to.deep.equal([]);
    expect(out.policy).to.equal('relay');
  });

  it('开关懒读：运行期把配置改成 webrtcEnabled=true 后，下一次连接生效', function () {
    const r = makeRealm();
    const first = r.run(`(function () { var c = new window.RTCPeerConnection({ iceServers: [{ urls: 'stun:a' }] }); return { servers: c._configuration.iceServers, policy: c._configuration.iceTransportPolicy }; })()`);
    expect(first.servers).to.have.lengthOf(1);
    expect(first.policy).to.equal(undefined);
    r.enable();
    const second = r.run(`(function () { var c = new window.RTCPeerConnection({ iceServers: [{ urls: 'stun:a' }] }); return { servers: c._configuration.iceServers, policy: c._configuration.iceTransportPolicy }; })()`);
    expect(second.servers).to.deep.equal([]);
    expect(second.policy).to.equal('relay');
    r.disable();
    const third = r.run(`(function () { var c = new window.RTCPeerConnection({ iceServers: [{ urls: 'stun:a' }] }); return { servers: c._configuration.iceServers, policy: c._configuration.iceTransportPolicy }; })()`);
    expect(third.servers).to.have.lengthOf(1);
    expect(third.policy).to.equal(undefined);
  });

  it('getStats 关闭时直通（地址保留）', async function () {
    const r = makeRealm();
    const stats = await vm.runInContext(`new window.RTCPeerConnection().getStats()`, r.ctx);
    const local = stats.get('c1');
    expect(local.address).to.equal('192.168.1.9');
    expect(local.ip).to.equal('192.168.1.9');
    expect(local.relatedAddress).to.equal('192.168.1.1');
  });

  it('getStats 开启时：local-candidate 剥离 address/ip/relatedAddress，其余字段与条目类型保留', async function () {
    const r = makeRealm({ webrtcEnabled: true });
    const out = await vm.runInContext(`(async function () {
      var stats = await new window.RTCPeerConnection().getStats();
      var local = stats.get('c1');
      var remote = stats.get('c2');
      var pair = stats.get('p1');
      return {
        isMapLike: typeof stats.get === 'function' && typeof stats.forEach === 'function',
        localHasAddress: 'address' in local, localHasIp: 'ip' in local, localHasRelated: 'relatedAddress' in local,
        local: JSON.parse(JSON.stringify(local)),
        remote: JSON.parse(JSON.stringify(remote)),
        pair: JSON.parse(JSON.stringify(pair)),
        size: stats.size
      };
    })()`, r.ctx);
    expect(out.isMapLike).to.equal(true);
    expect(out.localHasAddress).to.equal(false);
    expect(out.localHasIp).to.equal(false);
    expect(out.localHasRelated).to.equal(false);
    expect(out.local.port).to.equal(55555);
    expect(out.local.candidateType).to.equal('host');
    expect(out.local.protocol).to.equal('udp');
    expect(out.local.type).to.equal('local-candidate');
    // 非 local-candidate 条目不被触碰
    expect(out.remote.address).to.equal('203.0.113.5');
    expect(out.remote.ip).to.equal('203.0.113.5');
    expect(out.remote.relatedAddress).to.equal('203.0.113.1');
    expect(out.pair).to.deep.equal({ id: 'p1', type: 'candidate-pair', state: 'succeeded', nominated: true });
    expect(out.size).to.equal(3);
  });

  it('getStats 返回的 report 自身遍历（forEach）也看不到 local-candidate 的地址字段', async function () {
    const r = makeRealm({ webrtcEnabled: true });
    const out = await vm.runInContext(`(async function () {
      var stats = await new window.RTCPeerConnection().getStats();
      var leaked = [];
      stats.forEach(function (v, k) {
        if (v.type === 'local-candidate' && ('address' in v || 'ip' in v || 'relatedAddress' in v)) leaked.push(k);
      });
      return leaked;
    })()`, r.ctx);
    expect(out).to.deep.equal([]);
  });

  it('不可变（冻结）统计对象：回退到新 Map 并已清洗', async function () {
    const r = makeRealm({ webrtcEnabled: true });
    // 让 getStats 返回冻结 entry 的报告
    // 通过实例覆写 _stats 为冻结对象（native getStats 读 this._stats）
    const out = await vm.runInContext(`(async function () {
      var c = new window.RTCPeerConnection();
      var frozen = Object.freeze({ id: 'f1', type: 'local-candidate', address: '10.0.0.8', ip: '10.0.0.8', relatedAddress: '10.0.0.1', port: 9999 });
      c._stats = new Map([['f1', frozen]]);
      var stats = await c.getStats();
      var v = stats.get('f1');
      return { address: v.address, ip: v.ip, related: v.relatedAddress, port: v.port, type: v.type };
    })()`, r.ctx);
    expect(out.address).to.equal(undefined);
    expect(out.ip).to.equal(undefined);
    expect(out.related).to.equal(undefined);
    expect(out.port).to.equal(9999);
    expect(out.type).to.equal('local-candidate');
  });

  it('getStats 方法形状：name/length/toString 掩码、无 own prototype、不可 construct', function () {
    const r = makeRealm();
    const out = r.run(`(function () {
      var fn = window.RTCPeerConnection.prototype.getStats;
      var d = Object.getOwnPropertyDescriptor(window.RTCPeerConnection.prototype, 'getStats');
      var ctor = false;
      try { Reflect.construct(fn, []); } catch (e) { ctor = e instanceof TypeError; }
      return { name: fn.name, length: fn.length, str: fn.toString(), ownProto: Object.prototype.hasOwnProperty.call(fn, 'prototype'), ctor: ctor, writable: d.writable, configurable: d.configurable, enumerable: d.enumerable };
    })()`);
    expect(out.name).to.equal('getStats');
    expect(out.length).to.equal(0);
    expect(out.str).to.equal('function getStats() { [native code] }');
    expect(out.ownProto).to.equal(false);
    expect(out.ctor).to.equal(true);
    expect(out.writable).to.equal(true);
    expect(out.configurable).to.equal(true);
  });

  it('不加 new 调用抛 TypeError；子类化保 [[Construct]] 与实例原型', function () {
    const r = makeRealm({ webrtcEnabled: true });
    const out = r.run(`(function () {
      var threw = false;
      try { window.RTCPeerConnection({}); } catch (e) { threw = e instanceof TypeError; }
      class Sub extends window.RTCPeerConnection {}
      var s = new Sub({ iceServers: [{ urls: 'stun:x' }] });
      return { threw: threw, isSub: s instanceof Sub, isBase: s instanceof window.RTCPeerConnection, servers: s._configuration.iceServers, policy: s._configuration.iceTransportPolicy, subStr: Sub.toString() };
    })()`);
    expect(out.threw).to.equal(true);
    expect(out.isSub).to.equal(true);
    expect(out.isBase).to.equal(true);
    expect(out.servers).to.deep.equal([]);
    expect(out.policy).to.equal('relay');
  });

  it('页面没有 RTCPeerConnection 时安静跳过', function () {
    const ctx = {
      document: { getElementById() { return { textContent: JSON.stringify(BASE) }; } },
      navigator: { userAgent: CHROME_UA, language: 'en-US', languages: ['en-US'] }
    };
    vm.createContext(ctx);
    vm.runInContext('this.window = this;', ctx);
    expect(() => vm.runInContext(PAGE_SRC, ctx)).to.not.throw();
    expect(vm.runInContext('typeof window.RTCPeerConnection', ctx)).to.equal('undefined');
  });
});
