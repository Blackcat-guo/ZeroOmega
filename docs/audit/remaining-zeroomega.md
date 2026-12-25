# ZeroOmega 域剩余差距重审（上游 c367db22 × 本仓库 HEAD 17a5daf）

> 重审日期：2026-12-24 ｜ 审计者：auditor（t1）
> 基线：HEAD `17a5daf`（2026-12-24，P3 收尾）；上游快照：`zero-peak/ZeroOmega` master `c367db22`（= release v3.5.2，2026-09-09，经 `api.github.com/repos/zero-peak/ZeroOmega/zipball/master` 取得；本地仓库中该提交亦作为祖先 `c367db2` 存在）。
> 本文只判「HEAD 上真实的代码与产物」，**不采信** `docs/audit/gap-matrix-zeroomega.md`（基线 a7898ec）与 `docs/FEATURE_MATRIX_AND_PLAN.md` 的状态列；两者仅作为「需要逐条复核的清单」使用。
> 覆盖范围（任务硬要求）：自动切换规则集导入/导出、Switchy/AutoProxy/Omega 规则列表、各 profile 类型 UI、单 profile 导入导出、冲突与代理变更、同步与认证、弹窗与菜单、检查与监控、临时规则、网络监控、i18n 全量文案。

## 0. 判定口径

| 记号 | 含义 |
| --- | --- |
| **已有** | HEAD 上存在等价或更完整的实现，且能被 UI 或公开 API 触达 |
| **部分** | 存在实现，但缺关键字段/入口/校验，或只在后端具备而 UI 不可达 |
| **缺失** | HEAD 上搜不到实现，或实现存在但不可运行（如选择了不存在的格式处理器） |
| **不适用** | 上游能力在本仓库目标（Chrome 移动端 + Fork 自建 UI）下无实现意义，附理由 |

证据写法：`本地路径:行` / `上游相对路径:行`（上游根 = 解压目录 `zero-peak-ZeroOmega-c367db2`，下文以 `U/` 代指；`U/omega-web/src/...` 为上游 UI 源码，`U/omega-target/...` 等为上游内核）。
本次审计为**纯静态复核**，未运行 `npm test`（避免与被审计的未提交改动串扰；测试现状单列 §13）。

### 0.1 上游快照与本仓库的体量差异（归一化行尾后比对）

| 包 | 上游文件数 | 与本地同路径比对 | 说明 |
| --- | --- | --- | --- |
| `omega-target` | 19 | 17 完全相同；仅 `src/default_options.coffee`、`src/options.coffee` 不同 | 本地 `options.coffee`（约 3.6k 行）在上游基础上扩写了站点代理、Switch 规则 CRUD、sync、profile 导入导出等 API |
| `omega-pac` | 8 | 仅 `src/index.coffee` 不同（多导出 `SiteProxy`） | 其余文件（含 `rule_list.coffee`、`profiles.coffee`）与上游逐字节一致 |
| `omega-target-chromium-extension` | 52 | 39 相同，13 不同；另新增 `action_indicator.coffee`、`geo_debugger.coffee`、`vpn_sync.coffee`、`log_error.coffee` 等 | 差异集中在站点 PAC 下发、指示器、监控器生命周期 |
| `omega-web` | 275 | **本仓库不存在**（`src/omega-web` 无此目录） | 上游 Angular 版选项页/弹窗**整体缺失**，由自建 `ui/*`（17 个文件）取代 → 上游 UI 的每一条能力都必须逐条在 `ui/` 中重新寻找等价实现 |

结论先行：**内核（omega-pac / omega-target）与上游高度同构，"剩余差距"几乎全部落在自建 UI 层与少量跨层接线**；另有 3 个「UI 声称支持但后端不可运行」的实质缺陷（Omega 规则格式、定时更新周期、检查此页面菜单）。

---

## 1. 自动切换规则集（SwitchProfile）导入 / 导出 —— 本任务的主目标

| # | 项 | 上游依据 | HEAD 证据 | 判定 | 缺口与实现落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 1.1 | 导出规则集为**可分发文件**（`.sorl`，含 `; Require:`/`; Date:`/`; Usage:` 注释头） | `U/omega-web/src/omega/controllers/switch_profile.coffee:7-23`（`Switchy.compose` → 拼头 → `downloadFile(blob, "OmegaRules_<name>.sorl")`） | `ui/options.js:3751-3764` `exportRuleListForSelected()` 只把文本塞进 `#backup` textarea；`ui/options.html:1413` 按钮在「备份与迁移」页；`src/omega-target/src/options.coffee:3353-3370` 仅返回字符串 | **部分** | 落点 `ui/options.js`（新增 `downloadRuleListFile()`：`Blob`+`a.download`，文件名 `OmegaRules_<name>.sorl`，注释头复用 `ruleList_usageUrl` 词条）；`ui/options.html` 在 `#pane-switch` 增导出按钮（现按钮在备份页，语义错位） | 单测：导出的文本以 `[SwitchyOmega Conditions]` 开头且含 `; Require:` 行；jsdom：点击后 `URL.createObjectURL` 被调用且 `a.download` 形如 `OmegaRules_x.sorl` |
| 1.2 | 导出支持 **with-result / exclusive** 两种形态 | `U/.../switch_profile.coffee:418` `compose(args, withResult: true)`；`U/.../partials/io.jade:12-14` `-exportLegacyRuleList` 复选项 | 后端已有 `opts` 透传：`options.coffee:3353-3370`；已被测试覆盖 `test/p1_profiles_api.cjs:655-675`（`withResult` 产出含 `+mine`/`+direct`）。UI 恒传 `{}`：`ui/options.js:3758` | **部分**（后端已有，UI 缺失） | `ui/options.html` 增「包含结果 profile（`@with result`）」复选框 + 默认值；`ui/options.js` 传 `{withResult: true/false}` | 单测断言 `withResult=true` 时文本含 `@with result`；jsdom 断言切换复选框后传给 `exportRuleList` 的 opts 变化 |
| 1.3 | 旧版兼容格式导出（Proxy Switchy! `.ssrl`，`[wildcard]`/`[regexp]`，默认目标规则前缀 `!`） | `U/.../switch_profile.coffee:25-55`；词条 `options_exportLegacyRuleList`/`...Help`（`U/omega-web` PO，已进入 `dist/_locales/zh_CN/messages.json`） | 全仓库无 `.ssrl` / `[wildcard]` 生成代码（`grep -r "ssrl\|\[wildcard\]" src ui test` 无命中） | **缺失** | 纯函数放 `src/omega-pac/src/rule_list.coffee`（新增 `LegacySwitchyCompose`，输入 `{rules, defaultProfileName}`，输出字符串，便于单测）；UI 导出时按格式选择调用 | 单测：3 条混合规则（HostWildcard/UrlWildcard/UrlRegex + 一条默认目标）输出逐字符断言（含 `#BEGIN`/`[wildcard]`/`[regexp]`/`#END` 与 `!` 前缀） |
| 1.4 | **导入规则集到 SwitchProfile**（把外部 `@with result` 文本解析成 `profile.rules`，校验引用与默认 profile） | `U/.../switch_profile.coffee:367-429`：`parseOmegaRules(code,{detect,requireResult})` → `OmegaPac.RuleList.Switchy.detect/directReferenceSet/parseOmega(strict)`，错误码 `notSwitchy`/`resultNotEnabled`/`unknownProfile`/`missingResultProfile`/`invalidRule`/`noDefaultRule`；`parseSource()` 用 `jsondiffpatch` 合并进 `profile.rules`，并把尾条 `profileName` 写回 `attachedOptions.defaultProfileName` | 后端**无**对应 API（`options.coffee` 全文无 `importRuleList`/`parseOmega` 调用）；UI 无入口（`ui/options.html:1020-1086` 的 `#pane-switch` 只有列表 + 单条规则表单）；测试无（`grep parseOmega test` 0 命中）。解析器本身已具备：`src/omega-pac/src/rule_list.coffee:54-268`（`detect`/`parseOmega`/`directReferenceSet`/`parse`/`compose`） | **缺失（本任务核心）** | ① `src/omega-target/src/options.coffee` 增 `importRuleList(profileName, text, opts)`：`detect` → `directReferenceSet` 引用校验（对比 `_options` 现有 profile）→ `parseOmega(strict, source:false)` → 覆盖/合并 `rules` → 回写 `defaultProfileName`（尾条）→ 单次 `_setOptions` 落盘；错误用 `code`+`args` 结构化返回（沿用 `makeCodedError` 风格，定义 `src/omega-target/src/options.coffee:104`，用法示例 `:313-370`）。② `ui/options.html` 在 `#pane-switch` 增导入区（textarea + 文件选择 + 「覆盖/合并」二选一 + 结果概要）。③ `ui/options.js` 增 `importSwitchRuleList()`，错误码映射到 `ruleList_error_*` 词条（词条已存在，见 1.6）。 | 单测（`test/switch_profile_import.cjs` 新建）：合法文本 → `rules.length`/顺序/`defaultProfileName` 正确；`unknownProfile` → 不写入任何规则（原子性）；`resultNotEnabled`/`notSwitchy`/`invalidRule` 各自返回对应 code；合并模式保留既有规则顺序；重复导入幂等（二次导入无 diff）。E2E：`tools/e2e/switch-import.js` 在真实扩展中导入后弹窗生效 |
| 1.5 | Switch 规则**源码视图**（编辑 ↔ 文本双向，`@with result` 往返） | `U/.../switch_profile.coffee:410-429` `toggleSource()`；`U/.../partials/profile_switch.jade:26` | 无源码视图（`#pane-switch` 无 textarea 编辑既有 rules） | **缺失** | 与 1.4 的纯函数同源：`exportRuleList(withResult:true)` 生成初稿，导入即提交；UI 加「源码」切换按钮，复用 1.4 的 import API | jsdom：打开源码视图后 textarea 内容等于 `exportRuleList({withResult:true})`；改一行提交后规则更新 1 条 |
| 1.6 | 导入错误提示（`ruleList_error_*` 词条） | 词条已在本地产物：`dist/_locales/zh_CN/messages.json`（`ruleList_error_resultNotEnabled`/`unknownProfile`/`missingResultProfile`/`invalidRule`/`noDefaultRule`） | `ui/i18n.js` 163 键中**无** `ruleList_error_*`；UI 无任何引用 | **部分**（词条有、接线无） | `ui/i18n.js` 增 5 个键（zh+en）；`ui/options.js` 按 `error.code` 取词并 `format` 占位符（`$PROFILE$`/`$LNO$`/`$SOURCE$`，参考 `i18n.js:431` `format`） | 单测：`i18n.js` 键集合在 zh_CN 与 en 中一致新增 5 键；jsdom：返回 `unknownProfile` 时界面文本含 profile 名 |
| 1.7 | 导入时的引用完整性（`directReferenceSet`）与默认规则缺失检测 | `U/.../switch_profile.coffee:378-388`；解析器严格模式 `U/omega-pac/src/rule_list.coffee:177-268`（`missingResultProfile`/`invalidRule`/`noDefaultRule`） | 解析器可用（`rule_list.coffee` 与上游逐字节一致），但无调用方 | **部分**（能力有、入口无） | 同 1.4①，调用时务必传 `strict:true` 且先做引用集合校验 | 单测覆盖 3 个严格错误分支（见 1.4） |
| 1.8 | 规则**备注**（`@note`）与拖拽排序 | `U/.../switch_profile.jade:62`（`ui-sortable`）、`:109`（`addNote`）；compose 输出 `@note` | 本地 compose 支持 `@note` 输出（`rule_list.coffee` 与上游一致），但 `options.coffee:2805-2905` 的 switch CRUD 无 `note` 字段、无 `moveSwitchRule`；UI 无备注列/拖动（`ui/options.js:975-1031`） | **缺失** | `addSwitchRule/updateSwitchRule` 增可选 `note`；新增 `moveSwitchRule(profileName, from, to)`；UI 加备注输入与上/下移按钮（拖动需引入排序库，建议先按钮） | 单测：`moveSwitchRule` 后顺序与 `@note` 往返一致；`exportRuleList({withResult:true})` 文本含 `@note` |

