# P2/T11（GEO F1/F2，计划 §3.F1）：GeoSpoof 已打开标签页热更新广播 + 精度节拍钟。
#
# 设计要点：
# - 广播：把 chrome.storage.local 的 geoSpoof / signalSpoof / geospoofPrecision 三键
#   打包为 {method:'geoSpoofUpdate', items:{...}} 发给所有 http(s) 标签页；内容脚本
#   收到后重算配置并 dispatch geospoof:config，不重新注入页面脚本。
#   chrome.tabs.query({url:['http://*/*','https://*/*']}) 已排除受限页；仍对每个 tab
#   的 url 再做一次 http(s) 校验，跳过无 id 的 tab。无接收端（lastError）只记失败数并
#   继续下一个，不抛出；是否响应不影响调用方。
# - 精度节拍：hour/day 档位只用一次性 chrome.alarms（名 precision-rollover）；到点后
#   重新推进 session 镜像、重算下一次边界并再设一次性闹钟（无常驻 setInterval）。
#   session 档位把会话种子镜像到 local 供内容脚本同步读取。
# - 本文件独立编译（build/build.js → dist/js/geo_fanout.js），由 x-background.js 在
#   background.js 之前导入；测试直接 require 本文件。

root = if typeof globalThis != 'undefined' then globalThis else this

GEO_TAB_URLS = ['http://*/*', 'https://*/*']
GEO_UPDATE_METHOD = 'geoSpoofUpdate'
GEO_STORAGE_KEYS = ['geoSpoof', 'signalSpoof', 'geospoofPrecision']
PRECISION_ALARM = 'precision-rollover'

# T11（GEO 5.4 / G6）：Accept-Language 的 DNR 资源类型集合与 session 规则 ID 基址。
# session 规则 id = 10000 + tabId（同一 tab 新回执 remove+add 同 id 覆盖），
# 与 custom 模式的全局动态规则 9001 不冲突；tabIds 限定只命中该 tab。
ACCEPT_LANGUAGE_RESOURCE_TYPES = ['main_frame', 'sub_frame', 'xmlhttprequest',
  'script', 'stylesheet', 'image', 'font', 'media', 'other']
ACCEPT_LANGUAGE_SESSION_RULE_BASE = 10000

isBroadcastableUrl = (url) ->
  typeof url == 'string' and /^https?:\/\//i.test(url)

acceptLanguageSessionRuleId = (tabId) ->
  ACCEPT_LANGUAGE_SESSION_RULE_BASE + ((Number(tabId) % 40000 + 40000) % 40000)

# 归一化内容脚本回执里的 acceptLanguage：
#   {mode:'match', locale, value} 且 value 非空（无换行）→ enabled:true；
#   {mode:'off', ...}、缺失、空值、含换行/控制字符 → enabled:false（应移除该 tab 规则）。
normalizeAcceptLanguageDecision = (decision) ->
  value = if decision? and typeof decision.value == 'string' then decision.value.trim() else ''
  enabled = !!(decision? and decision.mode == 'match' and decision.enabled != false and value and not /[\r\n]/.test(value))
  {enabled: enabled, value: if enabled then value else ''}

# 构造按 tab 的 modifyHeaders session 规则；不需要改写时返回 null。
buildAcceptLanguageSessionRule = (tabId, decision) ->
  info = normalizeAcceptLanguageDecision(decision)
  return null unless info.enabled
  {
    id: acceptLanguageSessionRuleId(tabId)
    priority: 1
    action:
      type: 'modifyHeaders'
      requestHeaders: [{
        header: 'accept-language'
        operation: 'set'
        value: info.value
      }]
    condition:
      tabIds: [Number(tabId)]
      resourceTypes: ACCEPT_LANGUAGE_RESOURCE_TYPES
  }

