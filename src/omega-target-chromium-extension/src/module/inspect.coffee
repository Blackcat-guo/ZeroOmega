OmegaTarget = require('omega-target')
OmegaPac = OmegaTarget.OmegaPac
Promise = OmegaTarget.Promise

module.exports = class Inspect
  _enabled: false
  constructor: (onInspect) ->
    @onInspect = onInspect

  enable: ->
    return unless chrome.contextMenus?
    # We don't need this API. However its presence indicates that Chrome >= 35,
    # which provides the menuItemId we need in contextMenu callback.
    # https://developer.chrome.com/extensions/contextMenus
    return unless chrome.i18n.getUILanguage?

    # P1-ZO-12：Chrome 端检查菜单由 background_preload 在 SW 启动时统一创建，
    # 这里只切换可见性（避免与启动预加载重复 create 触发 duplicate id）。
    control = globalThis.zeroInspectMenuControl
    if control?.setVisible?
      control.setVisible(true)
      @_enabled = true
      return

    return if @_enabled

    webResource = [
      "http://*/*"
      "https://*/*"
      "ftp://*/*"
    ]

    # T11：旧路径（无 SW 控制面，如 Firefox/测试）同样创建 inspectPage，与
    # background_preload 的四个菜单保持一致；onclick 由 background 的
    # contextMenus.onClicked 统一分发到 @inspect。
    chrome.contextMenus.create({
      id: 'inspectPage'
      title: chrome.i18n.getMessage('contextMenu_inspectPage')
      contexts: ['page']
      documentUrlPatterns: webResource
    })

    chrome.contextMenus.create({
      id: 'inspectFrame'
      title: chrome.i18n.getMessage('contextMenu_inspectFrame')
      contexts: ['frame']
      #onclick: @inspect.bind(this)
      documentUrlPatterns: webResource
    })

    chrome.contextMenus.create({
      id: 'inspectLink'
      title: chrome.i18n.getMessage('contextMenu_inspectLink')
      contexts: ['link']
      #onclick: @inspect.bind(this)
      targetUrlPatterns: webResource
    })

    chrome.contextMenus.create({
      id: 'inspectElement'
      title: chrome.i18n.getMessage('contextMenu_inspectElement')
      contexts: [
        'image'
        'video'
        'audio'
      ]
      #onclick: @inspect.bind(this)
      targetUrlPatterns: webResource
    })

    @_enabled = true

  disable: ->
    control = globalThis.zeroInspectMenuControl
    if control?.setVisible?
      control.setVisible(false)
      @_enabled = false
      return
    return unless @_enabled
    # 修复：propForMenuItem 是原型属性，for own 枚举不到任何键，旧实现从未移除菜单。
    for own menuId of @propForMenuItem when Object::hasOwnProperty.call(@propForMenuItem, menuId)
      try chrome.contextMenus.remove(menuId)
    @_enabled = false

  propForMenuItem:
    'inspectPage': 'pageUrl'
    'inspectFrame': 'frameUrl'
    'inspectLink': 'linkUrl'
    'inspectElement': 'srcUrl'

  inspect: (info, tab) ->
    return unless info.menuItemId
    url = info[@propForMenuItem[info.menuItemId]]
    if not url and info.menuItemId == 'inspectPage'
      url = tab.url
    return unless url

    @onInspect(url, tab)
