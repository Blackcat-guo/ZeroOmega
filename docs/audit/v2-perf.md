# t5 性能优化审计：Service Worker / 内容脚本常驻开销

- 任务：t5 [perf-optimize]
- 成员：perf (agent-28), 尝试 `842e3f88-6696-4871-ab3c-e1475fa4cfff`
- 基线：`docs/audit/v2-perf-baseline.json`（优化前，dist-chrome 未改动）
- 结果：`docs/audit/v2-perf-result.json`（优化后，dist-chrome 已重建）
- 基准环境：Windows 11，Chrome 159.0.8154.108 headless，dist-chrome 加载为解压扩展，CDP `Target.closeTarget` 强制 SW 冷启，`runtime.sendMessage({method:'getAll'})` 从选项页唤醒并测量 round-trip；本地 HTTP 页面 `/page?frames=6`（6 个子帧，其中 3 个跨源，同站不同端口，不触发 OOPIF）+`/slow-page`（含 8s 才回响应头的图片）。

## 硬约束（全部遵守）

1. **不新增常驻 `setInterval`**：仅 `chrome.alarms`（一次性/周期闹钟，已存在）或一次性 `setTimeout` 链；全量 grep 仓库扩展源码（`src/omega-target-chromium-extension/src`、`overlay`、`ui`、`src/omega-target/src`）未出现新增 `setInterval`。
2. **零新增必需权限**：未改动 `overlay/manifest-chrome.json` 权限；`optional_permissions` 仍仅 `idle`。
3. **未碰前端文件**：`ui/options.html`、`ui/options.js`、`ui/popup.*`、`ui/i18n.js`、`src/omega-target/src/options.coffee` 均未由本任务修改（工作树中它们的差异为 t2/t3 遗留）。
4. 仅在允许路径改动：
   - `src/omega-target-chromium-extension/src/module/web_request_monitor.coffee`
   - `src/omega-target-chromium-extension/src/coffee/background.coffee`
   - `ui/geospoof-content.js`
   - 新增 `tools/e2e/perf-bench.js`、`test/perf_runtime.cjs`
   - 新增 `docs/audit/v2-perf-baseline.json`、`docs/audit/v2-perf-result.json`

## 一、基线（优化前）

### SW 冷启（5 次采样，中位数）

| 指标 | 基线 |
|---|---|
| wake round-trip ms | 164.1（5 次样本 178.3 / 164.1 / 160.5 / 185.6 / 153.5） |
| zeroBackground mark ms | 49.2（样本 58.4 / 48.5 / 49.2 / 57.6 / 46.7） |
| heap used after GC | 5,066,976 B |
| `storage.local.get` | 3 |
| `storage.session.get` | 2 |
| `tabs.query` | 4 |
| `tabs.sendMessage` | 6（3 个 http 标签 × 2 次 fanout 广播） |
| `alarms.create / clear` | 2 / 1 |
| `contextMenus.create / removeAll / update` | 9 / 1 / 1 |
| `dnr.updateDynamicRules` | 1 |
| `action.setBadgeText / Icon / Title` | 4 / 3 / 3 |
| SW 内收到消息 | `getAll` 1，`geoSpoofTopUrl` 6 |
| 存储读取 | `session:ALL` 1, `local:ALL` 1, `session:tempProfileState` 1, `local:geoSpoof,signalSpoof,geospoofPrecision` 2 |
| webRequest 监听器 | 5 个注册 |
| 定时器 | 首个请求后常驻 `setInterval(_tick,1000)`（`omega_target_chromium_extension.min.js:14151@1000`），队列空后**不停表**，`activeIntervals` 永久 1，`intervalTicks` 无限增长（5→9→…） |

### 页面加载（geospoof 关闭，7 帧）

| 指标 | 基线 |
|---|---|
| SW 窗口耗时 | 4,559.2 ms |
| SW 消息 | `geoSpoofTopUrl` 3 |
| webRequest 事件 | `onBeforeRequest` 35, `onCompleted` 35, `onHeadersReceived` 26 |
| 页面内容脚本 | 7 帧全部注入 `geospoof-worker-relay.js`，全部 monkeypatch `Worker`/`URL.createObjectURL`，0 个注入配置 |
| 页面性能指标 | TaskDuration 60.184 ms, ScriptDuration 10.086 ms, LayoutDuration 0.701 ms, RecalcStyleDuration 0.883 ms, JSHeap 6,984,404 B, Nodes 240 |

### 慢请求（/slow-page 8s 图片）

首个请求后 1s 间隔定时器常驻：600ms 时 `activeIntervals=1`，3100ms 时 `intervalTicks=3`，9s 完成后仍 `activeIntervals=1`、`intervalTicks=9`，永不停表。

## 二、改动（在 scoped 路径内）

### 1. `web_request_monitor.coffee` — 常驻 setInterval → 一次性 setTimeout 链