buildGeoSpoofUpdate = (items) ->
  src = if items and typeof items == 'object' then items else {}
  geoSpoof = if src.geoSpoof? then src.geoSpoof else {}
  signalSpoof = if src.signalSpoof? then src.signalSpoof else {}
  geospoofPrecision = if src.geospoofPrecision? then src.geospoofPrecision else {}
  {
    method: GEO_UPDATE_METHOD
    items:
      geoSpoof: geoSpoof
      signalSpoof: signalSpoof
      geospoofPrecision: geospoofPrecision
  }

class GeoSpoofFanout
  constructor: (@chrome, @log) ->

  # 读取待广播的配置快照。直接读 chrome.storage.local（而不是 options.getAll()），
  # 避免写入后内存镜像尚未被 storage.onChanged 刷新的竞态；storage 不可用时广播空对象。
  _collect: (cb) ->
    done = false
    finish = (items) ->
      return if done
      done = true
      cb(if items and typeof items == 'object' then items else {})
    try
      area = @chrome?.storage?.local
      unless area? and typeof area.get == 'function'
        finish({})
        return
      ret = area.get(GEO_STORAGE_KEYS, finish)
      if ret? and typeof ret.then == 'function'
        ret.then ((items) -> finish(items)), (-> finish({}))
    catch e
      finish({})

  # 广播给所有已打开的 http(s) 标签页。返回 Promise<{sent, failed, skipped}>，
  # 永不 reject（广播失败只记日志，不能影响配置保存流程）。
  notify: ->
    stats = {sent: 0, failed: 0, skipped: 0}
    new Promise (resolve) =>
      finished = false
      finish = ->
        return if finished
        finished = true
        resolve(stats)
      @_collect (items) =>
        try
          @_dispatch(items, stats, finish)
        catch e
          @log?.error?('geoSpoof fanout dispatch ==>', e) if typeof @log?.error == 'function'
          finish()

  _dispatch: (items, stats, done) ->
    tabsApi = @chrome?.tabs
    unless tabsApi? and typeof tabsApi.query == 'function' and typeof tabsApi.sendMessage == 'function'
      done()
      return
    querySettled = false
    finished = false
    dispatching = false
    pending = 0
    finish = ->
      return if finished
      return if dispatching
      return if pending > 0
      finished = true
      done()
    onTabs = (tabs) =>
      return if querySettled or finished
      querySettled = true
      list = if Array.isArray(tabs) then tabs else []
      for tab in list
        unless tab? and tab.id? and isBroadcastableUrl(tab.url)
          stats.skipped++
          continue
        stats.sent++
        do (tab) =>
          settled = false
          pending++
          settle = (failed) =>
            return if settled
            settled = true
            stats.failed++ if failed
            pending--
            finish()
          try
            ret = tabsApi.sendMessage(tab.id, buildGeoSpoofUpdate(items), =>
              err = @chrome?.runtime?.lastError
              if err
                @log?.warn?('geoSpoofUpdate tab ' + tab.id + ' ==>', err.message ? String(err)) if typeof @log?.warn == 'function'
              settle(!!err)
            )
            if ret? and typeof ret.then == 'function'
              ret.then((-> settle(false)), (-> settle(true)))
            else if not ret? and tabsApi.sendMessage.length < 3
              # 非回调式实现（或测试桩）不返回 Promise：按已派发处理，避免悬挂。
              settle(false)
          catch e
            @log?.error?('geoSpoofUpdate tab ' + tab.id + ' ==>', e) if typeof @log?.error == 'function'
            settle(true)
      dispatching = false
      finish()
    dispatching = true
    try
      ret = tabsApi.query({url: GEO_TAB_URLS}, onTabs)
      if ret? and typeof ret.then == 'function'
        ret.then(onTabs, (err) =>
          dispatching = false
          querySettled = true
          @log?.error?('geoSpoof fanout query ==>', err) if typeof @log?.error == 'function'
          finish()
        )
    catch e
      dispatching = false
      querySettled = true
      @log?.error?('geoSpoof fanout query ==>', e) if typeof @log?.error == 'function'
      finish()

