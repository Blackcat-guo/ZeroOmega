# 原版 ZeroOmega 全功能审计（基线 a7898ec）

> 审计对象：`D:\Users\Documents\Object\ZeroOmega-Chrome-Mobile`，HEAD `a7898ec`。
> 范围：`src/` 上游实现、`src/omega-locales` 词条、`src/omega-target-chromium-extension/overlay` 与 manifest。**不含** `ui/`（本仓库二创自制界面，仅用于核对缺口）。
> 本文件只做审计取证，不改任何源码。

## 0. 取证口径与可信度分层

| 等级 | 含义 | 标注 |
| --- | --- | --- |
| A | 本仓库 `src/` 有可执行实现 | 【码】 |
| B | 仅本地化词条（实现位于缺失的 `omega-web` UI 包） | 【词】 |
| C | 仅注释/引用/残留 | 【引】 |
| D | 引用存在但目标文件缺失 | 【缺】 |
| F | 本仓库二创新增，非上游原版 | 【二创】 |

两个关键基线事实，直接影响「原版 vs 合并版」判定：

1. **`src/` 已被二创改动**：`HEAD a7898ec` 在 `src/omega-target/src/options.coffee` 增加了站点白名单、GeoSpoof、常规设置、profile CRUD、同步 API 等（见 `git show --stat HEAD`：`src/omega-target/src/options.coffee` +135 行）。本文对每一处二创标【二创】，避免把二创能力算成上游原版。
2. **上游 UI 包 `src/omega-web` 不在本仓库**：`src/omega-target-chromium-extension/grunt/copy.coffee:1-6` 期望 `../omega-web/build`，实际 `src/omega-web` 不存在；`**/*.html` 只有 `overlay/popup-iframe.html`、`ui/options.html`、`ui/popup.html`。因此 272 条 `options_*` 词条中绝大多数只有词条证据（B 级），上游弹窗/选项页的 DOM 与交互无法逐行取证。这一点必须在差距矩阵中显式标注，不能当作「上游没有」。

## 1. Profile 类型（7 种用户可见 + 3 个兼容别名）

> 证据主文件：`src/omega-pac/src/profiles.coffee`。

| # | 用户可见类型 | profileType | 核心字段 | 语义 | 证据 |
| --- | --- | --- | --- | --- | --- |
| 1 | 系统代理 | `SystemProfile` | 无 | 扩展不接管，交还浏览器/系统 | `profiles.coffee:256-258`；内置定义 `34-44` |
| 2 | 直接连接 | `DirectProfile` | 无 | 全部直连，可作为被引用目标 | `profiles.coffee:259-262`；内置 `34-39` |
| 3 | 固定服务器 | `FixedProfile` | `scheme`、`host`、`port`、`proxyDNS`、`auth`、`bypassList`、`proxyForHttp/Https/Ftp`、`fallbackProxy` | 单代理/按协议分代理 + 绕过列表 | `profiles.coffee:263-349` |
| 4 | 自动切换 | `SwitchProfile` | `rules[]`、`defaultProfileName` | 条件规则链，未命中走默认 | `profiles.coffee:394-444`；create `397-399` |
| 5 | PAC 脚本 | `PacProfile` | `pacUrl`、`pacScript` | 远程 PAC 或手写脚本 | `profiles.coffee:350-393`；create `352-357` |
| 6 | 规则列表 | `RuleListProfile` | `format`、`ruleList`、`sourceUrl`、`headers`、`matchProfileName`、`defaultProfileName`、`pacScript` | 订阅三种文本格式并解析成规则 | `profiles.coffee:446-519`；update `499-519` |
| 7 | 虚拟模式 | `VirtualProfile` | `defaultProfileName`（即 target）、可选 `rules` | 引用另一个 profile；无独立实现，等同 SwitchProfile | `profiles.coffee:445`；`options.coffee:633-645` |

兼容别名（不是独立用户类型）：

| 别名 | 指向 | 证据 |
| --- | --- | --- |
| `AutoDetectProfile`（WPAD 自动检测） | `PacProfile` | `profiles.coffee:393` |
| `SwitchyRuleListProfile` | `RuleListProfile`（format=Switchy） | `profiles.coffee:520`、`60-63` |
| `AutoProxyRuleListProfile` | `RuleListProfile`（format=AutoProxy） | `profiles.coffee:521`、`60-63` |

### 1.1 FixedProfile 字段逐项

| 字段 | 说明 | 证据 |
| --- | --- | --- |
| `scheme` | `http` / `https` / `socks4` / `socks5`（PAC 映射 `PROXY` / `HTTPS` / `SOCKS` / `SOCKS5`） | `profiles.coffee:53-58`；`parseHostPort` `70-80` |
| `host` / `port` | 代理端点；端口缺省 80 | `profiles.coffee:70-80` |
| `proxyForHttp` / `proxyForHttps` / `proxyForFtp` | 按协议分支；`fallbackProxy` 兜底 | `profiles.coffee:46-51`、`280-297`、`323-341` |
| `proxyDNS` | SOCKS 远程 DNS 开关（Firefox 生效；Chrome 无对应 API） | `proxy_impl_firefox.coffee:145-147`；`proxy_impl_listener.coffee:112-114`；词条 `options_proxy_proxyDNS` / `options_proxy_proxyDNSHelp` |
| `auth` | 按 `proxyForHttp/Https/Ftp/fallbackProxy` 分别给 `{username,password}`，`all` 为兜底 | `profiles.coffee:290`、`296`；`proxy_auth.coffee:35-58` |
| `bypassList` | BypassCondition 数组；新建默认 `127.0.0.1`、`[::1]`、`localhost` | `profiles.coffee:265-279`；`default_options.coffee:17-30` |

### 1.2 SwitchProfile