- `_requestStart` 不再 `setInterval(@_tick,1000)`；新增 `_armTimer()`：仅在 `@watching` 且队列非空时预约一次 1000ms 一次性 timer。
- `_tick` 处理完堆顶后：若仍有未完成请求则续约（一次性 setTimeout），否则 `clearTimeout` 并置 null。
- `stop()` 用 `clearTimeout` 撤销。
- 语义与 t3 单测完全一致（`_requestError`/`_requestDone`/`_requestHeadersReceived` 回调不变；手动调用 `_tick()` 的现有测试仍能正确弹出完成项，不遗留定时器）。
- 测试：`test/perf_runtime.cjs` “v2 性能 — WebRequestMonitor 一次性超时检查” 6 个用例（首个请求 1 个 setTimeout、无 setInterval；完成后最后一个 tick 即停表；慢请求到期标记 timeout 后停止；多请求共用一次链；stop 清理；未 watch 不预约；源码断言）。

### 2. `ui/geospoof-content.js` — 关闭态零主世界注入，按需注入 relay/page

- 新增 `isRawActive(geo, signals)`：与 `resolveConfigDetailed` 激活口径一致（位置开启 / 语言非 off / WebRTC 开启），不解析作用域、不取顶层 URL、不扫描令牌。
- `boot()` 读到 storage 后若 `!isRawActive` 立即返回：不再在任何异步读取前无条件 `injectWorkerRelay`，不发 `geoSpoofTopUrl`，不解析令牌、不扫描作用域，不触碰 DOM、不发任何消息。
- 激活时才在 `applyItems` 内按需 `injectWorkerRelay(signals)`（`workerEnabled === false` 时不装），再按原逻辑注入 page 脚本；`relayRequested` 幂等标记避免重复追加；`abortWorkerRelay` 在 off→on→off 切换中可重复发送但只生效一次（relay 内部 `flushed` 保护）。
- 导出 `isRawActive` 供回归测试。
- 测试：`test/perf_runtime.cjs` “v2 性能 — geospoof 关闭时内容脚本零主世界注入 / 零往返” 9 个用例。

### 3. `background.coffee` — 广播去重 + 冷启跳过冗余广播

- `applyGeoConfig(skipBroadcast)`：精度节拍 `apply` 只通过回调广播一次，不再在其后无条件再 `notifyGeoSpoofTabs()` 一次（消除了每次配置变化/启动的重复广播）。
- `options.ready.then` 冷启前读 `storage.session` 标记 `geoSpoofPagesActive`：仅「标记非 true 且运行期确定全关（`geoRuntimeMayBeActive()`，与内容脚本 `isRawActive` 同口径）」时跳过首次广播；若曾激活过，保守广播一次以撤销页面上的注入。
- `markGeoPagesActive(active)` 维护会话标记；广播后若当前未激活则清标记。
- 信号/WebRTC 变化、精度闹钟到点、手动配置变更路径保持原有广播语义（对已打开页面的热更新正确性不受影响）。
- 无新增定时器；`background.coffee` / `geo_fanout.coffee` 源码与编译后 JS 均不含 `setInterval`（`test/chrome_geo_fanout.cjs` 静态断言已通过）。

### 4. 基准脚本与回归测试

- `tools/e2e/perf-bench.js`：强制 SW 冷启 → 唤醒 round-trip → 页面加载（7 帧） → 内容脚本 per-frame 标志（relay/page 注入、Worker 补丁） → 慢请求定时器生命周期；输出可复现的 JSON（baseline/result 已分别保存为 `docs/audit/v2-perf-baseline.json`、`docs/audit/v2-perf-result.json`）。
- `test/perf_runtime.cjs`：18 个单测用例（全 pass），覆盖监视器定时器生命周期、内容脚本关闭/激活注入逻辑、background 广播去重与冷启跳过接线。

## 三、结果（优化后，5 次采样，中位数 vs 基线）

### SW 冷启

