# ZeroOmega × GeoSpoof 全功能清单与开发方案

基准：`96d1989`（2026-12-22）。本文件是「原版两个扩展所有功能」的对照表 + 合并版开发方案。
来源：ZeroOmega 源码（本仓库 `src/omega-pac`、`src/omega-target`、`src/omega-target-chromium-extension`）；
GeoSpoof 源码（`geospoof-main` 的 README、docs/USER_GUIDE.md、src/shared/types/settings.ts、docs/API.md）。

状态：✅ 已有（合并版可用）｜🟡 部分（有实现但不完整）｜⬜ 未做

---

## 1. 原版 ZeroOmega 功能清单

### 1.1 情景模式（Profile）类型

| 类型 | profileType | 作用 |
| --- | --- | --- |
| 系统代理 | SystemProfile | 交给系统/浏览器代理设置，扩展不接管 |
| 直接连接 | DirectProfile | 不走代理 |
| 固定服务器 | FixedProfile | 单个代理：scheme（http/https/socks4/socks5）、host、port、bypassList、proxyAuth |
| 自动切换模式 | SwitchProfile | rules[] 条件规则 + defaultProfileName |
| PAC 脚本 | PacProfile | pacUrl 或 pacScript 直接下发 |
| 规则列表 | RuleListProfile | 订阅远程规则列表（AutoProxy / Switchy / SwitchyOmega 三种格式），按 downloadInterval 定时更新 |
| 虚拟模式 | VirtualProfile | 引用另一个 profile，可带 includeOtherProfiles |

### 1.2 条件类型（SwitchProfile / 站点匹配共用）

| conditionType | 含义 | 字段 |
| --- | --- | --- |
| HostWildcardCondition | 域名通配符（可 `\|` 多个） | pattern |
| HostRegexCondition | 域名正则 | pattern |
| UrlWildcardCondition | URL 通配符 | pattern |
| UrlRegexCondition | URL 正则 | pattern |
| KeywordCondition | URL 关键字 | pattern |
| IpCondition | IP/CIDR | ip / prefixLength |
| HostLevelsCondition | 域名层数 | minLevel, maxLevel |
| WeekdayCondition | 星期 | days: [0-6] |
| TimeCondition | 时间段 | startHour, endHour |
| BypassCondition | 不走代理（bypass） | pattern |
| TrueCondition / FalseCondition | 恒真 / 恒假 | — |

### 1.3 选项 / 设置（default_options 的 16 个 `-` 项）

| 键 | 含义 |
| --- | --- |
| `-startupProfileName` | 启动时使用的 profile |
| `-quickSwitchProfiles` | 快捷切换的 profile 列表 |
| `-enableQuickSwitch` | 启用快捷切换（点击图标直接轮换） |
| `-refreshOnProfileChange` | 切换 profile 后刷新当前页 |
| `-revertProxyChanges` | 代理被别的东西改掉时自动改回 |
| `-confirmDeletion` | 删除前确认 |
| `-showInspectMenu` | 显示「检查」菜单 |
| `-addConditionsToBottom` | 新规则加到列表底部 |
| `-showResultProfileOnActionBadgeText` | 图标角标显示结果 profile 名 |
| `-showExternalProfile` | 显示外部配置 |
| `-downloadInterval` | 规则列表自动更新间隔（分钟，默认 1440） |

### 1.4 交互 / 入口

| 功能 | 说明 |
| --- | --- |
| 弹窗：当前网站在用哪个 profile、匹配到什么规则 | 显示 title/tooltip |
| 弹窗：切换 profile | 下拉选择 |
| 弹窗：为当前站点加条件 | 添加条件到当前 SwitchProfile |
| 弹窗：临时规则（addTempRule / tempProfile） | 当前标签页本次有效，不改配置 |
| 弹窗：快速切换 | quick switch profiles 轮换 |
| 右键菜单 | 启用快速切换、设置 profile、添加条件 |
| 图标角标 | 显示 profile 名 / 错误标记；每标签页图标颜色 |
| 选项页：新建/编辑/删除/复制 profile | 全类型 |
| 选项页：规则列表编辑 | 自动更新、立即更新 |
| 选项页：导入/导出选项（JSON） | 全部设置 |
| 选项页：同步 | chrome.storage.sync / Gist / WebDAV 三种后端 |
| 选项页：网络请求检查（Inspect） | 显示当前页请求命中的 profile |
| 代理认证 | proxyAuth（用户名/密码） |
| 外部控制 API | externalApi（外部程序切换 profile） |
| 国际化 | 27 个语言 |
| 提示主题 | 苹果风格（二创版） |

---

## 2. 原版 GeoSpoof 功能清单

### 2.1 位置与时区