> **§1 结论**：`导出` 只完成「拿到字符串」，`导入` 完全缺失；解析/合成内核（`rule_list.coffee`）已具备全部能力，因此这是一项**中等工作量的接线 + UI + 测试**任务，而非重写。

---

## 2. 规则列表格式与 RuleListProfile

| # | 项 | 上游依据 | HEAD 证据 | 判定 | 缺口与实现落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 2.1 | Switchy 格式（`[SwitchyOmega Conditions]`，`@with result`/`@note`/`!` 独占/`: ` 转义/` +profile` 后缀） | `U/omega-pac/src/rule_list.coffee:54-268` | 与上游**逐字节一致**（`rule_list.coffee` 未修改） | **已有** | — | `test/p1_profiles_api.cjs:655-675` 已覆盖 compose；建议补 `parseOmega` 严格错误分支测试 |
| 2.2 | AutoProxy 格式（base64 `W0F1dG9Qcm94`、`@@` 例外、`/re/`、`\|start`、`\|\|host`、keyword） | 同上 `:8-52` | 同上 | **已有** | — | 建议补：base64 前缀解析 + `@@` 反向选择的单测（当前 `test/` 无 AutoProxy 解析用例） |
| 2.3 | **Omega 格式** | 上游**也没有** `RuleList['Omega']`（`U/omega-pac/src/rule_list.coffee` 仅 AutoProxy/Switchy） | UI 提供该选项：`ui/options.html`（`#profile-format`（`ui/options.html:835`）内 `<option value="Omega">`）、`ui/options.js:1550` `RULE_LIST_FORMATS = ['Switchy','AutoProxy','Omega']`、校验文案 `ui/options.js:1595`；但 `src/omega-pac/src/rule_list.coffee` 只导出 `AutoProxy`/`Switchy`，`profiles.coffee:65-67` `ruleListFormats: ['Switchy','AutoProxy']`，`profiles.coffee:472-476` 在 `analyze` 中抛 `Unsupported rule list format Omega!` | **缺失（且为功能缺陷）** | 方案 A（推荐，与上游对齐）：从 `ui/options.js:1550` 与 `#profile-format` 选项移除 `Omega`，把 `<option>` 改为「Switchy（含 @with result）」「AutoProxy」；`validateRuleListForm` 文案同步。方案 B：实现 Omega 格式解析器（无上游权威定义，不建议） | 单测：`RULE_LIST_FORMATS` 与 `OmegaPac.Profiles.ruleListFormats` 集合相等（防止再次漂移）；jsdom：格式下拉不含 Omega；导入/保存 RuleList 不再产生 `Unsupported rule list format` |
| 2.4 | RuleListProfile 订阅（sourceUrl / headers / format / match / default / ruleText / 立即更新 / 下载失败保留旧值） | `U/.../partials/profile_rule_list.jade`；`U/.../switch_profile.coffee:278-361`（附挂规则列表） | `ui/options.html:829-862` 字段齐全；`ui/options.js:1567-1676`（`readRuleListForm`/`validateRuleListForm`/`updateRuleListProfile`，`parseRuleHeaders` 校验 `Name: Value`）；后端 `options.coffee:3212-3249`；`test/p2_list_background.cjs` 覆盖下载与失败保留 | **已有** | 缺 `lastUpdate`/`obsolete`（改 URL 未下载）提示与「行数统计」：词条 `options_ruleListLastUpdate`/`options_ruleListObsolete`/`options_ruleListLineCount` 已存在但 UI 未展示（`ui/options.js:763-795` `loadPacMeta` 未读取 `lastUpdate`） | 单测：保存新 sourceUrl 后 `lastUpdate` 为空 → 界面显示「已过时」提示；下载成功后显示时间 |
| 2.5 | 定时更新周期（`-downloadInterval`） | `U/.../partials/io.jade`（`options_downloadInterval` 下拉 15/60/180/360/720/1440/从不）；内核 `U/omega-target/src/options.coffee`（`schedule('updateProfile', interval)`） | UI 输入框 `#profile-download-interval`（`ui/options.html:855`），保存走 `send('setGeneralSettings', {downloadInterval})`（`ui/options.js:1677-1695`）；**但 `getGeneralSettings`/`setGeneralSettings`（`options.coffee:2131-2216`）完全没有 `downloadInterval` 分支** → `value` 为空对象时直接 `resolve(getGeneralSettings())`，保存**静默无效**；调度只读 `-downloadInterval`（`options.coffee:771-772`、`:993-994`） | **部分 → 实为缺陷** | `options.coffee:2131-2216` 增 `downloadInterval`（0–10080 整数，`-downloadInterval` 键）读写，并返回在 `getGeneralSettings()`；UI 改用返回值得出真值 | 单测：`setGeneralSettings({downloadInterval:60})` 后 `getAll()['-downloadInterval']===60`，`getGeneralSettings().downloadInterval===60`；非法值（负/非整数/10081）被拒；jsdom：保存后重新加载输入框仍为 60 |
| 2.6 | 订阅内容格式自动识别（`update()` 里 `detect` 推断 format） | `U/omega-pac/src/profiles.coffee` RuleListProfile `update` | 与上游一致（`profiles.coffee:505-517`） | **已有** | — | 建议补单测：粘贴 AutoProxy 文本保存后 `format` 自动变为 AutoProxy |
| 2.7 | RuleList 的 PAC 生成（`_setOptions` 时由 ruleList 派生 `pacScript`） | 上游同构 | `options.coffee:940-941` `generateProfileTempPac(value)`；`profiles.coffee:487-495`（`isTempPacProfile` 走 SwitchProfile 编译） | **已有（但受 2.3 影响）** | 选 Omega 时该调用抛错，导致保存流程报错；移除 Omega 即解 | 与 2.3 同一验收 |

