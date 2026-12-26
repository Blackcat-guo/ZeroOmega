Heap = require('heap')
Url = require('url')

MAXREQUESTCACHE = 1000

module.exports = class WebRequestMonitor
  constructor: (@getSummaryId) ->
    @_requests = {}
    @_recentRequests = new Heap((a, b) -> a._startTime - b._startTime)
    @_callbacks = []
    @_tabCallbacks = []
    @tabInfo = {}
    @_handlers = null
    @_tabHandlers = null

  _callbacks: null
  _handlers: null
  _tabHandlers: null
  watching: false
  timer: null

  # 移除单个监听器（旧环境/测试桩可能没有 removeListener）。
  _removeListener: (event, handler) ->
    return unless event and handler
    if typeof event.removeListener == 'function'
      try
        event.removeListener(handler)
      catch e
        console.log('failed to remove listener', e)
    return

  watch: (callback) ->
    @_callbacks.push(callback)
    return if @watching
    if not chrome.webRequest
      console.log('Request monitor disabled! No webRequest permission.')
      return
    # 保存绑定后的处理器引用，stop() 时才能精确移除（匿名 .bind(this) 无法移除）。
    handlers = @_handlers = {
      beforeRequest: @_requestStart.bind(this)
      headersReceived: @_requestHeadersReceived.bind(this)
      beforeRedirect: @_requestRedirected.bind(this)
      completed: @_requestDone.bind(this)
      errorOccurred: @_requestError.bind(this)
    }
    chrome.webRequest.onBeforeRequest.addListener(
      handlers.beforeRequest
      {urls: ['<all_urls>']}
    )
    chrome.webRequest.onHeadersReceived.addListener(
      handlers.headersReceived
      {urls: ['<all_urls>']}
    )
    chrome.webRequest.onBeforeRedirect.addListener(
      handlers.beforeRedirect
      {urls: ['<all_urls>']}
    )
    extraInfoSpec = ["responseHeaders"]
    unless globalThis.localStorage # chrome only
      extraInfoSpec.push('extraHeaders')
    chrome.webRequest.onCompleted.addListener(
      handlers.completed
      {urls: ['<all_urls>']}
      extraInfoSpec
    )
    chrome.webRequest.onErrorOccurred.addListener(
      handlers.errorOccurred
      {urls: ['<all_urls>']}
    )
    @watching = true

  # 停止监控：移除全部 webRequest / tabs 监听、清理定时器与缓存。
  stop: ->
    @watching = false
    @tabsWatching = false
    handlers = @_handlers
    @_handlers = null
    if handlers and chrome.webRequest
      @_removeListener(chrome.webRequest.onBeforeRequest, handlers.beforeRequest)
      @_removeListener(chrome.webRequest.onHeadersReceived, handlers.headersReceived)
      @_removeListener(chrome.webRequest.onBeforeRedirect, handlers.beforeRedirect)
      @_removeListener(chrome.webRequest.onCompleted, handlers.completed)
      @_removeListener(chrome.webRequest.onErrorOccurred, handlers.errorOccurred)
    tabHandlers = @_tabHandlers
    @_tabHandlers = null
    if tabHandlers and chrome.tabs
      @_removeListener(chrome.tabs.onCreated, tabHandlers.created)
      @_removeListener(chrome.tabs.onRemoved, tabHandlers.removed)
      @_removeListener(chrome.tabs.onReplaced, tabHandlers.replaced)
      @_removeListener(chrome.tabs.onUpdated, tabHandlers.updated)
    if @timer?
      # 超时检查是一次性 setTimeout 链，不再使用常驻 setInterval。
      clearTimeout(@timer)
      @timer = null
    @_callbacks = []
    @_tabCallbacks = []
    @_requests = {}
    @_recentRequests = new Heap((a, b) -> a._startTime - b._startTime)
    @tabInfo = {}
    return

  _requests: null
  _recentRequests: null

  _requestStart: (req) ->
    return if req.tabId < 0
    req._startTime = Date.now()
    @_requests[req.requestId] = req
    @_recentRequests.push(req)
    @_armTimer()
    for callback in @_callbacks
      callback('start', req)

  # 仅在有请求排队、且仍在监听时预约一次 1s 后的一次性检查。
  # 之前用 setInterval：首个请求之后每秒唤醒 Service Worker，即使请求早已结束、
  # 队列为空也永不停止；改成一次性链后，队列清空即不再有 pending timer。
  _armTimer: ->
    return if @timer?
    return unless @watching
    return unless @_recentRequests?.peek()?
    @timer = setTimeout((=>
      @timer = null
      @_tick()
    ), 1000)
    return

  _tick: ->
    now = Date.now()
    while (req = @_recentRequests.peek())
      reqInfo = @_requests[req.requestId]
      if reqInfo and not reqInfo.noTimeout
        if now - req._startTime < 5000
          break
        else
          reqInfo.timeoutCalled = true
          for callback in @_callbacks
            callback('timeout', reqInfo)
      @_recentRequests.pop()
    # 还有未到期的请求才续约下一次检查；队列清空则停表（手动调用 _tick 也会撤销已预约的 timer）。
    if @_recentRequests.peek()?
      @_armTimer() if @watching and not @timer?
    else if @timer?
      clearTimeout(@timer)
      @timer = null
    return

  _requestHeadersReceived: (req, responseHeaders) ->
    reqInfo = @_requests[req.requestId]
    return unless reqInfo
    # T11（网络监控页列）：从响应头提取 content-type / content-length 供记录展示。
    @_applyResponseMeta(reqInfo, responseHeaders ? req.responseHeaders)
    reqInfo.noTimeout = true
    if reqInfo.timeoutCalled
      for callback in @_callbacks
        callback('ongoing', req)

  _requestRedirected: (req) ->
    url = req.redirectUrl
    return unless url
    if url.indexOf('data:') == 0 || url.indexOf('about:') == 0
      @_requestDone(req)

  _requestError: (req) ->
    reqInfo = @_requests[req.requestId]
    delete @_requests[req.requestId]

    return if req.tabId < 0
    # 取消判定要先于下面按 URL/错误的过滤：本地页面的取消也要收尾，否则 monitoring 永久 start。
    if req.error == 'net::ERR_ABORTED' and reqInfo
      for callback in @_callbacks
        callback('canceled', req)
      return
    return if req.error == 'net::ERR_INCOMPLETE_CHUNKED_ENCODING'
    return if req.error.indexOf('BLOCKED') >= 0
    return if req.error.indexOf('net::ERR_FILE_') == 0
    # Blocked by other extensions in Firefox.
    return if req.error.indexOf('NS_ERROR_ABORT') == 0
    return if req.url.indexOf('file:') == 0
    return if req.url.indexOf('chrome') == 0
    return if req.url.indexOf('about:') == 0
    return if req.url.indexOf('moz-') == 0
    # Some ad-blocking extensions may redirect requests to 127.0.0.1.
    return if req.url.indexOf('://127.0.0.1') > 0
    return unless reqInfo
    for callback in @_callbacks
      callback('error', req)

  _requestDone: (req, responseHeaders) ->
    # T11：onCompleted 以 extraInfoSpec 请求了 responseHeaders；部分 Chrome 版本把
    # 响应头放在 details.responseHeaders，部分以第二参数传入，两者都兼容。
    @_applyResponseMeta(req, responseHeaders ? req?.responseHeaders)
    for callback in @_callbacks
      callback('done', req)
    delete @_requests[req.requestId]

  # 把响应头中的 content-length / content-type 归一化到记录（供网络监控页展示）。
  _applyResponseMeta: (req, responseHeaders) ->
    return req unless req? and Array.isArray(responseHeaders)
    contentLength = null
    contentType = null
    for header in responseHeaders
      continue unless header and header.name
      lname = String(header.name).toLowerCase()
      if lname is 'content-length'
        value = Number(header.value)
        contentLength = value if isFinite(value) and value >= 0
      else if lname is 'content-type'
        contentType = String(header.value) if header.value?
    req.contentLength = contentLength if contentLength?
    req.contentType = contentType if contentType
    req

  # 只有真实网络失败归入 error；timeout 只是「慢」（>5s 未见响应头），不能算失败。
  # canceled 覆盖 ERR_ABORTED（含超时后被 abort/替换）；从 error 降级时要回滚 errorCount。
  eventCategory:
    start: 'ongoing'
    ongoing: 'ongoing'
    timeout: 'slow'
    error: 'error'
    timeoutAbort: 'canceled'
    canceled: 'canceled'
    done: 'done'

  tabsWatching: false
  _tabCallbacks: null

  watchTabs: (callback) ->
    @_tabCallbacks.push(callback)
    return if @tabsWatching
    @watch(@setTabRequestInfo.bind(this))
    @tabsWatching = true
    tabHandlers = @_tabHandlers = {
      created: (tab) =>
        return unless tab.id
        @tabInfo[tab.id] = @_newTabInfo()
      removed: (tabId) =>
        delete @tabInfo[tabId]
      replaced: (added, removed) =>
        @tabInfo[added] ?= @_newTabInfo()
        delete @tabInfo[removed]
      updated: (tabId, changeInfo, tab) =>
        info = @tabInfo[tab.id] ?= @_newTabInfo()
        return unless info
        for callback in @_tabCallbacks
          callback(tab.id, info, null, 'updated')
    }
    chrome.tabs.onCreated.addListener(tabHandlers.created)
    chrome.tabs.onRemoved.addListener(tabHandlers.removed)
    chrome.tabs.onReplaced?.addListener(tabHandlers.replaced)
    chrome.tabs.onUpdated.addListener(tabHandlers.updated)
    chrome.tabs.query {}, (tabs) =>
      for tab in tabs
        @tabInfo[tab.id] ?= @_newTabInfo()

  _newTabInfo: -> {
    requests: {} # {requestId: {}}
    requestCount: 0
    requestStatus: {} # {requestId: 'start'/'done'/'....'}

    ongoingCount: 0
    slowCount: 0
    canceledCount: 0
    errorCount: 0
    doneCount: 0

    summary: {}
  }

  setTabRequestInfo: (status, req) ->
    info = @tabInfo[req.tabId]
    if info
      if status == 'start' and req.type == 'main_frame'
        if req.url.indexOf('chrome://errorpage/') != 0
          for own key, value of @_newTabInfo()
            info[key] = value
      if info.requestCount > MAXREQUESTCACHE
        # clear done or timeout request, decrease  memory
        nowTimeStamp = Date.now()
        Object.keys(info.requests).forEach((requestId) ->
          return if requestId == req.requestId
          if info.requestStatus[requestId] is 'done'
            delete info.requests[requestId]
            delete info.requestStatus[requestId]
          _request = info.requests[requestId]
          if _request?.timeStamp
            duration = nowTimeStamp - _request.timeStamp
            if duration > 10 * 60 * 1000 # 10 min timeout
              delete info.requests[requestId]
              delete info.requestStatus[requestId]
        )
        info.requestCount = Object.keys(info.requests).length
        # if it still exceed MAXREQUESTCACHE, just clean all by reset it
        if info.requestCount > MAXREQUESTCACHE
          @tabInfo[tab.id] = @_newTabInfo()
          return
      reqInfo = info.requests[req.requestId] || {}
      statusObj = {}
      statusObj[status] = req.timeStamp || Date.now()
      statusInfo = Object.assign({}, reqInfo.statusInfo, statusObj)
      info.requests[req.requestId] = Object.assign(
        {}, info.requests[req.requestId], req, {
          statusInfo: statusInfo,
        }
      )
      oldStatus = info.requestStatus[req.requestId]
      oldCategory = if oldStatus then @eventCategory[oldStatus] else null
      newCategory = @eventCategory[status] ? 'ongoing'
      if oldCategory
        info[oldCategory + 'Count']--
      else
        return if status == 'timeoutAbort'
        info.requestCount++
      info.requestStatus[req.requestId] = status
      info[newCategory + 'Count']++
      id = @getSummaryId?(req)
      if id?
        if newCategory == 'error'
          if oldCategory != 'error'
            summaryItem = info.summary[id]
            if not summaryItem?
              hostname = Url.parse(req.url).hostname
              summaryItem = info.summary[id] = {
                baseDomain: OmegaPac.wildcardForDomain(hostname)
                errorCount: 0
              }
            summaryItem.errorCount++
        else if oldCategory == 'error'
          # 真实失败后的纠正（例如随后收到 done，或被降级取消）：回滚该域计数，归零即移除。
          summaryItem = info.summary[id]
          if summaryItem?
            summaryItem.errorCount--
            delete info.summary[id] if summaryItem.errorCount <= 0
      for callback in @_tabCallbacks
        callback(req.tabId, info, req, status)