| 功能 | 说明 |
| --- | --- |
| Geolocation 伪装 | getCurrentPosition / watchPosition / clearWatch、PositionError 等；可设 lat/lng/accuracy |
| 时区伪装 | 由位置推导 IANA timezone（identifier、offset、dstOffset），覆盖 Date 构造/getter/setter/formatter、getTimezoneOffset、Intl.DateTimeFormat、Temporal.Now |
| Timezone 边界数据 | 离线 browser-geo-tz 数据按经纬度求时区（含 DST） |
| 精度设置 accuracySetting | auto（按设备类别）/ fixed（米）/ range（min-max） |
| 位置随机化 locationPrecision | exact / approximate；距离档 100m–10km；换点节奏 never / session / hour / day |
| 城市搜索 | 输入城市名 → Nominatim 地理编码 + 反查显示名 |
| 坐标直接输入 | lat -90..90、lng -180..180 |
| 收藏地点 favorites | 最多 50 个，可自定 label |
| Per-site locations 每站点位置 | 最多 50 条、每条最多 10 个 pattern；更具体的优先；与主位置互相独立 |
| VPN 同步 | 检测公网 IP → 设为 VPN 出口地区；可自动 re-sync；endpoint cooldown |

### 2.2 信号伪装

| 功能 | 说明 |
| --- | --- |
| Reported Language（语言） | off / match location / custom BCP47；navigator.language(s)、所有 Intl 默认 locale、toLocale* / localeCompare / 大小写、Accept-Language 头 |
| WebRTC 保护 | 通过浏览器 privacy API 阻止 WebRTC 泄露真实 IP（iceTransportPolicy） |
| Worker 覆盖 | Worker / SharedWorker / navigator.serviceWorker.register，把时区语言注入 worker 作用域 |
| XSLT date-time | XSLTProcessor 的 EXSLT date:date-time() 覆盖 |
| Anti-fingerprinting | Function.prototype.toString 返回 [native code]，iframe 插入时补丁、错误上报清洗 |
| Engine-level spoofing（Chrome） | chrome.debugger → Emulation.setTimezoneOverride，覆盖 URL/module worker 的时区 |
| preserveGeolocationPrompt | 保留浏览器原生权限弹窗（默认关，静默 granted） |

### 2.3 站点作用范围

| 功能 | 说明 |
| --- | --- |
| scopeMode | all（默认）/ allowlist / denylist |
| 匹配语法 | 通配符、端口、路径、`=mail.example.com` 精确地址、`*.ru` 子域 |
| Site groups | 约 1500 个 v2fly geosite 组（Google、Netflix、OpenAI…）+ 每周更新 |
| List from link | 支持 plain / v2fly / Clash / mihomo 格式，周更 |
| 每站点位置 | 同上（per-site） |

### 2.4 界面 / 其它

| 功能 | 说明 |
| --- | --- |
| 弹窗三栏 | Main（位置+开关）/ Sites（本站点状态、Site rules、per-site locations）/ Settings（语言、主题…） |
| Badge 状态 | 绿色 ✓ 生效 / 橙色 ! 需刷新 / 灰 未启用 |
| 状态 Details | 看到正在伪装的值 |
| 测试链接 | Geolocation / Timezone / IP Leak 三个验证页 |
| 深色/浅色主题 | system/light/dark |
| 界面语言 | 13 种 |
| 调试日志 | debugLogging / verbosityLevel |
| Onboarding | 首次引导 |
| 其它开关 | onboardingCompleted、proFeaturesBlocked、autoSyncBlocked、debuggerModeEnabled |

---

## 3. 现状对照（96d1989）

### ZeroOmega 侧

| 功能 | 状态 | 备注 |
| --- | --- | --- |
| 站点代理白名单（覆盖子域名/子路径/子资源继承） | ✅ | 二创核心；2048 条 LRU 缓存 |
| FixedProfile 新建/编辑/删除 + bypass | ✅ | |
| 全局代理切换 + 站点规则开关 | ✅ | |
| SwitchProfile 规则编辑 | 🟡 | 只支持 6 种条件（Host/Url Wildcard/Regex、Keyword、Bypass）；缺 Ip/HostLevels/Weekday/Time |
| 其他 profile 类型（PacProfile、RuleListProfile、VirtualProfile） | ⬜ | 引擎有类型，UI 无入口 |
| 选项（startup、quick switch、refresh…） | ⬜ | 未暴露 |
| 临时规则（addTempRule） | ⬜ | 引擎方法在 |
| 网络请求检查（Inspect） | 🟡 | 引擎有 code，未接 UI |
| 代理认证 | ⬜ | |
| 同步（gist / WebDAV / storage.sync） | ⬜ | 源码在，未接 UI |
| 导入/导出（全量） | ✅ | 自建 JSON |
| 多语言 | 🟡 | 27 locales 文件在，UI 文案写死中文 |
| 右键菜单 / badge / 图标 | 🟡 | 引擎在；部分设置未暴露 |

### GeoSpoof 侧

