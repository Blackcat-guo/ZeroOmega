'use strict';
/* T11 [chrome-core-gaps]：
   - test/chrome_core_backend.cjs（本文件）
     1) GistSyncImpl.createNewGist：POST /gists 建私有 Gist（空 ZeroOmega.json），
        校验 URL/头/体/返回值；缺 Token、401/403/404/422/500、网络失败、响应非 JSON 的
        code 分类。
     2) ChromeOptions.createOptionsGist / getOptionsSyncState：用已保存或传入的 Token
        建 Gist 并回写 State；已有 gistId 不重复建（existed）；错误码透传；同步状态快照
        字段（含 useBuiltInSync / hasGistToken / lastGistState 等），不回传明文 Token。
     3) ChromeOptions.schedule / ensureDownloadSchedule：订阅自动更新周期 0/负/非法 → 清闹钟；
        正数向上取整且 >= 1 分钟；alarms API 失败/缺失不抛出；启动按 -downloadInterval 校准。
     4) WebRequestMonitor：从响应头补齐 contentLength / contentType（网络监控页列使用），
        保留 ip / statusCode / fromCache / method 等记录字段。 */
const { expect } = require('chai');

const ROOT = require('node:path').join(__dirname, '..');
const GistSyncImpl = require('../src/omega-target-chromium-extension/src/module/sync/sync_impl_gist.coffee');

function fakeResponse(status, payload, options) {
  const opts = options || {};
  return {
    ok: opts.ok !== undefined ? opts.ok : status >= 200 && status < 300,
    status,
    json() {
      if (opts.throwJson) throw new Error('invalid json');
      if (opts.rejectJson) return Promise.reject(new Error('bad body'));
      return Promise.resolve(payload);
    },
  };
}

