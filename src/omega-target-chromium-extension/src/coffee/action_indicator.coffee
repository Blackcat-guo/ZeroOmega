# P1-X01：跨域 badge / title / icon 单一状态机。
#
# 四通道所有权（docs/FEATURE_PLAN_FULL.md §4.2）：
#   setIcon               ZeroOmega 独占（GeoSpoof 不改图标）
#   badgeText             ZeroOmega 独占（GeoSpoof 永不写文本）
#   badgeBackgroundColor  GeoSpoof 仅当 geoSpoof.enabled === true 时独占；总关回落 ZeroOmega
#   setTitle              ZeroOmega 主标题 + '\n' + GeoSpoof 状态行（总关不追加）
#
# 本模块分两层：
#   1. 纯函数 composeIndicator / geoLine 等：便于表驱动单测；
#   2. ActionIndicator 协调器 + applyIndicator：唯一允许调用
#      chrome.action.setBadgeText / setBadgeBackgroundColor / setTitle / setIcon
#      的地方，所有旧调用点（tabs / options / external_api / background）都改道到这里。

GEO_COLORS =
  confirmed: '#34c759'
  outOfScope: '#5b7083'
  unconfirmed: '#ff9500'

ERROR_COLOR = '#f0ad4e'

MAX_PATTERN_LENGTH = 2048
MAX_HOST_LENGTH = 253
MAX_LABEL_LENGTH = 63

# 与 ui/geospoof-content.js 保持一致的受限 URL 前缀 / 受限域（GEO §3.1.5）。
# 后台只用它们决定 badge 颜色（灰蓝＝出范围）；真正是否注入仍以内容脚本为准。
RESTRICTED_URL_PREFIXES = [
  'about:', 'moz-extension:', 'chrome:', 'chrome-extension:', 'chrome-search:'
  'chrome-untrusted:', 'chrome-devtools:', 'devtools:', 'edge:', 'edge-extension:'
  'resource:', 'view-source:', 'data:', 'blob:', 'filesystem:', 'javascript:'
  'file:', 'safari-extension:', 'opera:', 'brave:', 'vivaldi:'
]

RESTRICTED_HOSTS = [
  'addons.mozilla.org', 'accounts.firefox.com', 'support.mozilla.org'
  'chrome.google.com', 'chromewebstore.google.com'
  'microsoftedge.microsoft.com', 'addons.opera.com'
]

normalizeGeoStatus = (status) ->
  return status if status is 'confirmed' or status is 'outOfScope'
  'unconfirmed'

pad2 = (n) ->
  if n < 10 then '0' + n else '' + n

# tzOffset 单位为小时，正数向东（UTC+8 即 8；+5.5 即 UTC+5:30）。
formatUtcOffset = (hours) ->
  total = Number(hours)
  total = 0 unless isFinite(total)
  total = Math.round(total * 60)
  sign = if total < 0 then '-' else '+'
  abs = Math.abs(total)
  hh = Math.floor(abs / 60)
  mm = abs % 60
  if mm then "UTC#{sign}#{hh}:#{pad2(mm)}" else "UTC#{sign}#{hh}"

formatCoordinate = (value) ->
  n = Number(value)
  return '' unless isFinite(n)
  n.toFixed(6)

# 生效时的「地点」：label 优先（P1-GEO-11 透传），否则用 ≥6 位小数的坐标。
geoPlace = (geo) ->
  label = geo?.label
  if typeof label is 'string' and label.trim()
    return label.trim()
  lat = formatCoordinate(geo?.lat)
  lng = formatCoordinate(geo?.lng)
  if lat and lng then "#{lat}, #{lng}" else ''

# hover title 的 GeoSpoof 状态行；总关（enabled !== true）返回 null（不追加）。
geoLine = (geo) ->
  return null unless geo?.enabled is true
  switch normalizeGeoStatus(geo.status)
    when 'confirmed'
      place = geoPlace(geo)
      tz = formatUtcOffset(geo.tzOffset)
      what = if place then "#{place} · #{tz}" else tz
      "GeoSpoof：生效（#{what}）"
    when 'outOfScope'
      'GeoSpoof：不在作用范围'
    else
      'GeoSpoof：注入未确认'