- `rules[] = {condition, profileName, note?, isTempRule?}`；`defaultProfileName` 缺省 `direct`（`profiles.coffee:397-399`）。
- 匹配按数组顺序首个命中（`profiles.coffee:418-422`）；PAC 编译为 if 链（`423-444`）。
- 引用重命名/替换：`replaceRef`（`408-417`）、`directReferenceSet`（`400-406`）。
- 临时规则复用该类型：`options.coffee:937-993`（见 §6.3）。

### 1.3 PacProfile

- `pacUrl` 非 `file://` 才可被别的 profile 引用（`profiles.coffee:351`）；`file://` 上游标注为不可内联。
- 新建默认脚本 `function FindProxyForURL(...){return "DIRECT";}`（`352-357`）。
- `updateUrl` 返回 `pacUrl`（`378-382`）；下载时接受 `application/x-ns-proxy-autoconfig`、`application/x-javascript-config`，拒绝 HTML（`383-388`、`fetch_url.coffee:60-85`）。
- `update()` 把远程内容写入 `pacScript`（`389-392`）；编译时原样内联并加 `/* End of PAC */` 结尾保护（`358-377`）。

### 1.4 RuleListProfile

- 三套文本格式由两个解析器承担：`Switchy` 解析器同时识别 `[SwitchyOmega Conditions]`（omega 格式）与 `#BEGIN/#END`（Switchy 旧格式），`AutoProxy` 解析器识别明文或 base64（`rule_list.coffee:8-52`、`54-175`；`omegaPrefix` `55`；`parseLegacy` `140-175`；`parseOmega` `177-268`）。
- `format` 缺省由 profileType 推导（`profiles.coffee:60-63`、`449-454`）；可用格式列表 `ruleListFormats`（`65-68`）。
- `headers[] = {name,value}` 用于下载（`options.coffee:806-809`）。
- `sourceUrl` → `updateUrl`（`profiles.coffee:492`），配合 `-downloadInterval` 定时更新（§7.4）。
- `matchProfileName` 是普通规则命中目标，`defaultProfileName` 是 `@@`/`!`/兜底目标（`rule_list.coffee:20-52`、`63-66`、`177-268`）。
- `parseOmega` 支持 `@with result(s)`、`@note`、`!` 排除、`*` 兜底（`rule_list.coffee:201-267`）。
- `update()` 自动探测格式并重建 `pacScript`（`profiles.coffee:499-519`）。

### 1.5 VirtualProfile

- 无独立 handler：`'VirtualProfile': 'SwitchProfile'`（`profiles.coffee:445`），因此 `defaultProfileName` 就是「目标 profile」，`rules` 可空。
- 选项页/角标按 `defaultProfileName` 展开显示（`background.coffee:132-135`、`390-396`；`options.coffee:633-645`）。
- **`includeOtherProfiles` 在本仓库无任何命中**（全仓 grep 0 条）。该字段是 SwitchyOmega 早期 wiki 概念，现代上游代码已不存在；审计结论：字段级能力 = `defaultProfileName`（target）+ 可选 `rules`，不实现「包含其他 profile」语义。

### 1.6 内置与默认 profile

| 项 | 名称 | 颜色 | 证据 |
| --- | --- | --- | --- |
| 内置 | `direct`（DirectProfile） | `#aaaaaa` | `profiles.coffee:34-39` |
| 内置 | `system`（SystemProfile） | `#000000` | `profiles.coffee:40-44` |
| 默认 | `proxy`（FixedProfile，http 8080，bypass 3 条） | `#99ccee` | `default_options.coffee:16-37` |
| 默认 | `auto switch`（SwitchProfile，2 条规则） | `#99dd99` | `default_options.coffee:39-59` |

其他通用字段：`name`、`color`、`profileType`、`revision`、`builtin`、`lastUpdate`、`sha256`（下载去重）。（`profiles.coffee:140-154`；`options.coffee:816-827`）

## 2. 条件类型（12 种）

> 证据主文件：`src/omega-pac/src/conditions.coffee`。`requestFromUrl` 统一出 `{url, host, scheme}`（`8-14`）。

| # | conditionType | 缩写（typeFromAbbr 可解析） | 字段 | 匹配语义 | 证据 |
| --- | --- | --- | --- | --- | --- |
| 1 | `TrueCondition` | `True` | 无 | 恒真 | `230-236` |
| 2 | `FalseCondition` | `False`、`Disabled` | 可选 `pattern`（仅保存文本） | 恒假 | `238-246` |
| 3 | `UrlRegexCondition` | `UR`、`URegex`、`UrlR`、`UrlRegex` | `pattern` | 整 URL 正则 | `248-254` |
| 4 | `UrlWildcardCondition` | `U`、`UW`、`Url`、`UrlW`、`UWild`、`UWildcard`、`UrlWild`、`UrlWildcard` | `pattern`，`\|` 分隔多模式，`*`/`?` | 整 URL 通配 | `256-266` |
| 5 | `HostRegexCondition` | `R`、`HR`、`Regex`、`HostR`、`HRegex`、`HostRegex` | `pattern` | host 正则 | `268-274` |
| 6 | `HostWildcardCondition` | 空串、`H`、`W`、`HW`、`Wild`、`Wildcard`、`Host`、`HostW`、`HWild`、`HWildcard`、`HostWild`、`HostWildcard` | `pattern`，`\|` 分隔；`.x`→`*.x`；`*.` 含子域、`**.` 含多级 | host 通配 | `276-298` |
| 7 | `BypassCondition` | `B`、`Bypass` | `pattern`：`scheme://`、`ip/cidr`、`host:port`、`host`、`<local>` | 绕过匹配（scheme/host/ip/port） | `300-439`；`<local>` 语义 `366-385` |
| 8 | `KeywordCondition` | `K`、`KW`、`Keyword` | `pattern` | 仅 `http` 且 URL 含子串 | `441-465` |
| 9 | `IpCondition` | `Ip` | `ip` + `prefixLength`（v4/v6） | 主机 IP 落在子网 | `467-577` |
| 10 | `HostLevelsCondition` | `Lv`、`Level`、`Levels`、`HL`、`HLv`、`HLevel`、`HLevels`、`HostL`、`HostLv`、`HostLevel`、`HostLevels` | `minValue`、`maxValue` | 按 `.` 计数域名层数 | `579-611` |
| 11 | `WeekdayCondition` | `WD`、`Week`、`Day`、`Weekday` | `days`（7 字符位图）或 `startDay`/`endDay`（0=周日） | 星期匹配 | `613-659` |
| 12 | `TimeCondition` | `T`、`Time`、`Hour` | `startHour`、`endHour`（0-23） | 小时区间 | `661-686` |