---

## 3. 各 profile 类型 UI

| # | 类型/能力 | 上游依据 | HEAD 证据 | 判定 | 缺口与落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 3.1 | 类型可选集合 | `U/.../partials/new_profile.jade`（Fixed/Switch/Pac/Virtual）+ `partials/profile_rule_list.jade` | `ui/options.html:780-786`：Fixed/Pac/Switch/Virtual/RuleList；`ui/options.js:49` `PROFILE_TYPES` | **已有** | — | 已有 `test/profile_manage.cjs` |
| 3.2 | Fixed：主端点 scheme/host/port + bypass | `U/.../partials/profile_fixed.jade` | `ui/options.html:790-813`；`ui/options.js:1700-1745`（`normalizeHost`/`normalizePort`/`parseBypass`） | **已有** | — | `test/p1_profiles_api.cjs:231-395` 覆盖 |
| 3.3 | Fixed：**按协议分设**（http/https/ftp 各自 host/port/scheme） | `U/.../fixed_profile.coffee:41-60`（`proxyEditors` 按 scheme） | `ui/options.html:871-906`（三行：scheme/host/port）；`ui/options.js:1228-1266`（`setProtocolRow`/`readProtocolRows`，`PROTOCOLS = ['http','https','ftp']`，`:50`） | **已有** | 上游的 `socks4/socks5` 分支 UI 未提供（后端支持，`profiles.coffee` scheme 表含 socks4/socks5；主端点下拉已含 SOCKS4/5）→ 建议补两行或说明「仅主端点可用 SOCKS」 | 单测：`updateProfileProxy` 传 socks5 perProtocol 时后端接受、UI 可回填（当前 UI 无该行，需先补 UI） |
| 3.4 | Fixed：**按协议凭据** | `U/.../fixed_profile.coffee:43-60`（`authSupported`/`editProxyAuth(scheme)`/`authNotSupported`） | UI 只有「主端点凭据」两个输入框（`ui/options.html:908-921`），保存只写 `extra.auth.fallbackProxy`（`ui/options.js:1729-1741`）；后端**已支持**按分支写凭据（`test/p1_profiles_api.cjs:285-347` 覆盖 `auth[proxyForHttps]` 等） | **部分** | UI 增「按协议凭据」编辑（可复用 `#profile-http/https/ftp` 行内按钮 + 模态框）；补 `authNotSupported`（SOCKS5 需 `browser.proxy.onRequest`）、PAC 场景的 `authAllWarningPac*` 与 `authReferencedWarning` 提示（词条均已存在） | 单测（jsdom）：编辑 https 分支凭据后 `updateProfileProxy` 收到 `auth: {proxyForHttps: {...}}`；固定分支凭据不被覆盖 |
| 3.5 | Fixed：`proxyDNS` 开关 | `U/.../fixed_profile.coffee:24`（`proxyDNS ?= true`） | UI 无（`grep proxyDNS ui/` 0 命中），后端 `updateProfileProxy` 不写该字段 | **缺失** | `ui/options.html` Fixed 区加复选框；`options.coffee:updateProfileProxy` 增 `proxyDNS` 写入（`profiles.coffee` FixedProfile 编译已使用该字段） | 单测：写 `proxyDNS:false` 后 `getSiteProxyProfiles` 回读一致；PAC 文本中 SOCKS 分支走 `SOCKS5` 而非 `SOCKS5 host`（DNS 远程解析） |
| 3.6 | 类型锁定（已有 profile 不可转换类型） | 上游通过 `new_profile` 模态只创建，不存在转换 | `ui/options.js:1286-1292`（`typeSelect.disabled = !!state.editingProfile`，`title` 说明） | **已有（与上游一致）** | — | 无需 |
| 3.7 | Virtual：目标选择 + 自引用校验 | `U/.../partials/profile_virtual.jade` | `ui/options.html:864-869`；`ui/options.js:1778-1782`（自引用拒绝）；后端 `options.coffee:3101-3112`；测试 `test/p1_profiles_api.cjs:503-540` | **已有** | 缺「**替换全部引用**」（`replaceRef` 迁移）按钮 → 见 5.5 | 见 5.5 |
| 3.8 | PAC：pacUrl + 脚本 + 立即更新 + 失败保留 | `U/.../partials/profile_pac.jade`、`U/.../pac_profile.coffee` | `ui/options.html:815-828`；`ui/options.js:1504-1551`；后端 `options.coffee:3140-3185`；测试 `test/p2_pac_api.cjs` | **已有** | 缺 **PAC 自定义请求头**（上游 `U/.../pac_profile.coffee:51-57` `addHeader/removeHeader`，`profile.headers` 由 `options.coffee:1274-1279` 拉取时使用）；缺「本地 PAC 文件」提示组（`options_pacUrlFile`/`pacUrlFileDisabled` 词条已有） | 单测：PAC profile 保存 `headers:[{name:'X-A',value:'1'}]` 后 `updateProfile` 的 fetch 请求头含该键（可用假 `fetchUrl` 断言） |
| 3.9 | 颜色（含调色板、继承 Virtual 目标色） | `U/.../profile.coffee`（`profileColorPalette`/`getProfileColor`） | `ui/options.html:925-939` 固定 8 色；`ui/options.js:1213-1227`；后端 `options.coffee:3257-3275`（`#rrggbb` 校验、内置不可改） | **部分** | 上游为 spectrum 调色板 + 最近 5 色 + Virtual 继承目标色；建议补「取目标色」按钮与自定义 hex 输入；`getProfileColor` 继承逻辑可放后端 | 单测：Virtual 无 color 时回读为目标色 |
| 3.10 | AutoDetect（WPAD） | 上游仅内核别名，UI 无独立入口（`U/omega-pac/src/profiles.coffee:'AutoDetectProfile': 'PacProfile'`） | 后端 `src/omega-pac/src/profiles.coffee:393` 同样别名为 PacProfile；UI 无此类型 | **不适用（与上游一致）** | 若需暴露，等价做法是新建 PacProfile 并填 `http://wpad/wpad.dat`（`default_options.coffee:813` 已是该默认值） | 无需 |
| 3.11 | System / Direct 内置 | 上游 `builtinProfiles` | `ui/options.html` 全局代理与各 select 含 `direct`/`system`；`ui/options.js:1894-1932`（system 提示「站点规则不会生效」）；删除/改色被拒（`options.coffee:3382-3386`、`:3262`） | **已有** | 缺 `-builtinProfiles` 覆盖 UI（上游同样无 UI，仅 `options_default`） → 与上游一致，记不适用 | — |
| 3.12 | 内置 profile 显示名/徽标文案 | `U/omega-locales` PO（`profile_direct`/`profile_system`/`browserAction_profileDetails_*`） | `dist/_locales/*/messages.json` 已含；弹窗与选项页**硬编码中文**显示名（`ui/popup.js` `renderProfiles`、`ui/options.js:519-548`） | **部分** | i18n 迁移时统一取 `chrome.i18n`/`i18n.js` 词条（见 §11） | 见 §11 |

