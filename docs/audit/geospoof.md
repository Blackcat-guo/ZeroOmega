# 原版 GeoSpoof 全功能审计（源码基线 `geospoof-main` v2.3.0）

> 审计对象：`C:\Users\84561\AppData\Local\Temp\geospoof-ref\geospoof-main`（下称「参考源码」，未复制进本仓库）。
> 版本：`package.json` → `"geospoof-extension"` `2.3.0`，Apache-2.0，MV3，三目标 `firefox | chromium | safari`（`src/build/manifest.ts:9`、`package.json:2-15`）。
> 本文件只做原版 GeoSpoof 的取证盘点，不改任何源码；「合并版」指本仓库 `HEAD a7898ec`（ZeroOmega 站点代理 + GeoSpoof 二创，Chrome/Firefox 扩展）。
> 所有 `src/...` 路径均相对参考源码根目录。消息键均指 `_locales/en/messages.json` 的顶层键。

## 0. 取证口径与基线事实

| 项 | 实测值 | 证据 |
| --- | --- | --- |
| 源码文件总数（`src/` 下 `.ts` + `.json`） | **130 个 / 39,450 行** | 逐目录统计，见 §11 |
| background 模块 | **29 个 `.ts` / 11,543 行** | `src/background/*.ts` |
| content 模块（含 injected） | **29 个 `.ts` / 10,038 行**：`content/*.ts` 2 个 + `content/injected/*.ts` 27 个 / 9,511 行 | `src/content/`、`src/content/injected/` |
| popup 模块 | **34 个 `.ts` / 9,890 行** + `assets/popup.html` 2,108 行 + `assets/popup.css` 3,350 行 | `src/popup/`、`assets/` |
| shared 模块 | **33 个 `.ts` + 1 个 `.json`（geo-tz-data.json）/ 7,317 行** | `src/shared/**` |
| build / types | `src/build/manifest.ts` 1 个 / 451 行；`src/types/*.d.ts` 3 个 | — |
| i18n | **314 个键 × 13 个语言 = 4,082 条**（每语言键数均为 314） | `_locales/{de,en,es,fr,id,ja,nl,pt_BR,ru,sv,vi,zh_CN,zh_TW}/messages.json` |
| Site groups 目录 | **1,555 个 v2fly list**（release `20261108011013`，2026-11-08T01:10:25Z，MIT） | `assets/site-groups/catalog.json`（1.93 MB） |
| 离线时区边界数据 | browser-geo-tz 数据版本 **8.1.6**，从 `cdn.geospoof.com/geo-tz/8.1.6/` 版本化前缀拉取 | `src/shared/geo-tz-data.json`、`src/background/timezone.ts:51-55` |
| 测试 | `tests/**/*.ts` **234 个 / 63,008 行**（unit、property、integration、e2e、safari） | `tests/` |
| 文档 | `docs/` 9 篇（API.md 194 KB、BACKGROUND.md、MAINTENANCE.md、REPO_SECURITY.md、SITE_FILTERS.md、SITE_GROUPS_DATA.md、TIMEZONE_GEO_DATA.md、USER_GUIDE.md、VPN_SYNC.md）+ README.md + PRIVACY_POLICY.md | `docs/` |

**与任务书估算的偏差（按实测更正，不静默改数）**：

| 维度 | 任务书估算 | 实测 | 说明 |
| --- | --- | --- | --- |
| background 模块 | 31 | **29** | `src/background/` 只有 29 个 `.ts`，含 `index.ts`；无子目录 |
| content+injected | 28 | **29** | `content/index.ts`、`content/activation-responder.ts` 2 个 + `injected/` 27 个 |
| popup 模块 | 40+ | **34 `.ts`**（另加 `assets/popup.html`、`assets/popup.css` 两个静态资源，共 36 个源文件） | UI 的 DOM 在 `assets/popup.html`，不在 `src/popup` |
| Settings 字段 | 「约 40 个」 | **29 个顶层字段**；展开嵌套子字段后 **58 个命名叶子字段** | 任务书点名要求逐项出现的 29 个顶层字段全部在 §1.1 |

**其它基线事实**：

- Manifest：`manifest_version: 3`，`permissions: ["storage","privacy","proxy","scripting","alarms","idle"]`，`host_permissions: ["<all_urls>"]`，`default_locale: "en"`，`incognito: "spanning"`，`action.default_popup = popup/popup.html`（`src/build/manifest.ts:97-145`）。
- content_scripts 两条：隔离世界 `content/content.js`（`document_start`、`all_frames`）与主世界 `content/injected.js`（`world: "MAIN"`、`document_start`、`all_frames`；Firefox/Safari 进 manifest，Chromium 同名；`manifest.ts:122-129,235-244,335-344,450-459`）。
- Firefox 追加 `webRequest`、`webRequestBlocking`、`webRequestFilterResponse`、`webRequestFilterResponse.serviceWorkerScript`，`optional_permissions: ["userScripts"]`，`browser_specific_settings.gecko.{id, strict_min_version: "140.0", update_url}` + `gecko_android.strict_min_version: "140.0"`（`manifest.ts:180-252`）。
- Chromium 追加 `debugger`、`declarativeNetRequestWithHostAccess`，`optional_permissions: ["webNavigation"]`，`options_ui: { page: "popup/popup.html", open_in_tab: true }`（专治 Android Chromium——Cromite/Kiwi——弹窗内输入框不弹虚拟键盘；`manifest.ts:348-460`）。
- Safari 构建剔除 `privacy`、`proxy`、`idle`，追加 `nativeMessaging`、`declarativeNetRequestWithHostAccess`，`background.scripts` + `persistent: false`，无 `browser_specific_settings`（`manifest.ts:254-346`）。
- 共享状态：`storage.local` 键 `"settings"` 持久化全部设置；另有 `siteGroupData` / `siteGroupCatalog` / `siteGroupFull` / `siteGroupStatus`、`ipGeoCache`、`debuggerBannerHelpDismissed`；`storage.session` 放 `ipGeo:{ip}`、`lastSyncedIp`、`reverseGeo:*`、`timezone*`、`cache:precisionCadence:{session,bucket}` 以及过滤器草稿（`docs/API.md:950-958,1048`；`src/background/vpn-sync.ts:47-57,1101`；`src/background/session-cache.ts:11`）。
- 消息协议：`src/shared/types/messages.ts:17-51` 声明 **34 个 MessageType**（`SET_LOCATION` … `UPDATE_SITE_GROUPS`），另有后台→页面的 `UPDATE_SETTINGS` 信封（带 `revision`，`messages.ts:238-242`）；`src/background/messages.ts` 的 `switch` 命中 32 个 `case`（`GET_SETTINGS` … `UPDATE_SITE_GROUPS`，`messages.ts:123-435`）。

---

## 1. 设置模型（`src/shared/types/settings.ts`，408 行）

### 1.1 `Settings` 顶层 29 字段逐项（默认值取 `DEFAULT_SETTINGS`，`settings.ts:371-408`）

| # | 字段 | 类型 | 默认 | 语义 / 约束 | 证据行 | 相关 UI 键（messages.json） |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `enabled` | boolean | `false` | 位置伪装总开关 | L200-201, L372 | `toggle_locationProtection`、`status_enabled` |
| 2 | `location` | `Location \| null` | `null` | 所选锚点坐标（不变；随机化只改派发值） | L202-203, L373 | `location_none`、`location_custom` |
| 3 | `timezone` | `Timezone \| null` | `null` | 由坐标解析的 IANA 时区 | L204-205, L374 | `details_identifierLabel`、`details_offsetLabel` |
| 4 | `locationName` | `LocationName \| null` | `null` | 反向地理编码缓存的地名 | L206-207, L375 | `location_none`、`details_locationLabel` |
| 5 | `webrtcProtection` | boolean | `false` | WebRTC IP 泄露保护 | L208-209, L376 | `toggle_webrtcProtection`、`details_section_webrtc` |
| 6 | `preserveGeolocationPrompt` | boolean | `false` | true=走浏览器原生定位权限弹窗，授权后才替换为伪坐标，`permissions.query` 报真实状态；false=静默自动 `granted` | L210-220, L377 | `toggle_preserveGeoPrompt`、`preserveGeoPrompt_tooltip` |
| 7 | `onboardingCompleted` | boolean | `false` | 是否完成首启引导 | L221-222, L378 | `onboarding_title`、`onboarding_button` |
| 8 | `version` | string | `"1.2"` | 设置 schema 版本；旧版启动时迁移并回写一次 | L223-224, L379；`background/settings.ts:365-376` | —（内部） |
| 9 | `lastUpdated` | number | `0` | 上次保存的 epoch ms；Safari 桥的“新于”比较基准 | L225-226, L380-386 | —（内部） |
| 10 | `revision` | number? | `0` | 每次保存 `max(Date.now(), prev+1)` 严格递增；上限 `Number.MAX_SAFE_INTEGER`；后台独占、永不桥接/不下发页面 | L227-234, L387-388；`shared/settings-revision.ts:9` | —（内部） |
| 11 | `vpnSyncEnabled` | boolean | `false` | VPN 同步为当前定位方式 | L235-236, L389 | `toggle_syncWithVpn`、`vpnSync_tooltip` |
| 12 | `debuggerModeEnabled` | boolean | `false` | Chromium 专属：`chrome.debugger` + `Emulation.setTimezoneOverride`（engine-level） | L237-282, L390 | `advanced_debuggerMode`、`debuggerMode_tooltip` |
| 13 | `autoSyncBlocked` | boolean | `false` | Safari-only 应用→扩展门：iOS 非 Pro/关自动同步时 true，阻止启动自动同步 | L283-290, L391 | —（应用侧） |
| 14 | `proFeaturesBlocked` | boolean | `false` | Safari-only 门：非 Pro 时强制 scope=all、关 per-site、强制 accuracy=auto、precision=exact、locale=off、preservePrompt=false | L291-300, L392 | `settings_proNote`、`siteLocation_proNote` |
| 15 | `debugLogging` | boolean | `false` | 调试日志开关 | L301-302, L393 | `advanced_debugLogging` |
| 16 | `verbosityLevel` | string | `"INFO"` | 阈值 `ERROR/WARN/INFO/DEBUG/TRACE` | L303-304, L394；`background/settings.ts:417-422`；`shared/utils/debug-logger.ts:25-36` | `advanced_verbosityLevel`、`advanced_verbosity_{error,warn,info,debug,trace}` |
| 17 | `theme` | `"system"\|"light"\|"dark"` | `"system"` | 弹窗主题 | L305-306, L395；`background/settings.ts:425-426` | `advanced_theme`、`advanced_theme_{system,light,dark}` |
| 18 | `uiLanguage` | string | `""` | 弹窗 UI 语言覆盖；空=跟随浏览器；否则 `_locales` 码（如 `ru`、`pt_BR`） | L307-315, L396；`shared/i18n/locales.ts:23-37` | `advanced_language`、`advanced_language_system` |
| 19 | `favorites` | `Favorite[]` | `[]` | 收藏地点，**上限 50** | L316-317, L397；`MAX_FAVORITES` L66 | `favorites_rename`、`favorites_delete`、`favorites_atCapacity` |
| 20 | `scopeMode` | `ScopeMode` | `"all"` | 站点作用范围三态 `all\|allowlist\|denylist` | L318-319, L398；`ScopeMode` L71 | `filters_modeAll`、`filters_modeAllowlist`、`filters_modeDenylist` |
| 21 | `allowlist` | string[] | `[]` | 规范化 Filter 条目（typed pattern / `=host` / `geosite:` / `list:`） | L320-326, L399 | `filters_allowlistName`、`filters_addToAllowlist` |
| 22 | `denylist` | string[] | `[]` | 同上 | L327-328, L400 | `filters_denylistName`、`filters_addToDenylist` |
| 23 | `accuracySetting` | `AccuracySetting` | `{mode:"auto"}` | `auto` / `fixed{meters}` / `range{min,max}` | L329-330, L401；L74-77, L90 | `advanced_accuracy`、`advanced_accuracy_realistic`、`advanced_accuracy_custom`、`advanced_accuracy_meters` |
| 24 | `accuracySeed` | number | `0` | 自动精度确定性派生种子（每安装持久） | L331-332, L402 | —（内部） |
| 25 | `locationPrecision` | `LocationPrecision` | `{mode:"exact"}` | `exact` / `approximate{radiusMeters}` | L333-339, L403；L106, L109 | `randomize_title`、`randomize_distance_exact` |
| 26 | `precisionSeed` | number | `0` | 近似点偏移的独立种子（与 accuracySeed 隔离；0=未播种） | L340-346, L404 | —（内部） |
| 27 | `precisionCadence` | `PrecisionCadence` | `"never"` | 换点节奏 `never\|session\|hour\|day` | L347-351, L405；L122 | `advanced_precisionCadence`、`advanced_precisionCadence_{never,session,hour,day}` |
| 28 | `localeSpoofing` | `LocaleSpoofing` | `{mode:"off"}` | `off` / `match` / `custom{locale}` | L352-359, L406；L158-162 | `advanced_locale`、`advanced_locale_{off,match,custom}`、`advanced_locale_customTag`、`advanced_locale_warning` |
| 29 | `siteLocations` | `SiteLocation[]` | `[]` | 每站点位置，**上限 50 条、每条 ≤10 个 host-only pattern** | L360-365, L407；L170-194 | `siteLocation_sectionTitle`、`siteLocation_add`、`siteLocation_errorCapacity`、`siteLocation_errorTooManySites` |

### 1.2 嵌套子模型（叶子字段展开）

| 模型 | 子字段 | 证据 |
| --- | --- | --- |
| `Location` | `latitude`（-90..90）、`longitude`（-180..180）、`accuracy`（米） | `settings.ts:4-11` |
| `Timezone` | `identifier`（IANA）、`offset`（分钟，如 PST = -480 按注释；`computeOffsets` 返回按 UTC 东正符号，实测以 `timezone.ts:100-113` 为准）、`dstOffset`（分钟）、`fallback?`（true=经度估算的 `Etc/GMT±N`，永不持久化） | `settings.ts:16-25`；`background/timezone.ts:100-113`；`docs/API.md:1120-1128` |
| `LocationName` | `city`、`country`、`displayName`（反向地理编码 ≤100 字符） | `settings.ts:30-37,42-55` |
| `Favorite` | `id`（`Date.now().toString()`）、`latitude`、`longitude`、`city`、`country`、`displayName`、`label`（非空时覆盖 city；`null` 回退 city） | `settings.ts:42-55` |
| `AccuracySetting` | `{mode:"auto"}` / `{mode:"fixed",meters}` / `{mode:"range",min,max}` | `settings.ts:74-77` |
| `LocationPrecision` | `{mode:"exact"}` / `{mode:"approximate",radiusMeters}` | `settings.ts:106` |
| `LocaleSpoofing` | `{mode:"off"}` / `{mode:"match"}` / `{mode:"custom",locale}` | `settings.ts:158-159` |
| `SiteLocation` | `id`、`kind:"location"`（保留判别符，未知 kind 丢弃）、`patterns[]`、`location`、`timezone`（保存时解析、绝不为 fallback）、`locationName \| null`、`label \| null`、`updatedAt`（保存时刻，平局决胜） | `settings.ts:170-188`；`docs/API.md:995-1010` |

### 1.3 常量 / 上限（`settings.ts`）

`MAX_FAVORITES = 50`（L66）、`DEFAULT_ACCURACY_M = 45`（L80，桌面 Wi-Fi 带中点）、`ACCURACY_GRID_DP = 1`（L88，约 11 km 网格）、`DEFAULT_ACCURACY_SETTING = {mode:"auto"}`（L90）、`DEFAULT_LOCATION_PRECISION = {mode:"exact"}`（L109）、`MIN_PRECISION_RADIUS_M = 50` / `MAX_PRECISION_RADIUS_M = 50000`（L134-135，防御性夹取；UI 档位最高 10 km）、`DEFAULT_LOCALE_SPOOFING = {mode:"off"}`（L162）、`MAX_SITE_LOCATIONS = 50`（L191）、`MAX_PATTERNS_PER_SITE_LOCATION = 10`（L194）。其它：精度值合法域 `[1, 10000]` 整数（`shared/accuracy/resolver.ts:32-33`；`popup/accuracy.ts:50-51`；`background/settings.ts:88-89`）。

### 1.4 校验 / 迁移 / 写入序列化

- `validateSettings(partial)` 对每个字段做修复式校验（`background/settings.ts:297`）；未知/坏值回退默认，`version` 统一盖章 `"1.2"`（L365-376）；`verbosityLevel`、`theme` 白名单（L417-426）；`scopeMode` 白名单（L50）；`accuracySetting` / `locationPrecision` 校验器（L110, L162）；`precisionSeed` 补种（L215）。
- `revision` 由 `nextSettingsRevision(previous)` 下发（L230）；`loadSettings` / `loadSettingsOrThrow` / `saveSettings` / `getSettings` / `updateSettings` / `updateSettingsWith` / `runSettingsWrite` 组成写入队列（L242-729）。失败保存会把 `revision` 还原（`docs/API.md:978`）。
- `handleSetLocation` 在保存时解析时区（无 fallback 时存 `null`）、保留 `precisionSeed` 语义、手动设点会关闭 VPN 同步并清 IP 地理缓存（非 `fromVpnSync` 路径）；`onlyWhileVpnSync` 让启动/自动同步写入期间若用户手改了位置则放弃写入（`docs/VPN_SYNC.md:162-168`）。
- 内存态日志：后台每次 spawn 顶层 `loadSettings()` 恢复 `debugLogging/verbosityLevel`（`background/index.ts:88-102`）。