补充事实：

- 文本互转：`Conditions.str` / `fromStr`（`37-73`），规则列表编辑器与规则列表格式共用同一语法。
- `BypassCondition` 会归一化 IP、IPv6 加括号、端口生成 URL 正则（`313-365`）；`<local>` 对齐 Chromium 语义（`366-385`）。
- IPv6 子网在 PAC 中优先 `isInNetEx`，不存在时回退 `isInNet`（`539-562`）。
- `HostLevels`/`Time` 的小区间编译成字符位图比较以减小 PAC 体积（`119-184`）。

## 3. 选项键与设置组

### 3.1 `-` 前缀选项键：本仓库可证 14 个

| # | 键 | 缺省值 | 作用 | 证据 |
| --- | --- | --- | --- | --- |
| 1 | `-enableQuickSwitch` | `false` | 点击图标轮换 quick switch，不弹窗 | `default_options.coffee:5`；`options.coffee:198-206` |
| 2 | `-refreshOnProfileChange` | `true` | 切换后刷新当前页 | `default_options.coffee:6`；`options.coffee:436-447` |
| 3 | `-startupProfileName` | `""` | 浏览器启动时应用 | `default_options.coffee:7`；`options.coffee:267-287` |
| 4 | `-quickSwitchProfiles` | `[]` | 轮换名单（<2 个自动禁用） | `default_options.coffee:8`；`options.coffee:561-567` |
| 5 | `-revertProxyChanges` | `true` | 代理被外部改动时回滚 | `default_options.coffee:9`；`options.coffee:1664-1691` |
| 6 | `-confirmDeletion` | `true` | 删除前确认 | `default_options.coffee:10`；词条 `options_confirmDeletion` |
| 7 | `-showInspectMenu` | `true` | 显示元素检查菜单 | `default_options.coffee:11`；`options.coffee:526-531` |
| 8 | `-addConditionsToBottom` | `false` | 新条件追加到末尾而非顶部 | `default_options.coffee:12`；`options.coffee:1394-1403` |
| 9 | `-showResultProfileOnActionBadgeText` | `false` | 角标显示命中 profile 名 | `default_options.coffee:13`；`background.coffee:208-212` |
| 10 | `-showExternalProfile` | `true` | 是否显示外部代理配置 | `default_options.coffee:14`；`options.coffee:513-518` |
| 11 | `-downloadInterval` | `1440` 分钟 | 规则列表/PAC 自动更新间隔，0=从不 | `default_options.coffee:15`；`options.coffee:524-525`、`719-725` |
| 12 | `-builtinProfiles` | 无缺省 | 覆盖内置 profile 的颜色等 | `profiles.coffee:24-31`；`options.coffee:473` |
| 13 | `-customCss` | 无缺省 | 自定义 CSS（写入 state 前压缩） | `options.coffee:92-94`、`509-511` |
| 14 | `-monitorWebRequests` | 无缺省（未设时按 true） | 网络请求监控开关 | `options.coffee:532-537` |

**与任务书的偏差**：任务书写「16 个 `-` 键」，本仓库穷尽检索（单/双引号、coffee/js/html）只能证到 14 个；`options_theme` 词条存在但全仓无 `-theme` 键，`omega-web` UI 包缺失使 UI 独占键无法取证。差额 2 个应在拿到上游 `omega-web` 后补核，不应默认为已覆盖。

### 3.2 非 `-` 顶层键

| 键 | 含义 | 证据 |
| --- | --- | --- |
| `schemaVersion` | 当前 3（1→2→3 迁移） | `default_options.coffee:2`；`options.coffee:330-362` |
| `siteProxyRules` / `siteProxyEnabled` / `siteProxySubresourceEnabled` | 站点白名单【二创】 | `default_options.coffee:3-4`；`options.coffee:27-29`、`1014-1087` |
| `geoSpoof` / `signalSpoof` | 位置/信号伪装配置【二创】 | `options.coffee:1089-1219` |
| `+profileName` | 每个 profile 一个键 | `profiles.coffee:93-118` |

### 3.3 设置组 `options_group_*`：23 组（另 3 个 tab）

