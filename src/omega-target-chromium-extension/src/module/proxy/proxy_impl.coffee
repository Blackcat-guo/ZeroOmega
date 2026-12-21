OmegaTarget = require('omega-target')
Promise = OmegaTarget.Promise
ProxyAuth = require('./proxy_auth')


# TODO temp profile will always create new cache.
profilePacCache = new Map()

class ProxyImpl
  constructor: (log) ->
    @log = log
  @isSupported: -> false
  applyProfile: (profile, meta) -> Promise.reject()
  watchProxyChange: (callback) -> null
  parseExternalProfile: (details, options) -> null
  _profileNotFound: (name) ->
    @log.error("Profile #{name} not found! Things may go very, very wrong.")
    return OmegaPac.Profiles.create({
      name: name
      profileType: 'VirtualProfile'
      defaultProfileName: 'direct'
    })
  setProxyAuth: (profile, options) ->
    return Promise.try(=>
      @_proxyAuth ?= new ProxyAuth(@log)
      @_proxyAuth.listen()
      referenced_profiles = []
      ref_set = OmegaPac.Profiles.allReferenceSet(profile,
        options, profileNotFound: @_profileNotFound.bind(this))
      for own _, name of ref_set
        profile = OmegaPac.Profiles.byName(name, options)
        if profile
          referenced_profiles.push(profile)
      @_proxyAuth.setProxies(referenced_profiles)
    )
  getProfilePacScript: (profile, meta, options) ->
    meta ?= profile
    referenced_profiles = []
    ref_set = OmegaPac.Profiles.allReferenceSet(profile,
      options, profileNotFound: @_profileNotFound.bind(this))
    for own _, name of ref_set
      _profile = OmegaPac.Profiles.byName(name, options)
      if _profile
        referenced_profiles.push(_profile)
    cachedProfiles = Array.from(profilePacCache.keys())
    allProfiles = Object.values(options)
    cachedProfiles.forEach((cachedProfile) ->
      if allProfiles.indexOf(cachedProfile) < 0
        profilePacCache.delete(cachedProfile)
    )
    profilePac = profilePacCache.get(profile)
    profilePacKey = referenced_profiles.map(
      (_profile) ->
        revision = _profile.revision or 1
        # remote pacScript and rule list use sha256 to  ensue uniqueId
        if OmegaPac.Profiles.updateUrl(_profile) and _profile.sha256
          revision = _profile.sha256
        _profile.name + '_' + revision
    ).join(',')
    siteProxyRules = if options?['siteProxyEnabled'] != false
      options?['siteProxyRules'] ? []
    else
      []
    # 站点规则也参与缓存键，否则修改规则后 Chrome 仍会拿到旧 PAC。
    siteProxyKey = JSON.stringify(siteProxyRules)
    profilePacKey = profilePacKey + '|' + siteProxyKey
    if profilePac?[profilePacKey]
      return profilePac[profilePacKey]
    ast = OmegaPac.PacGenerator.script(options, profile,
      profileNotFound: @_profileNotFound.bind(this))
    ast = OmegaPac.PacGenerator.compress(ast)
    script = ast.print_to_string()
    script = @_wrapSiteProxyPac(script, options, siteProxyRules)
    script = OmegaPac.PacGenerator.ascii(script)
    profileName = OmegaPac.PacGenerator.ascii(JSON.stringify(meta.name))
    profileName = profileName.replace(/\*/g, '\\u002a')
    profileName = profileName.replace(/\\/g, '\\u002f')
    prefix = "/*OmegaProfile*#{profileName}*#{meta.revision}*/"
    pacScript = prefix + script
    profilePac = {}
    profilePac[profilePacKey] = pacScript
    profilePacCache.set(profile, profilePac)
    return pacScript

  # Chrome 只有 chrome.proxy.settings（PAC），没有按请求回调的 proxy.onRequest。
  # 这里把站点白名单包装进 PAC：先按站点/路径匹配，命中后返回对应 profile 的 PAC。
  _wrapSiteProxyPac: (baseScript, options, siteRules) ->
    return baseScript unless siteRules and siteRules.length > 0
    siteFns = []
    entries = []
    for rule in siteRules
      continue unless rule and rule.site and rule.profileName
      profile = OmegaPac.Profiles.byName(rule.profileName, options)
      continue unless profile
      continue if profile.profileType == 'SystemProfile'
      index = siteFns.length
      ast = OmegaPac.PacGenerator.script(options, profile)
      ast = OmegaPac.PacGenerator.compress(ast)
      text = ast.print_to_string()
      fnName = "__omegaSite#{index}"
      text = text.replace(/\bFindProxyForURL\b/g, fnName)
      siteFns.push(text)
      entries.push
        site: ('' + rule.site).toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '')
        coverSubdomain: rule.coverSubdomain is true
        paths: (rule.paths ? []).map((path) -> ('' + path).toLowerCase())
        fn: fnName
    return baseScript unless entries.length > 0
    baseRenamed = baseScript.replace(/\bFindProxyForURL\b/g, '__omegaBase')
    helper = '''
      function __omegaPathOf(url) {
        var i = url.indexOf('://');
        if (i < 0) return '/';
        var s = url.indexOf('/', i + 3);
        if (s < 0) return '/';
        var q = url.indexOf('?', s);
        if (q < 0) q = url.indexOf('#', s);
        return (q < 0 ? url.substring(s) : url.substring(s, q)).toLowerCase();
      }
      function __omegaPathMatch(path, pattern) {
        var pi = 0, qi = 0, star = -1, match = 0;
        while (pi < path.length) {
          if (qi < pattern.length && pattern.charAt(qi) === path.charAt(pi)) {
            pi++; qi++;
          } else if (qi < pattern.length && pattern.charAt(qi) === '*') {
            star = qi++; match = pi;
          } else if (star !== -1) {
            qi = star + 1; pi = ++match;
          } else {
            return false;
          }
        }
        while (qi < pattern.length && pattern.charAt(qi) === '*') qi++;
        return qi === pattern.length;
      }
      function __omegaMatchRule(rule, host, path) {
        if (host !== rule.site &&
            !(rule.coverSubdomain && host.length > rule.site.length &&
              host.substring(host.length - rule.site.length - 1) === '.' + rule.site)) {
          return false;
        }
        if (rule.paths && rule.paths.length) {
          var ok = false;
          for (var i = 0; i < rule.paths.length; i++) {
            if (__omegaPathMatch(path, rule.paths[i])) { ok = true; break; }
          }
          if (!ok) return false;
        }
        return rule.fn;
      }
    '''
    rulesJson = JSON.stringify(entries).replace(/<\//g, '<\\/')
    fnMap = []
    for entry in entries
      fnMap.push(JSON.stringify(entry.fn) + ':' + entry.fn)
    wrapper = helper + siteFns.join('\n') + '\nvar __omegaSiteRules = ' + rulesJson + ';\n' +
      'var __omegaSiteFns = {' + fnMap.join(',') + '};\n' + baseRenamed + '\n' +
      'function FindProxyForURL(url, host) {\n' +
      '  var h = String(host).toLowerCase();\n' +
      '  var p = __omegaPathOf(url);\n' +
      '  for (var i = 0; i < __omegaSiteRules.length; i++) {\n' +
      '    var r = __omegaSiteRules[i];\n' +
      '    var fn = __omegaMatchRule(r, h, p);\n' +
      '    if (fn) { return __omegaSiteFns[fn](url, host); }\n' +
      '  }\n' +
      '  return __omegaBase(url, host);\n' +
      '}\n'
    return wrapper

module.exports = ProxyImpl
