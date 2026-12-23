# P2-GEO-01：引擎级时区（Chrome debugger / CDP）。
#
# 设计要点：
# - 只在 geoSpoof.enabled 且 debuggerModeEnabled 时接管；默认关闭，关闭时与 P1 完全相同。
# - 以 tab 为单位 attach；只处理 http/https 且位于 geospoof 作用范围（Filters）的顶层文档。
# - attach 成功后立即发送 Emulation.setTimezoneOverride；Chrome 125+ 再尽力发送
#   Target.setAutoAttach（flat session），让跨域 iframe 子 session 使用同一根时区。
# - webNavigation 为可选权限：可用时在 onBeforeNavigate 尽早 attach，并在 onCommitted /
#   onErrorOccurred 重放时区；未授权时退回 tabs.onUpdated。
# - 不接管 Geolocation / WebRTC / locale；它们继续由页面注入层处理。
root = if typeof globalThis != 'undefined' then globalThis else this

class GeoSpoofDebugger
  PROTOCOL_VERSION: '1.3'
  CHILD_RESUME_TIMEOUT_MS: 1000
  DELIVERY_WAIT_TIMEOUT_MS: 1000

  # 与 ui/geospoof-page.js 的 tzName 推导保持一致（固定偏移无 DST）。
  FRACTIONAL_TZ_ALIASES:
    '210': 'Asia/Tehran'
    '270': 'Asia/Kabul'
    '330': 'Asia/Kolkata'
    '345': 'Asia/Kathmandu'
    '390': 'Asia/Yangon'
    '525': 'Australia/Eucla'
    '570': 'Australia/Darwin'
    '-570': 'Pacific/Marquesas'

  RESTRICTED_HOSTS: [
    'addons.mozilla.org', 'accounts.firefox.com', 'support.mozilla.org',
    'chrome.google.com', 'chromewebstore.google.com',
    'microsoftedge.microsoft.com', 'addons.opera.com'
  ]

  constructor: (@chrome, @options, @log) ->
    @enabled = false
    @epoch = 0
    @config = {}
    @attached = new Map()
    @queues = new Map()
    @listenersBound = false
    @_bindListeners()

  _log: (level, message, error) ->
    try
      logger = @log
      fn = logger?[level] ? logger?.log
      if typeof fn == 'function'
        if error? then fn.call(logger, message, error) else fn.call(logger, message)
      else if typeof console != 'undefined' and console.log
        if error? then console.log(message, error) else console.log(message)
    catch e
      # 日志失败不影响调试会话
      return

  # 同时兼容 callback 风格（Chrome MV3 传入回调）与 Promise 风格（测试/新 API）。
  _api: (obj, method, args) ->
    new Promise (resolve, reject) =>
      unless obj? and typeof obj[method] == 'function'
        reject(new Error('chrome API unavailable: ' + method))
        return
      settled = false
      chromeApi = @chrome
      cb = (result) ->
        return if settled
        settled = true
        err = null
        try
          err = chromeApi?.runtime?.lastError or null
        catch e
          err = null
        if err
          reject(new Error(err.message ? String(err)))
        else
          resolve(result)
      try
        ret = obj[method].apply(obj, args.concat([cb]))
        return if settled
        if ret? and typeof ret.then == 'function'
          ret.then((res) ->
            return if settled
            settled = true
            resolve(res)
          , (err) ->
            return if settled
            settled = true
            reject(err)
          )
        else if ret isnt undefined
          settled = true
          resolve(ret)
      catch e
        unless settled
          settled = true
          reject(e)

  _withTimeout: (promise, ms, label) ->
    new Promise (resolve, reject) ->
      timer = setTimeout((->
        reject(new Error(label + ' timeout'))
      ), ms)
      promise.then((value) ->
        clearTimeout(timer)
        resolve(value)
      , (error) ->
        clearTimeout(timer)
        reject(error)
      )

  _bindListeners: ->
    return if @listenersBound
    @listenersBound = true
    c = @chrome
    add = (emitter, handler, label) ->
      try
        emitter.addListener(handler) if emitter? and typeof emitter.addListener == 'function'
      catch e
        return
    add(c?.tabs?.onRemoved, ((tabId) => @handleTabRemoved(tabId)), 'tabs.onRemoved')
    add(c?.tabs?.onUpdated, ((tabId, changeInfo, tab) => @handleTabUpdated(tabId, changeInfo, tab)), 'tabs.onUpdated')
    add(c?.webNavigation?.onBeforeNavigate, ((details) => @handleBeforeNavigate(details)), 'webNavigation.onBeforeNavigate')
    add(c?.webNavigation?.onCommitted, ((details) => @handleCommitted(details)), 'webNavigation.onCommitted')
    add(c?.webNavigation?.onErrorOccurred, ((details) => @handleErrorOccurred(details)), 'webNavigation.onErrorOccurred')
    add(c?.debugger?.onDetach, ((source, reason) => @handleDetach(source, reason)), 'debugger.onDetach')
    add(c?.debugger?.onEvent, ((source, method, params) => @handleDebuggerEvent(source, method, params)), 'debugger.onEvent')

  # 由后台在 options.ready 后首次调用；geoSpoof 配置变化时再次调用。
  applyConfig: (cfg) ->
    cfg = cfg or {}
    @config = cfg
    want = !!(cfg.enabled is true and cfg.debuggerModeEnabled is true and @chrome?.debugger?)
    unless want
      @enabled = false
      @epoch += 1
      @_detachAll()
      return
    @enabled = true
    @epoch += 1
    @_syncTabs(@epoch)

  getStatus: ->
    enabled: @enabled
    attachedTabIds: Array.from(@attached.keys())

  stop: ->
    @enabled = false
    @epoch += 1
    @_detachAll()

  _syncTabs: (epoch) ->
    return unless @chrome?.tabs?.query?
    @_api(@chrome.tabs, 'query', [{}]).then((tabs) =>
      return unless @enabled and epoch is @epoch
      tabs = [] unless Array.isArray(tabs)
      for tab in tabs
        continue unless tab? and tab.id?
        url = tab.url or tab.pendingUrl
        @scheduleTab(tab.id, url, epoch)
    ).catch((e) =>
      @_log('debug', 'geo_debugger tabs.query failed', e)
    )

  _detachAll: ->
    for tabId in Array.from(@attached.keys())
      do (tabId) =>
        @_schedule(tabId, => @_detachTab(tabId))

  _schedule: (tabId, work) ->
    prev = @queues.get(tabId) or Promise.resolve()
    next = prev.then(-> work()).catch((e) =>
      @_log('debug', 'geo_debugger queue task failed', e)
    )
    @queues.set(tabId, next)
    done = =>
      @queues.delete(tabId) if @queues.get(tabId) is next
    next.then(done, done)

  _isEligible: (url, cfg) ->
    return false unless typeof url == 'string' and url
    u = null
    try
      u = new URL(url)
    catch e
      return false
    return false unless u.protocol is 'http:' or u.protocol is 'https:'
    host = String(u.hostname or '').toLowerCase()
    return false unless host
    for blocked in @RESTRICTED_HOSTS
      return false if host is blocked or (host.length > blocked.length and host.slice(-(blocked.length + 1)) is '.' + blocked)
    @_inScope(url, cfg)

  _inScope: (url, cfg) ->
    mode = cfg?.scopeMode
    return true unless mode is 'allowlist' or mode is 'denylist'
    list = if Array.isArray(cfg.scopeList) then cfg.scopeList else []
    hit = false
    for pattern in list
      if @_matchesUrlPattern(pattern, url)
        hit = true
        break
    if mode is 'allowlist' then hit else not hit

  _matchHostRule: (rule, host) ->
    return false unless rule and host
    if rule.charAt(0) is '='
      return host is rule.slice(1)
    if rule.indexOf('*.') is 0
      suffix = rule.slice(1)
      return host.length > suffix.length and host.slice(-suffix.length) is suffix
    host is rule or (host.length > rule.length and host.slice(-(rule.length + 1)) is '.' + rule)

  _matchesUrlPattern: (pattern, url) ->
    s = String(pattern ? '').trim().toLowerCase()
    return false unless s
    return true if s is '*'
    u = null
    try
      u = new URL(url)
    catch e
      return false
    rest = s
    scheme = null
    if rest.indexOf('://') >= 0
      idx = rest.indexOf('://')
      scheme = rest.slice(0, idx)
      rest = rest.slice(idx + 3)
      return false unless u.protocol is scheme + ':'
    else if /^[a-z][a-z0-9+.-]*:$/.test(rest)
      return u.protocol is rest
    pathPart = null
    slash = rest.indexOf('/')
    if slash >= 0
      pathPart = rest.slice(slash + 1)
      rest = rest.slice(0, slash)
    portPart = null
    colon = rest.lastIndexOf(':')
    if colon >= 0 and rest.indexOf(']') < colon
      portPart = rest.slice(colon + 1)
      rest = rest.slice(0, colon)
    host = String(u.hostname or '').toLowerCase()
    if rest isnt ''
      return false unless @_matchHostRule(rest, host)
    if portPart?
      actualPort = u.port or (if u.protocol is 'https:' then '443' else '80')
      return false unless String(actualPort) is portPart
    if pathPart?
      escaped = pathPart.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
      rx = null
      try
        rx = new RegExp('^' + escaped + '$')
      catch e
        return false
      path = u.pathname or '/'
      return rx.test(path) or rx.test(path.replace(/^\//, ''))
    true

  _patternScore: (pattern, url) ->
    return -1 unless @_matchesUrlPattern(pattern, url)
    s = String(pattern ? '').trim().toLowerCase()
    score = 1
    rest = s
    if rest.indexOf('://') >= 0
      rest = rest.slice(rest.indexOf('://') + 3)
      score += 5
    slash = rest.indexOf('/')
    if slash >= 0
      rest = rest.slice(0, slash)
      score += 2
    colon = rest.lastIndexOf(':')
    if colon >= 0 and rest.indexOf(']') < colon
      rest = rest.slice(0, colon)
      score += 3
    if rest.charAt(0) is '='
      score += 30
    else if rest.indexOf('*.') is 0
      score += 20 + rest.split('.').length
    else if rest is ''
      score += 5
    else
      score += 10 + rest.split('.').length
    score

  _tzNameForOffset: (offset) ->
    n = Number(offset)
    n = 0 unless isFinite(n)
    mins = Math.round(n * 60)
    return 'Etc/GMT' if mins is 0
    if mins % 60 is 0
      h = mins / 60
      return 'UTC' if h > 14 or h < -12
      return 'Etc/GMT' + (if h > 0 then '-' else '+') + Math.abs(h)
    @FRACTIONAL_TZ_ALIASES[String(mins)] or 'UTC'

  _zoneForUrl: (url, cfg) ->
    offset = Number(cfg?.tzOffset)
    offset = 0 unless isFinite(offset)
    sites = if Array.isArray(cfg?.siteLocations) then cfg.siteLocations else []
    bestScore = -1
    bestOffset = offset
    for loc in sites
      continue unless loc? and typeof loc == 'object' and Array.isArray(loc.patterns)
      continue unless loc.tzOffset? and isFinite(Number(loc.tzOffset))
      for pattern in loc.patterns
        score = @_patternScore(pattern, url)
        if score > bestScore
          bestScore = score
          bestOffset = Number(loc.tzOffset)
    @_tzNameForOffset(bestOffset)

  scheduleTab: (tabId, url, epoch) ->
    return unless @enabled
    return unless typeof tabId == 'number'
    epoch = @epoch unless epoch?
    cfg = @config
    unless @_isEligible(url, cfg)
      @_schedule(tabId, => @_detachTab(tabId))
      return
    zone = @_zoneForUrl(url, cfg)
    @_schedule(tabId, => @_applyTab(tabId, url, zone, epoch, cfg))

  _sendTimezone: (target, zone) ->
    @_api(@chrome.debugger, 'sendCommand', [target, 'Emulation.setTimezoneOverride', {timezoneId: zone}])

  _detachTab: (tabId) ->
    entry = @attached.get(tabId)
    return Promise.resolve() unless entry
    @attached.delete(tabId)
    @_api(@chrome.debugger, 'detach', [{tabId}]).catch((e) =>
      @_log('debug', 'geo_debugger detach failed', e)
    )

  _beginAutoAttach: (tabId, zone, epoch) ->
    entry = @attached.get(tabId)
    return unless entry and not entry.autoAttach
    entry.autoAttach = true
    p = @_api(@chrome.debugger, 'sendCommand', [{tabId}, 'Target.setAutoAttach', {
      autoAttach: true
      waitForDebuggerOnStart: false
      flatten: true
    }])
    @_withTimeout(p, @DELIVERY_WAIT_TIMEOUT_MS, 'Target.setAutoAttach').catch((e) =>
      # Chrome < 125 或该 target 不支持时忽略；根时区仍然生效。
      @_log('debug', 'geo_debugger Target.setAutoAttach unavailable', e)
    )

  _applyTab: (tabId, url, zone, epoch, cfg) ->
    return Promise.resolve() unless @enabled and epoch is @epoch
    entry = @attached.get(tabId)
    if entry
      entry.zone = zone
      return @_sendTimezone({tabId}, zone).catch((e) =>
        @_log('debug', 'geo_debugger reapply timezone failed', e)
      )
    @_api(@chrome.debugger, 'attach', [{tabId}, @PROTOCOL_VERSION]).then(
      =>
        unless @enabled and epoch is @epoch
          # attach 期间模式被关闭/切换：不保留遗留调试会话。
          @_api(@chrome.debugger, 'detach', [{tabId}]).catch(->)
          return
        @attached.set(tabId, {zone: zone, autoAttach: false})
        @_sendTimezone({tabId}, zone).then(
          =>
            e = @attached.get(tabId)
            e.zone = zone if e
            @_beginAutoAttach(tabId, zone, epoch)
          ,
          (err) =>
            @_log('debug', 'geo_debugger set timezone failed', err)
            @_detachTab(tabId)
        )
      ,
      (err) =>
        # 其他调试器（DevTools）占用或标签已关闭：跳过，不抢占。
        @_log('debug', 'geo_debugger attach skipped: ' + (err?.message or err))
    )

  handleTabRemoved: (tabId) ->
    @attached.delete(tabId)
    @queues.delete(tabId)

  handleDetach: (source, reason) ->
    tabId = source?.tabId
    return unless tabId?
    @attached.delete(tabId)
    @_log('debug', 'geo_debugger detached: ' + String(reason ? ''))

  handleDebuggerEvent: (source, method, params) ->
    return unless method is 'Target.attachedToTarget' and params?.sessionId
    tabId = source?.tabId
    return unless tabId?
    entry = @attached.get(tabId)
    return unless entry
    childTarget = {tabId: tabId, sessionId: params.sessionId}
    p = @_sendTimezone(childTarget, entry.zone)
    @_withTimeout(p, @CHILD_RESUME_TIMEOUT_MS, 'child timezone').catch((e) =>
      @_log('debug', 'geo_debugger child timezone failed', e)
    )

  handleBeforeNavigate: (details) ->
    return unless @enabled and details? and details.frameId is 0
    @scheduleTab(details.tabId, details.url, @epoch)

  handleCommitted: (details) ->
    return unless @enabled and details? and details.frameId is 0
    @scheduleTab(details.tabId, details.url, @epoch)

  handleErrorOccurred: (details) ->
    return unless @enabled and details? and details.frameId is 0
    @scheduleTab(details.tabId, details.url, @epoch)

  handleTabUpdated: (tabId, changeInfo, tab) ->
    return unless @enabled
    return unless changeInfo?.status is 'loading' or changeInfo?.url?
    url = changeInfo?.url or tab?.url or tab?.pendingUrl
    @scheduleTab(tabId, url, @epoch)

api =
  GeoSpoofDebugger: GeoSpoofDebugger
  create: (chromeApi, options, logger) -> new GeoSpoofDebugger(chromeApi, options, logger)

root.zeroGeoSpoofDebugger = api
if typeof module != 'undefined' and module.exports?
  module.exports = api
