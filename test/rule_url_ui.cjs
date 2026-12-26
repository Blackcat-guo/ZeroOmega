'use strict';
// t7 规则集 URL 导入 UI：入口、成功摘要、错误码提示、空地址拦截、替换确认、重置。
const { expect } = require('chai');
const H = require('./helpers/zo_ui_harness.cjs');

function makeOpts() {
  return H.makeOptions({
    '+direct': { name: 'direct', profileType: 'DirectProfile', builtin: true },
    '+auto switch': {
      name: 'auto switch', profileType: 'SwitchProfile', color: '#99dd99', rules: [],
      defaultProfileName: 'direct'
    }
  });
}

async function ready(dom) {
  const doc = dom.window.document;
  await H.waitFor(() => doc.getElementById('switch-profile').options.length > 0, 'switch profile select not loaded');
  await H.waitFor(() => doc.getElementById('switch-ruleset-url'), 'url input missing');
  return doc;
}

describe('t7 规则集 URL 导入 UI', function () {
  this.timeout(15000);

  it('pane-switch 有 URL 导入入口且默认代理提示来自选中的 SwitchProfile', async () => {
    const opts = makeOpts();
    const dom = H.mountOptions(opts);
    try {
      const doc = await ready(dom);
      expect(doc.getElementById('switch-ruleset-url')).to.not.equal(null);
      expect(doc.getElementById('switch-ruleset-url-import')).to.not.equal(null);
      expect(doc.getElementById('switch-ruleset-url').getAttribute('placeholder')).to.contain('jsdelivr');
      expect(doc.getElementById('switch-ruleset-url-default-profile').textContent).to.equal('direct');
      expect(doc.getElementById('switch-ruleset-url-summary').hidden).to.equal(true);
      expect(doc.getElementById('switch-ruleset-url-progress').hidden).to.equal(true);
      expect(doc.getElementById('switch-ruleset-url-import').disabled).to.equal(false);
    } finally { dom.window.close(); }
  });

  it('成功导入：调用 importRulesFromUrl(profileName,url,{mode,defaultTarget})，渲染摘要/格式/计数', async () => {
    const opts = makeOpts();
    const calls = [];
    opts.importRulesFromUrl = async function (profileName, url, payload) {
      calls.push({ profileName, url, payload });
      return {
        added: 3, duplicates: 1, skipped: 2, total: 6, parsed: 4, unexpressible: 2,
        sourceFormat: 'gfwlist', decoded: true, format: 'auto', redirects: 0, url,
        errors: [{ line: 14, reason: 'invalid_condition', code: 'RULE_INVALID_LINE', message: 'bad rule' }]
      };
    };
    const dom = H.mountOptions(opts);
    try {
      const doc = await ready(dom);
      doc.getElementById('switch-ruleset-url').value = 'https://fastly.jsdelivr.net/gh/gfwlist/gfwlist/gfwlist.txt';
      H.click(dom, doc.getElementById('switch-ruleset-url-import'));
      await H.waitFor(() => calls.length === 1, 'importRulesFromUrl not called');
      await H.waitFor(() => doc.getElementById('switch-ruleset-url-summary').hidden === false, 'summary not shown');
      expect(calls[0].profileName).to.equal('auto switch');
      expect(calls[0].url).to.equal('https://fastly.jsdelivr.net/gh/gfwlist/gfwlist/gfwlist.txt');
      expect(calls[0].payload.mode).to.equal('merge');
      expect(calls[0].payload.defaultTarget).to.equal('direct');
      expect(calls[0].payload.strict).to.equal(undefined);
      expect(doc.getElementById('switch-ruleset-url-format').textContent).to.contain('GFWList');
      expect(doc.getElementById('switch-ruleset-url-total').textContent).to.equal('6');
      expect(doc.getElementById('switch-ruleset-url-added').textContent).to.equal('3');
      expect(doc.getElementById('switch-ruleset-url-duplicates').textContent).to.equal('1');
      expect(doc.getElementById('switch-ruleset-url-skipped').textContent).to.equal('2');
      expect(doc.getElementById('switch-ruleset-url-errors').hidden).to.equal(false);
      const li = doc.querySelector('#switch-ruleset-url-errors li');
      expect(li.getAttribute('data-line')).to.equal('14');
      expect(li.getAttribute('data-reason')).to.equal('invalid_condition');
      expect(doc.getElementById('switch-ruleset-url-msg').textContent).to.contain('已从地址导入');
      expect(doc.getElementById('switch-ruleset-url-progress').hidden).to.equal(true);
    } finally { dom.window.close(); }
  });

  it('空地址被拦下：不发消息，显示提示并标 EMPTY_URL', async () => {
    const opts = makeOpts();
    let called = 0;
    opts.importRulesFromUrl = async function () { called++; return {}; };
    const dom = H.mountOptions(opts);
    try {
      const doc = await ready(dom);
      doc.getElementById('switch-ruleset-url').value = '   ';
      H.click(dom, doc.getElementById('switch-ruleset-url-import'));
      await H.waitFor(() => /请先粘贴规则集地址/.test(doc.getElementById('switch-ruleset-url-msg').textContent), 'empty url msg missing');
      expect(doc.getElementById('switch-ruleset-url-msg').getAttribute('data-code')).to.equal('EMPTY_URL');
      expect(called).to.equal(0);
    } finally { dom.window.close(); }
  });

  it('错误码中文提示：REDIRECT_ERROR 指引改用最终直链，原规则不变即不刷新摘要', async () => {
    const opts = makeOpts();
    opts.importRulesFromUrl = async function () {
      const e = new Error('redirect without location');
      e.code = 'REDIRECT_ERROR';
      throw e;
    };
    const dom = H.mountOptions(opts);
    try {
      const doc = await ready(dom);
      doc.getElementById('switch-ruleset-url').value = 'https://example.com/rules.txt';
      H.click(dom, doc.getElementById('switch-ruleset-url-import'));
      await H.waitFor(() => doc.getElementById('switch-ruleset-url-msg').getAttribute('data-code') === 'REDIRECT_ERROR', 'REDIRECT_ERROR not shown: ' + doc.getElementById('switch-ruleset-url-msg').textContent);
      expect(doc.getElementById('switch-ruleset-url-msg').textContent).to.contain('最终直链');
      expect(doc.getElementById('switch-ruleset-url-msg').className).to.contain('err');
      expect(doc.getElementById('switch-ruleset-url-summary').hidden).to.equal(true);
    } finally { dom.window.close(); }
  });

  it('替换模式先确认：取消时不发消息；确认后 payload.mode=replace', async () => {
    const opts = makeOpts();
    const calls = [];
    opts.importRulesFromUrl = async function (p, u, payload) { calls.push(payload); return { added: 1, total: 1, format: 'auto' }; };
    const dom = H.mountOptions(opts);
    try {
      const doc = await ready(dom);
      H.change(dom, doc.getElementById('switch-ruleset-mode'), 'replace');
      let confirmCalls = 0;
      dom.window.confirm = () => { confirmCalls++; return false; };
      doc.getElementById('switch-ruleset-url').value = 'https://example.com/rules.txt';
      H.click(dom, doc.getElementById('switch-ruleset-url-import'));
      await H.waitFor(() => confirmCalls === 1, 'confirm not called');
      expect(calls.length).to.equal(0);
      expect(doc.getElementById('switch-ruleset-url-msg').textContent).to.contain('已取消');
      dom.window.confirm = () => true;
      H.click(dom, doc.getElementById('switch-ruleset-url-import'));
      await H.waitFor(() => calls.length === 1, 'replace import not called');
      expect(calls[0].mode).to.equal('replace');
    } finally { dom.window.close(); }
  });

  it('切换情景模式会清空 URL 输入、摘要与提示', async () => {
    const opts = makeOpts();
    opts.importRulesFromUrl = async function () { return { added: 1, total: 1, format: 'auto' }; };
    opts._options['+second'] = { name: 'second', profileType: 'SwitchProfile', rules: [], defaultProfileName: 'direct' };
    const dom = H.mountOptions(opts);
    try {
      const doc = await ready(dom);
      doc.getElementById('switch-ruleset-url').value = 'https://example.com/rules.txt';
      H.click(dom, doc.getElementById('switch-ruleset-url-import'));
      await H.waitFor(() => doc.getElementById('switch-ruleset-url-summary').hidden === false, 'summary not shown');
      H.change(dom, doc.getElementById('switch-profile'), 'second');
      await H.waitFor(() => doc.getElementById('switch-ruleset-url').value === '' && doc.getElementById('switch-ruleset-url-summary').hidden === true, 'not reset on profile change');
    } finally { dom.window.close(); }
  });
});
