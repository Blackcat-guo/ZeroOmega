# ZeroOmega × GeoSpoof 统一功能清单与分阶段开发方案

> **基线**：合并版 HEAD `a7898ec76bc1bbd19c8abadec75637c5bf7d5350`；上游参考 ZeroOmega（本仓库 `src/` 原版内核）与 GeoSpoof v2.3.0。
> **性质**：**本轮只交付方案，不实施任何功能、不改任何源码、不改任何配置**。仅当用户在 §9 决策清单中勾选确认后，才按所选阶段进入实施。
> **证据级别（静态审计）**：`node_modules` 未安装、`dist-chrome/` 不存在；`npm test`、`npm run build:chrome`、`npm run verify:chrome`、`tools/e2e/*` **均未运行**。T1/T2/T3/T6/T7 全部结论为源码静态证据；本方案凡涉及运行时的承诺（「应/可通过」）均注明**待实现后由测试 / E2E 验证**，不写作已实测。
> **输入**：`docs/audit/` 五份审计 / 矩阵文档（见 §0.2）。本文件不重新审计，只汇总、排期、给出验收与决策点。

## 0. 阅读指南

### 0.1 标签与口径

| 标签 / 记号 | 含义 |
|---|---|
| **已有** | 源码路径完整、无已知静态阻断（**不等于**运行时验证通过） |
| **部分** | 有实现但缺覆盖面或 UI 入口（待办） |
| **缺失** | 未实现，或仅有上游词条级意图（待办） |
| **不适用** | 平台边界 / 上游自身未启用 / 文档项，见 §8 |
| **S / M / L** | S ≤0.5 天（单文件局部）／M 1–3 天（跨 2–3 文件 + 测试）／L ≥4 天（新模块或需新权限/外部服务） |
| 风险标记 | `🔒权限` 需新增 manifest 权限｜`🌐联网` 需外部服务｜`⚠️回归` 触及既有通过路径｜`📐规范` 需按平台语义精确实现｜`🧪验证` 现有测试不足｜`🖥️引擎` 引擎专属 |
| 编号 | `ZO-` = ZeroOmega 域（沿用 t6 行号）；`GEO-` = GeoSpoof 域（沿用 t7 行号）；正文中不加前缀的 §x.y 仅在所属域内引用 |

### 0.2 证据索引（`docs/audit/`）

| 文档 | 任务 | 内容与规模 | 在本文件中的用途 |
|---|---|---|---|
| `docs/audit/zeroomega.md` | T1 上游审计（ZeroOmega） | 7 类型 + 3 别名、12 条件、14 个 `-` 键、23 设置组、25/16/7 词条、12 项 Chrome 不适用、27 语言 381 msgid | 原版功能规模来源 |
| `docs/audit/geospoof.md` | T2 上游审计（GeoSpoof v2.3.0） | 130 文件 / 39,450 行；29 / 29 / 34 / 33 模块；29 顶层 Settings 字段；S1–S7、G1–G3、P1–P9；13 × 314 键 | 原版功能规模来源 |
| `docs/audit/fork-inventory.md` | T3 合并版盘点 | 8 pane、51 选项控件、6 popup 控件、options.coffee 73 成员、注入 API 38、120 个 `it`、58 个 `check` | 合并版现状与验证基线 |
| `docs/audit/gap-matrix-zeroomega.md` | T6 ZeroOmega 域差距矩阵（479 行） | **200** 功能行；待办 102（S 54 / M 29 / L 4 / 未标量级 15）；§9 平台边界 12 条 | §2 / §5 / §6 / §7 / §8 的逐行依据 |
| `docs/audit/gap-matrix-geospoof.md` | T7 GeoSpoof 域差距矩阵（639 行） | **212** 功能行 + 7 行 G13 常量；待办 185（S 96 / M 73 / L 16）；§8 不适用清单 | §3 / §5 / §6 / §7 / §8 的逐行依据 |

## 1. 摘要

### 1.1 两类原版的功能规模

| 维度 | ZeroOmega 原版 | GeoSpoof 原版（v2.3.0 实测） |
|---|---|---|
| 核心对象 | **7** 种 profile（System / Direct / Fixed / Switch / Pac / RuleList / Virtual）+ **3** 兼容别名 | **29** 个顶层 Settings 字段；4 视图 + 子屏；badge **4** 个视觉态 |
| 条件 / 语法 | **12** 种条件类型 | scopeMode **3** 态、pattern 语法（端口 / scheme / 路径 / IDN）、6 级优先级、site groups **1,555** 组、list **4** 格式 |
| 选项 / 设置 | **14** 个 `-` 选项键；**23** 个 `options_group_*` 设置组 + **3** tab | 模块：background **29** / content+injected **29**（2+27）/ popup **34** / shared **33** + 1 json（130 文件、39,450 行） |
| 注入 / 拦截面 | PAC（`profilePacKey` 含站点规则）+ DNR 仅改 `Accept-Language`（规则 id 9001） | 合并版注入 **38** 项（36 有效 + 2 占位）；上游 27 个 injected 模块 9,511 行 |
| 交互面 | **25** 条 `popup_*`、**16** 条 `browserAction_*`、**7** 条 `contextMenu_*`（9 个实际菜单项）、**1** 条快捷键 `Alt+Shift+O` | 四视图（main / filters / details / settings）、搜索 / 收藏 / 坐标粘贴 / 每站点位置编辑器；测试链接 **1** 条（以源码为准） |
| 同步 / 外部 | **3** 套同步后端（Gist / WebDAV / 内置 `storage.sync`）+ 导入导出 / 备份 | VPN 同步（IP echo 4 端点 + geo 4 服务 + geo-tz）；Nominatim；site groups / list link |
| 本地化 | **27** 个语言目录 / en_US **381** msgid | **13** 语言 × **314** 键（314/314 覆盖） |
| 平台边界 | **12** 项 Chrome 不支持 / 降级（t6 改判其中 1 项为可补缺口：9-11） | 不适用清单 **28** 行：Safari **S1–S7**、iOS **G1–G3**、引擎归类 **8.3.1–8.3.9**、Pro 判定 **P1–P9** |

### 1.2 合并版当前覆盖率（t6 / t7 精确计数）

| 域 | 功能行 | 已有 | 部分 | 缺失 | 不适用 | 待办 | S / M / L |
|---|---|---|---|---|---|---|---|
| ZeroOmega | **200** | **91**（45.5%） | **42**（21.0%） | **59**（29.5%） | **8**（4.0%） | **102** | 54 / 29 / 4（另未标量级 15） |
| GeoSpoof | **212** | **17**（8.0%） | **49**（23.1%） | **136**（64.2%） | **10**（4.7%） | **185** | 96 / 73 / 16 |
| **合计** | **412** | **108**（26.2%） | **91**（22.1%） | **195**（47.3%） | **18**（4.4%） | **287** | 150 / 102 / 20 |

> **计数口径说明（可逐行核对）**
> ① 「功能行」= t6 200 行 + t7 212 行。t7 另有 §5.3 的 **7 行 G13 常量**（无状态 token，作为验收依据，不计入 212）；本文件 §3 仍逐行列出这 7 行。
> ② ZeroOmega「待办 102」按 t6 §10.2 / §10.3 公布口径（= S 54 + M 29 + L 4 + 未标量级 15）。按状态列逐行相加为 部分 42 + 缺失 59 = **101 行**，与 102 相差 1，属 t6 汇总行自身口径差。本方案 §5–§8 的排期与覆盖以**逐行**为准：ZeroOmega 101 + GeoSpoof 185 = **286 个待办行**；对外仍引用 t6 公布的 102 与合计 287。
> ③ t7 §9.1 的 §5 小计把 7 行常量并入 26（分节相加 219 行）；逐行状态解析为 212 状态行 + 7 常量行 = 219 个表格行，与 t7 头部「212 功能行」及 17 + 49 + 136 + 10 = 212 一致。
> ④ 「已有」含 **8 行「已有（实现）/ 缺失（UI）」**（t6 的 6.1.1、6.1.2、6.1.8、6.2.1、6.2.2、6.2.3、6.3.3、6.3.4：Gist / WebDAV / 同步重置 / 订阅定时 / 立即更新 / 请求头 / PAC 导出 / 规则列表导出）。其后台实现完整、仅缺 UI 入口，按 t6 口径计入已有、不列入待办；本方案把它们的 UI 入口随对应包（P2-ZO-01、P3-ZO-01、P3-ZO-02）一并补齐并注明「矩阵计已有」。

### 1.3 关键结论（决策者先读）

1. **ZeroOmega 域**：代理内核、条件、同步后端、认证、外部 API 的后台实现基本完整；缺口集中在**本仓库自建 UI 的入口**——Pac / RuleList / Virtual 三种 profile 无 UI、订阅与同步无 UI、网络监控页 / 临时规则页缺失、auth 无输入框、按协议分设缺失、导入导出不完整（不恢复 `-` 键与 profiles）、i18n 仅词条未用。
2. **GeoSpoof 域**：已有 17 行只是基础子集（`getTimezoneOffset`、本地 getter、`Intl.DateTimeFormat`、`navigator.language`、`toString` 掩码、scope 三态、基础每站点位置、注入幂等、`options_ui` 等）；缺失 136 行集中在反指纹形状保真、Date 构造与格式化、WebRTC 双层、Worker relay、debugger 引擎级、VPN 同步、精度随机化、site groups / list、搜索收藏、badge 4 态、本地化与四视图。
3. **新增权限只有 3 项**（全部属 GeoSpoof 域）：`debugger`（required）、`webNavigation`（optional）、`idle`；ZeroOmega 域 **0** 项。外部服务：ZeroOmega 3 类（Gist / WebDAV / 订阅源），GeoSpoof 6 类（Nominatim / IP echo 4 端点 / geo 4 服务 / geo-tz 分片 / site-groups 指针 / list link 主机）。
4. **Pro 判定（口径 G2）**：GeoSpoof 的 P1–P7 能力在 Chrome 原版中**免费可用**，只在 `__SAFARI__` 编译门内被 gating；合并版凡标「部分/缺失」都是实现差距，**不是「原版需付费」**。P8（GPS 设备级）与 P9（Pro 提示 UI）不适用（见 §8）。
5. **验证基线（静态列举，未运行）**：`npm test` **120** 个 `it`（10 文件）；`npm run verify:chrome` **71** 项检查；E2E **58** 个 `check`（`run` 16 / `setup-flow` 13 / `spoof-flow` 15 / `fresh-install` 5 / `geospoof-sites` 8 / `popup-scroll` 1 / `shots` 0）+ 弹窗滚动 / 截图脚本。任何阶段只**追加**断言、不删改既有断言；新增页面或权限会使 `verify:chrome` 计数上移，须在该阶段验收中明示新基线。

### 1.4 本方案硬约束（各阶段验收均须满足）

- **Chrome 优先**：唯一交付目标 `manifest-chrome.json`；Firefox 实现保留但不构建、不验证。
- **苹果风格 UI + 左侧导航**：沿用现有 8 pane 左栏（general / servers / rules / switch / location / signals / backup / about）；新功能优先落现有 pane，不重排导航、不引入框架或新构建依赖。
- **性能预算**：不新增常驻定时器（只用 `chrome.alarms` 一次性 / 周期闹钟与事件驱动）；content script 每文档单次注入（沿用 `data-zeroomega-geo-injected` 幂等）；不无谓唤醒 SW（`geospoof-content.js` 直接读 `storage.local` 不经消息；新增的注入回执只在 `geoOn && inScope` 时发一次）；代理匹配保持既有缓存（`compiledPatternCache` 只新增缓存，不新增轮询）。
- **不做 v2rayNG / v2rayN 专用预设**（现有 E2E「界面已移除 v2rayNG 预设」保持）。
- **不破坏现有验证**：`npm test` 120、`verify:chrome` 71、E2E 16 / 13 / 5 / 15 / 8 与弹窗滚动；每阶段独立可验证（可按项勾选、可分阶段落地）。
- **可逆**：凡触及 `chrome.storage`、同步远端或 `proxy.settings` 的项，验收中须写恢复路径与二次确认；未经确认不删除既有数据。

## 2. 完整功能清单（上）：ZeroOmega 域（t6 的 200 行全覆盖）

> 逐行对应 `docs/audit/gap-matrix-zeroomega.md` §1–§8 的编号与状态；`已有` 为静态证据（未实测）。每个小节标题后为 t6 的计数（已有 / 部分 / 缺失 / 不适用）。t6 §6.4 的 4 条为索引（指向正文 1.8-①、1.8-③、1.3-①、6.3.2），不重复列行；t6 §9 的 12 条平台边界见 §8。

### ZO §1 代理内核（22 行；已有 6 / 部分 6 / 缺失 8 / 不适用 2）
- **1.1** `SystemProfile` 交还系统 — **已有**｜**1.2** `DirectProfile` 全部直连 — **已有**｜**1.3** `FixedProfile` 单端点（scheme/host/port）— **已有**｜**1.3-①** `FixedProfile` 的 `https` scheme 在 UI 缺失 — **部分**
- **1.4** 按协议分设 `proxyForHttp/Https/Ftp` — **缺失**｜**1.5** `FixedProfile.proxyDNS`（SOCKS 远程 DNS）— **不适用**（Chrome 无 `proxyDNS` API）｜**1.6** `FixedProfile.auth` 按协议凭据 + `all` 兜底 — **缺失**
- **1.7** `FixedProfile.bypassList` — **已有**｜**1.8** `SwitchProfile` 条件规则链 + `defaultProfileName` — **部分**｜**1.8-①** 自动切换规则无编辑入口（只能增/删）— **部分**｜**1.8-②** 无法新建 `SwitchProfile` — **部分**｜**1.8-③** 站点规则单条 `subresource` 无 UI 入口 — **部分**
- **1.9** `PacProfile`（远程 PAC URL / 手写脚本）— **缺失**（UI）｜**1.10** `RuleListProfile`（订阅三种文本格式）— **缺失**（UI）｜**1.11** `VirtualProfile`（target + 可选 rules）— **缺失**（UI）
- **1.12** 别名 `AutoDetectProfile`（WPAD）— **不适用**（仅外部配置反解）｜**1.13** 别名 `SwitchyRuleListProfile` — **缺失**｜**1.14** 别名 `AutoProxyRuleListProfile` — **缺失**｜**1.15** 内置 profile 与默认 profile — **已有**
- **1.16** 通用字段（`color` 无 UI 选择器）— **部分**｜**1.17** `renameProfile` / `replaceRef` — **缺失**（UI）｜**1.18** profile 删除（含连带清理）— **已有**【二创】

### ZO §2 条件类型（14 行；已有 8 / 部分 3 / 缺失 3）
- **2.1** `TrueCondition` 恒真 — **缺失**（UI 白名单不含）｜**2.2** `FalseCondition` 恒假 — **缺失**（UI）｜**2.3** `UrlRegexCondition` — **已有**｜**2.4** `UrlWildcardCondition`（`\|` 多模式，UI 未提示）— **部分**
- **2.5** `HostRegexCondition` — **已有**｜**2.6** `HostWildcardCondition`（`**.` 与 `.x` 未暴露）— **部分**｜**2.7** `BypassCondition`（UI 无语法校验）— **部分**｜**2.8** `KeywordCondition` — **已有**
- **2.9** `IpCondition`（v4/v6）— **已有**｜**2.10** `HostLevelsCondition` — **已有**｜**2.11** `WeekdayCondition` — **已有**｜**2.12** `TimeCondition` — **已有**｜**2.13** 条件文本互转（`Conditions.str/fromStr`）— **已有**｜**2.14** 条件帮助文案（`condition_help_*` 10 条）— **缺失**（UI）

### ZO §3.1 `-` 前缀选项键（14 行；已有 8 / 缺失 6）
- **3.1.1** `-enableQuickSwitch` — **已有**（无 UI）｜**3.1.2** `-refreshOnProfileChange` — **已有**｜**3.1.3** `-startupProfileName` — **已有**｜**3.1.4** `-quickSwitchProfiles` — **缺失**（UI）
- **3.1.5** `-revertProxyChanges` — **缺失**（UI）｜**3.1.6** `-confirmDeletion` — **缺失**（UI；上游亦无消费点）｜**3.1.7** `-showInspectMenu` — **已有**（部分；UI 无控件）｜**3.1.8** `-addConditionsToBottom` — **已有**（无 UI）
- **3.1.9** `-showResultProfileOnActionBadgeText` — **已有**｜**3.1.10** `-showExternalProfile` — **缺失**（UI）｜**3.1.11** `-downloadInterval` — **缺失**（UI）｜**3.1.12** `-builtinProfiles` — **已有**（无 UI）｜**3.1.13** `-customCss` — **缺失**（UI）｜**3.1.14** `-monitorWebRequests` — **已有**（无 UI）

