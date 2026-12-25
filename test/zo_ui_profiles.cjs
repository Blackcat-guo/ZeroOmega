'use strict';
// t7 / B1（ZO 5.4/5.5/5.6/3.4/3.9）：删除引用保护提示、以本代理取代、按协议凭据、Virtual 继承色、_ 隐藏与 __ 保留。
const { expect } = require('chai');
const H = require('./helpers/zo_ui_harness.cjs');

function fixtures() {
  return H.makeOptions({
    '+target': {
      name: 'target', profileType: 'FixedProfile', color: '#0a84ff',
      fallbackProxy: { scheme: 'http', host: '1.2.3.4', port: 8080 }, bypassList: [],
      proxyForHttp: { scheme: 'http', host: '1.2.3.6', port: 8080 },
      proxyForHttps: { scheme: 'http', host: '1.2.3.5', port: 8443 },
      auth: { fallbackProxy: { username: 'main', password: 'mp' }, proxyForHttps: { username: 'old', password: 'op' } }
    },
    '+virt': { name: 'virt', profileType: 'VirtualProfile', defaultProfileName: 'target' },
    '+sw': {
      name: 'sw', profileType: 'SwitchProfile', defaultProfileName: 'direct',
      rules: [{ condition: { conditionType: 'HostWildcardCondition', pattern: '*.example.com' }, profileName: 'target' }]
    },
    '+_hidden': { name: '_hidden', profileType: 'FixedProfile', fallbackProxy: { scheme: 'http', host: '5.5.5.5', port: 8080 }, bypassList: [] }
  });
}

const ready = (doc) => H.waitFor(() => doc.querySelectorAll('#profile-list li').length >= 4, 'profile list not rendered');

const button = (doc, action, name) => doc.querySelector('#profile-list button[data-action="' + action + '"][data-name="' + name + '"]');

function submitProfile(dom) {
  dom.window.document.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
}

