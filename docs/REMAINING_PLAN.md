# REMAINING_PLAN — ZeroOmega × GeoSpoof 剩余差距合并执行计划（基线 `17a5daf`）

> 本文件合并两份审计：`docs/audit/remaining-zeroomega.md`（下称 **ZO**，t1）与 `docs/audit/remaining-geospoof.md`（下称 **GEO**，t2）。
> 只做计划与归属契约，不改业务代码。行号证据以两份审计为准；本文件只给「包 → 功能行 → 文件 → 接口 → 验收 → 风险」。
> 所有判定以 HEAD `17a5daf` 为准，不引用旧矩阵状态。

## 0. 读法与硬约束

- **行号引用**：`ZO 1.4` = ZeroOmega 审计第 1 节第 4 行；`GEO F1` / `GEO 11.4` = GeoSpoof 审计发现编号 / 第 11.4 行；`ZO §K` 为整节。两份审计表的「判定」列只有四种：`已有`、`部分`、`缺失`、`不适用(平台/产品线)`。
- **归属原则**：每个 `缺失` 或 `部分` 行都**必须**有且只有一个「主要负责包」（本文件 §5 给出逐行归属索引，共 100 行：已有 50 行在索引中标 `已有`，非已有 50 行全部有包）。`不适用` 的行在 §4 列出理由，不进实现包。
- **写入范围（文件归属契约，硬规则）**：
  1. 实现者只改自己任务（t4–t11）在 §3「独占写入文件」列出的文件；共享文件只能通过「接口交办」列交给主责包改，或与对方约定后由主责包合并，**不得两人同时改同一文件**。
  2. `docs/REMAINING_PLAN.md`、`docs/audit/*` 只读；最终更新由 auditor（t3 申请人）完成，实现者不改。
  3. `test/*`、`tools/e2e/*` 新文件按命名前缀归属：`test/zo_*.cjs`→zo-api，`test/zo_ui_*.cjs`→zo-ui，`test/zo_popup_*.cjs`/`test/i18n*.cjs`→zo-popup，`test/geo_inject_*.cjs`→geo-inject，`test/geo_scope_*.cjs`→geo-scope，`test/chrome_*.cjs`→chrome-core；既有测试文件由该测试所测模块的主责包追加用例。
  4. `ui/options.html`、`ui/options.js`、`ui/i18n.js`、`ui/popup.*`、`ui/options.css`(若有) 是**冲突高发文件**：同一波内只允许一个包写 `ui/options.*`。本计划的拆分：**W1/W2/W3 的 UI 部分全归 zo-ui（t5）**；zo-api（t4）不改 `ui/*`。G 波的 `ui/options.*` 改动（G2 精度卡、G4 告警、G6/G7 文案）只在 zo-ui 完成 t5 之后按「追加区块」方式做（§2 波次有锁）。
  5. `src/omega-target/src/options.coffee` 是 ZO 包主战场，**只由 zo-api 写**；其他包需要新方法/新键时在任务说明里列「需 zo-api 提供的接口」（§1.1）。
- **质量门**：每个实现任务完成时必须给出 `commandsRun`（至少本次新增/改动测试 `npx mocha --require coffee-script/register --require test/_setup.cjs <files>` 全绿，以及 `node build/build.js chrome` 能过）；不得删除既有断言（允许改定位方式，不允许改语义）；新测试文件一律 `require('./_setup.cjs')` 风格与现有 `test/*.cjs` 一致。

## 1. 团队与任务映射

| 成员（owner） | 任务 | 独占写入文件（主） | 交付物 |
|---|---|---|---|
| **zo-api** | t4 `sw-api` → **A0**；t6 `zo-core-gaps` → **A1** | `src/omega-pac/src/rule_list.coffee`、`src/omega-target/src/options.coffee`、`src/omega-pac/src/profiles.coffee`、`test/switch_profile_import.cjs`（新）、`test/p1_profiles_api.cjs`、`test/zo_api_gaps.cjs`（新） | 规则集导入/导出 API、数据层缺口修复 |
| **zo-ui** | t5 `sw-ui` → **B0**；t7 `zo-ui-gaps` → **B1–B3** | `ui/options.html`、`ui/options.js`、`ui/options.css`(新)、`test/zo_ui_*.cjs`、`tools/e2e/rulelist-flow.js`（新）；`test/ui_pages.coffee` 只写 UI 段（后端断言由 zo-api 维护） | 选项页：自动切换导入/导出 UI、profile 契约、同步/系统设置、定位/信号面板（含 GEO 项） |
| **zo-popup** | t8 `zo-popup-gaps` → **C1–C4** | `ui/popup.html`、`ui/popup.js`、`ui/popup_keys.js`(新)、`ui/network.html`、`ui/network.js`、`ui/temp_rules.html`、`ui/temp_rules.js`、`ui/i18n.js`、`ui/popup.css`(新)、`test/popup_p1.cjs`、`test/pages_p1.cjs`、`test/zo_popup_*.cjs`、`test/i18n.cjs` | 弹窗全局切换/快捷键/帮助/请求错误、监控页与临时规则页升级、i18n 全量 |
| **geo-inject** | t9 `geo-inject-gaps` → **D1–D3** + 5.3 的 locale-map 细化 | `ui/geospoof-page.js`、`ui/geospoof-precision.js`、`ui/geospoof-worker-relay.js`、`ui/geospoof-locale-map.js`、`ui/geospoof-search.js`(仅候选函数)；新 `ui/geospoof-tz.js`；`test/geospoof_page_hot.cjs`（新）、`test/geospoof_tz.cjs`（新）、`test/geospoof_precision.cjs`、`test/geospoof_webrtc.cjs`、`test/geospoof_date.cjs`、`test/geospoof_intl.cjs`、`test/geospoof_dominsert.cjs`、`test/geospoof_worker.cjs` | 页面热更新/页内节拍、IANA 时区、WebRTC/DOM/Worker 注入层修正 |
| **geo-scope** | t10 `geo-scope-gaps` → **E** | `ui/geospoof-content.js`、`ui/geospoof-sitegroups.js`、`ui/geospoof-listformats.js`、新 `ui/geospoof-tokens.js`；`src/omega-target-chromium-extension/src/module/site_groups.js`、`list_links.js`；`test/geospoof_content.cjs`、`test/geospoof_scope.cjs`、`test/geospoof_sitegroups.cjs`、`test/geospoof_listformats.cjs`、`test/p2_sitegroups_background.cjs`、`test/zo_scope_integration.cjs`（新） | 令牌解析与内容脚本匹配、站点组/外链接线、语言与请求头决策（规则生成后端由 F1 落）、注入配置接收、`isActive` 含 webrtcEnabled |
| **chrome-core** | t11 `chrome-core-gaps` → **F1** | `src/omega-target-chromium-extension/src/coffee/background.coffee`、`background_preload.coffee`、`module/options.coffee`、`module/inspect.coffee`、`module/web_request_monitor.coffee`、`module/sync/sync_impl_gist.coffee`、`module/sync/sync_impl.coffee`、`module/sync_storage.coffee`、`overlay/manifest-chrome.json`、`build/build.js`、`tools/e2e/run.js`、`test/p1_chrome_shell.cjs`、`test/chrome_*.cjs`、`test/pages_p1.cjs`(仅后端段) | 后台 tabs 广播、alarm/调度、`chrome.privacy` WebRTC 策略、菜单 inspectPage+popup_reload 修复、后台转发站点组消息、构建管线拷贝/打包、Gist 后端（新建/同步状态字段，见 F1） |
| **verifier** | t12 `integrate`、t13 `final-gate`、t14 `release` | 回归修复（按 §2 冲突规则）；README、zip、commit/push | 全量回归、门禁、打包、推送 |
| **auditor** | t3（本文件） | `docs/REMAINING_PLAN.md` 只读维护 | — |

> 冲突高发文件二次明确：`background.coffee`（chrome-core 独占）、`ui/geospoof-content.js`（geo-scope 独占）、`ui/geospoof-page.js`（geo-inject 独占）、`ui/options.*`（zo-ui 独占，GeoSpoof 面板亦由 zo-ui 写，geo-scope/geo-inject 只提供纯函数接口不改 options）、`ui/i18n.js`（zo-popup 独占，其余包把词条键名写入自己的任务输出，由 zo-popup 合入）。

## 2. 波次与依赖 DAG

```
W0 既有内核（只读，不重写）：ZO 已有 41 行、GEO 已有约 40 行（见审计）
        │
W1 主目标（M1，最先交付；t4 先落盘，t5 依赖 t4）
  t4 zo-api → A0：规则集导入/导出纯函数 + API（importRuleList/exportRuleList 扩展/composeLegacy/moveSwitchRule/note）
  t5 zo-ui  → B0：← 依赖 A0；自动切换页导入/导出/源码视图 + Omega 选项移除 → M1 达成
W2（t6–t11 由调度器按依赖解锁；文件互斥见 §1）
  t6 zo-api → A1：options.coffee 数据层（deleteProfile 引用保护/清理、replaceRef 后端确认、__ 保留名、proxyDNS、downloadInterval/getGeneralSettings 补键、clearTempRules、timezone 字段校验）；与 A0 同文件，同人顺序完成
  t7 zo-ui → B1（删除/替换/命名 UI、按协议凭据、继承色）、B2（sync builtin/错误分类/系统设置复选框/.pac 下载/在线恢复/proxyDNS 框）、B3（GeoSpoof 面板：精度卡/准确度三态/令牌告警/语言候选/隐私清单文案）
  t8 zo-popup → C1（全局切换列表、快捷键+帮助、1-9、条件类型/子域层级、请求错误多选、外部 profile 命名）、C2（网络监控页列/排序/过滤/复制/详情/tab 选择器）、C3（临时规则 Pattern+清空）、C4（i18n 收口：口径①至少、network/temp_rules 引入 i18n、消费各包键表）
  t9 geo-inject → D1（页面 applyConfig + 页内节拍 + 消息事件协议）、D2（IANA 时区纯函数+页面改造+locale-map 细化）、D3（WebRTC-only 激活、getStats 全类脱敏、scan iframe、Worker 测试确认）
  t10 geo-scope → E（令牌解析、内容脚本 inScope/pickSiteLocation 识别 geosite:/list:、后台 resolve 查询、Accept-Language match 决策、runtime.onMessage 接 geoSpoofUpdate、isActive 含 webrtcEnabled）
  t11 chrome-core → F1（后台 tabs 广播、alarm 后广播、chrome.privacy WebRTC 策略、inspectPage 菜单 + popup_reload 键、站点组消息转发、build 拷贝新 JS、Gist 新建/同步字段后端、tools/e2e/run.js 白名单）
W3 集成与交付
  t12 verifier 集成回归 → t13 终验门禁（npm test / build:chrome / verify:chrome / e2e:* / package:chrome / zip / README）→ t14 提交推送报告
```

**关键依赖（必须遵守）**：