### ZO §3.2 设置组 `options_group_*`（24 行 = 23 组 + 1 tab；已有 1 / 部分 7 / 缺失 16）
- **3.2.1** `miscOptions` — **部分**｜**3.2.2** `keyboardShortcut` — **缺失**｜**3.2.3** `switchOptions` — **部分**｜**3.2.4** `proxyChanges` — **缺失**｜**3.2.5** `conflicts` — **缺失**｜**3.2.6** `networkRequests` — **部分**
- **3.2.7** `importExportProfile` — **缺失**｜**3.2.8** `importExportSettings` — **部分**｜**3.2.9** `syncing` — **缺失**｜**3.2.10** `proxyServers` — **部分**｜**3.2.11** `bypassList` — **部分**｜**3.2.12** `pacUrl` — **缺失**｜**3.2.13** `pacScript` — **缺失**
- **3.2.14** `virtualProfile` — **缺失**｜**3.2.15** `virtualProfileReplace` — **缺失**｜**3.2.16** `ruleListConfig` — **缺失**｜**3.2.17** `ruleListResult` — **缺失**｜**3.2.18** `ruleListUrl` — **缺失**｜**3.2.19** `ruleListHeaders` — **缺失**｜**3.2.20** `ruleListText` — **缺失**
- **3.2.21** `switchRules`（表格 + 加/克隆/删）— **部分**｜**3.2.22** `conditionHelp` — **缺失**｜**3.2.23** `attachProfile`（附加到当前 profile）— **缺失**｜**3.2.T** 3 个设置页 tab — **已有**（由 8 pane 侧栏等价覆盖）

### ZO §4.1 `popup_*` 词条（25 行；已有 2 / 部分 11 / 缺失 12）
- **4.1.1** `popup_title` — **已有**｜**4.1.2** `popup_addCondition` — **缺失**｜**4.1.3** `popup_addConditionTo` — **缺失**｜**4.1.4** `popup_requestErrorHeading` — **缺失**｜**4.1.5** `popup_requestErrorCount` — **部分**｜**4.1.6** `popup_requestErrorWarning` — **缺失**
- **4.1.7** `popup_requestErrorWarningHelp` — **缺失**｜**4.1.8** `popup_requestErrorAddCondition` — **缺失**｜**4.1.9** `popup_requestErrorCannotAddCondition` — **部分**｜**4.1.10** `popup_externalProfile` — **缺失**｜**4.1.11** `popup_externalProfileName` — **缺失**
- **4.1.12** `popup_proxyNotControllable_app` — **部分**｜**4.1.13** `..._policy` — **部分**｜**4.1.14** `..._disabled` — **部分**｜**4.1.15** `..._upgrade` — **部分**｜**4.1.16** `..._unknown` — **部分**（五条均为：数据已写 state、popup 不展示）
- **4.1.17** `popup_proxyNotControllableDetails` — **缺失**｜**4.1.18** `..._Details_upgrade` — **缺失**｜**4.1.19** `popup_proxyNotControllableManage` — **缺失**｜**4.1.20** `popup_configureMonitorWebRequests` — **缺失**｜**4.1.21** `popup_errorLog` — **部分**
- **4.1.22** `popup_reportIssues` — **部分**｜**4.1.23** `popup_issueTemplate` — **部分**｜**4.1.24** `popup_reload` — **部分**｜**4.1.25** `popup_showOptions` — **已有**

> 合并版弹窗为二创 `ui/popup.html`（6 控件：本站点 host/path、`#profile`、`#cover-subdomain`、`#paths`、`#add`、规则列表；另有 `#unsupported`），不在上游 25 词条内，不重复计量。

### ZO §4.2 `browserAction_*` 词条（16 行；已有 13 / 缺失 3）
- **4.2.1** `titleNormal` — **已有**｜**4.2.2** `titleWithResult` — **已有**｜**4.2.3** `titleInspect` — **已有**｜**4.2.4** `titleExternalProxy` — **已有**｜**4.2.5** `titleDownloadFail` — **缺失**（上游自身注释）｜**4.2.6** `titleNewerOptions` — **缺失**｜**4.2.7** `titleOptionError` — **缺失**
- **4.2.8** `directResult` — **已有**｜**4.2.9** `defaultRuleDetails` — **已有**｜**4.2.10** `attachedPrefix` — **已有**｜**4.2.11** `tempRulePrefix` — **已有**｜**4.2.12** `..._SystemProfile` — **已有**｜**4.2.13** `..._DirectProfile` — **已有**｜**4.2.14** `..._PacProfile` — **已有**｜**4.2.15** `..._SwitchProfile` — **已有**｜**4.2.16** `..._RuleListProfile` — **已有**
- 角标体系（非独立词条，均已有）：结果色 + 当前色合成图标、结果 profile 名 4 字符、内置 `direct/system` 角标文本、逐标签错误计数、检查态 `#`、代理不可控 `=` / `?` / `X`。

### ZO §4.3 右键菜单 / 快捷键（12 行；已有 5 / 部分 5 / 缺失 1 / 不适用 1）
- **4.3.1** `contextMenu_inspectPage` — **不适用**（上游代码被注释，自身未启用）｜**4.3.2** `inspectFrame` — **部分**（代码在、菜单项未创建）｜**4.3.3** `inspectLink` — **部分**｜**4.3.4** `inspectElement` — **部分**
- **4.3.5** `enableQuickSwitch` — **已有**｜**4.3.6** `networkMonitor` — **部分**（目标页不存在）｜**4.3.7** `tempRulesManager` — **部分**（目标页不存在）｜**4.3.8** 反馈问题（复用 `reportIssues`）— **已有**｜**4.3.9** 重载扩展（复用 `reload`）— **已有**｜**4.3.10** 打开选项页（复用 `showOptions`）— **已有**
- **4.3.11** 快捷键 `_execute_action` = `Alt+Shift+O` — **已有**｜**4.3.12** 快捷键配置入口（打开 `chrome://extensions/shortcuts`）— **缺失**（UI）

### ZO §5 检查与监控（21 行；已有 13 / 部分 4 / 缺失 2 / 不适用 2）
- **5.1.1** 取 frame/link/src URL 并 `onInspect` — **已有**｜**5.1.2** 检查态写 `inspectUrl` + 标题 + 角标 `#` — **已有**｜**5.1.3** 再次检查同 URL 恢复默认 — **已有**｜**5.1.4** 开关 `-showInspectMenu` — **部分**｜**5.1.5** 独立 Inspect 子页 — **不适用**（上游即无）
- **5.2.1** 5 个 webRequest 监听 + `MAXREQUESTCACHE=1000` — **已有**｜**5.2.2** 按标签统计 ongoing/error/done + baseDomain 错误数 — **已有**｜**5.2.3** `network-inspect` 端口协议 — **已有**｜**5.2.4** `tabRequestInfo` 端口推送 — **已有**
- **5.2.5** 监控页 `popup/network/index.html` — **缺失**｜**5.2.6** 监控页入口（菜单 `?tabId=`）— **已有**（目标缺）｜**5.2.7** 开关 `-monitorWebRequests` — **部分**｜**5.2.8** 逐标签错误角标（橙 + 计数）— **已有**
- **5.3.1** `addTempRule`（加/删/切换）— **已有**｜**5.3.2** MV3 持久化 `chrome.storage.session` — **已有**｜**5.3.3** `getTempRules` 桥接 — **已有**｜**5.3.4** 临时规则前缀 — **已有**｜**5.3.5** 临时规则管理页 `popup/temp_rules/index.html` — **缺失**｜**5.3.6** 弹窗内临时规则入口 — **部分**
- **5.4.1** keepAlive 定时器 — **不适用**（合并版已主动移除，属有意偏离）｜**5.4.2** 顶层监听器常驻（onMessage/tabs/contextMenus/alarms）— **已有**

### ZO §6 同步与备份（23 行；已有 16 / 部分 4 / 缺失 3）
- **6.1.1** Gist 后端（`ZeroOmega.json`、`PATCH /gists/{id}`）— **已有**（实现）/ **缺失**（UI）｜**6.1.2** WebDAV 后端（MKCOL、commit 文件、Basic/Bearer、Digest 报错）— **已有**（实现）/ **缺失**（UI）｜**6.1.3** 内置 `storage.sync` 增强 — **已有**
- **6.1.4** 同步状态机（pristine/sync/conflict/disabled/unsupported）— **已有**｜**6.1.5** 同步节流与去抖（1000ms、10 次/分、5 分钟轮询、600ms）— **已有**｜**6.1.6** 冲突 UI — **缺失**｜**6.1.7** 同步不支持提示 — **缺失**｜**6.1.8** 重置同步存储（`resetOptionsSync`）— **已有**（实现）/ **缺失**（UI）｜**6.1.9** `transformValueForSync` — **已有**
- **6.2.1** 定时更新（`-downloadInterval` → `alarms`）— **已有**（实现）/ **缺失**（UI）｜**6.2.2** 立即更新 — **已有**（实现）/ **缺失**（UI）｜**6.2.3** 请求头 `headers[]` — **已有**（实现）/ **缺失**（UI）｜**6.2.4** 内容类型白名单 + HTML 拒绝 — **已有**｜**6.2.5** 去重与缓存（`sha256` + `lastUpdate`；PAC 缓存键含 revision 与站点规则）— **已有**｜**6.2.6** 错误分类 `profileDownloadError_*` — **已有**
- **6.3.1** 导出全部选项 JSON — **部分**【二创】（手写白名单，不含 `-` 键）｜**6.3.2** 导入全部选项 JSON — **部分**【二创】（不导入 profiles 与 `-` 键）｜**6.3.3** 导出 profile 为 PAC（`pacForProfile`）— **已有**（实现）/ **缺失**（UI）｜**6.3.4** 导出旧规则列表（`rule_list.compose`）— **已有**（实现）/ **缺失**（UI）
- **6.3.5** 本地备份 / 本地恢复 — **部分**（仅复制到剪贴板，无下载与文件导入）｜**6.3.6** 在线恢复 — **缺失**｜**6.3.7** 导入结果提示 — **部分**｜**6.3.8** 重置全部选项（`resetAllOptions`）— **已有**（UI 无入口）

### ZO §7 认证与外部（18 行；已有 13 / 缺失 3 / 不适用 2）
- **7.1.1** `onAuthRequired`（blocking）注册 + 清理 — **已有**｜**7.1.2** 按 `host:port` 凭据表、轮换、耗尽回退 `auth.all` — **已有**｜**7.1.3** 仅处理 `details.isProxy` — **已有**｜**7.1.4** UI：输入代理用户名/密码 — **缺失**｜**7.1.5** 认证风险提示 — **缺失**｜**7.1.6** `setProxyAuth` 调用链 — **已有**
- **7.2.1** profile 级 `proxyDNS` 布尔字段 — **不适用**（Chrome 无对应 API）｜**7.2.2** UI 开关 `options_proxy_proxyDNS` — **不适用**（Chrome）
- **7.3.1** `onConnectExternal` 监听 — **已有**｜**7.3.2** 白名单扩展 id + 权限等级 8/16/32 — **已有**｜**7.3.3** `getOptions` — **已有**｜**7.3.4** `disable`（切 system + 角标 `X`）— **已有**｜**7.3.5** `enable` — **已有**｜**7.3.6** 原因区分 `disabled` / `upgrade` — **已有**｜**7.3.7** 端口断开自动 `reenable` — **已有**｜**7.3.8** 与 `-revertProxyChanges` 联动 — **已有**｜**7.3.9** 未知 action 返回 `noSuchAction` — **已有**
- **7.4.1** SwitchySharp 集成（休眠）— **不适用**（上游调用点 `and false` 永久关闭）

### ZO §8 国际化（11 行；已有 5 / 部分 3 / 缺失 3）
- **8.1** 27 个语言目录 — **已有**｜**8.2** `en_US` 基准 381 msgid — **已有**｜**8.3** `default_locale: en` — **已有**｜**8.4** UI 界面文案本地化 — **缺失**（全部硬编码中文）｜**8.5** 词条前缀分布（`options_*` 272 等）— **部分**｜**8.6** 词条异常（缺 `condition_TrueCondition` 等）— **已有**（保留现状）
- **8.7** `about_*` 10 条 — **部分**｜**8.8** `dialog_*` 4 条 — **部分**｜**8.9** `inputClear_*` 2 条 — **缺失**｜**8.10** `ruleList_*` 6 条 + `ruleListFormat_*` 2 条 — **缺失**（无 UI）｜**8.11** 构建期 PO → `messages.json` — **已有**

## 3. 完整功能清单（下）：GeoSpoof 域（t7 的 212 功能行 + 7 行常量全覆盖）

> 逐行对应 `docs/audit/gap-matrix-geospoof.md` §1–§7 的编号与状态；`已有` 为静态证据（未实测）。每一小节标题后为 t7 的计数（已有 / 部分 / 缺失 / 不适用）。
> §5.3 的 7 行是 G13 验收常量（t7 中无状态 token、不计入 212），已逐行列出并标「（常量，不计入 212 状态行）」。t7 §8 的 28 行不适用清单（Safari S1–S7、iOS G1–G3、引擎归类 8.3.1–8.3.9、Pro 判定 P1–P9）见 §8。

### GEO §1 位置与时区（39 行；已有 7 / 部分 13 / 缺失 18 / 不适用 1）
**GEO §1.1 Geolocation（6 行；部分 2 / 缺失 4）**
- **1.1.1** `getCurrentPosition` 返回伪坐标（挂实例、普通对象字面量）— **部分**｜**1.1.2** `watchPosition`/`clearWatch`（固定 1s、无 brand 校验）— **部分**｜**1.1.3** Position/Coordinates 对象保真（零自有属性、WeakMap 槽）— **缺失**｜**1.1.4** `toJSON` 键序按 Blink/Gecko/WebKit — **缺失**｜**1.1.5** 坐标精度填充（≥6 位小数）— **缺失**｜**1.1.6** `preserveGeolocationPrompt`（先走原生权限弹窗）— **缺失**
**GEO §1.2 `permissions.query`（3 行；已有 1 / 部分 1 / 缺失 1）**
- **1.2.1** `{name:'geolocation'}` 返回 granted（字面量对象、无 `PermissionStatus.prototype` 链）— **部分**｜**1.2.2** 其他 name 透传原生 — **已有**｜**1.2.3** `preserveGeolocationPrompt` 时回报真实权限态 — **缺失**
**GEO §1.3 Date（9 行；已有 4 / 部分 3 / 缺失 2）**
- **1.3.1** `Date` 构造器替换（`new.target` 保真、多参按偏移差）— **缺失**｜**1.3.2** `Date.parse` 按伪时区调整（现原样返回、仅登记）— **部分**｜**1.3.3** `Date.now`/`Date.UTC` 透传但登记 `toString` 掩码 — **部分**｜**1.3.4** `getTimezoneOffset` 返回 `-off*60` — **已有**｜**1.3.5** 本地 getter 8 项 — **已有**｜**1.3.6** `getYear` — **已有**
- **1.3.7** 本地 setter 6 项（合并版覆盖 7 项含 `setMilliseconds`，超出上游）— **部分**｜**1.3.8** 格式化 6 项（`toString/toDateString/toTimeString/toLocale*`）— **缺失**｜**1.3.9** 不覆盖 `setUTC*`/`getUTC*`/`toISOString`/`toJSON` — **已有**（与上游一致的边界）
**GEO §1.4 sub-minute 历史偏移（2 行；缺失 2）**
- **1.4.1** 1888 年前 LMT 秒级偏移（如东京 +9:18:59）— **缺失**｜**1.4.2** `toString` 族对秒的处理（整分钟截断）— **缺失**
**GEO §1.5 Intl（5 行；已有 1 / 部分 3 / 缺失 1）**
- **1.5.1** `Intl.DateTimeFormat` 注入伪时区 — **已有**｜**1.5.2** `resolvedOptions()` 返回伪 timeZone/locale（事后改属性）— **部分**｜**1.5.3** 其余 8 构造器（合并版覆盖 7、缺 `DurationFormat`）— **部分**｜**1.5.4** `new.target` 保真（`Reflect.construct` + `mirrorConstructorShape`）— **缺失**｜**1.5.5** `Intl.*.supportedLocalesOf` 透传 — **部分**
**GEO §1.6 Temporal（3 行；部分 1 / 缺失 2）**
- **1.6.1** `Temporal.Now.instant` 伪装（现重绑原生、`fixedNow` 丢弃）— **部分**｜**1.6.2** `Now.timeZoneId`/`plainDateTimeISO`/`plainDateISO`/`plainTimeISO`/`zonedDateTimeISO` — **缺失**｜**1.6.3** `ZonedDateTime.prototype.offsetNanoseconds`/`offset` 透传 + 掩码 — **缺失**
**GEO §1.7 XSLT / EXSLT（1 行；缺失 1）**
- **1.7.1** `XSLTProcessor.prototype.transformToFragment`/`transformToDocument` 结果文本改写 — **缺失**
**GEO §1.8 `document.lastModified`（2 行；缺失 2）**
- **1.8.1** `Document.prototype.lastModified` getter 按伪时区重排 — **缺失**｜**1.8.2** Chromium 专项：OS 区 vs 引擎区偏差探测（`emulatedOsOffset`）— **缺失**
**GEO §1.9 iframe 补丁与 DOM 插入（4 行；已有 1 / 部分 1 / 缺失 2）**
- **1.9.1** iframe 内注入（`all_frames`；现为 false 完全不注入）— **部分**｜**1.9.2** DOM 插入包装（9 个入口 + MutationObserver）— **缺失**｜**1.9.3** 跨源 frame 自检（`isCrossOriginFrame`）— **缺失**｜**1.9.4** 注入幂等（`data-zeroomega-geo-injected`）— **已有**
**GEO §1.10 启动时序与冷启动（4 行；部分 2 / 缺失 1 / 不适用 1）**
- **1.10.1** 注入模块初始化顺序（上游 19 步，缺 error sanitizer 位次）— **部分**｜**1.10.2** Firefox `userScripts` Instant timezone protection — **不适用**（Firefox 专属）｜**1.10.3** 注入侧等待设置上限 `SETTINGS_WAIT_TIMEOUT=3000` — **部分**｜**1.10.4** 修订号防旧覆盖（`revision` 严格递增）— **缺失**

