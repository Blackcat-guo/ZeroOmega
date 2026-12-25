'use strict';

// t15（C2/C3）jsdom 测试：
//   C2 ui/network.html + ui/network.js：新列（序号/时间、状态码、远端 IP、大小、缓存、方法）、
//      表头排序、文本/列过滤、URL 复制（clipboard 与 execCommand 回退）、详情面板、tab 选择器、加为规则。
//   C3 ui/temp_rules.html + ui/temp_rules.js：Pattern 渲染、清空全部（确认、clearTempRules、逐条回退）。
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { expect } = require('chai');

const ROOT = path.join(__dirname, '..');
const readFile = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
const netApi = require('../ui/network.js');

function waitFor(predicate, message, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      let ok = false;
      try {
        ok = predicate();
      } catch (error) {
        return reject(error);
      }
      if (ok) return resolve();
      if (Date.now() - started > timeout) return reject(new Error(message + ' (timeout)'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function makePort(name) {
  const listeners = [];
  return {
    name,
    sent: [],
    onMessage: { addListener: (fn) => listeners.push(fn) },
    onDisconnect: { addListener: () => {} },
    postMessage(message) { this.sent.push(message); },
    emit(message) { listeners.slice().forEach((fn) => fn(message)); }
  };
}

async function mountHtml(relativeHtml, relativeScript, url, chromeStub) {
  const dom = new JSDOM(readFile(relativeHtml), {
    url,
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  if (dom.window.document.readyState !== 'complete') {
    await new Promise((resolve) => {
      dom.window.document.addEventListener('DOMContentLoaded', resolve, { once: true });
    });
  }
  dom.window.chrome = chromeStub;
  dom.window.eval(readFile(relativeScript));
  return dom;
}

function click(dom, element) {
  element.dispatchEvent(new dom.window.Event('click', { bubbles: true, cancelable: true }));
}

function input(dom, element, value) {
  element.value = value;
  element.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}

// ── C2 纯函数 ───────────────────────────────────────────────────────────────

describe('t15 C2 网络监视器纯函数（sortRows / filterRows）', () => {
  const rows = [
    { id: 'a', startedAt: 1000, size: 2048, statusCode: 200, type: 'script', method: 'GET', host: 'cdn.example.net', url: 'https://cdn.example.net/app.js', ip: '93.184.216.34', cacheText: '否', fromCache: false, profile: 'proxy', statusText: '已完成', statusKey: 'done' },
    { id: 'b', startedAt: 3000, size: 0, statusCode: 304, type: 'stylesheet', method: 'GET', host: 'cdn.example.net', url: 'https://cdn.example.net/style.css', ip: '', cacheText: '是', fromCache: true, profile: 'direct', statusText: '已完成', statusKey: 'done' },
    { id: 'c', startedAt: 2000, size: null, statusCode: null, type: 'image', method: '', host: 'broken.example.org', url: 'https://broken.example.org/x.png', ip: '', cacheText: '—', fromCache: null, profile: '', statusText: '失败', statusKey: 'error', error: 'net::ERR_NAME_NOT_RESOLVED' }
  ];
  const ids = (list) => list.map((row) => row.id);

  it('按时间升/降序排序', () => {
    expect(ids(netApi.sortRows(rows, 'time', 'desc'))).to.deep.equal(['b', 'c', 'a']);
    expect(ids(netApi.sortRows(rows, 'time', 'asc'))).to.deep.equal(['a', 'c', 'b']);
    expect(ids(netApi.sortRows(rows))).to.deep.equal(['b', 'c', 'a']);
  });

  it('按大小排序：缺失值始终在最后，0 是有效值', () => {
    expect(ids(netApi.sortRows(rows, 'size', 'asc'))).to.deep.equal(['b', 'a', 'c']);
    expect(ids(netApi.sortRows(rows, 'size', 'desc'))).to.deep.equal(['a', 'b', 'c']);
  });

  it('按状态码排序：缺失值始终在最后', () => {
    expect(ids(netApi.sortRows(rows, 'statusCode', 'asc'))).to.deep.equal(['a', 'b', 'c']);
    expect(ids(netApi.sortRows(rows, 'statusCode', 'desc'))).to.deep.equal(['b', 'a', 'c']);
    expect(netApi.sortRows(rows, 'size', 'asc')[0]).to.not.equal(rows[0], '不修改原数组');
    expect(ids(rows)).to.deep.equal(['a', 'b', 'c']);
  });

  it('文本过滤跨 URL/域名/类型/方法/状态码/错误匹配', () => {
    expect(ids(netApi.filterRows(rows, { text: 'style' }))).to.deep.equal(['b']);
    expect(ids(netApi.filterRows(rows, { text: 'BROKEN.example' }))).to.deep.equal(['c']);
    expect(ids(netApi.filterRows(rows, { text: 'ERR_NAME' }))).to.deep.equal(['c']);
    expect(netApi.filterRows(rows, { text: 'no-such-token' })).to.deep.equal([]);
    expect(ids(netApi.filterRows(rows, {}))).to.deep.equal(['a', 'b', 'c']);
  });

  it('列过滤：状态码/类型/缓存/方法/情景模式/域名/IP', () => {
    expect(ids(netApi.filterRows(rows, { statusCode: '30' }))).to.deep.equal(['b']);
    expect(ids(netApi.filterRows(rows, { statusCode: '200' }))).to.deep.equal(['a']);
    expect(ids(netApi.filterRows(rows, { type: 'image' }))).to.deep.equal(['c']);
    expect(ids(netApi.filterRows(rows, { cache: '是' }))).to.deep.equal(['b']);
    expect(ids(netApi.filterRows(rows, { cache: '否' }))).to.deep.equal(['a']);
    expect(ids(netApi.filterRows(rows, { method: 'get' }))).to.deep.equal(['a', 'b']);
    expect(ids(netApi.filterRows(rows, { profile: 'proxy' }))).to.deep.equal(['a']);
    expect(ids(netApi.filterRows(rows, { ip: '93.184' }))).to.deep.equal(['a']);
    expect(ids(netApi.filterRows(rows, { host: 'broken' }))).to.deep.equal(['c']);
    // 组合过滤（AND）
    expect(ids(netApi.filterRows(rows, { type: 'stylesheet', cache: '是', text: 'cdn' }))).to.deep.equal(['b']);
    expect(netApi.filterRows(rows, { type: 'image', cache: '是' })).to.deep.equal([]);
  });

  it('normalizeRequests：缺失字段为 null/空，不伪造；size 0 保留为 0', () => {
    const normalized = netApi.normalizeRequests({
      requests: {
        x: { url: 'https://x.test/a', type: 'script', method: 'get', contentLength: 0, statusInfo: { start: 10, done: 40 } },
        y: { url: 'https://y.test/b', statusInfo: { start: 20 }, error: 'net::ERR_FAILED' }
      },
      requestStatus: { x: 'done', y: 'error' }
    });
    const x = normalized.filter((row) => row.id === 'x')[0];
    const y = normalized.filter((row) => row.id === 'y')[0];
    expect(x.host).to.equal('x.test');
    expect(x.method).to.equal('GET');
    expect(x.size).to.equal(0);
    expect(x.statusCode).to.equal(null);
    expect(x.ip).to.equal('');
    expect(x.fromCache).to.equal(null);
    expect(x.cacheText).to.equal('—');
    expect(x.duration).to.equal(30);
    expect(y.size).to.equal(null);
    expect(y.statusCode).to.equal(null);
    expect(y.duration).to.equal(null);
    expect(y.error).to.equal('net::ERR_FAILED');
    expect(netApi.formatSize(null)).to.equal('—');
    expect(netApi.formatSize(0)).to.equal('0 B');
    expect(netApi.formatSize(2048)).to.equal('2.0 KB');
    expect(netApi.formatSize(1024 * 1024 * 3)).to.equal('3.00 MB');
  });
});

// ── C2 页面 ─────────────────────────────────────────────────────────────────

describe('t15 C2 网络监视器页面（jsdom）', function () {
  this.timeout(10000);

  const baseInfo = {
    requests: {
      r1: {
        requestId: 'r1', url: 'https://cdn.example.net/app.js', type: 'script', method: 'get',
        statusCode: 200, ip: '93.184.216.34', contentLength: 2048, fromCache: false,
        contentType: 'application/javascript', statusInfo: { start: 1000, done: 1300 },
        actionProfile: { profile: { name: 'proxy' } }
      },
      r2: {
        requestId: 'r2', url: 'https://broken.example.org/x.png', type: 'image', method: 'GET',
        statusInfo: { start: 2000 }, error: 'net::ERR_NAME_NOT_RESOLVED'
      },
      r3: {
        requestId: 'r3', url: 'https://cdn.example.net/style.css', type: 'stylesheet', method: 'GET',
        statusCode: 304, ip: '93.184.216.34', contentLength: 0, fromCache: true,
        contentType: 'text/css', statusInfo: { start: 3000, done: 3050 },
        actionProfile: { profile: { name: 'direct' } }
      }
    },
    requestCount: 3,
    requestStatus: { r1: 'done', r2: 'error', r3: 'done' },
    ongoingCount: 0,
    errorCount: 1,
    doneCount: 2,
    summary: { 'example.org': { baseDomain: 'example.org', errorCount: 1 } }
  };

  function makeNetworkChrome(initialOptions, extras) {
    const state = {
      options: Object.assign({ '-monitorWebRequests': true }, initialOptions || {}),
      patchLog: [], ports: [], calls: []
    };
    const chrome = {
      runtime: {
        lastError: undefined,
        sendMessage(request, respond) {
          const args = request.args || [];
          Promise.resolve().then(() => {
            if (extras && typeof extras[request.method] === 'function') {
              state.calls.push({ method: request.method, args });
              return extras[request.method](args);
            }
            if (request.method === 'getAll') return Object.assign({}, state.options);
            if (request.method === 'patch') {
              const delta = args[0];
              state.patchLog.push(JSON.parse(JSON.stringify(delta)));
              Object.keys(delta).forEach((key) => {
                const value = delta[key];
                state.options[key] = Array.isArray(value) ? value[1] : value;
              });
              return undefined;
            }
            throw new Error('unexpected method: ' + request.method);
          }).then((result) => respond({ result }))
            .catch((error) => respond({ error: { message: error.message, name: error.name } }));
        },
        connect(info) {
          const port = makePort(info.name);
          state.ports.push(port);
          return port;
        }
      },
      tabs: {
        query(query, respond) { respond([{ id: 42, url: 'https://example.com/' }]); }
      }
    };
    return { chrome, state };
  }

  async function mountNetwork(initialOptions, extras) {
    const pair = makeNetworkChrome(initialOptions, extras);
    const dom = await mountHtml('ui/network.html', 'ui/network.js', 'https://example.com/', pair.chrome);
    const doc = dom.window.document;
    await waitFor(() => pair.state.ports.length > 0, 'network-inspect 端口未创建');
    const port = pair.state.ports[0];
    port.emit({ type: 'connected' });
    port.emit({ type: 'init', data: { 42: baseInfo } });
    await waitFor(() => doc.querySelectorAll('#requests-body tr.request-row').length === 3, '请求行未渲染');
    return { dom, doc, state: pair.state, port };
  }

  function rowIds(doc) {
    return Array.from(doc.querySelectorAll('#requests-body tr.request-row'))
      .map((tr) => tr.getAttribute('data-request-id'));
  }
  function row(doc, id) {
    return doc.querySelector('#requests-body tr[data-request-id="' + id + '"]');
  }

  it('表头含完整列：序号/时间、状态、状态码、类型、方法、域名、地址、远端 IP、大小、缓存、情景模式；缺失字段显示 —', async () => {
    const { dom, doc } = await mountNetwork();
    const headers = Array.from(doc.querySelectorAll('#requests-table thead tr:first-child th'))
      .map((th) => th.textContent.replace(/[▲▼↕]/g, '').trim());
    expect(headers).to.deep.equal([
      '序号 / 时间', '状态', '状态码', '类型', '方法', '域名', '地址', '远端 IP', '大小', '缓存', '情景模式'
    ]);
    // 默认按时间倒序：r3(3000) → r2(2000) → r1(1000)，序号为时间倒序下的位置。
    expect(rowIds(doc)).to.deep.equal(['r3', 'r2', 'r1']);
    expect(row(doc, 'r3').querySelector('.seq').textContent).to.equal('#1');

    const r1 = row(doc, 'r1');
    expect(r1.querySelector('.status').textContent).to.equal('已完成');
    expect(r1.querySelector('.status-code').textContent).to.equal('200');
    expect(r1.querySelector('.type').textContent).to.equal('script');
    expect(r1.querySelector('.method').textContent).to.equal('GET');
    expect(r1.querySelector('.host').textContent).to.equal('cdn.example.net');
    expect(r1.querySelector('.url').textContent).to.equal('https://cdn.example.net/app.js');
    expect(r1.querySelector('.ip').textContent).to.equal('93.184.216.34');
    expect(r1.querySelector('.size').textContent).to.equal('2.0 KB');
    expect(r1.querySelector('.cache').textContent).to.equal('否');
    expect(r1.querySelector('.profile').textContent).to.equal('proxy');
    expect(r1.querySelector('.clock').textContent).to.match(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);

    // 后台未采集的状态码 / IP / 大小 / 缓存：显示 —，不臆造。
    const r2 = row(doc, 'r2');
    expect(r2.getAttribute('data-status')).to.equal('error');
    expect(r2.querySelector('.status-code').textContent).to.equal('—');
    expect(r2.querySelector('.ip').textContent).to.equal('—');
    expect(r2.querySelector('.size').textContent).to.equal('—');
    expect(r2.querySelector('.cache').textContent).to.equal('—');
    expect(r2.querySelector('.profile').textContent).to.equal('—');

    // 0 字节是有效值；fromCache=true 显示「是」。
    const r3 = row(doc, 'r3');
    expect(r3.querySelector('.size').textContent).to.equal('0 B');
    expect(r3.querySelector('.cache').textContent).to.equal('是');

    // 原有统计 / 失败域名面板保持工作。
    expect(doc.getElementById('stat-total').textContent).to.equal('3');
    expect(doc.getElementById('error-panel').hidden).to.equal(false);
    dom.window.close();
  });

  it('点击表头在升/降序间切换，并更新 aria-sort 与箭头', async () => {
    const { dom, doc } = await mountNetwork();
    const sizeHeader = doc.querySelector('#requests-table thead th[data-key="size"]');
    const statusHeader = doc.querySelector('#requests-table thead th[data-key="statusCode"]');
    const timeHeader = doc.querySelector('#requests-table thead th[data-key="time"]');

    click(dom, sizeHeader); // 新列默认升序：r3(0) → r1(2048) → r2(缺失在最后)
    expect(rowIds(doc)).to.deep.equal(['r3', 'r1', 'r2']);
    expect(sizeHeader.getAttribute('aria-sort')).to.equal('ascending');
    expect(sizeHeader.querySelector('.sort-arrow').textContent).to.equal('▲');

    click(dom, sizeHeader); // 降序：r1 → r3 → r2（缺失仍在最后）
    expect(rowIds(doc)).to.deep.equal(['r1', 'r3', 'r2']);
    expect(sizeHeader.getAttribute('aria-sort')).to.equal('descending');
    expect(sizeHeader.querySelector('.sort-arrow').textContent).to.equal('▼');
    expect(timeHeader.getAttribute('aria-sort')).to.equal('none');

    click(dom, statusHeader); // 新列默认升序：200 → 304 → 缺失
    expect(rowIds(doc)).to.deep.equal(['r1', 'r3', 'r2']);
    expect(statusHeader.getAttribute('aria-sort')).to.equal('ascending');
    click(dom, statusHeader); // 降序
    expect(rowIds(doc)).to.deep.equal(['r3', 'r1', 'r2']);

    click(dom, timeHeader); // 时间新列默认倒序
    expect(rowIds(doc)).to.deep.equal(['r3', 'r2', 'r1']);
    expect(timeHeader.getAttribute('aria-sort')).to.equal('descending');
    click(dom, timeHeader); // 再点升序
    expect(rowIds(doc)).to.deep.equal(['r1', 'r2', 'r3']);
    expect(timeHeader.getAttribute('aria-sort')).to.equal('ascending');

    // 实时更新后保持当前排序：推送一条同标签页的 update，新请求按当前时间升序排到末尾。
    const updated = Object.assign({}, baseInfo, {
      requestCount: 4,
      requestStatus: Object.assign({}, baseInfo.requestStatus, { r4: 'done' }),
      requests: Object.assign({}, baseInfo.requests, {
        r4: { requestId: 'r4', url: 'https://cdn.example.net/new.js', type: 'script', statusInfo: { start: 4000, done: 4100 } }
      })
    });
    const live = await mountNetwork();
    const livePort = live.port;
    click(live.dom, live.doc.querySelector('#requests-table thead th[data-key="time"]')); // 升序
    expect(rowIds(live.doc)).to.deep.equal(['r1', 'r2', 'r3']);
    livePort.emit({ type: 'update', data: { tabId: 42, info: updated } });
    await waitFor(() => rowIds(live.doc).length === 4, 'update 后未刷新');
    expect(rowIds(live.doc)).to.deep.equal(['r1', 'r2', 'r3', 'r4']);
    expect(live.doc.querySelector('#requests-table thead th[data-key="time"]').getAttribute('aria-sort')).to.equal('ascending');
    live.dom.window.close();
    dom.window.close();
  });

  it('文本搜索与列过滤（状态码/类型/方法/缓存/情景模式/域名/IP）实时生效，清除过滤恢复', async () => {
    const { dom, doc } = await mountNetwork();
    const text = doc.getElementById('col-filter-text');
    input(dom, text, 'style');
    expect(rowIds(doc)).to.deep.equal(['r3']);
    expect(doc.getElementById('request-count').textContent).to.contain('共 3 条');

    input(dom, text, 'no-such-token');
    expect(rowIds(doc)).to.deep.equal([]);
    expect(doc.getElementById('requests-empty').hidden).to.equal(false);
    expect(doc.getElementById('requests-empty').textContent).to.contain('没有符合过滤条件');

    click(dom, doc.getElementById('clear-filters'));
    expect(rowIds(doc)).to.deep.equal(['r3', 'r2', 'r1']);
    expect(text.value).to.equal('');

    input(dom, doc.getElementById('col-filter-statusCode'), '30');
    expect(rowIds(doc)).to.deep.equal(['r3']);
    input(dom, doc.getElementById('col-filter-type'), 'script'); // AND：无交集
    expect(rowIds(doc)).to.deep.equal([]);
    click(dom, doc.getElementById('clear-filters'));

    input(dom, doc.getElementById('col-filter-type'), 'image');
    expect(rowIds(doc)).to.deep.equal(['r2']);
    click(dom, doc.getElementById('clear-filters'));

    input(dom, doc.getElementById('col-filter-cache'), '是');
    expect(rowIds(doc)).to.deep.equal(['r3']);
    click(dom, doc.getElementById('clear-filters'));

    input(dom, doc.getElementById('col-filter-method'), 'get');
    expect(rowIds(doc)).to.deep.equal(['r3', 'r2', 'r1']);
    input(dom, doc.getElementById('col-filter-profile'), 'proxy');
    expect(rowIds(doc)).to.deep.equal(['r1']);
    click(dom, doc.getElementById('clear-filters'));

    input(dom, doc.getElementById('col-filter-ip'), '93.184');
    expect(rowIds(doc)).to.deep.equal(['r3', 'r1']);
    click(dom, doc.getElementById('clear-filters'));
    expect(rowIds(doc)).to.deep.equal(['r3', 'r2', 'r1']);
    dom.window.close();
  });

  it('URL 复制：优先 navigator.clipboard.writeText；被拒绝时回退 execCommand("copy")', async () => {
    const { dom, doc } = await mountNetwork();
    const copied = [];
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (value) => { copied.push(value); return Promise.resolve(); } }
    });
    click(dom, row(doc, 'r1').querySelector('button[data-copy-url]'));
    await waitFor(() => copied.length === 1, '未调用 clipboard.writeText');
    expect(copied[0]).to.equal('https://cdn.example.net/app.js');
    await waitFor(() => doc.getElementById('copy-status').textContent === '已复制地址', '复制成功状态未显示');
    // 复制按钮不应触发行点击（详情保持关闭）。
    expect(doc.getElementById('request-detail').hidden).to.equal(true);

    // clipboard 被拒绝 → 回退 execCommand('copy')。
    const commands = [];
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('clipboard denied')) }
    });
    doc.execCommand = (command) => { commands.push(command); return true; };
    click(dom, row(doc, 'r3').querySelector('button[data-copy-url]'));
    await waitFor(() => commands.length === 1, '未回退 execCommand');
    expect(commands[0]).to.equal('copy');
    await waitFor(() => doc.getElementById('copy-status').textContent === '已复制地址', '回退复制后状态未更新');

    // execCommand 也失败 → 明确提示复制失败。
    doc.execCommand = () => false;
    click(dom, row(doc, 'r2').querySelector('button[data-copy-url]'));
    await waitFor(() => doc.getElementById('copy-status').textContent === '复制失败', '失败状态未显示');
    dom.window.close();
  });

  it('点击行展开请求详情面板：显示已有字段，缺失字段为 —；再点或关闭按钮收起', async () => {
    const { dom, doc } = await mountNetwork();
    const panel = doc.getElementById('request-detail');
    expect(panel.hidden).to.equal(true);

    click(dom, row(doc, 'r1').querySelector('.ip'));
    await waitFor(() => panel.hidden === false, '详情面板未展开');
    expect(row(doc, 'r1').classList.contains('selected')).to.equal(true);
    const field = (name) => doc.querySelector('#detail-list dd[data-field="' + name + '"]');
    expect(field('地址').textContent).to.equal('https://cdn.example.net/app.js');
    expect(field('域名').textContent).to.equal('cdn.example.net');
    expect(field('状态').textContent).to.contain('已完成');
    expect(field('状态码').textContent).to.equal('200');
    expect(field('类型').textContent).to.equal('script');
    expect(field('方法').textContent).to.equal('GET');
    expect(field('远端 IP').textContent).to.equal('93.184.216.34');
    expect(field('大小').textContent).to.equal('2.0 KB（2048 字节）');
    expect(field('Content-Type').textContent).to.equal('application/javascript');
    expect(field('缓存').textContent).to.equal('否');
    expect(field('情景模式').textContent).to.equal('proxy');
    expect(field('耗时').textContent).to.equal('300 ms');
    expect(field('请求 ID').textContent).to.equal('r1');
    expect(field('错误 / 拒绝原因').textContent).to.equal('—');
    expect(field('请求头').textContent).to.equal('—');
    expect(field('响应头').textContent).to.equal('—');

    // 切到失败请求：缺失字段为 —，错误原因展示已有 error。
    click(dom, row(doc, 'r2').querySelector('.host'));
    await waitFor(() => field('请求 ID').textContent === 'r2', '详情未切到 r2');
    expect(field('状态码').textContent).to.equal('—');
    expect(field('远端 IP').textContent).to.equal('—');
    expect(field('大小').textContent).to.equal('—');
    expect(field('耗时').textContent).to.equal('—');
    expect(field('错误 / 拒绝原因').textContent).to.equal('net::ERR_NAME_NOT_RESOLVED');

    // 再次点击同一行收起。
    click(dom, row(doc, 'r2').querySelector('.host'));
    await waitFor(() => panel.hidden === true, '再次点击未收起详情');

    // 点开 r3 后用关闭按钮收起。
    click(dom, row(doc, 'r3').querySelector('.host'));
    await waitFor(() => panel.hidden === false, '详情未展开 r3');
    expect(field('缓存').textContent).to.equal('是');
    click(dom, doc.getElementById('detail-close'));
    await waitFor(() => panel.hidden === true, '关闭按钮未收起详情');
    dom.window.close();
  });

  it('详情内「加为规则」：调用 getState → addCondition(HostWildcardCondition, host, 当前情景模式)；不可加时提示', async () => {
    let canAdd = true;
    const extras = {
      getState: (args) => {
        const keys = args[0] || {};
        return {
          currentProfileName: 'auto',
          currentProfileCanAddRule: canAdd
        };
      },
      addCondition: (args) => {
        extras.added.push(args.slice());
        return undefined;
      }
    };
    extras.added = [];
    const { dom, doc, state } = await mountNetwork(undefined, extras);
    click(dom, row(doc, 'r1').querySelector('.host'));
    await waitFor(() => doc.getElementById('request-detail').hidden === false, '详情未展开');
    click(dom, doc.getElementById('detail-add-rule'));
    await waitFor(() => extras.added.length === 1, '未调用 addCondition');
    expect(extras.added[0]).to.deep.equal([
      { conditionType: 'HostWildcardCondition', pattern: 'cdn.example.net' },
      'auto'
    ]);
    await waitFor(() => doc.getElementById('detail-add-rule-status').textContent.includes('已加入自动切换'), '成功状态未显示');
    expect(doc.getElementById('detail-add-rule-status').textContent).to.contain('cdn.example.net');
    expect(doc.getElementById('detail-add-rule-status').textContent).to.contain('auto');
    expect(doc.getElementById('detail-add-rule').disabled).to.equal(false);

    // 当前情景模式不支持加规则 → 不调用 addCondition，给出提示。
    canAdd = false;
    click(dom, row(doc, 'r3').querySelector('.host'));
    await waitFor(() => doc.getElementById('detail-title').textContent.includes('style.css'), '详情未切到 r3');
    expect(doc.getElementById('detail-add-rule-status').textContent).to.equal('');
    click(dom, doc.getElementById('detail-add-rule'));
    await waitFor(() => doc.getElementById('detail-add-rule-status').textContent.includes('不支持'), '不可加提示未显示');
    expect(extras.added.length).to.equal(1);
    expect(doc.getElementById('detail-add-rule').disabled).to.equal(false);
    expect(state.calls.filter((c) => c.method === 'getState').length).to.equal(2);
    dom.window.close();
  });

  it('#tab-selector 列出观察到的标签页并切换：发送 init(tabId)，忽略其它 tab 的 update', async () => {
    const otherInfo = {
      requests: {
        x1: { requestId: 'x1', url: 'https://other.test/a', type: 'document', method: 'GET', statusInfo: { start: 5000 } }
      },
      requestCount: 1,
      requestStatus: { x1: 'done' },
      ongoingCount: 0, errorCount: 0, doneCount: 1, summary: {}
    };
    const pair = makeNetworkChrome();
    const dom = await mountHtml('ui/network.html', 'ui/network.js', 'https://example.com/', pair.chrome);
    const doc = dom.window.document;
    await waitFor(() => pair.state.ports.length > 0, '端口未创建');
    const port = pair.state.ports[0];
    port.emit({ type: 'connected' });
    port.emit({ type: 'init', data: { 42: baseInfo, 43: otherInfo } });
    await waitFor(() => doc.querySelectorAll('#requests-body tr.request-row').length === 3, '请求行未渲染');
    const wrap = doc.getElementById('tab-selector-wrap');
    const select = doc.getElementById('tab-selector');
    expect(wrap.hidden).to.equal(false);
    expect(Array.from(select.options).map((o) => o.value)).to.deep.equal(['42', '43']);
    expect(select.value).to.equal('42');
    expect(select.disabled).to.equal(false);

    select.value = '43';
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await waitFor(() => port.sent.some((m) => m.type === 'init' && m.tabId === 43), '切换后未请求 43 的初始快照');
    expect(doc.getElementById('tab-label').textContent).to.contain('#43');
    port.emit({ type: 'init', data: { 43: otherInfo } });
    await waitFor(() => rowIds(doc).join(',') === 'x1', '切换标签页后未渲染新标签页请求');
    expect(doc.getElementById('stat-total').textContent).to.equal('1');

    // 当前 tab 43，tab 42 的 update 应被忽略但会进入选择器。
    port.emit({ type: 'update', data: { tabId: 42, info: baseInfo } });
    await tick();
    expect(rowIds(doc)).to.deep.equal(['x1']);
    // 当前 tab 43 的 update 生效。
    const updatedOther = Object.assign({}, otherInfo, {
      requestCount: 2,
      requests: Object.assign({}, otherInfo.requests, {
        x2: { requestId: 'x2', url: 'https://other.test/b.js', type: 'script', method: 'GET', statusInfo: { start: 5100 } }
      })
    });
    port.emit({ type: 'update', data: { tabId: 43, info: updatedOther } });
    await waitFor(() => rowIds(doc).length === 2, '当前 tab 的 update 未刷新');
    expect(rowIds(doc)).to.deep.equal(['x2', 'x1']);

    // 新观察到 tab 44 → 选择器增加选项，但不切换当前视图。
    port.emit({ type: 'update', data: { tabId: 44, info: { requestCount: 0, requests: {}, requestStatus: {}, summary: {} } } });
    await waitFor(() => Array.from(select.options).map((o) => o.value).join(',') === '42,43,44', '新 tab 未进入选择器');
    expect(rowIds(doc)).to.deep.equal(['x2', 'x1']);
    dom.window.close();
  });
});

