OmegaTargetCurrent = Object.create(OmegaTargetChromium)
Promise = OmegaTargetCurrent.Promise
Promise.longStackTraces()

OmegaTargetCurrent.Log = Object.create(OmegaTargetCurrent.Log)
Log = OmegaTargetCurrent.Log


BUILTINSYNCKEY = 'zeroOmegaSync'

globalThis.isBrowserRestart = false
startupCheck = ->
  setTimeout(->
    globalThis.isBrowserRestart = false
  , 2000)
  return globalThis.isBrowserRestart
options = null

chrome.runtime.onStartup.addListener ->
  globalThis.isBrowserRestart = true



chrome.contextMenus?.onClicked.addListener((info, tab) ->
  options?.ready.then( ->
    switch info.menuItemId
      when 'inspectPage', 'inspectLink', 'inspectElement', 'inspectFrame'
        options._inspect.inspect(info, tab)
  )
)

upgradeMigrateFn = (details) ->
  if details.reason is 'install'
    options.ready.then( ->
      console.log('fresh install:', details)
    )
  if details.reason is 'update'
    manifest = chrome.runtime.getManifest()
    currentVersion = manifest.version
    previousVersion = details.previousVersion
    if compareVersions.compare currentVersion, previousVersion, '>'
      if compareVersions.compare '3.3.0', currentVersion, '>'
        options.ready.then( ->
          chrome.storage.sync.clear()
          chrome.storage.local.clear()
          idbKeyval.clear()
        )
      else
        switch currentVersion
          when '3.3.10'
            options.ready.then( ->
              # TODO check
              true
            )
          when '3.3.11'
            options.ready.then( ->
              # TODO clear all disabled syncOptions
              true
            )
chrome.runtime.onInstalled.addListener( (details) ->
  setTimeout(->
    upgradeMigrateFn(details)
  , 2)
)

dispName = (name) -> chrome.i18n.getMessage('profile_' + name) || name