### GEO §2 信号伪装（47 行；已有 3 / 部分 14 / 缺失 27 / 不适用 3）
**GEO §2.1 Reported Language（15 行；已有 1 / 部分 6 / 缺失 6 / 不适用 2）**
- **2.1.1** 模式 `off`/`match`/`custom` 三态（只有布尔 + 自由文本，无 match）— **部分**｜**2.1.2** `custom` 标签校验（`canonicalizeTag` + `engineSupportsLocale`）— **部分**｜**2.1.3** `navigator.language`/`languages` — **已有**｜**2.1.4** 9 个 `Intl.*` 默认 locale（覆盖 8、缺 `DurationFormat`）— **部分**｜**2.1.5** `Intl.*.prototype.resolvedOptions()` 报伪 locale（仅补 `DateTimeFormat`）— **部分**｜**2.1.6** Accept-Language 质量值按引擎差异化（现固定 `;q=0.9`）— **部分**
- **2.1.7** `Number.prototype.toLocaleString` — **缺失**｜**2.1.8** `BigInt.prototype.toLocaleString` — **缺失**｜**2.1.9** `Array.prototype.toLocaleString` — **缺失**｜**2.1.10** `Date.prototype.toLocaleString/toLocaleDateString/toLocaleTimeString` — **缺失**｜**2.1.11** `String.prototype.localeCompare`（locales 在参数位 1）— **缺失**｜**2.1.12** `String.prototype.toLocaleUpperCase/toLocaleLowerCase` — **缺失**｜**2.1.13** Worker 内 locale（`WorkerNavigator.language` 仅此，缺 `languages`/`toLocale*`/`Intl`）— **部分**
- **2.1.14** 与 UI 语言（`uiLanguage`）区分 — **不适用**（属 UI 层，非注入能力）｜**2.1.15** 局限声明（不改字体/度量/`speechSynthesis`）— **不适用**（文档项）
**GEO §2.2 WebRTC（6 行；部分 2 / 缺失 4）**
- **2.2.1** 浏览器层 `privacy.network.webRTCIPHandlingPolicy` — **缺失**（Chrome 侧实为不适用，见 §8）｜**2.2.2** 内容脚本层 `RTCPeerConnection` 包装（forced relay，**未清空 `iceServers`**）— **部分**｜**2.2.3** `getStats()` 剥离 `local-candidate` 的 `address/ip/relatedAddress` — **缺失**｜**2.2.4** `webkitRTCPeerConnection` 别名同包装 — **缺失**｜**2.2.5** 开关懒读（每次构造/getStats 重读）— **部分**｜**2.2.6** iframe realm 内同样安装 — **缺失**
**GEO §2.3 Worker / SharedWorker / ServiceWorker（7 行；部分 4 / 缺失 2 / 不适用 1）**
- **2.3.1** `Worker` 构造包装（同步 XHR 拉源码、跨域回退原生）— **部分**｜**2.3.2** `SharedWorker` 构造包装 — **部分**｜**2.3.3** Worker 内 shim 覆盖面（仅 7 getter + `getTimezoneOffset` + `language`）— **部分**｜**2.3.4** Worker relay（设置到达前的早 worker 接住）— **缺失**｜**2.3.5** URL 型 worker 经 `webRequest.filterResponseData` 注入 — **不适用**（Firefox 专属）｜**2.3.6** `navigator.serviceWorker.register` announcer — **缺失**｜**2.3.7** 跨源 worker 判 pass 原样放行 — **部分**
**GEO §2.4 Engine-level Spoofing（7 行；已有 1 / 缺失 6）**
- **2.4.1** `chrome.debugger.attach` + `Emulation.setTimezoneOverride` — **缺失**｜**2.4.2** `Target.setAutoAttach` 覆盖跨源 iframe — **缺失**｜**2.4.3** `webNavigation` 早挂 + `onCommitted`/`onErrorOccurred` 重放 — **缺失**｜**2.4.4** 范围同步（per-tab scope 与 detach）— **缺失**｜**2.4.5** 注入回退（`engineReportsZone` 比对）— **缺失**｜**2.4.6** 通知条帮助 UI（`debuggerBannerHelp_*` + dismiss）— **缺失**｜**2.4.7** Geolocation 不走 CDP（刻意设计）— **已有**（对齐上游）
**GEO §2.5 Function masking 与反指纹（12 行；已有 1 / 部分 2 / 缺失 9）**
- **2.5.1** `Function.prototype.toString` 对被覆盖函数返回 `[native code]` — **已有**｜**2.5.2** 覆盖注册表（数组线性，上游 `Map` O(1)）— **部分**｜**2.5.3** 形状保真（`stripConstruct`：无 own `prototype`、无 `[[Construct]]`）— **缺失**｜**2.5.4** 构造器形状镜像（`mirrorConstructorShape`）— **缺失**｜**2.5.5** 访问器形状（`installScrubbedAccessor`）— **缺失**｜**2.5.6** 描述符 flags 同原生 — **部分**
- **2.5.7** strict `.caller`/`.arguments` 抛 `TypeError` — **缺失**｜**2.5.8** F1–F8 八项真浏览器对照修复 — **缺失**｜**2.5.9** 堆栈清洗（`stripExtensionFramesFromStack`）— **缺失**｜**2.5.10** 未捕获错误上报清洗（`installErrorReportSanitizerOn`）— **缺失**｜**2.5.11** `safe-random`（`crypto.getRandomValues` 捕获 + `randomUnit()`）— **缺失**｜**2.5.12** Geolocation/Position 零自有属性 + `Symbol.toStringTag` brand — **缺失**

### GEO §3 站点作用范围（38 行；已有 6 / 部分 10 / 缺失 22）
**GEO §3.1 scopeMode 三态（5 行；已有 3 / 部分 2）**
- **3.1.1** `all` — **已有**｜**3.1.2** `allowlist` — **已有**｜**3.1.3** `denylist` — **已有**｜**3.1.4** 判定依据为标签页顶层 URL、tab 内 frame 继承 — **部分**｜**3.1.5** 受限 URL 不注入（`chrome:`/`chrome-extension:`/受限域）— **部分**
**GEO §3.2 pattern 语法（12 行；已有 3 / 部分 3 / 缺失 6）**
- **3.2.1** `example.com`（域 + 全部子域）— **已有**｜**3.2.2** `*.example.com`（仅子域）— **已有**｜**3.2.3** `=mail.example.com`（精确地址）— **已有**｜**3.2.4** `*.ru`（通配 TLD 边界）— **部分**｜**3.2.5** `*`（任意主机，可配路径）— **缺失**｜**3.2.6** `:port` — **缺失**｜**3.2.7** scheme（缺省 http/https、`https://`、`*://`）— **缺失**｜**3.2.8** `/path`（`/app/*` 前缀、`/checkout` 精确）— **缺失**｜**3.2.9** IDN（NFC + tr46/punycode）— **缺失**｜**3.2.10** 规范化与长度上限（2048/253/63/端口）— **部分**｜**3.2.11** 不支持项显式拒绝（正则/标签内通配/query/hash/IPv6）— **部分**｜**3.2.12** 编译为 `URLPattern` 四组件 + `compiledPatternCache` — **缺失**
**GEO §3.3 site groups（v2fly geosite，7 行；缺失 7）**
- **3.3.1** 目录 1,555 个 v2fly list（`catalog.json` 1.93 MB）— **缺失**｜**3.3.2** 语法 `geosite:<name>[@<attr>]…` — **缺失**｜**3.3.3** 数据构建（`regexp:`/`keyword:` 丢弃计 `skipped`；`full:`→`=host`；`domain:`→域+子域）— **缺失**｜**3.3.4** 每周更新（10,080 分钟、指针 `cdn.geospoof.com/site-groups/v1/latest.json`）— **缺失**｜**3.3.5** 失败降级（保留最后可用副本、`missingUpstream`、`STORAGE_FULL`）— **缺失**｜**3.3.6** 热门置顶 22 项（`FEATURED_SITE_GROUPS`）— **缺失**｜**3.3.7** 站点组匹配（`matchesDomainList`）— **缺失**
**GEO §3.4 List from link（6 行；缺失 6）**
- **3.4.1** `list:https://…` / `https://…` 指向 `.txt/.list/.conf/.yaml/.yml`（仅 https、无凭据、≤2048）— **缺失**｜**3.4.2** 4 格式（plain / v2fly `domain:`+`full:` / Clash / mihomo `+.` / YAML `payload:`）— **缺失**｜**3.4.3** 上限 `MAX_LIST_ENTRIES=250_000`、`MAX_LINK_BYTES=10MB` — **缺失**｜**3.4.4** 非法条目跳过并计数 — **缺失**｜**3.4.5** 刷新失败保留旧副本 — **缺失**｜**3.4.6** 隐私（本机后台求值，页面只收「是否在范围」；下载不带 cookie）— **缺失**
**GEO §3.5 每站点位置的优先级规则（8 行；部分 5 / 缺失 3）**
- **3.5.1** 6 级特异性比较（typed > labels > hostKind > scheme > port；现为长度打分启发式）— **部分**｜**3.5.2** 平局决胜（`updatedAt` 大 → `id` 字典序小）— **缺失**｜**3.5.3** 只替换 location/timezone/locationName（现不覆盖 `label`/`locationName`）— **部分**｜**3.5.4** 解析顺序（总开关 → 受限 URL → Filters → 最具体 site location → 逐页变换）— **部分**｜**3.5.5** 覆盖范围：语言在 `match` 模式下随站点位置时区 — **缺失**｜**3.5.6** pattern 语法（无路径/无裸 `*`；每条 ≤10、全库 ≤50、跨条唯一）— **部分**｜**3.5.7** 决策来源为顶层 URL（含 prerender `sender-page-url.ts`）— **部分**｜**3.5.8** Filters 草稿（`storage.session` 单键、不进 Settings）— **缺失**

### GEO §4 VPN 同步（16 行；缺失 15 / 不适用 1）
- **4.1** 公网 IP 检测：4 端点顺序 failover（checkip.amazonaws.com → cloudflare trace → whatismyip.akamai.com → api.ipify.org；10s、no-store、omit）— **缺失**｜**4.2** IP 地理定位：4 服务 `Promise.any`（geojs/freeipapi/reallyfreegeoip/ipinfo；5s/服务、2 次重试、UA、夹取）— **缺失**｜**4.3** 三层结果缓存（session `ipGeo:{ip}` / local 30 天 TTL / `lastSyncedIp`；`forceRefresh`）— **缺失**｜**4.4** 并发控制（单 in-flight + `AbortController`）— **缺失**
- **4.5** 按端点限流（`EndpointCooldown` 每池、60s、独立 429/403 识别、兄弟继续、手动清冷却）— **缺失**｜**4.6** 重同步闸门 `triggerResyncCheck`（无 interval timer；debounce 1500 / 退出 / 熔断 60s / 稳态下限 10s / detectPublicIp / IP 同则止 / `SWITCH_SETTLE_MS=2500` 稳定守卫 / `syncVpnLocation(true)`+`handleSetLocation` / IP_BLOCKED 熔断）— **缺失**｜**4.7** 触发① proxy 变化（`proxy.settings.onChange` 只读观察，永不 `set`）— **缺失**｜**4.8** 触发② 活动（`tabs.onUpdated` loading + `idle.onStateChanged→active`）— **缺失**
- **4.9** 触发③ 生命周期（两个 watcher 顶层同步安装、幂等；启动同步在 `initialize()`）— **缺失**｜**4.10** 时区三级 hint（离线 `browser-geo-tz` 多边形 → `ianaHint` → 经度粗估 `Etc/GMT±N`）— **缺失**｜**4.11** 三条同步路径（启动自动 / 手动 `SYNC_VPN` / 自动 resync；统一 `handleSetLocation`）— **缺失**｜**4.12** 设置交互（手动设点 → `vpnSyncEnabled:false` 并清缓存；`DISABLE_VPN_SYNC` 清空）— **缺失**｜**4.13** 4 个错误码（`IP_DETECTION_FAILED`/`GEOLOCATION_FAILED`/`IP_BLOCKED`/`NETWORK`）— **缺失**｜**4.14** UI（`#pane-location` 开关 + Sync Now/Re-sync + 检测 IP 显示 + tooltip/aria）— **缺失**｜**4.15** 常量 `MIN_REQUEST_INTERVAL=2000` — **缺失**
- **4.16** 引擎差异（Firefox Android 无 proxy → no-op；Safari 无 proxy/idle 仅 tabs）— **不适用**（合并版只做 Chrome，三触发均可实现）

### GEO §5 精度与随机化（26 行 = 6 + 13 + 7 常量；部分 2 / 缺失 23 / 不适用 1）
**GEO §5.1 `accuracySetting` 三模式（6 行；部分 1 / 缺失 5）**
- **5.1.1** `auto`（Realistic，按设备类别：desktop 35–100 m / mobile 5–15 m）— **缺失**｜**5.1.2** `fixed`（固定米数，四舍五入并夹取 `[1,10000]`；现无夹取）— **部分**｜**5.1.3** `range`（`[min,max]` 无序归一，带内确定性取值）— **缺失**｜**5.1.4** 确定性派生（`xmur3(seed|qLat|qLon)` → `mulberry32` → `hash01`；`quantize` 按 `ACCURACY_GRID_DP=1`）— **缺失**｜**5.1.5** `accuracySeed`（每安装持久）— **缺失**｜**5.1.6** 送达链路（`accuracySetting`/`accuracySeed` 随 payload 下发）— **缺失**
**GEO §5.2 位置随机化 `locationPrecision`（13 行；部分 1 / 缺失 11 / 不适用 1）**
- **5.2.1** `exact`（默认，原样上报锚点 + `clampLatitude`/`wrapLongitude`）— **部分**｜**5.2.2** `approximate`（均匀圆盘 `distance=r·√u1`、`bearing=2π·u2`、双 salt、`EARTH_RADIUS_M=6_371_000`、cos(lat) 防极点）— **缺失**｜**5.2.3** 半径夹取 `[50, 50000]` m — **缺失**｜**5.2.4** 7 档距离 `[100, 200, 500, 1000, 2000, 5000, 10000]` m — **缺失**｜**5.2.5** 显示（metricDisplay + 英制 `IMPERIAL_DISPLAY` + `imperialLabelRule`）— **缺失**｜**5.2.6** 单位选择 `unitsForTimeZone`（`IMPERIAL_COUNTRIES=["US","LR","MM"]`，读真实系统时区）— **缺失**
- **5.2.7** 换点节奏 `precisionCadence` 四档（never 默认 / session / hour / day）— **缺失**｜**5.2.8** 周期种子 `periodSeed`（session 随机 uint32 id；hour/day 用 `bucket=floor((now−phase)/P)`）— **缺失**｜**5.2.9** `precision-rollover` 一次性闹钟 + `OVERDUE_GRACE_MS=120_000` — **缺失**｜**5.2.10** 换点推送（桶变且点会变 → 重读 + `broadcastSettingsToTabs`；payload 只含结果坐标）— **缺失**｜**5.2.11** 站点位置的点也随 cadence 移动 — **缺失**｜**5.2.12** `precisionSeed`（独立于 `accuracySeed`；0=未播种）— **缺失**｜**5.2.13** 已知限制（闹钟迟到、换点瞬间旧点、可多次采样平均等）— **不适用**（文档项）
**GEO §5.3 G13 验收常量（7 行；无状态 token、不计入 212）**
- **5.3.1** `MAX_FAVORITES = 50` — **缺失**（常量，不计入 212 状态行）｜**5.3.2** `MAX_SITE_LOCATIONS = 50` — **缺失**（常量，不计入 212 状态行）｜**5.3.3** `MAX_PATTERNS_PER_SITE_LOCATION = 10` — **缺失**（常量，不计入 212 状态行）｜**5.3.4** `DEFAULT_ACCURACY_M = 45`（现默认 10）— **缺失**（常量，不计入 212 状态行）｜**5.3.5** `ACCURACY_GRID_DP = 1` — **缺失**（常量，不计入 212 状态行）｜**5.3.6** 精度合法域 `[1, 10000]` 整数（现 `>=0`）— **缺失**（常量，不计入 212 状态行）｜**5.3.7** 半径夹取 `[50, 50000]` m — **缺失**（常量，不计入 212 状态行）