| 依赖 | 原因 |
|---|---|
| t5(B0) ← t4(A0) | UI 需要 `importRuleList` 接口与错误码，A0 契约见 §3.A0 |
| t6(A1) / t7(B1–B3) ← t4(A0) 落盘 | 同一文件 `options.coffee`、`ui/options.*` 连续写，避免冲突；A1 与 A0 由同一人 zo-api 顺序完成即可 |
| t7(B3 GEO 面板) ← t9(D) / t10(E) 的接口 | 精度卡字段 `locationPrecision/precisionCadence/accuracySetting/precisionSeed` 的后端已在 `options.coffee:1623-1714`；UI 只读写这些键，不依赖 D/E 完成即可先做；但 **`ui/options.*` 同文件由 zo-ui 单人写，无并发风险；真实生效的验收需 D/E 到位** |
| t8(C4 i18n) ← t7(B0/B3)、t9、t10 文案键定稿 | zo-popup 是 `ui/i18n.js` 唯一写者；其余包在完成说明中交「新增键名+zh+en」清单，由 zo-popup 统一入字典 |
| t11(F 广播) ← 无（chrome-core 可先做后台部分并 stub 测试） | 真实热更新需 t10 内容脚本 onMessage；t11 与 t10 接口见 §3.F1 |
| t12 ← t4..t11 | 集成修复者不得顺手加功能，只修回归 |

**并行安全**：t4/t5（A0/B0 主目标）与 t6/t7/t8/t9/t10/t11 中除「同文件」外都可在同波并行；下列为**禁止并发写同一文件**的组：
- `src/omega-target/src/options.coffee`：仅 zo-api。
- `ui/options.html`、`ui/options.js`：仅 zo-ui。
- `ui/popup.*`、`ui/network.*`、`ui/temp_rules.*`、`ui/i18n.js`：仅 zo-popup。
- `ui/geospoof-page.js`、`geospoof-precision.js`、`geospoof-worker-relay.js`、`geospoof-locale-map.js`：仅 geo-inject。
- `ui/geospoof-content.js`、`geospoof-sitegroups.js`、`geospoof-listformats.js`：仅 geo-scope。
- `background*.coffee`、`build/build.js`、manifest、`module/options.coffee`、`module/inspect.coffee`、`module/web_request_monitor.coffee`：仅 chrome-core。

## 3. 工作包详述

每个包：**功能行（审计 ID）→ 文件 → 接口契约 → 测试/E2E → 风险**。行内容细节见对应审计文档；带 ★ 的是 M1 主目标必须完成的包。

### 3.A0 ★ zo-api —「自动切换规则集」导入/导出 API 与纯函数（t4）

**覆盖行**：ZO 1.4（缺失·核心导入）、ZO 1.5（缺失·源码视图的 API 侧）、ZO 1.7（部分→打开）、ZO 1.2（导出 opts 后端已有，补校验/约束）、ZO 2.3（Omega 格式选项的后端对策：`ruleListFormats` 不增；若 zo-api 不拥有 `ui/options.js`，见接口 §3.A0.5 交 zo-ui/B0）、ZO 1.8 后端（`note` 字段 + `moveSwitchRule` 后端）。
**独占写入**：`src/omega-target/src/options.coffee`（新增方法块，放在 `exportRuleList` 旁）、`src/omega-pac/src/rule_list.coffee`（仅新增 `composeLegacy`/SwitchScript 解析用函数，不改 Switchy/AutoProxy 既有解析）、`test/switch_profile_import.cjs`（新）、`test/p1_profiles_api.cjs`、（`omega-pac/src/profiles.coffee` 仅当需要导出辅助时由 zo-api 写）。

**接口契约（消息名即 `options.coffee` 方法名，UI `send(name, ...args)`）**：

| 接口 | 签名 | 语义 |
|---|---|---|
| `importRuleList` | `(profileName, text, opts = {}) -> Promise<{profileName, ruleCount, defaultProfileName, rules}>` | `text` 为 Switchy/Omega 文本（`[SwitchyOmega Conditions]` 开头，或 `@with result` 修饰）。步骤：`detect(text)`→必须为 `'Switchy'`（`AutoProxy` 默认无伪 profile 语义，不在此接口范围）→`RuleList.Switchy.parseOmega(text, null, defaultProfileName, {strict: true})`（默认取当前 `profile.defaultProfileName` 或 opts.defaultProfileName）→校验收到的 `@with result` 引用集合中每个名字：内置 `+direct|+system` 或 `_options` 中存在的 profile 名 → 否则 reject `code:'UNKNOWN_PROFILE'`, `args:[name]`；解析异常映射：`missingResultProfile`→`RULE_MISSING_RESULT`、`invalidRule`→`RULE_INVALID_LINE`（带 `args:[lineNo, source]`）、`noDefaultRule`→`RULE_NO_DEFAULT`。成功后 `updateProfile` 写 `{revision?, rules: parsedRules, defaultProfileName}`，规则数组**整体替换**，失败不改任何状态（原子）。只允许 `SwitchProfile`（`VirtualProfile` 按自身无 rules 拒绝 `NOT_SWITCH_PROFILE`；`RuleListProfile` 走其专属 `updateProfileRuleList`）。返回 `ruleCount` 与规范化后的 `rules`（只读副本）。 |
| `moveSwitchRule` | `(profileName, fromIndex, toIndex) -> Promise<{rules}>` | 将 `rules[fromIndex]` 移到 `toIndex`（`toIndex` 越界钳制，`from===to` 为无操作），写 profile 并返回新数组。 |
| `addSwitchRule` / `updateSwitchRule` 扩展 | 现有签名追加可选尾参 `note`（string，可空）或 `fields.note` | 写入 `rule.note`；`updateSwitchRule(profileName, index, fields)` 对象形态支持 `{conditionType, pattern, note}` 更新；旧调用保持兼容。 |
| `exportRuleList(profileName, opts)`（已有，语义补充） | `opts = {withResult?: boolean, useExclusive?: boolean, legacy?: boolean}` | `legacy:true` 时返回旧 Proxy Switchy! 文本（下）。返回 `{text, format, filename}` 对象？**兼容取舍**：现有调用/测试断言返回 **字符串**（`test/p1_profiles_api.cjs:655-675`）；保持返回字符串，文件名由 UI 推导：`OmegaRules_<safeName>.sorl`（`Omega` 形态）或 `SwitchyRules_<safeName>.ssrl`（`legacy`）。`opts.withResult:true` 时在头部加 `; Require: ZeroOmega >= 3.5.3`、`; Date: <ISO>`、`; Usage:` 注释行（**测试对 `@with result` 与 `+profile` 断言，不逐字符对日期**——日期注入仅 UI 层或 opts 内可关 `date:false` 以便纯函数测试稳定）。 |
| `clearTempRules` | `() -> Promise<{removed: [domain]}>` | 删除全部临时规则（`_tempProfiles` + 状态标志），不改任何 profile；供临时规则页「清空全部」用（C4）。 |

**legacy `.ssrl` 生成（upstream 形态，见 ZO 1.3 / `U/omega-web/src/omega/controllers/switch_profile.coffee:25-55`）**：纯函数 `OmegaPac.RuleList.Switchy.composeLegacy({rules, defaultProfileName})`（返回 `[wildcard]` + 规则行，`[regexp]` 段落用于 `UrlRegexCondition`；目标为默认 profile 的规则前缀 `!`；支持的条件类型子集：`HostWildcard/UrlWildcard/HostRegex/UrlRegex/Keyword/True/False`；其余类型（IP/HostLevels/Weekday/Time/Bypass）**跳过并在返回值第二项 `skipped` 计数**或抛 `UNSUPPORTED_LEGACY_CONDITION`（推荐返回 `{text, skipped}`，UI 明确提示「N 条高级条件无法用旧格式表达，已跳过」）。`legacy` 导出不用于 Switch→Omega 回读（不含 `@with result`）。若迁移路径要读取旧格式：`RuleList.Switchy.parseLegacy`（已有，`:140-175`）可选实现 `importLegacyRuleList`，但**验收只要求导出**。

**A0 验收**（`test/switch_profile_import.cjs` 新文件 + 扩展 `p1_profiles_api.cjs`）：
1. 用 `exportRuleList(name,{withResult:true})` 的文本 → `importRuleList` 回读到另一 Switch profile：规则数、顺序、类型、目标、`defaultProfileName` 一致（round-trip 含 `@note`、exclusive `!` 默认目标规则、`+mine`/`+direct`/`+system` 引用、`True`/`False`、Keyword、Regex、IP/CIDR、HostLevels、Weekday、Time）。
2. 错误分支：无结果段（`RULE_MISSING_RESULT`）、非法行（`RULE_INVALID_LINE` 带行号）、缺默认规则（`RULE_NO_DEFAULT`）、未知引用（`UNKNOWN_PROFILE` 带名字）、非 Switch profile（`NOT_SWITCH_PROFILE`）——**reject 后 `getAll()` 与调用前逐字节相等**（原子）。
3. `moveSwitchRule` 顺序往返；`note` 往返后 `exportRuleList({withResult:true})` 含 `@note`。
4. `composeLegacy` 文本 `[wildcard]`/`[regexp]`、`!` 前缀、跳过计数；`withResult` 头部含 `; Require:` 与 `@with result`。
5. 既有 `p1_profiles_api.cjs:542-699` 断言全部保持绿色（不得改语义）。
**E2E**：不直接（UI 侧由 B0 的 E2E 覆盖）。
**风险**：`@with result` 行只在 withResult 模式出现——`importRuleList` 必须同时接受「无结果行」的普通 Switchy 文本（引用集合视为无额外引用）；`RuleList.Switchy.parseOmega` 的 `parseLegacy` 是另一格式，不要混用；对 `RuleListProfile` 的 `Omega` 格式选项见 B0/B0.5。

**接口交办给 B0（zo-ui）**：`importRuleList` 错误 `code` 五枚 + `args`（映射到 `ui/i18n.js` 键 `ruleList_error_*` 的 5 个，ZO 1.6）；`exportRuleList` 第三参数 `legacy` 与 `withResult` 用法；`moveSwitchRule`/`note` 参数形态。

### 3.B0 ★ zo-ui — 自动切换页导入/导出 UI 与真实交互（t5）

**覆盖行**：ZO 1.1（部分→已有下载）、ZO 1.2 UI、ZO 1.6（部分→接线）、ZO 1.5 UI、ZO 1.8 UI、ZO 2.3 UI（格式下拉去掉 `Omega`）、W3 中 `ui/options.js` 侧（`RULE_LIST_FORMATS` 与校验文案、`downloadInterval` 保存改用修正后的返回值，见 A1）、以及 ZO 7.5/8.3 无关（chrome-core）。
**独占写入**：`ui/options.html`（`#pane-switch`、`#pane-backup` 的规则集区）、`ui/options.js`、`ui/options.css`(新，若无需样式可省)、`test/zo_ui_rulelist.cjs`（新）、`test/ui_pages.coffee`（UI 段追加）、`tools/e2e/rulelist-flow.js`（新 E2E 流，须可被 `npm run e2e:chrome` 发现——若 `tools/e2e/run.js` 是白名单需 chrome-core 加一行，写入接口交办）。