| 功能 | 状态 | 备注 |
| --- | --- | --- |
| Geolocation + permissions.query | ✅ | |
| Date 全套 getter/setter | ✅ | |
| Intl 全部构造器 + resolvedOptions | ✅ | |
| navigator.language(s) | ✅ | 手填 locale |
| Worker / SharedWorker | ✅ | |
| WebRTC iceTransportPolicy | ✅ | |
| Anti-fingerprint toString | ✅ | |
| Accept-Language 头（DNR） | ✅ | |
| Temporal | 🟡 | 只占位 |
| per-site locations | ⬜ | |
| scopeMode（allowlist/denylist） | ⬜ | |
| 精确度 accuracy 设置 | 🟡 | 只有一个数值 |
| 位置随机化 | ⬜ | |
| 城市搜索 / 收藏 | ⬜ | |
| VPN 同步 | ⬜ | |
| Site groups / 列表 | ⬜ | |
| Engine-level debugger | ⬜ | |
| preserveGeolocationPrompt | ⬜ | |
| 主题 / UI 语言 / 引导 / 调试日志 | ⬜ | |

---

## 4. 开发方案

### 原则

1. **先补「可用」再补「全」**：任何新功能不能破坏 16/13/5/15 的现有 E2E。
2. 每项功能都落：数据模型 → Options API（带校验）→ UI（侧栏分组）→ 单测 → 真机 E2E 断言 → README。
3. 不引入新权限（`declarativeNetRequest` 已是唯一新增）。所有网络请求可选、失败降级。
4. 不动已实现功能的默认行为（opt-in 的新开关默认关）。

### 阶段 P1 — 本轮执行（条件补全 + GeoSpoof 站点级能力）

| # | 任务 | 验收 |
| --- | --- | --- |
| P1-1 | SwitchProfile 条件类型补全到 12 种：IpCondition、HostLevelsCondition、WeekdayCondition、TimeCondition 加进自动切换编辑器（各自字段正确） | 单测 + 面板可选 + 保存生效 |
| P1-2 | GeoSpoof **per-site locations**：`geoSpoof.siteLocations[] = {id, patterns[], lat, lng, accuracy, tzOffset, label}`；content script 按 hostname 匹配（更具体优先） | e2e：两站点各自得到各自坐标/时区 |
| P1-3 | GeoSpoof **scopeMode**：`geoSpoof.scope = {mode:'all'|'allowlist'|'denylist', list:[]}`；content script 先判 scope，不在范围直接不注入 | e2e：denylist 站点不伪装，allowlist 外不伪装 |
| P1-4 | 设置项：`-startupProfileName`、`-refreshOnProfileChange`、`-showResultProfileOnActionBadgeText` 在「常规」里暴露 | UI + 持久化单测 |
| P1-5 | 条件编辑器字段：Weekday（多选）、Time（start/end 小时）、Ip（CIDR 文本）、HostLevels（min/max） | UI 单测 |
| P1-6 | 文档：本文件 + README 对照更新 | — |

### 阶段 P2 — 下一轮（ZeroOmega profile 全家桶）

- PacProfile / RuleListProfile / VirtualProfile 的 UI 创建与编辑
- 规则列表下载（alarm + 缓存 + 自动更新，downloadInterval）
- 临时规则（当前标签页 addTempRule）与快速切换（quickSwitchProfiles）
- 网络请求检查（Inspect）页面
- 代理认证 proxyAuth
- 同步：storage.sync / Gist / WebDAV（选项页入口）

### 阶段 P3 — 再下一轮（GeoSpoof 完整）

- 城市搜索（Nominatim）+ favorites（50）
- VPN 同步 + 自动 re-sync
- accuracySetting（auto/fixed/range）+ 位置随机化 + 换点 cadence
- Site groups（v2fly geosite 1500 组）、list from link
- Engine-level debugger（chrome.debugger + Emulation.setTimezoneOverride）
- preserveGeolocationPrompt、主题、UI 语言、onboarding、调试日志

### 执行顺序

`P1-1 → P1-4 → P1-5 → P1-2 → P1-3 → P1-6 →（验证）→ commit`

---

## 5. 本轮执行结果（2026-12-22）

| # | 状态 | 落点 |
| --- | --- | --- |
| P1-1 条件类型补全 | ✅ | `Options#addSwitchRule` 新增 IpCondition / HostLevelsCondition / WeekdayCondition / TimeCondition；下拉新增 4 项；test/switch_profile.cjs |
| P1-4 常规其他设置 | ✅ | `Options#getGeneralSettings` / `setGeneralSettings`；常规 pane「其他设置」3 项（启动时代理 / 切换后刷新 / 角标代理名） |
| P1-5 条件编辑器字段 | ✅ | 四个新条件各按模式串解析并在下拉里标注格式 |
| P1-2 每站点位置 | ✅ | `geoSpoof.siteLocations[]`（patterns/lat/lng/accuracy/tzOffset/label）+ content script 匹配；e2e:geosites 4 项 |
| P1-3 作用范围 | ✅ | `geoSpoof.scopeMode` + `scopeList`（all/allowlist/denylist）；e2e:geosites 4 项 |
| P1-6 文档 | ✅ | 本文件 + README |

验证：npm test 120 passing；e2e:geosites 8/8；e2e 16/13/5/15 无回归。