### GEO §6 搜索与收藏 / 每站点编辑器（22 行；已有 1 / 部分 4 / 缺失 17）
**GEO §6.1 城市搜索（Nominatim / OSM，5 行；缺失 5）**
- **6.1.1** 正向搜索 `nominatim.openstreetmap.org/search`（`q,format=json,limit=10,addressdetails=1`；UA；<3 字符返回 []）— **缺失**｜**6.1.2** 结果打分（city +10、type city +20、town +15…取前 5）— **缺失**｜**6.1.3** 超时与重试（5000ms、重试 2、`TIMEOUT`/`NETWORK`）— **缺失**｜**6.1.4** 反向地理编码（`/reverse`，4 位小数 `reverseGeo:` session 缓存）— **缺失**｜**6.1.5** 搜索 UI（真 `<button>`、键盘可达、`announce` 读屏）— **缺失**
**GEO §6.2 坐标输入与粘贴（4 行；已有 1 / 部分 1 / 缺失 2）**
- **6.2.1** 手工输入经纬度 + 校验文案 — **已有**｜**6.2.2** 粘贴解析 `parseCoordinates`（lat,lon / DMS / geohash / N·S·E·W）— **缺失**｜**6.2.3** `classifyCoordinatePaste` 三态（fill / error / passthrough）— **缺失**｜**6.2.4** `#coordsPasteHint` 提示 + `coords_invalidLat`/`coords_invalidLon` — **部分**
**GEO §6.3 收藏 favorites（6 行；缺失 6）**
- **6.3.1** `Favorite` 模型（id/lat/lng/city/country/displayName/label）— **缺失**｜**6.3.2** `SAVE_FAVORITE`/`REMOVE_FAVORITE`/`RENAME_FAVORITE` — **缺失**｜**6.3.3** 上限 50 + `AT_CAPACITY`/`STORAGE_ERROR` — **缺失**｜**6.3.4** 收藏 chip 行 + 星标按钮（`renderFavorites`/`buildChip`/`isFavorite`）— **缺失**｜**6.3.5** 内联重命名 + 删除确认 — **缺失**｜**6.3.6** 无障碍（8 个 `favorites_*` 键的 aria）— **缺失**
**GEO §6.4 每站点位置编辑器（7 行；部分 3 / 缺失 4）**
- **6.4.1** 列表屏（sectionTitle/sectionDesc/noLocations/add/countLocations/aria）— **部分**｜**6.4.2** 编辑器 Sites 多 chip（≤10；site groups / list token 可作一个 token）— **部分**｜**6.4.3** Location 字段（城市搜索或从收藏选 + `✕` 清空 + Save 校验）— **缺失**｜**6.4.4** 后台重校验 + 解析 IANA 时区（`TIMEZONE_UNAVAILABLE`）— **部分**｜**6.4.5** 错误码 8 种（`INVALID_PATTERN`/`PATTERN_IN_USE`/`AT_CAPACITY`/`TOO_MANY_PATTERNS`/`INVALID_LOCATION`/`TIMEZONE_UNAVAILABLE`/`STORAGE_ERROR`/`SUPERSEDED`）— **缺失**｜**6.4.6** Main 页站点提醒（`siteLocation_edit`/`useMain`/`hintVpn`/`reloadHint`）— **缺失**｜**6.4.7** 每行状态显示（`statusSite`/`notUsed`/`somePages`/`srcMain`/`srcSite`/`srcEntry`）— **缺失**

### GEO §7 界面与状态（31 行；已有 0 / 部分 6 / 缺失 21 / 不适用 4）
**GEO §7.1 四视图（7 行；部分 4 / 缺失 2 / 不适用 1）**
- **7.1.1** `main` 视图（Protection/Location 卡、VPN、搜索、警告）— **部分**（仅 Location/坐标最小子集）｜**7.1.2** `filters`（Sites）视图（本站点卡、Site rules 卡、Filters 屏、site groups 浏览、per-site 屏、编辑器）— **部分**｜**7.1.3** `details` 视图（8 组 71 项逐 API 覆盖状态）— **缺失**｜**7.1.4** `settings` 视图（What sites see / Advanced / General 三分组）— **部分**｜**7.1.5** 子屏（Filters 列表 / per-site / 每站点编辑器 / Randomize 子屏 / Onboarding / 评价 / vpnPromo / iosPromo）— **部分**｜**7.1.6** Settings 返回原 tab + `aria-current`/`hidden`/焦点同步（现无焦点管理）— **缺失**｜**7.1.7** 行样式 `.value-row`（镜像文本 + 透明覆盖 `<select>`）— **不适用**（纯视觉风格，标准 select 等价）
**GEO §7.2 Badge（8 行；缺失 8）**
- **7.2.1** `✓` 绿（生效：总开且该 tab 在范围内）— **缺失**｜**7.2.2** `•` 灰蓝（出范围）— **缺失**｜**7.2.3** 空灰（总关）— **缺失**｜**7.2.4** 橙 `!`（注入失败：`ALARM_DELAYS=[500,1500,3500]` ms 三次重试）— **缺失**｜**7.2.5** 「4 态 vs 现状」差异行（合并版 GeoSpoof 0 态，与既有 badge 冲突）— **缺失**｜**7.2.6** 每 tab 标题（`badge_titleSiteLocation` `"<place> on <host>"`，否则 extensionName）— **缺失**｜**7.2.7** 颜色从不作为唯一信号（配色 + 文字双编码）— **缺失**｜**7.2.8** 移动端无 action badge API 时特性探测并吞掉 rejection — **缺失**
**GEO §7.3 测试链接（4 行；缺失 2 / 不适用 2）**
- **7.3.1** `testLinks_verify` → `https://www.geospoof.com/verify`（**源码实测仅此 1 条**；USER_GUIDE 的 3 条与源码不符）— **缺失**｜**7.3.2** `support_needHelp` → `…/support` — **缺失**｜**7.3.3** `support_review` 评价弹窗（`review_modal_*` 6 键）— **不适用**（非 App Store 分发）｜**7.3.4** `data-localize-href` 按 UI locale 改写站点路径 — **不适用**（依赖 UI 本地化前提）
**GEO §7.4 General 设置（4 行；部分 1 / 缺失 3）**
- **7.4.1** `theme`（system/light/dark；现只跟随系统 `prefers-color-scheme`）— **部分**｜**7.4.2** `uiLanguage`（UI 语言覆盖，13 内名）— **缺失**｜**7.4.3** `debugLogging` — **缺失**｜**7.4.4** `verbosityLevel`（五档，仅 debugLogging 开时显示）— **缺失**
**GEO §7.5 Onboarding 与多语言（5 行；部分 1 / 缺失 3 / 不适用 1）**
- **7.5.1** Onboarding 原生 `<dialog>`（3 步；任何关闭方式都算完成）— **缺失**｜**7.5.2** `onboardingCompleted` 字段 + `dismissed` 防重开 — **缺失**｜**7.5.3** 13 语言 × 314 键（`de en es fr id ja nl pt_BR ru sv vi zh_CN zh_TW`）— **部分**｜**7.5.4** 中文按 script 归一（hant/zh_HK/zh_MO/zh_TW → zh_TW）— **缺失**｜**7.5.5** `toAppleLocaleCode`（Apple 目录映射）— **不适用**
**GEO §7.6 隐私与边界声明（3 行；缺失 3）**
- **7.6.1** 隐私边界说明（不改 IP、默认不改语言、不绕过服务端检测、不追踪/不遥测、不提供取证级反指纹）— **缺失**｜**7.6.2** 外发请求清单（Nominatim、cdn.geospoof.com/geo-tz、site groups 指针、list link、IP echo 4 + geo 4）— **缺失**｜**7.6.3** 15 条已知限制清单 — **缺失**

> **覆盖核对**：§1 39 + §2 47 + §3 38 + §4 16 + §5（6 + 13）+ §6 22 + §7 31 = **212 个状态行**（已有 17 / 部分 49 / 缺失 136 / 不适用 10）；另有 §5.3 的 **7 行常量**，合计 219 个表格行，与 t7 表格逐行一致。

## 4. 跨域冲突与优先级（专节：badge / title 的单一状态机）

### 4.1 冲突面（静态证据）

- `chrome.action` 同一图标上已并存四类 ZeroOmega 写入，共用 `badgeText` / `badgeBackgroundColor` / `title`：
  1. **全局 badge**：`src/omega-target-chromium-extension/src/module/options.coffee:171-195` `setBadge()`——`_proxyNotControllable` 时 `=` + `#da4f49`，未知原因 `?` + `#49afcd`；`module/external_api.coffee:52` 外部 API 禁用时 `X` + `#5ab432`；`clearBadge()` 置空文本。
  2. **每 tab 结果**：`module/tabs.coffee:58-77` 写 `action.setBadgeText({text: action.badgeText, tabId})`（`-showResultProfileOnActionBadgeText` 时结果 profile 名前 4 字符，来源 `coffee/background.coffee:208-223`）、`setIcon`（`drawIcon(resultColor, profileColor)`，`background.coffee:86-118`）、`setTitle`（`browserAction_titleWithResult` / `titleExternalProxy` / `titleInspect`）。
  3. **每 tab 错误计数**：`module/options.coffee:249-264` 写 `setBadgeText({text: errorCount, tabId})` + `setBadgeBackgroundColor({color:'#f0ad4e', tabId})`。
  4. **检查态**：`coffee/background.coffee:332-335` `tabs.setTabBadge(tab, {text:'#', color: action.resultColor})`。
- **GeoSpoof 现状**：无任何 badge 写入（t7 §7.2.5「合并版 GeoSpoof 0 态」）。
- **Chrome 约束**：`setBadgeText` / `setBadgeBackgroundColor` / `setTitle` 各有「全局（无 tabId）」与「每 tab（带 tabId）」两种作用域；同一 tab 的同一通道只能存 1 个值，后写覆盖前写。`getBadgeBackgroundColor()` 返回 ColorArray `[r, g, b, a]`。

### 4.2 采用方案（唯一确定实现）：四通道分所有权 + 单一协调器

新建纯函数模块 `src/omega-target-chromium-extension/src/coffee/action_indicator.coffee`，导出 `composeIndicator({proxy, geo, tab})` → `{icon, text, color, title}`。**所有** `chrome.action.setBadgeText / setBadgeBackgroundColor / setTitle / setIcon` 调用都改为经它产出的值（调用点：`coffee/background.coffee`、`module/tabs.coffee`、`module/options.coffee`、`module/external_api.coffee`）；不再允许任何调用点自行拼 badge。四个通道的所有权与取值如下：

| 通道 | 唯一所有者 | 取值（确定性，自上而下） |
|---|---|---|
| 图标图像 `setIcon` | ZeroOmega（不变） | `drawIcon(resultColor, profileColor)` 维持现状；它是独立于 badge 颜色的第三通道，GeoSpoof 不改图标 |
| `badgeText` | **ZeroOmega 独占**（GeoSpoof 永不写文本） | ① 代理不可控：`X`（external API 禁用）→ `=`（policy / 其他扩展）→ `?`（未知原因）；② 该 tab 请求错误计数 > 0：十进制数字（如 `3`）；③ 检查态：`#`；④ `-showResultProfileOnActionBadgeText` 开启：结果 profile 名前 4 字符；⑤ 以上皆无：空串 |
| `badgeBackgroundColor` | **GeoSpoof**（仅当 `geoSpoof.enabled === true` 时独占；总关时不写颜色、回落 ZeroOmega 现状） | 总开时三态：`#ff9500` 橙 = 生效但注入未确认（对应上游 `!`）；`#34c759` 绿 = 生效且该 tab 在范围内且回执已确认（对应 `✓`）；`#5b7083` 灰蓝 = 出范围（allowlist 未命中 / denylist 命中 / 受限 URL，对应 `•`）。总关：`color: null` → 保持 ZeroOmega 既有 `#f0ad4e` / `#da4f49` / `#49afcd` / `#5ab432` / 检查态 `resultColor` / Chrome 默认（对应上游「空灰」= 无 GeoSpoof 颜色覆盖）。总开关取 `geoSpoof.enabled`（Location protection）；仅信号伪装开启不计入 4 态 |
| `setTitle`（hover） | 合成：ZeroOmega 主标题 + GeoSpoof 状态行 | `proxyTitle + '\n' + geoLine`；GeoSpoof 总关时不追加（现状不变）。`geoLine` 三态：`GeoSpoof：生效（<label 或 坐标> · UTC±N）`／`GeoSpoof：不在作用范围`／`GeoSpoof：注入未确认`。inspect 态在 `browserAction_titleInspect` 标题后同样追加 |

**为什么是分通道而不是「单 badgeText 四态」**：上游 `✓` / `•` / 空灰 / `!` 会与结果 profile 名、错误计数数字、`=` `?` `X`、`#` 抢同一文本通道；单域启用时可行，两域同开时无解（同一 tab 既可能命中规则又需显示错误计数）。分通道后两域互不覆盖；GeoSpoof 总开时错误计数仍以数字文本可见（文本通道）+ 颜色通道表达伪装态，互不丢失。

**口径 G11「4 态」的映射**：`✓` = 绿；`•` = 灰蓝；空灰 = 无颜色覆盖（总关）；`!` = 橙（在途 / 未确认）。t7 §7.2.5 的「4 态 vs 现状」差异行即由本方案闭合，**零新增权限**。

**7.2.7 双编码**：每个状态 = 颜色（badge 底色）+ 文字（hover title 的 `geoLine`）+ popup 头部状态文字（读同一 `getGeoStatus()`）；颜色从不作为唯一信号。

**7.2.4 注入确认（事件驱动，无常驻定时器）**：`ui/geospoof-content.js` 在 `inject()` 成功后（仅 `geoOn && inScope`，每文档一次，沿用 `data-zeroomega-geo-injected` 幂等 guard）`runtime.sendMessage({method:'geoSpoofInjected'})`；SW 以 `sender.tab.id` 记 `chrome.storage.session` 的 `geoBadge:<tabId>`；`tabs.onUpdated`（`status === 'complete'`，已有监听）时仍无回执 → 橙 `#ff9500`；回执到达 → 转绿 `#34c759`；tab 关闭 → 清键。**偏差声明**：Chrome `chrome.alarms` 最小粒度 30 s（Chrome 120+），无法忠实复刻上游 `ALARM_DELAYS=[500,1500,3500]ms`；本方案改用「完成期事件确认」而不是定时重试，不引入常驻定时器（符合 §1.4 性能硬约束）；在 P1-X01 的 7.2.4 验收中注明。

**回归面**：现有直接写 badge 的 6 处调用点必须**全部**改道（`grep -n "setBadgeText\|setBadgeBackgroundColor\|setTitle\|setIcon"` 复查），漏改一处即出现后写覆盖；`setBadge()` 的 `=` / `?` 默认与 `clearBadge()` 语义保留在 reducer 内。

### 4.3 与阶段的关系

- 实现项 = **P1-X01**（见 §5.1），无新权限、不联网（`chrome.alarms` / `tabs` / `storage` 已在 manifest），可与 P1-GEO-10（iframe 回执）同轮并行。
- debugger 模式（P2-GEO-01）只改变 `geo` 的引擎层能力，不新增 badge 通道；其「已开始调试此浏览器」提示条由 Chrome 自身显示，与本状态机无关。

## 5. 分阶段开发方案

> 排期口径（逐行，可核对）：**286 个待办行 = P1 182 + P2 31 + P3 71 + P4 2**（ZeroOmega 101 = 81 + 3 + 17 + 0；GeoSpoof 185 = 101 + 28 + 54 + 2）。§5.3 的 7 行常量随所属包验收（行文中已注明）；「已有（实现）/缺失（UI）」的 8 行不占待办行数，随对应包补 UI。每包给出可执行验收；**所有命令与断言均为「待实现后由测试 / E2E 验证」，本轮未运行**。

