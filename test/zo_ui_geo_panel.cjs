'use strict';
// t7 / B3（GEO 11.1/11.3/14.1/5.1/9.5/9.6/10.3/F6）：精度卡片、accuracy 三态、令牌校验、语言候选、关于页外发清单。
const { expect } = require('chai');
const H = require('./helpers/zo_ui_harness.cjs');
const GeoSpoofTokens = require('../ui/geospoof-tokens.js');
const tokenGlobals = { GeoSpoofTokens };

const initDone = (doc) => H.waitFor(() => doc.getElementById('global-profile').options.length > 0, 'init not done');

describe('t7 B3 GeoSpoof 选项页面板', function () {
  this.timeout(15000);

  it('默认值统一：两处 accuracy 静态与回读均为 45；精度卡片默认 off / never / auto 且仅摘要可见', async () => {
    const html = H.readFile('ui/options.html');
    expect(html).to.match(/id="geo-accuracy"[^>]*value="45"/);
    expect(html).to.match(/id="site-loc-accuracy"[^>]*value="45"/);
    expect(html).to.not.match(/id="geo-accuracy"[^>]*value="10"/);
    const opts = H.makeOptions();
    const dom = H.mountOptions(opts);
    const doc = dom.window.document;
    try {
      await initDone(doc);
      await H.waitFor(() => doc.getElementById('geo-precision-summary').textContent.length > 0, 'precision summary missing');
      expect(doc.getElementById('geo-accuracy').value).to.equal('45');
      expect(doc.getElementById('site-loc-accuracy').value).to.equal('45');
      expect(doc.getElementById('geo-location-precision').value).to.equal('off');
      expect(doc.getElementById('geo-precision-cadence').value).to.equal('never');
      expect(doc.getElementById('geo-accuracy-mode').value).to.equal('auto');
      expect(doc.getElementById('geo-accuracy-value-field').hidden).to.equal(true);
      expect(doc.getElementById('geo-accuracy-min-field').hidden).to.equal(true);
      expect(doc.getElementById('geo-accuracy-max-field').hidden).to.equal(true);
      const summary = doc.getElementById('geo-precision-summary').textContent;
      expect(summary).to.contain('位置精度');
      expect(summary).to.contain('自动');
      const options = Array.from(doc.getElementById('geo-location-precision').options).map((o) => o.value);
      expect(options).to.deep.equal(['off', '100m', '200m', '500m', '1km', '2km', '5km', '10km']);
      const cadences = Array.from(doc.getElementById('geo-precision-cadence').options).map((o) => o.value);
      expect(cadences).to.deep.equal(['never', 'session', 'hour', 'day']);
    } finally { dom.window.close(); }
  });

  it('保存精度：payload 含 locationPrecision / precisionCadence / accuracySetting（fixed 与 range），回读还原选中项', async () => {
    const opts = H.makeOptions();
    const payloads = [];
    const orig = opts.setGeoSpoofConfig.bind(opts);
    opts.setGeoSpoofConfig = function (cfg) { payloads.push(JSON.parse(JSON.stringify(cfg))); return orig(cfg); };
    const dom = H.mountOptions(opts);
    const doc = dom.window.document;
    try {
      await initDone(doc);
      await H.waitFor(() => doc.getElementById('geo-precision-summary').textContent.length > 0, 'init not done');
      doc.getElementById('geo-lat').value = '35.6762';
      doc.getElementById('geo-lng').value = '139.6503';
      doc.getElementById('geo-enabled').checked = true;
      H.change(dom, doc.getElementById('geo-location-precision'), '2km');
      H.change(dom, doc.getElementById('geo-precision-cadence'), 'hour');
      H.change(dom, doc.getElementById('geo-accuracy-mode'), 'fixed');
      expect(doc.getElementById('geo-accuracy-value-field').hidden).to.equal(false);
      expect(doc.getElementById('geo-accuracy-min-field').hidden).to.equal(true);
      expect(doc.getElementById('geo-precision-summary').textContent).to.contain('固定');
      doc.getElementById('geo-accuracy-value').value = '30';
      H.click(dom, doc.getElementById('geo-save'));
      await H.waitFor(() => payloads.length === 1 && /已保存并启用/.test(doc.getElementById('geo-msg').textContent), 'fixed precision save failed: ' + doc.getElementById('geo-msg').textContent);
      expect(payloads[0].locationPrecision).to.equal('2km');
      expect(payloads[0].precisionCadence).to.equal('hour');
      expect(payloads[0].accuracySetting).to.deep.equal({ mode: 'fixed', meters: 30 });
      expect(payloads[0].accuracy).to.equal(45);
      let cfg = opts.getGeoSpoofConfig();
      expect(cfg.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 2000 });
      expect(cfg.precisionCadence).to.equal('hour');
      expect(cfg.accuracySetting).to.deep.equal({ mode: 'fixed', meters: 30 });
      expect(doc.getElementById('geo-location-precision').value).to.equal('2km');
      expect(doc.getElementById('geo-precision-cadence').value).to.equal('hour');
      expect(doc.getElementById('geo-accuracy-mode').value).to.equal('fixed');
      expect(doc.getElementById('geo-accuracy-value').value).to.equal('30');

      // range 模式
      H.change(dom, doc.getElementById('geo-accuracy-mode'), 'range');
      expect(doc.getElementById('geo-accuracy-min-field').hidden).to.equal(false);
      expect(doc.getElementById('geo-accuracy-max-field').hidden).to.equal(false);
      expect(doc.getElementById('geo-accuracy-value-field').hidden).to.equal(true);
      doc.getElementById('geo-accuracy-min').value = '150';
      doc.getElementById('geo-accuracy-max').value = '450';
      H.change(dom, doc.getElementById('geo-location-precision'), '500m');
      H.change(dom, doc.getElementById('geo-precision-cadence'), 'day');
      H.click(dom, doc.getElementById('geo-save'));
      await H.waitFor(() => payloads.length === 2, 'range precision save failed');
      expect(payloads[1].accuracySetting).to.deep.equal({ mode: 'range', min: 150, max: 450 });
      expect(payloads[1].locationPrecision).to.equal('500m');
      expect(payloads[1].precisionCadence).to.equal('day');
      cfg = opts.getGeoSpoofConfig();
      expect(cfg.locationPrecision).to.deep.equal({ mode: 'approximate', radiusMeters: 500 });
      expect(cfg.accuracySetting).to.deep.equal({ mode: 'range', min: 150, max: 450 });
      expect(doc.getElementById('geo-accuracy-min').value).to.equal('150');
      expect(doc.getElementById('geo-accuracy-max').value).to.equal('450');
      expect(doc.getElementById('geo-accuracy-mode').value).to.equal('range');

      // 非法 fixed 值被前端拦下，不再调用后端。
      H.change(dom, doc.getElementById('geo-accuracy-mode'), 'fixed');
      doc.getElementById('geo-accuracy-value').value = '0';
      H.click(dom, doc.getElementById('geo-save'));
      await H.waitFor(() => /1 ~ 10000/.test(doc.getElementById('geo-msg').textContent), 'invalid fixed accuracy not rejected');
      expect(payloads.length).to.equal(2);
      expect(doc.getElementById('geo-msg').className).to.contain('err');
    } finally { dom.window.close(); }
  });

  it('令牌校验：geosite:netflix 与合法 https list 通过；未知 geosite 组保存后提示；非法 list 令牌被拒绝且不保存', async () => {
    const opts = H.makeOptions();
    const payloads = [];
    const orig = opts.setGeoSpoofConfig.bind(opts);
    opts.setGeoSpoofConfig = function (cfg) { payloads.push(JSON.parse(JSON.stringify(cfg))); return orig(cfg); };
    const dom = H.mountOptions(opts, null, tokenGlobals);
    const doc = dom.window.document;
    try {
      await initDone(doc);
      await H.waitFor(() => doc.getElementById('geo-precision-summary').textContent.length > 0, 'init not done');
      H.change(dom, doc.getElementById('geo-scope-mode'), 'allowlist');
      doc.getElementById('geo-scope-list').value = 'example.com\ngeosite:netflix\nlist:https://example.com/rules.txt';
      H.click(dom, doc.getElementById('geo-save'));
      await H.waitFor(() => payloads.length === 1, 'valid tokens not saved');
      expect(payloads[0].scopeList).to.deep.equal(['example.com', 'geosite:netflix', 'list:https://example.com/rules.txt']);
      expect(doc.getElementById('geo-scope-warnings').hidden).to.equal(true);

      doc.getElementById('geo-scope-list').value = 'geosite:zzz-not-a-real-group';
      H.click(dom, doc.getElementById('geo-save'));
      await H.waitFor(() => payloads.length === 2, 'unknown geosite should still be saved with warning');
      await H.waitFor(() => doc.getElementById('geo-scope-warnings').hidden === false, 'unknown geosite warning missing');
      const warn = doc.getElementById('geo-scope-warnings').textContent;
      expect(warn).to.contain('未知站点组');
      expect(warn).to.contain('zzz-not-a-real-group');
      expect(doc.getElementById('geo-scope-warnings').className).to.contain('warn');
      expect(doc.getElementById('geo-msg').textContent).to.contain('未知站点组');
      expect(doc.getElementById('geo-msg').className).to.contain('warn');

      doc.getElementById('geo-scope-list').value = 'list:http://insecure.example/rules.txt';
      H.click(dom, doc.getElementById('geo-save'));
      await H.waitFor(() => /作用范围令牌无效/.test(doc.getElementById('geo-msg').textContent), 'invalid list token not rejected');
      expect(doc.getElementById('geo-msg').className).to.contain('err');
      expect(payloads.length).to.equal(2);
      expect(doc.getElementById('geo-scope-warnings').textContent).to.contain('仅支持 https');
      expect(opts.getGeoSpoofConfig().scopeList).to.deep.equal(['geosite:zzz-not-a-real-group']);
    } finally { dom.window.close(); }
  });

  it('每站点编辑器同样校验令牌：非法 list 拒绝加入，未知 geosite 加入时给出警告', async () => {
    const opts = H.makeOptions();
    const dom = H.mountOptions(opts, null, tokenGlobals);
    const doc = dom.window.document;
    try {
      await initDone(doc);
      await H.waitFor(() => doc.getElementById('geo-precision-summary').textContent.length > 0, 'init not done');
      H.click(dom, doc.getElementById('site-loc-add'));
      await H.waitFor(() => doc.getElementById('site-loc-editor').hidden === false, 'site editor not opened');
      const input = doc.getElementById('site-loc-sites-input');
      input.value = 'list:http://bad.example/rules.txt';
      H.click(dom, doc.getElementById('site-loc-chip-add'));
      await H.waitFor(() => /站点模式无效/.test(doc.getElementById('site-loc-msg').textContent), 'invalid chip token not rejected');
      expect(doc.getElementById('site-loc-msg').className).to.contain('err');
      expect(doc.querySelectorAll('#site-loc-chips .site-loc-chip').length).to.equal(0);
      input.value = 'geosite:zzz-not-a-real-group';
      H.click(dom, doc.getElementById('site-loc-chip-add'));
      await H.waitFor(() => doc.querySelectorAll('#site-loc-chips .site-loc-chip').length === 1, 'unknown geosite chip not added');
      expect(doc.getElementById('site-loc-msg').textContent).to.contain('未知站点组');
      expect(doc.getElementById('site-loc-chips').textContent).to.contain('geosite:zzz-not-a-real-group');
      input.value = 'geosite:netflix';
      H.click(dom, doc.getElementById('site-loc-chip-add'));
      await H.waitFor(() => doc.querySelectorAll('#site-loc-chips .site-loc-chip').length === 2, 'known geosite chip not added');
      expect(doc.getElementById('site-loc-chips').textContent).to.contain('geosite:netflix');
    } finally { dom.window.close(); }
  });

  it('语言：datalist 候选挂到 #locale-value；非法标签前端拒绝并显示中文错误；合法 custom 标签保存成功；后端返回 INVALID_LANGUAGE', async () => {
    const html = H.readFile('ui/options.html');
    expect(html).to.contain('<datalist id="locale-candidates">');
    expect(html).to.match(/id="locale-value"[^>]*list="locale-candidates"/);
    const opts = H.makeOptions();
    const dom = H.mountOptions(opts);
    const doc = dom.window.document;
    try {
      await initDone(doc);
      await H.waitFor(() => doc.getElementById('geo-precision-summary').textContent.length > 0, 'init not done');
      expect(doc.querySelectorAll('#locale-candidates option').length).to.be.at.least(20);
      const candidates = Array.from(doc.querySelectorAll('#locale-candidates option')).map((o) => o.value);
      expect(candidates).to.include('ja-JP');
      expect(candidates).to.include('en-US');
      expect(candidates).to.include('zh-CN');
      doc.getElementById('locale-enabled').checked = true;
      doc.getElementById('locale-mode').value = 'custom';
      doc.getElementById('locale-value').value = 'not a locale!';
      H.click(dom, doc.getElementById('signals-save'));
      await H.waitFor(() => /语言标签格式不正确/.test(doc.getElementById('signals-msg').textContent), 'invalid locale not rejected');
      expect(doc.getElementById('signals-msg').className).to.contain('err');
      expect(opts._options.signalSpoof).to.equal(undefined);

      doc.getElementById('locale-value').value = 'ja-JP';
      H.click(dom, doc.getElementById('signals-save'));
      await H.waitFor(() => /已保存/.test(doc.getElementById('signals-msg').textContent), 'valid locale not saved');
      const saved = opts.getSignalSpoofConfig();
      expect(saved.locale).to.equal('ja-JP');
      expect(saved.localeMode).to.equal('custom');
      expect(saved.localeEnabled).to.equal(true);

      let err = null;
      try { await opts.setSignalSpoofConfig({ localeMode: 'custom', locale: 'invalid tag' }); } catch (e) { err = e; }
      expect(err && err.code).to.equal('INVALID_LANGUAGE');
      expect(err.message).to.contain('语言标签格式不正确');
    } finally { dom.window.close(); }
  });

  it('关于页外发清单与端点常量对拍：IP echo / geo 服务 / 站点组指针 / Nominatim 一致，旧错误主机不再出现', () => {
    const html = H.readFile('ui/options.html');
    const about = html.slice(html.indexOf('id="about-outbound-list"'), html.indexOf('id="about-privacy"'));
    const vpn = H.readFile('src/omega-target-chromium-extension/src/coffee/vpn_sync.coffee');
    const echoBlock = vpn.slice(vpn.indexOf('IP_ECHO_ENDPOINTS = ['), vpn.indexOf('GEO_SERVICES = ['));
    const geoBlock = vpn.slice(vpn.indexOf('GEO_SERVICES = ['), vpn.indexOf('DURATION_DEFAULTS'));
    const echoUrls = Array.from(echoBlock.matchAll(/url:\s*'([^']+)'/g)).map((m) => m[1]);
    expect(echoUrls.length).to.equal(4);
    echoUrls.forEach((url) => {
      const hostAndPath = url.replace(/^https:\/\//, '').replace(/\/$/, '');
      expect(about, url).to.contain(hostAndPath);
    });
    const geoUrls = Array.from(geoBlock.matchAll(/https:\/\/([^/']+)/g)).map((m) => m[1]);
    expect(geoUrls.length).to.equal(4);
    geoUrls.forEach((host) => expect(about, host).to.contain(host));
    expect(about).to.not.contain('free.freeipapi.com');
    const siteGroups = H.readFile('src/omega-target-chromium-extension/src/module/site_groups.js');
    const pointer = /DEFAULT_CATALOG_POINTER_URL = 'https:\/\/([^']+)'/.exec(siteGroups);
    expect(pointer).to.be.an('array');
    expect(about).to.contain(pointer[1]);
    const search = H.readFile('ui/geospoof-search.js');
    expect(search).to.contain('nominatim.openstreetmap.org');
    expect(about).to.contain('nominatim.openstreetmap.org');
    expect(about).to.contain('cdn.geospoof.com/geo-tz/');
    expect(about).to.contain('未使用');
    expect(about).to.contain('api.github.com');
    expect(about).to.contain('storage.sync');
    // 每项都带 data-outbound 标识，且状态词只允许 按需启用 / 默认关闭 / 未使用。
    const items = Array.from(about.matchAll(/<li data-outbound="([^"]+)">([\s\S]*?)<\/li>/g));
    expect(items.length).to.equal(8);
    items.forEach((m) => expect(m[2]).to.match(/按需启用|默认关闭|未使用/));
    const limits = html.slice(html.indexOf('id="about-limitations"'), html.indexOf('id="about-limitations"') + 6000);
    expect(limits).to.contain('URL Worker');
    expect(limits).to.contain('WebRTC');
    expect(limits).to.contain('位置随机化只在节拍到点');
    expect(limits).to.contain('引擎级时区');
  });
});
