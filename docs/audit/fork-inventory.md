# 当前合并版能力盘点（原始事实清单）

> 审计对象：`HEAD a7898ec76bc1bbd19c8abadec75637c5bf7d5350`（"docs: 原版 ZeroOmega × GeoSpoof 全功能清单 + 开发方案；执行 P1"）
> 工作区：`D:\Users\Documents\Object\ZeroOmega-Chrome-Mobile`
> 审计方式：只读源码静态盘点。`git status --porcelain` 仅显示未跟踪文件（`.agent-teams/`、`tools/_dump-*.js`、`tools/_*.txt`），无已跟踪文件的未提交改动。
> 边界：本文只记录「合并版自身已实现 / 部分实现 / 未实现」的原始状态，**不**与上游 ZeroOmega / GeoSpoof 做差距判断（由 T4 承担）。
>
> **执行限制（必须声明）**：`node_modules` 未安装（`Test-Path node_modules` = False），`dist-chrome/` 不存在。因此 `npm test`、`npm run build:chrome`、`npm run verify:chrome`、`tools/e2e/*` **均未实际运行**。下文所有计数（测试项数、检查项数、控件数）均为源码静态列举结果，非运行时输出。

---

## 1. 选项页（`ui/options.html` + `ui/options.js`）

单页 8 个 pane，左侧 `.nav-item[data-pane]` 切换，`history.replaceState` 写入 `#pane`，`hashchange` 反向同步（[options.js](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/ui/options.js#L54-L78)）。所有事件绑定集中在 `DOMContentLoaded`，无内联 handler。

导航项 8 个：`general / servers / rules / switch / location / signals / backup / about`，分三组（代理 / 位置 / 其他），`servers/rules/switch` 带计数 badge。

### 1.1 常规 `#pane-general`

| # | 控件 id | 类型 | 标签 | 后台方法 |
|---|---|---|---|---|
| 1 | `global-profile` | select | 当前使用的代理（全局代理） | `applyProfile(name)`；读取用 `getState({currentProfileName,isSystemProfile})` |
| 2 | `site-proxy-enabled` | checkbox 开关 | 启用站点代理白名单 | `setSiteProxyEnabled(bool)` |
| 3 | `subresource-enabled` | checkbox 开关（默认勾选） | 子资源继承代理 | `setSiteProxySubresourceEnabled(bool)` |
| 4 | `startup-profile` | select（首项「不设置（保持当前）」） | 启动时使用的代理 | `setGeneralSettings({startupProfileName})` |
| 5 | `refresh-on-change` | checkbox 开关 | 切换代理后刷新当前页 | `setGeneralSettings({refreshOnProfileChange})` |
| 6 | `badge-text` | checkbox 开关 | 图标角标显示代理名 | `setGeneralSettings({showResultProfileOnActionBadgeText})` |

只读展示位：`global-msg`、`enabled-msg`、`general-settings-msg`。`system` 状态会触发红色提示「代理交还给浏览器，站点规则不会生效」（[options.js](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/ui/options.js#L619-L648)）。

### 1.2 代理服务器 `#pane-servers`

| # | 控件 id | 类型 | 说明 | 后台方法 |
|---|---|---|---|---|
| 7 | `profile-name` | text（编辑态 disabled） | 代理名称 | — |
| 8 | `profile-scheme` | select | `http` / `socks5` / `socks4`（UI 仅 3 项，无 https 选项） | — |
| 9 | `profile-host` | text | 主机 | — |
| 10 | `profile-port` | number（1–65535） | 端口 | — |
| 11 | `profile-bypass` | textarea | 不走代理，逐行，支持 `*.example.com` | — |
| 12 | `profile-save` | submit 按钮 | 新建 → `addProfile({profileType:'FixedProfile', fallbackProxy, bypassList})`；编辑 → `updateProfileProxy(name, proxy, bypass)` | 见左 |
| 13 | `profile-cancel` | 按钮（编辑态出现） | 取消编辑 | — |
| 14 | `profile-list` 每项「编辑」 | 动态按钮 | 仅 `FixedProfile` 显示 | — |
| 15 | `profile-list` 每项「删除」 | 动态按钮 | 仅非 `builtin` 显示；确认框会提示连带删除 N 条规则 | `deleteProfile(name)` → `{removedRules}` |

列表项标注「使用中」（当前 profile）与「内置」；地址按 `proxy/fallbackProxy/proxyForHttps/proxyForHttp` 顺序取首个（[options.js](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/ui/options.js#L148-L217)）。

### 1.3 站点规则 `#pane-rules`

| # | 控件 id | 类型 | 说明 | 后台方法 |
|---|---|---|---|---|
| 16 | `site` | text | 站点；`normalizeSite` 会去 scheme/端口/首尾点 | — |
| 17 | `profile` | select | 目标代理 | — |
| 18 | `cover-subdomain` | checkbox 开关 | 覆盖子域名 `*.example.com` | — |
| 19 | `paths` | textarea | 子路径，换行/逗号分隔，自动补前导 `/` 并小写 | — |
| 20 | `save` | submit 按钮 | 新增 → `addSiteProxyRule(payload)`；编辑 → `updateSiteProxyRule(id, payload)` | 见左 |
| 21 | `cancel` | 按钮（编辑态出现） | 取消编辑 | — |
| 22 | `search` | search | 前端过滤（站点 / 代理名 / 路径） | 无（纯本地） |
| 23 | `rule-rows` 每行「编辑」 | 动态按钮 | 回填表单 | — |
| 24 | `rule-rows` 每行「删除」 | 动态按钮 | confirm 后删除 | `removeSiteProxyRule(id)` |

表格列：站点 / 覆盖范围（含子域名·仅本站）/ 子路径（`全部路径` 兜底）/ 代理 / 操作。计数 `#count` 在过滤时显示 `m / n 条`。保存后会额外 `loadGlobalProfile()` 同步全局下拉（避免后台自动切 `direct` 后 UI 仍显示 `system`）。

> 注意：站点规则表单**没有** `subresource`（单条规则级子资源开关）控件，只有全局开关；后台 `_normalizeSiteProxyRule` 仍会写入 `subresource`（默认 `true`）。

### 1.4 自动切换 `#pane-switch`

| # | 控件 id | 类型 | 说明 | 后台方法 |
|---|---|---|---|---|
| 25 | `switch-profile` | select | 选择要查看/编辑的 SwitchProfile | `getSwitchProfiles()` |
| 26 | `switch-default` | select | 兜底（都不命中时） | `setDefaultProfile(profileName, defaultProfileName)` |
| 27 | `switch-rows` 每行「删除」 | 动态按钮 | 按 index 删除 | `removeSwitchRule(profileName, index)` |
| 28 | `switch-type` | select（10 种） | 条件类型 | — |
| 29 | `switch-pattern` | text | 匹配模式 | — |
| 30 | `switch-target` | select | 目标代理 | — |
| 31 | `switch-add` | submit 按钮 | 添加规则 | `addSwitchRule(profileName, conditionType, pattern, targetName)` |

10 种条件（值与 `addSwitchRule` 的 `allowed` 白名单完全一致，[options.coffee](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/src/omega-target/src/options.coffee#L1446-L1448)）：

| 条件类型 | UI 标签 | 模式串语法 |
|---|---|---|
| `HostWildcardCondition` | 域名通配符 | `*.example.com` |
| `UrlWildcardCondition` | URL 通配符 | `*://x/*` |
| `HostRegexCondition` | 域名正则 | 正则串 |
| `UrlRegexCondition` | URL 正则 | 正则串 |
| `KeywordCondition` | 关键字 | 任意子串 |
| `BypassCondition` | 绕过代理（Bypass） | 模式串 |
| `IpCondition` | IP / CIDR | `1.2.3.4/24`（缺省 IPv4=32 / IPv6=128） |
| `HostLevelsCondition` | 域名层数 | `2~4` |
| `WeekdayCondition` | 星期 | `0,1,2`（0=周日），转 7 位 `days` 串 |
| `TimeCondition` | 时间段 | `9~18`（0–23 时） |

现有规则表**只读**：列条件文本 / 目标代理 / 删除，没有「编辑」入口（编辑能力在后台存在，UI 未接）。无 SwitchProfile 时显示引导文案并禁用默认代理下拉。

### 1.5 位置与时区 `#pane-location`

| # | 控件 id | 类型 | 说明 | 后台方法 |
|---|---|---|---|---|
| 32 | `geo-enabled` | checkbox 开关 | 启用位置与时区伪装（change 即保存） | `setGeoSpoofConfig({...})` |
| 33 | `geo-lat` | number（-90~90） | 纬度 | — |
| 34 | `geo-lng` | number（-180~180） | 经度 | — |
| 35 | `geo-accuracy` | number（≥0，默认 10） | 精度（米） | — |
| 36 | `geo-timezone` | number（-12~14，step 0.5） | 时区偏移（UTC 小时） | — |
| 37 | `geo-save` | 按钮 | 保存（含 siteLocations 解析） | `setGeoSpoofConfig(payload)` |
| 38 | `geo-clear` | 按钮 | 清除并关闭伪装 | `setGeoSpoofConfig({enabled:false,lat:0,lng:0,accuracy:10,tzOffset:0})` |
| 39 | `geo-scope-mode` | select | `all` / `allowlist` / `denylist` | — |
| 40 | `geo-scope-list` | textarea | 作用范围站点列表，逐行 | — |
| 41 | `geo-site-locations` | textarea | 每站点位置文本协议 | — |

**siteLocations 文本协议**（`a | b | c | d | e | f`，[options.js](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/ui/options.js#L714-L741)）：

- 格式：`站点(多个用逗号) | 纬度 | 经度 | 时区偏移 | 精度 | 标签`
- 字段数 < 4 抛「第 N 行格式不对」；精度缺省 10；标签可省。
- 解析结果 `{id:'loc-<行号>', patterns[], lat, lng, tzOffset, accuracy, label}`。
- 回写方向：`patterns.join(',') + ' | ' + lat + ' | ' + lng + ' | ' + tzOffset + ' | ' + accuracy + ' | ' + label`。
- 保存值经 `setGeoSpoofConfig` 做区间校验（纬度 ±90、经度 ±180、精度 ≥0、时区 -12~14、scopeMode 枚举、patterns 非空）。

scopeList 语法（content script 实现，见 §4.2）：`example.com`（含子域）、`*.example.com`（仅子域）、`=mail.example.com`（精确）。

### 1.6 信号伪装 `#pane-signals`

| # | 控件 id | 类型 | 说明 | 后台方法 |
|---|---|---|---|---|
| 42 | `locale-enabled` | checkbox 开关 | 伪装语言（同时改 `navigator.language`、`Intl` 默认区域、`Accept-Language`） | — |
| 43 | `locale-value` | text | 语言标签，留空按上方时区推断（实现上留空则不注入语言） | — |
| 44 | `worker-enabled` | checkbox 开关（默认勾选） | Worker 内同样伪装 | — |
| 45 | `webrtc-enabled` | checkbox 开关（默认关闭） | 限制 WebRTC 泄露真实地址 | — |
| 46 | `antifp-enabled` | checkbox 开关（默认勾选） | 反指纹加固（覆盖函数 `toString()` 返回 `[native code]`） | — |
| 47 | `signals-save` | 按钮 | 保存 | `setSignalSpoofConfig(payload)` + `setAcceptLanguage({enabled, locale})` |

语言标签在后台用 `/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/` 校验，非法直接 reject。保存提示为「已保存，刷新网页后生效」。`setAcceptLanguage` 在下发失败时被 `.catch()` 静默吞掉（[options.js](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/ui/options.js#L830-L833)）。

### 1.7 备份与迁移 `#pane-backup`

| # | 控件 id | 类型 | 说明 | 后台方法 |
|---|---|---|---|---|
| 48 | `backup` | textarea（10 行） | 配置 JSON 的展示与粘贴区 | — |
| 49 | `export-all` | 按钮 | 导出全部配置 | `getAll()` |
| 50 | `copy-all` | 按钮 | 复制（`navigator.clipboard` → `execCommand` 回退） | 无 |
| 51 | `import-all` | 按钮 | 导入：规则逐条 `addSiteProxyRule`，去重键 `site|cover|paths|profile`；随后 `setGeoSpoofConfig` + `setSignalSpoofConfig`（失败静默忽略） | 见左 |

导出结构（手写白名单，非 `getAll()` 原样）：`schemaVersion`、`siteProxyRules`、`siteProxyEnabled`、`siteProxySubresourceEnabled`、`geoSpoof`、`signalSpoof`、`profiles`（所有 `+` 前缀键）。导入时 `-` 前缀设置（如 `-refreshOnProfileChange`）**不**被恢复。

### 1.8 关于 `#pane-about`

**0 个交互控件**，4 个只读展示字段：

| 字段 id | 内容 | 来源 |
|---|---|---|
| `about-version` | 扩展版本 | `chrome.runtime.getManifest().version` |
| `about-schema` | 配置结构版本 | `getAll().schemaVersion` |
| `about-impl` | 代理实现特性列表 | `getState({proxyImplFeatures})` |
| `about-rules` | 站点规则条数 | 本地 state |

另有侧栏页脚 `version-line`（显示 `v<version>`）。

### 1.9 选项页非控件行为

- 外部变更同步：`chrome.storage.onChanged` 监听 `siteProxyRules` / `siteProxyEnabled` / `siteProxySubresourceEnabled` / `geoSpoof` / `signalSpoof` / 任意 `+` 前缀 profile 键（[options.js](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/ui/options.js#L956-L984)）。
- 并发保护：`state.busy`（规则表单）、`state.switchBusy`（自动切换表单）。
- 输入归一化：`normalizeSite`、`parsePaths`（去重、小写、补 `/`）、`parseBypass`、`normalizeHost`、`normalizePort`。

---

## 2. 弹窗（`ui/popup.html` + `ui/popup.js`）

固定宽度 368px（`min-width: 368px`，代码注释明确说明不可用 `max-width: 100vw` 以免塌陷）。结构：header（当前站点）→ main（可滚动）→ footer（打开选项页）。

| # | 控件 id | 类型 | 行为 | 后台方法 |
|---|---|---|---|---|
| 1 | `profile` | select | 为当前站点选择代理；默认优先取已有匹配规则的目标代理，否则 `direct`，否则首个 | `getSiteProxyProfiles()` |
| 2 | `cover-subdomain` | checkbox 开关 | 包含子域名，提示文案 `*.<当前 host>` | — |
| 3 | `paths` | text（placeholder `/news/*, /docs/*`） | 子路径，留空=全部路径 | — |
| 4 | `add` | 主按钮 | 添加站点代理，成功后清空 paths 并 toast | `addSiteProxyRule(rule)` |
| 5 | `rules` 每项「删除」 | 动态按钮 | confirm 后删除 | `removeSiteProxyRule(id)` |
| 6 | `open-options` | 页脚链接按钮 | 打开选项页 | `chrome.runtime.openOptionsPage()` |

只读展示：`site-host`（hostname）、`site-path`（pathname）、`count`（N 条）、`empty`（无规则提示）、`toast`（2.8s 自动隐藏）、每条规则的 chip「含子域名」/「子路径」与「代理：X · 路径/全部路径」。

**行为细节**：

- 活动标签读取 `chrome.tabs.query({active:true,currentWindow:true})`；失败或非 `http:`/`https:` 时显示 `#unsupported`「当前页面不支持站点代理，仅对 http / https 网站生效。」，且不把内部 hostname 当站点展示，`#workspace` 保持隐藏（[popup.js](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/ui/popup.js#L196-L233)）。
- 规则列表只显示与当前 host 匹配的规则（`ruleMatchesHost`：精确或 `coverSubdomain && x.<site>`），并把「本站点精确规则」排在前面。
- 弹窗**不支持**编辑规则、不支持查看/设置 `subresource`、不支持切换全局 profile。

---

## 3. `src/omega-target/src/options.coffee` 方法全表

共 **73** 个成员定义：**64 个公开**（63 个实例成员，含 `constructor`、`toString`；+ 1 个静态 `@transformValueForSync`）+ **9 个私有**（下划线前缀）。若不把 `constructor` 计为 API，则公开可调用方法为 **63 个**。

「UI 可达」= 被 `ui/options.js` 或 `ui/popup.js` 通过 `chrome.runtime.sendMessage` 直接调用。后台 `background.coffee` 的 `onMessage` 会把任意 `request.method` 分派到 `options[method]`（[background.coffee](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/src/omega-target-chromium-extension/src/coffee/background.coffee#L508-L554)），因此消息通道理论上可达全部公开方法，但「有无 UI 入口」是另一件事。

### 3.1 站点代理白名单（本站新增）

| 方法 | 作用 | UI 可达 |
|---|---|---|
| `getSiteProxyRules()` | 返回 `siteProxyRules` 浅拷贝，缺失返回 `[]` | ✅ options + popup |
| `getSiteProxyProfiles()` | 返回可选目标代理列表（内置优先，其次按名排序；FixedProfile 附 `proxy`/`bypass`） | ✅ options + popup |
| `getSiteProxyEnabled()` | 白名单总开关，`!= false` 即视为开 | ✅ options |
| `setSiteProxyEnabled(enabled)` | 写 `siteProxyEnabled`，持久化后回读 | ✅ options |
| `getSiteProxySubresourceEnabled()` | 子资源继承开关 | ✅ options |
| `setSiteProxySubresourceEnabled(enabled)` | 写 `siteProxySubresourceEnabled` | ✅ options |
| `addSiteProxyRule(rule)` | 归一化 + 生成 `spr_<ts36><rand>` id + 持久化；成功后 `_ensureSiteProxyApplied()` | ✅ options + popup |
| `updateSiteProxyRule(id, rule)` | 按 id 原位替换（保留 id 与顺序） | ✅ options |
| `removeSiteProxyRule(id)` | 按 id 删除，返回是否删到 | ✅ options + popup |
| `querySiteProxyRule(request)` | 顺序遍历规则，返回首个命中的 `profileName` | ❌（仅单测） |

### 3.2 GeoSpoof / 信号伪装（本站新增）

| 方法 | 作用 | UI 可达 |
|---|---|---|
| `getGeoSpoofConfig()` | 读并规范化：`enabled/lat/lng/accuracy/tzOffset/scopeMode/scopeList/siteLocations` | ✅ options |
| `setGeoSpoofConfig(cfg)` | 全字段校验（区间 + 枚举 + patterns 非空）后写入；缺字段沿用旧值 | ✅ options |
| `getSignalSpoofConfig()` | 读 `localeEnabled/locale/workerEnabled/webrtcEnabled/antiFingerprint` | ✅ options |
| `setSignalSpoofConfig(cfg)` | 语言标签格式校验后写入 | ✅ options |
| `getSpoofConfig()` | 一次性返回 `{geo, signals}`，供 content script 单次往返 | ❌（content script 走 `chrome.storage.local` 优先） |

### 3.3 常规设置（本站新增）

| 方法 | 作用 | UI 可达 |
|---|---|---|
| `getGeneralSettings()` | 读 `startupProfileName` / `refreshOnProfileChange` / `showResultProfileOnActionBadgeText` | ✅ options |
| `setGeneralSettings(cfg)` | 写上述 3 个 `-` 前缀键；`startupProfileName` 非空时校验 profile 存在 | ✅ options |

### 3.4 自动切换（本站新增）

| 方法 | 作用 | UI 可达 |
|---|---|---|
| `getSwitchProfiles()` | 列出所有 SwitchProfile 及其规则摘要（`index/conditionType/pattern/text/profileName`） | ✅ options |
| `addSwitchRule(profileName, conditionType, pattern, targetName)` | 10 类条件解析 + 追加规则 + 返回 `{index, text}` | ✅ options |
| `removeSwitchRule(profileName, index)` | 按索引删除 | ✅ options |
| `addCondition(condition, profileName)` | 向**当前** profile 加条件（同 tag 先删后加，受 `-addConditionsToBottom` 控制插入位置） | ❌（旧 web UI 桥接层有调用） |
| `setDefaultProfile(profileName, defaultProfileName)` | 改 `defaultProfileName` | ✅ options |

### 3.5 代理服务器管理（本站新增）

| 方法 | 作用 | UI 可达 |
|---|---|---|
| `addProfile(profile)` | 新增 profile，重名 reject | ✅ options（仅建 FixedProfile） |
| `updateProfileProxy(name, proxy, bypass)` | 只改 FixedProfile 端点：写 `fallbackProxy`，删除 `proxyForHttp/Https/Ftp`，可选替换 `bypassList`，校验 scheme/host/port | ✅ options |
| `deleteProfile(name)` | 删除非内置、非当前使用的 profile，连带移除引用它的站点规则，返回 `{removedRules}` | ✅ options |

### 3.6 上游 ZeroOmega 保留的公开方法

| 方法 | 作用 | UI 可达 |
|---|---|---|
| `constructor(storage, state, log, sync, proxyImpl)` | 注入存储/状态/日志/同步/代理实现 | — |
| `initWithOptions(options, startupCheck)` | 有 options 时先清空 storage 再写入并 init | ❌ |
| `loadOptions({retry})` | 从本地或远端同步加载，失败重试（最多 3 次），最终回退默认 options | ❌ |
| `init(startupCheck)` | 加载后按 `-startupProfileName` 或上次状态 `applyProfile`，触发 `onFirstRun` 与 `-downloadInterval` 更新 | ❌（后台启动时调用） |
| `toString()` | 返回 `"<Options>"` | — |
| `printProfile(profile)` | 基类返回 null；Chrome 子类覆写为人类可读描述 | ❌（后台 action title 用） |
| `upgrade(options, changes)` | schemaVersion 1→2→3 迁移（v3 补 `siteProxyRules: []`），非法版本 reject | ❌（加载链内部） |
| `parseOptions(options)` | 解析 JSON / base64 字符串 | ❌ 内部 |
| `reset(options)` | 重置为默认（或给定）options，禁用同步后重新 init | ❌ |
| `onFirstRun(reason)` | 首次运行钩子；Chrome 子类打开 options 页 | ❌ 内部 |
| `getDefaultOptions()` | 取 `./default_options` | ❌ |
| `getAll()` | 返回全部 options | ✅ options（关于页 + 导出） |
| `profile(name)` | 按名取 profile | ❌ |
| `patch(patch)` | 应用 jsondiffpatch 补丁并只写变化键 | ❌ |
| `reloadQuickSwitch()` | 按 `-enableQuickSwitch` / `-quickSwitchProfiles` 重设快速切换（<2 个则禁用） | ❌ |
| `setInspect(settings)` | 基类空实现；Chrome 子类启用/禁用元素级 inspect 菜单 | ❌ |
| `setMonitorWebRequests(enabled)` | 基类空实现；Chrome 子类挂 `WebRequestMonitor` 与错误计数 badge | ❌ |
| `watch(callback)` | 直接转发 `storage.watch` | ❌ |
| `pacForProfile(profile, compress)` | 生成指定 profile 的 PAC 文本（压缩可选） | ❌ |
| `applyProfile(name, options)` | 核心：设当前 profile、算引用集、写 state、调 `proxyImpl.applyProfile`、按需更新订阅 profile | ✅ options |
| `currentProfile()` | 返回当前 profile 对象 | ❌ |
| `isSystem()` | 是否 system 模式 | ❌ |
| `currentProfileChanged(reason)` | 钩子，基类空；Chrome 子类重绘图标/标题 | ❌ 内部 |
| `setQuickSwitch(quickSwitch, canEnable)` | 基类空；Chrome 子类切换 `action.setPopup` 与右键菜单勾选 | ❌ |
| `schedule(name, periodInMinutes, callback)` | 基类空；Chrome 子类映射到 `chrome.alarms` | ❌ |
| `isCurrentProfileStatic()` | 判断当前 profile 的匹配结果是否与 URL 无关 | ❌（后台图标逻辑） |
| `updateProfile(name, opt_bypass_cache)` | 拉取 RuleList/PacProfile 远端数据，SHA-256 去重后写回 | ❌ |
| `fetchUrl(url, headers, ...)` | 基类 reject「not implemented」；Chrome 子类实现 | ❌ |
| `replaceRef(fromName, toName)` | 替换所有 profile 引用（含 `-startupProfileName`、快速切换列表） | ❌（旧 web UI 桥接有） |
| `renameProfile(fromName, toName)` | 改名 + 迁移引用 + 删旧键 | ❌（旧 web UI 桥接有） |
| `getTempRules()` | 返回临时规则表 | ❌（旧 popup 桥接有） |
| `addTempRule(domain, profileName, toggle)` | 域名级临时规则（1 加 / -1 删 / 0 切换），Firefox 用，Chrome 子类额外持久化到 `chrome.storage.session` | ❌（旧 popup 桥接有） |
| `queryTempRule(domain)` | 查临时规则目标 profile | ❌ |
| `matchProfile(request)` | 沿 profile 引用链逐步匹配，返回 `{profile, results}` | ❌（后台 `actionForUrl` 用） |
| `setExternalProfile(profile, args)` | 处理外部（其他扩展/系统）改代理，支持 `-revertProxyChanges` 回退 | ❌ 内部 |
| `setOptionsSync(enabled, args)` | 开关 Gist/WebDAV 配置同步，处理 conflict 与内置同步 | ❌（后台内置同步用） |
| `resetOptionsSync(args)` | 清空同步存储，状态回 pristine | ❌ |
| `checkOptionsSyncChange()` | 同步开启时检查远端变更 | ❌ |
| `@transformValueForSync(value, key)` | 静态方法：剥离 `-customCss` 与远端 profile 的易变字段 | ❌（后台注入给 OptionsSync） |

### 3.7 私有辅助方法

| 方法 | 作用 |
|---|---|
| `_setOptions(changes, args)` | 差异写入 + profile 变更判定 + `SITE_PROXY_KEYS` 命中时重新下发 PAC + 持久化 + 触发同步推送 |
| `_watch()` | 监听存储变化，把 `-refreshOnProfileChange` / `-customCss` / `-showExternalProfile` / `-quickSwitchProfiles` / `-downloadInterval` / `-showInspectMenu` / `-monitorWebRequests` 下发到 state 与实现 |
| `_cleanUpQuickSwitchProfiles(list)` | 去重 + 剔除不存在/重复项，必要时回写 |
| `_profileNotFound(name)` | 记错误并返回 `VirtualProfile → direct` 兜底 |
| `_setAvailableProfiles()` | 计算 `availableProfiles` / `validResultProfiles` 写 state |
| `_replaceRefChanges(from, to, changes)` | `replaceRef` / `renameProfile` 的引用迁移实现 |
| `_ensureSiteProxyApplied()` | 当前是 `system` 且有有效规则时自动切 `direct`（**不**切到规则目标代理） |
| `_normalizeSiteProxyRule(rule)` | 校验并归一化站点规则（site 小写去点、paths 小写、`subresource` 默认 true） |
| `_generateSiteProxyRuleId()` | 生成 `spr_<base36 时间戳><8 位随机>` |

> 关键实现事实：`SITE_PROXY_KEYS = ['siteProxyRules','siteProxyEnabled','siteProxySubresourceEnabled']`，命中即 `applyProfile(currentProfileName, update:false)`，使规则改动无需手动切 profile 就能下发（[options.coffee](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/src/omega-target/src/options.coffee#L28-L30)、[options.coffee](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/src/omega-target/src/options.coffee#L476-L488)）。

### 3.8 UI → 后台方法调用矩阵（实测静态提取，共 26 个消息方法名）

`ui/options.js`（24 个 Options 方法 + 2 个非 Options）：`getSiteProxyRules`、`getSiteProxyProfiles`、`getSiteProxyEnabled`、`getSiteProxySubresourceEnabled`、`addSiteProxyRule`、`updateSiteProxyRule`、`removeSiteProxyRule`、`getSwitchProfiles`、`addSwitchRule`、`removeSwitchRule`、`setDefaultProfile`、`addProfile`、`updateProfileProxy`、`deleteProfile`、`applyProfile`、`setSiteProxyEnabled`、`setSiteProxySubresourceEnabled`、`getGeneralSettings`、`setGeneralSettings`、`getGeoSpoofConfig`、`setGeoSpoofConfig`、`getSignalSpoofConfig`、`setSignalSpoofConfig`、`getAll` + `getState`（→ `state.get`）+ `setAcceptLanguage`（→ background 内建函数）。

`ui/popup.js`（3 个）：`getSiteProxyRules`、`getSiteProxyProfiles`、`addSiteProxyRule`；`removeSiteProxyRule` 亦在删除路径调用（共 4 处调用点）。

---

## 4. 伪装注入面

两个文件：`ui/geospoof-content.js`（隔离世界 content script，`document_start`，`all_frames: false`）与 `ui/geospoof-page.js`（主世界，经 `web_accessible_resources` 动态插入）。

### 4.1 content script 职责

| 职责 | 实现 |
|---|---|
| 读配置 | 优先 `chrome.storage.local.get(['geoSpoof','signalSpoof'])`；不可用时回退 `runtime.sendMessage({method:'getSpoofConfig'})` |
| 作用范围判定 | `inScope(geo, host)`：`all` 恒真；`allowlist` 命中才注入；`denylist` 命中则跳过 → 整体 `return null`，连语言注入一起关闭 |
| 每站点位置选择 | `pickSiteLocation(geo, host)`，打分 `长度 + (= 前缀 +1000) - (*. 前缀 -1)`，更具体者胜 |
| host 模式匹配 | `=` 精确；`*.` 仅子域；纯域名 = 本站 + 子域；含其它 `*` 视为不匹配 |
| 配置传递 | 写 `<script id="zeroomega-geo-config" type="application/json">`，再插 `<script src=geospoof-page.js>` |
| 幂等 | `data-zeroomega-geo-injected` 属性 + `documentElement.hasAttribute` 双保险，同一文档只注入一次 |

语言回退：`primaryLanguage('zh-CN') → 'zh'`（仅定义，实际由 page.js 自行拆分）。

### 4.2 主世界注入 API 逐项清单（共 38 项）

前置：`geoOn = cfg.enabled === true`，`localeOn = cfg.localeEnabled === true`；两者皆假则脚本直接 `return`。

**A. Geolocation（仅 `geoOn`）— 3 项**

| # | API | 行为 |
|---|---|---|
| 1 | `navigator.geolocation.getCurrentPosition` | `setTimeout(...,0)` 回调 `{coords:{latitude,longitude,accuracy,altitude:null,altitudeAccuracy:null,heading:null,speed:null}, timestamp:Date.now()}` |
| 2 | `navigator.geolocation.watchPosition` | 每 1000ms 回调一次，返回自增 id |
| 3 | `navigator.geolocation.clearWatch` | 清除对应 `setInterval` |

**B. Permissions（仅 `geoOn`）— 1 项**

| # | API | 行为 |
|---|---|---|
| 4 | `navigator.permissions.query` | `{name:'geolocation'}` 返回 `Promise.resolve({name, state:'granted', onchange:null, addEventListener, removeEventListener, dispatchEvent})`；其他 descriptor 透传原生 |

**C. Date 读取（仅 `geoOn`）— 10 项**

统一模式：`new NativeDate(this.getTime() + off*3600000)` 后调对应 `getUTC*`；`NaN` 输入返回 `NaN`。

| # | API | 说明 |
|---|---|---|
| 5 | `Date.prototype.getTimezoneOffset` | 返回 `-off*60`（不依赖实例时间） |
| 6 | `getFullYear` | ← `getUTCFullYear` |
| 7 | `getMonth` | ← `getUTCMonth` |
| 8 | `getDate` | ← `getUTCDate` |
| 9 | `getDay` | ← `getUTCDay` |
| 10 | `getHours` | ← `getUTCHours` |
| 11 | `getMinutes` | ← `getUTCMinutes` |
| 12 | `getSeconds` | ← `getUTCSeconds` |
| 13 | `getMilliseconds` | ← `getUTCMilliseconds` |
| 14 | `getYear` | `getFullYear() - 1900` |

**D. Date 写入（仅 `geoOn`）— 7 项**

统一模式：`tmp = new NativeDate(t + shift)` → `setUTC*` → `this.setTime(tmp.getTime() - shift)`；`NaN` 时把实例设为 `NaN`。

| # | API |
|---|---|
| 15 | `Date.prototype.setFullYear` |
| 16 | `setMonth` |
| 17 | `setDate` |
| 18 | `setHours` |
| 19 | `setMinutes` |
| 20 | `setSeconds` |
| 21 | `setMilliseconds` |

**E. Date.parse（仅 `geoOn`）— 1 项（占位实现）**

| # | API | 状态 |
|---|---|---|
| 22 | `Date.parse` | ⚠ **函数体只把原生结果原样返回，未做任何时区纠偏**（[geospoof-page.js](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/ui/geospoof-page.js#L211-L218)）。因此无时区后缀字符串仍按真实时区解释，仅 `toString()` 层面被登记为「已覆盖」 |

**F. Intl（`geoOn` 或 `localeOn`）— 9 项**

`wrapIntlCtor(name, forceTimezone)` 用 `Proxy` 包装构造与调用：`localeOn && locale` 时把首参强制为 `locale`；`forceTimezone && geoOn` 时把 `opts.timeZone` 强制为 `tzName`；实例 `resolvedOptions` 再补 `timeZone` / `locale`。

| # | API | forceTimezone |
|---|---|---|
| 23 | `Intl.DateTimeFormat` | ✅ 是 |
| 24 | `Intl.NumberFormat` | 否 |
| 25 | `Intl.Collator` | 否 |
| 26 | `Intl.RelativeTimeFormat` | 否 |
| 27 | `Intl.ListFormat` | 否 |
| 28 | `Intl.PluralRules` | 否 |
| 29 | `Intl.DisplayNames` | 否 |
| 30 | `Intl.Segmenter` | 否 |
| 31 | `Intl.DateTimeFormat.prototype.resolvedOptions` | 仅 locale 时追加补丁（`__zeroPatched` 防重复） |

时区名映射：`off=0 → 'Etc/GMT'`；整数偏移 → `Etc/GMT∓N`（符号取反，UTC+9 → `Etc/GMT-9`）；**非整数偏移（如 5.5）→ 回落为 `'UTC'`，格式化值不偏移**。

**G. navigator 语言（仅 `localeOn && locale`）— 2 项**

| # | API | 行为 |
|---|---|---|
| 32 | `navigator.language` | getter 返回 `locale` |
| 33 | `navigator.languages` | 返回 `[locale, primary]`（primary 与 locale 相同时只 1 项） |

**H. Temporal（仅 `geoOn`，且浏览器需已存在）— 1 项（占位实现）**

| # | API | 状态 |
|---|---|---|
| 34 | `Temporal.Now.instant` | ⚠ 仅重新绑定为原生调用，`fixedNow` 计算后 `void` 丢弃（[geospoof-page.js](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/ui/geospoof-page.js#L320-L332)）。**不产生任何伪装效果** |

**I. Worker（`workerEnabled !== false` 且任一开关开启）— 2 项**

| # | API | 行为 |
|---|---|---|
| 35 | `Worker` | 同源 `http(s)` 脚本：同步 XHR 取源码 → `shim + 源码` 拼成 Blob → `new Native(blobUrl)`；`blob:`/`data:`/跨域失败时回退原生 |
| 36 | `SharedWorker` | 同上 |

Worker 内 shim 覆盖：`Date.prototype` 7 个 getter（`getFullYear`…`getMilliseconds`）+ `getTimezoneOffset` + `self.navigator.language`。**Worker 内不覆盖** `set*`、`Intl`、`Geolocation`。

**J. WebRTC（`webrtcEnabled === true`）— 1 项**

| # | API | 行为 |
|---|---|---|
| 37 | `RTCPeerConnection`（兼容 `webkitRTCPeerConnection`） | 复制 configuration 后强制 `iceTransportPolicy = 'relay'`，抑制 host 候选 |

**K. 反指纹（`antiFingerprint !== false`，默认开）— 1 项**

| # | API | 行为 |
|---|---|---|
| 38 | `Function.prototype.toString` | 被 `def()` 登记过的函数返回 `function <name>() { [native code] }`，其余走原生 |

### 4.3 生效逻辑汇总

| 开关 | 影响的 API 组 |
|---|---|
| `geoEnabled`（`cfg.enabled`） | A、B、C、D、E、F(时区部分)、H、J 无需、K 登记 |
| `localeEnabled` | F(locale 部分)、G、Worker 内语言 |
| `workerEnabled`（默认 true） | I |
| `webrtcEnabled`（默认 false） | J |
| `antiFingerprint`（默认 true） | K；关闭后 `toString` 不伪装，且 `def()` 不再登记 |
| `scopeMode` / `scopeList` | content script 层拦截，`allowlist`/`denylist` 不命中则完全不注入 |
| `siteLocations` | 覆盖主位置 lat/lng/accuracy/tzOffset（标签仅展示，不参与注入） |

`Accept-Language` **不由页面脚本改写**，而在后台用 `declarativeNetRequest` 动态规则实现（见 §5.3）。

---

## 5. Chrome 端实现边界

### 5.1 manifest（`src/omega-target-chromium-extension/overlay/manifest-chrome.json`）

| 项 | 值 |
|---|---|
| `manifest_version` | 3 |
| `name` / `version` | `Proxy SwitchyOmega 3 (ZeroOmega)` / `3.5.3` |
| `minimum_chrome_version` | `120` |
| `background` | `service_worker: x-background.js`，`type: module` |
| `action.default_popup` | `popup/index.html` |
| `options_page` / `options_ui.page` | `options.html`（`open_in_tab: true`） |
| `commands` | `_execute_action`：`Alt+Shift+O` |
| `permissions`（9 项） | `proxy`, `tabs`, `alarms`, `storage`, `unlimitedStorage`, `webRequest`, `contextMenus`, `webRequestAuthProvider`, `declarativeNetRequest` |
| `host_permissions` | `<all_urls>` |
| `content_scripts` | `geospoof-content.js`，`matches: <all_urls>`，`run_at: document_start`，`all_frames: false` |
| `web_accessible_resources` | `geospoof-page.js`，`matches: <all_urls>` |

无 `browser_specific_settings`；无 `webRequestBlocking`；无 `scripting`；无 `webNavigation`。

### 5.2 Service worker 结构（`overlay/x-background.js`）

`type: module` 的单文件垫片，按序 import：`localstorage-polyfill` → `indexedDB` → `lib/zero-dependencies/*`（`compare-versions`、`idb-keyval`、`moment`、`csso`）→ `log.js` → `js/log_error.js` → `js/omega_debug.js` → `js/omega_pac.min.js` → `js/omega_target.min.js` → `js/omega_target_chromium_extension.min.js` → `img/icons/draw_omega.js` → `js/background.js`，最后调 `globalThis.zeroBackground(zeroStorage)`。

- `detectPrivateMode`：Firefox 走 localStorage/indexedDB 探测，Chrome 恒 `false`。
- `POPUPHTMLURL`：默认 `./popup-iframe.html`，UA 含 `Android` 时改 `./popup/index.html`。
- 顶层 `chrome.runtime.onMessage` 监听器常驻（MV3 事件唤醒），**keepAlive 25s 定时器已被移除**（代码注释明确说明）。
- 未处理的 Promise rejection 被 Bluebird 钩子收集并打日志。

### 5.3 代理下发（PAC / `chrome.proxy.settings`）

实现链：`proxy/index.coffee` 按 `FirefoxProxyImpl → ListenerProxyImpl → ScriptProxyImpl → SettingsProxyImpl` 顺序取首个 `isSupported()`。Chrome 命中 **`SettingsProxyImpl`**（`features: ['fullUrlHttp','pacScript','watchProxyChange']`）。

`applyProfile` 分支（[proxy_impl_settings.coffee](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/src/omega-target-chromium-extension/src/module/proxy/proxy_impl_settings.coffee#L10-L57)）：

| 条件 | 下发 config |
|---|---|
| `SystemProfile` | `chrome.proxy.settings.clear({})`（控制权交还浏览器） |
| **存在有效站点规则**（`siteProxyEnabled != false` 且至少一条 `{site, profileName}` 完整） | 强制 `mode: 'pac_script'`，`pacScript.data = getProfilePacScript(...)`，`mandatory: true` |
| `DirectProfile`（无有效规则） | `mode: 'direct'` |
| `PacProfile` | `mode: 'pac_script'`，file URL 用 `pacScript.url`，否则用 `pacScript.data` |
| `FixedProfile`（无有效规则） | `mode: 'fixed_servers'`，`_fixedProfileConfig` 组装 `proxyForHttp/Https/Ftp` + `singleProxy`/`fallbackProxy` + `bypassList` |
| 其他（Virtual/Switch/RuleList 等） | `mode: 'pac_script'` + `getProfilePacScript` |

PAC 包装（`_wrapSiteProxyPac`，[proxy_impl.coffee](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/src/omega-target-chromium-extension/src/module/proxy/proxy_impl.coffee#L87-L168)）：

- 每条规则的目标 profile 单独生成 PAC，`FindProxyForURL` 重命名为 `__omegaSiteN`；基础 PAC 重命名为 `__omegaBase`。
- 注入 `__omegaPathOf`（取 `://` 后的 path，去 query/hash，小写）、`__omegaPathMatch`（`*` 通配，非递归双指针回溯）、`__omegaMatchRule`（host 精确或 `coverSubdomain` 后缀匹配 + 路径任一命中）。
- 最终 `FindProxyForURL`：先按 `__omegaSiteRules` 顺序匹配，命中即调对应 `__omegaSiteN(url, host)`，否则 `__omegaBase(url, host)`。
- 规则 JSON 做 `</` → `<\/` 转义。
- 缓存键 = 引用 profile 的 `name_revision`（远端 profile 用 `sha256`）+ `|` + `JSON.stringify(siteProxyRules)`，所以规则改动必然 miss 缓存。
- 前缀标记 `/*OmegaProfile*<name>*<revision>*/` 用于 `parseExternalProfile` 反解。

外部代理变更：`watchProxyChange` → `parseExternalProfile`（`system/direct/auto_detect/pac_script/fixed_servers` 五种模式反解）→ `setExternalProfile`，带 500ms 防抖以规避扩展卸载瞬间的误报。

### 5.4 declarativeNetRequest 用法

仅一处用途：**改写 `Accept-Language` 请求头**（[background.coffee](file:///D:/Users/Documents/Object/ZeroOmega-Chrome-Mobile/src/omega-target-chromium-extension/src/coffee/background.coffee#L458-L506)）。

- 固定动态规则 id `9001`；`setAcceptLanguage(cfg)`：先 `removeRuleIds:[9001]` 再按需 `addRules`。
- 值格式：有主语言时 `"ja-JP,ja;q=0.9"`，否则单值。
- 条件：`urlFilter: '*'`，`resourceTypes: ['main_frame','sub_frame','xmlhttprequest','script','stylesheet','image','font','media','other']`。
- 触发：`options.ready` 后立即下发一次 + `options.watch` 监听 `signalSpoof` 变化重新下发；另有 `onMessage` 分支 `setAcceptLanguage` 供选项页显式调用。
- **不涉及** 请求拦截/重定向/规则集（`staticRulesets` 未使用）。

### 5.5 其他 Chrome 侧行为

- `chrome.action.onClicked`：快速切换（`-enableQuickSwitch`）开启时循环切 profile 并按 `-refreshOnProfileChange` 刷新；否则 `chrome.tabs.create(popup/index.html)`。
- `chrome.contextMenus`：`enableQuickSwitch` 勾选项 + `inspectPage/inspectLink/inspectElement/inspectFrame`。
- `chrome.alarms`：`omega.updateProfile` 按 `-downloadInterval` 周期更新订阅。
- `chrome.storage.session`：持久化临时规则 `tempProfileState`。
- `WebRequestMonitor`：按标签统计错误数并写 badge，为 `network-inspect` / `tabRequestInfo` port 提供数据。
- `ExternalApi`：`chrome.runtime.onConnectExternal`，白名单扩展 id `padekgcemlokbadohgkifijomclgjgif`，支持 `disable` / `enable` / `getOptions`。
- `chrome.runtime.onInstalled`：`reason=update` 且当前版本 < 3.3.0 时清空 `storage.sync` / `storage.local` / `idbKeyval`。

---

## 6. 验证资产现状

### 6.1 单测（`npm test`）

命令：`mocha --require coffee-script/register --require test/_setup.cjs test/*.coffee test/*.cjs`。

**11 个文件被 glob 命中**（`test/_setup.cjs` 也被 `test/*.cjs` 匹配，本身无测试、仅为模块解析垫片），其中 **10 个为实际测试文件**，共 **120 个 `it`**：

| 文件 | `it` 数 | 覆盖内容 |
|---|---|---|
| `test/site_proxy.coffee` | 23 | 匹配引擎：host 精确/子域/多级子域、路径通配边界、域名边界（不误伤 `notexample.com`）、`resolve` 子资源继承（documentUrl/originUrl/NAV_TYPES/subresource=false）、`DecisionCache` 容量与 null 缓存 |
| `test/site_proxy_options.coffee` | 25 | `Options` 站点规则 CRUD、归一化、`querySiteProxyRule`、schemaVersion v1/v2→v3 迁移、`siteProxySubresourceEnabled`、`geoSpoof` 默认值与越界拒绝 |
| `test/ui_pages.coffee` | 15 | jsdom 驱动：popup 加删规则 / 非 http(s) 提示、options 导航与切 pane、规则增删改与搜索、全局开关、代理新建/编辑/删除、位置与信号保存 + 语言标签校验、备份导出导入、自动切换列表与增删 |
| `test/profile_manage.cjs` | 13 | `updateProfileProxy`（保留字段、清旧协议分支、校验）、`addSiteProxyRule` 自动切 `direct`（system / 已是具体代理 / 总开关关闭）、`deleteProfile` 连带删规则与四类拒绝 |
| `test/switch_profile.cjs` | 13 | `getSwitchProfiles`、`addSwitchRule`/`removeSwitchRule`、4 类复杂条件解析（IP/HostLevels/Weekday/Time）+ 非法格式拒绝、`get/setGeneralSettings` |
| `test/chrome_apply_profile.cjs` | 9 | `SettingsProxyImpl.applyProfile`：Direct/Fixed 遇有效规则改走 PAC、无规则走原生模式、总开关关闭、脏规则、SystemProfile 恒 clear；`_setOptions` 三键触发重新下发、无关键不触发 |
| `test/chrome_pac.coffee` | 7 | PAC 包装：命中返回规则 profile 结果、未命中回退默认、`coverSubdomain` 后缀不误伤、路径通配大小写、规则禁用不包装、query 不影响站点匹配、脏规则安全忽略 |
| `test/proxy_impl_listener.coffee` | 6 | Android 路径选 `ListenerProxyImpl`、白名单优先、总开关开关、默认链回退、规则热更新、profile 不存在回退 |
| `test/geospoof_scope.cjs` | 5 | `geoSpoof` scope 默认 all、allowlist 回读、siteLocations 回读、部分字段不丢、非法值拒绝 |
| `test/proxy_impl_firefox.coffee` | 4 | Firefox 白名单优先、规则热更新、默认链、profile 缺失回退 |

未覆盖（源码存在但无对应测试）：`geospoof-content.js` 的 `inScope`/`pickSiteLocation`/`hostMatches`、`geospoof-page.js` 全部注入逻辑、`declarativeNetRequest` 的 `setAcceptLanguage`、`updateSiteProxyRule` 的 UI 编辑路径（后台有测、UI 侧仅 jsdom 覆盖增删）、`getSpoofConfig`。

### 6.2 构建与校验

**`npm run build:chrome`（`build/build.js chrome`）**

1. 清空并重建 `dist-chrome/`。
2. `coffee.compile` 4 个文件：`background_preload` / `omega_debug` / `background` / `log_error`。
3. browserify + coffeeify 打 3 个 standalone bundle：`omega_pac.min.js`（`OmegaPac`）、`omega_target.min.js`（`OmegaTarget`）、`omega_target_chromium_extension.min.js`（`OmegaTargetChromium`）。
4. 复制 overlay 6 个文件（`x-background.js`、`localstorage-polyfill.js`、`indexedDB.js`、`log.js`、`popup-iframe.html`、`popup-iframe.js`）。
5. 按 target 选 manifest（chrome → `manifest-chrome.json`），并从 `permissions` 中剔除 `downloads`。
6. 复制 `vendor/zero-dependencies` 6 个库到 `lib/zero-dependencies/`，写 `script.js` 最小 `$script` 桩。
7. 复制图标到 `img/icons/`。
8. `buildLocales` 把 `src/omega-locales/*/LC_MESSAGES/omega-web.po` 转 `_locales/*/messages.json`。
9. 复制 6 个 UI 产物：`popup/index.html`、`popup/js/popup.js`、`options.html`、`options.js`、`geospoof-content.js`、`geospoof-page.js`。

**`npm run verify:chrome`（`build/validate.js chrome`）**

检查项（数量动态，取决于 locale 数与 manifest 中 `__MSG_` 键数）：

- manifest：`manifest_version===3`、`name` 非空、`version` 形如 `d.d.d`、`description` 为 string。
- 路径：`action.default_popup` 与 `options_ui.page` 解析成功；`background.service_worker` 存在且文件存在（Chrome）；`icons` 每个尺寸都可解析。
- 权限（Chrome）：必须含 `proxy`、`tabs`、`storage`、`webRequest`、`webRequestAuthProvider`、`declarativeNetRequest`；`host_permissions` 含 `<all_urls>`。
- Chrome 专属：无 `browser_specific_settings`；`background.type === 'module'`。
- 国际化：`default_locale` 的 `messages.json` 存在；manifest 中每个 `__MSG_x__` 键在默认 locale 有定义；每个 locale 目录都有非空 `messages.json` 且为合法 JSON。
- 页面：`popup/index.html` 引用 `js/popup.js`、`options.html` 引用 `options.js`；两者都**无内联事件 handler**、**无内联 script**；脚本文件存在。
- 契约：popup 脚本含 `getSiteProxyRules` / `getSiteProxyProfiles`；options 脚本含 `updateSiteProxyRule` / `addSiteProxyRule`；`js/omega_target.min.js` 含 5 个站点规则 API 名。
- 清理：`_locales/<default>/LC_MESSAGES` 未被拷入 dist。

失败时打印全部 problem 并以 1 退出；成功打印 `VALIDATE OK (chrome): N checks passed`。

**`npm run package:chrome`**：build → verify → `cd dist-chrome && zip -qr ../ZeroOmega-Chrome-Mobile.zip .`（仓库根已存在该 zip）。

### 6.3 E2E（`tools/e2e/`，9 个文件）

2 个共享辅助 + **7 个流程脚本**（任务书写作 6 个，实际为 7 个；`geospoof-sites.js` 与 `e2e:geosites` 脚本随 `a7898ec` 的 P1 一并加入）：

| 脚本 | `check` 数 | 覆盖内容 |
|---|---|---|
| `server.js` | — | 起本地站点，按请求记录 `{host, via, viaProxy}` 到 jsonl，用于判定直连/走代理 |
| `proxy.js` | — | 起本地 HTTP 代理，记录经过的 URL 到 jsonl |
| `run.js` | 16 | CDP 驱动真实 Chrome：`Extensions.loadUnpacked` 加载 → service worker 起 → 后台就绪 → 建 FixedProfile → 白名单站点可访问/经代理/代理侧有记录 → 非白名单可访问/直连/代理侧无记录 → `coverSubdomain` 命中多级子域 → 新增规则后 PAC 自动刷新（含 `__omegaSiteRules`）且立即生效 → 总开关关闭后白名单站点直连 |
| `setup-flow.js` | 13 | 全新安装走界面：有代理表单、列表含内置+示例、界面填写并保存代理、新代理进下拉与列表、初始 `system` 提示、界面切全局代理、界面加站点规则、截图、界面配置的代理真实生效、未命中回退全局代理、切 `direct` 后未命中直连且命中仍走代理 |
| `spoof-flow.js` | 15 | 注入效果：8 个导航项齐全、每项有对应 pane、无 v2rayNG 预设、`getTimezoneOffset === -540`、`Intl.timeZone === 'Etc/GMT-9'`、`Intl` **实际格式化**按 UTC+9、`navigator.language`/`languages`、`Intl.locale`、Geolocation 坐标、`permissions.query` 为 granted、`toString` 为 `[native code]`、`Accept-Language` 头改写、弹窗宽度不塌陷、无横向溢出、5 个 pane + 窄屏截图 |
| `fresh-install.js` | 5 | 回归：全新安装默认 `system` 且有提示 → 只做「建代理 + 加规则」两步界面操作 → 自动切 `direct`、system 警告清除 → 只加规则即真正走代理 → 未命中站点保持直连且代理侧无记录 |
| `geospoof-sites.js` | 8 | 每站点位置（site-a 用纽约坐标/时区，site-b 仍用主位置东京）、`denylist` 内不伪装/外仍伪装、`allowlist` 内伪装/外不伪装 |
| `popup-scroll.js` | 1（布尔断言） | 造 12 条规则后弹窗主体内部滚动、页脚始终可见、页面自身不可滚动；截顶部/底部图 |
| `shots.js` | 0（仅截图） | options 三种视口（380 手机 / 768 平板 / 1280 桌面）视口图与整页图；`chrome.action.openPopup()` 真实弹窗尺寸记录；368×600 设计尺寸弹窗渲染；产出 8+ 张 PNG |

E2E `check()` 断言合计 **58 项**。全部依赖本机 Chrome（`%LOCALAPPDATA%/Google/Chrome/Application/chrome.exe`，可用 `CHROME_PATH` 覆盖）、`--headless=new`、`--enable-unsafe-extension-debugging`，先 `npm run build:chrome` 产出 `dist-chrome/`。

---

## 7. 统计数字

| 指标 | 数值 | 口径 |
|---|---|---|
| **pane 数** | **8** | `general / servers / rules / switch / location / signals / backup / about` |
| **选项页控件数** | **51** | 46 个静态控件 + 5 个动态生成按钮（代理列表 2、规则表 2、自动切换表 1）；另 8 个导航项、4 个只读展示字段、1 个页脚版本行 |
| 其中各 pane | 6 / 9 / 9 / 7 / 10 / 6 / 4 / 0 | general / servers / rules / switch / location / signals / backup / about |
| **弹窗控件数** | **6** | 4 静态（`profile`、`cover-subdomain`、`paths`、`add`）+ 1 动态（每条规则删除）+ 1 页脚（`open-options`） |
| **options.coffee API 数** | **64 个公开** / 9 私有 / 73 成员定义 | 公开 = 63 个实例成员（含 `constructor`、`toString`）+ 1 静态 `transformValueForSync`；剔除 `constructor` 则为 63 |
| 其中 UI 可达 | **24 个 Options 方法** | `ui/options.js` 调 26 个消息方法（24 个 Options 方法 + `getState`、`setAcceptLanguage` 两个非 Options 方法）；`ui/popup.js` 调 4 个，全部与前者重叠 → 去重 24 个 Options 方法 |
| **注入 API 数** | **38 项**（36 有效 + 2 占位） | Geolocation 3、Permissions 1、Date 读 10、Date 写 7、`Date.parse` 1（占位）、Intl 9、navigator 2、`Temporal.Now.instant` 1（占位）、Worker 2、WebRTC 1、`Function.prototype.toString` 1 |
| **单测项数** | **120 个 `it`** | 10 个测试文件（+1 个 `_setup.cjs` 垫片被 glob 一并加载），`npm test` = `mocha test/*.coffee test/*.cjs` |
| **E2E 项数** | **58 个 `check`** | 7 个流程脚本（`run` 16、`setup-flow` 13、`spoof-flow` 15、`fresh-install` 5、`geospoof-sites` 8、`popup-scroll` 1、`shots` 0）+ 2 个共享辅助（`server.js`、`proxy.js`） |
| manifest 权限 | 9 permissions + 1 host_permissions | 见 §5.1 |
| 配置 schemaVersion | 3 | 迁移链 v1→v2→v3（v3 引入 `siteProxyRules`） |
| 界面语言 | 中文（硬编码） | `ui/*.html` 直接写中文文案，`_locales` 仅服务 manifest 的 `__MSG_` 键 |

### 关键「部分实现」事实（供 T4 直接引用）

1. `Date.parse` 与 `Temporal.Now.instant` 有覆盖登记但**无实际伪装效果**（§4.2 E、H）。
2. 非整数时区偏移（如 `+5.5`）时 `tzName` 回落 `'UTC'`，`Intl` 格式化值不偏移。
3. `siteLocations` 的 `label` 字段仅用于 UI 展示，不进入注入逻辑。
4. 自动切换规则在 UI 中**只能增/删，不能编辑**（后台无编辑方法）。
5. 站点规则的单条 `subresource` 标志后台可存但 UI 无入口。
6. 导入时 `-refreshOnProfileChange` 等 `-` 前缀设置不被恢复。
7. `ui/options.html` 的代理类型下拉只有 `http / socks5 / socks4`，后台 `updateProfileProxy` 却接受 `https`。
8. `declarativeNetRequest` 仅用于 `Accept-Language`，未用于任何请求拦截/重定向。
9. `content_scripts` 为 `all_frames: false`，iframe 内不注入。
10. Worker 注入用同步 XHR 拉取脚本源码，跨域 worker 脚本会回退为原生（不伪装）。
