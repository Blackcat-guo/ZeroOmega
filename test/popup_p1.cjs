'use strict';

// 弹窗 P1-ZO-08 / P1-ZO-09 jsdom 测试：
//   P1-ZO-08 proxyNotControllable 提示条（app / policy / disabled / upgrade / unknown + 详情 + 管理扩展）
//   P1-ZO-09 加入自动切换（目标下拉 + addCondition 载荷）、外部配置区块、导出日志、反馈问题、重启插件、
//            currentProfileCanAddRule=false 时禁用并提示
// 与 test/ui_pages.coffee 的 popup 基线用例互补（那里覆盖站点规则增删），这里只追加新断言。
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

// 模拟后台：getState 按 BrowserStorage.get 的语义回填默认值，其余方法记录调用。
function makeBackend(options) {
  const opts = options || {};
  return {
    state: opts.state || {},
    rules: opts.rules || [],
    profiles: opts.profiles || [
      { name: 'proxy', profileType: 'FixedProfile' },
      { name: 'direct', profileType: 'DirectProfile' }
    ],
    addConditionArgs: null,
    reloadCount: 0,
    createdTabs: [],
    handle(method, args) {
      switch (method) {
        case 'getState': {
          const keys = args[0] || {};
          const out = {};
          Object.keys(keys).forEach((key) => {
            out[key] = Object.prototype.hasOwnProperty.call(this.state, key)
              ? this.state[key] : keys[key];
          });
          return out;
        }
        case 'getSiteProxyRules':
          return this.rules.slice();
        case 'getSiteProxyProfiles':
          return this.profiles.slice();
        case 'addCondition':
          this.addConditionArgs = args.slice();
          return undefined;
        case 'addSiteProxyRule':
          this.rules.push(Object.assign({ id: 'rule-' + this.rules.length }, args[0]));
          return undefined;
        case 'removeSiteProxyRule':
          this.rules = [];
          return undefined;
        default:
          throw new Error('unexpected method: ' + method);
      }
    }
  };
}

function makeChrome(backend, tabUrl) {
  return {
    runtime: {
      lastError: undefined,
      getManifest: () => ({ version: '3.5.3' }),
      openOptionsPage: () => {},
      reload: () => { backend.reloadCount += 1; },
      sendMessage: (request, respond) => {
        const args = request.args || [];
        Promise.resolve()
          .then(() => backend.handle(request.method, args))
          .then((result) => respond({ result }))
          .catch((error) => respond({ error: { message: error.message, name: error.name } }));
      }
    },
    tabs: {
      query: (query, respond) => respond([{ url: tabUrl }]),
      create: (createProperties) => { backend.createdTabs.push(createProperties); }
    }
  };
}

