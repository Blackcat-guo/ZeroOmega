# v2 运行时问题诊断：加载失败资源列表 / 5 个资源未加载 / 控制台报错

诊断时间：2026-12-26。基线：`2acc29e` + 工作区 firstRun 修复。方法：在真实无头 Chrome 159 加载重建后的 `dist-chrome`，用 `tools/diag/resource-failures.js` 构造取消、挂起、慢响应、连接拒绝、连接重置、跨域、DNS、iframe 拒绝、CDP 阻止等场景，对照 WebRequestMonitor 的 `tabInfo`/`summary`、徽标、真实 popup DOM 与 CDP Network 事件。原始输出：`%TEMP%\zo-v2-diag.txt`（exit=0，148 行）。

## 1. 「5 个资源未加载」的根因（P0）

`src/omega-target-chromium-extension/src/module/web_request_monitor.coffee` 把 **超过 5 秒未收到响应头** 的请求由 `_tick` 标为 `timeout`，而 `eventCategory.timeout = 'error'`，与真实失败同归于 `errorCount` 与 `summary.errorCount`：

- `_tick`（L113-124）：`now - req._startTime >= 5000` → `callback('timeout', reqInfo)`。
- `setTabRequestInfo`（L285-297）：`info[@eventCategory[status]+'Count']++`，`eventCategory.timeout='error'`，并累加 `summary[id].errorCount++`。
- popup `renderRequestError()` 用 `state.errorCount` 与 `summary` 渲染「N个资源未加载 / 加载失败的资源列表」，徽标也显示计数。

### 实测证据

| 场景 | 行为 | 结果 |
|---|---|---|
| `normal` | 正常页面 8 个请求 | errorCount=0，8 done，badge 空 |
| `cancel` | fetch/xhr abort、`img.src` 替换、iframe 移除，全部在 5s 内 | errorCount=0（CDP `canceled=true`），但 `ongoingCount=4` 永久残留、行 status 永久 `start` |
| `hang5` | 5 个图片请求挂起 >5s | t+6.2s **errorCount=5、badge=5、5 行 timeout、summary {127.0.0.1:{errorCount:5}}** → 与用户截图「5个资源未加载」一致 |
| `hang5-recover` | 挂起 5 个请求在 8s 被换成 `/ok.png`，旧请求 CDP 标 `ERR_ABORTED canceled=true` | 到 t+12.5s **errorCount 仍=5、badge=5**，5 行 timeout 永久不清 |
| `timeout-abort` | 挂起请求 7.5s `AbortController.abort()`（CDP canceled=true） | errorCount 永久=1 |
| `slow-heal` | 7s 后才返回 200 | 5s 时 errorCount=1，7s headers 到达后回落到 0（说明 done 能回滚，但 abort 不能） |
| `refused-other` | 第三方 127.0.0.2 连接拒绝 `ERR_CONNECTION_REFUSED` | errorCount=1，badge=1，summary 记第三方域 |
| `reset-other` | 第三方 `ERR_EMPTY_RESPONSE` | errorCount=1 |
| `cors` | 跨域 XHR `ERR_FAILED` | errorCount=1 |
| `dns` | `ERR_NAME_NOT_RESOLVED` | errorCount=1 |
| `frame-deny` | iframe 被 X-Frame-Options 拒绝（CDP `ERR_BLOCKED_BY_RESPONSE`，非 canceled），webRequest onCompleted 200 | 不计错误 |
| `blocked-by-cdp` | CDP inspector 阻止 | 不计错误 |
| `cancel` 同源 refused/reset | 同源子资源失败 | errorCount=0（只展示第三方域失败，与上游「这些资源」语义一致） |

### 结论

1. **慢 ≠ 失败**：`timeout` 只是 5 秒没收到响应头，长轮询、慢图片、流式响应、大文件都可能超过 5 秒；把它计入 `errorCount`/badge/失败列表是误报主因。
2. **超时后取消不清账**：`_requestError` 的 `ERR_ABORTED` 分支只在 `timeoutCalled and not noTimeout` 时发 `timeoutAbort`，但 `eventCategory.timeoutAbort` 仍为 `'error'`，旧状态也是 `'error'`，既不减 `errorCount` 也不减 `summary.errorCount`，导致永久残留。
3. **普通取消不收尾**：非 timeout 的 `ERR_ABORTED` 直接 `return`（`_requestError` 已先 `delete @_requests[req.requestId]`），`_tick` 无法再 pop 它；`ongoingCount` 和行状态永久 `start`，虽不计错误但会让人误以为还在加载。
4. **文案夸大**：popup 用「加载失败的资源列表 / N个资源未加载」，实际包含超时误报；且文案未区分「扩展／代理故障」与「第三方资源自身失败」，用户会理解成插件拦截资源。受影响的真实第三方失败（广告、统计、被网络阻断）确实存在，应提示但不归咎扩展，并允许收起/忽略。