describe('T11 GistSyncImpl.createNewGist — POST /gists 新建私有 Gist', function () {
  let savedFetch;
  let calls;
  let respond;
  beforeEach(function () {
    savedFetch = global.fetch;
    calls = [];
    respond = () => fakeResponse(201, { id: 'gist-new-1', html_url: 'https://gist.github.com/gist-new-1' });
    global.fetch = (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(typeof respond === 'function' ? respond() : respond);
    };
  });
  afterEach(function () { global.fetch = savedFetch; });

  it('使用 init 的 Token：POST https://api.github.com/gists，私有、含空 ZeroOmega.json，返回 gistId/htmlUrl', async function () {
    const impl = new GistSyncImpl();
    await impl.init({ uri: '', token: 'ghp_saved_token' });
    const result = await impl.createNewGist();
    expect(calls).to.have.length(1);
    expect(calls[0].url).to.equal('https://api.github.com/gists');
    expect(calls[0].init.method).to.equal('POST');
    expect(calls[0].init.headers['Authorization']).to.equal('Bearer ghp_saved_token');
    expect(calls[0].init.headers['Accept']).to.equal('application/vnd.github+json');
    expect(calls[0].init.headers['Content-Type']).to.equal('application/json');
    const body = JSON.parse(calls[0].init.body);
    expect(body.public).to.equal(false);
    expect(body.description).to.equal('ZeroOmega options');
    expect(body.files).to.deep.equal({ 'ZeroOmega.json': { content: '{}' } });
    expect(result).to.deep.equal({ gistId: 'gist-new-1', htmlUrl: 'https://gist.github.com/gist-new-1', gistToken: 'ghp_saved_token' });
    expect(body.files).to.not.have.property('undefined.json');
  });

  it('opts.token 优先于已保存 Token，可自定义 description / filename', async function () {
    const impl = new GistSyncImpl();
    await impl.init({ uri: '', token: 'old-token' });
    await impl.createNewGist({ token: '  new-token  ', description: 'My Backup', filename: 'Custom.json' });
    expect(calls[0].init.headers['Authorization']).to.equal('Bearer new-token');
    const body = JSON.parse(calls[0].init.body);
    expect(body.description).to.equal('My Backup');
    expect(body.files).to.deep.equal({ 'Custom.json': { content: '{}' } });
  });

  it('缺 Token：直接 reject GIST_TOKEN_REQUIRED，不发起请求', async function () {
    const impl = new GistSyncImpl();
    await impl.init({ uri: '', token: '' });
    let err = null;
    try { await impl.createNewGist(); } catch (e) { err = e; }
    expect(err).to.be.an('error');
    expect(err.code).to.equal('GIST_TOKEN_REQUIRED');
    expect(err.name).to.equal('GIST_TOKEN_REQUIRED');
    expect(calls).to.have.length(0);
  });

  it('HTTP 错误分类：401/403/404/422/500 → 对应 code + status，保留 serverMessage', async function () {
    const expected = [
      [401, 'GIST_UNAUTHORIZED', /Token 无效/],
      [403, 'GIST_FORBIDDEN', /权限不足/],
      [404, 'GIST_NOT_FOUND', /不存在/],
      [422, 'GIST_INVALID', /422|拒绝/],
      [500, 'GIST_SERVER', /暂时不可用/],
      [418, 'GIST_ERROR', /失败/],
    ];
    for (const [status, code, msgRe] of expected) {
      calls = [];
      respond = () => fakeResponse(status, { message: 'Bad credentials', status: String(status) });
      const impl = new GistSyncImpl();
      impl.gistToken = 't';
      let err = null;
      try { await impl.createNewGist(); } catch (e) { err = e; }
      expect(err, String(status)).to.be.an('error');
      expect(err.code, String(status)).to.equal(code);
      expect(err.name, String(status)).to.equal(code);
      expect(err.status, String(status)).to.equal(status);
      expect(err.serverMessage, String(status)).to.equal('Bad credentials');
      expect(err.message, String(status)).to.match(msgRe);
    }
  });

  it('200 但无 id（GitHub 返回 message）→ 分类错误而非成功；响应体解析失败也不抛出解析异常', async function () {
    respond = () => fakeResponse(200, { message: 'Requires authentication' });
    const impl = new GistSyncImpl();
    impl.gistToken = 't';
    let err = null;
    try { await impl.createNewGist(); } catch (e) { err = e; }
    expect(err.code).to.equal('GIST_ERROR');
    expect(err.serverMessage).to.equal('Requires authentication');

    respond = () => fakeResponse(502, null, { rejectJson: true });
    let err2 = null;
    try { await impl.createNewGist(); } catch (e) { err2 = e; }
    expect(err2.code).to.equal('GIST_SERVER');

    respond = () => fakeResponse(400, null, { throwJson: true });
    let err3 = null;
    try { await impl.createNewGist(); } catch (e) { err3 = e; }
    expect(err3.code).to.equal('GIST_ERROR');
  });

  it('网络失败（fetch reject）→ GIST_NETWORK 并保留 cause；不把底层异常当作同步成功', async function () {
    respond = () => Promise.reject(new Error('ECONNRESET'));
    const impl = new GistSyncImpl();
    impl.gistToken = 't';
    let err = null;
    try { await impl.createNewGist(); } catch (e) { err = e; }
    expect(err).to.be.an('error');
    expect(err.code).to.equal('GIST_NETWORK');
    expect(err.message).to.match(/网络错误/);
    expect(err.cause).to.be.an('error');
  });

  it('静态 helper 可用；optionFilename 为 ZeroOmega.json', function () {
    expect(GistSyncImpl.optionFilename).to.equal('ZeroOmega.json');
    expect(GistSyncImpl.classifyGistError({ status: 403 }, {}).code).to.equal('GIST_FORBIDDEN');
    expect(GistSyncImpl.makeGistError('X', 'm').code).to.equal('X');
  });
});