---

## 2. 位置与时区覆盖（注入层）

### 2.1 Geolocation（`src/content/injected/geolocation.ts`，1,020 行）

| 能力 | 实现要点 | 证据 |
| --- | --- | --- |
| 补丁位点 | 装在 `Geolocation.prototype`（而非 `navigator.geolocation` 实例）上，保留 WebIDL 原生描述符 `writable/configurable/enumerable: true` | `docs/API.md:29-43` |
| `getCurrentPosition` | WebIDL `this`/参数校验；非法调用委托未绑定原生方法抛引擎自己的 `TypeError`（消息/堆栈原生，扩展帧已擦）；合法调用返回伪坐标，延迟 10–50 ms；遵守 `maximumAge` 时命中缓存亚毫秒返回 | `docs/API.md:37,45-51`；`geolocation.ts` 导出 `geoArgsValid`、`reproduceNativeGeoError`、`deliverToCallback` |
| `watchPosition` / `clearWatch` | 同样参数校验；首回调 10–50 ms，之后 1–2 s 重发模拟静止设备；`clearWatch` 校验 brand | `docs/API.md:38-39`；`buildGeolocationOverrides` |
| 对象保真 | 伪 `GeolocationPosition`/`Coordinates` 用 `Object.create` + WeakMap 槽，零自有属性（`Object.getOwnPropertyNames` 为 `[]`）；8 个坐标访问器 + `coords`/`timestamp` 访问器 | `docs/API.md:33,40-41,323-343`；`installCoordinateAccessors`、`installPositionAccessors` |
| `toJSON` 键序 | 按引擎原生序列化顺序：Blink `Coords`: `accuracy, latitude, longitude, altitude, altitudeAccuracy, heading, speed`、`Position`: `timestamp, coords`；Gecko/WebKit `Coords`: `latitude, longitude, altitude, accuracy, altitudeAccuracy, heading, speed`、`Position`: `coords, timestamp`。preserve-prompt 模式下运行时采样原生位置顺序优先 | `docs/API.md:53-70`；`effectiveCoordsOrder`、`effectivePositionOrder`、`sampleNativeToJsonOrder`、`buildCoordsJSON`、`installPositionToJSON`、`installCoordsToJSON` |
| 坐标精度填充 | `getPaddedCoords` 按 `padCoordinate` 给 ≥6 位小数（模拟 GPS 精度） | `docs/API.md:342`；`geolocation.ts` 导出 `decimalPlaces`、`padCoordinate` |
| `altitude/altitudeAccuracy/heading/speed` | 返回 `null`（见 `docs/API.md:1152-1160`） | `docs/API.md` |
| `preserveGeolocationPrompt` | true 时先调用原生 API 触发权限提示，仅授权后替换为伪坐标（拒绝真实错误透传）；`permissions.query` 也回真实状态 | `settings.ts:210-219`；`messages.ts:197-203`；`docs/API.md` |
| 错误保真 | 委托前把用户回调换成 no-op，保证原生调用绝不把真实位置交给页面；保留参数个数以匹配原生 `TypeError` 文案 | `docs/API.md:49-51` |

### 2.2 `permissions.query`（`src/content/injected/permissions.ts`，180 行）

- 仅在 `{name: "geolocation"}` 且伪装生效时，返回原型链挂接的 `PermissionStatus`，`state: "granted"`；其它 name 透传原生（`docs/API.md:71-78`；`buildPermissionsQueryOverride`、`createSpoofedPermissionStatus`、`installPermissionsOverride`）。
- `preserveGeolocationPrompt` 为 true 时回报真实权限态（非强制 granted）。

### 2.3 Date（构造 / 静态 / 全部 prototype getter+setter / 格式化）

文件：`date-constructor.ts` 291 行、`date-getters.ts` 296 行、`date-setters.ts` 494 行、`date-formatting.ts` 376 行；`timezone-overrides.ts` 312 行（含 `getTimezoneOffset`）。

| 类别 | 覆盖的 API | 行为 | 证据 |
| --- | --- | --- | --- |
| 构造 & 静态 | `Date`（全局替换）、`new Date()` 无参透传、`Date(string)` 歧义串按偏移差不调 epoch、显式时区透传、`Date(y,m,d,…)` 多参按偏移差调 epoch、`Date.parse` 同构造调整、`Date.now`/`Date.UTC` 行为透传但登记 `toString` 掩码、`Date.prototype.constructor` 重指替换构造 | `new.target` 保真：`Reflect.construct(Original, args, new.target)`，`class X extends Date {}` / `Reflect.construct(Date, args, F)` 保持子类原型 | `docs/API.md:80-92,163-165`；`installDateConstructorOn` |
| getter | `getTimezoneOffset`、`getHours`、`getMinutes`、`getSeconds`、`getMilliseconds`（行为透传但登记掩码）、`getDate`、`getDay`、`getMonth`、`getFullYear`（共 8 个 installOverride 调用） | 本地时间按伪时区计算：V8/JSC 用 `Intl shortOffset` 平移 epoch，SpiderMonkey 用 `formatToParts` | `docs/API.md:94-125`；`date-getters.ts`；`state.ts` `componentsViaShortOffset`（`docs/API.md:487`） |
| setter | `setHours`、`setMinutes`、`setSeconds`、`setDate`、`setMonth`、`setFullYear`（6 个）；省略参数保留当前伪时区分量；DST 校正；`setFullYear` 小年份 0–99 按字面值 | **不覆盖**：`setMilliseconds`、`setTime`、`setUTC*`（7 个）、`toISOString`、`toJSON`、`getUTC*`（8 个） | `docs/API.md:113-124`；`date-setters.ts` 导出 `composeUtcFromSpoofedLocal`、`toSetterNumber`、`passthrough` |
| 格式化 | `toString`、`toDateString`、`toTimeString`（伪时区时区名与偏移，整分钟向零截断）、`toLocaleString`、`toLocaleDateString`、`toLocaleTimeString`（向 options 注入 `timeZone`；locale 模式下同时注入默认 locale） | — | `docs/API.md:98-104`；`date-formatting.ts` |

### 2.4 Sub-minute 历史偏移（`src/shared/native-offset-precision.ts` 168 行 + `timezone-overrides.ts`）

- 1888 年前的 LMT 偏移带秒：1879 东京 `+9:18:59`、洛杉矶 `-7:52:58`。浏览器分歧：SpiderMonkey 精确 `-558.98333…`；V8 Chrome 156+ 精确、≤155 截断 `-558`；JavaScriptCore 截断（`docs/API.md:126-151`）。
- `state.ts` 在任何补丁安装前一次性行为探针 `nativeFractionalOffset`（`OFFSET_PROBE_EPOCH_MS = -5364619200000`，`FIRST_FRACTIONAL_CHROMIUM = 156`）；真实系统区无秒时按构建回退：Firefox 保留秒 / Safari 截断 / Chromium 看 UA 主版本 ≥156；worker 不自探——内容脚本路径把页面 realm 的判定字面量烤进 payload，Firefox `filterResponseData` 路径在后台探一次（`docs/API.md:139-151`；`native-offset-precision.ts:52-58`）。
- 实现：`getTimezoneOffset` 用 Intl 求偏移并按探针决定保留/丢弃秒；本地 getter 与 `toString` 族保留/打印秒为整分钟截断（`docs/API.md:98-101,137`）。

### 2.5 Intl（9 个构造器 + resolvedOptions + new.target）

| 项 | 内容 | 证据 |
| --- | --- | --- |
| `Intl.DateTimeFormat` | 构造器无显式 `timeZone` 时注入伪时区；`resolvedOptions()` 对非显式实例返回伪时区；`formatToParts`/`formatRange`/`formatRangeToParts` 继承构造器行为，不单独覆盖 | `docs/API.md:153-161`；`timezone-overrides.ts` 导出 `installGetTimezoneOffsetOverrideOn`、`installDateTimeFormatOverridesOn`、`installTimezoneOverrides`；`state.ts` `explicitTimezoneInstances` 防自干扰 |
| 其余 8 个构造器 | `NumberFormat`、`Collator`、`RelativeTimeFormat`、`ListFormat`、`PluralRules`、`DisplayNames`、`Segmenter`、`DurationFormat`（feature-detect，引擎缺则跳过）→ 合计 **9 个 Intl 构造器** | `locale-overrides.ts:282-291`；`INTL_CONSTRUCTORS` |
| `resolvedOptions` | 注入式实现：实例真用伪 tag 构造，原生 `resolvedOptions` 即报伪 tag；再补 `patchResolvedOptions` 使 `Collator`/`PluralRules` 等不再按服务截断成 `ja` 而报 `ja-JP` | `locale-overrides.ts:296-303,367-370` |
| `new.target` 保真 | `Reflect.construct(NativeCtor, [resolveEffectiveLocales(locales), options], newTarget)`；保留原生 `prototype`、statics、`supportedLocalesOf`、`prototype.constructor` 指向；用 `installConstructorOverride` + `mirrorConstructorShape`（2.1.0 回归 GitHub #67/#68：用 `installOverride` 会剥 `[[Construct]]` 使 `new Intl.PluralRules()` 抛错） | `locale-overrides.ts:310-370`；`docs/API.md:163-165,209-214` |

### 2.6 Temporal（`src/content/injected/temporal.ts` 147 行，feature-detected）

- 覆盖 `Temporal.Now.timeZoneId`（返回伪 identifier）、`plainDateTimeISO`、`plainDateISO`、`plainTimeISO`、`zonedDateTimeISO`（仅当未传显式时区参数时注入伪时区，否则透传）；`Temporal.ZonedDateTime.prototype.offsetNanoseconds` / `offset` 以 `installScrubbedAccessor` 包成透传（保留用于 `toString` 掩码和越界 `this` 帧擦除）。`installTemporalOverridesOn(temporalNs, opts)` 同时用于顶层与 iframe realm；顶层传 `seed: seedFromBootstrap` 关闭 document_start 竞争。`Temporal` 不存在则 no-op（`temporal.ts:24-165`；`docs/API.md:167-178`）。
- 合并版现状提醒（仅记录不判断）：`docs/FEATURE_MATRIX_AND_PLAN.md:168` 记合并版 Temporal 为「🟡 只占位」——原版此处为完整实现（见上）。

### 2.7 XSLT / EXSLT date-time（`src/content/injected/xslt-overrides.ts` 161 行）

- 包装 `XSLTProcessor.prototype.transformToFragment` / `transformToDocument`（及 `installXsltOverridesOn(ProcessorCtor)` 供 iframe realm 复用），遍历结果文本节点，把带偏移的 ISO datetime 且距当前时刻 `NOW_THRESHOLD_MS = 10_000` 内的值（即刚生成的 EXSLT `date:date-time()`）改写为伪时区渲染；`ISO_DATETIME` 正则只匹配带 `Z|[+-]HH:MM` 偏移的串，不碰内容里的合法历史日期。EXSLT 仅 Gecko 有效，Chromium/WebKit 无害透传；Firefox 151+ 的 `dom.xslt.enabled` 关闭时 no-op（`xslt-overrides.ts:1-35`；`docs/API.md:1217`）。

### 2.8 `document.lastModified`（`src/content/injected/document-overrides.ts` 324 行）

- 覆盖 `Document.prototype.lastModified` getter：把原生 `"MM/DD/YYYY HH:MM:SS"` 串按真实系统区反解 epoch，再用伪时区 `Intl.DateTimeFormat` 重排；一处补丁同时覆盖 `document.lastModified`、`new DOMParser().parseFromString(…).lastModified`、`Document.parseHTMLUnsafe("").lastModified`、`iframe.contentDocument.lastModified`。
- Chromium 专项：Chrome 以 OS 区格式化此串（即使引擎被 CDP 改了区），每个 realm 用空白文档 `lastModified` 反推 OS 偏移与引擎偏移比较，不同则按 OS 偏移解析（`emulatedOsOffset`、`osOffsetMinutesEast`、`parseLastModifiedWallClock`、`epochFromNative`、`lastModifiedEpoch`、`formatInSpoofedZone`、`installLastModifiedOverride`）；`engineTimezoneData` 下跟随页面伪区（`document-overrides.ts:1-36`；`docs/API.md:203-207`）。

### 2.9 iframe 补丁与 DOM 插入包装

| 模块 | 内容 | 证据 |
| --- | --- | --- |
| iframe（`iframe-patching.ts` 1,100 行） | 包装 `HTMLIFrameElement.prototype.contentWindow` / `contentDocument` 访问器，首次访问同源 iframe 时同步 `patchIframeWindow` 安装：①`Function.prototype.toString` 掩码 ②Geolocation 三方法 ③`permissions.query` ④`Intl.DateTimeFormat` + `resolvedOptions` ⑤`Date` 构造 + `Date.parse` ⑥`Temporal.Now.*` ⑦`Document.prototype.lastModified` ⑧嵌套级联（iframe realm 自己的 `contentWindow`/`contentDocument`、`Node.prototype.{appendChild,insertBefore,replaceChild}`、`Element.prototype.{append,prepend,replaceWith,insertAdjacentElement,insertAdjacentHTML}`、`innerHTML` setter + `MutationObserver`），任意深度递归。跨源 iframe 抛 `SecurityError` 静默跳过；全部用 tag/duck-typing 而非 `instanceof`；`adoptOverridesInto` 把补丁挂到 iframe 自己的 `Function.prototype`（修 F7）；iframe 的 `Worker` 也被包装（修 F8） | `docs/API.md:215-234,318-321`；`patchIframeWindow`、`installIframeOverrides`、`scanAndPatchIframes`、`installIframePatching`、`installFrameAccessors` |
| DOM 插入（`dom-insertion.ts` 173 行） | 9 个入口同步扫描插入子树并打 iframe 补丁：`Node.prototype.appendChild` / `insertBefore` / `replaceChild`；`Element.prototype.append` / `prepend` / `replaceWith` / `insertAdjacentElement` / `insertAdjacentHTML`；`Element.prototype.innerHTML` setter；`MutationObserver(document.documentElement)` 兜底 | `docs/API.md:235-249`；`installDomInsertionWrapping` |
| 跨源 frame 自检 | 注入脚本入口用 `window.top.location` 是否抛 `SecurityError` 判 `isCrossOriginFrame`；跨源 frame 跳过 iframe 补丁、DOM 包装、Worker 补丁（避免 Cloudflare Turnstile 等反篡改检测），Date/Intl/timezone 仍在所有 frame 运行 | `injected/index.ts:179-223`；`docs/SITE_FILTERS.md:178-179` |

### 2.10 启动时序与冷启动

- 注入模块初始化顺序（`injected/index.ts:90-258`）：settings-listener → function-masking → error-report-sanitizer → state → bootstrap seed → Date 构造 → Geolocation → Permissions → Locale → Timezone → Date 格式化 → Date getter → Date setter → Temporal →（非跨源）iframe → DOM 插入 → document.lastModified →（非跨源）Worker → WebRTC → XSLT → activation-responder（序号跳过 17）。
- Firefox「Instant timezone protection」：后台 `bootstrap-register.ts`（802 行）在用户授予可选 `userScripts` 后注册 `document_start` 主世界 userScript（`gs-tz-bootstrap`、`gs-tz-bootstrap-groups`、`gs-tz-bootstrap-site-*`），把保存的 settings 内联进脚本，页面首个 `<script>` 同步读 `Date`/`Intl` 即被伪；`bootstrap.ts` `seedFromBootstrap()` 消费全局。`BOOTSTRAP_INVALIDATION_TIMEOUT_MS = 1000`；原则「宁可无 bootstrap，不可错误 bootstrap」（`bootstrap-register.ts:1-64,98-114,574`；`popup/early-protection.ts`；`manifest.ts:189-201`）。
- 注入侧等待设置上限 `SETTINGS_WAIT_TIMEOUT = 3000`（`injected/state.ts:39`）；`settings-listener.ts` 首装；`settings.ts` 修订号防旧覆盖。

---

## 3. 站点作用范围（`docs/SITE_FILTERS.md` 244 行 + `src/shared/utils/scope.ts` 639 行 + `src/shared/utils/filter-entries.ts` 231 行）

### 3.1 `scopeMode` 三态

| 值 | 语义 | 证据 |
| --- | --- | --- |
| `all`（默认） | 全部站点伪装，忽略两个列表 | `settings.ts:71,318-319,398`；`docs/SITE_FILTERS.md:9-17` |
| `allowlist` | **仅**列表中命中的站点伪装 | 同上 |
| `denylist` | 除列表命中外的全部站点伪装 | 同上 |

判定函数：`computeEffectiveEnabled({masterEnabled, scopeMode, allowlist, denylist, topLevelUrl, isRestricted, proFeaturesBlocked?, siteGroups?})`（`shared/utils/scope.ts:568+`）——`matchesFilterList` = typed/exact 按完整 URL 的 `URLPattern` 匹配 ∪ group/link token 按 hostname 查表；Safari `proFeaturesBlocked` 强制回 `all`。UI：`popup/scope.ts`（771 行）、`filters_modeAll/Allowlist/Denylist`、`filters_descAll/Allow/Deny`、`filters_where`。

