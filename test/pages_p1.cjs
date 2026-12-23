'use strict';

// P1-ZO-10 / P1-ZO-11 jsdom 测试（新增页面与弹窗补充）：
//   P1-ZO-10 ui/network.html + ui/network.js：连接 network-inspect 端口、渲染 tabInfo（统计/请求表/失败域名），
//            -monitorWebRequests 开关（关闭/开启发送 patch delta）。
//   P1-ZO-11 ui/temp_rules.html + ui/temp_rules.js：getTempRules 渲染、删除调用 addTempRule(domain, profileName, -1)、失败回显。
//   popup：加载失败资源提示（计数/域名/加入自动切换/跳转网络监视器）、本站点临时规则（展示/设置/清除）。
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { expect } = require('chai');

const ROOT = path.join(__dirname, '..');
const readFile = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');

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

describe('P1 新增页面与弹窗补充（jsdom）', function () {
  this.timeout(10000);

  describe('P1-ZO-10 网络监视器页面', () => {
    function makeNetworkChrome(options, initial) {
      const opts = options || {};
      const state = {
        options: Object.assign({ '-monitorWebRequests': true }, opts.initialOptions || {}),
        patchLog: [],
        ports: [],
        createdTabs: []
      };
      const chrome = {
        runtime: {
          lastError: undefined,
          sendMessage(request, respond) {
            const args = request.args || [];
            Promise.resolve().then(() => {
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
          query(query, respond) { respond([{ id: 42, url: 'https://example.com/' }]); },
          create(createProperties) { state.createdTabs.push(createProperties); }
        }
      };
      return { chrome, state };
    }

    const tabInfo = {
      requests: {
        r1: {
          requestId: 'r1', url: 'https://cdn.example.net/app.js', type: 'script',
          statusInfo: { start: 1000 }, actionProfile: { profile: { name: 'proxy' } }
        },
        r2: {
          requestId: 'r2', url: 'https://broken.example.org/x.png', type: 'image',
          statusInfo: { start: 2000 }
        }
      },
      requestCount: 2,
      requestStatus: { r1: 'done', r2: 'error' },
      ongoingCount: 0,
      errorCount: 1,
      doneCount: 1,
      summary: {
        'example.net': { baseDomain: 'example.net', errorCount: 2 },
        'example.org': { baseDomain: 'example.org', errorCount: 1 }
      }
    };

    it('连接 network-inspect 端口，按 tabInfo 渲染统计、请求表与失败域名', async () => {
      const { chrome, state } = makeNetworkChrome();
      const dom = await mountHtml('ui/network.html', 'ui/network.js', 'https://example.com/', chrome);
      const doc = dom.window.document;
      const port = await waitForPort(() => state.ports[0]);
      expect(port.name).to.equal('network-inspect');
      port.emit({ type: 'connected' });
      expect(port.sent).to.deep.include({ type: 'init', tabId: 42 });
      expect(doc.getElementById('conn-status').textContent).to.contain('实时监视中');
      expect(doc.getElementById('tab-label').textContent).to.contain('#42');

      port.emit({ type: 'init', data: { 42: tabInfo } });
      await waitFor(() => doc.querySelectorAll('#requests-body tr.request-row').length === 2,
        '请求表未渲染');
      expect(doc.getElementById('stat-total').textContent).to.equal('2');
      expect(doc.getElementById('stat-done').textContent).to.equal('1');
      expect(doc.getElementById('stat-error').textContent).to.equal('1');
      expect(doc.getElementById('requests-empty').hidden).to.equal(true);

      const rows = doc.querySelectorAll('#requests-body tr.request-row');
      expect(rows[0].getAttribute('data-request-id')).to.equal('r2');
      expect(rows[0].getAttribute('data-status')).to.equal('error');
      expect(rows[0].querySelector('.status').textContent).to.equal('失败');
      expect(rows[0].querySelector('.host').textContent).to.equal('broken.example.org');
      expect(rows[1].getAttribute('data-request-id')).to.equal('r1');
      expect(rows[1].querySelector('.status').textContent).to.equal('已完成');
      expect(rows[1].querySelector('.profile').textContent).to.equal('proxy');
      expect(rows[1].querySelector('.url').textContent).to.equal('https://cdn.example.net/app.js');

      const panel = doc.getElementById('error-panel');
      expect(panel.hidden).to.equal(false);
      expect(doc.getElementById('error-summary').textContent).to.contain('有 2 个域名加载失败，共失败 3 次。');
      const items = doc.querySelectorAll('#error-list li.error-item');
      expect(items.length).to.equal(2);
      expect(items[0].getAttribute('data-domain')).to.equal('example.net');
      expect(items[0].textContent).to.contain('失败 2 次');

      // update 推送刷新同一标签页的数据；其它 tabId 的更新被忽略。
      port.emit({
        type: 'update',
        data: {
          tabId: 42,
          info: Object.assign({}, tabInfo, {
            requestCount: 3,
            doneCount: 2,
            errorCount: 0,
            summary: {}
          })
        }
      });
      await waitFor(() => doc.getElementById('stat-total').textContent === '3', 'update 未刷新');
      expect(doc.getElementById('stat-done').textContent).to.equal('2');
      expect(panel.hidden).to.equal(true);
      port.emit({ type: 'update', data: { tabId: 99, info: { requestCount: 99 } } });
      await tick();
      expect(doc.getElementById('stat-total').textContent).to.equal('3');
      dom.window.close();
    });

    it('关闭/开启 -monitorWebRequests 开关发送正确的 patch delta', async () => {
      const { chrome, state } = makeNetworkChrome();
      const dom = await mountHtml('ui/network.html', 'ui/network.js', 'https://example.com/', chrome);
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('conn-status').textContent.includes('正在连接'), '初始化未完成');
      const port = await waitForPort(() => state.ports[0]);
      port.emit({ type: 'connected' });
      port.emit({ type: 'init', data: { 42: tabInfo } });
      await waitFor(() => doc.getElementById('stat-total').textContent === '2', '快照未渲染');

      const toggle = doc.getElementById('monitor-toggle');
      expect(toggle.checked).to.equal(true);
      toggle.checked = false;
      toggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await waitFor(() => state.patchLog.length === 1, '关闭开关未发送 patch');
      expect(state.patchLog[0]).to.deep.equal({ '-monitorWebRequests': [true, false] });
      expect(state.options['-monitorWebRequests']).to.equal(false);
      await waitFor(() => doc.getElementById('conn-status').textContent.includes('网络检测已关闭'), '关闭状态未显示');
      expect(doc.getElementById('conn-status').className).to.contain('off');
      // 保留最后一次快照供查看。
      expect(doc.getElementById('stat-total').textContent).to.equal('2');

      toggle.checked = true;
      toggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await waitFor(() => state.patchLog.length === 2, '开启开关未发送 patch');
      expect(state.patchLog[1]).to.deep.equal({ '-monitorWebRequests': [false, true] });
      expect(state.options['-monitorWebRequests']).to.equal(true);
      await waitFor(() => port.sent.filter((m) => m.type === 'init').length === 2, '重新开启后未重新拉取快照');
      expect(doc.getElementById('conn-status').textContent).to.contain('实时监视中');
      dom.window.close();
    });

    it('选项缺省时 patch 写入布尔值而非数组', async () => {
      const { chrome, state } = makeNetworkChrome();
      state.options = {};
      chrome.runtime.sendMessage = ((original) => (request, respond) => {
        if (request.method === 'getAll') return respond({ result: {} });
        return original(request, respond);
      })(chrome.runtime.sendMessage);
      const dom = await mountHtml('ui/network.html', 'ui/network.js', 'https://example.com/', chrome);
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('monitor-toggle').checked === true, '开关未初始化');
      const toggle = doc.getElementById('monitor-toggle');
      toggle.checked = false;
      toggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await waitFor(() => state.patchLog.length === 1, '未发送 patch');
      expect(state.patchLog[0]).to.deep.equal({ '-monitorWebRequests': false });
      dom.window.close();
    });

    it('URL 带 ?tabId= 时直接使用该标签页', async () => {
      const { chrome, state } = makeNetworkChrome();
      let queried = 0;
      chrome.tabs.query = () => { queried += 1; };
      const dom = await mountHtml('ui/network.html', 'ui/network.js', 'https://example.com/?tabId=77', chrome);
      const doc = dom.window.document;
      const port = await waitForPort(() => state.ports[0]);
      expect(queried).to.equal(0);
      port.emit({ type: 'connected' });
      expect(port.sent).to.deep.include({ type: 'init', tabId: 77 });
      expect(doc.getElementById('tab-label').textContent).to.contain('#77');
      dom.window.close();
    });
  });

  describe('P1-ZO-11 临时规则页面', () => {
    function makeTempChrome(backend) {
      return {
        runtime: {
          lastError: undefined,
          sendMessage(request, respond) {
            Promise.resolve().then(() => backend.handle(request.method, request.args || []))
              .then((result) => respond({ result }))
              .catch((error) => respond({ error: { message: error.message, name: error.name } }));
          }
        }
      };
    }

    function makeTempBackend(rules, opts) {
      return {
        rules,
        calls: [],
        handle(method, args) {
          if (method === 'getTempRules') return this.rules;
          if (method === 'addTempRule') {
            this.calls.push(args.slice());
            if (opts && opts.failDelete) throw new Error('profile not found');
            return undefined;
          }
          throw new Error('unexpected method: ' + method);
        }
      };
    }

    it('getTempRules 返回的对象映射渲染为规则列表，删除调用 addTempRule(domain, profileName, -1)', async () => {
      const backend = makeTempBackend({
        'b.example.com': { profileName: 'direct' },
        'a.example.com': { profileName: 'proxy', condition: { pattern: '*.a.example.com' } }
      });
      const dom = await mountHtml('ui/temp_rules.html', 'ui/temp_rules.js', 'https://example.com/', makeTempChrome(backend));
      const doc = dom.window.document;
      await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 2, '规则列表未渲染');
      const items = doc.querySelectorAll('#rules li.rule');
      expect(items[0].getAttribute('data-domain')).to.equal('a.example.com');
      expect(items[0].querySelector('.rule-profile').textContent).to.equal('proxy');
      expect(items[1].getAttribute('data-domain')).to.equal('b.example.com');
      expect(items[1].querySelector('.rule-profile').textContent).to.equal('direct');
      expect(doc.getElementById('count').textContent).to.equal('2 条');
      expect(doc.getElementById('empty').hidden).to.equal(true);

      click(dom, items[0].querySelector('button[data-action="delete-temp-rule"]'));
      await waitFor(() => backend.calls.length === 1, '未调用 addTempRule');
      expect(backend.calls[0]).to.deep.equal(['a.example.com', 'proxy', -1]);
      await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 1, '删除后行未移除');
      expect(doc.querySelector('#rules li.rule').getAttribute('data-domain')).to.equal('b.example.com');
      expect(doc.getElementById('count').textContent).to.equal('1 条');
      expect(doc.getElementById('status').textContent).to.contain('已删除临时规则：a.example.com');
      dom.window.close();
    });

    it('数组形式同样可渲染；删除失败时保留该行并提示错误', async () => {
      const backend = makeTempBackend([
        { domain: 'one.example', profileName: 'proxy' },
        { host: 'two.example', profileName: '' }
      ], { failDelete: true });
      const dom = await mountHtml('ui/temp_rules.html', 'ui/temp_rules.js', 'https://example.com/', makeTempChrome(backend));
      const doc = dom.window.document;
      await waitFor(() => doc.querySelectorAll('#rules li.rule').length === 2, '规则列表未渲染');
      const items = doc.querySelectorAll('#rules li.rule');
      expect(items[0].querySelector('.rule-domain').textContent).to.equal('one.example');
      expect(items[1].querySelector('.rule-profile').textContent).to.equal('未指定');

      click(dom, items[1].querySelector('button[data-action="delete-temp-rule"]'));
      await waitFor(() => backend.calls.length === 1, '未调用 addTempRule');
      expect(backend.calls[0]).to.deep.equal(['two.example', null, -1]);
      await waitFor(() => doc.getElementById('status').textContent.includes('删除临时规则失败'), '失败未回显');
      expect(doc.getElementById('status').textContent).to.contain('profile not found');
      expect(doc.querySelectorAll('#rules li.rule').length).to.equal(2);
      dom.window.close();
    });
  });

  describe('popup P1-ZO-10/11 补充', () => {
    function makePopupBackend(opts) {
      const options = opts || {};
      return {
        addConditionArgs: [],
        addTempRuleCalls: [],
        createdTabs: [],
        state: Object.assign({
          currentProfileCanAddRule: true,
          currentProfileName: 'auto',
          validResultProfiles: ['auto']
        }, options.state || {}),
        handle(method, args) {
          switch (method) {
            case 'getState': {
              const keys = args[0] || {};
              const out = {};
              Object.keys(keys).forEach((key) => {
                out[key] = Object.prototype.hasOwnProperty.call(this.state, key) ? this.state[key] : keys[key];
              });
              return out;
            }
            case 'getSiteProxyRules':
              return [];
            case 'getSiteProxyProfiles':
              return [
                { name: 'proxy', profileType: 'FixedProfile' },
                { name: 'direct', profileType: 'DirectProfile' }
              ];
            case 'getPageInfo':
              return options.pageInfo === undefined ? {
                url: 'https://example.com/a',
                domain: 'example.com',
                subdomain: 'example.com',
                tempRuleProfileName: 'proxy',
                errorCount: 2
              } : options.pageInfo;
            case 'addCondition':
              this.addConditionArgs.push(args.slice());
              return undefined;
            case 'addTempRule':
              this.addTempRuleCalls.push(args.slice());
              if (options.failTempRule) throw new Error('temp rule failure');
              return undefined;
            default:
              throw new Error('unexpected method: ' + method);
          }
        }
      };
    }

    function makePopupChrome(backend) {
      const state = { ports: [], createdTabs: [] };
      const chrome = {
        runtime: {
          lastError: undefined,
          getURL: (p) => 'chrome-extension://test/' + p,
          getManifest: () => ({ version: '3.5.3' }),
          openOptionsPage: () => {},
          sendMessage(request, respond) {
            const args = request.args || [];
            Promise.resolve()
              .then(() => backend.handle(request.method, args))
              .then((result) => respond({ result }))
              .catch((error) => respond({ error: { message: error.message, name: error.name } }));
          },
          connect(info) {
            const port = makePort(info.name);
            state.ports.push(port);
            return port;
          }
        },
        tabs: {
          query(query, respond) { respond([{ id: 7, url: 'https://example.com/a' }]); },
          create(createProperties) { state.createdTabs.push(createProperties); }
        }
      };
      return { chrome, state };
    }

    async function mountPopup(backend, chromePair) {
      const dom = await mountHtml('ui/popup.html', 'ui/popup.js', 'https://example.com/a', chromePair.chrome);
      dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
      return dom;
    }

    it('展示加载失败资源并通过 tabRequestInfo 推送更新；可把失败域名加入自动切换', async () => {
      const backend = makePopupBackend();
      const chromePair = makePopupChrome(backend);
      const summary = {
        'cdn.example.net': { baseDomain: 'cdn.example.net', errorCount: 3 },
        'static.example.org': { baseDomain: 'static.example.org', errorCount: 1 }
      };
      backend.state.summary = summary;
      // getPageInfo 之后由 tabRequestInfo 推送带 summary 的更新。
      let pushed = false;
      const originalConnect = chromePair.chrome.runtime.connect;
      chromePair.chrome.runtime.connect = (info) => {
        const port = originalConnect(info);
        if (port.name === 'tabRequestInfo') pushed = true;
        return port;
      };
      const dom = await mountPopup(backend, chromePair);
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('site-host').textContent === 'example.com', '弹窗未完成初始化');
      await waitFor(() => doc.getElementById('request-error').hidden === false, '失败资源提示未显示');
      expect(doc.getElementById('request-error-count').textContent).to.equal('2个资源未加载');
      expect(doc.getElementById('request-error').getAttribute('data-error-count')).to.equal('2');
      expect(doc.getElementById('request-error-heading').textContent).to.equal('加载失败的资源列表');
      expect(doc.getElementById('request-error-warning').textContent).to.contain('部分资源加载失败');
      expect(doc.getElementById('request-error-help').textContent).to.contain('并非由 ZeroOmega 自身导致');
      expect(doc.getElementById('configure-monitor').textContent).to.equal('设置网络检测选项');
      expect(doc.getElementById('request-error-cannot').hidden).to.equal(true);

      expect(pushed).to.equal(true);
      const port = chromePair.state.ports.filter((p) => p.name === 'tabRequestInfo')[0];
      expect(port.sent[0]).to.deep.equal({ tabId: 7 });

      // 没有 getPageInfo.summary 时，靠端口推送填充域名列表。
      expect(doc.getElementById('request-error-domains').hidden).to.equal(true);
      port.emit({ errorCount: 4, summary });
      await waitFor(() => doc.querySelectorAll('#request-error-domains li.domain-row').length === 2,
        '失败域名列表未渲染');
      expect(doc.getElementById('request-error-count').textContent).to.equal('4个资源未加载');
      const rows = doc.querySelectorAll('#request-error-domains li.domain-row');
      expect(rows[0].getAttribute('data-domain')).to.equal('cdn.example.net');
      expect(rows[0].textContent).to.contain('失败 3 次');
      const button = rows[0].querySelector('button[data-add-domain]');
      expect(button.textContent).to.equal('加入自动切换');
      expect(button.disabled).to.equal(false);

      click(dom, button);
      await waitFor(() => backend.addConditionArgs.length === 1, '未调用 addCondition');
      expect(backend.addConditionArgs[0]).to.deep.equal([
        { conditionType: 'HostWildcardCondition', pattern: 'cdn.example.net' },
        'auto'
      ]);
      await waitFor(() => doc.getElementById('toast').textContent.includes('已加入自动切换：cdn.example.net'),
        '加入自动切换未提示');

      click(dom, doc.getElementById('configure-monitor'));
      await waitFor(() => chromePair.state.createdTabs.length === 1, '未打开网络监视器页');
      expect(chromePair.state.createdTabs[0].url)
        .to.equal('chrome-extension://test/popup/network/index.html?tabId=7');
      dom.window.close();
    });

    it('当前情景模式不能加规则时禁用按钮并提示；无失败请求时隐藏整个区块', async () => {
      const backend = makePopupBackend({
        state: { currentProfileCanAddRule: false, currentProfileName: 'fixed' },
        pageInfo: {
          url: 'https://example.com/a', domain: 'example.com', tempRuleProfileName: '',
          errorCount: 1, summary: { 'cdn.example.net': { baseDomain: 'cdn.example.net', errorCount: 1 } }
        }
      });
      const chromePair = makePopupChrome(backend);
      backend.state.summary = { 'cdn.example.net': { baseDomain: 'cdn.example.net', errorCount: 1 } };
      const dom = await mountPopup(backend, chromePair);
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('request-error').hidden === false, '失败资源提示未显示');
      const button = doc.querySelector('#request-error-domains button[data-add-domain]');
      expect(button.disabled).to.equal(true);
      const cannot = doc.getElementById('request-error-cannot');
      expect(cannot.hidden).to.equal(false);
      expect(cannot.textContent).to.equal('在使用自动切换情景时，才可以将这些资源添加为切换条件。');
      click(dom, button);
      await tick();
      expect(backend.addConditionArgs.length).to.equal(0);

      // 当前情景模式为代理模式（不能用自动切换）时，失败资源可手动选目标；temp rule 的当前值显示“未设置”。
      expect(doc.getElementById('temp-rule').hidden).to.equal(false);
      expect(doc.getElementById('temp-rule-profile').textContent).to.equal('未设置');
      expect(doc.getElementById('temp-rule-profile').className).to.contain('muted');
      dom.window.close();

      const cleanBackend = makePopupBackend({ pageInfo: { url: 'https://example.com/a', domain: 'example.com', tempRuleProfileName: '', errorCount: 0 } });
      const cleanChrome = makePopupChrome(cleanBackend);
      const cleanDom = await mountPopup(cleanBackend, cleanChrome);
      const cleanDoc = cleanDom.window.document;
      await waitFor(() => cleanDoc.getElementById('site-host').textContent === 'example.com', '弹窗未完成初始化');
      await waitFor(() => cleanChrome.state.ports.length >= 1, '未连接 tabRequestInfo');
      await tick();
      expect(cleanDoc.getElementById('request-error').hidden).to.equal(true);
      cleanDom.window.close();
    });

    it('本站点临时规则：展示当前值、设置与清除调用 addTempRule 并更新界面', async () => {
      const backend = makePopupBackend();
      const chromePair = makePopupChrome(backend);
      const dom = await mountPopup(backend, chromePair);
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('temp-rule').hidden === false, '临时规则区块未显示');
      expect(doc.getElementById('temp-rule-current-label').textContent).to.equal('当前临时规则：');
      expect(doc.getElementById('temp-rule-profile').textContent).to.equal('proxy');
      expect(doc.getElementById('temp-rule').getAttribute('data-temp-profile')).to.equal('proxy');
      const select = doc.getElementById('temp-rule-target');
      expect(select.options.length).to.equal(2);
      expect(select.value).to.equal('proxy');
      expect(doc.getElementById('temp-rule-apply').textContent).to.equal('设为临时规则');
      expect(doc.getElementById('temp-rule-clear').hidden).to.equal(false);
      expect(doc.getElementById('temp-rule-clear').textContent).to.equal('清除临时规则');

      select.value = 'direct';
      click(dom, doc.getElementById('temp-rule-apply'));
      await waitFor(() => backend.addTempRuleCalls.length === 1, '设置临时规则未调用 addTempRule');
      expect(backend.addTempRuleCalls[0]).to.deep.equal(['example.com', 'direct', 1]);
      await waitFor(() => doc.getElementById('temp-rule-profile').textContent === 'direct', '当前值未更新');
      expect(doc.getElementById('toast').textContent).to.contain('已设置临时规则：direct');

      click(dom, doc.getElementById('temp-rule-clear'));
      await waitFor(() => backend.addTempRuleCalls.length === 2, '清除临时规则未调用 addTempRule');
      expect(backend.addTempRuleCalls[1]).to.deep.equal(['example.com', 'direct', -1]);
      await waitFor(() => doc.getElementById('temp-rule-profile').textContent === '未设置', '清除后未更新');
      expect(doc.getElementById('temp-rule-clear').hidden).to.equal(true);
      expect(doc.getElementById('toast').textContent).to.contain('已清除临时规则');
      dom.window.close();
    });

    it('设置临时规则失败时回显错误且不改变当前值', async () => {
      const backend = makePopupBackend({ failTempRule: true });
      const chromePair = makePopupChrome(backend);
      const dom = await mountPopup(backend, chromePair);
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('temp-rule').hidden === false, '临时规则区块未显示');
      const select = doc.getElementById('temp-rule-target');
      select.value = 'direct';
      click(dom, doc.getElementById('temp-rule-apply'));
      await waitFor(() => doc.getElementById('toast').textContent.includes('temp rule failure'), '失败未回显');
      expect(doc.getElementById('temp-rule-profile').textContent).to.equal('proxy');
      dom.window.close();
    });
  });
});

function waitForPort(getter, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tickPort = () => {
      const value = getter();
      if (value) return resolve(value);
      if (Date.now() - started > timeout) return reject(new Error('port not connected (timeout)'));
      setTimeout(tickPort, 10);
    };
    tickPort();
  });
}