# 纯函数：{proxy, geo, tab} -> {icon, text, color, title}
#   proxy.badge       全局代理异常 badge {text, color, title}（setBadge 写入）
#   proxy.errorCount  该 tab 请求失败计数
#   proxy.inspect     检查态 {text:'#', color, title}
#   proxy.badgeText   结果 profile 名（-showResultProfileOnActionBadgeText 开启时由 actionForUrl 产出）
#   proxy.title/icon/color  主标题 / 图标 / ZeroOmega 颜色回落
#   geo               {enabled, status: confirmed|outOfScope|unconfirmed, label, lat, lng, tzOffset}
composeIndicator = (state = {}) ->
  proxy = state.proxy ? {}
  geo = state.geo ? {}
  badge = proxy.badge or null
  inspect = proxy.inspect or null
  errorCount = Number(proxy.errorCount)
  errorCount = 0 unless isFinite(errorCount) and errorCount > 0

  # badgeText：ZeroOmega 独占，优先级 ① 代理不可控 → ② 错误计数 → ③ 检查态 → ④ 结果名 → ⑤ 空串
  text = ''
  zeroColor = null
  if badge and badge.text? and String(badge.text) isnt ''
    text = String(badge.text)
    zeroColor = badge.color ? null
  else if errorCount > 0
    text = String(errorCount)
    zeroColor = proxy.errorColor ? ERROR_COLOR
  else if inspect and inspect.text? and String(inspect.text) isnt ''
    text = String(inspect.text)
    zeroColor = inspect.color ? null
  else if proxy.badgeText? and String(proxy.badgeText) isnt ''
    text = String(proxy.badgeText).substring(0, 4)
    zeroColor = proxy.color ? null

  # badgeBackgroundColor：GeoSpoof 总开时独占三态；总关回落 ZeroOmega 既有颜色
  geoOn = geo.enabled is true
  color = if geoOn then GEO_COLORS[normalizeGeoStatus(geo.status)] else zeroColor

  proxyTitle = if inspect?.title? and String(inspect.title) isnt ''
    String(inspect.title)
  else if proxy.title?
    String(proxy.title)
  else
    ''
  line = geoLine(geo)
  title = proxyTitle
  if line
    title = if proxyTitle then proxyTitle + '\n' + line else line

  icon: proxy.icon ? null
  text: text
  color: color
  title: title

# 唯一的 action 写入器。未提供（null）的通道不写：color=null → 保持 Chrome 默认；
# title 为空串 → 不写（避免把 manifest 的 default_title 清掉）。
applyIndicator = (actionApi, indicator, tabId, opts = {}) ->
  return unless actionApi? and indicator?
  scoped = (params) ->
    params.tabId = tabId if tabId?
    params

  # 返回是否成功派发（setIcon 失败时按 19/38 兜底重试）。
  set = (name, params) ->
    return false unless typeof actionApi[name] is 'function'
    try
      ret = actionApi[name](params, opts.ignoreError)
      if ret? and typeof ret.catch is 'function'
        ret.catch(->)
      true
    catch e
      false

  if indicator.icon?
    params = scoped({imageData: indicator.icon})
    ok = set('setIcon', params)
    unless ok
      try
        params.imageData = {19: indicator.icon[19], 38: indicator.icon[38]}
        set('setIcon', params)
      catch e
        # 老版本 Chrome 对新图标尺寸可能 panic：忽略
  if indicator.text?
    set('setBadgeText', scoped({text: indicator.text}))
  if indicator.color?
    set('setBadgeBackgroundColor', scoped({color: indicator.color}))
  if indicator.title? and indicator.title isnt ''
    set('setTitle', scoped({title: indicator.title}))
  return indicator