### 3.2 pattern 语法（`parsePattern` 在 `scope.ts:154-232`；语法表 `SITE_FILTERS.md:19-134`）

| 形式 | 匹配 | 证据 |
| --- | --- | --- |
| `example.com` | 域本身 + 全部子域（`www.`、`app.`、`a.b.`…） | `SITE_FILTERS.md:40-48` |
| `*.example.com` | **仅**子域，不含 apex | `SITE_FILTERS.md:50-56` |
| `*.ru` | 任意 `.ru` 后缀主机（通配 TLD） | `SITE_FILTERS.md:58-64` |
| `*` | 任意主机；可配合路径 `*/checkout/*` | `SITE_FILTERS.md:66-68` |
| `localhost` / `127.0.0.1` | localhost 任意端口 / IPv4 精确 | `SITE_FILTERS.md:70-77` |
| `:port` | 指定端口；省略=任意端口；`*` 端口折叠为无后缀 | `SITE_FILTERS.md:90-96`；`scope.ts:206-215` |
| `/path` | 仅路径，`*` 通配；`/app/*` 前缀，`/checkout` 精确；`/` 等价无路径 | `SITE_FILTERS.md:98-106`；`scope.ts:217-225` |
| scheme | 缺省同时匹配 http/https；`https://`、`http://` 固定；`*://` 任意 | `SITE_FILTERS.md:108-114`；`scope.ts:165-173` |
| IDN | Unicode NFC + 小写存储，用 `tr46`（`shared/utils/idn.ts:54` `hostToASCII`）转 punycode 比较；`xn--…` 原样接受 | `SITE_FILTERS.md:79-88`；`scope.ts:190-198` |
| `=mail.example.com` | **精确地址**：仅该主机，不含子域；`=host` 中 host 不可含 `*`；IP `=127.0.0.1` 规范化去掉 `=` | `SITE_FILTERS.md:125-133`；`filter-entries.ts:32` `EXACT_PREFIX = "="` |
| 不支持 | 正则、标签内通配（`ap*.`、`example.*`）、query/hash、IPv6 字面量；非法输入内联拒绝 | `SITE_FILTERS.md:116-123` |
| 规范化细节 | `MAX_INPUT_LENGTH = 2048`、`MAX_HOSTNAME_LENGTH = 253`、`MAX_LABEL_LENGTH = 63`、端口数字 1–5 位 ≤65535；丢弃 `?`/`#` 之后；`https://`/`http://`/`*://` 小写；`www.` 不剥；路径保留大小写 | `scope.ts:8-12,54,63,66,175-231` |
| 编译 | `patternToInit` 显式四组件 `{protocol, hostname, port, pathname}` → `compilePattern`（原生 `URLPattern` 或 `urlpattern-polyfill`）带 `compiledPatternCache`；`matchesPatternList`、`matchesDomainList` | `scope.ts:241-254,261-457,466` |

### 3.3 Site groups（v2fly geosite）

- 目录 **1,555 个 list**（`assets/site-groups/catalog.json`，format 1，source `https://github.com/v2fly/domain-list-community`，license MIT，release `20261108011013`）。语法 `geosite:<name>[@<attr>]…`（小写 `[a-z0-9!-]`，name ≤64，attrs ≤32，去重排序，多标签 AND；`shared/site-groups/tokens.ts:14,62-65`；`docs/API.md:943`）。`geosite:google@cn` 只取带 `cn` 标签者；空留标签拒绝（`EMPTY_GROUP`）。
- 数据构建：`scripts/site-groups/build-catalog.ts` 把上游 `regexp:`/`keyword:` 规则丢弃并记 `skipped`（`shared/site-groups/catalog.ts:1-40`）；`full:` 存为 `=host`（仅该主机），`domain:` 为域+子域。
- 每周更新：`SITE_GROUPS_REFRESH_PERIOD_MINUTES = 10_080`（7 天），闹钟 `site-groups-refresh`；指针 `https://cdn.geospoof.com/site-groups/v1/latest.json`，有新版本时下整份目录；`FETCH_TIMEOUT_MS = 30_000`、`MAX_CATALOG_BYTES = 8 MB`、`MAX_LINK_BYTES = 10 MB`、`MAX_SITE_GROUP_CHARS = 5_000_000`（`background/site-groups.ts:87-115`）。`Update now` → `UPDATE_SITE_GROUPS`。状态行 `siteGroups_status{From,UpToDate,Updating,Failed}`、`siteGroups_updateNow`、`siteGroups_attribution`。
- 失败降级：新目录移除或清空某组时保留最后可用副本（`missingUpstream`）；数据缺失显示 `siteGroups_unavailable` 且匹配 0 站点；存储超限 `STORAGE_FULL`；`siteGroupData/Catalog/Full/Status` 四键（`docs/API.md:950-963`）。
- 热门置顶 `FEATURED_SITE_GROUPS` 22 项（google、youtube、netflix、openai、anthropic、category-ai-!cn、github、microsoft、apple、amazon、primevideo、disney、hbo、bbc、spotify、tiktok、x、meta、twitch、telegram、cn、geolocation-!cn；`shared/site-groups/featured.ts:28-51`），对应 `siteGroups_popular`、`siteGroups_allGroups`、`siteGroups_browseAll`、`siteGroups_name{Ai,China,OutsideChina}`、`siteGroups_count/countOne`、`siteGroups_noMatch`、`siteGroups_listboxLabel`。
- macOS/iOS Pro 提示 `siteLocation_proNote`；站点组在 Safari/App 里是 Pro（`docs/SITE_FILTERS.md:224-228`）。

### 3.4 List from link（`src/shared/site-groups/list-formats.ts` 152 行）

- 词法 `list:https://…`（`tokens.ts:16`）或 `https://…` 指向 `.txt/.list/.conf/.yaml/.yml`；仅 https、无凭据、≤2048 字符、重定向后仍 https；`MAX_LIST_ENTRIES = 250_000`、`MAX_LINK_BYTES = 10 MB`。
- 支持格式（`docs/SITE_FILTERS.md:151-175`）：plain `example.com`、v2fly `domain:` / `full:`、Clash `DOMAIN-SUFFIX,` / `DOMAIN,`、mihomo `+.`、YAML `payload:` 列表；文件含 `+.` 时按 mihomo 语义（裸行=仅该主机）；`regexp:`/`keyword:`/`DOMAIN-KEYWORD,`/`DOMAIN-REGEX,`/其它规则/IP-CIDR/通配/非法 host 跳过并计数（`siteGroups_skipped`、`siteGroups_addedLink`、`siteGroups_addedLinkSkipped`、`siteGroups_errorLink{Empty,Invalid,Failed,TooLarge}`、`siteGroups_errorStorageFull`）。添加时与每周各下载一次；刷新失败保留旧副本（`siteGroups_statusFailed`）。列表格式矩阵见 `docs/SITE_FILTERS.md:155-166`。
- 隐私：列表只在本机后台求值，页面只收到“是否在本范围”；列表下载直连链接主机不带 cookie；site-group 更新请求同一文件不点名具体组（`docs/SITE_FILTERS.md:213-222`；`messages.ts` 注释 `UpdateSettingsPayload` 无 list 键，列表永不进页面，`shared/types/messages.ts:159-235`）。

### 3.5 每站点位置的优先级规则（`shared/utils/site-locations.ts` 807 行）

- 解析顺序（`resolveSiteSettings`，`docs/API.md:1016-1032`）：①总开关关 → 不生效；②受限/无 host URL → 不生效；③Filters（`computeEffectiveEnabled`）决定是否开启，范围外则站点位置不生效；④最具体匹配的 site location 决定 location/timezone/locationName；无匹配用主设置（按引用）；⑤逐页变换（近似精度、cadence、Reported Language）作用于结果。
- 优先级（CSS 式特异性，6 级）：①**typed 条目胜过 group/link**（`youtube.com` 赢 `geosite:google`）；②typed 之间比 `[labels, hostKind, scheme, port]`：host 标签多者胜 → `hostKind` 2（精确 `=`）> 1（`*.`）> 0（裸域/IPv4）→ 显式 `http/https` > 无 scheme > `*` → 显式端口 → 排序结果 `=www.example.com > www.example.com > *.example.com > https://example.com > example.com > *://example.com > *.com`；③group/list 之间**条目数少者胜**（`geosite:youtube` ≈180 > `geosite:google` ≈960 > `geosite:geolocation-!cn` ≈25,000）。平局：`updatedAt` 大者，再 `id` 字典序小者；与列表顺序无关（`docs/SITE_FILTERS.md:201-211`；`docs/API.md:1024-1030`；`compareSpecificity`、`compareSiteLocationScore`、`matchSiteLocation`）。
- 覆盖范围：只替换 `location/timezone/locationName`，其余全局；语言在 `match` 模式下随站点位置时区；accuracy 保存时解析；`computeEffectiveSiteLocations` Pro 门在 Safari 置空（`docs/API.md:1032-1034`）。
- pattern 语法：同一 Filters 语法但**无路径、无裸 `*`**（`parseSiteLocationPattern`）；每条 ≤10 个、全库 ≤50 条、跨条唯一（`siteLocationPatternKey` 以 A-label 为键，`münchen.de` 与 `xn--mnchen-3ya.de` 视同）；可含 `=`、组、链接 token（`siteLocationEntryKey`）；`validateSiteLocations` 修复式加载（`site-locations.ts:57-148,787`）。
- 决策来源：按**标签页顶层（地址栏）URL** 判定，tab 内所有 frame（含跨源 iframe）继承；SPA 用 `tabs.onUpdated` 的 `changeInfo.url` 重算并推新决策；Firefox 特例 SharedWorker 无 tab/无可归属帧时按发起文档判（`docs/SITE_FILTERS.md:176-182`；`background/index.ts:708-720`）。`sender-page-url.ts`（86 行）处理 Chrome prerender：顶层文档用自身 `sender.url`，子帧用 `tab.url`。
- 草稿：`popup/drafts.ts`（305 行）把未完成的 Filters 编辑存 `storage.session` 单键 `FILTERS_DRAFT_STORAGE_KEY`（v1：key/screen/list/listField/editor{origin,entryId,entries,pending,chosen,search}），关弹窗可恢复，回根/关闭编辑器即删，永不进 `Settings` 或桥（`docs/API.md:1046-1069`）。
- 受限页面：`background/restricted-url.ts`（57 行）前缀 `about:`、`moz-extension:`、`chrome:`、`chrome-extension:`、`edge:`、`resource:`、`view-source:`、`data:`、`blob:`、`file:` 与域 `addons.mozilla.org`、`accounts.firefox.com`、`testpilot.firefox.com`、`chrome.google.com`、`chromewebstore.google.com`、`support.mozilla.org`；`notice_restrictedPage`。

---

## 4. VPN 同步（`src/background/vpn-sync.ts` 1,111 行；`docs/VPN_SYNC.md` 179 行）

| 子项 | 事实 | 证据 |
| --- | --- | --- |
| 公网 IP 检测 | 顺序 failover 四端点：① `https://checkip.amazonaws.com/`（纯文本）② `https://www.cloudflare.com/cdn-cgi/trace`（`ip=` 行）③ `https://whatismyip.akamai.com/` ④ `https://api.ipify.org/`；`REQUEST_TIMEOUT = 10_000`、`cache:"no-store"`、`credentials:"omit"`；403/429 进 IP-echo 冷却并换下一个；全失败抛 `IP_DETECTION_FAILED`（带各 provider 原因） | `docs/VPN_SYNC.md:24-41`；`vpn-sync.ts:36-43,307,323,351` |
| IP 地理定位 | `Promise.any` 并行竞速：`geojs`（主）`https://get.geojs.io/v1/ip/geo/{ip}.json`、`freeipapi` `https://free.freeipapi.com/api/json/{ip}`、`reallyfreegeoip` `https://reallyfreegeoip.org/json/{ip}`、`ipinfo` `https://ipinfo.io/{ip}/json`（`loc:"lat,lng"`）；`GEO_TIMEOUT = 5000` 每服务、`GEO_MAX_RETRIES = 2` 指数退避、自定义 UA 强制新连接；校验返回 IP 并夹取经纬度；403/429/blocked 进 geo 冷却；若有真实 HTTP 响应但 IP 被拒 → `IP_BLOCKED`，全超时 → `GEOLOCATION_FAILED` | `docs/VPN_SYNC.md:43-61`；`vpn-sync.ts:36-43,871` |
| 结果缓存 | 三层：`storage.session` `ipGeo:{ip}`（会话内）；`storage.local` `ipGeoCache`（**30 天 TTL** `IP_GEO_CACHE_TTL`，命中回填 session）；`lastSyncedIp`（session，当前已应用伪位置背后的出口 IP；停用同步时清除）。`forceRefresh:true`（手动 Re-sync）绕过 session/persistent 缓存与 in-flight 去重 | `docs/VPN_SYNC.md:63-71`；`vpn-sync.ts:47-57,81-116,1099-1102` |
| 并发 | 单 in-flight promise 去重；新的强制同步先 `AbortController.abort()` 卡住的旧 geo fetch 释放浏览器 fetch 队列 | `docs/VPN_SYNC.md:73-75` |
| 按端点限流 | `endpoint-cooldown.ts`（80 行）每池一个内存 `EndpointCooldown`；`ENDPOINT_COOLDOWN_MS = 60_000`；`looksRateLimited()` 匹配独立 429/403；只停该端点，兄弟继续；全员停则返回全列表（降级存活）；手动 `SYNC_VPN` 先 `clearEndpointCooldowns()` | `docs/VPN_SYNC.md:77-83`；`endpoint-cooldown.ts:28`；`vpn-sync.ts:307,871,1022` |
| 重同步闸门 | `resync-core.ts`（261 行）唯一入口 `triggerResyncCheck(reason)`，**无 interval timer**；① debounce `RESYNC_DEBOUNCE_MS = 1500` ② 非 `vpnSyncEnabled` 退出 ③ 熔断 `RATE_LIMIT_BACKOFF_MS = 60_000` ④ 稳态下限 `MIN_CHECK_INTERVAL_MS = 10_000` ⑤ `detectPublicIp()` 一次，429/403 触发熔断 ⑥ IP 相同则止 ⑦ **换点稳定守卫** `SWITCH_SETTLE_MS = 2500`：IP 变了要等待再测一次、两次一致才应用（防 VPN 切换瞬间真 ISP IP 漏出）⑧ `syncVpnLocation(true)` + `handleSetLocation({fromVpnSync:true, onlyWhileVpnSync:true, timezoneHint, locationName})` ⑨ `IP_BLOCKED`/限流触发熔断。手动与启动同步绕过闸门 | `docs/VPN_SYNC.md:85-101`；`resync-core.ts:50-85`；`vpn-sync.ts` |
| 触发①proxy 变化 | `proxy-watcher.ts`（122 行）监听 `proxy.settings.onChange`（仅观察，永不 `proxy.settings.set`，不干扰 VPN 扩展）；浏览器代理型 VPN（Proton VPN、Chromium 上 NordVPN 等）切节点会自动 resync；不覆盖 Firefox `proxy.onRequest` 型与 OS/桌面 VPN | `docs/VPN_SYNC.md:107-113`；`proxy-watcher.ts:45-113` |
| 触发②活动 | `activity-watcher.ts`（93 行）：`tabs.onUpdated`（status `"loading"`）+ `idle.onStateChanged → active`；与 proxy watcher 共用同一闸门，Chromium+proxy VPN 下先由 proxy 触发，活动触发命中 IP-diff 空跑 | `docs/VPN_SYNC.md:114-121`；`activity-watcher.ts:14-68` |
| 触发③生命周期 | 两个 watcher 在 `background/index.ts` **顶层同步安装**（`installResyncWatchers()`，L372-384），不在 `initialize()` 内，以存活于 MV3 service worker/事件页反复休眠重启；两者 install 幂等、触发时自检 `vpnSyncEnabled`。启动自动同步在 `initialize()`（`onStartup`/`onInstalled`）内做，Safari 受 `autoSyncBlocked` 门控；`onMessage` 的 `SYNC_VPN`/`DISABLE_VPN_SYNC`（`messages.ts:280-336`） | `background/index.ts:315-332,343-384`；`docs/VPN_SYNC.md:123-125`；`messages.ts:280,323` |
| 引擎支持 | Chromium：proxy watcher 活跃 + 两种活动触发；Firefox 桌面：活跃 + 两种；Firefox Android：proxy 无 → no-op，`tabs`/`idle` 活跃；Safari：无 proxy API → no-op，`idle` 被剔除 → 仅 `tabs` 活跃。无有效触发器时退化为仅启动自动同步。`proxy`、`idle` 权限在 Safari 构建被过滤 | `docs/VPN_SYNC.md:127-140`；`manifest.ts:259-261` |
| 时区提示解析 | `getTimezoneForCoordinates(lat,lng,ianaHint?)`：①离线 `browser-geo-tz` 多边形边界（`timezones.geojson` 全陆地；版本化 `cdn.geospoof.com/geo-tz/8.1.6/`，206 range）②`ianaHint`（竞速胜出 geo 服务返回的 IANA 字段；先格式校验 `isValidIANATimezone` 再 `try Intl`）③经度粗估 `Etc/GMT±N`（**永不缓存、永不持久化**，`handleSetLocation` 存 `null`） | `docs/VPN_SYNC.md:142-152`；`background/timezone.ts:16-55,100-120`；`shared/utils/type-guards.ts` |
| 三条同步路径 | 启动自动同步（`syncVpnLocation(false)` 缓存优先，绕过闸门）／手动 `SYNC_VPN`（`forceRefresh` 由 payload 决定；清冷却；绕过闸门）／自动 resync（`syncVpnLocation(true)` 30 天缓存优先；走完整闸门）。三者都经 `handleSetLocation({fromVpnSync:true,…})` 写设置并广播；启动/自动加 `onlyWhileVpnSync`；`SYNC_VPN` 加 `enableVpnSync` 一次写入 `vpnSyncEnabled:true` | `docs/VPN_SYNC.md:154-162`；`vpn-sync.ts:1040`；`messages.ts:280-336` |
| 设置交互 | 手动设点 → `vpnSyncEnabled:false` 并清 IP geo 缓存（`fromVpnSync:true` 跳过）；`DISABLE_VPN_SYNC` 清 geo 缓存 + `lastSyncedIp` 并置空 `location/timezone/locationName` | `docs/VPN_SYNC.md:164-168` |
| 错误码 | `VpnSyncErrorCode = "IP_DETECTION_FAILED" \| "GEOLOCATION_FAILED" \| "IP_BLOCKED" \| "NETWORK"` | `shared/types/messages.ts:262-263`；`docs/VPN_SYNC.md:170-179` |
| 常量 | `MIN_REQUEST_INTERVAL = 2000`（2 s 调用间隔）、`REQUEST_TIMEOUT = 10000`、`GEO_TIMEOUT = 5000`（`index.ts:146-151` 再导出） | `vpn-sync.ts:40-43` |
| UI | `vpnSync_syncNow`、`vpnSync_resync`、`vpnSync_tooltip`、`vpnSync_infoAriaLabel`、`vpnSync_detectedIp`、`vpnSync_networkError`、`toggle_syncWithVpn`、`vpnPromo_text/tag`；`popup/vpn-sync.ts`（91 行） | `popup.html:272-439,575-591`；`popup/vpn-sync.ts` |

