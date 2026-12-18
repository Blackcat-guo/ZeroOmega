OmegaTarget = require('omega-target')
# The browser only accepts native promises as onRequest return values.
# DO NOT USE Bluebird Promises here!
NativePromise = Promise ? null
ProxyImpl = require('./proxy_impl')

blobUrl = null

class FirefoxProxyImpl extends ProxyImpl
  @isSupported: ->
    # chrome.contextMenus check is Android or PC,
    # browser.proxy.settings doesn't support on Firefox Android
    return  !!chrome.contextMenus and
    Promise? and
    browser?.proxy?.onRequest? and
    browser?.proxy?.settings
  features: ['fullUrl', 'socks5Auth']
  constructor: ->
    super(arguments...)
    @_decisionCache = new OmegaPac.SiteProxy.DecisionCache(2048)
    @_optionsReady = new NativePromise (resolve) =>
      @_optionsReadyCallback = resolve
    # We want to register listeners early so that it can start blocking requests
    # when starting the browser & extension, returning correct results later.
    @_initRequestListeners()
  _initRequestListeners: ->
    browser.proxy.onRequest.addListener(@onRequest.bind(this),
      {urls: ["<all_urls>"]})
    browser.proxy.onError.addListener(@onError.bind(this))
  watchProxyChange: (callback) -> null
  applyProfile: (profile, state, options) ->
    if blobUrl
      URL.revokeObjectURL(blobUrl)
    if browser.extension.isAllowedIncognitoAccess()
      if profile.profileType is 'DirectProfile'
        browser.proxy.settings.set({
          value: {
            proxyType: 'none'
          }
        })
      else if profile.profileType is 'SystemProfile'
        # Clear proxy settings, returning proxy control to Firefox.
        browser.proxy.settings.clear({})
      else
        pacScript = @getProfilePacScript(profile, state, options)
        blob = new Blob(
          [pacScript],
          { type: 'application/x-ns-proxy-autoconfig' })
        blobUrl = URL.createObjectURL(blob)
        browser.proxy.settings.set({
          value: {
            proxyDNS: profile.proxyDNS isnt false,
            proxyType: 'autoConfig',
            autoConfigUrl: blobUrl
          }
        })
    @_options = options
    @_profile = profile
    @_decisionCache?.clear()
    @_optionsReadyCallback?()
    @_optionsReadyCallback = null
    return @setProxyAuth(profile, options)
  onRequest: (requestDetails) ->
    #return undefined if browser.extension.isAllowedIncognitoAccess()
    # TODO 将来可以在这里实现按标签进行代理控制功能
    #return undefined
    # The browser only recognizes native promises return values, not Bluebird.
    return NativePromise.resolve(@_optionsReady.then(=>
      request = OmegaPac.Conditions.requestFromUrl(requestDetails.url)
      # 站点代理白名单优先级最高：命中则以其 profile 为分流起点。
      # 注意 @_options 是原始 options 映射（非 Options 实例），需直接用
      # OmegaPac.SiteProxy.match 遍历 siteProxyRules，不能调用 Options 方法。
      enabled = @_options?['siteProxyEnabled'] != false
      siteProxyRules = if enabled
        @_options?['siteProxyRules'] ? (@_emptySiteProxyRules ?= [])
      else
        @_emptySiteProxyRules ?= []
      subresourceEnabled = @_options?['siteProxySubresourceEnabled'] != false
      if @_cacheRules isnt siteProxyRules or @_cacheEnabled isnt enabled or
          @_cacheSubresource isnt subresourceEnabled
        @_decisionCache.clear()
        @_cacheRules = siteProxyRules
        @_cacheEnabled = enabled
        @_cacheSubresource = subresourceEnabled
      cacheKey = [requestDetails.url, requestDetails.documentUrl or '',
        requestDetails.originUrl or '', requestDetails.type or '',
        subresourceEnabled].join('|')
      cached = @_decisionCache.get(cacheKey)
      if cached is undefined
        decision = OmegaPac.SiteProxy.resolve(siteProxyRules, request,
          subresourceEnabled: subresourceEnabled
          documentUrl: requestDetails.documentUrl
          originUrl: requestDetails.originUrl
          type: requestDetails.type)
        whitelistProfileName = decision.profileName
        @_decisionCache.set(cacheKey, whitelistProfileName)
      else
        whitelistProfileName = cached
      profile = if whitelistProfileName
        OmegaPac.Profiles.byName(whitelistProfileName, @_options) ? @_profile
      else
        @_profile
      while profile
        result = OmegaPac.Profiles.match(profile, request)
        if not result
          switch profile.profileType
            when 'DirectProfile'
              return {type: 'direct'}
            when 'SystemProfile', 'PacProfile'
              # Returning undefined means using the default proxy from previous.
              # https://hg.mozilla.org/mozilla-central/rev/9f0ee2f582a2#l1.337
              return undefined
            else
              throw new Error('Unsupported profile: ' + profile.profileType)
        if Array.isArray(result)
          proxy = result[2]
          auth = result[3]
          return @proxyInfo(proxy, auth, profile.proxyDNS) if proxy
          next = result[0]
        else if result.profileName
          next = OmegaPac.Profiles.nameAsKey(result.profileName)
        else
          break
        profile = OmegaPac.Profiles.byKey(next, @_options)

      throw new Error('Profile not found: ' + next)
    ))
  onError: (error) ->
    @log.error(error)
  proxyInfo: (proxy, auth, proxyDNS = true) ->
    proxyInfo =
      type: proxy.scheme
      host: proxy.host
      port: proxy.port
    if proxyInfo.type == 'socks5'
      # MOZ: SOCKS5 proxies should be specified as "type": "socks".
      # https://developer.mozilla.org/en-US/Add-ons/WebExtensions/API/proxy/ProxyInfo
      proxyInfo.type = 'socks'
      if auth
        # Username & password here are only available for SOCKS5.
        # https://developer.mozilla.org/en-US/Add-ons/WebExtensions/API/proxy/ProxyInfo
        # HTTP proxy auth must be handled via webRequest.onAuthRequired.
        proxyInfo.username = auth.username
        proxyInfo.password = auth.password
    if proxyInfo.type == 'socks' and proxyDNS
      # Enable SOCKS remote DNS.
      proxyInfo.proxyDNS = true

    # TODO(catus): Maybe allow proxyDNS for socks4? Server may support SOCKS4a.
    # It cannot default to true though, since SOCKS4 servers that does not have
    # the SOCKS4a extension may simply refuse to work.

    return [proxyInfo]

module.exports = FirefoxProxyImpl
