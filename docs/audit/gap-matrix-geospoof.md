# GeoSpoof 域差距矩阵（原版 v2.3.0 vs 合并版 HEAD a7898ec）

> **范围**：仅 GeoSpoof 域（位置与时区、信号伪装、站点作用范围、VPN 同步、精度与随机化、搜索与收藏、每站点位置、界面与状态、不适用清单）。**ZeroOmega 域见 `docs/audit/gap-matrix-zeroomega.md`（T6）**，本文件不重复。
> **输入**：`docs/audit/geospoof.md`（T2 上游审计，v2.3.0）、`docs/audit/fork-inventory.md`（T3 合并版盘点）。
> **基线**：合并版 `HEAD a7898ec76bc1bbd19c8abadec75637c5bf7d5350`；上游参考源码 `geospoof-main` v2.3.0（Apache-2.0，MV3）。
> **规模（口径 G1，以 T2 实测为准）**：`src/` **130 文件 / 39,450 行**；模块 **background 29**、**content+injected 29**（2+27）、**popup 34**、**shared 33 + 1 json**；`build` 1、`types` 3 `.d.ts`。任务书原写 31/28/40+ 为估算，不沿用。
> **证据级别（口径 G15）**：T2 与 T3 均为**静态源码审计**——合并版 `node_modules` 未安装、`dist-chrome/` 不存在，`npm test` / `build:chrome` / `verify:chrome` / `tools/e2e/*` **均未运行**。凡涉及运行时行为的结论一律为**静态证据**，不等于已实测。
>
> 状态取值：**已有** / **部分** / **缺失** / **不适用**。
> 工作量：**S**（≤0.5 天）/ **M**（1–3 天）/ **L**（≥4 天，新模块或需新权限/外部服务）。
> 风险标记：`🔒权限`（需新增 manifest 权限）、`🌐联网`（需外部服务）、`⚠️回归`（触及既有通过路径）、`📐规范`（需按平台语义精确实现）、`🧪验证`（测试覆盖不足）、`🖥️引擎`（引擎专属）。

## 0. 判定口径（G1–G15 落地声明）

| 口径 | 内容 | 本矩阵落点 |
|---|---|---|
| **G1** | 规模以 T2 实测为准（130 文件 / 39,450 行；29/29/34/34） | 见上方「规模」行；不沿用任务书估算 |
| **G2** | **「Pro 付费」不得记成「原版仅 Pro」**。P1–P9 只在 `__SAFARI__` 编译门内生效，Chrome/Firefox 上原本免费 | 「每站点位置」「随机化」「Filters」等在 Chrome 侧判「原版免费可用 / 合并版部分或缺失」（§3、§5、§6）；**不写**「原版需付费」。S1–S7、G1–G3 判「不适用」并给理由（§8） |
| **G3** | site groups 实测 **1,555** 个 v2fly list（非「约 1500」）；i18n en **314 键**，13 目录各 314，覆盖 314/314 | §3.4 与 §7.5 逐条落数 |
| **G4** | WebRTC **双层**：浏览器 `privacy.network.webRTCIPHandlingPolicy` + `RTCPeerConnection` 包装（relay + 空 iceServers）+ `getStats()` 剥离 local-candidate 地址。合并版只有固定 relay 的简化版 | §2.2 拆 3 行（浏览器层 / 构造包装 / getStats），标「部分」并给补齐落点 |
| **G5** | Accept-Language 按引擎差异化质量值：Gecko `1−i/n`（`fr-FR,fr;q=0.5`）／Blink 0.1 步进（`en-US,en;q=0.9`）／WebKit 单条无 q。合并版固定 `locale,primary;q=0.9` | §2.1-⑤ 标「部分」，落点写引擎分支 |
| **G6** | Reported Language 覆盖面含 `toLocale*` 家族（Date/Number/BigInt/Array）、`localeCompare`、大小写转换 | §2.1 拆 8 行逐项列出，缺失给落点 |
| **G7** | Date 边界：上游覆盖构造 + 静态 + 8 getter + 6 setter + 6 格式化，**不覆盖** `setUTC*`/UTC 面。合并版 `Date.parse` 与 `Temporal.Now.instant` 仅登记无效果 → 标「部分」，**不因上游也不覆盖 UTC 面就判「已有」** | §1.3 逐行；§1.4-①（Date.parse）、§1.6-①（Temporal） |
| **G8** | 站点优先级 **6 级**（typed > labels > hostKind > scheme > port；组按条目数少者胜）。合并版是按 pattern 长度 + 精确地址加权的简化启发式 | §3.7 标「部分」，落点写显式优先级比较器 |
| **G9** | VPN 同步参数不得简化（4 IP echo failover、4 geo 服务 Promise.any、30 天缓存 + session + lastSyncedIp、单飞 + Abort、端点 60s 冷却、resync 闸门 debounce 1.5s / floor 10s / switch-settle 2.5s / breaker 60s、proxy + activity 双 watcher、时区三级 hint、三路径、4 错误码） | §4 逐 12 行展开；全部「缺失」，工作量 **L** |
| **G10** | 随机化细节不得简化（7 档 100m–10km、圆盘均匀采样、独立 precisionSeed、xmur3+mulberry32、cadence 四档 phase+bucket+precision-rollover、OVERDUE_GRACE 120s、公制/英制按 US/LR/MM） | §5 逐 9 行展开；全部「缺失」 |
| **G11** | badge **4 个视觉态**：`✓` 绿（生效）/ `•` 灰蓝（出范围）/ 空灰（总关）/ 橙 `!`（注入失败） | §7.2 拆 4 行 + 1 行「4 态 vs 现状」差异 |
| **G12** | 测试链接以源码为准：**只有 1 条** `testLinks_verify` → `geospoof.com/verify`，不是 USER_GUIDE 说的 3 条 | §7.3 明确写 1 条，并标注文档与源码分歧 |
| **G13** | 常量与上限必须进矩阵作验收依据 | §6.3 逐 7 个常量成行 |
| **G14** | 引擎专属按 T2 §10.4 归类，不混入通用功能：Chromium（debugger / options_ui）、Firefox（filterResponseData / userScripts / webRequest）、Gecko XSLT。合并版只做 Chrome | §8.3 归类表；Firefox 专属判「不适用 + 原因」；Chrome 可做的 debugger 模式判「缺失 + 需新权限」 |
| **G15** | 证据级别：T2/T3 均静态审计 | 全文头部声明；运行时相关行在「风险」列标 `🧪验证` |

---

## 1. 位置与时区

> 合并版实现：`ui/geospoof-content.js`（隔离世界，`document_start`，`all_frames: false`）+ `ui/geospoof-page.js`（主世界，经 `web_accessible_resources` 注入）。上游对应 `src/content/injected/*`（27 个 `.ts` / 9,511 行）。T3 实测合并版注入面 **38 项**（36 有效 + 2 占位）。

### 1.1 Geolocation（上游 `geolocation.ts` 1,020 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.1.1 | `getCurrentPosition` 返回伪坐标 | **部分** | `geospoof-page.js:117` `def(geo,'getCurrentPosition',getPos)`；返回 `{coords:{latitude,longitude,accuracy,altitude:null,altitudeAccuracy:null,heading:null,speed:null},timestamp}` | 上游差异：①装在 `Geolocation.prototype` 而非实例（`docs/API.md:29-43`）②WebIDL `this`/参数校验 + 非法调用委托原生抛 `TypeError`（`docs/API.md:45-51`）③延迟 10–50 ms（合并版固定 `setTimeout 0`）④`maximumAge` 缓存命中亚毫秒。补齐：改为 `Geolocation.prototype` 打补丁 + 加 `geoArgsValid` 等价校验 + 随机延迟 | **M** | 📐规范（`this` 校验与 `TypeError` 文案需与引擎一致）／🧪验证（`spoof-flow` 只测坐标值） |
| 1.1.2 | `watchPosition` / `clearWatch` | **部分** | `geospoof-page.js:118-119`；`setInterval 1000ms` 重发，`watchSeq` 自增 id | 上游：首回调 10–50 ms，之后 **1–2 s** 随机间隔模拟静止设备；`clearWatch` 校验 brand。补齐：改随机 1–2s + 首回调延迟 + brand 校验 | **S** | — |
| 1.1.3 | `GeolocationPosition` / `Coordinates` 对象保真（零自有属性、WeakMap 槽） | **缺失** | 合并版返回**普通对象字面量**（`makePos()`），`Object.getOwnPropertyNames` 会暴露 `coords`/`timestamp` | 上游用 `Object.create` + WeakMap 槽，自有属性名 `[]`，8 个坐标访问器 + `coords`/`timestamp` 访问器（`docs/API.md:33,40-41`）。补齐：`installCoordinateAccessors` + `installPositionAccessors` 等价实现 | **M** | 📐规范（反指纹核心项） |
| 1.1.4 | `Position.toJSON` / `Coordinates.toJSON` 键序按引擎原生 | **缺失** | 合并版无 `toJSON` 覆盖，依赖普通对象默认序列化 | 上游按 Blink/Gecko/WebKit 三套键序分别实现（`docs/API.md:53-70`）：Blink `Coords`: `accuracy,latitude,longitude,...`；Gecko `Coords`: `latitude,longitude,altitude,...`。补齐：`buildCoordsJSON`/`buildPositionToJSON` + UA 分支 | **M** | 📐规范 |
| 1.1.5 | 坐标精度填充（≥6 位小数，模拟 GPS） | **缺失** | 合并版直出 `lat`/`lng` 原值 | 上游 `getPaddedCoords` + `padCoordinate`（`docs/API.md:342`）。补齐：注入层对 `coords.latitude/longitude` 做 `toFixed(6)` 语义的数值填充 | **S** | — |
| 1.1.6 | `preserveGeolocationPrompt`（先走原生权限弹窗，授权后才替换） | **缺失** | 合并版恒静默 `granted`（`geospoof-page.js:123-142`），无该设置项 | 上游 `settings.ts:210-220`：true 时先调原生 API 触发提示，仅授权后替换；拒绝则透传真实错误；`permissions.query` 报真实状态。补齐：`#pane-location` 加开关 + 注入层分支 | **M** | 📐规范（权限语义） |

### 1.2 `permissions.query`（上游 `permissions.ts` 180 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.2.1 | `{name:'geolocation'}` 返回 `state:'granted'` | **部分** | `geospoof-page.js:127-141` 返回 `Promise.resolve({name, state:'granted', onchange:null, addEventListener, removeEventListener, dispatchEvent})` | 上游返回**原型链挂接的真 `PermissionStatus`**（`docs/API.md:71-78` `createSpoofedPermissionStatus`），而非字面量对象；合并版对象无 `PermissionStatus.prototype` 链，`instanceof` 会失败。补齐：`Object.create(PermissionStatus.prototype)` + 定义 `state` getter | **S** | 📐规范 |
| 1.2.2 | 其他 `name` 透传原生 | **已有** | `geospoof-page.js:139` `return nativeQuery(descriptor)` | — | — | — |
| 1.2.3 | `preserveGeolocationPrompt` 时回报真实权限态 | **缺失** | 同 1.1.6（无该设置） | 随 1.1.6：true 时 `permissions.query` 走原生不覆盖 | **S**（含在 1.1.6） | — |

### 1.3 Date（上游 4 文件：constructor 291 / getters 296 / setters 494 / formatting 376 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.3.1 | `Date` 构造器替换（`new Date()` 无参透传、多参按偏移差调 epoch、显式时区透传） | **缺失** | 合并版**未替换 `Date` 构造器**，只改 `Date.prototype` 方法（`geospoof-page.js:146-219`） | 上游 `installDateConstructorOn`：`new.target` 保真（`Reflect.construct(Original, args, new.target)`），`Date(y,m,d,…)` 多参按偏移差调 epoch，`Date.prototype.constructor` 重指。补齐：`Date` 全局替换 + `new.target` 保真 | **M** | 📐规范（`class X extends Date {}` 必须仍工作） |
| 1.3.2 | `Date.parse` 按伪时区调整 | **部分**（口径 G7） | `geospoof-page.js:211-218`：**函数体只把原生结果原样返回**，无任何纠偏——仅登记为「已覆盖」 | 上游 `date-constructor.ts` 对无时区后缀串按偏移差调整。补齐：`nativeParse` 结果 + 偏移差（仅对无显式偏移的串）；同时补 `spoof-flow` 一条 `Date.parse('2024-01-01T00:00:00')` 断言 | **S** | ⚠️回归（改 `Date.parse` 会影响 `new Date(string)` 路径）／🧪验证 |
| 1.3.3 | `Date.now` / `Date.UTC` 行为透传但登记 `toString` 掩码 | **部分** | 合并版未动 `Date.now`/`Date.UTC`，但 `toString` 掩码只覆盖 `def()` 登记过的函数（`geospoof-page.js:36-48`），这两个未登记 | 上游登记为「透传但掩码」。补齐：`def(Date,'now',原生)` 使其进入 `masked` 表 | **S** | — |
| 1.3.4 | `getTimezoneOffset` 返回 `-off*60` | **已有** | `geospoof-page.js:160-162` | — | — | 静态证据：`spoof-flow` 断言 `-540` 对应 `+9` |
| 1.3.5 | 本地 getter 8 项（`getFullYear/getMonth/getDate/getDay/getHours/getMinutes/getSeconds/getMilliseconds`） | **已有** | `geospoof-page.js:172-179`（`localGet` 统一实现） | — | — | — |
| 1.3.6 | `getYear`（`getFullYear()-1900`） | **已有** | `geospoof-page.js:181-183` | — | — | — |
| 1.3.7 | 本地 setter 6 项（`setHours/setMinutes/setSeconds/setDate/setMonth/setFullYear`） | **部分** | `geospoof-page.js:201-207` 覆盖 **7** 项（含 `setMilliseconds`，上游不覆盖该项） | 上游明确**不覆盖** `setMilliseconds`（`docs/API.md:113-124`）；合并版多覆盖一项属**偏离**（可能导致与上游行为差异）。补齐：移除 `setMilliseconds` 覆盖以对齐，或在矩阵标注「合并版超集，需决策是否保留」 | **S** | ⚠️回归（移除后依赖该项的页面行为变化） |
| 1.3.8 | 格式化 6 项（`toString/toDateString/toTimeString/toLocaleString/toLocaleDateString/toLocaleTimeString`） | **缺失** | 合并版**未覆盖任何 Date 格式化方法**；`toString` 会输出真实时区名 | 上游 `date-formatting.ts`：伪时区名与偏移（整分钟向零截断）+ `toLocale*` 注入 `timeZone`。补齐：6 个方法覆盖 + `Intl` 复用 | **M** | 📐规范 |
| 1.3.9 | 不覆盖 `setUTC*`（7 项）/ `getUTC*`（8 项）/ `toISOString` / `toJSON` | **已有**（对齐） | 合并版同样未覆盖 | — | — | 口径 G7：这是**上游与合并版一致的边界**，不作为缺口 |

### 1.4 Sub-minute 历史偏移（上游 `native-offset-precision.ts` 168 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.4.1 | 1888 年前 LMT 秒级偏移（如东京 `+9:18:59`） | **缺失** | 合并版 `getTimezoneOffset` 固定返回 `-off*60`（整分钟），无法表达秒级 | 上游行为探针 `nativeFractionalOffset`（`OFFSET_PROBE_EPOCH_MS=-5364619200000`），按引擎决定保留/丢弃秒：Firefox 保留、Safari 截断、Chromium UA ≥156 保留（`docs/API.md:126-151`）。补齐：探针 + 引擎分支 | **M** | 🖥️引擎／🧪验证（需真实浏览器探测） |
| 1.4.2 | `toString` 族对秒的处理（整分钟截断） | **缺失** | 见 1.3.8（格式化未覆盖） | 随 1.3.8：`toString` 打印时对秒做整分钟截断 | **S**（含在 1.3.8） | — |