---

## 5. 信号伪装

### 5.1 Reported Language（`src/shared/locale/resolver.ts` 405 行、`injected/locale-overrides.ts` 545 行、`background/accept-language.ts` 505 行）

| 项 | 事实 | 证据 |
| --- | --- | --- |
| 模式 | `off`（默认，报真实）／`match`（按伪时区→国家→主语言，`countryForTimezone` `shared/locale/zone-country.ts` 554 行 → `localeForCountry` `shared/locale/country-locale.ts` 282 行；无时区/无映射则 fail-closed）／`custom`（用户 BCP47，`canonicalizeTag` + `engineSupportsLocale` 实测 `Intl.DateTimeFormat(tag).resolvedOptions().locale` 主子标签一致；不支持则整个设置修复为 `off`，不半应用） | `resolver.ts:103-110,259-301,350-369`；`settings.ts:158-162`；`advanced_locale_warning`、`advanced_locale_hint`、`advanced_locale_customHint` |
| 与 UI 语言区分 | `localeSpoofing` 管网站所见；`uiLanguage` 只管弹窗自身界面，永不发给网站 | `settings.ts:146-156`；`docs/USER_GUIDE.md:201-204` |
| `navigator.language(s)` | 在 realm 的 `Navigator.prototype` 用 `installScrubbedAccessor` 覆盖（accessor 无 `prototype`/`[[Construct]]` 形状） | `locale-overrides.ts:387-400`；`patchNavigatorLanguage` |
| 全部 Intl 默认 locale | `DateTimeFormat`（在 timezone-overrides 内）＋其余 8 个（§2.5）；不传 `locales` 才注入 | `locale-overrides.ts:282-291,304-374`；`date-formatting.ts:250-288`（`Date.toLocale*` 注入） |
| `toLocaleString` 家族 | `Number.prototype.toLocaleString`、`BigInt.prototype.toLocaleString`、`Array.prototype.toLocaleString`、`Date.prototype.toLocaleString/toLocaleDateString/toLocaleTimeString` | `locale-overrides.ts:532-536`；`date-formatting.ts`；`popup/ui.ts:251-256` |
| `localeCompare` / 大小写转换 | `String.prototype.localeCompare`（locales 在参数位 1）、`toLocaleUpperCase`、`toLocaleLowerCase`（土耳其无点 i 等结果随 locale 变化） | `locale-overrides.ts:461-468,535-538` |
| Accept-Language（Firefox） | 阻塞式 `webRequest.onBeforeSendHeaders` 重写头；`webNavigation`；快照同步读；按 `details.tabId`/`type` 精确判范围 | `accept-language.ts:14-17,142-197,504`；`manifest.ts:182-188` |
| Accept-Language（Chromium/Safari） | `declarativeNetRequest` 会话规则（`RULE_ID = 8801`、`ACCEPT_LANGUAGE_RULE_IDS`）；`RESOURCE_TYPES` 10 类（main_frame、sub_frame、xmlhttprequest、script、stylesheet、image、font、media、websocket、other）；按 tabId 的 SESSION 规则在设置变化/顶层导航时排队重建（`queueDnrRefresh` 合并串行）；`scopeMode:"all"` 无站点位置差异时一条全局规则（冷启动无竞争）；有站点位置差异时 Chromium 用 priority 1 全局 + priority 2 每 tab；allowlist/denylist 仅 per-tab；Safari 永远单条全局规则（`modifyHeaders` 兼容性差，尽力而为，失败则 JS 覆盖仍在）；失败仅告警不破设置流 | `accept-language.ts:19-68,142-197,198-280,396-456,504-553`；`docs/API.md:351-370`；`README.md:140-145` |
| 按引擎差异化质量值 | `buildLanguageList(tag, engine)`：Gecko/Blink 输出 `[tag, primary]`（如 `["fr-FR","fr"]`），WebKit 仅 `[tag]` 一条（Safari 隐私考虑只列一个）。`buildAcceptLanguage`：Gecko 第 i 项 `q = 1 − i/n` 一位小数 → 两项 `fr-FR,fr;q=0.5`（已抓包验证，Mozilla bug 2000765）；Blink 每级降 0.1 → `en-US,en;q=0.9`；WebKit 单条无 q；夹取 `(0,1)` 保留一位小数。`localeEngine()` 由 `__FIREFOX__`/`__SAFARI__` 决定 | `resolver.ts:121-219` |
| 同源派生 | 页面 payload 的 `locale: {tag, languages}` 与头都由同一 `resolvePageLocale`（含 Pro 门）派生，不会不一致；`UpdateSettingsPayload.locale` 可为 `null` | `resolver.ts:319-328`；`messages.ts:155-159,220-234` |
| Worker 内 locale | `SPOOF_LOCALE_CORE` 注入 worker（`shared/worker-payload.ts:986`）；`WorkerNavigator.language/languages`、`toLocale*` 等 worker 侧同样处理 | `worker-payload.ts:1142-1176`；`docs/API.md:175,187-201`；`popup/ui.ts:239-240` |
| 细节开关 | `SET_LOCALE_SPOOFING` 消息 + `SET_UI_LANGUAGE` 独立 | `messages.ts:52,420-423` |
| 局限（原版自述） | 不覆盖字体、文本渲染度量、`speechSynthesis` 声纹；Safari 头改写不确定；选到引擎无数据的语言则报真实 locale | `README.md:140-145` |

### 5.2 WebRTC（双层；`src/background/webrtc.ts` 59 行 + `src/content/injected/webrtc.ts` 316 行）

| 层 | 事实 | 证据 |
| --- | --- | --- |
| 浏览器层（belt） | `browser.privacy.network.webRTCIPHandlingPolicy.set({value:"disable_non_proxied_udp"})`；停用 `clear({})`；API 不存在（Safari）静默 no-op；设置失败仅 warn（企业策略锁 pref）不阻断开关 | `background/webrtc.ts:31-62`；`background/index.ts:295-301`；`webrtc.ts:7-25` |
| 内容脚本层（suspenders） | 包装 `RTCPeerConnection`：构造时强制 `iceTransportPolicy:"relay"` 且 `iceServers:[]`，使 host/srflx/relay 候选全不可能产生；`getStats()` 包装剥除每条 `local-candidate` 的 `address`/`ip`/`relatedAddress`；`webkitRTCPeerConnection` 别名同一包装（修 F3）；开关懒读（每次构造与 `getStats` 重新读），改开关对下一个连接生效；brand check 保留；同源 iframe realm 同样安装 | `injected/webrtc.ts:1-90,` 导出 `buildBlockingConfig`、`scrubLocalCandidateAddresses`、`buildRTCPeerConnectionWrapper`、`installRTCGetStatsOverride`、`installRTCPeerConnectionGlobal`、`installWebRTCOverride`；`docs/API.md:314-316,403-410` |
| 兼容层差异 | Firefox 只在配置了代理时遵守 pref，无代理 srflx 仍漏；Safari 根本没有 `privacy` API → 全靠内容脚本层 | `injected/webrtc.ts:7-16` |
| UI | `toggle_webrtcProtection`、`details_webrtcProtection`、`details_webrtcActiveStatus`、`details_webrtcInactiveStatus`、`details_webrtcInactiveNote`、`webrtc_configFailed`、`details_section_webrtc` | `popup.html:181-186,1351-1355`；`popup/ui.ts:111-134` |

### 5.3 Worker / SharedWorker / `navigator.serviceWorker`（`injected/worker-patching.ts` 923 行、`worker-relay.ts` 602 行、`worker-data-url.ts` 91 行、`shared/worker-payload.ts` 1,223 行、`background/worker-request-filter.ts` 1,044 行）

| 路径 | 事实 | 证据 |
| --- | --- | --- |
| `Worker` / `SharedWorker` 构造包装 | 页面创建的 blob/data/嵌套 worker：在源码前拼接自包含 ES5 `SPOOF_CORE`（`SPOOF_MASK_HELPERS + SPOOF_TZ_BODY`，1,223 行）执行；blob 追踪（`installBlobUrlTracking`、`lookupTrackedBlob`）；data URL 解码/转 blob（`MAX_DATA_URL = 2_000_000`，`COMPOSE_DATA_SOURCE`、`__gsComposeData`）；模块 worker 原样透传（blob 会破坏相对 import）；`announceWorkerFetch` 在交给真构造器前向后台登记 URL | `worker-patching.ts:5-69,154-172,416,648`；`worker-data-url.ts:21,46` |
| Relay（设置到达前的早 worker） | 页面在设置到达前创建的 dedicated inline worker 由 `worker-relay.ts` 接住：先给页面一个跑 GeoSpoof 中继的真 `Worker`（沿用原 URL 方案），设置到达后再嵌套启动带 payload 的页面代码；`SETTINGS_WAIT_TIMEOUT = 3000` 超时放弃、`FIREFOX_HELD_WORKER_CAP = 8`（Firefox 每文档只接住前 8 个，`worker-relay.ts:446`）；Trusted Types/CSP 页面不接住；`giveUp`/`flush` | `worker-relay.ts:196,446`；`docs/API.md:1197-1215`；`injected/state.ts:39` |
| 设置到达后的 blob/data worker | 构造时即拼 payload，blob 走新 blob URL；data 转 blob（CSP 只许 data 不许 blob 的页面失败属已知）；销毁 `revokeObjectURL` 由追踪器处理 | `docs/API.md:1201` |
| URL 型 / module / importScripts / SharedWorker URL | **Firefox**：后台 `worker-request-filter.ts`（1,044 行）`webRequest.filterResponseData` 在响应字节前插入载荷；**仅同 eTLD+1**（与 tab 页面同注册域）才改，跨源 worker（Turnstile、Stripe 等）判 `"pass"` 原样放行；SRI 页面 `onerror` 断开回退原响应；Chromium/Safari 无此 API → URL worker 不补（`docs/API.md:1198-1213`）；Chromium 可用 engine-level（§5.4）以 CDP 覆盖页面进程内 URL/module worker | `docs/API.md:1197-1215`；`worker-request-filter.ts:678-679` 等 |
| `navigator.serviceWorker.register` | 安装 announcer（`installServiceWorkerAnnouncer`）在构造时公告 URL，供 Firefox filter 拦截；ServiceWorker 在 Chromium/Safari 始终列为 known-limitation | `worker-patching.ts:5-6,648`；`docs/API.md:429` |
| Worker 载荷覆盖面 | `Date` 构造 + `Date.parse` + `getTimezoneOffset` + 本地 getters/setters + 格式化族 + `Intl.DateTimeFormat` 构造/resolvedOptions + `Temporal.Now.*` + `Function.prototype.toString` 掩码，原生方法形状（无 own `prototype`、无 `[[Construct]]`、正确 `name`/`length`）；`new.target` 保真；`SPOOF_LOCALE_CORE` 提供 locale；`SPOOF_MASK_HELPERS` 与主 realm 的 `stripConstruct` 同构 | `worker-payload.ts:48,986,1194`；`docs/API.md:179-201,1215` |
| 已知限制 | 跨源 worker 不补；module worker 不补（非 Firefox URL 路径）；shared memory / Trusted Types / 跨 origin-isolated 页面上的早 worker 不接住；Firefox 第 9 个起早 inline worker 不接住；Chrome/WebKit 0.024–0.058 ms 中继开销（小对象）；`self.location.href`、`ErrorEvent.filename` 等可观察差异 | `docs/API.md:1197-1215` |
| UI | `details_section_workers`（Details 的 Workers 组只列 `Worker (blob / data / URL scripts)`、`SharedWorker (blob / data / URL scripts)`）；无独立开关 | `popup/ui.ts:225-229` |

### 5.4 Engine-level Spoofing（Chromium；`src/background/debugger-spoof.ts` 518 行、`debugger-sessions.ts` 650 行）

- 开关 `debuggerModeEnabled`（默认关）。触发：`chrome.debugger.attach`（每个在范围的 http/https tab）→ `Emulation.setTimezoneOverride({timezoneId: 伪 IANA id})`。Chrome 125+ 通过 `Target.setAutoAttach`（flat sessions）把每个跨源 iframe 及其嵌套 iframe 作为 child session 挂上并下发根 zone 值；每步限时 1 s；`waitForDebuggerOnStart: false`（不暂停新帧，避免 Chrome 156 上专用 worker 挂起）；`CHILD_RESUME_TIMEOUT_MS = 1000`、`DELIVERY_WAIT_TIMEOUT_MS = 1000`（`debugger-sessions.ts:61-76`；`docs/API.md:279`）。
- 早挂：`webNavigation.onBeforeNavigate`（运行时可选权限）→ 回退 `tabs.onUpdated`；有权限时在 `onCommitted`/`onErrorOccurred` 再应用一次；已持有的 tab 不重复 attach（`docs/API.md:280`；`popup/debugger-mode.ts:15-23`）。权限：`debugger` 必须为 required（Chrome 不允许 optional），不加新安装警告；`webNavigation` 仅弹窗开关时同步请求（`manifest.ts:372-397`；`debugger-mode.ts:96-155`）。
- 范围与解绑：同一 per-tab scope（all/allowlist/denylist）；范围外/denylist 的 tab 被 detach（`docs/API.md:281`）。**Geolocation 不走 CDP**（刻意：`setGeolocationOverride` 需先有定位权限，`Browser.grantPermissions` 会顺带拒其它权限；注入路径已无提示且无竞争）——geolocation 始终走注入路径（`settings.ts:256-280`；`docs/API.md:282`）。
- 注入回退：payload 仍携带每页 zone 并标 `engineTimezone`；每个 frame 自比引擎 zone（`engineReportsZone`）与 payload zone：一致则 Date/Intl/Temporal 留原生，不一致则装注入覆盖；`engineTimezoneSettled:false`（有旧 zone 命令在飞超过等待）则本帧一律注入；页面只拿布尔，永不拿真实 zone（`docs/API.md:283,287`；`messages.ts:160-182`）。
- 状态与收尾：内存 `TabSessionTracker`（持有 tab、zone、child sessions、每 tab reconcile 序号、最新送达 revision）；导航/设置变化/teardown 各起一次 reconcile，旧者让位于新者；settings 读取失败不发命令；页面送达记录 revision，旧 CDP reconcile 不覆盖新设置；teardown 先对 child 与 root 用空 id 撤回再 detach；用户点取消调试条后不自动重挂（下次导航重挂）；页面出现其它扩展 frame 时 Chrome 结束会话并保留 override（下次导航/重载才撤），此期间注入层兜底；预渲染页面 `engineTimezone:false`（`docs/API.md:284-287`）。
- 未覆盖：tab 首页首脚本与跨站导航后首脚本可能读到真实 zone（Chrome 156 实测 20/20 读到真值，之后才伪）；跨源 iframe 的首个 `<head>` 脚本可能赶在 child session 之前；SharedWorker/ServiceWorker 独立进程拿不到；Chrome 125 前跨源 iframe 走注入；Chrome 可把两 tab 的跨源 iframe 放同一进程时先设者生效；`document.lastModified` 的 Last-Modified 跨 OS DST 差一小时（`docs/API.md:283-287,1219`；`README.md:177`）。
- 通知条：开启时 Chrome 显示 “GeoSpoof started debugging this browser”；弹窗给一次性帮助条 `debuggerBannerHelp_text`（Chrome 启动参数提示）+ `debuggerBannerHelp_link`（`https://geospoof.com/engine-level-spoofing…`）+ `debuggerBannerHelp_closeAria`，dismiss 记 `debuggerBannerHelpDismissed`（`popup/debugger-mode.ts:51-113`；`popup.html:1723-1732`）。
- 与注入关系：注入层在 debugger 模式下继续运行（geolocation、WebRTC、locale 等不走 CDP）；`engineTimezone` 仅 timezone 优化（`settings.ts:243-254,278-280`）。

