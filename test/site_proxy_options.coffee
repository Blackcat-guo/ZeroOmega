# Task3: siteProxyRules 存储与 API 测试
{expect} = require 'chai'
Options = require '../src/omega-target/src/options'
Storage = require '../src/omega-target/src/storage'
Log = require '../src/omega-target/src/log'

newOptions = (options = {}) ->
  opts = new Options(new Storage(), new Storage(), Log)
  opts._options = options
  opts

describe 'Options#siteProxyRules', ->

  describe 'getSiteProxyRules', ->
    it '缺省（无字段）时返回空数组', ->
      opts = newOptions()
      expect(opts.getSiteProxyRules()).to.deep.equal []

    it '返回已存规则（浅拷贝，不直接暴露内部数组）', ->
      rules = [{id: 'a', site: 'example.com', coverSubdomain: false, paths: [], profileName: 'proxy'}]
      opts = newOptions({siteProxyRules: rules})
      got = opts.getSiteProxyRules()
      expect(got).to.deep.equal rules
      got.push({id: 'x'})
      expect(opts.getSiteProxyRules()).to.have.length 1

  describe 'getSiteProxyProfiles', ->
    it '内置 profile 排在自定义 profile 之前，自定义按名称排序', ->
      opts = newOptions({'+zeta': {name: 'zeta', profileType: 'FixedProfile'}, '+abc': {name: 'abc', profileType: 'FixedProfile'}})
      names = opts.getSiteProxyProfiles().map (p) -> p.name
      expect(names).to.include 'direct'
      expect(names).to.include 'system'
      expect(names.indexOf('direct')).to.be.below names.indexOf('abc')
      expect(names.indexOf('abc')).to.be.below names.indexOf('zeta')

    it '自定义 profile 标记 builtin=false，内置标记 builtin=true', ->
      opts = newOptions({'+proxy': {name: 'proxy', profileType: 'FixedProfile'}})
      byName = {}
      byName[p.name] = p for p in opts.getSiteProxyProfiles()
      expect(byName['proxy'].builtin).to.equal false
      expect(byName['proxy'].profileType).to.equal 'FixedProfile'
      expect(byName['direct'].builtin).to.equal true

  describe 'addSiteProxyRule', ->
    it '插入规则、生成 id，并写入 storage', ->
      opts = newOptions({'+proxy': {name: 'proxy', profileType: 'FixedProfile'}, siteProxyRules: []})
      return opts.addSiteProxyRule({site: 'example.com', coverSubdomain: true, paths: ['/news/*'], profileName: 'proxy'}).then (rule) ->
        expect(rule.id).to.be.a('string').and.not.equal ''
        expect(rule.site).to.equal 'example.com'
        expect(rule.coverSubdomain).to.equal true
        expect(rule.paths).to.deep.equal ['/news/*']
        expect(rule.profileName).to.equal 'proxy'
        expect(opts._storage._items['siteProxyRules']).to.have.length 1

    it '归一化：site 小写去首尾点，paths 小写，coverSubdomain 默认 false', ->
      opts = newOptions({'+proxy': {name: 'proxy'}, siteProxyRules: []})
      return opts.addSiteProxyRule({site: 'Example.COM.', coverSubdomain: null, paths: ['/News/*'], profileName: 'proxy'}).then (rule) ->
        expect(rule.site).to.equal 'example.com'
        expect(rule.coverSubdomain).to.equal false
        expect(rule.paths).to.deep.equal ['/news/*']

    it 'profile 不存在时 reject ProfileNotExistError', ->
      opts = newOptions({siteProxyRules: []})
      return opts.addSiteProxyRule({site: 'example.com', profileName: 'missing'}).then ->
        throw new Error 'should reject'
      .catch (err) ->
        expect(err).to.be.an.instanceof Options.ProfileNotExistError

    it 'site 缺失时 reject', ->
      opts = newOptions({'+proxy': {name: 'proxy'}, siteProxyRules: []})
      return opts.addSiteProxyRule({profileName: 'proxy'}).then ->
        throw new Error 'should reject'
      .catch (err) ->
        expect(err.message).to.match /site/

  describe 'removeSiteProxyRule', ->
    it '按 id 删除并持久化', ->
      opts = newOptions({siteProxyRules: [
        {id: 'a', site: 'example.com', profileName: 'proxy'}
        {id: 'b', site: 'other.com', profileName: 'proxy'}
      ]})
      return opts.removeSiteProxyRule('a').then (removed) ->
        expect(removed).to.equal true
        expect(opts.getSiteProxyRules()).to.have.length 1
        expect(opts.getSiteProxyRules()[0].id).to.equal 'b'
        expect(opts._storage._items['siteProxyRules']).to.have.length 1

    it '未知 id 返回 false 且不改动', ->
      opts = newOptions({siteProxyRules: [{id: 'a', site: 'example.com', profileName: 'proxy'}]})
      return opts.removeSiteProxyRule('nope').then (removed) ->
        expect(removed).to.equal false
        expect(opts.getSiteProxyRules()).to.have.length 1


  describe 'updateSiteProxyRule', ->
    it '按 id 原位替换（保留 id 与顺序）并持久化', ->
      opts = newOptions({
        '+proxy': {name: 'proxy', profileType: 'FixedProfile'}
        '+other': {name: 'other', profileType: 'FixedProfile'}
        siteProxyRules: [
          {id: 'a', site: 'example.com', coverSubdomain: false, paths: [], profileName: 'proxy'}
          {id: 'b', site: 'other.com', coverSubdomain: false, paths: [], profileName: 'proxy'}
        ]
      })
      return opts.updateSiteProxyRule('a', {site: 'Example.COM.', coverSubdomain: true, paths: ['/News/*'], profileName: 'other'}).then (rule) ->
        expect(rule.id).to.equal 'a'
        expect(rule.site).to.equal 'example.com'
        expect(rule.coverSubdomain).to.equal true
        expect(rule.paths).to.deep.equal ['/news/*']
        expect(opts.getSiteProxyRules()[0].profileName).to.equal 'other'
        expect(opts.getSiteProxyRules()[1].id).to.equal 'b'

    it '未知 id 时 reject 且不改动', ->
      opts = newOptions({siteProxyRules: [{id: 'a', site: 'example.com', profileName: 'proxy'}]})
      return opts.updateSiteProxyRule('nope', {site: 'x.com', profileName: 'proxy'}).then ->
        throw new Error 'should reject'
      .catch (err) ->
        expect(err.message).to.match /not found/
        expect(opts.getSiteProxyRules()).to.have.length 1

    it '代理不存在时 reject 且保留旧规则', ->
      opts = newOptions({siteProxyRules: [{id: 'a', site: 'example.com', coverSubdomain: false, paths: [], profileName: 'direct'}]})
      return opts.updateSiteProxyRule('a', {site: 'example.com', coverSubdomain: true, paths: [], profileName: 'missing'}).then ->
        throw new Error 'should reject'
      .catch (err) ->
        expect(err).to.be.an.instanceof Options.ProfileNotExistError
        expect(opts.getSiteProxyRules()[0].profileName).to.equal 'direct'

  describe 'querySiteProxyRule', ->
    req = (host, path='/') -> {host, scheme: 'https', url: 'https://' + host + path, path}

    it '命中返回 profileName', ->
      opts = newOptions({siteProxyRules: [{id: 'a', site: 'example.com', coverSubdomain: true, paths: ['/news/*'], profileName: 'proxy-a'}]})
      expect(opts.querySiteProxyRule(req('example.com', '/news/x'))).to.equal 'proxy-a'

    it '未命中返回 null', ->
      opts = newOptions({siteProxyRules: [{id: 'a', site: 'example.com', coverSubdomain: false, paths: [], profileName: 'proxy-a'}]})
      expect(opts.querySiteProxyRule(req('other.com'))).to.equal null

    it '按数组顺序优先返回首个命中', ->
      opts = newOptions({siteProxyRules: [
        {id: 'a', site: 'example.com', coverSubdomain: false, paths: [], profileName: 'first'}
        {id: 'b', site: 'example.com', coverSubdomain: false, paths: [], profileName: 'second'}
      ]})
      expect(opts.querySiteProxyRule(req('example.com'))).to.equal 'first'

    it '无规则时返回 null', ->
      opts = newOptions({})
      expect(opts.querySiteProxyRule(req('example.com'))).to.equal null

  describe 'upgrade（schemaVersion 迁移）', ->
    it 'v2 升级到 v3 并补空 siteProxyRules', ->
      opts = newOptions()
      return opts.upgrade({schemaVersion: 2, '+proxy': {}}).then ([options, changes]) ->
        expect(options.schemaVersion).to.equal 3
        expect(options.siteProxyRules).to.deep.equal []
        expect(changes.schemaVersion).to.equal 3

    it 'v2 已有 siteProxyRules 时保留', ->
      opts = newOptions()
      rules = [{id: 'a', site: 'example.com', profileName: 'proxy'}]
      return opts.upgrade({schemaVersion: 2, siteProxyRules: rules}).then ([options]) ->
        expect(options.siteProxyRules).to.deep.equal rules

    it 'v1 升级到 v3', ->
      opts = newOptions()
      return opts.upgrade({schemaVersion: 1}).then ([options]) ->
        expect(options.schemaVersion).to.equal 3
        expect(options.siteProxyRules).to.deep.equal []

    it '非法版本 reject', ->
      opts = newOptions()
      return opts.upgrade({schemaVersion: 99}).then ->
        throw new Error 'should reject'
      .catch (err) ->
        expect(err.message).to.match /Invalid schemaVersion/

