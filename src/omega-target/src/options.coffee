### @module omega-target/options ###
Promise = require 'bluebird'
Log = require './log'
Storage = require './storage'
OmegaPac = require 'omega-pac'
SiteProxy = OmegaPac.SiteProxy
jsondiffpatch = require 'jsondiffpatch'
# 纯函数模块：Auto-Switch 规则集文本解析 / 导出（ui/rule-import.js，UMD）。
RuleImport = require '../../../ui/rule-import.js'


generateSHA256 = (text) ->
  return new Promise((resolve, reject) ->
    encoder = new TextEncoder()
    data = encoder.encode(text)
    crypto.subtle.digest("SHA-256", data).then((hashBuffer) ->
      # 将 ArrayBuffer 转换为十六进制字符串
      hashArray = Array.from(new Uint8Array(hashBuffer))
      hashHex = hashArray.map((byte) ->
        byte.toString(16).padStart(2, '0')).join('')
      # 输出 SHA-256 哈希值
      resolve(hashHex)
    ).catch((e) ->
      console.log('eee', e)
      reject(e)
    )
  )

PROFILETEMPPACKEY = '__tempZeroRuleListPac'
# 影响站点白名单 PAC 的顶层键；它们变化后必须重新下发代理配置。
SITE_PROXY_KEYS = ['siteProxyRules', 'siteProxyEnabled', 'siteProxySubresourceEnabled']
transformValueKeys = ['lastUpdate', 'ruleList', 'pacScript', 'sha256']

# 自动切换规则支持的条件类型，顺序与 UI 的条件下拉一致。
# 恒真/恒假（TrueCondition/FalseCondition）不看匹配模式，其余类型必须给模式。
SWITCH_CONDITION_TYPES = ['HostWildcardCondition', 'UrlWildcardCondition',
  'HostRegexCondition', 'UrlRegexCondition', 'KeywordCondition', 'BypassCondition',
  'IpCondition', 'HostLevelsCondition', 'WeekdayCondition', 'TimeCondition',
  'TrueCondition', 'FalseCondition']
SWITCH_EMPTY_PATTERN_TYPES = ['TrueCondition', 'FalseCondition']
# 支持 `|` 多模式的条件类型；录入时按 `|` 拆分并去掉各项首尾空白。
SWITCH_MULTI_PATTERN_TYPES = ['HostWildcardCondition', 'UrlWildcardCondition']

# 固定代理端点允许的协议（ftp 不是合法的代理端点协议）。
FIXED_PROXY_SCHEMES = ['http', 'https', 'socks4', 'socks5']
# 按协议分设的代理分支：协议 → FixedProfile 字段名。
PER_PROTOCOL_PROPS =
  http: 'proxyForHttp'
  https: 'proxyForHttps'
  ftp: 'proxyForFtp'
# FixedProfile.auth 的合法键：各代理分支名 + all 兜底（见 ProxyAuth.setProxies）。
AUTH_PROPS = ['fallbackProxy', 'proxyForHttp', 'proxyForHttps', 'proxyForFtp', 'all']
AUTH_ALIASES =
  http: 'proxyForHttp'
  https: 'proxyForHttps'
  ftp: 'proxyForFtp'
PROFILE_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/
# 可以导入/导出的 profile 类型（内置的 direct/system 不在此列）。
IMPORTABLE_PROFILE_TYPES = ['FixedProfile', 'PacProfile', 'SwitchProfile',
  'VirtualProfile', 'RuleListProfile']

# RuleListProfile 支持的三种文本格式（插入顺序与格式选择器一致）。
RULE_LIST_FORMATS = ['Switchy', 'AutoProxy', 'Omega']
# 导出时剔除的运行时字段；RuleListProfile 的 pacScript 由 ruleList 生成，也一并剔除。
EXPORT_INTERNAL_KEYS = ['revision', 'lastUpdate', 'sha256', 'isTempPacProfile', 'builtin']

# GeoSpoof 校验上限与收藏上限（GEO §5.3 / §6.3）。
MAX_SITE_LOCATIONS = 50
MAX_PATTERNS_PER_SITE_LOCATION = 10
MAX_FAVORITES = 50
GEO_MAX_PATTERN_LENGTH = 2048
GEO_MAX_HOST_LENGTH = 253
GEO_MAX_LABEL_LENGTH = 63
# P3-GEO-06：每站点位置编辑器（GEO §6.4.5）的 8 个结构化错误码。
SITE_LOCATION_ERROR_CODES = ['INVALID_PATTERN', 'PATTERN_IN_USE', 'AT_CAPACITY',
  'TOO_MANY_PATTERNS', 'INVALID_LOCATION', 'TIMEZONE_UNAVAILABLE',
  'STORAGE_ERROR', 'SUPERSEDED']
# P2-GEO-03：外链列表（list:https://…）允许的扩展名。
GEO_LIST_LINK_EXTENSIONS = ['.txt', '.list', '.conf', '.yaml', '.yml']
# 通用设置导出/导入的 '-' 前缀选项键（与 default_options.coffee 对齐）。
GENERAL_OPTION_KEYS = ['-enableQuickSwitch', '-refreshOnProfileChange',
  '-startupProfileName', '-quickSwitchProfiles', '-revertProxyChanges',
  '-confirmDeletion', '-showInspectMenu', '-addConditionsToBottom',
  '-showResultProfileOnActionBadgeText', '-showExternalProfile',
  '-downloadInterval', '-customCss', '-monitorWebRequests',
  '-uiLanguage', '-exportLegacyRuleList']
BOOLEAN_OPTION_KEYS = ['-enableQuickSwitch', '-refreshOnProfileChange',
  '-revertProxyChanges', '-confirmDeletion', '-showInspectMenu',
  '-addConditionsToBottom', '-showResultProfileOnActionBadgeText',
  '-showExternalProfile', '-monitorWebRequests', '-exportLegacyRuleList']
# exportAll 在缺失时补上的默认值（与 default_options.coffee 对齐）。
GENERAL_OPTION_DEFAULTS =
  '-enableQuickSwitch': false
  '-refreshOnProfileChange': true
  '-startupProfileName': ''
  '-quickSwitchProfiles': []
  '-revertProxyChanges': true
  '-confirmDeletion': true
  '-showInspectMenu': true
  '-addConditionsToBottom': false
  '-showResultProfileOnActionBadgeText': false
  '-showExternalProfile': true
  '-downloadInterval': 1440
  '-customCss': ''
  '-monitorWebRequests': true
  '-uiLanguage': ''
  '-exportLegacyRuleList': false

makeCodedError = (code, message, args) ->
  err = new Error(message)
  err.code = code
  # P3-GEO-06：background 的 encodeError 只透传 name/message，把结构化错误码同步为
  # name，UI 才能在真实消息通道上按 err.name 识别 8 个错误码。
  err.name = code
  err.args = args if args?
  err

# A single leading underscore hides a custom profile from popup pickers.
# Double underscore remains reserved for internal/imported data and is rejected
# by addProfile / renameProfile before this helper is called.
applyHiddenProfileFlag = (profile) ->
  return profile unless profile? and typeof profile.name == 'string'
  if profile.name.charAt(0) == '_'
    profile.hidden = true
  else
    delete profile.hidden
  profile

# Rule notes are single-line annotations kept with a SwitchProfile rule and
# emitted as `@note ...` by the Switchy composer.
normalizeRuleNote = (note) ->
  return '' unless note? and typeof note == 'string'
  note.replace(/[\r\n]+/g, ' ').trim()

geoPatternFail = (message, code = 'INVALID_PATTERN') ->
  {ok: false, code: code, message: message}

###*
# 规范化并校验一条 GeoSpoof 匹配模式（GEO §3.2 / §3.5.6）。
# 语法：[scheme://]（scheme ∈ http|https|*）[*.|=]host[:port][/path]。
# host 支持 IDN（NFC + 小写 + punycode）；通配符只能是最左侧的 `*.` 标签。
# @param {String} raw 原始模式。
# @param {Boolean} allowPath 是否允许 `/path`。
# @param {Boolean} allowBareStar 是否允许裸 `*` 主机。
# @returns {{ok: Boolean, pattern: String, code: String, message: String}}
###
normalizeGeoPattern = (raw, allowPath, allowBareStar) ->
  return geoPatternFail('匹配模式不能为空') unless typeof raw == 'string'
  text = raw.trim()
  return geoPatternFail('匹配模式不能为空') unless text
  if text.length > GEO_MAX_PATTERN_LENGTH
    return geoPatternFail("匹配模式过长（最多 #{GEO_MAX_PATTERN_LENGTH} 个字符）")
  if /[\s\u0000-\u001f]/.test(text)
    return geoPatternFail('匹配模式不能包含空白或控制字符')
  if /[?#]/.test(text)
    return geoPatternFail('匹配模式不支持查询参数（?）或片段（#）')
  if /[\^$()\[\]{}|\\]/.test(text)
    return geoPatternFail('匹配模式不支持正则表达式语法')
  scheme = ''
  rest = text
  schemeMatch = /^(\*|https?):\/\//i.exec(text)
  if schemeMatch
    scheme = schemeMatch[1].toLowerCase()
    rest = text.slice(schemeMatch[0].length)
  else if text.indexOf('://') >= 0
    return geoPatternFail('仅支持 http、https 或 * 协议')
  path = ''
  slash = rest.indexOf('/')
  if slash >= 0
    return geoPatternFail('每站点位置的匹配模式不支持路径') unless allowPath
    path = rest.slice(slash)
    rest = rest.slice(0, slash)
  hostPort = rest
  return geoPatternFail('缺少主机名') unless hostPort
  port = ''
  colon = hostPort.lastIndexOf(':')
  if colon >= 0
    return geoPatternFail('不支持 IPv6 地址') if hostPort.indexOf(':') != colon
    portStr = hostPort.slice(colon + 1)
    hostPort = hostPort.slice(0, colon)
    return geoPatternFail('端口需为 1 ~ 65535 的整数') unless /^[0-9]{1,5}$/.test(portStr)
    portNum = parseInt(portStr, 10)
    return geoPatternFail('端口需为 1 ~ 65535 的整数') unless portNum >= 1 and portNum <= 65535
    port = ':' + portNum
  return geoPatternFail('缺少主机名') unless hostPort
  if hostPort.indexOf('[') >= 0 or hostPort.indexOf(']') >= 0
    return geoPatternFail('不支持 IPv6 地址')
  host = hostPort.normalize('NFC').toLowerCase().replace(/\.$/, '')
  return geoPatternFail('缺少主机名') unless host
  prefix = if scheme then scheme + '://' else ''
  if host == '*'
    return geoPatternFail('每站点位置的匹配模式不支持裸 * 通配') unless allowBareStar
    return {ok: true, pattern: prefix + '*' + port + path}
  wildcard = ''
  if host.indexOf('*') >= 0
    if host.slice(0, 2) == '*.'
      wildcard = '*.'
      host = host.slice(2)
    else
      return geoPatternFail('通配符只能作为最左侧的 *. 标签使用')
    return geoPatternFail('缺少主机名') unless host
    return geoPatternFail('通配符只能位于最左侧标签') if host.indexOf('*') >= 0
  else if host.charAt(0) == '='
    wildcard = '='
    host = host.slice(1)
    return geoPatternFail('缺少主机名') unless host
  return geoPatternFail('通配符只能位于最左侧标签') if host.indexOf('*') >= 0
  ascii = host
  if /[^\x00-\x7f]/.test(host)
    try
      ascii = new URL('http://' + host + '/').hostname
    catch e
      return geoPatternFail('域名格式不正确：' + host)
    ascii = ascii.replace(/\.$/, '')
  return geoPatternFail('域名格式不正确：' + host) unless ascii
  if ascii.length > GEO_MAX_HOST_LENGTH
    return geoPatternFail("域名过长（最多 #{GEO_MAX_HOST_LENGTH} 个字符）")
  for label in ascii.split('.')
    return geoPatternFail('域名标签不能为空') unless label.length > 0
    if label.length > GEO_MAX_LABEL_LENGTH
      return geoPatternFail("域名标签过长（最多 #{GEO_MAX_LABEL_LENGTH} 个字符）")
    unless /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
      return geoPatternFail('域名格式不正确：' + host)
  {ok: true, pattern: prefix + wildcard + ascii + port + path}

###*
# P2-GEO-03：校验并规范化一条外链列表地址（`list:https://…` 或裸 `https://…`）。
# 仅允许 https、不得内嵌凭据、总长度 ≤ GEO_MAX_PATTERN_LENGTH，且路径以
# .txt / .list / .conf / .yaml / .yml 结尾。返回统一的 `list:https://…` 形式。
# @param {String} raw 原始地址。
# @returns {{ok: true, link: String}|{ok: false, code: String, message: String}}
###
normalizeGeoListLink = (raw) ->
  return geoPatternFail('列表链接应为字符串') if typeof raw != 'string'
  text = raw.trim()
  return geoPatternFail('列表链接不能为空') unless text
  if text.length > GEO_MAX_PATTERN_LENGTH
    return geoPatternFail("列表链接过长（最多 #{GEO_MAX_PATTERN_LENGTH} 个字符）")
  if /[\s\u0000-\u001f\u007f]/.test(text)
    return geoPatternFail('列表链接不能包含空白或控制字符')
  body = text
  hadPrefix = false
  if /^list:/i.test(body)
    hadPrefix = true
    body = body.slice(5).trim()
  return geoPatternFail('列表链接不能为空') unless body
  if body.length > GEO_MAX_PATTERN_LENGTH
    return geoPatternFail("列表链接过长（最多 #{GEO_MAX_PATTERN_LENGTH} 个字符）")
  unless /^https:\/\//i.test(body)
    if /^[a-z][a-z0-9+.-]*:/i.test(body)
      return geoPatternFail('列表链接仅支持 https')
    return geoPatternFail(if hadPrefix then 'list: 后应为 https:// 链接' else '列表链接仅支持 https:// 地址')
  if body.indexOf('\\') >= 0
    return geoPatternFail('列表链接格式无效')
  authority = body.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/, 1)[0]
  if authority.indexOf('@') >= 0
    return geoPatternFail('列表链接不能包含用户名或密码')
  parsed = null
  try
    parsed = new URL(body)
  catch e
    return geoPatternFail('列表链接格式无效')
  return geoPatternFail('列表链接仅支持 https') unless parsed.protocol == 'https:'
  if parsed.username or parsed.password or authority.indexOf('@') >= 0
    return geoPatternFail('列表链接不能包含用户名或密码')
  return geoPatternFail('列表链接缺少主机名') unless parsed.hostname
  if parsed.href.length > GEO_MAX_PATTERN_LENGTH
    return geoPatternFail("列表链接过长（最多 #{GEO_MAX_PATTERN_LENGTH} 个字符）")
  pathname = (parsed.pathname or '').toLowerCase()
  base = pathname.slice(pathname.lastIndexOf('/') + 1)
  ext = ''
  for candidate in GEO_LIST_LINK_EXTENSIONS
    if pathname.length > candidate.length and pathname.slice(-candidate.length) == candidate and base.length > candidate.length
      ext = candidate
      break
  unless ext
    return geoPatternFail('列表链接须指向 ' + GEO_LIST_LINK_EXTENSIONS.join(' / ') + ' 文件')
  {ok: true, link: 'list:' + parsed.href}