| 组 msgid | 对应设置 | 关联键/证据 |
| --- | --- | --- |
| `options_group_miscOptions` | 常规杂项 | `-confirmDeletion` 等 |
| `options_group_keyboardShortcut` | 快捷键 | `options_menuShortcutConfigure/Help/More`；`omega_target_web.coffee:206-207` |
| `options_group_switchOptions` | 自动切换 | `SwitchProfile.rules` |
| `options_group_proxyChanges` | 代理变更处理 | `-revertProxyChanges`、`-showExternalProfile` |
| `options_group_conflicts` | 冲突优先级 | `options_conflicts_introduction/higherPriority/lowerPriority` |
| `options_group_networkRequests` | 网络请求监控 | `-monitorWebRequests`；`popup_configureMonitorWebRequests` |
| `options_group_importExportProfile` | profile 导入导出 | `options_exportProfileHelp`、`options_profileExportRuleList` |
| `options_group_importExportSettings` | 全部选项导入导出/备份 | `options_downloadOptions`、`options_makeBackup`、`options_restoreLocal/Online` |
| `options_group_syncing` | 同步 | `options_syncBackend*`、`options_syncUri*` |
| `options_group_proxyServers` | 固定代理服务器 | `proxyForHttp/Https/Ftp`、`fallbackProxy` |
| `options_group_bypassList` | 绕过列表 | `bypassList` |
| `options_group_pacUrl` | PAC 地址 | `PacProfile.pacUrl` |
| `options_group_pacScript` | PAC 脚本 | `PacProfile.pacScript` |
| `options_group_virtualProfile` | 虚拟模式 | `VirtualProfile.defaultProfileName` |
| `options_group_virtualProfileReplace` | 虚拟模式替换引用 | `options_virtualProfileReplace*` |
| `options_group_ruleListConfig` | 规则列表配置 | `format`、`sourceUrl`、`matchProfileName` |
| `options_group_ruleListResult` | 结果 profile | `options_ruleListDefaultProfile` |
| `options_group_ruleListUrl` | 订阅地址/更新 | `-downloadInterval`、`options_downloadProfileNow` |
| `options_group_ruleListHeaders` | 自定义请求头 | `headers[]` |
| `options_group_ruleListText` | 规则文本编辑 | `ruleList`、`options_ruleListLineCount` |
| `options_group_switchRules` | 规则表格 | `options_addRule` 系列（`options_addCondition`、`options_cloneRule`…） |
| `options_group_conditionHelp` | 条件帮助 | `condition_help_*` 10 条 |
| `options_group_attachProfile` | 「附加到当前 profile」 | `options_attachProfile`、`options_attachProfileHelp` |

设置页 tab：`options_tab_general`、`options_tab_importExport`、`options_tab_ui`（另 `options_title`、`options_reset`、`options_apply`）。主题：`options_theme` 词条存在，对应 `-customCss` 机制（`options.coffee:509-511`），无独立 `-theme` 键。

## 4. 弹窗（25 条 `popup_*` 词条背后的能力）

| # | msgid | 能力 | 代码锚点 |
| --- | --- | --- | --- |
| 1 | `popup_title` | 弹窗标题 | — |
| 2 | `popup_addCondition` | 为当前站点加条件到 SwitchProfile | `options.coffee:1372-1408`；`popup.js:74-76` |
| 3 | `popup_addConditionTo` | 选择条件的目标 profile | `options.coffee:1379-1381` |
| 4 | `popup_requestErrorHeading` | 请求错误区块标题 | `options.coffee:334-369` |
| 5 | `popup_requestErrorCount` | 每标签错误计数 | `web_request_monitor.coffee:163-222`；`options.coffee:249-267` |
| 6 | `popup_requestErrorWarning` | 错误告警文案 | — |
| 7 | `popup_requestErrorWarningHelp` | 告警帮助 | — |
| 8 | `popup_requestErrorAddCondition` | 从失败请求直接加条件 | `options.coffee:1372` |
| 9 | `popup_requestErrorCannotAddCondition` | 当前 profile 不可加条件提示 | `options.coffee:1374-1378` |
| 10 | `popup_externalProfile` | 外部代理配置区块 | `options.coffee:1664-1691` |
| 11 | `popup_externalProfileName` | 外部配置名称 | `options.coffee:1681-1689` |
| 12 | `popup_proxyNotControllable_app` | 被其他扩展控制 | `background.coffee:346-354` |
| 13 | `popup_proxyNotControllable_policy` | 被策略控制 | 同上 |
| 14 | `popup_proxyNotControllable_disabled` | 被外部 API 禁用 | `external_api.coffee:48-52` |
| 15 | `popup_proxyNotControllable_upgrade` | 已知扩展版本过低 | `external_api.coffee:49-52`；`knownExts` `9-10` |
| 16 | `popup_proxyNotControllable_unknown` | 未知原因 | `options.coffee:159-168` |
| 17 | `popup_proxyNotControllableDetails` | 详情文案 | `options.coffee:171-186` |
| 18 | `popup_proxyNotControllableDetails_upgrade` | 升级详情 | `external_api.coffee:52` |
| 19 | `popup_proxyNotControllableManage` | 打开扩展管理页 | `omega_target_web.coffee:204-205` |
| 20 | `popup_configureMonitorWebRequests` | 跳转网络监控设置 | `options.coffee:219-288` |
| 21 | `popup_errorLog` | 错误日志（OmegaDebug 下载 zip） | `omega_debug.coffee:17-35`；`log_error.coffee:1-10` |
| 22 | `popup_reportIssues` | 反馈问题（带日志模板） | `omega_debug.coffee:57-84`；`background_preload.coffee:28-32` |
| 23 | `popup_issueTemplate` | issue 模板 | `omega_debug.coffee:68-70` |
| 24 | `popup_reload` | 重载扩展 | `background_preload.coffee:33-37`、`62-63` |
| 25 | `popup_showOptions` | 打开选项页 | `background_preload.coffee:38-43`、`60-61`；`omega_target_web.coffee:147-165` |

弹窗数据来源：`getPageInfo` 返回 `{url, domain, subdomain, tempRuleProfileName, errorCount}`，并处理 `chrome://errorpage/?lasturl=` 与 `#` 检查态（`options.coffee:334-369`）。上游弹窗 DOM 位于缺失的 `omega-web`，本仓库 `ui/popup.html` 是二创实现。

## 5. 右键菜单、browserAction、命令

### 5.1 右键菜单 7 条词条（实际 9 个菜单项）

