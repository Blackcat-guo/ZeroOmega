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
    '+proxy': {name: 'proxy', profileType: 'FixedProfile'}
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
