# ZeroOmega 域差距矩阵（原版 vs 合并版 HEAD a7898ec）

> **范围**：仅 ZeroOmega 域（代理内核、条件、选项键、设置组、弹窗与菜单、检查与监控、同步与备份、认证与外部、国际化、Chrome 不适用项）。**GeoSpoof 域见 `docs/audit/gap-matrix-geospoof.md`（T4b）**，本文件不重复。
> **输入**：`docs/audit/zeroomega.md`（T1 上游审计）、`docs/audit/fork-inventory.md`（T3 合并版盘点）。
> **基线**：合并版 `HEAD a7898ec76bc1bbd19c8abadec75637c5bf7d5350`。
> **证据级别（口径 G）**：T1 与 T3 均为**静态源码审计**——`node_modules` 未安装、`dist-chrome/` 不存在，`npm test` / `npm run build:chrome` / `npm run verify:chrome` / `tools/e2e/*` **均未运行**。因此本矩阵凡涉及运行时行为的结论一律为**静态证据**，不等于已实测；「已有」= 源码路径完整且无已知阻断，不代表运行验证通过。
>
> 状态取值：**已有** / **部分** / **缺失** / **不适用**。
> 工作量：**S**（≤0.5 天，单文件局部改动）/ **M**（1–3 天，跨 2–3 文件 + 测试）/ **L**（≥4 天，新模块或需新权限/外部服务）。
> 风险标记：`🔒权限`（需新增 manifest 权限）、`🌐联网`（需外部服务）、`⚠️回归`（改动触及既有通过路径）、`📐规范`（需按平台语义精确实现）、`🧪验证`（现有测试覆盖不足，需补测试才可验收）。

## 0. 判定口径（A–G 落地声明）

| 口径 | 内容 | 本矩阵落点 |
|---|---|---|
| **A** | 上游 UI 包 `src/omega-web` 不在本仓库：`popup/index.html`、`options.html`、`popup/network/index.html`、`popup/temp_rules/index.html` 全缺。272 条 `options_*` 词条只有文案、无实现 | 凡仅由词条证明的能力，状态记为「上游意图存在」→ 合并版侧按**缺失/部分**判，实现落点一律写本仓库自己的 pane（§3 设置组表逐行标注「词条级证据」） |
| **B** | `-` 选项键穷尽检索 **14 个**（11 个在 `default_options.coffee`，3 个仅代码） | §3.1 逐 14 行，不多不少；不设 16 个的超集要求 |
| **C** | `includeOtherProfiles` 全仓 0 命中；VirtualProfile 实际语义 = `defaultProfileName`（target）+ 可选 `rules` | §1 按实际语义写，不写「包含其他 profile」 |
| **D** | 本仓库 `src/` 已被二创（`options.coffee` +135 行等） | 二创能力标 **【二创】** 且计入「已有」；不把二创算作上游已有，也不因「上游没有」而判缺失 |
| **E** | 沿用 T1 的 12 项 Chrome 不支持/降级结论 | §9 逐 12 条保留，标「不适用 + 原因」 |
| **F** | T3 的 10 条「部分实现」中属 ZeroOmega 域的 4 条 | 自动切换规则无编辑入口（**§1.8-①**）、站点规则单条 `subresource` 无 UI（**§1.8-③**）、导入不恢复 `-` 前缀（**§6.3.2**，索引 §6.4-①）、UI scheme 缺 `https`（**§1.3-①**）——均标**部分**并给补齐落点 |
| **G** | 证据级别：静态审计，未运行 build/test | 全文头部声明；涉及运行时行为的行在「风险」列标 `🧪验证` |

---

## 1. 代理内核（Profile 类型）

> 上游 7 种用户可见类型 + 3 个兼容别名。合并版判定依据：`src/omega-pac/src/profiles.coffee`（内核，未删减）+ `src/omega-target-chromium-extension/src/module/proxy/proxy_impl_settings.coffee`（Chrome 下发）+ `ui/options.html`（是否有 UI 入口）。

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.1 | `SystemProfile`（交还浏览器/系统代理） | **已有** | 内核 `profiles.coffee:256-258`；Chrome 下发 `proxy_impl_settings.coffee:12-15`（`chrome.proxy.settings.clear`）；UI `options.html` `#global-profile` 可选 `system` | — | — | 静态证据。PAC 无法表达 system 属 §9-1 |
| 1.2 | `DirectProfile`（全部直连） | **已有** | 内核 `profiles.coffee:259-262`；下发 `proxy_impl_settings.coffee:25-26`（`mode:'direct'`）；UI `#global-profile` | — | — | — |
| 1.3 | `FixedProfile` 单端点（scheme/host/port） | **已有** | 内核 `profiles.coffee:263-349`；下发 `_fixedProfileConfig` `proxy_impl_settings.coffee:58-88`；UI `#profile-name/#profile-scheme/#profile-host/#profile-port` + `addProfile`/`updateProfileProxy`（【二创】`options.coffee:1552-1599`） | — | — | — |
| 1.3-① | **F 项**：`FixedProfile` 的 `https` scheme 在 UI 缺失 | **部分** | UI `options.html:512-516` 下拉仅 `http`/`socks5`/`socks4`；后台 `updateProfileProxy` 已接受 `https`（`options.coffee:1580`）；内核 `profiles.coffee:53-58` 有 `HTTPS` 映射 | 在 `ui/options.html` 的 `#profile-scheme` 增加 `<option value="https">HTTPS</option>`；`ui/options.js` 的 `normalizeHost`/`saveProfile` 无需改（已透传 scheme）；补 `test/ui_pages.coffee` 一条 https 保存断言 | **S** | ⚠️回归（E2E `setup-flow` 断言 `#profile-scheme` 默认值 http，新增项不影响默认，但需重跑） |
| 1.4 | `FixedProfile` 按协议分设 `proxyForHttp/Https/Ftp` | **缺失** | 内核 `profiles.coffee:46-51`、`280-297`、`323-341`；下发 `_fixedProfileConfig` 已支持（`proxy_impl_settings.coffee:62-79`）；**UI 无任何入口**，且 `updateProfileProxy` 会主动删除这三个分支（`options.coffee:1589-1591`） | `ui/options.html` `#pane-servers` 内加「按协议分设」折叠区（3 组 scheme/host/port）；`ui/options.js` 新增 `saveProfile` 的 per-protocol 分支；`options.coffee` 加 `updateProfileProxyPerProtocol(name, map)` 或在 `updateProfileProxy` 增可选 `perProtocol` 参数（避免删分支）；`proxy_impl_settings._fixedProfileConfig` 已就绪无需改 | **M** | ⚠️回归（现 `updateProfileProxy` 无条件删分支，改动会触及已通过的单测 `profile_manage.cjs:40-52`） |
| 1.5 | `FixedProfile.proxyDNS`（SOCKS 远程 DNS） | **不适用** | 内核字段存在（`profiles.coffee`）；Chrome 下发不写该字段（`proxy_impl_settings.coffee:58-88`） | — | — | Chrome 无 `proxyDNS` API，见 §9-5 |
| 1.6 | `FixedProfile.auth`（按协议分设凭据 + `all` 兜底） | **缺失** | 内核 `profiles.coffee:290,296`；认证实现 `proxy_auth.coffee:35-58` 完整；**UI 无用户名/密码输入** | `ui/options.html` `#pane-servers` 加 `#profile-auth-user`/`#profile-auth-pass`（`type="password"`）；`ui/options.js` `saveProfile` 组装 `fallbackProxy.auth`；`options.coffee` `updateProfileProxy` 增 `auth` 参数并写入 `fallbackProxy.auth`；凭据落 `chrome.storage.local`（明文，需在 UI 注明） | **M** | 🔒权限（无，`webRequestAuthProvider` 已在 manifest）／⚠️回归（`updateProfileProxy` 现会整体重写 `fallbackProxy`，需保留 auth） |
| 1.7 | `FixedProfile.bypassList`（绕过列表） | **已有** | 内核 `profiles.coffee:265-279`；下发 `_formatBypassItem` `proxy_impl_settings.coffee:89-92`；UI `#profile-bypass`（textarea）+ `parseBypass`（`ui/options.js:107-121`） | — | — | 仅支持 `BypassCondition` 的 pattern 子集（`<local>`、CIDR 等高级语法由 `parseBypass` 直传，未做语法校验） |
| 1.8 | `SwitchProfile`（条件规则链 + `defaultProfileName`） | **部分** | 内核 `profiles.coffee:394-444`；下发 PAC 分支 `proxy_impl_settings.coffee:39-43`；后台【二创】`getSwitchProfiles`/`addSwitchRule`/`removeSwitchRule`/`setDefaultProfile`（`options.coffee:1414-1545`）；UI `#pane-switch` 全部控件 | 见 1.8-①/②：补「新建 SwitchProfile」与「编辑既有规则」 | **M** | ⚠️回归 |
| 1.8-① | **F 项**：自动切换规则**无编辑入口**（只能增/删） | **部分** | UI `ui/options.html:603-609` 规则表只有「删除」按钮（`ui/options.js:435-444`）；后台亦无 `updateSwitchRule` | 后台加 `updateSwitchRule(profileName, index, conditionType, pattern, targetName)`（复用 `addSwitchRule` 的条件解析块，抽 `_buildSwitchCondition(conditionType, pattern)`）；UI 规则行加「编辑」按钮 + 复用 `#switch-form` 回填（`state.editingSwitchIndex`）；补 `test/switch_profile.cjs` 两条（改条件/改目标） | **M** | ⚠️回归（`addSwitchRule` 的条件解析内联在函数体内，抽取时需保持 10 类语法行为不变） |
| 1.8-② | 无法新建 `SwitchProfile` | **部分** | UI `#switch-profile` 下拉只列已存在的 SwitchProfile（`ui/options.js:399-413`）；`addProfile` 仅被用于 `FixedProfile`（`ui/options.js:580-589`） | `#pane-switch` 加「新建情景模式」按钮 → `addProfile({name, profileType:'SwitchProfile', color, rules:[], defaultProfileName:'direct'})`；`#pane-servers` 列表同步显示 SwitchProfile（`renderProfileList` 已按 `profileType` 分支，仅需补显示名） | **S** | — |
| 1.8-③ | 站点规则单条 `subresource` 无 UI 入口（口径 F 第 3 条） | **部分** | 后台 `_normalizeSiteProxyRule` 写 `subresource`（`options.coffee:1356`，缺省 `true`）；UI `#pane-rules` 表单无该字段（`ui/options.html:546-570`），规则表无该列（`ui/options.js:229-287`） | `#pane-rules` 在 `#cover-subdomain` 同排加开关 `#rule-subresource`（「子资源继承」，默认开）；`ui/options.js` `saveRule` payload 增 `subresource`；`renderTable` 增「子资源」列；`beginEdit` 回填 | **S** | ⚠️回归（`test/ui_pages.coffee:146-180` 规则增删改断言按列数定位，加列需同步改测试） |
| 1.9 | `PacProfile`（远程 PAC URL / 手写脚本） | **缺失**（UI） | 内核 `profiles.coffee:350-393` 完整；下发分支 `proxy_impl_settings.coffee:27-36` 完整；`fetch_url.coffee` 内容类型白名单完整；**UI 无任何创建/编辑入口** | 本仓库 `#pane-servers` 内加 profile 类型选择器（Fixed/Pac/Switch 三选），选 Pac 时显示 `#profile-pac-url` + `#profile-pac-script`（textarea）+「立即更新」；`options.coffee` 加 `updateProfilePac(name, {pacUrl, pacScript})`；`build/validate.js` 无需改 | **M** | 🌐联网（远程 PAC 拉取）／⚠️回归（`renderProfileList` 现只对 FixedProfile 显示「编辑」，需扩展） |
| 1.10 | `RuleListProfile`（订阅三种文本格式） | **缺失**（UI） | 内核 `profiles.coffee:446-519`；解析器 `rule_list.coffee`（`parseLegacy`/`parseOmega`/`parseAutoProxy`）完整；`updateProfile` + `sha256` 去重完整（`options.coffee:793-831`）；**UI 无入口** | `#pane-servers` 加 RuleList 分支：`#profile-source-url`、`#profile-format`（`Switchy`/`AutoProxy`）、`#profile-match-profile`/`#profile-default-profile`、`#profile-headers`（name/value 键值对）、`#profile-rule-text`（textarea）、「立即更新」→ `updateProfile(name)`；`options.coffee` 加 `updateProfileRuleList(name, cfg)`；订阅周期复用 `#download-interval`（见 §3.1-11） | **L** | 🌐联网／⚠️回归（PAC 缓存键含 `sha256`，改 profile 需确保 `dropCache` 生效）／🧪验证（当前无 RuleList 下载路径的单测） |
| 1.11 | `VirtualProfile`（`defaultProfileName` = target + 可选 `rules`） | **缺失**（UI） | 内核 `profiles.coffee:445`（映射到 SwitchProfile handler）；`options.coffee:633-645` 展开显示；**UI 无入口** | `#pane-servers` 加 Virtual 分支：仅一个 `#profile-target` 下拉（列出所有 profile）+ 可选规则表；`options.coffee` 加 `updateProfileVirtual(name, {defaultProfileName})`。语义按口径 C：**不实现** `includeOtherProfiles`（全仓 0 命中） | **S** | — |
| 1.12 | 别名 `AutoDetectProfile`（WPAD） | **不适用** | 内核 `profiles.coffee:393` 仅作 `PacProfile` 别名；`proxy_impl_settings.coffee:114-119` 仅用于**外部配置反解** | — | — | 扩展不主动设置 `auto_detect`，依赖系统 WPAD，见 §9-7 |
| 1.13 | 别名 `SwitchyRuleListProfile` | **缺失** | 内核 `profiles.coffee:520`、`60-63`（`format='Switchy'`） | 同 1.10；该别名无需独立 UI，由 `#profile-format` 选择 `Switchy` 覆盖 | **S**（含在 1.10 的 L 内） | 与 1.10 同一实现路径，不重复计量 |
| 1.14 | 别名 `AutoProxyRuleListProfile` | **缺失** | 内核 `profiles.coffee:521`、`60-63`（`format='AutoProxy'`） | 同 1.13 | **S**（含在 1.10 的 L 内） | 同上 |
| 1.15 | 内置 profile（`direct`/`system`）与默认 profile（`proxy`/`auto switch`） | **已有** | `profiles.coffee:34-44`；`default_options.coffee:16-59`；UI `#profile-list` 标「内置」不可删（`ui/options.js:205-213`） | — | — | — |
| 1.16 | 通用字段（`name`/`color`/`revision`/`builtin`/`lastUpdate`/`sha256`） | **部分** | 内核 `profiles.coffee:140-154`；`revision` 由 `updateRevision` 维护；`sha256`/`lastUpdate` 由 `updateProfile` 写入；**UI 无 `color` 选择器**（新建固定 `#7fb2f0`，`ui/options.js:583`） | `#pane-servers` 加颜色 swatch 选择（8 色预设）→ `addProfile`/`updateProfileProxy` 传 `color`；影响 action 图标合成（`background.coffee:86-118`） | **S** | — |
| 1.17 | profile 重命名 / 引用替换（`renameProfile` / `replaceRef`） | **缺失**（UI） | 后台 `options.coffee:873-922` 完整；旧桥接 `omega_target_web.coffee:132-135` 有；**本仓库 UI 无入口**（编辑时 `#profile-name` 被 `disabled`，`ui/options.js:545`） | `#profile-servers` 编辑态放开 `#profile-name`，保存时调 `renameProfile(old, new)`；确认框提示「N 条站点规则将被一并改写」（`_replaceRefChanges` 已处理站点规则吗？——**否**，`_replaceRefChanges` 只改 profile 引用与 `-startupProfileName`/`-quickSwitchProfiles`，**不含 `siteProxyRules`**，需在 `renameProfile` 内补一段站点规则重写） | **M** | ⚠️回归（改名后 `siteProxyRules[].profileName` 若不重写会指向不存在的 profile，`_normalizeSiteProxyRule` 校验会拒，但既有规则变悬空）／🧪验证 |
| 1.18 | profile 删除（含连带清理） | **已有**【二创】 | `deleteProfile` `options.coffee:1608-1624`（拒绝内置/当前使用，连带删站点规则并返回 `removedRules`）；UI `#profile-list` 删除按钮 + 确认文案（`ui/options.js:600-616`） | — | — | 单测 `profile_manage.cjs:132-181` 5 条覆盖 |