### 5.1 P1 — 无新权限、不联网、本地可做的补齐项（32 包 · 182 行）

> P1 定义：不新增 manifest 权限、运行时不访问外部服务，每包为 S–M 规模、可在一轮迭代内完成；包间无强依赖，可按用户勾选分批。**本阶段含用户点名的高优先 S 级项**：ZO 1.3-①／1.8-①／1.8-③／6.3.2，GEO 1.3.2／非整数时区偏移／3.5.3／1.9.1／2.1.6，以及跨域 badge 方案（P1-X01）。

| 编号 | 覆盖矩阵行（量） | 目标与落点文件 | 可执行验收（待实现后运行） | 依赖 · 风险 · 是否改默认行为 |
|---|---|---|---|---|
| **P1-ZO-01** | 1.8-③（S） | 站点规则增「子资源继承」开关与表格列；`ui/options.html` `#pane-rules`、`ui/options.js` `saveRule`／`renderTable`／`beginEdit` | `test/ui_pages.coffee` 增断言「表含子资源列；保存 `subresource:false` 后 `getSiteProxyRules()` 返回该值」；`npm test` 全过（现 120 it + 新增）；`npm run e2e:chrome` 16 项不回归 | 无依赖｜⚠️回归（按列数定位的旧断言同步改）｜默认 不变（缺省 `true`） |
| **P1-ZO-02** | 1.8、1.8-①、1.8-②、3.2.3、3.2.21（M×4+S） | 规则行「编辑／克隆」+ `#switch-form` 回填；后台新增 `updateSwitchRule` 并抽 `_buildSwitchCondition`；`#pane-switch` 增「新建情景模式」（`addProfile` SwitchProfile）；`#pane-servers` 显示 SwitchProfile。落点 `src/omega-target/src/options.coffee`、`ui/options.js`、`ui/options.html` | `test/switch_profile.cjs` 新增 2 条（改条件、改目标）；`test/ui_pages.coffee` 增「点编辑回填并保存后 `rule.text` 变化」；`npm test` 通过；`npm run e2e:chrome` 不回归 | 无（与 P1-ZO-03 同轮更佳）｜⚠️回归（条件解析内联，抽取须保持 10 类语法）｜默认 不变 |
| **P1-ZO-03** | 2.1、2.2、2.4、2.6、2.14、3.2.22（S×6） | `TrueCondition`／`FalseCondition` 进白名单与 `#switch-type`，空 pattern 按类型分支放宽；`#switch-pattern` placeholder 随类型提示 `\|`、`**`、`*.x`、`.x`；`<details>` 条件语法帮助（10 类）。落点 `src/omega-target/src/options.coffee`（`addSwitchRule`）、`ui/options.js`、`ui/options.html` | `test/switch_profile.cjs` 增「True/False 接受空模式、其余类型空模式仍拒绝」；jsdom 断言 placeholder 随类型切换；`npm test` 通过 | 无｜⚠️回归（空模式校验从函数头移入类型分支）｜默认 不变 |
| **P1-ZO-04** | 2.7、3.2.11（S×2） | `#profile-bypass` 与 BypassCondition 输语法校验（`<local>`／CIDR／host:port／scheme://），非法写 `#profile-msg` 并补语法说明。落点 `ui/options.js`（`parseBypass` + 新 `validateBypassPattern`）、`ui/options.html` | `test/ui_pages.coffee` 增「非法 bypass 报错、合法四项通过」断言；`npm test` 通过 | 无｜📐规范（与 Chromium bypass 语义对齐）｜默认 不变（合法输入行为不变） |
| **P1-ZO-05** | 1.3-①、1.4、1.6、7.1.4、7.1.5、3.2.10（M×4+S×2） | `#profile-scheme` 增 `<option value="https">`；按协议分设 http/https/ftp（ftp 标注 Chrome 不生效）；`#profile-auth-user`／`#profile-auth-pass`（password）写入 `fallbackProxy.auth` 并保留；三条认证风险提示（仅 HTTP/HTTPS 生效等）。落点 `ui/options.html` `#pane-servers`、`ui/options.js` `saveProfile`、`src/omega-target/src/options.coffee` `updateProfileProxy` | `test/ui_pages.coffee` 增「scheme=https 保存后 `getState().profiles` 含 https」；`test/profile_manage.cjs` 增「`updateProfileProxy` 后 auth 与 per-protocol 分支保留」；E2E `setup-flow` 13 项不回归（默认 scheme 仍 http） | 无｜⚠️回归（现 `updateProfileProxy` 无条件删分支）｜默认 不变 |
| **P1-ZO-06** | 1.16、1.17（S+M） | `#pane-servers` 颜色 swatch（8 色）→ `color`；编辑态放开 `#profile-name` → `renameProfile`，并在 `renameProfile` 内补 `siteProxyRules[].profileName` 改写与确认提示。落点 `ui/options.html`、`ui/options.js` `beginEditProfile`／`saveProfile`、`src/omega-target/src/options.coffee` `renameProfile` | `test/profile_manage.cjs` 增「rename 后 `siteProxyRules`／`quickSwitchProfiles`／`-startupProfileName` 引用同步改写」；`ui_pages` 增改名保存断言；`npm test` 通过 | 无｜⚠️回归（悬空引用）／🧪验证（现无 rename 测试）｜默认 不变 |
| **P1-ZO-07** | 3.1.4、3.1.5、3.1.6、3.1.10、3.1.13、3.2.1、3.2.2、3.2.4、3.2.5、4.3.12（M×4+S×6） | `#pane-general` 增 `-quickSwitchProfiles` 多选排序、`-revertProxyChanges`、`-confirmDeletion`、`-showExternalProfile`、`-customCss`（textarea + 清空）；快捷键只读展示 + 打开 `chrome://extensions/shortcuts`；`#pane-rules`／`#pane-switch` 补「站点规则 > 自动切换 > 全局代理」冲突文案。落点 `ui/options.html`、`ui/options.js`、`src/omega-target/src/options.coffee` `getGeneralSettings`／`setGeneralSettings` | `test/ui_pages.coffee` 增 4 条：开关保存回填；名单排序后 state 正确；`-confirmDeletion:false` 时不弹 `confirm`；`-customCss` 写入并清空。`npm test` 通过；E2E `setup-flow` 不回归 | 无（外部配置开关需配 P1-ZO-09 的 popup 区块）｜⚠️回归（`_cleanUpQuickSwitchProfiles` 回写）｜默认 不变（沿用 `default_options.coffee` 缺省） |
| **P1-ZO-08** | 4.1.12–4.1.19（S×8） | popup 头部下渲染 `proxyNotControllable` 提示条（app／policy／disabled／upgrade／unknown 五类文案 + `<details>` 详情 + 打开扩展管理页按钮）。落点 `ui/popup.html`、`ui/popup.js`（`init` 读 `getState({proxyNotControllable:null})`） | jsdom 新测：mock state 为 `app`／`disabled` 时出现对应提示节点、`upgrade` 时含升级详情；`npm test` 通过；`npm run e2e:chrome` popup 检查通过 | 无｜无回归（纯增量 UI）｜默认 不变（仅状态存在时显示） |
| **P1-ZO-09** | 4.1.2、4.1.3、4.1.9、4.1.10、4.1.11、4.1.21、4.1.22、4.1.23、4.1.24（M×3+S×6） | popup 增「加入自动切换」+ 目标下拉（`addCondition`）；外部配置区块（`externalProfile`）；「导出日志」（`OmegaDebug.downloadLog`，popup 页引 JSZip／FileSaver）；反馈／重载复用右键菜单函数；`currentProfileCanAddRule=false` 时禁用并提示。落点 `ui/popup.html`、`ui/popup.js`、`build/build.js`（若需复制 vendor 脚本） | jsdom 断言：`currentProfileCanAddRule:false` → 按钮禁用；点击「加入自动切换」→ `addCondition` payload 为 `{HostWildcardCondition, '*.'+host}` + 目标 profile；`npm run build:chrome` + `verify:chrome` 全过；`popup-scroll` 不塌陷 | P1-ZO-02（目标列表）｜⚠️回归（popup 新脚本加载顺序与高度；需复测弹窗滚动）｜默认 不变 |
| **P1-ZO-10** | 5.2.5、5.2.7、3.2.6、4.1.4、4.1.5、4.1.6、4.1.7、4.1.8、4.1.20、4.3.6（M×5+S×5） | 新建 `ui/network.html` + `ui/network.js`（连 `network-inspect` 端口、渲染 `tabInfo` 表）；`-monitorWebRequests` 开关并在关闭时销毁 `_requestMonitor`；右键 `network` 菜单路径改到新页；popup 增错误区块（计数／告警／帮助／从失败请求加条件／跳转设置）。落点 `ui/network.html`、`ui/network.js`（新）、`build/build.js`、`build/validate.js`、`src/omega-target-chromium-extension/src/coffee/background_preload.coffee`、`src/omega-target-chromium-extension/src/module/options.coffee`、`ui/popup.html`、`ui/popup.js` | `npm run build:chrome` 产出含 network 页且 `verify:chrome` 新增页检查通过（基线 71 → 71+N，只增不减）；`test/ui_pages.coffee` 增「`-monitorWebRequests` 持久化」；E2E 触发一次失败请求后打开监控页断言错误计数渲染；`npm test` 通过 | 无｜⚠️回归（build.js／validate.js 基线变更）／🧪验证（现无 E2E）｜默认 不变（缺省 true；关闭后不再收集） |
| **P1-ZO-11** | 5.3.5、5.3.6、4.3.7（M×3） | 新建 `ui/temp_rules.html` + `ui/temp_rules.js`：`send('getTempRules')` 渲染 `{domain: rule}`，删除调 `addTempRule(domain, null, -1)`；popup 增本站点临时规则行（`getPageInfo().tempRuleProfileName`）可切换／清除；右键 `tempRulesManager` 路径改新页。落点 `ui/temp_rules.html`、`ui/temp_rules.js`（新）、`build/build.js`、`build/validate.js`、`background_preload.coffee`、`ui/popup.html`、`ui/popup.js` | jsdom：mock `getTempRules` 返回 2 条 → 渲染 2 行，点删调 `addTempRule(-1)`；`verify:chrome` 新页检查通过；E2E `setup-flow` 不回归 | 无｜⚠️回归（build／validate 双改）｜默认 不变 |
| **P1-ZO-12** | 4.3.2、4.3.3、4.3.4、5.1.4（S×4） | `background_preload.coffee` 创建 `inspectFrame`／`inspectLink`／`inspectElement` 三个 contextMenus（frame／link／image）；`#pane-general` 增 `-showInspectMenu` 开关（读取路径 `setInspect` 已有）。落点 `src/omega-target-chromium-extension/src/coffee/background_preload.coffee`、`ui/options.html`、`ui/options.js`、`options.coffee` `setGeneralSettings` | 单测 mock `chrome.contextMenus.create` 断言 3 个 id 被创建（contexts 正确）；`ui_pages` 断言 `-showInspectMenu` state 读写；`verify:chrome`、`npm test` 通过 | 无｜无（未启用 `inspectPage` 属平台边界 9-10）｜默认 不变（缺省值沿用） |
| **P1-ZO-13** | 6.3.1、6.3.2、6.3.5、6.3.7、3.2.8（M+S×4） | `exportAll()` 补全 14 个 `-` 键与全量选项；`importAll()` 恢复 `profiles`、`-` 键、`siteProxyEnabled`／`siteProxySubresourceEnabled`；`#pane-backup` 增「下载备份文件」「选择文件导入」；导入结果分类提示（格式／下载／部分跳过）。落点 `ui/options.js`（`exportAll`／`importAll`／`copyAll`）、`ui/options.html` `#pane-backup` | `test/ui_pages.coffee` 现有导入断言扩展为「导出 JSON 含 `-confirmDeletion` 等键；改动后导入恢复 profiles 与 `-` 键」；`npm test` 通过 | 无｜⚠️回归（`patch` 触发 `applyProfile` 重下 PAC）／🧪验证（现只覆盖规则数组）｜默认 不变（只补恢复能力） |
| **P1-ZO-14** | 3.2.23（M） | `#pane-rules` 增「附加到当前 profile」按钮 → `addCondition(condition, profileName)`；用 `getState({currentProfileCanAddRule})` 控制可用性。落点 `ui/options.html`、`ui/options.js`、`src/omega-target/src/options.coffee`（`addCondition` 已有） | jsdom：`currentProfileCanAddRule:false` → 按钮隐藏／禁用；true → 点击调 `addCondition` 参数正确；`npm test` 通过 | 无｜⚠️回归（会新增 `+__` profile，影响列表与角标 attached 分支）｜默认 不变 |
| **P1-ZO-15** | 1.11、3.2.14、3.2.15（S×3） | `#pane-servers` 加 VirtualProfile 分支：`#profile-type`（Fixed／Pac／Switch／Virtual）与 `#profile-target` 下拉（列全部 profile），保存写 `defaultProfileName`；不实现 `includeOtherProfiles`（口径 C）。落点 `ui/options.html`、`ui/options.js`、`src/omega-target/src/options.coffee`（新增 `updateProfileVirtual` 或扩 `updateProfileProxy`） | `test/profile_manage.cjs` 增「新建 VirtualProfile 后 `getState().profiles` 含该类型且 `defaultProfileName` 正确」；`npm test` 通过 | 无｜⚠️回归（`renderProfileList` 扩分支）｜默认 不变 |
| **P1-ZO-16** | 3.2.7（S）；随包补 UI：6.3.3、6.3.4（矩阵计已有·实现完整） | 每个 profile 行加「导出」→ 单 profile JSON；`#pane-backup` 增「粘贴单个 profile」导入（`addProfile`）；同时接已有 `pacForProfile` 的「导出 PAC」与 `rule_list.compose` 的「导出旧规则列表」（`options.coffee` 暴露 `exportRuleList` 薄封装）。落点 `ui/options.js`、`ui/options.html`、`src/omega-target/src/options.coffee` | `ui_pages` 增「导出 profile JSON 字段完整；粘贴导入后 profiles 多一条」；`npm test` 通过 | 无｜无｜默认 不变 |
| **P1-ZO-17** | 8.5、8.7、8.8、8.9（S×4） | `#pane-about` 补 GPL-3.0 许可、上游链接、GeoSpoof 参考说明；`dialog_*` 文案入字典；给 `#search`／`#site`／`#profile-host` 等加「×」清除按钮；`options_*`／`condition_*` 词条继续闲置（口径 A）。落点 `ui/options.html`、`ui/options.js`（字典随 P3-X01 可先写中文常量） | `ui_pages` 增「about 含 GPL-3.0 且导航仍 8 项」；`npm test` 通过 | 无｜无｜默认 不变 |
| **P1-X01** | ZO 4.2.7（S）+ GEO 7.2.1–7.2.8（M×4+S×4） | **跨域 badge/title 单一状态机（见 §4 专节）**：新增 `action_indicator.coffee` 纯函数；`ui/geospoof-content.js` 注入回执；`module/tabs.coffee`／`module/options.coffee`／`module/external_api.coffee`／`coffee/background.coffee` 写 badge／title／icon 全部改道；`-showResultProfileOnActionBadgeText` 开时结果名仍入 `badgeText`。落点 `src/omega-target-chromium-extension/src/coffee/action_indicator.coffee`（新）、`module/tabs.coffee`、`module/options.coffee`、`module/external_api.coffee`、`coffee/background.coffee`、`ui/geospoof-content.js` | `test/action_indicator.cjs` 表驱动 ≥8 组（如 `{proxy:='=',geo:生效}`→text `=`+绿；`{errCount:3, geo:出范围}`→text `3`+灰蓝；`{geo:未确认}`→橙；总关→color null 且 text 走 ZeroOmega）；E2E 新 `badge-flow.js`（或扩 `spoof-flow`）断言 `chrome.action.getBadgeBackgroundColor({tabId})` 为 `[52,199,89,255]`／`[91,112,131,255]`／`[255,149,0,255]`，`getBadgeText({tabId})` 为 `#`／profile 名 4 字符／空，`getTitle({tabId})` 含 `GeoSpoof：生效` 等；`npm test`、`npm run e2e:chrome` 全过 | 无新权限（`alarms`／`tabs`／`storage` 已有）；无依赖｜⚠️回归（改 6 处 badge 写入）／📐规范｜默认 不变（GeoSpoof 总关时完全维持现状；总开时颜色通道归 GeoSpoof） |
| **P1-GEO-01** | 1.1.1–1.1.6、1.2.1、1.2.3、2.5.12（M×4+S×5） | 改打 `Geolocation.prototype` 补丁 + WebIDL `this`／参数校验（非法委托原生抛 `TypeError`）+ 10–50ms 随机延迟；`watchPosition` 1–2s 随机间隔 + `clearWatch` brand 校验；Position／Coordinates 用 WeakMap 槽 + 访问器（零自有属性）；`toJSON` 按 Blink／Gecko／WebKit 键序；坐标 6 位小数填充；`preserveGeolocationPrompt` 开关（先原生授权后替换，`permissions.query` 回报真实态）；`PermissionStatus.prototype` 链；`Symbol.toStringTag`。落点 `ui/geospoof-page.js`、`ui/geospoof-content.js`、`ui/options.html` `#pane-location` | 新 `test/geospoof_injection.cjs`：`Object.getOwnPropertyNames(pos).length === 0`；非法 `this` 调 `getCurrentPosition` 抛 `TypeError`；`watchPosition` 两次回调间隔 ∈ [1000,2000] ms（fake timers）；`toJSON` 键序按 UA 分支；`npm test` 通过；E2E `spoof-flow` 15 项不回归 | 无｜📐规范（`this` 校验／文案与引擎一致）／🧪验证（现只测坐标值）｜默认 不变（preserve 缺省关） |
| **P1-GEO-02** | 1.3.1、1.3.2、1.3.3、1.3.7、1.3.8、1.4.1、1.4.2、1.6.1、1.6.2、1.6.3（M×4+S×6）；加强：非整数时区偏移 | `Date` 构造器替换（`new.target` 保真、`Date.prototype.constructor` 重指）；`Date.parse` 对无时区后缀按偏移差调整；`Date.now`／`Date.UTC` 透传并登记掩码；移除超集 `setMilliseconds` 或标注保留决策；6 个格式化方法（伪时区名与偏移、`toLocale*` 注入 `timeZone`）；sub-minute LMT 探针（`OFFSET_PROBE_EPOCH_MS=-5364619200000`、引擎分支）；`Temporal.Now` 5 方法 + `ZonedDateTime.offset*` 掩码。**加强（t3 部分实现 #2）**：`tzName` 对小数偏移（如 +5.5、+5.75、+9.5）不再回落 `UTC` → 内置小数偏移→IANA 别名表（如 `Asia/Kolkata`、`Asia/Kathmandu`、`Australia/Darwin`）供 `Intl` 真格式化。落点 `ui/geospoof-page.js` | 新 `test/geospoof_date.cjs`：`new Date(2024,0,1).getHours()` 按伪时区；`Date.parse('2024-01-01T00:00:00')` 含偏移差；`new Date(0).toString()` 含伪时区；`class X extends Date {}` 可 `new X()`；`tzOffset=5.5` → `Intl.DateTimeFormat().format` 为 UTC+5:30；`npm test` 通过；E2E `spoof-flow` 的 `getTimezoneOffset === -540`、`Etc/GMT-9`、实格式化 09 时三断言不回归 | 无｜⚠️回归（`Date.parse` 影响 `new Date(string)`）／📐规范｜默认 不变（仅伪装启用时生效） |
| **P1-GEO-03** | 1.5.2、1.5.3、1.5.4、1.5.5、2.1.4、2.1.5（M×2+S×4） | `resolvedOptions` 改为「真用伪 tag／timeZone 构造」并保留原生函数引用；补 `DurationFormat`（若存在）；`Reflect.construct(Native, args, newTarget)` 保 `new.target` 与 `mirrorConstructorShape`（statics 原生序、`[[Prototype]]`、`prototype.constructor`）；`supportedLocalesOf` 透传；9 个构造器默认 locale 与 `resolvedOptions` 统一。落点 `ui/geospoof-page.js` | 新 `test/geospoof_intl.cjs`：`class P extends Intl.PluralRules {}` 可 `new P()`；`supportedLocalesOf` 为原生形状；`Object.keys(Intl.DateTimeFormat)` 与干净 iframe 对照（E2E 真浏览器，待实现后由 `spoof-flow` 新增断言）；`npm test` 通过 | 无｜📐规范（`new Intl.PluralRules()` 抛错即回归）｜默认 不变 |
| **P1-GEO-04** | 2.1.2、2.1.6–2.1.13（M×1+S×8） | `custom` 标签加 `engineSupportsLocale` 实测（不一致整体修复为 `off`、不半应用）；`Accept-Language` 按引擎 q 值（Gecko `1−i/n`、Blink 每级 0.1、WebKit 单条无 q；现 Chrome/Blink 生成 `locale,primary;q=0.9` 合规，保留 UA 分支供 Firefox 目标）；补 `Number`／`BigInt`／`Array.prototype.toLocaleString`、`String.prototype.localeCompare`（locales 第 2 参）、`toLocaleUpperCase/toLocaleLowerCase`；Worker shim 增 `languages`、`toLocale*`、`Intl` 构造器。落点 `ui/geospoof-page.js`、`ui/geospoof-content.js`、`src/omega-target/src/options.coffee`（`setSignalSpoofConfig` 校验）、`src/omega-target-chromium-extension/src/coffee/background.coffee`（`setAcceptLanguage`） | `test/ui_pages.coffee` 增「不支持/非法 locale 被拒并回退」；新 `test/geospoof_locale.cjs` 断言 7 个新方法；E2E `spoof-flow` 的 `Accept-Language` 断言（`ja-JP` 开头）不回归；`npm test` 通过 | 无｜📐规范（参数位；Mozilla bug 2000765 语义）｜默认 不变 |
| **P1-GEO-05** | 2.2.2、2.2.3、2.2.4、2.2.5、2.2.6（M×2+S×3） | `RTCPeerConnection` 构造包装 `iceServers: []` + `iceTransportPolicy:'relay'`；`getStats()` 剥离 `local-candidate` 的 `address`／`ip`／`relatedAddress`；`webkitRTCPeerConnection` 别名同包装；开关懒读（下一连接生效）；iframe realm 随 P1-GEO-10 同装。落点 `ui/geospoof-page.js`、`ui/geospoof-content.js` | 新 `test/geospoof_webrtc.cjs`（mock RTC）：传入 `iceServers` 被清空且 `iceTransportPolicy === 'relay'`；`getStats` 返回的 local-candidate 无三字段；`window.webkitRTCPeerConnection === window.RTCPeerConnection`；`npm test` 通过 | 无｜⚠️回归（清空 `iceServers` 会破坏依赖 TURN 的合法应用，与上游一致的设计选择）／📐规范｜默认 不变（`webrtcEnabled` 缺省 false） |
| **P1-GEO-06** | 2.3.1、2.3.2、2.3.3、2.3.7（M×2+S×2） | `Worker`／`SharedWorker` 构造包装改为 blob URL 缓存 + data URL 解码转 blob（`MAX_DATA_URL=2_000_000`），不再同步 XHR 拉源码；shim 扩至 Date 构造／parse／setter／格式化族 + `Intl.DateTimeFormat` + `Temporal.Now` + `toString` 掩码 + `SPOOF_LOCALE_CORE`；跨源显式 `isSameEtldPlus1` 判 pass 原样放行。落点 `ui/geospoof-page.js` | 新 `test/geospoof_worker.cjs`：mock `Worker` → Blob 文本含 `getTimezoneOffset` 与 locale 片段；跨域 URL 返回原构造不包装；`npm test` 通过 | 无｜⚠️回归（同步 API 外观保真）／📐规范｜默认 不变（`workerEnabled` 缺省 true） |
| **P1-GEO-07** | 2.5.2、2.5.3、2.5.4、2.5.5、2.5.6、2.5.7、2.5.9、2.5.10、2.5.11（M×3+S×6） | 覆盖注册表改 `WeakMap`（O(1)）；`stripConstruct`（去 own `prototype` 与 `[[Construct]]`，保 `name`／`length`）；`mirrorConstructorShape`；访问器 shape（`installScrubbedAccessor`）；描述符 flags 同原生；strict `.caller`／`.arguments` 抛 `TypeError`；`stripExtensionFramesFromStack`；`installErrorReportSanitizerOn`；`safe-random`（模块加载时捕获 `crypto.getRandomValues`，`randomUnit()` 53 位）。落点 `ui/geospoof-page.js` | 新 `test/geospoof_masking.cjs`：`Reflect.construct(Date.prototype.getHours)` 抛 `TypeError`；访问器为 getter 形状、不可数据化；描述符 flags 与原生对照；被覆盖函数 `toString` 仍 `[native code]`（E2E `spoof-flow` 现断言不回归）；`npm test` 通过 | 无（`mirrorConstructorShape` 与 P1-GEO-03 共用）｜📐规范（8 项 stealth 性质核心）｜默认 不变（`antiFingerprint` 缺省 true） |
| **P1-GEO-08** | 1.7.1、1.8.1、1.8.2（M×3） | `XSLTProcessor.prototype.transformToFragment`／`transformToDocument` 结果文本改写（仅带 `Z` 或 `[+-]HH:MM` 的 ISO datetime 且距当前 ≤ `NOW_THRESHOLD_MS=10_000`）；`Document.prototype.lastModified` getter 覆盖（document／DOMParser／parseHTMLUnsafe／iframe.contentDocument 四路径）；Chromium OS 区 vs 引擎区偏差探测 `emulatedOsOffset`。落点 `ui/geospoof-page.js` | 新 `test/geospoof_dom.cjs`：mock `lastModified` 输出按伪时区重排；`transformToDocument` 文本节点被改写；`npm test` 通过 | 无｜🖥️引擎（Chrome 无 EXSLT，包装后为无害透传，见 §8）／🧪验证｜默认 不变 |
| **P1-GEO-09** | 1.10.1、1.10.3、1.10.4（S×2+M） | 按上游 19 步顺序重排注入模块并补 error sanitizer 位次；设置等待上限 `SETTINGS_WAIT_TIMEOUT=3000`（超时放弃注入并埋点）；`geoSpoof`／`signalSpoof` 增 `revision`（`max(Date.now(), prev+1)`）与写入前比较；`storage.onChanged` 防旧覆盖。落点 `ui/geospoof-page.js`、`ui/geospoof-content.js`、`src/omega-target/src/options.coffee`（`setGeoSpoofConfig`／`setSignalSpoofConfig`） | 新 `test/geospoof_revision.cjs`：连续写入 `revision` 严格递增；旧 `revision` 写入被忽略；旧数据无 `revision` 视为 0 仍可读；`npm test` 通过 | 无｜⚠️回归（触及两个 setter 与 `storage.onChanged`；导入导出／同步序列化保持兼容）｜默认 不变（新字段缺省 0） |
| **P1-GEO-10** | 1.9.1、1.9.3、3.1.4、3.1.5、3.5.4、3.5.7（M×1+S×5） | `manifest-chrome.json` `content_scripts` 改 `all_frames:true` + `match_about_blank:true`（最小方案）；`isCrossOriginFrame` 自检跳过部分补丁；范围判定改用标签页顶层 URL（`sender.tab.url` 或向后台取 `tab.url`，SPA 用 `tabs.onUpdated` 重算）；受限 URL 前缀／域名单不注入；解析顺序「总开关 → 受限 URL → Filters → 最具体 site location → 逐页变换」。落点 `overlay/manifest-chrome.json`、`ui/geospoof-content.js`、`ui/geospoof-page.js` | `verify:chrome` content_scripts 检查更新且全过；E2E `geospoof-sites` 8 项、`spoof-flow` 15 项不回归；新增 E2E 断言：父页内 iframe 的 `getTimezoneOffset === -540`；allowlist 命中顶层时跨源 iframe 同样生效；`npm test` 通过 | 无｜⚠️回归（`all_frames:true` 每个 iframe 跑 content script；每文档仍单次注入，幂等 guard 已有；`spoof-flow` 需复测）／📐规范｜**默认 变**：iframe 内开始注入（仅伪装启用且在范围时） |
| **P1-GEO-11** | 3.2.4–3.2.12、3.5.1、3.5.2、3.5.3、3.5.6、3.5.8（M×4+S×10）；常量 5.3.2、5.3.3 | 重写 `hostMatches`：`*`、`:port`、scheme、`/path`、IDN（NFC + 小写 + punycode/`tr46`）、上限 2048/253/63/端口 ≤65535、丢 `?`／`#`、`www.` 不剥；非法输入内联拒绝；编译为 `URLPattern` 四组件 + `compiledPatternCache`（缓存，不轮询）；显式 6 级比较器 `compareSiteLocation`（typed > labels > hostKind > scheme > port；组／list 按条目数少者胜；平局 `updatedAt` 大 → `id` 小）；`siteLocations.label` 透传到注入层并进 badge/title；`MAX_SITE_LOCATIONS=50`、`MAX_PATTERNS_PER_SITE_LOCATION=10`、跨条唯一（A-label 为键）；`#geo-scope-list`／`#geo-site-locations` 草稿（`storage.session` 单键 `FILTERS_DRAFT_STORAGE_KEY`）。落点 `ui/geospoof-content.js`、`src/omega-target/src/options.coffee`（`setGeoSpoofConfig` 校验与上限）、`ui/options.js`、`ui/options.html` 校验文案与草稿、`ui/geospoof-page.js`（label→title） | 扩 `test/geospoof_scope.cjs`（现 5 条）：`*`／`*/checkout/*` 命中；`:8443` 与 scheme/path 命中；IDN `例え.jp` 与 `xn--` 等价；6 级比较器表驱动（typed vs group、`=` vs `*.` vs 裸域、端口、平局）；第 51 个站点／单站点第 11 个 pattern 被拒；`label` 出现在 title 行（与 P1-X01 联动）；`npm test` 通过；E2E `geospoof-sites` 8 项不回归 | P1-X01（label→title）｜⚠️回归（原静默不匹配的语法现生效，属修复）／📐规范／🧪验证（现无优先级冲突场景）｜**默认 变**（非法输入由静默不匹配改为内联拒绝；已有三态匹配行为不变） |
| **P1-GEO-12** | 6.2.2、6.2.3、6.2.4（M×2+S） | `parseCoordinates`（lat,lon／DMS／geohash／N·S·E·W）；`classifyCoordinatePaste` 三态（fill 归一 6 位小数填两框／error 阻止并提示／passthrough 走原生）；`#coordsPasteHint` 与 `coords_invalidLat`／`coords_invalidLon` 文案（`setCustomValidity`）；只监听 `paste` 事件，不用 `navigator.clipboard.readText()`（免 `clipboardRead` 权限）。落点 `ui/options.js`（`#geo-lat`／`#geo-lng`）、`ui/options.html` | 新 `test/geospoof_coords.cjs`：`'40.7128, -74.0060'` → 两值；DMS `40°42′46″N 74°00′21″W`；geohash `dr5reg`；`'hello'` → passthrough；`'1,2,3'` → error；`npm test` 通过 | 无｜📐规范（DMS／geohash 边界）｜默认 不变（普通文本粘贴走原生） |
| **P1-GEO-13** | 6.3.1–6.3.6（M×3+S×3）；常量 5.3.1 | `Favorite` 模型（`id=Date.now().toString()`、`latitude/longitude/city/country/displayName/label`；`label` 非空覆盖 `city`、`null` 回退）；`SAVE_FAVORITE`／`REMOVE_FAVORITE`／`RENAME_FAVORITE`；上限 `MAX_FAVORITES=50` + `AT_CAPACITY`／`STORAGE_ERROR`；chip 行渲染 + 星标按钮；内联重命名 + 删除确认；8 个 `favorites_*` aria 文案。落点 `src/omega-target/src/options.coffee`（geoSpoof 方法族）、`ui/options.html` `#pane-location`、`ui/options.js` | 新 `test/geospoof_favorites.cjs`：保存 50 个成功、第 51 个返回 `AT_CAPACITY`；重命名后 `label` 覆盖；删除后 `favorites` 长度减 1；`npm test` 通过 | 无｜⚠️回归（`geoSpoof` 新增 `favorites` 字段，导入导出／同步白名单需保留）｜默认 不变（缺省 `[]`） |
| **P1-GEO-14** | 7.4.1、7.4.3、7.4.4、7.1.6、7.6.1、7.6.3（S×6） | `theme` 三态（`<html data-theme>` + `localStorage`，缺省 system）；`debugLogging` 开关 + `verbosityLevel` 五档（仅开时显示）；切 pane 焦点移到标题（`tabindex="-1"` + `.focus()`）；`#pane-about` 加「能力边界」5 条与「已知限制」15 条。落点 `ui/options.html`、`ui/options.js` | `ui_pages` 增「切到 location 后 `activeElement` 为 pane 标题」「`theme=dark` 写 `data-theme=dark`」「about 含 5 条边界文案」；`npm test` 通过 | 无｜无（纯样式／文案／无障碍）｜默认 不变（theme 缺省跟随系统） |