**界面契约（`#pane-switch`，插在规则表下方「规则集导入 / 导出」卡片 `#switch-ruleset-card`）**：
- 导出：`#switch-ruleset-export`（导出 `.sorl`）、`#switch-ruleset-with-result`（checkbox，默认勾选，带说明「包含结果 @with result / 含当前目标引用，可导入其它 ZeroOmega」）、`#switch-ruleset-legacy`（checkbox「导出旧版 Proxy Switchy! 格式 (.ssrl)，高级条件将跳过」）、`#switch-ruleset-msg`。下载走 `Blob` + `<a download>`，文件名 `OmegaRules_<name>.sorl` / `SwitchyRules_<name>.ssrl`（名字做文件安全化：`[^\w\u4e00-\u9fff.-]`→`_`）；导出文本写入 `#backup`？**不**——`#pane-switch` 自身有消息区，不再污染备份文本域。`#backup` 的 `#export-rulelist` 按钮（旧入口）保留兼容：改为调用同一导出函数并默认下载 `.sorl`（不再只填充文本域），验收断言两者一致。
- 导入：`#switch-ruleset-text`（textarea）、`#switch-ruleset-file`（`<input type=file accept=".sorl,.txt">`，读取为文本放到 textarea）、`#switch-ruleset-import`（按钮）、`#switch-ruleset-import-mode`（radio：`replace` 默认「整体替换当前规则」/ `append` 可选——若 A0 未提供 append 则只做 replace 并在任务说明标注）、`#switch-ruleset-msg`（成功：`已导入 N 条规则，默认目标：M`；失败按 `code` 显示含行号/名字的中文或英文消息）。导入成功刷新 `renderSwitchRules`/`renderSwitchProfiles` 并保留当前选中 profile。
- 源码视图：对选中 Switch profile 的规则列表点「源码」按钮 `#switch-ruleset-source-toggle` → 显示只读/可编辑 textarea（初值为 `exportRuleList(name,{withResult:true})` 的内容），「应用」等同导入按钮，「取消」收起。与导入区共用同一 textarea 可减少复杂度（推荐一个「编辑文本」区域：导出填充 / 导入消费）。
- 空状态、非法 profile（`+direct`/`+system` 不可导出规则集，选 direct/system 时按钮禁用并提示）。
- `#pane-rules`/其它 pane 不动；`#profile-format` 下拉删 `Omega`，选项文案 `Switchy（含 @with result）`/`AutoProxy`；`RULE_LIST_FORMATS = ['Switchy','AutoProxy']`；`validateRuleListForm` 报错文案更新（`规则列表格式仅支持 Switchy / AutoProxy`）；加守卫单测：`RULE_LIST_FORMATS` 与 `OmegaPac.Profiles.ruleListFormats` 集合相等（B0 在自己测试里做静态读取 `src/omega-pac/src/profiles.coffee` 或 require 后导出）。

**测试**：`test/zo_ui_rulelist.cjs`——用 jsdom（检查 `test/pages_p1.cjs` 的搭法复用）或纯 vm 沙箱：
1. 渲染 Switch profile 选中态→点击 `#switch-ruleset-export`：stub `URL.createObjectURL` 捕获 Blob 文本，断言 `[SwitchyOmega Conditions]` 开头、含 `; Require:`、`@with result`；文件名 `OmegaRules_<name>.sorl`；勾选 legacy 后为 `SwitchyRules_<name>.ssrl` 且含 `[wildcard]`。
2. 在 `#switch-ruleset-text` 粘贴 A0 测试用文本 → 点导入 → 断言调用 `send('importRuleList', name, text, {})`（stub `send` 记录）与成功后 `#switch-ruleset-msg` 文本；stub reject `{code:'UNKNOWN_PROFILE', args:['+missing']}` → 消息含 `+missing`；`RULE_INVALID_LINE` → 含行号。
3. 源码视图初值等于 export withResult 文本。
4. 格式下拉无 `Omega`；选 `Omega` 的旧状态不再可能（若后端收到 `Omega` 已由 zo-api 拒绝）。
5. 现有 `test/ui_pages.coffee` 的 switch 段（`#switch-type` 等）保持通过。
**E2E** `tools/e2e/rulelist-flow.js`（Puppeteer/CDP，按 `tools/e2e/popup-scroll.js` 模式）：打开扩展 `chrome-extension://<id>/options.html#!/switch` → 选一个带规则 profile → 点导出下载（或读 textarea）→ 新建目标 profile → 粘贴导入 → 断言 `#switch-rows` 行数与文本；纯 UI 交互可接受在 jsdom 之外由真 Chrome 触发点击。
**风险**：`ui/options.js` 是大文件、现有事件绑定集中 `init()`/`bind*`；新按钮 id 不要与 `#export-rulelist` 语义冲突（旧按钮保留行为变更必须在 E2E 或 jsdom 断言）；`downloadInterval` 保存成功后 UI 用后端返回值刷新（A1 契约：`setGeneralSettings` 返回的 GS 含 `downloadInterval` 或 UI 重新 `getAll()`）。

### 3.A1 zo-api — ZeroOmega 数据层内核缺口与 GeoSpoof 配置字段（t6）

**覆盖行**：ZO 5.4（缺失·高风险：`deleteProfile` 无引用保护）、ZO 5.5 后端已有（只补必要一致性）、ZO 5.6 后端（`__` 保留名）、ZO 3.5 后端（`updateProfileProxy` 写 `proxyDNS`）、ZO 2.5/12 `downloadInterval`（`getGeneralSettings`/`setGeneralSettings` 补键）、ZO 2.3 后端（`ruleListFormats` 守卫，如 B0 未覆盖）、ZO 4.3 后端 `compress` 选项已存在（`pacForProfile(profile,true)` 无需改，UI 用）、ZO 10.2 `clearTempRules`、GEO 中不涉及；另含 ZO 6.6 的「后端」部分（按协议凭据写入 `updateProfileProxy` 已支持，测试已有 `p1_profiles_api.cjs:285-347`，无需新增）。
**独占写入**：`src/omega-target/src/options.coffee`、`src/omega-target/src/profiles*.coffee`（如需 `referencedBySet` 辅助导出）、`test/p1_profiles_api.cjs`、`test/zo_api_gaps.cjs`（新）。**不得改** `ui/*`、`background*`。

**接口契约**：
1. `deleteProfile(name)`：内置拒绝（已有）；当前使用中拒绝？**上游语义**：`referencedBySet(name, _options)`（排除自身，检查 Switch 规则 target、Virtual target、RuleList matchProfileName/defaultProfileName、startupProfileName、quickSwitchProfiles、temp profile 映射）非空 → `reject makeCodedError('PROFILE_REFERENCED', names.join(', '))`，错误对象带 `args:[name, names]`；不被引用 → 删除并把 `-startupProfileName` 置 `''`（若指向此名）、从 `-quickSwitchProfiles` 过滤、清临时规则映射、清引用此 profile 的站点规则（已有）；返回 `{removed:name, clearedStartup:boolean, clearedQuickSwitch:boolean, removedSiteRules:n}`。**兼容**：现有测试 `p1_profiles_api.cjs` 中若有「删被引用的 profile 成功」的断言，需与上游语义核对——若既有断言与新行为冲突，保持上游正确行为并**在测试中改成断言该断言为新错误码**，说明原因（这属于语义修正，不是删除断言）。
2. `renameProfile/addProfile`：名字 `^__` 保留（`reject makeCodedError('PROFILE_NAME_RESERVED')`），`_` 单下划线允许但 `getAll()`/`builtinProfiles` 标记 `hidden:true`（如已存在则用既有字段）；重名保持。
3. `updateProfileProxy(name, proxy, bypass, extra)`：`extra.proxyDNS`（boolean）写入 profile（不在 `proxyDNS===undefined` 时清掉现有值）；`extra.auth` 按协议分支写入已有能力（不改）。
4. `getGeneralSettings()` 返回增加 `downloadInterval: @_options['-downloadInterval']`、`enableQuickSwitch: @_options['-enableQuickSwitch']`、`showInspectMenu: @_options['-showInspectMenu']`、`addConditionsToBottom: @_options['-addConditionsToBottom']`；`setGeneralSettings(cfg)` 对应分支写入（`downloadInterval` 0–10080 整数，非法 `reject makeCodedError('INVALID_DOWNLOAD_INTERVAL')`；布尔项强转）。**需核对既有键**：`enableQuickSwitch`/`showInspectMenu`/`addConditionsToBottom` 是否已出现在 get/set 中（审计说没有；若 zo-api 发现已有，遵循已有名字）。
5. `clearTempRules()`。
6. `importRuleList/moveSwitchRule/note` 已由 A0 交付；A1 不重复。
7. **GEO 配置字段**（供 D2/B3/E 的「IANA 时区」「accuracySetting」「locationPrecision」）：在 `getGeoSpoofConfig/setGeoSpoofConfig`（`options.coffee:1623-1714`）确认并补齐可选字段 `timezone`（IANA id，保存前用 `try { new Intl.DateTimeFormat('en-US',{timeZone:timezone}) } catch { reject makeCodedError('INVALID_TIMEZONE') }` 校验）、`locationPrecision`、`precisionCadence`、`accuracySetting`、`precisionSeed` 的读写与回读（审计 GEO F2 显示后四键仅在 `geospoof-*.js` 出现；若 `options.coffee` 已有其校验但 `getGeoSpoofConfig` 未输出，则补输出）。字段值格式必须与 `ui/geospoof-precision.js` 的 `normalizeLocationPrecision/normalizeCadence/normalizeAccuracySetting` 的接受格式一致（先读该文件，B3 也按此写 UI）。`getGeoSpoofConfig` 输出里 `siteLocations[i]` 的 `location.timezone` 与顶层 `timezone` 结构保持一致。
**测试** 补充：`timezone:'Asia/Tokyo'` 往返、非法 `INVALID_TIMEZONE`；`locationPrecision:'2km'`、`precisionCadence:'hourly'` 往返；`getGeoSpoofConfig()` 输出含这些键。
**测试** `test/zo_api_gaps.cjs`：(a) 被 Switch/Virtual/RuleList/startup/quickSwitch 引用时删除 reject 且 `args` 名单正确；(b) 不被引用删除后 start/quick/temp/site 规则清理；(c) `__x` 拒绝、`_x` 允许且隐藏标记；(d) `proxyDNS` 往返 + 被 `fixed_profile` 编译使用（PAC 文本 SOCKS 分支断言见 ZO 3.5）；(e) `setGeneralSettings({downloadInterval:60})`→`getAll()['-downloadInterval']===60`、`getGeneralSettings().downloadInterval===60`；非法值拒绝；(f) `clearTempRules` 只清临时。
**风险**：`referencedBySet` 递归在 `omega-pac/profiles.coffee:206-218` 已有，需传 `_options` 结构而非 profile 实例；改 `deleteProfile` 可能打破现有 `ui_pages.coffee`/`profile_manage.cjs` 假设——由 zo-api 同步跑既有用例并记录。

### 3.B1 zo-ui — 选项页「删除/替换/命名」与 profile 细节（t7 部分）

**覆盖行**：ZO 5.5 UI（「以本代理取代…」按钮→`replaceRef`）、ZO 5.4 UI（`PROFILE_REFERENCED` 错误渲染引用者名单 + 提示先改引用）、ZO 5.6 UI（`_` 隐藏标注/`__` 错误文案）、ZO 3.4（按协议凭据编辑 + 警告文案）、ZO 3.9（Virtual 继承目标色/自定义 hex）、ZO 3.12（内置 profile 显示名走词条）。
**独占写入**：`ui/options.html`、`ui/options.js`、`test/zo_ui_profiles.cjs`（新）。
**接口**：读 A1 的错误码 `PROFILE_REFERENCED`/`PROFILE_NAME_RESERVED`；`VirtualProfile` 编辑区加 `#profile-replace-btn` → 弹出 `#replace-ref-from` 选择源 profile + 确认 → `send('replaceRef', from, virtualName)`；Fixed 按协议凭据：在 `#profile-http/https/ftp` 行加「凭据」按钮 → 模态 `#auth-dialog`（user/pass，写 `extra.auth[proxyForHttp|Https|Ftp]`，保存时与 `fallbackProxy` 凭据合并进 `extra.auth`——**与现状冲突**：`saveProfile` 现在只写 `fallbackProxy`，需改为收集三个分支；`updateProfileProxy` 签名 `extra.auth` 映射契约由 zo-api 提供并确认键名 `proxyForHttp/proxyForHttps/proxyForFtp` 已在 `p1_profiles_api.cjs:285-347`），密码框加显示/隐藏切换；提示「SOCKS5 凭据需浏览器支持」「PAC 模式下认证对所有站点生效」等静态文案。颜色：Virtual 无 `color` 时显示「继承目标色」并调用后端 `getProfileColor`（若不存在，zo-api 提供 `getProfileColor(name)`；否则 UI 读目标 profile 的 color）。
**验收**：jsdom 点击删除被引用 profile → 后端 reject → `#profile-msg` 含引用者名字；`replaceRef` 被调用参数正确；按协议凭据保存后 `updateProfileProxy` 的 `extra.auth` 含三分支且互不覆盖；Virtual 颜色继承回读。测试 `test/zo_ui_profiles.cjs`。
**风险**：`saveProfile` 重构凭据收集时勿破坏现有 `p1_profiles_api.cjs` 与 `ui_pages.coffee` 的 Fixed 保存断言；模态保持纯 DOM 实现（不引入新依赖）。