### 5.5 Function masking 与反指纹（`injected/function-masking.ts` 604 行、`injected/error-report-sanitizer.ts` 168 行、`injected/safe-random.ts` 53 行）

| 机制 | 事实 | 证据 |
| --- | --- | --- |
| 注册与掩码 | `registerOverride(fn, nativeName)` + `overrideRegistry: Map<Function,string>`；`initFunctionMasking()` 首装 `Function.prototype.toString` 覆盖，对注册函数返回 `[native code]`（运行时推导引擎特定包围格式） | `function-masking.ts` 导出 `initFunctionMasking`、`registerOverride`、`disguiseAsNative`；`docs/API.md:209-214`；`state.ts` `overrideRegistry`（`API.md:488`） |
| 形状保真 | `installOverride`（方法：经 `stripConstruct` 去 own `prototype` 与 `[[Construct]]`，保留 `name`/`length`）、`installConstructorOverride` + `mirrorConstructorShape`（构造器：原生 `prototype` 描述符、statics 原生序、`[[Prototype]]`、`prototype.constructor`）、`installScrubbedAccessor`（访问器 getter/setter）、`isConstructible`、`stripConstruct`、`accessorMaskName`、`getSelfScriptUrl`、`stripExtensionFramesFromStack`、`adoptOverridesInto` | `function-masking.ts`；`docs/API.md:199,209-214,321` |
| 八项 stealth 性质 | ①`toString` 含 `[native code]` ②`name` 正确 ③`length` 与原生一致 ④非构造器无 own `prototype`、构造器有 ⑤非构造器 `Reflect.construct` 抛 `TypeError` ⑥描述符 flags 同原生（对照干净 iframe）⑦strict `.caller` 抛 `TypeError` ⑧strict `.arguments` 抛 `TypeError`；访问器另有描述符形状/不可数据化/getter setter 形状检查 | `docs/API.md:289-306` |
| 真浏览器对照修复的 F1–F8 | F1 `Date.prototype` writable + `Date` statics 自有键序；F2 `Intl.DateTimeFormat.supportedLocalesOf` enumerable + `prototype.constructor`；F3 `RTCPeerConnection` 包装是 `class extends` 缺原生 statics；F4 `getStats` 是 async function；F5 `Worker`/`SharedWorker` 包装 [[Prototype]] 应为 EventTarget；F6 `contentWindow`/`contentDocument` getter 名字缺 `get ` 前缀；F7 iframe 覆盖继承顶层 `Function.prototype`；F8 iframe 自己的 `Worker` 未包装——均已修复并有断言（Chromium 159，2026-12） | `docs/API.md:308-321` |
| 堆栈清洗 | `stripExtensionFramesFromStack(err)`：原生委托抛出的错误、或调用方传坏 tag 的 `RangeError`，在 rethrow 前剥掉 `chrome-extension://`/自身脚本帧，页面帧绝不删除；Geolocation、Intl、locale 方法、Temporal `ZonedDateTime` getter 都走此路径 | `docs/API.md:49-51,346`；`function-masking.ts`；`temporal.ts:125-148` |
| 未捕获错误上报清洗 | `installErrorReportSanitizerOn(win)`：拦截 `window.onerror`/`error` 事件——否则未捕获的覆盖层抛错会让 `filename` 指向 `chrome-extension://<id>/…` 泄露扩展 id；做法是抑制带 id 的事件并 `dispatchEvent` 一个清洗后的孪生事件；代价是重派事件 `isTrusted === false`（非识别性，仅暴露“被重派”），只动 `error`/`unhandledrejection`；在 function masking 之后、任何行为覆盖之前安装，跨源 frame 也装（`error-report-sanitizer.ts:1-40`；`injected/index.ts:110-118`；`docs/API.md` known limitation 7 见 `injected/index.ts:69-86`） |
| 安全随机 | `safe-random.ts` 模块加载时捕获 `crypto.getRandomValues.bind(crypto)`（防页面打补丁）；`randomUnit()` 用两个 Uint32 的 27+26 高位合成 53 位均匀实数 `[0,1)`；`fill` 缺失时返回 `0.5` 而非 `Math.random`；供 geolocation 延迟/watch 抖动等使用 | `safe-random.ts:20-53`；`tests/unit/content/geolocation-rng-isolation.test.ts` |
| 其它反指纹细节 | `Geolocation`/`Position` 零自有属性；`Symbol.toStringTag` brand 保持；`Object.keys` 空；`navigator.geolocation` 实例描述符与干净 iframe 一致；`Temporal.ZonedDateTime` 透传 getter 保 `toString` 掩码；构造器 `new.target` 保真；iframe realm 的覆盖函数用 `adoptOverridesInto` 移到 iframe 的 `Function.prototype` | `docs/API.md:163-165,315-343,369-401`；`tests/e2e/`、`tests/property/anti-fingerprint.property.test.ts` 等 |

### 5.6 `preserveGeolocationPrompt`（原生权限提示保留）

见 §2.1/§2.2：由内容脚本层在每引擎生效，与 debugger 模式无关；为静态原生的 always-granted 信号减噪。UI `toggle_preserveGeoPrompt`、`preserveGeoPrompt_tooltip`、`preserveGeoPrompt_infoAriaLabel`（`settings.ts:210-219`；`popup.html:1487-1525`）。

---

## 6. 精度与随机化

### 6.1 `accuracySetting` 三模式（`shared/accuracy/resolver.ts` 190 行、`device-class.ts` 82 行）

| 模式 | 行为 | 证据 |
| --- | --- | --- |
| `auto`（默认，"Realistic"） | 按设备类别带内取值：`BANDS.desktop = {35,100}` m（Wi-Fi/MLS 三角测量级）、`BANDS.mobile = {5,15}` m（GPS 级）；`detectDeviceClass(navigator)` 先看 `navigator.userAgentData.mobile`，再 UA 正则 `/Android|iPhone|iPad|iPod|Mobile|Windows Phone|webOS|BlackBerry/i` 且 `maxTouchPoints > 0`，失败/歧义默认 `desktop` | `device-class.ts:16-82`；`resolver.ts:157-161` |
| `fixed` | 固定米数，`normalizeAccuracy` 四舍五入并夹取 `[1, 10000]` 整数 | `resolver.ts:62-67,148-149`；`popup/accuracy.ts:50-51`（MIN 1 / MAX 10000）；`background/settings.ts:88-89` |
| `range` | `[min,max]` 无序也可（`Math.min/max` 归一），带内确定性取值 | `resolver.ts:151-155` |

- 确定性：`xmur3` 字符串哈希（key `${seed}|${qLat}|${qLon}`，`quantize` 按 `ACCURACY_GRID_DP = 1`（~11 km）量化坐标）→ `mulberry32` → `hash01`；同种子同网格同值、不随每次读取重掷；`accuracySeed` 每安装持久（`resolver.ts:70-117`）。`DEFAULT_ACCURACY_M = 45` 为无设置兜底。
- 送达：`accuracySetting`/`accuracySeed` 随页 payload 下发（`messages.ts:204-219`），内容脚本挂到 `location` 上，注入层 `resolveAccuracy` 用同一设备类别解析，Details 面板显示一致（`popup/ui.ts:30-78`；`settings.ts` `SET_ACCURACY`）。
- Pro 门：`computeEffectiveAccuracySetting` 在 `__SAFARI__ && proFeaturesBlocked` 强制 `{mode:"auto"}`（`resolver.ts:165-190`）。

### 6.2 位置随机化（`shared/precision/offset.ts` 185 行、`distances.ts` 101 行、`cadence.ts` 100 行、`background/precision-cadence.ts` 249 行）

| 项 | 事实 | 证据 |
| --- | --- | --- |
| 与 accuracy 独立 | `locationPrecision` 移动**点本身**；`accuracySetting` 只改 `accuracy` 数值；字段、种子、模块全分开 | `settings.ts:92-106,333-346`；`offset.ts:9-22` |
| `exact`（默认） | 原样上报锚点（`clampLatitude`/`wrapLongitude` 规范化） | `offset.ts:119-130` |
| `approximate` | 以锚点为心、`radiusMeters`（夹取 `[50, 50000]`，防御手改）为半径的圆盘内**均匀**取点：`distance = r·√u1`、`bearing = 2π·u2`，`u1/u2` 由 `offsetHash01(seed, lat, lon, salt)`（xmur3→mulberry32，对全精度坐标，`SALT_DISTANCE = 0x9e3779b9`、`SALT_BEARING = 0x85ebca6b`）派生；平面近似换算度（`EARTH_RADIUS_M = 6_371_000`，经度按 `cos(lat)` 并防极点除零）；纯函数、不抛异常 | `offset.ts:37-182` |
| 距离档位 | `RANDOMIZE_DISTANCES_M = [100, 200, 500, 1000, 2000, 5000, 10000]` m（≤10 km 以保持点在锚点时区内）；显示 `metricDisplay`（<1 km 米，≥1 km 公里）；英制 `IMPERIAL_DISPLAY`：100→330 ft、200→660 ft、500→0.3 mi、1 km→0.6 mi、2 km→1.2 mi、5 km→3.1 mi、10 km→6.2 mi；`imperialLabelRule`（<1000 ft 取整 10 ft，否则 mi 一位小数，最大误差 3.5%）；`nearestRandomizeDistance` 映射旧值/手改值 | `distances.ts:19-89` |
| 单位选择 | `unitsForTimeZone(系统时区)`：`IMPERIAL_COUNTRIES = ["US","LR","MM"]` 显示英制，其余公制（含未知）；`Asia/Rangoon` 归 MM；读的是真实系统时区（浏览器不暴露地区/度量设置） | `distances.ts:91-114` |
| 换点节奏 | `PRECISION_CADENCES = ["never","session","hour","day"]`（默认 `never`）；`never` 一锚点一距离一稳定点；`session` 每浏览器会话（`storage.session` 生命周期）新点；`hour` 约每小时、`day` 约每天、在每安装特定相位（由 `precisionSeed` 派生）换点；`HOUR_MS = 3_600_000`、`DAY_MS = 86_400_000` | `cadence.ts:24-43`；`settings.ts:111-122`；`docs/API.md:1084-1089` |
| 周期种子 | `periodSeed = cadence==="never" ? precisionSeed : derivePeriodSeed(precisionSeed,{cadence,index})`；session 用 `storage.session` 随机 uint32 id（`cache:precisionCadence:session`），失败用每 spawn 回退 id 不覆盖存储；hour/day 用 `bucket = floor((now − phase)/P)`，后台持当前桶并镜像 `cache:precisionCadence:bucket`，只在 `precision-rollover` 一次性闹钟或 spawn 发现闹钟逾期 > `OVERDUE_GRACE_MS = 120_000` 时推进（`precision-cadence.ts:42-54`；`background/index.ts:92-98,503-544`） | `docs/API.md:1071-1089` |
| 换点推送 | 桶变化且点会变时：重读设置 → `broadcastSettingsToTabs` + 重注册 Firefox bootstrap；下一闹钟≥1 s 后；页面 payload 只含结果坐标，无种子/桶/相位；近似只作用于锚点，锚点 `Settings.location` 不改；站点位置点也随 cadence 移动 | `docs/API.md:1071-1089,519`；`background/index.ts:503-544` |
| 已知限制（原版自述） | 闹钟可能迟到（不早到）；换点瞬间加载的 frame 可能保留旧点直至下次推送/重载；Firefox Instant 保护下首屏可能短暂旧点；跨扩展更新仍开着的 tab 保留旧点；多次采样可平均（误差≈r/√n）；`maximumAge` 命中缓存可回旧点；计划中「Every page load」未实现 | `docs/API.md:1101-1110`；`docs/USER_GUIDE.md:41-74` |
| UI | `randomize_title`、`randomize_caption`、`randomize_headingDistance`、`randomize_headingNewPoint`、`randomize_distance_exact`、`randomize_distance_within`、`randomize_value_{100m,200m,500m,1km,2km,5km,10km}` 及 `_imperial` 对应、`randomize_value_{off,session,hour,day}`；`advanced_precisionCadence`；`randomizeScreen` 子屏（`popup.html:1858-2138`）；`SET_PRECISION` / `SET_PRECISION_CADENCE`（`messages.ts:41,414-420`） | `_locales/en/messages.json`；`popup/precision.ts` |
| Pro 门 | `computeEffectiveLocationPrecision` 在 `__SAFARI__ && proFeaturesBlocked` 强制 `exact`；`docs/USER_GUIDE.md:64` | `offset.ts:183-206` |

---

## 7. 城市搜索、坐标输入、收藏、每站点位置编辑器

| 功能 | 事实 | 证据 |
| --- | --- | --- |
| 城市搜索（Nominatim / OSM） | 正向 `https://nominatim.openstreetmap.org/search`（`q, format=json, limit=10, addressdetails=1`，`User-Agent: GeoSpoof-Extension/1.0`），查询 <3 字符直接返回 `[]`；`GEOCODING_TIMEOUT = 5000`、`MAX_RETRIES = 2`（共 3 次，1 s/2 s 退避）；结果打分（city +10、type city +20、town +15、administrative +10、class place/boundary +5、road/street −20、building/house −20、highway −15、amenity −10、importance×10）后取前 5；错误映射 `TIMEOUT`/`NETWORK`。反向 `https://nominatim.openstreetmap.org/reverse`，结果按坐标 4 位小数（~11 m）`reverseGeo:` 键缓存 `storage.session`（`getCacheKey`/`sessionGet`/`sessionSet`） | `background/geocoding.ts:13-16,55-239`；`shared/types/messages.ts:116-128`；`docs/API.md:1164-1172`；`GEOCODE_QUERY`（`messages.ts:270-275`） |
| 搜索 UI | `popup/search.ts:1-55`（`displaySearchResults`：每结果真 `<button>` 可达键盘，显示名称 + 5 位小数坐标，`announce` 读屏）；键 `search_placeholder`、`search_failed`、`search_noResults`、`search_resultCount`、`search_searching`、`search_settingLocation`、`search_setLocationFailed`、`inputTab_searchCity`、`inputTab_enterCoords`；查询至少 3 字符（`docs/USER_GUIDE.md:244-248`） | `popup.html:372-388`；`_locales/en/messages.json` |
| 坐标手工输入 | 纬度 −90..90、经度 −180..180，`coords_invalidLat`、`coords_invalidLon`、`coords_latPlaceholder`、`coords_lonPlaceholder`、`coords_setButton`；`SET_LOCATION` 消息 | `popup.html:400-425`；`popup/index.ts`；`docs/USER_GUIDE.md:124-128` |
| 坐标粘贴解析 | 基于 `paste` 事件（非 `navigator.clipboard.readText()`，免 `clipboardRead` 权限/安装警告/更新禁用）：`parseCoordinates` 支持「lat, lon」对、度分秒（DMS）、geohash（`shared/utils/coordinates.ts` 268 行：`parseCoordinates`、`decodeGeohash`）、带 N/S/E/W 标记；`classifyCoordinatePaste` 三态——`fill`（完整坐标，归一化到 6 位小数并同时填两框、直接应用）、`error`（含逗号且有数字、或两个半球标记但解析失败 → 阻止粘贴 + `coords_pasteFailed`）、`passthrough`（单值/普通文本走原生，只改聚焦框）；`coords_pasteHint` 提示；`coords_invalidLat`/`coords_invalidLon` 校验 | `popup/coord-paste.ts:1-137`；`popup.html:419-422`；`popup/index.ts:604`；`tests/unit/popup/coord-paste.test.ts`、`tests/unit/shared/coordinates.test.ts` |
| 收藏 favorites（上限 50） | `Favorite` 模型见 §1.2；`SAVE_FAVORITE`/`REMOVE_FAVORITE`/`RENAME_FAVORITE`（`messages.ts:286-303,393-401`）；`AT_CAPACITY`/`STORAGE_ERROR`；`favorites_atCapacity` 容量提示（`showCapacityMessage`）、`favorites_rename`、`favorites_confirmRename`（内联重命名）、`favorites_delete`、`favorites_chipActiveAriaLabel`、`favorites_optionsAriaLabel`、`favorites_starAriaLabelSave`/`Remove`、`favorites_starAriaLabelRemove`；`popup/favorites.ts`（660 行：`renderFavorites`、`renderStarButton`、`handleStarClick`、`handleChipClick`、`handleChipRemove`、`enterRenameMode`、`openChipMenu`、`renderChipRow`、`buildChip`、`getChipDisplayText`、`roundCoord`、`isFavorite`）；收藏 chip 显示在 Main 位置区（`popup.html:192-236`）；`label` 非空覆盖 `city`，空则回退 city/country | `settings.ts:39-66`；`popup/favorites.ts`；`docs/API.md:1136-1148`；`background/settings.ts:297+`（容量校验） |
| 每站点位置编辑器 | `popup/site-locations.ts`（1,629 行）实现列表屏 + 编辑器：Sites 输入多 chip（逗号或逐条添加；site groups / list link 可作一个 token，≤10）；Location 字段城市搜索（同 Nominatim）或从 Favorites 选（`siteLocation_favorites`、`siteLocation_searchLabel`）、`✕` 清空、Save 需至少一站点 + 一个地点；`SAVE_SITE_LOCATION`/`REMOVE_SITE_LOCATION` 后台重校验、解析时区（拒绝 fallback→`TIMEZONE_UNAVAILABLE`）、解析 accuracy；错误码 `INVALID_PATTERN`/`PATTERN_IN_USE`（带 `ownerId`）/`AT_CAPACITY`/`TOO_MANY_PATTERNS`/`INVALID_LOCATION`/`TIMEZONE_UNAVAILABLE`/`STORAGE_ERROR`/`SUPERSEDED` 及 site-group 码；提示键 `siteLocation_{title,sectionDesc,add,edit,editAriaLabel,changeAria,useHereAria,useMain,cancel,save,newLocation,noLocations,countLocations,countLocationsOne,listAriaLabel,removeAriaLabel,explain,statusSite,notUsed,notUsedOn,sitesLabel,sitesAndMore,srcMain,srcSite,srcEntry,hintVpn,reloadHint,favorites}` 等；Main 页站点提醒 `siteLocation_edit`/`siteLocation_useMain`/`siteLocation_hintVpn`/`siteLocation_reloadHint`；Sites 页 `filters_thisSite`、`this-site-card`、`filters_actionAria` | `shared/types/messages.ts:393-442`；`popup/site-locations.ts`；`popup.html:318-350,612-1319`；`docs/USER_GUIDE.md:136-147`；`docs/API.md:991-1044` |

