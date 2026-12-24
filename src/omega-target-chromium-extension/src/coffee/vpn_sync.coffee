# P3-GEO-02：VPN 同步全链路。
#
# 设计要点：
# - 公网 IP 检测：4 端点顺序 failover；10s 超时、cache:no-store、credentials:omit；
#   端点返回独立 403/429 时只冷却该端点并换下一个（不匹配响应正文）。
# - IP 地理定位：4 服务 Promise.any；每服务 5s 超时、最多 2 次重试（指数退避）、
#   带 User-Agent；校验响应中的 IP 与请求一致，经纬度夹取。
# - 三层缓存：session `ipGeo:{ip}` → local `ipGeoCache`（30 天 TTL，命中回填 session）
#   → 网络；session `lastSyncedIp` 记录当前已应用的出口 IP。forceRefresh 绕过全部缓存。
# - 并发：同一时刻只允许一个同步 in-flight；每次网络请求可经 AbortController 中止。
# - 重同步闸门 triggerResyncCheck：防抖 → 启用检查 → 熔断 → 最小间隔 → 检测一次 →
#   同 IP 即止 → 换点稳定守卫（等待后复测两次一致）→ 应用 → IP_BLOCKED/限流熔断。
# - 触发：proxy.settings.onChange（只读，永不 set）/ tabs.onUpdated(loading) /
#   idle.onStateChanged(active，可选权限未授权则降级) / onStartup / onInstalled。
#   不使用任何 setInterval；只有事件、一次性闸门与注入的定时器（防抖/等待）。
# - 时区 hint：① 离线多边形（本模块不携带数据，留空）→ ② IANA 校验并求偏移 →
#   ③ 经度粗估 Etc/GMT±N。
# - 三条路径：启动自动 syncVpnLocation(false)（缓存优先，绕过闸门）、手动 SYNC_VPN
#   （按 payload.forceRefresh 绕过缓存；清冷却；可一次写入 vpnSyncEnabled:true）、
#   自动 resync（走完整闸门，syncVpnLocation(true)）。
# - 所有写入经 options.setGeoSpoofConfig({fromVpnSync:true,...})；options.coffee 负责
#   在手动设点时关闭 vpnSyncEnabled 并回调本模块清理 IP 地理缓存。
root = if typeof globalThis != 'undefined' then globalThis else this

REQUEST_TIMEOUT_MS = 10000
GEO_TIMEOUT_MS = 5000
GEO_MAX_RETRIES = 2
GEO_RETRY_BACKOFF_MS = 400
ENDPOINT_COOLDOWN_MS = 60000
RESYNC_DEBOUNCE_MS = 1500
RATE_LIMIT_BACKOFF_MS = 60000
MIN_CHECK_INTERVAL_MS = 10000
SWITCH_SETTLE_MS = 2500
MAX_SETTLE_ROUNDS = 3
MIN_REQUEST_INTERVAL = 2000
IP_GEO_CACHE_TTL = 30 * 24 * 60 * 60 * 1000

SESSION_LAST_SYNCED_IP_KEY = 'lastSyncedIp'
SESSION_IP_GEO_PREFIX = 'ipGeo:'
LOCAL_IP_GEO_CACHE_KEY = 'ipGeoCache'

VPN_SYNC_ERROR_CODES = ['IP_DETECTION_FAILED', 'GEOLOCATION_FAILED', 'IP_BLOCKED', 'NETWORK']
DEFAULT_USER_AGENT = 'ZeroOmega-GeoSpoof/1.0'

IP_ECHO_ENDPOINTS = [
  {name: 'amazonaws', url: 'https://checkip.amazonaws.com/'}
  {name: 'cloudflare', url: 'https://www.cloudflare.com/cdn-cgi/trace'}
  {name: 'akamai', url: 'https://whatismyip.akamai.com/'}
  {name: 'ipify', url: 'https://api.ipify.org/'}
]

GEO_SERVICES = [
  {name: 'geojs', url: (ip) -> 'https://get.geojs.io/v1/ip/geo/' + encodeURIComponent(ip) + '.json'}
  {name: 'freeipapi', url: (ip) -> 'https://freeipapi.com/api/json/' + encodeURIComponent(ip)}
  {name: 'reallyfreegeoip', url: (ip) -> 'https://reallyfreegeoip.org/json/' + encodeURIComponent(ip)}
  {name: 'ipinfo', url: (ip) -> 'https://ipinfo.io/' + encodeURIComponent(ip) + '/json'}
]

DURATION_DEFAULTS =
  requestTimeoutMs: REQUEST_TIMEOUT_MS
  geoTimeoutMs: GEO_TIMEOUT_MS
  geoMaxRetries: GEO_MAX_RETRIES
  geoRetryBackoffMs: GEO_RETRY_BACKOFF_MS
  cooldownMs: ENDPOINT_COOLDOWN_MS
  debounceMs: RESYNC_DEBOUNCE_MS
  rateLimitBackoffMs: RATE_LIMIT_BACKOFF_MS
  minCheckIntervalMs: MIN_CHECK_INTERVAL_MS
  settleMs: SWITCH_SETTLE_MS
  maxSettleRounds: MAX_SETTLE_ROUNDS
  minRequestIntervalMs: MIN_REQUEST_INTERVAL

