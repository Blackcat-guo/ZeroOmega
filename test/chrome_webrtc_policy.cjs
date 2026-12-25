'use strict';
/* T11 [chrome-core-gaps]：chrome.privacy.network.webRTCIPHandlingPolicy 策略（GEO 7.1③）。
   模块 src/omega-target-chromium-extension/src/coffee/geo_fanout.coffee 的 WebRtcPrivacyPolicy：
   - geoSpoof 总开关 enabled===true 且 webrtcEnabled===true → set({value:'disable_non_proxied_udp'})；
   - 关闭/停用/配置缺失 → clear({}) 还原默认；状态幂等，不重复调用；
   - API 不可用（权限被策略移除/旧内核）、同步抛错、回调 runtime.lastError 或 Promise rejection
     → 静默降级（不抛出、不计为已应用），下次 apply 重试。 */
const { expect } = require('chai');
const api = require('../src/omega-target-chromium-extension/src/coffee/geo_fanout.coffee');

const silentLog = () => {
  const entries = { warn: [], error: [] };
  return {
    entries,
    warn(...args) { entries.warn.push(args); },
    error(...args) { entries.error.push(args); },
  };
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('T11 WebRtcPrivacyPolicy — chrome.privacy.network.webRTCIPHandlingPolicy', function () {
  function makePolicy() {
    const calls = [];
    const chrome = {
      runtime: { lastError: null },
      privacy: {
        network: {
          webRTCIPHandlingPolicy: {
            set(details, cb) { calls.push(['set', details.value]); chrome.runtime.lastError = null; cb(); },
            clear(details, cb) { calls.push(['clear']); chrome.runtime.lastError = null; cb(); },
          },
        },
      },
    };
    return { calls, chrome, policy: api.createWebRtcPrivacy(chrome, silentLog()) };
  }

  it('仅当总开关与 webrtcEnabled 同时为真时设为 disable_non_proxied_udp；否则还原 clear；幂等', function () {
    const { calls, chrome, policy } = makePolicy();
    expect(policy.apply({ enabled: true, webrtcEnabled: true })).to.equal(true);
    expect(calls).to.deep.equal([['set', 'disable_non_proxied_udp']]);
    policy.apply({ enabled: true, webrtcEnabled: true, lat: 1 }); // 幂等：不重复写入
    expect(calls).to.have.length(1);

    // 仅 webrtcEnabled 而无总开关：不接管网络层
    policy.apply({ enabled: false, webrtcEnabled: true });
    expect(calls[1]).to.deep.equal(['clear']);
    policy.apply({ enabled: false, webrtcEnabled: true });
    expect(calls).to.have.length(2);

    policy.apply({ enabled: true, webrtcEnabled: false });
    expect(calls).to.have.length(2); // 已经是 cleared

    policy.apply({ enabled: true, webrtcEnabled: true });
    expect(calls[2]).to.deep.equal(['set', 'disable_non_proxied_udp']);
    expect(calls).to.have.length(3);
    policy.apply(null); // 配置缺失/导入被清空 → 还原
    expect(calls[3]).to.deep.equal(['clear']);
    expect(chrome.runtime.lastError).to.equal(null);
  });

  it('API 不可用 / 无 clear / 抛错时静默降级，不抛出也不标记已应用', function () {
    const log = silentLog();
    expect(api.createWebRtcPrivacy({}, log).apply({ enabled: true, webrtcEnabled: true })).to.equal(false);
    expect(api.createWebRtcPrivacy({ privacy: { network: {} } }, log).apply({ enabled: true, webrtcEnabled: true })).to.equal(false);

    const calls = [];
    const throwing = {
      privacy: { network: { webRTCIPHandlingPolicy: {
        set() { calls.push('set'); throw new Error('not allowed'); },
        clear() { calls.push('clear'); throw new Error('not allowed'); },
      } } },
    };
    const p = api.createWebRtcPrivacy(throwing, log);
    expect(p.apply({ enabled: true, webrtcEnabled: true })).to.equal(false);
    expect(p.apply({ enabled: true, webrtcEnabled: true })).to.equal(false); // 未标记成功 → 下次重试
    expect(calls).to.deep.equal(['set', 'set']);
    expect(log.entries.error.length).to.be.greaterThan(0);

    // clear 缺失时 set 仍可用；关闭时返回 false 不抛出
    const setOnly = { privacy: { network: { webRTCIPHandlingPolicy: { set(d, cb) { calls.push('set:' + d.value); cb(); } } } } };
    const p2 = api.createWebRtcPrivacy(setOnly, log);
    expect(p2.apply({ enabled: true, webrtcEnabled: true })).to.equal(true);
    expect(p2.apply({ enabled: false, webrtcEnabled: false })).to.equal(false);
    expect(calls).to.include('set:disable_non_proxied_udp');
  });

  it('回调 lastError 或 Promise rejection 时不计为已应用，可在下次 apply 重试', function () {
    let mode = 'error';
    let attempts = 0;
    const chrome = {
      runtime: { lastError: null },
      privacy: { network: { webRTCIPHandlingPolicy: {
        set(details, cb) {
          attempts += 1;
          if (mode === 'error') { chrome.runtime.lastError = { message: 'policy blocked' }; cb(); chrome.runtime.lastError = null; return; }
          if (mode === 'reject') return Promise.reject(new Error('rejected'));
          chrome.runtime.lastError = null; cb(); return Promise.resolve();
        },
        clear(details, cb) { cb(); },
      } } },
    };
    const log = silentLog();
    const p = api.createWebRtcPrivacy(chrome, log);
    expect(p.apply({ enabled: true, webrtcEnabled: true })).to.equal(true);
    expect(p.applied).to.equal(null);
    expect(log.entries.error).to.have.length(1);
    mode = 'reject';
    p.apply({ enabled: true, webrtcEnabled: true });
    return tick().then(() => {
      expect(attempts).to.equal(2);
      expect(p.applied).to.equal(null);
      expect(log.entries.error.length).to.be.greaterThan(1);
      mode = 'ok';
      p.apply({ enabled: true, webrtcEnabled: true });
      return tick().then(() => {
        expect(attempts).to.equal(3);
        expect(p.applied).to.equal('set');
        p.apply({ enabled: true, webrtcEnabled: true });
        expect(attempts).to.equal(3); // 已应用后不再重复
      });
    });
  });
});