| # | msgid | 菜单项 | 上下文 | 证据 |
| --- | --- | --- | --- | --- |
| 1 | `contextMenu_inspectPage` | 检查页面 | page（**代码已注释**） | `inspect.coffee:25-33` |
| 2 | `contextMenu_inspectFrame` | 检查框架 | frame | `inspect.coffee:35-41` |
| 3 | `contextMenu_inspectLink` | 检查链接 | link | `inspect.coffee:43-49` |
| 4 | `contextMenu_inspectElement` | 检查元素 | image/video/audio | `inspect.coffee:51-61` |
| 5 | `contextMenu_enableQuickSwitch` | 启用快速切换（checkbox） | action | `background_preload.coffee:10-16`；`options.coffee:62-75` |
| 6 | `contextMenu_networkMonitor` | 打开网络监控页 | action | `background_preload.coffee:18-22`、`49-51` |
| 7 | `contextMenu_tempRulesManager` | 打开临时规则管理页 | action | `background_preload.coffee:23-27`、`52-59` |

另有 3 个 action 菜单项复用 `popup_*` 词条：`reportIssue`、`reload`、`options`（`background_preload.coffee:28-43`、`47-66`）。合计 9 个菜单项、7 条专属词条。

### 5.2 browserAction 16 条词条

| # | msgid | 用途 | 证据 |
| --- | --- | --- | --- |
| 1 | `browserAction_titleNormal` | 静态标题 | 上游 UI（B 级） |
| 2 | `browserAction_titleWithResult` | 标题含当前/命中 profile 与规则详情 | `background.coffee:215-219`、`400-401` |
| 3 | `browserAction_titleInspect` | 检查模式标题 | `background.coffee:328-331` |
| 4 | `browserAction_titleExternalProxy` | 外部代理提示 | `background.coffee:408-409` |
| 5 | `browserAction_titleDownloadFail` | 下载失败角标（**当前被注释**） | `options.coffee:150-155` |
| 6 | `browserAction_titleNewerOptions` | 选项版本较新提示 | 上游 UI（B 级） |
| 7 | `browserAction_titleOptionError` | 选项错误提示 | 上游 UI（B 级） |
| 8 | `browserAction_directResult` | 规则详情里的 DIRECT 文案 | `background.coffee:157`、`168` |
| 9 | `browserAction_defaultRuleDetails` | 默认规则说明 | `background.coffee:152-154` |
| 10 | `browserAction_attachedPrefix` | 附加 profile 前缀 | `background.coffee:177-180` |
| 11 | `browserAction_tempRulePrefix` | 临时规则前缀 | `background.coffee:174-176` |
| 12 | `browserAction_profileDetails_SystemProfile` | 系统代理详情 | `options.coffee:313-323` |
| 13 | `browserAction_profileDetails_DirectProfile` | 直连详情 | `options.coffee:300-311` |
| 14 | `browserAction_profileDetails_PacProfile` | PAC 详情 | `options.coffee:320-321` |
| 15 | `browserAction_profileDetails_SwitchProfile` | 自动切换详情 | `options.coffee:322-323` |
| 16 | `browserAction_profileDetails_RuleListProfile` | 规则列表详情 | `options.coffee:315-316` |

角标体系：结果色+当前色合成图标（`background.coffee:86-118`）、`-showResultProfileOnActionBadgeText` 4 字符文本（`208-212`）、`profile_direct_badge_text`/`profile_system_badge_text`、逐标签页错误计数（`options.coffee:249-267`）、检查态 `#`（`background.coffee:332-335`）、代理不可控 `=`/`?`/`X`（`options.coffee:171-186`；`external_api.coffee:52`）。

### 5.3 commands 快捷键

- 仅 1 条命令：`_execute_action`，默认 `Alt+Shift+O`（`overlay/manifest.json:36-38`；`manifest-chrome.json:36-42`）。
- 快捷键配置入口：`options_group_keyboardShortcut`、`options_menuShortcutConfigure/Help/More`；`openShortcutConfig` 打开 `chrome://extensions/configureCommands`（`omega_target_web.coffee:206-207`）。

## 6. Inspect、网络监控、临时规则

### 6.1 Inspect（元素检查）

- 菜单仅 `frame/link/element` 三类（`inspect.coffee:35-61`），`inspectPage` 被注释（`25-33`）。
- 点击后取 `frameUrl/linkUrl/srcUrl`，调用注入的 `onInspect`（`inspect.coffee:71-84`）。
- 效果：设置 `inspectUrl` state、标题显示该 URL 的匹配结果、角标 `#`（`background.coffee:311-335`）；再次检查同 URL 恢复默认（`311-317`）。
- 开关：`-showInspectMenu`（`options.coffee:526-531`）。
- 限制：`inspectPage` 不可用；无独立 Inspect 子页，只有标题/角标态。

### 6.2 网络监控页

- 数据层：5 个 webRequest 监听、`MAXREQUESTCACHE=1000`、按标签统计 `ongoing/error/done`、按 baseDomain 汇总错误数（`web_request_monitor.coffee:4`、`17-47`、`163-222`）。
- 端口协议：`network-inspect` 端口接收 `init`（`options.coffee:22-54`）；`tabRequestInfo` 端口推送 `{errorCount, summary}`（`219-288`）。
- 入口：action 右键 `network` → `popup/network/index.html?tabId=`（`background_preload.coffee:49-51`）。
- **`popup/network/index.html` 在本仓库不存在**【缺】；上游该页在 `omega-web` 内。当前二创版没有等价页面。

### 6.3 临时规则

- `addTempRule(domain, profileName, toggle)`：1 强制加、-1 强制删、0/null 切换；生成 `HostWildcardCondition *.domain` 的临时 SwitchProfile（`options.coffee:937-993`）。
- 持久化：MV3 下写入 `chrome.storage.session`（`options.coffee:103-140`）；临时规则前缀 `browserAction_tempRulePrefix`。
- 管理页：`popup/temp_rules/index.html`（`background_preload.coffee:52-59`），**本仓库缺失**【缺】；`getTempRules` 桥接在 `omega_target_popup.js:77-79`。

### 6.4 子页存在性核对