### 3.B2 zo-ui — 选项页同步/系统设置/备份高级项（t7 部分）

**覆盖行**：ZO 6.3（部分·builtin 分支 UI 语义错 + 回读丢失）、ZO 6.7（错误分类 UI）、ZO 7.4 UI 侧（`#enable-quick-switch` 复选框，写 `enableQuickSwitch` 走 A1 的 get/set）、ZO 8.6 UI（`#show-inspect-menu`）、`-addConditionsToBottom` 复选框、ZO 12 各行、ZO 4.5（缺失·在线恢复 URL 拉备份）、ZO 4.3（部分→`.pac` 下载 + compress 选项 + Shift-SOCKS 提示）、ZO 3.5 UI（`proxyDNS` 复选框，后端 A1）、ZO 1.x 无关。
**独占写入**：`ui/options.html`、`ui/options.js`、`test/zo_ui_sync_settings.cjs`（新）。
**接口**：
- `syncArgsFromForm`：`backend==='builtin'` → `{syncBackendType:'builtin', useBuiltInSync:true}`（不带 gistId/token）；`enableSync` 对 builtin 不校验 Gist 字段；`syncBackendOf` 识别 `state.useBuiltInSync && state.syncBackendType!=='webdav'` 或后端返回值；`renderSyncState` 状态行显示后端名（内置/ Gist / WebDAV）。
- 错误分类：`401|403|Unauthorized|Bad credentials`→「凭据无效或无权限」；`404`→「资源不存在（Gist ID/文件）」；`conflict`→已有冲突文案；网络错误→「网络不可达，请重试」。后端错误串不改格式（ZO 6.7 落点）。
- `#enable-quick-switch`、`#show-inspect-menu`、`#add-conditions-bottom` 复选框绑定 get/setGeneralSettings。
- `#proxy-dns` checkbox 写 `extra.proxyDNS`。
- `.pac` 下载：`#export-pac`（或新 `#download-pac`）用 `send('pacForProfile', profile, compress)` 得文本 → `Blob` 下载 `OmegaProfile_<name>.pac`；`#pac-compress` checkbox 透传 `compress`；Shift 点击 `#download-pac` 走 legacy-SOCKS 兼容（若后端无该选项则省略并在 UI 不提示）。
- 在线恢复：备份区 `#backup-restore-url` input + `#restore-online` 按钮 → `fetch(url,{signal:AbortSignal.timeout(10000)})` → `text()` → 复用 `importAll`/`importBackup` 流程；错误显示分类消息且不改现有选项。
**验收**：jsdom stub `setOptionsSync/getAllState`：选 builtin 且无 gistId 时 `enableSync` 不抛错、`setOptionsSync` 收到 `useBuiltInSync:true`、`syncBackendType:'builtin'`；webdav 路径不回归（`test/ui_pages.coffee:1995-2030`）；401/404 显示对应文案；四个复选框调用 `setGeneralSettings` 对应键；`.pac` 下载触发 blob 且 `compress:true` 传给后端；在线恢复成功/超时/HTTP 错误三分支。测试 `test/zo_ui_sync_settings.cjs`。
**风险**：真实 storage.sync 需要浏览器登录态，UT 只验证参数与调用链；`renderSyncState` 依赖后端 `getOptionsSyncState` 字段，改前读 `options.coffee:3471-3560` 与 `sync_storage.coffee`；在线恢复是 SSRF-lite（用户输入 URL），只接受 `https?:` 并 10s 超时，不做文件协议。

### 3.B3 zo-ui — GeoSpoof 选项页面板（t7 的 GEO 部分，与 B0/B1/B2 同属 zo-ui 的 `ui/options.*` 写入序列，顺序 B0 → B1 → B2 → B3）

**覆盖行**：GEO 11.1（部分→精度/准确度入口）、GEO 11.3（部分→三态 UI + 默认值统一）、GEO 14.1（部分）、GEO 5.1（部分→语言候选/不支持提示）、GEO 9.5/9.6 UI（`geosite:`/`list:` 输入与保存校验/警告、状态行）、GEO 10.3（默认值/令牌提示）、GEO 10.5（部分→当前站点状态可后置，列为 P2 可选）、GEO F6（隐私清单/边界/限制文案重写，`ui/options.html:1500-1560` 与 `loadAbout` 动态状态）、GEO 11.2 无关（注入层由 geo-inject）。
**独占写入**：`ui/options.html`（`#pane-location`、`#pane-signals`、`#pane-about`）、`ui/options.js`、`test/zo_ui_geo_panel.cjs`（新）。
**接口（后端键已在 `options.coffee:1623-1714` `getGeoSpoofConfig/setGeoSpoofConfig`）**：
- 新卡片「位置随机化」`#geo-precision-card`：`#geo-location-precision` select（`off|100m|200m|500m|1km|2km|5km|10km` 映射到后端 `normalizeLocationPrecision` 接受的格式——先读 `options.coffee:1678-1694` 匹配字符串；若后端格式不同，由 zo-api 对齐在 options.coffee 里规范化）、`#geo-precision-cadence` select（`never|browser|hourly|daily` → 后端 `precisionCadence`）、显示摘要；`saveGeoSpoof` payload 增字段；后端校验失败时显示错误。
- `#geo-accuracy` 改三态：`#geo-accuracy-mode`（`auto|fixed|range`）+ `#geo-accuracy-value`（fixed 数值）/`#geo-accuracy-min/max`（range）；映射到 `accuracySetting` 后端结构（读 `options.coffee` 与 `geospoof-precision.js:124-168` 保持一致）。
- 默认值统一：`options.html:1162` `#geo-accuracy` 与 `:1239` `#site-loc-accuracy` 的静态 `value` 与 `geospoof-content.js` `DEF.accuracy` 统一（建议自动推导，不再写死 `10`；GEO §16）。
- 站点组/外链 UI：`#geo-scope-list` textarea 仍接受 `geosite:`/`list:` 令牌；保存时**前端或后端校验**：令牌能否被当前匹配器识别（E 包交付 `ui/geospoof-tokens.js` 的 `isKnownToken()`，若未就绪先在 options 中留调用接口），不能识别则明确警告/拒绝而非静默失效；每站点编辑器同样校验。
- 语言：`#locale-value` 加 `datalist` 候选（常用 BCP-47 / 桌面语言），自定义校验失败显示中文错误（后端已返回 `INVALID_LANGUAGE`）。
- `#about-outbound-list` 改为逐项真实状态：默认未启用 / 启用后访问；主机常量与 `vpn_sync.coffee:45-56`、`site_groups.js` 指针、`list_links.js` 对拍（GEO 13.2）；`#about-boundaries`/`#about-limitations` 重写（GEO 13.3，含「URL worker 需引擎级时区」「WebRTC 隐私策略」「精度随机化仅开页后到点更新」）；`#about-version` 文案已静态。
**验收**：jsdom 保存精度 → `send('setGeoSpoofConfig', cfg)` 含 `locationPrecision/precisionCadence/accuracySetting`（字段名与后端一致）；回读还原选中项；未知 `geosite:x` 被提示；语言非法显示错误；关于页清单项与端点常量集合一致（静态测试读取 `vpn_sync.coffee` 与 `site_groups/list_links`）。测试 `test/zo_ui_geo_panel.cjs`。真实生效由 geo-inject/geo-scope 的 E2E 验证。

### 3.C1 zo-popup — 弹窗全局情景模式切换列表与键盘快捷键（t8 部分）

**覆盖行**：ZO 7.1（缺失·最影响日常）、ZO 7.2（缺失·键盘快捷键）、ZO 7.3（缺失·帮助层）、ZO 7.4 弹窗侧（1-9 快速切换 + 图标循环提示）、ZO 7.6（部分→条件类型/子域层级/帮助）、ZO 7.7（部分→请求错误多选+目标选择）、ZO 5.3（部分→外部 profile 命名保存）、ZO 7.9 记不适用。
**独占写入**：`ui/popup.html`、`ui/popup.js`、`ui/popup_keys.js`(新)、`ui/popup.css`(新，如需)、`test/popup_p1.cjs`（追加）、`test/zo_popup_keys.cjs`（新）、`tools/e2e/popup-profile-switch.js`（新）。
**接口契约**：
- 顶部区 `#profile-switcher`：遍历 `state.builtinProfiles`（`+direct` System）与 `state.profiles`（`profileType` 为 Fixed/Switch/Virtual/Pac/RuleList，隐藏 `_` 前缀），每项按钮 `data-profile="<name>"`，当前 `state.currentProfileName===name` 加 `active`，`isEffective` 加 `effective`；点击 `send('setDefaultProfile', name)` 或现有 applyProfile 消息（先读 `ui/popup.js` 与 `options.coffee` 可用方法名——审计 ZO 7.1 落点写 本轮复核的消息方法名（`grep` 结果，可作为契约）：`applyProfile(name, options)` 在 `src/omega-target/src/options.coffee:1136`；`setDefaultProfile(profileName, defaultProfileName)` 在 `:2917`；`addCondition(condition-or-array, profileName)` 在 `:2656`（数组形态已支持）；`addProfile` `:2941`；`renameProfile` `:1396`；`replaceRef` `:1372`。C1 的全局切换列表点击调用 `applyProfile(name)`；`addCondition([cond1, cond2], targetName)` 用于请求错误批量；外部 profile 保存调 `addProfile(profile)` 后 `applyProfile(name)`。若 `module/options.coffee` 的消息白名单未暴露其中某方法，由 chrome-core 在 F1 补暴露（C1 在输出中写明）。
- `ui/popup_keys.js`：纯函数表 `KEYS = { '0': {default}, s:{system}, e:{external}, a/'+'/'=':{addRule}, t:{tempRuleMenu}, o:{options}, r:{requestInfo}, '?':{help}, j/k:{move}, 1-9:{quick(i)} }` 每项有 `action`、`group`、`help` 文本键；`ui/popup.js` 挂 `document.addEventListener('keydown', …)`（输入框内不响应）。帮助层 `<dialog id="keyboard-help">` 用同一表渲染，Esc/`?` 切换。
- 快捷切换数字：`quickSwitchProfiles`（`getGeneralSettings().quickSwitchProfiles`，后端已有）第 i 项应用于数字键 `1..9`。
- 条件类型：`#condition-type` select（HostWildcardCondition/UrlWildcardCondition/KeywordCondition/HostRegexCondition 至少 4 类，其他已有可选）；`#subdomain-level` 按钮轮换 `*.a.example.com → **.a.example.com → a.example.com`（先读上游 `toggleSubDomainLevel` 语义或按 ZO 7.6 落点）；帮助 `[?]` 显示 `condition_help_*` 词条（`chrome.i18n` 或 i18n.js）。
- 请求错误：`#request-error-domains` 行加 checkbox + `#request-error-target` select（可选结果 profile）→ 批量 `send('addCondition', condsArray, targetName)`（后端 `options.coffee:2656-2666` 已支持数组）。
- 外部 profile：`#external-profile-name` 从 `<span>` 改为 `<input>` + `#save-external-profile` 按钮 → `send('addProfile', {name, profileType, …profile})` 或 `setExternalProfile` 的保存 API（读 `options.coffee:3430-3463` 确认；上游 `saveExternal` 调 `addProfile`+apply）→ `applyProfile`。
**验收**：jsdom（同 `test/popup_p1.cjs` 搭法）：列表渲染 N 项，点击调 `setDefaultProfile/applyProfile`，active 类正确，`_hidden` 不出现；数字键切第一项；`?` 开帮助、Esc 关；`,`/`j`/`k` 导航不崩；请求错误勾 2 域选目标 → 一次 `addCondition([c1,c2], target)`；外部 profile 保存调用 `addProfile` 带 name 并 apply。E2E `tools/e2e/popup-profile-switch.js`：真 Chrome 打开弹窗 → 点全局列表切换 → 断言 `getAll()['-currentProfileName']` 与徽标变化（仿 `tools/e2e/badge-flow.js`）。
**风险**：`ui/popup.js` 现有站点代理选择器也叫 `#profile`（站点规则目标），新全局列表 id 用 `#profile-switcher` 前缀避免冲突；`ui/popup.html` 多个 `id="profile"` 不可重名；`send('setDefaultProfile')` 的精确方法名以 `options.coffee` 为准（审计里 `applyProfile` 是上游名）。