---

## 8. 弹窗四视图（`src/popup/views.ts` 142 行 + `assets/popup.html` 2,108 行 + `popup/index.ts` 600 行）

`POPUP_VIEWS = { main:{trigger:"mainTab",panel:"mainView"}, filters:{trigger:"filtersTab",panel:"filtersView"}, details:{trigger:"detailsTab",panel:"detailsView"}, settings:{trigger:"settingsTab",panel:"settingsView"} }`（`views.ts:26-31`）。底部三 tab（Main / Sites / Details）+ 头部齿轮进 Settings（替换 tab 条、带返回行），`showPopupView` 同步 `aria-current`、`hidden`、焦点（`views.ts:78-117`）；Settings 从哪 tab 进就回哪 tab（`settingsOrigin`）。另有子屏：Filters 列表屏、Per-site locations 屏、每站点编辑器、Randomize location 子屏（`#randomizeScreen`，`popup.html:1858`）、Onboarding 对话框、评价弹窗、vpnPromo/iosPromo。

### 8.1 Main（`#mainView`，`popup.html:164-600`）

| 区块 | 内容 / 控件 | i18n 键 |
| --- | --- | --- |
| Protection 卡 | `heading_protection`；`#protectionToggle`（Location Protection，role=switch）；`#webrtcToggle`（WebRTC Protection）；`#statusBadge`/`statusText` | `heading_protection`、`toggle_locationProtection`、`toggle_webrtcProtection`、`status_enabled`/`status_disabled` |
| Location 卡 | `heading_location`；当前地点名 `#locationName`（无则 `location_none`）与坐标 `#locationCoords`；清除按钮 `#clearLocationBtn`（仅设了点且非 VPN 同步时显示，`clearTitle`/`clearAriaLabel`）；收藏 chips 行；当前站点位置提醒行（`siteLocation_edit`/`siteLocation_useMain`） | `location_none`、`location_custom`、`heading_location`、`location_clearTitle`、`location_clearAriaLabel`、`siteLocation_edit`、`siteLocation_useMain` |
| VPN 同步 | `#vpnSyncToggle`（`toggle_syncWithVpn` + `vpnSync_tooltip`/`vpnSync_infoAriaLabel`）；开启后隐藏输入 tab，显示 `#vpnSyncMode` 面板：`#vpnSyncButton`（Sync Now）或已有结果时 `#vpnResyncButton`（Re-sync），`vpnSync_detectedIp`、`vpnSync_networkError`、`siteLocation_hintVpn` | `toggle_syncWithVpn`、`vpnSync_syncNow`、`vpnSync_resync`、`vpnSync_tooltip` |
| 输入模式 tab | `#inputModeTabs`：`#searchModeTab`（Search city）/`#coordsModeTab`（Enter coordinates），切换两个面板 | `inputTab_searchCity`、`inputTab_enterCoords` |
| 搜索面板 `#searchMode` | `#searchInput`（`search_placeholder`）、`#searchResults`、`#searchStatus`；`displaySearchResults` | `search_*` 7 键 |
| 坐标面板 `#coordsMode` | `#latitudeInput`、`#longitudeInput`、`#coordsPasteHint`、`#coordsSetButton`（`coords_setButton`）、`#coordsError` | `coords_*` 7 键 |
| 警告/提示 | `#warningMessage`（启用但无位置、且当前 tab 无站点位置时显示 `warning_noLocationSet`）、`warning_refreshPage`、`#restrictedPageNotice`（`notice_restrictedPage`）、`#injectionWarning` | `warning_noLocationSet`、`warning_refreshPage`、`notice_restrictedPage` |
| 页脚 | Help 链接（/support）、Verify Protection（/verify，`testLinks_verify`）、写评价按钮（`support_review` → 评价弹窗 `review_modal_*`）、`support_needHelp`；iOS 推广 `iosPromo_text`（App Store 链接）；VPN 推广 `vpnPromo_text`/`vpnPromo_tag`（/vpn 链接，带 Ad 标签）；`advanced_coffee` 捐赠链接 | `support_needHelp`、`support_review`、`testLinks_verify`、`review_modal_title/body1/body1_ios/body2/cta/dismiss`、`iosPromo_text`、`vpnPromo_text`、`vpnPromo_tag`、`advanced_coffee` |

`popup/index.ts` 负责 `setLocation`、输入模式切换（`setInputModePressed`/`activateVpnSyncMode`/`deactivateVpnSyncMode`）、`populateLanguageOptions`、评价弹窗、`initPopupSettings`（先取 `GET_SETTINGS` 再 `loadSettings(preloaded)`，`settings.ts:48-268`）。

### 8.2 Details（`#detailsView`，`popup.html:1330-1362`；渲染 `popup/ui.ts:13-430`）

- `details_heading`（Protection Details）。
- `#detailLocation`（`details_spoofedLocation`）：纬/经度 6 位小数、实时解析的 `±Nm`（用 `resolveAccuracy` + `detectDeviceClass(navigator)` + 种子 + 坐标，不读存储的 `Location.accuracy`，与页面同值）、`details_locationLabel`；未配置 `details_notConfigured`。键 `details_latitudeLabel`、`details_longitudeLabel`、`details_accuracyLabel`、`details_locationLabel`、`details_notConfigured`。站点自有位置时另显 `details_siteLocation`（“On this site”）。
- `#detailTimezone`（`details_spoofedTimezone`）：`Identifier`、`Offset`（`UTC±HH:MM`）、`DST Offset`（`$N$ minutes`）、`details_fallbackNote`（经度估算时 ⚠️）；键 `details_identifierLabel`、`details_offsetLabel`、`details_dstOffsetLabel`、`details_dstOffsetMinutes`、`details_fallbackNote`。
- `#detailWebRTC`（`details_webrtcProtection`）：`details_webrtcActiveStatus` / `details_webrtcInactiveStatus` / `details_webrtcInactiveNote`（引擎无关措辞）。
- `#detailAPIs`（`details_overriddenApis`）：`buildApiGroups` 仅列当下生效的组（`details_none` / `details_noneDisabled`、`details_keyOverrides`）——**逐 API 覆盖状态**：
  - geolocation（`details_section_geolocation`，15 项）：`getCurrentPosition/watchPosition/clearWatch`、`permissions.query`、7 个 Coordinates 属性、`Coordinates.toJSON()`、`Position.coords/timestamp`、`Position.toJSON()`；
  - dateTime（`details_section_dateTime`，13 项）：`Date()` 构造、`Date.parse()`、`getTimezoneOffset`、`getHours/Minutes/Seconds`、`getDate/Day/Month/FullYear`、`setHours/Minutes/Seconds`、`setDate/Month/FullYear`、`toString/toDateString/toTimeString`、`toLocaleString/toLocaleDateString/toLocaleTimeString`、`Intl.DateTimeFormat()`、`resolvedOptions()`、`formatToParts()`、`formatRange()/formatRangeToParts()`；
  - temporal（`details_section_temporal`，5 项）：`Now.timeZoneId/plainDateTimeISO/plainDateISO/plainTimeISO/zonedDateTimeISO`；
  - xslt（`details_section_xslt`，3 项）：`transformToFragment`、`transformToDocument`、`EXSLT date:date-time() (result rewriting)`；
  - workers（`details_section_workers`，2 项）：`Worker (blob / data / URL scripts)`、`SharedWorker (blob / data / URL scripts)`；
  - locale（`details_section_locale`，仅当 `custom` 或 `match`+有 timezone 时出现，20 项）：`navigator.language(s)`、`WorkerNavigator.language/languages`、`Accept-Language`、9 个 `Intl.*`、`Intl.*.prototype.resolvedOptions()`、`Number/BigInt/Array.prototype.toLocaleString()`、`Date.prototype.toLocale*`、`String.prototype.localeCompare()`、`toLocaleUpperCase/LowerCase`；
  - webrtc（`details_section_webrtc`，3 项）：`RTCPeerConnection` 构造包装、`getStats()`、`privacy.network.webRTCIPHandlingPolicy`；
  - antifingerprint（`details_section_antiFingerprinting`，9 项）：`Function.prototype.toString()`、`Document.prototype.lastModified`、`contentWindow/contentDocument`、`appendChild/insertBefore/replaceChild`、`append/prepend/replaceWith`、`insertAdjacentElement/insertAdjacentHTML`、`innerHTML (setter)`。
  - 折叠组状态由 `expandedApiGroups` 跨渲染保持（`ui.ts:136-390`）；`aria-expanded`、chevron、计数 chip。

### 8.3 Filters / Sites（`#filtersView`，`popup.html:601-1329`；`popup/scope.ts` 771 行、`this-site.ts` 383 行、`this-site-card.ts` 351 行、`site-row.ts`、`entry-add-control.ts`、`entry-suggestions.ts`、`site-groups.ts`、`filters-nav.ts`、`filters-action.ts`、`site-locations.ts`）

| 区块 | 内容 | i18n 键 |
| --- | --- | --- |
| 本站点卡 `#thisSiteCard` | `filters_thisSite`（`this-site.ts` `computeThisSiteCard` 输出：本站点名去 `www.`、当前生效值 place/Off/Not set、来源 none/protection/main/site/entry（“Covered by *.ru”）、操作按钮 Add to Allowlist/Remove from Denylist/Turn On Location Protection/Set Location、编辑入口；`ThisSiteRow` 2–12 状态机；`card-undo.ts` 撤销条；`siteLocation_reloadHint`） | `filters_thisSite`、`filters_thisSite` 相关、`filters_coveredBy`、`filters_turnOnProtection`、`filters_setLocation`、`filters_valueOff`、`filters_valueNotSet`、`filters_addToAllowlist`、`filters_removeFromDenylist`、`siteLocation_reloadHint` |
| Site rules 卡 | `filters_siteRules`；两行：Filters（显示 `All sites` / `Allowlist · N` / `⚠ Empty · Off on every site`）→ 打开 Filters 屏；Per-site locations（计数）→ 打开 Per-site 屏 | `filters_siteRules`、`filters_actionAria`、`siteLocation_sectionTitle` |
| Filters 屏 `#filtersScreen` | 标题 `filters_screenTitle`；`filters_where`（Filter mode）三选 `filters_modeAll/Allowlist/Denylist` + 说明 `filters_descAll/Allow/Deny`；allowlist/denylist 时列表 `#filterList`（`filters_emptyList`、`filters_listEmpty`、`filters_listEmptyAllow`、`filters_countOnList`、`filters_listed`、`filters_statusAnnounce`、`filters_removeAriaLabel`）；`＋ Add <host>`（`filters_addSite`、`filters_addButton`、`entry-add-control.ts`）；单字段接受全部语法 + 建议（`entry-suggestions.ts`：同站点其它读法「本站及子域」「仅精确地址」「仅子域」+ 匹配 group）；`＋ Add example.com` 自动去 www；`What can I add?` 折叠面板列出每条语法（`filters_help`、`filters_syntax{Domain,Subdomains,Tld,Port,Path,Idn,Exact,Group,GroupTag,Link,ListPrefix,Notes,Reference}`）；`filters_loaded`/`filters_loadError`/`filters_notSaved`、`filters_fieldSite`/`filters_fieldSiteOrGroup`、`filters_type{Site,Subdomains,Exact,Group,Link}`、`filters_error{Exact,Site,SiteOrGroup}`；`siteGroups_updateNow`、`siteGroups_attribution`；`filters_nav` 子屏导航 | `filters_*` 59 键大部分；`siteGroups_*` 31 键 |
| Site groups 浏览 | `siteGroups_browseAll`（Browse all site groups…）→ 列表屏：`siteGroups_popular` 置顶区 + `siteGroups_allGroups`（约 1,500）；搜索框 `siteGroups_listboxLabel`、`siteGroups_noMatch`、`siteGroups_count/countOne`、`siteGroups_name{Ai,China,OutsideChina}`、`siteGroups_fromHost`、`siteGroups_downloading`、`siteGroups_status{From,UpToDate,Updating,Failed}`、`siteGroups_unavailable`、`siteGroups_skipped/One`、`siteGroups_error{Empty,LinkEmpty,LinkFailed,LinkInvalid,LinkTooLarge,StorageFull,Unknown}`、`siteGroups_linkFailed`、`siteGroups_addedLink/addedLinkSkipped`、`siteGroups_updateNow`、`siteGroups_attribution`（v2fly MIT） | `siteGroups_*` |
| Per-site locations 屏 | `siteLocation_sectionTitle`/`sectionDesc`/`noLocations`/`add`/`addToAllowlist`/`countLocations`/`countLocationsOne`/`listAriaLabel`；每行 `siteLocation_statusSite`、`siteLocation_notUsed`、`siteLocation_notUsedOn`、`siteLocation_somePages`、`siteLocation_somePagesOn`、`siteLocation_srcMain`/`srcSite`/`srcEntry`、`siteLocation_useHereAria`、`siteLocation_changeAria`、`siteLocation_editAriaLabel`、`siteLocation_removeAriaLabel`；`siteLocation_filtersMark` 逻辑（`site-locations.ts` 605-648） | `siteLocation_*` 44 键 |
| 每站点编辑器（`#siteLocationEditor`） | `siteLocation_newLocation`、`siteLocation_sitesLabel`、`siteLocation_syntaxSeveral/Notes`、`siteLocation_searchLabel`、`siteLocation_favorites`、`siteLocation_editOwner`、`siteLocation_save`、`siteLocation_cancel`、`siteLocation_error{Capacity,InUse,NoLocation,Pattern,PatternLink,Timezone,TooManySites}`、`siteLocation_explain` | `siteLocation_*` |
| 其它 | `filters_screenTitle`、`tab_filters`（tab 文案 “Sites”，旧名 Filters）、`filters_help` 内 `docs/SITE_FILTERS.md` 链接；草稿恢复（§3.5） | `popup.html:612-1319` |

### 8.4 Settings（`#settingsView`，`popup.html:1363-2140`；`popup/settings.ts:133-203` 回填、`popup/settings-rows.ts`、`popup/locale.ts` 349 行、`popup/accuracy.ts` 332 行、`popup/precision.ts` 427 行、`popup/early-protection.ts`、`popup/debugger-mode.ts`、`popup/locale-suggestions.ts`、`popup/settings-captions.ts`）