describe('T11 ChromeOptions — createOptionsGist / getOptionsSyncState', function () {
  let ChromeOptions;
  let savedFetch;
  let savedChrome;
  let fetchCalls;
  before(function () {
    savedChrome = global.chrome;
    // fetch_url.coffee 以裸全局 OmegaTarget 取 Promise/ContentTypeRejectedError（浏览器 bundle 由入口注入）。
    if (typeof globalThis.OmegaTarget === 'undefined') globalThis.OmegaTarget = require('omega-target');
    global.chrome = {
      runtime: { onConnect: { addListener() {} }, lastError: null },
      alarms: { onAlarm: { addListener() {} } },
      storage: { session: { get: () => Promise.resolve({}), set: () => Promise.resolve() } },
    };
    ChromeOptions = require('../src/omega-target-chromium-extension/src/module/options.coffee');
  });
  after(function () {
    if (savedChrome === undefined) delete global.chrome; else global.chrome = savedChrome;
  });
  beforeEach(function () {
    savedFetch = global.fetch;
    fetchCalls = [];
    global.fetch = (url, init) => {
      fetchCalls.push({ url, init });
      return Promise.resolve(fakeResponse(201, { id: 'gist-created-1', html_url: 'https://gist.github.com/gist-created-1' }));
    };
  });
  afterEach(function () { global.fetch = savedFetch; });

  function makeOptions(initialState, sync) {
    const state = Object.assign({}, initialState || {});
    const written = [];
    const obj = Object.create(ChromeOptions.prototype);
    obj._state = {
      get(defaults) {
        const out = {};
        Object.keys(defaults || {}).forEach((k) => { out[k] = k in state ? state[k] : defaults[k]; });
        return Promise.resolve(out);
      },
      set(values) {
        written.push(Object.assign({}, values));
        Object.keys(values).forEach((k) => { state[k] = values[k]; });
        return Promise.resolve();
      },
    };
    obj.sync = sync === undefined ? { getBuiltInSyncConfig: () => Promise.resolve(null) } : sync;
    return { obj, state, written };
  }

  it('createOptionsGist：用已保存 Token 建 Gist 并回写 gistId/gistToken/syncBackendType；不回传明文以外字段', async function () {
    const { obj, state, written } = makeOptions({ gistId: '', gistToken: 'ghp_state_token' });
    const result = await obj.createOptionsGist();
    expect(fetchCalls).to.have.length(1);
    expect(fetchCalls[0].url).to.equal('https://api.github.com/gists');
    expect(fetchCalls[0].init.headers['Authorization']).to.equal('Bearer ghp_state_token');
    expect(result).to.deep.equal({ gistId: 'gist-created-1', htmlUrl: 'https://gist.github.com/gist-created-1', gistToken: 'ghp_state_token', existed: false });
    expect(written).to.deep.equal([{ gistId: 'gist-created-1', gistToken: 'ghp_state_token', syncBackendType: 'gist' }]);
    expect(state.gistId).to.equal('gist-created-1');
  });

  it('createOptionsGist：args.token 优先；已存在 gistId 时不重复创建（existed:true），force 才新建', async function () {
    const { obj } = makeOptions({ gistId: '', gistToken: 'saved' });
    const r = await obj.createOptionsGist({ token: 'typed-token', gistId: '' });
    expect(fetchCalls[0].init.headers['Authorization']).to.equal('Bearer typed-token');
    expect(r.gistId).to.equal('gist-created-1');

    const ctx2 = makeOptions({ gistId: 'existing-id', gistToken: 'saved' });
    fetchCalls = [];
    const r2 = await ctx2.obj.createOptionsGist();
    expect(fetchCalls).to.have.length(0);
    expect(r2).to.deep.equal({ gistId: 'existing-id', htmlUrl: null, gistToken: 'saved', existed: true });

    // args.gistId 非空也视为已有（UI 回填场景）
    const r3 = await ctx2.obj.createOptionsGist({ gistId: 'form-id', token: 'saved' });
    expect(fetchCalls).to.have.length(0);
    expect(r3.gistId).to.equal('form-id');

    // force 强制新建并覆盖 State
    const r4 = await ctx2.obj.createOptionsGist({ force: true });
    expect(fetchCalls).to.have.length(1);
    expect(r4.existed).to.equal(false);
    expect(ctx2.state.gistId).to.equal('gist-created-1');
  });

  it('createOptionsGist：缺 Token → GIST_TOKEN_REQUIRED 且不写 State；不支持同步 → reject；后端错误码透传', async function () {
    const { obj, written } = makeOptions({ gistId: '', gistToken: '' });
    let err = null;
    try { await obj.createOptionsGist(); } catch (e) { err = e; }
    expect(err.code).to.equal('GIST_TOKEN_REQUIRED');
    expect(fetchCalls).to.have.length(0);
    expect(written).to.have.length(0);

    const noSync = makeOptions({}, null);
    let err2 = null;
    try { await noSync.obj.createOptionsGist(); } catch (e) { err2 = e; }
    expect(err2).to.be.an('error');
    expect(err2.message).to.match(/unsupported/);

    global.fetch = () => Promise.resolve(fakeResponse(403, { message: 'Resource not accessible by integration' }));
    const ctx3 = makeOptions({ gistId: '', gistToken: 'bad' });
    let err3 = null;
    try { await ctx3.obj.createOptionsGist(); } catch (e) { err3 = e; }
    expect(err3.code).to.equal('GIST_FORBIDDEN');
    expect(ctx3.state.gistId).to.equal('');
    expect(ctx3.written).to.have.length(0);
  });

  it('getOptionsSyncState：返回 State 快照 + useBuiltInSync/hasGistToken/syncSupported，不回传 Token 明文', async function () {
    const { obj } = makeOptions({
      syncOptions: 'conflict', syncBackendType: 'webdav', gistId: 'https://dav.example/remote', gistToken: 'secret',
      syncUsername: 'alice', lastGistCommit: 'c1', lastGistState: 'fail: 500', lastGistSync: 1700000000000,
    }, { getBuiltInSyncConfig: () => Promise.resolve({ gistId: 'builtin-1', gistToken: 'builtin-secret' }) });
    const st = await obj.getOptionsSyncState();
    expect(st).to.deep.equal({
      syncOptions: 'conflict', syncBackendType: 'webdav', useBuiltInSync: true, gistId: 'https://dav.example/remote',
      syncUsername: 'alice', lastGistCommit: 'c1', lastGistState: 'fail: 500', lastGistSync: 1700000000000,
      hasGistToken: true, syncSupported: true,
    });
    expect(st).to.not.have.property('gistToken');
    expect(JSON.stringify(st)).to.not.include('secret');

    // 默认值 / 未配置
    const fresh = makeOptions({}, { getBuiltInSyncConfig: () => Promise.resolve(null) });
    const st2 = await fresh.obj.getOptionsSyncState();
    expect(st2).to.deep.equal({
      syncOptions: '', syncBackendType: 'gist', useBuiltInSync: false, gistId: '', syncUsername: '',
      lastGistCommit: '', lastGistState: '', lastGistSync: 0, hasGistToken: false, syncSupported: true,
    });

    // 内置同步查询失败不应让整个状态读取失败
    const broken = makeOptions({ syncOptions: 'sync' }, { getBuiltInSyncConfig: () => Promise.reject(new Error('no sync storage')) });
    const st3 = await broken.obj.getOptionsSyncState();
    expect(st3.useBuiltInSync).to.equal(false);
    expect(st3.syncOptions).to.equal('sync');

    // 不支持同步
    const noSync = makeOptions({}, null);
    const st4 = await noSync.obj.getOptionsSyncState();
    expect(st4.syncSupported).to.equal(false);
  });
});

