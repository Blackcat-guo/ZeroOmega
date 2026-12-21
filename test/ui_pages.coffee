# Task5/6: 弹窗与选项页 UI 集成测试（jsdom + 真实 Options 实例）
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

  describe 'options', ->
    it '添加、编辑、删除规则', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document

      return waitFor((-> doc.getElementById('empty').hidden == false), '空状态未显示')
      .then ->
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

  describe '实用功能', ->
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
        search = doc.getElementById('search')
        search.value = 'news'
        search.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        waitFor((-> doc.querySelectorAll('#rule-rows tr').length == 1), '搜索未过滤')
      .then ->
        expect(doc.getElementById('count').textContent).to.contain '1 / 2'
        search = doc.getElementById('search')
        search.value = ''
        search.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
        waitFor((-> doc.querySelectorAll('#rule-rows tr').length == 2), '清空搜索未恢复')
      .then ->
        dom.window.close()

    it '导出 JSON 并导入有效规则', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('empty').hidden == false), '空状态未显示')
      .then ->
        doc.getElementById('site').value = 'example.com'
        doc.getElementById('paths').value = '/docs/*'
        doc.getElementById('cover-subdomain').checked = true
        doc.getElementById('profile').value = 'proxy'
        doc.getElementById('rule-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> opts.getSiteProxyRules().length == 1), '规则未添加')
      .then ->
        waitFor((-> doc.querySelectorAll('#rule-rows tr').length == 1), '规则未渲染')
      .then ->
        click(dom, doc.getElementById('export-rules'))
        exported = JSON.parse(doc.getElementById('backup').value)
        expect(exported.length).to.equal 1
        expect(exported[0].site).to.equal 'example.com'
        doc.getElementById('backup').value = JSON.stringify([
          {site: 'news.example.com', coverSubdomain: false, paths: ['/news/*'], profileName: 'proxy'}
          {site: '', profileName: 'proxy'}
        ])
        click(dom, doc.getElementById('import-rules'))
        waitFor((-> opts.getSiteProxyRules().length == 2), '导入未生效')
      .then ->
        expect(doc.getElementById('backup-msg').textContent).to.contain '新增 1'
        dom.window.close()

    it '添加 v2rayNG HTTP 预设代理', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('empty').hidden == false), '空状态未显示')
      .then ->
        click(dom, doc.getElementById('preset-http'))
        waitFor((-> doc.getElementById('profile').value == 'v2rayNG HTTP'), '预设未选中')
      .then ->
        profile = opts._options['+v2rayNG HTTP']
        expect(profile.profileType).to.equal 'FixedProfile'
        expect(profile.fallbackProxy.port).to.equal 10809
        expect(profile.fallbackProxy.host).to.equal '127.0.0.1'
        dom.window.close()

    it '在选项页新建代理后可直接用于站点规则', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('empty').hidden == false), '空状态未显示')
      .then ->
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
        waitFor((-> doc.getElementById('profile').value == '我的代理'), '新代理未被选中')
      .then ->
        expect(doc.querySelectorAll('#profile-list .profile-item').length).to.be.above 0
        dom.window.close()

    it '编辑代理地址后写入新端口', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('empty').hidden == false), '空状态未显示')
      .then ->
        click(dom, doc.querySelector('#profile-list button[data-action="edit-profile"][data-name="proxy"]'))
        expect(doc.getElementById('profile-name').value).to.equal 'proxy'
        doc.getElementById('profile-port').value = '7890'
        doc.getElementById('profile-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> opts._options['+proxy'].fallbackProxy.port == 7890), '端口未更新')
      .then ->
        expect(doc.getElementById('profile-name').disabled).to.equal false
        dom.window.close()

    it '删除代理会连带移除引用它的规则', ->
      opts = makeOptions()
      dom = mount('ui/options.html', 'ui/options.js', makeChrome(opts, 'https://example.com/'))
      doc = dom.window.document
      waitFor((-> doc.getElementById('empty').hidden == false), '空状态未显示')
      .then ->
        doc.getElementById('site').value = 'example.com'
        doc.getElementById('profile').value = 'proxy'
        doc.getElementById('rule-form').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}))
        waitFor((-> opts.getSiteProxyRules().length == 1), '规则未添加')
      .then ->
        click(dom, doc.querySelector('#profile-list button[data-action="delete-profile"][data-name="proxy"]'))
        waitFor((-> !opts._options['+proxy']), '代理未删除')
      .then ->
        expect(opts.getSiteProxyRules().length).to.equal 0
        dom.window.close()


