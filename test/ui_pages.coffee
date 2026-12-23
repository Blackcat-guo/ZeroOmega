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
      .catch (error) -> respond({error: {message: error.message, name: error.name}})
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
      expect(types).to.deep.equal ['FixedProfile', 'PacProfile', 'SwitchProfile', 'VirtualProfile']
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

    it 'P1-ZO-17 关于页 GPL-3.0/上游/能力边界 5 条/已知限制 15 条/导航 8 项；输入框可一键清除', ->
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
        expect(doc.querySelectorAll('#about-boundaries li').length).to.equal 5
        expect(doc.querySelectorAll('#about-limitations li').length).to.equal 15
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
    waitFor((-> doc.getElementById('profile-type')?.options.length == 4), '情景模式类型未初始化')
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