async function mount(backend, tabUrl) {
  const dom = new JSDOM(readFile('ui/popup.html'), {
    url: 'https://example.com/news/1',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  dom.window.chrome = makeChrome(backend, tabUrl);
  dom.window.confirm = () => true;
  // 等 jsdom 自身的 DOMContentLoaded 先触发，再安装脚本并手动派发一次，
  // 这样监听器只绑定一次（与真实 Chrome 的弹窗加载一致）。
  if (dom.window.document.readyState !== 'complete') {
    await new Promise((resolve) => {
      dom.window.document.addEventListener('DOMContentLoaded', resolve, { once: true });
    });
  }
  dom.window.eval(readFile('ui/popup.js'));
  dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
  return dom;
}

function click(dom, element) {
  element.dispatchEvent(new dom.window.Event('click', { bubbles: true, cancelable: true }));
}

function ready(dom) {
  const doc = dom.window.document;
  return waitFor(() => doc.getElementById('site-host').textContent === 'example.com',
    '弹窗未完成初始化');
}

describe('弹窗 P1-ZO-08/09（jsdom）', function () {
  this.timeout(10000);

  describe('P1-ZO-08 proxyNotControllable 提示条', () => {
    const cases = [
      ['app', '其他应用正在控制代理设置'],
      ['policy', '代理设置被本地策略强制指定'],
      ['disabled', '在其他应用或扩展的要求下'],
      ['upgrade', '代理设置现在由新版本的 ZeroOmega 控制'],
      ['unknown', '无法设置代理设置']
    ];

    cases.forEach(([kind, text]) => {
      it('state 为 ' + kind + ' 时显示对应提示', async () => {
        const backend = makeBackend({ state: { proxyNotControllable: kind } });
        const dom = await mount(backend, 'https://example.com/a');
        const doc = dom.window.document;
        await waitFor(() => doc.getElementById('not-controllable').hidden === false,
          '提示条未显示');
        const banner = doc.getElementById('not-controllable');
        expect(banner.getAttribute('data-kind')).to.equal(kind);
        expect(doc.getElementById('not-controllable-text').textContent).to.contain(text);
        expect(doc.querySelector('#not-controllable details')).to.not.equal(null);
        dom.window.close();
      });
    });

    it('upgrade 额外显示升级详情', async () => {
      const backend = makeBackend({ state: { proxyNotControllable: 'upgrade' } });
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('not-controllable').hidden === false,
        '提示条未显示');
      const upgrade = doc.getElementById('not-controllable-upgrade');
      expect(upgrade.hidden).to.equal(false);
      expect(upgrade.textContent).to.contain('不能共存');
      expect(doc.getElementById('not-controllable-detail').textContent).to.contain('无法使用ZeroOmega切换代理');
      dom.window.close();
    });

    it('未知 reason 归一到 unknown 文案', async () => {
      const backend = makeBackend({ state: { proxyNotControllable: 'something-else' } });
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('not-controllable').hidden === false,
        '提示条未显示');
      expect(doc.getElementById('not-controllable').getAttribute('data-kind')).to.equal('unknown');
      expect(doc.getElementById('not-controllable-text').textContent).to.contain('无法设置代理设置');
      dom.window.close();
    });

    it('未设置 proxyNotControllable 时不显示提示条', async () => {
      const backend = makeBackend({});
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await ready(dom);
      expect(doc.getElementById('not-controllable').hidden).to.equal(true);
      dom.window.close();
    });

    it('点击「管理扩展」打开 chrome://extensions/', async () => {
      const backend = makeBackend({ state: { proxyNotControllable: 'policy' } });
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('not-controllable').hidden === false,
        '提示条未显示');
      click(dom, doc.getElementById('manage-extensions'));
      await waitFor(() => backend.createdTabs.length === 1, '未打开扩展管理页');
      expect(backend.createdTabs[0].url).to.equal('chrome://extensions/');
      dom.window.close();
    });
  });

  describe('P1-ZO-09 加入自动切换', () => {
    it('currentProfileCanAddRule=false 时禁用按钮并提示', async () => {
      const backend = makeBackend({
        state: { currentProfileCanAddRule: false, validResultProfiles: ['proxy', 'direct'] }
      });
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('auto-switch').hidden === false,
        '加入自动切换区块未显示');
      expect(doc.getElementById('add-condition').disabled).to.equal(true);
      const hint = doc.getElementById('add-condition-hint');
      expect(hint.hidden).to.equal(false);
      expect(hint.textContent).to.contain('在使用自动切换情景时');
      dom.window.close();
    });

    it('点击后调用 addCondition，载荷为 HostWildcardCondition + 目标情景模式', async () => {
      const backend = makeBackend({
        state: { currentProfileCanAddRule: true, validResultProfiles: ['proxy', 'direct'] }
      });
      const dom = await mount(backend, 'https://Example.com/news/42');
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('auto-switch').hidden === false,
        '加入自动切换区块未显示');
      const select = doc.getElementById('add-condition-target');
      await waitFor(() => select.options.length === 2, '目标下拉未填充');
      expect(doc.getElementById('condition-pattern').textContent).to.equal('*.example.com');
      expect(doc.getElementById('add-condition').disabled).to.equal(false);
      select.value = 'proxy';
      click(dom, doc.getElementById('add-condition'));
      await waitFor(() => backend.addConditionArgs !== null, '未调用 addCondition');
      expect(backend.addConditionArgs).to.deep.equal([
        { conditionType: 'HostWildcardCondition', pattern: '*.example.com' },
        'proxy'
      ]);
      await waitFor(() => doc.getElementById('toast').textContent.indexOf('已加入自动切换') === 0,
        '未提示加入成功');
      dom.window.close();
    });
  });

  describe('P1-ZO-09 外部配置区块', () => {
    it('externalProfile 存在时显示外部情景模式名称', async () => {
      const backend = makeBackend({ state: { externalProfile: { name: '公司代理' } } });
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await waitFor(() => doc.getElementById('external-profile').hidden === false,
        '外部配置区块未显示');
      expect(doc.getElementById('external-profile-label').textContent).to.equal('(外部情景模式)');
      expect(doc.getElementById('external-profile-name').textContent).to.equal('公司代理');
      dom.window.close();
    });

    it('showExternalProfile=false 时不显示外部配置区块', async () => {
      const backend = makeBackend({
        state: { externalProfile: { name: '公司代理' }, showExternalProfile: false }
      });
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await ready(dom);
      expect(doc.getElementById('external-profile').hidden).to.equal(true);
      dom.window.close();
    });
  });

  describe('P1-ZO-09 导出日志 / 反馈 / 重载', () => {
    it('导出日志优先复用 OmegaDebug.downloadLog', async () => {
      const backend = makeBackend({});
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await ready(dom);
      let called = 0;
      dom.window.OmegaDebug = { downloadLog: () => { called += 1; return Promise.resolve(); } };
      dom.window.JSZip = function () {};
      dom.window.saveAs = function () {};
      click(dom, doc.getElementById('export-log'));
      await waitFor(() => called === 1, '未调用 OmegaDebug.downloadLog');
      dom.window.close();
    });

    it('缺少 JSZip/FileSaver 时回退为纯文本日志下载', async () => {
      const backend = makeBackend({});
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await ready(dom);
      dom.window.idbKeyval = {
        createStore: () => 'log-store',
        entries: async () => [
          ['entry-1', { date: '2026-12-23T00:00:00Z', val: '第一行日志' }],
          ['lastError', '参考错误']
        ]
      };
      const downloads = [];
      dom.window.URL.createObjectURL = () => 'blob:zeroomega-log';
      dom.window.URL.revokeObjectURL = () => {};
      dom.window.HTMLAnchorElement.prototype.click = function () {
        downloads.push(this.download);
      };
      click(dom, doc.getElementById('export-log'));
      await waitFor(() => downloads.length === 1, '未触发日志下载');
      expect(downloads[0]).to.match(/^ZeroOmegaLog_.*\.txt$/);
      await waitFor(() => doc.getElementById('toast').textContent === '已导出日志',
        '未提示导出成功');
      dom.window.close();
    });

    it('反馈问题复用 OmegaDebug.reportIssue', async () => {
      const backend = makeBackend({});
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await ready(dom);
      let called = 0;
      dom.window.OmegaDebug = { reportIssue: () => { called += 1; } };
      click(dom, doc.getElementById('report-issue'));
      await waitFor(() => called === 1, '未调用 OmegaDebug.reportIssue');
      dom.window.close();
    });

    it('重启插件调用 chrome.runtime.reload', async () => {
      const backend = makeBackend({});
      const dom = await mount(backend, 'https://example.com/a');
      const doc = dom.window.document;
      await ready(dom);
      click(dom, doc.getElementById('reload-extension'));
      await waitFor(() => backend.reloadCount === 1, '未调用 chrome.runtime.reload');
      dom.window.close();
    });
  });
});