| 引用路径 | 引用处 | 本仓库状态 |
| --- | --- | --- |
| `popup/index.html` | `manifest.json:23`、`manifest-chrome.json:23`、`options.coffee:85` | 【缺】上游页缺失；构建时由 `ui/popup.html` 生成二创页（`build/build.js:92`） |
| `popup/network/index.html` | `background_preload.coffee:50` | 【缺】 |
| `popup/temp_rules/index.html` | `background_preload.coffee:53` | 【缺】 |
| `options.html` | `manifest.json:30-35` | 【缺】上游页缺失；由 `ui/options.html` 生成（`build/build.js:94`） |
| `popup-iframe.html` | `manifest.json:23` | 【码】`overlay/popup-iframe.html` |
| `../omega-web/build` | `grunt/copy.coffee:1-6` | 【缺】整个 UI 包缺失 |

## 7. 同步、导入导出、订阅更新

### 7.1 三套同步后端

| 后端 | 机制 | 证据 |
| --- | --- | --- |
| 浏览器内置 `storage.sync` 增强 | 把 `{gistId,gistToken,lastGistCommit,syncUsername,syncBackendType}` 写入 `chrome.storage.sync` 的 `zeroOmegaSync` 键，实现跨设备免配置 | `options_sync.coffee:10`、`228-260`；`background.coffee:9`、`259-307` |
| GitHub Gist | 文件 `ZeroOmega.json`；`PATCH /gists/{id}`；commit 用 `history[0].version`；支持直接粘贴 gist URL（自动取末段 id） | `sync_impl_gist.coffee:3-4`、`12-68` |
| WebDAV | 目录 `<uri>/zeroomega/`；`MKCOL` 建目录；提交号文件 `zeroomega-commit.txt`；数据文件 `zeroomega-<commit>.json`；20 字节随机 hex 提交号；Basic/Bearer 自协商，Digest 明确报错不支持 | `sync_impl_webdav.coffee:3-5`、`15-156` |

同步实现选择：`syncBackendType=webdav` 走 WebDAV，其余走 Gist（`sync_impl.coffee:29-35`）。

### 7.2 同步状态机与冲突

- 状态值：`pristine` / `sync` / `conflict` / `disabled` / `unsupported`（`options.coffee:140-190`、`1700-1802`）。
- 推送去抖 1000ms、限速 10 次/分钟（`options_sync.coffee:23`、`47`、`99-108`）；远端轮询 `omega.syncCheck` 每 5 分钟（`sync_storage.coffee:264-267`）；本地写入后 600ms 推送（`sync_storage.coffee:121`）。
- 冲突 UI：`options_group_conflicts`、`options_syncConflictAlert/Help`、`options_syncEnableForce`、`options_syncPristineHelp`。
- 不支持时：`options_syncUnsupportedHelp`（`options.coffee:140`、`1702-1703`）。

### 7.3 导入导出与备份

| 能力 | 词条/实现 | 证据 |
| --- | --- | --- |
| 导出全部选项 JSON | `options_downloadOptions`、`options_downloadOptionsHelp` | 上游 UI（B 级）；`parseOptions` 支持 JSON/base64（`options.coffee:369-381`） |
| 导出 profile 为 PAC | `options_exportPacFile/Help`、`options_profileExportPac` | `options.coffee:612-617`（`pacForProfile`） |
| 导出旧规则列表 | `options_exportLegacyRuleList/Help`、`options_profileExportRuleList/Help` | `rule_list.coffee:88-113`（`compose`，含 `@with result` 与排除模式） |
| 本地备份 | `options_makeBackup/Help` | 上游 UI（B 级） |
| 本地恢复 | `options_restoreLocal/Help` | 上游 UI（B 级） |
| 在线恢复（Gist/WebDAV） | `options_restoreOnline`、`options_restoreOnlinePlaceholder`、`options_restoreOnlineSubmit` | 上游 UI（B 级） |
| 导入结果提示 | `options_importSuccess`、`options_importFormatError`、`options_importDownloadError` | 上游 UI（B 级） |
| 重置全部选项 | `options_reset`、`options_resetOptionsConfirm`、`options_modalHeader_resetOptions` | `omega_debug.coffee:36-56`（`resetAllOptions` + 清 IndexedDB + reload） |

### 7.4 订阅下载与更新

- 定时：`-downloadInterval` > 0 时 `alarms.create('omega.updateProfile')`（`options.coffee:524-525`、`719-725`；`chrome options.coffee:56-61`、`290-298`）。
- 立即更新：`options_downloadProfileNow`、`options_pacScriptLastUpdate`、`options_ruleListLastUpdate`。
- 请求头：`headers[]`（`options.coffee:806-809`）；内容类型白名单与 HTML 拒绝（`fetch_url.coffee:48-85`）。
- 去重与缓存：`sha256` + `lastUpdate`（`options.coffee:816-827`）；PAC 缓存键含 profile revision 与站点规则（`proxy_impl.coffee:36-83`）。
- 错误分类：`options_profileDownloadError_*`（ContentTypeRejected/HttpError/HttpNotFound/HttpServer/Network）与 `errors.coffee`。

## 8. 代理认证、proxyDNS、外部控制 API

### 8.1 proxyAuth

- 注册 `webRequest.onAuthRequired`（blocking）+ `onCompleted/onErrorOccurred` 清理（`proxy_auth.coffee:11-32`）。
- 按 `host:port` 建凭据表；同一代理多套凭据按尝试次数轮换，耗尽后回退 `auth.all`（`35-58`、`63-87`）。
- 只处理 `details.isProxy`（`64`）。
- 风险提示词条：`options_proxy_authNotSupported`、`options_proxy_authAllWarningPac`、`options_proxy_authAllWarningPacScript`、`options_proxy_authAllWarningPacUrl`、`options_proxy_authReferencedWarning`。
- Chrome 权限：`webRequestAuthProvider`（`manifest-chrome.json:51`）。