class PrecisionCadence
  constructor: (@chrome, @getConfig, @log, @P, @now) ->
    @P = root.GeoSpoofPrecision unless @P?
    @now ?= -> Date.now()

  # 把 session 档位的会话种子经 storage.session 稳定下来，并镜像到
  # storage.local.geospoofPrecision = {sessionId, updatedAt}。写完后回调 onApplied(mirror)。
  syncSessionMirror: (onApplied) ->
    P = @P
    unless P?.SESSION_CACHE_KEY? and typeof @chrome?.storage?.local?.set == 'function'
      onApplied?()
      return
    apply = (sid) =>
      mirror =
        sessionId: String(sid)
        updatedAt: @now()
      try
        @chrome.storage.local.set({geospoofPrecision: mirror}, -> onApplied?(mirror))
      catch e
        @log?.error?('precision session mirror ==>', e) if typeof @log?.error == 'function'
        onApplied?(mirror)
    sessionStorage = @chrome?.storage?.session
    unless sessionStorage? and typeof sessionStorage.get == 'function' and typeof sessionStorage.set == 'function'
      apply(Math.floor(Math.random() * 4294967294) + 1)
      return
    try
      sessionStorage.get P.SESSION_CACHE_KEY, (items) =>
        if @chrome?.runtime?.lastError
          # 读会话存储失败：本次无法镜像，但仍通知调用方广播现有快照。
          @log?.error?('precision session get ==>', @chrome.runtime.lastError.message ? @chrome.runtime.lastError) if typeof @log?.error == 'function'
          onApplied?()
          return
        sid = if items then items[P.SESSION_CACHE_KEY] else null
        if sid? and isFinite(Number(sid)) and Number(sid) > 0
          apply(Number(sid))
          return
        fresh = Math.floor(Math.random() * 4294967294) + 1
        payload = {}
        payload[P.SESSION_CACHE_KEY] = fresh
        try
          sessionStorage.set(payload, -> apply(fresh))
        catch e
          @log?.error?('precision session set ==>', e) if typeof @log?.error == 'function'
          apply(fresh)
      return
    catch e
      @log?.error?('precision session get ==>', e) if typeof @log?.error == 'function'
      apply(Math.floor(Math.random() * 4294967294) + 1)

  # 应用精度节拍：必要时推进 session 镜像；清除旧的一次性闹钟；对 hour/day
  # 重新计算下一整点/整日边界并创建一次性闹钟。镜像写完后回调 onMirrored。
  apply: (onMirrored) ->
    P = @P
    cfg = null
    try
      cfg = if typeof @getConfig == 'function' then @getConfig() else null
    catch e
      cfg = null
    if cfg?.enabled == true
      @syncSessionMirror(onMirrored)
    else
      onMirrored?()
    alarms = @chrome?.alarms
    unless alarms? and typeof alarms.create == 'function'
      return
    try
      if typeof alarms.clear == 'function'
        ret = alarms.clear(PRECISION_ALARM)
        if ret? and typeof ret.catch == 'function'
          ret.catch (->)
    catch e
      @log?.error?('precision alarm clear ==>', e) if typeof @log?.error == 'function'
    return unless P? and cfg? and cfg.enabled == true
    loc = cfg.locationPrecision
    return unless loc? and loc.mode == 'approximate'
    cadence = P.normalizeCadence(cfg.precisionCadence)
    return unless cadence == 'hour' or cadence == 'day'
    now = @now()
    seed = (Number(cfg.precisionSeed) or 0) >>> 0
    nextAt = P.nextRolloverAt(seed, cadence, now)
    return unless isFinite(nextAt)
    whenMs = Math.max(nextAt, now + 1000)
    try
      ret = alarms.create(PRECISION_ALARM, {when: whenMs})
      if ret? and typeof ret.catch == 'function'
        ret.catch((err) -> @log?.error?('precision alarm create ==>', err) if typeof @log?.error == 'function')
      @lastScheduledAt = whenMs
    catch e
      @log?.error?('precision alarm create ==>', e) if typeof @log?.error == 'function'
    return

  # chrome.alarms.onAlarm 委托：只处理 precision-rollover；处理后回调 onMirrored。
  handleAlarm: (alarm, onMirrored) ->
    return false unless alarm? and alarm.name == PRECISION_ALARM
    @apply(onMirrored)
    true

