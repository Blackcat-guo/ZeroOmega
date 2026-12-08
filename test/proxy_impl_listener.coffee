{expect} = require 'chai'

# Firefox for Android 上没有 chrome.contextMenus / proxy.settings，
# FirefoxProxyImpl.isSupported() 为 false，实际由 ListenerProxyImpl 承担代理。
# 本套用例验证 Android 路径同样执行站点代理白名单分流。
describe 'proxy_impl_listener 站点代理白名单分流（Android 路径）', ->
  impl = null
  requestListener = null

  fixedProfile =
    name: 'myproxy'
    profileType: 'FixedProfile'
    proxyForHttp: {scheme: 'http', host: '1.2.3.4', port: 8080}
    proxyForHttps: {scheme: 'http', host: '1.2.3.4', port: 8080}

  before ->
    listeners = []
    # Android 环境：有 chrome 命名空间但没有 contextMenus，也没有 proxy.settings。
    global.chrome = {}
    global.OmegaPac = require('omega-pac')
    global.browser =
      proxy:
        onRequest:
          addListener: (fn) -> listeners.push(fn)
        onError:
          addListener: ->
      extension:
        isAllowedIncognitoAccess: -> false
    ListenerProxyImpl = require('../src/omega-target-chromium-extension/src/module/proxy/proxy_impl_listener.coffee')
    impl = new ListenerProxyImpl
      method: ->
      error: ->
    impl._optionsReadyCallback()
    requestListener = listeners[0]

  after ->
    delete global.browser
    delete global.chrome

  it 'Android 环境下 FirefoxProxyImpl 不可用，getProxyImpl 选中 ListenerProxyImpl', ->
    FirefoxProxyImpl = require('../src/omega-target-chromium-extension/src/module/proxy/proxy_impl_firefox.coffee')
    ListenerProxyImpl = require('../src/omega-target-chromium-extension/src/module/proxy/proxy_impl_listener.coffee')
    index = require('../src/omega-target-chromium-extension/src/module/proxy/index.coffee')
    expect(FirefoxProxyImpl.isSupported()).to.equal(false)
    expect(ListenerProxyImpl.isSupported()).to.equal(true)
    chosen = index.getProxyImpl
      method: ->
      error: ->
    expect(chosen).to.be.instanceof(ListenerProxyImpl)

  it '命中白名单时以其 profile 为起点，覆盖默认 profile', ->
    impl._options =
      siteProxyRules: [{site: 'example.com', coverSubdomain: true, paths: [], profileName: 'direct'}]
    impl._profile = fixedProfile
    return requestListener({url: 'http://example.com/news/a'}).then((result) ->
      expect(result).to.deep.equal({type: 'direct'})
    )

  it '总开关关闭时忽略白名单，恢复后立即生效', ->
    impl._options =
      siteProxyEnabled: false
      siteProxyRules: [{site: 'example.com', coverSubdomain: true, paths: [], profileName: 'direct'}]
    impl._profile = fixedProfile
    return requestListener({url: 'http://example.com/news/a'}).then((result) ->
      expect(result).to.deep.equal([{type: 'http', host: '1.2.3.4', port: 8080}])
    ).then ->
      impl._options.siteProxyEnabled = true
      requestListener({url: 'http://example.com/news/a'})
    .then (result) ->
      expect(result).to.deep.equal({type: 'direct'})

  it '未命中白名单时走默认 profile 链', ->
    impl._options =
      siteProxyRules: [{site: 'other.com', coverSubdomain: true, paths: [], profileName: 'direct'}]
    impl._profile = fixedProfile
    return requestListener({url: 'http://example.com/news/a'}).then((result) ->
      expect(result).to.deep.equal([{type: 'http', host: '1.2.3.4', port: 8080}])
    )

  it '规则变更后无需重新 applyProfile 即可生效（Options 与实现共享同一 options 对象）', ->
    Options = require '../src/omega-target/src/options'
    Storage = require '../src/omega-target/src/storage'
    Log = require '../src/omega-target/src/log'
    opts = new Options(new Storage(), new Storage(), Log)
    opts._options = {siteProxyRules: []}
    impl._options = opts.getAll()
    impl._profile = fixedProfile
    return requestListener({url: 'http://example.com/news/a'}).then((result) ->
      expect(result).to.deep.equal([{type: 'http', host: '1.2.3.4', port: 8080}])
    ).then ->
      opts.addSiteProxyRule({site: 'example.com', coverSubdomain: true, paths: [], profileName: 'direct'})
    .then ->
      requestListener({url: 'http://example.com/news/a'})
    .then (result) ->
      expect(result).to.deep.equal({type: 'direct'})

  it '白名单命中不存在的 profile 时回退到默认 profile', ->
    impl._options =
      siteProxyRules: [{site: 'example.com', coverSubdomain: true, paths: [], profileName: 'ghost'}]
    impl._profile = fixedProfile
    return requestListener({url: 'http://example.com/news/a'}).then((result) ->
      expect(result).to.deep.equal([{type: 'http', host: '1.2.3.4', port: 8080}])
    )