---

## 4. 单个 profile 导入 / 导出 与备份

| # | 项 | 上游依据 | HEAD 证据 | 判定 | 缺口与落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 4.1 | 单 profile 导出为 JSON | 上游无独立实现（`exportRuleList`/`exportScript` 之外用整包备份） | 后端 `exportProfile`（`options.coffee:3281-3294`，剥离 `revision`/`lastUpdate`/RuleList `pacScript`/`sha256`）；UI `ui/options.js:3702-3717`；测试 `test/p1_profiles_api.cjs:542-655` | **已有** | 只填 textarea，无下载、无「含凭据」警告（导出内容包含代理用户名/密码）；建议增下载按钮与警告文案 | 单测：导出含 `auth` 且不含 `sha256`；jsdom：下载文件名为 `<profile>.json` |
| 4.2 | 单 profile 导入（JSON 粘贴） | 上游无 | 后端 `importProfile(data,{name,overwrite})`（`options.coffee:3304-3343`）；UI `ui/options.js:3766-3796`（重名给出可读提示）；测试 `:660-700` | **已有** | UI 未暴露 `overwrite`/`name` 选项 | jsdom：勾选「覆盖同名」后传入 `{overwrite:true}` |
| 4.3 | 导出 PAC 文本 | `U/.../master.coffee:33-` `exportScript`（`.pac` 下载，Shift 强制 SOCKS 修复） | 后端 `pacForProfile(profile, compress)`（`options.coffee:1080-1088`）；UI `ui/options.js:3728-3749`（`send('pacForProfile', profile, false)`） | **部分** | 无 `.pac` 下载、无 compress（压缩）选项、无 Shift-SOCKS 兼容模式 | jsdom：下载 `.pac`；单测：`compress:true` 时文本长度更短且 `FindProxyForURL` 仍存在 |
| 4.4 | 整包备份导出/导入（JSON 文件） | `U/.../io.coffee:67-100`（`exportOptions`/`restoreLocal`） | `ui/options.html:1387-1403`；`ui/options.js:3517-3696`（导出/复制/导入/下载/上传 + `formatImportReport` 报告）；测试 `test/p1_geo_options.cjs:360-500` | **已有（优于上游：有导入报告）** | — | 已覆盖 |
| 4.5 | **在线恢复**（从 URL 拉备份） | `U/.../io.coffee:104-118`（GET，10s 超时）；`U/.../partials/io.jade:33-38` | 无（`ui/` 无 `restoreOnline`/在线恢复 文案与入口） | **缺失** | `ui/options.html` 备份区加 URL 输入 + 「在线恢复」按钮；`ui/options.js` 用 `fetch`（10s `AbortController`）→ 复用 `importBackup` 流程；需 `<all_urls>`（已有） | jsdom（stub fetch）：成功导入；超时/HTTP 错误显示分类错误且不改现有选项 |
| 4.6 | 旧版选项迁移（`upgrade`） | `U/.../upgrade.coffee` | `src/omega-target-chromium-extension/src/coffee/upgrade.coffee` 与上游一致（含 `-downloadInterval` 补齐） | **已有** | — | 沿用现有测试（如有） |

---

## 5. 冲突与代理变更处理

| # | 项 | 上游依据 | HEAD 证据 | 判定 | 缺口与落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 5.1 | 撤销其他扩展对代理的更改（`-revertProxyChanges`） | `U/.../partials/general.jade`；`U/omega-target/.../options.coffee:setExternalProfile` | 后端 `options.coffee:3436-3462`（`setExternalProfile` 回退到 `_revertToProfileName`）；UI 复选框 `ui/options.html:700` + `ui/options.js:2071-2102/2103-2119` | **已有** | — | 单测：外部 profile 变化后当前 profile 被回滚 |
| 5.2 | 代理不可控（app/policy/disabled/upgrade/unknown）提示与管理入口 | `U/.../popup.jade`（`proxy_not_controllable`）；词条 `popup_proxyNotControllable*` | `ui/popup.js:21-52`（MESSAGES 5 类 + Details）+ `:248-283`（`renderNotControllable`，`openExtensionsPage` 打开 `chrome://extensions/`）；后端 `module/options.coffee:165-175`（`proxyNotControllable` 状态） | **已有（以页面内横幅替代上游整页）** | 上游为独立 `popup/proxy_not_controllable.html` 全屏页；功能等价，无需改 | 已有 `test/popup_p1.cjs` |
| 5.3 | 外部 profile（`setExternalProfile`）导入并命名保存 | `U/.../popup.jade:35-42`（输入名称）+ `popup.coffee` `saveExternal`（`addProfile` → `applyProfile`） | 后端 `options.coffee:3430-3463`；弹窗只读展示名称（`ui/popup.js:284-297`，`#external-profile-name` 为 `<span>`），无命名/保存按钮 | **部分** | 弹窗把 `#external-profile-name` 改为可编辑输入 + 「保存为情景模式」按钮 → `addProfile(profile, {name})` + `applyProfile` | jsdom：system profile 下出现输入框，提交后调用 `addProfile`（含 name）并 `applyProfile` |
| 5.4 | **删除 profile 的引用检查**（被引用则拒绝并列出引用者；删除时清理 `-startupProfileName`/`-quickSwitchProfiles`） | `U/.../profile.coffee:31-73`（`referencedBySet` → `cannot_delete_profile` 模态；清理启动/快速切换）+ `partials/cannot_delete_profile.jade` | 后端 `deleteProfile`（`options.coffee:3379-3395`）只做「当前使用中/内置」校验 + 移除引用它的站点规则；**不查其它 profile 引用、不清理启动/快速切换**；UI `ui/options.js:1875-1893` 仅确认框；`Profiles.referencedBySet` 能力存在（`src/omega-pac/src/profiles.coffee:206-218`）但未被调用 | **缺失（高风险：产生悬空引用）** | `deleteProfile` 增 `referencedBySet(name, @_options)`：非空则 `reject` 带 `code:'PROFILE_REFERENCED'` + `args:[names]`；删除时同时清 `-startupProfileName`（置空）与 `-quickSwitchProfiles`（过滤）；UI 显示引用者清单与提示（词条 `options_profileReferredBy`/`options_modifyReferringProfiles` 已存在） | 单测：被 Switch 规则引用时删除失败且引用者名单正确；删除后排他引用被清理（`-startupProfileName===''`、quickSwitch 不含该名）；悬空引用不再触发 PAC 生成中的 `_profileNotFound`（`options.coffee:1067-1074`） |
| 5.5 | 替换引用（`replaceRef` 迁移到 Virtual） | `U/.../profile.coffee` `replaceProfile` + `partials/replace_profile.jade`（Virtual 页「取代目标情景模式」） | 后端 `replaceRef/renameProfile` 完整（`options.coffee:1314-1420`，含站点规则/启动/快速切换改写），测试 `test/p1_profiles_api.cjs:412-480`；**UI 无入口** | **部分（后端已有，UI 缺失）** | Virtual 编辑区加「以本代理取代…」按钮：选择源 profile → 调 `replaceRef(from, virtualName)` → 刷新；危险操作需二次确认（`dialog_*` 词条已存在） | jsdom：确认后调用 `replaceRef` 并刷新列表；单测已覆盖语义 |
| 5.6 | 重名 / 保留名 / 隐藏名校验 | `U/.../master.coffee` `newProfile`（重名、`__` 保留、`_` 隐藏提示） | 后端只查重名（`options.coffee:2941-2965`，错误串 `already taken`）；UI 只查本地重名（`ui/options.js:1708-1716`）；无 `__` 保留与 `_` 隐藏提示（词条 `options_profileNameReserved`/`options_profileNameHidden` 已存在） | **部分** | 后端 `addProfile`/`renameProfile` 增 `__` 前缀拒绝；UI 增 `_`/`__` 提示文案 | 单测：`__x` 被拒（code `INVALID_PROFILE_NAME`）；`_x` 允许但列表标注「不在弹窗显示」 |
| 5.7 | 站点规则 > 自动切换 > 全局代理 的优先级告知 | 上游无（站点规则为 Fork 新能力） | `ui/options.html:955`（`#rules-priority-note`）、`:1024`（`#switch-priority-note`）；后端 `options.coffee` 站点 PAC 与 `matchProfile` 组合 | **已有** | 建议在 `#pane-switch` 的导入区复用同一提示 | 文案级 |