### 8.2 proxyDNS

- profile 级布尔字段；Firefox 的 `proxyInfo.proxyDNS=true` 显式开启 SOCKS 远程 DNS（`proxy_impl_firefox.coffee:130-153`；`proxy_impl_listener.coffee:97-120`），`browser.proxy.settings` 路径也透传 `proxyDNS`（`proxy_impl_firefox.coffee:52`）。
- Chrome 无对应 API：`SettingsProxyImpl` 不下发该字段（`proxy_impl_settings.coffee:58-88` 只处理 fixed_servers 规则）。

### 8.3 外部控制 API（onConnectExternal）

- 监听 `chrome.runtime.onConnectExternal`（`external_api.coffee:12-17`）。
- 白名单：`padekgcemlokbadohgkifijomclgjgif`，权限等级 8/16/32（`9-11`、`32-38`）。
- 动作：`getOptions`（≥8）、`disable`（≥16，切 system + 角标 + 换 popup 到 iframe）、`enable`（恢复 profile/popup/quick switch）（`40-67`）。
- 禁用期间角标 `X` 绿色、原因 `disabled/upgrade`（`48-55`）；`re-enable` 在端口断开时自动恢复（`21-30`、`17`）。
- 与 `-revertProxyChanges` 联动：外部 API 禁用时跳过代理变更回滚（`background.coffee:340-341`）。

### 8.4 SwitchySharp 集成（休眠）

- 代码完整（连接 `dpplabbmogkhghncfbfdeeokoefdjegm`，握手 `disable`/`getOptions`，5 秒重连），但调用点被 `and false` 永久关闭（`background.coffee:256-258`；`switchysharp.coffee:6-57`）。审计按「存在但不可用」记录，不计入 Chrome 可用功能。

## 9. 国际化

- 27 个语言目录（`src/omega-locales/*/LC_MESSAGES/omega-web.po`）：ach、cs、de、en_US、es、es_AR、fa、fr、he_IL、is、it、ja、lzh、nb_NO、nl、pl、pt、pt_BR、ru、si、sk、sl、tr、uk、zh_CN、zh_Hant、zh_TW。
- `en_US` 共 **381** 个 msgid（382 条 `msgid` 行含头部空串）。
- 前缀分布：`options_*` 272（含 23 个 `options_group_*`、3 个 tab）、`condition_*` 27、`popup_*` 25、`browserAction_*` 16、`about_*` 10、`contextMenu_*` 7、`ruleList_*` 6、`dialog_*` 4、`profile_*` 4、`manifest_*` 3、`inputClear_*` 2、`ruleListFormat_*` 2、`add_temp_condition`、`appNameShort`、`upgrade_profile_auto`。
- 词条异常：存在 `condition_FalseCondition` 与 `condition_help_FalseCondition`，无 `condition_TrueCondition`；无 `condition_*Bypass*` 名称词条（Bypass 在 UI 中走单独 bypassList 区块）。
- 构建：`build/locales.js` 将 PO 转为 `_locales/*/messages.json`；`overlay/manifest.json:14` `default_locale: en`。

## 10. Chrome 平台不支持 / 降级项（标注原因，不删除）

| # | 能力 | 上游实现 | Chrome 现状与原因 |
| --- | --- | --- | --- |
| 1 | SystemProfile 写入 PAC | `profiles.coffee:256-258` 直接抛错 | PAC 无法表达「交还系统」；Chrome 走 `chrome.proxy.settings.clear()`（`proxy_impl_settings.coffee:12-15`） |
| 2 | PAC 本地文件 `file://` | `profiles.coffee:351` 不可内联；`proxy_impl_settings.coffee:31-33` 仅在无脚本时下发 url | Chrome MV3 禁止 `file://` PAC，需 http(s) 或 data |
| 3 | FTP 代理 | `schemes` 含 `ftp`（`profiles.coffee:49`）；`proxyForFtp`（`280-341`） | Chrome 88+ 已移除 FTP 客户端；`fixed_servers.rules.proxyForFtp` 无流量可承接，PAC 返回 FTP 亦被忽略。字段保留用于 Firefox/旧版兼容 |
| 4 | 每请求 full-URL 分流 | `ListenerProxyImpl.features=['fullUrl','socks5Auth']`（`proxy_impl_listener.coffee:8-9`）依赖 `browser.proxy.onRequest` | Chrome 无 `proxy.onRequest`；只能 PAC（`fullUrlHttp` feature，`proxy_impl_settings.coffee:9`）；`fixed_servers` 模式不支持 URL 条件（词条 `condition_alert_fullUrlLimitation`） |
| 5 | proxyDNS（SOCKS 远程 DNS） | `proxy_impl_firefox.coffee:145-147`；listener `112-114` | Chrome 无 `proxyDNS` API；DNS 由系统/代理解析，不可由扩展指定 |
| 6 | SOCKS5 用户名密码认证 | Firefox `proxyInfo.username/password`（`proxy_impl_firefox.coffee:135-144`） | Chrome 仅能通过 `webRequest.onAuthRequired` 处理 HTTP 代理认证；SOCKS5 认证不可注入 |
| 7 | AutoDetect / WPAD | 仅作为外部配置解析与 v1 迁移（`proxy_impl_settings.coffee:114-119`；`options.coffee:341-346`） | 扩展不主动设置 `auto_detect`；依赖系统 WPAD，企业网络外通常无效 |
| 8 | IPv6 子网 `isInNetEx` | 优先 `isInNetEx`，缺失回退 `isInNet`（`conditions.coffee:539-562`） | Chrome PAC 无 `isInNetEx`，回退路径对 IPv6 掩码表达能力有限 |
| 9 | SwitchySharp 联动 | `switchysharp.coffee` 完整实现 | 调用点 `and false` 永久禁用（`background.coffee:256-258`） |
| 10 | 「检查页面」菜单 | 代码存在但注释（`inspect.coffee:25-33`） | 上游自身未启用，仅 frame/link/element 三种 |
| 11 | 网络监控页 / 临时规则页 | `background_preload.coffee:49-59` 引用 | 页面在缺失的 `omega-web`；本仓库无等价页 |
| 12 | MV3 后台常驻 | `background.coffee` 全量逻辑 | Service Worker 会休眠；临时规则改存 `chrome.storage.session`（`options.coffee:103-140`）；`x-background.js:33-35` 明确移除 keepAlive |