| 分组（i18n 标题） | 控件（id / 键） | 说明 |
| --- | --- | --- |
| **What sites see**（`settings_headingSitesSee`） | **Location Accuracy**（`advanced_accuracy`，`#accuracySelect`）：`Realistic`（auto）/`Custom…`（fixed；`advanced_accuracy_meters` 米输入 `#accuracyCustomInput` + `#accuracyCustomSet`，`advanced_accuracy_customHint`）；Pro 锁时提示 `settings_proNote` | 对应 `accuracySetting`；`restoreAccuracyControl` |
| 同上 | **Randomize location** 行（`#randomizeRow`，`randomize_title`，显示当前值 Off / 2 km / 2 km · Hourly）→ 打开 `#randomizeScreen` 子屏：`randomize_headingDistance` + 单选项 `randomize_distance_exact` 与 `randomize_distance_within`×7 档（标签 `randomize_value_*`/`_imperial`，按 `unitsForTimeZone` 切换）、`randomize_headingNewPoint`（`advanced_precisionCadence` 下拉 `never/session/hour/day` → `advanced_precisionCadence_*`、`randomize_value_*`）、`randomize_caption` | 对应 `locationPrecision`/`precisionCadence`；`restorePrecisionControl`、`restorePrecisionCadenceControl`、`resetRandomizeScreen` |
| 同上 | **Preserve location prompts**（`toggle_preserveGeoPrompt`，`preserveGeoPrompt_tooltip`/`preserveGeoPrompt_infoAriaLabel`） | 对应 `preserveGeolocationPrompt`；iOS Pro 锁（`setRowLocked`） |
| 同上 | **Reported Language**（`advanced_locale`，`#localeSelect`）：`advanced_locale_off` / `advanced_locale_match` / `advanced_locale_custom`；custom 时 `#localeCustomInput`（`advanced_locale_customTag`、`advanced_locale_customHint`、`advanced_locale_customSet`、`locale-suggestions.ts` 建议列表）；`advanced_locale_warning`（⚠️ 很多站点会切语言且随每个请求发送）、`advanced_locale_hint` | 对应 `localeSpoofing`；`restoreLocaleControl` |
| 同上（Pro 提示） | `#settingsProNote`（`settings_proNote`：🔒 本节设置是 GeoSpoof Pro 功能） | `applySettingsProNote`、`setRowLocked` |
| **Advanced**（`settings_headingAdvanced`） | Firefox-only **Instant timezone protection**（`#earlyTzRow`/`#earlyTzToggle`，`advanced_earlyTz`、`earlyTz_tooltip`/`earlyTz_infoAriaLabel`）→ 勾选即同步 `permissions.request({permissions:["userScripts"]})`、取消 `remove`；`__FIREFOX__` 编译门 | `early-protection.ts`；`manifest.ts:189-201` |
| 同上 | Chromium-only **Engine-level Spoofing**（`#debuggerModeRow`/`#debuggerModeToggle`，`advanced_debuggerMode`、`debuggerMode_tooltip`/`debuggerMode_infoAriaLabel`）→ 开：立即发 `SET_DEBUGGER_MODE{enabled:true}` 并尽力请求 `webNavigation`；关：发 false 并移除权限；`#debuggerBannerHelp` 帮助条（`debuggerBannerHelp_text/link/closeAria`） | `debugger-mode.ts`；`manifest.ts:372-397` |
| **General**（`settings_headingGeneral`） | **Theme**（`advanced_theme`，`#themeSelect`：`advanced_theme_system/light/dark`）；**Language**（`advanced_language`，`#languageSelect`：首项 `advanced_language_system` + 13 个内名选项，`populateLanguageOptions`）；**Debug Logging**（`#debugLoggingToggle`，`advanced_debugLogging`）；**Verbosity Level**（`#verbositySelector`/`#verbosityLevel`，`advanced_verbosityLevel`，`advanced_verbosity_error/warn/info/debug/trace`，仅 debugLogging 开时显示）；**Buy me a coffee**（`advanced_coffee`，外部链接）；页脚隐私/支持/评价入口（`support_review` 等） | `settings.ts:133-205`；`popup/index.ts:475`；`views.ts` 返回行 `tab_settings`、`tab_settings_ariaLabel` |
| 订阅/推广 upsell | 页脚 `iosPromo_text`（“Change your iPhone's real GPS with GeoSpoof” → App Store）；`vpnPromo_text`/`vpnPromo_tag`（Proton VPN，带 Ad）；`review_modal_*`；`settings_proNote`/`siteLocation_proNote`（Pro 锁提示） | `popup.html:73,544,575,1397,798` |

行样式：`.value-row` 用镜像文本 + 透明覆盖的真实 `<select>`（点击整行开原生菜单，`syncValueRow`/`syncAllValueRows`）；`initSettingsRows` 在捕获阶段拦截锁定控件（`aria-disabled` 而非 `disabled`，保留 Tab 焦点，`role="switch"` 的 checkbox 保持 `checked`/值回滚）；`wireInfoButtons` 处理 ⓘ；`settings-captions.ts` 管理标题说明显隐。

---

## 9. 其它

### 9.1 Badge 与工具栏标题（`src/background/badge.ts` 156 行、`index.ts:429-488`）

| 来源 | 视觉状态 | 条件 | 证据 |
| --- | --- | --- | --- |
| `badge.ts` 范围态三态 | `active` → 绿 `✓` | 总开关开 且该 tab `Effective_Enabled` 为真 | `badge.ts:29-35,70-75` |
| 同上 | `out-of-scope` → 色 `#5b7083`、字 `•` | 总开关开但该 tab 不在范围（allowlist 未命中/denylist 命中/受限 URL） | 同上 |
| 同上 | `master-off` → `gray`、空字 | 总开关关（全 tab） | 同上 |
| `index.ts` 注入检查闹钟 | 橙 `!` | 三次重试（`ALARM_DELAYS = [500, 1500, 3500]` ms）均未检测到注入，或 tab 已关；成功注入则清闹钟并补推设置 + 绿 `✓` | `index.ts:174-219,429-488` |

- 与任务书「badge 三态（✓/!/灰）」的差异：源码实际是 **4 种视觉态**——`badge.ts` 的 `✓`（绿）/`•`（灰蓝，出范围）/空（灰，总关）+ `index.ts` 独立于范围态的橙 `!`（注入失败）；任务书把出范围态与总关态合并成“灰”，并把 `!` 当 badge 态之一。合并时 `✓/!/灰` 的文案沿用 `docs/USER_GUIDE.md:158-163`（“Green ✓ / Orange ! / Gray (empty)”）。
- 每 tab 标题：有站点位置时 `badge_titleSiteLocation`（`"<place> on <host>"`，`message(key,[place,hostname])`），否则 `extensionName`；`applyTabIndicator` 一次解析同时写 badge 与标题（`badge.ts:100-168`）；颜色从不作为唯一信号。移动端无 action badge API（如 Quetta）时特性探测并吞掉 rejection，防“Uncaught (in promise)”洪泛卡死 worker（`badge.ts:37-60`；`index.ts:420-439`）。

### 9.2 测试链接 / 帮助 / 评价

- 页面 footer 三个外链：`support_needHelp` → `https://www.geospoof.com/support`；`testLinks_verify`（“Verify Protection”）→ `https://www.geospoof.com/verify`；`support_review` 按钮开评价弹窗（`review_modal_title/body1/body1_ios/body2/cta/dismiss`），`data-localize-href` 按 UI locale 改写站点路径（`/verify`、`/support` 支持 `en` 裸路径与 `de/es/fr/id/ja/pt-BR/ru/zh-CN/zh-TW`；`nl/sv/vi` 回退英文；`popup/website-links.ts:38-102`）。`docs/USER_GUIDE.md:166-172` 描述的“三条独立测试链接 Geolocation/Timezone/IP Leak”在当前 `popup.html` 已收敛为单条 `Verify Protection`（实测仅有 `testLinks_verify` 一条）。
- `debuggerBannerHelp_link` → `https://geospoof.com/engine-level-spoofing`。

### 9.3 Onboarding（`src/popup/onboarding.ts` 48 行；`popup.html:17`）

- `#onboardingDialog` 原生 `<dialog>` `showModal()`：背景 inert、焦点困在内部、Escape 可关、关闭后焦点归还；**任何关闭方式（Get Started 或 Escape）都算完成**——`close` 事件 → `COMPLETE_ONBOARDING` → `onboardingCompleted:true`，`dismissed` 标记防重开（`onboarding.ts:1-48`；`index.ts:276-280`）。
- 三步文案：`onboarding_title`（Welcome to GeoSpoof! 🌍）；step1 `onboarding_step1_strong/text`（选输入方式：搜城市或手输坐标）；step2 `onboarding_step2_strong/text`（开启 Location Protection）；step3 `onboarding_step3_strong/text`（可选：开 WebRTC Protection 额外隐私）；按钮 `onboarding_button`（Get Started）。
- Safari 上由宿主 App 负责引导，弹窗抑制自家 overlay（`popup/settings.ts:51-56`：`if(!settings.onboardingCompleted && !__SAFARI__) showOnboarding()`）。

### 9.4 多语言（13 种语言 / 314 键；`shared/i18n/locales.ts` 135 行、`popup/i18n.ts` 218 行）

- `_locales/` 13 个目录：`en`、`de`、`es`、`fr`、`id`、`ja`、`nl`、`pt_BR`、`ru`、`sv`、`vi`、`zh_CN`、`zh_TW`；每目录 **314 键**（与 en 全等；`tests/unit/locales.unit.test.ts` 守卫键一致）。`SUPPORTED_UI_LOCALES`（内名：English、Deutsch、Español、Français、Bahasa Indonesia、日本語、Nederlands、Português (Brasil)、Русский、Svenska、Tiếng Việt、简体中文、繁體中文）（`locales.ts:23-37`）。
- `uiLanguage` 空 → 跟随 `browser.i18n`；非空 → 覆盖加载器 `popup/i18n.ts`；`normalizeToSupportedLocale`（区域化优先再基语言回退；中文按 script：`hant`/`zh_HK`/`zh_MO`/`zh_TW` → `zh_TW`，其余 Simplified）、`resolveUiLocale(override, browserTag)` 永远返回受支持码、`toAppleLocaleCode` 映射 Apple 目录（`pt_BR→pt-BR`、`zh_CN→zh-Hans`、`zh_TW→zh-Hant`）（`locales.ts:59-134`）。
- 314 键覆盖统计（按前缀分组，合计 = 314）：`filters_*` 59、`siteLocation_*` 44、`advanced_*` 37、`siteGroups_*` 31、`details_*` 31、`randomize_*` 24、`favorites_*` 8、`onboarding_*` 8、`search_*` 7、`coords_*` 7、`review_*` 6、`vpnSync_*` 6、`tab_*` 5、`location_*` 4、`toggle_*` 4、`settings_*` 4、`vpnPromo_*` 3、`debuggerBannerHelp_*` 3、`heading_*` 2、`warning_*` 2、`support_*` 2、`debuggerMode_*` 2、`earlyTz_*` 2、`status_*` 2、`inputTab_*` 2、`preserveGeoPrompt_*` 2、`testLinks_*` 1、`extensionName` 1、`extensionDescription` 1、`notice_*` 1、`iosPromo_*` 1、`badge_*` 1、`webrtc_*` 1。逐一映射见 §8 各表及 §1–§7 各行「相关 UI 键」列；无键的纯内部字段/模块已标 “—（内部）”。

### 9.5 隐私边界（`PRIVACY_POLICY.md` 23 节；`README.md:109-118` “What This Does NOT Do”）

- **不做**：不改 IP（需 VPN）；默认不改浏览器语言（Reported Language 为 opt-in，且不改变扩展自身 UI 语言）；不绕过服务器侧检测（IP、支付、账户史）；per-site 位置只改页面读到的浏览器信号，不改 IP/账户地区/法定居住地；不追踪浏览历史、不收集遥测、不在外部服务器存数据；不提供取证级反指纹（明确指向 Tor Browser/Mullvad）；`docs/API.md:1195+` 列出 15 条已知限制（worker 矩阵、XSLT 边界、冷启动竞争、跨源 iframe、SharedArrayBuffer 计时、IP 与位置不一致等）。
- **外发请求**（仅用户主动用或必需）：Nominatim 城市搜索/反向（geocoding）；`cdn.geospoof.com/geo-tz/<ver>/` 拉时区边界分片（坐标不上送，但所取分片对应地区）；`cdn.geospoof.com/site-groups/v1/latest.json` 每周（仅在用了 group/list 时；请求不点名组）；list link 直连其主机（无 cookie）；VPN 同步的 IP echo（AWS/Cloudflare/Akamai/ipify）与 geo 服务（geojs/freeipapi/reallyfreegeoip/ipinfo）；`api.json` 之类无；Firefox 自托管版与 GeoSpoof GPS 的更新检查。
- **本机存储**：`browser.storage.local` 存设置、位置名/时区、WebRTC/VPN/Locale 偏好、Filters/per-site/组数据、onboarding；Safari 还经 App Group 与 App 互传设置与 Pro 状态（`PRIVACY_POLICY.md` “Data That Stays on Your Device”）。
- **PRIVACY_POLICY.md 章节**：The Short Version、Who We Are、Data That Stays on Your Device、Services We Run、Third-Party Services Our Products Contact、Purchases and Pro、The Website、Emails You Send Us、Information Apple and the Browser Stores Give Us、Who We Share Data With、International Transfers、Legal Bases for Processing (EEA/UK/Switzerland)、How Long We Keep Data、Your Rights、US State Privacy Rights、Children、Security、Extension Permissions Explained、Why Safari Warns That GeoSpoof Can “Read and Alter Webpages”、What GeoSpoof Doesn't Do、Changes to This Policy、Contact、Source Code。
- 许可：Apache-2.0（v2.2.3 及之前 MIT）；原生 iOS/macOS App、geospoof.com 站点、GeoSpoof GPS 桌面核心为闭源专有，不在本仓库（`README.md:200-214`）。

---

## 10. Safari 专属 / iOS·iPadOS GPS / Pro 付费项 —— 逐项标注「合并版不适用」与原因

> 合并版基线：本仓库 `HEAD a7898ec`，Chrome/Firefox 扩展（README：桌面 Firefox 112+/Android 120+/Chrome 120+），无 Safari App 容器、无 App Store 内购后端、无伴随原生 App、无 `nativeMessaging` 宿主。故以下原版能力在合并版中**不适用**（非“遗漏”，也非“上游没有”），逐项保留在此，防止在差距矩阵中被静默删除。

### 10.1 Safari 专属（`__SAFARI__` / Safari 构建 / Safari App 伴侣）

| # | 能力 | 原版证据 | 合并版不适用原因 |
| --- | --- | --- | --- |
| S1 | Safari 构建：剔除 `privacy`/`proxy`/`idle`，加 `nativeMessaging` + `declarativeNetRequestWithHostAccess`，`background.scripts` + `persistent:false`；无 `browser_specific_settings` | `src/build/manifest.ts:254-346`；`package.json:15` `build:safari` | 合并版是 Chrome/Firefox 扩展且未构建 Safari 目标（无 `.app` 容器、无 `SafariWebExtensionHandler` 可发 `sendNativeMessage`） |
| S2 | App→扩展设置桥：`app-bridge.ts`（638 行）`adoptPendingSettingsFromApp`/`adoptPendingResponse`/`adoptPendingSnapshot` 9 步、`REGION_UPDATE`、`pending.*`、`regionWanted`、`REGION_WANTED_FIELD`、favorites/siteLocations/precisionCadence/accuracy/locale/scope 逐项采用、`max(Date.now(),prev+1)` 时间戳裁决、`lastUpdated` epoch 0 哨兵 | `background/app-bridge.ts:126,196-655`；`docs/API.md:1036-1044,1091-1099` | 合并版没有向扩展写设置的伴随 App，也没有 App Group UserDefaults 通道 |
| S3 | `autoSyncBlocked`（自动后台同步 Pro 门）、`proFeaturesBlocked`（配置 Pro 门）两个应用→扩展字段及 6 个 `computeEffective*` 门 | `settings.ts:283-300`；`scope.ts:501-548`；`resolver.ts:182-190,370+`；`offset.ts:183-206` | 合并版无订阅/权益校验来源，无人设置这两个字段；能力本体在 Chrome/Firefox 原版即免费 |
| S4 | `website-access.ts`（144 行）：向 App 回报 Safari 每站点网站访问同意状态（`permissions.getAll` / `contains`，不读 `<all_urls>` 提问） | `background/website-access.ts:1-40`；`tests/unit/background/` 相关 | 依赖 Safari 的 `permissions` 语义与 App 观察者（SFSafariExtensionManager），合并版无此消费者 |
| S5 | 托管激活握手：`activation-responder.ts`（140 行）、`shared/activation-protocol.ts`，仅 `geospoof.com/activate` 顶层页 `postMessage` 非绑定 nonce 应答 `GEOSPOOF_ACTIVATION_READY`（开发模式允许 `localhost:3000`/`127.0.0.1:3000`），`geospoof://onboarding/safari-complete` | `activation-responder.ts:10-14`；`docs/API.md:599-647` | 该路由只服务 iOS onboarding 页与关闭 Safari 扩展的 IAP 流程；合并版无对应站点/App |
| S6 | Safari 专属的 `storage.session` 生命周期未验证、`modifyHeaders` 不可靠降级为仅 JS 覆盖、Safari 无 proxy watcher/无 `idle`、WebRTC 仅内容脚本层 | `docs/API.md:1106`；`accept-language.ts:29-31,49-53`；`docs/VPN_SYNC.md:133-136` | Safari 引擎差异说明，Chrome/Firefox 不适用这些降级路径 |
| S7 | Safari 权限 FAQ / App Store 商店物料 / Safari 版 `site-groups/safari-forms.json` 标记 | `docs/USER_GUIDE.md:206-234`；`assets/site-groups/safari-forms.json`；`assets/store-listings/` | 合并版不经 App Store 分发，无 Safari 权限提示 |

### 10.2 iOS / iPadOS GPS（设备级定位，非浏览器层）