### 1.5 Intl（上游 9 构造器 + resolvedOptions + `new.target`）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.5.1 | `Intl.DateTimeFormat` 注入伪时区（`opts.timeZone`） | **已有** | `geospoof-page.js:282` `wrapIntlCtor('DateTimeFormat', true)`；Proxy `construct`/`apply` 均走 `build` | — | — | 静态证据：`spoof-flow` 断言 `Etc/GMT-9` 且**实际格式化**为 09 时 |
| 1.5.2 | `resolvedOptions()` 返回伪 `timeZone` / `locale` | **部分** | `geospoof-page.js:230-247` `patchResolved` 在实例上定义 `resolvedOptions` | 上游用「实例真用伪 tag 构造 → 原生 `resolvedOptions` 即报伪 tag」，再 `patchResolvedOptions` 修正 `Collator`/`PluralRules` 服务端截断（`docs/API.md:151`）。合并版靠**事后改属性**，若页面先取 `resolvedOptions` 引用再调用会绕过。补齐：改为「真用伪 tag 构造」+ 保留原生函数引用 | **M** | 📐规范 |
| 1.5.3 | 其余 8 构造器（`NumberFormat`/`Collator`/`RelativeTimeFormat`/`ListFormat`/`PluralRules`/`DisplayNames`/`Segmenter`/`DurationFormat`） | **部分** | `geospoof-page.js:283-286` 覆盖 **7** 个（缺 `DurationFormat`） | 上游 `INTL_CONSTRUCTORS` 含 `DurationFormat`（feature-detect，`locale-overrides.ts:282-291`）。补齐：加入 `DurationFormat`（若存在） | **S** | — |
| 1.5.4 | `new.target` 保真（`Reflect.construct` + `mirrorConstructorShape`） | **缺失** | 合并版 Proxy 的 `construct` 直接 `new Native(...)`，**丢弃 `new.target`**；`Intl.PluralRules` 等子类化会失败 | 上游 2.1.0 修复 GitHub #67/#68：用 `installConstructorOverride` + `mirrorConstructorShape`（`docs/API.md:163-165,209-214`）。补齐：`Reflect.construct(Native, args, newTarget)` + 保留 statics/`prototype.constructor` | **M** | 📐规范（`new Intl.PluralRules()` 若抛错即为回归） |
| 1.5.5 | `Intl.*.supportedLocalesOf` 透传 | **部分** | Proxy `get` 对函数 `bind(target)`（`geospoof-page.js:272-276`） | 上游要求 enumerable 形状与原生一致（F2 修复）。补齐：`mirrorConstructorShape` 统一处理 | **S**（含在 1.5.4） | — |

### 1.6 Temporal（上游 `temporal.ts` 147 行，feature-detected）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.6.1 | `Temporal.Now.instant` 伪装 | **部分**（口径 G7 占位） | `geospoof-page.js:320-332`：仅重新绑定为原生调用，`fixedNow` 计算后 `void` 丢弃——**无任何伪装效果** | 上游覆盖 `Now.timeZoneId`/`plainDateTimeISO`/`plainDateISO`/`plainTimeISO`/`zonedDateTimeISO`（`docs/API.md:167-178`）。补齐：5 个方法按伪时区实现 | **M** | 📐规范／🧪验证 |
| 1.6.2 | `Temporal.Now.timeZoneId` / `plainDateTimeISO` / `plainDateISO` / `plainTimeISO` / `zonedDateTimeISO` | **缺失** | 未覆盖（仅 `instant` 占位） | 随 1.6.1：5 个方法 + 显式时区参数时透传 | **S**（含在 1.6.1） | — |
| 1.6.3 | `Temporal.ZonedDateTime.prototype.offsetNanoseconds` / `offset` 透传 + 掩码 | **缺失** | 未覆盖 | 上游 `installScrubbedAccessor` 包裹（`temporal.ts:125-148`）。补齐：访问器包装 + `toString` 掩码登记 | **S** | — |

### 1.7 XSLT / EXSLT（上游 `xslt-overrides.ts` 161 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.7.1 | `XSLTProcessor.prototype.transformToFragment` / `transformToDocument` 结果文本改写 | **缺失** | 合并版未覆盖 XSLT | 上游遍历结果文本节点，把带偏移 ISO datetime 且距当前 `NOW_THRESHOLD_MS = 10_000` 内的值改写为伪时区（`docs/API.md:1217`）。补齐：2 个方法包装 + `ISO_DATETIME` 正则（只匹配带 `Z\|[+-]HH:MM`） | **M** | 🖥️引擎（**仅 Gecko 有 EXSLT**；Chrome 无 EXSLT，包装后为无害透传——口径 G14 判「不适用 + 原因」） |

### 1.8 `document.lastModified`（上游 `document-overrides.ts` 324 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.8.1 | `Document.prototype.lastModified` getter 按伪时区重排 | **缺失** | 合并版未覆盖 | 上游把原生 `MM/DD/YYYY HH:MM:SS` 按真实系统区反解 epoch，再用伪时区 `Intl` 重排；一处补丁覆盖 `document.lastModified` / `DOMParser` / `parseHTMLUnsafe` / `iframe.contentDocument`（`docs/API.md:203-207`）。补齐：`Document.prototype` getter 覆盖 + 4 条路径验证 | **M** | 📐规范 |
| 1.8.2 | Chromium 专项：OS 区 vs 引擎区偏差探测（`emulatedOsOffset`） | **缺失** | 无 | 上游每 realm 用空白文档 `lastModified` 反推 OS 偏移，与引擎偏移不同则按 OS 偏移解析（`document-overrides.ts:1-36`）。补齐：探测 + 分支 | **M** | 🖥️引擎／🧪验证 |

### 1.9 iframe 补丁与 DOM 插入包装

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.9.1 | **iframe 内注入**（`all_frames`） | **部分** | `manifest-chrome.json:57-68` `all_frames: false`——**iframe 内完全不注入** | 上游两条 content script 均 `all_frames: true`，且 `iframe-patching.ts` 1,100 行额外做 `contentWindow`/`contentDocument` 访问器包装 + 任意深度级联。补齐（最小）：`all_frames: true` + `match_about_blank: true`；补齐（完整）：访问器包装 + `adoptOverridesInto` | **S**（最小）/ **L**（完整） | ⚠️回归（`all_frames:true` 会让每个 iframe 都跑 content script，性能与 `spoof-flow` 断言需复测）／📐规范 |
| 1.9.2 | DOM 插入包装（9 个入口 + `MutationObserver`） | **缺失** | 无 | 上游 `dom-insertion.ts`：`appendChild`/`insertBefore`/`replaceChild`/`append`/`prepend`/`replaceWith`/`insertAdjacentElement`/`insertAdjacentHTML`/`innerHTML` setter + `MutationObserver` 兜底（`docs/API.md:235-249`）。补齐：9 个入口 + observer | **L** | 📐规范／⚠️回归（`innerHTML` setter 包装影响面大） |
| 1.9.3 | 跨源 frame 自检（`isCrossOriginFrame` 跳过 iframe/DOM/Worker 补丁） | **缺失** | 合并版无该判断（因 `all_frames:false` 根本不在 frame 内运行） | 上游用 `window.top.location` 是否抛 `SecurityError` 判定；跨源 frame 跳过部分补丁以避免反篡改检测（`injected/index.ts:179-223`）。补齐：随 1.9.1 一起加 | **S**（含在 1.9.1） | 📐规范 |
| 1.9.4 | 注入幂等 | **已有** | `geospoof-content.js:98,111,116`：`data-zeroomega-geo-injected` 属性 + `hasAttribute` 双保险 | — | — | 静态证据 |

### 1.10 启动时序与冷启动

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 1.10.1 | 注入模块初始化顺序（19 步：settings-listener → masking → state → Date → Geo → … → Worker → WebRTC → XSLT） | **部分** | 合并版单文件顺序：`toString` 掩码 → Geolocation → permissions → Date → Intl → navigator → Temporal → Worker → WebRTC（`geospoof-page.js` 自上而下） | 上游顺序保证「掩码先于任何行为覆盖」（`injected/index.ts:90-258`）；合并版顺序基本一致但缺 error sanitizer 位次。补齐：按上游顺序重排 + 补 error sanitizer 位 | **S** | ⚠️回归 |
| 1.10.2 | Firefox「Instant timezone protection」（`userScripts` 早注入） | **不适用** | 合并版无 `userScripts` 权限与 `bootstrap-register.ts` | — | — | 口径 G14：Firefox 专属（`manifest.ts:189-201`）；合并版只做 Chrome |
| 1.10.3 | 注入侧等待设置上限 `SETTINGS_WAIT_TIMEOUT = 3000` | **部分** | 合并版读 `chrome.storage.local`（`geospoof-content.js:149-159`），无显式超时；失败则回退 `sendMessage`，再失败则静默不注入 | 上游 3000ms 超时后放弃注入（`injected/state.ts:39`）。补齐：加超时 + 失败埋点 | **S** | — |
| 1.10.4 | 修订号防旧覆盖（`revision` 严格递增） | **缺失** | 合并版 `geoSpoof`/`signalSpoof` 直接整对象写 `chrome.storage.local`，无 `revision` | 上游 `nextSettingsRevision` = `max(Date.now(), prev+1)`（`shared/settings-revision.ts:9`）。补齐：加 `revision` 字段 + 写入前比较 | **M** | ⚠️回归（触及 `setGeoSpoofConfig`/`setSignalSpoofConfig` 与 `storage.onChanged` 监听） |

---

## 2. 信号伪装

> 合并版实现：`geospoof-page.js`（`localeEnabled` 分支）+ `background.coffee:458-506`（`Accept-Language` 走 `declarativeNetRequest`）。上游对应 `locale-overrides.ts` 545 行、`resolver.ts` 405 行、`accept-language.ts` 505 行、`webrtc.ts` 316 行、`worker-patching.ts` 923 行等。

### 2.1 Reported Language（口径 G6：逐项列出全表面）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 2.1.1 | 模式 `off` / `match` / `custom` 三态 | **部分** | 合并版只有布尔 `localeEnabled` + 自由文本 `locale`（`options.coffee:1206-1219`、`ui/options.html:712-719`）——**无 `match`（按伪时区推断）模式** | 上游 `localeSpoofing: {mode:'off'\|'match'\|'custom',locale}`（`settings.ts:158-162`）；`match` 走 `countryForTimezone` → `localeForCountry`（`zone-country.ts` 554 行 + `country-locale.ts` 282 行）。补齐：`signalSpoof.localeMode` 三态 + 时区→国家→语言映射表（可先内置 ISO 3166→主语言简表） | **L** | 🌐/📐（映射表体量大） |
| 2.1.2 | `custom` 模式的语言标签校验（`canonicalizeTag` + `engineSupportsLocale` 实测） | **部分** | `options.coffee:1210-1212` 仅正则 `/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/` | 上游还要求 `Intl.DateTimeFormat(tag).resolvedOptions().locale` 主子标签一致，不支持则整个设置修复为 `off`、**不半应用**（`resolver.ts:350-369`）。补齐：加 `engineSupportsLocale` 探测（在 options 页执行，因扩展页有完整 `Intl`） | **S** | — |
| 2.1.3 | `navigator.language` / `navigator.languages` | **已有** | `geospoof-page.js:306-318`：`defineProperty` getter；`languages` 返回 `[locale, primary]` | — | — | 静态证据：`spoof-flow` 断言 `ja-JP` + `languages[0]` |
| 2.1.4 | 9 个 `Intl.*` 构造器默认 locale | **部分** | `geospoof-page.js:282-286`：`DateTimeFormat` + 7 个（缺 `DurationFormat`） | 随 1.5.3 | **S**（含在 1.5.3） | — |
| 2.1.5 | `Intl.*.prototype.resolvedOptions()` 报伪 locale | **部分** | `geospoof-page.js:289-303` 只补 `DateTimeFormat.prototype.resolvedOptions`（`__zeroPatched` 防重） | 上游对 9 个构造器的 `resolvedOptions` 统一修正（`locale-overrides.ts:296-303,367-370`）。补齐：循环覆盖 9 个 | **S** | — |
| 2.1.6 | **Accept-Language 质量值按引擎差异化**（口径 G5） | **部分** | `background.coffee:469-473`：`value = locale + ',' + primary + ';q=0.9'`（**固定 0.9**）；DNR 规则 id `9001` | 上游 `buildAcceptLanguage`（`resolver.ts:121-219`）：**Gecko** 第 i 项 `q = 1 − i/n`（两项 → `fr-FR,fr;q=0.5`）；**Blink** 每级降 0.1（`en-US,en;q=0.9`）；**WebKit** 单条无 q。补齐：按 `navigator.userAgent` 或 build target 分支生成 q 值 | **S** | 📐规范（Mozilla bug 2000765：Gecko 对 `q=0.9` 的排序与 Blink 不同） |
| 2.1.7 | `Number.prototype.toLocaleString` | **缺失** | 未覆盖 | 上游 `locale-overrides.ts:532-536`。补齐：`def(Number.prototype,'toLocaleString',包装)` 注入默认 locale | **S** | — |
| 2.1.8 | `BigInt.prototype.toLocaleString` | **缺失** | 未覆盖 | 同上 | **S** | — |
| 2.1.9 | `Array.prototype.toLocaleString` | **缺失** | 未覆盖 | 同上 | **S** | — |
| 2.1.10 | `Date.prototype.toLocaleString` / `toLocaleDateString` / `toLocaleTimeString` | **缺失** | 未覆盖（与 1.3.8 同源） | 上游 `date-formatting.ts:250-288`：向 options 注入 `timeZone` + 默认 locale。补齐：随 1.3.8 一起做 | **S**（含在 1.3.8） | — |
| 2.1.11 | `String.prototype.localeCompare`（locales 在参数位 1） | **缺失** | 未覆盖 | 上游 `locale-overrides.ts:461-468`。补齐：包装，注意 locales 是**第 2 个参数** | **S** | 📐规范（参数位易错） |
| 2.1.12 | `String.prototype.toLocaleUpperCase` / `toLocaleLowerCase` | **缺失** | 未覆盖 | 上游 `locale-overrides.ts:535-538`（土耳其无点 i 等随 locale 变化）。补齐：2 个方法包装 | **S** | 📐规范 |
| 2.1.13 | Worker 内 locale（`WorkerNavigator.language/languages` + worker 侧 `toLocale*`） | **部分** | `geospoof-page.js:353-355`：Worker shim 只覆盖 `self.navigator.language`，**不覆盖** `languages`、`toLocale*`、`Intl` | 上游 `SPOOF_LOCALE_CORE` 注入 worker（`worker-payload.ts:1142-1176`）。补齐：shim 增加 `languages` getter + `toLocale*` 包装 + `Intl` 构造器 | **M** | 📐规范 |
| 2.1.14 | 与 UI 语言（`uiLanguage`）区分 | **不适用** | 合并版 UI 文案硬编码中文，无 `uiLanguage` 设置 | 上游 `uiLanguage` 只管弹窗界面，永不发给网站（`settings.ts:146-156`）。合并版若要本地化 UI 见 ZeroOmega 域 §8.4（T6） | — | 口径：属 UI 层，非 GeoSpoof 注入能力 |
| 2.1.15 | 局限声明（不改字体/文本度量/`speechSynthesis` 声纹） | **不适用** | — | 上游 README 自述局限（`README.md:140-145`）；合并不需实现，但应在 UI 文案中如实说明 | — | 文档项 |

