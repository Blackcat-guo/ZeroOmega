'use strict';
// t7 / B2（ZO 6.3/6.7/7.4/8.6/12/4.5/4.3/3.5）：同步 builtin 参数、错误分类、通用开关、proxyDNS、PAC 下载、在线恢复。
const { expect } = require('chai');
const H = require('./helpers/zo_ui_harness.cjs');

const initDone = (doc) => H.waitFor(() => doc.getElementById('global-profile').options.length > 0, 'init not done');

describe('t7 B2 选项页：同步 / 系统设置 / 备份高级项', function () {
  this.timeout(15000);

  it('同步 builtin：无 Gist 字段不抛错，setOptionsSync 收到 useBuiltInSync:true 与 syncBackendType:builtin，状态行显示内置后端；WebDAV 路径不回归', async () => {
    const opts = H.makeOptions();
    const calls = [];
    let syncState = { syncOptions: 'pristine', syncBackendType: '', gistId: '', gistToken: '', syncUsername: '', lastGistCommit: '' };
    const dom = H.mountOptions(opts, {
      handlers: {
        getState: () => Object.assign({}, syncState),
        setOptionsSync: (enabled, args) => {
          calls.push({ enabled, args: JSON.parse(JSON.stringify(args || {})) });
          if (enabled) syncState = Object.assign({}, syncState, { syncOptions: 'sync', syncBackendType: args.syncBackendType, gistId: args.gistId || '' });
          return Promise.resolve();
        }
      }
    });
    const doc = dom.window.document;
    try {
      await initDone(doc);
      H.change(dom, doc.getElementById('sync-backend'), 'builtin');
      expect(doc.getElementById('sync-gist-fields').hidden).to.equal(false);
      expect(doc.getElementById('sync-webdav-fields').hidden).to.equal(true);
      expect(doc.getElementById('sync-gist-id').value).to.equal('');
      expect(doc.getElementById('sync-gist-token').value).to.equal('');
      H.click(dom, doc.getElementById('sync-enable'));
      await H.waitFor(() => calls.length === 1 && /同步已启用/.test(doc.getElementById('sync-msg').textContent), 'builtin enable did not finish');
      expect(calls[0].enabled).to.equal(true);
      expect(calls[0].args).to.deep.equal({ syncBackendType: 'builtin', useBuiltInSync: true });
      expect(calls[0].args).to.not.have.property('gistId');
      expect(calls[0].args).to.not.have.property('gistToken');
      expect(doc.getElementById('sync-msg').className).to.contain('ok');
      expect(doc.getElementById('sync-status').textContent).to.contain('内置 storage.sync');

      // WebDAV 路径：仍走原有校验与参数形状。
      H.change(dom, doc.getElementById('sync-backend'), 'webdav');
      expect(doc.getElementById('sync-gist-fields').hidden).to.equal(true);
      expect(doc.getElementById('sync-webdav-fields').hidden).to.equal(false);
      doc.getElementById('sync-webdav-uri').value = 'https://dav.example.com/omega/';
      doc.getElementById('sync-webdav-user').value = 'alice';
      doc.getElementById('sync-webdav-pass').value = 'secret';
      H.click(dom, doc.getElementById('sync-enable'));
      await H.waitFor(() => calls.length === 2, 'webdav enable not called');
      expect(calls[1].args).to.deep.equal({ gistId: 'https://dav.example.com/omega/', gistToken: 'secret', username: 'alice', syncBackendType: 'webdav' });
    } finally { dom.window.close(); }
  });

  it('同步错误分类：401/403 → 凭据无效或无权限；404 → 资源不存在；网络错误 → 网络不可达', async () => {
    const opts = H.makeOptions();
    let failure = null;
    const dom = H.mountOptions(opts, {
      handlers: {
        getState: () => ({ syncOptions: 'pristine', syncBackendType: 'gist', gistId: '', gistToken: '', lastGistCommit: '' }),
        setOptionsSync: () => (failure ? Promise.reject(failure) : Promise.resolve())
      }
    });
    const doc = dom.window.document;
    try {
      await initDone(doc);
      doc.getElementById('sync-gist-id').value = 'abc123';
      doc.getElementById('sync-gist-token').value = 'token-value';
      const cases = [
        { error: Object.assign(new Error('GitHub Token 无效或已过期（401）'), { code: 'GIST_UNAUTHORIZED', status: 401 }), expect: '凭据无效或无权限' },
        { error: Object.assign(new Error('GitHub Token 权限不足（403）'), { code: 'GIST_FORBIDDEN', status: 403 }), expect: '凭据无效或无权限' },
        { error: Object.assign(new Error('Unauthorized'), { status: 401 }), expect: '凭据无效或无权限' },
        { error: Object.assign(new Error('Gist 不存在或 Token 无权访问（404）'), { code: 'GIST_NOT_FOUND', status: 404 }), expect: '资源不存在（Gist ID/文件）' },
        { error: Object.assign(new Error('Not Found'), { status: 404 }), expect: '资源不存在（Gist ID/文件）' },
        { error: new TypeError('Failed to fetch'), expect: '网络不可达，请重试' }
      ];
      for (const item of cases) {
        failure = item.error;
        const before = doc.getElementById('sync-msg').textContent;
        H.click(dom, doc.getElementById('sync-enable'));
        await H.waitFor(() => doc.getElementById('sync-msg').textContent.indexOf(item.expect) >= 0 && doc.getElementById('sync-msg').textContent !== before, 'classification missing: ' + item.expect);
        expect(doc.getElementById('sync-msg').className).to.contain('err');
        await H.waitFor(() => doc.getElementById('sync-enable').disabled === false, 'busy flag not cleared');
      }
      // 后端错误对象本身未被改写。
      expect(cases[0].error.code).to.equal('GIST_UNAUTHORIZED');
      expect(cases[0].error.message).to.contain('401');
    } finally { dom.window.close(); }
  });

  it('enable-quick-switch / show-inspect-menu / add-conditions-bottom 三个开关绑定 get/setGeneralSettings', async () => {
    const opts = H.makeOptions();
    const patches = [];
    const orig = opts.setGeneralSettings.bind(opts);
    opts.setGeneralSettings = function (patch) { patches.push(Object.assign({}, patch)); return orig(patch); };
    const dom = H.mountOptions(opts);
    const doc = dom.window.document;
    try {
      await initDone(doc);
      await H.waitFor(() => doc.getElementById('enable-quick-switch').checked === false && doc.getElementById('show-inspect-menu').checked === true, 'general settings not loaded');
      expect(doc.getElementById('add-conditions-bottom').checked).to.equal(false);
      H.change(dom, doc.getElementById('enable-quick-switch'), true);
      await H.waitFor(() => opts._options['-enableQuickSwitch'] === true, 'enableQuickSwitch not persisted');
      H.change(dom, doc.getElementById('show-inspect-menu'), false);
      await H.waitFor(() => opts._options['-showInspectMenu'] === false, 'showInspectMenu not persisted');
      H.change(dom, doc.getElementById('add-conditions-bottom'), true);
      await H.waitFor(() => opts._options['-addConditionsToBottom'] === true, 'addConditionsToBottom not persisted');
      expect(patches).to.deep.include({ enableQuickSwitch: true });
      expect(patches).to.deep.include({ showInspectMenu: false });
      expect(patches).to.deep.include({ addConditionsToBottom: true });
      const gs = opts.getGeneralSettings();
      expect(gs.enableQuickSwitch).to.equal(true);
      expect(gs.showInspectMenu).to.equal(false);
      expect(gs.addConditionsToBottom).to.equal(true);
    } finally { dom.window.close(); }
  });

  it('.pac 下载：按 #pac-compress 透传 compress，Blob 下载 OmegaProfile_<name>.pac', async () => {
    const opts = H.makeOptions();
    const pacCalls = [];
    const anchors = [];
    const blobs = [];
    const dom = H.mountOptions(opts, {
      handlers: {
        pacForProfile: (profile, compress) => { pacCalls.push({ name: profile && profile.name, compress }); return opts.pacForProfile(profile, compress); }
      }
    });
    const doc = dom.window.document;
    try {
      await initDone(doc);
      await H.waitFor(() => doc.getElementById('backup-profile-select').options.length > 0, 'backup profiles not rendered');
      dom.window.URL.createObjectURL = (blob) => { blobs.push(blob); return 'blob:test-' + blobs.length; };
      dom.window.URL.revokeObjectURL = () => {};
      dom.window.HTMLAnchorElement.prototype.click = function () { anchors.push({ download: this.download, href: this.href }); };
      doc.getElementById('backup-profile-select').value = 'proxy';
      expect(doc.getElementById('pac-compress').checked).to.equal(true);
      H.click(dom, doc.getElementById('download-pac'));
      await H.waitFor(() => pacCalls.length === 1 && /已下载 OmegaProfile_proxy\.pac/.test(doc.getElementById('profile-export-msg').textContent), 'compressed pac download failed');
      expect(pacCalls[0]).to.deep.equal({ name: 'proxy', compress: true });
      expect(anchors.length).to.equal(1);
      expect(anchors[0].download).to.equal('OmegaProfile_proxy.pac');
      expect(anchors[0].href).to.equal('blob:test-1');
      expect(blobs.length).to.equal(1);
      expect(blobs[0].size).to.be.greaterThan(0);
      expect(doc.getElementById('profile-export-msg').textContent).to.contain('压缩');

      H.change(dom, doc.getElementById('pac-compress'), false);
      H.click(dom, doc.getElementById('download-pac'));
      await H.waitFor(() => pacCalls.length === 2, 'uncompressed pac download failed');
      expect(pacCalls[1]).to.deep.equal({ name: 'proxy', compress: false });
      expect(anchors[1].download).to.equal('OmegaProfile_proxy.pac');
      expect(blobs.length).to.equal(2);
      expect(doc.getElementById('profile-export-msg').textContent).to.contain('未压缩');
    } finally { dom.window.close(); }
  });

  it('在线恢复：https 成功导入并应用；超时 / HTTP 错误 / 非 JSON / 非 http(s) 协议均报分类错误且不改本机配置', async () => {
    const opts = H.makeOptions();
    const base = JSON.parse(JSON.stringify(await opts.exportAll()));
    base.profiles.push({ name: 'online-added', profileType: 'FixedProfile', fallbackProxy: { scheme: 'http', host: '9.9.9.9', port: 3128 } });
    const payloadText = JSON.stringify(base);
    const fetchCalls = [];
    let fetchImpl = async () => ({ ok: true, status: 200, text: async () => payloadText });
    const dom = H.mountOptions(opts, null, {
      fetch: (url, init) => { fetchCalls.push({ url, init }); return fetchImpl(url, init); }
    });
    const doc = dom.window.document;
    try {
      await initDone(doc);
      const input = doc.getElementById('backup-restore-url');
      const button = doc.getElementById('restore-online');
      const msg = () => doc.getElementById('restore-online-msg').textContent;
      input.value = 'https://example.com/zeroomega-backup.json';
      H.click(dom, button);
      await H.waitFor(() => /在线恢复完成/.test(msg()), 'online restore did not finish: ' + msg());
      expect(opts._options['+online-added']).to.be.an('object');
      expect(opts._options['+online-added'].fallbackProxy.host).to.equal('9.9.9.9');
      expect(doc.getElementById('backup').value).to.contain('online-added');
      expect(fetchCalls.length).to.equal(1);
      expect(fetchCalls[0].url).to.equal('https://example.com/zeroomega-backup.json');
      expect(fetchCalls[0].init.method).to.equal('GET');
      expect(fetchCalls[0].init.credentials).to.equal('omit');
      expect(fetchCalls[0].init.signal).to.not.equal(undefined);
      await H.waitFor(() => button.disabled === false, 'restore button still disabled');

      const snapshot = JSON.stringify(opts._options['+online-added']);
      // 超时
      fetchImpl = async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
      H.click(dom, button);
      await H.waitFor(() => /请求超时（10 秒）/.test(msg()) && button.disabled === false, 'timeout not classified');
      expect(msg()).to.contain('本机配置未改动');
      expect(JSON.stringify(opts._options['+online-added'])).to.equal(snapshot);
      // HTTP 错误
      fetchImpl = async () => ({ ok: false, status: 404, text: async () => 'not found' });
      H.click(dom, button);
      await H.waitFor(() => /HTTP 404/.test(msg()) && button.disabled === false, 'http error not classified');
      expect(msg()).to.contain('本机配置未改动');
      expect(JSON.stringify(opts._options['+online-added'])).to.equal(snapshot);
      // 非 JSON
      fetchImpl = async () => ({ ok: true, status: 200, text: async () => '<html>not a backup</html>' });
      H.click(dom, button);
      await H.waitFor(() => /不是有效的 JSON/.test(msg()) && button.disabled === false, 'invalid json not classified');
      expect(msg()).to.contain('格式错误');
      expect(JSON.stringify(opts._options['+online-added'])).to.equal(snapshot);
      // 非 http(s) 协议：本地直接拒绝，不调用 fetch。
      const callsBefore = fetchCalls.length;
      input.value = 'file:///etc/passwd';
      H.click(dom, button);
      await H.waitFor(() => /http:\/\/ 或 https:\/\//.test(msg()), 'scheme not rejected');
      expect(fetchCalls.length).to.equal(callsBefore);
      expect(JSON.stringify(opts._options['+online-added'])).to.equal(snapshot);
    } finally { dom.window.close(); }
  });
});