## 2. 运行时报错（截图逐条）

| 报错 | 根因 | 修复 |
|---|---|---|
| `getPageInfo ==> TypeError: Cannot read properties of undefined (reading 'tabId')` | `ui/popup.js` 调 `send('getPageInfo')` 不带参数，background `method.apply(target, request.args)` → `module/options.coffee` 的 `getPageInfo: ({tabId, url}) ->` 对 undefined 解构 | popup 传 `{tabId: state.tabId, url: state.pageUrl}`；后端改 `({tabId, url} = {}) ->`，无 tabId 时跳过 `chrome.action.getBadgeText`；新增 `state.pageUrl` |
| `[1]/[2] Unhandled rejection: TypeError ... reading 'tabId'` | `background.coffee` 通用 dispatcher 同时挂 `promise.then(success)` 与 `promise.catch(error)`：方法抛错时 `.then` 派生的子 Promise 无拒绝处理，Bluebird 记 `[n] Unhandled rejection` | 合并为 `promise.then(...).catch(...)` 单链；`refreshActivePage` 子链补 catch；`test/v2_console_errors.cjs` 静态守卫生效 |
| `Uncaught ReferenceError: $script is not defined` | `build/build.js` 把 `$script` 桩写到 `dist/lib/zero-dependencies/script.js/script.min.js`，而 `overlay/popup-iframe.html:19` 引用 `./lib/script.js/script.min.js` → 404；外部 API 禁用时切到 `popup-iframe.html` | 桩写到正确路径；`x-background.js` 的 `POPUPHTMLURL` 与 `external_api.coffee` 的 setPopup 统一为 `popup/index.html`（自包含单页，不再走旧 iframe） |
| `Unchecked runtime.lastError: The message port closed before a response was received.` | 内容脚本 `sendInjected`/`sendAcceptLanguageUpdate` 以 promise 形式发 `noReply` 消息，后台不 respond → 通道关闭 rejection；`resolveTopUrl`/`getSpoofConfig` 回调未读取 `runtime.lastError` | 新增 `sendQuietMessage(rt,msg)`：带回调并读取 `rt.lastError`，Promise 桩另挂拒绝处理；`resolveTopUrl`、`getSpoofConfig` 回调读取 lastError；后台 dispatcher 链修复后不再产生未处理拒绝 |
| `Unchecked runtime.lastError: Could not establish connection. Receiving end does not exist.` | 同上传给后台的通道关闭（后台未应答/扩展重载后的孤儿内容脚本）；`tabs.sendMessage` 类广播已读 lastError（geo_fanout），主要是内容脚本 → 后台方向 | 同上，回调消费 lastError；popup 统一为 `popup/index.html`，不再经旧 `omega_target_popup.js` 发无处理回调 |

验证：rebuild 后跑 `tools/diag/resource-failures.js`，popup 实页（POPUP DOM PROBE）与后台通信正常，无 `getPageInfo` 异常；`test/v2_console_errors.cjs` 9 passing（getPageInfo 缺参兜底、popup 参数、promise 链、内容脚本 lastError 消费、$script 路径、弹窗入口）。

## 3. 修复口径（t3 验收）

- `timeout` 不计入 `errorCount`/`summary.errorCount`/徽标失败计数；仅在网络面板标为「慢」或独立 `slowCount`（不参与失败徽标）；`_requestDone`/`_requestError`/超时后到达的 headers 都要把慢计数清掉。
- `ERR_ABORTED`（无论是否 timeoutCalled）：视为取消，不是失败。把旧状态从 error 降级为 done/canceled（非 error），`errorCount` 与 `summary.errorCount` 回滚，并移除该行或标 `canceled`，不再永久占 `ongoingCount`。
- 连续超时后 abort（timeout-abort）同样降级为取消，不留在失败列表。
- 真实失败保留：`ERR_CONNECTION_REFUSED`/`ERR_NAME_NOT_RESOLVED`/`ERR_FAILED`/`ERR_EMPTY_RESPONSE` 等仍计入，但只统计第三方域（保持现有 `getSummaryId` 行为）。
- popup 文案改为准确、可操作：如「有 N 个外部资源加载失败（非本站主资源）」/「不会影响页面主要功能，也不由扩展造成」；超时不再出现在失败列表；提供关闭/不再提示按钮或折叠；监控默认关闭，开启后也只在 popup 顶部简要提示，不把第三方统计/广告失败当作插件故障。
- 补 E2E/单测：hang5（慢 5 个）errorCount=0、badge 无失败；hang5-recover 后 0 且行收尾；cancel 后 ongoingCount 回 0；timeout-abort errorCount=0；真实 refused-other/cors/dns 仍=1。`tools/diag/resource-failures.js` 可作为回归诊断脚本保留，或并入 E2E。