## 11. 覆盖统计（穷尽性证明）

| 维度 | 数量 | 明细 |
| --- | --- | --- |
| Profile 用户可见类型 | **7** | System/Direct/Fixed/Switch/Pac/RuleList/Virtual；另 3 个别名（AutoDetect/SwitchyRuleList/AutoProxyRuleList） |
| 条件类型 | **12** | True/False/UrlRegex/UrlWildcard/HostRegex/HostWildcard/Bypass/Keyword/Ip/HostLevels/Weekday/Time |
| `-` 选项键 | **14** | 11 个有缺省（default_options）+ 3 个仅代码（`-builtinProfiles`/`-customCss`/`-monitorWebRequests`） |
| 设置组 | **23** | `options_group_*` 全量；另 3 个 tab |
| 本地化 msgid | **381 / 381** | 27 语言；en_US 为基准；本文按前缀逐组覆盖（见 §11.1） |
| Options 公开 API | **66** | 基类 `options.coffee`；另有 9 个私有辅助 |
| ChromeOptions API | **17** | 覆写/新增（含 `getPageInfo`、`printProfile`、`setBadge`） |
| 模块 | **9** | Storage、SyncStorage、Options、ChromeTabs、SwitchySharp、ExternalApi、WebRequestMonitor、Inspect、proxy |
| 代理实现 | **4** | Firefox / Listener / Script / Settings；`getProxyImpl` 无匹配即抛错（`proxy/index.coffee:12-16`） |
| 同步后端 | **3** | Gist、WebDAV、内置 `storage.sync` 增强 |
| 右键菜单项 | **9** | action 6 + 页面/链接/框架/元素 3（`inspectPage` 未启用） |
| 快捷键 | **1** | `_execute_action` = `Alt+Shift+O` |
| 默认 profile | **4** | 内置 2（direct/system）+ 默认 2（proxy/auto switch） |
| 规则列表格式 | **2 解析器 / 3 文本格式** | AutoProxy、Switchy 旧版、SwitchyOmega |
| alarms | **2** | `omega.updateProfile`、`omega.syncCheck` |

### 11.1 msgid 覆盖对照

| 前缀 | 数量 | 文档位置 |
| --- | --- | --- |
| `options_*` | 272（含 23 group、3 tab） | §3.3、§7、§8 |
| `condition_*` | 27 | §2 |
| `popup_*` | 25 | §4 |
| `browserAction_*` | 16 | §5.2 |
| `contextMenu_*` | 7 | §5.1 |
| `about_*` | 10 | §5.3/§7（关于页） |
| `ruleList_*` + `ruleListFormat_*` | 6 + 2 | §1.4、§7.3 |
| `dialog_*` | 4 | 全局对话框（取消/关闭/确定/保存） |
| `profile_*` | 4 | §1.6、§5.2 |
| `manifest_*` | 3 | manifest 名称/描述/标题 |
| `inputClear_*` | 2 | 输入框清除/还原 |
| `add_temp_condition`、`appNameShort`、`upgrade_profile_auto` | 3 | 临时规则、短名、v1 迁移 |

### 11.2 浏览器 API 清单（manifest 证据）

- Chrome：`proxy`、`tabs`、`alarms`、`storage`、`unlimitedStorage`、`webRequest`、`contextMenus`、`webRequestAuthProvider`、`declarativeNetRequest`（二创）、`<all_urls>`（`manifest-chrome.json:43-56`）。
- Firefox：另加 `webRequestBlocking`，无 `declarativeNetRequest`（`manifest-firefox.json:38-48`）。
- 运行时：`runtime.onConnectExternal`、`runtime.onMessage`、`i18n`、`action`、`contextMenus`、`alarms`、`storage.session/local/sync`、`webRequest`、`tabs`、OffscreenCanvas 绘图标（`background.coffee:86-118`）。

## 12. 与任务书的偏差 / 待补核项

1. **`-` 选项键 16 vs 14**：本仓库只能证 14 个；缺的 2 个疑在 `omega-web`（UI 独占键），需上游 UI 包补核。
2. **`includeOtherProfiles` 无源码**：全仓 0 命中；VirtualProfile 实际语义是 `defaultProfileName`（target）+ 可选 rules。
3. **「RuleList 三格式」**：实现上是 2 个解析器（Switchy/AutoProxy），Switchy 解析器兼容 3 种文本（SwitchyOmega 头、Switchy `#BEGIN`、以及无头纯规则）；对外仍呈现 2 个格式选项（`ruleListFormat_Switchy`、`ruleListFormat_AutoProxy`）。
4. **上游 UI 全缺失**：`popup/index.html`、`options.html`、`popup/network/index.html`、`popup/temp_rules/index.html` 均不在仓库；272 条 options 词条大多只有 B 级证据。
5. **二创混入 `src/`**：站点白名单、GeoSpoof、`getGeneralSettings`、`addSwitchRule`、profile CRUD、同步 API 均为二创；差距矩阵不得把它们当作「上游已有」。
6. **`-monitorWebRequests` 无缺省键**：未写进 `default_options`，首次运行由 `_watch` 补 true（`options.coffee:532-537`），属隐式键。
7. **Firefox 专属能力**：`proxyDNS`、`fullUrl`、`socks5Auth`、`browser.proxy.onRequest` 在 Chrome 侧需按 §10 降级处理。
