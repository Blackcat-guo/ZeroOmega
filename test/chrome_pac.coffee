# Chrome 版没有 proxy.onRequest，站点规则需要包装进 PAC。
{expect} = require 'chai'
vm = require 'vm'

describe 'Chrome PAC 站点代理包装', ->
  ProxyImpl = null
  impl = null
  noop = ->
  direct = null
  proxy = null
  options = null

  pacEvaluate = (script) ->
    sandbox =
      isPlainHostName: (h) -> h.indexOf('.') < 0
      dnsDomainIs: (h, d) -> h.length >= d.length and h.slice(h.length - d.length) == d
      localHostOrDomainIs: (h, d) -> h == d
      isResolvable: -> false
      dnsResolve: -> null
      myIpAddress: -> '127.0.0.1'
      dnsDomainLevels: (h) -> h.split('.').length - 1
      shExpMatch: (s, p) ->
        re = new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
        re.test(s)
      alert: ->
    sandbox.console = console
    vm.runInNewContext(script, sandbox)
    return sandbox.FindProxyForURL

  before ->
    global.OmegaPac = require 'omega-pac'
    ProxyImpl = require '../src/omega-target-chromium-extension/src/module/proxy/proxy_impl.coffee'
    impl = new ProxyImpl {error: noop, warn: noop, log: noop}
    direct = {name: 'direct', profileType: 'DirectProfile', revision: 1}
    proxy = {
      name: 'myproxy'
      profileType: 'FixedProfile'
      revision: 1
      proxyForHttp: {scheme: 'http', host: '1.2.3.4', port: 8080}
      proxyForHttps: {scheme: 'http', host: '1.2.3.4', port: 8080}
    }
    options =
      defaultProfileName: 'direct'
      '+direct': direct
      '+myproxy': proxy
      siteProxyEnabled: true
      siteProxyRules: []

  it '站点命中时返回规则指定 profile 的 PAC 结果', ->
    options.siteProxyRules = [{site: 'example.com', coverSubdomain: false, paths: [], profileName: 'myproxy'}]
    script = impl.getProfilePacScript(direct, direct, options)
    f = pacEvaluate(script)
    expect(f('https://example.com/a', 'example.com')).to.contain 'PROXY 1.2.3.4:8080'

  it '站点不命中时回退默认 profile', ->
    options.siteProxyRules = [{site: 'example.com', coverSubdomain: false, paths: [], profileName: 'myproxy'}]
    script = impl.getProfilePacScript(direct, direct, options)
    f = pacEvaluate(script)
    expect(f('https://other.com/a', 'other.com')).to.equal 'DIRECT'

  it 'coverSubdomain 只匹配子域名，不误匹配同后缀域名', ->
    options.siteProxyRules = [{site: 'example.com', coverSubdomain: true, paths: [], profileName: 'myproxy'}]
    f = pacEvaluate(impl.getProfilePacScript(direct, direct, options))
    expect(f('https://a.example.com/', 'a.example.com')).to.contain 'PROXY'
    expect(f('https://notexample.com/', 'notexample.com')).to.equal 'DIRECT'

  it '路径通配命中且大小写不敏感', ->
    options.siteProxyRules = [{site: 'example.com', coverSubdomain: false, paths: ['/news/*'], profileName: 'myproxy'}]
    f = pacEvaluate(impl.getProfilePacScript(direct, direct, options))
    expect(f('https://example.com/NEWS/world', 'example.com')).to.contain 'PROXY'
    expect(f('https://example.com/blog', 'example.com')).to.equal 'DIRECT'

  it '规则禁用时不包装站点 PAC', ->
    options.siteProxyEnabled = false
    options.siteProxyRules = [{site: 'example.com', coverSubdomain: false, paths: [], profileName: 'myproxy'}]
    script = impl.getProfilePacScript(direct, direct, options)
    expect(script).not.to.contain '__omegaSiteRules'
    options.siteProxyEnabled = true

  it '路径查询字符串不影响站点匹配，HostProfile 也可用', ->
    options.siteProxyRules = [{site: 'example.com', coverSubdomain: false, paths: ['/news/*'], profileName: 'myproxy'}]
    f = pacEvaluate(impl.getProfilePacScript(direct, direct, options))
    expect(f('https://example.com/news/foo?x=1', 'example.com')).to.contain 'PROXY'

  it '规则 profile 缺失时安全忽略，不生成坏 PAC', ->
    options.siteProxyRules = [{site: 'example.com', coverSubdomain: false, paths: [], profileName: 'missing'}]
    expect(-> impl.getProfilePacScript(direct, direct, options)).not.to.throw()
    options.siteProxyRules = []