---

## 6. 同步与认证

| # | 项 | 上游依据 | HEAD 证据 | 判定 | 缺口与落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 6.1 | Gist 后端（`ZeroOmega.json`、`PATCH /gists/{id}`、commit 版本、粘贴 gist URL 自动取 id） | `U/.../sync_impl_gist.coffee` | `src/omega-target-chromium-extension/src/module/sync/sync_impl_gist.coffee`（`fetch` + `api.github.com`）；后端 `options.coffee:3471-3552` `setOptionsSync`；UI `ui/options.html:1438-1447` + `ui/options.js:3906-3937/3977-4011` | **已有** | **缺「新建 Gist」**（上游 `U/.../io.coffee:121-150` `createNewGist` POST `/gists`）→ 用户必须先手工建 gist 并填 ID | 单测（stub fetch）：无 gistId 时点「自动创建」→ POST `/gists` 且回填 id/token；失败显示分类错误 |
| 6.2 | WebDAV 后端（MKCOL、commit 文件、Basic/Bearer、Digest 报错） | `U/.../sync_impl_webdav.coffee` | 同文件与上游一致；UI `ui/options.html:1448-1460`（uri/user/pass）、`ui/options.js:3913-3928`；测试 `test/ui_pages.coffee:1995-2030` 覆盖 payload | **已有** | — | 已覆盖（UI 层） |
| 6.3 | 内置 `storage.sync`（`zeroOmegaSync` 键、跨设备免配置、`toggleBuiltInSync`） | `U/.../partials/io.jade`（`useBuiltInSync`）；`U/omega-target/src/options_sync.coffee:228-260` | 后端：`options_sync.coffee:10,228-260`（`getBuiltInSyncConfig`/`toggleBuiltInSync`）、`options.coffee:684-700`（启动时用内置配置自愈）、`:3521-3546`（`useBuiltInSync` 分支）；UI：`#sync-backend` 有 `builtin` 选项（`ui/options.html:1431-1436`），但 `syncArgsFromForm`（`ui/options.js:3912-3937`）把 `builtin` 落进 gist 分支（`syncBackendType:'gist'` + `useBuiltInSync:true`），`enableSync`（`:3977-4012`）仍强制要求 Gist ID + Token | **部分（后端已有，UI 语义错）** | UI 增 `syncBackendType:'builtin'` 分支：不要求 gistId/token（可选）；`syncBackendOf`（`:3901-3904`）需识别 `builtin`（当前实现只识别 webdav，其余一律 gist → 选择器回读丢失）；`setOptionsSync` 侧允许 `syncBackendType==='builtin'` 时 `gistId` 为空（当前 `options.coffee:3493-3506` 未校验但 `sync.init` 需要 gistId，需在 `.../module/sync/sync_impl.coffee:29-34` 增加 builtin 只走内置通道的分支） | 单测：`useBuiltInSync:true` 且无 gistId 时 `setOptionsSync` 不抛错，且 `toggleBuiltInSync(true)` 被调用；jsdom：选 builtin 后 Gist 字段隐藏、无必填校验、回读仍显示 builtin |
| 6.4 | 同步 UI（启用/拉取/强制覆盖/禁用/删除云端/状态与冲突提示） | `U/.../partials/io.jade`、`io.coffee` | `ui/options.html:1427-1470`；`ui/options.js:3939-4105`（`renderSyncState`/`loadSyncUi`/`enableSync`/`pullFromRemote`/`forceOverwriteRemote`/`disableSync`/`resetSync`）；冲突态文案与 `#sync-force` 显隐已实现；测试 `test/ui_pages.coffee:1980-2060` | **已有** | `syncBackendOf` 回读问题（见 6.3）；凭据输入为 `type=password` 但无「显示」切换 | jsdom：见 6.3；密码显隐按钮可后置 |
| 6.5 | 同步凭据不外泄（不写入导出配置） | 上游同（凭据在 `state`，不在 `_options`） | 后端 `_state` 存 `gistToken`（`options.coffee:3496-3505`）；`exportProfile`/备份导出不包含 state（`options.coffee:3281-3294`、`getAll` 仅 `_options`）；`ui/options.html:1461` 明示「凭据只保存在本机同步状态里」 | **已有** | — | 单测：备份 JSON 不含 token 字段 |
| 6.6 | 代理认证 UI（用户名/密码/按协议/警告） | 见 3.4 | 见 3.4 | **部分** | 见 3.4 | 见 3.4 |
| 6.7 | 同步失败分类错误（网络/认证/冲突） | `U/.../sync_impl_*.coffee` 错误串 | 后端错误串保留（如 `WebDAV getLastCommit failed: <status>`）；UI `enableSync` 只识别 `/conflict/i`，其余原样显示 | **部分** | UI 增分类（401/403 → 凭据；404 → gist 不存在；网络 → 提示重试） | jsdom（stub reject）：401 显示凭据提示文案 |

---

## 7. 弹窗与菜单

