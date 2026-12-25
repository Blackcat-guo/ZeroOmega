SyncImpl = require('./sync_impl')

mainLetters = ['Z','e', 'r', 'o', 'O', 'm','e', 'g', 'a']
optionFilename = mainLetters.concat(['.json']).join('')

# T11（同步接口）：给 Gist 错误带上可判定的 code，供 UI 分类提示（无效凭据 / 缺 gist
# 权限 / Gist 不存在 / 网络 / 服务端）。message 仍保留可读中文，serverMessage 保留 GitHub 原文。
makeGistError = (code, message) ->
  err = new Error(message)
  err.code = code
  err.name = code
  err

classifyGistError = (res, data) ->
  status = null
  if res?.status? then status = Number(res.status)
  else if data?.status? then status = Number(data.status)
  code = switch status
    when 401 then 'GIST_UNAUTHORIZED'
    when 403 then 'GIST_FORBIDDEN'
    when 404 then 'GIST_NOT_FOUND'
    when 422 then 'GIST_INVALID'
    when 500, 502, 503, 504 then 'GIST_SERVER'
    else 'GIST_ERROR'
  messages =
    GIST_UNAUTHORIZED: 'GitHub Token 无效或已过期（401）'
    GIST_FORBIDDEN: 'GitHub Token 权限不足（403），请确认勾选 gist 权限'
    GIST_NOT_FOUND: 'Gist 不存在或 Token 无权访问（404）'
    GIST_INVALID: 'GitHub 拒绝了请求（422）'
    GIST_SERVER: 'GitHub 服务暂时不可用，请稍后重试'
    GIST_ERROR: 'GitHub Gist 请求失败'
  err = makeGistError(code, messages[code])
  err.status = status if status?
  err.serverMessage = data.message if data?.message?
  err

class GistSyncImpl extends SyncImpl
  constructor: ->
    @gistId = ''
    @gistToken = ''
    @gistHost = 'https://api.github.com'

  init: (config) ->
    gistId = config.uri || ''
    if gistId.indexOf('/') >= 0
      gistId = gistId.replace(/\/+$/, '')
      gistId = gistId.split('/')
      gistId = gistId[gistId.length - 1]
    @gistId = gistId
    @gistToken = config.token
    return Promise.resolve()

  _headers: ->
    {
      "Accept": "application/vnd.github+json"
      "Authorization": "Bearer " + @gistToken
      "X-GitHub-Api-Version": "2022-11-28"
    }

  getLastCommit: ->
    fetch(@gistHost + '/gists/' + @gistId + '/commits?per_page=1', {
      headers: @_headers()
    }).then((res) -> res.json()).then (data) ->
      if data.message
        throw data.message
      return data[0]?.version

  getOptions: (commitId) ->
    fetch(@gistHost + '/gists/' + @gistId, {
      headers: @_headers()
    }).then((res) -> res.json()).then (data) ->
      if data.message
        throw data.message
      optionsStr = data.files[optionFilename]?.content
      options = JSON.parse(optionsStr)
      actualCommitId = data.history[0]?.version
      return {options, commitId: actualCommitId}

  pushOptions: (options, previousCommitId) ->
    postBody = {
      description: mainLetters.concat([' Sync']).join('')
      files: {}
    }
    postBody.files[optionFilename] = {
      content: JSON.stringify(options, null, 4)
    }
    fetch(@gistHost + '/gists/' + @gistId, {
      headers: @_headers()
      method: "PATCH"
      body: JSON.stringify(postBody)
    }).then((res) ->
      res.json()
    ).then (data) ->
      if data.status is "404"
        throw new Error(
          "The token with Gist permission is required.")
      if data.message
        throw data.message
      return {commitId: data.history[0]?.version}

  # T11（同步新建 Gist）：用用户填入的 GitHub Token（需勾选 gist 权限）POST /gists
  # 创建一个私有 Gist，内含空的 ZeroOmega.json（与 optionFilename 一致），返回新 Gist ID
  # 与页面 URL。成功后的 gistId 由 ChromeOptions.createOptionsGist 回写 State。
  # opts: {token?, description?, filename?}；token 省略时用 init() 保存的 @gistToken。
  # rejects: err.code ∈ GIST_TOKEN_REQUIRED / GIST_UNAUTHORIZED / GIST_FORBIDDEN /
  #          GIST_INVALID / GIST_SERVER / GIST_NETWORK / GIST_ERROR。
  createNewGist: (opts = {}) ->
    token = opts.token ? @gistToken
    token = if typeof token == 'string' then token.trim() else ''
    unless token
      return Promise.reject(makeGistError('GIST_TOKEN_REQUIRED', '需要 GitHub Token 才能创建 Gist'))
    filename = opts.filename ? optionFilename
    headers = @_headers()
    headers["Authorization"] = "Bearer " + token
    headers["Content-Type"] = "application/json"
    files = {}
    files[filename] = {content: '{}'}
    body =
      description: opts.description ? 'ZeroOmega options'
      public: false
      files: files
    fetch(@gistHost + '/gists', {
      headers: headers
      method: "POST"
      body: JSON.stringify(body)
    }).then((res) ->
      parse = null
      try
        parse = res.json()
      catch e
        parse = null
      Promise.resolve(parse).then(null, -> {}).then (data) ->
        data = {} unless data and typeof data == 'object'
        ok = if typeof res.ok == 'boolean' then res.ok else (res.status? and res.status >= 200 and res.status < 300)
        if ok and data.id
          return {gistId: String(data.id), htmlUrl: data.html_url ? null, gistToken: token}
        throw classifyGistError(res, data)
    , (cause) ->
      err = makeGistError('GIST_NETWORK', '网络错误：无法连接 GitHub Gist 服务')
      err.cause = cause
      throw err
    )

module.exports = GistSyncImpl
GistSyncImpl.classifyGistError = classifyGistError
GistSyncImpl.makeGistError = makeGistError
GistSyncImpl.optionFilename = optionFilename
