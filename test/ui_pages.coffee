# 弹窗与选项页 UI 集成测试（jsdom + 真实 Options 实例）
fs = require 'fs'
path = require 'path'
{JSDOM} = require 'jsdom'
{expect} = require 'chai'
Options = require '../src/omega-target/src/options'
Storage = require '../src/omega-target/src/storage'
Log = require '../src/omega-target/src/log'

ROOT = path.join __dirname, '..'
readFile = (relativePath) -> fs.readFileSync path.join(ROOT, relativePath), 'utf8'

waitFor = (predicate, message, timeout = 3000) ->
  new Promise (resolve, reject) ->
    started = Date.now()
    tick = ->
      try
        return resolve() if predicate()
      catch error
        return reject(error)
      return reject(new Error(message + ' (timeout)')) if Date.now() - started > timeout
      setTimeout tick, 10
    tick()

makeOptions = ->
  opts = new Options(new Storage(), new Storage(), Log)
  opts._options =
    '+proxy':
      name: 'proxy'
      profileType: 'FixedProfile'
      fallbackProxy: {scheme: 'http', host: '1.2.3.4', port: 8080}
      bypassList: []
    siteProxyRules: []
  opts

makeChrome = (opts, tabUrl) ->
  runtime:
    lastError: undefined
    getManifest: -> {version: '3.5.3'}
    openOptionsPage: ->
    sendMessage: (request, respond) ->
      args = request.args or []
      Promise.resolve()
      .then -> opts[request.method].apply(opts, args)
      .then (result) -> respond({result})
      .catch (error) -> respond({error: {message: error.message, name: error.name, code: error.code, ownerId: error.ownerId, line: error.line, reason: error.reason, args: error.args, errors: error.errors}})
  tabs:
    query: (query, respond) -> respond([{url: tabUrl}])

mount = (htmlFile, jsFile, chrome) ->
  dom = new JSDOM(readFile(htmlFile),
    url: 'https://example.com/news/1'
    runScripts: 'outside-only'
    pretendToBeVisual: true)
  dom.window.chrome = chrome
  dom.window.confirm = -> true
  dom.window.eval(readFile(jsFile))
  dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'))
  dom

click = (dom, element) ->
  element.dispatchEvent(new dom.window.Event('click', {bubbles: true, cancelable: true}))

# 选项页是分栏结构，操作前先切到对应分组
showPane = (dom, name) ->
  button = dom.window.document.querySelector(".nav-item[data-pane=\"#{name}\"]")
  click(dom, button)
  button