---

## 2. 条件类型（12 种）

> 上游 `src/omega-pac/src/conditions.coffee` 全部保留在合并版内核中（未删减）。判定差异**只在 UI 可达性与语法校验**：合并版 `addSwitchRule`（【二创】`options.coffee:1440-1503`）只放行 10 类，`TrueCondition`/`FalseCondition` 不在白名单；且「匹配模式」是单一 text 输入，复杂条件靠分隔符解析（`IpCondition` 用 `/`、`HostLevels`/`Time` 用 `~`、`Weekday` 用 `,`）。

| # | 功能项（条件类型 / 字段） | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 2.1 | `TrueCondition`（恒真，无字段） | **缺失**（UI） | 内核 `conditions.coffee:230-236`；`addSwitchRule` 白名单**不含**（`options.coffee:1446-1448`）；`getSwitchProfiles` 能读出既有规则并显示 | 加入 `addSwitchRule` 白名单 + UI `#switch-type` 增 `<option value="TrueCondition">全部（恒真）</option>`，选此时隐藏 `#switch-pattern` 并允许空模式（现 `addSwitchRule` 对空 pattern 直接 reject，`options.coffee:1452`，需按类型分支放宽）；`_buildSwitchCondition` 对该类型不写 `pattern` | **S** | ⚠️回归（空模式校验在函数开头，需移到类型分支内） |
| 2.2 | `FalseCondition`（恒假，可选 `pattern` 仅存文本） | **缺失**（UI） | 内核 `conditions.coffee:238-246`；别名 `False`/`Disabled`；`addSwitchRule` 白名单不含 | 同 2.1，加 `<option value="FalseCondition">禁用</option>`；`pattern` 允许空 | **S** | 同 2.1 |
| 2.3 | `UrlRegexCondition`（`pattern`，整 URL 正则） | **已有** | 内核 `conditions.coffee:248-254`；`addSwitchRule` `else` 分支写 `pattern`（`options.coffee:1491-1492`）；UI `#switch-type` 第 4 项 | — | — | 无正则合法性预校验，非法正则会静默不匹配（建议补 `new RegExp` 试探，S） |
| 2.4 | `UrlWildcardCondition`（`pattern`，`\|` 多模式，`*`/`?`） | **部分** | 内核 `conditions.coffee:256-266`；`addSwitchRule` 写 `pattern`；UI 第 2 项。**UI 未提示 `\|` 可分隔多模式**，`#switch-pattern` placeholder 只有 `*.example.com` | `ui/options.html` `#switch-pattern` 的 placeholder 按 `#switch-type` 动态切换（JS 监听 change），`UrlWildcard` 显示 `*://x.com/* | */api/*`；`ui/options.js` 加 `updatePatternHint()` | **S** | — |
| 2.5 | `HostRegexCondition`（`pattern`，host 正则） | **已有** | 内核 `conditions.coffee:268-274`；UI 第 3 项 | — | — | 同 2.3 |
| 2.6 | `HostWildcardCondition`（`pattern`，`\|` 分隔；`.x`→`*.x`；`*.` 含子域、`**.` 含多级） | **部分** | 内核 `conditions.coffee:276-298`；UI 第 1 项 + 站点规则表主要靠它。**UI 未暴露 `**.`（多级）与 `.x` 简写** | `ui/options.html` `#switch-pattern` 动态 placeholder 增 `**.example.com`；`ui/options.js` `updatePatternHint()` 同 2.4 | **S** | — |
| 2.7 | `BypassCondition`（`scheme://`、`ip/cidr`、`host:port`、`host`、`<local>`） | **部分** | 内核 `conditions.coffee:300-439`（含 `<local>` 语义 `366-385`）；UI `#switch-type` 第 6 项 + `#profile-bypass`。**`#profile-bypass` 的 `parseBypass` 只做小写/去重/scheme 剥离（`ui/options.js:107-121`），未做语法校验**；`<local>` 与 CIDR 可直传但 UI 无提示 | `ui/options.js` 加 `validateBypassPattern(pattern)`：识别 `<local>`/CIDR/host:port/scheme:// 四类，非法项在 `#profile-msg` 报错；`ui/options.html` `#profile-bypass` 的 `<span>` 补语法说明 | **S** | 📐规范（`<local>` 需与 Chromium bypass 语义对齐，`conditions.coffee:366-385` 已实现） |
| 2.8 | `KeywordCondition`（`pattern`，仅 http 且 URL 含子串） | **已有** | 内核 `conditions.coffee:441-465`；UI 第 5 项 | — | — | — |
| 2.9 | `IpCondition`（`ip` + `prefixLength`，v4/v6） | **已有** | 内核 `conditions.coffee:467-577`（含 IPv6 `isInNetEx` 优先/`isInNet` 回退 `539-562`）；`addSwitchRule` 解析 `1.2.3.4/24`，IPv6 缺省前缀 128（`options.coffee:1459-1466`）；UI 第 7 项 | — | — | 静态证据；IPv6 掩码表达力受 Chrome PAC 限制，见 §9-8 |
| 2.10 | `HostLevelsCondition`（`minValue`/`maxValue`） | **已有** | 内核 `conditions.coffee:579-611`（小区间编译成位图 `119-184`）；`addSwitchRule` 解析 `2~4`（`options.coffee:1467-1474`）；UI 第 8 项 | — | — | — |
| 2.11 | `WeekdayCondition`（`days` 7 位位图 或 `startDay`/`endDay`，0=周日） | **已有** | 内核 `conditions.coffee:613-659`；`addSwitchRule` 把 `0,1,2` 转 7 位 `days` 串（`options.coffee:1475-1482`）；UI 第 9 项 | — | — | `addSwitchRule` 只写 `days`，不写 `startDay/endDay` 形式；内核两种都支持，不影响匹配 |
| 2.12 | `TimeCondition`（`startHour`/`endHour`，0-23） | **已有** | 内核 `conditions.coffee:661-686`；`addSwitchRule` 解析 `9~18`（`options.coffee:1483-1490`）；UI 第 10 项 | — | — | 未校验 `start > end`（跨夜区间）语义，内核按 `686` 行处理 |
| 2.13 | 条件文本互转（`Conditions.str` / `fromStr`） | **已有** | 内核 `conditions.coffee:37-73`；`getSwitchProfiles` 用 `Conditions.str` 生成 `rule.text`（`options.coffee:1425`）；UI 规则表显示 `rule.text`（`ui/options.js:429`） | — | — | 规则表**只读**，无法反向编辑文本（与 1.8-① 同源） |
| 2.14 | 条件帮助文案（`condition_help_*` 10 条） | **缺失**（UI） | 词条存在（T1 §3.3）；**本仓库 UI 无任何条件语法帮助** | `#pane-switch` 的 `#switch-form` 下方加 `<details>` 「条件语法」面板，逐 10 类列出模式串格式（可直接复用本表「字段」列文案，不必依赖上游词条） | **S** | 口径 A：不依赖缺失的 `omega-web` 词条，文案由本仓库自写 |

