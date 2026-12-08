{expect} = require 'chai'

# FirefoxProxyImpl 在 onRequest 里集成站点代理白名单分流。
# 通过桩 browser.proxy.onRequest 捕获监听器，直接调用被注册的 onRequest 处理函数。
describe 'proxy_impl_firefox 站点代理白名单分流', ->
  impl = null
  resolveReady = null
  requestListener = null

  fixedProfile =
    name: 'myproxy'
    profileType: 'FixedProfile'
    proxyForHttp: {scheme: 'http', host: '1.2.3.4', port: 8080}
    proxyForHttps: {scheme: 'http', host: '1.2.3.4', port: 8080}

  before ->
    listeners = []
    # 真实后台中 OmegaPac 由先加载的 omega_pac.min.js 注入为全局。
    global.OmegaPac = require('omega-pac')
    global.browser =
      proxy:
        onRequest:
          addListener: (fn) -> listeners.push(fn)
        onError:
          addListener: ->
        settings: {}
      extension:
        isAllowedIncognitoAccess: -> true
    ProxyImplFirefox = require('../src/omega-target-chromium-extension/src/module/proxy/proxy_impl_firefox.coffee')
    impl = new ProxyImplFirefox
      method: ->
      error: ->
    resolveReady = impl._optionsReadyCallback
    resolveReady()
    requestListener = listeners[0]

  after ->
    delete global.browser

  it '命中白名单时以其 profile 为起点，覆盖默认 profile', ->
    impl._options =
      siteProxyRules: [{site: 'example.com', coverSubdomain: true, paths: [], profileName: 'direct'}]
    impl._profile = fixedProfile
    return requestListener({url: 'http://example.com/news/a'}).then((result) ->
      expect(result).to.deep.equal({type: 'direct'})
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

  it '未命中白名单时走默认 profile 链', ->
    impl._options = {siteProxyRules: []}
    impl._profile = fixedProfile
    return requestListener({url: 'http://example.com/news/a'}).then((result) ->
      expect(result).to.deep.equal([{type: 'http', host: '1.2.3.4', port: 8080}])
    )

  it '白名单命中不存在的 profile 时回退到默认 profile', ->
    impl._options =
      siteProxyRules: [{site: 'example.com', coverSubdomain: true, paths: [], profileName: 'ghost'}]
    impl._profile = fixedProfile
    return requestListener({url: 'http://example.com/news/a'}).then((result) ->
      expect(result).to.deep.equal([{type: 'http', host: '1.2.3.4', port: 8080}])
    )
