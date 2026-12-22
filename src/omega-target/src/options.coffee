### @module omega-target/options ###
Promise = require 'bluebird'
Log = require './log'
Storage = require './storage'
OmegaPac = require 'omega-pac'
SiteProxy = OmegaPac.SiteProxy
jsondiffpatch = require 'jsondiffpatch'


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
        @onFirstRun(firstRun) if firstRun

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
  getAll: -> @_options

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
    if quickSwitch.indexOf(toName) < 0
      for i in [0...quickSwitch.length]
        if quickSwitch[i] == fromName
          quickSwitch[i] = toName
          changes['-quickSwitchProfiles'] = quickSwitch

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
    if OmegaPac.Profiles.byName(toName, @_options)
      return Promise.reject new Error("Target name #{name} already taken!")
    profile = OmegaPac.Profiles.byName(fromName, @_options)
    if not profile
      return Promise.reject new ProfileNotExistError(fromName)

    profile.name = toName
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = profile

    @_replaceRefChanges(fromName, toName, changes)
    for own key, value of changes
      @_options[key] = value

    fromKey = OmegaPac.Profiles.nameAsKey(fromName)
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
        proxy: null
        bypass: []
      if profile.profileType == 'FixedProfile'
        endpoint = profile.fallbackProxy or profile.proxyForHttps or
          profile.proxyForHttp or profile.proxyForFtp
        if endpoint
          entry.proxy =
            scheme: endpoint.scheme
            host: endpoint.host
            port: endpoint.port
        entry.bypass = for condition in (profile.bypassList ? [])
          condition.pattern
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
    cfg = @_options['geoSpoof']
    cfg = {} unless cfg and typeof cfg == 'object'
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
        sites.push site if site.patterns.length
    scopeMode = if cfg.scopeMode in ['allowlist', 'denylist'] then cfg.scopeMode else 'all'
    scopeList = if Array.isArray(cfg.scopeList) then (String(x).trim() for x in cfg.scopeList when String(x).trim()) else []
    {
      enabled: cfg.enabled is true
      lat: num(cfg.lat, 0)
      lng: num(cfg.lng, 0)
      accuracy: num(cfg.accuracy, 10)
      tzOffset: num(cfg.tzOffset, 0)
      scopeMode: scopeMode
      scopeList: scopeList
      siteLocations: sites
    }

  ###*
  # Save GeoSpoof configuration with range validation.
  ###
  setGeoSpoofConfig: (cfg) ->
    @log.method('Options#setGeoSpoofConfig', this, arguments)
    cfg ?= {}
    prev = @getGeoSpoofConfig()
    num = (v, d) -> if v? then Number(v) else d
    lat = num(cfg.lat, prev.lat)
    lng = num(cfg.lng, prev.lng)
    accuracy = num(cfg.accuracy, prev.accuracy)
    tzOffset = num(cfg.tzOffset, prev.tzOffset)
    return Promise.reject(new Error('纬度需在 -90 ~ 90 之间')) unless isFinite(lat) and lat >= -90 and lat <= 90
    return Promise.reject(new Error('经度需在 -180 ~ 180 之间')) unless isFinite(lng) and lng >= -180 and lng <= 180
    return Promise.reject(new Error('精度需为非负数')) unless isFinite(accuracy) and accuracy >= 0
    return Promise.reject(new Error('时区偏移需在 -12 ~ 14 之间')) unless isFinite(tzOffset) and tzOffset >= -12 and tzOffset <= 14
    scopeMode = if cfg.scopeMode? then String(cfg.scopeMode) else prev.scopeMode
    return Promise.reject(new Error('作用范围只能是 all / allowlist / denylist')) unless scopeMode in ['all', 'allowlist', 'denylist']
    scopeList = if cfg.scopeList? and Array.isArray(cfg.scopeList)
      (String(x).trim() for x in cfg.scopeList when String(x).trim())
    else
      prev.scopeList
    rawSites = if cfg.siteLocations? then cfg.siteLocations else prev.siteLocations
    siteLocations = []
    if Array.isArray(rawSites)
      for loc, i in rawSites
        continue unless loc and typeof loc == 'object' and Array.isArray(loc.patterns)
        slat = Number(loc.lat)
        slng = Number(loc.lng)
        sacc = if loc.accuracy? then Number(loc.accuracy) else 10
        stz = if loc.tzOffset? then Number(loc.tzOffset) else 0
        return Promise.reject(new Error('每站点位置纬度需在 -90 ~ 90 之间')) unless isFinite(slat) and slat >= -90 and slat <= 90
        return Promise.reject(new Error('每站点位置经度需在 -180 ~ 180 之间')) unless isFinite(slng) and slng >= -180 and slng <= 180
        return Promise.reject(new Error('每站点位置时区偏移需在 -12 ~ 14 之间')) unless isFinite(stz) and stz >= -12 and stz <= 14
        for p in loc.patterns
          return Promise.reject(new Error('每站点位置的站点不能为空')) unless String(p).trim()
        siteLocations.push
          id: String(loc.id ? ('loc-' + i))
          patterns: (String(p).trim() for p in loc.patterns when String(p).trim())
          lat: slat
          lng: slng
          accuracy: sacc
          tzOffset: stz
          label: if typeof loc.label == 'string' then loc.label else ''
    value =
      enabled: cfg.enabled is true
      lat: lat
      lng: lng
      accuracy: accuracy
      tzOffset: tzOffset
      scopeMode: scopeMode
      scopeList: scopeList
      siteLocations: siteLocations
    @_setOptions({'geoSpoof': value}).then => @getGeoSpoofConfig()

  ###*
  # Return the signal spoof configuration (locale / worker / WebRTC / anti-FP).
  ###
  getSignalSpoofConfig: ->
    cfg = @_options['signalSpoof']
    cfg = {} unless cfg and typeof cfg == 'object'
    {
      localeEnabled: cfg.localeEnabled is true
      locale: if typeof cfg.locale == 'string' then cfg.locale else ''
      workerEnabled: cfg.workerEnabled != false
      webrtcEnabled: cfg.webrtcEnabled is true
      antiFingerprint: cfg.antiFingerprint != false
    }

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
    cfg ?= {}
    locale = if typeof cfg.locale == 'string' then cfg.locale.trim() else ''
    unless locale == ''
      unless /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale)
        return Promise.reject(new Error('语言标签格式不正确，例如 zh-CN、en-US'))
    value =
      localeEnabled: cfg.localeEnabled is true
      locale: locale
      workerEnabled: cfg.workerEnabled != false
      webrtcEnabled: cfg.webrtcEnabled is true
      antiFingerprint: cfg.antiFingerprint != false
    @_setOptions({'signalSpoof': value}).then => @getSignalSpoofConfig()

  ###*
  # General switch settings shown in the General pane.
  ###
  getGeneralSettings: ->
    {
      startupProfileName: @_options['-startupProfileName'] ? ''
      refreshOnProfileChange: @_options['-refreshOnProfileChange'] != false
      showResultProfileOnActionBadgeText: @_options['-showResultProfileOnActionBadgeText'] is true
    }

  ###*
  # Save general switch settings.
  ###
  setGeneralSettings: (cfg) ->
    @log.method('Options#setGeneralSettings', this, arguments)
    cfg ?= {}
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
    return Promise.resolve(@getGeneralSettings()) if Object.keys(value).length == 0
    @_setOptions(value).then => @getGeneralSettings()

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
  # Append a rule to a SwitchProfile.
  # @param {String} profileName The SwitchProfile name.
  # @param {String} conditionType e.g. HostWildcardCondition.
  # @param {String} pattern The match pattern.
  # @param {String} targetName The result profile name.
  ###
  addSwitchRule: (profileName, conditionType, pattern, targetName) ->
    @log.method('Options#addSwitchRule', this, arguments)
    profile = OmegaPac.Profiles.byName(profileName, @_options)
    return Promise.reject new ProfileNotExistError(profileName) unless profile
    unless profile.profileType == 'SwitchProfile' and Array.isArray(profile.rules)
      return Promise.reject new Error("不是 SwitchProfile：#{profileName}")
    allowed = ['HostWildcardCondition', 'UrlWildcardCondition',
      'HostRegexCondition', 'UrlRegexCondition', 'KeywordCondition', 'BypassCondition',
      'IpCondition', 'HostLevelsCondition', 'WeekdayCondition', 'TimeCondition']
    unless conditionType in allowed
      return Promise.reject new Error('不支持的条件类型：' + conditionType)
    pattern = String(pattern ? '').trim()
    return Promise.reject new Error('匹配模式不能为空') unless pattern.length > 0
    unless OmegaPac.Profiles.byName(targetName, @_options)
      return Promise.reject new ProfileNotExistError(targetName)

    # 复杂条件按「模式串」解析：IP/CIDR、层数 2~4、星期 1,2,3、时间 9~18。
    condition = {conditionType: conditionType}
    switch conditionType
      when 'IpCondition'
        parts = pattern.split('/')
        ippart = (parts[0] ? '').trim()
        prefix = if parts.length > 1 then Number(parts[1]) else (if ippart.indexOf(':') >= 0 then 128 else 32)
        unless ippart and (ippart.match(/^\d{1,3}(\.\d{1,3}){3}$/) or ippart.indexOf(':') >= 0) and isFinite(prefix) and prefix >= 0 and prefix <= 128
          return Promise.reject new Error('IP 条件格式应为 1.2.3.4/24')
        condition.ip = ippart
        condition.prefixLength = prefix
      when 'HostLevelsCondition'
        parts = pattern.split('~')
        minValue = parseInt(parts[0], 10)
        maxValue = parseInt(parts[1], 10)
        unless isFinite(minValue) and isFinite(maxValue) and minValue >= 0 and maxValue >= minValue
          return Promise.reject new Error('域名层数格式应为 2~4')
        condition.minValue = minValue
        condition.maxValue = maxValue
      when 'WeekdayCondition'
        nums = pattern.split(',').map((x) -> parseInt(x, 10))
        valid = nums.length > 0 and nums.every((x) -> isFinite(x) and x >= 0 and x <= 6)
        return Promise.reject new Error('星期格式应为 0,1,2（0=周日）') unless valid
        days = ('0' for i in [0...7])
        for i in nums when i >= 0 and i <= 6
          days[i] = '1'
        condition.days = days.join('')
      when 'TimeCondition'
        parts = pattern.split('~')
        startHour = parseInt(parts[0], 10)
        endHour = parseInt(parts[1], 10)
        unless isFinite(startHour) and isFinite(endHour) and startHour >= 0 and startHour < 24 and endHour >= 0 and endHour < 24
          return Promise.reject new Error('时间格式应为 9~18（0-23 时）')
        condition.startHour = startHour
        condition.endHour = endHour
      else
        condition.pattern = pattern

    profile.rules.push
      condition: condition
      profileName: targetName
    OmegaPac.Profiles.updateRevision(profile)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(profile)] = profile
    @_setOptions(changes).then => {
      index: profile.rules.length - 1
      text: OmegaPac.Conditions.str(profile.rules[profile.rules.length - 1].condition)
    }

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
  # Add a profile to the options
  # @param {{}} profile The profile to create
  # @returns {Promise<{}>} The saved profile
  ###
  addProfile: (profile) ->
    @log.method('Options#addProfile', this, arguments)
    if OmegaPac.Profiles.byName(profile.name, @_options)
      return Promise.reject(
        new Error("Target name #{profile.name} already taken!"))
    else
      changes = {}
      changes[OmegaPac.Profiles.nameAsKey(profile)] = profile
      @_setOptions(changes)

  ###*
  # Update an existing FixedProfile's proxy endpoint in place.
  # Only the proxy endpoint is touched so unrelated settings (bypassList,
  # color, revision history) are preserved.
  # @param {String} name The profile name.
  # @param {{scheme: String, host: String, port: Number}} proxy The new endpoint.
  # @returns {Promise<{}>} The updated profile.
  ###
  updateProfileProxy: (name, proxy, bypass) ->
    @log.method('Options#updateProfileProxy', this, arguments)
    profile = OmegaPac.Profiles.byName(name, @_options)
    return Promise.reject(new Options.ProfileNotExistError(name)) unless profile
    unless profile.profileType == 'FixedProfile'
      return Promise.reject(
        new Error('只能编辑固定代理（FixedProfile），当前类型为 ' + profile.profileType))
    scheme = proxy?.scheme
    host = proxy?.host
    port = Number(proxy?.port)
    unless scheme in ['http', 'https', 'socks4', 'socks5']
      return Promise.reject(new Error('不支持的代理类型：' + scheme))
    unless typeof host == 'string' and host.length > 0
      return Promise.reject(new Error('代理主机不能为空'))
    unless isFinite(port) and port >= 1 and port <= 65535
      return Promise.reject(new Error('代理端口需在 1 ~ 65535 之间'))
    updated = JSON.parse(JSON.stringify(profile))
    # 统一写到 fallbackProxy，并清掉按协议单独设置的分支，
    # 否则旧的 proxyForHttp 等会覆盖新地址。
    delete updated['proxyForHttp']
    delete updated['proxyForHttps']
    delete updated['proxyForFtp']
    updated['fallbackProxy'] = {scheme: scheme, host: host, port: port}
    if Array.isArray(bypass)
      updated['bypassList'] = for pattern in bypass
        {conditionType: 'BypassCondition', pattern: String(pattern)}
    OmegaPac.Profiles.updateRevision(updated)
    changes = {}
    changes[OmegaPac.Profiles.nameAsKey(name)] = updated
    @_setOptions(changes).then -> updated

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
    rules = @getSiteProxyRules()
    remaining = rules.filter (rule) -> rule.profileName != name
    removedRules = rules.length - remaining.length
    changes = {}
    changes[key] = undefined
    changes['siteProxyRules'] = remaining if removedRules > 0
    @_setOptions(changes).then -> {removedRules: removedRules}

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
