ActionIndicatorModule = require('../coffee/action_indicator')
ActionIndicator = ActionIndicatorModule.ActionIndicator

class ChromeTabs
  _defaultAction: null

  constructor: (@actionForUrl, indicator) ->
    @_dirtyTabs = {}
    # P1-X01：所有 badge/title/icon 写入都经单一状态机（外部可注入以便测试）。
    @indicator = indicator ? new ActionIndicator(chrome.action)
    return

  ignoreError: ->
    chrome.runtime.lastError
    return

  watch: ->
    chrome.tabs.onUpdated.addListener @onUpdated.bind(this)
    chrome.tabs.onActivated.addListener (info) =>
      chrome.tabs.get info.tabId, (tab) =>
        return if chrome.runtime.lastError
        if @_dirtyTabs.hasOwnProperty(info.tabId)
          @onUpdated tab.id, {}, tab

  resetAll: (action) ->
    @_defaultAction = action
    chrome.tabs.query {}, (tabs) =>
      @_dirtyTabs = {}
      tabs.forEach (tab) =>
        @_dirtyTabs[tab.id] = tab.id
        @onUpdated tab.id, {}, tab if tab.active
    title = if @_canSetPopup() then action.title else action.shortTitle
    @indicator.setGlobal({title: title, icon: action.icon})

  onUpdated: (tabId, changeInfo, tab) ->
    if @_dirtyTabs.hasOwnProperty(tab.id)
      delete @_dirtyTabs[tab.id]
    else if not changeInfo.url? and changeInfo.status == "complete"
      return
    @processTab(tab, changeInfo)

  processTab: (tab, changeInfo) ->
    # 新页面开始处理时退出检查态（沿用旧行为：清除先前检查标记的 tab）。
    @indicator.clearAllInspect()
    @indicator.setTab(tab.id, {
      url: if tab.url? then tab.url else null
      # 新导航/刷新开始：作废旧注入回执，等新文档的 geoSpoofInjected 再转绿。
      reset: changeInfo?.status == "loading"
    })

    if not tab.url? or tab.url.indexOf("chrome") == 0
      if @_defaultAction
        @indicator.setTabAction(tab.id, {
          title: @_defaultAction.title
          icon: undefined
          badgeText: ''
        })
      return
    @actionForUrl(tab.url).then((action) =>
      if not action
        @indicator.clearTabAction(tab.id)
        return
      title = if @_canSetPopup() then action.title else action.shortTitle
      @indicator.setTabAction(tab.id, {
        icon: action.icon
        title: title
        badgeText: action.badgeText ? ''
      })
      return
    ).catch((e) ->
      console.log('error:', e)
    )

  # 兼容入口：检查态（# 文本 + 结果色 + 检查标题）写入协调器。
  setTabBadge: (tab, badge) ->
    @indicator.setInspect(tab.id, badge)

  setIcon: (icon, tabId) ->
    return unless icon?
    if tabId?
      @indicator.setTabAction(tabId, {icon: icon})
    else
      @indicator.setGlobal({icon: icon})

  _canSetPopup: ->
    chrome.action.setPopup?

  clearIcon: (tabId) ->
    return unless @_defaultAction?.icon?
    @indicator.setTabAction(tabId, {icon: @_defaultAction.icon})

module.exports = ChromeTabs