describe('t7 B1 选项页：删除/替换/命名与情景模式细节', function () {
  this.timeout(12000);

  it('删除被引用的情景模式：后端拒绝，UI 渲染引用者名单且配置不变', async () => {
    const opts = fixtures();
    const dom = H.mountOptions(opts);
    const doc = dom.window.document;
    try {
      await ready(doc);
      H.click(dom, button(doc, 'delete-profile', 'target'));
      await H.waitFor(() => /无法删除/.test(doc.getElementById('profile-msg').textContent), 'referenced error not rendered');
      const msg = doc.getElementById('profile-msg').textContent;
      expect(msg).to.contain('「target」');
      expect(msg).to.contain('sw');
      expect(msg).to.contain('virt');
      expect(msg).to.contain('被以下情景模式引用');
      expect(doc.getElementById('profile-msg').className).to.contain('err');
      expect(opts._options['+target']).to.be.an('object');
      expect(opts._options['+sw'].rules[0].profileName).to.equal('target');
    } finally { dom.window.close(); }
  });

  it('Virtual「以本代理取代…」：replaceRef(from, virtualName) 调用参数正确并改写引用', async () => {
    const opts = fixtures();
    const calls = [];
    const orig = opts.replaceRef.bind(opts);
    const dom = H.mountOptions(opts, { handlers: { replaceRef: (from, to) => { calls.push([from, to]); return orig(from, to); } } });
    const doc = dom.window.document;
    try {
      await ready(doc);
      H.click(dom, button(doc, 'edit-profile', 'virt'));
      await H.waitFor(() => doc.getElementById('profile-replace-btn').hidden === false, 'replace button not shown for Virtual');
      H.click(dom, doc.getElementById('profile-replace-btn'));
      expect(doc.getElementById('replace-ref-panel').hidden).to.equal(false);
      expect(doc.getElementById('replace-ref-target-name').textContent).to.equal('virt');
      const from = doc.getElementById('replace-ref-from');
      const names = Array.from(from.options).map((o) => o.value);
      expect(names).to.include('target');
      expect(names).to.not.include('virt');
      from.value = 'target';
      H.click(dom, doc.getElementById('replace-ref-confirm'));
      await H.waitFor(() => calls.length === 1 && doc.getElementById('replace-ref-panel').hidden === true, 'replaceRef not completed');
      expect(calls[0]).to.deep.equal(['target', 'virt']);
      expect(opts._options['+sw'].rules[0].profileName).to.equal('virt');
      expect(opts._options['+virt'].defaultProfileName).to.equal('target');
      expect(doc.getElementById('replace-ref-msg').textContent).to.contain('已将指向「target」的引用改为指向「virt」');
    } finally { dom.window.close(); }
  });

  it('Virtual 未设色时显示继承目标色；自定义 #rrggbb 可覆盖保存', async () => {
    const opts = fixtures();
    const dom = H.mountOptions(opts);
    const doc = dom.window.document;
    try {
      await ready(doc);
      H.click(dom, button(doc, 'edit-profile', 'virt'));
      await H.waitFor(() => doc.getElementById('profile-color-inherited').hidden === false, 'inherited color note missing');
      const note = doc.getElementById('profile-color-inherited');
      expect(note.getAttribute('data-color')).to.equal('#0a84ff');
      expect(note.getAttribute('data-from')).to.equal('target');
      expect(note.textContent).to.contain('继承目标色');
      expect(note.textContent).to.contain('#0a84ff');
      expect(doc.getElementById('profile-color-custom').value).to.equal('');
      H.input(dom, doc.getElementById('profile-color-custom'), '#123456');
      submitProfile(dom);
      await H.waitFor(() => opts._options['+virt'].color === '#123456', 'custom color not saved');
      expect(opts._options['+virt'].defaultProfileName).to.equal('target');
    } finally { dom.window.close(); }
  });

  it('Fixed 按协议凭据：HTTPS 旧凭据保留，新增 HTTP 凭据后三分支互不覆盖；密码可显隐', async () => {
    const opts = fixtures();
    const seen = [];
    const orig = opts.updateProfileProxy.bind(opts);
    const dom = H.mountOptions(opts, { handlers: { updateProfileProxy: function () { seen.push(Array.from(arguments)); return orig.apply(null, arguments); } } });
    const doc = dom.window.document;
    try {
      await ready(doc);
      H.click(dom, button(doc, 'edit-profile', 'target'));
      await H.waitFor(() => doc.getElementById('profile-auth-user').value === 'main', 'fixed profile not loaded');
      expect(doc.getElementById('profile-https-auth-btn').textContent).to.equal('已设凭据');
      expect(doc.getElementById('profile-http-auth-btn').textContent).to.equal('凭据');
      expect(doc.getElementById('profile-auth-hints').textContent).to.contain('SOCKS5');
      expect(doc.getElementById('profile-auth-hints').textContent).to.contain('PAC 模式');
      const toggle = doc.getElementById('profile-auth-toggle');
      expect(doc.getElementById('profile-auth-pass').type).to.equal('password');
      H.click(dom, toggle);
      expect(doc.getElementById('profile-auth-pass').type).to.equal('text');
      expect(toggle.textContent).to.contain('隐藏密码');
      H.click(dom, toggle);
      expect(doc.getElementById('profile-auth-pass').type).to.equal('password');

      H.click(dom, doc.getElementById('profile-http-auth-btn'));
      expect(doc.getElementById('auth-dialog').hidden).to.equal(false);
      expect(doc.getElementById('auth-dialog-proto-note').textContent).to.contain('HTTP');
      H.input(dom, doc.getElementById('auth-dialog-user'), 'hu');
      H.input(dom, doc.getElementById('auth-dialog-pass'), 'hp');
      H.click(dom, doc.getElementById('auth-dialog-save'));
      expect(doc.getElementById('auth-dialog').hidden).to.equal(true);
      expect(doc.getElementById('profile-http-auth-btn').textContent).to.equal('已设凭据');
      submitProfile(dom);
      await H.waitFor(() => seen.length === 1 && doc.getElementById('profile-msg').textContent.indexOf('已更新') >= 0, 'save not completed');
      const extra = seen[0][3];
      expect(extra.auth.proxyForHttp).to.deep.equal({ username: 'hu', password: 'hp' });
      expect(extra.auth.proxyForHttps).to.deep.equal({ username: 'old', password: 'op' });
      expect(extra.auth.fallbackProxy).to.deep.equal({ username: 'main', password: 'mp' });
      const saved = opts._options['+target'];
      expect(saved.auth.proxyForHttp).to.deep.equal({ username: 'hu', password: 'hp' });
      expect(saved.auth.proxyForHttps).to.deep.equal({ username: 'old', password: 'op' });
      expect(saved.auth.fallbackProxy).to.deep.equal({ username: 'main', password: 'mp' });
      expect(saved.color).to.equal('#0a84ff');
    } finally { dom.window.close(); }
  });

  it('清除某协议凭据只影响该分支；新建 Fixed 时 proxyDNS 随复选框写入', async () => {
    const opts = fixtures();
    const dom = H.mountOptions(opts);
    const doc = dom.window.document;
    try {
      await ready(doc);
      H.click(dom, button(doc, 'edit-profile', 'target'));
      await H.waitFor(() => doc.getElementById('profile-auth-user').value === 'main', 'fixed profile not loaded');
      H.click(dom, doc.getElementById('profile-https-auth-btn'));
      expect(doc.getElementById('auth-dialog-user').value).to.equal('old');
      H.click(dom, doc.getElementById('auth-dialog-clear'));
      expect(doc.getElementById('profile-https-auth-btn').textContent).to.equal('凭据');
      submitProfile(dom);
      await H.waitFor(() => !opts._options['+target'].auth.proxyForHttps && doc.getElementById('profile-msg').textContent.indexOf('已更新') >= 0, 'https auth not cleared');
      expect(opts._options['+target'].auth.proxyForHttp).to.equal(undefined);
      expect(opts._options['+target'].auth.proxyForHttps).to.equal(undefined);
      expect(opts._options['+target'].auth.fallbackProxy).to.deep.equal({ username: 'main', password: 'mp' });

      await H.waitFor(() => doc.getElementById('profile-name').value === '', 'form not reset');
      doc.getElementById('profile-name').value = 'dns-off';
      doc.getElementById('profile-scheme').value = 'socks5';
      doc.getElementById('profile-host').value = '2.2.2.2';
      doc.getElementById('profile-port').value = '1080';
      expect(doc.getElementById('proxy-dns').checked).to.equal(true);
      doc.getElementById('proxy-dns').checked = false;
      submitProfile(dom);
      await H.waitFor(() => !!opts._options['+dns-off'], 'new profile not added');
      expect(opts._options['+dns-off'].proxyDNS).to.equal(false);
      expect(opts._options['+dns-off'].fallbackProxy).to.deep.equal({ scheme: 'socks5', host: '2.2.2.2', port: 1080 });
    } finally { dom.window.close(); }
  });

  it('单下划线情景模式带「隐藏」标注；双下划线名称在 UI 与后端都被拒绝', async () => {
    const opts = fixtures();
    const dom = H.mountOptions(opts);
    const doc = dom.window.document;
    try {
      await ready(doc);
      const hiddenItem = Array.from(doc.querySelectorAll('#profile-list li')).find((li) => li.textContent.indexOf('_hidden') >= 0);
      expect(hiddenItem).to.not.equal(undefined);
      const tag = hiddenItem.querySelector('.phidden');
      expect(tag).to.not.equal(null);
      expect(tag.getAttribute('data-tag')).to.equal('hidden');
      expect(tag.textContent).to.equal('隐藏');
      const normalItem = Array.from(doc.querySelectorAll('#profile-list li')).find((li) => li.textContent.indexOf('target') >= 0);
      expect(normalItem.querySelector('.phidden')).to.equal(null);

      doc.getElementById('profile-name').value = '__secret';
      doc.getElementById('profile-host').value = '3.3.3.3';
      doc.getElementById('profile-port').value = '8080';
      submitProfile(dom);
      await H.waitFor(() => /两个下划线/.test(doc.getElementById('profile-msg').textContent), 'reserved name error missing');
      expect(doc.getElementById('profile-msg').className).to.contain('err');
      expect(opts._options['+__secret']).to.equal(undefined);
      let err = null;
      try { await opts.addProfile({ name: '__backend', profileType: 'FixedProfile', fallbackProxy: { scheme: 'http', host: '1.1.1.1', port: 80 } }); } catch (e) { err = e; }
      expect(err && err.code).to.equal('PROFILE_NAME_RESERVED');
    } finally { dom.window.close(); }
  });
});