### 3.C2 zo-popup — 网络监控页列/交互升级（t8 部分）

**覆盖行**：ZO 8.4（部分）、ZO §9 明细：序号/时间、域名加规则快捷、profile/URL 复制与详情、远端 IP/状态码/类型/大小/缓存/方法、列过滤/排序/tab 选择器（7 行非已有，合并为 ZO 8.4 一个功能行在 §5 索引中列出子项）。
**独占写入**：`ui/network.html`、`ui/network.js`、`test/pages_p1.cjs`（仅 network 段追加）、`tools/e2e/network-page.js`（新，或扩展现有 shots/server 脚本）。
**接口**：先读 `module/web_request_monitor.coffee` 的 record 字段（`id、url、host、type、startedAt、actionProfile、error、ip、contentLength、statusCode、contentType、fromCache、method` 等——**实现以该文件实际字段为准**，不是推测）。在表 `<thead>` 增加列并排序/过滤纯函数 `sortRows(rows,key,dir)`、`filterRows(rows,filters)`；每列表头点击切换排序；每列顶部筛选输入（`#col-filter-<key>`）；URL 列加复制按钮（`navigator.clipboard.writeText`，降级 `execCommand('copy')`）；行点击打开详情区 `#request-detail`（展示全部字段）；`#tab-selector` 列出当前 `tabInfo` 的标签页（后台 `tabRequestInfo` 端口已有 tabId，选项见 `module/options.coffee:255-262`）；「加为规则」按钮点击调 `send`/端口消息向后台添加自动切换条件（若无对应后台消息，则由 chrome-core 提供 `addCondition` 通道——接口交办，本轮可只读展示不提供快捷加规则并记缺口）。
**验收**：`test/pages_p1.cjs` 追加：新表头列存在、排序方向切换、过滤、复制按钮写剪贴板、详情面板显示；CJK 词条由 C4 接。`tools/e2e/network-page.js` 打开真实监控页并产生一条请求（参考 `tools/e2e/server.js`/`shots.js` 模式）。

### 3.C3 zo-popup — 临时规则页 Pattern + 清空全部（t8 部分）

**覆盖行**：ZO 10.2（部分）、ZO 10.3 已有（弹窗内临时规则保持）。
**独占写入**：`ui/temp_rules.html`、`ui/temp_rules.js`、`test/pages_p1.cjs`（temp 段追加）。
**接口**：`getTempRules` 返回每项含 `domain, profileName, condition/pattern`（以 `options.coffee:1430-1505` 实际结构为准）；表加 Pattern 列；`#clear-all-temp` 按钮 → `send('clearTempRules')`（A1）→ 刷新。空状态提示。
**验收**：jsdom 两条规则渲染出 pattern；点击清空后列表为空且 `clearTempRules` 被调用；现有 `pages_p1.cjs` 临时规则断言保持。

### 3.C4 zo-popup — i18n 全量收口（t8 部分）

**覆盖行**：ZO 11.2（部分·大幅未达）、ZO 11.3、11.4、11.5（均部分）、ZO 1.6 的字典键（A0/B0 交办）、GEO 5.6、GEO 14.4（部分）。
**独占写入**：`ui/i18n.js`（唯一写者）、`ui/popup.html/js`、`ui/network.html/js`、`ui/temp_rules.html/js`、`test/i18n.cjs`、（消费 zo-ui 的键表但不直接改 `ui/options.*`——options 的 `data-i18n` 标记由 zo-ui 自己加）。
**口径决定（二选一，由 zo-popup 落实并在输出中说明）**：审计 ZO 11.2 建议：①**务实**：`LOCALES` 收敛为已提供字典的语言（zh_CN、en + 跟随系统）候选，未翻译语言从下拉移除以避免「选了德语仍显示中文」；②**完整**：补齐 11 语言 × ≥163 键。**本计划要求**：至少 ①；②若时间足够可按上游 `src/omega-locales/*/messages.json` 抽取，但不得用空字典占位。验收断言与所选口径对应。
**验收**：`test/i18n.cjs` 增：`LOCALES` 与字典键集合严格一致（①）；`ui/network.html`、`ui/temp_rules.html` 引入 `i18n.js` 并以 `en` 挂载后标题变化；`ui/options.html` CJK 字符数阈值（由 zo-ui 完成标记后复核，建议 ≤ 400 仅剩占位）；新增 5 个 `ruleList_error_*` 键 zh/en 一致。

### 3.D1 geo-inject — 页面热更新与精度节拍（t9 部分；对应 GEO F1/F3/11.2/11.4 的注入层）

**覆盖行**：GEO 11.2（部分→页内节拍）、11.4（缺失·广播的接收侧与页面 applyConfig）、10.4（部分→站点时区/精度）、14.3（部分）、3.1 时区 id（与 D2 联动）。
**独占写入**：`ui/geospoof-page.js`、`ui/geospoof-precision.js`（若需辅助纯函数）、`test/geospoof_page_hot.cjs`（新）、`test/geospoof_precision.cjs`（追加）、`test/geospoof_content.cjs`（仅与 onMessage 相关段？——否：content 文件属 geo-scope；本包只定义**消息协议**并在自己页面侧测试）。
**消息协议（与 geo-scope E 包、chrome-core F1 共定，任一方偏离须同步）**：
- 后台 → 内容脚本：`chrome.tabs.sendMessage(tabId, {method:'geoSpoofUpdate', config: <同 storage ['geoSpoof','signalSpoof','geoSpoofPrecision'] 合并后的 cfg 或整包>, precision: <geospoofPrecision 对象>})`。建议直接传「内容脚本 boot 时同样读到的三键原样拷贝」：`{geoSpoof, signalSpoof, geospoofPrecision}`，由内容脚本复用既有 `handle(items)` 逻辑（geo-scope 实现 `runtime.onMessage` 接 `request.method==='geoSpoofUpdate'` 时调 `handle(request.items)`）。
- 内容脚本 → 页面（通过重写 `#geo-config` 文本节点 + `CustomEvent('geospoof-config', …)` 或直接 `script.textContent`）：页面暴露 `window.__zoGeoSpoof.applyConfig(cfg)`（同源主世界，仅 content script 的 isolated world 可调 DOM 文本，跨世界函数不可直调——**采用「`<script type="application/json" id="geo-config">` 文本节点更新 + `document.dispatchEvent(new Event('geospoof:config'))`」方案**：页面监听事件读当前 `#geo-config` 文本，再 `applyConfig(parsed)`；content script 无需 eval 进主世界）。
- 页面 `applyConfig(cfg)`：重算 `padded`（由 `sessionId/periodSeed` 派生）→ 更新 `state` 中 lat/lng/accuracy/tz/locale/worker/webrtcEnabled → 时区/locale/权限等需要「改参数」的：重装对应的全局覆盖（重复调用 `install*` 需幂等，做法是在每个 install 前检查已装并更新其闭包变量，或统一从可变 `state` 读取）。**验收以「改坐标/时区/精度后同页面立即反映」为准**。
- 页内节拍：页面启动时若 `normalizeCadence(cfg.precisionCadence) ∈ {hourly, daily}` 且 `cfg.locationPrecision!=='off'`，用 `nextRolloverAt(...)` 计算下一次边界并 `setTimeout`；到点重算 `periodSeedFor(...)` → 新 `padded` → 全 frame 共享同一 `state`（iframe bootstrap 重跑会重新读 `#geo-config` 并算出同一 seed，因为 seed 是确定性函数）。会话档 `session` 由后台推进并广播；`never` 不设节拍。定时器需在 `applyConfig` 更改档位时 clear 重建。
**验收**：`test/geospoof_page_hot.cjs`（jsdom 或 VM 合成 realm）：装配 → 派发 `geospoof:config` 事件更新 lat → 断言 `getCurrentPosition` 返回新坐标；更新 `precisionCadence:'hourly'` + 伪造时钟跨桶 → 坐标改变；`applyConfig` 改 `locationPrecision:'off'` 后坐标回到中心。
**风险**：`geospoof-page.js` 是 IIFE 且大量闭包状态；最小改动方案是在文件顶部把可变部分提为 `state` 对象并在 install 函数读 `state.cfg`；勿破坏现有 `test/geospoof_*.cjs`（它们用 VM 沙箱评估页面脚本，新增的 `addEventListener('geospoof:config')` 需在沙箱里 stub document）。

### 3.D2 geo-inject — IANA 时区模型（t9 部分；GEO F4、2.3–2.8、3.1、4.1）