# ======================= 范围判定（仅用于 badge 颜色分类） =======================

normalizeTargetHost = (host) ->
  return '' unless typeof host is 'string'
  h = host.trim()
  return '' unless h
  return h.toLowerCase() if h.indexOf(':') >= 0 or /[\[\]]/.test(h)
  try
    h = h.normalize('NFC').toLowerCase()
  catch e
    h = h.toLowerCase()
  h = h.replace(/\.$/, '')
  if /[^\x00-\x7f]/.test(h)
    try
      h = new URL('http://' + h + '/').hostname.replace(/\.$/, '')
    catch e
      return ''
  h

isRestrictedGeoUrl = (url) ->
  return true unless typeof url is 'string'
  s = url.trim()
  return true unless s
  lower = s.toLowerCase()
  for prefix in RESTRICTED_URL_PREFIXES
    return true if lower.indexOf(prefix) is 0
  u = null
  try
    u = new URL(s)
  catch e
    return true
  return true unless u
  return true unless u.protocol is 'http:' or u.protocol is 'https:'
  host = normalizeTargetHost(u.hostname)
  return true unless host
  for r in RESTRICTED_HOSTS
    return true if host is r
    return true if host.length > r.length and host.slice(-(r.length + 1)) is '.' + r
  false

pathToRegExp = (path) ->
  out = ''
  for i in [0...path.length]
    ch = path.charAt(i)
    if ch is '*'
      out += '.*'
    else if '\\^$.*+?()[]{}|/'.indexOf(ch) >= 0
      out += '\\' + ch
    else
      out += ch
  try
    new RegExp('^' + out + '$')
  catch e
    null

# 与 ui/geospoof-content.js 的 hostMatches 同语义的紧凑实现（Filters 作用范围子集：
# `*`、scheme、=host、*.host、裸域、:port、/path、IDN）。非法模式返回 false。
geoHostMatches = (pattern, url) ->
  return false unless typeof pattern is 'string'
  text = pattern.trim()
  return false unless text
  return false if text.length > MAX_PATTERN_LENGTH
  return false if /[\s\u0000-\u001f]/.test(text)
  return false if /[?#]/.test(text)
  return false if /[\^$()\[\]{}|\\]/.test(text)
  return false unless typeof url is 'string'
  target = null
  try
    target = new URL(url.trim())
  catch e
    return false
  return false unless target
  targetHost = normalizeTargetHost(target.hostname)
  return false unless targetHost
  targetProtocol = target.protocol.toLowerCase()
  return false unless targetProtocol is 'http:' or targetProtocol is 'https:'

  scheme = ''
  rest = text
  schemeMatch = /^(\*|https?):\/\//i.exec(text)
  if schemeMatch
    scheme = schemeMatch[1].toLowerCase()
    rest = text.slice(schemeMatch[0].length)
  else if text.indexOf('://') >= 0
    return false

  path = ''
  slash = rest.indexOf('/')
  if slash >= 0
    path = rest.slice(slash)
    rest = rest.slice(0, slash)

  hostPort = rest
  return false unless hostPort
  port = ''
  colon = hostPort.lastIndexOf(':')
  if colon >= 0
    return false if hostPort.indexOf(':') isnt colon
    portStr = hostPort.slice(colon + 1)
    hostPort = hostPort.slice(0, colon)
    return false unless /^[0-9]{1,5}$/.test(portStr)
    portNum = parseInt(portStr, 10)
    return false unless portNum >= 1 and portNum <= 65535
    port = String(portNum)
  return false unless hostPort
  return false if hostPort.indexOf('[') >= 0 or hostPort.indexOf(']') >= 0

  host = hostPort
  try
    host = host.normalize('NFC').toLowerCase()
  catch e
    host = host.toLowerCase()
  host = host.replace(/\.$/, '')

  hostKind = 'domain'
  base = ''
  if host is '*'
    hostKind = 'any'
  else
    if host.indexOf('*') >= 0
      if host.slice(0, 2) is '*.'
        host = host.slice(2)
        hostKind = 'wildcard'
      else
        return false
      return false unless host
      return false if host.indexOf('*') >= 0
    else if host.charAt(0) is '='
      host = host.slice(1)
      hostKind = 'exact'
      return false unless host
      return false if host.indexOf('*') >= 0
    else
      return false if host.indexOf('*') >= 0
      hostKind = 'domain'
    base = host
    if /[^\x00-\x7f]/.test(base)
      try
        base = new URL('http://' + base + '/').hostname.replace(/\.$/, '')
      catch e
        return false
      return false unless base
    return false if base.length > MAX_HOST_LENGTH
    for label in base.split('.')
      return false unless label.length
      return false if label.length > MAX_LABEL_LENGTH
      return false unless /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)

  # 协议：缺省只允许 http/https；`*` 任意；显式 scheme 精确
  if scheme is '*'
    ok = true
  else if scheme is ''
    ok = targetProtocol is 'http:' or targetProtocol is 'https:'
  else
    ok = targetProtocol is scheme + ':'
  return false unless ok

  # 主机
  if hostKind is 'any'
    return false unless targetHost
  else if hostKind is 'exact'
    return false unless targetHost is base
  else if hostKind is 'wildcard'
    return false unless targetHost.length > base.length + 1 and
      targetHost.slice(-(base.length + 1)) is '.' + base
  else
    return false unless targetHost is base or
      (targetHost.length > base.length and targetHost.slice(-(base.length + 1)) is '.' + base)

  # 端口
  if port
    eff = target.port
    if not eff
      eff = if targetProtocol is 'http:' then '80'
      else if targetProtocol is 'https:' then '443'
      else ''
    return false unless eff is port

  # 路径
  if path
    re = pathToRegExp(path)
    return false unless re and re.test(target.pathname or '/')

  true