### 2.2 WebRTC（口径 G4：双层，拆 3 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 2.2.1 | **浏览器层**：`privacy.network.webRTCIPHandlingPolicy` = `disable_non_proxied_udp` | **缺失** | 合并版无 `privacy` 权限（`manifest-chrome.json:43-53` 9 项不含 `privacy`），也未调该 API | 上游 `background/webrtc.ts:31-62`：`browser.privacy.network.webRTCIPHandlingPolicy.set({value:'disable_non_proxied_udp'})`；停用 `clear({})`。补齐：`permissions` 加 `privacy` + 后台开关下发 | **M** | 🔒权限（需新增 `privacy`）／🖥️引擎（**Chrome 无 `privacy.network` API**——见 §8.3，实际仅 Firefox 可用；Chrome 侧应判「不适用」） |
| 2.2.2 | **内容脚本层**：`RTCPeerConnection` 构造包装（`iceTransportPolicy:'relay'` + **空 `iceServers`**） | **部分** | `geospoof-page.js:388-407`：强制 `iceTransportPolicy='relay'`，但**未清空 `iceServers`**——页面自带的 STUN/TURN 仍会发起 srflx/relay 候选 | 上游 `buildBlockingConfig` 同时设 `iceServers: []`，使 host/srflx/relay 候选**全不可能产生**（`injected/webrtc.ts:1-90`）。补齐：`conf.iceServers = []` | **S** | ⚠️回归（清空 `iceServers` 会破坏依赖 TURN 的合法 WebRTC 应用；上游同样如此，属设计选择） |
| 2.2.3 | **内容脚本层**：`getStats()` 剥离 `local-candidate` 的 `address`/`ip`/`relatedAddress` | **缺失** | 未覆盖 `getStats` | 上游 `installRTCGetStatsOverride`（`docs/API.md:314-316`）。补齐：包装 `getStats`，对每条 `local-candidate` 删三个字段 | **M** | 📐规范 |
| 2.2.4 | `webkitRTCPeerConnection` 别名同包装 | **缺失** | `geospoof-page.js:390` 只读别名，但**只写回 `RTCPeerConnection`**（`def(window,'RTCPeerConnection',WrappedRTC)`），别名未替换 | 上游 F3 修复：别名同一包装（`docs/API.md:308-321`）。补齐：同时 `def(window,'webkitRTCPeerConnection',WrappedRTC)` | **S** | — |
| 2.2.5 | 开关懒读（每次构造/`getStats` 重读设置，改开关对下一个连接生效） | **部分** | 合并版在注入时读一次配置（`geospoof-page.js:14-17`），改开关需刷新页面 | 上游每次构造与 `getStats` 重新读（`injected/webrtc.ts`）。补齐：注入层暴露一个可更新的配置对象（经 `storage.onChanged` 或 `postMessage`） | **M** | ⚠️回归 |
| 2.2.6 | iframe realm 内同样安装 | **缺失** | 随 1.9.1（`all_frames:false`） | 随 1.9.1 | **S**（含在 1.9.1） | — |

### 2.3 Worker / SharedWorker / ServiceWorker（上游 5 文件 3,702 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 2.3.1 | `Worker` 构造包装：blob/data/同源 URL 拼 shim | **部分** | `geospoof-page.js:358-385`：`wrapWorkerCtor('Worker')`，同源 `http(s)` 用**同步 XHR** 拉源码 → `shim + 源码` → Blob | 上游用 `SPOOF_CORE`（1,223 行）+ blob 追踪 + data URL 解码转 blob（`MAX_DATA_URL = 2_000_000`）；合并版同步 XHR 会阻塞主线程且**跨域脚本回退原生（不伪装）**。补齐：改异步预取或 `fetch` + blob 缓存；data URL 分支解码 | **M** | ⚠️回归（同步 XHR 阻塞）／📐规范 |
| 2.3.2 | `SharedWorker` 构造包装 | **部分** | `geospoof-page.js:383` 同 2.3.1 | 同 2.3.1 | **S**（含在 2.3.1） | — |
| 2.3.3 | Worker 内 shim 覆盖面（Date 7 getter + `getTimezoneOffset` + `language`） | **部分** | `geospoof-page.js:342-356`：仅 7 个 getter + `getTimezoneOffset` + `language` | 上游还含 `Date` 构造 + `Date.parse` + setter + 格式化族 + `Intl.DateTimeFormat` + `Temporal.Now` + `toString` 掩码 + `SPOOF_LOCALE_CORE`（`worker-payload.ts:48,986,1194`）。补齐：扩展 shim 字符串 | **M** | 📐规范 |
| 2.3.4 | Worker **relay**（设置到达前的早 worker 接住） | **缺失** | 无（合并版 content script 在 `document_start` 同步读 `storage`，但 `storage.get` 是异步，早 worker 已创建） | 上游 `worker-relay.ts` 602 行：先给页面一个中继 Worker，设置到达后再嵌套启动页面代码；`SETTINGS_WAIT_TIMEOUT=3000`、`FIREFOX_HELD_WORKER_CAP=8`。补齐：relay 层（Chromium 可用） | **L** | 📐规范／⚠️回归 |
| 2.3.5 | URL 型 worker 经 `webRequest.filterResponseData` 注入 | **不适用** | 无 | — | — | 口径 G14：**Firefox 专属**（`manifest.ts:147-188`）；Chrome 无此 API |
| 2.3.6 | `navigator.serviceWorker.register` announcer | **缺失** | 未覆盖 | 上游 `installServiceWorkerAnnouncer`（`worker-patching.ts:5-6,648`）；ServiceWorker 在 Chromium 始终列为 known-limitation（`docs/API.md:429`）。补齐：可只做 announcer 供将来 Firefox 路径用；Chrome 侧标「已知限制」 | **S** | 口径 G14：Chrome 侧无法完整伪装 SW，需在 UI 明示限制 |
| 2.3.7 | 跨源 worker 判 `pass` 原样放行（避免反篡改） | **部分** | 合并版跨域脚本回退原生（等价于 pass，但**无显式判定**） | 上游按 eTLD+1 判定（`worker-request-filter.ts:678-679`）。补齐：显式 `isSameEtldPlus1` 判定 + 注释 | **S** | — |

### 2.4 Engine-level Spoofing（Chromium；上游 1,168 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 2.4.1 | `chrome.debugger.attach` + `Emulation.setTimezoneOverride` | **缺失** | 无 | 上游 `debugger-spoof.ts` 518 行 + `debugger-sessions.ts` 650 行（`docs/API.md:279-287`）。补齐：`permissions` 加 `debugger`（Chrome 要求 required，不可 optional）+ 每 tab attach + `setTimezoneOverride` | **L** | 🔒权限（`debugger` 会显示「已开始调试此浏览器」提示条）／🖥️引擎／⚠️回归 |
| 2.4.2 | `Target.setAutoAttach` 覆盖跨源 iframe（Chrome 125+） | **缺失** | 无 | 上游 flat sessions + 每 child 下发根 zone；每步限时 1s；`waitForDebuggerOnStart:false`（`debugger-sessions.ts:61-76`）。补齐：随 2.4.1 | **M**（含在 2.4.1） | 🔒权限 |
| 2.4.3 | `webNavigation` 早挂 + `onCommitted`/`onErrorOccurred` 重放 | **缺失** | 无 | 上游 `manifest.ts:372-397`：`webNavigation` 为 **optional_permissions**，开关时同步请求。补齐：`optional_permissions` + `permissions.request` | **M** | 🔒权限（optional，需用户手势触发） |
| 2.4.4 | 范围同步（per-tab scope 与 detach） | **缺失** | 无 | 上游同一 per-tab scope（all/allowlist/denylist），范围外 detach（`docs/API.md:281`）。补齐：随 2.4.1 | **S** | — |
| 2.4.5 | 注入回退（`engineReportsZone` 比对，一致则留原生） | **缺失** | 无 | 上游每 frame 自比引擎 zone 与 payload zone（`docs/API.md:283,287`）。补齐：注入层加 `engineTimezone` 标志 | **M** | 📐规范 |
| 2.4.6 | 通知条帮助 UI（`debuggerBannerHelp_*` 3 键 + dismiss 持久化） | **缺失** | 无 | 上游 `popup/debugger-mode.ts:51-113`。补齐：`#pane-signals` 加一次性帮助条 + `debuggerBannerHelpDismissed` 存储键 | **S** | — |
| 2.4.7 | **Geolocation 不走 CDP**（刻意设计） | **已有**（对齐） | 合并版 geolocation 全走注入层 | — | — | 口径：上游明确不走 `setGeolocationOverride`（需先有定位权限且会拒其它权限，`settings.ts:256-280`），合并版与之一致 |

### 2.5 Function masking 与反指纹（上游 604 + 168 + 53 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 2.5.1 | `Function.prototype.toString` 对被覆盖函数返回 `[native code]` | **已有** | `geospoof-page.js:51-66`：`masked[]` 数组 + 线性查找，返回 `function <name>() { [native code] }` | — | — | 静态证据：`spoof-flow` 断言 `Date.prototype.getHours.toString()` 含 `[native code]` |
| 2.5.2 | 覆盖注册表用 `Map<Function,string>`（O(1)） | **部分** | 合并版用数组 + 线性扫描（`geospoof-page.js:43,55-59`） | 上游 `overrideRegistry: Map`（`function-masking.ts`）。补齐：改 `WeakMap`（避免泄漏） | **S** | — |
| 2.5.3 | 形状保真：非构造器无 own `prototype`、无 `[[Construct]]`（`stripConstruct`） | **缺失** | 合并版 `def()` 直接 `Object.defineProperty` 赋值，**保留原函数的 `prototype` 与 `[[Construct]]`**；`Reflect.construct(overridden)` 不会抛 `TypeError` | 上游 `installOverride` 经 `stripConstruct` 去 own `prototype` 与 `[[Construct]]`，保留 `name`/`length`（`docs/API.md:199,209-214`）。补齐：`stripConstruct` 等价实现（用 `Proxy` 或 `Object.defineProperty` 去 `prototype` + 用箭头函数包装） | **M** | 📐规范（8 项 stealth 性质的核心） |
| 2.5.4 | 构造器形状镜像（`mirrorConstructorShape`：statics 原生序、`[[Prototype]]`、`prototype.constructor`） | **缺失** | 合并版 Proxy 的 `get` 逐属性 `bind`，statics 顺序与 `[[Prototype]]` 不保真 | 上游 `mirrorConstructorShape`（F2 修复）。补齐：随 1.5.4 | **M**（含在 1.5.4） | 📐规范 |
| 2.5.5 | 访问器形状（`installScrubbedAccessor`：getter/setter 描述符、不可数据化） | **缺失** | 合并版 `navigator.language` 用 `Object.defineProperty` getter（`geospoof-page.js:311-316`），无 setter、无 `enumerable` 显式控制 | 上游 `installScrubbedAccessor`（`function-masking.ts`）。补齐：统一访问器工具 | **S** | 📐规范 |
| 2.5.6 | 描述符 flags 同原生（对照干净 iframe 实测） | **部分** | `def()` 固定 `configurable:true, writable:true`（`geospoof-page.js:36-48`），未区分访问器/数据属性 | 上游 8 项 stealth 性质第 ⑥ 条（`docs/API.md:289-306`）。补齐：按目标属性原描述符复制 flags | **S** | 📐规范 |
| 2.5.7 | strict `.caller` / `.arguments` 抛 `TypeError` | **缺失** | 未处理 | 上游第 ⑦⑧ 条（`docs/API.md:289-306`）。补齐：包装函数用 `'use strict'` + 不定义 `caller/arguments` | **S** | 📐规范 |
| 2.5.8 | **F1–F8 八项真浏览器对照修复** | **缺失** | 合并版无任何一项（F1 `Date.prototype` writable 与 statics 键序、F2 `supportedLocalesOf` enumerable、F3 `RTCPeerConnection` class 形状、F4 `getStats` async function、F5 `Worker` `[[Prototype]]` 应为 `EventTarget`、F6 `contentWindow` getter 名缺 `get ` 前缀、F7 iframe 覆盖继承顶层 `Function.prototype`、F8 iframe 自己的 `Worker` 未包装） | 上游已全部修复并有断言（`docs/API.md:308-321`）。补齐：逐 F1–F8 对照实现 + 属性测试 | **L** | 📐规范／🧪验证（需真实浏览器对照干净 iframe） |
| 2.5.9 | 堆栈清洗（`stripExtensionFramesFromStack`） | **缺失** | 合并版 `try/catch` 后静默吞掉（`geospoof-page.js` 多处 `catch(e){}`），**不抛错**——因此无堆栈泄露，但也无「委托原生抛错」语义 | 上游在 rethrow 前剥 `chrome-extension://` 帧（`docs/API.md:49-51,346`）。补齐：随 1.1.1 的参数校验路径一起做 | **S** | — |
| 2.5.10 | 未捕获错误上报清洗（`installErrorReportSanitizerOn`） | **缺失** | 无 | 上游拦截 `window.onerror`/`error` 事件，抑制带扩展 id 的事件并重派清洗孪生事件（`error-report-sanitizer.ts:1-40`）；代价 `isTrusted===false`。补齐：`window.addEventListener('error', ...)` 包装 | **M** | 📐规范 |
| 2.5.11 | `safe-random`（模块加载时捕获 `crypto.getRandomValues`，`randomUnit()` 53 位均匀） | **缺失** | 合并版无随机化需求（精度/延迟均固定） | 上游 `safe-random.ts:20-53`：防页面打补丁；`fill` 缺失返回 `0.5`。补齐：随 §5 随机化一起做 | **S** | — |
| 2.5.12 | `Geolocation`/`Position` 零自有属性 + `Symbol.toStringTag` brand 保持 | **缺失** | 见 1.1.3（返回普通对象字面量） | 随 1.1.3 | **S**（含在 1.1.3） | — |

---

## 3. 站点作用范围

> 合并版实现：`ui/geospoof-content.js:40-76`（`hostMatches` / `inScope` / `pickSiteLocation`）+ `options.coffee:1092-1177`（配置存取）+ `ui/options.html:682-699`（`#geo-scope-mode` / `#geo-scope-list` / `#geo-site-locations`）。上游对应 `scope.ts` 639 行、`filter-entries.ts` 231 行、`site-locations.ts` 807 行、`site-groups/*` 6 文件、`SITE_FILTERS.md` 244 行。

### 3.1 `scopeMode` 三态

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 3.1.1 | `all`（全部站点，忽略两列表） | **已有** | `geospoof-content.js:54-60` `inScope`：非 `allowlist`/`denylist` 直接 `return true`；`options.coffee:1111` 白名单校验 | — | — | — |
| 3.1.2 | `allowlist`（仅列表命中） | **已有** | `geospoof-content.js:59` `mode === 'allowlist' ? hit : !hit` | — | — | 静态证据：`geospoof-sites.js` 断言 allowlist 内伪装/外不伪装 |
| 3.1.3 | `denylist`（除列表命中外全部） | **已有** | 同上 | — | — | 静态证据：`geospoof-sites.js` 断言 denylist 内不伪装/外仍伪装 |
| 3.1.4 | 判定依据为**标签页顶层 URL**，tab 内所有 frame 继承 | **部分** | 合并版按 `location.hostname`（`geospoof-content.js:126`）即**当前 frame 自己的 host**；且 `all_frames:false` 使 iframe 根本不运行 | 上游按顶层地址栏 URL 判定，tab 内所有 frame（含跨源 iframe）继承；SPA 用 `tabs.onUpdated` 重算（`docs/SITE_FILTERS.md:176-182`、`sender-page-url.ts`）。补齐：content script 向后台取 `tab.url`（或随 1.9.1 `all_frames:true` 后用 `sender.tab.url`） | **M** | 📐规范／⚠️回归 |
| 3.1.5 | 受限 URL 不注入（`about:`/`chrome:`/`data:`/`file:` 等） | **部分** | 合并版 `content_scripts.matches: ["<all_urls>"]`（`manifest-chrome.json:59-64`）已排除 `chrome://` 等，但**未排除** `chrome-extension://` 与 `addons.mozilla.org` 类受限域 | 上游 `restricted-url.ts:1-40`：前缀 `about:`/`moz-extension:`/`chrome:`/`chrome-extension:`/`edge:`/`resource:`/`view-source:`/`data:`/`blob:`/`file:` + 域 `addons.mozilla.org`/`accounts.firefox.com`/`chrome.google.com`/`chromewebstore.google.com`/`support.mozilla.org`（`docs/SITE_FILTERS.md:176`）。补齐：注入层加 `isRestricted` 判定 | **S** | — |