**覆盖行**：GEO 2.3（已有但偏差）、2.4（部分）、2.5（部分）、2.6（部分）、2.8（缺失）、3.1（部分）、4.1 的时区 id 部分、10.1 站点 tz（联动 10.4）。
**独占写入**：新 `ui/geospoof-tz.js`（纯函数，UMD 双挂载如 `geospoof-precision.js`，测试可 require）、`ui/geospoof-page.js`（`tzName/shiftMs/installTimezone/DateOverride/localGet/localSet/formatters/Temporal/Intl` 参数化）、`test/geospoof_tz.cjs`（新）、`test/geospoof_date.cjs`、`test/geospoof_intl.cjs`（追加，不改旧断言）。
**接口**：
- `GeoSpoofTz.offsetMinutesFor(ianaId, epochMs) -> number`（东为正；用 `Intl.DateTimeFormat('en-US',{timeZone:ianaId,timeZoneName:'longOffset'})` 或小时/分部件反推；非法 id 返回 null）；`GeoSpoofTz.isValidZone(id)`；`GeoSpoofTz.primaryOffsetMinutes(ianaId, now)`；`GeoSpoofTz.formatLongName(ianaId, epochMs, locale)`（`Intl.DateTimeFormat(locale,{timeZone:ianaId,timeZoneName:'long'})` 取 parts）；`GeoSpoofTz.abbrevName`（short）；`GeoSpoofTz.fromFractionalOffset(hours)`（旧 `tzOffset` 数值→合成 id 或固定偏移兜底，保持兼容，仅当配置无 `timezone` id）。
- 配置：`geoSpoof` 后端增加可选 `timezone`（IANA id；`getGeoSpoofConfig/setGeoSpoofConfig` 在 `options.coffee:1623-1714` 由 **zo-api 提供**——见接口交办），页面 `cfg.timezone` 优先于 `cfg.tzOffset`；每站点 `siteLocations[i].timezone` 生效（geo-scope `applySiteLocation` 已抄入，页面读 `cfg.timezone`）。
- 页面替换：`tnzName` / `shiftMs(epoch)` / `realEastAt(epoch)` 改为按 `state.timezone` + epoch 查 `offsetMinutesFor`；若为固定小数偏移（兼容旧）走旧路径；Date getters/setters 用「按 epoch 查的偏移」，格式化用 `getTimezoneOffset` 按 epoch 返回分钟（可带小数按 2.5 规则）；`Date.parse` 的 E′ 映射同理。
- 站点 `timezone` 为空则用主 `timezone`；主为合成/空则回退 `tzOffset` 数值。
**验收**：`test/geospoof_tz.cjs` 用 Node Intl 对拍：`America/New_York` 1 月 −300 vs 7 月 −240、`Asia/Kolkata` 330、`Australia/Lord_Howe` 630/660、`Asia/Kathmandu` 345、`Antarctica/Troll` 0/120；`offsetMinutesFor('Invalid/Zone')===null`；页面 VM：设 `timezone:'Asia/Tokyo'` → `Date.prototype.getTimezoneOffset()` 为 −540 且 `Intl.DateTimeFormat().resolvedOptions().timeZone==='Asia/Tokyo'`、`toString()` 含 `Tokyo` 或 `Japan Standard Time`；`America/New_York` 7 月/1 月 `getTimezoneOffset` 差 60；`getFullYear/getHours` 在 DST 边界前后一致。
**风险**：Chrome 扩展页 / 内容脚本运行环境默认时区表可用（Intl 内置 ICU）；`Intl.DateTimeFormat` 调用次数需在 epoch 变化时缓存（按 `(ianaId, offsetKey)` memo）；不要改 `getUTC*`/`toISOString`；Temporal 若不存在 `typeof Temporal` 探针已保护。

### 3.D3 geo-inject — WebRTC / 仅 WebRTC / 隐私策略 / DOM 插入（t9 部分；GEO F6(7.1)/7.3/8.5/6.3）

**覆盖行**：GEO 7.1（部分→`getStats` 全类脱敏 + 保留/合并页面 `iceTransportPolicy` 语义）、7.3（缺陷→WebRTC-only 激活）、8.5（部分→`scan(root)` 同步 iframe patch）、6.1/6.3 的 Worker serviceWorker 限制文档（chrome-core/zo-ui 文案）；GEO 8.9 文档提示（zo-ui 文案）。
**独占写入**：`ui/geospoof-page.js`（`installWebRTC`/`installDomInsertionWrapping`/`patchIframeWindow` 区段；与 D1/D2 同文件由同一人顺序完成）、`test/geospoof_webrtc.cjs`、`test/geospoof_dominsert.cjs`、`test/geospoof_stealth.cjs`。
**接口/要求**：
- 页面激活条件：页面入口 `if (!geoOn && !localeOn)` → `if (!geoOn && !localeOn && !webrtcOn)`（读 `signals.webrtcEnabled`；`geospoof-content.js` 的 `isActive` 由 geo-scope E 包同步，两者都改才生效；接口交办见 §3.E）。
- `getStats` 脱敏：对所有候选相关 `RTCStats`：`local-candidate`、`remote-candidate`、`candidate-pair`（`localCandidateId`/`remoteCandidateId` 关联到 candidate 的地址字段）、`remote-inbound-rtp`/`remote-outbound-rtp` 若含 `ip/address` 也清空；用实际 Chrome 字段名（`address`/`ip`/`port`/`candidateType` 等）。
- `buildBlockingConfig`：清空 `iceServers`；`iceTransportPolicy` 固定为 `'relay'`（与上游「无中继候选泄露」一致；页面显式 `'relay'` 同），记录为已知限制（页面不能强制直连）而不是缺陷。
- 可选（若 `chrome.privacy` 可访问且 manifest 有 `privacy` 权限——`manifest-chrome.json` 当前无 `privacy` 权限）：**需要 chrome-core 在 manifest 加 `"privacy"` 并后台在 vpn 无关时设/清 `webRTCIPHandlingPolicy`**——本计划把它列为 F1 的交办（GEO 7.1③），若最终不加则写入已知限制。
- `scan(root)`：遍历 `root.querySelectorAll?('iframe')` + 文本节点 → 对每个 iframe（`contentWindow` 存在）调 `patchIframeWindow(win)`（已 patch 跳过），再 `walkResultTextNodes(root)`；保持 `innerHTML` 等 9 入口包装。**不需要**同步等待 iframe 导航加载（`about:blank`/`srcdoc` 的 contentWindow 立即可 patch）。验收：`test/geospoof_dominsert.cjs` 追加「插入后再访问 contentWindow 前」断言：`patchIframeWindow` 已被调用（可 spy 或读 iframe 内 Date）。
**风险**：iframe 跨源访问 `contentWindow` 属性本身允许，但访问其内部抛错——沿用现有 `try/catch`；`patchIframeWindow` 在 CSP 禁 eval 时返回 false，保持 content script `all_frames` 兜底并写入限制。

### 3.E geo-scope — 站点组/外链令牌匹配与内容脚本接线（t10）

**覆盖行**：GEO 9.5（部分→闭环）、9.6（部分→闭环）、9.7（部分→当前站点状态后置可选，不列必需）、10.2（部分→组优先级的输入就绪）、10.3（部分→令牌校验在生产匹配中生效）、10.4（部分→站点 tz 生效在内容脚本）、F5；另接 D1 的 `runtime.onMessage('geoSpoofUpdate')` 接收。
**独占写入**：`ui/geospoof-content.js`、新 `ui/geospoof-tokens.js`（或扩展 `geospoof-sitegroups.js`）、`ui/geospoof-sitegroups.js`、`ui/geospoof-listformats.js`、`module/site_groups.js`、`module/list_links.js`、`test/geospoof_content.cjs`、`test/geospoof_scope.cjs`、`test/geospoof_sitegroups.cjs`、`test/p2_sitegroups_background.cjs`、`test/zo_scope_integration.cjs`（新）。
**接口**：
- 内容脚本 `inScope`/`pickSiteLocation` 的候选编译：识别 `geosite:name@attr` 与 `list:<url>` 令牌。解析器在**隔离世界**可用：`geospoof-sitegroups.js` 是纯函数（解析/匹配；需确认其 `matchesSiteGroup(groupData, host)` 接受的数据结构）；组数据如何到隔离世界：**方案（二选一，优先 A）**：A) 内容脚本 `chrome.runtime.sendMessage({method:'geoSpoofListLinksStatus'/'GeoSpoofSiteGroupsResolve', token, host})` 向后台查询；后台 `site_groups.js` `handleMessage` 已有 `MESSAGE_METHODS`（查 `site_groups.js:60-90`）可扩展 `resolveScopeTokens(tokens, host)`；B) 内容脚本启动时 `storage.local.get` 组缓存（storage 体积大，不推荐每次读）。内容脚本匹配改为异步预解析：`boot()` 时若 scope 含组令牌 → 调后台得「当前 topUrl 是否命中」布尔（或得 host 后本地匹配缓存组）→ 再走现有 `handle(items)`。**给出最小闭环**：`resolveScopeDecision(topUrl, scopeMode, scopeList, siteLocations)` 返回命中的站点位置或 null；未命中组令牌（下载失败/未知组）时按「令牌不匹配」处理并在 `geoSpoofInjected` 回执里带原因 `unknownToken`（UI 告警见 B3）。
- `build.js`：把 `ui/geospoof-sitegroups.js`、`ui/geospoof-listformats.js` 拷到 `dist/`（若 `site_groups.js` 通过 `require('../../../../ui/geospoof-sitegroups.js')` 在 SW 内解析，需确认打包后相对路径；`build.js` 目前把 `module/*.js` 如何打包？——读 `build.js` 实际逻辑，必要时 chrome-core 调整拷贝目录）；`list_links.js` 接线 `background.coffee`（若 `site_groups.js` 已内部 new `ListLinksManager`，仅需 `handleMessage` 支持其方法）——**该文件 `background.coffee` 属 chrome-core**，geo-scope 在任务输出写明需要的消息方法与数据结构，chrome-core 在 F 包加 5 行转发。
- `runtime.onMessage`：接收 `{method:'geoSpoofUpdate', items}` → 同 boot 的 `handle(items)`；`storage.onChanged` 可选作为兜底（若后台广播失败）。
- `resolveTopUrl`：后台 `background.coffee:691` 已有 `geoSpoofTopUrl` 分支（复核 m01604 已确认存在），无需改。
**验收**：`test/zo_scope_integration.cjs`：stub 后台回包下，allowlist `['geosite:openai']` 时 `https://chatgpt.com` 命中、`https://example.com` 不；`list:https://…/list.txt` 命中其中域名；未知 `geosite:nosuch` 不命中且回执原因 `unknownToken`；denylist 反向；`geoSpoofUpdate` 消息触发重新计算作用域并更新 `#geo-config`（与 D1 协议一致）。构建后 `node build/build.js chrome` 产物下 `dist/` 中存在 sitegroups/listformats 且后台 manager 可 require（E2E `geospoof-sites.js` 扩组令牌）。

### 3.F1 chrome-core — 广播/调度/消息与权限（t11 部分）

