# SiteProxy：站点代理白名单匹配引擎。
# 数据模型见 DESIGN.md §3：rule = {id, site, coverSubdomain, paths[], profileName}
# request 与 OmegaPac.Conditions.requestFromUrl 一致：{host, scheme, url}，
# 路径从 request.path 读取，缺失时从 request.url 解析。
'use strict'

Url = require 'url'

SiteProxy =
  # 匹配单条白名单规则；命中返回 profileName，否则 null。
  match: (rule, request) ->
    return null unless rule and request
    return null unless request.host and rule.site and rule.profileName
    site = (rule.site ? '').toLowerCase()
    host = (request.host ? '').toLowerCase()
    return null unless site and host

    # 主机匹配：精确相等，或 coverSubdomain 且为 site 的子域（含多级）。
    hostMatch = host == site
    unless hostMatch
      hostMatch = true if rule.coverSubdomain and host.endsWith '.' + site
    return null unless hostMatch

    # 路径匹配：paths 为空视为覆盖全路径。
    paths = rule.paths ? []
    return rule.profileName if paths.length == 0
    requestPath = SiteProxy.pathOf request
    return null unless requestPath
    for pattern in paths
      return rule.profileName if SiteProxy.pathMatch(pattern, requestPath)
    return null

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

module.exports = SiteProxy