---

## 3. 选项键与设置组

### 3.1 `-` 前缀选项键（穷尽 14 个，口径 B）

> 口径 B：11 个有缺省值（`default_options.coffee:5-15`），3 个仅存在于代码（`-builtinProfiles` / `-customCss` / `-monitorWebRequests`）。**共 14 行，不多不少**。合并版判定依据：键是否仍被 `options.coffee` / `background.coffee` 读取，以及 UI 是否有控件。

| # | 选项键 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 3.1.1 | `-enableQuickSwitch` | **已有**（无 UI） | 缺省 `default_options.coffee:5`；读取 `options.coffee:561-567`（`reloadQuickSwitch`）、`options.coffee:82-90`（action 点击轮换）；写入 `options.coffee:62-75`（右键菜单 checkbox）；**UI 无控件** | `#pane-general` 「其他设置」加开关 `#enable-quick-switch` → `setGeneralSettings` 扩展一个键；需在 `getGeneralSettings`/`setGeneralSettings` 加 `enableQuickSwitch`（【二创】方法，加字段成本低） | **S** | 与 `-quickSwitchProfiles` 联动：启用但名单 <2 个时 `reloadQuickSwitch` 自动禁用（`options.coffee:563`），UI 需提示 |
| 3.1.2 | `-refreshOnProfileChange` | **已有** | 缺省 `default_options.coffee:6`；读取 `options.coffee:505-507` → `state.refreshOnProfileChange`；`background.coffee:436-447` 执行刷新；UI `#refresh-on-change` + `setGeneralSettings`（`options.coffee:1243-1244`） | — | — | — |
| 3.1.3 | `-startupProfileName` | **已有** | 缺省 `default_options.coffee:7`；读取 `options.coffee:270-287`（`init`）；UI `#startup-profile` + `setGeneralSettings`（`options.coffee:1238-1242`，含 profile 存在性校验） | — | — | — |
| 3.1.4 | `-quickSwitchProfiles` | **缺失**（UI） | 缺省 `default_options.coffee:8`；读取 `options.coffee:520-523`、`_cleanUpQuickSwitchProfiles` `542-555`；**UI 无名单编辑器** | `#pane-general` 加「快速切换名单」多选列表（checkbox 列表 + 上移/下移）；`options.coffee` `setGeneralSettings` 增 `quickSwitchProfiles` 字段（写入后调 `reloadQuickSwitch`） | **M** | ⚠️回归（`_cleanUpQuickSwitchProfiles` 会剔除不存在项并回写，UI 需与之一致） |
| 3.1.5 | `-revertProxyChanges` | **缺失**（UI） | 缺省 `default_options.coffee:9`；读取 `options.coffee:1665-1672`（`setExternalProfile`）；`background.coffee:340-378` 外部变更监听；**UI 无控件** | `#pane-general` 「其他设置」加开关 `#revert-proxy-changes` → `setGeneralSettings` 扩展；注意 `setExternalProfile` 依赖 `_revertToProfileName`，开关关闭时不应记录 | **S** | ⚠️回归（触及外部代理回滚路径，E2E 未覆盖） |
| 3.1.6 | `-confirmDeletion` | **缺失**（UI） | 缺省 `default_options.coffee:10`；**全仓无读取点**（仅词条 `options_confirmDeletion` 与缺省值）；合并版删除确认是硬编码 `confirm()`（`ui/options.js:368`、`484`、`605`） | `#pane-general` 加开关 `#confirm-deletion`；`ui/options.js` 的 3 处 `confirm()` 改为 `if (!state.confirmDeletion || confirm(...))`；`options.coffee` `setGeneralSettings` 增字段 | **S** | 上游该键也无消费点，属「上游意图存在」（口径 A）；实现后需补 `test/ui_pages.coffee` 断言 |
| 3.1.7 | `-showInspectMenu` | **已有**（部分） | 缺省 `default_options.coffee:11`；读取 `options.coffee:526-531` → `setInspect`；Chrome 实现 `module/options.coffee:208-214`；**UI 无控件**；且 `inspectPage` 被上游注释（§9-10） | `#pane-general` 加开关 `#show-inspect-menu` → `setGeneralSettings`；仅控制右键菜单显隐，不改 3 个可用项（frame/link/element） | **S** | 与 §9-10 关联：即使开关打开，`inspectPage` 仍不可用（上游自身未启用） |
| 3.1.8 | `-addConditionsToBottom` | **已有**（无 UI） | 缺省 `default_options.coffee:12`；读取 `options.coffee:1394-1403`（`addCondition`）；**`addCondition` 无 UI 入口**（`ui/options.js` 不调），`addSwitchRule` 固定 `push` 到末尾（`options.coffee:1494`） | 若启用 2.1/2.2 的 UI 条件编辑，可在 `#pane-switch` 加「新规则插入位置」开关；否则该键可保持无 UI（`addSwitchRule` 已等价于「追加到底部」） | **S** | 低优先：当前 UI 无 `addCondition` 路径，该键实际不可观测 |
| 3.1.9 | `-showResultProfileOnActionBadgeText` | **已有** | 缺省 `default_options.coffee:13`；读取 `background.coffee:208-212`（角标取命中 profile 名前 4 字符）；UI `#badge-text` + `setGeneralSettings`（`options.coffee:1245-1246`） | — | — | — |
| 3.1.10 | `-showExternalProfile` | **缺失**（UI） | 缺省 `default_options.coffee:14`；读取 `options.coffee:513-518` → `state.showExternalProfile`；**UI 无控件**（`ui/popup.js` 不读该 state） | `#pane-general` 加开关 `#show-external-profile` → `setGeneralSettings`；若要做「外部配置区块」需 popup 侧读 `getState({showExternalProfile})` 并渲染外部 profile 名（当前 popup 无此区块，见 §4.1-⑩） | **M** | ⚠️回归（popup 无外部配置 UI，只加开关无可见效果，需成对实现） |
| 3.1.11 | `-downloadInterval` | **缺失**（UI） | 缺省 `default_options.coffee:15`（1440 分钟）；读取 `options.coffee:524-525` → `schedule('updateProfile', n)`；Chrome 实现 `module/options.coffee:290-298`（`chrome.alarms`）；**UI 无控件** | `#pane-servers`（RuleList/Pac 分支）加 `#download-interval`（数字，分钟，0=从不）→ `setGeneralSettings` 扩展；或独立到 `#pane-general`「其他设置」 | **S** | 🌐联网（触发远端拉取）；与 1.10 强耦合，建议随 1.10 一起做 |
| 3.1.12 | `-builtinProfiles` | **已有**（无 UI） | `profiles.coffee:24-31`；读取 `options.coffee:473`（`_setOptions` 中 `currentProfileAffected='changed'`）；**UI 无控件**（用于覆盖内置 profile 颜色，当前内置色固定） | 与 1.16（color 选择器）合并实现：允许编辑 `direct`/`system` 的 color 写入 `-builtinProfiles` | **S** | 低优先 |
| 3.1.13 | `-customCss` | **缺失**（UI） | 读取 `options.coffee:92-94`（`transformValueForSync` 剥离）、`509-511`（`csso.minify` 写 state）；**UI 无 CSS 编辑器** | `#pane-general` 或新 pane 加 `#custom-css` textarea → `setGeneralSettings` 扩展（需允许任意 key 透传，或单开 `setCustomCss`）；`csso` 已在 vendor 内 | **M** | ⚠️回归（自定义 CSS 可破坏 UI，需加 `/* 用户自定义 */` 段注释与「清空」按钮） |
| 3.1.14 | `-monitorWebRequests` | **已有**（无 UI） | 读取 `options.coffee:532-537`（未设时补 `true`）→ `setMonitorWebRequests`；Chrome 实现 `module/options.coffee:216-288`（`WebRequestMonitor`）；**UI 无控件** | `#pane-general` 加开关 `#monitor-web-requests` → `setGeneralSettings`；关闭后 `_requestMonitor` 不再收集（但实例已建，见 §5.2） | **S** | 与 §5.2 网络监控页关联 |

### 3.2 设置组 `options_group_*`（23 组 + 3 tab，口径 A）

> 口径 A：23 个组全部**只有词条证据**（`options_*` 词条 272 条，UI 实现在缺失的 `src/omega-web`）。因此「状态」列描述的是**合并版 UI 是否提供了等价能力**，而非「上游 UI 是否存在」。实现落点一律指向本仓库 8 个 pane。