**覆盖行**：GEO 11.4 的**后台侧**（tabs 广播）、GEO 14.3 后台回执、GEO 7.1③（`chrome.privacy` 策略）、GEO 13.7 部分（debugger 守卫加固，可选 P2，不阻塞）、ZO 8.3（`popup_Reload` 键拼写缺陷）、ZO 7.5/8.3 的 `inspectPage` 菜单缺陷（ZO §7.5、W3）、GEO 13.2/13.3 的「事实核对」由 chrome-core 复核不拥有文案。
**独占写入**：`src/omega-target-chromium-extension/src/coffee/background.coffee`、`background_preload.coffee`、`module/options.coffee`、`module/inspect.coffee`、`module/web_request_monitor.coffee`、`action_indicator.coffee`、`overlay/manifest-chrome.json`、`build/build.js`、`test/p1_chrome_shell.cjs`、`test/action_indicator.cjs`、`test/geo_debugger.cjs`、`test/chrome_*.cjs`。
**接口/要求**：
1. `background_preload.coffee:10` `INSPECT_MENU_IDS` 增 `'inspectPage'`，创建 context `['page']`（对齐 `module/inspect.coffee:34-41` 的 title）；`setVisible` 同步；`p1_chrome_shell.cjs` 断言菜单 id 集合含 4 个 inspect+5 个 action 项；`:81` `popup_Reload` → `popup_reload`。
2. **广播**：抽出 `notifyGeoSpoofTabs()`：`chrome.tabs.query({url:['http://*/*','https://*/*']}, tabs => …)`，收集 `{geoSpoof: options.getGeoSpoofConfig() 的内部值或 @_options 键, signalSpoof, geospoofPrecision}`——**精确来源**：读 `options.coffee` 中 `getAll` 或 storage 的 split 后的三键，`applyGeoSpoofSettings` 已取到（`background.coffee:606-621`）；`chrome.tabs.sendMessage(tab.id,{method:'geoSpoofUpdate', items}, () => void chrome.runtime.lastError)`；在 `applyGeoSpoofSettings` 成功写之后、`precision-rollover` `onAlarm` 推进镜像/seed 写 storage 之后、`vpnSync` 写位置之后各调用一次（若位置变化由新广播统一承担，VPN 同步只写 storage 即可）。测试 `test/chrome_geo_fanout.cjs`（stub `chrome.tabs.query/sendMessage/runtime.lastError`）：两个 tab 都收到、受限 URL 不在 query 结果中、一个 tab 无接收端（lastError）不抛出且继续下一个、alarm 后发送新 seed。
3. **WebRTC privacy 策略**：manifest 增 `"privacy"`；`applyGeoSpoofSettings` 或独立函数在 `webrtcEnabled` 时 `chrome.privacy?.network?.webRTCIPHandlingPolicy?.set({value:'disable_non_proxied_udp'})`，关闭时 `clear({})`；不可用/拒绝忽略并记录（写进已知限制）。测试 `test/chrome_webrtc_policy.cjs` stub。
4. **site groups/list links 后台转发**：若 geo-scope 需要 `background.coffee` 增 `geoSpoofResolveScope` 或把 `siteGroups.handleMessage` 的 `MESSAGE_METHODS` 暴露给内容脚本（当前仅 options 页），在 `onMessage` 里加分支（`request.method==='geoSpoofResolveScope'`→`siteGroups.resolveScope(request)=={hit:boolean, location?:…}`），具体名称以 geo-scope 的任务输出为准（写明本包是唯一 `background.coffee` 写者）。
5. **`options.coffee` 新键**（`timezone` 顶层、`locationPrecision` 等已在 `getGeoSpoofConfig` 输出？审计显示已在 `:1678-1694` 校验且 `getGeoSpoofConfig` 字段齐——chrome-core 不写 options.coffee；由 zo-api 在 A1 任务里确认/补齐 `timezone` 字段读写，接口交办：`setGeoSpoofConfig({timezone?: string})` 校验 `GeoSpoofTz.isValidZone` 不可 require ui 纯函数？→ 放在 options.coffee 内用 `Intl.DateTimeFormat(tz)` try/catch 校验）。
6. **`build/build.js`**：把 `geospoof-sitegroups.js`、`geospoof-listformats.js` 与（D2 新）`geospoof-tz.js` 打进产物（D1/D2 的 D 包只改 `ui/`，由 chrome-core 在 `build.js:111-119` 增拷贝行；**顺序**：D/E 文件落地后 chrome-core 跑 build 验证）。
7. `tools/e2e/run.js` 若为白名单，追加新 E2E 脚本名（`rulelist-flow.js`、`popup-profile-switch.js`、`network-page.js`）；新增 E2E 脚本的 chrome 路径。
8. **Gist 新建 + 同步状态字段**（ZO 6.1/6.4 的「新建 Gist」属上游 `io.coffee:120-150 POST /gists`；本地 `sync_impl_gist.coffee` 只有 PATCH）：在 `sync_impl_gist.coffee` 或 `module/sync` 增加 `createNewGist(token)`（POST `https://api.github.com/gists` body `{description:'ZeroOmega options', public:false, files:{'ZeroOmega.json':{content:'{}'}}}`，返回 id）并在 `module/options.coffee` 暴露消息 `createOptionsGist`（token 来自 `_state.gistToken`）；B2 的 `#sync-enable` 当 Gist ID 为空且用户填了 Token 时调用它并把返回 id 回填 `#sync-gist-id`（B2 通过 `send('createOptionsGist')` 调用，接口交办）。同步状态（`getOptionsSyncState`）需返回 `syncBackendType`/`useBuiltInSync`/`lastGistState` 等字段供 B2 的 `renderSyncState` 回读后端口径（先读 `options.coffee:3471-3560` 的 state 结构；不新增不必要字段）。
**验收**：单测在 `test/chrome_geo_fanout.cjs`/`test/chrome_webrtc_policy.cjs`，菜单/键在 `p1_chrome_shell.cjs`；`node build/build.js chrome` 产物含新文件。

### 3.G 文档/README（verifier t13 或 auditor 只读）

**覆盖**：GEO 13.2/13.3 的文案由 zo-ui B3 改 `ui/options.html`；README/已知限制（含 Chrome-only 目标、URL worker 引擎级时区依赖、WebRTC 策略、精度随机化只对已热更新页面生效后到点）由 verifier 在 t14 前整理。不改旧审计文档状态列。

## 4. 不做的 N/A 项（理由）

| 行 | 内容 | 判定 | 理由 | 去向 |
|---|---|---|---|---|
| ZO 3.10 | AutoDetect（WPAD）独立 UI | 不适用（与上游一致） | 上游 `AutoDetectProfile` 仅为 `PacProfile` 的内核别名（`profiles.coffee:393`），UI 无独立类型 | 文档注明 |
| ZO 7.9 | 独立 `grant_permissions` 页 | 不适用（MV3） | `chrome.permissions.request` 必须用户手势；现有图标点击路径已可申请（`module/options.coffee:82-86`），单页无收益 | README 说明 |
| ZO 11.7 | 上游 base16 主题列表 | 不适用（fork 设计取舍） | 自建 CSS 三主题（system/light/dark）+ customCss；迁移成本高收益低 | 文档注明「主题仅系统/浅色/深色」 |
| ZO 12 `-builtinProfiles` | 无 UI | 不适用（上游亦无） | 内部派生配置 | — |
| GEO 13.5 | Safari/iOS/iPadOS/macOS 扩展、Pro 付费门控、GeoSpoof GPS、原生 app、hosted Safari activation | 不适用（平台/产品线） | 需 Xcode/App Store/原生宿主与 Apple 开发者签名；管线只产 Chromium MV3 zip；Pro/activation 是上游商业化能力 | README 一句「仅 Chromium」，不进包 |
| GEO 13.6 | Firefox `filterResponseData`、`userScripts` 提前种入、`browser.privacy` WebRTC、真 EXSLT | 不适用（平台）/记已知限制 | Chrome MV3 无等价响应拦截；部分由可选引擎级时区替代；EXSLT 为 Firefox 专有 API（本地代码惰性存在） | zo-ui B3 写入 `#about-limitations` |
| GEO 13.8 | 上游商店/更新清单/CI 杂物 | 不适用（产品线） | 非 ZeroOmega fork 范围 | — |
| GEO 7.1② | 「页面要求 `iceTransportPolicy:'all'` 被覆盖为 relay」 | 设计取舍（不改） | 与上游「无中继候选泄漏」目标一致；写入已知限制 | 文档 |
| GEO 6.3 | `serviceWorker.register` 包装 / URL worker 关闭引擎级时区时保持真实 | 部分·记已知限制 | Chromium 无响应拦截；引擎级时区（debugger）开启时已覆盖；不做 SW 包装（register 的脚本跨源/生命周期复杂且上游 Chromium 也不保证） | B3 限制文案 |
| GEO 13.7 加固项 | debugger 会话代数/revision/settled 守卫 | 部分→P2 可选 | 现有 E2E/UT 已过；仅当回归暴露竞态时才做 | 记风险，不阻塞 |

## 5. 逐行归属索引（所有行都必须出现；「已有」行不进包）

> 说明：本索引覆盖两份审计的全部编号行。格式：`行 ID — 判定简写 — 负责包（或 已有/不适用）`。`部分`/`缺失` 行后给负责包代码（A0/A1/B0/B1/B2/B3/C1/C2/C3/C4/D1–D3/E/F1/G）。

### 5.1 ZeroOmega（`docs/audit/remaining-zeroomega.md`）

| 行 | 判定 | 负责包 | 行 | 判定 | 负责包 |
|---|---|---|---|---|---|
| 1.1 | 部分 | **B0**（+A0 头部） | 1.2 | 部分 | **B0**（A0 后端语义补充） |
| 1.3 | 缺失 | **A0**（composeLegacy）+**B0**（下载） | 1.4 | 缺失 | **A0** |
| 1.5 | 缺失 | **A0**（API）+**B0**（视图） | 1.6 | 部分 | **C4**（字典键）+**B0**（消息接线） |
| 1.7 | 部分 | **A0** | 1.8 | 缺失 | **A0**（note/move）+**B0**（按钮） |
| 2.1 | 已有 | — | 2.2 | 已有 | — |
| 2.3 | 缺失 | **B0**（去 Omega 选项）+**A0**（ruleListFormats 守卫） | 2.4 | 已有 | — |
| 2.5 | 部分/缺陷 | **A1**（get/setGeneralSettings）+**B0**（UI 刷新） | 2.6 | 已有 | — |
| 2.7 | 已有 | — | | | |
| 3.1 | 已有 | — | 3.2 | 已有 | — |
| 3.3 | 已有 | — | 3.4 | 部分 | **B1**（UI）+**A1**（确认 auth 写入） |
| 3.5 | 缺失 | **A1**（proxyDNS 写入）+**B2**（复选框） | 3.6 | 已有 | — |
| 3.7 | 已有 | — | 3.8 | 已有 | — |
| 3.9 | 部分 | **B1**（继承目标色/hex） | 3.10 | 不适用 | §4 |
| 3.11 | 已有 | — | 3.12 | 部分 | **B1**（词条显示名）+**C4**（词条） |
| 4.1 | 已有 | — | 4.2 | 已有 | — |
| 4.3 | 部分 | **B2**（`.pac` 下载/compress） | 4.4 | 已有 | — |
| 4.5 | 缺失 | **B2**（在线恢复） | 4.6 | 已有 | — |
| 5.1 | 已有 | — | 5.2 | 已有 | — |
| 5.3 | 部分 | **C1**（外部 profile 命名保存） | 5.4 | 缺失 | **A1**（引用保护清理）+**B1**（错误渲染） |
| 5.5 | 部分 | **B1**（UI 按钮→replaceRef） | 5.6 | 部分 | **A1**（`__`/`_` 后端）+**B1**（提示） |
| 5.7 | 已有 | — | | | |
| 6.1 | 已有 | — | 6.2 | 已有 | — |
| 6.3 | 部分 | **B2**（UI builtin）+**F1**（同步后端确认） | 6.4 | 已有 | — |
| 6.5 | 已有 | — | 6.6 | 部分 | **B1**（=3.4） |
| 6.7 | 部分 | **B2**（错误分类） | | | |
| 7.1 | 缺失 | **C1** | 7.2 | 缺失 | **C1** |
| 7.3 | 缺失 | **C1** | 7.4 | 部分 | **B2**（`#enable-quick-switch`）+**C1**（1-9） |
| 7.5 | 部分 | **F1**（inspectPage 菜单） | 7.6 | 部分 | **C1** |
| 7.7 | 部分 | **C1** | 7.8 | 已有 | — |
| 7.9 | 不适用 | §4 | | | |
| 8.1 | 已有 | — | 8.2 | 已有 | — |
| 8.3 | 部分 | **F1**（`popup_reload` 键） | 8.4 | 部分 | **C2**（含 §9 子项） |
| 8.5 | 已有 | — | 8.6 | 部分 | **B2**（`#show-inspect-menu`） |
| §9 序号/时间 | 部分 | **C2** | §9 域加规则 | 部分 | **C2**（如后台无 addCondition 通道则记缺口，`send` 走 popup 已有的 `addCondition` 消息——options 页可用 `send('addCondition', …)` 若 options 消息通道允许） |
| §9 profile/URL 复制详情 | 部分 | **C2** | §9 远端IP/状态码/类型/大小/缓存/方法 | 缺失 | **C2** |
| §9 列过滤/排序/tab | 缺失 | **C2** | §9 统计/失败 | 已有 | — |
| §9 暂停/清空/上限 | 已有 | — | | | |
| 10.1 | 已有 | — | 10.2 | 部分 | **C3**（+A1 clearTempRules） |
| 10.3 | 已有 | — | | | |
| 11.1 | 已有 | — | 11.2 | 部分 | **C4**（口径①或②） |
| 11.3 | 部分 | **B3**（options.html 加 data-i18n）+**C4**（字典） | 11.4 | 部分 | **B3**（options.js tr）+**C4**（字典） |
| 11.5 | 部分 | **C4**（popup/network/temp_rules 全量） | 11.6 | 已有 | — |
| 11.7 | 不适用 | §4 | | | |
| §12 `-uiLanguage` | 部分 | **C4** | §12 `-downloadInterval` | 缺陷 | **A1**+**B0** |
| §12 `-enableQuickSwitch` | 部分 | **B2**+**C1** | §12 `-showInspectMenu` | 部分 | **B2** |
| §12 `-addConditionsToBottom` | 部分 | **A1**（get/set）+**B2**（复选框） | §12 `-exportLegacyRuleList` | 缺失 | **A0**+**B0**（并入 1.3） |
| §12 `-builtinProfiles` | 不适用 | §4 | 其余 §12 键 | 已有 | — |

