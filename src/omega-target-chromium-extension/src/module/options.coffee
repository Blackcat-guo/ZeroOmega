OmegaTarget = require('omega-target')
OmegaPac = OmegaTarget.OmegaPac
Promise = OmegaTarget.Promise
querystring = require('querystring')
WebRequestMonitor = require('./web_request_monitor')
ChromePort = require('./chrome_port')
fetchUrl = require('./fetch_url')
Url = require('url')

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

  schedule: (name, periodInMinutes) ->
    name = 'omega.' + name
    if periodInMinutes < 0
      chrome.alarms.clear(name)
    else
      chrome.alarms.create(name, {
        periodInMinutes: periodInMinutes
      })
    Promise.resolve()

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

  getPageInfo: ({tabId, url}) ->
    errorCount = @_requestMonitor?.tabInfo[tabId]?.errorCount
    geoStatus = @getGeoStatus(tabId)
    result = if errorCount then {errorCount: errorCount} else null
    if geoStatus?.enabled
      result = {errorCount: errorCount, geoStatus: geoStatus}
    getBadge = new Promise (resolve, reject) ->
      if not chrome.action.getBadgeText?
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