###*
# 判断一条 scopeList 原文是否应作为外链列表地址处理：显式 `list:` 前缀，
# 或裸 http(s) URL 且路径以列表扩展名结尾（交由 normalizeGeoListLink 统一校验）。
###
looksLikeGeoListLink = (text) ->
  return true if /^list:/i.test(text)
  return false unless /^https?:\/\//i.test(text)
  pathPart = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[?#]/, 1)[0]
  /\.(?:txt|list|conf|ya?ml)$/i.test(pathPart)

###*
# P2-GEO-02：校验并规范化一条站点组 token `geosite:<name>[@<attr>]…`。
# name ≤64、attr ≤32、属性 ≤32 个，字符集仅 [a-z0-9!-]；属性去重升序，空标签拒绝。
# @returns {{ok: true, token: String}|{ok: false, code: String, message: String}}
###
normalizeGeositeToken = (raw) ->
  return geoPatternFail('站点组 token 应为字符串') if typeof raw != 'string'
  text = raw.trim()
  return geoPatternFail('站点组 token 不能为空') unless text
  return geoPatternFail('站点组 token 须以 geosite: 开头') unless /^geosite:/.test(text)
  parts = text.slice(8).split('@')
  name = parts[0]
  return geoPatternFail('站点组名称不能为空') unless name
  return geoPatternFail('站点组名称过长（最多 64 个字符）') if name.length > 64
  return geoPatternFail('站点组名称只能包含小写字母、数字、! 与 -') unless /^[a-z0-9!-]+$/.test(name)
  seen = {}
  attrs = []
  for i in [1...parts.length]
    attr = parts[i]
    return geoPatternFail('站点组属性标签不能为空') unless attr
    return geoPatternFail('站点组属性标签过长（最多 32 个字符）') if attr.length > 32
    return geoPatternFail('站点组属性标签只能包含小写字母、数字、! 与 -') unless /^[a-z0-9!-]+$/.test(attr)
    unless seen[attr]
      seen[attr] = true
      attrs.push attr
  return geoPatternFail('站点组属性标签过多（最多 32 个）') if attrs.length > 32
  attrs.sort()
  suffix = ''
  suffix += '@' + attr for attr in attrs
  {ok: true, token: 'geosite:' + name + suffix}

###*
# 生成下一个收藏 id（Date.now() 的数字串；同毫秒内递增避免碰撞）。
###
nextFavoriteId = (seen) ->
  n = Date.now()
  n++ while seen[String(n)]
  String(n)

###*
# 把一条原始数据规范化为收藏条目（GEO §6.3.1）。
# label 非空覆盖显示名；为 null/空白时回退 city。
# @returns {{favorite: {}}|{error: Error}}
###
normalizeFavorite = (raw) ->
  unless raw and typeof raw == 'object' and not Array.isArray(raw)
    return {error: makeCodedError('INVALID_LOCATION', '收藏条目应为对象')}
  latRaw = if raw.latitude? then raw.latitude else raw.lat
  lngRaw = if raw.longitude? then raw.longitude else raw.lng
  lat = Number(latRaw)
  lng = Number(lngRaw)
  unless latRaw? and latRaw isnt '' and isFinite(lat) and lat >= -90 and lat <= 90
    return {error: makeCodedError('INVALID_LOCATION', '收藏纬度需在 -90 ~ 90 之间')}
  unless lngRaw? and lngRaw isnt '' and isFinite(lng) and lng >= -180 and lng <= 180
    return {error: makeCodedError('INVALID_LOCATION', '收藏经度需在 -180 ~ 180 之间')}
  str = (v) ->
    if typeof v == 'string' then v.trim() else if v? then String(v).trim() else ''
  city = str(raw.city)
  country = str(raw.country)
  displayName = str(raw.displayName)
  if not displayName
    displayName = [city, country].filter((s) -> s).join(', ')
  if not displayName
    displayName = lat.toFixed(4) + ', ' + lng.toFixed(4)
  label = str(raw.label)
  label = null unless label
  id = str(raw.id)
  favorite =
    id: id
    latitude: lat
    longitude: lng
    city: city
    country: country
    displayName: displayName
    label: label
  {favorite: favorite}

###*
# 宽松读取已存储的收藏列表：跳过非法条目、补全 id（只读路径）。
###
normalizeFavorites = (list) ->
  return [] unless Array.isArray(list)
  out = []
  seen = {}
  for raw, i in list
    result = normalizeFavorite(raw)
    continue if result.error
    fav = result.favorite
    fav.id = 'fav-' + i unless fav.id
    if seen[fav.id]
      fav.id = fav.id + '-' + i
    seen[fav.id] = true
    out.push fav
  out

###*
# 严格校验待写入的收藏列表（保存/导入路径）。
# @returns {{favorites: Array}|{error: Error}}
###
normalizeFavoritesStrict = (list) ->
  unless Array.isArray(list)
    return {error: makeCodedError('INVALID_LOCATION', '收藏列表应为数组')}
  if list.length > MAX_FAVORITES
    return {error: makeCodedError('AT_CAPACITY', "最多收藏 #{MAX_FAVORITES} 个地点")}
  out = []
  seen = {}
  for raw in list
    result = normalizeFavorite(raw)
    return {error: result.error} if result.error
    fav = result.favorite
    if not fav.id or seen[fav.id]
      fav.id = nextFavoriteId(seen)
    seen[fav.id] = true
    out.push fav
  {favorites: out}

###*
# P3-GEO-06：校验并解析 IANA 时区名（GEO §6.4.4）。
# 拒绝固定偏移 fallback（`Etc/GMT±N` 与纯数字偏移），避免把估算时区持久化。
# @param {String} value 候选 IANA 时区名。
# @returns {{ok: true, timezone: String}|{ok: false, code: String, message: String}}
###
resolveIanaTimezone = (value) ->
  return geoPatternFail('缺少可用的 IANA 时区', 'TIMEZONE_UNAVAILABLE') unless typeof value == 'string' and value.trim()
  text = value.trim()
  if /^etc\/gmt/i.test(text) or /^[+-]?\d+(?:[:.]\d+)?$/.test(text)
    return geoPatternFail('不接受固定偏移时区：' + text, 'TIMEZONE_UNAVAILABLE')
  try
    resolved = new Intl.DateTimeFormat('en-US', {timeZone: text}).resolvedOptions().timeZone
  catch e
    return geoPatternFail('无法解析 IANA 时区：' + text, 'TIMEZONE_UNAVAILABLE')
  return geoPatternFail('无法解析 IANA 时区：' + text, 'TIMEZONE_UNAVAILABLE') unless resolved
  # 新版 V8 的 Intl 也接受 `+09:00` 这类偏移串：固定偏移一律视为 fallback 拒绝。
  if /^etc\/gmt/i.test(resolved) or /^[+-]/.test(resolved)
    return geoPatternFail('不接受固定偏移时区：' + text, 'TIMEZONE_UNAVAILABLE')
  {ok: true, timezone: resolved}

###*
# P3-GEO-06：把 Sites 多 chip 输入（数组或逗号分隔字符串）规范化为站点列表。
# 每个 chip 可为普通匹配模式、`geosite:` 站点组或 `list:` 外链；去重后最多 10 个。
# @param {Array|String} input chip 数组或逗号分隔文本。
# @returns {{ok: true, patterns: Array<String>}|{ok: false, code: String, message: String}}
###
normalizeSiteChips = (input) ->
  if Array.isArray(input)
    list = input
  else if typeof input == 'string'
    list = input.split(',')
  else if input?
    return geoPatternFail('站点列表应为数组或逗号分隔的字符串')
  else
    list = []
  out = []
  seen = {}
  for raw in list
    text = if typeof raw == 'string' then raw.trim() else ''
    continue unless text
    if /^geosite:/i.test(text)
      text = 'geosite:' + text.slice(8)
      checked = normalizeGeositeToken(text)
      return geoPatternFail(checked.message, checked.code) unless checked.ok
      token = checked.token
    else if looksLikeGeoListLink(text)
      listed = normalizeGeoListLink(text)
      return geoPatternFail(listed.message, listed.code) unless listed.ok
      token = listed.link
    else
      res = normalizeGeoPattern(text, false, false)
      return geoPatternFail(res.message, res.code) unless res.ok
      token = res.pattern
    key = token.toLowerCase()
    continue if seen[key]
    seen[key] = true
    out.push token
  return geoPatternFail('每站点位置的站点不能为空') unless out.length
  if out.length > MAX_PATTERNS_PER_SITE_LOCATION
    return geoPatternFail("每个站点位置最多 #{MAX_PATTERNS_PER_SITE_LOCATION} 个站点", 'TOO_MANY_PATTERNS')
  {ok: true, patterns: out}

###*
# P3-GEO-06：生成下一个每站点位置 id（`loc-<n>`，跳过已占用编号）。
###
nextSiteLocationId = (list) ->
  seen = {}
  for loc in list
    seen[String(loc.id)] = true if loc?.id?
  n = list.length
  n++ while seen['loc-' + n]
  'loc-' + n

###*
# P3-GEO-06：重校验一条已存储的每站点位置（GEO §6.4.4）。
# 不修改存储，仅返回规范化条目或结构化 issue（code 属 8 个错误码）。
# @returns {{ok: true, siteLocation: {}}|{ok: false, issue: {}}}
###
validateStoredSiteLocation = (raw, index, seenIds, usedPatterns) ->
  makeIssue = (code, message) ->
    issueId = if raw?.id? then String(raw.id) else null
    {ok: false, issue: {index: index, id: issueId, code: code, message: message}}
  return makeIssue('INVALID_LOCATION', '每站点位置格式不正确') unless raw and typeof raw == 'object' and not Array.isArray(raw)
  id = if raw.id? then String(raw.id) else 'loc-' + index
  return makeIssue('INVALID_LOCATION', '每站点位置 id 重复：' + id) if seenIds[id]
  chips = if raw.sites? then raw.sites else raw.patterns
  checked = normalizeSiteChips(chips)
  return makeIssue(checked.code, checked.message) unless checked.ok
  lat = Number(raw.lat)
  lng = Number(raw.lng)
  return makeIssue('INVALID_LOCATION', '每站点位置纬度需在 -90 ~ 90 之间') unless raw.lat? and isFinite(lat) and lat >= -90 and lat <= 90
  return makeIssue('INVALID_LOCATION', '每站点位置经度需在 -180 ~ 180 之间') unless raw.lng? and isFinite(lng) and lng >= -180 and lng <= 180
  accuracy = if raw.accuracy? then Number(raw.accuracy) else 10
  tzOffset = if raw.tzOffset? then Number(raw.tzOffset) else 0
  return makeIssue('INVALID_LOCATION', '每站点位置精度需为非负数') unless isFinite(accuracy) and accuracy >= 0
  return makeIssue('INVALID_LOCATION', '每站点位置时区偏移需在 -12 ~ 14 之间') unless isFinite(tzOffset) and tzOffset >= -12 and tzOffset <= 14
  timezone = null
  if typeof raw.timezone == 'string' and raw.timezone.trim()
    resolved = resolveIanaTimezone(raw.timezone)
    return makeIssue(resolved.code, resolved.message) unless resolved.ok
    timezone = resolved.timezone
  for p in checked.patterns
    key = p.toLowerCase()
    return makeIssue('PATTERN_IN_USE', "站点 #{p} 已被其他每站点位置使用") if usedPatterns[key]
    usedPatterns[key] = true
  seenIds[id] = true
  siteLocation =
    id: id
    patterns: checked.patterns
    lat: lat
    lng: lng
    accuracy: accuracy
    tzOffset: tzOffset
    label: if typeof raw.label == 'string' then raw.label else ''
  siteLocation.timezone = timezone if timezone
  {ok: true, siteLocation: siteLocation}

generateProfileTempPac = (profile) ->
  tempProfile = OmegaPac.Profiles.create(PROFILETEMPPACKEY, profile.profileType)
  tempProfile.defaultProfileName = profile.defaultProfileName
  tempProfile.format = profile.format
  tempProfile.matchProfileName = profile.matchProfileName
  tempProfile.ruleList = profile.ruleList
  tempProfile.isTempPacProfile = true
  options = {}
  nameKey = OmegaPac.Profiles.nameAsKey(tempProfile.name)
  options[nameKey] = tempProfile
  profileNotFound = -> 'ignore'

  ast = OmegaPac.PacGenerator.script(options, tempProfile.name,
    profileNotFound: profileNotFound)
  pac = ast.print_to_string(beautify: true, comments: true)
  pac = OmegaPac.PacGenerator.ascii(pac)
  return pac




class Options
  ###*
  # The entire set of options including profiles and other settings.
  # @typedef OmegaOptions
  # @type {object}
  ###

  ###*
  # All the options, in a map from key to value.
  # @type OmegaOptions
  ###
  _options: null
  _storage: null
  _state: null
  _currentProfileName: null
  _revertToProfileName: null
  _watchingProfiles: {}
  _tempProfile: null
  _tempProfileActive: false
  fallbackProfileName: 'system'
  _isSystem: false
  debugStr: 'Options'

  ready: null

  @ProfileNotExistError: class ProfileNotExistError extends Error
    constructor: (@profileName) ->
      super.constructor("Profile #{@profileName} does not exist!")

  @NoOptionsError:
    class NoOptionsError extends Error
      constructor: -> super

  ###*
  # Transform options values (especially profiles) for syncing.
  # @param {{}} value The value to transform
  # @param {{}} key The key of the options
  # @returns {{}} The transformed value
  ###
  @transformValueForSync: (value, key) ->
    if key is '-customCss'
      return undefined
    if key[0] == '+'
      if OmegaPac.Profiles.updateUrl(value)
        profile = {}
        for k, v of value
          continue if transformValueKeys.indexOf(k) >= 0
          profile[k] = v
        value = profile
    return value

  constructor: (@_storage, @_state, @log, @sync, @proxyImpl) ->
    @_options = {}
    @_tempProfileRules = {}
    @_tempProfileRulesByProfile = {}
    @_storage ?= Storage()
    @_state ?= Storage()
    @log ?= Log


  ###
  # 拆开比较合理些
  ###
  initWithOptions: (options, startupCheck) ->
    if not options?
      @init(startupCheck)
    else
      @ready = @_storage.remove().then(=>
        @_storage.set(options)
      ).then =>
        @init(startupCheck)

  ###*
  # Attempt to load options from local and remote storage.
  # @param {?{}} args Extra arguments
  # @param {number=3} args.retry Number of retries before giving up.
  # @returns {Promise<OmegaOptions>} The loaded options
  ###
  loadOptions: ({retry} = {}) ->
    retry ?= 3
    @_syncWatchStop?()
    @_syncWatchStop = null
    @_watchStop?()
    @_watchStop = null

    loadRaw = if options? then Promise.resolve(options) else
      if not @sync?
        @_state.set({'syncOptions': 'unsupported'})
        @_storage.get(null)
      else
        @_state.get({
          'syncOptions': ''
          'gistId': ''
          'gistToken': ''
          'syncUsername': ''
          'syncBackendType': ''
        }).then((
          {syncOptions, gistId, gistToken, syncUsername, syncBackendType}
        ) =>
          unless gistId
            unless syncOptions is 'disabled'
              syncOptions = 'pristine'
            @_state.set({'syncOptions': syncOptions})
          @sync.enabled = syncOptions is 'sync'
          unless @sync.enabled
            @_storage.get(null)
          else
            @sync.init({
              gistId, gistToken, username: syncUsername, syncBackendType
            }).catch((e) ->
              console.log('sync init fail::', e)
            )
            @_syncWatchStop =
              @sync.watchAndPull(@_storage, @updateProfile.bind(this))
            @sync.copyTo(@_storage).catch(Storage.StorageUnavailableError, =>
              console.error('Warning: Sync storage is not available in this ' +
                'browser! Disabling options sync.')
              @_syncWatchStop?()
              @_syncWatchStop = null
              @sync = null
              @_state.set({'syncOptions': 'unsupported'})
            ).then =>
              @_storage.get(null)
        )

    @optionsLoaded = loadRaw.then((options) =>
      @upgrade(options)
    ).then(([options, changes]) =>
      @_storage.apply(changes: changes).return(options)
    ).tap((options) =>
      @_options = options
      @_watchStop = @_watch()
      # Try to set syncOptions to some value if not initialized.
      @_state.get({'syncOptions': ''}).then ({syncOptions}) =>
        return if syncOptions
        @_state.set({'syncOptions': 'conflict'})
        @sync.storage.get('schemaVersion').then ({schemaVersion}) =>
          @_state.set({'syncOptions': 'pristine'}) if not schemaVersion
    ).catch (e) =>
      return Promise.reject(e) unless retry > 0

      getFallbackOptions = Promise.resolve().then =>
        if e instanceof NoOptionsError
          @_state.get({
            'firstRun': 'new'
            'web.switchGuide': 'showOnFirstUse'
          }).then (items) => @_state.set(items)
          return null unless @sync?
          @sync.getBuiltInSyncConfig().then((builtInSyncConfig) =>
            @_state.get({
              'syncOptions': ''
              'lastGistCommit': ''
            }).then((syncConfig) =>
              syncOptions = syncConfig.syncOptions
              if !!builtInSyncConfig
                @_state.set({
                  'firstRun': '',
                  'web.switchGuide': ''
                })
                {
                  gistId, gistToken, lastGistCommit, syncUsername
                  syncBackendType
                } = builtInSyncConfig
                if syncConfig.lastGistCommit isnt lastGistCommit
                  if syncOptions in ['pristine', 'conflict']
                    @_state.set({
                      syncOptions: 'conflict'
                    }).then( =>
                      @setOptionsSync(true, {
                        gistId,
                        gistToken,
                        username: syncUsername,
                        syncBackendType,
                        useBuiltInSync: true,
                        force: true
                      })
                    )
                    return
              return if syncOptions == 'conflict'
              # Try to fetch options from sync storage.
              return @sync.storage.get(null).then((options) =>
                if not options['schemaVersion']
                  @_state.set({'syncOptions': 'pristine'})
                  return null
                else
                  @_state.set({'syncOptions': 'sync'})
                  @sync.enabled = true
                  @log.log('Options#loadOptions::fromSync', options)
                  options
              ).catch(-> null)
            )
          )
        else
          @log.error(e.stack)
          # Some serious error happened when loading options. Disable syncing
          # and use fallback options.
          @_state.remove(['syncOptions'])
          return null

      getFallbackOptions.then (options) =>
        options ?= @parseOptions(@getDefaultOptions())
        if @sync?
          prevEnabled = @sync.enabled
          @sync.enabled = false
        @_storage.remove().then(=>
          @_storage.set(options)
        ).then =>
          @sync.enabled = prevEnabled if @sync?
          @loadOptions({retry: retry - 1})

  ###*
  # Attempt to initialize (or reinitialize) options.
  # @returns {Promise<OmegaOptions>} A promise that is fulfilled on ready.
  ###
  init: (startupCheck = -> true) ->
    # startupProfileName 如果为空，就使用当前的 currentProfileName
    # 如果没有 currentProfileName, 就使用默认的 fallbackProfileName
    @ready = @loadOptions().then(=>
      if startupCheck() and
      @_options['-startupProfileName']
        console.log(
          'apply browser restart startup profile',
          @_options['-startupProfileName']
        )
        @applyProfile(@_options['-startupProfileName'])
      else
        @_state.get({
          'currentProfileName': @fallbackProfileName
          'isSystemProfile': false
        }).then (st) =>
          console.log('apply init startup profile', st)
          if st['isSystemProfile']
            @applyProfile('system')
          else
            @applyProfile(st['currentProfileName'] || @fallbackProfileName)
    ).catch((err) =>
      if not err instanceof ProfileNotExistError
        @log.error(err)
      @applyProfile(@fallbackProfileName)
    ).catch((err) =>
      @log.error(err)
    ).then => @getAll()

    @ready.then =>
      #@sync.requestPush(@_options) if @sync?.enabled

      @_state.get({'firstRun': ''}).then ({firstRun}) =>
        if firstRun
          @onFirstRun(firstRun)
          # 首次运行标记必须消费掉：否则每次浏览器启动、Service Worker 重启都会再次打开选项页。
          @_state.set({'firstRun': ''})

      if @_options['-downloadInterval'] > 0
        @updateProfile()

    return @ready

  toString: -> "<Options>"

  ###*
  # Return a localized, human-readable description of the given profile.
  # In base class, this method is not implemented and will always return null.
  # @param {?{}} profile The profile to print
  # @returns {string} Description of the profile with details
  ###
  printProfile: (profile) -> null

  ###*
  # Upgrade options from previous versions.
  # For now, this method only supports schemaVersion 1 and 2. If so, it upgrades
  # the options to version 2 (the latest version). Otherwise it rejects.
  # It is recommended for the derived classes to call super() two times in the
  # beginning and in the end of the implementation to check the schemaVersion
  # and to apply future upgrades, respectively.
  # Example: super(options).catch -> super(doCustomUpgrades(options), changes)
  # @param {?OmegaOptions} options The legacy options to upgrade
  # @param {{}={}} changes Previous pending changes to be applied. Default to
  # an empty dictionary. Please provide this argument when calling super().
  # @returns {Promise<[OmegaOptions, {}]>} The new options and the changes.
  ###
  upgrade: (options, changes) ->
    changes ?= {}
    version = options?['schemaVersion']
    if version == 1
      autoDetectUsed = false
      OmegaPac.Profiles.each options, (key, profile) ->
        if not autoDetectUsed
          refs = OmegaPac.Profiles.directReferenceSet(profile)
          if refs['+auto_detect']
            autoDetectUsed = true
      if autoDetectUsed
        options['+auto_detect'] = OmegaPac.Profiles.create(
          name: 'auto_detect'
          profileType: 'PacProfile'
          pacUrl: 'http://wpad/wpad.dat'
          color: '#00cccc'
        )
      version = changes['schemaVersion'] = options['schemaVersion'] = 2
    OmegaPac.Profiles.each options, (key, profile) ->
      if profile.syncOptions is 'disabled'
        delete profile['syncOptions']
        delete profile['syncError']
    if version == 2
      # Upgrade to schemaVersion 3: add the persistent siteProxyRules.
      unless Array.isArray(options['siteProxyRules'])
        options['siteProxyRules'] = []
        changes['siteProxyRules'] = []
      version = changes['schemaVersion'] = options['schemaVersion'] = 3
    if version == 3
      # Current schemaVersion.
      Promise.resolve([options, changes])
    else
      Promise.reject new Error("Invalid schemaVersion #{version}!")

  ###*
  # Parse options in various formats (including JSON & base64).
  # @param {OmegaOptions|string} options The options to parse
  # @returns {Promise<OmegaOptions>} The parsed options.
  ###
  parseOptions: (options) ->
    if typeof options == 'string'
      if options[0] != '{'
        try
          Buffer = require('buffer').Buffer
          options = new Buffer(options, 'base64').toString('utf8')
        catch _
          options = null
      options = try JSON.parse(options)
    if not options
      return throw new Error('Invalid options!')

    return options

  ###*
  # Reset the options to the given options or initial options.
  # @param {?OmegaOptions} options The options to set. Defaults to initial.
  # @returns {Promise<OmegaOptions>} The options just applied
  ###
  reset: (options) ->
    @log.method('Options#reset', this, arguments)
    options ?= @getDefaultOptions()
    _options = @parseOptions(options)
    @upgrade(_options).then ([opt]) =>
      # Disable syncing when resetting to avoid affecting sync storage.
      @sync.enabled = false if @sync?
      @_state.remove(['syncOptions'])
      @_watchStop?()
      @_watchStop = null
      @_storage.remove().then(=>
        @_storage.set(opt)
      ).then( =>
        @init()
      ).then =>
        if _options['-startupProfileName']
          @applyProfile(_options['-startupProfileName'])

  ###*
  # Called on the first initialization of options.
  # @param {reason} reason The value of 'firstRun' in state.
  ###
  onFirstRun: (reason) -> null

  ###*
  # Return the default options used initially and on resets.
  # @returns {?OmegaOptions} The default options.
  ###
  getDefaultOptions: -> require('./default_options')()

  ###*
  # Return all options.
  # @returns {?OmegaOptions} The options.
  ###
  # Returns the live options object. Profiles whose name starts with a single
  # underscore are marked `hidden: true` so popup pickers can skip them while
  # the profiles themselves remain fully usable.
  getAll: ->
    for own key, profile of @_options when key.charAt(0) == '+'
      continue unless profile? and typeof profile.name == 'string'
      if profile.name.charAt(0) == '_'
        profile.hidden = true
      else if profile.hidden? and not OmegaPac.Profiles.builtinProfiles[key]
        delete profile.hidden
    @_options

  ###*
  # Get profile by name.
  # @returns {?{}} The profile, or undefined if no such profile.
  ###
  profile: (name) -> OmegaPac.Profiles.byName(name, @_options)

  ###*
  # Apply the patch to the current options.
  # @param {jsondiffpatch} patch The patch to apply
  # @returns {Promise<OmegaOptions>} The updated options
  ###
  patch: (patch) ->
    return unless patch
    @log.method('Options#patch', this, arguments)
    
    @_options = jsondiffpatch.patch(@_options, patch)
    # Only set the keys whose values have changed.
    changes = {}
    for own key, delta of patch
      if delta.length == 3 and delta[1] == 0 and delta[2] == 0
        # [previousValue, 0, 0] indicates that the key was removed.
        changes[key] = undefined
      else
        changes[key] = @_options[key]

    @_setOptions(changes)

  _setOptions: (changes, args) =>
    removed = []
    checkRev = args?.checkRevision ? false
    profilesChanged = false
    currentProfileAffected = false
    for own key, value of changes
      if typeof value == 'undefined'
        delete @_options[key]
        removed.push(key)
        if key[0] == '+'
          profilesChanged = true
          if key == '+' + @_currentProfileName
            currentProfileAffected = 'removed'
      else
        if key[0] == '+'
          if checkRev and @_options[key]
            result = OmegaPac.Revision.compare(@_options[key].revision,
              value.revision)
            continue if result >= 0
          profilesChanged = true
          if value.profileType is 'RuleListProfile'
            value.pacScript = generateProfileTempPac(value)
        if key is '-builtinProfiles'
          currentProfileAffected = 'changed'
        @_options[key] = value
      if not currentProfileAffected and @_watchingProfiles[key]
        currentProfileAffected = 'changed'
      # 站点白名单不是 profile key，但 Chrome 的 PAC 是静态写入的，
      # 规则或总开关变化后必须重新下发，否则改动要等到切换 profile 才生效。
      if not currentProfileAffected and key in SITE_PROXY_KEYS and @_currentProfileName
        currentProfileAffected = 'changed'
    switch currentProfileAffected
      when 'removed'
        @applyProfile(@fallbackProfileName)
      when 'changed'
        @applyProfile(@_currentProfileName, update: false)
      else
        @_setAvailableProfiles() if profilesChanged
    if args?.persist ? true
      @sync?.requestPush(changes) if @sync?.enabled
      for key in removed
        delete changes[key]
      @_storage.set(changes).then =>
        @_storage.remove(removed)
        return @_options

  _watch: ->
    handler = (changes) =>
      if changes
        @_setOptions(changes, {checkRevision: true, persist: false})
      else
        # Initial update.
        changes = @_options

      refresh = changes['-refreshOnProfileChange']
      if refresh?
        @_state.set({'refreshOnProfileChange': refresh})

      customCss = changes['-customCss']
      if customCss?
        @_state.set({'customCss': csso.minify(customCss).css})

      if Object::hasOwnProperty.call changes, '-showExternalProfile'
        showExternal = changes['-showExternalProfile']
        if not showExternal?
          showExternal = true
          @_setOptions({'-showExternalProfile': true}, {persist: true})
        @_state.set({'showExternalProfile': showExternal})

      quickSwitchProfiles = changes['-quickSwitchProfiles']
      quickSwitchProfiles = @_cleanUpQuickSwitchProfiles(quickSwitchProfiles)
      if changes['-enableQuickSwitch']? or quickSwitchProfiles?
        @reloadQuickSwitch()
      if changes['-downloadInterval']?
        @schedule 'updateProfile', @_options['-downloadInterval']
      if changes['-showInspectMenu']? or changes == @_options
        showMenu = @_options['-showInspectMenu']
        if not showMenu?
          showMenu = true
          @_setOptions({'-showInspectMenu': true}, {persist: true})
        @setInspect(showMenu: showMenu)
      if changes['-monitorWebRequests']? or changes == @_options
        monitorWebRequests = @_options['-monitorWebRequests']
        if not monitorWebRequests?
          monitorWebRequests = true
          @_setOptions({'-monitorWebRequests': true}, {persist: true})
        @setMonitorWebRequests(monitorWebRequests)

    handler()
    @_storage.watch null, handler

  _cleanUpQuickSwitchProfiles: (quickSwitchProfiles) ->
    return unless quickSwitchProfiles?
    seenQuickSwitchProfile = {}
    validQuickSwitchProfiles = quickSwitchProfiles.filter (name) =>
      return false if not name
      key = OmegaPac.Profiles.nameAsKey(name)
      return false if seenQuickSwitchProfile[key]
      return false if not OmegaPac.Profiles.byName(name, @_options)
      seenQuickSwitchProfile[key] = true
      return true
    if validQuickSwitchProfiles.length != quickSwitchProfiles.length
      @_setOptions(
        {'-quickSwitchProfiles': validQuickSwitchProfiles}, {persist: true})
    return validQuickSwitchProfiles

  ###*
  # Reload the quick switch according to settings.
  # @returns {Promise} A promise which is fulfilled when the quick switch is set
  ###
  reloadQuickSwitch: ->
    profiles = @_options['-quickSwitchProfiles']
    profiles = null if profiles.length < 2
    if @_options['-enableQuickSwitch']
      @setQuickSwitch(profiles, !!profiles)
    else
      @setQuickSwitch(null, !!profiles)

  ###*
  # Apply the settings related to element proxy inspection.
  # In base class, this method is not implemented and will not do anything.
  # @param {{}} settings
  # @param {boolean} settings.showMenu Whether to show the menu or not
  # @returns {Promise} A promise which is fulfilled when the settings apply
  ###
  setInspect: -> Promise.resolve()

  ###*
  # Apply the settings related to web request monitoring.
  # In base class, this method is not implemented and will not do anything.
  # @param {boolean} enabled Whether network shall be monitored or not
  # @returns {Promise} A promise which is fulfilled when the settings apply
  ###
  setMonitorWebRequests: -> Promise.resolve()

  ###*
  # @callback watchCallback
  # @param {Object.<string, {}>} changes A map from keys to values.
  ###

  ###*
  # Watch for any changes to the options
  # @param {watchCallback} callback Called everytime the value of a key changes
  # @returns {function} Calling the returned function will stop watching.
  ###
  watch: (callback) -> @_storage.watch null, callback

  _profileNotFound: (name) ->
    @log.error("Profile #{name} not found! Things may go very, very wrong.")
    return OmegaPac.Profiles.create({
      name: name
      profileType: 'VirtualProfile'
      defaultProfileName: 'direct'
    })

  ###*
  # Get PAC script for profile.
  # @param {?string|Object} profile The name of the profile, or the profile.
  # @param {bool=false} compress Compress the script if true.
  # @returns {string} The compiled
  ###
  pacForProfile: (profile, compress = false) ->
    ast = OmegaPac.PacGenerator.script(@_options, profile,
      profileNotFound: @_profileNotFound.bind(this))
    if compress
      ast = OmegaPac.PacGenerator.compress(ast)
    Promise.resolve OmegaPac.PacGenerator.ascii(ast.print_to_string())

  _setAvailableProfiles: ->
    profile = if @_currentProfileName then @currentProfile() else null
    profiles = {}
    currentIncludable = profile && OmegaPac.Profiles.isIncludable(profile)
    allReferenceSet = null
    if not profile or not OmegaPac.Profiles.isInclusive(profile)
      results = []
    OmegaPac.Profiles.each @_options, (key, p) =>
      profiles[key] =
        name: p.name
        profileType: p.profileType
        color: p.color
        desc: @printProfile(p)
        builtin: if p.builtin then true
      if p.profileType == 'VirtualProfile'
        profiles[key].defaultProfileName = p.defaultProfileName
        if not allReferenceSet?
          allReferenceSet =
            if profile
              OmegaPac.Profiles.allReferenceSet(profile, @_options,
                profileNotFound: @_profileNotFound.bind(this))
            else
              {}
        if allReferenceSet[key]
          profiles[key].validResultProfiles =
            OmegaPac.Profiles.validResultProfilesFor(p, @_options)
              .map (result) -> result.name
      if currentIncludable and OmegaPac.Profiles.isIncludable(p)
        results?.push(p.name)
    if profile and OmegaPac.Profiles.isInclusive(profile)
      results = OmegaPac.Profiles.validResultProfilesFor(profile, @_options)
      results = results.map (profile) -> profile.name
    @_state.set({
      'availableProfiles': profiles
      'validResultProfiles': results
    })

  ###*
  # Apply the profile by name.
  # @param {?string} name The name of the profile, or null for default.
  # @param {?{}} options Some options
  # @param {bool=true} options.proxy Set proxy for the applied profile if true
  # @param {bool=true} options.update Try to update this profile and referenced
  # profiles after the proxy is set.
  # @param {bool=false} options.system Whether options is in system mode.
  # @param {{}=undefined} options.reason will be passed to currentProfileChanged
  # @returns {Promise} A promise which is fulfilled when the profile is applied.
  ###
  applyProfile: (name, options) ->
    @log.method('Options#applyProfile', this, arguments)
    profile = OmegaPac.Profiles.byName(name, @_options)
    if not profile
      return Promise.reject new ProfileNotExistError(name)

    @_currentProfileName = profile.name
    @_isSystem = options?.system || (profile.profileType == 'SystemProfile')
    @_watchingProfiles = OmegaPac.Profiles.allReferenceSet(profile, @_options,
      profileNotFound: @_profileNotFound.bind(this))

    @_state.set({
      'currentProfileName': @_currentProfileName
      'isSystemProfile': @_isSystem
      'currentProfileCanAddRule':
        profile.rules? and profile.profileType != 'VirtualProfile'
    })
    @_setAvailableProfiles()

    @currentProfileChanged(options?.reason)
    if options? and options.proxy == false
      return Promise.resolve()
    @_tempProfileActive = false
    if @_tempProfile? and OmegaPac.Profiles.isIncludable(profile)
      @_tempProfileActive = true
      if @_tempProfile.defaultProfileName != profile.name
        @_tempProfile.defaultProfileName = profile.name
        @_tempProfile.color = profile.color
        OmegaPac.Profiles.updateRevision(@_tempProfile)

      removedKeys = []
      for own key, list of @_tempProfileRulesByProfile
        if not OmegaPac.Profiles.byKey(key, @_options)
          removedKeys.push(key)
          for rule in list
            rule.profileName = null
            @_tempProfile.rules.splice(@_tempProfile.rules.indexOf(rule), 1)
      if removedKeys.length > 0
        for key in removedKeys
          delete @_tempProfileRulesByProfile[key]
        OmegaPac.Profiles.updateRevision(@_tempProfile)

      @_watchingProfiles = OmegaPac.Profiles.allReferenceSet(@_tempProfile,
        @_options, profileNotFound: @_profileNotFound.bind(this))

      applyProxy = @proxyImpl.applyProfile(@_tempProfile, profile, @_options)
    else
      applyProxy = @proxyImpl.applyProfile(profile, profile, @_options)

    return applyProxy if options? and options.update == false

    applyProxy.then =>
      return unless @_options['-downloadInterval'] > 0
      return unless @_currentProfileName == profile.name
      updateProfiles = []
      for key, name of @_watchingProfiles
        updateProfiles.push(name)
      if updateProfiles.length > 0
        @updateProfile(updateProfiles)
    return applyProxy

  ###*
  # Get the current applied profile.
  # @returns {{}} The current profile
  ###
  currentProfile: ->
    if @_currentProfileName
      OmegaPac.Profiles.byName(@_currentProfileName, @_options)
    else
      @_externalProfile

  ###*
  # Return true if in system mode.
  # @returns {boolean} True if system mode is activated
  ###
  isSystem: -> @_isSystem

  ###*
  # Called when current profile has changed.
  # In base class, this method is not implemented and will not do anything.
  ###
  currentProfileChanged: -> null

  ###*
  # Set or disable the quick switch profiles.
  # In base class, this method is not implemented and will not do anything.
  # @param {string[]|null} quickSwitch The profile names, or null to disable
  # @param {boolean} canEnable Whether user can enable quick switch or not.
  # @returns {Promise} A promise which is fulfilled when the quick switch is set
  ###
  setQuickSwitch: (quickSwitch, canEnable) ->
    Promise.resolve()

  ###*
  # Schedule a task that runs every periodInMinutes.
  # In base class, this method is not implemented and will not do anything.
  # @param {string} name The name of the schedule. If there is a previous
  # schedule with the same name, it will be replaced by the new one.
  # @param {number} periodInMinutes The interval of the schedule
  # @param {function} callback The callback to call when the task runs
  # @returns {Promise} A promise which is fulfilled when the schedule is set
  ###
  schedule: (name, periodInMinutes, callback) ->
    Promise.resolve()

  ###*
  # Return true if the match result of current profile does not change with URLs
  # @returns {bool} Whether @match always return the same result for requests
  ###
  isCurrentProfileStatic: ->
    return true if not @_currentProfileName
    return false if @_tempProfileActive
    currentProfile = @currentProfile()
    return false if OmegaPac.Profiles.isInclusive(currentProfile)
    return true

  ###*
  # Update the profile by name.
  # @param {(string|string[]|null)} name The name of the profiles,
  # or null for all.
  # @param {?bool} opt_bypass_cache Do not read from the cache if true
  # @returns {Promise<Object.<string,({}|Error)>>} A map from keys to updated
  # profiles or errors.
  # A value is an error if `value instanceof Error`. Otherwise the value is an
  # updated profile.
  ###
  updateProfile: (name, opt_bypass_cache) ->
#    @log.method('Options#updateProfile', this, arguments)
    results = {}
    OmegaPac.Profiles.each @_options, (key, profile) =>
      if name?
        if Array.isArray(name)
          return unless name.indexOf(profile.name) >= 0
        else
          return unless profile.name == name
      url = OmegaPac.Profiles.updateUrl(profile)
      if url
        type_hints = OmegaPac.Profiles.updateContentTypeHints(profile)
        headers = {}
        if profile.headers
          for header in profile.headers
            # Being defensive here: filter out headers with empty names
            headers[header.name] = header.value if header.name
        fetchResult = @fetchUrl(url, headers, opt_bypass_cache, type_hints)
        results[key] = fetchResult.then((data) =>
          # Errors and unsuccessful response codes shoud have been already
          # rejected by fetchUrl and will not end up here.
          # So empty data indicates success without any update (e.g. 304).
          return profile unless data
          generateSHA256(data).then((dataSHA256) =>
            profile = OmegaPac.Profiles.byKey(key, @_options)
            profile.lastUpdate = new Date().toISOString()
            if OmegaPac.Profiles.update(profile, data) or not profile.sha256
              profile.sha256 =  dataSHA256
              OmegaPac.Profiles.dropCache(profile)
              changes = {}
              changes[key] = profile
              @_setOptions(changes).return(profile)
            else
              return profile
          )
        ).catch (reason) ->
          if reason instanceof Error then reason else new Error(reason)

    Promise.props(results)

  ###*
  # Make an HTTP GET request to fetch the content of the url.
  # In base class, this method is not implemented and will always reject.
  # @param {string} url The name of the profiles,
  # @param {?{}} headers Optional headers dictionary with name-value pairs
  # @param {?bool} opt_bypass_cache Do not read from the cache if true
  # @param {?string} opt_type_hints MIME type hints for downloaded content.
  # @returns {Promise<String>} The text content fetched from the url
  ###
  fetchUrl: (url, headers, opt_bypass_cache, opt_type_hints) ->
    Promise.reject new Error('not implemented')

  _replaceRefChanges: (fromName, toName, changes) ->
    changes ?= {}

    OmegaPac.Profiles.each @_options, (key, p) ->
      return if p.name == fromName or p.name == toName
      if OmegaPac.Profiles.replaceRef(p, fromName, toName)
        OmegaPac.Profiles.updateRevision(p)
        changes[OmegaPac.Profiles.nameAsKey(p)] = p

    if @_options['-startupProfileName'] == fromName
      changes['-startupProfileName'] = toName
    quickSwitch = @_options['-quickSwitchProfiles']
    # Change fromName to toName in Quick Switch, but only if it does not contain
    # toName already. Otherwise it may cause duplicates.
    if Array.isArray(quickSwitch) and quickSwitch.indexOf(toName) < 0
      replaced = false
      for i in [0...quickSwitch.length]
        if quickSwitch[i] == fromName
          quickSwitch[i] = toName
          replaced = true
      changes['-quickSwitchProfiles'] = quickSwitch.slice() if replaced

    # 站点代理白名单规则同样引用 profile 名，一并改写（不改写原规则对象）。
    siteRules = @_options['siteProxyRules']
    if Array.isArray(siteRules)
      changedRules = false
      newRules = for rule in siteRules
        if rule?.profileName == fromName
          changedRules = true
          Object.assign({}, rule, {profileName: toName})
        else
          rule
      changes['siteProxyRules'] = newRules if changedRules

    # 临时规则只存在于内存，但也持有 profile 引用，改名后同步更新索引。
    if Array.isArray(@_tempProfile?.rules)
      tempChanged = false
      for rule in @_tempProfile.rules
        if rule?.profileName == fromName
          rule.profileName = toName
          tempChanged = true
      if tempChanged
        OmegaPac.Profiles.updateRevision(@_tempProfile)
        byProfile = {}
        for rule in @_tempProfile.rules
          continue unless rule?.profileName
          key = OmegaPac.Profiles.nameAsKey(rule.profileName)
          (byProfile[key] ?= []).push(rule)
        @_tempProfileRulesByProfile = byProfile

    return changes

  ###*
  # Replace all references of profile fromName to toName.
  # @param {String} fromName The original profile name
  # @param {String} toname The target profile name
  # @returns {Promise<OmegaOptions>} The updated options
  ###
  replaceRef: (fromName, toName) ->
    @log.method('Options#replaceRef', this, arguments)
    profile = OmegaPac.Profiles.byName(fromName, @_options)
    if not profile
      return Promise.reject new ProfileNotExistError(fromName)

    changes = @_replaceRefChanges(fromName, toName)
    for own key, value of changes
      @_options[key] = value

    fromKey = OmegaPac.Profiles.nameAsKey(fromName)
    if @_watchingProfiles[fromKey]
      if @_currentProfileName == fromName
        @_currentProfileName = toName
      @applyProfile(@_currentProfileName)

    @_setOptions(changes)

  ###*
  # Rename a profile and update references and options
  # @param {String} fromName The original profile name
  # @param {String} toname The target profile name
  # @returns {Promise<OmegaOptions>} The updated options
  ###
  renameProfile: (fromName, toName) ->
    @log.method('Options#renameProfile', this, arguments)
    fromKey = OmegaPac.Profiles.nameAsKey(fromName)
    if OmegaPac.Profiles.builtinProfiles[fromKey]
      return Promise.reject new Error("Built-in profile #{fromName} cannot be renamed!")
    profile = OmegaPac.Profiles.byName(fromName, @_options)
    if not profile
      return Promise.reject new ProfileNotExistError(fromName)
    toName = String(toName ? '').trim()
    if not toName.length
      return Promise.reject new Error('New profile name cannot be empty!')
    if /^__/.test(toName)
      return Promise.reject makeCodedError('PROFILE_NAME_RESERVED',
        "以两个下划线开头的名称保留给系统使用：#{toName}")
    if toName == fromName
      return Promise.resolve(@_options)
    if OmegaPac.Profiles.byName(toName, @_options)
      return Promise.reject new Error("Target name #{toName} already taken!")

    profile.name = toName
    applyHiddenProfileFlag(profile)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = profile

    @_replaceRefChanges(fromName, toName, changes)
    for own key, value of changes
      @_options[key] = value

    changes[fromKey] = undefined
    delete @_options[fromKey]

    if @_watchingProfiles[fromKey]
      if @_currentProfileName == fromName
        @_currentProfileName = toName
      @applyProfile(@_currentProfileName)

    @_setOptions(changes)

  getTempRules: ->
    return @_tempProfileRules

  ###*
  # Add a temp rule.
  # @param {String} domain The domain for the temp rule.
  # @param {String} profileName The profile to apply for the domain.
  # @param {1, -1, undefined, null, 0}
  # 1: force add temp rule;
  # -1: force delete temp rule;
  # 0, null or undefined : toggle it
  # @returns {Promise} A promise which is fulfilled when the rule is applied.
  ###
  addTempRule: (domain, profileName, toggle) ->
    @log.method('Options#addTempRule', this, arguments)
    return Promise.resolve() if not @_currentProfileName
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    if not profile
      return Promise.reject new ProfileNotExistError(profileName)
    if not @_tempProfile?
      @_tempProfile = OmegaPac.Profiles.create('', 'SwitchProfile')
      currentProfile = @currentProfile()
      @_tempProfile.color = currentProfile.color
      @_tempProfile.defaultProfileName = currentProfile.name
    
    changed = 0 # 0: nothing change, 1 add or modified, -1 delete
    rule = @_tempProfileRules[domain]
    if toggle
      if rule and toggle is 1
        return Promise.resolve()
      if not rule and toggle is -1
        return Promise.resolve()

    if rule and rule.profileName
      if rule.profileName != profileName
        key = OmegaPac.Profiles.nameAsKey(rule.profileName)
        list = @_tempProfileRulesByProfile[key]
        list.splice(list.indexOf(rule), 1)

        rule.profileName = profileName
        changed = 1
      else
        @_tempProfile.rules.splice(@_tempProfile.rules.indexOf(rule), 1)
        delete @_tempProfileRules[domain]
        changed = -1
    else
      rule =
        condition:
          conditionType: 'HostWildcardCondition'
          pattern: '*.' + domain
        profileName: profileName
        isTempRule: true
      @_tempProfile.rules.push(rule)
      @_tempProfileRules[domain] = rule
      changed = 1

    key = OmegaPac.Profiles.nameAsKey(profileName)
    rulesByProfile = @_tempProfileRulesByProfile[key]
    if not rulesByProfile?
      rulesByProfile = @_tempProfileRulesByProfile[key] = []
    if changed == 1
      rulesByProfile.push(rule)
    else
      rulesByProfile.splice(rulesByProfile.indexOf(rule), 1)

    if changed
      OmegaPac.Profiles.updateRevision(@_tempProfile)
      @applyProfile(@_currentProfileName)
    else
      Promise.resolve()

  ###*
  # Find a temp rule by domain.
  # @param {String} domain The domain of the temp rule.
  # @returns {Promise<?String>} The profile name for the domain, or null if such
  # rule does not exist.
  ###
  queryTempRule: (domain) ->
    rule = @_tempProfileRules[domain]
    if rule
      if rule.profileName
        return rule.profileName
      else
        delete @_tempProfileRules[domain]
    return null

  ###*
  # Remove every temporary rule at once. Only the in-memory temp profile is
  # touched; saved profiles, site rules and storage are left unchanged.
  # Re-applies the current profile so the effective PAC drops the temp rules.
  # @returns {Promise.<{removed: Array.<String>, count: Number}>} Cleared domains.
  ###
  clearTempRules: ->
    @log.method('Options#clearTempRules', this, arguments)
    removed = []
    for own domain, rule of @_tempProfileRules
      removed.push domain
    hadTemp = @_tempProfile?
    @_tempProfile = null
    @_tempProfileActive = false
    @_tempProfileRules = {}
    @_tempProfileRulesByProfile = {}
    result = {removed: removed, count: removed.length}
    return Promise.resolve(result) unless hadTemp and @_currentProfileName
    @applyProfile(@_currentProfileName).then -> result

  ###*
  # Return the site proxy whitelist rules.
  # @returns {Array.<{}>} A shallow copy of siteProxyRules, or [] if absent.
  ###
  getSiteProxyRules: ->
    rules = @_options['siteProxyRules']
    return [] unless Array.isArray(rules)
    rules.slice()

  ###*
  # Return the profiles selectable as site proxy targets.
  # Built-in profiles come first, then custom profiles, each sorted by name.
  # FixedProfiles also carry their endpoint and bypass list so callers can
  # display or edit them.
  # @returns {Array.<{name: String, profileType: String, builtin: Boolean,
  #   proxy: ?{scheme: String, host: String, port: Number}, bypass: Array.<String>}>}
  ###
  getSiteProxyProfiles: ->
    profiles = []
    seen = {}
    OmegaPac.Profiles.each @_options, (key, profile) ->
      return unless profile?.name
      return if seen[profile.name]
      seen[profile.name] = true
      entry =
        name: profile.name
        profileType: profile.profileType
        builtin: !!OmegaPac.Profiles.builtinProfiles[key]
        color: if typeof profile.color == 'string' then profile.color else ''
        proxy: null
        proxyForHttp: null
        proxyForHttps: null
        proxyForFtp: null
        auth: null
        proxyDNS: null
        defaultProfileName: null
        bypass: []
      copyEndpoint = (endpoint) ->
        return null unless endpoint?
        scheme: endpoint.scheme
        host: endpoint.host
        port: endpoint.port
      if profile.profileType == 'FixedProfile'
        endpoint = profile.fallbackProxy or profile.proxyForHttps or
          profile.proxyForHttp or profile.proxyForFtp
        if endpoint
          entry.proxy =
            scheme: endpoint.scheme
            host: endpoint.host
            port: endpoint.port
        # 按协议分设的分支与凭据原样回传，供编辑表单回显。
        entry.proxyForHttp = copyEndpoint(profile.proxyForHttp)
        entry.proxyForHttps = copyEndpoint(profile.proxyForHttps)
        entry.proxyForFtp = copyEndpoint(profile.proxyForFtp)
        if profile.auth? and typeof profile.auth == 'object'
          auth = {}
          for prop in AUTH_PROPS
            if profile.auth[prop]?
              auth[prop] =
                username: profile.auth[prop].username ? ''
                password: profile.auth[prop].password ? ''
          entry.auth = auth if Object.keys(auth).length > 0
        # 远端 DNS 解析开关：未写入时沿用消费者默认（isnt false → 开启）。
        entry.proxyDNS = profile.proxyDNS isnt false
        entry.bypass = for condition in (profile.bypassList ? [])
          condition.pattern
      else if profile.profileType in ['SwitchProfile', 'VirtualProfile']
        entry.defaultProfileName = profile.defaultProfileName ? ''
      profiles.push entry
    profiles.sort (a, b) ->
      return -1 if a.builtin and not b.builtin
      return 1 if b.builtin and not a.builtin
      return -1 if a.name < b.name
      return 1 if a.name > b.name
      0
    profiles

  ###*
  # Whether the site proxy whitelist is globally enabled.
  # @returns {Boolean} True when the whitelist should be applied.
  ###
  getSiteProxyEnabled: ->
    @_options['siteProxyEnabled'] != false

  ###*
  # Enable or disable the site proxy whitelist globally.
  # @param {Boolean} enabled The new state.
  # @returns {Promise<Boolean>} The persisted state.
  ###
  setSiteProxyEnabled: (enabled) ->
    @log.method('Options#setSiteProxyEnabled', this, arguments)
    @_setOptions({'siteProxyEnabled': !!enabled}).then => @getSiteProxyEnabled()

  ###*
  # Whether subresources inherit the proxy of a whitelisted parent page.
  ###
  getSiteProxySubresourceEnabled: ->
    @_options['siteProxySubresourceEnabled'] != false

  ###*
  # Enable or disable subresource proxy inheritance globally.
  ###
  setSiteProxySubresourceEnabled: (enabled) ->
    @log.method('Options#setSiteProxySubresourceEnabled', this, arguments)
    @_setOptions({'siteProxySubresourceEnabled': !!enabled}).then =>
      @getSiteProxySubresourceEnabled()

  ###*
  # Return the GeoSpoof configuration.
  ###
  getGeoSpoofConfig: ->
    raw = @_options['geoSpoof']
    hasStored = raw? and typeof raw == 'object' and not Array.isArray(raw)
    cfg = if hasStored then raw else {}
    num = (v, d) ->
      n = Number(v)
      if isFinite(n) then n else d
    sites = []
    if Array.isArray(cfg.siteLocations)
      for loc, i in cfg.siteLocations
        continue unless loc and typeof loc == 'object' and Array.isArray(loc.patterns)
        site =
          id: String(loc.id ? ('loc-' + i))
          patterns: (String(p).trim() for p in loc.patterns when String(p).trim())
          lat: num(loc.lat, 0)
          lng: num(loc.lng, 0)
          accuracy: num(loc.accuracy, 10)
          tzOffset: num(loc.tzOffset, 0)
          label: if typeof loc.label == 'string' then loc.label else ''
        site.timezone = loc.timezone if typeof loc.timezone == 'string' and loc.timezone
        sites.push site if site.patterns.length
    scopeMode = if cfg.scopeMode in ['allowlist', 'denylist'] then cfg.scopeMode else 'all'
    scopeList = if Array.isArray(cfg.scopeList) then (String(x).trim() for x in cfg.scopeList when String(x).trim()) else []
    result =
      enabled: cfg.enabled is true
      lat: num(cfg.lat, 0)
      lng: num(cfg.lng, 0)
      accuracy: num(cfg.accuracy, 45)
      tzOffset: num(cfg.tzOffset, 0)
      scopeMode: scopeMode
      scopeList: scopeList
      siteLocations: sites
    # P2-GEO-01 后继：顶层 IANA 时区（真实时区含 DST），仅已写入且合法时回显；
    # 旧数据保持原 8 字段结构，固定偏移 tzOffset 仍作回退。
    if hasStored and typeof cfg.timezone == 'string' and cfg.timezone.trim()
      topTz = resolveIanaTimezone(cfg.timezone)
      result.timezone = topTz.timezone if topTz.ok
    # 旧数据没有 revision / favorites：视为 0 / []；从未保存过时保持原 8 字段结构。
    if hasStored
      result.revision = num(cfg.revision, 0)
      result.favorites = normalizeFavorites(cfg.favorites)
      # P2-GEO-01：引擎级时区开关与帮助条关闭状态；仅已写入时返回，保持旧结构兼容。
      if cfg.debuggerModeEnabled?
        result.debuggerModeEnabled = cfg.debuggerModeEnabled is true
      if cfg.debuggerBannerHelpDismissed?
        result.debuggerBannerHelpDismissed = cfg.debuggerBannerHelpDismissed is true
      # P2-GEO-03：外链列表地址列表；仅已写入时返回，保持旧结构兼容。
      if cfg.listLinks?
        links = []
        if Array.isArray(cfg.listLinks)
          for raw in cfg.listLinks
            res = normalizeGeoListLink(raw)
            links.push res.link if res.ok
        result.listLinks = links
      # P3-GEO-02：VPN 同步开关 / 最近一次同步的位置名称；仅已写入时返回。
      if cfg.vpnSyncEnabled?
        result.vpnSyncEnabled = cfg.vpnSyncEnabled is true
      if typeof cfg.vpnSyncLocationName == 'string'
        result.vpnSyncLocationName = cfg.vpnSyncLocationName
      # P3-GEO-01：精度与位置随机化设置；仅已写入时返回，保持旧结构兼容。
      if cfg.accuracySetting?
        rawAs = cfg.accuracySetting
        if rawAs and typeof rawAs == 'object' and rawAs.mode is 'fixed'
          fm = Number(if rawAs.meters? then rawAs.meters else rawAs.value)
          result.accuracySetting = if isFinite(fm)
            {mode: 'fixed', meters: Math.min(10000, Math.max(1, Math.round(fm)))}
          else
            {mode: 'auto'}
        else if rawAs and typeof rawAs == 'object' and rawAs.mode is 'range'
          rmin = Number(rawAs.min)
          rmax = Number(rawAs.max)
          if isFinite(rmin) and isFinite(rmax)
            result.accuracySetting = {mode: 'range', min: Math.min(10000, Math.max(1, Math.round(Math.min(rmin, rmax)))), max: Math.min(10000, Math.max(1, Math.round(Math.max(rmin, rmax))))}
          else
            result.accuracySetting = {mode: 'auto'}
        else
          result.accuracySetting = {mode: 'auto'}
      if cfg.accuracySeed?
        result.accuracySeed = num(cfg.accuracySeed, 0) >>> 0
      if cfg.precisionSeed?
        result.precisionSeed = num(cfg.precisionSeed, 0) >>> 0
      if cfg.locationPrecision?
        rawLp = cfg.locationPrecision
        if rawLp and typeof rawLp == 'object' and rawLp.mode is 'approximate'
          lr = Number(if rawLp.radiusMeters? then rawLp.radiusMeters else rawLp.radius)
          lr = 1000 unless isFinite(lr)
          result.locationPrecision = {mode: 'approximate', radiusMeters: Math.min(50000, Math.max(50, Math.round(lr)))}
        else
          result.locationPrecision = {mode: 'exact'}
      if cfg.precisionCadence?
        result.precisionCadence = if cfg.precisionCadence in ['never', 'session', 'hour', 'day'] then cfg.precisionCadence else 'never'
    result

  ###*
  # Save GeoSpoof configuration with range validation.
  ###
  setGeoSpoofConfig: (cfg) ->
    @log.method('Options#setGeoSpoofConfig', this, arguments)
    cfg = {} unless cfg and typeof cfg == 'object'
    prev = @getGeoSpoofConfig()
    # P3-GEO-02：启动/自动同步带 onlyWhileVpnSync；写入期间用户已关闭同步则放弃本次写入。
    if cfg.onlyWhileVpnSync is true and prev.vpnSyncEnabled isnt true
      return Promise.resolve(prev)
    prevRevision = prev.revision ? 0
    incomingRevision = if cfg.revision? and isFinite(Number(cfg.revision)) then Number(cfg.revision) else 0
    if cfg.revision? and isFinite(Number(cfg.revision)) and incomingRevision < prevRevision
      return Promise.reject(makeCodedError('STALE_REVISION',
        '位置伪装配置已被其他页面更新，请刷新后重试'))
    # 顶层 IANA 时区：null / 空串清除；其余必须是 Intl 可解析的真实 IANA id。
    # 非法值映射为 INVALID_TIMEZONE（底层解析器仍保留 TIMEZONE_UNAVAILABLE 给每站点位置）。
    timezone = prev.timezone
    if Object::hasOwnProperty.call(cfg, 'timezone')
      rawTz = cfg.timezone
      if not rawTz? or (typeof rawTz == 'string' and not rawTz.trim())
        timezone = undefined
      else
        topTz = resolveIanaTimezone(rawTz)
        unless topTz.ok
          return Promise.reject(makeCodedError('INVALID_TIMEZONE',
            '无效的 IANA 时区：' + String(rawTz)))
        timezone = topTz.timezone
    num = (v, d) -> if v? then Number(v) else d
    lat = num(cfg.lat, prev.lat)
    lng = num(cfg.lng, prev.lng)
    accuracy = num(cfg.accuracy, prev.accuracy)
    tzOffset = num(cfg.tzOffset, prev.tzOffset)
    return Promise.reject(makeCodedError('INVALID_LOCATION', '纬度需在 -90 ~ 90 之间')) unless isFinite(lat) and lat >= -90 and lat <= 90
    return Promise.reject(makeCodedError('INVALID_LOCATION', '经度需在 -180 ~ 180 之间')) unless isFinite(lng) and lng >= -180 and lng <= 180
    return Promise.reject(makeCodedError('INVALID_LOCATION', '精度需为有效数值')) unless isFinite(accuracy)
    # P3-GEO-01：精度合法域 [1, 10000] 整数（四舍五入并夹取）。
    accuracy = Math.min(10000, Math.max(1, Math.round(accuracy)))
    return Promise.reject(makeCodedError('INVALID_LOCATION', '时区偏移需在 -12 ~ 14 之间')) unless isFinite(tzOffset) and tzOffset >= -12 and tzOffset <= 14
    # P3-GEO-01：accuracySetting / locationPrecision / precisionCadence / 种子校验与夹取。
    accuracySetting = prev.accuracySetting ? {mode: 'auto'}
    if cfg.accuracySetting?
      rawAs = cfg.accuracySetting
      # 宽容输入别名：'auto' / 数值米；规范输出始终与 ui/geospoof-precision.js 一致的对象。
      if typeof rawAs == 'number'
        rawAs = {mode: 'fixed', meters: rawAs}
      else if typeof rawAs == 'string'
        asText = rawAs.trim().toLowerCase()
        rawAs = if asText == '' or asText == 'auto'
          {mode: 'auto'}
        else if /^\d+(\.\d+)?$/.test(asText)
          {mode: 'fixed', meters: Number(asText)}
        else
          {mode: 'auto'}
      accuracySetting = {mode: 'auto'}
      if rawAs and typeof rawAs == 'object'
        if rawAs.mode is 'fixed'
          fm = Number(if rawAs.meters? then rawAs.meters else rawAs.value)
          if isFinite(fm)
            accuracySetting = {mode: 'fixed', meters: Math.min(10000, Math.max(1, Math.round(fm)))}
        else if rawAs.mode is 'range'
          rmin = Number(rawAs.min)
          rmax = Number(rawAs.max)
          if isFinite(rmin) and isFinite(rmax)
            accuracySetting = {mode: 'range', min: Math.min(10000, Math.max(1, Math.round(Math.min(rmin, rmax)))), max: Math.min(10000, Math.max(1, Math.round(Math.max(rmin, rmax))))}
    toU32 = (v) -> Math.floor(Math.abs(Number(v) or 0)) % 4294967296
    accuracySeed = prev.accuracySeed
    if cfg.accuracySeed?
      accuracySeed = toU32(cfg.accuracySeed) if isFinite(Number(cfg.accuracySeed))
    if not accuracySeed?
      accuracySeed = Math.floor(Math.random() * 4294967294) + 1
    precisionSeed = prev.precisionSeed
    if cfg.precisionSeed?
      precisionSeed = toU32(cfg.precisionSeed) if isFinite(Number(cfg.precisionSeed))
    if not precisionSeed?
      precisionSeed = Math.floor(Math.random() * 4294967294) + 1
    locationPrecision = prev.locationPrecision ? {mode: 'exact'}
    if cfg.locationPrecision?
      rawLp = cfg.locationPrecision
      locationPrecision = {mode: 'exact'}
      # 宽容输入别名：off/exact、'2km'/'500m' 或数值米；规范输出仍是
      # {mode:'approximate', radiusMeters}，与 ui/geospoof-precision.js 对齐。
      if typeof rawLp == 'number'
        rawLp = {mode: 'approximate', radiusMeters: rawLp}
      else if typeof rawLp == 'string'
        lpText = rawLp.trim().toLowerCase()
        if lpText == '' or lpText == 'off' or lpText == 'exact' or lpText == 'none'
          rawLp = {mode: 'exact'}
        else
          lpm = /^(\d+(?:\.\d+)?)\s*(m|km)$/.exec(lpText)
          rawLp = if lpm
            meters = Number(lpm[1]) * (if lpm[2] == 'km' then 1000 else 1)
            {mode: 'approximate', radiusMeters: meters}
          else
            {mode: 'exact'}
      if rawLp and typeof rawLp == 'object' and rawLp.mode is 'approximate'
        lr = Number(if rawLp.radiusMeters? then rawLp.radiusMeters else rawLp.radius)
        lr = 1000 unless isFinite(lr)
        locationPrecision = {mode: 'approximate', radiusMeters: Math.min(50000, Math.max(50, Math.round(lr)))}
    precisionCadence = prev.precisionCadence ? 'never'
    if cfg.precisionCadence?
      pc = String(cfg.precisionCadence).trim().toLowerCase()
      # UI 文案别名；规范值仍是 ui/geospoof-precision.js 的 never/session/hour/day。
      pc = 'session' if pc == 'browser'
      pc = 'hour' if pc == 'hourly'
      pc = 'day' if pc == 'daily'
      precisionCadence = if pc in ['never', 'session', 'hour', 'day'] then pc else 'never'
    scopeMode = if cfg.scopeMode? then String(cfg.scopeMode) else prev.scopeMode
    return Promise.reject(makeCodedError('INVALID_PATTERN', '作用范围只能是 all / allowlist / denylist')) unless scopeMode in ['all', 'allowlist', 'denylist']
    scopeList = prev.scopeList
    if cfg.scopeList?
      unless Array.isArray(cfg.scopeList)
        return Promise.reject(makeCodedError('INVALID_PATTERN', '作用范围名单应为数组'))
      scopeList = []
      for raw in cfg.scopeList
        text = if typeof raw == 'string' then raw.trim() else ''
        if /^geosite:/.test(text)
          checked = normalizeGeositeToken(text)
          return Promise.reject(makeCodedError(checked.code, checked.message)) unless checked.ok
          scopeList.push checked.token
        else if looksLikeGeoListLink(text)
          listed = normalizeGeoListLink(raw)
          return Promise.reject(makeCodedError(listed.code, listed.message)) unless listed.ok
          scopeList.push listed.link
        else
          res = normalizeGeoPattern(raw, true, true)
          return Promise.reject(makeCodedError(res.code, res.message)) unless res.ok
          scopeList.push res.pattern
    favorites = prev.favorites ? []
    if cfg.favorites?
      checked = normalizeFavoritesStrict(cfg.favorites)
      return Promise.reject(checked.error) if checked.error
      favorites = checked.favorites
    # P2-GEO-03：外链列表地址；未传时保留旧值，旧数据不凭空新增字段。
    listLinks = prev.listLinks ? []
    if cfg.listLinks?
      unless Array.isArray(cfg.listLinks)
        return Promise.reject(makeCodedError('INVALID_PATTERN', '列表链接应为数组'))
      listLinks = []
      for raw in cfg.listLinks
        res = normalizeGeoListLink(raw)
        return Promise.reject(makeCodedError(res.code, res.message)) unless res.ok
        listLinks.push res.link
    rawSites = if cfg.siteLocations? then cfg.siteLocations else prev.siteLocations
    unless Array.isArray(rawSites)
      return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置列表应为数组'))
    if rawSites.length > MAX_SITE_LOCATIONS
      return Promise.reject(makeCodedError('AT_CAPACITY', "每站点位置最多 #{MAX_SITE_LOCATIONS} 个"))
    siteLocations = []
    usedPatterns = {}
    patternOwners = {}
    for loc, i in rawSites
      unless loc and typeof loc == 'object' and Array.isArray(loc.patterns)
        return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置格式不正确'))
      if loc.patterns.length == 0
        return Promise.reject(makeCodedError('INVALID_PATTERN', '每站点位置的站点不能为空'))
      if loc.patterns.length > MAX_PATTERNS_PER_SITE_LOCATION
        return Promise.reject(makeCodedError('TOO_MANY_PATTERNS',
          "每个站点位置最多 #{MAX_PATTERNS_PER_SITE_LOCATION} 个站点"))
      slat = Number(loc.lat)
      slng = Number(loc.lng)
      sacc = if loc.accuracy? then Number(loc.accuracy) else 10
      stz = if loc.tzOffset? then Number(loc.tzOffset) else 0
      return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置纬度需在 -90 ~ 90 之间')) unless isFinite(slat) and slat >= -90 and slat <= 90
      return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置经度需在 -180 ~ 180 之间')) unless isFinite(slng) and slng >= -180 and slng <= 180
      return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置精度需为非负数')) unless isFinite(sacc) and sacc >= 0
      return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置时区偏移需在 -12 ~ 14 之间')) unless isFinite(stz) and stz >= -12 and stz <= 14
      patterns = []
      for p in loc.patterns
        text = if typeof p == 'string' then p.trim() else ''
        if /^geosite:/i.test(text)
          text = 'geosite:' + text.slice(8)
          checkedToken = normalizeGeositeToken(text)
          return Promise.reject(makeCodedError(checkedToken.code, checkedToken.message)) unless checkedToken.ok
          canonical = checkedToken.token
        else if looksLikeGeoListLink(text)
          listed = normalizeGeoListLink(text)
          return Promise.reject(makeCodedError(listed.code, listed.message)) unless listed.ok
          canonical = listed.link
        else
          res = normalizeGeoPattern(p, false, false)
          return Promise.reject(makeCodedError(res.code, res.message)) unless res.ok
          canonical = res.pattern
        key = canonical.toLowerCase()
        if usedPatterns[key]
          ownerErr = makeCodedError('PATTERN_IN_USE',
            "站点 #{canonical} 已被其他每站点位置使用（ownerId: #{patternOwners[key]}）")
          ownerErr.ownerId = patternOwners[key]
          return Promise.reject(ownerErr)
        usedPatterns[key] = true
        patternOwners[key] = String(loc.id ? ('loc-' + i))
        patterns.push canonical
      entry =
        id: String(loc.id ? ('loc-' + i))
        patterns: patterns
        lat: slat
        lng: slng
        accuracy: sacc
        tzOffset: stz
        label: if typeof loc.label == 'string' then loc.label else ''
      if typeof loc.timezone == 'string' and loc.timezone.trim()
        resolvedTz = resolveIanaTimezone(loc.timezone)
        return Promise.reject(makeCodedError(resolvedTz.code, resolvedTz.message)) unless resolvedTz.ok
        entry.timezone = resolvedTz.timezone
      siteLocations.push entry
    value =
      enabled: cfg.enabled is true
      lat: lat
      lng: lng
      accuracy: accuracy
      accuracySetting: accuracySetting
      accuracySeed: accuracySeed
      locationPrecision: locationPrecision
      precisionCadence: precisionCadence
      precisionSeed: precisionSeed
      tzOffset: tzOffset
      scopeMode: scopeMode
      scopeList: scopeList
      siteLocations: siteLocations
      favorites: favorites
      revision: Math.max(Date.now(), prevRevision + 1, incomingRevision + 1)
    # 顶层 IANA 时区仅在实际写入或已有值时输出，旧数据不凭空新增字段。
    value.timezone = timezone if timezone?
    # P2-GEO-01：引擎级时区与帮助条偏好。未传时保留旧值，且不为旧数据凭空加字段。
    if cfg.debuggerModeEnabled? or prev.debuggerModeEnabled?
      value.debuggerModeEnabled = if cfg.debuggerModeEnabled? then cfg.debuggerModeEnabled is true else prev.debuggerModeEnabled is true
    if cfg.debuggerBannerHelpDismissed? or prev.debuggerBannerHelpDismissed?
      value.debuggerBannerHelpDismissed = if cfg.debuggerBannerHelpDismissed? then cfg.debuggerBannerHelpDismissed is true else prev.debuggerBannerHelpDismissed is true
    if cfg.listLinks? or prev.listLinks?
      value.listLinks = listLinks
    # P3-GEO-02：VPN 同步开关 / 位置名称 / fromVpnSync。
    # - 手动改坐标（非 fromVpnSync）会关闭 VPN 同步并清空位置名称，同时通知后台清理 IP 地理缓存。
    # - fromVpnSync:true 的写入（启动/自动/手动 SYNC_VPN）保持同步开关。
    # - onlyWhileVpnSync 已在前方处理；旧数据不凭空新增字段。
    fromVpnSync = cfg.fromVpnSync is true
    manualLocationChange = not fromVpnSync and (cfg.lat? or cfg.lng?) and (lat isnt prev.lat or lng isnt prev.lng or tzOffset isnt prev.tzOffset)
    if cfg.vpnSyncEnabled? or prev.vpnSyncEnabled?
      value.vpnSyncEnabled = if cfg.vpnSyncEnabled? then cfg.vpnSyncEnabled is true else prev.vpnSyncEnabled is true
    if manualLocationChange
      value.vpnSyncEnabled = false if value.vpnSyncEnabled? or prev.vpnSyncEnabled?
      value.vpnSyncLocationName = '' if value.vpnSyncEnabled? or prev.vpnSyncLocationName?
    else if typeof cfg.vpnSyncLocationName == 'string'
      value.vpnSyncLocationName = cfg.vpnSyncLocationName
    else if prev.vpnSyncLocationName? and (cfg.vpnSyncEnabled? or prev.vpnSyncEnabled?)
      value.vpnSyncLocationName = prev.vpnSyncLocationName
    @_setOptions({'geoSpoof': value}).then((result) =>
      if manualLocationChange
        try
          @_vpnSync?.handleManualLocationChange?()
        catch e
          @log.error?('vpnSync manual location hook ==>', e)
      result
    ).then => @getGeoSpoofConfig()

  ###*
  # P3-GEO-06：返回每站点位置列表（只读规范化结果）。
  # @returns {Array<{}>}
  ###
  getSiteLocations: ->
    @getGeoSpoofConfig().siteLocations

  ###*
  # P3-GEO-06：保存一条每站点位置（新增或按 id 更新，GEO §6.4.2–6.4.5）。
  # Sites 接受数组或逗号分隔文本（site groups / list token 可作一个 chip），
  # 去重后 ≤10；Location（lat/lng）必填；可选 IANA timezone 会先解析校验。
  # @param {{id?, sites?, patterns?, site?, lat?, lng?, location?,
  #          accuracy?, tzOffset?, label?, timezone?, revision?}} input
  # @returns {Promise<Array<{}>>} 更新后的每站点位置列表。
  ###
  saveSiteLocation: (input) ->
    @log.method('Options#saveSiteLocation', this, arguments)
    unless input and typeof input == 'object' and not Array.isArray(input)
      return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置应为对象'))
    cfg = @getGeoSpoofConfig()
    currentRevision = cfg.revision ? 0
    if input.revision? and isFinite(Number(input.revision)) and Number(input.revision) < currentRevision
      return Promise.reject(makeCodedError('SUPERSEDED',
        '每站点位置已被其他页面更新，请刷新后重试'))
    location = if input.location? and typeof input.location == 'object' and not Array.isArray(input.location)
      input.location
    else
      input
    chips = if input.sites? then input.sites else if input.patterns? then input.patterns else if input.site? then input.site else null
    checked = normalizeSiteChips(chips)
    return Promise.reject(makeCodedError(checked.code, checked.message)) unless checked.ok
    latRaw = if location.lat? then location.lat else location.latitude
    lngRaw = if location.lng? then location.lng else location.longitude
    hasCoord = (v) -> v? and String(v).trim() isnt '' and isFinite(Number(v))
    unless hasCoord(latRaw) and hasCoord(lngRaw)
      return Promise.reject(makeCodedError('INVALID_LOCATION', '请为每站点位置选择一个地点'))
    lat = Number(latRaw)
    lng = Number(lngRaw)
    return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置纬度需在 -90 ~ 90 之间')) unless isFinite(lat) and lat >= -90 and lat <= 90
    return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置经度需在 -180 ~ 180 之间')) unless isFinite(lng) and lng >= -180 and lng <= 180
    accuracy = if location.accuracy? then Number(location.accuracy) else 10
    tzOffset = if location.tzOffset? then Number(location.tzOffset) else 0
    return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置精度需为非负数')) unless isFinite(accuracy) and accuracy >= 0
    return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置时区偏移需在 -12 ~ 14 之间')) unless isFinite(tzOffset) and tzOffset >= -12 and tzOffset <= 14
    timezone = null
    if typeof location.timezone == 'string' and location.timezone.trim()
      resolved = resolveIanaTimezone(location.timezone)
      return Promise.reject(makeCodedError(resolved.code, resolved.message)) unless resolved.ok
      timezone = resolved.timezone
    list = cfg.siteLocations.slice()
    index = -1
    if input.id?
      fid = String(input.id)
      for loc, i in list
        if loc.id == fid
          index = i
          break
      if index < 0
        return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置不存在：' + fid))
    for loc, i in list
      continue if i == index
      for existing in loc.patterns
        for candidate in checked.patterns
          if existing.toLowerCase() == candidate.toLowerCase()
            err = makeCodedError('PATTERN_IN_USE',
              "站点 #{candidate} 已被其他每站点位置使用（ownerId: #{loc.id}）")
            err.ownerId = loc.id
            return Promise.reject(err)
    if index < 0 and list.length >= MAX_SITE_LOCATIONS
      return Promise.reject(makeCodedError('AT_CAPACITY', "每站点位置最多 #{MAX_SITE_LOCATIONS} 个"))
    entry =
      id: if index >= 0 then list[index].id else nextSiteLocationId(list)
      patterns: checked.patterns
      lat: lat
      lng: lng
      accuracy: accuracy
      tzOffset: tzOffset
      label: if typeof location.label == 'string' then location.label else ''
    entry.timezone = timezone if timezone
    if index >= 0 then list[index] = entry else list.push entry
    @_writeSiteLocations(list)

  ###*
  # P3-GEO-06：删除一条每站点位置；revision 过期时以 SUPERSEDED 拒绝。
  # @param {String} id 每站点位置 id。
  # @param {Number} [revision] 调用方读到的 revision。
  # @returns {Promise<Array<{}>>} 更新后的每站点位置列表。
  ###
  removeSiteLocation: (id, revision) ->
    @log.method('Options#removeSiteLocation', this, arguments)
    cfg = @getGeoSpoofConfig()
    currentRevision = cfg.revision ? 0
    if revision? and isFinite(Number(revision)) and Number(revision) < currentRevision
      return Promise.reject(makeCodedError('SUPERSEDED',
        '每站点位置已被其他页面更新，请刷新后重试'))
    fid = if id? then String(id) else ''
    list = cfg.siteLocations.slice()
    index = -1
    for loc, i in list
      if loc.id == fid
        index = i
        break
    unless index >= 0
      return Promise.reject(makeCodedError('INVALID_LOCATION', '每站点位置不存在：' + fid))
    list.splice(index, 1)
    @_writeSiteLocations(list)

  ###*
  # P3-GEO-06：后台重校验全部每站点位置（GEO §6.4.4），不写回存储。
  # 返回规范化条目与结构化 issue（INVALID_PATTERN / PATTERN_IN_USE /
  # INVALID_LOCATION / TIMEZONE_UNAVAILABLE）。
  # @returns {Promise<{ok: Boolean, siteLocations: Array, issues: Array, revision: Number}>}
  ###
  revalidateSiteLocations: ->
    @log.method('Options#revalidateSiteLocations', this, arguments)
    raw = @_options['geoSpoof']
    rawList = if raw? and typeof raw == 'object' and Array.isArray(raw.siteLocations) then raw.siteLocations else []
    revision = if raw?.revision? and isFinite(Number(raw.revision)) then Number(raw.revision) else 0
    seenIds = {}
    usedPatterns = {}
    siteLocations = []
    issues = []
    for entry, i in rawList
      checked = validateStoredSiteLocation(entry, i, seenIds, usedPatterns)
      if checked.ok then siteLocations.push checked.siteLocation else issues.push checked.issue
    Promise.resolve({ok: issues.length == 0, siteLocations: siteLocations, issues: issues, revision: revision})

  # 把每站点位置列表写回 geoSpoof（保留其余字段），推进 revision 并映射 STORAGE_ERROR。
  _writeSiteLocations: (list) ->
    raw = @_options['geoSpoof']
    base = if raw? and typeof raw == 'object' and not Array.isArray(raw) then raw else {}
    value = Object.assign({}, base)
    value.siteLocations = list
    prevRevision = Number(base.revision)
    prevRevision = 0 unless isFinite(prevRevision)
    value.revision = Math.max(Date.now(), prevRevision + 1)
    @_setOptions({'geoSpoof': value}).then(
      => @getSiteLocations()
      (err) ->
        return Promise.reject(err) if err?.code
        Promise.reject(makeCodedError('STORAGE_ERROR',
          '保存每站点位置失败：' + (err?.message ? String(err))))
    )

  ###*
  # Return the signal spoof configuration (locale / worker / WebRTC / anti-FP).
  ###
  getSignalSpoofConfig: ->
    raw = @_options['signalSpoof']
    hasStored = raw? and typeof raw == 'object' and not Array.isArray(raw)
    cfg = if hasStored then raw else {}
    mode = if cfg.localeMode in ['off', 'match', 'custom'] then cfg.localeMode else (if cfg.localeEnabled is true then 'custom' else 'off')
    result =
      localeEnabled: cfg.localeEnabled is true
      localeMode: mode
      locale: if typeof cfg.locale == 'string' then cfg.locale else ''
      workerEnabled: cfg.workerEnabled != false
      webrtcEnabled: cfg.webrtcEnabled is true
      antiFingerprint: cfg.antiFingerprint != false
    if hasStored
      rev = Number(cfg.revision)
      result.revision = if isFinite(rev) then rev else 0
    result

  ###*
  # One-shot read of both spoof configs, so content scripts need a single
  # message round-trip per document instead of two.
  # @returns {{geo: {}, signals: {}}}
  ###
  getSpoofConfig: ->
    geo = @getGeoSpoofConfig()
    signals = @getSignalSpoofConfig()
    return {geo: geo, signals: signals}

  ###*
  # Save the signal spoof configuration.
  ###
  setSignalSpoofConfig: (cfg) ->
    @log.method('Options#setSignalSpoofConfig', this, arguments)
    cfg = {} unless cfg and typeof cfg == 'object'
    prev = @getSignalSpoofConfig()
    prevRevision = prev.revision ? 0
    incomingRevision = if cfg.revision? and isFinite(Number(cfg.revision)) then Number(cfg.revision) else 0
    if cfg.revision? and isFinite(Number(cfg.revision)) and incomingRevision < prevRevision
      return Promise.reject(makeCodedError('STALE_REVISION',
        '信号伪装配置已被其他页面更新，请刷新后重试'))
    locale = if typeof cfg.locale == 'string' then cfg.locale.trim() else ''
    unless locale == ''
      unless /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale)
        return Promise.reject makeCodedError('INVALID_LANGUAGE', '语言标签格式不正确，例如 zh-CN、en-US')
    # P3-GEO-09：localeMode 三态 —— off（不改写）/ match（按伪时区推断）/ custom（手填标签）。
    # 旧调用只传 localeEnabled 时保持原语义：true → custom，其余 → off。
    if cfg.localeMode?
      mode = String(cfg.localeMode)
      unless mode in ['off', 'match', 'custom']
        return Promise.reject(new Error('语言伪装模式只支持 off、match、custom'))
    else
      mode = if cfg.localeEnabled is true then 'custom' else 'off'
    value =
      localeEnabled: mode is 'custom'
      localeMode: mode
      locale: locale
      workerEnabled: cfg.workerEnabled != false
      webrtcEnabled: cfg.webrtcEnabled is true
      antiFingerprint: cfg.antiFingerprint != false
      revision: Math.max(Date.now(), prevRevision + 1, incomingRevision + 1)
    @_setOptions({'signalSpoof': value}).then => @getSignalSpoofConfig()

  ###*
  # General switch settings shown in the General pane.
  ###
  getGeneralSettings: ->
    rawQuick = @_options['-quickSwitchProfiles']
    quickSwitchProfiles = []
    if Array.isArray(rawQuick)
      seenQuick = {}
      for name in rawQuick
        continue unless name
        key = OmegaPac.Profiles.nameAsKey(name)
        continue if seenQuick[key]
        continue unless OmegaPac.Profiles.byName(name, @_options)
        seenQuick[key] = true
        quickSwitchProfiles.push name
    {
      startupProfileName: @_options['-startupProfileName'] ? ''
      refreshOnProfileChange: @_options['-refreshOnProfileChange'] != false
      showResultProfileOnActionBadgeText: @_options['-showResultProfileOnActionBadgeText'] is true
      quickSwitchProfiles: quickSwitchProfiles
      revertProxyChanges: @_options['-revertProxyChanges'] != false
      confirmDeletion: @_options['-confirmDeletion'] != false
      showExternalProfile: @_options['-showExternalProfile'] != false
      customCss: if typeof @_options['-customCss'] == 'string' then @_options['-customCss'] else ''
      # P3-X01：界面语言（空串 = 跟随浏览器；非空为 13 个受支持语言之一）。
      uiLanguage: if typeof @_options['-uiLanguage'] == 'string' then @_options['-uiLanguage'] else ''
      # 数据层缺口补齐：通用设置面板与导入/导出需要的其余 '-' 选项。
      downloadInterval: @_options['-downloadInterval'] ? 1440
      enableQuickSwitch: @_options['-enableQuickSwitch'] is true
      showInspectMenu: @_options['-showInspectMenu'] != false
      addConditionsToBottom: @_options['-addConditionsToBottom'] is true
      exportLegacyRuleList: @_options['-exportLegacyRuleList'] is true
      monitorWebRequests: @_options['-monitorWebRequests'] != false
    }

  ###*
  # Save general switch settings.
  # @param {{}} cfg Any subset of the fields returned by getGeneralSettings().
  # @returns {Promise<{}>} The persisted general settings.
  ###
  setGeneralSettings: (cfg) ->
    @log.method('Options#setGeneralSettings', this, arguments)
    cfg = {} unless cfg and typeof cfg == 'object'
    value = {}
    if cfg.startupProfileName?
      name = String(cfg.startupProfileName)
      if name != '' and not OmegaPac.Profiles.byName(name, @_options)
        return Promise.reject new ProfileNotExistError(name)
      value['-startupProfileName'] = name
    if cfg.refreshOnProfileChange?
      value['-refreshOnProfileChange'] = !!cfg.refreshOnProfileChange
    if cfg.showResultProfileOnActionBadgeText?
      value['-showResultProfileOnActionBadgeText'] = !!cfg.showResultProfileOnActionBadgeText
    if cfg.quickSwitchProfiles?
      unless Array.isArray(cfg.quickSwitchProfiles)
        return Promise.reject(new Error('快速切换列表应为数组'))
      list = []
      seen = {}
      for raw in cfg.quickSwitchProfiles
        name = if raw? then String(raw).trim() else ''
        continue unless name
        key = OmegaPac.Profiles.nameAsKey(name)
        continue if seen[key]
        unless OmegaPac.Profiles.byName(name, @_options)
          return Promise.reject new ProfileNotExistError(name)
        seen[key] = true
        list.push name
      value['-quickSwitchProfiles'] = list
    if cfg.revertProxyChanges?
      value['-revertProxyChanges'] = !!cfg.revertProxyChanges
    if cfg.confirmDeletion?
      value['-confirmDeletion'] = !!cfg.confirmDeletion
    if cfg.showExternalProfile?
      value['-showExternalProfile'] = !!cfg.showExternalProfile
    if Object::hasOwnProperty.call(cfg, 'customCss')
      css = cfg.customCss
      value['-customCss'] = if typeof css == 'string' then css else if css? then String(css) else ''
    if Object::hasOwnProperty.call(cfg, 'downloadInterval') and cfg.downloadInterval != undefined
      rawInterval = cfg.downloadInterval
      interval = if typeof rawInterval == 'number'
        rawInterval
      else if typeof rawInterval == 'string' and rawInterval.trim().length > 0
        Number(rawInterval.trim())
      else
        NaN
      unless isFinite(interval) and Math.floor(interval) == interval and interval >= 0 and interval <= 10080
        return Promise.reject makeCodedError('INVALID_DOWNLOAD_INTERVAL',
          '定时更新间隔需为 0 ~ 10080 之间的整数（分钟）')
      value['-downloadInterval'] = interval
    for boolKey in ['enableQuickSwitch', 'showInspectMenu', 'addConditionsToBottom', 'exportLegacyRuleList', 'monitorWebRequests']
      if Object::hasOwnProperty.call(cfg, boolKey) and cfg[boolKey] != undefined
        value['-' + boolKey] = !!cfg[boolKey]
    # P3-X01：界面语言 —— 空串跟随浏览器；其余归一为 13 个受支持语言之一，未知值拒绝。
    if Object::hasOwnProperty.call(cfg, 'uiLanguage')
      rawLang = if typeof cfg.uiLanguage == 'string' then cfg.uiLanguage.trim() else ''
      langKey = rawLang.toLowerCase().replace(/-/g, '_')
      if langKey == ''
        canonicalLang = ''
      else if /^zh($|_)/.test(langKey)
        canonicalLang = if /(^|_)(hant|tw|hk|mo)($|_)/.test(langKey) then 'zh_TW' else 'zh_CN'
      else if /^pt($|_)/.test(langKey)
        canonicalLang = 'pt_BR'
      else if langKey in ['de', 'en', 'es', 'fr', 'id', 'ja', 'nl', 'ru', 'sv', 'vi']
        canonicalLang = langKey
      else
        canonicalLang = null
      if canonicalLang == null
        return Promise.reject makeCodedError('INVALID_LANGUAGE', '不支持的界面语言')
      value['-uiLanguage'] = canonicalLang
    return Promise.resolve(@getGeneralSettings()) if Object.keys(value).length == 0
    @_setOptions(value).then => @getGeneralSettings()

  ###*
  # List saved location favorites (GEO §6.3).
  # @returns {Array<{}>} Normalized favorites ([] when none).
  ###
  getFavorites: ->
    normalizeFavorites(@_options['geoSpoof']?.favorites)

  # 把收藏列表写回 geoSpoof（保留其余字段），同时推进 revision。
  _writeFavorites: (favorites) ->
    raw = @_options['geoSpoof']
    base = if raw? and typeof raw == 'object' and not Array.isArray(raw) then raw else {}
    value = Object.assign({}, base)
    value.favorites = favorites
    prevRevision = Number(base.revision)
    prevRevision = 0 unless isFinite(prevRevision)
    value.revision = Math.max(Date.now(), prevRevision + 1)
    @_setOptions({'geoSpoof': value}).then(
      => @getFavorites()
      (err) ->
        return Promise.reject(err) if err?.code
        Promise.reject(makeCodedError('STORAGE_ERROR',
          '保存收藏失败：' + (err?.message ? String(err))))
    )

  ###*
  # Add a favorite or update an existing one (matched by id).
  # @param {{id?, latitude, longitude, city?, country?, displayName?, label?}} fav
  # @returns {Promise<Array<{}>>} The updated favorites.
  ###
  saveFavorite: (fav) ->
    @log.method('Options#saveFavorite', this, arguments)
    checked = normalizeFavorite(fav)
    return Promise.reject(checked.error) if checked.error
    current = @getFavorites()
    entry = checked.favorite
    index = -1
    if entry.id
      for existing, i in current
        if existing.id == entry.id
          index = i
          break
    if index >= 0
      entry.id = current[index].id
      current[index] = entry
    else
      if current.length >= MAX_FAVORITES
        return Promise.reject(makeCodedError('AT_CAPACITY',
          "最多收藏 #{MAX_FAVORITES} 个地点"))
      seen = {}
      for existing in current
        seen[existing.id] = true
      entry.id = nextFavoriteId(seen)
      current.push entry
    @_writeFavorites(current)

  ###*
  # Rename a favorite's label; an empty label falls back to its city.
  # @returns {Promise<Array<{}>>} The updated favorites.
  ###
  renameFavorite: (id, label) ->
    @log.method('Options#renameFavorite', this, arguments)
    fid = if id? then String(id) else ''
    current = @getFavorites()
    found = false
    for fav in current
      if fav.id == fid
        fav.label = if typeof label == 'string' and label.trim() then label.trim() else null
        found = true
        break
    unless found
      return Promise.reject(makeCodedError('NOT_FOUND', '收藏不存在：' + fid))
    @_writeFavorites(current)

  ###*
  # Remove a favorite by id.
  # @returns {Promise<Array<{}>>} The updated favorites.
  ###
  removeFavorite: (id) ->
    @log.method('Options#removeFavorite', this, arguments)
    fid = if id? then String(id) else ''
    current = @getFavorites()
    kept = (fav for fav in current when fav.id != fid)
    if kept.length == current.length
      return Promise.reject(makeCodedError('NOT_FOUND', '收藏不存在：' + fid))
    @_writeFavorites(kept)

  ###*
  # Export a complete, JSON-serializable backup of every option (ZO 6.3.1).
  # Includes all profiles, every '-' option key, site proxy settings and the
  # GeoSpoof / signal spoof configurations. Synchronous.
  # @returns {{}} The backup payload.
  ###
  exportAll: ->
    @log.method('Options#exportAll', this, arguments)
    clone = (value) -> JSON.parse(JSON.stringify(value))
    result =
      schemaVersion: @_options.schemaVersion ? 3
      profiles: []
    for own key, value of @_options
      continue unless key.charAt(0) == '+'
      continue unless value and typeof value == 'object'
      result.profiles.push clone(value)
    for own key, value of @_options
      continue unless key.charAt(0) == '-'
      continue unless value isnt undefined
      result[key] = clone(value)
    for key in GENERAL_OPTION_KEYS
      unless Object::hasOwnProperty.call(result, key)
        result[key] = clone(GENERAL_OPTION_DEFAULTS[key])
    result.siteProxyRules = clone(@_options['siteProxyRules'] ? [])
    result.siteProxyEnabled = @_options['siteProxyEnabled'] != false
    result.siteProxySubresourceEnabled = @_options['siteProxySubresourceEnabled'] != false
    result.geoSpoof = if @_options['geoSpoof']? then clone(@_options['geoSpoof']) else null
    result.signalSpoof = if @_options['signalSpoof']? then clone(@_options['signalSpoof']) else null
    result

  # 导入单个 profile：校验、清掉运行时字段、套用类型默认值并写入。
  _importOneProfile: (raw) ->
    unless raw and typeof raw == 'object' and not Array.isArray(raw)
      return Promise.resolve({ok: false, name: '', reason: '代理条目应为对象'})
    type = raw.profileType
    name = if typeof raw.name == 'string' then raw.name.trim() else ''
    unless name
      return Promise.resolve({ok: false, name: '', reason: '代理名称不能为空'})
    unless type in IMPORTABLE_PROFILE_TYPES
      return Promise.resolve({ok: false, name: name, reason: '不支持的代理类型：' + type})
    if OmegaPac.Profiles.builtinProfiles[OmegaPac.Profiles.nameAsKey(name)]
      return Promise.resolve({ok: false, name: name, reason: '内置代理不可覆盖：' + name})
    imported = JSON.parse(JSON.stringify(raw))
    for key in EXPORT_INTERNAL_KEYS
      delete imported[key]
    imported.name = name
    imported.profileType = type
    delete imported.pacScript if type == 'RuleListProfile'
    imported = applyHiddenProfileFlag(OmegaPac.Profiles.create(imported))
    OmegaPac.Profiles.updateRevision(imported)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(name)] = imported
    @_setOptions(changes).then -> {ok: true, name: name}

  ###*
  # Import a full backup produced by exportAll() (ZO 6.3.2).
  # Profiles overwrite same-name custom profiles; built-in profiles are never
  # touched. Site proxy rules are merged additively by default (duplicates are
  # skipped); pass `opts.replaceRules = true` to replace the whole list.
  # @param {String|{}|Array} data Backup JSON text, object, or legacy rule array.
  # @param {{replaceRules: Boolean}} opts
  # @returns {Promise<{}>} A report describing what was imported or skipped.
  ###
  importAll: (data, opts) ->
    @log.method('Options#importAll', this, arguments)
    opts = {} unless opts and typeof opts == 'object'
    report =
      ok: false
      profiles: {imported: 0, skipped: 0}
      settings: {applied: 0, skipped: 0}
      rules: {added: 0, skipped: 0}
      geoSpoof: {applied: false, error: null}
      signalSpoof: {applied: false, error: null}
      skipped: []
    parsed = data
    if typeof data == 'string'
      try
        parsed = JSON.parse(data)
      catch e
        report.skipped.push {kind: 'payload', name: '', reason: 'JSON 解析失败：' + e.message}
        return Promise.resolve(report)
    if Array.isArray(parsed)
      parsed = {siteProxyRules: parsed}
    unless parsed and typeof parsed == 'object'
      report.skipped.push {kind: 'payload', name: '', reason: '导入内容应为对象或数组'}
      return Promise.resolve(report)
    report.ok = true
    chain = Promise.resolve()
    rawProfiles = if Array.isArray(parsed.profiles) then parsed.profiles else []
    for raw in rawProfiles
      do (raw) =>
        chain = chain.then =>
          @_importOneProfile(raw).then (outcome) =>
            if outcome.ok
              report.profiles.imported++
            else
              report.profiles.skipped++
              report.skipped.push {kind: 'profile', name: outcome.name, reason: outcome.reason}
    chain = chain.then =>
      settings = {}
      for key in BOOLEAN_OPTION_KEYS
        continue unless Object::hasOwnProperty.call(parsed, key)
        if typeof parsed[key] == 'boolean'
          settings[key] = parsed[key]
          report.settings.applied++
        else
          report.settings.skipped++
          report.skipped.push {kind: 'setting', name: key, reason: '应为布尔值'}
      if Object::hasOwnProperty.call(parsed, '-startupProfileName')
        startup = parsed['-startupProfileName']
        if typeof startup == 'string' and (startup == '' or OmegaPac.Profiles.byName(startup, @_options))
          settings['-startupProfileName'] = startup
          report.settings.applied++
        else
          report.settings.skipped++
          report.skipped.push {kind: 'setting', name: '-startupProfileName', reason: '启动代理不存在或格式不正确'}
      if Object::hasOwnProperty.call(parsed, '-quickSwitchProfiles')
        rawQuick = parsed['-quickSwitchProfiles']
        if Array.isArray(rawQuick)
          list = []
          seenQuick = {}
          for raw in rawQuick
            name = if typeof raw == 'string' then raw.trim() else ''
            continue unless name
            key = OmegaPac.Profiles.nameAsKey(name)
            continue if seenQuick[key]
            continue unless OmegaPac.Profiles.byName(name, @_options)
            seenQuick[key] = true
            list.push name
          settings['-quickSwitchProfiles'] = list
          report.settings.applied++
        else
          report.settings.skipped++
          report.skipped.push {kind: 'setting', name: '-quickSwitchProfiles', reason: '应为代理名称数组'}
      if Object::hasOwnProperty.call(parsed, '-downloadInterval')
        interval = Number(parsed['-downloadInterval'])
        if isFinite(interval) and interval >= 0
          settings['-downloadInterval'] = Math.floor(interval)
          report.settings.applied++
        else
          report.settings.skipped++
          report.skipped.push {kind: 'setting', name: '-downloadInterval', reason: '应为非负数'}
      if Object::hasOwnProperty.call(parsed, '-customCss')
        if typeof parsed['-customCss'] == 'string'
          settings['-customCss'] = parsed['-customCss']
          report.settings.applied++
        else
          report.settings.skipped++
          report.skipped.push {kind: 'setting', name: '-customCss', reason: '应为字符串'}
      if Object::hasOwnProperty.call(parsed, '-uiLanguage')
        rawLang = if typeof parsed['-uiLanguage'] == 'string' then parsed['-uiLanguage'].trim() else ''
        langKey = rawLang.toLowerCase().replace(/-/g, '_')
        canonicalLang = ''
        if langKey == ''
          canonicalLang = ''
        else if /^zh($|_)/.test(langKey)
          canonicalLang = if /(^|_)(hant|tw|hk|mo)($|_)/.test(langKey) then 'zh_TW' else 'zh_CN'
        else if /^pt($|_)/.test(langKey)
          canonicalLang = 'pt_BR'
        else if langKey in ['de', 'en', 'es', 'fr', 'id', 'ja', 'nl', 'ru', 'sv', 'vi']
          canonicalLang = langKey
        else
          canonicalLang = null
        if canonicalLang == null
          report.settings.skipped++
          report.skipped.push {kind: 'setting', name: '-uiLanguage', reason: '不支持的界面语言'}
        else
          settings['-uiLanguage'] = canonicalLang
          report.settings.applied++
      for flagKey in ['siteProxyEnabled', 'siteProxySubresourceEnabled']
        continue unless Object::hasOwnProperty.call(parsed, flagKey)
        if typeof parsed[flagKey] == 'boolean'
          settings[flagKey] = parsed[flagKey]
          report.settings.applied++
        else
          report.settings.skipped++
          report.skipped.push {kind: 'setting', name: flagKey, reason: '应为布尔值'}
      if Object.keys(settings).length > 0
        @_setOptions(settings).then => settings
      else
        Promise.resolve()
    chain = chain.then =>
      rawRules = if Array.isArray(parsed.siteProxyRules) then parsed.siteProxyRules else []
      if opts.replaceRules == true
        normalized = []
        for raw in rawRules
          res = @_normalizeSiteProxyRule(raw)
          if res.error
            report.rules.skipped++
            ruleName = if raw?.site? then String(raw.site) else ''
            report.skipped.push {kind: 'rule', name: ruleName, reason: res.error.message ? String(res.error)}
          else
            normalized.push res.rule
        report.rules.added = normalized.length
        if normalized.length > 0 or rawRules.length > 0
          @_setOptions({'siteProxyRules': normalized})
        else
          Promise.resolve()
      else
        existing = @getSiteProxyRules()
        existingKeys = {}
        ruleKey = (rule) ->
          rule.site + '|' + (if rule.coverSubdomain then '1' else '0') + '|' + (rule.paths ? []).join(',') + '|' + rule.profileName
        for rule in existing
          existingKeys[ruleKey(rule)] = true
        toAdd = []
        for raw in rawRules
          res = @_normalizeSiteProxyRule(raw)
          if res.error
            report.rules.skipped++
            ruleName = if raw?.site? then String(raw.site) else ''
            report.skipped.push {kind: 'rule', name: ruleName, reason: res.error.message ? String(res.error)}
            continue
          key = ruleKey(res.rule)
          if existingKeys[key]
            report.rules.skipped++
            continue
          existingKeys[key] = true
          toAdd.push res.rule
        report.rules.added = toAdd.length
        if toAdd.length > 0
          @_setOptions({'siteProxyRules': existing.concat(toAdd)})
        else
          Promise.resolve()
    if parsed.geoSpoof? and typeof parsed.geoSpoof == 'object' and not Array.isArray(parsed.geoSpoof)
      chain = chain.then =>
        geo = JSON.parse(JSON.stringify(parsed.geoSpoof))
        delete geo.revision
        @setGeoSpoofConfig(geo).then(
          (saved) ->
            report.geoSpoof.applied = true
            saved
          (err) ->
            report.geoSpoof.error = err.message ? String(err)
            null
        )
    if parsed.signalSpoof? and typeof parsed.signalSpoof == 'object' and not Array.isArray(parsed.signalSpoof)
      chain = chain.then =>
        signals = JSON.parse(JSON.stringify(parsed.signalSpoof))
        delete signals.revision
        @setSignalSpoofConfig(signals).then(
          (saved) ->
            report.signalSpoof.applied = true
            saved
          (err) ->
            report.signalSpoof.error = err.message ? String(err)
            null
        )
    chain.then -> report

  ###*
  # Add a site proxy whitelist rule.
  # @param {{}} rule The rule to add:
  #   {site, coverSubdomain, paths, profileName, id?}.
  # @returns {Promise<{}>} The normalized rule (with a generated id) once persisted.
  ###
  addSiteProxyRule: (rule) ->
    @log.method('Options#addSiteProxyRule', this, arguments)
    normalized = @_normalizeSiteProxyRule(rule)
    return Promise.reject(normalized.error) if normalized.error
    rules = @getSiteProxyRules()
    rules.push(normalized.rule)
    @_setOptions({'siteProxyRules': rules}).then =>
      @_ensureSiteProxyApplied()
      normalized.rule

  ###*
  # 站点规则要生效，当前 profile 不能是 system：system 会把代理控制权交还
  # 浏览器，PAC 根本不会写入，规则全部静默失效。
  # 但不能切到规则的目标代理——那会把所有流量都送进那个代理（网页加载
  # 失败）。正确做法是切到 direct：只有命中规则的站点走代理，其余直连。
  ###
  _ensureSiteProxyApplied: ->
    return Promise.resolve() unless @_options['siteProxyEnabled'] != false
    return Promise.resolve() unless @proxyImpl?.applyProfile?
    current = @_currentProfileName
    return Promise.resolve() if current and current != 'system'
    return Promise.resolve() unless @getSiteProxyRules().length > 0
    Promise.resolve().then(=>
      @applyProfile('direct')
    ).catch (error) =>
      @log.error('_ensureSiteProxyApplied ==>', error)

  ###*
  # Remove the site proxy whitelist rule with the given id.
  # @param {String} id The id of the rule to remove.
  # @returns {Promise<boolean>} Whether a rule was actually removed.
  ###
  removeSiteProxyRule: (id) ->
    @log.method('Options#removeSiteProxyRule', this, arguments)
    rules = @getSiteProxyRules()
    targetIndex = -1
    for rule, index in rules
      if rule.id == id
        targetIndex = index
        break
    return Promise.resolve(false) if targetIndex < 0
    rules.splice(targetIndex, 1)
    @_setOptions({'siteProxyRules': rules}).then => true


  ###*
  # Replace the site proxy whitelist rule with the given id.
  # @param {String} id The id of the rule to update.
  # @param {{}} rule The new rule data (site, coverSubdomain, paths, profileName).
  # @returns {Promise<{}>} The normalized rule once persisted.
  ###
  updateSiteProxyRule: (id, rule) ->
    @log.method('Options#updateSiteProxyRule', this, arguments)
    rules = @getSiteProxyRules()
    index = -1
    for item, i in rules
      if item.id == id
        index = i
        break
    return Promise.reject(new Error('siteProxyRule not found!')) if index < 0
    payload = Object.assign({}, rule, {id: id})
    normalized = @_normalizeSiteProxyRule(payload)
    return Promise.reject(normalized.error) if normalized.error
    rules[index] = normalized.rule
    @_setOptions({'siteProxyRules': rules}).then => normalized.rule

  ###*
  # Query the first site proxy whitelist rule matching a request.
  # @param {{}} request The request to test (at least {host, url, path}).
  # @returns {?String} The profileName of the matched rule, or null.
  ###
  querySiteProxyRule: (request) ->
    for rule in @getSiteProxyRules()
      profileName = SiteProxy.match(rule, request)
      return profileName if profileName
    return null

  ###*
  # Normalize a site proxy whitelist rule.
  # @param {{}} rule The raw rule.
  # @returns {{rule: {}, error: ?Error}} The normalized rule and error.
  ###
  _normalizeSiteProxyRule: (rule) ->
    unless rule and typeof rule == 'object'
      return {error: new Error('siteProxyRule must be an object!')}
    unless typeof rule.site == 'string' or typeof rule.site == 'number'
      return {error: new Error('siteProxyRule.site is required!')}
    unless typeof rule.profileName == 'string'
      return {error: new Error('siteProxyRule.profileName is required!')}
    if not OmegaPac.Profiles.byName(rule.profileName, @_options)
      return {error: new Options.ProfileNotExistError(rule.profileName)}
    unless Array.isArray(rule.paths)
      return {error: new Error('siteProxyRule.paths must be an array!')}
    ruleId = if rule.id then rule.id else @_generateSiteProxyRuleId()
    normalized =
      id: ruleId
      site: ('' + rule.site).toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '')
      coverSubdomain: rule.coverSubdomain is true
      paths: rule.paths.map((path) -> ('' + path).toLowerCase())
      profileName: rule.profileName
      subresource: rule.subresource != false
    return {rule: normalized}

  ###*
  # Generate a unique id for a site proxy whitelist rule.
  # @returns {String} The generated id.
  ###
  _generateSiteProxyRuleId: ->
    "spr_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)

  ###*
  # Add a condition to the current active switch profile.
  # @param {Object.<String,{}>} cond The condition to add
  # @param {string>} profileName The name of the result profile of the rule.
  # @returns {Promise} A promise which is fulfilled when the condition is saved.
  ###
  addCondition: (condition, profileName) ->
    @log.method('Options#addCondition', this, arguments)
    return Promise.resolve() if not @_currentProfileName
    profile = OmegaPac.Profiles.byName(@_currentProfileName, @_options)
    if not profile?.rules?
      return Promise.reject new Error(
        "Cannot add condition to Profile #{@profile.name} (#{profile.type})")
    target = OmegaPac.Profiles.byName(profileName, @_options)
    if not target?
      return Promise.reject new ProfileNotExistError(profileName)
    if not Array.isArray(condition)
      condition = [condition]

    for cond in condition
      # Try to remove rules with the same condition first.
      tag = OmegaPac.Conditions.tag(cond)
      for i in [0...profile.rules.length]
        if OmegaPac.Conditions.tag(profile.rules[i].condition) == tag
          profile.rules.splice(i, 1)
          break


      if @_options['-addConditionsToBottom']
        profile.rules.push({
          condition: cond
          profileName: profileName
        })
      else
        profile.rules.unshift({
          condition: cond
          profileName: profileName
        })

    OmegaPac.Profiles.updateRevision(profile)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = profile
    @_setOptions(changes)

  ###*
  # List SwitchProfile summaries for the options UI.
  # @returns {Array.<{name: String, defaultProfileName: String, rules: Array.<{}>}>}
  ###
  getSwitchProfiles: ->
    list = []
    OmegaPac.Profiles.each @_options, (key, profile) =>
      return unless profile?.profileType == 'SwitchProfile'
      rules = []
      for rule, index in (profile.rules ? [])
        condition = rule.condition ? {}
        rules.push
          index: index
          conditionType: condition.conditionType ? ''
          pattern: if condition.pattern? then String(condition.pattern) else ''
          text: OmegaPac.Conditions.str(condition)
          profileName: rule.profileName
      list.push
        name: profile.name
        defaultProfileName: profile.defaultProfileName ? ''
        rules: rules
    list

  ###*
  # The condition types accepted by addSwitchRule/updateSwitchRule.
  # @returns {Array.<{conditionType: String, allowEmpty: Boolean}>}
  ###
  getSwitchConditionTypes: ->
    for conditionType in SWITCH_CONDITION_TYPES
      conditionType: conditionType
      allowEmpty: conditionType in SWITCH_EMPTY_PATTERN_TYPES

  ###*
  # Build a condition object from the UI's conditionType + pattern pair.
  # @returns {{condition: {}}|{error: Error}}
  ###
  _buildSwitchCondition: (conditionType, pattern) ->
    unless conditionType in SWITCH_CONDITION_TYPES
      return {error: new Error('不支持的条件类型：' + conditionType)}
    pattern = String(pattern ? '').trim()
    if pattern.length == 0 and conditionType not in SWITCH_EMPTY_PATTERN_TYPES
      return {error: new Error('匹配模式不能为空')}

    # 复杂条件按「模式串」解析：IP/CIDR、层数 2~4、星期 1,2,3、时间 9~18。
    condition = {conditionType: conditionType}
    switch conditionType
      when 'TrueCondition', 'FalseCondition'
        # 恒真/恒假不看匹配模式，条件里只保留类型。
        condition = {conditionType: conditionType}
      when 'HostWildcardCondition', 'UrlWildcardCondition'
        # 支持 `|` 分隔多个模式；逐项去空白并丢掉空项。
        parts = (part.trim() for part in pattern.split('|') when part.trim().length > 0)
        if parts.length == 0
          return {error: new Error('匹配模式不能为空')}
        condition.pattern = parts.join('|')
      when 'IpCondition'
        parts = pattern.split('/')
        ippart = (parts[0] ? '').trim()
        prefix = if parts.length > 1 then Number(parts[1]) else (if ippart.indexOf(':') >= 0 then 128 else 32)
        unless ippart and (ippart.match(/^\d{1,3}(\.\d{1,3}){3}$/) or ippart.indexOf(':') >= 0) and isFinite(prefix) and prefix >= 0 and prefix <= 128
          return {error: new Error('IP 条件格式应为 1.2.3.4/24')}
        condition.ip = ippart
        condition.prefixLength = prefix
      when 'HostLevelsCondition'
        parts = pattern.split('~')
        minValue = parseInt(parts[0], 10)
        maxValue = parseInt(parts[1], 10)
        unless isFinite(minValue) and isFinite(maxValue) and minValue >= 0 and maxValue >= minValue
          return {error: new Error('域名层数格式应为 2~4')}
        condition.minValue = minValue
        condition.maxValue = maxValue
      when 'WeekdayCondition'
        nums = pattern.split(',').map((x) -> parseInt(x, 10))
        valid = nums.length > 0 and nums.every((x) -> isFinite(x) and x >= 0 and x <= 6)
        return {error: new Error('星期格式应为 0,1,2（0=周日）')} unless valid
        days = ('0' for i in [0...7])
        for i in nums when i >= 0 and i <= 6
          days[i] = '1'
        condition.days = days.join('')
      when 'TimeCondition'
        parts = pattern.split('~')
        startHour = parseInt(parts[0], 10)
        endHour = parseInt(parts[1], 10)
        unless isFinite(startHour) and isFinite(endHour) and startHour >= 0 and startHour < 24 and endHour >= 0 and endHour < 24
          return {error: new Error('时间格式应为 9~18（0-23 时）')}
        condition.startHour = startHour
        condition.endHour = endHour
      else
        condition.pattern = pattern
    {condition: condition}

  ###*
  # Serialize one rule for UI callers.
  ###
  _switchRuleResult: (index, rule) ->
    condition = rule.condition ? {}
    index: index
    conditionType: condition.conditionType ? ''
    pattern: if condition.pattern? then String(condition.pattern) else ''
    text: OmegaPac.Conditions.str(condition)
    profileName: rule.profileName
    note: if typeof rule.note == 'string' then rule.note else ''

  ###*
  # Append a rule to a SwitchProfile.
  # @param {String} profileName The SwitchProfile name.
  # @param {String} conditionType e.g. HostWildcardCondition.
  # @param {String} pattern The match pattern (may be empty for True/False).
  # @param {String} targetName The result profile name.
  # @param {?String} note Optional single-line @note annotation.
  # @returns {Promise.<{index: Number, conditionType: String, pattern: String,
  #   text: String, profileName: String, note: String}>}
  ###
  addSwitchRule: (profileName, conditionType, pattern, targetName, note) ->
    @log.method('Options#addSwitchRule', this, arguments)
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    return Promise.reject new ProfileNotExistError(profileName) unless profile
    unless profile.profileType == 'SwitchProfile' and Array.isArray(profile.rules)
      return Promise.reject new Error("不是 SwitchProfile：#{profileName}")
    built = @_buildSwitchCondition(conditionType, pattern)
    return Promise.reject built.error if built.error
    unless OmegaPac.Profiles.byName(targetName, @_options)
      return Promise.reject new ProfileNotExistError(targetName)

    rule =
      condition: built.condition
      profileName: targetName
    cleanNote = normalizeRuleNote(note)
    rule.note = cleanNote if cleanNote.length > 0
    profile.rules.push rule
    OmegaPac.Profiles.updateRevision(profile)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = profile
    @_setOptions(changes).then =>
      @_switchRuleResult(profile.rules.length - 1, profile.rules[profile.rules.length - 1])

  ###*
  # Edit an existing rule of a SwitchProfile in place.
  # Accepts either an object of fields or positional arguments:
  #   updateSwitchRule(name, index, {conditionType, pattern, targetName, note})
  #   updateSwitchRule(name, index, conditionType, pattern, targetName, note)
  # Omitted fields keep their current value; an empty conditionType/pattern
  # only updates the target. `note: ''` / null clears the annotation.
  # @returns {Promise.<{index: Number, conditionType: String, pattern: String,
  #   text: String, profileName: String, note: String}>}
  ###
  updateSwitchRule: (profileName, index, conditionTypeOrFields, pattern, targetName, note) ->
    @log.method('Options#updateSwitchRule', this, arguments)
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    return Promise.reject new ProfileNotExistError(profileName) unless profile
    unless profile.profileType == 'SwitchProfile' and Array.isArray(profile.rules)
      return Promise.reject new Error("不是 SwitchProfile：#{profileName}")
    index = Number(index)
    unless isFinite(index) and index >= 0 and index < profile.rules.length
      return Promise.reject new Error('规则不存在：#' + index)
    rule = profile.rules[index]
    hasOwn = (obj, key) -> Object::hasOwnProperty.call(obj, key)

    isFields = conditionTypeOrFields? and typeof conditionTypeOrFields == 'object'
    if isFields
      fields = conditionTypeOrFields
      newType = fields.conditionType
      newPattern = fields.pattern
      newTarget = if hasOwn(fields, 'targetName') then fields.targetName else fields.profileName
      hasCondition = hasOwn(fields, 'conditionType') or hasOwn(fields, 'pattern')
      hasTarget = hasOwn(fields, 'targetName') or hasOwn(fields, 'profileName')
      hasNote = hasOwn(fields, 'note')
      newNote = fields.note
    else
      newType = conditionTypeOrFields
      newPattern = pattern
      newTarget = targetName
      hasCondition = newType? or newPattern?
      hasTarget = newTarget?
      hasNote = note?
      newNote = note

    if hasCondition
      current = rule.condition ? {}
      explicitPattern = if isFields then hasOwn(fields, 'pattern') and newPattern? else newPattern?
      if newType? and newType isnt ''
        # 明确给出类型时视为整条条件重设：未同时给模式则按空串处理。
        type = newType
        pat = if explicitPattern then newPattern else ''
      else if explicitPattern
        # 只给模式：沿用现有条件类型。
        type = current.conditionType
        pat = newPattern
      else
        hasCondition = false
      if hasCondition
        built = @_buildSwitchCondition(type, pat)
        return Promise.reject built.error if built.error
        newCondition = built.condition

    if hasTarget
      unless typeof newTarget == 'string' and OmegaPac.Profiles.byName(newTarget, @_options)
        return Promise.reject new ProfileNotExistError(newTarget)

    # 全部校验通过后才落改动，失败时原规则保持不变。
    rule.condition = newCondition if newCondition?
    rule.profileName = newTarget if hasTarget
    if hasNote
      cleanNote = normalizeRuleNote(newNote)
      if cleanNote.length > 0
        rule.note = cleanNote
      else
        delete rule.note

    OmegaPac.Profiles.updateRevision(profile)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = profile
    @_setOptions(changes).then => @_switchRuleResult(index, rule)

  ###*
  # Move one rule inside a SwitchProfile (rule list reordering).
  # toIndex is clamped to [0, rules.length - 1]; moving onto the same index is
  # a pure no-op (no revision bump, no write).
  # @param {String} profileName SwitchProfile name.
  # @param {Number} fromIndex Existing rule index.
  # @param {Number} toIndex Destination index (clamped).
  # @returns {Promise.<{rules: Array, fromIndex: Number, toIndex: Number, moved: Boolean}>}
  ###
  moveSwitchRule: (profileName, fromIndex, toIndex) ->
    @log.method('Options#moveSwitchRule', this, arguments)
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    return Promise.reject new ProfileNotExistError(profileName) unless profile
    unless profile.profileType == 'SwitchProfile' and Array.isArray(profile.rules)
      return Promise.reject new Error("不是 SwitchProfile：#{profileName}")
    from = Number(fromIndex)
    unless isFinite(from) and Math.floor(from) == from and from >= 0 and from < profile.rules.length
      return Promise.reject new Error('规则不存在：#' + fromIndex)
    unless toIndex? and isFinite(Number(toIndex))
      return Promise.reject new Error('目标位置无效：' + toIndex)
    to = Math.floor(Number(toIndex))
    to = Math.max(0, Math.min(profile.rules.length - 1, to))
    if to == from
      return Promise.resolve({rules: profile.rules.slice(), fromIndex: from, toIndex: to, moved: false})
    movedRule = profile.rules.splice(from, 1)[0]
    profile.rules.splice(to, 0, movedRule)
    OmegaPac.Profiles.updateRevision(profile)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = profile
    @_setOptions(changes).then ->
      {rules: profile.rules.slice(), fromIndex: from, toIndex: to, moved: true}

  ###*
  # Remove one rule (by index) from a SwitchProfile.
  ###
  removeSwitchRule: (profileName, index) ->
    @log.method('Options#removeSwitchRule', this, arguments)
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    return Promise.reject new ProfileNotExistError(profileName) unless profile
    unless profile.profileType == 'SwitchProfile' and Array.isArray(profile.rules)
      return Promise.reject new Error("不是 SwitchProfile：#{profileName}")
    index = Number(index)
    unless isFinite(index) and index >= 0 and index < profile.rules.length
      return Promise.reject new Error('规则不存在：#' + index)
    profile.rules.splice(index, 1)
    OmegaPac.Profiles.updateRevision(profile)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = profile
    @_setOptions(changes).then -> true

  ###*
  # Set the defaultProfileName of the profile.
  # @param {string>} profileName The name of the profile to modify.
  # @param {string>} defaultProfileName The defaultProfileName to set.
  # @returns {Promise} A promise which is fulfilled when the profile is saved.
  ###
  setDefaultProfile: (profileName, defaultProfileName) ->
    @log.method('Options#setDefaultProfile', this, arguments)
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    if not profile?
      return Promise.reject new ProfileNotExistError(profileName)
    else if not profile.defaultProfileName?
      return Promise.reject new Error("Profile #{@profile.name} " +
        "(@{profile.type}) does not have defaultProfileName!")
    target = OmegaPac.Profiles.byName(defaultProfileName, @_options)
    if not target?
      return Promise.reject new ProfileNotExistError(defaultProfileName)

    profile.defaultProfileName = defaultProfileName
    OmegaPac.Profiles.updateRevision(profile)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = profile
    @_setOptions(changes)

  ###*
  # Add a profile to the options. Type-specific defaults (defaultProfileName,
  # rules, bypassList, ...) are filled in by OmegaPac.Profiles.create.
  # @param {{}} profile The profile to create
  # @returns {Promise<{}>} The saved profile
  ###
  addProfile: (profile) ->
    @log.method('Options#addProfile', this, arguments)
    if not profile? or typeof profile != 'object'
      return Promise.reject new Error('无效的代理配置')
    if typeof profile.name != 'string' or not profile.name.trim().length
      return Promise.reject new Error('代理名称不能为空')
    if /^__/.test(profile.name)
      return Promise.reject makeCodedError('PROFILE_NAME_RESERVED',
        "以两个下划线开头的名称保留给系统使用：#{profile.name}")
    if profile.profileType not in IMPORTABLE_PROFILE_TYPES
      return Promise.reject new Error('不支持的代理类型：' + profile.profileType)
    if OmegaPac.Profiles.byName(profile.name, @_options)
      return Promise.reject(
        new Error("Target name #{profile.name} already taken!"))
    else
      profile = applyHiddenProfileFlag(OmegaPac.Profiles.create(profile))
      changes = {}
      changes[OmegaPac.Profiles.nameAsKey(profile)] = profile
      @_setOptions(changes)

  ###*
  # Update an existing FixedProfile's proxy endpoints and credentials in place.
  # Only proxy-related fields are touched so unrelated settings (bypassList
  # when omitted, color, revision history) are preserved.
  #
  # Backward compatible: calling with three arguments (no `extra`) keeps the
  # legacy behaviour of writing a single fallbackProxy and clearing the
  # per-protocol branches. Pass `extra` (even {}) to keep existing
  # per-protocol branches and auth untouched.
  #
  # @param {String} name The profile name.
  # @param {?{scheme: String, host: String, port: Number}} proxy Fallback endpoint.
  # @param {?Array.<String>} bypass New bypass patterns; omitted keeps existing.
  # @param {?{}} extra Extended fields:
  #   - perProtocol: {http, https, ftp}, each {scheme, host, port} or null.
  #     When present the map replaces the per-protocol branches as a whole:
  #     null/absent protocol removes that branch.
  #   - auth: {fallbackProxy|proxyForHttp|proxyForHttps|proxyForFtp|all:
  #     {username, password}|null}. Protocol aliases http/https/ftp are
  #     accepted, as is a top-level {username, password} shorthand for
  #     fallbackProxy. null removes all auth; key omitted keeps existing.
  #   - proxyDNS: boolean (false disables remote DNS for SOCKS in listener modes;
  #     undefined keeps the existing value).
  #   - color: '#rrggbb'.
  # @returns {Promise<{}>} The updated profile.
  ###
  updateProfileProxy: (name, proxy, bypass, extra) ->
    @log.method('Options#updateProfileProxy', this, arguments)
    profile = OmegaPac.Profiles.byName(name, @_options)
    return Promise.reject(new Options.ProfileNotExistError(name)) unless profile
    unless profile.profileType == 'FixedProfile'
      return Promise.reject(
        new Error('只能编辑固定代理（FixedProfile），当前类型为 ' + profile.profileType))

    updated = JSON.parse(JSON.stringify(profile))
    validateEndpoint = (endpoint) ->
      scheme = endpoint?.scheme
      host = endpoint?.host
      port = Number(endpoint?.port)
      unless scheme in FIXED_PROXY_SCHEMES
        return {error: new Error('不支持的代理类型：' + scheme)}
      unless typeof host == 'string' and host.length > 0
        return {error: new Error('代理主机不能为空')}
      unless isFinite(port) and port >= 1 and port <= 65535
        return {error: new Error('代理端口需在 1 ~ 65535 之间')}
      {endpoint: {scheme: scheme, host: host, port: port}}

    hasExtra = extra? and typeof extra == 'object'
    perProtocol = if hasExtra and extra.perProtocol? then extra.perProtocol else null
    if not proxy? and not perProtocol?
      return Promise.reject new Error('代理主机不能为空')
    if proxy?
      checked = validateEndpoint(proxy)
      return Promise.reject checked.error if checked.error
      updated['fallbackProxy'] = checked.endpoint
    # 旧调用（无 extra）沿用原语义：清掉按协议分支，否则旧分支会覆盖新地址。
    if not hasExtra
      delete updated['proxyForHttp']
      delete updated['proxyForHttps']
      delete updated['proxyForFtp']
    if perProtocol?
      unless typeof perProtocol == 'object'
        return Promise.reject new Error('perProtocol 应为 {http, https, ftp} 对象')
      for proto in ['http', 'https', 'ftp']
        prop = PER_PROTOCOL_PROPS[proto]
        endpoint = perProtocol[proto]
        if endpoint?
          checked = validateEndpoint(endpoint)
          return Promise.reject checked.error if checked.error
          updated[prop] = checked.endpoint
        else
          delete updated[prop]

    if Array.isArray(bypass)
      updated['bypassList'] = for pattern in bypass
        {conditionType: 'BypassCondition', pattern: String(pattern)}

    hasOwn = (obj, key) -> Object::hasOwnProperty.call(obj, key)
    # proxyDNS: only written when explicitly provided; undefined keeps the old
    # value, false must be preserved (Firefox/listener consumers check `isnt false`).
    if hasExtra and hasOwn(extra, 'proxyDNS') and extra.proxyDNS != undefined
      unless typeof extra.proxyDNS == 'boolean'
        return Promise.reject new Error('proxyDNS 应为布尔值')
      updated['proxyDNS'] = extra.proxyDNS
    if hasExtra and hasOwn(extra, 'auth')
      auth = extra.auth
      if not auth?
        delete updated['auth']
      else
        unless typeof auth == 'object'
          return Promise.reject new Error('auth 应为对象或 null')
        # 保留已有凭据，仅按传入的键覆盖。
        normalized = {}
        if updated['auth']? and typeof updated['auth'] == 'object'
          for prop in AUTH_PROPS
            if updated['auth'][prop]?
              normalized[prop] =
                username: updated['auth'][prop].username ? ''
                password: updated['auth'][prop].password ? ''
        entries = {}
        if hasOwn(auth, 'username') or hasOwn(auth, 'password')
          entries['fallbackProxy'] = auth
        for own rawKey, value of auth
          continue if rawKey in ['username', 'password']
          key = AUTH_ALIASES[rawKey] ? rawKey
          unless key in AUTH_PROPS
            return Promise.reject new Error('不支持的认证分支：' + rawKey)
          entries[key] = value
        for own key, value of entries
          if not value?
            delete normalized[key]
            continue
          username = if typeof value == 'object' then value.username else undefined
          password = if typeof value == 'object' then value.password else undefined
          username = String(username ? '')
          password = String(password ? '')
          if not username.length
            if password.length
              return Promise.reject new Error('认证用户名不能为空')
            delete normalized[key]
            continue
          normalized[key] = {username: username, password: password}
        if Object.keys(normalized).length > 0
          updated['auth'] = normalized
        else
          delete updated['auth']
    # 分支已不存在的凭据不再保留（all 始终保留）；即使本次没有传 auth，
    # 只要 perProtocol 删掉了某个分支，也要清掉它遗留的凭据。
    if updated['auth']? and typeof updated['auth'] == 'object'
      for prop in ['fallbackProxy', 'proxyForHttp', 'proxyForHttps', 'proxyForFtp']
        delete updated['auth'][prop] unless updated[prop]?
      if Object.keys(updated['auth']).length == 0
        delete updated['auth']

    if hasExtra and hasOwn(extra, 'color')
      color = extra.color
      unless typeof color == 'string' and PROFILE_COLOR_PATTERN.test(color)
        return Promise.reject new Error('颜色格式应为 #rrggbb')
      updated['color'] = color

    OmegaPac.Profiles.updateRevision(updated)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(name)] = updated
    @_setOptions(changes).then -> updated

  ###*
  # Update a VirtualProfile (虚拟代理): set the profile it delegates to.
  # @param {String} name The VirtualProfile name.
  # @param {String|{defaultProfileName: String}} target Target profile name or fields.
  # @returns {Promise<{}>} The updated profile.
  ###
  updateProfileVirtual: (name, target) ->
    @log.method('Options#updateProfileVirtual', this, arguments)
    profile = OmegaPac.Profiles.byName(name, @_options)
    return Promise.reject new ProfileNotExistError(name) unless profile
    unless profile.profileType == 'VirtualProfile'
      return Promise.reject new Error("不是 VirtualProfile：#{name}")
    defaultProfileName = if typeof target == 'object' and target? then target.defaultProfileName else target
    unless typeof defaultProfileName == 'string' and defaultProfileName.length > 0
      return Promise.reject new Error('默认目标代理不能为空')
    if defaultProfileName == name
      return Promise.reject new Error('默认目标不能是虚拟代理自己')
    unless OmegaPac.Profiles.byName(defaultProfileName, @_options)
      return Promise.reject new ProfileNotExistError(defaultProfileName)

    updated = JSON.parse(JSON.stringify(profile))
    updated.defaultProfileName = defaultProfileName
    OmegaPac.Profiles.updateRevision(updated)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(name)] = updated
    @_setOptions(changes).then -> updated

  ###*
  # Update an existing PacProfile's PAC URL and/or inline PAC script.
  # Both fields are optional: an omitted field (or undefined) keeps its current
  # value. The profile is rejected when the resulting URL and script are both
  # empty, when the URL uses file:// (not loadable by the extension) or any
  # scheme other than http/https, or when the target is not a PacProfile.
  #
  # Saving never drops an existing script: a remote URL that is offline or
  # returns an error keeps the last known-good pacScript untouched. Fetching is
  # done separately by updateProfile(name, true), which on failure returns the
  # error without modifying the profile.
  #
  # sha256 is kept equal to the hash of the stored pacScript so the PAC cache
  # key (which uses sha256 for remote profiles, revision otherwise) changes
  # whenever the script content changes; the revision is advanced and the
  # analysis cache is dropped so the next apply regenerates the PAC.
  #
  # @param {String} name The PacProfile name.
  # @param {{pacUrl: ?String, pacScript: ?String}} cfg Fields to update.
  # @returns {Promise<{}>} The updated profile.
  ###
  updateProfilePac: (name, cfg) ->
    @log.method('Options#updateProfilePac', this, arguments)
    profile = OmegaPac.Profiles.byName(name, @_options)
    return Promise.reject new ProfileNotExistError(name) unless profile
    unless profile.profileType == 'PacProfile'
      return Promise.reject(
        new Error('只能编辑 PAC 代理（PacProfile），当前类型为 ' + profile.profileType))
    if not cfg? or typeof cfg != 'object' or Array.isArray(cfg)
      return Promise.reject new Error('PAC 配置应为 {pacUrl, pacScript} 对象')
    hasOwn = (obj, key) -> Object::hasOwnProperty.call(obj, key)

    updated = JSON.parse(JSON.stringify(profile))
    if hasOwn(cfg, 'pacUrl') and cfg.pacUrl isnt undefined
      rawUrl = cfg.pacUrl
      if rawUrl? and typeof rawUrl != 'string'
        return Promise.reject new Error('PAC 地址应为字符串')
      url = if typeof rawUrl == 'string' then rawUrl.trim() else ''
      if /^file:/i.test(url)
        return Promise.reject new Error('不支持 file:// 的 PAC 地址：' + url)
      if url.length
        parsed = null
        try
          parsed = new URL(url)
        catch e
          return Promise.reject new Error('PAC 地址格式无效：' + url)
        unless parsed.protocol in ['http:', 'https:']
          return Promise.reject(
            new Error('PAC 地址仅支持 http:// 或 https://：' + url))
        unless parsed.hostname
          return Promise.reject new Error('PAC 地址缺少主机名：' + url)
      updated.pacUrl = url
    if hasOwn(cfg, 'pacScript') and cfg.pacScript isnt undefined
      rawScript = cfg.pacScript
      if rawScript? and typeof rawScript != 'string'
        return Promise.reject new Error('PAC 脚本应为字符串')
      updated.pacScript = if typeof rawScript == 'string' then rawScript else ''

    nextUrl = if typeof updated.pacUrl == 'string' then updated.pacUrl.trim() else ''
    nextScript = if typeof updated.pacScript == 'string' then updated.pacScript else ''
    if not nextUrl.length and not nextScript.trim().length
      return Promise.reject new Error('PAC 地址与 PAC 脚本不能同时为空')
    updated.pacUrl = nextUrl
    updated.pacScript = nextScript

    generateSHA256(nextScript).then((hash) =>
      prevRevision = profile.revision
      updated.sha256 = hash
      OmegaPac.Profiles.updateRevision(updated)
      # 同一毫秒内连续保存时 revision 可能不变；强制推进以保证缓存键变化。
      if updated.revision == prevRevision
        updated.revision = OmegaPac.Revision.fromTime(Date.now() + 1)
      OmegaPac.Profiles.dropCache(profile)
      OmegaPac.Profiles.dropCache(updated)
      changes = {}
      changes[OmegaPac.Profiles.nameAsKey(name)] = updated
      @_setOptions(changes).then -> updated
    )

  ###*
  # Update the rule list text of a RuleListProfile.
  # Three text formats are supported via the `format` field:
  #   Switchy: classic Switchy! format with rules and conditions
  #   AutoProxy: AutoProxy (PAC script) format
  #   Omega: Omega format with advanced features
  # An optional `sourceUrl` may be provided for the subscription source.
  # @param {String} name The RuleListProfile name.
  # @param {{format: String, ruleText: String, sourceUrl?: String}} cfg Format and rule text plus optional source URL.
  # @returns {Promise<{}>} The updated profile.
  ###
  updateProfileRuleList: (name, cfg) ->
    @log.method('Options#updateProfileRuleList', this, arguments)
    profile = OmegaPac.Profiles.byName(name, @_options)
    return Promise.reject new ProfileNotExistError(name) unless profile
    unless profile.profileType == 'RuleListProfile'
      return Promise.reject new Error('只能编辑 RuleListProfile：' + name)
    if not cfg? or typeof cfg != 'object' or Array.isArray(cfg)
      return Promise.reject new Error('RuleList 配置应为 {format, ruleText, sourceUrl?, matchProfileName?, defaultProfileName?, headers?} 对象')
    format = cfg.format
    unless format in RULE_LIST_FORMATS
      return Promise.reject new Error('不支持的规则列表格式：' + format)
    ruleText = cfg.ruleText
    unless typeof ruleText == 'string'
      return Promise.reject new Error('规则文本应为字符串')
    sourceUrl = if Object::hasOwnProperty.call(cfg, 'sourceUrl') and cfg.sourceUrl? then cfg.sourceUrl else undefined
    matchProfileName = if Object::hasOwnProperty.call(cfg, 'matchProfileName') and cfg.matchProfileName? then cfg.matchProfileName else undefined
    defaultProfileName = if Object::hasOwnProperty.call(cfg, 'defaultProfileName') and cfg.defaultProfileName? then cfg.defaultProfileName else undefined
    headers = if Object::hasOwnProperty.call(cfg, 'headers') and Array.isArray(cfg.headers) then cfg.headers.filter (h) -> typeof h?.name == 'string' and h.name? else undefined

    updated = JSON.parse(JSON.stringify(profile))
    updated.ruleList = ruleText
    if sourceUrl?
      updated.sourceUrl = sourceUrl
    if matchProfileName?
      updated.matchProfileName = matchProfileName
    if defaultProfileName?
      updated.defaultProfileName = defaultProfileName
    if headers?
      updated.headers = headers
    generateSHA256(ruleText).then((hash) =>
      updated.sha256 = hash
      OmegaPac.Profiles.updateRevision(updated)
      OmegaPac.Profiles.dropCache(profile)
      OmegaPac.Profiles.dropCache(updated)
      changes = {}
      changes[OmegaPac.Profiles.nameAsKey(name)] = updated
      @_setOptions(changes).then -> updated
    )

  ###*
  # Set the color swatch of any custom profile.
  # @param {String} name The profile name.
  # @param {String} color Hex color in #rrggbb form.
  # @returns {Promise<{}>} The updated profile.
  ###
  setProfileColor: (name, color) ->
    @log.method('Options#setProfileColor', this, arguments)
    profile = OmegaPac.Profiles.byName(name, @_options)
    return Promise.reject new ProfileNotExistError(name) unless profile
    key = OmegaPac.Profiles.nameAsKey(name)
    if OmegaPac.Profiles.builtinProfiles[key]
      return Promise.reject new Error('内置代理不可修改颜色：' + name)
    unless typeof color == 'string' and PROFILE_COLOR_PATTERN.test(color)
      return Promise.reject new Error('颜色格式应为 #rrggbb')
    updated = JSON.parse(JSON.stringify(profile))
    updated.color = color
    OmegaPac.Profiles.updateRevision(updated)
    changes = {}
    changes[key] = updated
    @_setOptions(changes).then -> updated

  ###*
  # Export a single custom profile as a plain JSON-serializable object.
  # Runtime-only fields (revision, lastUpdate, ...) are stripped; for
  # RuleListProfile the generated pacScript is stripped too.
  # Synchronous; background dispatch wraps it in a Promise.
  # @param {String} name The profile name.
  # @returns {{}} A deep copy safe to store or stringify.
  ###
  exportProfile: (name) ->
    @log.method('Options#exportProfile', this, arguments)
    profile = OmegaPac.Profiles.byName(name, @_options)
    if not profile
      throw new ProfileNotExistError(name)
    key = OmegaPac.Profiles.nameAsKey(name)
    if OmegaPac.Profiles.builtinProfiles[key]
      throw new Error('内置代理不可导出：' + name)
    exported = JSON.parse(JSON.stringify(profile))
    for field in EXPORT_INTERNAL_KEYS
      delete exported[field]
    if exported.profileType == 'RuleListProfile'
      delete exported['pacScript']
    exported

  ###*
  # Import a profile previously produced by exportProfile (object or JSON
  # string) and save it as a new custom profile.
  # @param {{}|String} data The exported profile.
  # @param {?{name: String, overwrite: Boolean}} opts Optional new name and
  #   whether to replace an existing custom profile of the same name.
  # @returns {Promise<{}>} The saved profile.
  ###
  importProfile: (data, opts) ->
    @log.method('Options#importProfile', this, arguments)
    opts ?= {}
    if typeof data == 'string'
      try
        data = JSON.parse(data)
      catch e
        return Promise.reject new Error('导入内容不是有效的 JSON：' + e.message)
    if not data? or typeof data != 'object' or Array.isArray(data)
      return Promise.reject new Error('导入内容应为单个代理配置对象')
    profileType = data.profileType
    unless profileType in IMPORTABLE_PROFILE_TYPES
      return Promise.reject new Error('不支持的代理类型：' + profileType)
    name = if typeof opts.name == 'string' and opts.name.trim().length then opts.name.trim() else data.name
    if typeof name != 'string' or not name.trim().length
      return Promise.reject new Error('代理名称不能为空')
    name = name.trim()
    if /^__/.test(name)
      return Promise.reject makeCodedError('PROFILE_NAME_RESERVED',
        "以两个下划线开头的名称保留给系统使用：#{name}")
    imported = JSON.parse(JSON.stringify(data))
    for field in EXPORT_INTERNAL_KEYS
      delete imported[field]
    imported.name = name
    imported.profileType = profileType
    if profileType == 'RuleListProfile'
      delete imported['pacScript']

    existing = OmegaPac.Profiles.byName(name, @_options)
    if existing
      key = OmegaPac.Profiles.nameAsKey(name)
      if OmegaPac.Profiles.builtinProfiles[key]
        return Promise.reject new Error('内置代理不可覆盖：' + name)
      unless opts.overwrite
        return Promise.reject new Error("Target name #{name} already taken!")
      imported = OmegaPac.Profiles.create(imported)
      OmegaPac.Profiles.updateRevision(imported)
      changes = {}
      changes[key] = imported
      return @_setOptions(changes).then -> imported
    imported = OmegaPac.Profiles.create(imported)
    OmegaPac.Profiles.updateRevision(imported)
    @addProfile(imported).then -> imported

  ###*
  # Export the rule list text of a profile (thin wrapper around omega-pac).
  # SwitchProfile/VirtualProfile: composed by OmegaPac.RuleList.Switchy.
  # RuleListProfile: its stored ruleList text.
  # @param {String} profileName The profile name.
  # @param {?{withResult: Boolean, useExclusive: Boolean, legacy: Boolean,
  #   date: Boolean|String, withMeta: Boolean}} opts Compose options.
  #   legacy: export Proxy Switchy! (.ssrl) format instead of Omega format.
  #   date: pass false to omit the "; Date:" comment (deterministic output).
  #   withMeta: (legacy only) resolve {text, skipped} instead of a string.
  # @returns {Promise<String>} The rule list text.
  ###
  exportRuleList: (profileName, opts) ->
    @log.method('Options#exportRuleList', this, arguments)
    opts = {} unless opts and typeof opts == 'object'
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    return Promise.reject new ProfileNotExistError(profileName) unless profile
    switch profile.profileType
      when 'SwitchProfile', 'VirtualProfile'
        try
          if opts.legacy
            legacy = OmegaPac.RuleList['Switchy'].composeLegacy({
              rules: profile.rules ? []
              defaultProfileName: profile.defaultProfileName
            }, opts)
            if opts.withMeta
              Promise.resolve(legacy)
            else
              Promise.resolve(legacy.text)
          else
            text = OmegaPac.RuleList['Switchy'].compose({
              rules: profile.rules ? []
              defaultProfileName: profile.defaultProfileName
            }, opts)
            if opts.withResult
              eol = '\r\n'
              info = '; Require: ZeroOmega >= 3.5.3' + eol
              if opts.date != false
                dateText = if typeof opts.date == 'string' then opts.date else new Date().toISOString()
                info += '; Date: ' + dateText + eol
              info += '; Usage: https://github.com/FelisCatus/SwitchyOmega/wiki/RuleListUsage' + eol
              text = text.replace(/^(\[SwitchyOmega Conditions\]\r?\n)/, (match) -> match + info)
            Promise.resolve(text)
        catch e
          Promise.reject(e)
      when 'RuleListProfile'
        Promise.resolve(String(profile.ruleList ? ''))
      else
        Promise.reject new Error('该代理类型不支持导出规则列表：' + profile.profileType)

  ###*
  # 把规则文本导入到 SwitchProfile（「自动切换规则集」导入）。
  # 支持三种文本格式（见 ui/rule-import.js 头部说明）：
  #   switchy    Switchy 行格式（*.example.com / host* / 条件类型前缀 / +目标列）
  #   autoproxy  AutoProxy（||domain^、|url|、@@ 例外、$ 选项忽略）
  #   omega      Omega JSON 规则数组
  # 校验：profile 必须存在且为 SwitchProfile；每条规则的目标代理必须存在
  # （显式目标列 > opts.defaultTarget > profile.defaultProfileName）。
  # 整批原子写入：严格模式（默认，strict != false）下任一非法行整批拒绝且不改
  # 任何状态；skip 模式（strict: false 或 onInvalid: 'skip'）跳过非法行并返回。
  # @param {String} profileName SwitchProfile 名称。
  # @param {{text: String, format?: String, mode?: String, strict?: Boolean,
  #   onInvalid?: String, defaultTarget?: String, limits?: {}}} opts
  #   mode: 'merge'（追加并跳过已有重复）或 'replace'（默认，整体替换规则）。
  # @returns {Promise<{added: Number, skipped: Number, duplicates: Number,
  #   errors: Array.<{line: Number, reason: String, code: String,
  #   message: String, source?: String}>}>}
  #   成功时额外带 mode / format / profileName / revision。
  #   错误为带 code/name/args 的 Error；严格模式拒绝时带 line/reason/errors。
  ###
  importSwitchRules: (profileName, opts = {}) ->
    @log.method('Options#importSwitchRules', this, arguments)
    try
      @_importSwitchRulesImpl(profileName, opts)
    catch e
      Promise.reject(e)

  _importSwitchRulesImpl: (profileName, opts = {}) ->
    opts = {text: opts} if typeof opts == 'string'
    opts ?= {}
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    unless profile
      throw makeCodedError('UNKNOWN_PROFILE',
        "Profile #{profileName} does not exist!", [profileName])
    unless profile.profileType == 'SwitchProfile' and Array.isArray(profile.rules)
      throw makeCodedError('NOT_SWITCH_PROFILE',
        "不是 SwitchProfile：#{profileName}", [profileName])

    mode = if opts.mode? then String(opts.mode) else 'replace'
    unless mode in ['merge', 'replace']
      throw makeCodedError('INVALID_IMPORT_MODE',
        "无效的导入模式：#{mode}（应为 merge 或 replace）", [mode])
    skipInvalid = opts.strict == false or opts.onInvalid == 'skip' or \
      opts.onError == 'skip'

    hasDefaultTarget = opts.defaultTarget? and String(opts.defaultTarget).trim() != ''
    defaultTarget = if hasDefaultTarget
      String(opts.defaultTarget).trim()
    else
      String(profile.defaultProfileName ? '')
    if hasDefaultTarget and not OmegaPac.Profiles.byName(defaultTarget, @_options)
      throw makeCodedError('RULE_UNKNOWN_TARGET',
        "目标代理不存在：#{defaultTarget}", [defaultTarget])
    # AutoProxy/GFWList 的 @@ 例外默认落到 exceptionTarget（未指定时与 defaultTarget
    # 相同，保持旧行为）；从 URL 导入时由 importRulesFromUrl 传 profile 的默认代理。
    hasExceptionTarget = opts.exceptionTarget? and String(opts.exceptionTarget).trim() != ''
    exceptionTarget = if hasExceptionTarget
      String(opts.exceptionTarget).trim()
    else
      defaultTarget
    if hasExceptionTarget and not OmegaPac.Profiles.byName(exceptionTarget, @_options)
      throw makeCodedError('RULE_UNKNOWN_TARGET',
        "目标代理不存在：#{exceptionTarget}", [exceptionTarget])

    validateTarget = (target) => !!OmegaPac.Profiles.byName(target, @_options)
    validateRule = (rule) =>
      built = @_buildSwitchCondition(rule.conditionType, rule.pattern)
      if built.error then built.error.message else null
    try
      parsed = RuleImport.parseRules(opts.text, {
        format: opts.format ? 'auto'
        defaultTarget: defaultTarget
        exceptionTarget: exceptionTarget
        limits: opts.limits
        validateTarget: validateTarget
        validateRule: validateRule
      })
    catch e
      throw e if e instanceof Error and e.code
      throw makeCodedError('RULE_INVALID_TEXT', String(e?.message ? e))

    errors = parsed.errors.slice()
    duplicates = parsed.duplicates.slice()
    accepted = []
    for normalized in parsed.rules
      built = @_buildSwitchCondition(normalized.conditionType, normalized.pattern)
      if built.error
        errors.push({
          line: 0, reason: 'invalid_condition', code: 'RULE_INVALID_LINE',
          message: built.error.message
        })
        continue
      stored =
        condition: built.condition
        profileName: normalized.targetName
      stored.note = normalized.note if normalized.note
      accepted.push(stored)

    # 严格模式：任一错误整批拒绝，尚未写入任何状态。
    if errors.length > 0 and not skipInvalid
      first = errors[0]
      code = first.code ? 'RULE_INVALID_LINE'
      if first.reason == 'line_too_long'
        code = 'RULE_LINE_TOO_LONG'
      message = "规则导入失败：第 #{first.line} 行 #{first.reason}（#{first.message}）"
      message += "；共 #{errors.length} 处错误" if errors.length > 1
      importError = makeCodedError(code, message, [first.line, first.reason])
      importError.line = first.line
      importError.reason = first.reason
      importError.errors = errors
      throw importError

    # 一整批全非法（skip 模式）时同样拒绝：不能用空结果清空现有规则。
    if accepted.length == 0
      noValid = makeCodedError('RULE_NO_VALID_RULES',
        "规则导入失败：没有可导入的有效规则（共 #{errors.length} 处错误）",
        [errors.length])
      noValid.errors = errors
      throw noValid

    existing = profile.rules
    if mode == 'merge'
      existingKeys = {}
      for storedRule in existing
        normalizedExisting = RuleImport.normalizeRuleInput(storedRule)
        if normalizedExisting.rule
          existingKeys[RuleImport.ruleKey(normalizedExisting.rule)] = true
      addedRules = []
      for stored in accepted
        normalizedNew = RuleImport.normalizeRuleInput(stored)
        key = RuleImport.ruleKey(normalizedNew.rule)
        if existingKeys[key]
          duplicates.push({
            line: 0
            conditionType: normalizedNew.rule.conditionType
            pattern: normalizedNew.rule.pattern
            targetName: normalizedNew.rule.targetName
          })
          continue
        existingKeys[key] = true
        addedRules.push(stored)
      newRules = existing.concat(addedRules)
    else
      addedRules = accepted
      newRules = accepted.slice()

    result =
      added: addedRules.length
      skipped: errors.length
      duplicates: duplicates.length
      errors: errors
      mode: mode
      format: parsed.format
      profileName: profile.name
      revision: profile.revision
      # 解析阶段统计：total=源规则候选数，parsed=成功转换为 Condition 的规则数，
      # unexpressible=源格式无法表达/非法而被逐条报告的规则数（不静默丢弃）。
      total: parsed.stats.total
      parsed: parsed.stats.accepted
      unexpressible: parsed.stats.skipped

    # merge 且没有任何新规则：不写存储、不推进 revision、不触发重算。
    if mode == 'merge' and addedRules.length == 0
      return Promise.resolve(result)

    # 不可变更新：先构造副本，全部校验通过后才写入，失败时原 profile 不变。
    updated = {}
    for own key, value of profile
      updated[key] = value
    updated.rules = newRules
    prevRevision = profile.revision
    OmegaPac.Profiles.updateRevision(updated)
    # 同一毫秒内连续导入也要保证 revision 严格递增（缓存键依赖它）。
    if OmegaPac.Revision.compare(updated.revision, prevRevision) <= 0
      stamp = Date.now() + 1
      while OmegaPac.Revision.compare(
          OmegaPac.Revision.fromTime(stamp), prevRevision) <= 0
        stamp++
      updated.revision = OmegaPac.Revision.fromTime(stamp)
    OmegaPac.Profiles.dropCache(profile)
    OmegaPac.Profiles.dropCache(updated)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = updated
    # _setOptions 写入存储；当前/被监视的 profile 变化会走 applyProfile 重算 PAC。
    @_setOptions(changes).then =>
      result.revision = updated.revision
      result

  ###*
  # 从 https 仓库地址导入规则集（如 jsDelivr 上的 gfwlist.txt）。
  # 仅允许 https；GET、credentials omit、手动跟随重定向（≤5 跳，且不向非 https
  # 转发）、总超时 15s、正文 ≤10MiB。内容自动识别：
  #   GFWList Base64（解码后为 [AutoProxy] 头）→ 解码并按 AutoProxy 转换；
  #   明文 AutoProxy → HostWildcard / UrlWildcard / UrlRegex / Keyword 规则；
  #   Switchy 文本 / Omega JSON → 原样交给 importSwitchRules 的解析器。
  # 转换后的规则与引用校验完全复用 _importSwitchRulesImpl（原子写入、revision 递增）。
  # 默认容错：无法表达的源规则逐条记入 errors，并汇总到 skipped/unexpressible；
  # 传 strict:true 则沿用严格模式整批拒绝。@@ 例外默认指向 profile 的默认代理
  # （可用 exceptionTarget 覆盖），普通规则指向 opts.defaultTarget，未指定时回落
  # profile.defaultProfileName。
  # @param {String} profileName 目标 SwitchProfile。
  # @param {String} url https:// 规则集地址。
  # @param {Object} [opts] mode/defaultTarget/exceptionTarget/strict/onInvalid/onError/
  #   limits，以及 fetchImpl/timeoutMs/maxBytes/maxRedirects（测试可注入）。
  # @returns {Promise<{added, skipped, duplicates, errors, total, parsed,
  #   unexpressible, mode, format, sourceFormat, decoded, encoding, url,
  #   requestedUrl, redirects, bytes, defaultTarget, exceptionTarget?, ...}>}
  #   失败时 reject 带 code/name 的 Error：INVALID_URL / UNSUPPORTED_PROTOCOL /
  #   TOO_MANY_REDIRECTS / REDIRECT_ERROR / TIMEOUT / TOO_LARGE / HTTP_ERROR /
  #   NETWORK / EMPTY / PARSE_ERROR（causeCode 保留原始解析错误码），以及
  #   UNKNOWN_PROFILE / NOT_SWITCH_PROFILE / RULE_UNKNOWN_TARGET 等引用错误。
  ###
  importRulesFromUrl: (profileName, url, opts = {}) ->
    @log.method('Options#importRulesFromUrl', this, arguments)
    try
      @_importRulesFromUrlImpl(profileName, url, opts)
    catch e
      Promise.reject(e)

  _importRulesFromUrlImpl: (profileName, url, opts = {}) ->
    opts = {} unless opts? and typeof opts == 'object'
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    unless profile
      throw makeCodedError('UNKNOWN_PROFILE',
        "Profile #{profileName} does not exist!", [profileName])
    unless profile.profileType == 'SwitchProfile' and Array.isArray(profile.rules)
      throw makeCodedError('NOT_SWITCH_PROFILE',
        "不是 SwitchProfile：#{profileName}", [profileName])

    fetchOpts = {}
    for key in ['fetchImpl', 'fetch', 'timeoutMs', 'maxBytes', 'maxRedirects',
        'AbortController']
      fetchOpts[key] = opts[key] if opts[key]?

    RuleImport.fetchRuleText(url, fetchOpts).then((fetched) =>
      classified = RuleImport.classifyRuleContent(fetched.text)
      profileDefault = String(profile.defaultProfileName ? '')
      defaultTarget = if opts.defaultTarget? and \
          String(opts.defaultTarget).trim() != ''
        String(opts.defaultTarget).trim()
      else
        profileDefault
      # AutoProxy/GFWList 的 @@ 例外：显式 exceptionTarget > profile 默认代理；
      # profile 没有默认代理时回落到 defaultTarget（与旧 importSwitchRules 一致）。
      exceptionTarget = null
      if classified.format == 'autoproxy'
        exceptionTarget = if opts.exceptionTarget? and \
            String(opts.exceptionTarget).trim() != ''
          String(opts.exceptionTarget).trim()
        else
          profileDefault
        exceptionTarget = defaultTarget if exceptionTarget == ''
      limits = {}
      if opts.limits? and typeof opts.limits == 'object'
        for own k, v of opts.limits
          limits[k] = v
      limits.maxRules ?= RuleImport.URL_MAX_RULES
      limits.maxTextLength ?= RuleImport.MAX_DOWNLOAD_BYTES
      payload =
        text: classified.text
        format: classified.format
        mode: if opts.mode? then opts.mode else 'replace'
        limits: limits
      payload.defaultTarget = defaultTarget if opts.defaultTarget?
      payload.exceptionTarget = exceptionTarget if exceptionTarget?
      # URL 导入默认容错：远端列表常含本扩展无法表达的规则，逐条报告而不是整批失败。
      # 调用方显式指定 strict/onInvalid/onError 时沿用 importSwitchRules 的原有语义。
      if opts.strict?
        payload.strict = opts.strict
      else unless opts.onInvalid? or opts.onError?
        payload.strict = false
      payload.onInvalid = opts.onInvalid if opts.onInvalid?
      payload.onError = opts.onError if opts.onError?

      @_importSwitchRulesImpl(profileName, payload).then((result) =>
        result.url = fetched.url
        result.requestedUrl = fetched.requestedUrl
        result.redirects = fetched.redirects
        result.bytes = fetched.bytes
        result.contentType = fetched.contentType
        result.decoded = classified.decoded
        result.encoding = classified.encoding
        result.sourceFormat = classified.sourceFormat
        result.defaultTarget = defaultTarget
        result.exceptionTarget = exceptionTarget if exceptionTarget?
        result
      )
    ).then(null, (err) =>
      throw @_normalizeRuleUrlImportError(err)
    )

  # 下载/内容识别错误（INVALID_URL…PARSE_ERROR）原样透传；importSwitchRules 的
  # 解析类 RULE_* 错误统一映射为 PARSE_ERROR（causeCode 保留细节，errors/line 保留），
  # 引用校验错误 RULE_UNKNOWN_TARGET 等保持原码。
  _normalizeRuleUrlImportError: (err) ->
    return err unless err? and typeof err.code == 'string'
    code = err.code
    return err unless code.indexOf('RULE_') == 0
    return err if code == 'RULE_UNKNOWN_TARGET'
    mapped = if code == 'RULE_EMPTY' then 'EMPTY' else 'PARSE_ERROR'
    wrapped = makeCodedError(mapped, err.message, [code])
    wrapped.causeCode = code
    wrapped.cause = err
    for key in ['line', 'reason', 'errors']
      wrapped[key] = err[key] if err[key]?
    wrapped

  ###*
  # 把 SwitchProfile 的当前规则导出为可再次导入的文本。
  # 仅接受 SwitchProfile（与 importSwitchRules 对称）。
  # @param {String} profileName SwitchProfile 名称。
  # @param {{format?: String, defaultTarget?: String}} opts
  #   format: 'switchy'（默认，全 12 种条件可往返）/ 'autoproxy' /
  #   'omega'（JSON 规则数组）。AutoProxy 只能导出目标为 defaultTarget
  #   的规则且部分高级条件不可表达，不可表达的规则计入 skipped/errors。
  # @returns {Promise<{text: String, format: String, count: Number,
  #   skipped: Number, errors: Array, profileName: String,
  #   defaultTarget: String}>}
  ###
  exportSwitchRules: (profileName, opts = {}) ->
    @log.method('Options#exportSwitchRules', this, arguments)
    try
      opts = {} unless opts?
      profile = OmegaPac.Profiles.byName(profileName, @_options)
      unless profile
        throw makeCodedError('UNKNOWN_PROFILE',
          "Profile #{profileName} does not exist!", [profileName])
      unless profile.profileType == 'SwitchProfile' and Array.isArray(profile.rules)
        throw makeCodedError('NOT_SWITCH_PROFILE',
          "不是 SwitchProfile：#{profileName}", [profileName])
      defaultTarget = if opts.defaultTarget?
        String(opts.defaultTarget).trim()
      else
        String(profile.defaultProfileName ? '')
      if opts.defaultTarget? and defaultTarget != '' and \
          not OmegaPac.Profiles.byName(defaultTarget, @_options)
        throw makeCodedError('RULE_UNKNOWN_TARGET',
          "目标代理不存在：#{defaultTarget}", [defaultTarget])
      exported = RuleImport.exportRules(profile.rules, {
        format: opts.format ? 'switchy'
        defaultTarget: defaultTarget
        limits: opts.limits
      })
      Promise.resolve({
        text: exported.text
        format: exported.format
        count: exported.count
        skipped: exported.skipped
        errors: exported.errors
        profileName: profile.name
        defaultTarget: defaultTarget
      })
    catch e
      Promise.reject(e)

  ###*
  # Delete a profile. Built-in profiles cannot be deleted.
  # Site proxy rules referencing it are removed as well so no rule is left
  # pointing at a profile that no longer exists.
  # @param {String} name The profile name.
  # @returns {Promise<{removedRules: Number}>} How many rules were dropped.
  ###
  deleteProfile: (name) ->
    @log.method('Options#deleteProfile', this, arguments)
    profile = OmegaPac.Profiles.byName(name, @_options)
    return Promise.reject(new Options.ProfileNotExistError(name)) unless profile
    key = OmegaPac.Profiles.nameAsKey(name)
    if OmegaPac.Profiles.builtinProfiles[key]
      return Promise.reject(new Error('内置代理不可删除：' + name))
    if @_currentProfileName == name
      return Promise.reject(
        new Error('这是当前正在使用的代理，请先切换到其他代理再删除'))
    # Any profile that (directly or transitively) depends on this one blocks the
    # deletion. Startup / quick-switch / temp rules / site rules are not
    # profile-to-profile references: they are cleaned up below instead.
    referrers = OmegaPac.Profiles.referencedBySet(name, @_options)
    names = []
    for own refKey, refName of referrers
      continue if refKey == key or refName == name
      refLabel = if typeof refName == 'string' and refName.length then refName else String(refKey).replace(/^\+/, '')
      names.push refLabel unless refLabel == name
    names.sort()
    if names.length > 0
      return Promise.reject makeCodedError('PROFILE_REFERENCED',
        names.join(', '), [name, names])
    rules = @getSiteProxyRules()
    remaining = rules.filter (rule) -> rule.profileName != name
    removedRules = rules.length - remaining.length
    changes = {}
    changes[key] = undefined
    changes['siteProxyRules'] = remaining if removedRules > 0

    # Startup profile: clear when it points to the deleted profile.
    clearedStartup = false
    if @_options['-startupProfileName'] == name
      changes['-startupProfileName'] = ''
      clearedStartup = true

    # Quick switch list: drop every occurrence of the deleted profile.
    clearedQuickSwitch = false
    rawQuick = @_options['-quickSwitchProfiles']
    if Array.isArray(rawQuick)
      filteredQuick = (item for item in rawQuick when item != name)
      if filteredQuick.length != rawQuick.length
        changes['-quickSwitchProfiles'] = filteredQuick
        clearedQuickSwitch = true

    # Temp rules: remove rules pointing at the profile and drop their maps.
    removedTempRules = 0
    tempChanged = false
    if @_tempProfile? and Array.isArray(@_tempProfile.rules)
      keptRules = []
      for rule in @_tempProfile.rules
        if rule?.profileName == name
          removedTempRules++
        else
          keptRules.push rule
      if removedTempRules > 0
        @_tempProfile.rules = keptRules
        tempChanged = true
    if @_tempProfileRulesByProfile? and Object::hasOwnProperty.call(@_tempProfileRulesByProfile, key)
      delete @_tempProfileRulesByProfile[key]
      tempChanged = true
    if @_tempProfileRules?
      staleDomains = []
      for own domain, rule of @_tempProfileRules
        staleDomains.push domain if rule?.profileName == name
      for domain in staleDomains
        delete @_tempProfileRules[domain]
        tempChanged = true
    OmegaPac.Profiles.updateRevision(@_tempProfile) if tempChanged and @_tempProfile?

    @_setOptions(changes).then ->
      removed: name
      removedRules: removedRules
      removedSiteRules: removedRules
      removedTempRules: removedTempRules
      clearedStartup: clearedStartup
      clearedQuickSwitch: clearedQuickSwitch

  ###*
  # Get the matching results of a request
  # @param {{}} request The request to test
  # @returns {Promise<{profile: {}, results: {}[]}>} The last matched profile
  # and the matching details
  ###
  matchProfile: (request) ->
    if not @_currentProfileName
      return Promise.resolve({profile: @_externalProfile, results: []})
    results = []
    profile =
      if @_tempProfileActive
        @_tempProfile
      else
        OmegaPac.Profiles.byName(@_currentProfileName, @_options)
    while profile
      lastProfile = profile
      result = OmegaPac.Profiles.match(profile, request)
      break unless result?
      results.push(result)
      if Array.isArray(result)
        next = result[0]
      else if result.profileName
        next = OmegaPac.Profiles.nameAsKey(result.profileName)
      else
        break
      profile = OmegaPac.Profiles.byKey(next, @_options)
    Promise.resolve(profile: lastProfile, results: results)

  ###*
  # Notify Options that the proxy settings are set externally.
  # @param {{}} profile The external profile
  # @param {?{}} args Extra arguments
  # @param {boolean=false} args.noRevert If true, do not revert changes.
  # @param {boolean=false} args.internal If true, treat the profile change as
  # caused by the options itself instead of external reasons.
  # @returns {Promise} A promise which is fulfilled when the profile is set
  ###
  setExternalProfile: (profile, args) ->
    if @_options['-revertProxyChanges'] and not @_isSystem
      if profile.name != @_currentProfileName and @_currentProfileName
        if not args?.noRevert
          @applyProfile(@_revertToProfileName)
          @_revertToProfileName = null
          return
        else
          @_revertToProfileName ?= @_currentProfileName
    p = OmegaPac.Profiles.byName(profile.name, @_options)
    if p
      if args?.internal
        @applyProfile(p.name, {proxy: false})
      else
        @applyProfile(p.name,
          {proxy: false, system: @_isSystem, reason: 'external'})
    else
      @_currentProfileName = null
      @_externalProfile = profile
      profile.color ?= '#49afcd'
      @_state.set({
        'currentProfileName': ''
        'externalProfile': profile
        'validResultProfiles': []
        'currentProfileCanAddRule': false
      })
      @currentProfileChanged('external')
      return

  ###*
  # Switch options syncing on and off.
  # @param {boolean} enabled Whether to enable syncing
  # @param {?{}} args Extra arguments
  # @param {boolean=false} args.force If true, overwrite options when conflict
  # @returns {Promise} A promise which is fulfilled when the syncing is switched
  ###
  setOptionsSync: (enabled, args = {}) ->
    @log.method('Options#setOptionsSync', this, arguments)
    if not @sync?
      return Promise.reject(new Error('Options syncing is unsupported.'))
    @_state.get({
      'syncOptions': '', lastGistCommit: ''
    }).then ({syncOptions, lastGistCommit}) =>
      if not enabled
        if syncOptions == 'sync'
          @_state.set({'syncOptions': 'disabled'})
        @sync.enabled = false
        @_syncWatchStop?()
        @_syncWatchStop = null
        @sync.destroy()
        return

      if syncOptions == 'conflict'
        if not args.force
          return Promise.reject(new Error(
            'Syncing not enabled due to conflict. Retry with force to overwrite
            local options and enable syncing.'))
      return if syncOptions == 'sync'
      { gistId, gistToken, username } = args
      syncBackendType = args.syncBackendType or 'gist'
      @sync.init({
        gistId, gistToken, username, syncBackendType, withRemoteData: true
      }).then( ({
        options: remoteOptions, lastGistCommit: remoteLastGistCommit
      }) =>
        @_state.set({
          'syncOptions': 'sync'
          'syncBackendType': syncBackendType
          'gistId': gistId
          'gistToken': gistToken
          'syncUsername': username || ''
        }).then =>
          if syncOptions == 'conflict'
            # Try to re-init options from sync.
            @sync.enabled = false
            @_watchStop?()
            @_watchStop = null
            @_storage.remove().then( =>
              if remoteOptions
                console.log('flush data')
                @sync.flush({data: remoteOptions})
            ).then =>
              @sync.enabled = true
              @init().then( =>
                if remoteOptions
                  if remoteOptions['-startupProfileName']
                    console.log('apply startup')
                    @applyProfile(remoteOptions['-startupProfileName'])
                if args.useBuiltInSync
                  @sync.toggleBuiltInSync(true)
                else
                  @sync.toggleBuiltInSync(false)
              ).then( =>
                @updateProfile()
              )
          else
            if remoteOptions?.schemaVersion
              @sync.flush({data: remoteOptions}).then( =>
                @sync.enabled = false
                @_state.set({'syncOptions': 'conflict'})
                return
              )
            else
              @sync.enabled = true
              @_syncWatchStop?()
              @sync.requestPush(@_options)
              @_syncWatchStop =
                @sync.watchAndPull(@_storage, @updateProfile.bind(this))
              if args.useBuiltInSync
                @sync.toggleBuiltInSync(true)
              else
                @sync.toggleBuiltInSync(false)
              return
      )

  ###*
  # Clear the sync storage, resetting syncing state to pristine.
  # @returns {Promise} A promise which is fulfilled when the syncing is reset.
  ###
  resetOptionsSync: (args) ->
    @log.method('Options#resetOptionsSync', this, arguments)
    if not @sync?
      return Promise.reject(new Error('Options syncing is unsupported.'))
    @sync.enabled = false
    @_syncWatchStop?()
    @_syncWatchStop = null
    @_state.set({
      'syncOptions': 'conflict'
      'gistId': args.gistId
      'gistToken': args.gistToken
      'syncUsername': args.username || ''
      'syncBackendType': args.syncBackendType || ''
    }).then( =>
      @sync.init(args)
    ).then( =>
      @sync.storage.remove()
    ).then( =>
      @_state.set({'syncOptions': 'pristine'})
    )

  checkOptionsSyncChange: ->
    if @sync and @sync.enabled
      @sync.checkChange()

module.exports = Options
Options.SITE_LOCATION_ERROR_CODES = SITE_LOCATION_ERROR_CODES
