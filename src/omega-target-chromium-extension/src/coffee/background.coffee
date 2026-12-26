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

  # T11（GEO F1）：已打开标签页热更新广播器（geo_fanout.js，由 x-background.js 先加载）。
  # 配置变化 / 精度闹钟到点后把三键快照推给全部 http(s) 标签页；无接收端只记日志。
  geoFanout = null
  try
    if globalThis.zeroGeoFanout?.createFanout?
      geoFanout = globalThis.zeroGeoFanout.createFanout(chrome, Log)
  catch e
    geoFanout = null
    Log.error('geoFanout init ==>', e)
  # v2 性能：storage.session 标记「本次浏览器会话里可能仍有页面处于 GeoSpoof 激活态」。
  # 仅当标记不为 true 且运行期配置确定全关时，SW 冷启才跳过无意义的全标签广播；
  # 若曾激活过（标记为 true），即使当前读到关闭也会广播一次以撤销页面上的注入。
  GEO_PAGES_ACTIVE_KEY = 'geoSpoofPagesActive'
  geoRuntimeMayBeActive = -> true
  geoPagesMarkerLast = null
  markGeoPagesActive = (active) ->
    active = !!active
    return if geoPagesMarkerLast is active
    try
      sessionArea = chrome?.storage?.session
      return unless sessionArea? and typeof sessionArea.set == 'function'
      geoPagesMarkerLast = active
      payload = {}
      payload[GEO_PAGES_ACTIVE_KEY] = active
      ret = sessionArea.set(payload, -> try chrome.runtime.lastError)
      if ret?.then?
        ret.then((-> return), (-> geoPagesMarkerLast = null))
    catch e
      geoPagesMarkerLast = null
    return
  readGeoPagesMarker = (cb) ->
    done = false
    finish = (value) ->
      return if done
      done = true
      geoPagesMarkerLast = !!value
      cb(!!value)
      return
    try
      sessionArea = chrome?.storage?.session
      unless sessionArea? and typeof sessionArea.get == 'function'
        finish(true)
        return
      ret = sessionArea.get GEO_PAGES_ACTIVE_KEY, (items) ->
        try
          if chrome?.runtime?.lastError
            finish(true)
          else
            finish(!!(items and items[GEO_PAGES_ACTIVE_KEY]))
        catch e
          finish(true)
        return
      if ret?.then?
        ret.then(((items) -> finish(!!(items and items[GEO_PAGES_ACTIVE_KEY]))), (-> finish(true)))
    catch e
      finish(true)
    return
  notifyGeoSpoofTabs = ->
    return unless geoFanout?
    try
      active = true
      try
        active = !!geoRuntimeMayBeActive()
      catch e
        active = true
      # 可能激活：先记账再广播，宁可多一次保守广播也不能漏掉关闭时的撤销广播。
      markGeoPagesActive(true) if active
      promise = geoFanout.notify?()
      if promise?.then?
        promise.then((res) =>
          markGeoPagesActive(false) unless active
          return
        )
        promise.catch?((err) -> Log.error('geoSpoof fanout ==>', err))
      else
        markGeoPagesActive(false) unless active
    catch e
      Log.error('geoSpoof fanout ==>', e)
    return

  # v2：chrome.debugger 引擎级时区已彻底移除（避免 Chrome「已开始调试此浏览器」提示条与额外权限）。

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
        backendType = syncBackendType or 'gist'
        # T11：只写入远端实际给出的字段，避免 undefined 覆盖本地已有 State。
        stateUpdate = {}
        stateUpdate.gistId = gistId if gistId?
        stateUpdate.gistToken = gistToken if gistToken?
        stateUpdate.syncUsername = syncUsername if syncUsername?
        stateUpdate.syncBackendType = syncBackendType if syncBackendType?
        state.set(stateUpdate) if Object.keys(stateUpdate).length > 0
        if sync.enabled
          console.log('check gist change', lastGistCommit)
          initPromise = null
          try
            initPromise = sync.init({
              gistId, gistToken, username: syncUsername, syncBackendType: backendType
            })
          catch err
            Log.error('builtInSync checkChange ==>', err)
          if initPromise?.then?
            initPromise.then( ->
              state.get({
                'lastGistCommit': ''
              }).then((syncConfig) ->
                if syncConfig.lastGistCommit isnt lastGistCommit
                  console.log(
                    'no match last gist commit, will check change',
                    syncConfig.lastGistCommit
                  )
                  sync.checkChange()
              ).catch (err) ->
                Log.error('builtInSync state read ==>', err)
            ).catch (err) ->
              Log.error('builtInSync checkChange ==>', err)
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
                try
                  p = options.setOptionsSync(true, {
                    gistId,
                    gistToken,
                    username: syncUsername,
                    syncBackendType: backendType,
                    useBuiltInSync: true,
                    force: true
                  })
                catch err
                  Log.error('builtInSync enable ==>', err)
                  return
                if p?.catch?
                  # T11：内置同步配置到达但恢复失败（网络/凭据/远端冲突）时不吞错，
                  # 记日志并保持 conflict 状态，等待下次配置到达或用户在界面重试。
                  p.catch (err) ->
                    Log.error('builtInSync enable ==>', err)
              ).catch (err) ->
                Log.error('builtInSync state ==>', err)
          ).catch (err) ->
            Log.error('builtInSync state read ==>', err)
  tabs = new OmegaTargetCurrent.ChromeTabs(actionForUrl, indicator)
  tabs.watch()
  try
    indicator.hydrate()
  catch e
    Log.error('indicator hydrate ==>', e)
  chrome.tabs.onRemoved?.addListener (tabId) ->
    indicator.removeTab(tabId)
    # T11：tab 关闭时移除其 match 模式的 Accept-Language session 规则。
    try
      clearAcceptLanguageForTab(tabId)
    catch e
      Log.error('tabs.onRemoved cleanup ==>', e)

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
      # T11（zo-api 规则集导入）：严格模式的逐行错误 errors 与参数 args 原样透传给 UI，
      # 否则解码后只剩 message，导入界面无法按行定位。只保留可 JSON 化的安全字段。
      if Array.isArray(obj.args)
        encoded.args = for arg in obj.args
          if arg is null or typeof arg in ['string', 'number', 'boolean'] then arg
          else String(arg)
      if Array.isArray(obj.errors)
        encoded.errors = for item in obj.errors when item? and typeof item == 'object'
          out = {}
          for key in ['line', 'reason', 'code', 'message', 'source']
            out[key] = item[key] if item[key]?
          out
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
        chrome.storage.local.clear(),
        clearAllAcceptLanguageTabs()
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

  # T11（GEO 5.4 / G6）：match 模式下内容脚本按站点最终 cfg 算出 Accept-Language，
  # 经 geoSpoofInjected 回执的可选字段 acceptLanguage:{mode,locale,value} 上报；后台用
  # declarativeNetRequest 的 **session rules** 按 tab 下发请求头（不动 custom 模式的全局
  # 动态规则 9001）。规则 id = 10000 + tabId，只能命中该 tab；切离 match、回执不带值或
  # tab 关闭时移除。API 不可用（旧内核/权限被撤）时静默降级为不改写请求头。
  acceptLanguageSessionTabs = {}
  acceptLanguageSessionRuleId = (tabId) ->
    if globalThis.zeroGeoFanout?.acceptLanguageSessionRuleId?
      return globalThis.zeroGeoFanout.acceptLanguageSessionRuleId(tabId)
    10000 + ((Number(tabId) % 40000 + 40000) % 40000)
  clearAcceptLanguageForTab = (tabId) ->
    unless tabId? and acceptLanguageSessionTabs[tabId]
      return Promise.resolve()
    delete acceptLanguageSessionTabs[tabId]
    return Promise.resolve() unless chrome?.declarativeNetRequest?.updateSessionRules?
    try
      ret = chrome.declarativeNetRequest.updateSessionRules(
        removeRuleIds: [acceptLanguageSessionRuleId(tabId)])
      return Promise.resolve(ret).catch(->) if ret?.then?
    catch e
      Log.error('acceptLanguage tab rule clear ==>', e)
    Promise.resolve()
  clearAllAcceptLanguageTabs = ->
    ids = Object.keys(acceptLanguageSessionTabs)
    return Promise.resolve() unless ids.length > 0
    for id in ids
      delete acceptLanguageSessionTabs[id]
    return Promise.resolve() unless chrome?.declarativeNetRequest?.updateSessionRules?
    try
      ret = chrome.declarativeNetRequest.updateSessionRules(
        removeRuleIds: (acceptLanguageSessionRuleId(id) for id in ids))
      return Promise.resolve(ret).catch(->) if ret?.then?
    catch e
      Log.error('acceptLanguage tab rules clear ==>', e)
    Promise.resolve()
  setAcceptLanguageForTab = (tabId, decision) ->
    return Promise.resolve() unless tabId? and chrome?.declarativeNetRequest?.updateSessionRules?
    rule = null
    try
      if globalThis.zeroGeoFanout?.buildAcceptLanguageSessionRule?
        rule = globalThis.zeroGeoFanout.buildAcceptLanguageSessionRule(tabId, decision)
    catch e
      Log.error('setAcceptLanguage tab rule build ==>', e)
      rule = null
    unless rule?
      return clearAcceptLanguageForTab(tabId)
    ruleId = rule.id
    try
      ret = chrome.declarativeNetRequest.updateSessionRules(
        removeRuleIds: [ruleId]
        addRules: [rule])
      acceptLanguageSessionTabs[tabId] = true
      if ret?.then?
        return Promise.resolve(ret).catch((err) ->
          delete acceptLanguageSessionTabs[tabId]
          Log.error('setAcceptLanguage tab ==>', err)
        )
    catch e
      Log.error('setAcceptLanguage tab ==>', e)
    Promise.resolve()

  # 配置可能来自选项页、导入或另一标签页，统一在后台跟随存储变化下发，
  # 避免每个页面都发一条消息、也避免漏掉非选项页的改动。
  options.ready.then ->
    applyAcceptLanguage = (cfg) ->
      # P3-GEO-09：custom 模式由全局动态规则（9001）改写；match 模式的语言逐站点推断，
      # 由内容脚本回执带 acceptLanguage 后按 tab 下发 session 规则；离开 match 时清理之。
      mode = if cfg and cfg.localeMode in ['off', 'match', 'custom'] then cfg.localeMode else (if cfg and cfg.localeEnabled then 'custom' else 'off')
      setAcceptLanguage(
        enabled: !!(mode is 'custom' and cfg.localeEnabled and cfg.locale)
        locale: if cfg then cfg.locale else ''
      )
      clearAllAcceptLanguageTabs() if mode isnt 'match'
    applyAcceptLanguage(options.getAll()['signalSpoof'])
    options.watch (changes) ->
      return unless changes and changes['signalSpoof']
      applyAcceptLanguage(changes['signalSpoof'])
      # T11：signalSpoof（语言/WebRTC/反指纹）变化同样推给已打开页面重算配置。
      notifyGeoSpoofTabs()

  # P1-X01：GeoSpoof 配置从选项页 / 导入 / 其它标签页改动时同步到协调器，
  # 由它统一决定 badge 背景色与 title 状态行（总关时不接管颜色）。
  options.ready.then ->
    # T11（GEO F1/F2）：一次性精度节拍钟与 session 镜像委托给 geo_fanout.js
    # （PrecisionCadence，由 x-background.js 先加载）；hour/day 仅用一次性
    # chrome.alarms，到点推进镜像/重设下一次边界后经回调广播（无 setInterval）。
    precisionCadence = null
    try
      if globalThis.zeroGeoFanout?.createPrecisionCadence?
        precisionCadence = globalThis.zeroGeoFanout.createPrecisionCadence(
          chrome
          (-> if options?.getGeoSpoofConfig? then options.getGeoSpoofConfig() else null)
          Log)
    catch e
      precisionCadence = null
      Log.error('precision cadence init ==>', e)

    # v2 性能：默认回调仍是一次广播；启动时若确定全关且无激活标记，传空回调只维护闹钟/镜像。
    applyPrecisionCadence = (onApplied) ->
      return unless precisionCadence?
      if typeof onApplied == 'function'
        precisionCadence.apply(onApplied)
      else
        precisionCadence.apply(notifyGeoSpoofTabs)

    # T11（GEO 7.1）：WebRTC 网络层防泄漏（chrome.privacy.network.webRTCIPHandlingPolicy）
    # 委托给 geo_fanout.js 的 WebRtcPrivacyPolicy：总开关与 webrtcEnabled 同时为真时设为
    # disable_non_proxied_udp，否则 clear 还原；权限被策略移除/API 不可用时静默降级。
    webrtcPolicy = null
    try
      if globalThis.zeroGeoFanout?.createWebRtcPrivacy?
        webrtcPolicy = globalThis.zeroGeoFanout.createWebRtcPrivacy(chrome, Log)
    catch e
      webrtcPolicy = null
      Log.error('webrtc privacy init ==>', e)
    applyWebRtcPrivacy = (cfg) ->
      return unless webrtcPolicy?
      webrtcPolicy.apply(cfg)

    # 运行期是否可能仍有页面处于激活态：与内容脚本 isRawActive 同口径（位置 / 语言 / WebRTC）。
    # 读不到完整配置时保守返回 true（照常广播）。
    geoRuntimeMayBeActive = ->
      try
        geo = if options.getGeoSpoofConfig? then options.getGeoSpoofConfig() else null
        signals = if options.getSignalSpoofConfig? then options.getSignalSpoofConfig() else null
        return true unless geo? and signals?
        return true if geo.enabled == true or signals.webrtcEnabled == true
        mode = if signals.localeMode in ['off', 'match', 'custom'] then signals.localeMode else (if signals.localeEnabled then 'custom' else 'off')
        return mode isnt 'off'
      catch e
        return true

    applyGeoConfig = (skipBroadcast = false) ->
      cfg = null
      try
        cfg = if options.getGeoSpoofConfig? then options.getGeoSpoofConfig() else null
      catch e
        cfg = null
      indicator.setGeoConfig(cfg)
      # v2：不再有 debugger 引擎级时区控制器。
      try
        applyWebRtcPrivacy(cfg)
      catch e
        Log.error('webrtc privacy apply ==>', e)
      cadenceNotified = false
      try
        if precisionCadence?
          # 精度节拍 apply 在镜像写完（或禁用时立即）回调一次；v2 性能：关闭态启动传空回调跳过广播。
          if skipBroadcast
            applyPrecisionCadence(->)
          else
            applyPrecisionCadence()
          cadenceNotified = true
      catch e
        Log.error('precision cadence apply ==>', e)
        cadenceNotified = false
      # T11（GEO F1）：把最新三键快照广播给已打开的 http(s) 标签页；内容脚本重算配置
      # 并 dispatch geospoof:config（不重新注入）。精度镜像写完后由 applyPrecisionCadence
      # 回调触发（携带新的 updatedAt）；v2 性能：每次 apply 只广播一次（原来节拍回调之外
      # 又无条件 notify 一遍，导致每个标签每次配置变化收到两份相同 geoSpoofUpdate）。
      unless cadenceNotified or skipBroadcast
        notifyGeoSpoofTabs()
    # 启动：先读 session 激活标记；仅「标记不为 true 且当前确定全关」才跳过首次广播。
    readGeoPagesMarker (markerActive) ->
      skipBroadcast = false
      try
        skipBroadcast = !markerActive and not geoRuntimeMayBeActive()
      catch e
        skipBroadcast = false
      applyGeoConfig(skipBroadcast)
      return
    options.watch (changes) ->
      return unless changes
      return unless Object::hasOwnProperty.call(changes, 'geoSpoof')
      applyGeoConfig()
    if chrome.alarms?.onAlarm?.addListener?
      chrome.alarms.onAlarm.addListener (alarm) ->
        return unless alarm and alarm.name is 'precision-rollover'
        try
          # 到点：推进 session 镜像、重设下一次一次性闹钟并广播（页面按新时间桶取新 seed）。
          if precisionCadence?.handleAlarm?(alarm, notifyGeoSpoofTabs)
            return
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
      # T11：热更新后的 language 通知（update:true）只同步/移除该 tab 的会话规则，
      # 不算新注入、不触发 markInjected（badge「已注入」语义只由首次回执决定）。
      isUpdate = request.update is true
      if tabId?
        unless isUpdate
          try
            indicator.markInjected(tabId, {
              label: request.label
              siteLocationId: request.siteLocationId
            })
          catch e
            Log.error('geoSpoofInjected ==>', e)
        # T11（GEO 5.4/G6）：match 模式逐站点语言由内容脚本按最终 cfg 计算并随回执上报；
        # 后台只为该 tab 写/清 Accept-Language 的 session 规则（见 setAcceptLanguageForTab）。
        if Object::hasOwnProperty.call(request, 'acceptLanguage')
          try
            setAcceptLanguageForTab(tabId, request.acceptLanguage)
          catch e
            Log.error('geoSpoofInjected acceptLanguage ==>', e)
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
        promise.then(refreshActivePageIfEnabled).catch (error) ->
          Log.error('refreshActivePage ==>', error)
      return if request.noReply

      # 成功链与失败链合并成一条：单独挂 promise.then(...) 会派生出未处理的子 Promise，
      # 任何方法抛错都会被 Bluebird 额外记一条 Unhandled rejection。
      promise.then (result) ->
        if request.method == 'updateProfile'
          for own key, value of result
            result[key] = encodeError(value)
        respond(result: result)
      .catch (error) ->
        Log.error(request.method + ' ==>', error)
        respond(error: encodeError(error))

    # Wait for my response!
    return true unless request.noReply
globalThis.zeroBackground = zeroBackground