describe 'UI 页面（jsdom）', ->
  describe 'popup', ->
    it '展示当前站点，添加并删除站点代理规则', ->
      opts = makeOptions()
      dom = mount('ui/popup.html', 'ui/popup.js', makeChrome(opts, 'https://Example.com/news/42'))
      doc = dom.window.document

      return waitFor((-> doc.getElementById('workspace').hidden == false), 'workspace 未显示')
      .then ->
        expect(doc.getElementById('site-host').textContent).to.equal 'example.com'
        expect(doc.getElementById('site-path').textContent).to.equal '/news/42'
        waitFor((-> doc.getElementById('profile').options.length > 0), 'profile 选项未加载')
      .then ->
        select = doc.getElementById('profile')
        names = (option.value for option in select.options)
        expect(names).to.include 'proxy'
        expect(names).to.include 'direct'
        select.value = 'proxy'
        doc.getElementById('cover-subdomain').checked = true
        doc.getElementById('paths').value = 'News/*, /docs/*'
        click(dom, doc.getElementById('add'))
        waitFor((-> opts.getSiteProxyRules().length == 1), '规则未写入 Options')
      .then ->
        rule = opts.getSiteProxyRules()[0]
        expect(rule.site).to.equal 'example.com'
        expect(rule.coverSubdomain).to.equal true
        expect(rule.paths).to.deep.equal ['/news/*', '/docs/*']
        expect(rule.profileName).to.equal 'proxy'
        waitFor((-> doc.querySelectorAll('#rules .rule').length == 1), '规则未渲染')
      .then ->
        expect(doc.querySelector('#rules .rule').textContent).to.contain 'proxy'
        click(dom, doc.querySelector('#rules button.danger'))
        waitFor((-> opts.getSiteProxyRules().length == 0), '规则未删除')
      .then ->
        waitFor((-> doc.querySelectorAll('#rules .rule').length == 0), '规则 DOM 未移除')
      .then ->
        dom.window.close()

    it '非 http(s) 页面显示不支持提示', ->
      opts = makeOptions()
      dom = mount('ui/popup.html', 'ui/popup.js', makeChrome(opts, 'about:newtab'))
      doc = dom.window.document
      return waitFor((-> doc.getElementById('unsupported').hidden == false), '未显示不支持提示')
      .then ->
        expect(doc.getElementById('workspace').hidden).to.equal true
        dom.window.close()

  describe 'options 导航', ->
    it '默认显示常规分组，点击左侧导航切换右侧内容', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document

      waitFor((-> doc.getElementById('global-profile').options.length > 0), '全局代理未加载')
      .then ->
        expect(doc.getElementById('pane-general').hidden).to.equal false
        expect(doc.getElementById('pane-rules').hidden).to.equal true
        showPane(dom, 'rules')
        waitFor((-> doc.getElementById('pane-rules').hidden == false), '规则分组未显示')
      .then ->
        expect(doc.getElementById('pane-general').hidden).to.equal true
        active = doc.querySelector('.nav-item[aria-current="page"]')
        expect(active.getAttribute('data-pane')).to.equal 'rules'
        dom.window.close()

    it '导航项覆盖全部功能分组', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      panes = (el.getAttribute('data-pane') for el in doc.querySelectorAll('.nav-item'))
      expect(panes).to.deep.equal ['general', 'servers', 'rules', 'switch', 'location', 'signals', 'backup', 'about']
      for pane in panes
        expect(doc.getElementById('pane-' + pane), pane).to.not.equal null
      dom.window.close()

  describe 'options 站点规则', ->
    it '添加、编辑、删除规则', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document

      return waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'rules')
        doc.getElementById('site').value = 'Example.COM/docs'
        doc.getElementById('paths').value = '/docs/*\n/news/*'
        doc.getElementById('cover-subdomain').checked = true
        doc.getElementById('profile').value = 'proxy'
        doc.getElementById('rule-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> opts.getSiteProxyRules().length == 1), '规则未添加')
      .then ->
        rule = opts.getSiteProxyRules()[0]
        expect(rule.site).to.equal 'example.com'
        expect(rule.paths).to.deep.equal ['/docs/*', '/news/*']
        waitFor((-> doc.querySelectorAll('#rule-rows tr').length == 1), '表格未渲染')
      .then ->
        click(dom, doc.querySelector('button[data-action="edit"]'))
        expect(doc.getElementById('site').value).to.equal 'example.com'
        doc.getElementById('paths').value = '/only/*'
        doc.getElementById('rule-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> opts.getSiteProxyRules().length == 1 and opts.getSiteProxyRules()[0].paths[0] == '/only/*'), '规则未更新')
      .then ->
        waitFor((-> doc.querySelectorAll('#rule-rows tr').length == 1), '表格行数异常')
      .then ->
        click(dom, doc.querySelector('button[data-action="delete"]'))
        waitFor((-> opts.getSiteProxyRules().length == 0), '规则未删除')
      .then ->
        waitFor((-> doc.querySelectorAll('#rule-rows tr').length == 0), '表格未清空')
      .then ->
        dom.window.close()

    it '搜索过滤规则并更新计数', ->
      opts = makeOptions()
      opts._options.siteProxyRules = [
        {id: 'r1', site: 'docs.example.com', coverSubdomain: true, paths: ['/docs/*'], profileName: 'proxy'}
        {id: 'r2', site: 'news.example.com', coverSubdomain: false, paths: [], profileName: 'proxy'}
      ]
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.querySelectorAll('#rule-rows tr').length == 2), '初始规则未渲染')
      .then ->
        showPane(dom, 'rules')
        search = doc.getElementById('search')
        search.value = 'news'
        search.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        waitFor((-> doc.querySelectorAll('#rule-rows tr').length == 1), '搜索未过滤')
      .then ->
        expect(doc.getElementById('count').textContent).to.contain '1 / 2'
        dom.window.close()

  describe 'options 常规', ->
    it '全局开关可关闭并恢复', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('site-proxy-enabled').checked), '开关未回填')
      .then ->
        box = doc.getElementById('site-proxy-enabled')
        box.checked = false
        box.dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        waitFor((-> opts.getSiteProxyEnabled() == false), '开关未关闭')
      .then ->
        expect(doc.getElementById('enabled-msg').textContent).to.contain '已关闭'
        box = doc.getElementById('site-proxy-enabled')
        box.checked = true
        box.dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        waitFor((-> opts.getSiteProxyEnabled() == true), '开关未恢复')
      .then ->
        dom.window.close()

  describe 'options 代理服务器', ->
    it '新建代理后可直接用于站点规则', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'servers')
        doc.getElementById('profile-name').value = '我的代理'
        doc.getElementById('profile-scheme').value = 'socks5'
        doc.getElementById('profile-host').value = '127.0.0.1'
        doc.getElementById('profile-port').value = '10808'
        doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> !!opts._options['+我的代理']), '代理未创建')
      .then ->
        created = opts._options['+我的代理']
        expect(created.profileType).to.equal 'FixedProfile'
        expect(created.fallbackProxy).to.deep.equal {scheme: 'socks5', host: '127.0.0.1', port: 10808}
        waitFor((-> doc.querySelectorAll('#profile-list .profile-item').length > 0), '代理列表未渲染')
      .then ->
        dom.window.close()

    it '编辑代理地址与 bypass 列表', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.querySelectorAll('#profile-list .profile-item').length > 0), '代理列表未渲染')
      .then ->
        showPane(dom, 'servers')
        click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="proxy"]'))
        expect(doc.getElementById('profile-name').value).to.equal 'proxy'
        doc.getElementById('profile-port').value = '7890'
        doc.getElementById('profile-bypass').value = 'localhost\n*.internal'
        doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> opts._options['+proxy'].fallbackProxy.port == 7890), '端口未更新')
      .then ->
        patterns = (c.pattern for c in opts._options['+proxy'].bypassList)
        expect(patterns).to.deep.equal ['localhost', '*.internal']
        expect(doc.getElementById('profile-name').disabled).to.equal false
        dom.window.close()

    it '删除代理会连带移除引用它的规则', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'rules')
        doc.getElementById('site').value = 'example.com'
        doc.getElementById('profile').value = 'proxy'
        doc.getElementById('rule-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> opts.getSiteProxyRules().length == 1), '规则未添加')
      .then ->
        showPane(dom, 'servers')
        click(dom, doc.querySelector('#profile-list button[data-action="delete-profile"][data-name="proxy"]'))
        waitFor((-> !opts._options['+proxy']), '代理未删除')
      .then ->
        expect(opts.getSiteProxyRules().length).to.equal 0
        dom.window.close()

  describe 'options 位置与信号', ->
    it '保存位置伪装并回填', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'location')
        doc.getElementById('geo-enabled').checked = true
        doc.getElementById('geo-lat').value = '35.6762'
        doc.getElementById('geo-lng').value = '139.6503'
        doc.getElementById('geo-timezone').value = '9'
        click(dom, doc.getElementById('geo-save'))
        waitFor((-> opts.getGeoSpoofConfig().enabled == true), '位置伪装未保存')
      .then ->
        cfg = opts.getGeoSpoofConfig()
        expect(cfg.lat).to.equal 35.6762
        expect(cfg.tzOffset).to.equal 9
        expect(doc.getElementById('geo-msg').textContent).to.contain '已保存'
        dom.window.close()

    it '保存信号伪装并校验语言标签', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'signals')
        doc.getElementById('locale-enabled').checked = true
        doc.getElementById('locale-value').value = 'ja-JP'
        doc.getElementById('webrtc-enabled').checked = true
        click(dom, doc.getElementById('signals-save'))
        waitFor((-> opts.getSignalSpoofConfig().locale == 'ja-JP'), '信号伪装未保存')
      .then ->
        cfg = opts.getSignalSpoofConfig()
        expect(cfg.localeEnabled).to.equal true
        expect(cfg.webrtcEnabled).to.equal true
        expect(doc.getElementById('signals-msg').textContent).to.contain '已保存'
        dom.window.close()

    it '非法语言标签被拒绝', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'signals')
        doc.getElementById('locale-enabled').checked = true
        doc.getElementById('locale-value').value = 'not a locale!!'
        click(dom, doc.getElementById('signals-save'))
        waitFor((-> /格式/.test(doc.getElementById('signals-msg').textContent)), '未提示格式错误')
      .then ->
        dom.window.close()

  describe 'options 备份', ->
    it '导出全部配置并导入有效规则', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'rules')
        doc.getElementById('site').value = 'example.com'
        doc.getElementById('paths').value = '/docs/*'
        doc.getElementById('profile').value = 'proxy'
        doc.getElementById('rule-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> opts.getSiteProxyRules().length == 1), '规则未添加')
      .then ->
        showPane(dom, 'backup')
        click(dom, doc.getElementById('export-all'))
        waitFor((-> doc.getElementById('backup').value.length > 0), '导出为空')
      .then ->
        exported = JSON.parse(doc.getElementById('backup').value)
        expect(exported.siteProxyRules.length).to.equal 1
        expect(exported.profiles.length).to.be.above 0
        doc.getElementById('backup').value = JSON.stringify({
          siteProxyRules: [
            {site: 'news.example.com', coverSubdomain: false, paths: ['/news/*'], profileName: 'proxy'}
            {site: '', profileName: 'proxy'}
          ]
        })
        click(dom, doc.getElementById('import-all'))
        waitFor((-> opts.getSiteProxyRules().length == 2), '导入未生效')
      .then ->
        expect(doc.getElementById('backup-msg').textContent).to.contain '新增 1'
        dom.window.close()

  describe 'options 自动切换', ->
    it '显示 SwitchProfile 规则并可添加删除', ->
      opts = makeOptions()
      opts._options['+auto switch'] =
        name: 'auto switch'
        profileType: 'SwitchProfile'
        color: '#99dd99'
        rules: [{condition: {conditionType: 'HostWildcardCondition', pattern: '*.example.com'}, profileName: 'proxy'}]
        defaultProfileName: 'direct'
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'switch')
        waitFor((-> doc.getElementById('switch-profile').value == 'auto switch'), 'SwitchProfile 未选中')
      .then ->
        expect(doc.querySelectorAll('#switch-rows tr').length).to.equal 1
        doc.getElementById('switch-type').value = 'HostWildcardCondition'
        doc.getElementById('switch-pattern').value = '*.test.com'
        doc.getElementById('switch-target').value = 'proxy'
        doc.getElementById('switch-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> opts._options['+auto switch'].rules.length == 2), '自动切换规则未添加')
      .then ->
        expect(doc.querySelectorAll('#switch-rows tr').length).to.equal 2
        click(dom, doc.querySelector('#switch-rows button[data-action="delete-switch"]'))
        waitFor((-> opts._options['+auto switch'].rules.length == 1), '自动切换规则未删除')
      .then ->
        dom.window.close()

# P1 选项页：代理服务器与规则 UI（t3）。仅追加断言，不改动上面的既有用例。
chooseColor = (doc, value) ->
  current = doc.querySelector('#profile-color-swatches input[name="profile-color"]:checked')
  current.checked = false if current
  input = doc.querySelector("#profile-color-swatches input[name=\"profile-color\"][value=\"#{value}\"]")
  throw new Error("找不到颜色选项 #{value}") unless input
  input.checked = true
  input

describe 'options P1 UI（代理服务器与规则）', ->
  @timeout 8000

  it 'P1-ZO-01 站点规则可关闭子资源继承，编辑时回填并保存', ->
    opts = makeOptions()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      showPane(dom, 'rules')
      table = doc.getElementById('rule-rows').closest('table')
      headers = (th.textContent for th in table.querySelectorAll('thead th'))
      expect(headers).to.include '子资源'
      doc.getElementById('site').value = 'Example.com'
      doc.getElementById('profile').value = 'proxy'
      doc.getElementById('rule-subresource').checked = false
      doc.getElementById('rule-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts.getSiteProxyRules().length == 1), '规则未添加')
    .then ->
      expect(opts.getSiteProxyRules()[0].subresource).to.equal false
      waitFor((-> doc.querySelectorAll('#rule-rows tr').length == 1), '表格未渲染')
    .then ->
      cell = doc.querySelector('#rule-rows tr td.subresource')
      expect(cell).to.not.equal null
      expect(cell.getAttribute('data-subresource')).to.equal 'self'
      expect(cell.textContent).to.contain '不继承'
      click(dom, doc.querySelector('#rule-rows button[data-action="edit"]'))
      expect(doc.getElementById('rule-subresource').checked).to.equal false
      doc.getElementById('rule-subresource').checked = true
      doc.getElementById('rule-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts.getSiteProxyRules()[0].subresource == true), '子资源开关未保存')
    .then ->
      waitFor((-> doc.querySelector('#rule-rows td.subresource')?.getAttribute('data-subresource') == 'inherit'), '表格未回填继承状态')
    .then ->
      cell = doc.querySelector('#rule-rows td.subresource')
      expect(cell.textContent).to.contain '继承'
      dom.window.close()

  it 'P1-ZO-02 自动切换规则可编辑、克隆，并可在开关页新建 SwitchProfile', ->
    opts = makeOptions()
    opts._options['+auto switch'] =
      name: 'auto switch'
      profileType: 'SwitchProfile'
      color: '#99dd99'
      rules: [{condition: {conditionType: 'HostWildcardCondition', pattern: '*.example.com'}, profileName: 'proxy'}]
      defaultProfileName: 'direct'
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      showPane(dom, 'switch')
      waitFor((-> doc.getElementById('switch-profile').value == 'auto switch' and doc.querySelectorAll('#switch-rows tr').length == 1), '自动切换规则未渲染')
    .then ->
      click(dom, doc.querySelector('#switch-rows button[data-action="edit-switch"]'))
      expect(doc.getElementById('switch-type').value).to.equal 'HostWildcardCondition'
      expect(doc.getElementById('switch-pattern').value).to.equal '*.example.com'
      expect(doc.getElementById('switch-target').value).to.equal 'proxy'
      expect(doc.getElementById('switch-form-title').textContent).to.contain '编辑'
      expect(doc.getElementById('switch-add').textContent).to.contain '保存'
      expect(doc.getElementById('switch-cancel').hidden).to.equal false
      doc.getElementById('switch-pattern').value = '*.edited.com'
      doc.getElementById('switch-target').value = 'direct'
      doc.getElementById('switch-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts._options['+auto switch'].rules[0].condition.pattern == '*.edited.com'), '自动切换规则未更新')
    .then ->
      rules = opts._options['+auto switch'].rules
      expect(rules.length).to.equal 1
      expect(rules[0].condition.conditionType).to.equal 'HostWildcardCondition'
      expect(rules[0].profileName).to.equal 'direct'
      waitFor((-> doc.getElementById('switch-form-title').textContent.indexOf('添加') >= 0), '编辑态未复位')
    .then ->
      row = doc.querySelector('#switch-rows tr')
      expect(row.textContent).to.contain '*.edited.com'
      expect(row.textContent).to.contain 'direct'
      expect(doc.getElementById('switch-add').textContent).to.contain '添加'
      expect(doc.getElementById('switch-pattern').value).to.equal ''
      click(dom, doc.querySelector('#switch-rows button[data-action="clone-switch"]'))
      expect(doc.getElementById('switch-pattern').value).to.equal '*.edited.com'
      expect(doc.getElementById('switch-target').value).to.equal 'direct'
      doc.getElementById('switch-pattern').value = '*.clone.com'
      doc.getElementById('switch-target').value = 'proxy'
      doc.getElementById('switch-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts._options['+auto switch'].rules.length == 2), '克隆规则未新增')
    .then ->
      added = opts._options['+auto switch'].rules[1]
      expect(added.condition.pattern).to.equal '*.clone.com'
      expect(added.profileName).to.equal 'proxy'
      doc.getElementById('switch-new-name').value = '工作切换'
      click(dom, doc.getElementById('switch-create'))
      waitFor((-> opts._options['+工作切换']?.profileType == 'SwitchProfile'), '未通过开关页新建 SwitchProfile')
    .then ->
      waitFor((-> doc.getElementById('switch-profile').value == '工作切换'), '新建的 SwitchProfile 未选中')
    .then ->
      expect(doc.getElementById('switch-create-msg').textContent).to.contain '已新建'
      expect(doc.querySelectorAll('#switch-rows tr').length).to.equal 0
      items = (li.textContent for li in doc.querySelectorAll('#profile-list .profile-item'))
      expect(items.some((t) -> t.indexOf('工作切换') >= 0 and t.indexOf('自动切换') >= 0)).to.equal true
      dom.window.close()

  it 'P1-ZO-05 新建代理支持 https、按协议分设与认证，编辑保留分支凭据', ->
    opts = makeOptions()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    name = '多协议代理'
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      showPane(dom, 'servers')
      schemeValues = (option.value for option in doc.getElementById('profile-scheme').options)
      expect(schemeValues).to.include 'https'
      doc.getElementById('profile-name').value = name
      doc.getElementById('profile-scheme').value = 'https'
      doc.getElementById('profile-host').value = 'Proxy.Example.com'
      doc.getElementById('profile-port').value = '8443'
      doc.getElementById('profile-bypass').value = 'localhost\n*.internal'
      doc.getElementById('profile-http-scheme').value = 'http'
      doc.getElementById('profile-http-host').value = '10.0.0.1'
      doc.getElementById('profile-http-port').value = '8080'
      doc.getElementById('profile-auth-user').value = 'alice'
      doc.getElementById('profile-auth-pass').value = 's3cr3t'
      chooseColor(doc, '#34c759')
      doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> !!opts._options['+' + name]), '多协议代理未创建')
    .then ->
      raw = opts._options['+' + name]
      expect(raw.profileType).to.equal 'FixedProfile'
      expect(raw.fallbackProxy).to.deep.equal {scheme: 'https', host: 'proxy.example.com', port: 8443}
      expect(raw.proxyForHttp).to.deep.equal {scheme: 'http', host: '10.0.0.1', port: 8080}
      expect(raw.proxyForHttps).to.equal undefined
      expect(raw.proxyForFtp).to.equal undefined
      expect(raw.auth.fallbackProxy).to.deep.equal {username: 'alice', password: 's3cr3t'}
      expect(raw.color).to.equal '#34c759'
      expect((c.pattern for c in raw.bypassList)).to.deep.equal ['localhost', '*.internal']
      entry = opts.getSiteProxyProfiles().filter((p) -> p.name == name)[0]
      expect(entry.proxy.scheme).to.equal 'https'
      expect(entry.color).to.equal '#34c759'
      expect(entry.auth.fallbackProxy.username).to.equal 'alice'
      waitFor((-> doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="' + name + '"]')), '新建代理未出现在列表')
    .then ->
      waitFor((-> doc.querySelector('#profile-list .profile-item .pcolor')), '颜色标记未渲染')
    .then ->
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="' + name + '"]'))
      expect(doc.getElementById('profile-type').value).to.equal 'FixedProfile'
      expect(doc.getElementById('profile-type').disabled).to.equal true
      expect(doc.getElementById('profile-scheme').value).to.equal 'https'
      expect(doc.getElementById('profile-http-scheme').value).to.equal 'http'
      expect(doc.getElementById('profile-http-host').value).to.equal '10.0.0.1'
      expect(doc.getElementById('profile-http-port').value).to.equal '8080'
      expect(doc.getElementById('profile-auth-user').value).to.equal 'alice'
      expect(doc.getElementById('profile-auth-pass').value).to.equal 's3cr3t'
      expect(doc.querySelector('#profile-color-swatches input[value="#34c759"]').checked).to.equal true
      doc.getElementById('profile-port').value = '9443'
      doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts._options['+' + name].fallbackProxy.port == 9443), '主端口未更新')
    .then ->
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('已更新') >= 0), '编辑未完成')
    .then ->
      raw = opts._options['+' + name]
      expect(raw.auth.fallbackProxy).to.deep.equal {username: 'alice', password: 's3cr3t'}
      expect(raw.proxyForHttp).to.deep.equal {scheme: 'http', host: '10.0.0.1', port: 8080}
      expect(raw.color).to.equal '#34c759'
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="' + name + '"]'))
      doc.getElementById('profile-auth-user').value = ''
      doc.getElementById('profile-auth-pass').value = 'only-pass'
      doc.getElementById('profile-port').value = '9444'
      doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('认证用户名') >= 0), '未提示认证用户名必填')
    .then ->
      expect(opts._options['+' + name].fallbackProxy.port).to.equal 9443
      expect(opts._options['+' + name].auth.fallbackProxy).to.deep.equal {username: 'alice', password: 's3cr3t'}
      doc.getElementById('profile-auth-user').value = ''
      doc.getElementById('profile-auth-pass').value = ''
      doc.getElementById('profile-port').value = '9444'
      doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts._options['+' + name].fallbackProxy.port == 9444), '清空认证后端口未保存')
    .then ->
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('已更新') >= 0), '清空认证未完成')
    .then ->
      raw = opts._options['+' + name]
      expect(raw.auth?.fallbackProxy).to.equal undefined
      expect(raw.proxyForHttp).to.deep.equal {scheme: 'http', host: '10.0.0.1', port: 8080}
      expect(raw.color).to.equal '#34c759'
      dom.window.close()

  it 'P1-ZO-06 编辑时可重命名并选颜色，引用它的站点规则同步更新', ->
    opts = makeOptions()
    opts._options.siteProxyRules = [
      {id: 'r1', site: 'example.com', coverSubdomain: true, paths: [], profileName: 'proxy'}
    ]
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="proxy"]')), '初始化未完成')
    .then ->
      showPane(dom, 'servers')
      expect(doc.querySelectorAll('#profile-color-swatches input[name="profile-color"]').length).to.be.at.least 8
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="proxy"]'))
      expect(doc.getElementById('profile-name').disabled).to.equal false
      doc.getElementById('profile-name').value = 'renamed-proxy'
      doc.getElementById('profile-port').value = '7999'
      chooseColor(doc, '#af52de')
      doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> !!opts._options['+renamed-proxy']), '重命名未保存')
    .then ->
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('已更新 renamed-proxy') >= 0), '重命名未完成')
    .then ->
      expect(opts._options['+proxy']).to.equal undefined
      raw = opts._options['+renamed-proxy']
      expect(raw.fallbackProxy.port).to.equal 7999
      expect(raw.color).to.equal '#af52de'
      expect(opts.getSiteProxyRules()[0].profileName).to.equal 'renamed-proxy'
      expect(doc.getElementById('profile-name').value).to.equal ''
      expect(doc.getElementById('profile-type').disabled).to.equal false
      waitFor((-> doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="renamed-proxy"]')), '列表未更新新名称')
    .then ->
      expect(doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="proxy"]')).to.equal null
      expect(doc.getElementById('rule-rows').textContent).to.contain 'renamed-proxy'
      expect(doc.querySelector('#profile-list .profile-item .pcolor')).to.not.equal null
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="renamed-proxy"]'))
      expect(doc.getElementById('profile-name').value).to.equal 'renamed-proxy'
      expect(doc.getElementById('profile-port').value).to.equal '7999'
      expect(doc.querySelector('#profile-color-swatches input[value="#af52de"]').checked).to.equal true
      dom.window.close()

  it 'P1-ZO-14 当前 profile 不支持追加规则时不显示附加按钮', ->
    opts = makeOptions()
    opts.getState = (keys) -> Promise.resolve({currentProfileName: 'proxy', currentProfileCanAddRule: false, isSystemProfile: false})
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.getElementById('global-profile').options.length > 0 and doc.getElementById('global-profile').value == 'proxy'), '初始化未完成')
    .then ->
      showPane(dom, 'rules')
      expect(doc.getElementById('attach-current').hidden).to.equal true
      expect(doc.getElementById('attach-hint').hidden).to.equal true
      dom.window.close()

  it 'P1-ZO-14 当前为 SwitchProfile 时可把站点条件附加到当前 profile', ->
    opts = makeOptions()
    opts._options['+auto switch'] =
      name: 'auto switch'
      profileType: 'SwitchProfile'
      color: '#99dd99'
      rules: []
      defaultProfileName: 'direct'
    opts._currentProfileName = 'auto switch'
    opts.getState = (keys) -> Promise.resolve({currentProfileName: 'auto switch', currentProfileCanAddRule: true, isSystemProfile: false})
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.getElementById('global-profile').options.length > 0 and doc.getElementById('attach-current').hidden == false), '附加按钮未显示')
    .then ->
      showPane(dom, 'rules')
      expect(doc.getElementById('attach-hint').hidden).to.equal false
      expect(doc.getElementById('attach-current-name').textContent).to.equal 'auto switch'
      doc.getElementById('site').value = 'Example.COM/sub'
      doc.getElementById('cover-subdomain').checked = true
      doc.getElementById('profile').value = 'proxy'
      click(dom, doc.getElementById('attach-current'))
      waitFor((-> opts._options['+auto switch'].rules.length == 1), '条件未附加到当前 profile')
    .then ->
      rule = opts._options['+auto switch'].rules[0]
      expect(rule.condition).to.deep.equal {conditionType: 'HostWildcardCondition', pattern: '*.example.com'}
      expect(rule.profileName).to.equal 'proxy'
      expect(opts.getSiteProxyRules().length).to.equal 0
      waitFor((-> doc.querySelectorAll('#switch-rows tr').length == 1), '自动切换页未同步渲染新规则')
    .then ->
      expect(doc.getElementById('form-msg').textContent).to.contain '已附加到 auto switch'
      dom.window.close()

  it 'P1-ZO-15 类型下拉可新建 Pac/Switch/Virtual，并回填编辑虚拟代理', ->
    opts = makeOptions()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      showPane(dom, 'servers')
      types = (option.value for option in doc.getElementById('profile-type').options)
      expect(types).to.deep.equal ['FixedProfile', 'PacProfile', 'SwitchProfile', 'VirtualProfile', 'RuleListProfile']
      doc.getElementById('profile-type').value = 'PacProfile'
      doc.getElementById('profile-type').dispatchEvent(new dom.window.Event('change', {bubbles: true}))
      expect(doc.getElementById('profile-fixed-fields').hidden).to.equal true
      expect(doc.getElementById('profile-pac-fields').hidden).to.equal false
      expect(doc.getElementById('profile-target-fields').hidden).to.equal true
      expect(doc.getElementById('profile-per-protocol').hidden).to.equal true
      expect(doc.getElementById('profile-auth-fields').hidden).to.equal true
      doc.getElementById('profile-name').value = 'pac-ui'
      doc.getElementById('profile-pac-url').value = 'https://example.com/proxy.pac'
      chooseColor(doc, '#007aff')
      doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> !!opts._options['+pac-ui']), 'PacProfile 未创建')
    .then ->
      raw = opts._options['+pac-ui']
      expect(raw.profileType).to.equal 'PacProfile'
      expect(raw.pacUrl).to.equal 'https://example.com/proxy.pac'
      expect(raw.color).to.equal '#007aff'
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('已添加 pac-ui') >= 0), 'PacProfile 保存未完成')
    .then ->
      doc.getElementById('profile-type').value = 'SwitchProfile'
      doc.getElementById('profile-type').dispatchEvent(new dom.window.Event('change', {bubbles: true}))
      expect(doc.getElementById('profile-fixed-fields').hidden).to.equal true
      expect(doc.getElementById('profile-pac-fields').hidden).to.equal true
      expect(doc.getElementById('profile-target-fields').hidden).to.equal false
      doc.getElementById('profile-name').value = 'sw-ui'
      doc.getElementById('profile-target').value = 'direct'
      doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts._options['+sw-ui']?.profileType == 'SwitchProfile'), 'SwitchProfile 未创建')
    .then ->
      expect(opts._options['+sw-ui'].defaultProfileName).to.equal 'direct'
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('已添加 sw-ui') >= 0), 'SwitchProfile 保存未完成')
    .then ->
      doc.getElementById('profile-type').value = 'VirtualProfile'
      doc.getElementById('profile-type').dispatchEvent(new dom.window.Event('change', {bubbles: true}))
      expect(doc.getElementById('profile-fixed-fields').hidden).to.equal true
      expect(doc.getElementById('profile-target-fields').hidden).to.equal false
      targetValues = (option.value for option in doc.getElementById('profile-target').options)
      expect(targetValues).to.include 'direct'
      expect(targetValues).to.include 'proxy'
      doc.getElementById('profile-name').value = 'virt-ui'
      doc.getElementById('profile-target').value = 'proxy'
      doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> !!opts._options['+virt-ui']), 'VirtualProfile 未创建')
    .then ->
      raw = opts._options['+virt-ui']
      expect(raw.profileType).to.equal 'VirtualProfile'
      expect(raw.defaultProfileName).to.equal 'proxy'
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('已添加 virt-ui') >= 0), 'VirtualProfile 保存未完成')
    .then ->
      items = (li.textContent for li in doc.querySelectorAll('#profile-list .profile-item'))
      expect(items.some((t) -> t.indexOf('virt-ui') >= 0 and t.indexOf('虚拟代理 → proxy') >= 0)).to.equal true
      expect(items.some((t) -> t.indexOf('sw-ui') >= 0 and t.indexOf('自动切换 · 兜底 direct') >= 0)).to.equal true
      waitFor((-> doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="virt-ui"]')), '虚拟代理未出现在列表')
    .then ->
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="virt-ui"]'))
      expect(doc.getElementById('profile-type').value).to.equal 'VirtualProfile'
      expect(doc.getElementById('profile-fixed-fields').hidden).to.equal true
      expect(doc.getElementById('profile-target-fields').hidden).to.equal false
      expect(doc.getElementById('profile-target').value).to.equal 'proxy'
      targetValues = (option.value for option in doc.getElementById('profile-target').options)
      expect(targetValues).to.not.include 'virt-ui'
      expect(targetValues).to.include 'direct'
      doc.getElementById('profile-target').value = 'direct'
      doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts._options['+virt-ui'].defaultProfileName == 'direct'), '虚拟代理目标未更新')
    .then ->
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('已更新 virt-ui') >= 0), '虚拟代理编辑未完成')
    .then ->
      showPane(dom, 'switch')
      waitFor((-> doc.getElementById('switch-profile').options.length > 0), '开关页未加载')
    .then ->
      opts_sw = (option.value for option in doc.getElementById('switch-profile').options)
      expect(opts_sw).to.include 'sw-ui'
      dom.window.close()

  describe 'options P1 设置/备份/位置（t4）', ->
    @timeout 8000

    it 'P1-ZO-07 常规设置：开关/自定义 CSS/快速切换排序/快捷键只读/优先级提示', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        waitFor((-> doc.getElementById('shortcut-list').textContent.indexOf('chrome://extensions/shortcuts') >= 0), '快捷键只读说明未渲染')
      .then ->
        showPane(dom, 'general')
        expect(doc.getElementById('rules-priority-note').textContent).to.contain '站点规则'
        expect(doc.getElementById('rules-priority-note').textContent).to.contain '自动切换'
        expect(doc.getElementById('rules-priority-note').textContent).to.contain '全局代理'
        expect(doc.getElementById('switch-priority-note').textContent).to.contain '站点规则'
        expect(doc.getElementById('switch-priority-note').textContent).to.contain '全局代理'
        expect(doc.getElementById('confirm-deletion').checked).to.equal true
        expect(doc.getElementById('revert-proxy-changes').checked).to.equal true
        expect(doc.getElementById('show-external-profile').checked).to.equal true
        doc.getElementById('confirm-deletion').checked = false
        doc.getElementById('confirm-deletion').dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        waitFor((-> opts._options['-confirmDeletion'] == false), 'confirmDeletion 未保存')
      .then ->
        doc.getElementById('revert-proxy-changes').checked = false
        doc.getElementById('revert-proxy-changes').dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        doc.getElementById('show-external-profile').checked = false
        doc.getElementById('show-external-profile').dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        waitFor((-> opts._options['-revertProxyChanges'] == false and opts._options['-showExternalProfile'] == false), '其他开关未保存')
      .then ->
        css = doc.getElementById('custom-css')
        css.value = 'body { color: red; }'
        css.dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        waitFor((-> opts._options['-customCss'] == 'body { color: red; }'), 'customCss 未保存')
      .then ->
        waitFor((-> doc.getElementById('custom-css-style') and doc.getElementById('custom-css-style').textContent == 'body { color: red; }'), '自定义 CSS 未应用到选项页')
        click(dom, doc.getElementById('custom-css-clear'))
        waitFor((-> opts._options['-customCss'] == ''), 'customCss 未清空')
      .then ->
        expect(doc.getElementById('custom-css').value).to.equal ''
        expect(doc.getElementById('custom-css-style').textContent).to.equal ''
        select = doc.getElementById('quick-switch-profiles')
        names = (option.value for option in select.options)
        expect(names).to.include 'proxy'
        expect(names).to.include 'direct'
        for option in select.options
          option.selected = option.value in ['system', 'proxy']
        select.dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        waitFor((-> (opts._options['-quickSwitchProfiles'] or []).join(',') == 'system,proxy'), '快捷切换多选未保存')
      .then ->
        select = doc.getElementById('quick-switch-profiles')
        click(dom, doc.getElementById('quick-switch-up'))
        waitFor((-> (opts._options['-quickSwitchProfiles'] or []).join(',') == 'proxy,system'), '快捷切换上移未保存')
      .then ->
        select = doc.getElementById('quick-switch-profiles')
        expect((option.value for option in select.options)[1]).to.equal 'proxy'
        dom.window.close()

    it 'P1-ZO-13 备份：导出含全部设置、导入恢复、下载/文件导入与分类提示', ->
      opts = makeOptions()
      opts._options['-confirmDeletion'] = false
      opts._options['-customCss'] = 'body { color: red; }'
      opts._options['-revertProxyChanges'] = false
      opts._options['-showExternalProfile'] = false
      opts._options['-quickSwitchProfiles'] = ['proxy']
      opts._options['-startupProfileName'] = 'proxy'
      opts._options.siteProxyEnabled = false
      opts._options.siteProxySubresourceEnabled = false
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      exported = null
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        waitFor((-> doc.getElementById('shortcut-list').textContent.length > 0), '常规设置未加载')
      .then ->
        showPane(dom, 'backup')
        click(dom, doc.getElementById('export-all'))
        waitFor((-> doc.getElementById('backup').value.length > 0), '未生成备份 JSON')
      .then ->
        exported = JSON.parse(doc.getElementById('backup').value)
        expect(exported['-confirmDeletion']).to.equal false
        expect(exported['-customCss']).to.equal 'body { color: red; }'
        expect(exported['-revertProxyChanges']).to.equal false
        expect(exported['-showExternalProfile']).to.equal false
        expect(exported['-quickSwitchProfiles']).to.deep.equal ['proxy']
        expect(exported['-startupProfileName']).to.equal 'proxy'
        expect(exported['-showResultProfileOnActionBadgeText']).to.equal false
        expect(exported.siteProxyEnabled).to.equal false
        expect(exported.siteProxySubresourceEnabled).to.equal false
        expect(exported.profiles.length).to.be.at.least 1
        opts._options['-confirmDeletion'] = true
        opts._options['-customCss'] = ''
        opts._options['-revertProxyChanges'] = true
        opts._options['-showExternalProfile'] = true
        opts._options['-quickSwitchProfiles'] = []
        opts._options['-startupProfileName'] = ''
        opts._options.siteProxyEnabled = true
        opts._options.siteProxySubresourceEnabled = true
        doc.getElementById('backup').value = JSON.stringify(exported)
        click(dom, doc.getElementById('import-all'))
        waitFor((-> opts._options['-confirmDeletion'] == false and opts._options['-customCss'] == 'body { color: red; }' and opts._options.siteProxyEnabled == false), '导入未恢复设置')
      .then ->
        waitFor((-> doc.getElementById('backup-msg').textContent.indexOf('导入完成') >= 0 and doc.getElementById('backup-msg').textContent.indexOf('设置') >= 0), '导入分类提示未显示')
        waitFor((-> doc.getElementById('confirm-deletion').checked == false and doc.getElementById('custom-css').value == 'body { color: red; }'), '导入后常规 UI 未刷新')
      .then ->
        doc.getElementById('backup').value = '{not json'
        click(dom, doc.getElementById('import-all'))
        waitFor((-> doc.getElementById('backup-msg').textContent.indexOf('格式错误') >= 0), '格式错误提示缺失')
      .then ->
        doc.getElementById('backup').value = JSON.stringify({siteProxyRules: [{site: 'partial.example.com', coverSubdomain: false, paths: [], profileName: 'proxy'}, {site: '', profileName: 'proxy'}]})
        click(dom, doc.getElementById('import-all'))
        waitFor((-> doc.getElementById('backup-msg').textContent.indexOf('新增 1 条规则') >= 0 and doc.getElementById('backup-msg').textContent.indexOf('跳过 1 条规则') >= 0 and doc.getElementById('backup-msg').textContent.indexOf('共跳过') >= 0), '部分跳过提示缺失')
      .then ->
        click(dom, doc.getElementById('download-backup'))
        expect(doc.getElementById('backup-file-msg').textContent).to.contain 'zeroomega-backup-'
        expect(doc.getElementById('backup-file-msg').textContent).to.contain '.json'
        fileJson = JSON.stringify({siteProxyRules: [{site: 'file.example.com', coverSubdomain: false, paths: [], profileName: 'proxy'}]})
        file = new dom.window.File([fileJson], 'backup.json', {type: 'application/json'})
        input = doc.getElementById('import-file')
        Object.defineProperty(input, 'files', {value: [file], configurable: true})
        input.dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        waitFor((-> opts.getSiteProxyRules().some((r) -> r.site == 'file.example.com')), '文件导入未生效')
      .then ->
        waitFor((-> doc.getElementById('backup-file-msg').textContent.indexOf('导入完成') >= 0 and doc.getElementById('backup-file-msg').textContent.indexOf('新增 1') >= 0), '文件导入提示缺失')
        expect(doc.getElementById('backup').value).to.contain 'file.example.com'
        dom.window.close()

    it 'P1-ZO-16 单情景模式导出/导入、PAC 与旧规则列表导出', ->
      opts = makeOptions()
      opts.addProfile({name: 'sw-export', profileType: 'SwitchProfile', defaultProfileName: 'proxy'}).then ->
        dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
        doc = dom.window.document
        waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
        .then ->
          waitFor((-> doc.getElementById('backup-profile-select').options.length > 0), '备份情景模式下拉未填充')
        .then ->
          showPane(dom, 'backup')
          doc.getElementById('backup-profile-select').value = 'proxy'
          click(dom, doc.getElementById('export-profile'))
          waitFor((-> doc.getElementById('profile-export-msg').textContent.indexOf('已导出情景模式') >= 0), '单 profile 导出未完成')
        .then ->
          data = JSON.parse(doc.getElementById('backup').value)
          expect(data.name).to.equal 'proxy'
          expect(data.profileType).to.equal 'FixedProfile'
          expect(data.fallbackProxy).to.deep.equal {scheme: 'http', host: '1.2.3.4', port: 8080}
          expect(data).to.not.have.property 'revision'
          expect(data).to.not.have.property 'builtin'
          showPane(dom, 'servers')
          waitFor((-> doc.querySelector('#profile-list button[data-action="export-profile"][data-name="proxy"]')), '列表导出按钮缺失')
        .then ->
          click(dom, doc.querySelector('#profile-list button[data-action="export-profile"][data-name="proxy"]'))
          waitFor((-> doc.getElementById('profile-export-msg').textContent.indexOf('“proxy”') >= 0 and doc.getElementById('backup').value.indexOf('1.2.3.4') >= 0), '列表导出未生效')
          showPane(dom, 'backup')
          doc.getElementById('backup-profile-select').value = 'proxy'
          click(dom, doc.getElementById('export-pac'))
          waitFor((-> doc.getElementById('profile-export-msg').textContent.indexOf('PAC') >= 0), 'PAC 导出未完成')
        .then ->
          expect(doc.getElementById('backup').value).to.contain 'FindProxyForURL'
          doc.getElementById('backup-profile-select').value = 'sw-export'
          click(dom, doc.getElementById('export-rulelist'))
          waitFor((-> doc.getElementById('backup').value.indexOf('[SwitchyOmega Conditions]') >= 0), '规则列表导出未完成')
        .then ->
          expect(doc.getElementById('profile-export-msg').textContent).to.contain '旧规则列表'
          doc.getElementById('backup-profile-select').value = 'proxy'
          click(dom, doc.getElementById('export-rulelist'))
          waitFor((-> doc.getElementById('profile-export-msg').textContent.indexOf('不支持导出规则列表') >= 0), '不支持类型的提示缺失')
        .then ->
          doc.getElementById('profile-import-text').value = JSON.stringify {name: 'pasted-ui', profileType: 'FixedProfile', fallbackProxy: {scheme: 'http', host: '5.6.7.8', port: 3128}}
          click(dom, doc.getElementById('import-profile'))
          waitFor((-> !!opts._options['+pasted-ui']), '粘贴导入未新增 profile')
        .then ->
          expect(opts._options['+pasted-ui'].fallbackProxy.host).to.equal '5.6.7.8'
          waitFor((-> doc.getElementById('profile-import-msg').textContent.indexOf('已新增情景模式「pasted-ui」') >= 0), '导入成功提示缺失')
        .then ->
          waitFor((-> doc.getElementById('backup-profile-select').options.length >= 3 and doc.querySelector('#profile-list button[data-action="export-profile"][data-name="pasted-ui"]') != null), '导入后未刷新 profile 列表')
          click(dom, doc.getElementById('import-profile'))
          waitFor((-> doc.getElementById('profile-import-msg').textContent.indexOf('同名情景模式已存在') >= 0), '重名提示缺失')
        .then ->
          doc.getElementById('profile-import-text').value = '{bad json'
          click(dom, doc.getElementById('import-profile'))
          waitFor((-> doc.getElementById('profile-import-msg').textContent.indexOf('格式错误') >= 0), '单 profile 格式错误提示缺失')
          dom.window.close()

    it 'P1-ZO-17 关于页 GPL-3.0/上游/能力边界 6 条/已知限制 17 条/导航 8 项；输入框可一键清除', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        expect(doc.querySelectorAll('.nav-item').length).to.equal 8
        showPane(dom, 'about')
        aboutText = doc.getElementById('pane-about').textContent
        expect(aboutText).to.contain 'GPL-3.0'
        expect(aboutText).to.contain 'GeoSpoof'
        expect(aboutText).to.contain 'github.com/zero-peak/ZeroOmega'
        expect(doc.querySelectorAll('#about-boundaries li').length).to.equal 6
        expect(doc.querySelectorAll('#about-limitations li').length).to.equal 17
        expect(doc.querySelector('#pane-about a[href*="zero-peak/ZeroOmega"]')).to.not.equal null
        dialog = dom.window.OmegaOptionsText.dialog
        for key in ['dialog_deleteProfile', 'dialog_deleteProfileWithRules', 'dialog_deleteRule', 'dialog_deleteSwitchRule', 'dialog_removeFavorite']
          expect(dialog[key]).to.be.a 'string'
          expect(dialog[key].length).to.be.greaterThan 0
        showPane(dom, 'rules')
        site = doc.getElementById('site')
        site.value = 'Example.COM'
        site.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        expect(doc.querySelector('.clear-btn[data-clear="site"]').hidden).to.equal false
        click(dom, doc.querySelector('.clear-btn[data-clear="site"]'))
        expect(site.value).to.equal ''
        expect(doc.querySelector('.clear-btn[data-clear="site"]').hidden).to.equal true
        search = doc.getElementById('search')
        search.value = 'abc'
        search.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        expect(doc.querySelector('.clear-btn[data-clear="search"]').hidden).to.equal false
        click(dom, doc.querySelector('.clear-btn[data-clear="search"]'))
        expect(search.value).to.equal ''
        expect(doc.querySelector('.clear-btn[data-clear="search"]').hidden).to.equal true
        showPane(dom, 'servers')
        host = doc.getElementById('profile-host')
        host.value = '127.0.0.1'
        host.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        expect(doc.querySelector('.clear-btn[data-clear="profile-host"]').hidden).to.equal false
        click(dom, doc.querySelector('.clear-btn[data-clear="profile-host"]'))
        expect(host.value).to.equal ''
        expect(doc.querySelector('.clear-btn[data-clear="profile-host"]').hidden).to.equal true
        dom.window.close()

    it 'P1-GEO-12 坐标粘贴解析与三态分类，仅监听 paste 且不读取剪贴板权限', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      coords = dom.window.OmegaCoords
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        expect(coords).to.be.an 'object'
        p = coords.parseCoordinates('40.7128, -74.0060')
        expect(p.latitude).to.be.closeTo 40.7128, 1e-6
        expect(p.longitude).to.be.closeTo -74.0060, 1e-6
        p = coords.parseCoordinates('40.7128 -74.0060')
        expect(p.latitude).to.be.closeTo 40.7128, 1e-6
        expect(p.longitude).to.be.closeTo -74.0060, 1e-6
        p = coords.parseCoordinates('40°42′46″N 74°00′21″W')
        expect(p.latitude).to.be.closeTo 40.7128, 0.001
        expect(p.longitude).to.be.closeTo -74.0060, 0.001
        p = coords.parseCoordinates('40.7128N 74.0060W')
        expect(p.latitude).to.be.closeTo 40.7128, 1e-6
        expect(p.longitude).to.be.closeTo -74.0060, 1e-6
        p = coords.parseCoordinates('N 40.7128 W 74.0060')
        expect(p.latitude).to.be.closeTo 40.7128, 1e-6
        expect(p.longitude).to.be.closeTo -74.0060, 1e-6
        p = coords.parseCoordinates('33.8688S 151.2093E')
        expect(p.latitude).to.be.closeTo -33.8688, 1e-6
        expect(p.longitude).to.be.closeTo 151.2093, 1e-6
        p = coords.parseCoordinates('dr5reg')
        expect(p.latitude).to.be.closeTo 40.71, 0.1
        expect(p.longitude).to.be.closeTo -74.0, 0.1
        expect(coords.decodeGeohash('dr5reg')).to.not.equal null
        expect(coords.decodeGeohash('abc')).to.equal null
        expect(coords.decodeGeohash('!!!!!')).to.equal null
        expect(coords.parseCoordinates('1,2,3')).to.equal null
        expect(coords.parseCoordinates('95, 10')).to.equal null
        expect(coords.parseCoordinates('10, 181')).to.equal null
        expect(coords.parseCoordinates('40°75′N 74°0′W')).to.equal null
        expect(coords.classifyCoordinatePaste('40.7128, -74.0060').kind).to.equal 'fill'
        expect(coords.classifyCoordinatePaste('hello').kind).to.equal 'passthrough'
        expect(coords.classifyCoordinatePaste('').kind).to.equal 'passthrough'
        bad = coords.classifyCoordinatePaste('1,2,3')
        expect(bad.kind).to.equal 'error'
        expect(bad.message).to.be.a 'string'
        expect(coords.classifyCoordinatePaste('95, 10').kind).to.equal 'error'
        expect(coords.classifyCoordinatePaste('dr5reg').kind).to.equal 'fill'
        firePaste = (input, text) ->
          event = new dom.window.Event('paste', {bubbles: true, cancelable: true})
          Object.defineProperty event, 'clipboardData', {value: {getData: (type) -> if type in ['text/plain', 'text'] then text else ''}}
          input.dispatchEvent event
          event
        lat = doc.getElementById('geo-lat')
        lng = doc.getElementById('geo-lng')
        hint = doc.getElementById('coordsPasteHint')
        ev = firePaste(lat, '35.6762, 139.6503')
        expect(ev.defaultPrevented).to.equal true
        expect(lat.value).to.equal '35.676200'
        expect(lng.value).to.equal '139.650300'
        expect(hint.textContent).to.contain '已识别粘贴的坐标'
        expect(hint.getAttribute('data-state')).to.equal 'ok'
        expect(lat.validationMessage).to.equal ''
        ev2 = firePaste(lng, '1,2,3')
        expect(ev2.defaultPrevented).to.equal true
        expect(lat.validationMessage).to.contain '无法解析粘贴的坐标'
        expect(lng.validationMessage).to.contain '无法解析粘贴的坐标'
        expect(hint.getAttribute('data-state')).to.equal 'error'
        lat.value = '12'
        lat.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        lng.value = '34'
        lng.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        expect(lat.validationMessage).to.equal ''
        expect(lng.validationMessage).to.equal ''
        ev3 = firePaste(lat, 'hello')
        expect(ev3.defaultPrevented).to.equal false
        expect(lat.value).to.equal '12'
        lat.value = '95'
        lng.value = '10'
        click(dom, doc.getElementById('geo-save'))
        expect(doc.getElementById('geo-msg').textContent).to.contain '纬度必须是 -90 到 90'
        expect(lat.validationMessage).to.contain '纬度必须是 -90 到 90'
        source = readFile 'ui/options.js'
        expect(source).to.not.contain 'navigator.clipboard.readText'
        expect(source).to.not.contain 'clipboardRead'
        dom.window.close()

    it 'P1-GEO-13 收藏 UI：星标切换、收藏条、内联重命名、应用、删除确认与 8 条 aria 文案', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      confirmCalls = 0
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'location')
        texts = dom.window.OmegaOptionsText.favorites
        for key in ['favorites_rename', 'favorites_confirmRename', 'favorites_delete', 'favorites_atCapacity', 'favorites_chipActiveAriaLabel', 'favorites_optionsAriaLabel', 'favorites_starAriaLabelSave', 'favorites_starAriaLabelRemove']
          expect(texts[key]).to.be.a 'string'
          expect(texts[key].length).to.be.greaterThan 0
        expect(Object.keys(texts).length).to.equal 8
        waitFor((-> doc.getElementById('favorites-count').textContent == '0 / 50'), '收藏计数未初始化')
      .then ->
        lat = doc.getElementById('geo-lat')
        lng = doc.getElementById('geo-lng')
        star = doc.getElementById('favorite-star')
        expect(star.getAttribute('aria-pressed')).to.equal 'false'
        expect(star.getAttribute('aria-label')).to.equal dom.window.OmegaOptionsText.favorites.favorites_starAriaLabelSave
        lat.value = '35.6762'
        lng.value = '139.6503'
        lat.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        lng.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        click(dom, star)
        waitFor((-> opts.getFavorites().length == 1), '收藏未保存')
      .then ->
        waitFor((-> doc.querySelectorAll('#favorites-chips .fav-chip').length == 1), '收藏条未渲染')
        expect(doc.getElementById('favorites-msg').textContent).to.contain '已收藏当前位置'
        expect(doc.getElementById('favorites-count').textContent).to.equal '1 / 50'
        star = doc.getElementById('favorite-star')
        expect(star.getAttribute('aria-pressed')).to.equal 'true'
        expect(star.getAttribute('aria-label')).to.equal dom.window.OmegaOptionsText.favorites.favorites_starAriaLabelRemove
        expect(doc.getElementById('favorites-empty').hidden).to.equal true
        chip = doc.querySelector('#favorites-chips .fav-chip')
        expect(chip.querySelector('.fav-chip-label').textContent).to.contain '35.6762, 139.6503'
        expect(chip.querySelector('.fav-chip-options').getAttribute('aria-label')).to.equal dom.window.OmegaOptionsText.favorites.favorites_optionsAriaLabel
        expect(chip.querySelector('button[data-action="rename-favorite"]').getAttribute('aria-label')).to.equal '重命名收藏'
        expect(chip.querySelector('button[data-action="delete-favorite"]').getAttribute('aria-label')).to.equal '删除收藏'
        click(dom, chip.querySelector('button[data-action="rename-favorite"]'))
        waitFor((-> doc.querySelector('#favorites-chips .fav-rename-input')), '内联重命名输入框未出现')
      .then ->
        input = doc.querySelector('#favorites-chips .fav-rename-input')
        input.value = 'Tokyo'
        input.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        click(dom, doc.querySelector('#favorites-chips button[data-action="rename-confirm"]'))
        waitFor((-> opts.getFavorites()[0]?.label == 'Tokyo'), '重命名未保存')
      .then ->
        waitFor((-> doc.querySelector('#favorites-chips .fav-chip-label')?.textContent.indexOf('Tokyo') >= 0), '收藏条未显示新名称')
        expect(doc.getElementById('favorites-msg').textContent).to.contain '已重命名为：Tokyo'
        lat = doc.getElementById('geo-lat')
        lng = doc.getElementById('geo-lng')
        lat.value = '1.1'
        lng.value = '2.2'
        lat.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        lng.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        expect(doc.getElementById('favorite-star').getAttribute('aria-pressed')).to.equal 'false'
        click(dom, doc.querySelector('#favorites-chips .fav-chip-label'))
        waitFor((-> opts.getGeoSpoofConfig().lat == 35.6762 and opts.getGeoSpoofConfig().lng == 139.6503), '应用收藏未保存位置')
      .then ->
        waitFor((-> doc.getElementById('favorites-msg').textContent.indexOf('已应用收藏：Tokyo') >= 0), '应用收藏提示缺失')
        expect(doc.getElementById('favorite-star').getAttribute('aria-pressed')).to.equal 'true'
        click(dom, doc.getElementById('favorite-star'))
        waitFor((-> opts.getFavorites().length == 0), '取消收藏未生效')
      .then ->
        waitFor((-> doc.querySelectorAll('#favorites-chips .fav-chip').length == 0), '取消收藏后收藏条未清除')
        expect(doc.getElementById('favorites-empty').hidden).to.equal false
        expect(doc.getElementById('favorites-msg').textContent).to.contain '已取消收藏'
        lat = doc.getElementById('geo-lat')
        lng = doc.getElementById('geo-lng')
        lat.value = '10'
        lng.value = '20'
        lat.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        lng.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        click(dom, doc.getElementById('favorite-star'))
        waitFor((-> opts.getFavorites().length == 1), '第二条收藏未保存')
      .then ->
        waitFor((-> doc.querySelector('#favorites-chips button[data-action="delete-favorite"]')), '删除按钮未渲染')
        confirmCalls = 0
        dom.window.confirm = -> confirmCalls++; false
        click(dom, doc.querySelector('#favorites-chips button[data-action="delete-favorite"]'))
        expect(confirmCalls).to.equal 1
        expect(opts.getFavorites().length).to.equal 1
        showPane(dom, 'general')
        doc.getElementById('confirm-deletion').checked = false
        doc.getElementById('confirm-deletion').dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        waitFor((-> doc.getElementById('general-settings-msg').textContent.indexOf('已保存') >= 0 and opts._options['-confirmDeletion'] == false), '关闭删除确认未保存')
      .then ->
        showPane(dom, 'location')
        click(dom, doc.querySelector('#favorites-chips button[data-action="delete-favorite"]'))
        waitFor((-> opts.getFavorites().length == 0), '关闭确认后删除收藏未生效')
      .then ->
        expect(confirmCalls).to.equal 1
        dom.window.close()

    it 'P1-GEO-14 主题三态（data-theme + localStorage）、调试开关五档与切面聚焦标题', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      win = dom.window
      dom2 = null
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        waitFor((-> doc.getElementById('shortcut-list').textContent.length > 0), '常规设置未加载')
      .then ->
        theme = doc.getElementById('theme-select')
        expect((option.value for option in theme.options)).to.deep.equal ['system', 'light', 'dark']
        expect(theme.value).to.equal 'system'
        expect(doc.documentElement.getAttribute('data-theme')).to.equal 'light'
        theme.value = 'dark'
        theme.dispatchEvent(new win.Event('change', {bubbles: true}))
        expect(doc.documentElement.getAttribute('data-theme')).to.equal 'dark'
        expect(win.localStorage.getItem('zeroomega-theme')).to.equal 'dark'
        expect(doc.getElementById('appearance-msg').textContent).to.contain '深色'
        theme.value = 'light'
        theme.dispatchEvent(new win.Event('change', {bubbles: true}))
        expect(doc.documentElement.getAttribute('data-theme')).to.equal 'light'
        expect(win.localStorage.getItem('zeroomega-theme')).to.equal 'light'
        theme.value = 'system'
        theme.dispatchEvent(new win.Event('change', {bubbles: true}))
        expect(win.localStorage.getItem('zeroomega-theme')).to.equal 'system'
        expect(doc.documentElement.getAttribute('data-theme')).to.equal 'light'
        debug = doc.getElementById('debug-logging')
        field = doc.getElementById('verbosity-level-field')
        verbosity = doc.getElementById('verbosity-level')
        expect((option.value for option in verbosity.options)).to.deep.equal ['ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE']
        expect(debug.checked).to.equal false
        expect(field.hidden).to.equal true
        debug.checked = true
        debug.dispatchEvent(new win.Event('change', {bubbles: true}))
        expect(field.hidden).to.equal false
        expect(win.localStorage.getItem('zeroomega-debug-logging')).to.equal 'true'
        expect(win.OmegaDebug.logging).to.equal true
        expect(win.OmegaDebug.verbosity).to.equal 'INFO'
        verbosity.value = 'TRACE'
        verbosity.dispatchEvent(new win.Event('change', {bubbles: true}))
        expect(win.localStorage.getItem('zeroomega-verbosity-level')).to.equal 'TRACE'
        expect(win.OmegaDebug.verbosity).to.equal 'TRACE'
        debug.checked = false
        debug.dispatchEvent(new win.Event('change', {bubbles: true}))
        expect(field.hidden).to.equal true
        expect(win.OmegaDebug.logging).to.equal false
        showPane(dom, 'location')
        locHeading = doc.querySelector('#pane-location h2')
        expect(doc.activeElement).to.equal locHeading
        expect(locHeading.getAttribute('tabindex')).to.equal '-1'
        showPane(dom, 'about')
        expect(doc.activeElement).to.equal doc.querySelector('#pane-about h2')
        dom.window.close()
        # 系统为深色时，默认 system 主题应解析为 dark
        opts2 = makeOptions()
        dom2 = new JSDOM(readFile('ui/options.html'), {url: 'https://example.com/', runScripts: 'outside-only', pretendToBeVisual: true})
        dom2.window.matchMedia = -> {matches: true, addEventListener: (->), addListener: (->)}
        dom2.window.chrome = makeChrome(opts2, 'https://example.com/')
        dom2.window.confirm = -> true
        dom2.window.eval(readFile('ui/options.js'))
        dom2.window.document.dispatchEvent(new dom2.window.Event('DOMContentLoaded'))
        waitFor((-> dom2.window.document.documentElement.getAttribute('data-theme') == 'dark'), '系统深色时默认主题未解析为 dark')
      .then ->
        dom2.window.close()

describe 'options P2 引擎级时区（t13）', ->
  it 'P2-GEO-01 引擎级时区：按需申请 webNavigation、完整配置保存、帮助条不再提示与关闭恢复注入', ->
    opts = makeOptions()
    chrome = null
    dom = null
    perms = []
    opts.setGeoSpoofConfig({enabled: true, lat: 35.6762, lng: 139.6503, accuracy: 20, tzOffset: 9, scopeMode: 'all', scopeList: [], siteLocations: []})
    .then ->
      chrome = makeChrome(opts, 'https://example.com/')
      chrome.permissions =
        contains: (p, cb) -> perms.push('contains'); cb(false)
        request: (p, cb) -> perms.push('request:' + p.permissions.join(',')); cb(true)
        remove: (p, cb) -> perms.push('remove:' + p.permissions.join(',')); cb()
      dom = mount('ui/options.html', 'ui/options.js', chrome)
      doc = dom.window.document
      showPane(dom, 'signals')
      waitFor((-> doc.getElementById('geo-debugger-msg')?.textContent.indexOf('未启用') >= 0), '引擎级时区初始状态未渲染')
    .then ->
      doc = dom.window.document
      win = dom.window
      checkbox = doc.getElementById('geo-debugger-enabled')
      help = doc.getElementById('geo-debugger-help')
      msg = doc.getElementById('geo-debugger-msg')
      expect(checkbox).to.exist
      expect(checkbox.checked).to.equal false
      expect(help.hidden).to.equal false
      expect(msg.textContent).to.contain '引擎级时区未启用'
      expect(win.OmegaGeoSpoofDebuggerText.debuggerBannerHelp_text).to.be.a('string')
      expect(doc.getElementById('geo-debugger-help-link').getAttribute('href')).to.equal 'https://geospoof.com/engine-level-spoofing'
      # 开启：先 contains(false) -> request(webNavigation) 授权；保存完整配置（enabled/lat 不丢）。
      checkbox.checked = true
      checkbox.dispatchEvent(new win.Event('change', {bubbles: true}))
      waitFor((-> opts.getGeoSpoofConfig().debuggerModeEnabled == true), 'debuggerModeEnabled 未保存')
    .then ->
      doc = dom.window.document
      win = dom.window
      checkbox = doc.getElementById('geo-debugger-enabled')
      help = doc.getElementById('geo-debugger-help')
      msg = doc.getElementById('geo-debugger-msg')
      expect(perms).to.deep.equal ['contains', 'request:webNavigation']
      cfg = opts.getGeoSpoofConfig()
      expect(cfg.enabled).to.equal true
      expect(cfg.lat).to.equal 35.6762
      expect(cfg.tzOffset).to.equal 9
      expect(cfg.debuggerModeEnabled).to.equal true
      expect(help.hidden).to.equal false
      expect(msg.textContent).to.contain '已开启引擎级时区'
      expect(msg.textContent).to.not.contain '回退'
      # 不再提示：持久化 debuggerBannerHelpDismissed 并隐藏帮助条，不关闭引擎开关。
      click(dom, doc.getElementById('geo-debugger-help-dismiss'))
      waitFor((-> opts.getGeoSpoofConfig().debuggerBannerHelpDismissed == true), '帮助条关闭状态未保存')
    .then ->
      doc = dom.window.document
      win = dom.window
      expect(opts.getGeoSpoofConfig().debuggerModeEnabled).to.equal true
      expect(doc.getElementById('geo-debugger-help').hidden).to.equal true
      expect(doc.getElementById('geo-debugger-msg').textContent).to.contain '保持开启'
      # 关闭：保留位置伪装总开关，归还 webNavigation 可选权限，状态回到未启用文案。
      checkbox = doc.getElementById('geo-debugger-enabled')
      checkbox.checked = false
      checkbox.dispatchEvent(new win.Event('change', {bubbles: true}))
      waitFor((-> opts.getGeoSpoofConfig().debuggerModeEnabled == false), '关闭引擎级时区未保存')
    .then ->
      cfg = opts.getGeoSpoofConfig()
      expect(cfg.enabled).to.equal true
      expect(cfg.lat).to.equal 35.6762
      expect(cfg.debuggerModeEnabled).to.equal false
      expect(cfg.debuggerBannerHelpDismissed).to.equal true
      expect(perms).to.include 'remove:webNavigation'
      expect(dom.window.document.getElementById('geo-debugger-msg').textContent).to.contain '已关闭引擎级时区'
      dom.window.close()

describe 'options P2 PAC 脚本（t25）', ->
  paddrOf = (doc, name) ->
    for li in doc.querySelectorAll('#profile-list .profile-item')
      return li.querySelector('.paddr')?.textContent if li.querySelector('.pname')?.textContent == name
    ''

  it 'P2-ZO-01 新建 PacProfile 可同时保存 pacUrl 与本地 pacScript（含前端拦截）', ->
    opts = makeOptions()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    win = dom.window
    showPane(dom, 'servers')
    waitFor((-> doc.getElementById('profile-type')?.options.length == 5), '情景模式类型未初始化')
    .then ->
      type = doc.getElementById('profile-type')
      type.value = 'PacProfile'
      type.dispatchEvent(new win.Event('change', {bubbles: true}))
      expect(doc.getElementById('profile-pac-fields').hidden).to.equal false
      expect(doc.getElementById('profile-pac-note').textContent).to.contain 'file://'
      expect(doc.getElementById('profile-pac-update').disabled).to.equal true
      doc.getElementById('profile-name').value = 'pac-script-ui'
      doc.getElementById('profile-pac-url').value = 'https://example.com/proxy.pac'
      doc.getElementById('profile-pac-script').value = 'function FindProxyForURL(url, host) { return "DIRECT"; }'
      doc.getElementById('profile-form').dispatchEvent(new win.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('已添加 pac-script-ui') >= 0), '保存成功提示缺失')
    .then ->
      saved = opts._options['+pac-script-ui']
      expect(saved.profileType).to.equal 'PacProfile'
      expect(saved.pacUrl).to.equal 'https://example.com/proxy.pac'
      expect(saved.pacScript).to.contain 'FindProxyForURL'
      expect(doc.getElementById('profile-type').value).to.equal 'FixedProfile'
      expect(doc.getElementById('profile-pac-script').value).to.equal ''
      # 仅本地脚本（空 URL）也允许保存
      type = doc.getElementById('profile-type')
      type.value = 'PacProfile'
      type.dispatchEvent(new win.Event('change', {bubbles: true}))
      doc.getElementById('profile-name').value = 'pac-local-ui'
      doc.getElementById('profile-pac-url').value = ''
      doc.getElementById('profile-pac-script').value = 'function FindProxyForURL(){return "PROXY 1.2.3.4:8080";}'
      doc.getElementById('profile-form').dispatchEvent(new win.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts._options['+pac-local-ui']?.pacScript?.indexOf('1.2.3.4') >= 0), '纯本地脚本 PAC 未保存')
    .then ->
      expect(opts._options['+pac-local-ui'].pacUrl).to.equal ''
      # 空 URL + 空脚本：前端拦截
      type = doc.getElementById('profile-type')
      type.value = 'PacProfile'
      type.dispatchEvent(new win.Event('change', {bubbles: true}))
      doc.getElementById('profile-name').value = 'pac-empty-ui'
      doc.getElementById('profile-pac-url').value = ''
      doc.getElementById('profile-pac-script').value = '   '
      doc.getElementById('profile-form').dispatchEvent(new win.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('不能同时为空') >= 0), '空 PAC 未被拦截')
    .then ->
      expect(opts._options['+pac-empty-ui']).to.equal undefined
      # file:// 地址：前端拦截并提示
      doc.getElementById('profile-name').value = 'pac-file-ui'
      doc.getElementById('profile-pac-url').value = 'file:///tmp/proxy.pac'
      doc.getElementById('profile-pac-script').value = ''
      doc.getElementById('profile-form').dispatchEvent(new win.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('file://') >= 0), 'file:// PAC 未提示')
    .then ->
      expect(opts._options['+pac-file-ui']).to.equal undefined
      dom.window.close()

  it 'P2-ZO-01 编辑已有 PacProfile 保存 pacUrl/pacScript，并在列表展示地址', ->
    opts = makeOptions()
    opts._options['+pac-edit'] =
      name: 'pac-edit'
      profileType: 'PacProfile'
      pacUrl: 'https://old.example/p.pac'
      pacScript: 'function FindProxyForURL(){return "DIRECT";}'
      revision: 'r1'
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    win = dom.window
    showPane(dom, 'servers')
    waitFor((-> doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="pac-edit"]')), 'PAC 编辑按钮未渲染')
    .then ->
      item = null
      for li in doc.querySelectorAll('#profile-list .profile-item')
        item = li if li.querySelector('.pname').textContent == 'pac-edit'
      expect(item).to.exist
      expect(item.querySelector('.paddr').textContent).to.contain 'https://old.example/p.pac'
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="pac-edit"]'))
      waitFor((-> doc.getElementById('profile-pac-script').value.indexOf('DIRECT') >= 0), '编辑未回填 PAC 脚本')
    .then ->
      expect(doc.getElementById('profile-pac-url').value).to.equal 'https://old.example/p.pac'
      expect(doc.getElementById('profile-pac-update').disabled).to.equal false
      doc.getElementById('profile-pac-url').value = 'https://new.example/p.pac'
      doc.getElementById('profile-pac-script').value = 'function FindProxyForURL(){return "PROXY 9.9.9.9:80";}'
      doc.getElementById('profile-form').dispatchEvent(new win.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> opts._options['+pac-edit']?.pacUrl == 'https://new.example/p.pac'), '编辑 Pac 未保存地址')
    .then ->
      saved = opts._options['+pac-edit']
      expect(saved.pacScript).to.contain '9.9.9.9'
      expect(doc.getElementById('profile-msg').textContent).to.contain '已更新 pac-edit'
      waitFor((-> paddrOf(doc, 'pac-edit').indexOf('https://new.example/p.pac') >= 0), '列表未展示新 PAC 地址')
    .then ->
      dom.window.close()

  it 'P2-ZO-01 立即更新：下载成功替换 pacScript 并刷新表单', ->
    opts = makeOptions()
    opts._options['+pac-dl'] =
      name: 'pac-dl'
      profileType: 'PacProfile'
      pacUrl: 'https://dl.example/p.pac'
      pacScript: 'function FindProxyForURL(){return "DIRECT";}'
      revision: 'r1'
    remote = 'function FindProxyForURL(url, host) { return "PROXY 5.6.7.8:3128"; }'
    fetches = []
    opts.fetchUrl = (url, headers, bypass, hints) ->
      fetches.push({url: url, bypass: bypass})
      Promise.resolve remote
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    showPane(dom, 'servers')
    waitFor((-> doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="pac-dl"]')), 'PAC 编辑按钮未渲染')
    .then ->
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="pac-dl"]'))
      waitFor((-> doc.getElementById('profile-pac-script').value.indexOf('DIRECT') >= 0), '编辑未回填 PAC 脚本')
    .then ->
      click(dom, doc.getElementById('profile-pac-update'))
      waitFor((-> opts._options['+pac-dl']?.pacScript?.indexOf('5.6.7.8') >= 0), '立即更新未写回新脚本', 5000)
    .then ->
      expect(fetches.length).to.equal 1
      expect(fetches[0].url).to.equal 'https://dl.example/p.pac'
      expect(fetches[0].bypass).to.equal true
      expect(doc.getElementById('profile-pac-script').value).to.contain '5.6.7.8'
      expect(doc.getElementById('profile-pac-msg').textContent).to.contain '已更新 pac-dl 的 PAC 脚本'
      dom.window.close()

  it 'P2-ZO-01 立即更新失败：404 显示分类且旧脚本/sha256/revision 不变', ->
    opts = makeOptions()
    oldScript = 'function FindProxyForURL(){return "DIRECT";}'
    opts._options['+pac-404'] =
      name: 'pac-404'
      profileType: 'PacProfile'
      pacUrl: 'https://dl.example/missing.pac'
      pacScript: oldScript
      sha256: 'oldhash'
      revision: 'r1'
    opts.fetchUrl = ->
      error = new Error('404 Not Found')
      error.name = 'HttpNotFoundError'
      Promise.reject error
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    showPane(dom, 'servers')
    waitFor((-> doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="pac-404"]')), 'PAC 编辑按钮未渲染')
    .then ->
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="pac-404"]'))
      waitFor((-> doc.getElementById('profile-pac-script').value.indexOf('DIRECT') >= 0), '编辑未回填 PAC 脚本')
    .then ->
      click(dom, doc.getElementById('profile-pac-update'))
      waitFor((-> doc.getElementById('profile-pac-msg').textContent.indexOf('profileDownloadError_HttpNotFoundError') >= 0 and doc.getElementById('profile-pac-update').disabled == false), '404 错误分类未显示', 5000)
    .then ->
      saved = opts._options['+pac-404']
      expect(saved.pacScript).to.equal oldScript
      expect(saved.sha256).to.equal 'oldhash'
      expect(saved.revision).to.equal 'r1'
      expect(doc.getElementById('profile-pac-msg').textContent).to.contain '已保留原有 PAC 脚本'
      expect(doc.getElementById('profile-pac-script').value).to.equal oldScript
      dom.window.close()

  it 'P2-ZO-01 立即更新失败：网络错误归类为 profileDownloadError_NetworkError', ->
    opts = makeOptions()
    opts._options['+pac-net'] =
      name: 'pac-net'
      profileType: 'PacProfile'
      pacUrl: 'https://dl.example/net.pac'
      pacScript: 'function FindProxyForURL(){return "DIRECT";}'
      revision: 'r1'
    opts.fetchUrl = ->
      error = new Error('Failed to fetch')
      error.name = 'NetworkError'
      Promise.reject error
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    showPane(dom, 'servers')
    waitFor((-> doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="pac-net"]')), 'PAC 编辑按钮未渲染')
    .then ->
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="pac-net"]'))
      waitFor((-> doc.getElementById('profile-pac-script').value.indexOf('DIRECT') >= 0), '编辑未回填 PAC 脚本')
    .then ->
      click(dom, doc.getElementById('profile-pac-update'))
      waitFor((-> doc.getElementById('profile-pac-msg').textContent.indexOf('profileDownloadError_NetworkError') >= 0), '网络错误分类未显示', 5000)
    .then ->
      expect(doc.getElementById('profile-pac-msg').textContent).to.contain '网络不可用或连接失败'
      expect(opts._options['+pac-net'].pacScript).to.contain 'DIRECT'
      dom.window.close()


  describe 'options P3 每站点位置编辑器 / 告警 / details / onboarding（t22）', ->
    eachSeries = (items, fn) ->
      items.reduce ((promise, item) -> promise.then -> fn(item)), Promise.resolve()

    mountWithDialogSpy = (opts, seedOnboarding) ->
      dom = new JSDOM(readFile('ui/options.html'),
        url: 'https://example.com/news/1'
        runScripts: 'outside-only'
        pretendToBeVisual: true)
      win = dom.window
      doc = win.document
      win.chrome = makeChrome(opts, 'https://example.com/')
      win.confirm = -> true
      calls = {showModal: 0, close: 0}
      proto = win.HTMLDialogElement?.prototype
      if proto
        proto.showModal = ->
          calls.showModal += 1
          @setAttribute('open', '')
        proto.close = ->
          calls.close += 1
          @removeAttribute('open')
          @dispatchEvent(new win.Event('close'))
      if seedOnboarding?
        win.localStorage.setItem('zeroomega-onboarding', seedOnboarding)
      win.eval(readFile('ui/options.js'))
      doc.dispatchEvent(new win.Event('DOMContentLoaded'))
      {dom, win, doc, calls}

    it 'P3-GEO-06 可视化编辑器：Sites 多 chip + IANA 时区保存、列表/来源/状态、编辑、筛选、删除与文本同步', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'location')
        click(dom, doc.getElementById('site-loc-add'))
        expect(doc.getElementById('site-loc-editor').hidden).to.equal false
        input = doc.getElementById('site-loc-sites-input')
        input.value = 'twitch.tv, *.example.org'
        click(dom, doc.getElementById('site-loc-chip-add'))
        input.value = 'geosite:netflix@cn'
        click(dom, doc.getElementById('site-loc-chip-add'))
        input.value = 'list:https://example.com/list.txt'
        click(dom, doc.getElementById('site-loc-chip-add'))
        expect(doc.querySelectorAll('#site-loc-chips .site-loc-chip').length).to.equal 4
        expect(doc.getElementById('site-loc-sites-count').textContent).to.contain '4 / 10'
        doc.getElementById('site-loc-lat').value = '35.6762'
        doc.getElementById('site-loc-lng').value = '139.6503'
        doc.getElementById('site-loc-accuracy').value = '20'
        doc.getElementById('site-loc-tz-offset').value = '9'
        doc.getElementById('site-loc-timezone').value = 'Asia/Tokyo'
        doc.getElementById('site-loc-label').value = 'Tokyo office'
        click(dom, doc.getElementById('site-loc-save'))
        waitFor((-> opts.getGeoSpoofConfig().siteLocations.length == 1), '每站点位置未保存')
      .then ->
        cfg = opts.getGeoSpoofConfig()
        loc = cfg.siteLocations[0]
        expect(loc.patterns).to.deep.equal ['twitch.tv', '*.example.org', 'geosite:netflix@cn', 'list:https://example.com/list.txt']
        expect(loc.lat).to.equal 35.6762
        expect(loc.lng).to.equal 139.6503
        expect(loc.accuracy).to.equal 20
        expect(loc.tzOffset).to.equal 9
        expect(loc.timezone).to.equal 'Asia/Tokyo'
        expect(loc.label).to.equal 'Tokyo office'
        expect(doc.getElementById('site-loc-editor').hidden).to.equal true
        expect(doc.getElementById('geo-site-locations').value).to.contain '| Asia/Tokyo'
        rows = doc.querySelectorAll('#site-loc-list .site-loc-row')
        expect(rows.length).to.equal 1
        expect(rows[0].getAttribute('data-source')).to.equal 'srcEntry'
        expect(rows[0].getAttribute('data-status')).to.equal 'notUsed'
        expect(rows[0].querySelector('.site-loc-pattern').textContent).to.equal 'twitch.tv'
        expect(rows[0].querySelector('.site-loc-location').textContent).to.contain 'Tokyo office'
        expect(rows[0].querySelector('.site-loc-location').textContent).to.contain 'Asia/Tokyo'
        expect(doc.getElementById('site-loc-main-source').textContent).to.equal '主位置'
        doc.getElementById('geo-enabled').checked = true
        doc.getElementById('geo-lat').value = '35.6762'
        doc.getElementById('geo-lng').value = '139.6503'
        doc.getElementById('geo-timezone').value = '9'
        click(dom, doc.getElementById('geo-save'))
        waitFor((-> opts.getGeoSpoofConfig().enabled == true), '主位置未保存')
      .then ->
        rows = doc.querySelectorAll('#site-loc-list .site-loc-row')
        expect(rows[0].getAttribute('data-status')).to.equal 'statusSite'
        expect(rows[0].querySelector('.site-loc-status').textContent).to.equal '已生效'
        expect(doc.getElementById('site-loc-main-status').getAttribute('data-status-key')).to.equal 'statusSite'
        click(dom, rows[0].querySelector('button[data-action="edit-site-loc"]'))
        expect(doc.getElementById('site-loc-editor').hidden).to.equal false
        expect(doc.getElementById('site-loc-timezone').value).to.equal 'Asia/Tokyo'
        expect(doc.getElementById('site-loc-editor-title').textContent).to.contain 'Tokyo office'
        doc.getElementById('site-loc-label').value = 'Tokyo 2'
        click(dom, doc.getElementById('site-loc-save'))
        waitFor((-> opts.getGeoSpoofConfig().siteLocations[0].label == 'Tokyo 2'), '编辑未保存')
      .then ->
        cfg = opts.getGeoSpoofConfig()
        expect(cfg.siteLocations.length).to.equal 1
        expect(cfg.siteLocations[0].patterns).to.deep.equal ['twitch.tv', '*.example.org', 'geosite:netflix@cn', 'list:https://example.com/list.txt']
        expect(cfg.siteLocations[0].timezone).to.equal 'Asia/Tokyo'
        expect(doc.getElementById('site-loc-list').textContent).to.contain 'Tokyo 2'
        filter = doc.getElementById('site-loc-filter')
        filter.value = 'unused'
        filter.dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        expect(doc.querySelectorAll('#site-loc-list .site-loc-row').length).to.equal 0
        expect(doc.getElementById('site-loc-empty').hidden).to.equal false
        expect(doc.getElementById('site-loc-empty').textContent).to.contain '当前筛选没有匹配'
        filter.value = 'active'
        filter.dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        expect(doc.querySelectorAll('#site-loc-list .site-loc-row').length).to.equal 1
        filter.value = 'all'
        filter.dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        click(dom, doc.querySelector('#site-loc-list button[data-action="delete-site-loc"]'))
        waitFor((-> opts.getGeoSpoofConfig().siteLocations.length == 0), '删除未生效')
      .then ->
        expect(doc.getElementById('geo-site-locations').value).to.equal ''
        expect(doc.querySelectorAll('#site-loc-list .site-loc-row').length).to.equal 0
        expect(doc.getElementById('site-loc-empty').hidden).to.equal false
        expect(doc.getElementById('site-loc-list-status').textContent).to.contain '已删除站点位置'
        dom.window.close()

    it 'P3-GEO-06 错误码：TOO_MANY_PATTERNS / INVALID_LOCATION / INVALID_PATTERN / PATTERN_IN_USE（ownerId）与 8 码映射', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      win = dom.window
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'location')
        click(dom, doc.getElementById('site-loc-add'))
        input = doc.getElementById('site-loc-sites-input')
        input.value = 's1.test, s2.test, s3.test, s4.test, s5.test, s6.test, s7.test, s8.test, s9.test, s10.test'
        click(dom, doc.getElementById('site-loc-chip-add'))
        expect(doc.querySelectorAll('#site-loc-chips .site-loc-chip').length).to.equal 10
        input.value = 's11.test'
        click(dom, doc.getElementById('site-loc-chip-add'))
        expect(doc.querySelectorAll('#site-loc-chips .site-loc-chip').length).to.equal 10
        msg = doc.getElementById('site-loc-msg')
        expect(msg.getAttribute('data-code')).to.equal 'TOO_MANY_PATTERNS'
        expect(msg.textContent).to.contain '[TOO_MANY_PATTERNS]'
        click(dom, doc.getElementById('site-loc-save'))
        expect(msg.getAttribute('data-code')).to.equal 'INVALID_LOCATION'
        expect(msg.textContent).to.contain '[INVALID_LOCATION]'
        doc.getElementById('site-loc-lat').value = '35'
        doc.getElementById('site-loc-lng').value = '139'
        while doc.querySelector('#site-loc-chips button[data-action="remove-site-chip"]')
          click(dom, doc.querySelector('#site-loc-chips button[data-action="remove-site-chip"]'))
        input.value = 'bad host!!'
        click(dom, doc.getElementById('site-loc-chip-add'))
        click(dom, doc.getElementById('site-loc-save'))
        waitFor((-> msg.getAttribute('data-code') == 'INVALID_PATTERN'), 'INVALID_PATTERN 未显示')
      .then ->
        click(dom, doc.getElementById('site-loc-cancel'))
        click(dom, doc.getElementById('site-loc-add'))
        input = doc.getElementById('site-loc-sites-input')
        input.value = 'dup.example'
        click(dom, doc.getElementById('site-loc-chip-add'))
        doc.getElementById('site-loc-lat').value = '35.6762'
        doc.getElementById('site-loc-lng').value = '139.6503'
        click(dom, doc.getElementById('site-loc-save'))
        waitFor((-> opts.getGeoSpoofConfig().siteLocations.length == 1), '首条未保存')
      .then ->
        click(dom, doc.getElementById('site-loc-add'))
        input = doc.getElementById('site-loc-sites-input')
        input.value = 'dup.example'
        click(dom, doc.getElementById('site-loc-chip-add'))
        doc.getElementById('site-loc-lat').value = '48.8566'
        doc.getElementById('site-loc-lng').value = '2.3522'
        click(dom, doc.getElementById('site-loc-save'))
        msg = doc.getElementById('site-loc-msg')
        waitFor((-> msg.getAttribute('data-code') == 'PATTERN_IN_USE'), 'PATTERN_IN_USE 未显示')
      .then ->
        msg = doc.getElementById('site-loc-msg')
        expect(msg.textContent).to.contain '[PATTERN_IN_USE]'
        expect(msg.textContent).to.contain '占用条目：'
        expect(msg.getAttribute('data-owner-id').length).to.be.above 0
        codes = ['INVALID_PATTERN', 'PATTERN_IN_USE', 'AT_CAPACITY', 'TOO_MANY_PATTERNS', 'INVALID_LOCATION', 'TIMEZONE_UNAVAILABLE', 'STORAGE_ERROR', 'SUPERSEDED']
        eachSeries codes, (code) ->
          opts.saveSiteLocation = ->
            err = new Error('stub ' + code + ' ownerId: loc-7')
            err.name = 'Error'
            err.code = code
            err.ownerId = 'loc-7'
            Promise.reject err
          click(dom, doc.getElementById('site-loc-save'))
          waitFor((-> msg.getAttribute('data-code') == code), "错误码 #{code} 未显示")
          .then ->
            expect(msg.textContent).to.contain "[#{code}]"
            if code == 'PATTERN_IN_USE'
              expect(msg.textContent).to.contain '占用条目：loc-7'
      .then -> dom.window.close()

    it 'P3-GEO-06 Location 字段复用城市搜索与 Favorites 选择', ->
      opts = makeOptions()
      opts._options['geoSpoof'] = {favorites: [{id: 'fav-1', latitude: 48.8566, longitude: 2.3522, label: 'Paris'}]}
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'location')
        click(dom, doc.getElementById('site-loc-add'))
        fav = doc.getElementById('site-loc-favorite')
        expect(fav.options.length).to.equal 2
        expect(fav.options[1].textContent).to.contain 'Paris'
        fav.value = 'fav-1'
        fav.dispatchEvent(new dom.window.Event('change', {bubbles: true}))
        expect(doc.getElementById('site-loc-lat').value).to.equal '48.856600'
        expect(doc.getElementById('site-loc-lng').value).to.equal '2.352200'
        expect(doc.getElementById('site-loc-label').value).to.equal 'Paris'
        dom.window.GeoSpoofSearch = {
          createClient: -> {search: (q) -> Promise.resolve([{name: 'Tokyo', displayName: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503}])}
          errorText: (err) -> String(err?.code or err?.message or '')
        }
        doc.getElementById('site-loc-search-input').value = 'Tokyo'
        click(dom, doc.getElementById('site-loc-search-btn'))
        waitFor((-> doc.querySelectorAll('#site-loc-search-results button[data-action="pick-site-loc-search"]').length == 1), '城市搜索结果未渲染')
      .then ->
        expect(doc.getElementById('site-loc-search-status').textContent).to.contain '找到 1 个结果'
        click(dom, doc.querySelector('#site-loc-search-results button[data-action="pick-site-loc-search"]'))
        expect(doc.getElementById('site-loc-lat').value).to.equal '35.676200'
        expect(doc.getElementById('site-loc-lng').value).to.equal '139.650300'
        expect(doc.getElementById('site-loc-label').value).to.equal 'Tokyo'
        expect(doc.getElementById('site-loc-search-status').textContent).to.contain '已填入坐标'
        dom.window.close()

    it 'P3-GEO-07 main 四项告警：无坐标 / 刷新 / 受限页面 / 注入警告按条件显示', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'location')
        expect(doc.querySelectorAll('#geo-warnings .geo-warning').length).to.equal 4
        expect(doc.getElementById('warning-no-location').hidden).to.equal true
        expect(doc.getElementById('warning-refresh').hidden).to.equal true
        expect(doc.getElementById('restricted-page-notice').hidden).to.equal false
        expect(doc.getElementById('injection-warning').hidden).to.equal true
        doc.getElementById('geo-enabled').checked = true
        doc.getElementById('geo-lat').value = '0'
        doc.getElementById('geo-lng').value = '0'
        click(dom, doc.getElementById('geo-save'))
        waitFor((-> opts.getGeoSpoofConfig().enabled == true), '启用未保存')
      .then ->
        expect(doc.getElementById('warning-no-location').hidden).to.equal false
        expect(doc.getElementById('warning-refresh').hidden).to.equal false
        expect(doc.getElementById('warning-no-location').textContent).to.contain '尚未设置位置坐标'
        doc.getElementById('geo-lat').value = '35.6762'
        doc.getElementById('geo-lng').value = '139.6503'
        click(dom, doc.getElementById('geo-save'))
        waitFor((-> opts.getGeoSpoofConfig().lat == 35.6762), '坐标未保存')
      .then ->
        expect(doc.getElementById('warning-no-location').hidden).to.equal true
        doc.getElementById('geo-scope-mode').value = 'allowlist'
        doc.getElementById('geo-scope-list').value = ''
        click(dom, doc.getElementById('geo-save'))
        waitFor((-> opts.getGeoSpoofConfig().scopeMode == 'allowlist'), '作用范围未保存')
      .then ->
        expect(doc.getElementById('injection-warning').hidden).to.equal false
        expect(doc.getElementById('injection-warning').textContent).to.contain '注入警告'
        doc.getElementById('geo-scope-list').value = 'example.com'
        click(dom, doc.getElementById('geo-save'))
        waitFor((-> opts.getGeoSpoofConfig().scopeList.length == 1), '名单未保存')
      .then ->
        expect(doc.getElementById('injection-warning').hidden).to.equal true
        dom.window.close()

    it 'P3-GEO-07 details 覆盖清单 8 组 71 项 + 状态随开关更新 + settings 三分组', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
      .then ->
        showPane(dom, 'signals')
        groups = doc.querySelectorAll('#geo-coverage-groups details.coverage-group')
        expect(groups.length).to.equal 8
        expect(doc.querySelectorAll('#geo-coverage-groups .coverage-items li').length).to.equal 71
        expect(doc.getElementById('geo-coverage-count').textContent).to.contain '71 / 71 项'
        total = 0
        for g in groups
          total += Number(g.getAttribute('data-count'))
          expect(g.querySelectorAll('.coverage-items li').length).to.be.above 0
        expect(total).to.equal 71
        expect(doc.getElementById('geo-coverage-status-geolocation').textContent).to.equal '总开关关闭'
        expect(doc.querySelectorAll('#geo-settings-groups .settings-group').length).to.equal 3
        expect(doc.getElementById('settings-group-what').textContent).to.contain 'What sites see'
        expect(doc.getElementById('settings-group-advanced').textContent).to.contain 'Advanced'
        expect(doc.getElementById('settings-group-general').textContent).to.contain 'General'
        showPane(dom, 'location')
        doc.getElementById('geo-enabled').checked = true
        doc.getElementById('geo-lat').value = '35.6762'
        doc.getElementById('geo-lng').value = '139.6503'
        click(dom, doc.getElementById('geo-save'))
        waitFor((-> opts.getGeoSpoofConfig().enabled == true), '启用未保存')
      .then ->
        expect(doc.getElementById('geo-coverage-status-geolocation').textContent).to.equal '已启用'
        expect(doc.getElementById('geo-coverage-status-geolocation').className).to.contain 'ok'
        expect(doc.getElementById('geo-coverage-status-locale').textContent).to.equal '语言未开启'
        expect(doc.getElementById('geo-coverage-status-webrtc').textContent).to.equal '未开启'
        showPane(dom, 'signals')
        doc.getElementById('locale-enabled').checked = true
        doc.getElementById('locale-value').value = 'ja-JP'
        doc.getElementById('webrtc-enabled').checked = true
        click(dom, doc.getElementById('signals-save'))
        waitFor((-> opts.getSignalSpoofConfig().localeEnabled == true), '信号未保存')
      .then ->
        expect(doc.getElementById('geo-coverage-status-locale').textContent).to.equal '已启用'
        expect(doc.getElementById('geo-coverage-status-webrtc').textContent).to.equal '已启用'
        expect(doc.getElementById('geo-coverage-status-workers').textContent).to.equal '已启用'
        dom.window.close()

    it 'P3-GEO-08 Onboarding：showModal 调用、三步切换、完成持久化、再次打开不弹', ->
      opts = makeOptions()
      m = mountWithDialogSpy(opts)
      waitFor((-> m.calls.showModal == 1), 'showModal 未被调用')
      .then ->
        dlg = m.doc.getElementById('onboarding-dialog')
        expect(m.calls.showModal).to.equal 1
        expect(dlg.hasAttribute('open')).to.equal true
        expect(m.doc.getElementById('onboarding-step-1').hidden).to.equal false
        expect(m.doc.getElementById('onboarding-step-2').hidden).to.equal true
        expect(m.doc.getElementById('onboarding-prev').hidden).to.equal true
        expect(m.doc.getElementById('onboarding-done').hidden).to.equal true
        click(m.dom, m.doc.getElementById('onboarding-next'))
        expect(m.doc.getElementById('onboarding-step-index').textContent).to.equal '2'
        expect(m.doc.getElementById('onboarding-step-2').hidden).to.equal false
        expect(m.doc.getElementById('onboarding-prev').hidden).to.equal false
        expect(m.doc.getElementById('onboarding-done').hidden).to.equal true
        click(m.dom, m.doc.getElementById('onboarding-next'))
        expect(m.doc.getElementById('onboarding-step-index').textContent).to.equal '3'
        expect(m.doc.getElementById('onboarding-step-3').hidden).to.equal false
        expect(m.doc.getElementById('onboarding-next').hidden).to.equal true
        expect(m.doc.getElementById('onboarding-done').hidden).to.equal false
        click(m.dom, m.doc.getElementById('onboarding-done'))
        expect(dlg.hasAttribute('open')).to.equal false
        expect(m.calls.close).to.equal 1
        saved = JSON.parse(m.win.localStorage.getItem('zeroomega-onboarding'))
        expect(saved.onboardingCompleted).to.equal true
        expect(saved.dismissed).to.equal true
        opts2 = makeOptions()
        m2 = mountWithDialogSpy(opts2, m.win.localStorage.getItem('zeroomega-onboarding'))
        waitFor((-> m2.doc.getElementById('geo-coverage-groups').children.length == 8), '第二次初始化未完成')
        .then ->
          new Promise (resolve) -> setTimeout(resolve, 120)
        .then ->
          expect(m2.calls.showModal).to.equal 0
          expect(m2.doc.getElementById('onboarding-dialog').hasAttribute('open')).to.equal false
          m2.dom.window.close()
          m.dom.window.close()

    it 'P3-GEO-08 Onboarding：跳过与 cancel（Escape 关闭）同样持久化为完成', ->
      opts = makeOptions()
      m = mountWithDialogSpy(opts)
      waitFor((-> m.calls.showModal == 1), 'showModal 未被调用')
      .then ->
        click(m.dom, m.doc.getElementById('onboarding-skip'))
        expect(m.doc.getElementById('onboarding-dialog').hasAttribute('open')).to.equal false
        saved = JSON.parse(m.win.localStorage.getItem('zeroomega-onboarding'))
        expect(saved.onboardingCompleted).to.equal true
        expect(saved.dismissed).to.equal true
        m.dom.window.close()
        opts2 = makeOptions()
        m2 = mountWithDialogSpy(opts2)
        waitFor((-> m2.calls.showModal == 1), '第二次 showModal 未被调用')
      .then -> m2 = null; null

    it 'P3-GEO-08 Onboarding：Escape（cancel 事件）关闭也持久化为完成且不再弹出', ->
      opts = makeOptions()
      m = mountWithDialogSpy(opts)
      waitFor((-> m.calls.showModal == 1), 'showModal 未被调用')
      .then ->
        ev = new m.win.Event('cancel', {cancelable: true})
        m.doc.getElementById('onboarding-dialog').dispatchEvent(ev)
        saved = JSON.parse(m.win.localStorage.getItem('zeroomega-onboarding'))
        expect(saved.onboardingCompleted).to.equal true
        expect(saved.dismissed).to.equal true
        m.dom.window.close()
        opts2 = makeOptions()
        m2 = mountWithDialogSpy(opts2, JSON.stringify(saved))
        waitFor((-> m2.doc.getElementById('geo-coverage-groups').children.length == 8), '第二次初始化未完成')
        .then ->
          new Promise (resolve) -> setTimeout(resolve, 120)
        .then ->
          expect(m2.calls.showModal).to.equal 0
          m2.dom.window.close()

describe 'options P3 订阅与同步（t26）', ->
  it 'P3-ZO-01 RuleListProfile 新建：格式/地址/规则/请求头落盘，空地址+空规则被拦截', ->
    opts = makeOptions()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    win = dom.window
    showPane(dom, 'servers')
    waitFor((-> doc.getElementById('profile-type')?.options.length == 5), '情景模式类型未初始化')
    .then ->
      type = doc.getElementById('profile-type')
      type.value = 'RuleListProfile'
      type.dispatchEvent(new win.Event('change', {bubbles: true}))
      expect(doc.getElementById('profile-rulelist-fields').hidden).to.equal false
      expect(doc.getElementById('profile-format').options.length).to.equal 3
      expect(doc.getElementById('profile-rulelist-update').disabled).to.equal true
      expect(doc.getElementById('profile-rulelist-note').textContent).to.contain 'file://'
      doc.getElementById('profile-name').value = 'rl-ui'
      doc.getElementById('profile-source-url').value = 'https://example.com/rules.txt'
      doc.getElementById('profile-format').value = 'AutoProxy'
      doc.getElementById('profile-rule-text').value = 'example.com PROXY 1.2.3.4:8080'
      doc.getElementById('profile-headers').value = 'Authorization: Bearer abc'
      doc.getElementById('profile-form').dispatchEvent(new win.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('已添加 rl-ui') >= 0), 'RuleList 保存提示缺失')
    .then ->
      saved = opts._options['+rl-ui']
      expect(saved.profileType).to.equal 'RuleListProfile'
      expect(saved.format).to.equal 'AutoProxy'
      expect(saved.sourceUrl).to.equal 'https://example.com/rules.txt'
      expect(saved.ruleList).to.contain '1.2.3.4'
      expect(saved.headers[0].name).to.equal 'Authorization'
      expect(saved.headers[0].value).to.equal 'Bearer abc'
      # 空地址 + 空规则：前端拦截
      type = doc.getElementById('profile-type')
      type.value = 'RuleListProfile'
      type.dispatchEvent(new win.Event('change', {bubbles: true}))
      doc.getElementById('profile-name').value = 'rl-empty'
      doc.getElementById('profile-source-url').value = ''
      doc.getElementById('profile-rule-text').value = '   '
      doc.getElementById('profile-form').dispatchEvent(new win.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('不能同时为空') >= 0), '空 RuleList 未被拦截')
    .then ->
      expect(opts._options['+rl-empty']).to.equal undefined
      # file:// 订阅地址：前端拦截
      doc.getElementById('profile-name').value = 'rl-file'
      doc.getElementById('profile-source-url').value = 'file:///tmp/rules.txt'
      doc.getElementById('profile-rule-text').value = ''
      doc.getElementById('profile-form').dispatchEvent(new win.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> doc.getElementById('profile-msg').textContent.indexOf('file://') >= 0), 'file:// 订阅未被拦截')
    .then ->
      expect(opts._options['+rl-file']).to.equal undefined
      dom.window.close()

  it 'P3-ZO-01 编辑 RuleListProfile 并「立即更新」：下载覆盖规则列表、失败保留旧值', ->
    opts = makeOptions()
    opts._options['+rl-edit'] =
      name: 'rl-edit'
      profileType: 'RuleListProfile'
      format: 'Switchy'
      sourceUrl: 'https://old.example/rules.txt'
      ruleList: 'example.com PROXY 1.1.1.1:80'
      matchProfileName: 'direct'
      defaultProfileName: 'direct'
      revision: 'r1'
      sha256: 'oldhash'
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    win = dom.window
    fetched = null
    showPane(dom, 'servers')
    waitFor((-> doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="rl-edit"]')), 'RuleList 编辑按钮未渲染')
    .then ->
      item = null
      for li in doc.querySelectorAll('#profile-list .profile-item')
        item = li if li.querySelector('.pname').textContent == 'rl-edit'
      expect(item.querySelector('.paddr').textContent).to.contain 'https://old.example/rules.txt'
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="rl-edit"]'))
      waitFor((-> doc.getElementById('profile-rule-text').value.indexOf('1.1.1.1') >= 0), '编辑未回填规则文本')
    .then ->
      expect(doc.getElementById('profile-source-url').value).to.equal 'https://old.example/rules.txt'
      expect(doc.getElementById('profile-format').value).to.equal 'Switchy'
      expect(doc.getElementById('profile-rulelist-update').disabled).to.equal false
      doc.getElementById('profile-rule-text').value = 'example.com PROXY 3.3.3.3:80'
      doc.getElementById('profile-form').dispatchEvent(new win.Event('submit', {bubbles: true, cancelable: true}))
      waitFor((-> (opts._options['+rl-edit']?.ruleList or '').indexOf('3.3.3.3') >= 0), '编辑 RuleList 未保存')
    .then ->
      expect(doc.getElementById('profile-msg').textContent).to.contain '已更新 rl-edit'
      # 保存后表单已重置，重新进入编辑态再点「立即更新」
      click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="rl-edit"]'))
      waitFor((-> doc.getElementById('profile-rulelist-update').disabled == false), '立即更新按钮未启用')
    .then ->
      # 立即更新：stub fetchUrl 返回新订阅内容
      fetched = []
      opts.fetchUrl = (url, headers, bypass, hints) ->
        fetched.push {url: url, headers: headers, bypass: bypass}
        Promise.resolve 'example.org PROXY 5.6.7.8:8080'
      click(dom, doc.getElementById('profile-rulelist-update'))
      waitFor((-> (opts._options['+rl-edit']?.ruleList or '').indexOf('5.6.7.8') >= 0), '立即更新未覆盖规则列表')
    .then ->
      expect(fetched.length).to.equal 1
      expect(fetched[0].url).to.equal 'https://old.example/rules.txt'
      expect(fetched[0].bypass).to.equal true
      expect(doc.getElementById('profile-rulelist-msg').textContent).to.contain '已更新 rl-edit 的规则列表'
      # 下载失败：保留旧规则列表并展示分类
      opts.fetchUrl = -> Promise.reject Object.assign(new Error('404 Not Found'), {name: 'HttpNotFoundError'})
      click(dom, doc.getElementById('profile-rulelist-update'))
      waitFor((-> doc.getElementById('profile-rulelist-msg').textContent.indexOf('profileDownloadError_HttpNotFoundError') >= 0), '下载失败未分类展示')
    .then ->
      expect(opts._options['+rl-edit'].ruleList).to.contain '5.6.7.8'
      expect(doc.getElementById('profile-rulelist-msg').textContent).to.contain '已保留原有规则列表'
      dom.window.close()

  it 'P3-ZO-02 同步区：状态四态、Gist/WebDAV payload 与冲突强制覆盖', ->
    opts = makeOptions()
    calls = []
    syncState = {syncOptions: 'pristine', syncBackendType: '', gistId: '', gistToken: '', syncUsername: '', lastGistCommit: ''}
    opts.getState = (keys) -> Promise.resolve syncState
    opts.setOptionsSync = (enabled, args) -> calls.push {enabled: enabled, args: args}; Promise.resolve()
    opts.resetOptionsSync = (args) -> calls.push {reset: args}; Promise.resolve()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    win = dom.window
    doc2 = null
    dom2 = null
    showPane(dom, 'backup')
    waitFor((-> doc.getElementById('sync-status')?.textContent.indexOf('未启用') >= 0), '同步状态未渲染')
    .then ->
      expect(doc.getElementById('sync-gist-fields').hidden).to.equal false
      expect(doc.getElementById('sync-webdav-fields').hidden).to.equal true
      doc.getElementById('sync-gist-id').value = 'gist-1'
      doc.getElementById('sync-gist-token').value = 'tok-1'
      click(dom, doc.getElementById('sync-enable'))
      waitFor((-> calls.length == 1), 'setOptionsSync 未被调用')
    .then ->
      expect(calls[0].enabled).to.equal true
      expect(calls[0].args.gistId).to.equal 'gist-1'
      expect(calls[0].args.gistToken).to.equal 'tok-1'
      expect(calls[0].args.syncBackendType).to.equal 'gist'
      # 切到 WebDAV：字段可见并提交 webdav payload
      backend = doc.getElementById('sync-backend')
      backend.value = 'webdav'
      backend.dispatchEvent(new win.Event('change', {bubbles: true}))
      expect(doc.getElementById('sync-gist-fields').hidden).to.equal true
      expect(doc.getElementById('sync-webdav-fields').hidden).to.equal false
      doc.getElementById('sync-webdav-uri').value = 'https://dav.example.com/omega/'
      doc.getElementById('sync-webdav-user').value = 'alice'
      doc.getElementById('sync-webdav-pass').value = 'secret'
      click(dom, doc.getElementById('sync-enable'))
      waitFor((-> calls.length == 2), 'WebDAV setOptionsSync 未被调用')
    .then ->
      expect(calls[1].args.gistId).to.equal 'https://dav.example.com/omega/'
      expect(calls[1].args.gistToken).to.equal 'secret'
      expect(calls[1].args.username).to.equal 'alice'
      expect(calls[1].args.syncBackendType).to.equal 'webdav'
      # 冲突态：重新挂载一份冲突状态，显示冲突文案与「强制以本机覆盖远端」
      dom.window.close()
      calls.length = 0
      opts2 = makeOptions()
      opts2.getState = -> Promise.resolve {syncOptions: 'conflict', syncBackendType: 'gist', gistId: 'gist-1', gistToken: 'tok-1', syncUsername: '', lastGistCommit: ''}
      opts2.setOptionsSync = (enabled, args) -> calls.push {enabled: enabled, args: args}; Promise.resolve()
      opts2.resetOptionsSync = (args) -> calls.push {reset: args}; Promise.resolve()
      dom2 = mount('ui/options.html', 'ui/options.js', makeChrome(opts2, 'https://example.com/'))
      doc2 = dom2.window.document
      showPane(dom2, 'backup')
      waitFor((-> doc2.getElementById('sync-status')?.textContent.indexOf('检测到冲突') >= 0), '冲突态未显示')
    .then ->
      expect(doc2.getElementById('sync-force').hidden).to.equal false
      click(dom2, doc2.getElementById('sync-force'))
      waitFor((-> calls.length >= 2), '强制覆盖未调用 reset+set')
    .then ->
      expect(calls[0].reset.gistId).to.equal 'gist-1'
      # reset 清空远端后状态回到 pristine，再以本机配置 init 推送（无需 force）
      expect(calls[1].enabled).to.equal true
      expect(calls[1].args.gistId).to.equal 'gist-1'
      expect(calls[1].args.syncBackendType).to.equal 'gist'
      dom2.window.close()

  it 'P3-ZO-02 同步区：关闭同步与重置同步二次确认', ->
    opts = makeOptions()
    calls = []
    opts.getState = -> Promise.resolve {syncOptions: 'sync', syncBackendType: 'gist', gistId: 'gist-9', gistToken: 'tok', syncUsername: '', lastGistCommit: 'c1'}
    opts.setOptionsSync = (enabled, args) -> calls.push {enabled: enabled, args: args}; Promise.resolve()
    opts.resetOptionsSync = (args) -> calls.push {reset: args}; Promise.resolve()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    showPane(dom, 'backup')
    waitFor((-> doc.getElementById('sync-status')?.textContent.indexOf('同步已启用') >= 0), '同步已启用状态未渲染')
    .then ->
      expect(doc.getElementById('sync-status').textContent).to.contain '最近提交 c1'
      click(dom, doc.getElementById('sync-disable'))
      waitFor((-> calls.length == 1), '关闭同步未调用')
    .then ->
      expect(calls[0].enabled).to.equal false
      click(dom, doc.getElementById('sync-reset'))
      waitFor((-> calls.length == 2), '重置同步未调用')
    .then ->
      expect(calls[1].reset.gistId).to.equal 'gist-9'
      expect(calls[1].reset.syncBackendType).to.equal 'gist'
      expect(doc.getElementById('sync-msg').textContent).to.contain '已重置同步'
      dom.window.close()

# ---- W1/B0：自动切换规则集导入 / 导出（t5，仅追加） ----
makeRuleSetOptions = ->
  opts = makeOptions()
  opts._options['+auto switch'] =
    name: 'auto switch'
    profileType: 'SwitchProfile'
    color: '#99dd99'
    rules: [{condition: {conditionType: 'HostWildcardCondition', pattern: '*.example.com'}, profileName: 'proxy'}]
    defaultProfileName: 'proxy'
  opts

openRuleSetPane = (dom, doc) ->
  showPane(dom, 'switch')
  waitFor((-> doc.getElementById('switch-profile').value == 'auto switch' and doc.querySelectorAll('#switch-rows tr').length >= 1), '自动切换规则集面板未就绪')

describe 'options W1/B0 自动切换规则集导入导出（t5）', ->
  @timeout 8000

  it 'W1-B0 导入 Switchy 文本：规则表出现对应行、计数与摘要刷新', ->
    opts = makeRuleSetOptions()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      openRuleSetPane(dom, doc)
    .then ->
      expect(doc.getElementById('switch-ruleset-card')).to.not.equal null
      expect(doc.getElementById('switch-ruleset-format').value).to.equal 'auto'
      expect(doc.getElementById('switch-ruleset-mode').value).to.equal 'merge'
      expect(doc.getElementById('switch-ruleset-invalid').value).to.equal 'strict'
      expect(doc.getElementById('switch-ruleset-default-target').value).to.equal 'proxy'
      expect(doc.getElementById('switch-ruleset-summary').hidden).to.equal true
      doc.getElementById('switch-ruleset-text').value = '*.one.test +proxy\n*.two.test proxy\n'
      click(dom, doc.getElementById('switch-ruleset-import'))
      waitFor((-> doc.querySelectorAll('#switch-rows tr').length == 3), '导入后规则表未出现对应行')
    .then ->
      rules = opts._options['+auto switch'].rules
      expect(rules.length).to.equal 3
      expect(rules[1].condition.pattern).to.equal '*.one.test'
      expect(rules[1].condition.conditionType).to.equal 'HostWildcardCondition'
      expect(rules[1].profileName).to.equal 'proxy'
      expect(rules[2].condition.pattern).to.equal '*.two.test'
      expect(rules[2].profileName).to.equal 'proxy'
      expect(doc.getElementById('switch-ruleset-summary').hidden).to.equal false
      expect(doc.getElementById('switch-ruleset-count-added').textContent).to.equal '2'
      expect(doc.getElementById('switch-ruleset-count-duplicates').textContent).to.equal '0'
      expect(doc.getElementById('switch-ruleset-count-skipped').textContent).to.equal '0'
      expect(doc.querySelectorAll('#switch-ruleset-errors li').length).to.equal 0
      expect(doc.getElementById('switch-ruleset-msg').textContent).to.contain '已导入 2 条规则'
      expect(doc.getElementById('switch-ruleset-msg').className).to.contain 'ok'
      expect(doc.getElementById('badge-switch').textContent).to.equal '3'
      dom.window.close()

  it 'W1-B0 目标代理下拉：规则行没有目标列时使用所选目标代理', ->
    opts = makeRuleSetOptions()
    opts._options['+backup'] =
      name: 'backup'
      profileType: 'FixedProfile'
      color: '#7ff0b2'
      fallbackProxy: {scheme: 'http', host: '3.3.3.3', port: 1080}
      bypassList: []
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      openRuleSetPane(dom, doc)
    .then ->
      target = doc.getElementById('switch-ruleset-default-target')
      names = (option.value for option in target.options)
      expect(names).to.include 'proxy'
      expect(names).to.include 'backup'
      target.value = 'backup'
      doc.getElementById('switch-ruleset-format').value = 'switchy'
      doc.getElementById('switch-ruleset-mode').value = 'merge'
      doc.getElementById('switch-ruleset-text').value = '*.fallback.test\n'
      click(dom, doc.getElementById('switch-ruleset-import'))
      waitFor((-> doc.querySelectorAll('#switch-rows tr').length == 2), '缺目标列的规则未导入')
    .then ->
      rules = opts._options['+auto switch'].rules
      expect(rules.length).to.equal 2
      expect(rules[1].condition.pattern).to.equal '*.fallback.test'
      expect(rules[1].profileName).to.equal 'backup'
      expect(doc.getElementById('switch-ruleset-msg').textContent).to.contain '已导入 1 条规则'
      dom.window.close()

  it 'W1-B0 严格模式遇到非法行：显示错误行号且规则不变', ->
    opts = makeRuleSetOptions()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      openRuleSetPane(dom, doc)
    .then ->
      doc.getElementById('switch-ruleset-text').value = '*.ok.test +proxy\nNopeCondition: x +proxy\n*.bad.test +ghost\n'
      click(dom, doc.getElementById('switch-ruleset-import'))
      waitFor((-> doc.getElementById('switch-ruleset-summary').hidden == false and doc.querySelectorAll('#switch-ruleset-errors li').length == 2 and doc.getElementById('switch-ruleset-msg').textContent.indexOf('导入失败') >= 0), '严格模式错误未渲染')
    .then ->
      rules = opts._options['+auto switch'].rules
      expect(rules.length).to.equal 1
      expect(rules[0].condition.pattern).to.equal '*.example.com'
      expect(doc.querySelectorAll('#switch-rows tr').length).to.equal 1
      expect(doc.getElementById('switch-ruleset-count-added').textContent).to.equal '0'
      expect(doc.getElementById('switch-ruleset-count-duplicates').textContent).to.equal '0'
      expect(doc.getElementById('switch-ruleset-count-skipped').textContent).to.equal '2'
      items = doc.querySelectorAll('#switch-ruleset-errors li')
      expect(items[0].getAttribute('data-line')).to.equal '2'
      expect(items[0].getAttribute('data-reason')).to.equal 'unknown_condition_type'
      expect(items[0].textContent).to.contain '第 2 行'
      expect(items[1].getAttribute('data-line')).to.equal '3'
      expect(items[1].getAttribute('data-reason')).to.equal 'unknown_target'
      expect(items[1].textContent).to.contain '第 3 行'
      expect(doc.getElementById('switch-ruleset-msg').className).to.contain 'err'
      expect(doc.getElementById('badge-switch').textContent).to.equal '1'
      dom.window.close()

  it 'W1-B0 跳过非法行模式：有效行部分写入并逐行报告', ->
    opts = makeRuleSetOptions()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      openRuleSetPane(dom, doc)
    .then ->
      doc.getElementById('switch-ruleset-mode').value = 'merge'
      doc.getElementById('switch-ruleset-invalid').value = 'skip'
      doc.getElementById('switch-ruleset-format').value = 'auto'
      doc.getElementById('switch-ruleset-text').value = '*.ok.test +proxy\nNopeCondition: x +proxy\n*.ghost.test +ghost\n'
      click(dom, doc.getElementById('switch-ruleset-import'))
      waitFor((-> doc.querySelectorAll('#switch-rows tr').length == 2 and doc.querySelectorAll('#switch-ruleset-errors li').length == 2), 'skip 模式未部分写入')
    .then ->
      rules = opts._options['+auto switch'].rules
      expect(rules.length).to.equal 2
      expect(rules[1].condition.pattern).to.equal '*.ok.test'
      expect(rules[1].profileName).to.equal 'proxy'
      expect(doc.getElementById('switch-ruleset-count-added').textContent).to.equal '1'
      expect(doc.getElementById('switch-ruleset-count-skipped').textContent).to.equal '2'
      lines = (li.getAttribute('data-line') for li in doc.querySelectorAll('#switch-ruleset-errors li'))
      expect(lines).to.deep.equal ['2', '3']
      expect(doc.getElementById('switch-ruleset-msg').textContent).to.contain '已导入 1 条规则'
      expect(doc.getElementById('badge-switch').textContent).to.equal '2'
      dom.window.close()

  it 'W1-B0 导出后可再次导入（往返）且替换模式清空旧规则前需确认', ->
    opts = makeRuleSetOptions()
    opts._options['+auto switch'].rules.push {condition: {conditionType: 'HostWildcardCondition', pattern: '*.other.test'}, profileName: 'proxy'}
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    exported = ''
    confirmMessages = []
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      openRuleSetPane(dom, doc)
    .then ->
      doc.getElementById('switch-ruleset-export-format').value = 'switchy'
      click(dom, doc.getElementById('switch-ruleset-export'))
      waitFor((-> doc.getElementById('switch-ruleset-export-text').value.length > 0 and doc.getElementById('switch-ruleset-export-msg').textContent.indexOf('已导出 2 条规则') >= 0), '导出未完成')
    .then ->
      exported = doc.getElementById('switch-ruleset-export-text').value
      expect(exported).to.contain '*.example.com +proxy'
      expect(exported).to.contain '*.other.test +proxy'
      expect(doc.getElementById('switch-ruleset-export-errors').hidden).to.equal true
      expect(doc.getElementById('switch-ruleset-export-msg').className).to.contain 'ok'
      # 替换模式：先取消确认，规则不变、不发请求。
      dom.window.confirm = (message) -> confirmMessages.push message; false
      doc.getElementById('switch-ruleset-text').value = exported
      doc.getElementById('switch-ruleset-format').value = 'switchy'
      doc.getElementById('switch-ruleset-mode').value = 'replace'
      doc.getElementById('switch-ruleset-invalid').value = 'strict'
      click(dom, doc.getElementById('switch-ruleset-import'))
      waitFor((-> confirmMessages.length == 1 and doc.getElementById('switch-ruleset-msg').textContent.indexOf('已取消') >= 0), '替换模式未先确认')
    .then ->
      expect(confirmMessages[0]).to.contain 'auto switch'
      expect(confirmMessages[0]).to.contain '2'
      expect(opts._options['+auto switch'].rules.length).to.equal 2
      expect(doc.querySelectorAll('#switch-rows tr').length).to.equal 2
      # 在内存里塞入一条旧规则，确认替换模式真的清空旧规则再写入导出的 2 条。
      opts._options['+auto switch'].rules.push {condition: {conditionType: 'HostWildcardCondition', pattern: '*.stale.test'}, profileName: 'proxy'}
      dom.window.confirm = (message) -> confirmMessages.push message; true
      click(dom, doc.getElementById('switch-ruleset-import'))
      waitFor((-> confirmMessages.length == 2 and doc.getElementById('switch-ruleset-msg').textContent.indexOf('已导入 2 条规则') >= 0 and doc.querySelectorAll('#switch-rows tr').length == 2), '替换导入未完成')
    .then ->
      rules = opts._options['+auto switch'].rules
      expect(rules.length).to.equal 2
      patterns = (r.condition.pattern for r in rules)
      expect(patterns).to.deep.equal ['*.example.com', '*.other.test']
      expect(rules.every((r) -> r.profileName == 'proxy')).to.equal true
      expect(doc.getElementById('switch-ruleset-count-added').textContent).to.equal '2'
      expect(doc.getElementById('switch-ruleset-count-skipped').textContent).to.equal '0'
      expect(doc.getElementById('switch-ruleset-msg').className).to.contain 'ok'
      dom.window.close()

  it 'W1-B0 导出格式选择、复制/下载与 Omega JSON 导出文本回读', ->
    opts = makeRuleSetOptions()
    dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
    doc = dom.window.document
    copied = null
    waitFor((-> doc.getElementById('global-profile').options.length > 0), '初始化未完成')
    .then ->
      openRuleSetPane(dom, doc)
    .then ->
      Object.defineProperty(dom.window.navigator, 'clipboard', {value: {writeText: (text) -> copied = text; Promise.resolve()}, configurable: true})
      doc.getElementById('switch-ruleset-export-format').value = 'omega'
      click(dom, doc.getElementById('switch-ruleset-export'))
      waitFor((-> doc.getElementById('switch-ruleset-export-text').value.length > 0 and doc.getElementById('switch-ruleset-export-msg').textContent.indexOf('已导出 1 条规则') >= 0), 'Omega 导出未完成')
    .then ->
      text = doc.getElementById('switch-ruleset-export-text').value
      parsed = JSON.parse(text)
      expect(parsed).to.be.an 'array'
      expect(parsed[0].conditionType).to.equal 'HostWildcardCondition'
      expect(parsed[0].pattern).to.equal '*.example.com'
      expect(parsed[0].targetName).to.equal 'proxy'
      click(dom, doc.getElementById('switch-ruleset-copy'))
      waitFor((-> copied == text and doc.getElementById('switch-ruleset-export-msg').textContent.indexOf('已复制') >= 0), '复制未写入剪贴板')
    .then ->
      click(dom, doc.getElementById('switch-ruleset-download'))
      expect(doc.getElementById('switch-ruleset-export-msg').textContent).to.contain 'SwitchRules_auto_switch.json'
      doc.getElementById('switch-ruleset-text').value = doc.getElementById('switch-ruleset-export-text').value
      doc.getElementById('switch-ruleset-format').value = 'omega'
      doc.getElementById('switch-ruleset-mode').value = 'merge'
      click(dom, doc.getElementById('switch-ruleset-import'))
      waitFor((-> doc.getElementById('switch-ruleset-msg').textContent.indexOf('没有新增规则') >= 0), 'Omega 导出文本未识别为重复规则')
    .then ->
      expect(opts._options['+auto switch'].rules.length).to.equal 1
      expect(doc.getElementById('switch-ruleset-count-added').textContent).to.equal '0'
      expect(doc.getElementById('switch-ruleset-count-duplicates').textContent).to.equal '1'
      dom.window.close()