### 5.2 P2 — 需新权限或外部服务的项（6 包 · 31 行）

> P2 定义：运行时必须取得**新增 manifest 权限**或访问**外部服务**才能工作；不含已归 P3 的四个大包（VPN 同步全链路、随机化、同步三后端、规则列表订阅）。能力驱动：未授权/离线时隐藏或降级，不阻塞其余能力。计数：ZeroOmega 3 行（P2-ZO-01）+ GeoSpoof 28 行（01=6、02=7、03=6、04=6、05=3）。

**P2-ZO-01 PacProfile（远程 PAC URL / 手写脚本）** · 覆盖 ZO 1.9（M）、3.2.12（M）、3.2.13（M）= 3 行 · 量 M×3
- 目标／落点：`#pane-servers` 增加 profile 类型（Fixed／Pac／Switch／Virtual）与 Pac 分支：`#profile-pac-url`、`#profile-pac-script`（textarea）、「立即更新」；`options.coffee` 新增 `updateProfilePac(name, {pacUrl, pacScript})`；`renderProfileList` 扩展。落点 `ui/options.html`、`ui/options.js`、`src/omega-target/src/options.coffee`。
- 权限：**无新增**（`fetch_url` + `<all_urls>` + `proxy` 已有）。网络：`pacUrl` 远端拉取（用户填写的任意 https 主机）；`pacScript` 纯本地不联网。
- 降级：离线/失败保留旧脚本并显示 `profileDownloadError_*` 分类（6.2.6 已有）；`file://` PAC 不可用（平台边界 9-2，UI 注明）；空 URL 且空脚本拒绝保存。
- 验收（待实现后）：`test/ui_pages.coffee` 增「保存 PacProfile 后 `getState().profiles` 含 `pacUrl`/`pacScript`」；`test/chrome_pac.coffee` 或 E2E 断言 `chrome.proxy.settings.get` 的 `mode==='pac_script'`／`pacScript.data` 含用户脚本；本地 server 返回 404 → 显示错误分类且旧值不变。
- 风险／默认：🌐联网／⚠️回归（`renderProfileList` 现只对 Fixed 显示「编辑」需扩展；PAC 缓存键含 `sha256`，改 profile 需 `dropCache`）｜默认 不变（需用户新建）。

