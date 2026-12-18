# SiteProxy：站点代理白名单匹配引擎。
# 数据模型：rule = {id, site, coverSubdomain, paths[], profileName, subresource}
# 新增：子资源继承代理（页面 A 在白名单内时，A 加载的第三方 B 资源跟随 A 的代理）。
# request 与 OmegaPac.Conditions.requestFromUrl 一致：{host, scheme, url}，
# 路径从 request.path 读取，缺失时从 request.url 解析。
'use strict'

Url = require 'url'

# 不适合继承的顶层导航类型。Firefox requestDetails.type 用这些值。
NAV_TYPES = ['main_frame', 'document', 'top_frame']

SiteProxy =
  # 匹配单条白名单规则；命中返回 profileName，否则 null。
  match: (rule, request) ->
    return null unless rule and request
    return null unless request.host and rule.site and rule.profileName
    site = (rule.site ? '').toLowerCase()
    host = (request.host ? '').toLowerCase()
    return null unless site and host

    hostMatch = host == site
    unless hostMatch
      hostMatch = true if rule.coverSubdomain and host.endsWith '.' + site
    return null unless hostMatch

    paths = rule.paths ? []
    return rule.profileName if paths.length == 0
    requestPath = SiteProxy.pathOf request
    return null unless requestPath
    for pattern in paths
      return rule.profileName if SiteProxy.pathMatch(pattern, requestPath)
    return null

  # 继承匹配：只按站点匹配，不看 paths（子资源路径通常与父页面无关）。
  # rule.subresource 为 false 时该规则不参与继承。
  matchInherited: (rule, host) ->
    return null unless rule and host and rule.site and rule.profileName
    return null if rule.subresource == false
    site = String(rule.site).toLowerCase()
    name = String(host).toLowerCase()
    return null unless site and name
    return rule.profileName if name == site
    return rule.profileName if rule.coverSubdomain and name.endsWith '.' + site
    return null

  # 从 URL 取主机名。非 http(s) 返回 null。
  hostOf: (url) ->
    return null unless url
    try
      parsed = Url.parse url
      return null unless parsed.hostname
      return String(parsed.hostname).toLowerCase()
    catch error
      return null

  # 统一解析入口：先直接匹配请求主机；未命中时按 documentUrl / originUrl 继承。
  # options = {
  #   subresourceEnabled: Boolean     # 全局开关
  #   documentUrl: String             # 发起请求的文档 URL（Firefox requestDetails.documentUrl）
  #   originUrl: String               # 发起请求的源 URL（Firefox requestDetails.originUrl）
  #   type: String                    # 请求类型，main_frame 不继承
  # }
  # 返回 {profileName, via}；via = 'direct' / 'document' / 'origin' / null
  resolve: (rules, request, options = {}) ->
    rules ?= []
    for rule in rules
      name = SiteProxy.match(rule, request)
      return {profileName: name, via: 'direct'} if name

    return {profileName: null, via: null} unless options.subresourceEnabled is true
    return {profileName: null, via: null} if NAV_TYPES.indexOf(options.type) >= 0

    parents = []
    if options.documentUrl
      host = SiteProxy.hostOf(options.documentUrl)
      parents.push({host: host, via: 'document'}) if host and host != request.host
    if options.originUrl
      host = SiteProxy.hostOf(options.originUrl)
      parents.push({host: host, via: 'origin'}) if host and host != request.host

    for parent in parents
      for rule in rules
        name = SiteProxy.matchInherited(rule, parent.host)
        return {profileName: name, via: parent.via} if name
    return {profileName: null, via: null}

  # 取请求路径：优先 request.path，否则从 request.url 解析。
  pathOf: (request) ->
    if request.path? and request.path != ''
      return request.path
    return null unless request.url
    parsed = Url.parse request.url
    parsed.pathname or '/'

  # 通配路径匹配：* 匹配任意字符（含 /），其余字符按字面转义，保证段边界。
  pathMatch: (pattern, path) ->
    return false unless pattern and path != null
    p = String(pattern).toLowerCase()
    s = String(path).toLowerCase()
    parts = p.split('*').map (part) ->
      part.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')
    new RegExp('^' + parts.join('.*') + '$').test s

# 有界 LRU 决策缓存：热路径上避免重复遍历规则与正则。
class DecisionCache
  constructor: (@limit = 2048) ->
    @map = new Map()

  get: (key) ->
    return undefined unless @map.has key
    value = @map.get key
    @map.delete key
    @map.set key, value
    value

  set: (key, value) ->
    @map.delete key
    @map.set key, value
    while @map.size > @limit
      oldest = @map.keys().next().value
      @map.delete oldest
    value

  clear: -> @map.clear()

SiteProxy.DecisionCache = DecisionCache

module.exports = SiteProxy