| # | 设置组（上游词条） | 合并版等价能力 | 状态 | 当前落点 / 建议落点 | 量 |
|---|---|---|---|---|---|
| 3.2.1 | `options_group_miscOptions`（常规杂项） | 部分覆盖：`#refresh-on-change`、`#badge-text`、`#startup-profile` | **部分** | `#pane-general` 已有 3 项；缺 `-confirmDeletion`/`-showInspectMenu`/`-enableQuickSwitch`（见 3.1.6/7/1） | **S** |
| 3.2.2 | `options_group_keyboardShortcut`（快捷键） | 无（manifest 已声明 `Alt+Shift+O`） | **缺失**（UI） | `#pane-general` 加只读展示 + 「打开 Chrome 快捷键设置」按钮 → `chrome.tabs.create({url:'chrome://extensions/shortcuts'})`；无需改 manifest | **S** |
| 3.2.3 | `options_group_switchOptions`（自动切换） | 有：`#pane-switch` 全部控件 | **部分** | 见 1.8-①/②：缺新建 SwitchProfile 与编辑规则 | **M** |
| 3.2.4 | `options_group_proxyChanges`（代理变更处理） | 无 | **缺失** | `#pane-general` 加 `#revert-proxy-changes` + `#show-external-profile`（3.1.5/10） | **M** |
| 3.2.5 | `options_group_conflicts`（冲突优先级） | 无 | **缺失** | 纯文案：在 `#pane-rules` 与 `#pane-switch` 各加一行说明「站点规则 > 自动切换 > 全局代理」（`ui/options.html:542`、`593` 已有类似文案，需补「冲突时更高优先级者胜」的明确表述） | **S** |
| 3.2.6 | `options_group_networkRequests`（网络监控） | 数据层已有，页面缺失 | **部分** | 见 §5.2：需补监控页 | **M** |
| 3.2.7 | `options_group_importExportProfile`（单 profile 导入导出） | 无（仅全量导出） | **缺失** | `#pane-servers` 每个 profile 行加「导出」→ 生成单 profile JSON；`#pane-backup` 加「粘贴单个 profile」导入 → `addProfile`（已存在） | **S** |
| 3.2.8 | `options_group_importExportSettings`（全量导入导出/备份） | 有：`#export-all`/`#copy-all`/`#import-all` | **部分** | 见 §6.4-①：导入不恢复 `-` 前缀设置 | **S** |
| 3.2.9 | `options_group_syncing`（同步） | 后台完整，UI 全缺 | **缺失** | 见 §6.1–6.3：需新 pane 或 `#pane-backup` 扩展 | **L** |
| 3.2.10 | `options_group_proxyServers`（固定代理服务器） | 有：`#profile-scheme/host/port` | **部分** | 见 1.3-①/1.4：缺 https 选项与按协议分设 | **M** |
| 3.2.11 | `options_group_bypassList`（绕过列表） | 有：`#profile-bypass` | **部分** | 见 2.7：缺语法校验 | **S** |
| 3.2.12 | `options_group_pacUrl`（PAC 地址） | 无 | **缺失** | 见 1.9 | **M** |
| 3.2.13 | `options_group_pacScript`（PAC 脚本） | 无 | **缺失** | 见 1.9 | **M** |
| 3.2.14 | `options_group_virtualProfile`（虚拟模式） | 无 | **缺失** | 见 1.11 | **S** |
| 3.2.15 | `options_group_virtualProfileReplace`（虚拟模式替换引用） | 无 | **缺失** | 随 1.11：`#profile-target` 下拉变更即等价「替换引用」；如需批量替换则复用 `replaceRef`（`options.coffee:873-889`） | **S** |
| 3.2.16 | `options_group_ruleListConfig`（规则列表配置） | 无 | **缺失** | 见 1.10 | **L** |
| 3.2.17 | `options_group_ruleListResult`（结果 profile） | 无 | **缺失** | 见 1.10（`matchProfileName`/`defaultProfileName` 两个下拉） | **S**（含在 1.10） |
| 3.2.18 | `options_group_ruleListUrl`（订阅地址/更新） | 无 | **缺失** | 见 1.10 + 3.1.11 | **M**（含在 1.10） |
| 3.2.19 | `options_group_ruleListHeaders`（自定义请求头） | 无 | **缺失** | 见 1.10（name/value 键值对编辑器） | **S**（含在 1.10） |
| 3.2.20 | `options_group_ruleListText`（规则文本编辑） | 无 | **缺失** | 见 1.10（`#profile-rule-text` textarea + 行数提示） | **S**（含在 1.10） |
| 3.2.21 | `options_group_switchRules`（规则表格 + 加/克隆/删除） | 有：`#switch-rows` + `#switch-form` | **部分** | 见 1.8-①：缺编辑与克隆（克隆 = 编辑回填后另存为新规则，S） | **M** |
| 3.2.22 | `options_group_conditionHelp`（条件帮助） | 无 | **缺失** | 见 2.14 | **S** |
| 3.2.23 | `options_group_attachProfile`（附加到当前 profile） | 无（`addCondition` 无 UI） | **缺失** | `#pane-rules` 加「附加到当前 profile」按钮 → `addCondition(condition, profileName)`（`options.coffee:1372-1408` 已实现）；需先读 `getState({currentProfileCanAddRule})` 判断可用性 | **M** |
| 3.2.T | 3 个设置页 tab（`options_tab_general` / `_importExport` / `_ui`） | 已由 8 pane 侧栏替代 | **已有**（等价） | 8 pane 已覆盖 general/importExport/ui 三类语义，无需 tab 结构 | — |

---

## 4. 弹窗与菜单

> 口径 A：上游弹窗 DOM 在缺失的 `src/omega-web`，25 条 `popup_*` 词条为**意图证据**。合并版弹窗是二创 `ui/popup.html`（6 个控件，T3 §2），语义已大幅收窄为「当前站点加/删规则」。本节逐条对照 25 条词条，判定「合并版是否提供等价行为」。

### 4.1 `popup_*` 词条（25 条）

| # | msgid | 上游能力 | 状态 | 当前落点 / 建议落点 | 量 |
|---|---|---|---|---|---|
| 4.1.1 | `popup_title` | 弹窗标题 | **已有** | `ui/popup.html:293` `<h1>站点代理</h1>`（文案二创） | — |
| 4.1.2 | `popup_addCondition` | 为当前站点加条件到 SwitchProfile | **缺失** | `ui/popup.html` 加「加入自动切换」按钮 → `addCondition({conditionType:'HostWildcardCondition', pattern:'*.'+host}, targetProfile)`；需 `#profile` 下拉旁加目标选择 | **M** |
| 4.1.3 | `popup_addConditionTo` | 选择条件的目标 profile | **缺失** | 随 4.1.2：`#add-condition-target` 下拉 | **S**（含在 4.1.2） |
| 4.1.4 | `popup_requestErrorHeading` | 请求错误区块标题 | **缺失** | 见 §5.2：需网络监控数据进入 popup | **M** |
| 4.1.5 | `popup_requestErrorCount` | 每标签错误计数 | **部分** | 数据层已算（`module/options.coffee:249-267` 写 badge）；popup 不展示 | 见 §5.2 | **S**（读 `getPageInfo().errorCount` 即可） |
| 4.1.6 | `popup_requestErrorWarning` | 错误告警文案 | **缺失** | 随 4.1.5 | **S** |
| 4.1.7 | `popup_requestErrorWarningHelp` | 告警帮助 | **缺失** | 随 4.1.5 | **S** |
| 4.1.8 | `popup_requestErrorAddCondition` | 从失败请求直接加条件 | **缺失** | 需先有 4.1.2 + 4.1.5；从 `summary` 取失败域名 → 预填 `#add-condition` | **M** |
| 4.1.9 | `popup_requestErrorCannotAddCondition` | 当前 profile 不可加条件提示 | **部分** | `getState` 已返回 `currentProfileCanAddRule`（`options.coffee:681-682`）；popup 未用 | **S** |
| 4.1.10 | `popup_externalProfile` | 外部代理配置区块 | **缺失** | `ui/popup.html` 加 `#external-profile` 区块；数据来自 `getState({externalProfile})`（`options.coffee:1684-1689` 已写 state） | **M** |
| 4.1.11 | `popup_externalProfileName` | 外部配置名称 | **缺失** | 随 4.1.10 | **S** |
| 4.1.12 | `popup_proxyNotControllable_app` | 被其他扩展控制 | **部分** | `background.coffee:346-354` 已判 `controlled_by_other_extensions` → `setProxyNotControllable('app')`；state 有 `proxyNotControllable`；**popup 不展示** | `ui/popup.js` `init()` 加 `send('getState', {proxyNotControllable: null})` 并在 header 下渲染提示条 | **S** |
| 4.1.13 | `popup_proxyNotControllable_policy` | 被策略控制 | **部分** | 同上（`'policy'`） | 随 4.1.12 | **S** |
| 4.1.14 | `popup_proxyNotControllable_disabled` | 被外部 API 禁用 | **部分** | `external_api.coffee:48-52` 已写 reason `disabled` | 随 4.1.12 | **S** |
| 4.1.15 | `popup_proxyNotControllable_upgrade` | 已知扩展版本过低 | **部分** | `external_api.coffee:49-52`（`knownExts` 权限 ≥32 → `upgrade`） | 随 4.1.12 | **S** |
| 4.1.16 | `popup_proxyNotControllable_unknown` | 未知原因 | **部分** | `options.coffee:159-168` 返回 null 时 popup 应兜底 | 随 4.1.12 | **S** |
| 4.1.17 | `popup_proxyNotControllableDetails` | 详情文案 | **缺失** | 随 4.1.12，加 `<details>` 展开原因说明 | **S** |
| 4.1.18 | `popup_proxyNotControllableDetails_upgrade` | 升级详情 | **缺失** | 随 4.1.17 | **S** |
| 4.1.19 | `popup_proxyNotControllableManage` | 打开扩展管理页 | **缺失** | 随 4.1.12，加按钮 → `chrome.tabs.create({url:'chrome://extensions/'})` | **S** |
| 4.1.20 | `popup_configureMonitorWebRequests` | 跳转网络监控设置 | **缺失** | 随 §5.2 | **S** |
| 4.1.21 | `popup_errorLog` | 错误日志（OmegaDebug 下载 zip） | **部分** | `omega_debug.coffee:17-35` `downloadLog()` 完整（JSZip + `saveAs`）；`background_preload.coffee:64-65` 有 `reportIssue` 菜单；**popup 无入口** | popup footer 加「导出日志」按钮 → 需从 popup 侧调 `OmegaDebug.downloadLog()`（`JSZip`/`FileSaver` 需在 popup 页加载，当前 `ui/popup.html` 未引） | **M** | 
| 4.1.22 | `popup_reportIssues` | 反馈问题（带日志模板） | **部分** | `omega_debug.coffee:57-84` + `background_preload.coffee:28-32`（右键菜单 `reportIssue` 已可用） | — 已有右键入口，popup 内可复用同一函数 | **S** |
| 4.1.23 | `popup_issueTemplate` | issue 模板 | **部分** | `omega_debug.coffee:68-70` | 随 4.1.22 | **S** |
| 4.1.24 | `popup_reload` | 重载扩展 | **部分** | `background_preload.coffee:33-37,62-63`（右键菜单 `reload`） | — 已有右键入口 | **S** |
| 4.1.25 | `popup_showOptions` | 打开选项页 | **已有** | `ui/popup.html:321` `#open-options` → `chrome.runtime.openOptionsPage()`（`ui/popup.js:241-243`） | — | — |

**合并版弹窗已具备（不在上游 25 条内，属二创）**：当前站点 host/path 展示、`#profile` 目标代理下拉、`#cover-subdomain`、`#paths`、`#add` 添加站点代理、本站点规则列表（含删除）、非 http(s) 不支持提示（`#unsupported`）。这 6 个控件是 T3 §2 的事实，**不与上游词条重复计量**。

### 4.2 `browserAction_*` 词条（16 条）

| # | msgid | 上游能力 | 状态 | 当前落点 / 建议落点 | 量 |
|---|---|---|---|---|---|
| 4.2.1 | `browserAction_titleNormal` | 静态标题 | **已有** | `background.coffee:205-207` `shortTitle = 'Omega: ' + currentName` | — |
| 4.2.2 | `browserAction_titleWithResult` | 标题含当前/命中 profile 与规则详情 | **已有** | `background.coffee:215-219`（`actionForUrl`）、`400-401`（`currentProfileChanged`） | — |
| 4.2.3 | `browserAction_titleInspect` | 检查模式标题 | **已有** | `background.coffee:328-331` | — |
| 4.2.4 | `browserAction_titleExternalProxy` | 外部代理提示 | **已有** | `background.coffee:408-409` | — |
| 4.2.5 | `browserAction_titleDownloadFail` | 下载失败角标 | **缺失**（上游自身注释） | `module/options.coffee:148-156` 整段被注释 | 若启用 1.10 订阅，需恢复该 `setBadge` 调用并加「下载失败」角标态 | **S** |
| 4.2.6 | `browserAction_titleNewerOptions` | 选项版本较新提示 | **缺失** | 仅词条（口径 A） | 低优先：多设备同步场景下才触发；随 §6 同步一起做 | **S** |
| 4.2.7 | `browserAction_titleOptionError` | 选项错误提示 | **缺失** | 仅词条（口径 A） | 可映射为 `loadOptions` 失败时角标 `?`（`setBadge` 已支持，`module/options.coffee:171-186`） | **S** |
| 4.2.8 | `browserAction_directResult` | 规则详情里的 DIRECT 文案 | **已有** | `background.coffee:157`、`168` | — | — |
| 4.2.9 | `browserAction_defaultRuleDetails` | 默认规则说明 | **已有** | `background.coffee:152-154` | — | — |
| 4.2.10 | `browserAction_attachedPrefix` | 附加 profile 前缀 | **已有** | `background.coffee:177-180`（依赖 `addCondition`，当前 UI 无入口但代码路径存在） | — | 静态证据：`attached` 分支需 `addCondition` 产生 `+__` 前缀 profile 才触发 |
| 4.2.11 | `browserAction_tempRulePrefix` | 临时规则前缀 | **已有** | `background.coffee:174-176`；`options.coffee:937-993` `addTempRule` 完整 | 见 §5.3（管理页缺失） | — |
| 4.2.12 | `browserAction_profileDetails_SystemProfile` | 系统代理详情 | **已有** | `module/options.coffee:313-323` `printProfile` | — | — |
| 4.2.13 | `browserAction_profileDetails_DirectProfile` | 直连详情 | **已有** | `module/options.coffee:300-311` `printFixedProfile` 兜底 | — | — |
| 4.2.14 | `browserAction_profileDetails_PacProfile` | PAC 详情 | **已有** | `module/options.coffee:320-321` | — | — |
| 4.2.15 | `browserAction_profileDetails_SwitchProfile` | 自动切换详情 | **已有** | `module/options.coffee:322-323` | — | — |
| 4.2.16 | `browserAction_profileDetails_RuleListProfile` | 规则列表详情 | **已有** | `module/options.coffee:315-316` | — | — |

