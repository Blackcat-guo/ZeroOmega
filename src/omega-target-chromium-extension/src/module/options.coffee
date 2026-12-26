OmegaTarget = require('omega-target')
OmegaPac = OmegaTarget.OmegaPac
Promise = OmegaTarget.Promise
querystring = require('querystring')
WebRequestMonitor = require('./web_request_monitor')
ChromePort = require('./chrome_port')
fetchUrl = require('./fetch_url')
Url = require('url')
GistSyncImpl = require('./sync/sync_impl_gist')

TEMPPROFILEKEY = 'tempProfileState'

class ChromeOptions extends OmegaTarget.Options
  _inspect: null
  _actionForUrl: null
  # P1-X01：由 background 注入的 badge/title/icon 单一状态机协调器。
  _indicator: null

  fetchUrl: fetchUrl
  _networkInspectPorts: []

  constructor: (args...) ->
    super(args...)

    chrome.runtime.onConnect.addListener((port) =>
      return if port.name isnt 'network-inspect'
      # 关闭网络检测后不再偷偷创建监视器：仅在选项开启时才惰性建立。
      @setMonitorWebRequests(true) if @_monitorWebRequests and not @_requestMonitor?
      port.postMessage({
        type: 'connected'
      })
      onMessage = (msg) =>
        switch msg.type
          when 'init'
            requestTabId = msg.tabId
            tabInfo = @_requestMonitor?.tabInfo or {}
            _tabInfo = {}
            if requestTabId
              _tabInfo[requestTabId] = tabInfo[requestTabId] if tabInfo[requestTabId]?
            else
              _tabInfo = tabInfo
            port.postMessage({
              type: 'init'
              data: _tabInfo
            })
      port.onMessage.addListener(onMessage)
      @_networkInspectPorts.push(port)
      disConnect = =>
        port.onMessage.removeListener(onMessage)
        port.onDisconnect.removeListener(disConnect)
        pos = 0
        while pos >= 0
          pos = @_networkInspectPorts.indexOf(port)
          if pos >= 0
            @_networkInspectPorts.splice(pos, 1)
        # 没有页面再观察且选项已关闭时，确保监视器被销毁。
        if @_networkInspectPorts.length == 0 and not @_monitorWebRequests and @_requestMonitor?
          @_destroyRequestMonitor()
      port.onDisconnect.addListener(disConnect)
    )

    chrome.alarms.onAlarm.addListener (alarm) =>
      switch alarm.name
        when 'omega.updateProfile'
          @ready.then( =>
            @updateProfile()
          )
    chrome.contextMenus?.onClicked.addListener((info, tab) =>
      @ready.then( =>
        switch info.menuItemId
          when 'enableQuickSwitch'
            changes = {}
            changes['-enableQuickSwitch'] = info.checked
            setOptions = @_setOptions(changes)
            if info.checked and not @_quickSwitchCanEnable
              setOptions.then ->
                chrome.tabs.create(
                  url: chrome.runtime.getURL('options.html#/ui')
                )
      )
    )

    chrome.action.onClicked.addListener (tab) =>
      if browser?.proxy?.onRequest?
        browser.permissions.request({origins: ["<all_urls>"]})
      @ready.then( =>
        @clearBadge()
        if not @_options['-enableQuickSwitch']
          # If we reach here, then the browser does not support popup.
          # Let's open the popup page in a tab.
          chrome.tabs.create(url: 'popup/index.html')
          return
        profiles = @_options['-quickSwitchProfiles']
        index = profiles.indexOf(@_currentProfileName)
        index = (index + 1) % profiles.length
        @applyProfile(profiles[index]).then =>
          if @_options['-refreshOnProfileChange']
            url = tab.pendingUrl or tab.url
            return if not url
            return if url.substr(0, 6) == 'chrome'
            return if url.substr(0, 6) == 'about:'
            return if url.substr(0, 4) == 'moz-'
            if tab.pendingUrl
              chrome.tabs.update(tab.id, {url: url})
            else
              chrome.tabs.reload(tab.id)
      )

  init: (startupCheck) ->
    super(startupCheck)
    # T11（订阅自动更新调度）：SW 唤醒/扩展更新后按持久化的 -downloadInterval 校准
    # omega.updateProfile 周期闹钟（扩展更新/禁用再启用会清空既有 alarms；create 同名幂等）。
    @ready.then =>
      try
        @ensureDownloadSchedule()
      catch e
        @log?.error?('ensureDownloadSchedule ==>', e)
    @ready.then =>
      chrome.storage.session
      .get(TEMPPROFILEKEY).then((tempProfileState = {}) =>
        tempProfileState = tempProfileState[TEMPPROFILEKEY]
        # tempProfileState =
        # { _tempProfile,
        # _tempProfileActive}
        if tempProfileState
          @_tempProfile = tempProfileState._tempProfile
          @_tempProfile.rules.forEach((_rule) =>
            key = OmegaPac.Profiles.nameAsKey(_rule.profileName)
            @_tempProfileRulesByProfile[key] =
              @_tempProfileRulesByProfile[key] or []
            @_tempProfileRulesByProfile[key].push(_rule)
            condition = _rule.condition
            domain = condition.pattern.substring(2)
            @_tempProfileRules[domain] = _rule
          )
          #@_tempProfileRules = tempProfileState._tempProfileRules
          #@_tempProfileRulesByProfile =
          #  tempProfileState._tempProfileRulesByProfile
          @_tempProfileActive = tempProfileState._tempProfileActive
          OmegaPac.Profiles.updateRevision(@_tempProfile)
          console.log('apply temp state profile', @_currentProfileName)
          @applyProfile(@_currentProfileName)
        )
    @ready

  addTempRule: (domain, profileName, toggle) ->
    super(domain, profileName, toggle).then =>
      _zeroState = {}
      _zeroState[TEMPPROFILEKEY] = {
        _tempProfile: @_tempProfile
        _tempProfileActive: @_tempProfileActive
      }
      chrome.storage.session.set(_zeroState)
  updateProfile: (args...) ->
    super(args...).then (results) ->
      error = false
      for own profileName, result of results
        if result instanceof Error
          error = true
          break
      if error
        # TODO(catus): Find a better way to notify the user.
        ###
        @setBadge(
          text: '!'
          color: '#faa732'
          title: chrome.i18n.getMessage('browserAction_titleDownloadFail')
        )
        ###
      return results

  _proxyNotControllable: null
  proxyNotControllable: -> @_proxyNotControllable
  setProxyNotControllable: (reason, badge) ->
    @_proxyNotControllable = reason
    if reason
      @_state.set({'proxyNotControllable': reason})
      @setBadge(badge)
    else
      @_state.remove(['proxyNotControllable'])
      @clearBadge()

  _badgeTitle: null
  setBadge: (options) ->
    if not options
      options =
        if @_proxyNotControllable
          text: '='
          color: '#da4f49'
        else
          text: '?'
          color: '#49afcd'
    # P1-X01：badge 写入改道协调器（无协调器时保留旧的直接写入以便独立使用）。
    if @_indicator?
      @_badgeTitle = options.title ? null
      @_indicator.setProxyBadge({
        text: options.text
        color: options.color
        title: options.title ? null
      })
    else
      chrome.action.setBadgeText(text: options.text)
      chrome.action.setBadgeBackgroundColor(color: options.color)
      if options.title
        @_badgeTitle = options.title
        chrome.action.setTitle(title: options.title)
      else
        @_badgeTitle = null
  clearBadge: ->
    return if @externalApi.disabled
    if @_badgeTitle
      @currentProfileChanged('clearBadge')
    if @_proxyNotControllable
      @setBadge()
    else
      if @_indicator?
        @_badgeTitle = null
        @_indicator.setProxyBadge(null)
      else
        chrome.action.setBadgeText?(text: '')
    return

  _quickSwitchCanEnable: false
  setQuickSwitch: (quickSwitch, canEnable) ->
    @_quickSwitchCanEnable = canEnable
    if quickSwitch
      chrome.action.setPopup({popup: ''})
    else
      chrome.action.setPopup({popup: globalThis.POPUPHTMLURL})

    chrome.contextMenus?.update('enableQuickSwitch', {checked: !!quickSwitch})
    Promise.resolve()

  setInspect: (settings) ->
    if @_inspect
      if settings.showMenu
        @_inspect.enable()
      else
        @_inspect.disable()
    return Promise.resolve()

  _requestMonitor: null
  _monitorWebRequests: false
  _tabRequestInfoPorts: null
  _tabRequestInfoListener: null

  # 销毁监视器：停止监听并释放缓存，之后可被重新开启。
  _destroyRequestMonitor: ->
    monitor = @_requestMonitor
    @_requestMonitor = null
    @_tabRequestInfoPorts = null
    try
      monitor?.stop?()
    catch e
      console.log('error:', e)
    return

  # tabRequestInfo 端口监听只注册一次，避免重复开关后累积监听器。
  _ensureTabRequestInfoListener: ->
    return if @_tabRequestInfoListener
    @_tabRequestInfoListener = (rawPort) =>
      return unless rawPort.name == 'tabRequestInfo'
      return unless @_monitorWebRequests and @_requestMonitor?
      tabId = null
      port = new ChromePort(rawPort)
      port.onMessage.addListener (msg) =>
        return unless @_requestMonitor? and @_tabRequestInfoPorts?
        tabId = msg.tabId
        @_tabRequestInfoPorts[tabId] = port
        info = @_requestMonitor.tabInfo[tabId]
        if info
          port.postMessage({
            errorCount: info.errorCount
            summary: info.summary
          })
      port.onDisconnect.addListener =>
        delete @_tabRequestInfoPorts[tabId] if tabId? and @_tabRequestInfoPorts?
    chrome.runtime.onConnect.addListener(@_tabRequestInfoListener)
    return

  setMonitorWebRequests: (enabled) ->
    enabled = !!enabled
    @_monitorWebRequests = enabled
    if enabled and not @_requestMonitor?
      @_tabRequestInfoPorts = {}
      wildcardForReq = (req) -> OmegaPac.wildcardForUrl(req.url)
      @_requestMonitor = new WebRequestMonitor(wildcardForReq)
      @_requestMonitor.watchTabs (tabId, info, req, status) =>
        unless /^(chrome|moz)-extension:\/\//i.test(req?.url)
          updateMessage = =>
            @_networkInspectPorts.forEach((port) ->
              port.postMessage({
                type: 'update'
                data: {
                  tabId,
                  info,
                  req,
                  status
                }
              })
            )
          if status is 'start'
            @_actionForUrl(req.url, {skipIcon: true})
              .then((action) ->
                request = info.requests[req.requestId]
                if request
                  request.actionProfile = action
                  updateMessage()
              )
          updateMessage()
        return unless @_monitorWebRequests
        if info.errorCount > 0
          info.badgeSet = true
          if @_indicator?
            @_indicator.setErrorCount(tabId, info.errorCount)
          else
            badge = {text: info.errorCount.toString(), color: '#f0ad4e'}
            chrome.action.setBadgeText(text: badge.text, tabId: tabId)
            .catch((e) ->
              console.log('error:',e)
            )
            chrome.action.setBadgeBackgroundColor(
              color: badge.color
              tabId: tabId
            ).catch((e) ->
              console.log('error:',e)
            )
        else if info.badgeSet
          info.badgeSet = false
          if @_indicator?
            @_indicator.setErrorCount(tabId, 0)
          else
            chrome.action.setBadgeText(text: '', tabId: tabId)
            .catch((e) ->
              console.log('error:',e)
            )
        @_tabRequestInfoPorts?[tabId]?.postMessage({
          errorCount: info.errorCount
          summary: info.summary
        })
      @_ensureTabRequestInfoListener()
    else if not enabled and @_requestMonitor?
      # P1-ZO-10：关闭开关时销毁监视器（移除监听、清理缓存）。
      @_destroyRequestMonitor()
    return

  # T11（订阅自动更新调度）：周期来自基础 Options 的 -downloadInterval（分钟）；
  # - 0 / 负数 / 非数值 = 从不自动拉取 → 清掉同名闹钟（不再向 chrome.alarms.create
  #   传 0，Chrome 会抛 “periodInMinutes must be >= 0.5”）；
  # - 正数向上取整并至少 1 分钟（Chrome 120 的最小周期 0.5 分钟；订阅周期单位为整分钟）。
  # 只用 chrome.alarms 周期闹钟（由浏览器调度的 alarm，不是常驻 setInterval）；
  # 闹钟触发由构造函数里的 onAlarm 监听调用 @updateProfile() 完成下载/失败保留旧值。
  schedule: (name, periodInMinutes) ->
    alarmName = 'omega.' + name
    alarms = chrome?.alarms
    unless alarms? and typeof alarms.create == 'function'
      return Promise.resolve()
    period = Number(periodInMinutes)
    logError = (label, err) =>
      if @log?.error? then @log.error(label, err) else console.error(label, err)
    if not isFinite(period) or period <= 0
      try
        if typeof alarms.clear == 'function'
          ret = alarms.clear(alarmName)
          if ret?.then?
            return Promise.resolve(ret).catch((err) -> logError('alarm clear ==>', err); null)
      catch e
        logError('alarm clear ==>', e)
      return Promise.resolve()
    period = Math.max(1, Math.ceil(period))
    try
      ret = alarms.create(alarmName, {periodInMinutes: period})
      if ret?.then?
        return Promise.resolve(ret).catch((err) -> logError('alarm create ==>', err); null)
    catch e
      logError('alarm create ==>', e)
    Promise.resolve()

  # 从已加载的选项重新校准订阅自动更新闹钟；幂等（chrome.alarms.create 同名覆盖）。
  ensureDownloadSchedule: ->
    interval = Number(@_options?['-downloadInterval'])
    interval = 0 unless isFinite(interval) and interval > 0
    @schedule('updateProfile', interval)

  # T11（B2 同步界面后端接口）：同步状态单次快照。
  # 在 State 持久字段之外附带：
  #   useBuiltInSync：storage.sync 里是否已写入内置同步配置（zeroOmegaSync）；
  #   hasGistToken：是否已保存凭据（不回传明文）；
  #   syncSupported：当前环境是否提供 OptionsSync。
  # syncOptions ∈ ''（未发生）/ pristine / sync / conflict / disabled；
  # lastGistState 为最近一次推送结果（success 或 fail: <reason>），lastGistSync 为时间戳。
  getOptionsSyncState: ->
    defaults =
      syncOptions: ''
      syncBackendType: ''
      gistId: ''
      gistToken: ''
      syncUsername: ''
      lastGistCommit: ''
      lastGistState: ''
      lastGistSync: 0
    Promise.resolve(@_state.get(defaults)).then((st) =>
      builtIn = null
      try
        if @sync?.getBuiltInSyncConfig?
          builtIn = @sync.getBuiltInSyncConfig()
      catch e
        builtIn = null
      Promise.resolve(builtIn).then(null, -> null).then((cfg) =>
        {
          syncOptions: st.syncOptions or ''
          syncBackendType: st.syncBackendType or 'gist'
          useBuiltInSync: !!cfg
          gistId: st.gistId or ''
          syncUsername: st.syncUsername or ''
          lastGistCommit: st.lastGistCommit or ''
          lastGistState: st.lastGistState or ''
          lastGistSync: st.lastGistSync or 0
          hasGistToken: !!(st.gistToken and String(st.gistToken).trim())
          syncSupported: !!@sync
        }
      )
    )

  # T11（同步新建 Gist）：Gist ID 为空且已有 GitHub Token 时，用 POST /gists 创建
  # 私有 Gist 并把新 ID 与 Token 写入 State，返回 {gistId, htmlUrl, gistToken}。
  # 已有 gistId 时默认直接返回现有 ID（existed:true），不重复创建；args.force===true
  # 才强制新建并覆盖 State。错误沿用 GistSyncImpl 的 code（GIST_TOKEN_REQUIRED /
  # GIST_UNAUTHORIZED / GIST_FORBIDDEN / GIST_INVALID / GIST_SERVER / GIST_NETWORK）。
  createOptionsGist: (args = {}) ->
    return Promise.reject(new Error('Options syncing is unsupported.')) unless @sync?
    args = {} unless args and typeof args == 'object'
    @_state.get({gistId: '', gistToken: ''}).then((st) =>
      token = if args.token? then args.token else st.gistToken
      token = if typeof token == 'string' then token.trim() else ''
      unless token
        err = new Error('需要 GitHub Token 才能创建 Gist')
        err.code = 'GIST_TOKEN_REQUIRED'
        err.name = 'GIST_TOKEN_REQUIRED'
        return Promise.reject(err)
      existingId = if typeof args.gistId == 'string' then args.gistId.trim() else ''
      existingId = st.gistId if not existingId and typeof st.gistId == 'string'
      existingId = existingId.trim() if typeof existingId == 'string'
      if existingId and args.force isnt true
        return {gistId: existingId, htmlUrl: null, gistToken: token, existed: true}
      impl = new GistSyncImpl()
      impl.gistToken = token
      opts = {token: token}
      opts.description = args.description if typeof args.description == 'string' and args.description
      impl.createNewGist(opts).then (result) =>
        @_state.set({gistId: result.gistId, gistToken: token, syncBackendType: 'gist'}).then ->
          {gistId: result.gistId, htmlUrl: result.htmlUrl, gistToken: token, existed: false}
    )

  printFixedProfile: (profile) ->
    return unless profile.profileType == 'FixedProfile'
    result = ''
    for scheme in OmegaPac.Profiles.schemes when profile[scheme.prop]
      pacResult = OmegaPac.Profiles.pacResult(profile[scheme.prop])
      if scheme.scheme
        result += "#{scheme.scheme}: #{pacResult}\n"
      else
        result += "#{pacResult}\n"
    result ||= chrome.i18n.getMessage(
      'browserAction_profileDetails_DirectProfile')
    return result

  printProfile: (profile) ->
    type = profile.profileType
    if type.indexOf('RuleListProfile') >= 0
      type = 'RuleListProfile'

    if type == 'FixedProfile'
      @printFixedProfile(profile)
    else if type == 'PacProfile' and profile.pacUrl
      profile.pacUrl
    else
      chrome.i18n.getMessage('browserAction_profileDetails_' + type) || null

  upgrade: (options, changes) ->
    super(options).catch (err) ->
      return Promise.reject err if options?['schemaVersion']
      return Promise.reject new OmegaTarget.Options.NoOptionsError()

  onFirstRun: (reason) ->
    console.log('first run ....')
    chrome.tabs.create url: chrome.runtime.getURL('options.html')

  # P1-X01：popup 的 tabInfo 从同一协调器读 GeoSpoof badge 状态（总关为 enabled:false）。
  getGeoStatus: (tabId) ->
    if @_indicator? and @_indicator.getGeoStatus?
      return @_indicator.getGeoStatus(tabId)
    {enabled: false, status: null, label: '', siteLocationId: '', color: null, line: null}

  # P2-GEO-01：供 E2E/诊断查询引擎级时区控制器的真实状态（不依赖会被 CDP 会话污染的 getTargets）。
  getGeoDebuggerStatus: ->
    if @_geoDebugger?.getStatus?
      return @_geoDebugger.getStatus()
    {enabled: false, attachedTabIds: []}

  getPageInfo: ({tabId, url} = {}) ->
    errorCount = if tabId? then @_requestMonitor?.tabInfo[tabId]?.errorCount else undefined
    geoStatus = @getGeoStatus(tabId)
    result = if errorCount then {errorCount: errorCount} else null
    if geoStatus?.enabled
      result = {errorCount: errorCount, geoStatus: geoStatus}
    getBadge = new Promise (resolve, reject) ->
      if not tabId? or not chrome?.action?.getBadgeText?
        resolve('')
        return
      chrome.action.getBadgeText {tabId: tabId}, (result) ->
        resolve(result)

    getInspectUrl = @_state.get({inspectUrl: ''})
    Promise.join getBadge, getInspectUrl, (badge, {inspectUrl}) =>
      if badge == '#' and inspectUrl
        url = inspectUrl
      else
        @clearBadge()
      return result if not url
      if url.substr(0, 6) == 'chrome'
        errorPagePrefix = 'chrome://errorpage/'
        if url.substr(0, errorPagePrefix.length) == errorPagePrefix
          url = querystring.parse(url.substr(url.indexOf('?') + 1)).lasturl
          return result if not url
        else
          return result
      return result if url.substr(0, 6) == 'about:'
      return result if url.substr(0, 4) == 'moz-'
      domain = OmegaPac.getBaseDomain(Url.parse(url).hostname)
      subdomain = OmegaPac.getSubdomain(url)

      return {
        url: url
        domain: domain
        subdomain: subdomain
        tempRuleProfileName: @queryTempRule(domain)
        errorCount: errorCount
        geoStatus: geoStatus
      }

module.exports = ChromeOptions