# 每个端点池一个冷却表：只识别独立的 HTTP 状态码 403/429。
class EndpointCooldown
  constructor: (@now, @cooldownMs) ->
    @until = {}

  mark: (name, status) ->
    return false unless status is 429 or status is 403
    @until[name] = @now() + @cooldownMs
    true

  isCooling: (name) ->
    t = @until[name]
    return false unless t?
    return true if t > @now()
    delete @until[name]
    false

  clear: ->
    @until = {}

  snapshot: ->
    result = {}
    for own name, t of @until
      result[name] = t if t > @now()
    result

class VpnSync
  constructor: (@chrome, @options, @log, opts = {}) ->
    opts = {} unless opts and typeof opts == 'object'
    @_now = if typeof opts.now == 'function' then opts.now else -> Date.now()
    @_fetch = if typeof opts.fetch == 'function' then opts.fetch else (url, init) -> root.fetch(url, init)
    @_AbortController = if opts.AbortController? then opts.AbortController else root.AbortController
    @durations = {}
    for own k, v of DURATION_DEFAULTS
      @durations[k] = if opts[k]? then opts[k] else v
    @userAgent = opts.userAgent ? DEFAULT_USER_AGENT
    @_ipCooldown = new EndpointCooldown(@_now, @durations.cooldownMs)
    @_geoCooldown = new EndpointCooldown(@_now, @durations.cooldownMs)
    @_inFlightSync = null
    @_startupInFlight = null
    @_startupStarted = false
    @_gateRunning = false
    @_debounceTimer = null
    @_rateLimitUntil = 0
    @_lastCheckAt = null
    @_lastRequestAt = null
    @_lastError = null
    @_installed = false
    @_idleAvailable = false
    @_idleListenerRegistered = false

  _log: (level, message, error) ->
    try
      logger = @log
      fn = logger?[level] ? logger?.log
      if typeof fn == 'function'
        if error? then fn.call(logger, message, error) else fn.call(logger, message)
      else if typeof console != 'undefined' and console.log
        if error? then console.log(message, error) else console.log(message)
    catch e
      return

  _sleep: (ms) ->
    return Promise.resolve() unless ms and ms > 0
    new Promise (resolve) -> root.setTimeout(resolve, ms)

  _throttle: ->
    interval = @durations.minRequestIntervalMs
    return Promise.resolve() unless interval and interval > 0
    now = @_now()
    wait = if @_lastRequestAt? then interval - (now - @_lastRequestAt) else 0
    @_lastRequestAt = now
    if wait > 0 then @_sleep(wait) else Promise.resolve()

  # ---- 存储（chrome.storage callback/Promise 双兼容；不可用时静默降级） ----
  _storageArea: (area) ->
    try
      @chrome?.storage?[area] ? null
    catch e
      null

  _storageGet: (area, key) ->
    storage = @_storageArea(area)
    return Promise.resolve(undefined) unless storage?.get?
    new Promise (resolve) =>
      done = (res) ->
        if res and Object::hasOwnProperty.call(res, key) then resolve(res[key]) else resolve(undefined)
      try
        ret = storage.get(key, done)
        if ret? and typeof ret.then == 'function'
          ret.then(done, -> resolve(undefined))
      catch e
        resolve(undefined)

  _storageGetAll: (area) ->
    storage = @_storageArea(area)
    return Promise.resolve({}) unless storage?.get?
    new Promise (resolve) =>
      done = (res) -> resolve(res ? {})
      try
        ret = storage.get(null, done)
        if ret? and typeof ret.then == 'function'
          ret.then(done, -> resolve({}))
      catch e
        resolve({})

  _storageSet: (area, obj) ->
    storage = @_storageArea(area)
    return Promise.resolve() unless storage?.set?
    new Promise (resolve) =>
      done = -> resolve()
      try
        ret = storage.set(obj, done)
        if ret? and typeof ret.then == 'function'
          ret.then(done, done)
      catch e
        resolve()

  _storageRemove: (area, keys) ->
    storage = @_storageArea(area)
    return Promise.resolve() unless storage?.remove? and keys and keys.length
    new Promise (resolve) =>
      done = -> resolve()
      try
        ret = storage.remove(keys, done)
        if ret? and typeof ret.then == 'function'
          ret.then(done, done)
      catch e
        resolve()

  _sessionSetLastIp: (ip) ->
    obj = {}
    obj[SESSION_LAST_SYNCED_IP_KEY] = ip
    @_storageSet('session', obj)

  _getLastSyncedIp: ->
    @_storageGet('session', SESSION_LAST_SYNCED_IP_KEY).then (ip) ->
      if typeof ip == 'string' and ip then ip else null

  # ---- HTTP ----
  _httpGet: (url, timeoutMs, headers) ->
    @_throttle().then =>
      controller = null
      if @_AbortController?
        try
          controller = new @_AbortController()
      init =
        method: 'GET'
        credentials: 'omit'
        cache: 'no-store'
        redirect: 'follow'
        headers: headers ? {}
      init.signal = controller.signal if controller?
      timer = null
      timeoutPromise = new Promise (resolve, reject) ->
        timer = root.setTimeout((->
          err = new Error('timeout')
          err.code = 'TIMEOUT'
          try controller?.abort?()
          reject(err)
        ), timeoutMs)
      fetchPromise = null
      try
        fetchPromise = Promise.resolve(@_fetch(url, init))
      catch e
        fetchPromise = Promise.reject(e)
      settled = false
      cleanup = ->
        return if settled
        settled = true
        root.clearTimeout(timer) if timer?
      Promise.race([fetchPromise, timeoutPromise]).then (response) ->
        cleanup()
        unless response?.text? and typeof response.text == 'function'
          return {status: response?.status ? 0, ok: !!response?.ok, text: ''}
        response.text().then (text) ->
          {status: response.status, ok: !!response.ok, text: text}
      , (err) ->
        cleanup()
        throw err

  # ---- 公网 IP 检测 ----
  _isValidIp: (ip) ->
    return false unless typeof ip == 'string' and ip.length > 0 and ip.length <= 64
    if ip.indexOf(':') >= 0
      return /^[0-9a-fA-F:]+$/.test(ip) and ip.split(':').length >= 3
    parts = ip.split('.')
    return false unless parts.length is 4
    for part in parts
      return false unless /^\d{1,3}$/.test(part)
      return false unless Number(part) >= 0 and Number(part) <= 255
    true

  _parseEcho: (name, text) ->
    text = String(text ? '').trim()
    return null unless text
    if name is 'cloudflare'
      for line in text.split(/\r?\n/)
        m = /^ip=(\S+)$/.exec(line.trim())
        return m[1] if m and @_isValidIp(m[1])
      return null
    m = /^([0-9a-fA-F:.]+)$/.exec(text)
    return m[1] if m and @_isValidIp(m[1])
    null

  _detectFailure: (rateLimited, failed, attempted) ->
    if attempted is 0
      return {ok: false, code: 'IP_BLOCKED', message: '所有 IP 检测端点均在冷却中', rateLimited: true, allCooling: true, endpoints: (ep.name for ep in IP_ECHO_ENDPOINTS)}
    if failed is 0 and rateLimited > 0
      return {ok: false, code: 'IP_BLOCKED', message: 'IP 检测端点限流（403/429）', rateLimited: true}
    {ok: false, code: 'IP_DETECTION_FAILED', message: '公网 IP 检测失败', rateLimited: rateLimited > 0}

  detectPublicIp: ->
    available = (ep.name for ep in IP_ECHO_ENDPOINTS when not @_ipCooldown.isCooling(ep.name))
    if available.length is 0
      return Promise.resolve(@_detectFailure(1, 0, 0))
    rateLimited = 0
    failed = 0
    attempted = 0
    attempt = (index) =>
      if index >= IP_ECHO_ENDPOINTS.length
        return Promise.resolve(@_detectFailure(rateLimited, failed, attempted))
      ep = IP_ECHO_ENDPOINTS[index]
      unless available.indexOf(ep.name) >= 0
        rateLimited += 1
        return attempt(index + 1)
      attempted += 1
      @_httpGet(ep.url, @durations.requestTimeoutMs, {}).then((res) =>
        if res.status is 429 or res.status is 403
          @_ipCooldown.mark(ep.name, res.status)
          rateLimited += 1
          return attempt(index + 1)
        unless res.ok
          failed += 1
          return attempt(index + 1)
        ip = @_parseEcho(ep.name, res.text)
        unless ip
          failed += 1
          return attempt(index + 1)
        {ok: true, ip: ip, endpoint: ep.name}
      , (err) =>
        failed += 1
        attempt(index + 1)
      )
    attempt(0)

  # ---- IP 地理定位 ----
  _promiseAny: (promises) ->
    new Promise (resolve, reject) ->
      len = promises.length
      if len is 0
        reject(new Error('All promises were rejected'))
        return
      errors = new Array(len)
      remaining = len
      for p, i in promises
        do (p, i) ->
          Promise.resolve(p).then resolve, (err) ->
            errors[i] = err
            remaining -= 1
            reject(new Error('All promises were rejected')) if remaining is 0

  _parseGeoService: (name, data, ip) ->
    data = {} unless data and typeof data == 'object'
    reported = data.ip ? data.ipAddress ? data.query
    if reported? and String(reported) isnt String(ip)
      err = new Error('IP mismatch')
      err.code = 'IP_MISMATCH'
      throw err
    lat = NaN
    lng = NaN
    timezone = ''
    city = ''
    region = ''
    country = ''
    switch name
      when 'geojs'
        lat = Number(data.latitude)
        lng = Number(data.longitude)
        timezone = data.timezone or ''
        city = data.city or ''
        region = data.region or ''
        country = data.country or ''
      when 'freeipapi'
        lat = Number(data.latitude)
        lng = Number(data.longitude)
        timezone = data.timeZone or ''
        city = data.cityName or ''
        region = data.regionName or ''
        country = data.countryName or ''
      when 'reallyfreegeoip'
        lat = Number(data.latitude)
        lng = Number(data.longitude)
        timezone = data.time_zone or ''
        city = data.city or ''
        region = data.region_name or ''
        country = data.country_name or ''
      when 'ipinfo'
        loc = String(data.loc ? '').split(',')
        lat = Number(loc[0])
        lng = Number(loc[1])
        timezone = data.timezone or ''
        city = data.city or ''
        region = data.region or ''
        country = data.country or ''
    unless isFinite(lat) and isFinite(lng)
      err = new Error('Invalid coordinates')
      err.code = 'GEO_INVALID'
      throw err
    lat = Math.max(-90, Math.min(90, lat))
    lng = Math.max(-180, Math.min(180, lng))
    {
      lat: lat
      lng: lng
      timezone: String(timezone or '')
      city: String(city or '')
      region: String(region or '')
      country: String(country or '')
    }

  _geoRequestOnce: (service, ip) ->
    headers =
      'Accept': 'application/json'
      'User-Agent': @userAgent
    @_httpGet(service.url(ip), @durations.geoTimeoutMs, headers).then (res) =>
      if res.status is 429 or res.status is 403
        @_geoCooldown.mark(service.name, res.status)
        err = new Error('rate limited: ' + service.name)
        err.code = 'RATE_LIMITED'
        err.status = res.status
        throw err
      unless res.ok
        err = new Error('HTTP ' + res.status)
        err.code = 'HTTP_ERROR'
        throw err
      data = null
      try
        data = JSON.parse(res.text)
      catch e
        err = new Error('Invalid JSON from ' + service.name)
        err.code = 'GEO_INVALID_JSON'
        throw err
      @_parseGeoService(service.name, data, ip)

  _geoFromService: (service, ip) ->
    attempt = (n) =>
      @_geoRequestOnce(service, ip).catch (err) =>
        if n < @durations.geoMaxRetries
          @_sleep(@durations.geoRetryBackoffMs * Math.pow(2, n)).then -> attempt(n + 1)
        else
          throw err
    attempt(0)

  geoLocate: (ip) ->
    now = @_now()
    services = (s for s in GEO_SERVICES when not @_geoCooldown.isCooling(s.name, now))
    unless services.length
      return Promise.resolve({ok: false, code: 'GEOLOCATION_FAILED', message: '所有地理定位服务均在冷却中', allCooling: true})
    promises = (@_geoFromService(service, ip).then((geo) ->
      geo.service = service.name
      geo
    ) for service in services)
    @_promiseAny(promises).then ((geo) ->
      {
        ok: true
        lat: geo.lat
        lng: geo.lng
        timezone: geo.timezone
        city: geo.city
        region: geo.region
        country: geo.country
        service: geo.service
      }
    ), (err) ->
      {ok: false, code: 'GEOLOCATION_FAILED', message: 'IP 地理定位失败'}

  # ---- 三层缓存 ----
  _localCacheGet: (ip) ->
    @_storageGet('local', LOCAL_IP_GEO_CACHE_KEY).then (cache) =>
      unless cache and typeof cache == 'object' then return null
      entry = cache[ip]
      return null unless entry and typeof entry == 'object'
      ts = Number(entry.ts)
      return null unless isFinite(ts) and ts > 0
      return null if (@_now() - ts) > IP_GEO_CACHE_TTL
      lat = Number(entry.lat)
      lng = Number(entry.lng)
      return null unless isFinite(lat) and isFinite(lng)
      {
        lat: lat
        lng: lng
        timezone: String(entry.timezone ? '')
        city: String(entry.city ? '')
        region: String(entry.region ? '')
        country: String(entry.country ? '')
        ts: ts
      }

  _localCachePut: (ip, entry) ->
    @_storageGet('local', LOCAL_IP_GEO_CACHE_KEY).then (cache) =>
      cache = if cache and typeof cache == 'object' and not Array.isArray(cache) then cache else {}
      next = {}
      now = @_now()
      for own key, value of cache
        continue unless value and typeof value == 'object'
        ts = Number(value.ts)
        continue unless isFinite(ts) and (now - ts) <= IP_GEO_CACHE_TTL
        next[key] = value
      next[ip] = entry
      obj = {}
      obj[LOCAL_IP_GEO_CACHE_KEY] = next
      @_storageSet('local', obj)

  _fetchGeoFresh: (ip) ->
    @geoLocate(ip).then (geo) =>
      return geo unless geo.ok
      entry =
        lat: geo.lat
        lng: geo.lng
        timezone: geo.timezone ? ''
        city: geo.city ? ''
        region: geo.region ? ''
        country: geo.country ? ''
        ts: @_now()
      obj = {}
      obj[SESSION_IP_GEO_PREFIX + ip] = entry
      @_storageSet('session', obj).then(=> @_localCachePut(ip, entry)).then(-> geo)

  _lookupGeo: (ip, forceRefresh) ->
    return @_fetchGeoFresh(ip) if forceRefresh
    @_storageGet('session', SESSION_IP_GEO_PREFIX + ip).then (cached) =>
      if cached and typeof cached == 'object'
        lat = Number(cached.lat)
        lng = Number(cached.lng)
        if isFinite(lat) and isFinite(lng)
          return {
            ok: true
            lat: lat
            lng: lng
            timezone: String(cached.timezone ? '')
            city: String(cached.city ? '')
            region: String(cached.region ? '')
            country: String(cached.country ? '')
            fromCache: 'session'
          }
      @_localCacheGet(ip).then (local) =>
        if local
          entry =
            lat: local.lat
            lng: local.lng
            timezone: local.timezone
            city: local.city
            region: local.region
            country: local.country
            ts: local.ts
          obj = {}
          obj[SESSION_IP_GEO_PREFIX + ip] = entry
          return @_storageSet('session', obj).then ->
            {
              ok: true
              lat: entry.lat
              lng: entry.lng
              timezone: entry.timezone
              city: entry.city
              region: entry.region
              country: entry.country
              fromCache: 'local'
              refilledSession: true
            }
        @_fetchGeoFresh(ip)

  _clearCaches: ->
    obj = {}
    obj[LOCAL_IP_GEO_CACHE_KEY] = {}
    @_storageSet('local', obj).then(=> @_storageGetAll('session')).then (all) =>
      keys = []
      for own key, value of (all ? {})
        keys.push(key) if key is SESSION_LAST_SYNCED_IP_KEY or key.indexOf(SESSION_IP_GEO_PREFIX) is 0
      @_storageRemove('session', keys)

  syncVpnLocation: (useCache = true, opts = {}) ->
    opts = {} unless opts and typeof opts == 'object'
    forceRefresh = opts.forceRefresh is true
    if @_inFlightSync? and not forceRefresh
      return @_inFlightSync
    run = =>
      @detectPublicIp().then((det) =>
        unless det.ok
          return {ok: false, code: det.code ? 'IP_DETECTION_FAILED', message: det.message ? '公网 IP 检测失败', blocked: !!det.rateLimited, endpoints: det.endpoints}
        ip = det.ip
        @_lookupGeo(ip, forceRefresh).then (geo) =>
          unless geo.ok
            return {ok: false, code: 'GEOLOCATION_FAILED', ip: ip, message: geo.message ? 'IP 地理定位失败'}
          {
            ok: true
            ip: ip
            lat: geo.lat
            lng: geo.lng
            timezone: geo.timezone ? ''
            city: geo.city ? ''
            region: geo.region ? ''
            country: geo.country ? ''
            service: geo.service
            fromCache: geo.fromCache
            endpoint: det.endpoint
          }
      )
    p = run()
    @_inFlightSync = p
    p.then((=> @_inFlightSync = null if @_inFlightSync is p), (=> @_inFlightSync = null if @_inFlightSync is p))
    p

  # ---- 时区三级 hint ----
  _ianaOffset: (tz) ->
    try
      return null unless typeof Intl != 'undefined' and Intl.DateTimeFormat?
      fmt = new Intl.DateTimeFormat('en-US', {timeZone: tz, timeZoneName: 'longOffset'})
      parts = fmt.formatToParts(new Date(@_now()))
      value = null
      for part in parts
        value = part.value if part.type is 'longOffset' or part.type is 'timeZoneName'
      return null unless value
      return 0 if value is 'GMT' or value is 'UTC'
      m = /^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(value)
      return null unless m
      hours = Number(m[2]) + Number(m[3] ? 0) / 60
      if m[1] is '-' then -hours else hours
    catch e
      null

  resolveTimezoneHint: (lng, ianaHint) ->
    if typeof ianaHint == 'string' and ianaHint.trim()
      tz = ianaHint.trim()
      offset = @_ianaOffset(tz)
      if offset?
        return {timezone: tz, tzOffset: offset, source: 'ianaHint'}
    estimate = Math.round(Number(lng) / 15)
    estimate = 0 unless isFinite(estimate)
    estimate = Math.max(-12, Math.min(14, estimate))
    name = if estimate is 0 then 'Etc/GMT' else 'Etc/GMT' + (if estimate > 0 then '-' else '+') + Math.abs(estimate)
    {timezone: name, tzOffset: estimate, source: 'longitude', estimated: true}

  # ---- 写设置 ----
  _writeConfig: (patch) ->
    unless @options?.setGeoSpoofConfig?
      return Promise.resolve(null)
    prev = null
    try
      prev = if @options.getGeoSpoofConfig? then @options.getGeoSpoofConfig() else null
    catch e
      prev = null
    payload = {}
    for own k, v of patch
      payload[k] = v
    if prev? and not Object::hasOwnProperty.call(payload, 'enabled')
      payload.enabled = prev.enabled is true
    Promise.resolve().then(=> @options.setGeoSpoofConfig(payload)).then((cfg) -> cfg ? prev)

  _broadcast: (status) ->
    try
      if typeof @chrome?.runtime?.sendMessage == 'function'
        @chrome.runtime.sendMessage({method: 'vpnSyncUpdated', vpnSync: status}, -> return)
    catch e
      null

  handleSetLocation: (loc, opts = {}) ->
    loc = {} unless loc
    opts = {} unless opts
    lat = Number(loc.lat)
    lng = Number(loc.lng)
    unless isFinite(lat) and isFinite(lng)
      return Promise.resolve({ok: false, code: 'GEOLOCATION_FAILED', message: '位置无效'})
    hint = @resolveTimezoneHint(lng, loc.timezoneHint)
    locationName = if typeof loc.locationName == 'string' and loc.locationName then loc.locationName else ''
    payload =
      lat: lat
      lng: lng
      tzOffset: hint.tzOffset
      fromVpnSync: true
      vpnSyncLocationName: locationName
    payload.onlyWhileVpnSync = true if opts.onlyWhileVpnSync is true
    payload.vpnSyncEnabled = true if opts.enableVpnSync is true
    prev = null
    try
      prev = if @options?.getGeoSpoofConfig? then @options.getGeoSpoofConfig() else null
    catch e
      prev = null
    @_writeConfig(payload).then((cfg) =>
      config = cfg ? prev
      applied = !!(config? and Number(config.lat) is lat and Number(config.lng) is lng)
      ip = opts.ip ? loc.ip
      p = if applied and ip? then @_sessionSetLastIp(ip) else Promise.resolve()
      p.then =>
        result =
          ok: true
          applied: applied
          lat: if config? then config.lat else lat
          lng: if config? then config.lng else lng
          tzOffset: hint.tzOffset
          timezone: hint.timezone
          locationName: locationName
        @_broadcast({lastSyncedIp: (if applied then ip else null), locationName: locationName, lat: result.lat, lng: result.lng, tzOffset: hint.tzOffset, timezone: hint.timezone}) if applied
        result
    , (err) =>
      @_noteError('NETWORK', err?.message ? String(err))
      {ok: false, code: 'NETWORK', message: err?.message ? String(err), applied: false}
    )

  # ---- 错误 / 熔断状态 ----
  _noteError: (code, message) ->
    @_lastError = {code: code, message: message ? '', at: @_now()}

  _clearError: ->
    @_lastError = null

  _tripBreaker: ->
    @_rateLimitUntil = @_now() + @durations.rateLimitBackoffMs

  clearEndpointCooldowns: ->
    @_ipCooldown.clear()
    @_geoCooldown.clear()

  # options.coffee 在“手动设点”分支调用：清除 IP 地理缓存（不动用户刚设的坐标）。
  handleManualLocationChange: ->
    @_rateLimitUntil = 0
    @_lastCheckAt = null
    @_clearError()
    @_clearCaches()

  # 兼容命名
  clearGeoCache: ->
    @_clearCaches()

  # ---- 应用一次同步结果（闸门/手动/启动共用） ----
  _storeLocation: (res, opts = {}) ->
    locationName = String(res.city ? '')
    if res.city and res.region and res.region isnt res.city
      locationName = res.city + ', ' + res.region
    else if not locationName
      locationName = String(res.region ? res.country ? '')
    loc =
      lat: res.lat
      lng: res.lng
      timezoneHint: res.timezone
      locationName: locationName
      ip: res.ip
    h =
      onlyWhileVpnSync: opts.onlyWhileVpnSync is true
      enableVpnSync: opts.enableVpnSync is true
      ip: res.ip
    @handleSetLocation(loc, h).then (applied) =>
      unless applied.ok
        @_noteError(applied.code ? 'NETWORK', applied.message)
        return {ok: false, code: applied.code ? 'NETWORK', message: applied.message, applied: false, ip: res.ip}
      if applied.applied
        @_clearError()
        {
          ok: true
          applied: true
          ip: res.ip
          lat: res.lat
          lng: res.lng
          tzOffset: applied.tzOffset
          timezone: applied.timezone
          locationName: locationName
          fromCache: res.fromCache
          service: res.service
        }
      else
        {ok: false, skipped: 'SUPERSEDED', applied: false, ip: res.ip}

  # ---- 九步重同步闸门 ----
  triggerResyncCheck: (reason) ->
    @_pendingReason = reason ? 'event'
    if @_debounceTimer?
      root.clearTimeout(@_debounceTimer)
    @_debounceTimer = root.setTimeout((=>
      @_debounceTimer = null
      @_runGate(@_pendingReason)
    ), @durations.debounceMs)
    {scheduled: true, debounceMs: @durations.debounceMs}

  _runGate: (reason) ->
    if @_gateRunning
      return Promise.resolve({ok: false, skipped: 'RUNNING'})
    @_gateRunning = true
    finish = (result) =>
      @_gateRunning = false
      @_lastGateResult = result
      result
    cfg = null
    try
      cfg = if @options?.getGeoSpoofConfig? then @options.getGeoSpoofConfig() else null
    catch e
      cfg = null
    # ② 未启用直接退出
    unless cfg?.vpnSyncEnabled is true
      return Promise.resolve(finish({ok: false, skipped: 'DISABLED'}))
    now = @_now()
    # ③ 限流熔断
    if @_rateLimitUntil? and now < @_rateLimitUntil
      return Promise.resolve(finish({ok: false, skipped: 'RATE_LIMITED', retryAt: @_rateLimitUntil}))
    # ④ 最小检查间隔
    if @_lastCheckAt? and (now - @_lastCheckAt) < @durations.minCheckIntervalMs
      return Promise.resolve(finish({ok: false, skipped: 'MIN_INTERVAL'}))
    @_lastCheckAt = now
    # ⑤ 检测一次；IP_BLOCKED/限流触发熔断
    @detectPublicIp().then((first) =>
      unless first.ok
        @_noteError(first.code ? 'IP_DETECTION_FAILED', first.message)
        @_tripBreaker() if first.rateLimited or first.code is 'IP_BLOCKED'
        return finish({ok: false, skipped: 'IP_DETECT_FAILED', code: first.code ? 'IP_DETECTION_FAILED', reason: reason})
      # ⑥ 同 IP 即止
      @_getLastSyncedIp().then (lastIp) =>
        if lastIp and lastIp is first.ip
          return finish({ok: false, skipped: 'SAME_IP', ip: first.ip, reason: reason})
        # ⑦ 换点稳定守卫：等待后复测，两次一致才应用；最多 maxSettleRounds 轮
        settle = (round) =>
          @_sleep(@durations.settleMs).then =>
            @detectPublicIp().then((second) =>
              unless second.ok
                @_noteError(second.code ? 'IP_DETECTION_FAILED', second.message)
                @_tripBreaker() if second.rateLimited or second.code is 'IP_BLOCKED'
                return finish({ok: false, skipped: 'IP_DETECT_FAILED', code: second.code ? 'IP_DETECTION_FAILED', reason: reason})
              if second.ip is first.ip
                # ⑧ 稳定：syncVpnLocation(true) + handleSetLocation(fromVpnSync, onlyWhileVpnSync)
                return @_applySyncForGate(second.ip, reason).then (res) ->
                  finish(res)
              if round >= @durations.maxSettleRounds
                return finish({ok: false, skipped: 'UNSTABLE', ip: second.ip, reason: reason})
              first = second
              settle(round + 1)
            , (err) =>
              @_noteError('NETWORK', err?.message ? String(err))
              finish({ok: false, skipped: 'ERROR', code: 'NETWORK', reason: reason}))
        settle(1)
    , (err) =>
      @_noteError('NETWORK', err?.message ? String(err))
      finish({ok: false, skipped: 'ERROR', code: 'NETWORK', reason: reason}))

  _applySyncForGate: (ip, reason) ->
    @syncVpnLocation(true, {cacheFirst: true}).then (res) =>
      unless res.ok
        @_noteError(res.code ? 'IP_DETECTION_FAILED', res.message)
        @_tripBreaker() if res.code is 'IP_BLOCKED' or res.blocked
        return {ok: false, code: res.code ? 'IP_DETECTION_FAILED', message: res.message, skipped: 'SYNC_FAILED', reason: reason}
      @_storeLocation(res, {onlyWhileVpnSync: true}).then((applied) ->
        if applied.ok then applied else {ok: false, code: applied.code ? 'NETWORK', message: applied.message, skipped: applied.skipped, reason: reason}
      )
    , (err) =>
      @_noteError('NETWORK', err?.message ? String(err))
      {ok: false, code: 'NETWORK', message: err?.message ? String(err), skipped: 'ERROR', reason: reason}

  # ---- 手动 SYNC_VPN（绕过闸门；清冷却；可写入启用标记） ----
  manualSync: (payload = {}) ->
    payload = {} unless payload and typeof payload == 'object'
    forceRefresh = payload.forceRefresh is true
    enableVpnSync = payload.enableVpnSync is true
    @clearEndpointCooldowns()
    @_rateLimitUntil = 0
    prep = if enableVpnSync
      @_writeConfig({vpnSyncEnabled: true, fromVpnSync: true}).catch(-> null)
    else
      Promise.resolve(null)
    prep.then(=> @syncVpnLocation(true, {forceRefresh: forceRefresh})).then((res) =>
      unless res.ok
        @_noteError(res.code ? 'IP_DETECTION_FAILED', res.message)
        return {ok: false, code: res.code ? 'IP_DETECTION_FAILED', message: res.message, ip: res.ip}
      @_storeLocation(res, {enableVpnSync: false})
    , (err) =>
      @_noteError('NETWORK', err?.message ? String(err))
      {ok: false, code: 'NETWORK', message: err?.message ? String(err)})

  disableVpnSync: ->
    @clearEndpointCooldowns()
    @_rateLimitUntil = 0
    @_lastCheckAt = null
    @_clearError()
    @_clearCaches().then(=> @_writeConfig({vpnSyncEnabled: false, vpnSyncLocationName: '', lat: 0, lng: 0, tzOffset: 0, fromVpnSync: true})).then((cfg) ->
      {ok: true, enabled: false, config: cfg}
    , (err) =>
      {ok: false, code: 'NETWORK', message: err?.message ? String(err)})

  startupSync: ->
    cfg = null
    try
      cfg = if @options?.getGeoSpoofConfig? then @options.getGeoSpoofConfig() else null
    catch e
      cfg = null
    unless cfg?.vpnSyncEnabled is true
      return Promise.resolve({ok: false, skipped: 'DISABLED'})
    if @_startupStarted
      return @_startupInFlight ? Promise.resolve({ok: false, skipped: 'RUNNING'})
    @_startupStarted = true
    @_startupInFlight = @syncVpnLocation(false).then((res) =>
      unless res.ok
        @_noteError(res.code ? 'IP_DETECTION_FAILED', res.message)
        return {ok: false, code: res.code ? 'IP_DETECTION_FAILED', message: res.message}
      @_storeLocation(res, {onlyWhileVpnSync: true})
    ).then(((r) =>
      @_startupInFlight = null
      r
    ), (err) =>
      @_startupInFlight = null
      @_noteError('NETWORK', err?.message ? String(err))
      {ok: false, code: 'NETWORK', message: err?.message ? String(err)}
    )
    @_startupInFlight

  # ---- watcher 安装（顶层同步、幂等；只读 proxy，永不调用 proxy.settings.set） ----
  installWatchers: ->
    return true if @_installed
    @_installed = true
    @_onProxyChange = (details) =>
      @_lastProxyChangeAt = @_now()
      @triggerResyncCheck('proxy')
    @_onTabUpdated = (tabId, changeInfo, tab) =>
      if changeInfo?.status is 'loading' or changeInfo?.url?
        @triggerResyncCheck('tabs')
    @_onIdleStateChanged = (state) =>
      if state is 'active'
        @triggerResyncCheck('idle')
    @_onWake = =>
      @startupSync()
    try
      @chrome?.proxy?.settings?.onChange?.addListener?(@_onProxyChange)
    catch e
      @_log('error', 'vpnSync: proxy watcher install failed', e)
    try
      @chrome?.tabs?.onUpdated?.addListener?(@_onTabUpdated)
    catch e
      @_log('error', 'vpnSync: tabs watcher install failed', e)
    try
      @chrome?.runtime?.onStartup?.addListener?(@_onWake)
      @chrome?.runtime?.onInstalled?.addListener?(@_onWake)
    catch e
      @_log('error', 'vpnSync: lifecycle listeners install failed', e)
    @_installIdleWatcher()
    true

  _installIdleWatcher: ->
    idle = null
    permissions = null
    try
      idle = @chrome?.idle
      permissions = @chrome?.permissions
    catch e
      idle = null
      permissions = null
    return unless idle?.onStateChanged?.addListener? and typeof permissions?.contains == 'function'
    try
      permissions.contains {permissions: ['idle']}, (granted) =>
        @_onIdlePermission(granted)
    catch e
      @_idleAvailable = false

  _onIdlePermission: (granted) ->
    return unless granted
    return if @_idleListenerRegistered
    try
      @chrome.idle.onStateChanged.addListener(@_onIdleStateChanged)
      @_idleListenerRegistered = true
      @_idleAvailable = true
    catch e
      @_idleAvailable = false

  uninstallWatchers: ->
    return unless @_installed
    @_installed = false
    try
      @chrome?.proxy?.settings?.onChange?.removeListener?(@_onProxyChange)
    catch e then null
    try
      @chrome?.tabs?.onUpdated?.removeListener?(@_onTabUpdated)
    catch e then null
    try
      @chrome?.runtime?.onStartup?.removeListener?(@_onWake)
      @chrome?.runtime?.onInstalled?.removeListener?(@_onWake)
    catch e then null
    if @_idleListenerRegistered
      try
        @chrome?.idle?.onStateChanged?.removeListener?(@_onIdleStateChanged)
      catch e then null
      @_idleListenerRegistered = false
      @_idleAvailable = false

  getStatus: ->
    cfg = null
    try
      cfg = if @options?.getGeoSpoofConfig? then @options.getGeoSpoofConfig() else null
    catch e
      cfg = null
    @_getLastSyncedIp().then (ip) =>
      {
        enabled: cfg?.vpnSyncEnabled is true
        lastSyncedIp: ip ? null
        locationName: cfg?.vpnSyncLocationName ? ''
        lat: if cfg? then cfg.lat else 0
        lng: if cfg? then cfg.lng else 0
        tzOffset: if cfg? then cfg.tzOffset else 0
        lastError: @_lastError
        rateLimitUntil: @_rateLimitUntil ? 0
        cooldowns:
          ip: @_ipCooldown.snapshot()
          geo: @_geoCooldown.snapshot()
        idleAvailable: !!@_idleAvailable
        watchersInstalled: !!@_installed
      }