**角标体系（6 项，均已有，静态证据）**：结果色+当前色合成图标（`background.coffee:86-118`）；`-showResultProfileOnActionBadgeText` 4 字符文本（`208-212`）；`profile_direct_badge_text`/`profile_system_badge_text`；逐标签页错误计数（`module/options.coffee:249-267`）；检查态 `#`（`background.coffee:332-335`）；代理不可控 `=`/`?`/`X`（`module/options.coffee:171-186`；`external_api.coffee:52`）。

### 4.3 右键菜单（7 条词条 / 9 个实际菜单项）与快捷键

| # | 菜单项 | 状态 | 当前落点 | 说明 | 量 |
|---|---|---|---|---|---|
| 4.3.1 | `contextMenu_inspectPage`（检查页面） | **不适用** | `inspect.coffee:25-33` 代码被注释；`background_preload.coffee:7-45` 未创建该菜单项 | 上游自身未启用，见 §9-10 | — |
| 4.3.2 | `contextMenu_inspectFrame`（检查框架） | **部分** | 代码 `inspect.coffee:35-41`；**`background_preload.coffee` 未创建 `inspectFrame` 菜单项**（仅 `enableQuickSwitch`/`network`/`tempRulesManager`/`reportIssue`/`reload`/`options` 6 个） | `background_preload.coffee:7-45` 加 `inspectFrame`/`inspectLink`/`inspectElement` 三个 `contexts:["frame"|"link"|"image"]` 菜单项；`background.coffee:24-30` 已有 `onClicked` 分派 | **S** |
| 4.3.3 | `contextMenu_inspectLink`（检查链接） | **部分** | 同 4.3.2（`inspect.coffee:43-49`） | 同 4.3.2 | **S** |
| 4.3.4 | `contextMenu_inspectElement`（检查元素） | **部分** | 同 4.3.2（`inspect.coffee:51-61`） | 同 4.3.2 | **S** |
| 4.3.5 | `contextMenu_enableQuickSwitch`（快速切换 checkbox） | **已有** | `background_preload.coffee:10-16`；`module/options.coffee:62-75` 处理勾选 | — | — |
| 4.3.6 | `contextMenu_networkMonitor`（打开网络监控页） | **部分** | `background_preload.coffee:18-22,49-51` 已创建并跳转 `popup/network/index.html?tabId=` | **目标页不存在**（口径 A），见 §5.2 | **M** |
| 4.3.7 | `contextMenu_tempRulesManager`（打开临时规则管理页） | **部分** | `background_preload.coffee:23-27,52-59` | **目标页不存在**，见 §5.3 | **M** |
| 4.3.8 | （复用 `popup_reportIssues`）反馈问题 | **已有** | `background_preload.coffee:28-32,64-65` → `OmegaDebug.reportIssue()` | — | — |
| 4.3.9 | （复用 `popup_reload`）重载扩展 | **已有** | `background_preload.coffee:33-37,62-63` | — | — |
| 4.3.10 | （复用 `popup_showOptions`）打开选项页 | **已有** | `background_preload.coffee:38-43,60-61`；`module/options.coffee` `browser.runtime.openOptionsPage()` | — | — |
| 4.3.11 | 快捷键 `_execute_action` = `Alt+Shift+O` | **已有** | `overlay/manifest-chrome.json:36-42` | — | — |
| 4.3.12 | 快捷键配置入口（打开 `chrome://extensions/shortcuts`） | **缺失**（UI） | `omega_target_web.coffee:206-207` `openShortcutConfig`；本仓库 UI 无入口 | 同 3.2.2 | **S** |

---

## 5. 检查与监控

### 5.1 Inspect（元素检查）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 5.1.1 | 取 `frameUrl`/`linkUrl`/`srcUrl` 并调 `onInspect` | **已有** | `inspect.coffee:71-84`；`background.coffee:24-30` 分派 | — | — | 依赖 4.3.2–4.3.4 的菜单项存在（当前未创建） |
| 5.1.2 | 检查态：写 `inspectUrl` state + 标题显示匹配结果 + 角标 `#` | **已有** | `background.coffee:311-335`；`options.coffee:334-369` `getPageInfo` 处理 `#` 态 | — | — | 静态证据 |
| 5.1.3 | 再次检查同 URL 恢复默认 | **已有** | `background.coffee:311-317` | — | — | — |
| 5.1.4 | 开关 `-showInspectMenu` | **部分** | 见 3.1.7（代码路径有，UI 无控件） | 见 3.1.7 | **S** | — |
| 5.1.5 | 独立 Inspect 子页 | **不适用** | 上游无独立子页，仅标题/角标态（T1 §6.1 末） | — | — | 上游即无此能力，非合并版缺失 |

### 5.2 网络监控（`WebRequestMonitor` + 监控页）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 5.2.1 | 5 个 webRequest 监听 + `MAXREQUESTCACHE=1000` | **已有** | `web_request_monitor.coffee:4,17-47` | — | — | — |
| 5.2.2 | 按标签统计 `ongoing/error/done` + 按 baseDomain 汇总错误数 | **已有** | `web_request_monitor.coffee:163-222`；`module/options.coffee:225-271` 消费并写 badge | — | — | — |
| 5.2.3 | `network-inspect` 端口协议（`init` 推 `tabInfo`） | **已有** | `module/options.coffee:22-54` | — | — | — |
| 5.2.4 | `tabRequestInfo` 端口推送 `{errorCount, summary}` | **已有** | `module/options.coffee:273-288` | — | — | — |
| 5.2.5 | **监控页 `popup/network/index.html`** | **缺失** | 入口 `background_preload.coffee:49-51` 指向该页；**本仓库无此文件**（口径 A，上游在 `omega-web`） | 新建 `ui/network.html` + `ui/network.js`：连 `chrome.runtime.connect({name:'network-inspect'})` → 发 `{type:'init', tabId}` → 渲染 `tabInfo` 的 `{url, requests, errorCount, summary}` 表格；`build/build.js:91-97` 增加 copy 一行；`build/validate.js` 增加该页存在性检查 | **M** | ⚠️回归（`build.js` 与 `validate.js` 均需改，且 `verify:chrome` 会因新增检查项改变通过基线）／🧪验证（无 E2E 覆盖） |
| 5.2.6 | 监控页入口：右键菜单 `network` 带 `?tabId=` | **已有**（目标缺） | `background_preload.coffee:49-51` | 随 5.2.5 | **S**（含在 5.2.5） | — |
| 5.2.7 | 开关 `-monitorWebRequests` | **部分** | 见 3.1.14（代码路径有，UI 无控件） | 见 3.1.14 | **S** | 关闭后 `_requestMonitor` 实例仍存在（`module/options.coffee:221-222` 只在 `enabled` 时创建，关闭不销毁），需补 `else` 分支清理 |
| 5.2.8 | 逐标签错误角标（橙 `#f0ad4e` + 计数） | **已有** | `module/options.coffee:249-261` | — | — | 静态证据 |

### 5.3 临时规则（`addTempRule` + 管理页）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 5.3.1 | `addTempRule(domain, profileName, toggle)`（1 加 / -1 删 / 0 切换） | **已有** | `options.coffee:937-993`；生成 `HostWildcardCondition *.domain` 的临时 SwitchProfile | — | — | — |
| 5.3.2 | MV3 持久化到 `chrome.storage.session` | **已有** | `module/options.coffee:103-140`（`tempProfileState`） | — | — | 静态证据：SW 休眠后恢复依赖 `chrome.storage.session` 未被清 |
| 5.3.3 | `getTempRules` 桥接 | **已有** | `omega_target_popup.js:77-79`；`options.coffee:924-925` | — | — | 旧桥接在 `src/js/omega_target_popup.js`，本仓库 UI 未用 |
| 5.3.4 | 临时规则前缀（`browserAction_tempRulePrefix`） | **已有** | `background.coffee:174-176` | — | — | — |
| 5.3.5 | **临时规则管理页 `popup/temp_rules/index.html`** | **缺失** | 入口 `background_preload.coffee:52-59`；**本仓库无此文件** | 新建 `ui/temp_rules.html` + `ui/temp_rules.js`：`send('getTempRules')` 渲染 `{domain: rule}` 列表 → 每行「删除」调 `addTempRule(domain, null, -1)`；`build/build.js` 增加 copy | **M** | ⚠️回归（同 5.2.5，`build.js`/`validate.js` 双改） |
| 5.3.6 | 弹窗内临时规则入口（`getPageInfo().tempRuleProfileName`） | **部分** | `module/options.coffee:367` 已返回；`ui/popup.js` 未用 | `ui/popup.html` 加「本站点临时规则」行 → 读 `getPageInfo({tabId, url})` 显示当前临时规则并可切换/清除 | **M** | 需 popup 侧 `chrome.tabs.query` 拿 tabId（已有 `queryActiveTab`） |

### 5.4 MV3 后台常驻（§9-12 的关联实现）

| # | 功能项 | 状态 | 当前落点 | 说明 | 量 |
|---|---|---|---|---|---|
| 5.4.1 | keepAlive 定时器 | **不适用**（已主动移除） | `x-background.js:33-35` 注释明确「keepAlive 定时器已移除」 | 上游靠 25s 唤醒保活；合并版改为依赖 MV3 事件唤醒。属**有意偏离**，非缺失 | — |
| 5.4.2 | 顶层监听器常驻（`onMessage`/`tabs`/`contextMenus`/`alarms`） | **已有** | `background.coffee:508`（onMessage 顶层）、`308-309`（`tabs.watch`）、`24-30`（contextMenus）、`module/options.coffee:56-61`（alarms） | 静态证据：均注册在模块顶层，SW 唤醒后可恢复 | — |

---

## 6. 同步与备份