| # | 项 | 上游依据 | HEAD 证据 | 判定 | 缺口与落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 7.1 | 弹窗**全局情景模式切换列表**（内置 + 自定义，当前/生效高亮） | `U/.../popup.jade:31-60`（`builtinProfiles`/`customProfiles`、`isActive`/`isEffective`、`bg-info`）；`U/.../popup.coffee` `applyProfile` | 弹窗无任何全局切换列表：`ui/popup.html` 只有站点代理管理（`#workspace`）、临时规则、自动切换三块；`ui/popup.js` 内无 `applyProfile` 调用（`grep` 0 命中），只有 `#profile` 用于站点规则目标 | **缺失（最影响日常使用的缺口）** | 在弹窗顶部加「情景模式」区：`builtinProfiles`(direct/system) + 自定义（隐藏 `_` 前缀）→ 点击 `applyProfile(name)` + `chrome.tabs.reload`（受 `-refreshOnProfileChange` 控制）；当前项高亮，`isEffective` 复用 `getState` 的 `currentProfileName` 与 `validResultProfiles` | jsdom：渲染 N 个 profile，点击后调用 `applyProfile`；当前项有 `active` 类；`_hidden` 的 profile 不出现。E2E：`tools/e2e/popup-profile-switch.js` 实机切换后 `chrome.proxy.settings` 生效 |
| 7.2 | 弹窗键盘快捷键（`0`/`s`/`e`/`a`/`+`/`t`/`o`/`r`/`1-9`/`j`/`k`/`?`） | `U/.../popup/js/keyboard.js:2-40`（`keyHandler` 映射 keyCode → 元素 id） | `ui/popup.js` 无 `keydown` 监听（`grep keydown|keyCode` 0 命中）；`ui/popup.html` 无 `data-shortcut` 属性 | **缺失** | 新建 `ui/popup_keys.js`（映射表 + `keydown`），与 7.1/7.3/7.4 的元素 id 绑定；随 `build/build.js` 复制 | jsdom：按 `s` 触发 system profile 点击；`?` 打开帮助层；`1-9` 切换快速切换列表第 n 项 |
| 7.3 | 快捷键帮助层 | `U/.../popup/js/keyboard_help.js`（`showKeyboardHelp`） | 无 | **缺失** | 弹窗内 `<dialog id="keyboard-help">` + 映射渲染（键位取自 7.2 同一张表，避免漂移） | jsdom：`?` 打开、列出全部键位、Esc 关闭 |
| 7.4 | 快速切换（数字键 / 图标点击循环 / 右键「启用快速切换」） | `U/.../popup.coffee`（quickSwitch）、`U/.../partials/general.jade`（`options_quickSwitch`） | 后端完整：`-quickSwitchProfiles`（`options.coffee:2140-2160` 读取、`2180-2190` 写入）、`background.coffee`/`module/options.coffee:82-95`（图标点击循环）；右键菜单项已创建（`background_preload.coffee:57-58`）且已接线（`module/options.coffee:67-79` 写 `-enableQuickSwitch`，未启用时打开选项页）。**UI 缺**：选项页无「启用快速切换」复选框（`ui/options.html` 通用页无该项），弹窗无 1-9 快捷切换 | **部分** | 选项页通用区加 `#enable-quick-switch`（写 `-enableQuickSwitch`，并入 `get/setGeneralSettings`）；弹窗加 1-9 与列表渲染（数据取 `getGeneralSettings().quickSwitchProfiles`） | jsdom：勾选后 `setGeneralSettings` 收到 `enableQuickSwitch`；弹窗按 1 切换第一项 |
| 7.5 | 右键菜单项齐全（检查页面/框架/链接/元素、快速切换、网络监视器、临时规则、选项、重启、反馈） | `U/omega-target-chromium-extension/src/module/inspect.coffee:27-40`（**含 `inspectPage`**）+ `background_preload.coffee` | 本地 `background_preload.coffee:10-43` 只创建 `inspectFrame`/`inspectLink`/`inspectElement`；`module/inspect.coffee:19-26` 在有 `zeroInspectMenuControl` 时**只切可见性并 return**，`inspectPage` 的 create 代码（`:34-41`）在 Chrome 上永不执行；`background.coffee:27` 的 `inspectPage` 分支因此不可达。其余菜单项齐全（`background_preload.coffee:50-100`） | **部分（Chrome 构建缺「检查此页面」）** | `background_preload.coffee` 的 `INSPECT_MENU_IDS` 增 `inspectPage`（`contexts:['page']`），`setVisible` 逻辑同步 | `test/p1_chrome_shell.cjs` 断言菜单 id 集合含 `inspectPage`；E2E：页面右键出现该菜单且点击后弹出检查结果 |
| 7.6 | 弹窗规则编辑（条件类型选择、子域层级切换、条件帮助） | `U/.../popup.jade:104-171`（`toggleSubDomainLevel`、`conditionForm`、`openConditionHelp`）、`popup.coffee` `prepareConditionForm`/`generateConditionSuggestion` | 弹窗只有固定 `*.host` 的 HostWildcard（`ui/popup.js:328-347` `renderAutoSwitch` 把 `#condition-pattern` 写死 `'*.' + host`），无条件类型下拉、无子域层级切换、无条件帮助 | **部分** | 弹窗「加入自动切换」区加条件类型下拉（近似上游常用 4 类）、子域层级按钮（`*.a.b` ↔ `**.a.b` ↔ `a.b` 轮换）、帮助按钮（词条 `condition_help_*` 已在 `dist/_locales`） | jsdom：层级按钮轮换 pattern；类型下拉提交对应 `conditionType`；`addCondition` 收到预期对象 |
| 7.7 | 加载失败资源（requestInfo）：按域名多选 + 选定目标 profile 批量加条件 | `U/.../popup.jade:127-171`（复选 + `options_resultProfileForSelectedDomains`）；`popup.coffee` `addConditionForDomains` | `ui/popup.js:390-458` 有域名列表与计数，但每行只有「加入自动切换」按钮且目标固定为 `state.currentProfileName`（`:439-458`），无复选框、无目标选择 | **部分** | 每行加复选框 + 区块级目标下拉（`validResultProfiles`）→ 批量 `addCondition([conds], target)`（后端已支持数组，`options.coffee:2656-2666`） | jsdom：勾选 2 个域名 + 选目标 → 一次 `addCondition` 携带 2 条条件与所选目标 |
| 7.8 | 弹窗布局稳定性（规则多时滚动/页脚固定） | — | 已有 `tools/e2e/popup-scroll.js` 与相关修复 | **已有（Fork 增强）** | — | `npm run e2e:popup` |
| 7.9 | 扩展权限按需申请页（`grant_permissions`） | `U/.../popup/grant_permissions.html` + `js/grant_permissions.js` | 无独立页面；`browser.permissions.request` 仅在 `module/options.coffee:82-86` 图标点击时调用 | **部分 / 视需要** | MV3 下 `chrome.permissions.request` 必须在用户手势中调用；若沿用图标点击路径即可，无需单独页面 → 记**不适用**，但需在 README 说明 | 文档级 |

---

## 8. 检查与监控（Inspect / badge / 监控页）

| # | 项 | 上游依据 | HEAD 证据 | 判定 | 缺口与落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 8.1 | 检查结果（哪个 profile 命中、逐跳条件链、URL/框架/链接/元素） | `U/omega-target-chromium-extension/src/module/inspect.coffee` | 本地 `module/inspect.coffee`（含 `inspectPage` 创建代码、`zeroInspectMenuControl` 协作）；`ui/options.html:1508-1517`（`#about-outbound`）；测试 `test/action_indicator.cjs`（26K）覆盖指示器 | **已有** | 与 7.5 同一处：Chrome 上 `inspectPage` 菜单未创建 | 见 7.5 |
| 8.2 | 图标徽标：结果 profile 名/直连/系统/列表/临时 前缀 + 错误数 | `U/.../background.coffee:153-431`（`browserAction_*` 词条） | `src/omega-target-chromium-extension/src/module/action_indicator.coffee`（单一 `ActionIndicator`，Fork 新增）+ `tabs.coffee` 改造；`background.coffee:153-431` 保留；词条齐全（`dist/_locales`） | **已有** | — | `test/action_indicator.cjs` |
| 8.3 | 右键菜单标题 i18n | 词条 `contextMenu_*` | `background_preload.coffee:21-90` 用 `chrome.i18n.getMessage`；**但 `popup_Reload` 拼写与词条不符**（词条为 `popup_reload`）→ 该菜单标题为空串 | **部分（1 处缺陷）** | `background_preload.coffee:81` 改 `popup_reload` | 单测（词条一致性脚本）：代码里 `getMessage('...')` 的字面键必须存在于 `dist/_locales/en/messages.json` |
| 8.4 | 网络监控页：统计（总数/进行中/完成/失败）、错误面板、请求表 | `U/.../popup/network/js/index.js`（Tabulator：ID/时间/图标/域名→加规则/profile/URL 复制/远端 IP/状态码/类型/大小/缓存/方法/tab，列头过滤 + 排序）、`url.js`（URL 详情）、`tab.js`（tab 选择器） | `ui/network.html`（9.4K）+ `ui/network.js`：连接 `network-inspect` 端口、`#monitor-toggle`、统计 `<span>`、错误面板、表格列 `status/type/host/url/profile`（`ui/network.js:342-395`），降序排序，行数上限；无列过滤、无排序表头、无 URL 复制、无远端 IP/大小/缓存/方法、无 tab 选择器、无 URL 详情 | **部分（基础可用，列与交互缺失）** | 分两步：①低风险补列（`ip`/`contentLength`/`statusCode`/`contentType`/`fromCache`/`method` 数据已在 `info.requests` 与 `req` 中，见 `module/options.coffee:295-308` 投递结构）；②再引入表头过滤与 URL 复制/详情（可用原生实现，避免引入 Tabulator 依赖） | jsdom：给定 `tabInfo` 快照，断言新增列渲染值；复制按钮写入剪贴板；E2E：`tools/e2e/network-page.js` 打开真实监控页 |
| 8.5 | 监控开关（`-monitorWebRequests`）与失败数徽标 | `U/.../module/options.coffee:219-` | `ui/network.js:194-250`（读 `getAll` → `patch` 写 `-monitorWebRequests`）；后端 `module/options.coffee:273-335`（惰性创建 + 关闭销毁，Fork 修复）；测试 `test/pages_p1.cjs:138-260` | **已有** | — | 已覆盖 |
| 8.6 | 检查菜单可见性开关（`-showInspectMenu`） | `U/.../partials/general.jade`（`options_showInspectMenu`） | 后端 `options.coffee:995-1000`（默认 true 并回写）、`module/inspect.coffee:19-26/74-76`；**UI 无复选框** | **部分** | 通用设置区加复选框（词条已有） | jsdom：勾掉后菜单可见性切换 |

---

## 9. 网络监控页（细节对照）