# Filters 作用范围（allowlist / denylist）；未配置或非法值按「在范围内」处理（与内容脚本一致）。
geoFiltersInScope = (geo, url) ->
  mode = geo?.scopeMode
  return true unless mode is 'allowlist' or mode is 'denylist'
  list = if Array.isArray(geo?.scopeList) then geo.scopeList else []
  hit = false
  for pat in list
    if geoHostMatches(pat, url)
      hit = true
      break
  if mode is 'allowlist' then hit else not hit

# ======================= 协调器（状态 + 应用） =======================

class ActionIndicator
  constructor: (actionApi = globalThis.chrome?.action, opts = {}) ->
    @actionApi = actionApi
    @ignoreError = opts.ignoreError ? (-> globalThis.chrome?.runtime?.lastError)
    @_tabs = {}
    @_geoPainted = {}
    @_global = {title: '', icon: null, badge: null}
    @_geoConfig = null
    @debug = false

  _tab: (tabId) ->
    @_tabs[tabId] ?= {
      url: null
      title: null
      icon: undefined
      badgeText: ''
      inspect: null
      errorCount: 0
      injected: false
      label: ''
      siteLocationId: ''
    }

  _geoStatusFor: (tabId) ->
    geo = @_geoConfig
    return null unless geo? and geo.enabled is true
    st = @_tab(tabId)
    return 'unconfirmed' unless st.url
    return 'outOfScope' if isRestrictedGeoUrl(st.url)
    return 'outOfScope' unless geoFiltersInScope(geo, st.url)
    return 'confirmed' if st.injected
    'unconfirmed'

  _geoSnapshot: (tabId) ->
    geo = @_geoConfig
    return null unless geo? and geo.enabled is true
    st = @_tab(tabId)
    status = @_geoStatusFor(tabId)
    {
      enabled: true
      status: status
      label: if status is 'confirmed' then (st.label or '') else ''
      lat: geo.lat
      lng: geo.lng
      tzOffset: geo.tzOffset
    }

  # 单个 tab 的合成并应用。
  paint: (tabId) ->
    return null unless @actionApi?
    st = @_tab(tabId)
    proxy =
      badge: @_global.badge
      errorCount: st.errorCount
      inspect: st.inspect
      badgeText: st.badgeText
      color: null
      title: if st.inspect?.title then st.inspect.title else (st.title ? @_global.title)
      icon: if st.icon isnt undefined then st.icon else @_global.icon
    geoSnap = @_geoSnapshot(tabId)
    result = composeIndicator({proxy: proxy, geo: geoSnap, tab: {id: tabId, url: st.url}})
    if geoSnap? and geoSnap.enabled is true
      @_geoPainted[tabId] = true
    else if @_geoPainted[tabId]
      # GeoSpoof 曾接管该 tab 的背景色；总关后若 ZeroOmega 自己没有颜色可回落，
      # 必须显式写回 Chrome 默认的透明底色，否则会残留最后一帧 GeoSpoof 三色。
      result.color = [0, 0, 0, 0] unless result.color?
      delete @_geoPainted[tabId]
    applyIndicator(@actionApi, result, tabId, {ignoreError: @ignoreError})
    result

  paintAll: ->
    for own key of @_tabs
      continue unless Object::hasOwnProperty.call(@_tabs, key)
      @paint(if /^[0-9]+$/.test(key) then Number(key) else key)
    return

  # 全局（无 tabId）的 ZeroOmega 回落：不叠加 GeoSpoof 颜色 / 状态行（逐 tab 合成才带）。
  _paintGlobal: ->
    return null unless @actionApi?
    badge = @_global.badge
    proxy =
      badge: badge
      errorCount: 0
      inspect: null
      badgeText: ''
      color: null
      title: if badge?.title then badge.title else @_global.title
      icon: @_global.icon
    result = composeIndicator({proxy: proxy, geo: null})
    applyIndicator(@actionApi, result, null, {ignoreError: @ignoreError})
    result

  setGlobal: (info = {}) ->
    @_global.title = info.title if info.title?
    @_global.icon = info.icon if info.icon isnt undefined
    @_paintGlobal()

  setProxyBadge: (badge) ->
    @_global.badge = if badge? then {
      text: if badge.text? then String(badge.text) else ''
      color: badge.color ? null
      title: badge.title ? null
    } else null
    @_paintGlobal()
    @paintAll()

  _clearSession: (tabId) ->
    try
      session = globalThis.chrome?.storage?.session
      if session?.remove?
        p = session.remove([@_sessionKey(tabId)])
        p.catch(->) if p? and typeof p.catch is 'function'
    catch e
      # session storage 不可用时只保留内存态
    return

  # info.reset === true：真实导航/刷新开始（tabs.onUpdated status 'loading'），
  # 旧的注入回执不再代表新文档，回到「注入未确认」等待新回执。
  setTab: (tabId, info = {}) ->
    st = @_tab(tabId)
    if info.url?
      if info.reset is true and st.injected
        st.injected = false
        st.label = ''
        st.siteLocationId = ''
        @_clearSession(tabId)
      st.url = info.url
    st

  # processTab 拿到 actionForUrl 结果后调用：更新主标题 / 图标 / 结果名 badgeText 并重绘。
  setTabAction: (tabId, action = {}) ->
    st = @_tab(tabId)
    st.title = action.title if action.title?
    st.icon = action.icon if Object::hasOwnProperty.call(action, 'icon')
    if action.badgeText?
      st.badgeText = if action.badgeText then String(action.badgeText).substring(0, 4) else ''
    @paint(tabId)

  # actionForUrl 返回 null：只回退图标与结果文本（沿用旧行为：清图标 + 空 badgeText）。
  clearTabAction: (tabId) ->
    st = @_tab(tabId)
    st.icon = undefined
    st.badgeText = ''
    st.inspect = null
    @paint(tabId)

  setInspect: (tabId, info = {}) ->
    st = @_tab(tabId)
    st.inspect = {
      text: info.text ? '#'
      color: info.color ? null
      title: info.title ? null
    }
    @paint(tabId)

  clearInspect: (tabId) ->
    st = @_tabs[tabId]
    return unless st? and st.inspect?
    st.inspect = null
    @paint(tabId)

  clearAllInspect: ->
    for own key of @_tabs
      continue unless Object::hasOwnProperty.call(@_tabs, key)
      st = @_tabs[key]
      if st.inspect?
        st.inspect = null
        @paint(if /^[0-9]+$/.test(key) then Number(key) else key)
    return

  setErrorCount: (tabId, count) ->
    st = @_tab(tabId)
    n = Number(count)
    st.errorCount = if isFinite(n) and n > 0 then Math.floor(n) else 0
    @paint(tabId)

  setGeoConfig: (geo) ->
    @_geoConfig = if geo and typeof geo is 'object' then geo else null
    @paintAll()

  _sessionKey: (tabId) ->
    'geoBadge:' + tabId

  # 注入回执（geoSpoofInjected）：每个 tab 只记一次 confirmed；同时写入 chrome.storage.session。
  markInjected: (tabId, info = {}) ->
    return unless tabId?
    st = @_tab(tabId)
    already = st.injected
    st.injected = true
    if typeof info.label is 'string' and info.label
      st.label = info.label
    if info.siteLocationId?
      st.siteLocationId = String(info.siteLocationId)
    unless already
      try
        session = globalThis.chrome?.storage?.session
        if session?.set?
          payload = {}
          payload[@_sessionKey(tabId)] = {
            label: st.label or ''
            siteLocationId: st.siteLocationId or ''
            at: Date.now()
          }
          p = session.set(payload)
          p.catch(->) if p? and typeof p.catch is 'function'
      catch e
        # session storage 不可用时只保留内存态
    @paint(tabId)

  removeTab: (tabId) ->
    delete @_tabs[tabId]
    delete @_geoPainted[tabId]
    try
      session = globalThis.chrome?.storage?.session
      if session?.remove?
        p = session.remove([@_sessionKey(tabId)])
        p.catch(->) if p? and typeof p.catch is 'function'
    catch e
      # ignore
    return

  # SW 重启后从 chrome.storage.session 恢复回执（事件驱动：下次 paint 即转绿）。
  hydrate: ->
    session = globalThis.chrome?.storage?.session
    return Promise.resolve() unless session?.get?
    prefix = 'geoBadge:'
    Promise.resolve(session.get(null)).then((items) =>
      return unless items
      for own key, value of items
        continue unless key.indexOf(prefix) is 0
        rawId = key.slice(prefix.length)
        tabId = if /^[0-9]+$/.test(rawId) then Number(rawId) else rawId
        st = @_tab(tabId)
        st.injected = true
        st.label = if value?.label then String(value.label) else ''
        st.siteLocationId = if value?.siteLocationId then String(value.siteLocationId) else ''
      return
    ).catch(->)

  # popup / getPageInfo 读取同一状态源（双编码：颜色 + 文字行）。
  getGeoStatus: (tabId) ->
    geo = @_geoConfig
    enabled = !!(geo and geo.enabled is true)
    unless enabled
      return {enabled: false, status: null, label: '', siteLocationId: '', color: null, line: null}
    st = @_tab(tabId)
    status = @_geoStatusFor(tabId)
    snap = {
      enabled: true
      status: status
      label: st.label or ''
      lat: geo.lat
      lng: geo.lng
      tzOffset: geo.tzOffset
    }
    {
      enabled: true
      status: status
      label: st.label or ''
      siteLocationId: st.siteLocationId or ''
      color: GEO_COLORS[status]
      line: geoLine(snap)
    }

module.exports = {
  composeIndicator
  applyIndicator
  geoLine
  geoPlace
  formatUtcOffset
  formatCoordinate
  normalizeGeoStatus
  isRestrictedGeoUrl
  geoHostMatches
  geoFiltersInScope
  ActionIndicator
  GEO_COLORS
  ERROR_COLOR
}
