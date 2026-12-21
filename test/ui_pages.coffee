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