### 3.2 pattern 语法（上游 `parsePattern` `scope.ts:154-232`）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 3.2.1 | `example.com`（域 + 全部子域） | **已有** | `geospoof-content.js:50` `host === pattern \|\| host.slice(-(len+1)) === '.'+pattern` | — | — | — |
| 3.2.2 | `*.example.com`（**仅**子域，不含 apex） | **已有** | `geospoof-content.js:45-48`：`pattern.indexOf('*.')===0` → `host.length > suffix.length && host.slice(-suffix.length) === suffix` | — | — | — |
| 3.2.3 | `=mail.example.com`（**精确地址**，不含子域） | **已有** | `geospoof-content.js:44` `pattern.charAt(0)==='='` → `host === pattern.slice(1)` | — | — | — |
| 3.2.4 | `*.ru`（通配 TLD） | **部分** | 合并版 `*.` 分支能匹配 `x.ru`，但**同时会匹配** `*.ru` 之外的语义边界未测；且无 `*` 单独模式 | 上游 `*.ru` 为任意 `.ru` 后缀主机（`SITE_FILTERS.md:58-64`）。补齐：加边界单测；确认 `*.ru` 不匹配 `ru` 本身 | **S** | 🧪验证 |
| 3.2.5 | `*`（任意主机，可配合路径 `*/checkout/*`） | **缺失** | `geospoof-content.js:49` `if (pattern.indexOf('*') >= 0) return false`——**含 `*` 但非 `*.` 前缀的一律不匹配** | 上游 `*` 匹配任意主机且可带路径（`SITE_FILTERS.md:66-68`）。补齐：`*` 分支 + 路径支持（见 3.2.8） | **S** | — |
| 3.2.6 | `:port`（指定端口；省略=任意；`*` 端口折叠） | **缺失** | 合并版 `hostMatches` 只比对 hostname，**完全忽略端口** | 上游 `scope.ts:206-215`。补齐：解析 `:port` 并纳入 `URLPattern` 四组件 | **M** | 📐规范 |
| 3.2.7 | scheme（缺省 http/https；`https://` 固定；`*://` 任意） | **缺失** | 合并版无 scheme 概念 | 上游 `scope.ts:165-173`。补齐：随 3.2.6 的 `URLPattern` 方案 | **S**（含在 3.2.6） | 📐规范 |
| 3.2.8 | `/path`（仅路径，`*` 通配；`/app/*` 前缀，`/checkout` 精确） | **缺失** | 合并版无路径维度 | 上游 `scope.ts:217-225`（`/` 等价无路径）。补齐：随 3.2.6 | **S**（含在 3.2.6） | 📐规范 |
| 3.2.9 | **IDN**：Unicode NFC + 小写存储，`tr46` 转 punycode 比较；`xn--…` 原样接受 | **缺失** | 合并版只 `toLowerCase()`（`geospoof-content.js:41-42`），无 punycode 归一 | 上游 `hostToASCII`（`idn.ts:54`）+ `SITE_FILTERS.md:79-88`。补齐：引入 `tr46` 或 `URL` 构造归一（`new URL('http://'+host).hostname` 已做 IDNA） | **S** | 📐规范 |
| 3.2.10 | 规范化：`MAX_INPUT_LENGTH 2048`、`MAX_HOSTNAME_LENGTH 253`、`MAX_LABEL_LENGTH 63`、端口 1–5 位 ≤65535、丢 `?`/`#`、`www.` 不剥、路径保留大小写 | **部分** | 合并版无长度上限；`options.coffee:1112` 仅 `trim` | 上游 `scope.ts:8-12,54,63,66,175-231`。补齐：校验函数 + UI 内联拒绝 | **M** | 📐规范 |
| 3.2.11 | 不支持项显式拒绝（正则、标签内通配 `ap*.`/`example.*`、query/hash、IPv6 字面量） | **部分** | 合并版对 `*` 非 `*.` 前缀直接 `return false`（静默不匹配，**无提示**） | 上游「非法输入内联拒绝」（`SITE_FILTERS.md:116-123`）。补齐：UI 侧校验 + 错误文案 | **S** | — |
| 3.2.12 | 编译为 `URLPattern` 四组件 + `compiledPatternCache` | **缺失** | 合并版逐字符字符串比对（`hostMatches`），无编译缓存 | 上游 `patternToInit` + `compilePattern`（`scope.ts:241-254,261-457`）。补齐：随 3.2.6 | **M**（含在 3.2.6） | 📐规范 |

### 3.3 site groups（v2fly geosite）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 3.3.1 | 目录 **1,555** 个 v2fly list（`catalog.json` 1.93 MB，release `20261108011013`，MIT） | **缺失** | 无 | 上游 `assets/site-groups/catalog.json`（口径 G3：实测 **1,555**，非「约 1500」）。补齐：内置 catalog（体积大，建议首次使用时下载而非打包） | **L** | 🌐联网／🔒权限（需 `storage` 容量，`unlimitedStorage` 已有） |
| 3.3.2 | 语法 `geosite:<name>[@<attr>]…`（name ≤64、attrs ≤32、去重排序、多标签 AND、空留标签拒绝） | **缺失** | 无 | 上游 `shared/site-groups/tokens.ts:14,62-65`（`docs/API.md:943`）。补齐：token 解析器 | **M** | 📐规范 |
| 3.3.3 | 数据构建：`regexp:`/`keyword:` 丢弃并计 `skipped`；`full:` → `=host`；`domain:` → 域+子域 | **缺失** | 无 | 上游 `shared/site-groups/catalog.ts:1-40`。补齐：构建脚本或运行时转换 | **M** | 📐规范 |
| 3.3.4 | 每周更新（`SITE_GROUPS_REFRESH_PERIOD_MINUTES = 10_080`，闹钟 `site-groups-refresh`，指针 `cdn.geospoof.com/site-groups/v1/latest.json`） | **缺失** | 无 | 上游 `background/site-groups.ts:87-115`：`FETCH_TIMEOUT_MS=30_000`、`MAX_CATALOG_BYTES=8 MB`、`MAX_LINK_BYTES=10 MB`、`MAX_SITE_GROUP_CHARS=5_000_000`。补齐：自建或复用上游 CDN（需授权） | **L** | 🌐联网 |
| 3.3.5 | 失败降级（保留最后可用副本、`missingUpstream`、`STORAGE_FULL`） | **缺失** | 无 | 上游 `docs/API.md:950-963`：四键 `siteGroupData/Catalog/Full/Status`。补齐：随 3.3.4 | **M** | — |
| 3.3.6 | 热门置顶 22 项（`FEATURED_SITE_GROUPS`） | **缺失** | 无 | 上游 `shared/site-groups/featured.ts:28-51`（google/youtube/netflix/openai/…/cn/geolocation-!cn）。补齐：随 3.3.1 | **S** | — |
| 3.3.7 | 站点组匹配（`matchesDomainList` / 按 hostname 查表） | **缺失** | 无 | 上游 `shared/site-groups/matcher.ts` 148 行。补齐：随 3.3.1 | **M** | — |

### 3.4 List from link（上游 `list-formats.ts` 152 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 3.4.1 | `list:https://…` / `https://…` 指向 `.txt/.list/.conf/.yaml/.yml`（仅 https、无凭据、≤2048、重定向后仍 https） | **缺失** | 无 | 上游 `tokens.ts:16` + `docs/SITE_FILTERS.md:151-175`。补齐：token 解析 + fetch 校验 | **M** | 🌐联网 |
| 3.4.2 | 支持格式：plain / v2fly `domain:`+`full:` / Clash `DOMAIN-SUFFIX,`+`DOMAIN,` / mihomo `+.` / YAML `payload:` | **缺失** | 无 | 上游 `list-formats.ts` 4 格式；含 `+.` 时按 mihomo 语义。补齐：4 个解析器 | **L** | 📐规范 |
| 3.4.3 | 上限 `MAX_LIST_ENTRIES = 250_000`、`MAX_LINK_BYTES = 10 MB` | **缺失** | 无 | 上游 `list-formats.ts`。补齐：随 3.4.2 | **S**（含在 3.4.2） | — |
| 3.4.4 | 非法条目跳过并计数（`regexp:`/`keyword:`/`DOMAIN-KEYWORD,`/`DOMAIN-REGEX,`/IP-CIDR/通配/非法 host） | **缺失** | 无 | 上游 `siteGroups_skipped` / `addedLinkSkipped`。补齐：随 3.4.2 | **S**（含在 3.4.2） | — |
| 3.4.5 | 刷新失败保留旧副本 | **缺失** | 无 | 上游 `siteGroups_statusFailed`。补齐：随 3.4.2 | **S** | — |
| 3.4.6 | 隐私：列表只在本机后台求值，页面只收「是否在范围」；下载直连不带 cookie | **缺失** | 无 | 上游 `docs/SITE_FILTERS.md:213-222`。补齐：随 3.4.2（架构上要求求值在 background） | **S** | — |

### 3.5 每站点位置的优先级规则（口径 G8：6 级）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 3.5.1 | **6 级特异性比较**（typed > labels > hostKind > scheme > port；组/list 按条目数少者胜） | **部分**（口径 G8） | `geospoof-content.js:62-76` `pickSiteLocation`：打分 = `pattern.replace('=','').length + (=' ? +1000 : 0) - ('*.' ? 1 : 0)` ——**按 pattern 长度 + 精确地址加权的简化启发式** | 上游 `compareSpecificity` / `compareSiteLocationScore`（`docs/API.md:1024-1030`）：①typed 胜 group/link ②typed 之间比 `[labels, hostKind, scheme, port]`（hostKind 2=精确 `=` > 1=`*.` > 0=裸域）③group 之间条目数少者胜。补齐：显式优先级比较器（`compareSiteLocation(a,b)` 返回 -1/0/1），替换打分法 | **M** | 📐规范／🧪验证（现有 `geospoof-sites.js` 只测单站点命中，无优先级冲突场景） |
| 3.5.2 | 平局决胜：`updatedAt` 大者 → `id` 字典序小者；与列表顺序无关 | **缺失** | 合并版取首个最高分（`bestScore` 严格 `>`），列表顺序隐式生效 | 上游 `compareSiteLocationScore` 平局规则（`docs/SITE_FILTERS.md:201-211`）。补齐：随 3.5.1 | **S**（含在 3.5.1） | — |
| 3.5.3 | 只替换 `location`/`timezone`/`locationName`，其余全局 | **部分** | 合并版覆盖 `lat`/`lng`/`accuracy`/`tzOffset`（`geospoof-content.js:138-143`），**不覆盖 `label`/`locationName`**（口径 F 同类：`siteLocations.label` 仅 UI 展示） | 上游还替换 `locationName`（用于 badge/Details 显示）。补齐：把 `label` 透传到注入层 + badge 标题 | **S** | — |
| 3.5.4 | 解析顺序（总开关 → 受限 URL → Filters → 最具体 site location → 逐页变换） | **部分** | 合并版顺序：`inScope` → `pickSiteLocation`（`geospoof-content.js:127-144`），缺「受限 URL」与「逐页变换」 | 上游 `resolveSiteSettings`（`docs/API.md:1016-1032`）。补齐：随 3.1.5 + §5 | **S** | — |
| 3.5.5 | 覆盖范围：语言在 `match` 模式下随站点位置时区 | **缺失** | 合并版无 `match` 模式（见 2.1.1） | 上游 `docs/API.md:1032-1034`。补齐：随 2.1.1 | **S**（含在 2.1.1） | — |
| 3.5.6 | pattern 语法：同 Filters 但**无路径、无裸 `*`**；每条 ≤10、全库 ≤50、跨条唯一（A-label 为键） | **部分** | 合并版 `patterns` 无数量上限（`options.coffee:1146-1167` 只校验非空）；无跨条唯一校验 | 口径 G13：`MAX_PATTERNS_PER_SITE_LOCATION = 10`、`MAX_SITE_LOCATIONS = 50`。补齐：`setGeoSpoofConfig` 加两条上限校验 + A-label 去重 | **S** | — |
| 3.5.7 | 决策来源为顶层 URL（含 prerender 处理 `sender-page-url.ts`） | **部分** | 见 3.1.4 | 随 3.1.4 | **S**（含在 3.1.4） | — |
| 3.5.8 | **Filters 草稿**（`storage.session` 单键 `FILTERS_DRAFT_STORAGE_KEY`，关弹窗可恢复，永不进 `Settings`） | **缺失** | 合并版 `#geo-scope-list`/`#geo-site-locations` 是直接 textarea，改动即持久化（`ui/options.js:764-787`） | 上游 `popup/drafts.ts` 305 行（`docs/API.md:1046-1069`）。补齐：草稿层（session 存储 + 恢复提示） | **M** | ⚠️回归（触及 `setGeoSpoofConfig` 调用时机） |

---

## 4. VPN 同步（口径 G9：参数不得简化；全部「缺失」，工作量 L）