describe 'Options#siteProxySubresourceEnabled & geoSpoof', ->
  it '子资源继承默认开启，显式 false 时关闭', ->
    expect(newOptions().getSiteProxySubresourceEnabled()).to.equal true
    expect(newOptions({siteProxySubresourceEnabled: false}).getSiteProxySubresourceEnabled()).to.equal false

  it '规则归一化保留 subresource 标志（缺省 true）', ->
    opts = newOptions({'+direct': {name: 'direct', profileType: 'DirectProfile'}})
    a = opts._normalizeSiteProxyRule({site: 'a.com', paths: [], profileName: 'direct'})
    b = opts._normalizeSiteProxyRule({site: 'b.com', paths: [], profileName: 'direct', subresource: false})
    expect(a.rule.subresource).to.equal true
    expect(b.rule.subresource).to.equal false

  it 'geoSpoof 缺省关闭并给出默认数值', ->
    cfg = newOptions().getGeoSpoofConfig()
    # P3-GEO-01：默认精度由 10m 调整为 DEFAULT_ACCURACY_M=45m（策略变化，其余默认不变）。
    expect(cfg).to.deep.equal {enabled: false, lat: 0, lng: 0, accuracy: 45, tzOffset: 0, scopeMode: 'all', scopeList: [], siteLocations: []}

  it 'geoSpoof 保存后可读回，越界值被拒绝', ->
    opts = newOptions()
    opts._setOptions = (changes) ->
      opts._options = Object.assign({}, opts._options, changes)
      Promise.resolve()
    return opts.setGeoSpoofConfig({enabled: true, lat: 39.9, lng: 116.4, accuracy: 5, tzOffset: 8}).then (saved) ->
      expect(saved.enabled).to.equal true
      expect(saved.lat).to.equal 39.9
      expect(opts.getGeoSpoofConfig().tzOffset).to.equal 8
      opts.setGeoSpoofConfig({enabled: true, lat: 91, lng: 0, accuracy: 5, tzOffset: 0}).then ->
        throw new Error 'should reject'
      .catch (err) ->
        expect(err.message).to.match /纬度/
        opts.setGeoSpoofConfig({enabled: true, lat: 0, lng: 181, accuracy: 5, tzOffset: 0}).then ->
          throw new Error 'should reject'
        .catch (err2) ->
          expect(err2.message).to.match /经度/