### 5.2 GeoSpoof（`docs/audit/remaining-geospoof.md`）

| 行 | 判定 | 负责包 | 行 | 判定 | 负责包 |
|---|---|---|---|---|---|
| 1.1–1.6 | 已有 | —（1.2 文案差异见 D3 风险，非阻塞） | 1.7 | 部分 | **B3**（可选：`preserveGeolocationPrompt` 开关，P2） |
| 1.8–1.9 | 已有 | — | | | |
| 2.1–2.2 | 已有 | — | 2.3 | 已有（偏差） | **D2**（IANA 查表替换） |
| 2.4 | 部分 | **D2** | 2.5 | 部分 | **D2** |
| 2.6 | 部分 | **D2**（真实地区名） | 2.7 | 已有 | — |
| 2.8 | 缺失 | **D2** | 2.9 | 已有（未真机对拍） | **verifier t12**（E2E 真 Chromium 对拍 F1–F8，非新功能） |
| 3.1 | 部分 | **D2**（Temporal 用真实 id） | 3.2–3.3 | 已有 | — |
| 4.1 | 部分 | **D2**（timeZone id 注入/回退不静默） | 4.2–4.5 | 已有 | — |
| 5.1 | 部分 | **B3**（候选/错误提示）+**E**（不支持降级告知契约） | 5.2 | 已有 | — |
| 5.3 | 部分 | **E**（`geospoof-locale-map.js` 细化：优先 IANA→locale 映射，保留偏移兜底；文件属 geo-inject，由 **D 包**执行或交 geo-scope 读；定 **D2** 附带） | 5.4 | 部分 | **E**（Accept-Language match）+**F1**（DNR 规则由后台） |
| 5.5 | 部分（未核对） | **E** | 5.6 / 14.4 | 部分 | **C4** + **B3**（`data-i18n`） |
| 6.1 | 已有（需确认 data: 嵌套） | **D 测试确认**（追加 `test/geospoof_worker.cjs`） | 6.2 | 已有 | — |
| 6.3 | 部分 | **B3**（限制文案）+ **§4 记不适用** | 6.4–6.6 | 已有 | — |
| 7.1 | 部分/设计取舍 | **D3**（getStats 全类脱敏）+**F1**（`chrome.privacy` 策略）+**B3**（限制文案） | 7.2 | 已有 | — |
| 7.3 | 部分（缺陷） | **D3** + **E**（`isActive` 纳入 webrtcEnabled） | | | |
| 8.1–8.4 | 已有（8.3 仅合成测试） | **verifier** 真机对拍；8.4 CSP 限制入限制文案 | 8.5 | 部分 | **D3** |
| 8.6–8.9 | 已有 | 8.9 文档提示入 **B3** | | | |
| 9.1–9.4 | 已有 | —（9.3 `geoSpoofTopUrl` 已由复核确认存在） | 9.5 | 部分 | **E**（+F1 后台转发的 5 行） |
| 9.6 | 部分 | **E** | 9.7 | 部分 | **B3**（P1：校验/告警文案与输入）；草稿/建议/当前站点卡为 **P2 可选，不阻塞**（在 B3 任务输出中标注未做） |
| 10.1 | 已有 | —（站点 tz 由 D2/E 生效，见 10.4） | 10.2 | 部分 | **E**（输入就绪） |
| 10.3 | 部分 | **E** + **B3**（默认值） | 10.4 | 部分 | **D2** + **E** |
| 10.5 | 部分 | **B3 可选 P2**（当前站点卡）；不阻塞 | 10.6–10.7 | 已有 | — |
| 11.1 | 已有 | — | 11.2 | 部分 | **D1**（页内节拍）+**F1**（后台 alarm/广播） |
| 11.3 | 部分 | **B3**（三态 UI）+**A1**（后端 `accuracySetting` 若缺） | 11.4 | 缺失 | **D1**（页面/消息）+**F1**（tabs 广播）+**E**（onMessage） |
| 11.5 | 已有（内核） | —（UI 展示见 B3） | | | |
| 12.1–12.3 | 已有 | — | 12.4 | 部分 | **D2**（vpn 写入 IANA/偏移）+**F1**（写后广播） |
| 12.5 | 部分（文案） | **B3**（隐私清单改口） | | | |
| 13.1 | 已有 | — | 13.2 | 部分 | **B3**（清单重写/动态） |
| 13.3 | 部分 | **B3**（限制重写） | 13.4 | 部分 | **B3**（文档明确徽章仅背景色，不新增状态机）→ P2 不阻塞 |
| 13.5 | 不适用 | §4 | 13.6 | 不适用/限制 | §4 + **B3** |
| 13.7 | 部分（可选加固） | §4 P2 可选；**F1** 复核 debugger 不动 | 13.8 | 不适用 | §4 |
| 14.1 | 部分 | **B3** | 14.2 | 已有 | —（文案归 C4） |
| 14.3 | 部分 | **D1/E**（热更新即最好反馈）+**B3**（保存后刷新提示文案） | 14.4 | 部分 | **B3** + **C4** |
| F1–F8（§0.1） | 见对应行 | F1→D1/E/F1；F2→B3；F3→D1；F4→D2；F5→E；F6→B3；F7→B3；F8→**不新增 GeoSpoof 弹窗**（记设计取舍：GeoSpoof 面板在选项页位置/信号，B3 保证可达；弹窗保持 ZeroOmega 站点管理，记为可接受差异） | | | |

### 5.3 未归属项自检

- `缺失` 行清单（ZO：1.3、1.4、1.5、1.8、2.3、3.5、4.5、5.4、7.1、7.2、7.3、§9 远端IP…、§9 列过滤…、§12 `-exportLegacyRuleList`；GEO：2.8、11.4、F1/F2/F3/F4/F5）——**全部有包**（A0、B0、A1、B1、B2、B3、C1、C2、D1、D2、E、F1）。
- `部分` 行（其余全部）——在 5.1/5.2 表中逐行有包或标「P2 可选不阻塞」（9.7 草稿/建议、10.5、13.4、13.7、1.7）并在 §6 风险登记。
- 不在任何包：N/A 行（§4）与已有行。

## 6. 风险登记与验收总表

| 风险 | 影响包 | 缓解 |
|---|---|---|
| `ui/options.*` 被多包同波修改导致冲突/回退 | B0/B1/B2/B3（同 zo-ui 单人顺序无冲突）；geospoof 面板亦归 zo-ui | 波次锁：B 包在 A0 之后由 zo-ui 顺序提交；其他包不改 options |
| `options.coffee` 已有断言与新语义（deleteProfile 拒绝）冲突 | A1 | zo-api 在输出里逐条列出被改断言的旧/新语义；verifier 复核；不删除仅改写为正确语义 |
| 热更新消息协议三端（D1 页面/E 内容脚本/F1 后台）不同步 | D1/E/F1 | 协议固定为 `{method:'geoSpoofUpdate', items:{geoSpoof, signalSpoof, geospoofPrecision}}`；三包各自 stub 测试对齐字段名；verifier 集成时以 E2E `geo-precision-flow.js` 双标签页验证 |
| IANA 时区 Intl 在不同语言环境输出差异（长名） | D2 | 测试用 `en-US`/`zh-CN` 固定 locale；只断言包含关键子串；不可用 ICU 时回退偏移 |
| `eval` 在 CSP iframe 被禁 | D3 | 已有 content script all_frames 兜底；写入限制 |
| builtin storage.sync 真机不可自动化 | B2 | UT 只验证参数链；E2E 不依赖真实 storage.sync |
| 站点组数据/外链下载依赖网络 | E | 测试 stub fetch/回包；构建验证 require 路径；失败保留旧缓存（已有） |
| `build.js` 打包后 `require('../../../../ui/…')` 路径解析 | F1/E | chrome-core 构建后运行 `node build/validate.js chrome` 并烟测 `background` 加载（E2E `fresh-install.js`） |
| i18n 口径（13 语言空字典 vs 全量）与时间 | C4 | 本计划要求口径①至少；②为可选扩展；`test/i18n.cjs` 断言与口径一致 |
| 改动使既有 43 个测试文件失败 | 全部 | 每包先跑相关旧测试再改；verifier t12 合并后全量 |

**总验收（verifier t12/t13）**：`npm test` 全绿（含新测试）→ `npm run build` → `npm run verify` → `npm run build:chrome` → `npm run verify:chrome` → 各 `e2e:*` 脚本（至少 `spoof-flow`、`geo-precision-flow`（含双标签页换点）、`geospoof-sites`（含组令牌）、`geoprecision`、`rulelist-flow`、`popup-profile-switch`、`popup-scroll`、`badge-flow`、`fresh-install`）→ `npm run package:chrome` → 检查 `ZeroOmega-Chrome-Mobile.zip` 内容（`dist-chrome/` 含新增 `geospoof-tz.js`、sitegroups/listformats 等、manifest `privacy`/`debugger`）→ 提交并按团队流程推送。E2E 在无真 Chrome/无网络环境失败的项目要单独标注为「环境限制」并附日志，不得以静态检查冒充通过。

## 7. 与审计文档的对应与变更记录

- 本文件为 t3 `plan-merge` 交付物，只读引用 `docs/audit/remaining-zeroomega.md`、`docs/audit/remaining-geospoof.md`。
- 与审计建议的差异（细化，不推翻）：ZO W1/W2/W3 合并为 A0+B0 主目标；W4–W9 分配到 A1/B/C/F 各包；GEO G1→D1/F1/E、G2→B3、G3→D2、G4→E/D3/F1、G5→D3、G6→E/F1、G7→B3、G8→C4（不新增 GeoSpoof 弹窗，记取舍）。
- 「实现者任务说明」的入口：每位实现者只需读本文件 §1（自己的独占文件）、§3 中自己负责的包、（可选）§5 中自己包的审计行。