VpnSync.CONSTANTS =
  REQUEST_TIMEOUT_MS: REQUEST_TIMEOUT_MS
  GEO_TIMEOUT_MS: GEO_TIMEOUT_MS
  GEO_MAX_RETRIES: GEO_MAX_RETRIES
  GEO_RETRY_BACKOFF_MS: GEO_RETRY_BACKOFF_MS
  ENDPOINT_COOLDOWN_MS: ENDPOINT_COOLDOWN_MS
  RESYNC_DEBOUNCE_MS: RESYNC_DEBOUNCE_MS
  RATE_LIMIT_BACKOFF_MS: RATE_LIMIT_BACKOFF_MS
  MIN_CHECK_INTERVAL_MS: MIN_CHECK_INTERVAL_MS
  SWITCH_SETTLE_MS: SWITCH_SETTLE_MS
  MAX_SETTLE_ROUNDS: MAX_SETTLE_ROUNDS
  MIN_REQUEST_INTERVAL: MIN_REQUEST_INTERVAL
  IP_GEO_CACHE_TTL: IP_GEO_CACHE_TTL
  SESSION_LAST_SYNCED_IP_KEY: SESSION_LAST_SYNCED_IP_KEY
  SESSION_IP_GEO_PREFIX: SESSION_IP_GEO_PREFIX
  LOCAL_IP_GEO_CACHE_KEY: LOCAL_IP_GEO_CACHE_KEY
  VPN_SYNC_ERROR_CODES: VPN_SYNC_ERROR_CODES
  IP_ECHO_ENDPOINTS: IP_ECHO_ENDPOINTS
  GEO_SERVICES: GEO_SERVICES

VpnSync.EndpointCooldown = EndpointCooldown

root.zeroVpnSync = {
  VpnSync: VpnSync
  EndpointCooldown: EndpointCooldown
  CONSTANTS: VpnSync.CONSTANTS
  create: (chrome, options, log, opts) -> new VpnSync(chrome, options, log, opts)
}

if typeof module != 'undefined' and module.exports?
  module.exports = {
    VpnSync: VpnSync
    EndpointCooldown: EndpointCooldown
    CONSTANTS: VpnSync.CONSTANTS
    create: (chrome, options, log, opts) -> new VpnSync(chrome, options, log, opts)
  }