### 6.1 三套同步后端

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 6.1.1 | GitHub Gist 后端（`ZeroOmega.json`、`PATCH /gists/{id}`、`history[0].version` 提交号、粘贴 gist URL 自动取 id） | **已有**（实现）/ **缺失**（UI） | `sync_impl_gist.coffee:3-4,12-68` 完整；选择逻辑 `sync_impl.coffee:29-35`；**UI 无配置表单** | `#pane-backup` 或新 pane 加 Gist 分支：`#sync-gist-id`、`#sync-gist-token`（password）、`#sync-enable` → `setOptionsSync(true, {gistId, gistToken, syncBackendType:'gist'})`（`options.coffee:1700-1777` 已实现）；需 `chrome.storage.sync` 写 `zeroOmegaSync` | **L** | 🌐联网／🔒权限（`storage` 已够，`host_permissions:<all_urls>` 已够）／⚠️回归（`setOptionsSync` 的 conflict 分支会清空本地 options 再 init，`options.coffee:1736-1758`，UI 必须显式二次确认） |
| 6.1.2 | WebDAV 后端（`<uri>/zeroomega/`、`MKCOL`、`zeroomega-commit.txt`、20 字节随机 hex 提交号、Basic/Bearer 自协商、Digest 明确报错） | **已有**（实现）/ **缺失**（UI） | `sync_impl_webdav.coffee:3-5,15-156` 完整；**UI 无表单** | 同 6.1.1 加 WebDAV 分支：`#sync-webdav-uri`、`#sync-webdav-user`、`#sync-webdav-pass`、`#sync-backend-type` 选择器 | **M**（复用 6.1.1 的 UI 骨架） | 🌐联网／📐规范（Digest 不支持需在 UI 明示） |
| 6.1.3 | 内置 `storage.sync` 增强（`zeroOmegaSync` 键跨设备免配置） | **已有** | `options_sync.coffee:10,228-260`；`background.coffee:9,259-307`（`builtInSyncStorage.watch`） | — | — | 🌐联网（需用户登录 Chrome 账号）／🧪验证（跨设备行为无法本地验证） |
| 6.1.4 | 同步状态机（`pristine`/`sync`/`conflict`/`disabled`/`unsupported`） | **已有** | `options.coffee:140-190`、`1700-1802`；`resetOptionsSync` `1783-1802` | — | — | 静态证据 |
| 6.1.5 | 同步节流与去抖（推送 1000ms 去抖、10 次/分钟限速、远端轮询 5 分钟、本地写后 600ms 推送） | **已有** | `options_sync.coffee:23,47,99-108`；`sync_storage.coffee:264-267`、`121` | — | — | — |
| 6.1.6 | 冲突 UI（`options_group_conflicts` + `syncConflictAlert` + `syncEnableForce`） | **缺失** | 状态机已有，**无任何 UI** | 随 6.1.1：`syncOptions === 'conflict'` 时在 `#pane-backup` 显示「检测到冲突」+「强制以本机覆盖远端」按钮 → `setOptionsSync(true, {force:true, ...})` | **S**（含在 6.1.1） | ⚠️回归（`force:true` 会覆盖远端，需二次确认） |
| 6.1.7 | 同步不支持提示（`syncOptions === 'unsupported'`） | **缺失** | `options.coffee:140`、`1702-1703` 已写 state | 随 6.1.1：读 `getState({syncOptions})` 显示「本浏览器不支持配置同步」 | **S**（含在 6.1.1） | — |
| 6.1.8 | 重置同步存储（`resetOptionsSync`） | **已有**（实现）/ **缺失**（UI） | `options.coffee:1783-1802` | 随 6.1.1 加「重置同步」按钮 | **S** | ⚠️回归（清空远端同步存储不可逆） |
| 6.1.9 | `transformValueForSync`（剥离 `-customCss` 与远端 profile 易变字段） | **已有** | `options.coffee:92-102`；`background.coffee:242` 注入 | — | — | — |

### 6.2 订阅下载与更新（RuleList/PacProfile 拉取）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 6.2.1 | 定时更新（`-downloadInterval` > 0 → `alarms.create('omega.updateProfile')`） | **已有**（实现）/ **缺失**（UI） | `options.coffee:524-525`、`719-725`；`module/options.coffee:56-61`、`290-298` | 见 3.1.11 | **S** | 🌐联网 |
| 6.2.2 | 立即更新（`options_downloadProfileNow`） | **已有**（实现）/ **缺失**（UI） | `options.coffee:793-831` `updateProfile` | 见 1.10「立即更新」按钮 | **S**（含在 1.10） | 🌐联网 |
| 6.2.3 | 请求头 `headers[]` | **已有**（实现）/ **缺失**（UI） | `options.coffee:806-809` | 见 1.10 | **S**（含在 1.10） | — |
| 6.2.4 | 内容类型白名单 + HTML 拒绝 | **已有** | `fetch_url.coffee:48-85` | — | — | — |
| 6.2.5 | 去重与缓存（`sha256` + `lastUpdate`；PAC 缓存键含 revision 与站点规则） | **已有** | `options.coffee:816-827`；`proxy_impl.coffee:36-83`（`profilePacKey` 含 `JSON.stringify(siteProxyRules)`） | — | — | 静态证据：缓存键已含站点规则，规则改动必然 miss |
| 6.2.6 | 错误分类（`profileDownloadError_*`：ContentTypeRejected/HttpError/HttpNotFound/HttpServer/Network） | **已有** | `errors.coffee`；`fetch_url.coffee` | — | — | UI 无展示（随 1.10） |

### 6.3 导入导出与备份

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 6.3.1 | 导出全部选项 JSON | **部分**【二创】 | `ui/options.js:841-860` `exportAll()`（手写白名单：`schemaVersion`/`siteProxyRules`/`siteProxyEnabled`/`siteProxySubresourceEnabled`/`geoSpoof`/`signalSpoof`/`profiles`）；**不含任何 `-` 前缀键** | 见 6.4-① | **S** | 口径 F |
| 6.3.2 | 导入全部选项 JSON | **部分**【二创】 | `ui/options.js:884-935` `importAll()`（只 `addSiteProxyRule` + `setGeoSpoofConfig` + `setSignalSpoofConfig`；**不导入 profiles、不导入 `-` 键**） | 补齐：`parsed.profiles` 逐条 `addProfile`；`parsed` 中的 `-` 键走 `patch()` 或 `_setOptions`（`options.coffee:435-449` 已有 `patch`，可直接用 jsondiffpatch 语义）；`siteProxyEnabled`/`siteProxySubresourceEnabled` 调对应 setter | **M** | ⚠️回归（`patch` 会触发 `applyProfile` 重新下发 PAC）／🧪验证（`ui_pages.coffee:335-366` 现有导入测试只覆盖规则数组） |
| 6.3.3 | 导出 profile 为 PAC 文件（`pacForProfile`） | **已有**（实现）/ **缺失**（UI） | `options.coffee:612-617` `pacForProfile(profile, compress)` | `#pane-servers` 每个 profile 行加「导出 PAC」→ `send('pacForProfile', name, false)` → `Blob` + `a.download`；需 `URL.createObjectURL` + `<a>` 触发（popup/options 均可） | **S** | — |
| 6.3.4 | 导出旧规则列表（`rule_list.coffee:88-113` `compose`，含 `@with result` 与排除模式） | **已有**（实现）/ **缺失**（UI） | `rule_list.coffee:88-113` | 随 6.3.3，RuleList profile 行加「导出规则列表」→ 需 `Options` 暴露一个 `exportRuleList(name)`（当前 `compose` 未在 `options.coffee` 暴露，需新增薄封装） | **M** | 需在 `options.coffee` 新增方法（当前无） |
| 6.3.5 | 本地备份 / 本地恢复（`options_makeBackup` / `options_restoreLocal`） | **部分** | `ui/options.js:862-882` `copyAll()`（复制到剪贴板，含 `execCommand` 回退）；无「下载为文件」与「从文件导入」 | `#pane-backup` 加「下载备份文件」（`Blob` + `a.download`）与「选择文件导入」（`<input type="file">` + `FileReader`） | **S** | — |
| 6.3.6 | 在线恢复（Gist/WebDAV 拉取覆盖本地） | **缺失** | `setOptionsSync` 的 conflict 分支可覆盖本地（`options.coffee:1736-1758`），但无独立「从远端恢复」入口 | 随 6.1.1：加「从远端恢复」按钮 → `setOptionsSync(true, {force:true, ...})` | **S**（含在 6.1.1） | ⚠️回归（覆盖本地不可逆） |
| 6.3.7 | 导入结果提示（`importSuccess` / `importFormatError` / `importDownloadError`） | **部分** | `ui/options.js:934` 显示「新增 N 条，跳过 M 条」 | 扩展为分类提示（格式错误 / 下载错误 / 部分跳过原因） | **S** | — |
| 6.3.8 | 重置全部选项（`resetAllOptions` + 清 IndexedDB + reload） | **已有** | `background.coffee:450-457` `resetAllOptions`；`omega_debug.coffee:36-56`；`background.coffee:518-520` 消息分支 | — | — | **UI 无入口**（`ui/options.js` 不调 `resetAllOptions`），需在 `#pane-about` 加「重置全部」+ 二次确认 | **S** |

### 6.4 口径 F 索引（ZeroOmega 域的 4 条「部分实现」）

> 为避免重复计量，本节**只做索引**，不重复状态与落点；每条在矩阵中**恰好出现一次**，见「正文行号」列。

| # | 口径 F 条目 | 正文位置 | 一句话落点 |
|---|---|---|---|
| 6.4-① | 导入不恢复 `-` 前缀设置 | **§6.3.2**（主条目）+ §6.3.1 | 导入补 `parsed.settings` → `setRawSettings`；导出补 14 个 `-` 键 |
| 6.4-② | 自动切换规则无编辑入口 | **§1.8-①** | 后台 `updateSwitchRule` + UI 规则行「编辑」按钮 |
| 6.4-③ | 站点规则单条 `subresource` 后台可存但 UI 无入口 | **§1.8-③** | `#pane-rules` 加 `#rule-subresource` 开关 + 表格列 |
| 6.4-④ | UI scheme 下拉缺 `https` | **§1.3-①** | `#profile-scheme` 加 `<option value="https">` |

> 上表 4 条的状态、落点、量级与风险均已写在对应正文行，本表不重复计量。

---

## 7. 认证与外部控制

### 7.1 proxyAuth（代理认证）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 7.1.1 | `webRequest.onAuthRequired`（blocking）注册 + `onCompleted`/`onErrorOccurred` 清理 | **已有** | `proxy_auth.coffee:11-32` | — | — | 静态证据：`webRequestAuthProvider` 权限已在 `manifest-chrome.json:51` |
| 7.1.2 | 按 `host:port` 建凭据表，同代理多套凭据按尝试次数轮换，耗尽回退 `auth.all` | **已有** | `proxy_auth.coffee:35-58`、`63-87` | — | — | — |
| 7.1.3 | 仅处理 `details.isProxy` | **已有** | `proxy_auth.coffee:64` | — | — | — |
| 7.1.4 | **UI：输入代理用户名/密码** | **缺失** | 见 §1.6（无 `#profile-auth-user`/`#profile-auth-pass`） | 见 1.6 | **M** | 见 1.6 |
| 7.1.5 | 认证风险提示（`authNotSupported` / `authAllWarningPac*` / `authReferencedWarning`） | **缺失** | 仅词条（口径 A） | 随 7.1.4：在 `#profile-auth` 区域加 3 条说明（PAC/PacScript/PacUrl 场景下 `auth.all` 不生效） | **S**（含在 1.6） | — |
| 7.1.6 | `setProxyAuth` 调用链（`applyProfile` 前收集引用 profile 并注册） | **已有** | `proxy_impl.coffee:23-35`；`proxy_impl_settings.coffee:44-46` | — | — | — |