| 列/交互 | 上游 | HEAD | 判定 |
| --- | --- | --- | --- |
| 序号 / 时间 | 有（`ID`/`🕛️`） | 无（按 `startedAt` 排序但不显示） | 部分 |
| 域名（含「加为规则」快捷） | 有（`index.js:207-212`） | 有 `host` 列，无加规则按钮 | 部分 |
| profile / URL | 有（含复制、详情） | 有 `profile`、`url` 文本；无复制/详情 | 部分 |
| 远端 IP / 状态码 / 类型 / 大小 / 缓存 / 方法 | 有 | 无（数据可得，见 8.4） | 缺失 |
| 列头过滤 / 排序 / tab 选择器 | 有（`headerFilter`、`tab.js`） | 无 | 缺失 |
| 统计与失败面板 | 有 | 有（`stat-total/ongoing/done/error`、`#error-panel`） | 已有 |
| 暂停/清空/行数上限 | 有 | 有开关 + 上限 | 已有 |

---

## 10. 临时规则

| # | 项 | 上游依据 | HEAD 证据 | 判定 | 缺口与落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 10.1 | 数据层（`addTempRule(domain, profile, toggle)`、按 profile 分组、session 持久化、临时规则优先于当前 profile） | `U/omega-target/src/options.coffee`（tempProfile）；`U/.../module/options.coffee` | 后端完整：`options.coffee:1140-1190`（`_tempProfile`/分组/清理）、`module/options.coffee:138-145`（写 `chrome.storage.session`）；测试 `test/p1_profiles_api.cjs`（1 处）+ `test/pages_p1.cjs:279-` | **已有** | — | 已覆盖 |
| 10.2 | 临时规则页面（列表：域名/匹配模式/profile；行删除；一键清空） | `U/.../popup/temp_rules/js/index.js:127-161`（Tabulator：`#`/Domain/Pattern/Profile + 删除全部） | `ui/temp_rules.html`（5K）+ `ui/temp_rules.js`：`getTempRules` 渲染「域名 + profile + 删除」；无 Pattern 列、无「清空全部」、无计数以外的排序/过滤 | **部分** | 补 Pattern 列（取 `rule.condition`/`pattern`）与「清空全部」按钮（后端可循环 `addTempRule(domain, name, -1)` 或新增 `clearTempRules`）；补 `data-i18n` | jsdom：两条规则渲染出 pattern；清空按钮后列表为空；单测：`clearTempRules` 只清临时规则不动 profile |
| 10.3 | 弹窗内临时规则（查看当前/选择目标/应用/清除） | `U/.../popup.jade`（`tempRuleMenu` 下拉 + `t` 快捷键） | `ui/popup.js:521-605`（`renderTempRule`/`applyTempRule`/`clearTempRule`） | **已有** | 缺快捷键 `t`（并入 7.2） | 见 7.2 |

---

## 11. 国际化（i18n）全量文案

| # | 项 | 上游依据 | HEAD 证据 | 判定 | 缺口与落点 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| 11.1 | i18n 框架（13 语言枚举、`uiLanguage` 归一、`data-i18n` 应用、占位符 `format`、键集合校验） | `U/omega-web`（`tr` 过滤器 + PO 词条）；Fork 计划 `docs/FEATURE_PLAN_FULL.md:389-393` | `ui/i18n.js:1-470`（`LOCALES` 13、`FALLBACKS`、`normalizeUILanguage`、`resolveLanguage`、`apply`、`format`、`keys`、`validate`）；`ui/options.js:78-86`（`applyUiLanguage`）；后端 `options.coffee:2200-2213`（`uiLanguage` 校验 + `INVALID_LANGUAGE`）；测试 `test/i18n.cjs`（49 处） | **已有** | — | `npm test`（`test/i18n.cjs`） |
| 11.2 | **13 语言全部落地** | 上游 PO 覆盖 27 目录；Fork 计划口径「13 语言 × 314 键」 | `ui/i18n.js` 仅 `zh_CN` 与 `en` 两套字典（各 163 键，`node` 校验：`zh_CN:163 en:163 de:0 ja:0 zh_TW:0 pt_BR:0`），其余 11 语言走 `FALLBACKS` 回退 | **部分（大幅未达）** | 两种可行口径：①**务实**：把 `LOCALES` 收敛为「已提供字典的 2 种 + 跟随浏览器」，下拉去掉未翻译项（避免「选了德语还是中文」的观感缺陷）；②**完整**：补齐 11 语言 × 163 键（可用上游 `dist/_locales/*/messages.json` 抽键映射）。建议先①，把②列为独立工作包 | 单测：`LOCALES` 中每个语言 `keys(l).length > 0`（②）或 `LOCALES` 与字典键集合严格相等（①） |
| 11.3 | 选项页静态文案抽离 | 上游全量 `tr` | `ui/options.html`：`data-i18n*` 属性 104 个，而中文字符 5,924 个 → 大部分区块标题/提示/按钮仍为硬编码（如 `#pane-servers`/`#pane-rules`/`#pane-switch` 的分区标题、`#geo-*` 全部文案） | **部分** | 逐区块抽离：为每个 `data-i18n` 缺失的可见文本补 `data-i18n="<pane>.<slot>"` 并在 `i18n.js` 增键（zh + en）；优先 `#pane-servers`/`#pane-switch`/`#pane-backup`（与本任务改动区重合） | `test/i18n.cjs` 增断言：`ui/options.html` 中 CJK 字符数 < 阈值（如 ≤ 400，仅剩示例占位）；jsdom：切 `en` 后关键区块标题变化 |
| 11.4 | 选项页动态文案抽离（`setStatus`/`showToast`/错误串） | 上游 `tr` 过滤器 | `ui/options.js` 中 `tr(` 调用 **2 处**，含 CJK 的代码行 **455 行**（错误串、状态串、确认框文案） | **部分** | 新增 `t()` 包装（已有 `tr`）→ 把 455 行逐条改为键；与 11.3 共用键空间（`errors.*`/`status.*`） | 单测：`ui/options.js` 无 CJK 字面量（`grep '[\u4e00-\u9fff]'` = 0，白名单注释除外） |
| 11.5 | 弹窗/监控页/临时规则页文案 | 上游同上 | `ui/popup.html` 25 个 `data-i18n` / 458 中文字符；`ui/popup.js` `t()` 23 次但仍有 92 行中文；`ui/network.html` 0 属性 / 175 中文字符；`ui/network.js` 33 行中文；`ui/temp_rules.*` 0 / 75 与 17 行 | **部分** | 需为 `ui/network.html`、`ui/temp_rules.html` 引入 `i18n.js`（现在只有 `popup` 与 `options` 引入：`ui/popup.html:455`、`ui/options.html:1591`），并补键 | jsdom：以 `en` 挂载 network/temp_rules，断言标题变化 |
| 11.6 | 扩展级词条（manifest / 右键菜单 / badge / `chrome.i18n`） | `U/omega-locales` PO | `src/omega-locales/<27 语言>/LC_MESSAGES/omega-web.po` → `build/locales.js` → `dist/_locales`（27 目录，`zh_CN/messages.json` 407 键，含 25 个 `popup_*`、238 个 `options_*`、`ruleList_error_*`、`contextMenu_*`、`browserAction_*`） | **已有** | 1 处键名拼写错误（见 8.3）；建议加「代码字面键 ⊆ 词条键」的守卫测试 | 新增 `test/locale_keys.cjs`：扫描 `src/**/*.coffee` 与 `ui/*.js` 的 `getMessage('x')`，断言键存在于 `dist/_locales/en/messages.json` |
| 11.7 | 主题（上游 base16 主题列表） | `U/.../master.coffee:329-340`（`themeItems` 来自 `themes/`） | `ui/options.html:739-747` 仅 system/light/dark；`ui/options.js:357-395` | **部分 / 建议不适用** | Chrome 选项页已不再使用上游 base16 样式（自建 CSS），迁移成本高、收益低 → 建议在文档中明确「主题仅系统/浅色/深色」为设计取舍，不列为本轮实现项 | 文档级 |

---

## 12. 选项键与设置项覆盖（逐键）