| # | 能力 | 原版证据 | 合并版不适用原因 |
| --- | --- | --- | --- |
| G1 | **GeoSpoof GPS**：移动 iPhone/iPad **真实系统级 GPS**（全设备 App 生效）；由 Mac 伴生 App 驱动、一次性安全配对、可逆、无越狱；Pro 功能，闭源；部分功能（路线回放、锁屏路线卡）依赖 `push.geospoof.com` 与 Apple 签名购买凭证 | `README.md:149-162,206-212`；`PRIVACY_POLICY.md`（GeoSpoof GPS 段） | 它是**独立的闭源桌面/手机产品**，不在扩展开源仓库内；合并版只是浏览器扩展（MV3），无 iOS 设备端能力、无操作系统级定位权限 |
| G2 | 原生 iOS/macOS App（曾在 `safari/` 目录，MIT 至 2026-09-13；已抽出为专有）+ 站点 `site/`（已抽出） | `README.md:206-212` | 不在本仓库；合并版无原生 App 目标 |
| G3 | 弹窗内推广位 `iosPromo_text`（→ App Store） | `popup.html:527-545`；`_locales/en/messages.json` | 纯 App 推广链接，合并版无 App Store 商品页 |

### 10.3 Pro 付费项（Safari/iOS 侧 gating；Firefox/Chrome 全部免费）

| # | Pro 项（Safari/iOS/macOS） | 原版 gating 证据 | Free 时行为 | 合并版不适用原因 |
| --- | --- | --- | --- | --- |
| P1 | Per-site filtering（Allowlist/Denylist、Filters 全部形态含 `=` 精确、site groups、list from link） | `proFeaturesBlocked` → `computeEffectiveEnabled` 强制 `scopeMode:"all"`；`docs/SITE_FILTERS.md:224-228`；`docs/USER_GUIDE.md:112` | 全站伪装（All sites） | 合并版无订阅/IAP 后端与权益信号，`proFeaturesBlocked` 恒为 false；这些是原版 Firefox/Chrome 的免费能力 |
| P2 | Per-site locations（`siteLocations` 覆盖） | `computeEffectiveSiteLocations` 置空；`docs/API.md:1034`；`siteLocation_proNote` | 所有站点用主位置 | 同上 |
| P3 | Custom accuracy（fixed/range） | `computeEffectiveAccuracySetting` 强制 `{mode:"auto"}`；`resolver.ts:165-190` | Realistic（auto） | 同上 |
| P4 | Randomize location（近似点）+ 换点节奏 cadence | `computeEffectiveLocationPrecision` 强制 `exact`；`offset.ts:183-206`；`docs/USER_GUIDE.md:64` | 精确锚点 | 同上 |
| P5 | Reported Language（match/custom） | `computeEffectiveLocaleSpoofing` 强制 `off`；`resolver.ts:370-380`；`docs/USER_GUIDE.md:182` | 报真实语言 | 同上 |
| P6 | Preserve location prompts | `computeEffectivePreserveGeoPrompt` 强制 false；`scope.ts:501-510`；`popup/settings.ts:120-129` | 静默 granted | 同上 |
| P7 | 自动后台 VPN 同步 | `autoSyncBlocked` 阻断启动自动同步；`docs/VPN_SYNC.md:123-125,166`；`settings.ts:283-290` | 仅手动 Sync | 合并版无 App 权益信号；手动同步在 Chrome/Firefox 免费 |
| P8 | GeoSpoof GPS 设备级定位 / 路线回放 / 锁屏路线卡 | `README.md:149-162`；`PRIVACY_POLICY.md` | 无 | 见 §10.2 G1；且依赖 App Store 购买凭证与推送服务 |
| P9 | Pro 提示 UI | `settings_proNote`、`siteLocation_proNote`、`randomize`/`locale`/`preserveGeoPrompt` 行 `aria-disabled` 锁 + Pro note | 锁住控件显示 Pro 说明 | 合并版无 Pro 订阅体系，这些锁与文案不适用（能力本体按 Firefox/Chrome 免费口径全开） |
| — | iOS/macOS 原生 App 内同款 Randomize/Filters/per-site 编辑器与 App↔Safari 同步 | `docs/API.md:1036-1044,1091-1099`；`docs/USER_GUIDE.md:64,112` | — | 合并版无原生 App |

> 注：原版 Firefox/Chrome 构建中上述 P1–P7 无任何门控代码路径（`__SAFARI__` 为编译期常量，非 Safari 构建整段编译掉）——`docs/API.md:1034`、`resolver.ts:182-188`、`offset.ts:198-205`、`scope.ts:508-512`、`docs/SITE_FILTERS.md:226-228`。因此差距矩阵里这些能力**只能**记“合并版缺失/部分”，不能记“原版仅 Pro”。

### 10.4 引擎专属能力速查（非 Safari 项，供差距矩阵标适用性）

| 能力 | 引擎 | 证据 |
| --- | --- | --- |
| Engine-level `chrome.debugger`/CDP timezone（§5.4） | Chromium only（`debugger`+`webNavigation`） | `manifest.ts:372-397`；`debugger-spoof.ts` |
| `options_ui` 移动 Chromium 选项页入口 | Chromium only | `manifest.ts:398-418` |
| `webRequest.filterResponseData` worker 注入 | Firefox only | `manifest.ts:147-188`；`worker-request-filter.ts` |
| `userScripts` Instant timezone protection | Firefox only（optional-only 权限） | `manifest.ts:189-201`；`bootstrap-register.ts` |
| `webRequest.onBeforeSendHeaders` 改 Accept-Language | Firefox only | `accept-language.ts:14-17,142-197` |
| `privacy.network.webRTCIPHandlingPolicy` 浏览器层 | Firefox/Chromium（Safari 无） | `background/webrtc.ts:1-25` |
| `proxy.settings.onChange` 监听 | Chromium/Firefox 桌面（Android FF/Safari 无） | `docs/VPN_SYNC.md:127-136` |
| XSLT/EXSLT 实际生效 | Gecko（Chromium/WebKit 无 EXSLT） | `xslt-overrides.ts:1-22`；`docs/API.md:1217` |

---

## 11. 统计（穷尽性证明）

### 11.1 模块与行数（`src/` 实测，按 `Get-Content | Measure-Object -Line` 口径）

| 目录 | 文件数 | 行数 | 备注 |
| --- | --- | --- | --- |
| `src/background/` | **29** `.ts` | 11,543 | `index.ts` 785；`messages.ts` 1,183；`vpn-sync.ts` 1,111；`site-groups.ts` 1,069；`worker-request-filter.ts` 1,044；`bootstrap-register.ts` 802；`index.ts`/`settings.ts` 662；`debugger-sessions.ts` 650；`app-bridge.ts` 638；`debugger-spoof.ts` 518；`accept-language.ts` 505；`site-groups-store.ts` 260；`resync-core.ts` 261；`timezone.ts` 252；`precision-cadence.ts` 249；`tabs.ts` 223；`geocoding.ts` 203；`page-payload.ts` 168；`badge.ts` 156；`website-access.ts` 144；`proxy-watcher.ts` 122；`activity-watcher.ts` 93；`site-location-queue.ts` 94；`session-cache.ts` 95；`sender-page-url.ts` 86；`endpoint-cooldown.ts` 80；`webrtc.ts` 59；`restricted-url.ts` 57；`legacy-main-world-cleanup.ts` 44 |
| `src/content/`（顶层 2） | **2** `.ts` | 527 | `index.ts` 387（隔离世界中继）；`activation-responder.ts` 140 |
| `src/content/injected/` | **27** `.ts` | 9,511 | `iframe-patching.ts` 1,100；`geolocation.ts` 1,020；`worker-patching.ts` 923；`worker-relay.ts` 602；`function-masking.ts` 604；`locale-overrides.ts` 512；`timezone-overrides.ts` 312；`timezone-helpers.ts` 436；`date-setters.ts` 494；`date-formatting.ts` 376；`date-getters.ts` 296；`date-constructor.ts` 291；`document-overrides.ts` 324；`webrtc.ts` 316；`xslt-overrides.ts` 161；`temporal.ts` 147；`dom-insertion.ts` 173；`error-report-sanitizer.ts` 168；`settings-listener.ts` 165；`permissions.ts` 180；`state.ts` 287；`bootstrap.ts` 114；`index.ts` 234；`worker-data-url.ts` 91；`safe-random.ts` 53；`types.ts` 102；`locale-helpers.ts` 30 |
| `src/popup/` | **34** `.ts` | 9,890 | `site-locations.ts` 1,629；`scope.ts` 771；`favorites.ts` 660；`entry-add-control.ts` 611；`index.ts` 600；`site-groups.ts` 522；`precision.ts` 427；`ui.ts` 416（474 行含空行）；`this-site.ts` 383；`this-site-card.ts` 351；`locale.ts` 349；`settings.ts` 334；`accuracy.ts` 332；`drafts.ts` 305；`filters-nav.ts` 242；`site-row.ts` 221；`i18n.ts` 218；`entry-suggestions.ts` 190；`settings-rows.ts` 144；`debugger-mode.ts` 140；`settings-captions.ts` 139；`views.ts` 126；`coord-paste.ts` 123；`locale-suggestions.ts` 113；`website-links.ts` 113；`early-protection.ts` 105；`vpn-sync.ts` 91；`search.ts` 54；`filters-action.ts` 42；`onboarding.ts` 41；`announce.ts` 33；`active-tab.ts` 27；`card-undo.ts` 19；`reload-hint.ts` 19 |
| `src/shared/` | **33** `.ts` + 1 `.json` | 7,317 | 顶层 5（`activation-protocol` 54、`native-offset-precision` 168、`settings-revision` 24、`worker-payload` 1,223、`geo-tz-data.json`）+ `accuracy/{device-class,resolver}` 82/190 + `i18n/locales` 135 + `locale/{country-locale 282,resolver 405,zone-country 554}` + `precision/{cadence 100,distances 101,offset 185}` + `site-groups/{availability 25,catalog 220,featured 44,list-formats 152,matcher 148,tokens 135}` + `types/{location 28,manifest 43,messages 494,settings 408,tr46.d.ts 41}` + `utils/{coordinates 268,debug-logger 87,filter-entries 231,idn 54,safe-time 35,scope 639,site-locations 807,type-guards 100,url-pattern-provider 55}` |
| `src/build/` | **1** `.ts` | 451 | `manifest.ts` |
| `src/types/` | 3 `.d.ts` | — | `chrome-debugger.d.ts`、`temporal.d.ts`、`vite-env.d.ts` |
| **合计** | **130 文件（126 `.ts` + 1 `.json` + 3 `.d.ts`）** | **39,450 行（`.ts`+`.json`，不含 `.d.ts`）** | 口径：`src/**/*.{ts,json}` |

> 任务书写的「background 31 / content+injected 28 / popup 40+ / shared」与实测 29 / 29（2+27）/ 34（+2 静态资源）/ 34（33 ts + 1 json）的差异见 §0：请以本节实测为准，不要沿用估算值。

### 11.2 i18n 键覆盖

| 维度 | 值 |
| --- | --- |
| `_locales/en/messages.json` 顶层键 | **314**（实测 `ConvertFrom-Json` 后 `PSObject.Properties.Name.Count`） |
| 语言目录 | **13**（`de en es fr id ja nl pt_BR ru sv vi zh_CN zh_TW`），每目录 314 键，键集合一致 |
| 覆盖情况 | **314 / 314**：每个键都出现在本文件的某个「相关 UI 键」列或 §8/§9 的视图/功能表中（前缀分组 33 组求和 = 314，见 §9.4）；无 UI 键的后台内部项已显式标「—（内部）」 |
| 无独立界面键的能力 | 后台内部：`revision`/`lastUpdated`/`version`/`accuracySeed`/`precisionSeed`；引擎专属开关有键（`advanced_earlyTz`、`advanced_debuggerMode`） |

### 11.3 其它计数

| 项 | 数量 | 证据 |
| --- | --- | --- |
| MessageType | 34 个声明（`shared/types/messages.ts:17-51`）；`background/messages.ts` switch 32 个 case | 见 §0 |
| Site group 目录 list | **1,555**（含热门 22 置顶） | `assets/site-groups/catalog.json`；`featured.ts:28-51` |
| 必需权限（共享） | 6：storage、privacy、proxy、scripting、alarms、idle；host_permissions 1：`<all_urls>` | `manifest.ts:120-121` |
| 浏览器目标 | 3：firefox、chromium、safari | `manifest.ts:9` |
| 外部服务端点 | IP echo 4 + geo 4 + Nominatim 2 + CDN 指针 1 + cdn geo-tz（版本化）+ geospoof.com(/verify,/support,/vpn,/engine-level-spoofing,/activate) + App Store | §4、§7、§9.2、§10 |
| 默认精度/数值常量 | `MAX_FAVORITES 50`、`MAX_SITE_LOCATIONS 50`、`MAX_PATTERNS_PER_SITE_LOCATION 10`、`DEFAULT_ACCURACY_M 45`、`ACCURACY_GRID_DP 1`、`MIN/MAX_PRECISION_RADIUS_M 50/50000`、精度域 `[1,10000]`、`RANDOMIZE_DISTANCES_M` 7 档 100–10000 m、`ENDPOINT_COOLDOWN_MS 60000`、`RESYNC_DEBOUNCE_MS 1500`、`MIN_CHECK_INTERVAL_MS 10000`、`SWITCH_SETTLE_MS 2500`、`RATE_LIMIT_BACKOFF_MS 60000`、`IP_GEO_CACHE_TTL 30d`、`REQUEST_TIMEOUT 10000`、`GEO_TIMEOUT 5000`、`GEO_MAX_RETRIES 2`、`MIN_REQUEST_INTERVAL 2000`、`SITE_GROUPS_REFRESH_PERIOD_MINUTES 10080`、`MAX_LINK_BYTES 10MB`、`MAX_LIST_ENTRIES 250000`、`MAX_SITE_GROUP_CHARS 5000000`、`MAX_DATA_URL 2000000`、`FIREFOX_HELD_WORKER_CAP 8`、`SETTINGS_WAIT_TIMEOUT 3000`、`NOW_THRESHOLD_MS 10000`、`OVERDUE_GRACE_MS 120000` | §1.3、§4、§5.3、§6 |
| 测试文件 | `tests/**/*.ts` 234 个 / 63,008 行（`tests/unit` 含 background/content/popup/shared/scripts；`tests/property` 37 个属性测试；`tests/integration` 7 个；`tests/e2e` 4 个 Playwright spec；`tests/safari` 4 个；fixtures/helpers 若干） | `tests/` |
| 文档 | 9 篇 docs + README + PRIVACY_POLICY（约 350 KB 文档） | `docs/`、`README.md`、`PRIVACY_POLICY.md` |

---

## 12. 与任务书的偏差 / 待核项（审计诚实声明）

1. **模块数偏差**：任务书写 background 31 / content+injected 28 / popup 40+ / shared 未给数；实测 **29 / 29（2+27）/ 34 / 34（33 ts + 1 json）**，另 build 1 + types 3 d.ts。popup 的 DOM/CSS 在 `assets/popup.html`/`popup.css`，不在 `src/popup`。
2. **Settings 字段数**：任务书「约 40 个」点名的 29 个顶层字段全部逐项在 §1.1；展开嵌套后共 58 个命名叶子字段（Location 3、Timezone 4、LocationName 3、Favorite 7、SiteLocation 8、AccuracySetting 4、LocationPrecision 2、LocaleSpoofing 2 + 顶层 29，其中 4 个与顶层复合名重复计一次）。
3. **Badge**：任务书写「三态（✓/!/灰）」；实测 `badge.ts` 三态为 `✓`（绿）/`•`（灰蓝出范围）/空（灰总关），橙 `!` 是 `index.ts` 注入检查闹钟路径的独立叠加态（共 4 种视觉）。合并实现时建议至少保留 `✓ / ! / 灰` 三种用户可辨状态并补出范围态（`•` 或等效）。
4. **测试链接**：任务书/USER_GUIDE 提到 Geolocation/Timezone/IP Leak 三条测试链接；当前源码 `popup.html` 只有一条 `testLinks_verify` → `geospoof.com/verify`（外加 support / review / 推广链接），没有三条独立链接。
5. **`docs/SITE_FILTERS.md:139` “约 1,500 个”**：实测目录 **1,555** 个 list。
6. **`docs/API.md` 的旧计数**（如 `GeolocationPosition` 的 `altitude: null` 等是文档示例）与源码注释有少量历史残留（如 `state.ts` `componentsViaShortOffset`、`vpn-sync.ts` 注释日期）；以源码当前实现与本审计为准。
7. **`docs/API.md:599` 的 activation 协议版本为 1**，而 `shared/activation-protocol.ts:7` `ACTIVATION_PROTOCOL_VERSION = 2`，事件名带 `:v2`（`activation-protocol.ts:20-21`）；文档滞后于源码（Safari 专属，合并版不适用）。
8. **任务书范围中“每站点位置编辑器（popup/site-locations.ts 1,629 行）”**：已审，见 §7/§8.3；`site-groups` 数据为实测 1,555 而不是 ±1500 估算。
9. **未运行任何构建/测试**：本审计为只读静态源码盘点；`node_modules` 未安装，没有执行 `npm test` / `npm run build:*`。计数均为源码静态统计（行数按 PowerShell `Measure-Object -Line`）。所有能力结论来自源码、注释、`docs/*.md` 与 `tests/` 的存在性证据，不声称运行通过。
