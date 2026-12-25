if not globalThis.window
  globalThis.window = globalThis
  globalThis.global = globalThis
window.UglifyJS_NoUnsafeEval = true
globalThis.startupCheck = undefined

# P1-ZO-12：检查菜单（inspectPage / inspectFrame / inspectLink / inspectElement）在
# Service Worker 启动时与动作菜单一起重建，默认显示（-showInspectMenu 默认 true）；
# Options 就绪后由 Inspect.enable()/disable() 通过这里的全局控制面校正可见性，避免
# duplicate id。T11：补回上游的 inspectPage（contexts:['page']），使右键「检查此页面」
# 在 Chrome 构建可达（background.coffee 的 contextMenus 分发早已包含 inspectPage）。
INSPECT_MENU_IDS = ['inspectPage', 'inspectFrame', 'inspectLink', 'inspectElement']
inspectMenusShown = false
inspectMenuSpecs = ->
  webResource = [
    "http://*/*"
    "https://*/*"
    "ftp://*/*"
  ]
  [
    {
      id: 'inspectPage'
      title: chrome.i18n.getMessage('contextMenu_inspectPage')
      contexts: ['page']
      documentUrlPatterns: webResource
    }
    {
      id: 'inspectFrame'
      title: chrome.i18n.getMessage('contextMenu_inspectFrame')
      contexts: ['frame']
      documentUrlPatterns: webResource
    }
    {
      id: 'inspectLink'
      title: chrome.i18n.getMessage('contextMenu_inspectLink')
      contexts: ['link']
      targetUrlPatterns: webResource
    }
    {
      id: 'inspectElement'
      title: chrome.i18n.getMessage('contextMenu_inspectElement')
      contexts: ['image', 'video', 'audio']
      targetUrlPatterns: webResource
    }
  ]

showInspectMenus = ->
  return if inspectMenusShown
  for spec in inspectMenuSpecs()
    chrome.contextMenus.create(spec)
  inspectMenusShown = true
  return

hideInspectMenus = ->
  return unless inspectMenusShown
  for id in INSPECT_MENU_IDS
    try chrome.contextMenus.remove(id)
  inspectMenusShown = false
  return

initContextMenu = ->
  return unless chrome.contextMenus
  chrome.contextMenus.removeAll()
  chrome.contextMenus.create({
    id: 'enableQuickSwitch'
    title: chrome.i18n.getMessage('contextMenu_enableQuickSwitch')
    type: 'checkbox'
    checked: false
    contexts: ["action"]
  })

  chrome.contextMenus.create({
    id: 'network'
    title: chrome.i18n.getMessage('contextMenu_networkMonitor')
    contexts: ["action"]
  })
  chrome.contextMenus.create({
    id: 'tempRulesManager'
    title: chrome.i18n.getMessage('contextMenu_tempRulesManager')
    contexts: ["action"]
  })
  chrome.contextMenus.create({
    id: 'reportIssue'
    title: chrome.i18n.getMessage('popup_reportIssues')
    contexts: ["action"]
  })
  chrome.contextMenus.create({
    id: 'reload'
    title: chrome.i18n.getMessage('popup_reload')
    contexts: ["action"]
  })
  if !!globalThis.localStorage
    chrome.contextMenus.create({
      id: 'options'
      title: chrome.i18n.getMessage('popup_showOptions')
      contexts: ["action"]
    })

  # P1-ZO-12：四个检查菜单随 SW 启动创建（同一 removeAll 之后，无重复 id）。
  showInspectMenus()
  globalThis.zeroInspectMenuControl =
    created: true
    shown: -> inspectMenusShown
    setVisible: (visible) ->
      if visible then showInspectMenus() else hideInspectMenus()
      return

initContextMenu()

chrome.contextMenus?.onClicked.addListener((info, tab) ->
  switch info.menuItemId
    when 'network'
      url = chrome.runtime.getURL('popup/network/index.html?tabId=') + tab.id
      chrome.tabs.create({url: url})
    when 'tempRulesManager'
      url = chrome.runtime.getURL('popup/temp_rules/index.html')
      tab = chrome.tabs.query url: url, (tabs) ->
        if tabs.length > 0
          props = {active: true}
          chrome.tabs.update(tabs[0].id, props)
        else
          chrome.tabs.create({url: url})
    when 'options'
      browser.runtime.openOptionsPage()
    when 'reload'
      chrome.runtime.reload()
    when 'reportIssue'
      OmegaDebug.reportIssue()
)