// ── C3 临时规则页 ───────────────────────────────────────────────────────────

describe('t15 C3 临时规则页 Pattern + 清空全部（jsdom）', function () {
  this.timeout(10000);

  function makeTempChrome(backend) {
    return {
      runtime: {
        lastError: undefined,
        sendMessage(request, respond) {
          Promise.resolve().then(() => backend.handle(request.method, request.args || [], respond))
            .then((result) => respond({ result }))
            .catch((error) => respond({ error: { message: error.message, reason: error.reason, name: error.name } }));
        }
      }
    };
  }

  function makeTempBackend(rules, opts) {
    const options = opts || {};
    return {
      rules,
      calls: [],
      clearCalls: 0,
      handle(method, args) {
        if (method === 'getTempRules') return this.rules;
        if (method === 'addTempRule') {
          this.calls.push(args.slice());
          const domain = args[0];
          if (options.failDomains && options.failDomains.indexOf(domain) >= 0) throw new Error('profile not found');
          delete this.rules[domain];
          return undefined;
        }
        if (method === 'clearTempRules') {
          this.clearCalls += 1;
          if (options.noClearTempRules) {
            const error = new Error('noSuchMethod');
            error.reason = 'noSuchMethod';
            throw error;
          }
          const removed = Object.keys(this.rules);
          this.rules = {};
          return { removed };
        }
        throw new Error('unexpected method: ' + method);
      }
    };
  }

  async function mountTemp(backend, confirmResult) {
    const dom = await mountHtml('ui/temp_rules.html', 'ui/temp_rules.js', 'https://example.com/', makeTempChrome(backend));
    const confirmCalls = [];
    dom.window.confirm = (message) => {
      confirmCalls.push(message);
      return confirmResult !== false;
    };
    return { dom, doc: dom.window.document, confirmCalls };
  }

  it('渲染 Pattern 列：conditionType · pattern、纯 pattern，缺失时为 —；原有代理与删除保持', async () => {
    const backend = makeTempBackend({
      'b.example.com': { profileName: 'direct' },
      'a.example.com': {
        profileName: 'proxy',
        condition: { conditionType: 'HostWildcardCondition', pattern: '*.a.example.com' },
        isTempRule: true
      }
    });
    const { dom, doc } = await mountTemp(backend, true);
    await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 2, '规则列表未渲染');
    const items = doc.querySelectorAll('#rules li.rule');
    expect(items[0].getAttribute('data-domain')).to.equal('a.example.com');
    expect(items[0].querySelector('.rule-pattern').textContent).to.equal('HostWildcardCondition · *.a.example.com');
    expect(items[0].querySelector('.rule-profile').textContent).to.equal('proxy');
    expect(items[0].querySelector('.rule-pattern-row').textContent).to.contain('Pattern：');
    expect(items[1].querySelector('.rule-pattern').textContent).to.equal('—');
    expect(items[1].querySelector('.rule-profile').textContent).to.equal('direct');

    // 数组形式：pattern 字符串 / condition.pattern 均可。
    dom.window.close();
    const backend2 = makeTempBackend([
      { domain: 'p.example', profileName: 'proxy', condition: { conditionType: 'HostRegexCondition', pattern: '^p\\.example$' } },
      { domain: 'q.example', profileName: 'direct', pattern: '*.q.example' }
    ]);
    const second = await mountTemp(backend2, true);
    await waitFor(() => second.doc.querySelectorAll('#rules li.rule').length === 2, '数组规则未渲染');
    const list = second.doc.querySelectorAll('#rules li.rule');
    expect(list[0].querySelector('.rule-pattern').textContent).to.equal('HostRegexCondition · ^p\\.example$');
    expect(list[1].querySelector('.rule-pattern').textContent).to.equal('*.q.example');
    second.dom.window.close();
  });

  it('清空全部：二次确认后调用 clearTempRules，列表清空、状态/计数/空态/按钮更新', async () => {
    const backend = makeTempBackend({
      'a.example.com': { profileName: 'proxy', condition: { pattern: '*.a.example.com' } },
      'b.example.com': { profileName: 'direct' }
    });
    const { dom, doc, confirmCalls } = await mountTemp(backend, true);
    await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 2, '规则列表未渲染');
    const clear = doc.getElementById('clear-all-temp');
    expect(clear.disabled).to.equal(false);
    click(dom, clear);
    await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 0, '清空后列表未更新');
    expect(confirmCalls.length).to.equal(1);
    expect(confirmCalls[0]).to.contain('2');
    expect(backend.clearCalls).to.equal(1);
    expect(backend.calls.length).to.equal(0, '批量清空不应逐条调用 addTempRule');
    expect(doc.getElementById('status').textContent).to.contain('已清空全部临时规则（2 条）');
    expect(doc.getElementById('count').textContent).to.equal('');
    expect(doc.getElementById('empty').hidden).to.equal(false);
    await waitFor(() => doc.getElementById('clear-all-temp').disabled === true, '清空后按钮未禁用');
    dom.window.close();
  });

  it('取消确认（confirm=false）不调用后台，规则保持', async () => {
    const backend = makeTempBackend({
      'a.example.com': { profileName: 'proxy', condition: { pattern: '*.a.example.com' } }
    });
    const { dom, doc, confirmCalls } = await mountTemp(backend, false);
    await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 1, '规则列表未渲染');
    click(dom, doc.getElementById('clear-all-temp'));
    await waitFor(() => doc.getElementById('status').textContent.includes('已取消清空临时规则'), '取消状态未显示');
    expect(confirmCalls.length).to.equal(1);
    expect(backend.clearCalls).to.equal(0);
    expect(backend.calls.length).to.equal(0);
    expect(doc.querySelectorAll('#rules li.rule').length).to.equal(1);
    dom.window.close();
  });

  it('后台无 clearTempRules（noSuchMethod）时回退逐条 addTempRule(domain, profileName, -1) 删除', async () => {
    const backend = makeTempBackend({
      'a.example.com': { profileName: 'proxy', condition: { pattern: '*.a.example.com' } },
      'b.example.com': { profileName: 'direct' }
    }, { noClearTempRules: true });
    const { dom, doc } = await mountTemp(backend, true);
    await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 2, '规则列表未渲染');
    click(dom, doc.getElementById('clear-all-temp'));
    await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 0, '回退删除后列表未清空');
    expect(backend.clearCalls).to.equal(1);
    expect(backend.calls).to.deep.equal([
      ['a.example.com', 'proxy', -1],
      ['b.example.com', 'direct', -1]
    ]);
    expect(doc.getElementById('status').textContent).to.contain('已清空全部临时规则（2 条）');
    dom.window.close();
  });

  it('回退逐条删除部分失败：失败行保留、成功行移除，并汇总失败原因', async () => {
    const backend = makeTempBackend({
      'a.example.com': { profileName: 'proxy', condition: { pattern: '*.a.example.com' } },
      'b.example.com': { profileName: 'direct' }
    }, { noClearTempRules: true, failDomains: ['b.example.com'] });
    const { dom, doc } = await mountTemp(backend, true);
    await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 2, '规则列表未渲染');
    click(dom, doc.getElementById('clear-all-temp'));
    await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 1, '部分失败后列表未更新');
    expect(backend.calls.length).to.equal(2);
    expect(doc.querySelector('#rules li.rule').getAttribute('data-domain')).to.equal('b.example.com');
    const status = doc.getElementById('status');
    expect(status.textContent).to.contain('已清空 1 条临时规则');
    expect(status.textContent).to.contain('1 条删除失败');
    expect(status.textContent).to.contain('b.example.com');
    expect(status.textContent).to.contain('profile not found');
    expect(status.className).to.contain('err');
    await waitFor(() => doc.getElementById('clear-all-temp').disabled === false, '部分失败后按钮应可再次点击');
    dom.window.close();
  });
});
