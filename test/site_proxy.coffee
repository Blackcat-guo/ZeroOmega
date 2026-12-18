# Task2: SiteProxy 匹配引擎测试
{expect} = require 'chai'
SiteProxy = require '../src/omega-pac/src/site_proxy'

describe 'OmegaPac.SiteProxy', ->
  req = (host, path='/') -> {host, scheme: 'https', url: 'https://' + host + path, path}

  it 'host 精确匹配时命中（空 paths 视为全路径）', ->
    rule = {site: 'example.com', coverSubdomain: false, paths: [], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('example.com'))).to.equal 'proxy-a'

  it 'host 精确匹配 + 指定路径通配命中', ->
    rule = {site: 'example.com', coverSubdomain: false, paths: ['/news/*'], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('example.com', '/news/world'))).to.equal 'proxy-a'

  it '子域名在 coverSubdomain 时命中', ->
    rule = {site: 'example.com', coverSubdomain: true, paths: [], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('mail.example.com'))).to.equal 'proxy-a'

  it '子域名在 coverSubdomain=false 时不命中', ->
    rule = {site: 'example.com', coverSubdomain: false, paths: [], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('mail.example.com'))).to.equal null

  it '组合：子域名 + 子路径同时命中', ->
    rule = {site: 'example.com', coverSubdomain: true, paths: ['/news/*'], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('mail.example.com', '/news/a/b'))).to.equal 'proxy-a'

  it '组合：子域名命中但路径不符时不命中', ->
    rule = {site: 'example.com', coverSubdomain: true, paths: ['/news/*'], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('mail.example.com', '/blog/1'))).to.equal null

  it '不同站点不命中', ->
    rule = {site: 'example.com', coverSubdomain: false, paths: [], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('other.com'))).to.equal null

  it '域名边界：example.com 不误匹配 notexample.com', ->
    rule = {site: 'example.com', coverSubdomain: false, paths: [], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('notexample.com'))).to.equal null

  it '域名边界：coverSubdomain 时 a.example.com 命中但不匹配 notexample.com', ->
    rule = {site: 'example.com', coverSubdomain: true, paths: [], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('a.example.com'))).to.equal 'proxy-a'
    expect(SiteProxy.match(rule, req('notexample.com'))).to.equal null

  it '子路径通配：/news/* 不匹配 /newsx、不匹配 /news', ->
    rule = {site: 'example.com', coverSubdomain: false, paths: ['/news/*'], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('example.com', '/newsx'))).to.equal null
    expect(SiteProxy.match(rule, req('example.com', '/news'))).to.equal null

  it '子路径通配：/news/* 匹配多级路径', ->
    rule = {site: 'example.com', coverSubdomain: false, paths: ['/news/*'], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('example.com', '/news/a/b/c'))).to.equal 'proxy-a'

  it '多路径任一命中即可', ->
    rule = {site: 'example.com', coverSubdomain: false, paths: ['/news/*', '/docs/*'], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('example.com', '/docs/x'))).to.equal 'proxy-a'

  it 'host 缺失或规则缺字段时安全返回 null', ->
    expect(SiteProxy.match({site: 'example.com', coverSubdomain: false, paths: [], profileName: 'a'}, {})).to.equal null
    expect(SiteProxy.match({profileName: 'a'}, req('example.com'))).to.equal null

  it 'host 大小写不敏感', ->
    rule = {site: 'example.com', coverSubdomain: false, paths: [], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('EXAMPLE.COM'))).to.equal 'proxy-a'

  it '多级子域名命中（site 为子域时）', ->
    rule = {site: 'a.example.com', coverSubdomain: true, paths: [], profileName: 'proxy-a'}
    expect(SiteProxy.match(rule, req('b.a.example.com'))).to.equal 'proxy-a'

  describe 'resolve + 子资源继承', ->
    rule = {site: 'example.com', coverSubdomain: true, paths: ['/news/*'], profileName: 'proxy-a', subresource: true}
    doc = 'https://example.com/news/1'

    it '直接命中时返回 via=direct', ->
      decision = SiteProxy.resolve([rule], req('example.com', '/news/1'), {subresourceEnabled: true})
      expect(decision.profileName).to.equal 'proxy-a'
      expect(decision.via).to.equal 'direct'

    it '开启继承时，文档 URL 命中的子资源沿用代理', ->
      decision = SiteProxy.resolve([rule], req('cdn.other.com', '/img.png'),
        {subresourceEnabled: true, documentUrl: doc, type: 'image'})
      expect(decision.profileName).to.equal 'proxy-a'
      expect(decision.via).to.equal 'document'

    it '关闭继承时，第三方子资源不回退', ->
      decision = SiteProxy.resolve([rule], req('cdn.other.com', '/img.png'),
        {subresourceEnabled: false, documentUrl: doc, type: 'image'})
      expect(decision.profileName).to.equal null
      expect(decision.via).to.equal null

    it '主文档请求不受继承影响', ->
      decision = SiteProxy.resolve([rule], req('cdn.other.com', '/'),
        {subresourceEnabled: true, documentUrl: doc, type: 'main_frame'})
      expect(decision.profileName).to.equal null

    it '规则 subresource=false 时不继承', ->
      plain = {site: 'example.com', coverSubdomain: true, paths: ['/news/*'], profileName: 'proxy-a', subresource: false}
      decision = SiteProxy.resolve([plain], req('cdn.other.com', '/img.png'),
        {subresourceEnabled: true, documentUrl: doc, type: 'image'})
      expect(decision.profileName).to.equal null

    it '无 documentUrl 时可用 originUrl 回退', ->
      decision = SiteProxy.resolve([rule], req('cdn.other.com', '/img.png'),
        {subresourceEnabled: true, originUrl: doc, type: 'script'})
      expect(decision.profileName).to.equal 'proxy-a'
      expect(decision.via).to.equal 'origin'

    it 'DecisionCache 命中并遵守容量上限', ->
      cache = new SiteProxy.DecisionCache(2)
      cache.set('a', 'p1')
      expect(cache.get('a')).to.equal 'p1'
      cache.set('b', 'p2')
      cache.set('c', 'p3')
      expect(cache.get('a')).to.equal undefined
      expect(cache.get('b')).to.equal 'p2'
      expect(cache.get('c')).to.equal 'p3'
      cache.clear()
      expect(cache.get('b')).to.equal undefined

    it 'DecisionCache 可缓存 null 决策', ->
      cache = new SiteProxy.DecisionCache(2)
      cache.set('x', null)
      expect(cache.get('x')).to.equal null
