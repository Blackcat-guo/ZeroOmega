'use strict';
// v2 失败资源统计回归：慢请求不是失败；取消/超时后 abort 不计失败且不再残留 ongoing。
const { expect } = require('chai');
// 模块在浏览器 bundle 里用裸全局 OmegaPac；整套测试里别的用例会 delete global.OmegaPac，
// 因此每个用例前重新装最小桩。
const Monitor = require('../src/omega-target-chromium-extension/src/module/web_request_monitor.coffee');

describe('v2 WebRequestMonitor 失败计数', function () {
  let monitor;
  const req = (id, url) => ({ requestId: id, tabId: 7, url, type: 'image' });
  const summaryId = (r) => new URL(r.url).hostname;

  beforeEach(() => {
    globalThis.OmegaPac = { wildcardForDomain: (d) => '*.' + d };
    monitor = new Monitor(summaryId);
    monitor.tabInfo[7] = monitor._newTabInfo();
    monitor._callbacks.push(monitor.setTabRequestInfo.bind(monitor));
  });
  afterEach(() => { monitor.stop(); delete globalThis.OmegaPac; });

  it('超过 5s 未响应头只标慢：errorCount=0、summary 空、slowCount=1', () => {
    const r = req('a', 'https://slow.example/pic.png');
    monitor._requestStart(r);
    monitor._requests.a._startTime -= 6000;
    monitor._tick();
    const info = monitor.tabInfo[7];
    expect(info.errorCount).to.equal(0);
    expect(info.summary).to.deep.equal({});
    expect(info.slowCount).to.equal(1);
    expect(info.ongoingCount).to.equal(0);
    expect(info.requestStatus.a).to.equal('timeout');
  });

  it('慢请求随后 200：slow→ongoing→done 全程不算失败', () => {
    const r = req('b', 'https://slow.example/ok.png');
    monitor._requestStart(r);
    monitor._requests.b._startTime -= 6000;
    monitor._tick();
    monitor._requestHeadersReceived(r, []);
    monitor._requestDone(r);
    const info = monitor.tabInfo[7];
    expect(info.errorCount).to.equal(0);
    expect(info.summary).to.deep.equal({});
    expect(info.slowCount).to.equal(0);
    expect(info.ongoingCount).to.equal(0);
    expect(info.doneCount).to.equal(1);
    expect(info.requestStatus.b).to.equal('done');
  });

  it('慢请求超时后被 abort（替换图片/中断）：降级 canceled，errorCount/summary 保持 0，不残留 ongoing', () => {
    const r = req('c', 'https://slow.example/hang.png');
    monitor._requestStart(r);
    monitor._requests.c._startTime -= 6000;
    monitor._tick();
    monitor._requestError({ ...r, error: 'net::ERR_ABORTED' });
    const info = monitor.tabInfo[7];
    expect(info.errorCount).to.equal(0);
    expect(info.summary).to.deep.equal({});
    expect(info.slowCount).to.equal(0);
    expect(info.ongoingCount).to.equal(0);
    expect(info.canceledCount).to.equal(1);
    expect(info.requestStatus.c).to.equal('canceled');
  });

  it('普通取消（<5s ERR_ABORTED）：不计失败且收尾 ongoing', () => {
    const r = req('d', 'https://cdn.example/a.png');
    monitor._requestStart(r);
    monitor._requestError({ ...r, error: 'net::ERR_ABORTED' });
    const info = monitor.tabInfo[7];
    expect(info.errorCount).to.equal(0);
    expect(info.summary).to.deep.equal({});
    expect(info.ongoingCount).to.equal(0);
    expect(info.canceledCount).to.equal(1);
    expect(info.requestStatus.d).to.equal('canceled');
  });

  it('真实失败仍计入 errorCount/badge 数据源 summary', () => {
    const r = req('e', 'https://x.example/missing.png');
    monitor._requestStart(r);
    monitor._requestError({ ...r, error: 'net::ERR_CONNECTION_REFUSED' });
    const info = monitor.tabInfo[7];
    expect(info.errorCount).to.equal(1);
    expect(info.summary['x.example'].errorCount).to.equal(1);
    expect(info.ongoingCount).to.equal(0);
    expect(info.doneCount).to.equal(0);
  });

  it('真实失败后若最终 done 则回滚计数并移除归零 summary 项', () => {
    const r = req('f', 'https://x.example/flaky.png');
    monitor._requestStart(r);
    monitor._requestError({ ...r, error: 'net::ERR_FAILED' });
    monitor.tabInfo[7].requests.f = { ...r };
    monitor._requestDone(r);
    const info = monitor.tabInfo[7];
    expect(info.errorCount).to.equal(0);
    expect(info.summary).to.deep.equal({});
    expect(info.doneCount).to.equal(1);
  });
});