### 7.2 proxyDNS

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 7.2.1 | profile 级 `proxyDNS` 布尔字段 | **不适用**（Chrome） | 内核字段存在；`proxy_impl_firefox.coffee:130-153`、`proxy_impl_listener.coffee:97-120` 生效；`proxy_impl_settings.coffee:58-88` 不下发 | — | — | Chrome 无对应 API，见 §9-5 |
| 7.2.2 | UI 开关 `options_proxy_proxyDNS` | **不适用**（Chrome） | 仅词条 | — | — | 同 7.2.1；若将来支持 Firefox 目标，需在 `manifest-firefox.json` 路径下显示该开关 |

### 7.3 外部控制 API（`onConnectExternal`）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 7.3.1 | `chrome.runtime.onConnectExternal` 监听 | **已有** | `external_api.coffee:12-17`；`background.coffee:253-254` `listen()` | — | — | — |
| 7.3.2 | 白名单扩展 id `padekgcemlokbadohgkifijomclgjgif` + 权限等级 8/16/32 | **已有** | `external_api.coffee:9-11`、`32-38` | — | — | — |
| 7.3.3 | 动作 `getOptions`（≥8） | **已有** | `external_api.coffee:59-61` | — | — | — |
| 7.3.4 | 动作 `disable`（≥16，切 system + 角标 `X` + popup 换 iframe） | **已有** | `external_api.coffee:43-55` | — | — | 静态证据：`chrome.action.setPopup` 切换依赖 `globalThis.POPUPHTMLURL`（`x-background.js:26-31`） |
| 7.3.5 | 动作 `enable`（恢复 profile/popup/quick switch） | **已有** | `external_api.coffee:21-30`、`56-58` | — | — | — |
| 7.3.6 | 禁用期间原因区分 `disabled`/`upgrade` | **已有** | `external_api.coffee:48-52` | — | — | — |
| 7.3.7 | 端口断开自动 `reenable` | **已有** | `external_api.coffee:17`、`21-30` | — | — | — |
| 7.3.8 | 与 `-revertProxyChanges` 联动（外部 API 禁用时跳过回滚） | **已有** | `background.coffee:340-341` | — | — | — |
| 7.3.9 | 未知 action 返回 `noSuchAction` | **已有** | `external_api.coffee:62-66` | — | — | — |

### 7.4 SwitchySharp 集成（休眠）

| # | 功能项 | 状态 | 当前落点 | 说明 | 量 |
|---|---|---|---|---|---|
| 7.4.1 | SwitchySharp 联动（连接 `dpplabbmogkhghncfbfdeeokoefdjegm`、握手 `disable`/`getOptions`、5 秒重连） | **不适用**（上游自禁） | 实现完整 `switchysharp.coffee:6-57`；调用点 `background.coffee:256-258` 用 `and false` 永久关闭 | 上游自身禁用，见 §9-9 | — |

---

## 8. 国际化

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 8.1 | 27 个语言目录（`src/omega-locales/*/LC_MESSAGES/omega-web.po`） | **已有** | 仓库内 27 个 `.po`（T1 §9）；`build/locales.js` 转 `_locales/*/messages.json`；`build/build.js:88` 调用 | — | — | 静态证据：`dist-chrome/_locales` 未生成（未运行 build） |
| 8.2 | `en_US` 基准 381 个 msgid | **已有** | `src/omega-locales/en_US/LC_MESSAGES/omega-web.po` | — | — | — |
| 8.3 | `default_locale: en` | **已有** | `overlay/manifest-chrome.json:14`；`build/validate.js:76-78` 校验默认 locale 的 `messages.json` 存在 | — | — | — |
| 8.4 | **UI 界面文案本地化** | **缺失** | `ui/options.html` / `ui/popup.html` 全部**硬编码中文**（T3 §7 已记「界面语言：中文（硬编码）」）；`ui/*.js` 的 `setStatus`/`showToast` 文案亦硬编码 | 两条路径：①**最小改动**——把 `ui/*.html` 与 `ui/*.js` 的文案抽成 `ui/i18n.js` 字典（`zh_CN` 一份，英文可选），按 `navigator.language` 选择；②**对齐上游**——让 `ui` 复用 `_locales` 的 `__MSG_*__`（需 `chrome.i18n.getMessage`，仅在扩展页面可用，`ui` 页面是扩展页面，可行）。推荐 ①，因上游 `options_*` 词条对应的是缺失的 `omega-web` 结构，直接复用会错位（口径 A） | **L** | ⚠️回归（全量文案替换，`test/ui_pages.coffee` 15 条断言大量依赖中文文案，如 `/已添加/`、`/不会生效/`、`/已切换为/`，需同步改为按 id/属性断言）／🧪验证 |
| 8.5 | 词条前缀分布（`options_*` 272 / `condition_*` 27 / `popup_*` 25 / `browserAction_*` 16 / `about_*` 10 / `contextMenu_*` 7 / `ruleList_*` 6 / `dialog_*` 4 / `profile_*` 4 / `manifest_*` 3 / `inputClear_*` 2 / `ruleListFormat_*` 2 / 3 个单条） | **部分** | `manifest_*` 3 条已被 `manifest-chrome.json` 使用（`__MSG_manifest_app_description__`、`__MSG_manifest_icon_default_title__` 等）；`contextMenu_*` 6 条被 `background_preload.coffee` 使用；`popup_*`/`browserAction_*`/`profile_*` 部分被 `background.coffee`/`module/options.coffee` 使用；**`options_*` 272 条与 `condition_*` 27 条在本仓库无消费点**（口径 A：UI 在缺失的 `omega-web`） | 随 8.4：若走路径 ①，这些词条继续闲置（可接受，不删）；若走路径 ②，需按本仓库 8 pane 结构重新映射，不能照搬 272 条 | **S**（若只做路径 ① 则无需额外工作量；路径 ② 的映射工作已计入 8.4 的 L） | 口径 A：**不得**判为「上游已有 UI / 合并版缺失」，只能判「上游意图存在」 |
| 8.6 | 词条异常（有 `condition_FalseCondition` 无 `condition_TrueCondition`；无 `condition_*Bypass*` 名称词条） | **已有**（保留现状） | T1 §9 记录 | 若做 2.1（`TrueCondition` UI），需自写文案（不依赖缺失词条） | — | 口径 A |
| 8.7 | `about_*` 10 条（关于页） | **部分** | 本仓库 `#pane-about` 有 4 个只读字段（`#about-version`/`#about-schema`/`#about-impl`/`#about-rules`），文案自写；上游 10 条词条内容（版本/许可/致谢等）未逐条对应 | `#pane-about` 补：许可证（GPL-3.0，已在 `LICENSE`）、上游项目链接、GeoSpoof 参考说明（`ui/options.html:786` 已有一句） | **S** | — |
| 8.8 | `dialog_*` 4 条（取消/关闭/确定/保存） | **部分** | 本仓库用原生 `confirm()`（`ui/options.js:368`/`484`/`605`）与按钮文案自写 | 随 8.4 抽字典 | **S** | — |
| 8.9 | `inputClear_*` 2 条（输入框清除/还原） | **缺失** | 本仓库输入框无清除按钮 | `ui/options.js` 给 `#search`/`#site`/`#profile-host` 等加 `×` 清除按钮（可复用一个小 helper） | **S** | — |
| 8.10 | `ruleList_*` 6 条 + `ruleListFormat_*` 2 条 | **缺失**（无 UI） | 仅词条；内核 `rule_list.coffee` 有 `ruleListFormats`（`profiles.coffee:65-68`） | 随 1.10（RuleList UI），格式下拉用 `ruleListFormats` 的 `format`/`name` 渲染 | **S**（含在 1.10） | — |
| 8.11 | 构建期 PO → `messages.json` | **已有** | `build/locales.js`；`build/build.js:88`；`build/validate.js:92-104` 校验每个 locale 目录有非空合法 JSON | — | — | 静态证据：未运行 build，`dist-chrome/_locales` 不存在 |

---

## 9. 不适用清单（T1 的 12 项 Chrome 不支持/降级，口径 E）

> 口径 E：沿用 T1 结论，**逐条保留不删除**。这些是**平台能力边界**，不是合并版遗漏；未来若新增 Firefox 目标才需重新评估。

| # | 能力 | 上游实现 | 状态 | 原因（Chrome） | 合并版对应处理 |
|---|---|---|---|---|---|
| 9-1 | `SystemProfile` 写入 PAC | `profiles.coffee:256-258` 直接抛错 | **不适用** | PAC 无法表达「交还系统」；Chrome 走 `chrome.proxy.settings.clear()` | 已正确降级：`proxy_impl_settings.coffee:12-15`；§1.1 |
| 9-2 | PAC 本地文件 `file://` | `profiles.coffee:351` 不可内联；`proxy_impl_settings.coffee:31-33` 仅在无脚本时下发 url | **不适用** | Chrome MV3 禁止 `file://` PAC，需 http(s) 或 data | 已处理：`PacProfile` 分支保留 url 路径但实际不可用；见 §1.9 |
| 9-3 | FTP 代理 | `schemes` 含 `ftp`（`profiles.coffee:49`）；`proxyForFtp`（`280-341`） | **不适用** | Chrome 88+ 已移除 FTP 客户端；`fixed_servers.rules.proxyForFtp` 无流量可承接，PAC 返回 FTP 亦被忽略 | 字段保留用于 Firefox/旧版兼容；§1.4 的 per-protocol UI 若做，`ftp` 一栏应标注「Chrome 不生效」 |
| 9-4 | 每请求 full-URL 分流 | `ListenerProxyImpl.features=['fullUrl','socks5Auth']`（`proxy_impl_listener.coffee:8-9`）依赖 `browser.proxy.onRequest` | **不适用** | Chrome 无 `proxy.onRequest`；只能 PAC（`fullUrlHttp` feature，`proxy_impl_settings.coffee:9`）；`fixed_servers` 模式不支持 URL 条件 | 已降级：Chrome 走 PAC（`_wrapSiteProxyPac`），站点规则/自动切换的 URL 条件在 PAC 内可表达；`fixed_servers` 仅用于纯 FixedProfile 无规则场景 |
| 9-5 | `proxyDNS`（SOCKS 远程 DNS） | `proxy_impl_firefox.coffee:145-147`；listener `112-114` | **不适用** | Chrome 无 `proxyDNS` API；DNS 由系统/代理解析，不可由扩展指定 | `proxy_impl_settings.coffee:58-88` 不下发；§1.5、§7.2.1 |
| 9-6 | SOCKS5 用户名密码认证 | Firefox `proxyInfo.username/password`（`proxy_impl_firefox.coffee:135-144`） | **不适用** | Chrome 仅能通过 `webRequest.onAuthRequired` 处理 HTTP 代理认证；SOCKS5 认证不可注入 | `proxy_auth.coffee` 仅对 `details.isProxy` 生效，SOCKS5 场景无凭据可用；§1.6 的 auth UI 需注明「仅 HTTP/HTTPS 代理生效」 |
| 9-7 | AutoDetect / WPAD | 仅作为外部配置解析与 v1 迁移（`proxy_impl_settings.coffee:114-119`；`options.coffee:341-346`） | **不适用** | 扩展不主动设置 `auto_detect`；依赖系统 WPAD，企业网络外通常无效 | 仅 `parseExternalProfile` 反解支持；§1.12 |
| 9-8 | IPv6 子网 `isInNetEx` | 优先 `isInNetEx`，缺失回退 `isInNet`（`conditions.coffee:539-562`） | **不适用** | Chrome PAC 无 `isInNetEx`，回退路径对 IPv6 掩码表达能力有限 | 内核已实现回退；`IpCondition` 的 IPv6 场景在 Chrome 精度受限；§2.9 |
| 9-9 | SwitchySharp 联动 | `switchysharp.coffee` 完整实现 | **不适用** | 调用点 `and false` 永久禁用（`background.coffee:256-258`） | 上游自身禁用；§7.4.1 |
| 9-10 | 「检查页面」菜单（`inspectPage`） | 代码存在但注释（`inspect.coffee:25-33`） | **不适用** | 上游自身未启用，仅 frame/link/element 三种 | 且本仓库 `background_preload.coffee` 连 frame/link/element 也未创建；§4.3.1–4.3.4、§5.1 |
| 9-11 | 网络监控页 / 临时规则页 | `background_preload.coffee:49-59` 引用 | **部分**（非「不适用」） | 页面在缺失的 `omega-web`（口径 A）；本仓库无等价页 | **M**（可补的缺口，非平台限制）：§5.2.5 监控页 + §5.3.5 临时规则页，各 M |
| 9-12 | MV3 后台常驻 | `background.coffee` 全量逻辑 | **不适用**（已主动改造） | Service Worker 会休眠；临时规则改存 `chrome.storage.session`（`module/options.coffee:103-140`）；`x-background.js:33-35` 明确移除 keepAlive | 合并版有意偏离，见 §5.4.1；**注意**：§9-11 的「监控页/临时规则页」虽在 T1 表中同列 12 项之一，但它是**实现缺口**而非平台限制，故此处拆为两条并分别给结论（口径 G：证据更强的一方为准） |