> 上游 `background/vpn-sync.ts` 1,111 行 + `docs/VPN_SYNC.md` 179 行 + 5 个配套模块（`resync-core.ts` 261、`proxy-watcher.ts` 122、`activity-watcher.ts` 93、`endpoint-cooldown.ts` 80、`background/timezone.ts` 252）。
> **合并版完全无 VPN 同步**：`options.coffee:1092-1177` 的 `geoSpoof` 只有手工 `lat/lng/tzOffset`，无 IP 检测、无地理定位服务、无自动重同步。

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 4.1 | **公网 IP 检测**：4 端点**顺序 failover** —— ① `checkip.amazonaws.com`（纯文本）② `cloudflare.com/cdn-cgi/trace`（`ip=` 行）③ `whatismyip.akamai.com` ④ `api.ipify.org`；`REQUEST_TIMEOUT=10_000`、`cache:'no-store'`、`credentials:'omit'`；403/429 进 IP-echo 冷却并换下一个；全失败抛 `IP_DETECTION_FAILED`（带各 provider 原因） | **缺失** | 无 | 新建 `ui/vpn-sync.js`（或后台模块）：顺序 try 四端点，解析各自格式，失败切换；记录每端点失败原因 | **L** | 🌐联网 |
| 4.2 | **IP 地理定位**：4 服务 `Promise.any` **并行竞速** —— `geojs`（主）`get.geojs.io/v1/ip/geo/{ip}.json`、`freeipapi`、`reallyfreegeoip`、`ipinfo`（`loc:"lat,lng"`）；`GEO_TIMEOUT=5000` 每服务、`GEO_MAX_RETRIES=2` 指数退避、自定义 UA；校验返回 IP 并夹取经纬度；403/429/blocked 进 geo 冷却；有 HTTP 响应但 IP 被拒 → `IP_BLOCKED`；全超时 → `GEOLOCATION_FAILED` | **缺失** | 无 | 同 4.1 模块：`Promise.any` + 每服务超时 + 退避 + 结果校验（IP 一致性 + 经纬度夹取） | **L** | 🌐联网／📐规范 |
| 4.3 | **三层结果缓存**：`storage.session` `ipGeo:{ip}`（会话内）／`storage.local` `ipGeoCache`（**30 天 TTL** `IP_GEO_CACHE_TTL`，命中回填 session）／`lastSyncedIp`（session，当前已应用伪位置背后的出口 IP，停用同步时清除）；`forceRefresh:true` 绕过全部缓存与 in-flight 去重 | **缺失** | 无 | 同 4.1 模块：三层读写 + TTL 判定 + `forceRefresh` 分支 | **M** | — |
| 4.4 | **并发控制**：单 in-flight promise 去重；新的强制同步先 `AbortController.abort()` 卡住的旧 geo fetch 释放 fetch 队列 | **缺失** | 无 | 同 4.1 模块：模块级 `inFlight` + `AbortController` | **S** | — |
| 4.5 | **按端点限流**：`EndpointCooldown` 每池一个内存实例；`ENDPOINT_COOLDOWN_MS = 60_000`；`looksRateLimited()` 匹配独立 429/403；只停该端点、兄弟继续；全员停则返回全列表（降级存活）；手动 `SYNC_VPN` 先 `clearEndpointCooldowns()` | **缺失** | 无 | 上游 `endpoint-cooldown.ts:28`。补齐：冷却表 + 独立 429/403 识别（**不用正则匹配整串**，避免把含 429 的 URL 误判） | **M** | 📐规范 |
| 4.6 | **重同步闸门** `triggerResyncCheck(reason)`（**无 interval timer**）：① debounce `RESYNC_DEBOUNCE_MS = 1500` ② 非 `vpnSyncEnabled` 退出 ③ 熔断 `RATE_LIMIT_BACKOFF_MS = 60_000` ④ 稳态下限 `MIN_CHECK_INTERVAL_MS = 10_000` ⑤ `detectPublicIp()` 一次，429/403 触发熔断 ⑥ IP 相同则止 ⑦ **换点稳定守卫** `SWITCH_SETTLE_MS = 2500`：IP 变了要等待再测一次、两次一致才应用 ⑧ `syncVpnLocation(true)` + `handleSetLocation({fromVpnSync:true, onlyWhileVpnSync:true, timezoneHint, locationName})` ⑨ `IP_BLOCKED`/限流触发熔断 | **缺失** | 无 | 上游 `resync-core.ts:50-85`（`docs/VPN_SYNC.md:85-101`）。补齐：单入口闸门，**九步按序**；手动与启动同步**绕过**闸门 | **L** | 📐规范／⚠️回归（`SWITCH_SETTLE_MS` 缺失会导致 VPN 切换瞬间真 ISP IP 漏出） |
| 4.7 | **触发①proxy 变化**：`proxy.settings.onChange` 监听（**仅观察，永不 `proxy.settings.set`**，不干扰 VPN 扩展）；浏览器代理型 VPN 切节点自动 resync；不覆盖 Firefox `proxy.onRequest` 型与 OS/桌面 VPN | **缺失** | 无 | 上游 `proxy-watcher.ts:45-113`（`docs/VPN_SYNC.md:107-113`）。补齐：`chrome.proxy.settings.onChange` 监听（**只读**）。注意：合并版 `proxy_impl_settings.coffee:98-105` 已有 `watchProxyChange`，可复用但其用途是外部配置反解，需**另建**一条只读监听避免干扰 | **M** | ⚠️回归（与既有 `watchProxyChange` 共用 `onChange` 时需确保不互相影响） |
| 4.8 | **触发②活动**：`tabs.onUpdated`（status `"loading"`）+ `idle.onStateChanged → active`；与 proxy watcher 共用同一闸门 | **缺失** | 无 | 上游 `activity-watcher.ts:14-68`。补齐：`tabs.onUpdated` + `chrome.idle`（**需新增 `idle` 权限**） | **M** | 🔒权限（`idle`） |
| 4.9 | **触发③生命周期**：两个 watcher 在 `background/index.ts` **顶层同步安装**（`installResyncWatchers()` L372-384），不在 `initialize()` 内，以存活 MV3 SW 反复休眠重启；install 幂等；启动自动同步在 `initialize()`（`onStartup`/`onInstalled`）内做 | **缺失** | 无 | 上游 `background/index.ts:315-332,343-384`（`docs/VPN_SYNC.md:123-125`）。补齐：顶层 install + 幂等标志 + `chrome.runtime.onStartup`/`onInstalled` 分支 | **M** | 📐规范（MV3 SW 生命周期） |
| 4.10 | **时区三级 hint** `getTimezoneForCoordinates(lat,lng,ianaHint?)`：①离线 `browser-geo-tz` 多边形边界（`timezones.geojson` 全陆地；版本化 `cdn.geospoof.com/geo-tz/8.1.6/`，206 range）②`ianaHint`（geo 服务返回的 IANA 字段，先 `isValidIANATimezone` 再 `try Intl`）③经度粗估 `Etc/GMT±N`（**永不缓存、永不持久化**，`handleSetLocation` 存 `null`） | **缺失** | 合并版只有手动 `tzOffset` 数字（`ui/options.html:672-674`），无 IANA 概念 | 上游 `background/timezone.ts:16-55,100-120`（`docs/VPN_SYNC.md:142-152`）。补齐：①可选（体积大，可先只做 ②③）②hint 校验 ③经度估算 `Etc/GMT∓N` | **L**（含 ①）/ **M**（仅 ②③） | 🌐联网（①的分片拉取） |
| 4.11 | **三条同步路径**：启动自动同步（`syncVpnLocation(false)` 缓存优先，绕过闸门）／手动 `SYNC_VPN`（`forceRefresh` 由 payload 决定，清冷却，绕过闸门）／自动 resync（`syncVpnLocation(true)` 30 天缓存优先，走完整闸门）；三者都经 `handleSetLocation({fromVpnSync:true,…})` 写设置并广播；启动/自动加 `onlyWhileVpnSync`；`SYNC_VPN` 加 `enableVpnSync` 一次写入 `vpnSyncEnabled:true` | **缺失** | 无 | 上游 `docs/VPN_SYNC.md:154-162`。补齐：三入口函数 + 统一的 `handleSetLocation` | **M** | 📐规范 |
| 4.12 | **设置交互**：手动设点 → `vpnSyncEnabled:false` 并清 IP geo 缓存（`fromVpnSync:true` 跳过）；`DISABLE_VPN_SYNC` 清 geo 缓存 + `lastSyncedIp` 并置空 `location/timezone/locationName` | **缺失** | 无 | 上游 `docs/VPN_SYNC.md:164-168`。补齐：`setGeoSpoofConfig` 增加 `fromVpnSync` 参数分支 | **M** | ⚠️回归（触及既有 `setGeoSpoofConfig` 调用方 `ui/options.js:781`） |
| 4.13 | **4 个错误码** `VpnSyncErrorCode = "IP_DETECTION_FAILED" \| "GEOLOCATION_FAILED" \| "IP_BLOCKED" \| "NETWORK"` | **缺失** | 无 | 上游 `shared/types/messages.ts:262-263`。补齐：错误类型 + UI 文案映射 | **S** | — |
| 4.14 | **UI**：`vpnSync_syncNow`/`resync`/`tooltip`/`infoAriaLabel`/`detectedIp`/`networkError` + `toggle_syncWithVpn` + `vpnPromo_*` | **缺失** | `#pane-location` 无任何 VPN 控件（`ui/options.html:645-700`） | 上游 `popup/vpn-sync.ts` 91 行 + `popup.html:272-439,575-591`。补齐：`#pane-location` 加「同步 VPN 出口位置」开关 + Sync Now/Re-sync 按钮 + 检测到的 IP 显示 | **M** | — |
| 4.15 | 常量：`MIN_REQUEST_INTERVAL = 2000`（2 s 调用间隔） | **缺失** | 无 | 上游 `vpn-sync.ts:40-43`。补齐：随 4.1 | **S**（含在 4.1） | — |
| 4.16 | 引擎差异：Firefox Android proxy 无 → no-op；Safari 无 proxy/idle → 仅 `tabs` | **不适用** | 合并版只做 Chrome，`proxy`+`idle`（若加）均可用 | — | — | 口径 G14：Chrome 侧三触发均可实现（`idle` 需加权限） |

---

## 5. 精度与随机化（口径 G10：细节不得简化；合并版全部「缺失」）

> 上游 `shared/accuracy/resolver.ts` 190 + `device-class.ts` 82 + `shared/precision/offset.ts` 185 + `distances.ts` 101 + `cadence.ts` 100 + `background/precision-cadence.ts` 249 行。
> **合并版现状**：`accuracy` 是单个数字（`ui/options.html:669-671`，`min=0`，无上限），`tzOffset` 是数字，**无 `accuracySetting` 三模式、无 `locationPrecision`、无 `precisionSeed`、无 cadence**（`options.coffee:1092-1177` 仅存 `accuracy` 单值）。

### 5.1 `accuracySetting` 三模式

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 5.1.1 | `auto`（"Realistic"，按设备类别带内取值：`BANDS.desktop={35,100}` m / `BANDS.mobile={5,15}` m） | **缺失** | 合并版 `accuracy` 默认 10（`ui/options.html:670`），固定值 | 上游 `device-class.ts:16-82` + `resolver.ts:157-161`：`detectDeviceClass(navigator)` 先看 `navigator.userAgentData.mobile`，再 UA 正则 `/Android\|iPhone\|iPad\|iPod\|Mobile\|Windows Phone\|webOS\|BlackBerry/i` 且 `maxTouchPoints > 0`，失败默认 `desktop`。补齐：设备类别探测 + 带内确定性取值 | **M** | 📐规范 |
| 5.1.2 | `fixed`（固定米数，四舍五入并夹取 `[1, 10000]` 整数） | **部分** | 合并版 `accuracy` 直接取用户输入，**无 `[1,10000]` 夹取**（`options.coffee:1138` 仅校验 `>=0`） | 口径 G13：精度合法域 `[1, 10000]` 整数（`resolver.ts:62-67`、`popup/accuracy.ts:50-51`）。补齐：`setGeoSpoofConfig` 把 `accuracy >= 0` 改为 `1..10000` 整数夹取 | **S** | ⚠️回归（现有 `geospoof_scope.cjs:56-63` 断言「越界值被拒绝」，改后语义变化需同步改测试） |
| 5.1.3 | `range`（`[min,max]` 无序也可归一，带内确定性取值） | **缺失** | 无 | 上游 `resolver.ts:151-155`。补齐：`accuracySetting: {mode:'range',min,max}` | **S** | — |
| 5.1.4 | **确定性派生**：`xmur3(seed + '\|' + qLat + '\|' + qLon)` → `mulberry32` → `hash01`；`quantize` 按 `ACCURACY_GRID_DP = 1`（约 11 km）量化；同种子同网格同值、不随每次读取重掷 | **缺失** | 无 | 上游 `resolver.ts:70-117`；`DEFAULT_ACCURACY_M = 45` 为无设置兜底。补齐：`xmur3` + `mulberry32` + `hash01` 三函数（各约 15 行）+ 网格量化 | **M** | 📐规范（确定性是核心验收点：刷新页面值不变） |
| 5.1.5 | `accuracySeed`（每安装持久） | **缺失** | 无 | 上游 `settings.ts:331-332`。补齐：首启生成随机 uint32 存 `local` | **S** | — |
| 5.1.6 | 送达链路：`accuracySetting`/`accuracySeed` 随 payload 下发，内容脚本挂到 `location`，注入层用同一设备类别解析 | **缺失** | 合并版 `accuracy` 单值直传（`geospoof-content.js:25,141`） | 上游 `messages.ts:204-219`。补齐：随 5.1.1–5.1.5 | **S** | — |

### 5.2 位置随机化（`locationPrecision`）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 5.2.1 | `exact`（默认，原样上报锚点，`clampLatitude`/`wrapLongitude` 规范化） | **部分** | 合并版上报用户输入的 `lat`/`lng`，**无 clamp/wrap**（`options.coffee:1136-1137` 只校验范围） | 上游 `offset.ts:119-130`。补齐：注入层加 `clampLatitude(-90..90)` / `wrapLongitude(-180..180)` | **S** | — |
| 5.2.2 | `approximate`：以锚点为心、`radiusMeters` 为半径的圆盘内**均匀**取点 —— `distance = r·√u1`、`bearing = 2π·u2`；`u1/u2` 由 `offsetHash01(seed, lat, lon, salt)`（xmur3→mulberry32，对**全精度坐标**，`SALT_DISTANCE = 0x9e3779b9`、`SALT_BEARING = 0x85ebca6b`）派生；平面近似换算度（`EARTH_RADIUS_M = 6_371_000`，经度按 `cos(lat)` 并防极点除零）；纯函数、不抛异常 | **缺失** | 无 | 上游 `offset.ts:37-182`。补齐：`sqrt(u)` 均匀圆盘采样 + 双 salt 派生 + 平面换算 | **M** | 📐规范（均匀性可用属性测试验证：1000 采样点应无中心聚集） |
| 5.2.3 | **半径夹取** `MIN_PRECISION_RADIUS_M = 50` / `MAX_PRECISION_RADIUS_M = 50000`（防御手改；UI 档位最高 10 km） | **缺失** | 无 | 口径 G13。补齐：`setGeoSpoofConfig` 夹取 | **S** | — |
| 5.2.4 | **7 档距离** `RANDOMIZE_DISTANCES_M = [100, 200, 500, 1000, 2000, 5000, 10000]` m（≤10 km 以保持点在锚点时区内） | **缺失** | 无 | 上游 `distances.ts:19-89`。补齐：UI 单选项 7 档 | **S** | — |
| 5.2.5 | **显示**：`metricDisplay`（<1 km 米，≥1 km 公里）+ 英制 `IMPERIAL_DISPLAY`（100→330 ft、200→660 ft、500→0.3 mi、1 km→0.6 mi、2 km→1.2 mi、5 km→3.1 mi、10 km→6.2 mi）+ `imperialLabelRule`（<1000 ft 取整 10 ft，否则 mi 一位小数，最大误差 3.5%） | **缺失** | 无 | 上游 `distances.ts:19-89`。补齐：随 5.2.4 | **S** | — |
| 5.2.6 | **单位选择** `unitsForTimeZone(系统时区)`：`IMPERIAL_COUNTRIES = ["US","LR","MM"]` 显示英制，其余公制（含未知）；`Asia/Rangoon` 归 MM；读的是**真实系统时区** | **缺失** | 无 | 上游 `distances.ts:91-114`。补齐：`Intl.DateTimeFormat().resolvedOptions().timeZone` → 国家映射（可用 `Asia/Yangon` 与 `Asia/Rangoon` 双写兼容） | **S** | — |
| 5.2.7 | **换点节奏** `precisionCadence` 四档 `never`（默认）/`session`/`hour`/`day` | **缺失** | 无 | 上游 `cadence.ts:24-43`、`settings.ts:111-122`。补齐：四档 + 持久化 | **M** | — |
| 5.2.8 | **周期种子** `periodSeed = cadence==="never" ? precisionSeed : derivePeriodSeed(precisionSeed,{cadence,index})`；session 用 `storage.session` 随机 uint32 id（`cache:precisionCadence:session`）；hour/day 用 `bucket = floor((now − phase)/P)`，后台持当前桶并镜像 `cache:precisionCadence:bucket` | **缺失** | 无 | 上游 `precision-cadence.ts:42-54`、`background/index.ts:92-98,503-544`。补齐：phase + bucket 派生 + session/bucket 双键 | **M** | 📐规范 |
| 5.2.9 | **`precision-rollover` 一次性闹钟** + `OVERDUE_GRACE_MS = 120_000`（只在闹钟逾期 > 120s 或 spawn 发现时推进） | **缺失** | 无 | 上游 `precision-cadence.ts`、`background/index.ts:503-544`。补齐：`chrome.alarms` 一次性闹钟 + 逾期宽限 | **M** | 🔒权限（`alarms` 已在 manifest） |
| 5.2.10 | **换点推送**：桶变化且点会变时重读设置 → `broadcastSettingsToTabs` + 重注册 Firefox bootstrap；下一闹钟 ≥1 s 后；页面 payload 只含**结果坐标**，无种子/桶/相位 | **缺失** | 无 | 上游 `docs/API.md:1071-1089,519`。补齐：随 5.2.9（Chrome 侧无 bootstrap，仅需广播） | **M** | — |
| 5.2.11 | 站点位置的点也随 cadence 移动 | **缺失** | 无 | 上游 `docs/API.md:519`。补齐：`pickSiteLocation` 结果也过 `resolvePrecision` | **S** | — |
| 5.2.12 | `precisionSeed`（独立于 `accuracySeed`；0=未播种） | **缺失** | 无 | 上游 `settings.ts:340-346`。补齐：独立种子 + 补种逻辑 | **S** | — |
| 5.2.13 | 已知限制（闹钟可能迟到、换点瞬间旧点、Firefox Instant 首屏旧点、多次采样可平均、`maximumAge` 命中回旧点） | **不适用**（文档项） | 无 | 上游 `docs/API.md:1101-1110`。合并时应在 UI 如实说明「多次采样可平均，误差 ≈ r/√n」 | — | 文档项，非实现缺口 |

### 5.3 口径 G13：常量与上限（验收依据）

| # | 常量 | 值 | 合并版现状 | 落点 | 量 |
|---|---|---|---|---|---|
| 5.3.1 | `MAX_FAVORITES` | **50** | 无收藏功能（见 §6.2） | 随 6.2.1 | **S** |
| 5.3.2 | `MAX_SITE_LOCATIONS` | **50** | 无上限（`options.coffee:1146-1167` 只校验 patterns 非空） | `setGeoSpoofConfig` 加 `siteLocations.length <= 50` | **S** |
| 5.3.3 | `MAX_PATTERNS_PER_SITE_LOCATION` | **10** | 无上限 | 同 5.3.2，每条 `patterns.length <= 10` | **S** |
| 5.3.4 | `DEFAULT_ACCURACY_M` | **45** | 合并版默认 **10**（`ui/options.html:670`、`geospoof-content.js:6`） | 改为 45 作为 `auto` 无设置兜底（与 5.1.1 一致） | **S** |
| 5.3.5 | `ACCURACY_GRID_DP` | **1**（约 11 km 网格） | 无 | 随 5.1.4 的 `quantize` | **S** |
| 5.3.6 | 精度合法域 | **`[1, 10000]` 整数** | `>= 0`（`options.coffee:1138`） | 改为 `1..10000` 整数夹取 | **S** |
| 5.3.7 | 半径夹取 | **`[50, 50000]`** m | 无 | 随 5.2.3 | **S** |