describe('T11 ChromeOptions.schedule — 订阅自动更新周期（仅 chrome.alarms）', function () {
  let ChromeOptions;
  let savedChrome;
  let calls;
  before(function () {
    savedChrome = global.chrome;
    // fetch_url.coffee 以裸全局 OmegaTarget 取 Promise/ContentTypeRejectedError（浏览器 bundle 由入口注入）。
    if (typeof globalThis.OmegaTarget === 'undefined') globalThis.OmegaTarget = require('omega-target');
    global.chrome = {
      runtime: { onConnect: { addListener() {} }, lastError: null },
      alarms: { onAlarm: { addListener() {} } },
      storage: { session: { get: () => Promise.resolve({}), set: () => Promise.resolve() } },
    };
    ChromeOptions = require('../src/omega-target-chromium-extension/src/module/options.coffee');
  });
  after(function () {
    if (savedChrome === undefined) delete global.chrome; else global.chrome = savedChrome;
  });
  beforeEach(function () {
    calls = [];
    global.chrome.alarms.create = (name, info) => { calls.push(['create', name, info]); };
    global.chrome.alarms.clear = (name) => { calls.push(['clear', name]); };
  });

  function makeOpts() {
    const o = Object.create(ChromeOptions.prototype);
    o.log = { error() {} };
    return o;
  }

  it('正数周期 → chrome.alarms.create omega.<name> {periodInMinutes}; 向上取整且至少 1 分钟', async function () {
    const o = makeOpts();
    await o.schedule('updateProfile', 60);
    expect(calls).to.deep.equal([['create', 'omega.updateProfile', { periodInMinutes: 60 }]]);
    calls = [];
    await o.schedule('updateProfile', '15');
    await o.schedule('updateProfile', 1.2);
    await o.schedule('updateProfile', 0.2);
    expect(calls).to.deep.equal([
      ['create', 'omega.updateProfile', { periodInMinutes: 15 }],
      ['create', 'omega.updateProfile', { periodInMinutes: 2 }],
      ['create', 'omega.updateProfile', { periodInMinutes: 1 }],
    ]);
  });

  it('0 / 负数 / NaN / Infinity → 清掉同名闹钟（不把 0 传给 create 触发 Chrome 参数错误）', async function () {
    const o = makeOpts();
    for (const v of [0, -1, -1440, NaN, Infinity, 'abc', null, undefined]) {
      await o.schedule('updateProfile', v);
    }
    expect(calls.filter((c) => c[0] === 'create')).to.have.length(0);
    expect(calls.filter((c) => c[0] === 'clear').every((c) => c[1] === 'omega.updateProfile')).to.equal(true);
    expect(calls).to.have.length(8);
  });

  it('alarms.create 抛错 / Promise reject、alarms 缺失或 clear 缺失：都 resolve 不抛出', async function () {
    const o = makeOpts();
    global.chrome.alarms.create = () => { throw new Error('periodInMinutes must be >= 0.5'); };
    await o.schedule('updateProfile', 5); // nothrow
    global.chrome.alarms.create = () => Promise.reject(new Error('alarms failed'));
    await o.schedule('updateProfile', 5);
    global.chrome.alarms.clear = () => { throw new Error('clear failed'); };
    await o.schedule('updateProfile', 0);
    await o.schedule('updateProfile', -5);

    const savedAlarms = global.chrome.alarms;
    global.chrome.alarms = undefined;
    await o.schedule('updateProfile', 60);
    global.chrome.alarms = savedAlarms;
  });

  it('ensureDownloadSchedule 按 -downloadInterval 校准（0/非法 → clear，正数 → create）', async function () {
    const o = Object.create(ChromeOptions.prototype);
    const seen = [];
    o.schedule = (name, period) => { seen.push([name, period]); return Promise.resolve(); };
    for (const [raw, expected] of [[0, 0], [45, 45], ['30', 30], [-1, 0], [undefined, 0], ['x', 0], [NaN, 0]]) {
      seen.length = 0;
      o._options = { '-downloadInterval': raw };
      o.ensureDownloadSchedule();
      expect(seen, String(raw)).to.deep.equal([['updateProfile', expected]]);
    }
  });
});