> **口径 G 分歧标注**：T1 §10 把「监控页/临时规则页缺失」与其余 11 项并列为「Chrome 不支持/降级」。本矩阵认为该条**性质不同**——其余 11 项是平台能力边界（不可实现），而该条是**上游 UI 包缺失导致的可补缺口**（口径 A 已确认 `omega-web` 不在仓库）。故本矩阵将其标为 **部分** 并给出 M 级实现落点，同时保留原条目编号 `9-11` 以便回溯 T1。这是本文件对 T1 的唯一实质修正，已在此显式声明。

---

## 10. 缺口计数汇总（ZeroOmega 域）

> 计数口径：**逐行脚本核对**（`Get-Content` 按 `|` 分列，取第 3 列起首个 `已有/部分/缺失/不适用` token，剥离 `**` 粗体）。总计 **200 个功能行**（不含 §9 的 12 条不适用清单本身，避免与正文重复计数）。§6.4 为索引表，其 4 条已在正文计数，本表不含。

### 10.1 按章节统计（精确值）

| 章节 | 功能项 | 已有 | 部分 | 缺失 | 不适用 |
|---|---|---|---|---|---|
| §1 代理内核（7 profile + 3 别名 + 横切） | 22 | 6 | 6 | 8 | 2 |
| §2 条件类型（12 + 2 横切） | 14 | 8 | 3 | 3 | 0 |
| §3.1 `-` 选项键 | 14 | 8 | 0 | 6 | 0 |
| §3.2 设置组（23 + 3 tab） | 24 | 1 | 7 | 16 | 0 |
| §4.1 `popup_*` 词条 | 25 | 2 | 11 | 12 | 0 |
| §4.2 `browserAction_*` 词条 | 16 | 13 | 0 | 3 | 0 |
| §4.3 菜单/快捷键 | 12 | 5 | 5 | 1 | 1 |
| §5.1 Inspect | 5 | 3 | 1 | 0 | 1 |
| §5.2 网络监控 | 8 | 6 | 1 | 1 | 0 |
| §5.3 临时规则 | 6 | 4 | 1 | 1 | 0 |
| §5.4 MV3 常驻 | 2 | 1 | 0 | 0 | 1 |
| §6.1 同步后端 | 9 | 7 | 0 | 2 | 0 |
| §6.2 订阅下载 | 6 | 6 | 0 | 0 | 0 |
| §6.3 导入导出备份 | 8 | 3 | 4 | 1 | 0 |
| §7.1 proxyAuth | 6 | 4 | 0 | 2 | 0 |
| §7.2 proxyDNS | 2 | 0 | 0 | 0 | 2 |
| §7.3 外部控制 API | 9 | 9 | 0 | 0 | 0 |
| §7.4 SwitchySharp | 1 | 0 | 0 | 0 | 1 |
| §8 国际化 | 11 | 5 | 3 | 3 | 0 |
| **合计** | **200** | **91** | **42** | **59** | **8** |

> 校验：91 + 42 + 59 + 8 = 200 ✓

### 10.2 关键缺口计数（可直接用于排期）

| 维度 | 数量 | 明细 |
|---|---|---|
| **ZeroOmega 域功能行** | **200** | 见 10.1 |
| **缺失** | **59** | 集中在 §3.2 设置组（16，多为词条级意图）、§4.1 popup 词条（12）、§1 代理内核（8）、§3.1 选项键（6） |
| **部分** | **42** | 含口径 F 的 4 条（§1.3-①、§1.8-①、§1.8-③、§6.3.1/6.3.2） |
| **不适用** | **8** | §1.5 proxyDNS、§1.12 AutoDetect、§4.3.1 inspectPage、§5.1.5 Inspect 子页、§5.4.1 keepAlive、§7.2.1+7.2.2 proxyDNS UI、§7.4.1 SwitchySharp |
| **§9 平台边界清单** | **12 条** | 11 条不适用 + 1 条部分（9-11，性质修正见 §9 末注） |
| **口径 F 落地** | **4/4** | ①§6.3.2 ②§1.8-① ③§1.8-③ ④§1.3-①，全部标「部分」并带落点 |
| **口径 B 落地** | **14/14** | §3.1 恰好 14 行 |
| **口径 E 落地** | **12/12** | §9 恰好 12 行，逐条带原因 |
| **待办项（缺失+部分）** | **102** | 见 10.3 工作量分布 |
| **需新增权限** | **0** | ZeroOmega 域全部可在现有 9 permissions + `<all_urls>` 内实现 |
| **需外部服务** | **3 类** | Gist（`api.github.com`）／WebDAV（用户自填 URI）／订阅源（`sourceUrl`/`pacUrl`）。均用户主动配置 |
| **需补测试** | **6 处** | 1.8-①（`switch_profile.cjs` +2）／1.3-①（`ui_pages.coffee` +1）／6.3.2（扩导入断言）／1.8-③（加列改断言）／5.2.5+5.3.5（新页面无 E2E）／1.17（rename 无测试） |

### 10.3 工作量分布（102 个待办项）

| 量级 | 数量 | 代表项 |
|---|---|---|
| **S** | **54** | 1.3-①（scheme https）、1.8-③（subresource UI）、2.1/2.2（True/False 条件）、3.1.4/5/6/10/11/13、4.1 多数提示类、4.3.2–4.3.4（inspect 菜单）、8.9（输入清除） |
| **M** | **29** | 1.4（per-protocol）、1.6（auth UI）、1.8（SwitchProfile 整体）、1.8-①（规则编辑）、1.9（PacProfile）、1.17（rename）、3.1.4/10/13、3.2.3/4/6/10/12/13/21/23、4.1.2/4/8/10/21、4.3.6/7、5.2.5（监控页）、5.3.5（临时规则页）、5.3.6、6.3.2（导入补全）、7.1.4（auth UI） |
| **L** | **4** | **1.10** RuleList 完整 UI（含格式/头部/文本/更新）／**3.2.9** 同步 UI（Gist+WebDAV+冲突+状态机）／**3.2.16** RuleList 配置组（与 1.10 同源，UI 拆分计量）／**8.4** UI 文案本地化（全量文案抽取 + 15 条 jsdom 断言改写） |
| 未标量级 | **15** | 均为「已有」行（无需工作量，如 1.1/1.2/1.7/1.15/2.3/5.1.1 等） |

> 校验：54 + 29 + 4 + 15 = 102 ✓

### 10.4 与 T1/T3 的数量对账

| 项 | T1/T3 报告 | 本矩阵 | 差异说明 |
|---|---|---|---|
| Profile 类型 | 7 + 3 别名 | §1 共 **22** 行 = 7 主类型（1.1–1.3、1.8、1.9、1.10、1.11）+ 3 别名（1.12–1.14）+ 12 横切/子项（1.3-①、1.4、1.5、1.6、1.7、1.8-①、1.8-②、1.8-③、1.15、1.16、1.17、1.18） | 横切项为完整性补充，不属 T1 的 7 类；1.5（proxyDNS）与 1.12（AutoDetect）为不适用 |
| 条件类型 | 12 | §2 共 14 行 = 12 条件 + 2 横切（文本互转、帮助文案） | 一致 |
| `-` 选项键 | 14 | §3.1 恰好 **14** 行 | 完全一致（口径 B） |
| 设置组 | 23 + 3 tab | §3.2 共 **24** 行 = 23 组 + 1 行 tab | 完全一致 |
| `popup_*` | 25 | §4.1 恰好 **25** 行 | 完全一致 |
| `browserAction_*` | 16 | §4.2 恰好 **16** 行 | 完全一致 |
| `contextMenu_*` | 7 词条 / 9 菜单项 | §4.3 共 12 行 = 7 词条 + 3 复用项 + 1 快捷键 + 1 配置入口 | 一致（9 菜单项 = 7 专属 + 2 复用，本表另列第 3 个复用项 `options` 故为 3） |
| 语言 | 27 目录 / 381 msgid | §8 共 11 行 | 一致 |
| Chrome 不适用 | 12 | §9 恰好 **12** 行（9-1~9-12） | 一致；9-11 性质修正已在 §9 声明 |
| T3 的 10 条「部分」中属 ZeroOmega 域 | 4 条 | 全部进入（1.3-①、1.8-①、1.8-③、6.3.1/6.3.2） | 其余 6 条属 GeoSpoof 域，见 T4b |

---

## 11. 证据级别与限制（口径 G 最终声明）

1. **本矩阵全部结论为静态源码证据**。`node_modules` 未安装、`dist-chrome/` 不存在，`npm test`（120 个 `it`）、`npm run build:chrome`、`npm run verify:chrome`、`tools/e2e/*`（7 个脚本 58 个 `check`）**均未运行**。
2. 因此「已有」= 源码路径完整、无已知静态阻断，**不等于运行时验证通过**。凡依赖运行时行为的行，风险列已标 `🧪验证`。
3. `tools/e2e/` 中 7 个脚本的覆盖范围（T3 §6.3）可作为将来运行时验收的现成基线，但本轮未执行。
4. 本矩阵**不涉及 GeoSpoof 域**（时间/时区/位置/信号/Worker/WebRTC/精度/站点范围等），该部分见 `docs/audit/gap-matrix-geospoof.md`（T4b）。
5. 口径 A 导致的固有不确定：272 条 `options_*` 词条对应的上游 UI 结构无法逐行取证，本矩阵只按「合并版是否提供等价能力」判定，不外推上游 UI 细节。