**P2-GEO-01 debugger 引擎级时区模式** · 覆盖 GEO 2.4.1（L）、2.4.2（M）、2.4.3（M）、2.4.4（S）、2.4.5（M）、2.4.6（S）= 6 行 · 量 L×1 M×3 S×2
- 目标／落点：manifest 增 `debugger`（**required**，Chrome 不允许 optional）与 `optional_permissions:["webNavigation"]`；`#pane-signals` 加「引擎级时区（实验）」开关；每 tab `chrome.debugger.attach` + `Emulation.setTimezoneOverride`；`Target.setAutoAttach`（Chrome 125+，每步限时 1s，`waitForDebuggerOnStart:false`）；`webNavigation` 早挂 + `onCommitted`/`onErrorOccurred` 重放；per-tab scope 与范围外 detach；`engineReportsZone` 一致则回退原生；`debuggerBannerHelp_*` 帮助条 + dismiss 持久化。落点 `overlay/manifest-chrome.json`、新建 `src/omega-target-chromium-extension/src/coffee/geo_debugger.coffee`、`ui/options.html` `#pane-signals`、`build/validate.js`（权限基线）。
- 权限：`debugger`（required；启用后 Chrome 显示「已开始调试此浏览器」提示条）；`webNavigation`（optional，开关时 `permissions.request` 需用户手势）。`tabs`／`alarms`／`storage` 已有。网络：无。
- 降级：未启用/未授权 → 仅注入层（当前行为），UI 明示「引擎级时区未启用（HTTP 时间头与 DNS 层不在范围）」；`webNavigation` 未授权 → 退回 `tabs.onUpdated` 早挂；`Geolocation` 不走 CDP（2.4.7 已有，保持）。
- 验收（待实现后）：manifest 含 `debugger` 与 `optional_permissions`，`verify:chrome` 权限检查按新基线全过；单测 mock `chrome.debugger.attach`／`sendCommand` 断言 `Emulation.setTimezoneOverride` 参数为伪时区；E2E 断言开启后 `chrome.debugger.getTargets()` 对应 tab `attached===true`、关闭/出范围 `false`、未开启不 attach；`npm test` 通过。
- 风险／默认：🔒权限／🖥️引擎／⚠️回归（与 P1-X01 的 title 合成）｜默认 不变（缺省关）。

**P2-GEO-02 site groups（v2fly geosite 1,555 组）下载与匹配** · 覆盖 GEO 3.3.1（L）、3.3.2（M）、3.3.3（M）、3.3.4（L）、3.3.5（M）、3.3.6（S）、3.3.7（M）= 7 行 · 量 L×2 M×4 S×1
- 目标／落点：token 解析 `geosite:<name>[@<attr>]…`（name ≤64、attrs ≤32、去重排序、多标签 AND、空标签拒绝）；数据构建（`regexp:`/`keyword:` 丢弃计 `skipped`；`full:`→`=host`；`domain:`→域+子域）；catalog 首次使用时下载（**不打包进 dist**）；每周刷新（`SITE_GROUPS_REFRESH_PERIOD_MINUTES=10_080`，`alarms` 周期闹钟 `site-groups-refresh`）；失败降级（保留最后可用副本、`missingUpstream`、`STORAGE_FULL`、四键 `siteGroupData`/`Catalog`/`Full`/`Status`）；热门 22 项 `FEATURED_SITE_GROUPS`；匹配器 `matchesDomainList`。落点 新建 `ui/geospoof-sitegroups.js`（解析/匹配）、`src/omega-target-chromium-extension/src/coffee/background.coffee`（闹钟/缓存/求值，页面只收「是否在范围」）、`src/omega-target/src/options.coffee`（校验）。
- 权限：无新增（`storage`／`unlimitedStorage`／`alarms` 已有；`<all_urls>` 已覆盖下载域）。网络：catalog 指针 `latest.json`（默认地址**可配置**，不照抄上游 `cdn.geospoof.com`；可用本仓库发布页或自建镜像）；上限 `MAX_CATALOG_BYTES=8 MB`、`MAX_LINK_BYTES=10 MB`、`MAX_SITE_GROUP_CHARS=5_000_000`、`FETCH_TIMEOUT_MS=30_000`。
- 降级：未下载 catalog → `geosite:` token 内联拒绝并在 UI 说明；下载失败保留最后可用副本；`STORAGE_FULL` 提示清理；离线不阻塞其它规则。
- 验收（待实现后）：`test/geospoof_sitegroups.cjs`（token 解析/去重/AND、`full:`/`domain:` 转换）；`npm run build:chrome` 后 dist 不含 catalog（体积检查）；E2E 本地 mock 小 catalog → allowlist `geosite:example` 命中、范围外不命中；断网后旧副本仍生效；仅周期 `alarms`，不新增常驻定时器。
- 风险／默认：🌐联网／📐规范／🔒权限（存储容量）／🧪验证｜默认 不变（需用户启用 token）。

**P2-GEO-03 list from link** · 覆盖 GEO 3.4.1（M）、3.4.2（L）、3.4.3（S）、3.4.4（S）、3.4.5（S）、3.4.6（S）= 6 行 · 量 L×1 M×1 S×4
- 目标／落点：`list:https://…`／`https://…` 指向 `.txt`/`.list`/`.conf`/`.yaml`/`.yml`，仅 https、无凭据、≤2048、重定向后仍 https；4 格式解析（plain／v2fly `domain:`+`full:`／Clash `DOMAIN-SUFFIX,`+`DOMAIN,`／mihomo `+.`／YAML `payload:`）；上限 `MAX_LIST_ENTRIES=250_000`、`MAX_LINK_BYTES=10 MB`；非法条目跳过并计数；刷新失败保留旧副本；后台求值、页面只收是否在范围、下载直连不带 cookie（`credentials:'omit'`）。落点 新建 `ui/geospoof-listformats.js`、`src/omega-target/src/options.coffee`、`background.coffee`。
- 权限：无新增。网络：用户填写的列表主机（仅 https）。
- 降级：非 https 拒绝；主机不可达保留旧副本；超限截断并计 `skipped`。
- 验收（待实现后）：`test/geospoof_listformats.cjs` 四格式各 1 样例 + `+.`→mihomo 语义 + 超限拒绝；E2E 本地 mock：`list:http://…` 被拒、https mock 生效并命中 scope；`npm test` 通过。
- 风险／默认：🌐联网／📐规范｜默认 不变。

**P2-GEO-04 Nominatim 城市搜索（正向 / 反向）** · 覆盖 GEO 6.1.1（M）、6.1.2（S）、6.1.3（S）、6.1.4（M）、6.1.5（S）、6.4.3（M）= 6 行 · 量 M×3 S×3
- 目标／落点：`https://nominatim.openstreetmap.org/search`（`q, format=json, limit=10, addressdetails=1`；固定 UA；<3 字符返回 `[]`；≤1 req/s）；结果打分（city +10、type city +20、town +15、administrative +10…取前 5）；`GEOCODING_TIMEOUT=5000`、重试 2（1s/2s 退避）、错误映射 `TIMEOUT`/`NETWORK`；`/reverse`（4 位小数 `reverseGeo:` session 缓存）；搜索 UI 真 `<button>`、键盘可达、`aria-live`；每站点编辑器 Location 字段复用。落点 新建 `ui/geospoof-search.js`、`ui/options.html` `#pane-location`、`ui/options.js`。
- 权限：无新增（`<all_urls>` 已有；不使用 `clipboardRead`）。网络：`nominatim.openstreetmap.org`（正/反）。
- 降级：超时/断网显示 `TIMEOUT`／`NETWORK` 并保留手工 `#geo-lat`/`#geo-lng` 输入；反向失败不影响已存坐标。
- 验收（待实现后）：`test/geospoof_search.cjs` 打分函数表驱动；E2E mock nominatim 返回 5 条 → 点击填入 `#geo-lat`／`#geo-lng`；断网 stub → 显示 `NETWORK` 不崩溃；`npm test` 通过。
- 风险／默认：🌐联网／📐规范（UA、限速、无障碍）｜默认 不变（需用户点击搜索）。

**P2-GEO-05 外链与隐私 / 外发声明** · 覆盖 GEO 7.3.1（S）、7.3.2（S）、7.6.2（S）= 3 行 · 量 S×3
- 目标／落点：`#pane-about`／`#pane-location` 增加「验证伪装」与「帮助」外链（**不照抄上游 `geospoof.com` 域名**，改为本仓库说明页或本地自检页，`target="_blank" rel="noopener"`）；「外发请求清单」列明所有可外发域名（Nominatim、cdn（若启用）、list 主机（用户填）、IP echo 4、geo 4、geo-tz）。落点 `ui/options.html`、`ui/options.js`。
- 权限：无。网络：仅用户点击外链时打开；不自动请求。
- 降级：无网络时不阻塞；未实现 §4/§6 时清单对应项标「未启用」。
- 验收（待实现后）：`ui_pages` 断言 `#pane-about` 含「外发请求」与 5 条隐私边界文案；`npm test` 通过。
- 风险／默认：⚠️不得照抄上游域名｜默认 不变。

### 5.3 P3 — 大工作量项（12 包 · 71 行）

> P3 定义：L 级或跨模块全链路（新模块 / 新页面 / 全量替换）。计数：ZeroOmega 17 行（16 + i18n 的 1）+ GeoSpoof 54 行 = 71。其中 P3-GEO-02 涉及新增 `idle` 权限与外部网络、P3-X01 为纯本地，均已在项内标注。

**P3-ZO-01 RuleListProfile 订阅与规则列表全链路** · 覆盖 ZO 1.10(L)、1.13(S)、1.14(S)、3.2.16(L)、3.2.17(S)、3.2.18(M)、3.2.19(S)、3.2.20(S)、3.1.11(S)、8.10(S)、4.2.5(S) = 11 行 · 量 L×2 M×1 S×8
- 目标／落点：`#pane-servers` 加 RuleList 分支：`#profile-source-url`、`#profile-format`（Switchy／AutoProxy／Omega）、`#profile-match-profile`／`#profile-default-profile`、`#profile-headers`（name/value 键值对）、`#profile-rule-text`（textarea）、「立即更新」→ `updateProfile`；`options.coffee` 新增 `updateProfileRuleList(name, cfg)`；`-downloadInterval` → `alarms.create('omega.updateProfile', periodInMinutes)`；恢复 `browserAction_titleDownloadFail` 角标（`module/options.coffee:148-156` 被注释段）；格式下拉用 `ruleListFormats`、自写中文词条。落点 `ui/options.html`、`ui/options.js`、`src/omega-target/src/options.coffee`、`src/omega-target-chromium-extension/src/module/options.coffee`。
- 权限／网络：无新权限（`alarms`／`unlimitedStorage`／`fetch_url` 已有）；网络＝用户配置的订阅源 `sourceUrl`（可带自定义 headers；内容类型白名单与 HTML 拒绝已有）。**复用已有实现** 6.2.1–6.2.6（矩阵计已有）；1.13／1.14 为格式别名不设独立 UI。
- 降级：下载失败分类展示（`profileDownloadError_*`）并保留旧列表；`-downloadInterval=0` 从不自动拉取；`sha256` 去重不重算 PAC。
- 验收（待实现后）：新 `test/rule_list_subscription`（或扩 `test/chrome_pac.coffee`）三格式解析 → 生成 PAC；E2E 本地 server 提供订阅文件 → 触发更新后 `getState().profiles[name]` 规则生效且 PAC 变化；`npm test` 通过、`verify:chrome` 不回归。
- 风险／默认：🌐联网／⚠️回归（PAC 缓存键含 `sha256`，改 profile 需 `dropCache`）／🧪验证（现无订阅下载单测）｜默认 不变（需用户新建 RuleList profile）。

**P3-ZO-02 同步三后端与备份 UI 全链路** · 覆盖 ZO 3.2.9(L)、6.1.6(S)、6.1.7(S)、6.3.6(S)、4.2.6(S) = 5 行 · 量 L×1 S×4；随包补 UI：6.1.1(L)、6.1.2(M)、6.1.8(S)（矩阵计已有·实现完整）
- 目标／落点：`#pane-backup` 内（不新增导航项）加同步区：后端选择（Gist／WebDAV／内置 `storage.sync`）、`#sync-gist-id`／`#sync-gist-token`（password）、`#sync-webdav-uri`／`#sync-webdav-user`／`#sync-webdav-pass`，调已有 `setOptionsSync(true, {...})`（`options.coffee:1700-1777`）；`syncOptions==='conflict'` 显示冲突 +「强制以本机覆盖远端」二次确认（`force:true`）；`unsupported` 提示；「从远端恢复」；`resetOptionsSync` 按钮 + 二次确认；恢复 `browserAction_titleNewerOptions`（4.2.6）。落点 `ui/options.html`、`ui/options.js`、`src/omega-target/src/options.coffee`（接已有方法，必要时扩 state 返回）。
- 权限／网络：无新权限（`storage`、`<all_urls>` 已有）。网络：Gist `api.github.com`（用户自备 gistId/token）；WebDAV 用户自填 URI（`MKCOL`、`zeroomega-commit.txt`、Basic/Bearer 自协商；Digest 明确报错）；内置 `storage.sync` 需 Chrome 登录（6.1.3 已有）。
- 降级：不配置不启用；`force:true` 会清本地再 init，必须显式二次确认；离线/失败保留本地；`resetOptionsSync` 不可逆需确认。
- 验收（待实现后）：`test/sync_ui.cjs`（或扩 `ui_pages`）：同步区控件存在；mock `setOptionsSync` 断言 payload `{gistId, gistToken, syncBackendType:'gist'}`；状态四态（pristine/sync/conflict/disabled/unsupported）在 UI 的显示断言；`npm test` 通过。
- 风险／默认：🌐联网／⚠️回归（冲突分支清空本地 options；`force` 覆盖远端不可逆）｜默认 不变（默认不启用）。