| 键 | 上游默认 | HEAD 读取点 | HEAD UI | 判定 |
| --- | --- | --- | --- | --- |
| `-startupProfileName` | `''` | `options.coffee:2143` | `#startup-profile` | 已有 |
| `-refreshOnProfileChange` | `true` | `:2144` | `#refresh-on-change` | 已有 |
| `-showResultProfileOnActionBadgeText` | `false` | `:2145` | `#badge-text` | 已有 |
| `-quickSwitchProfiles` | `[]` | `:2140-2160` | `#quick-switch-profiles` + 上/下移 | 已有 |
| `-revertProxyChanges` | `true` | `:2148` | `#revert-proxy-changes` | 已有 |
| `-confirmDeletion` | `true` | `:2149` | `#confirm-deletion` | 已有 |
| `-showExternalProfile` | `true` | `:2150` | `#show-external-profile` | 已有 |
| `-customCss` | `''` | `:2151` | `#custom-css` | 已有 |
| `-uiLanguage` | `''` | `:2200-2213` | `#ui-language`（13 项） | 部分（字典只 2 种，见 11.2） |
| `-downloadInterval` | `1440` | `:771`、`:993`（调度）；`:2438`（导入备份） | `#profile-download-interval` | **缺陷**（保存无效，见 2.5） |
| `-enableQuickSwitch` | `false` | `:90`、`:1033`；`module/options.coffee:70-79` | 无复选框 | 部分（见 7.4） |
| `-showInspectMenu` | `true` | `:995-1000` | 无复选框 | 部分（见 8.6） |
| `-addConditionsToBottom` | `false` | `:2678` | 无复选框 | 部分 |
| `-monitorWebRequests` | `false` | `module/options.coffee:273` | 网络页开关 | 已有 |
| `-builtinProfiles` | 无 | `:473`（`_setOptions`） | 无 UI（上游亦无） | 不适用 |
| `-exportLegacyRuleList` | 无 | 无 | 无 | **缺失**（并入 1.3） |

---

## 13. 现有测试与验收基线

| 领域 | 现有测试 | 覆盖判定 |
| --- | --- | --- |
| Profile / RuleList / Switch API | `test/p1_profiles_api.cjs`（37K：条件类型、switch CRUD、Fixed 协议与凭据、rename/replaceRef/color、Virtual、导出/导入、`exportRuleList` 的 `withResult`/`useExclusive`） | **已有**（缺「导入规则集」） |
| Switch 规则与设置 | `test/switch_profile.cjs`（6K）、`test/profile_manage.cjs`（8K） | 已有 |
| PAC / 订阅下载 | `test/p2_pac_api.cjs`、`test/p2_list_background.cjs`、`test/p2_sitegroups_background.cjs` | 已有 |
| UI（jsdom + 真实 Options 实例） | `test/ui_pages.coffee`（122K，含同步/规则/面板）、`test/pages_p1.cjs`（28K，网络页/临时规则页）、`test/popup_p1.cjs`（14K） | 已有（缺弹窗全局切换/快捷键） |
| i18n | `test/i18n.cjs`（6K，49 处：13 语言顺序、键一致、>100 键、归一化、`apply`） | 已有（缺「全量文案抽离」断言） |
| 扩展外壳 / 指示器 / 地理 / VPN | `test/p1_chrome_shell.cjs`、`test/action_indicator.cjs`、`test/geo_*.cjs`（20 个）、`test/vpn_sync.cjs` | 已有 |
| 规则集导入 | **无** | 缺口（见 1.4） |

可复现命令（本轮审计未执行写操作，仅静态读取）：

```powershell
# 上游快照
Invoke-WebRequest -Uri https://api.github.com/repos/zero-peak/ZeroOmega/zipball/master -OutFile $env:TEMP\zo-upstream\upstream.zip -Headers @{'User-Agent'='audit'}
Expand-Archive $env:TEMP\zo-upstream\upstream.zip $env:TEMP\zo-upstream -Force
# 关键判定复核
Select-String -Path src\omega-pac\src\rule_list.coffee -Pattern "AutoProxy|Switchy|compose|parseOmega"
Select-String -Path src\omega-pac\src\profiles.coffee -Pattern "ruleListFormats|Unsupported rule list format"
Select-String -Path src\omega-target\src\options.coffee -Pattern "getGeneralSettings|setGeneralSettings|exportRuleList|generateProfileTempPac"
Select-String -Path ui\options.js -Pattern "RULE_LIST_FORMATS|exportRuleListForSelected|downloadInterval"
node -e "const c={};require('vm').runInNewContext(require('fs').readFileSync('ui/i18n.js','utf8'),c);const r=c.ZeroOmegaI18n;for(const l of ['zh_CN','en','de','ja'])console.log(l,r.keys(l).length)"
```

---

## 14. 实施计划（工作包；前置依赖自上而下）

| 包 | 内容 | 主要落点 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| **W1（P0）** | 规则集导入 API + 严格校验 + 原子写入 | `src/omega-target/src/options.coffee`（新增 `importRuleList`/`moveSwitchRule`/`note` 支持） | — | `test/switch_profile_import.cjs` 全绿 |
| **W2（P0）** | 规则集导出升级（`.sorl` 下载、`withResult`、legacy `.ssrl`） | `src/omega-pac/src/rule_list.coffee`（legacy compose 纯函数）、`ui/options.js`、`ui/options.html` | W1（共用序列化） | 单测逐字符断言 + jsdom 下载 |
| **W3（P0）** | 修复 3 个实质缺陷：Omega 格式移除、`downloadInterval` 读写、`inspectPage` 菜单 | `ui/options.js:1550/1595`、`options.coffee:2131-2216`、`background_preload.coffee:10` | — | 新增守卫测试（格式集合一致、设置项往返、菜单 id 集合） |
| **W4（P1）** | 删除 profile 的引用保护与清理、`replaceRef` UI、保留名校验 | `options.coffee:3379-3395`、`ui/options.js:1875`、`ui/options.html`（servers/virtual 区） | — | 单测（引用拒绝/清理/`__` 拒绝）+ jsdom |
| **W5（P1）** | 弹窗补全局切换列表 + 快捷键 + 帮助层 + 快速切换复选框 | `ui/popup.html`、`ui/popup.js`、`ui/popup_keys.js`（新）、`ui/options.html` | — | jsdom + `tools/e2e/popup-profile-switch.js` |
| **W6（P1）** | 同步 builtin 分支修正 + 新建 Gist + 错误分类 | `ui/options.js:3901-4012`、`options.coffee:3471-3552`、`.../module/sync/sync_impl_gist.coffee` | — | 单测（stub fetch）+ jsdom |
| **W7（P1）** | 网络监控页补列/复制/详情、临时规则页补 Pattern + 清空 | `ui/network.html/js`、`ui/temp_rules.html/js` | — | jsdom + E2E |
| **W8（P2）** | i18n：共享 `t()`、`network/temp_rules` 引入 i18n、键覆盖 11.3-11.5；`LOCALES` 收敛或补齐 | `ui/i18n.js`、`ui/*.html`、`ui/*.js` | 与 W1/W5/W7 文案改动同步 | `test/i18n.cjs` 强化 + CJK 阈值断言 |
| **W9（P2）** | 单 profile 导出下载/覆盖导入选项、PAC 头与 `.pac` 下载、在线恢复 | `ui/options.js`、`ui/options.html`、`options.coffee:3143` | — | jsdom + 单测 |
| **W10（交付）** | `npm test` → `npm run build` → `npm run verify` → `npm run e2e:*` → `npm run package:chrome` | — | 全部 | 全绿 + 产物 `dist-chrome` 可加载 |

**里程碑**：M1 = W1+W2+W3（主目标达成：自动切换规则集导入/导出闭环 + 3 个缺陷修复）；M2 = W4+W5+W6；M3 = W7+W8+W9；M4 = W10 打包。

---

## 15. 与旧文档的关系（避免误引）

- `docs/audit/gap-matrix-zeroomega.md`（基线 `a7898ec`）：状态列已大面积过期（例如其 `6.1.x` 记「同步 API 已有 / UI 缺失」，HEAD 上同步 UI 已存在；其 `8.4` 记「UI 文案全部硬编码」，HEAD 上已有 163 键双语文案 + 104 处 `data-i18n`）。**只可用作清单**。
- `docs/FEATURE_PLAN_FULL.md` §5.3 的 P3-ZO-01/02、P3-X01 描述的是「计划」，不是「结果」：例如 P3-X01 的验收写「`test/i18n.cjs` 断言 zh_CN 与 en 键集合一致」（已达成），但同时期望的「13 语言」与「全量抽离」并未达成（见 §11）。
- `docs/FEATURE_MATRIX_AND_PLAN.md` 为更早的计划稿，同步/UI 状态与 HEAD 不符，勿引用。