---

## 6. 搜索与收藏 / 每站点位置编辑器

> 上游 `background/geocoding.ts` 203 行、`popup/search.ts` 54、`popup/coord-paste.ts` 123、`shared/utils/coordinates.ts` 268、`popup/favorites.ts` 660、`popup/site-locations.ts` 1,629 行。
> **合并版现状**：`#pane-location` 只有 `#geo-lat`/`#geo-lng`/`#geo-accuracy`/`#geo-timezone` 四个数字输入（`ui/options.html:660-681`）+ `#geo-site-locations` 纯文本协议（`options.js:720-741`）。**无城市搜索、无坐标粘贴解析、无收藏、无每站点可视化编辑器**。

### 6.1 城市搜索（Nominatim / OSM）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 6.1.1 | 正向搜索 `https://nominatim.openstreetmap.org/search`（`q, format=json, limit=10, addressdetails=1`，`User-Agent: GeoSpoof-Extension/1.0`）；查询 <3 字符直接返回 `[]` | **缺失** | 无 | 上游 `background/geocoding.ts:13-16,55-239`。补齐：`#pane-location` 加 `#geo-search` 输入 + 结果列表；后台（或 options 页）直接 `fetch` | **M** | 🌐联网／📐规范（Nominatim 要求 UA 与 ≤1 req/s 限速） |
| 6.1.2 | 结果打分（city +10、type city +20、town +15、administrative +10、class place/boundary +5、road/street −20、building/house −20、highway −15、amenity −10、importance×10）后取前 5 | **缺失** | 无 | 上游 `geocoding.ts:55-239`。补齐：打分函数 + `slice(0,5)` | **S** | 📐规范（排序质量直接决定可用性） |
| 6.1.3 | 超时与重试：`GEOCODING_TIMEOUT = 5000`、`MAX_RETRIES = 2`（共 3 次，1 s/2 s 退避）；错误映射 `TIMEOUT`/`NETWORK` | **缺失** | 无 | 上游 `geocoding.ts`。补齐：随 6.1.1 | **S** | — |
| 6.1.4 | 反向地理编码 `nominatim.openstreetmap.org/reverse`，按坐标 4 位小数（~11 m）`reverseGeo:` 键缓存 `storage.session` | **缺失** | 无 | 上游 `getCacheKey`/`sessionGet`/`sessionSet`（`docs/API.md:1164-1172`）。补齐：反向查询 + 缓存键（4 位小数） | **M** | 🌐联网 |
| 6.1.5 | 搜索 UI（每结果真 `<button>` 可达键盘、显示名称 + 5 位小数坐标、`announce` 读屏） | **缺失** | 无 | 上游 `popup/search.ts:1-55`。补齐：可达性合规的结果列表（键盘可达 + `aria-live`） | **S** | 📐规范（无障碍） |

### 6.2 坐标手工输入与粘贴解析

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 6.2.1 | 手工输入纬度 −90..90 / 经度 −180..180 + 校验文案 | **已有** | `ui/options.html:663-668`（`#geo-lat` `min=-90 max=90`、`#geo-lng` `min=-180 max=180`）；`options.coffee:1136-1137` 服务端复校 | — | — | — |
| 6.2.2 | **粘贴解析** `parseCoordinates`：支持「lat, lon」对、度分秒（DMS）、geohash、带 N/S/E/W 标记 | **缺失** | 合并版 `#geo-lat`/`#geo-lng` 是纯 number 输入，粘贴只能填单框 | 上游 `shared/utils/coordinates.ts` 268 行（`parseCoordinates`/`decodeGeohash`）+ `popup/coord-paste.ts` 137 行。补齐：`paste` 事件（**非** `navigator.clipboard.readText()`，免 `clipboardRead` 权限）+ 解析器 | **M** | 📐规范（DMS/geohash 解析边界多） |
| 6.2.3 | `classifyCoordinatePaste` 三态：`fill`（完整坐标，归一化到 6 位小数并同时填两框、直接应用）／`error`（含逗号且有数字、或两半球标记但解析失败 → 阻止粘贴 + 提示）／`passthrough`（单值/普通文本走原生，只改聚焦框） | **缺失** | 无 | 上游 `popup/coord-paste.ts:1-137`。补齐：三态分类 + 阻止/放行 | **M** | 📐规范 |
| 6.2.4 | `#coordsPasteHint` 提示 + `coords_invalidLat`/`coords_invalidLon` | **部分** | 合并版有 `min`/`max` 原生校验，无自定义文案 | 补齐：`setCustomValidity` 或内联提示 | **S** | — |

### 6.3 收藏 favorites（口径 G13：上限 **50**）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 6.3.1 | `Favorite` 模型：`id`（`Date.now().toString()`）、`latitude`、`longitude`、`city`、`country`、`displayName`、`label`（非空覆盖 `city`，`null` 回退 `city`） | **缺失** | 无 | 上游 `settings.ts:42-55`。补齐：`geoSpoof.favorites[]` + 校验 | **M** | — |
| 6.3.2 | `SAVE_FAVORITE` / `REMOVE_FAVORITE` / `RENAME_FAVORITE` | **缺失** | 无 | 上游 `messages.ts:286-303,393-401`。补齐：3 个方法（可直接加到 `options.coffee` 的 geoSpoof 方法族） | **M** | — |
| 6.3.3 | **上限 50** `MAX_FAVORITES` + `AT_CAPACITY` / `STORAGE_ERROR` 错误 | **缺失** | 无 | 口径 G13。补齐：容量校验 + 错误码 | **S** | — |
| 6.3.4 | 收藏 chip 行（`renderFavorites` / `buildChip` / `getChipDisplayText` / `roundCoord`）+ 星标按钮（`handleStarClick` / `isFavorite`） | **缺失** | 无 | 上游 `popup/favorites.ts` 660 行。补齐：chip 行 + 星标切换 | **M** | — |
| 6.3.5 | 内联重命名（`enterRenameMode` / `openChipMenu`）+ 删除确认 | **缺失** | 无 | 上游 `favorites.ts`（`favorites_rename`/`confirmRename`/`delete`）。补齐：随 6.3.4 | **S** | — |
| 6.3.6 | 无障碍（`favorites_chipActiveAriaLabel` / `optionsAriaLabel` / `starAriaLabelSave`/`Remove`） | **缺失** | 无 | 上游 `_locales/en/messages.json` 8 个 `favorites_*` 键。补齐：随 6.3.4 | **S** | 📐规范 |

### 6.4 每站点位置编辑器（上游 `site-locations.ts` 1,629 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 6.4.1 | 列表屏：`siteLocation_sectionTitle`/`sectionDesc`/`noLocations`/`add`/`countLocations`/`countLocationsOne`/`listAriaLabel` | **部分** | 合并版只有 `#geo-site-locations` 一个 textarea（`ui/options.html:695-699`），无列表屏 | 上游 `popup/site-locations.ts` + `popup.html:612-1319`。补齐：列表屏（每行显示站点/地点/来源/状态） | **M** | — |
| 6.4.2 | 编辑器：Sites 输入多 chip（逗号或逐条添加；site groups / list link 可作一个 token，≤10） | **部分** | 合并版用 `patterns` 逗号分隔（`options.js:732`），无 chip 交互、无 site groups token | 上游 `siteLocation_sitesLabel`/`syntaxSeveral`/`Notes`。补齐：chip 输入组件 | **M** | — |
| 6.4.3 | Location 字段：城市搜索（复用 6.1）或从 Favorites 选（`siteLocation_favorites`）+ `✕` 清空 + Save 需至少一站点 + 一个地点 | **缺失** | 无 | 上游 `siteLocation_searchLabel`/`favorites`。补齐：随 6.1 + 6.3 | **M** | 🌐联网 |
| 6.4.4 | 后台重校验 + 解析时区（拒绝 fallback → `TIMEZONE_UNAVAILABLE`）+ 解析 accuracy | **部分** | 合并版 `setGeoSpoofConfig` 校验经纬度与时区范围（`options.coffee:1146-1167`），但**无时区解析**（`siteLocations` 存的是数字 `tzOffset`，非 IANA） | 上游 `SAVE_SITE_LOCATION` 后台解析 IANA 时区（`docs/API.md:991-1044`）。补齐：随 4.10 的时区解析 | **M** | — |
| 6.4.5 | 错误码 `INVALID_PATTERN` / `PATTERN_IN_USE`（带 `ownerId`）/ `AT_CAPACITY` / `TOO_MANY_PATTERNS` / `INVALID_LOCATION` / `TIMEZONE_UNAVAILABLE` / `STORAGE_ERROR` / `SUPERSEDED` | **缺失** | 合并版只有通用 `Error` 文本（`options.coffee:1155-1159`） | 上游 `messages.ts:393-442`。补齐：结构化错误码 + UI 文案映射 | **S** | — |
| 6.4.6 | Main 页站点提醒（`siteLocation_edit` / `useMain` / `hintVpn` / `reloadHint`） | **缺失** | 合并版无「当前站点是否有独立位置」提示 | 上游 `popup.html:318-350`。补齐：需 popup 侧（合并版 popup 无位置区块）或 options 页顶部提示 | **M** | — |
| 6.4.7 | 每行状态显示（`statusSite` / `notUsed` / `notUsedOn` / `somePages` / `somePagesOn` / `srcMain` / `srcSite` / `srcEntry`） | **缺失** | 无 | 上游 `site-locations.ts`（`siteLocation_filtersMark` 逻辑 605-648）。补齐：随 6.4.1 | **M** | — |

---

## 7. 界面与状态

> 上游 `assets/popup.html` 2,108 行 + `assets/popup.css` 3,350 行 + `src/popup/` 34 个 `.ts` / 9,890 行。
> **合并版现状**：无独立 popup 伪装界面，全部能力落在 `ui/options.html` 的 2 个 pane（`#pane-location` 10 控件、`#pane-signals` 6 控件，T3 §1.5/§1.6）；popup 只有站点代理（`ui/popup.html` 6 控件）。

