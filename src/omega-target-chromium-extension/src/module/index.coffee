module.exports =
  Storage: require('./storage')
  SyncStorage: require('./sync_storage')
  Options: require('./options')
  ChromeTabs: require('./tabs')
  SwitchySharp: require('./switchysharp')
  ExternalApi: require('./external_api')
  WebRequestMonitor: require('./web_request_monitor')
  Inspect: require('./inspect')
  ActionIndicator: require('../coffee/action_indicator').ActionIndicator
  actionIndicator: require('../coffee/action_indicator')
  # P2-GEO-02：site groups 下载/缓存/刷新/后台求值（纯逻辑 + 依赖注入；后台用 createChromeManager 装配）
  SiteGroups: require('./site_groups')
  Url: require('url')
  proxy: require('./proxy')

for name, value of require('omega-target')
  module.exports[name] ?= value