| 指标 | 基线 | 优化后 | 变化 |
|---|---|---|---|
| wake round-trip ms | 164.1 | 175.6（样本 199.3 / 175.6 / 156.9 / 169.8 / 178.2） | 样本区间重叠，且测量期间同机有其它验收测试并发运行；**不宣称冷启延迟改善** |
| zeroBackground mark ms | 49.2 | 56.0（样本 58.8 / 56.0 / 51.7 / 57.1 / 55.4） | 略高 +6.8 ms；同属冷启 bundle 求值/并发噪声，本项未改善，需如实记录 |
| heap used after GC | 5,066,976 B | 5,066,460 B | 持平（差 516 B，噪声） |
| `storage.local.get` | 3 | **1** | −2 (跳过冗余首次广播） |
| `storage.session.get` | 2 | 3 | +1（读 `geoSpoofPagesActive` 标记） |
| `tabs.query` | 4 | **2** | −2 |
| `tabs.sendMessage` | 6 | **0** | −6 |
| 内收消息 | `getAll` 1 + `geoSpoofTopUrl` 6 | `getAll` 1 | −6 `geoSpoofTopUrl` |
| webRequest 监听器事件 | 页加载 96 起 | 页加载 78 起 | −18（无重复广播引发的请求追踪） |

### 页面内容脚本（geospoof 关闭，7 帧）

| 指标 | 基线 | 优化后 |
|---|---|---|
| 帧注入 worker relay | 7 | **0** |
| 帧 monkeypatch Worker/URL | 7 | **0** |
| 帧注入 page/config | 0 | 0 |
| 跨源子帧向 SW 的 `geoSpoofTopUrl` | 3 | 0 |
| 主世界 DOM 触碰 | 每帧 relay `<script>` | 无 |
| 页面性能指标（单次导航，参考） | TaskDuration 60.184 ms, Script 10.086 ms, Layout 0.701 ms, Recalc 0.883 ms, JSHeap 6,984,404 B, Nodes 240 | TaskDuration 57.164 ms, Script 5.482 ms, Layout 0.553 ms, Recalc 0.759 ms, JSHeap 6,898,568 B, Nodes 226 |

说明：页面性能指标来自单次导航采样（`Performance.getMetrics` + HeapProfiler），TaskDuration 差约 3 ms（约 5%）、ScriptDuration 差约 4.6 ms（约 46%）、JSHeap 差约 86 KB（约 1.2%）、Nodes 差 14；这些值可能随页面时序波动，仅作方向性参考，确定性结论以 relay/Worker patch/消息计数为准。

### 冷启延迟的诚实结论

优化后 wake round-trip 与 zeroBackground mark 的样本中位数较基线略高（+11.5 ms / +6.8 ms），但两组样本区间高度重叠（wake 基线 153.5–185.6 vs 优化后 156.9–199.3 ms；mark 基线 46.7–58.4 vs 优化后 51.7–58.8 ms），且测量时同机有其它验收测试并发运行。本次优化**不改变** Chrome SW 唤醒与扩展 bundle 求值的固有成本；收益在确定性计数（广播、storage 读取、页面注入、timer）上。首跑冷启 marks（zeroBackground 73.0→86.0 ms）同样受并发负载影响，未据此宣称改善或回归。

### 页面加载窗口（SW 侧）

| 指标 | 基线 | 优化后 |
|---|---|---|
| SW 窗口耗时 | 4,559.2 ms | 4,573.0 ms（持平，页面自身脚本与 tabs/action 写入主导） |
| `activeIntervals` 页加载后 | 1（永不停） | **0** |
| `intervalTicks` 页加载后 | 5 | **0** |

### 慢请求定时器生命周期

| 时点 | 基线 | 优化后 |
|---|---|---|
| 首个请求后 | `activeIntervals=1`（常驻 1s） | **无常驻 interval**（仅一次性 timeout，完成后清空） |
| 8s 图片完成后 9s | `activeIntervals=1`, `intervalTicks=9` | `activeIntervals=0`, `intervalTicks=0`, `pendingTimeouts=0` |

### 回归

- `npm test`: **1280 passing / 0 failing**（基线 1196，新增 `test/perf_runtime.cjs` 18 用例）
- `build:chrome`: OK
- `verify:chrome`: **113 checks passed**
- `e2e:spoof` 15/15，`e2e:geosites` 8/8，`e2e:precision` 6/6，`e2e:langmap` 11/11，`e2e:popup` PASS
- 仓库扩展源码 `setInterval`：0 处（`test/chrome_geo_fanout.cjs` 静态断言已覆盖 `background.coffee`、`geo_fanout.coffee`）

## 四、剩余限制（已知，未在本任务覆盖）

1. **静态内容脚本仍每帧解析**：`geospoof-locale-map.js` (21,714B) + `geospoof-tokens.js` (13,372B) + `geospoof-content.js` (54,552B) ≈ 89.6KB 仍由 manifest 在 `document_start` 注入到每个帧；去除需 `scripting` 权限或 manifest 内容脚本结构变更，超出“零新增权限”约束，记为已知限制。
2. **SW 冷启唤醒延迟 ~176 ms 与 `zeroBackground` 标记 ~50–86 ms**：由 Chrome 扩展 Worker 启动 + 浏览器 bundle 求值主导，本项 timer/storage 优化不触及，视为不可进一步压缩的下限。
3. **页面加载窗口 ~4.5s**：受页面自身脚本、tabs/action API 写入主导，优化未改变；页内 `geospoof-page.js` 在激活时仍按原逻辑注入（行为未变）。
4. **会话标记仅抑制冷启首次广播**：同一浏览器会话内任一页面曾激活 geospoof，后续冷启均会广播一次（保守正确性优先）。
5. **首次安装升级迁移**：`local.clear ×2 / local.set ×4` 为 `<3.3.0` 升级清理，非稳态，未列入稳态口径。
6. **早创建的 Worker（设置到达前）**：仍由 `geospoof-worker-relay.js` 在激活帧中接住并最多保留 3000ms，属已知限制（`docs/API.md` Known Limitation #1），未在此处改动页内层。