zeroBackground = (zeroStorage, opts) ->
  unhandledPromises = []
  unhandledPromisesId = []
  unhandledPromisesNextId = 1
  Promise.onPossiblyUnhandledRejection (reason, promise) ->
    Log.error("[#{unhandledPromisesNextId}] Unhandled rejection:\n", reason)
    unhandledPromises.push(promise)
    unhandledPromisesId.push(unhandledPromisesNextId)
    unhandledPromisesNextId++
  Promise.onUnhandledRejectionHandled (promise) ->
    index = unhandledPromises.indexOf(promise)
    Log.log("[#{unhandledPromisesId[index]}] Rejection handled!", promise)
    unhandledPromises.splice(index, 1)
    unhandledPromisesId.splice(index, 1)

  iconCache = {}
  drawContext = null
  drawError = null
  drawIcon = (resultColor, profileColor) ->
    cacheKey = "omega+#{resultColor ? ''}+#{profileColor}"
    icon = iconCache[cacheKey]
    return icon if icon
    try
      if not drawContext?
        canvas = new OffscreenCanvas(300, 300)
        drawContext = canvas.getContext('2d',  { willReadFrequently: true })

      icon = {}
      for size in [16, 19, 24, 32, 38]
        drawContext.scale(size, size)
        drawContext.clearRect(0, 0, 1, 1)
        if resultColor?
          drawOmega drawContext, resultColor, profileColor
        else
          drawOmega drawContext, profileColor
        drawContext.setTransform(1, 0, 0, 1, 0, 0)
        icon[size] = drawContext.getImageData(0, 0, size, size)
        if icon[size].data[3] == 255
          # Some browsers may replace the image data
          # with a opaque white image to
          # resist fingerprinting. In that case the icon cannot be drawn.
          throw new Error(
            'Icon drawing blocked by privacy.resistFingerprinting.')
    catch e
      if not drawError?
        drawError = e
        Log.error(e)
        Log.error('Profile-colored icon disabled. Falling back to static icon.')
      icon = null

    return iconCache[cacheKey] = icon

  charCodeUnderscore = '_'.charCodeAt(0)
  isHidden = (name) -> (name.charCodeAt(0) == charCodeUnderscore and
    name.charCodeAt(1) == charCodeUnderscore)


  actionForUrl = (url, opts = {}) ->
    options.ready.then(->
      request = OmegaPac.Conditions.requestFromUrl(url)
      options.matchProfile(request)
    ).then(({profile, results}) ->
      current = options.currentProfile()
      currentName = dispName(current.name)
      if current.profileType == 'VirtualProfile'
        realCurrentName = current.defaultProfileName
        currentName += " [#{dispName(realCurrentName)}]"
        current = options.profile(realCurrentName)
      details = ''
      direct = false
      attached = false
      prefix = ''
      condition2Str = (condition) ->
        condition.pattern || OmegaPac.Conditions.str(condition)
      for result in results
        if Array.isArray(result)
          if not result[1]?
            attached = false
            name = result[0]
            if name[0] == '+'
              name = name.substr(1)
            if isHidden(name)
              attached = true
            else if name != realCurrentName
              details +=
                chrome.i18n.getMessage 'browserAction_defaultRuleDetails'
              details += " => #{dispName(name)}\n"
          else if result[1].length == 0
            if result[0] == 'DIRECT'
              details += chrome.i18n.getMessage('browserAction_directResult')
              details += '\n'
              direct = true
            else
              details += "#{result[0]}\n"
          else if typeof result[1] == 'string'
            details += "#{result[1]} => #{result[0]}\n"
          else
            condition = condition2Str(result[1].condition ? result[1])
            details += "#{condition} => "
            if result[0] == 'DIRECT'
              details += chrome.i18n.getMessage('browserAction_directResult')
              details += '\n'
              direct = true
            else
              details += "#{result[0]}\n"
        else if result.profileName
          if result.isTempRule
            details += chrome.i18n.getMessage('browserAction_tempRulePrefix')
            prefix = chrome.i18n.getMessage('browserAction_tempRulePrefix')
          else if attached
            details += chrome.i18n.getMessage('browserAction_attachedPrefix')
            prefix = chrome.i18n.getMessage('browserAction_attachedPrefix')
            attached = false
          condition = result.source ? condition2Str(result.condition)
          details += "#{condition} => #{dispName(result.profileName)}\n"

      if not details
        details = options.printProfile(current)

      resultColor = profile.color
      profileColor = current.color

      icon = null
      if direct
        resultColor = options.profile('direct').color
        profileColor = profile.color
      else if profile.name == current.name and options.isCurrentProfileStatic()
        resultColor = profileColor = profile.color
        unless opts.skipIcon
          icon = drawIcon(profile.color)
      else
        resultColor = profile.color
        profileColor = current.color

      unless opts.skipIcon
        icon ?= drawIcon(resultColor, profileColor)

      shortTitle = 'Omega: ' + currentName # TODO: I18n.
      if profile.name != currentName
        shortTitle += ' => ' + profile.name # TODO: I18n.
      if options._options['-showResultProfileOnActionBadgeText']
        badgeText = profile.name or ''
        if profile.builtin
          badgeText = dispName(profile.name + '_badge_text')
        badgeText = badgeText.substring(0, 4)

      return {
        title: chrome.i18n.getMessage('browserAction_titleWithResult', [
          currentName
          dispName(profile.name)
          details
        ])
        currentName: currentName,
        name: dispName(profile.name)
        profile: profile
        badgeText: badgeText
        shortTitle: shortTitle
        prefix: prefix
        icon: icon
        resultColor: resultColor
        profileColor: profileColor
      }
    ).catch -> return null


  storage = new OmegaTargetCurrent.Storage('local')
  state = new OmegaTargetCurrent.BrowserStorage(zeroStorage, 'omega.local.')

  if chrome?.storage?.sync or browser?.storage?.sync
    syncStorage = new OmegaTargetCurrent.SyncStorage('sync', state)
    builtInSyncStorage = new OmegaTargetCurrent.Storage('sync')
    sync = new OmegaTargetCurrent.OptionsSync(
      syncStorage, builtInSyncStorage, state
    )
    sync.transformValue = OmegaTargetCurrent.Options.transformValueForSync

  proxyImpl = OmegaTargetCurrent.proxy.getProxyImpl(Log)
  state.set({proxyImplFeatures: proxyImpl.features})
  options = new OmegaTargetCurrent.Options(storage, state, Log, sync,
    proxyImpl)

  # P1-X01：单一 badge/title/icon 状态机协调器（唯一 chrome.action 写入方）。
  indicator = new OmegaTargetCurrent.ActionIndicator(chrome.action)
  options._indicator = indicator

  # P2-GEO-01：引擎级时区控制器。构造时即注册 webNavigation/tabs/debugger 监听，
  # 这样 Service Worker 被早导航事件唤醒时也能尽早 attach；实际启用由配置决定（默认关）。
  geoDebugger = null
  try
    if globalThis.zeroGeoSpoofDebugger?.create?
      geoDebugger = globalThis.zeroGeoSpoofDebugger.create(chrome, options, Log)
      options._geoDebugger = geoDebugger
  catch e
    Log.error('geo_debugger init ==>', e)

  options._actionForUrl = actionForUrl

  options.initWithOptions(null, startupCheck)

  options.externalApi = new OmegaTargetCurrent.ExternalApi(options)
  options.externalApi.listen()

  if chrome.runtime.id != OmegaTargetCurrent.SwitchySharp.extId and false
    options.switchySharp = new OmegaTargetCurrent.SwitchySharp()
    options.switchySharp.monitor()
  if sync and options and builtInSyncStorage
    builtInSyncStorage.watch [
      BUILTINSYNCKEY
    ], (changes, opts = {}) ->
      builtInSyncConfig = changes[BUILTINSYNCKEY]
      if builtInSyncConfig
        {
          gistId, gistToken, lastGistCommit, syncUsername, syncBackendType
        } = builtInSyncConfig
        stateUpdate = {gistId, gistToken}
        stateUpdate.syncUsername = syncUsername if syncUsername?
        stateUpdate.syncBackendType = syncBackendType if syncBackendType?
        state.set(stateUpdate)
        if sync.enabled
          console.log('check gist change', lastGistCommit)
          sync.init({
            gistId, gistToken, username: syncUsername, syncBackendType
          })
          state.get({
            'lastGistCommit': ''
          }).then((syncConfig) ->
            if syncConfig.lastGistCommit isnt lastGistCommit
              console.log(
                'no match last gist commit, will check change',
                syncConfig.lastGistCommit
              )
              sync.checkChange()
          )
        else
          # try to enable sync
          state.get({
            'syncOptions': ''
            'lastGistCommit': ''
          }).then((syncConfig) ->
            return if syncConfig.lastGistCommit is lastGistCommit
            if syncConfig.syncOptions in ['pristine', 'conflict']
              state.set({
                syncOptions: 'conflict'
              }).then( ->
                options.setOptionsSync(true, {
                  gistId,
                  gistToken,
                  username: syncUsername,
                  syncBackendType,
                  useBuiltInSync: true,
                  force: true
                })
              )
          )
  tabs = new OmegaTargetCurrent.ChromeTabs(actionForUrl, indicator)
  tabs.watch()
  try
    indicator.hydrate()
  catch e
    Log.error('indicator hydrate ==>', e)
  chrome.tabs.onRemoved?.addListener (tabId) ->
    indicator.removeTab(tabId)

  options._inspect = new OmegaTargetCurrent.Inspect (url, tab) ->
    if url == tab.url
      options.clearBadge()
      tabs.processTab(tab)
      state.remove('inspectUrl')
      return

    state.set({inspectUrl: url})

    actionForUrl(url).then (action) ->
      return if not action
      parsedUrl = OmegaTargetCurrent.Url.parse(url)
      if parsedUrl.hostname == OmegaTargetCurrent.Url.parse(tab.url).hostname
        urlDisp = parsedUrl.path
      else
        urlDisp = parsedUrl.hostname

      title = chrome.i18n.getMessage(
        'browserAction_titleInspect', urlDisp) + '\n'
      title += action.title
      # 检查态（# 文本 + 结果色 + 检查标题）经协调器写入同一状态源。
      indicator.setTab(tab.id, {url: tab.url})
      indicator.setInspect(tab.id, {
        text: '#'
        color: action.resultColor
        title: title
      })
      return

  options.setProxyNotControllable(null)
  timeout = null

  proxyImpl.watchProxyChange (details) ->
    return if options.externalApi.disabled
    return unless details
    notControllableBefore = options.proxyNotControllable()
    internal = false
    noRevert = false
    switch details['levelOfControl']
      when "controlled_by_other_extensions", "not_controllable"
        reason =
          if details['levelOfControl'] == 'not_controllable'
            'policy'
          else
            'app'
        options.setProxyNotControllable(reason)
        noRevert = true
      else
        options.setProxyNotControllable(null)

    if details['levelOfControl'] == 'controlled_by_this_extension'
      internal = true
      return if not notControllableBefore
    Log.log('external proxy: ', details)

    # Chromium will send chrome.proxy.settings.onChange on extension unload,
    # just after the current extension has lost control of the proxy settings.
    # This is just annoying, and may change the currentProfileName state
    # suprisingly.
    # To workaround this issue, wait for some time before setting the proxy.
    # However this will cause some delay before the settings are processed.
    clearTimeout(timeout) if timeout?
    parsed = null
    timeout = setTimeout (->
      if parsed
        options.setExternalProfile(parsed,
          {noRevert: noRevert, internal: internal})
    ), 500

    parsed = proxyImpl.parseExternalProfile(details, options._options)
    return

  external = false
  options.currentProfileChanged = (reason) ->
    iconCache = {}

    if reason == 'external'
      external = true
    else if reason != 'clearBadge'
      external = false

    current = options.currentProfile()
    currentName = ''
    if current
      currentName = dispName(current.name)
      if current.profileType == 'VirtualProfile'
        realCurrentName = current.defaultProfileName
        currentName += " [#{dispName(realCurrentName)}]"
        current = options.profile(realCurrentName)

    details = options.printProfile(current)
    if currentName
      title = chrome.i18n.getMessage('browserAction_titleWithResult', [
        currentName, '', details])
      shortTitle = 'Omega: ' + currentName # TODO: I18n.
    else
      title = details
      shortTitle = 'Omega: ' + details # TODO: I18n.

    if external and current.profileType != 'SystemProfile'
      message = chrome.i18n.getMessage('browserAction_titleExternalProxy')
      title = message + '\n' + title
      shortTitle = 'Omega-Extern: ' + details # TODO: I18n.
      options.setBadge()

    if not current.name or not OmegaPac.Profiles.isInclusive(current)
      icon = drawIcon(current.color)
    else
      icon = drawIcon(options.profile('direct').color, current.color)

    tabs.resetAll(
      icon: icon
      title: title
      shortTitle: shortTitle
    )

  encodeError = (obj) ->
    if obj instanceof Error
      encoded =
        _error: 'error'
        name: obj.name
        message: obj.message
        stack: obj.stack
        original: obj
      if obj.code?
        encoded.code = obj.code
      if obj.ownerId?
        encoded.ownerId = obj.ownerId
      encoded
    else
      obj

  refreshActivePageIfEnabled = ->
    return if zeroStorage['omega.local.refreshOnProfileChange'] == 'false'
    chrome.tabs.query {active: true, lastFocusedWindow: true}, (tabs) ->
      url = tabs[0].pendingUrl or tabs[0].url
      return if not url
      return if url.substr(0, 6) == 'chrome'
      return if url.substr(0, 6) == 'about:'
      return if url.substr(0, 4) == 'moz-'
      if tabs[0].pendingUrl
        chrome.tabs.update(tabs[0].id, {url: url})
      else
        chrome.tabs.reload(tabs[0].id, {bypassCache: true})


  resetAllOptions = ->
    options.ready.then ->
      options._watchStop?()
      options._syncWatchStop?()
      Promise.all([
        chrome.storage.sync.clear(),
        chrome.storage.local.clear()
      ])
  # Accept-Language 只能由网络层改写，页面脚本改不了。
  # MV3 用 declarativeNetRequest 的动态规则实现，规则 id 固定便于覆盖。
  acceptLanguageRuleId = 9001
  setAcceptLanguage = (cfg) ->
    return Promise.resolve() unless chrome?.declarativeNetRequest?
    enabled = !!(cfg and cfg.enabled and cfg.locale)
    clear = ->
      chrome.declarativeNetRequest.updateDynamicRules(
        removeRuleIds: [acceptLanguageRuleId]).catch(->)
    unless enabled
      return clear()
    primary = String(cfg.locale).split('-')[0]
    value = if primary and primary != cfg.locale
      "#{cfg.locale},#{primary};q=0.9"
    else
      String(cfg.locale)
    chrome.declarativeNetRequest.updateDynamicRules(
      removeRuleIds: [acceptLanguageRuleId]
      addRules: [{
        id: acceptLanguageRuleId
        priority: 1
        action:
          type: 'modifyHeaders'
          requestHeaders: [{
            header: 'accept-language'
            operation: 'set'
            value: value
          }]
        condition:
          urlFilter: '*'
          resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest',
            'script', 'stylesheet', 'image', 'font', 'media', 'other']
      }]
    ).catch((err) ->
      Log.error('setAcceptLanguage ==>', err)
    )

  # 配置可能来自选项页、导入或另一标签页，统一在后台跟随存储变化下发，
  # 避免每个页面都发一条消息、也避免漏掉非选项页的改动。
  options.ready.then ->
    applyAcceptLanguage = (cfg) ->
      # P3-GEO-09：只有 custom 模式才改写请求头；match 模式的语言是逐站点推断的，请求头层按浏览器默认。
      mode = if cfg and cfg.localeMode in ['off', 'match', 'custom'] then cfg.localeMode else (if cfg and cfg.localeEnabled then 'custom' else 'off')
      setAcceptLanguage(
        enabled: !!(mode is 'custom' and cfg.localeEnabled and cfg.locale)
        locale: if cfg then cfg.locale else ''
      )
    applyAcceptLanguage(options.getAll()['signalSpoof'])
    options.watch (changes) ->
      return unless changes and changes['signalSpoof']
      applyAcceptLanguage(changes['signalSpoof'])

  # P1-X01：GeoSpoof 配置从选项页 / 导入 / 其它标签页改动时同步到协调器，
  # 由它统一决定 badge 背景色与 title 状态行（总关时不接管颜色）。
  options.ready.then ->
    # P3-GEO-01：session 档位需要跨页面/跨 SW 重启稳定的会话种子：
    # storage.session 在浏览器会话内持久，镜像到 local 供 content script 同步读取。
    precisionSyncSession = ->
      P = globalThis.GeoSpoofPrecision
      return unless P?.SESSION_CACHE_KEY? and chrome.storage?.local?.set?
      apply = (sid) ->
        try
          chrome.storage.local.set
            geoSpoofPrecision:
              sessionId: String(sid)
              updatedAt: Date.now()
        catch e
          Log.error('precision session mirror ==>', e)
      sessionStorage = chrome.storage?.session
      unless sessionStorage?.get? and sessionStorage?.set?
        apply(Math.floor(Math.random() * 4294967294) + 1)
        return
      try
        sessionStorage.get P.SESSION_CACHE_KEY, (items) ->
          return if chrome.runtime?.lastError
          sid = if items then items[P.SESSION_CACHE_KEY] else null
          if sid? and isFinite(Number(sid)) and Number(sid) > 0
            apply(Number(sid))
            return
          fresh = Math.floor(Math.random() * 4294967294) + 1
          payload = {}
          payload[P.SESSION_CACHE_KEY] = fresh
          try
            sessionStorage.set payload, -> apply(fresh)
          catch e
            Log.error('precision session set ==>', e)
        return
      catch e
        Log.error('precision session get ==>', e)

    # P3-GEO-01：hour/day 档位只用一次性 chrome.alarms（SW 无常驻定时器，禁止 setInterval）。
    applyPrecisionCadence = ->
      P = globalThis.GeoSpoofPrecision
      cfg = null
      try
        cfg = if options.getGeoSpoofConfig? then options.getGeoSpoofConfig() else null
      catch e
        cfg = null
      if cfg?.enabled is true
        precisionSyncSession()
      return unless chrome.alarms?
      try
        chrome.alarms.clear 'precision-rollover'
      catch e
        Log.error('precision alarm clear ==>', e)
      return unless P? and cfg? and cfg.enabled is true
      loc = cfg.locationPrecision
      return unless loc? and loc.mode is 'approximate'
      cadence = P.normalizeCadence(cfg.precisionCadence)
      return unless cadence is 'hour' or cadence is 'day'
      now = Date.now()
      seed = (Number(cfg.precisionSeed) or 0) >>> 0
      nextAt = P.nextRolloverAt(seed, cadence, now)
      return unless isFinite(nextAt)
      whenMs = Math.max(nextAt, now + 1000)
      try
        chrome.alarms.create 'precision-rollover', {when: whenMs}
      catch e
        Log.error('precision alarm create ==>', e)

    applyGeoConfig = ->
      cfg = null
      try
        cfg = if options.getGeoSpoofConfig? then options.getGeoSpoofConfig() else null
      catch e
        cfg = null
      indicator.setGeoConfig(cfg)
      try
        geoDebugger?.applyConfig(cfg)
      catch e
        Log.error('geo_debugger apply ==>', e)
      try
        applyPrecisionCadence()
      catch e
        Log.error('precision cadence apply ==>', e)
    applyGeoConfig()
    options.watch (changes) ->
      return unless changes
      return unless Object::hasOwnProperty.call(changes, 'geoSpoof')
      applyGeoConfig()
    if chrome.alarms?.onAlarm?.addListener?
      chrome.alarms.onAlarm.addListener (alarm) ->
        return unless alarm and alarm.name is 'precision-rollover'
        try
          applyPrecisionCadence()
        catch e
          Log.error('precision alarm handler ==>', e)

  # P2-GEO-02：site groups 下载 / 缓存 / 每周刷新 / 后台求值。
  # 不在启动时下载；只有 geosite: 规则真正被求值（首次使用）或手动更新时才联网。
  siteGroups = null
  try
    if OmegaTargetCurrent.SiteGroups?.createChromeManager?
      siteGroups = OmegaTargetCurrent.SiteGroups.createChromeManager(chrome, {
        getGeoConfig: -> if options?.getGeoSpoofConfig? then options.getGeoSpoofConfig() else null
      })
      if chrome.alarms?.create? and chrome.alarms?.get?
        chrome.alarms.get OmegaTargetCurrent.SiteGroups.SITE_GROUPS_ALARM, (existing) ->
          lastError = chrome.runtime.lastError
          return if existing
          try
            chrome.alarms.create OmegaTargetCurrent.SiteGroups.SITE_GROUPS_ALARM, {
              periodInMinutes: OmegaTargetCurrent.SiteGroups.SITE_GROUPS_REFRESH_PERIOD_MINUTES
            }
          catch e
            Log.error('site-groups alarm create ==>', e)
      chrome.alarms?.onAlarm?.addListener (alarm) ->
        return unless alarm and alarm.name is OmegaTargetCurrent.SiteGroups.SITE_GROUPS_ALARM
        # 仅在用过站点组（已有缓存数据或求过 geosite:）时刷新，未使用不发起网络请求。
        return unless siteGroups?.isInUse?()
        try
          siteGroups.refresh({force: false, reason: 'alarm'}).catch (err) ->
            Log.error('site-groups alarm refresh ==>', err)
        catch e
          Log.error('site-groups alarm refresh ==>', e)
  catch e
    siteGroups = null
    Log.error('siteGroups init ==>', e)

  # P3-GEO-02：VPN 同步（公网 IP 检测 → 地理定位 → 写入位置/时区）。
  # watcher 在顶层同步安装（幂等，只读 proxy）；启动自动同步在 options.ready 后触发，
  # 默认 vpnSyncEnabled=false，不启用时不发起任何网络请求。
  vpnSync = null
  try
    if globalThis.zeroVpnSync?.create?
      vpnSync = globalThis.zeroVpnSync.create(chrome, options, Log)
      options._vpnSync = vpnSync
      vpnSync.installWatchers()
      options.ready.then ->
        vpnSync?.startupSync?()
  catch e
    vpnSync = null
    Log.error('vpnSync init ==>', e)

  chrome.runtime.onMessage.addListener (request, sender, respond) ->
    return unless request and request.method
    # P2-GEO-02：站点组后台求值 / 状态 / 立即更新；页面只收到是否在范围等最小结果。
    if siteGroups? and OmegaTargetCurrent.SiteGroups.MESSAGE_METHODS.indexOf(request.method) >= 0
      siteGroups.handleMessage(request).then((result) ->
        respond(result) if result?
      ).catch (error) ->
        Log.error(request.method + ' ==>', error)
        respond(error: encodeError(error))
      return true
    # P1-GEO-10 / P1-X01：跨源 iframe 的内容脚本经后台取顶层 URL 做作用域判定。
    # sender.tab.url 始终是顶层文档 URL（内容脚本 all_frames 注入到子帧）。
    if request.method == 'geoSpoofTopUrl'
      url = if sender?.tab?.url then sender.tab.url else null
      try respond(result: {url: url})
      return
    # P1-X01：内容脚本注入成功回执（每 frame 一次，按 tabId 去重由协调器负责）。
    if request.method == 'geoSpoofInjected'
      tabId = sender?.tab?.id
      if tabId?
        try
          indicator.markInjected(tabId, {
            label: request.label
            siteLocationId: request.siteLocationId
          })
        catch e
          Log.error('geoSpoofInjected ==>', e)
      return if request.noReply
      try respond(result: true)
      return
    if request.method == 'setAcceptLanguage'
      options.ready.then(-> setAcceptLanguage(request.args?[0])).then(->
        respond(result: true)
      ).catch((error) ->
        respond(error: encodeError(error))
      )
      return true
    # P3-GEO-02：手动 SYNC_VPN / 停用 DISABLE_VPN_SYNC / 状态查询（启动与自动 resync 在 vpnSync 内部）。
    if vpnSync? and (request.method == 'SYNC_VPN' or request.method == 'DISABLE_VPN_SYNC' or request.method == 'vpnSyncStatus')
      options.ready.then ->
        if request.method == 'SYNC_VPN'
          vpnSync.manualSync(request.args?[0] ? {})
        else if request.method == 'DISABLE_VPN_SYNC'
          vpnSync.disableVpnSync()
        else
          vpnSync.getStatus()
      .then((result) ->
        respond(result)
      ).catch (error) ->
        Log.error(request.method + ' ==>', error)
        respond(error: encodeError(error))
      return true
    options.ready.then ->
      if request.method == 'resetAllOptions'
        target = globalThis
        method = resetAllOptions
      else if request.method == 'getState'
        target = state
        method = state.get
      else if request.method == 'setState'
        target = state
        method = state.set
      else
        target = options
        method = target[request.method]
      if typeof method != 'function'
        Log.error("No such method #{request.method}!")
        respond(
          error:
            reason: 'noSuchMethod'
        )
        return

      promise = Promise.resolve().then -> method.apply(target, request.args)
      if request.refreshActivePage
        promise.then refreshActivePageIfEnabled
      return if request.noReply

      promise.then (result) ->
        if request.method == 'updateProfile'
          for own key, value of result
            result[key] = encodeError(value)
        respond(result: result)

      promise.catch (error) ->
        Log.error(request.method + ' ==>', error)
        respond(error: encodeError(error))

    # Wait for my response!
    return true unless request.noReply
globalThis.zeroBackground = zeroBackground