### 7.1 四视图（上游 `views.ts` 142 行）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 7.1.1 | `main` 视图（Protection 卡 / Location 卡 / VPN 同步 / 输入模式 tab / 搜索面板 / 坐标面板 / 警告 / 页脚） | **部分** | 合并版 `#pane-location` 覆盖了 Location 卡与坐标面板的**最小子集**（10 控件），无 Protection 卡（无 WebRTC 开关在 location pane，在 signals pane）、无 VPN、无搜索、无警告 | 上游 `popup.html:164-600`。补齐：若做完整对齐需新建 popup 伪装视图；**最小可用**可继续用 options pane，但需补 4 项：`warning_noLocationSet`（启用但无坐标）、`warning_refreshPage`（改后需刷新）、`#restrictedPageNotice`、`#injectionWarning` | **M**（最小）/ **L**（完整） | ⚠️回归（`ui/popup.html` 现只有站点代理，加视图需重排 368px 布局） |
| 7.1.2 | `filters`（Sites）视图（本站点卡 / Site rules 卡 / Filters 屏 / site groups 浏览 / per-site 屏 / 每站点编辑器） | **部分** | 合并版 `#geo-scope-mode` + `#geo-scope-list` + `#geo-site-locations` 三个控件，无本站点卡、无 site groups、无可视化编辑器 | 上游 `popup.html:601-1329`。补齐：见 §3.3、§3.4、§6.4 | **L** | — |
| 7.1.3 | `details` 视图（Protection Details：位置/时区/WebRTC/**逐 API 覆盖状态**） | **缺失** | 无任何 Details 视图 | 上游 `popup/ui.ts:13-430`：`buildApiGroups` 列 8 组共 **71 项**（geolocation 15、dateTime 13、temporal 5、xslt 3、workers 2、locale 20、webrtc 3、antifingerprint 9）。补齐：`#pane-location` 或 `#pane-signals` 加「当前生效的覆盖项」折叠列表（可直接由注入层上报实际安装的 API 名） | **M** | 📐规范（需注入层导出「已安装清单」） |
| 7.1.4 | `settings` 视图（What sites see / Advanced / General 三分组） | **部分** | 合并版 `#pane-location` + `#pane-signals` 覆盖 What sites see 的子集（坐标/时区/scope/siteLocations/locale/worker/webrtc/antifp）；无 Advanced（debugger/early-tz）、无 General（theme/uiLanguage/debugLogging/verbosity） | 上游 `popup.html:1363-2140`。补齐：Advanced 见 2.4.6；General 见 7.4 | **M** | — |
| 7.1.5 | 子屏：Filters 列表屏 / per-site 屏 / 每站点编辑器 / **Randomize location 子屏** / Onboarding 对话框 / 评价弹窗 / vpnPromo / iosPromo | **部分** | 合并版无任何子屏 | 上游 `popup.html:1858`（`#randomizeScreen`）等。补齐：Randomize 子屏见 §5.2；其余见 7.5/7.6 | **L** | — |
| 7.1.6 | Settings 返回原 tab（`settingsOrigin`）+ `aria-current`/`hidden`/焦点同步 | **缺失** | 合并版 `#pane-*` 用 `hidden` 属性 + `aria-current`（`ui/options.js:56-73`），**无焦点管理** | 上游 `views.ts:78-117`。补齐：切 pane 时把焦点移到 pane 标题（`tabindex="-1"` + `.focus()`） | **S** | 📐规范（无障碍） |
| 7.1.7 | 行样式 `.value-row`（镜像文本 + 透明覆盖的真 `<select>`，点击整行开原生菜单） | **不适用** | 合并版用标准 `<select>`（`ui/options.html` 多处），功能等价 | — | — | 纯视觉风格差异，非能力缺口 |

### 7.2 Badge（口径 G11：**4 个视觉态**）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 7.2.1 | **`✓` 绿**（生效：总开关开 且该 tab 在范围内） | **缺失** | 合并版 `chrome.action` badge 只被 ZeroOmega 域使用（站点代理/错误计数/检查态），**无任何 GeoSpoof 状态**（`background.coffee:171-195` 的 `setBadge` 只处理代理不可控） | 上游 `badge.ts:29-35,70-75`。补齐：`setBadgeText({text:'✓'})` + `setBadgeBackgroundColor({color:'#34c759'})`，按 tab 判定 `Effective_Enabled` | **M** | ⚠️回归（与 ZeroOmega 的 badge 语义冲突：同一 action 只能有一个 badge，需设计合并优先级） |
| 7.2.2 | **`•` 灰蓝**（出范围：总开关开但该 tab 不在范围——allowlist 未命中 / denylist 命中 / 受限 URL） | **缺失** | 无 | 上游 `badge.ts:29-35`（色 `#5b7083`）。补齐：随 7.2.1 | **S**（含在 7.2.1） | ⚠️回归（同上） |
| 7.2.3 | **空灰**（总关：master off，全 tab） | **缺失** | 无 | 上游 `badge.ts:29-35`。补齐：随 7.2.1 | **S**（含在 7.2.1） | — |
| 7.2.4 | **橙 `!`**（注入失败：`ALARM_DELAYS=[500,1500,3500]` ms 三次重试均未检测到注入，或 tab 已关；成功则清闹钟 + 补推设置 + 转绿 `✓`） | **缺失** | 无 | 上游 `index.ts:174-219,429-488`。补齐：注入确认握手 + 三次重试闹钟 | **M** | 🔒权限（`alarms` 已有）／📐规范 |
| 7.2.5 | **「4 态 vs 现状」差异行**（口径 G11 明确要求） | **缺失** | 合并版 badge 现状：仅 ZeroOmega 域的「代理不可控 `=`/`?`/`X`」+「错误计数」+「检查态 `#`」+「结果 profile 名 4 字符」；**GeoSpoof 0 态** | 需新增 4 态并与既有 4 类 badge 共存。建议方案：GeoSpoof 生效时以 GeoSpoof 态优先（`✓`/`•`/`!`），总关时回落到 ZeroOmega 态；两者都需 badge 时用 `•`（GeoSpoof 出范围）+ 标题承载代理信息 | **M** | ⚠️回归（既有 `spoof-flow` 未测 badge；新增后需确认不破坏 ZeroOmega 的 `e2e/run.js` 断言） |
| 7.2.6 | 每 tab 标题（`badge_titleSiteLocation` `"<place> on <host>"`，否则 `extensionName`） | **缺失** | 合并版 action 标题由 ZeroOmega 的 `browserAction_titleWithResult` 独占（`background.coffee:215-219`） | 上游 `badge.ts:100-168`（`applyTabIndicator` 一次解析同时写 badge 与标题）。补齐：标题需拼接或分时段切换 | **M** | ⚠️回归（标题冲突同 7.2.5） |
| 7.2.7 | 颜色**从不作为唯一信号**（配色 + 文字双编码） | **缺失** | 无 | 上游 `badge.ts` 设计原则（`docs/API.md`）。补齐：随 7.2.1，确保每态有可辨文字 | **S** | 📐规范（无障碍） |
| 7.2.8 | 移动端无 action badge API 时特性探测并吞掉 rejection | **缺失** | 合并版无该探测 | 上游 `badge.ts:37-60`（如 Quetta）。补齐：`chrome.action.setBadgeText?.()` 可选链 + `.catch()` | **S** | 📐规范（防「Uncaught (in promise)」洪泛卡死 SW） |

### 7.3 测试链接（口径 G12：**只有 1 条**）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 7.3.1 | `testLinks_verify` → `https://www.geospoof.com/verify`（**源码实测仅此 1 条**；USER_GUIDE 描述的 Geolocation/Timezone/IP Leak 三条与源码不符） | **缺失** | 合并版 `#pane-about` 无验证链接（`ui/options.html:770-788`） | 口径 G12：按源码实现**1 条**「验证伪装」链接。补齐：`#pane-about` 或 `#pane-location` 加外链。注意：上游指向 geospoof.com，合并版应改为自有说明页或本地自检页 | **S** | 🌐联网（外链）／⚠️不得照抄上游域名（属他人产品） |
| 7.3.2 | `support_needHelp` → `https://www.geospoof.com/support` | **缺失** | 无 | 上游 `popup/website-links.ts:38-102`。补齐：可选（合并版应有自己的支持入口，如本仓库 issues） | **S** | 🌐联网 |
| 7.3.3 | `support_review` 评价弹窗（`review_modal_*` 6 键） | **不适用** | 无 | 上游用于 App Store 评价引导。合并版不经 App Store 分发，**不适用** | — | 口径 G2：商店/推广类，非能力 |
| 7.3.4 | `data-localize-href` 按 UI locale 改写站点路径（`/verify`、`/support` 支持 `en` 裸路径与 8 语言；`nl/sv/vi` 回退英文） | **不适用** | 无 | 上游 `website-links.ts:38-102`。合并版无多语言 UI（见 ZeroOmega 域 §8.4），**不适用** | — | 依赖 UI 本地化前提 |

### 7.4 General 设置（theme / uiLanguage / debugLogging / verbosity）

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 7.4.1 | `theme`（`system`/`light`/`dark`） | **部分** | 合并版 `ui/options.html:30-49` 用 `@media (prefers-color-scheme: dark)` **只跟随系统**，无手动覆盖 | 上游 `settings.ts:305-306`。补齐：`<html data-theme>` + 3 态选择器 + `localStorage` 记忆 | **S** | — |
| 7.4.2 | `uiLanguage`（弹窗 UI 语言覆盖，空=跟随浏览器；13 个内名选项） | **缺失** | 合并版 UI 硬编码中文（同 ZeroOmega 域 §8.4） | 上游 `shared/i18n/locales.ts:23-37` + `popup/i18n.ts` 218 行。补齐：与 ZeroOmega 域 §8.4 合并做 | **L**（共享） | ⚠️回归（全量文案替换） |
| 7.4.3 | `debugLogging`（调试日志开关） | **缺失** | 无 | 上游 `settings.ts:301-302`。补齐：`localStorage` 开关 + 注入层 `console` 埋点 | **S** | — |
| 7.4.4 | `verbosityLevel`（`ERROR`/`WARN`/`INFO`/`DEBUG`/`TRACE` 五档，仅 `debugLogging` 开时显示） | **缺失** | 无 | 上游 `shared/utils/debug-logger.ts:25-36`。补齐：随 7.4.3 | **S** | — |

### 7.5 Onboarding 与多语言

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 7.5.1 | Onboarding 原生 `<dialog>`（3 步：选输入方式 / 开 Location Protection / 可选 WebRTC；`showModal` + 焦点困住 + Escape 可关；**任何关闭方式都算完成**） | **缺失** | 合并版无引导 | 上游 `popup/onboarding.ts:1-48` + `onboarding_*` 8 键。补齐：首启用 `<dialog>` 三步引导 + `onboardingCompleted` 持久化 | **M** | 📐规范（`<dialog>` 焦点语义） |
| 7.5.2 | `onboardingCompleted` 字段 + `dismissed` 防重开 | **缺失** | 无 | 上游 `settings.ts:221-222`。补齐：随 7.5.1 | **S** | — |
| 7.5.3 | **13 语言 × 314 键**（`de en es fr id ja nl pt_BR ru sv vi zh_CN zh_TW`，每目录 314 键，键集合一致） | **部分**（口径 G3） | 合并版 `ui/*.html` 硬编码中文；`src/omega-locales/` 有 **27** 个语言的 ZeroOmega 词条（与 GeoSpoof 的 314 键无关） | 上游 `_locales/` 13 目录各 **314** 键，覆盖 **314/314**（`tests/unit/locales.unit.test.ts` 守卫键一致）。补齐：新建 GeoSpoof 域词条集（314 键量级），或与 ZeroOmega 域 §8.4 统一为单一 `ui/i18n.js` 字典 | **L** | ⚠️回归（同 §8.4） |
| 7.5.4 | 中文按 script 归一（`hant`/`zh_HK`/`zh_MO`/`zh_TW` → `zh_TW`，其余 Simplified） | **缺失** | 无 | 上游 `locales.ts:59-134`。补齐：随 7.5.3 | **S** | — |
| 7.5.5 | `toAppleLocaleCode`（`pt_BR→pt-BR`、`zh_CN→zh-Hans`、`zh_TW→zh-Hant`） | **不适用** | 无 | 上游用于 Apple 目录映射。合并版无 Safari/App 目标 | — | 口径 G2/G14 |

### 7.6 隐私与边界声明

| # | 功能项 | 状态 | 当前落点 | 缺失时实现落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 7.6.1 | 隐私边界说明（不改 IP、默认不改语言、不绕过服务端检测、不追踪/不遥测、不提供取证级反指纹） | **缺失** | 合并版 `#pane-about` 只有一句「规则与设置只保存在浏览器本地」（`ui/options.html:786`） | 上游 `PRIVACY_POLICY.md` 23 节 + `README.md:109-118`。补齐：`#pane-about` 加「能力边界」小节（5 条） | **S** | — |
| 7.6.2 | 外发请求清单（Nominatim、`cdn.geospoof.com/geo-tz`、site groups 指针、list link 主机、IP echo 4 + geo 4） | **缺失** | 合并版外发请求仅 `Accept-Language` DNR（无网络） | 上游 `PRIVACY_POLICY.md`。补齐：若实现 §4/§6 后必须在 UI 列明外发域名 | **S** | 🌐联网 |
| 7.6.3 | 15 条已知限制清单（worker 矩阵、XSLT 边界、冷启动竞争、跨源 iframe、SharedArrayBuffer 计时、IP 与位置不一致等） | **缺失** | 无 | 上游 `docs/API.md:1195+`。补齐：`#pane-about` 或独立「已知限制」段落 | **S** | — |

---

## 8. 不适用清单

> 口径 G2：**「Pro 付费」不得记成「原版仅 Pro」**。P1–P9 的 gating 全部在 `__SAFARI__` 编译门内；Firefox 与 Chrome 构建中该整段被编译掉，能力本身**免费**（`docs/API.md:1034`、`resolver.ts:182-188`、`offset.ts:198-205`、`scope.ts:508-512`、`docs/SITE_FILTERS.md:226-228`）。
> 口径 G14：引擎专属按 T2 §10.4 归类，不混入通用功能。

### 8.1 Safari 专属（S1–S7）

| # | 能力 | 上游证据 | 状态 | 合并版不适用原因 |
|---|---|---|---|---|
| S1 | Safari 构建：剔除 `privacy`/`proxy`/`idle`，加 `nativeMessaging` + `declarativeNetRequestWithHostAccess`，`background.scripts` + `persistent:false` | `src/build/manifest.ts:254-346`；`package.json:15` | **不适用** | 合并版是 Chrome/Firefox 扩展，未构建 Safari 目标（无 `.app` 容器、无 `SafariWebExtensionHandler`） |
| S2 | App→扩展设置桥：`app-bridge.ts` 638 行（`adoptPendingSettingsFromApp` 9 步、`REGION_UPDATE`、`pending.*`、`regionWanted`、逐项采用、`max(Date.now(),prev+1)` 时间戳裁决） | `background/app-bridge.ts:126,196-655` | **不适用** | 合并版没有向扩展写设置的伴随 App，也无 App Group UserDefaults 通道 |
| S3 | `autoSyncBlocked` / `proFeaturesBlocked` 两个 App→扩展字段 + 6 个 `computeEffective*` 门 | `settings.ts:283-300`；`scope.ts:501-548`；`resolver.ts:182-190,370+`；`offset.ts:183-206` | **不适用** | 合并版无订阅/权益校验来源，无人设置这两个字段；能力本体在 Chrome/Firefox 原版即免费（口径 G2） |
| S4 | `website-access.ts` 144 行：向 App 回报 Safari 每站点网站访问同意状态 | `background/website-access.ts:1-40` | **不适用** | 依赖 Safari `permissions` 语义与 App 观察者（SFSafariExtensionManager），合并版无此消费者 |
| S5 | 托管激活握手：`activation-responder.ts` 140 行 + `shared/activation-protocol.ts`，仅 `geospoof.com/activate` 顶层页 `postMessage` 应答 `GEOSPOOF_ACTIVATION_READY` | `activation-responder.ts:10-14`；`docs/API.md:599-647` | **不适用** | 该路由只服务 iOS onboarding 与 Safari 扩展 IAP 流程；合并版无对应站点/App |
| S6 | Safari 引擎降级路径（`storage.session` 生命周期未验证、`modifyHeaders` 不可靠、无 proxy watcher、无 `idle`、WebRTC 仅内容脚本层） | `docs/API.md:1106`；`accept-language.ts:29-31,49-53`；`docs/VPN_SYNC.md:133-136` | **不适用** | Safari 引擎差异说明；Chrome 不适用这些降级路径 |
| S7 | Safari 权限 FAQ / App Store 商店物料 / `site-groups/safari-forms.json` | `docs/USER_GUIDE.md:206-234`；`assets/site-groups/safari-forms.json` | **不适用** | 合并版不经 App Store 分发，无 Safari 权限提示 |

### 8.2 iOS / iPadOS GPS（G1–G3）

| # | 能力 | 上游证据 | 状态 | 合并版不适用原因 |
|---|---|---|---|---|
| G1 | **GeoSpoof GPS**：移动 iPhone/iPad **真实系统级 GPS**（全设备 App 生效）；Mac 伴生 App 驱动、一次性安全配对、可逆、无越狱；Pro 功能，**闭源**；部分功能依赖 `push.geospoof.com` 与 Apple 签名购买凭证 | `README.md:149-162,206-212`；`PRIVACY_POLICY.md`（GPS 段） | **不适用** | **独立闭源桌面/手机产品**，不在扩展开源仓库内；合并版只是浏览器扩展（MV3），无 iOS 设备端能力、无 OS 级定位权限 |
| G2 | 原生 iOS/macOS App（曾在 `safari/`，MIT 至 2026-09-13；已抽出为专有）+ 站点 `site/` | `README.md:206-212` | **不适用** | 不在本仓库；合并版无原生 App 目标 |
| G3 | 弹窗内推广位 `iosPromo_text`（→ App Store） | `popup.html:527-545`；`_locales/en/messages.json` | **不适用** | 纯 App 推广链接；合并版无 App Store 商品页 |

### 8.3 引擎专属能力归类（口径 G14，不混入通用功能）

| # | 能力 | 引擎 | 状态 | 合并版（仅 Chrome）判定与落点 | 量 | 风险 |
|---|---|---|---|---|---|---|
| 8.3.1 | Engine-level `chrome.debugger` / CDP timezone（§2.4） | **Chromium only** | **缺失**（可做） | Chrome 可做但需新增 `debugger` 权限（Chrome 要求 required，不可 optional）→ 已在 §2.4.1 给落点；`webNavigation` 走 optional → §2.4.3 | **L** | 🔒权限（`debugger` 触发调试条） |
| 8.3.2 | `options_ui` 移动 Chromium 选项页入口（专治 Android Chromium 弹窗内输入框不弹虚拟键盘） | **Chromium only** | **已有** | `manifest.ts:398-418`。合并版 `manifest-chrome.json:31-35` 已有 `options_page` + `options_ui.page` 且 `open_in_tab:true`（第 34 行），移动端行为已覆盖 | — | — |
| 8.3.3 | `webRequest.filterResponseData` worker 注入 | **Firefox only** | **不适用** | `manifest.ts:147-188`；Chrome 无此 API。见 §2.3.5 | — | 平台边界 |
| 8.3.4 | `userScripts` Instant timezone protection | **Firefox only**（optional-only） | **不适用** | `manifest.ts:189-201`；Chrome 的 `userScripts` 语义不同且需 `scripting` 权限。见 §1.10.2 | — | 平台边界 |
| 8.3.5 | `webRequest.onBeforeSendHeaders` 改 Accept-Language | **Firefox only** | **不适用** | `accept-language.ts:14-17`；Chrome MV3 用 `declarativeNetRequest`（合并版已用，见 §2.1.6） | — | 平台边界 |
| 8.3.6 | `privacy.network.webRTCIPHandlingPolicy` 浏览器层 | **Firefox only**（Chrome 有 `privacy` 但无此子项；Safari 无） | **不适用**（Chrome 侧） | Chrome **无** `privacy.network.webRTCIPHandlingPolicy`；该子能力仅 Firefox 实现 → §2.2.1 已标注「不适用」。**Chrome 侧 WebRTC 只能靠内容脚本层**（§2.2.2/§2.2.3） | — | 平台边界 |
| 8.3.7 | `proxy.settings.onChange` 监听 | Chromium / Firefox 桌面 | **缺失**（可做） | Chrome 可用 → §4.7 判「缺失 + M」 | **M** | ⚠️回归（与既有 `watchProxyChange` 共用 onChange） |
| 8.3.8 | XSLT / EXSLT 实际生效 | **Gecko only**（Chromium/WebKit 无 EXSLT） | **不适用** | `xslt-overrides.ts:1-22`；Chrome 无 EXSLT，包装后为无害透传 → §1.7.1 已标注 | — | 平台边界 |
| 8.3.9 | `idle` API（活动触发） | Chromium / Firefox | **缺失**（可做） | Chrome 可用 → §4.8 判「缺失 + M + 🔒权限」 | **M** | 🔒权限（`idle`） |

### 8.4 Pro 付费项的正确判定（口径 G2 专项）

> **不得写「原版仅 Pro」。** 下表列出 P1–P9，并给出**合并版侧应判的状态**（能力本体在 Chrome 免费可用）。

| # | 上游 Pro 项（仅 Safari/iOS gating） | 上游 gating 证据 | **合并版应判** | 对应矩阵行 |
|---|---|---|---|---|
| P1 | Per-site filtering（Allowlist/Denylist、Filters 全部形态含 `=` 精确、site groups、list from link） | `proFeaturesBlocked` → `computeEffectiveEnabled` 强制 `scopeMode:'all'` | **部分**（scopeMode 三态已有；`=` 精确已有；site groups / list link / 路径 / 端口 / scheme / IDN 缺失） | §3.1、§3.2、§3.3、§3.4 |
| P2 | Per-site locations（`siteLocations` 覆盖） | `computeEffectiveSiteLocations` 置空 | **部分**（有基础覆盖，无 6 级优先级、无可视化编辑器、label 不参与注入） | §3.5、§6.4 |
| P3 | Custom accuracy（`fixed`/`range`） | `computeEffectiveAccuracySetting` 强制 `{mode:'auto'}` | **部分**（`fixed` 有但无 1..10000 夹取；`auto`/`range` 缺失） | §5.1 |
| P4 | Randomize location（近似点）+ cadence | `computeEffectiveLocationPrecision` 强制 `exact` | **缺失**（全无） | §5.2 |
| P5 | Reported Language（`match`/`custom`） | `computeEffectiveLocaleSpoofing` 强制 `off` | **部分**（有 `custom` 简化版，无 `match`，覆盖面远小于上游） | §2.1 |
| P6 | Preserve location prompts | `computeEffectivePreserveGeoPrompt` 强制 false | **缺失** | §1.1.6 |
| P7 | 自动后台 VPN 同步 | `autoSyncBlocked` 阻断启动自动同步 | **缺失** | §4 |
| P8 | GeoSpoof GPS 设备级定位 / 路线回放 / 锁屏路线卡 | `README.md:149-162` | **不适用**（闭源独立产品，见 G1） | §8.2 G1 |
| P9 | Pro 提示 UI（`settings_proNote`/`siteLocation_proNote`/`aria-disabled` 锁） | `popup.html:1397,798` | **不适用**（合并版无订阅体系，不应有 Pro 锁） | — |

---

## 9. 缺口计数汇总（GeoSpoof 域）

> 计数口径：脚本逐行解析表格，取第 3 列起首个 `已有/部分/缺失/不适用` token（剥离 `**`）。**不含 §8 不适用清单本身与 §9 汇总表**（避免重复计数）。

### 9.1 按章节统计（精确值）

| 章节 | 功能项 | 已有 | 部分 | 缺失 | 不适用 |
|---|---|---|---|---|---|
| §1.1 Geolocation | 6 | 0 | 2 | 4 | 0 |
| §1.2 permissions | 3 | 1 | 1 | 1 | 0 |
| §1.3 Date | 9 | 4 | 3 | 2 | 0 |
| §1.4 sub-minute 偏移 | 2 | 0 | 0 | 2 | 0 |
| §1.5 Intl | 5 | 1 | 3 | 1 | 0 |
| §1.6 Temporal | 3 | 0 | 1 | 2 | 0 |
| §1.7 XSLT | 1 | 0 | 0 | 1 | 0 |
| §1.8 lastModified | 2 | 0 | 0 | 2 | 0 |
| §1.9 iframe/DOM | 4 | 1 | 1 | 2 | 0 |
| §1.10 启动时序 | 4 | 0 | 2 | 1 | 1 |
| **§1 小计** | **39** | **7** | **13** | **18** | **1** |
| §2.1 Reported Language | 15 | 1 | 6 | 6 | 2 |
| §2.2 WebRTC | 6 | 0 | 2 | 4 | 0 |
| §2.3 Worker | 7 | 0 | 4 | 2 | 1 |
| §2.4 engine-level debugger | 7 | 1 | 0 | 6 | 0 |
| §2.5 Function masking | 12 | 1 | 2 | 9 | 0 |
| **§2 小计** | **47** | **3** | **14** | **27** | **3** |
| §3.1 scopeMode | 5 | 3 | 2 | 0 | 0 |
| §3.2 pattern 语法 | 12 | 3 | 3 | 6 | 0 |
| §3.3 site groups | 7 | 0 | 0 | 7 | 0 |
| §3.4 list from link | 6 | 0 | 0 | 6 | 0 |
| §3.5 优先级 | 8 | 0 | 5 | 3 | 0 |
| **§3 小计** | **38** | **6** | **10** | **22** | **0** |
| §4 VPN 同步 | 16 | 0 | 0 | 15 | 1 |
| §5.1 accuracy | 6 | 0 | 1 | 5 | 0 |
| §5.2 随机化 | 13 | 0 | 1 | 11 | 1 |
| §5.3 G13 常量 | 7 | 0 | 0 | 7 | 0 |
| **§5 小计** | **26** | **0** | **2** | **23** | **1** |
| §6.1 城市搜索 | 5 | 0 | 0 | 5 | 0 |
| §6.2 坐标输入/粘贴 | 4 | 1 | 1 | 2 | 0 |
| §6.3 收藏 | 6 | 0 | 0 | 6 | 0 |
| §6.4 每站点编辑器 | 7 | 0 | 3 | 4 | 0 |
| **§6 小计** | **22** | **1** | **4** | **17** | **0** |
| §7.1 四视图 | 7 | 0 | 4 | 2 | 1 |
| §7.2 Badge | 8 | 0 | 0 | 8 | 0 |
| §7.3 测试链接 | 4 | 0 | 0 | 2 | 2 |
| §7.4 General 设置 | 4 | 0 | 1 | 3 | 0 |
| §7.5 Onboarding/多语言 | 5 | 0 | 1 | 3 | 1 |
| §7.6 隐私边界 | 3 | 0 | 0 | 3 | 0 |
| **§7 小计** | **31** | **0** | **6** | **21** | **4** |
| **合计（§1–§7）** | **212** | **17** | **49** | **136** | **10** |

> 校验：17 + 49 + 136 + 10 = 212 ✓（脚本实测）

### 9.2 关键缺口计数

| 维度 | 数量 | 明细 |
|---|---|---|
| **GeoSpoof 域功能行** | **212** | 见 9.1（不含 §8 的 26 条不适用清单与 §9 汇总表） |
| **缺失** | **136** | 集中在 §2.5 反指纹（9）、§7.2 Badge（8）、§3.3 site groups（7）、§5.3 常量（7）、§3.4 list link（6）、§6.3 收藏（6）、§2.4 debugger（6）、§2.1 语言（6）、§3.2 pattern（6）、§1.1 Geolocation（4） |
| **部分** | **49** | 含口径 G4（§2.2 拆 3 行：2.2.1/2.2.2/2.2.3）、G5（2.1.6）、G7（1.3.2 `Date.parse`、1.6.1 Temporal）、G8（3.5.1 优先级） |
| **不适用** | **10** | 1.10.2（Firefox userScripts）、2.1.14/2.1.15（UI 语言/文档项）、2.3.5（Firefox filterResponseData）、4.16（引擎差异）、5.2.13（文档项）、7.1.7（视觉风格）、7.3.3/7.3.4（商店推广）、7.5.5（Apple locale） |
| **§8 不适用清单** | **26 条** | S1–S7（7）+ G1–G3（3）+ 引擎归类 8.3.1–8.3.9（9）+ Pro 判定 P1–P9（9，状态已映射回正文） |
| **口径 G4 落地** | **3 行** | 2.2.1 浏览器层（Chrome 侧不适用）／2.2.2 构造包装（部分，缺空 `iceServers`）／2.2.3 `getStats` 剥离（缺失） |
| **口径 G5 落地** | **1 行** | 2.1.6（部分，落点写引擎分支） |
| **口径 G6 落地** | **15 行** | §2.1.1–2.1.15（含 `toLocale*` 4 项、`localeCompare`、大小写转换 2 项） |
| **口径 G7 落地** | **2 行** | 1.3.2（`Date.parse` 部分）、1.6.1（`Temporal.Now.instant` 部分） |
| **口径 G8 落地** | **1 行** | 3.5.1（部分，落点写显式优先级比较器） |
| **口径 G9 落地** | **16 行** | §4.1–4.16 全部（4 IP echo／4 geo／30 天缓存／单飞+Abort／60s 冷却／四参数闸门／双 watcher／三级时区 hint／三路径／4 错误码／UI／常量） |
| **口径 G10 落地** | **19 行** | §5.1（6）+ §5.2（13） |
| **口径 G11 落地** | **8 行** | §7.2.1–7.2.8（含 7.2.5「4 态 vs 现状」差异行） |
| **口径 G13 落地** | **7 行** | §5.3.1–5.3.7 逐常量（MAX_FAVORITES 50／MAX_SITE_LOCATIONS 50／MAX_PATTERNS 10／DEFAULT_ACCURACY_M 45／ACCURACY_GRID_DP 1／精度域 1..10000／半径 50..50000） |
| **需新增权限** | **3 项** | `debugger`（§2.4.1，required）／`webNavigation`（§2.4.3，optional）／`idle`（§4.8）；`privacy`（§2.2.1）在 Chrome 侧**不适用** |
| **需外部服务** | **6 类** | Nominatim（正/反）／IP echo 4 端点／geo 4 服务／`cdn.geospoof.com/geo-tz` 分片／`cdn.geospoof.com/site-groups` 指针／list link 主机 |

### 9.3 工作量分布（185 个待办项）

| 量级 | 数量 | 代表项 |
|---|---|---|
| **S** | **96** | 1.1.2/1.1.5/1.2.1、1.3.2/1.3.3/1.3.7、1.5.3/1.5.5、1.6.2/1.6.3、1.9.3、1.10.3、2.1.2/2.1.5/2.1.7–2.1.12、2.2.2/2.2.4、2.5.2/2.5.5–2.5.7/2.5.9/2.5.11、3.1.5、3.2.4/3.2.5/3.2.9/3.2.11、3.3.6、3.4.3–3.4.6、3.5.2/3.5.3/3.5.4/3.5.6/3.5.7、4.4/4.13/4.15、5.1.2/5.1.3/5.1.5/5.1.6、5.2.1/5.2.3–5.2.6/5.2.11/5.2.12、5.3.1–5.3.7、6.1.2/6.1.3/6.1.5、6.2.4、6.3.3/6.3.5/6.3.6、6.4.5、7.1.6、7.2.2/7.2.3/7.2.7/7.2.8、7.3.1/7.3.2、7.4.1/7.4.3/7.4.4、7.5.2/7.5.4、7.6.1–7.6.3 |
| **M** | **73** | 1.1.1/1.1.3/1.1.4/1.1.6、1.3.1/1.3.8、1.4.1、1.5.2/1.5.4、1.6.1、1.7.1、1.8.1/1.8.2、1.10.4、2.1.1/2.1.13、2.2.3/2.2.5、2.3.1/2.3.3、2.4.2/2.4.3/2.4.5、2.5.3/2.5.4/2.5.10、3.1.4、3.2.6/3.2.10、3.3.2/3.3.3/3.3.5/3.3.7、3.4.1、3.5.1/3.5.8、4.3/4.5/4.7/4.8/4.9/4.11/4.12/4.14、5.1.1/5.1.4、5.2.2/5.2.7/5.2.8/5.2.9/5.2.10、6.1.1/6.1.4、6.2.2/6.2.3、6.3.1/6.3.2/6.3.4、6.4.1/6.4.2/6.4.3/6.4.4/6.4.6/6.4.7、7.1.1/7.1.3/7.1.4、7.2.1/7.2.4/7.2.5/7.2.6、7.5.1 |
| **L** | **16** | **2.1.1**（`match` 模式 + 时区→国家→语言映射）／**2.3.4**（worker relay）／**2.4.1**（engine-level debugger）／**2.5.8**（F1–F8）／**3.3.1**（site groups 1,555 组）／**3.3.4**（每周更新）／**3.4.2**（list from link 4 格式）／**4.1**（IP 检测 4 端点 failover）／**4.2**（geo 4 服务 Promise.any）／**4.6**（resync 九步闸门）／**4.10**（时区三级 hint 含离线数据）／**7.1.2**（filters 视图）／**7.4.2**（uiLanguage）／**7.5.3**（13×314 键）／**1.9.1**（完整 iframe 级联，若选完整方案）／**1.9.2**（DOM 插入 9 入口） |
| 未标量级 | **27** | 多为「不适用」行与「含在 X」的复用项 |

> 校验：96 + 73 + 16 = 185 ✓（待办项总数）

### 9.4 与 T2/T3 的数量对账

| 项 | T2 报告 | 本矩阵 | 差异说明 |
|---|---|---|---|
| Settings 顶层字段 | 29 | §5.1（accuracy 相关）+ §5.2（precision 相关）+ §6.3（favorites）+ §3.1（scope）+ §3.5（siteLocations）+ §2.1（locale）+ §2.2（webrtc）+ §1.1.6（preservePrompt）+ §1.10.4（revision）分散覆盖 | 按功能域拆分而非按字段排列（避免一个字段散落多行重复计数） |
| content+injected 模块 | 29（2+27） | §1（10 小节）+ §2.3/§2.4/§2.5 | 一致 |
| 四视图 | main/filters/details/settings | §7.1 逐 7 行 | 一致（含子屏 7.1.5） |
| badge | 4 视觉态（T2 §12 修正任务书的 3 态） | §7.2.1–7.2.5 逐 4 态 + 1 差异行 | 一致（口径 G11） |
| 测试链接 | 1 条 `testLinks_verify` | §7.3.1 明确 1 条，§7.3.2–7.3.4 另列 | 一致（口径 G12）；与 USER_GUIDE 的「3 条」分歧已在 §7.3.1 标注 |
| site groups | 1,555 | §3.3.1 明确 1,555（口径 G3） | 一致 |
| i18n 键 | 314 键 × 13 目录 | §7.5.3 明确 314/314 | 一致（口径 G3） |
| T3 的 10 条「部分」中属 GeoSpoof 域 | 6 条 | 全部进入：1.3.2（`Date.parse`）、1.6.1（Temporal）、3.5.3（`siteLocations.label` 不参与注入）、2.1.6（DNR 仅改 Accept-Language → 已展开为 §2.1.6 q 值问题）、1.9.1（`all_frames:false`）、2.3.1（Worker 跨域回退） | 其余 4 条属 ZeroOmega 域，见 T6 |









---

## 10. 证据级别与限制（口径 G15 最终声明）

1. **本矩阵全部结论为静态源码证据**。合并版 `node_modules` 未安装、`dist-chrome/` 不存在，`npm test`（120 个 `it`）、`npm run build:chrome`、`npm run verify:chrome`、`tools/e2e/*`（7 个脚本 58 个 `check`）**均未运行**；上游 GeoSpoof 为参考源码（`geospoof-main` v2.3.0）静态审计，未构建、未运行其 `tests/`（234 文件 / 63,008 行）。
2. 因此「已有」= 源码路径完整、无已知静态阻断，**不等于运行时验证通过**。凡依赖运行时行为的行，风险列已标 `🧪验证`。
3. 合并版 `tools/e2e/spoof-flow.js`（15 个 check）与 `geospoof-sites.js`（8 个 check）是现有的运行时基线，本轮未执行；它们覆盖：时区偏移、`Intl` 实际格式化、`navigator.language(s)`、Geolocation 坐标、`permissions.query`、`toString` 掩码、`Accept-Language`、每站点位置、scope 三态。**未覆盖**：Date 构造/格式化、sub-minute、Temporal、XSLT、lastModified、iframe、DOM 插入、WebRTC、Worker、debugger、site groups、VPN、随机化、搜索、收藏、badge。
4. 本矩阵**不涉及 ZeroOmega 域**（代理内核、条件、选项键、设置组、弹窗菜单、检查监控、同步备份、认证外部、国际化），该部分见 `docs/audit/gap-matrix-zeroomega.md`（T6）。
5. **口径 G2 的核心结论**：GeoSpoof 的 P1–P9 Pro gating 只在 `__SAFARI__` 编译门内生效。合并版（Chrome 扩展）若实现 §3.3 site groups、§5.2 随机化、§2.1 `match` 模式等，**不需要任何订阅/付费机制**——这些在原版 Chrome 构建中本就是免费的。
6. 与 T2 的分歧：T2 §12 已自行修正任务书的「badge 三态 → 4 态」「测试链接 3 条 → 1 条」「site groups ±1500 → 1,555」，本矩阵沿用其修正值（口径 G3/G11/G12）。