# T11（GEO 7.1）：WebRTC 网络层防泄漏补充。上游用浏览器隐私 API 设置
# privacy.network.webRTCIPHandlingPolicy = 'disable_non_proxied_udp'；仅在 geoSpoof
# 总开关与 webrtcEnabled 同时为真时设置，关闭/停用/导入不带该开关时 clear 还原默认。
# API 不可用（权限被策略移除/旧内核）或调用失败时静默降级为仅页面脚本包装层。
WEBRTC_POLICY_VALUE = 'disable_non_proxied_udp'

class WebRtcPrivacyPolicy
  constructor: (@chrome, @log) ->
    @applied = null

  wanted: (cfg) ->
    !!(cfg and cfg.enabled == true and cfg.webrtcEnabled == true)

  apply: (cfg) ->
    policy = @chrome?.privacy?.network?.webRTCIPHandlingPolicy
    return false unless policy? and typeof policy.set == 'function'
    want = @wanted(cfg)
    target = if want then 'set' else 'cleared'
    return true if @applied == target
    @applied = null
    onDone = (err) =>
      if err
        @log?.error?('webRTCIPHandlingPolicy ==>', err.message ? err) if typeof @log?.error == 'function'
        return
      @applied = target
    try
      if want
        ret = policy.set({value: WEBRTC_POLICY_VALUE}, =>
          err = @chrome?.runtime?.lastError
          onDone(if err then err else null))
      else
        return false unless typeof policy.clear == 'function'
        ret = policy.clear({}, =>
          err = @chrome?.runtime?.lastError
          onDone(if err then err else null))
      if ret? and typeof ret.then == 'function'
        ret.then((-> onDone(null)), (err) -> onDone(err))
      return true
    catch e
      @log?.error?('webRTCIPHandlingPolicy ==>', e) if typeof @log?.error == 'function'
      return false

api =
  GeoSpoofFanout: GeoSpoofFanout
  PrecisionCadence: PrecisionCadence
  WebRtcPrivacyPolicy: WebRtcPrivacyPolicy
  GEO_TAB_URLS: GEO_TAB_URLS
  GEO_UPDATE_METHOD: GEO_UPDATE_METHOD
  GEO_STORAGE_KEYS: GEO_STORAGE_KEYS
  PRECISION_ALARM: PRECISION_ALARM
  WEBRTC_POLICY_VALUE: WEBRTC_POLICY_VALUE
  ACCEPT_LANGUAGE_SESSION_RULE_BASE: ACCEPT_LANGUAGE_SESSION_RULE_BASE
  ACCEPT_LANGUAGE_RESOURCE_TYPES: ACCEPT_LANGUAGE_RESOURCE_TYPES
  acceptLanguageSessionRuleId: acceptLanguageSessionRuleId
  normalizeAcceptLanguageDecision: normalizeAcceptLanguageDecision
  buildAcceptLanguageSessionRule: buildAcceptLanguageSessionRule
  isBroadcastableUrl: isBroadcastableUrl
  buildGeoSpoofUpdate: buildGeoSpoofUpdate
  createFanout: (chromeApi, logger) -> new GeoSpoofFanout(chromeApi, logger)
  createPrecisionCadence: (chromeApi, getConfig, logger, P, now) ->
    new PrecisionCadence(chromeApi, getConfig, logger, P, now)
  createWebRtcPrivacy: (chromeApi, logger) -> new WebRtcPrivacyPolicy(chromeApi, logger)

root.zeroGeoFanout = api
if typeof module != 'undefined' and module.exports?
  module.exports = api