describe('T11 WebRequestMonitor — 响应元数据（网络监控页列）', function () {
  let savedChrome;
  let Monitor;
  before(function () {
    savedChrome = global.chrome;
    const ev = () => ({ addListener() {}, removeListener() {}, hasListener() { return false; } });
    global.chrome = {
      runtime: { lastError: null },
      webRequest: {
        onBeforeRequest: ev(), onBeforeSendHeaders: ev(), onHeadersReceived: ev(),
        onCompleted: ev(), onErrorOccurred: ev(), onBeforeRedirect: ev(),
      },
      tabs: { onRemoved: ev() },
    };
    Monitor = require('../src/omega-target-chromium-extension/src/module/web_request_monitor.coffee');
  });
  after(function () {
    if (savedChrome === undefined) delete global.chrome; else global.chrome = savedChrome;
  });

  it('onHeadersReceived 的响应头 → reqInfo.contentLength/contentType；done 事件记录含 ip/statusCode/fromCache/method', function () {
    const monitor = new Monitor();
    const events = [];
    monitor.watch((type, req) => events.push([type, req]));
    const req = { requestId: 'r1', tabId: 7, url: 'https://cdn.example/app.js', type: 'script', method: 'GET' };
    monitor._requestStart(req);
    monitor._requestHeadersReceived(req, [
      { name: 'Content-Length', value: '1234' },
      { name: 'Content-Type', value: 'application/javascript; charset=utf-8' },
      { name: 'X-Other', value: 'ignore' },
    ]);
    expect(monitor._requests.r1.noTimeout).to.equal(true);
    expect(monitor._requests.r1.contentLength).to.equal(1234);
    expect(monitor._requests.r1.contentType).to.equal('application/javascript; charset=utf-8');

    const done = Object.assign({}, req, { ip: '93.184.216.34', statusCode: 200, fromCache: false });
    monitor._requestDone(done);
    const last = events[events.length - 1];
    expect(last[0]).to.equal('done');
    expect(last[1].contentLength).to.equal(1234);
    expect(last[1].contentType).to.equal('application/javascript; charset=utf-8');
    expect(last[1].ip).to.equal('93.184.216.34');
    expect(last[1].statusCode).to.equal(200);
    expect(last[1].fromCache).to.equal(false);
    expect(last[1].method).to.equal('GET');
    monitor.stop();
  });

  it('onCompleted 以 details.responseHeaders 携带响应头时同样补齐；缺失/脏值不抛出', function () {
    const monitor = new Monitor();
    const events = [];
    monitor.watch((type, req) => events.push([type, req]));
    const req = { requestId: 'r2', tabId: 8, url: 'https://img.example/x.png', type: 'image' };
    monitor._requestStart(req);
    monitor._requestDone(Object.assign({}, req, {
      statusCode: 304, fromCache: true,
      responseHeaders: [{ name: 'content-length', value: '0' }, { name: 'content-type', value: 'image/png' }],
    }));
    const done = events[events.length - 1][1];
    expect(done.contentLength).to.equal(0);
    expect(done.contentType).to.equal('image/png');
    expect(done.statusCode).to.equal(304);
    expect(done.fromCache).to.equal(true);

    // 无响应头 / 非数字长度 / null 头：不写脏字段，不抛出
    const req3 = { requestId: 'r3', tabId: 8, url: 'https://x.example/', type: 'xmlhttprequest' };
    monitor._requestStart(req3);
    monitor._requestDone(Object.assign({}, req3, { responseHeaders: [{ name: 'content-length', value: 'NaN' }, null] }));
    const req4 = { requestId: 'r4', tabId: 8, url: 'https://x.example/', type: 'xmlhttprequest' };
    monitor._requestStart(req4);
    expect(() => monitor._requestDone(Object.assign({}, req4))).to.not.throw();
    monitor.stop();
  });
});