**P3-X01 UI 国际化（ZO 8.4 + GEO 7.4.2／7.5.3／7.5.4）** · 覆盖 ZO 8.4(L) + GEO 7.4.2(L)、7.5.3(L)、7.5.4(S) = 4 行（ZO 1 + GEO 3）· 量 L×3 S×1
- 目标／落点：新建 `ui/i18n.js` 字典（zh_CN 基准，英文可选）；`ui/options.html`、`ui/popup.html`、`ui/*.js` 的 `setStatus`/`showToast` 文案抽离为 `data-i18n`；`uiLanguage` 覆盖（空=跟随浏览器；13 内名 `de en es fr id ja nl pt_BR ru sv vi zh_CN zh_TW`）；中文按 script 归一（hant／zh_HK／zh_MO／zh_TW → zh_TW，其余简体）；**不照搬** 272 条 `options_*`（口径 A），新建与 8 pane 对齐的键（GeoSpoof 314 键量级对照）。落点 `ui/i18n.js`（新）、`ui/options.html`、`ui/options.js`、`ui/popup.html`、`ui/popup.js`、`build/build.js`（复制）、`build/validate.js`（键集合校验）。
- 权限／网络：无。降级：无（纯本地）。
- 验收（待实现后）：`test/i18n.cjs` 断言 zh_CN 与 en 键集合一致；`test/ui_pages.coffee` 现有 15 条依赖中文文案的断言改为按 id/属性定位（t6 已预警）；切 `uiLanguage` 后 `data-i18n` 文本变化；`npm test` 通过。
- 风险／默认：⚠️回归（全量文案替换 + 15 条 jsdom 断言改写）／🧪验证｜默认 不变（默认中文；`uiLanguage` 空=跟随浏览器）。

**P3-GEO-01 精度与位置随机化全链路** · 覆盖 GEO 5.1.1–5.1.6、5.2.1–5.2.12 = 18 行 · 量 M×7 S×11；常量 5.3.4–5.3.7
- 目标／落点：`accuracySetting` 三模式：auto（设备类别带内 `BANDS.desktop={35,100}` m／`mobile={5,15}` m；`detectDeviceClass` 先 `navigator.userAgentData.mobile`，再 UA 正则 + `maxTouchPoints>0`，失败默认 desktop）、fixed（四舍五入夹取 `[1,10000]` 整数）、range（`[min,max]` 无序归一）；确定性 `xmur3(seed + '|' + qLat + '|' + qLon)` → `mulberry32` → `hash01` + `quantize`（`ACCURACY_GRID_DP=1`）；`accuracySeed` 每安装持久（首启随机 uint32）；送达链路含 `accuracySetting`/`accuracySeed`。`locationPrecision`：exact（默认，clampLatitude／wrapLongitude）、approximate（圆盘均匀 `distance=r·√u1`、`bearing=2π·u2`；`SALT_DISTANCE=0x9e3779b9`、`SALT_BEARING=0x85ebca6b`；`EARTH_RADIUS_M=6_371_000`；cos(lat) 防极点）、半径夹取 `[50,50000]`、7 档 `[100,200,500,1000,2000,5000,10000]` m、公制/英制显示（`IMPERIAL_DISPLAY`、`imperialLabelRule`）、`unitsForTimeZone`（`IMPERIAL_COUNTRIES=["US","LR","MM"]`，读真实系统时区）；`precisionCadence` 四档 never 默认／session／hour／day、`periodSeed` 派生、session/bucket 双键、一次性 `precision-rollover` 闹钟 + `OVERDUE_GRACE_MS=120_000`、换点广播（payload 只含结果坐标）、站点位置点同 cadence、`precisionSeed`。常量落地：`DEFAULT_ACCURACY_M=45`（现 10）、`ACCURACY_GRID_DP=1`、精度域 `[1,10000]` 整数、半径 `[50,50000]`。
- 落点：新建 `ui/geospoof-precision.js`（纯函数：xmur3／mulberry32／hash01／offsetHash01／quantize／deviceClass／units／cadence，供 page 与 background 共用）、`ui/geospoof-page.js`（Geolocation 使用解析后的 accuracy/coords）、`ui/geospoof-content.js`（payload）、`src/omega-target/src/options.coffee`（`setGeoSpoofConfig` 校验/夹取/种子）、`background.coffee`（一次性闹钟 + 广播）。
- 权限／网络：无新权限、不联网（`alarms` 已有；只注册一次性 `precision-rollover` 闹钟，**无常驻定时器**）。
- 降级：设置缺失/非法回退 `auto`（45 m 兜底）与 `exact`；闹钟逾期按 `OVERDUE_GRACE` 处理；`cadence=never` 时 `periodSeed = precisionSeed`。
- 验收（待实现后）：`test/geospoof_precision.cjs`：同 seed 同网格同值；1000 采样点无中心聚集（平均距离 ≈ 2r/3 ± 容差）；`accuracy=0`/`10001` 夹取；`DEFAULT_ACCURACY_M=45`；fake clock 下 `cadence=hour` 的 bucket 与 `periodSeed` 确定；`npm test` 通过。E2E：开启 randomize 1000 m → 同一 bucket 内两次加载 `getCurrentPosition` 返回同一坐标（确定性）；`spoof-flow`／`geospoof-sites` 不回归。
- 风险／默认：📐规范（确定性、均匀性是核心验收）／⚠️回归（`DEFAULT_ACCURACY_M` 10→45 与现有 `geospoof_scope.cjs:56-63` 越界断言语义变化需同步改）／🧪验证｜**默认 变**（`auto` 无设置兜底由 10 m 改 45 m；随机化默认仍 `exact`）。

**P3-GEO-02 VPN 同步全链路** · 覆盖 GEO 4.1–4.15 = 15 行 · 量 L×4 M×8 S×3
- 目标／落点：公网 IP 检测（4 端点顺序 failover，`REQUEST_TIMEOUT=10_000`、`no-store`、`omit`，403/429 冷却换下一个）；IP 地理定位（4 服务 `Promise.any`、`GEO_TIMEOUT=5000`、`GEO_MAX_RETRIES=2` 退避、UA、IP 一致性校验 + 经纬度夹取）；三层缓存（session `ipGeo:{ip}`／local `ipGeoCache` 30 天 TTL 回填 session／`lastSyncedIp`；`forceRefresh`）；单 in-flight + `AbortController`；`EndpointCooldown`（`ENDPOINT_COOLDOWN_MS=60_000`、每池独立、只识别独立 429/403、`clearEndpointCooldowns`）；`triggerResyncCheck` **九步闸门**（`RESYNC_DEBOUNCE_MS=1500` → 非启用退出 → `RATE_LIMIT_BACKOFF_MS=60_000` → `MIN_CHECK_INTERVAL_MS=10_000` → `detectPublicIp` 一次 → IP 同则止 → `SWITCH_SETTLE_MS=2500` 两次一致 → `syncVpnLocation(true)` + `handleSetLocation({fromVpnSync:true, onlyWhileVpnSync:true, timezoneHint, locationName})` → `IP_BLOCKED`/限流熔断）；proxy watcher（`proxy.settings.onChange` **只读**、永不 `set`，独立于既有 `watchProxyChange`）；activity watcher（`tabs.onUpdated` loading + `idle.onStateChanged→active`）；顶层安装 + 幂等 + `onStartup`/`onInstalled`；时区三级 hint（①离线 `browser-geo-tz` 多边形 ②`ianaHint` 校验 ③经度粗估 `Etc/GMT±N`；②③可先做）；三路径（启动自动／手动 `SYNC_VPN`／自动 resync）；设置交互（手动设点关 `vpnSyncEnabled` 清缓存；`DISABLE_VPN_SYNC` 清 `lastSyncedIp` 并置空）；4 错误码；`#pane-location` UI（开关 + Sync Now/Re-sync + 检测 IP + tooltip/aria）；`MIN_REQUEST_INTERVAL=2000`。落点 新建 `src/omega-target-chromium-extension/src/coffee/vpn_sync.coffee`（或后台 `ui/vpn-sync.js`）、`background.coffee`（顶层 watcher + 启动）、`src/omega-target/src/options.coffee`（`geoSpoof` 字段 + `fromVpnSync`）、`ui/options.html` `#pane-location`、`ui/options.js`。
- 权限／网络：**新增 `idle`**（建议 `optional_permissions`；未授权降级为无活动触发）；`proxy`／`tabs`／`alarms`／`storage` 已有。网络：4 个 IP echo + 4 个 geo 服务 + 可选 geo-tz 分片（`…/geo-tz/8.1.6/`，206 range）。
- 降级：4 错误码（`IP_DETECTION_FAILED`／`GEOLOCATION_FAILED`／`IP_BLOCKED`／`NETWORK`）；端点冷却 60 s；全失败保留手输；`idle` 未授权仅少一路触发；无 geo-tz ① 时走 ②③；不干扰 VPN 扩展；**无任何 interval timer**（只用事件与闸门）。
- 验收（待实现后）：`test/vpn_sync.cjs`（fake timers/clock）：九步闸门顺序与各常量、换点稳定守卫两次一致才应用、冷却只停该端点兄弟继续、30 天 TTL、`handleSetLocation` 写设置并广播；E2E 本地 mock：4 个 echo 依次失败→第 3 个成功；geo mock → `getGeoSpoofConfig()` 的 `lat`/`lng`/`tzOffset` 更新；关闭同步清 `lastSyncedIp`；`npm test` 通过（全部为待实现后新写断言）。
- 风险／默认：🔒权限（`idle`）／🌐联网／📐规范／⚠️回归（与 `watchProxyChange` 共用 `onChange` 须隔离；缺 `SWITCH_SETTLE_MS` 会在 VPN 切换瞬间漏出真 ISP IP）｜默认 不变（缺省关闭）。

**P3-GEO-03 F1–F8 反指纹对照修复** · 覆盖 GEO 2.5.8 = 1 行 · 量 L×1
- 目标／落点：逐项修 F1–F8（`Date.prototype` writable 与 statics 键序；`supportedLocalesOf` enumerable；`RTCPeerConnection` class 形状；`getStats` async function；`Worker` `[[Prototype]]` 应为 `EventTarget`；`contentWindow` getter 名；iframe 覆盖继承顶层 `Function.prototype`；iframe 自己的 `Worker` 未包装）。落点 `ui/geospoof-page.js`（iframe 能力见 P1-GEO-10）。
- 权限／网络：无。
- 验收（待实现后）：`test/geospoof_stealth.cjs` 与 E2E `spoof-flow` 新增「干净 iframe 对照」断言（描述符 flags／`instanceof`／`[[Prototype]]`／`name`），逐 F 一条；`npm test` 通过。
- 风险／默认：📐规范／🧪验证（需真实浏览器对照）｜默认 不变。

**P3-GEO-04 Worker relay** · 覆盖 GEO 2.3.4 = 1 行 · 量 L×1
- 目标／落点：设置到达前先给页面一个中继 Worker，设置到达后再嵌套启动页面代码（`SETTINGS_WAIT_TIMEOUT=3000`；Chromium 可用）。落点 `ui/geospoof-page.js`、`ui/geospoof-content.js`、新建 `ui/geospoof-worker-relay.js`（加入 `manifest-chrome.json` 的 `web_accessible_resources` 与 `build/build.js` 复制清单）。
- 权限／网络：无。
- 验收（待实现后）：单测 mock 在设置未到前构造 `Worker` → 得到 relay 包装；设置到达后页面代码启动且 `getTimezoneOffset` 已伪装；`npm test` 通过。
- 风险／默认：📐规范（脚本 URL 解析）／⚠️回归（Worker 构造时序）｜默认 不变（`workerEnabled` 缺省 true）。

**P3-GEO-05 DOM 插入包装** · 覆盖 GEO 1.9.2 = 1 行 · 量 L×1
- 目标／落点：9 个入口（`appendChild`／`insertBefore`／`replaceChild`／`append`／`prepend`／`replaceWith`／`insertAdjacentElement`／`insertAdjacentHTML`／`innerHTML` setter）+ `MutationObserver` 兜底；仅对带偏移 ISO datetime 且「距当前 ≤10 s」的文本改写。落点 `ui/geospoof-page.js`（新增 DOM 模块段）。
- 权限／网络：无。
- 验收（待实现后）：`test/geospoof_dominsert.cjs`（mock `Element.prototype.innerHTML` 与 `appendChild` 后文本节点被改写）；E2E 对照；`npm test` 通过。
- 风险／默认：📐规范／⚠️回归（`innerHTML` setter 影响面大）｜默认 不变（仅 geo 启用时）。

**P3-GEO-06 每站点位置可视化编辑器与 filters 视图** · 覆盖 GEO 6.4.1(M)、6.4.2(M)、6.4.4(M)、6.4.5(S)、6.4.6(M)、6.4.7(M)、7.1.2(L)、7.1.5(L) = 8 行 · 量 L×2 M×5 S×1
- 目标／落点：列表屏（每行显示站点/地点/来源/状态）；Sites 多 chip（逗号或逐条；site groups／list token 可作一个 token，≤10）；Location 字段（复用 P2-GEO-04 搜索，或从 Favorites 选，`✕` 清空，Save 需至少一站点 + 一地点）；后台重校验 + IANA 时区解析（`TIMEZONE_UNAVAILABLE`）；8 个结构化错误码；Main 页站点提醒（`siteLocation_edit`/`useMain`/`hintVpn`/`reloadHint`）；每行状态（`statusSite`/`notUsed`/`somePages`/`srcMain`/`srcSite`/`srcEntry`）；filters 视图与子屏（Randomize 子屏等）。**现有 `#geo-site-locations` 文本协议保留为兼容输入，不删除**。落点 `ui/options.html` `#pane-location`、`ui/options.js`、`src/omega-target/src/options.coffee`（`SAVE_SITE_LOCATION` 等价校验与错误码）、`ui/geospoof-content.js`。
- 权限／网络：无新增；城市搜索字段走 P2-GEO-04（Nominatim）。
- 验收（待实现后）：`test/geospoof_siteloc.cjs`（保存/拒绝/各错误码）；E2E `geospoof-sites` 扩展：编辑器保存某站点 → 该站点 `getTimezoneOffset` 用新时区；删除 → 回落主位置；`npm test` 通过。
- 风险／默认：⚠️回归（`setGeoSpoofConfig` 调用时机与结构；保留文本协议兼容）｜默认 不变。

**P3-GEO-07 GeoSpoof 视图补齐（main 告警 / details 覆盖清单 / settings 三分组）** · 覆盖 GEO 7.1.1、7.1.3、7.1.4 = 3 行 · 量 M×3
- 目标／落点：最小可用继续用 options 页 `#pane-location`／`#pane-signals`，补 4 项告警（`warning_noLocationSet`、`warning_refreshPage`、`#restrictedPageNotice`、`#injectionWarning`）；`details` 覆盖清单（8 组 71 项，由注入层上报「实际已安装 API 名」）；settings 三分组（What sites see／Advanced／General）落现有 pane。落点 `ui/options.html`、`ui/options.js`、`ui/geospoof-page.js`（上报已安装清单）、`ui/geospoof-content.js`。
- 权限／网络：无。
- 验收（待实现后）：`ui_pages` 增「启用但无坐标 → 显示 `warning_noLocationSet`」；E2E `spoof-flow` 增 Details 组渲染且条目数 > 0；`npm test` 通过；`popup-scroll` 不塌陷。
- 风险／默认：⚠️回归（368 px 弹窗布局与弹窗滚动）｜默认 不变。

**P3-GEO-08 Onboarding `<dialog>` 三步引导** · 覆盖 GEO 7.5.1、7.5.2 = 2 行 · 量 M×1 S×1
- 目标／落点：首启用 `<dialog>` 三步（选输入方式 / 开 Location protection / 可选 WebRTC），`showModal` + 焦点困住 + Escape 可关，任何关闭方式都算完成；`onboardingCompleted` + `dismissed` 持久化防重开。落点 `ui/options.html`、`ui/options.js`（或 popup）。
- 权限／网络：无。
- 验收（待实现后）：jsdom 断言 `showModal` 被调用、关闭后 `onboardingCompleted===true`、再次打开不弹；`npm test` 通过。
- 风险／默认：📐规范（`<dialog>` 焦点语义）｜**默认 变**（首次打开显示引导，可关闭/跳过）。

**P3-GEO-09 Reported Language `match` 模式** · 覆盖 GEO 2.1.1(L)、3.5.5(S) = 2 行 · 量 L×1 S×1
- 目标／落点：`signalSpoof.localeMode` 三态 off／match／custom；`match` 由伪时区推国家 → 语言（`countryForTimezone` → `localeForCountry` 等价的内置静态表，**不联网**；t7 风险列的 `🌐` 指映射表体量）；站点位置时区参与 match（3.5.5）；`custom` 校验（2.1.2）见 P1-GEO-04。落点 新建 `ui/geospoof-locale-map.js`（静态表）、`ui/geospoof-page.js`、`ui/geospoof-content.js`、`src/omega-target/src/options.coffee`（`setSignalSpoofConfig`）、`ui/options.html` `#pane-signals`。
- 权限／网络：无（静态数据内置）。
- 验收（待实现后）：`test/geospoof_localemap.cjs`（Tokyo→ja-JP、New York→en-US、Paris→fr-FR、未知时区→不改写）；E2E 切 match 且每站点位置时区不同 → 两站点 `navigator.language` 分别对应；`npm test` 通过。
- 风险／默认：📐规范（表的准确性）／🧪验证｜默认 不变（缺省 off）。

<!-- END -->
