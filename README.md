# OmegaGeo 站点代理 + 位置伪装（Firefox / Chrome 二创）

**OmegaGeo** 是在 [ZeroOmega](https://github.com/zero-peak/ZeroOmega)（SwitchyOmega 的维护分支）基础上二创的浏览器扩展：为指定网站及其子链接单独选择代理，并把地理位置、时区、语言等信号对齐到同一地区。原本分属两个插件的功能已合并为一个。

本仓库：<https://github.com/Blackcat-guo/ZeroOmega>

> 品牌说明：扩展显示名、弹窗 / 选项页标题与关于页统一为 **OmegaGeo**；内部命名空间（`OmegaTarget` / `OmegaPac`）、存储键（`omega.*`）与构建产物文件名保持不变，升级不会丢失已有配置。上游 ZeroOmega / SwitchyOmega 的 GPL 版权与出处说明保留在「关于 → 许可与上游」及文末「与上游的关系」中。

## 功能

选项页采用左侧导航 + 右侧内容布局，分为「代理」「位置」「其他」三组。

### 代理

- **站点代理白名单**：在弹窗里为当前站点选择代理，一条规则即可覆盖该站点。
- **代理服务器**：选项页可直接新建 / 编辑 / 删除代理（HTTP、HTTPS、SOCKS4、SOCKS5），可配置不走代理的地址列表。主端点之外还能为 HTTP / HTTPS / FTP 分支分别填写端点与凭据（每个分支一个「凭据」按钮，可单独设置或清除，互不覆盖；只有存在对应协议端点的分支才会保留凭据）。支持 `#rrggbb` 自定义颜色与预设色块；虚拟代理未设颜色时只读显示「继承目标色」，自身不写回。`proxyDNS` 复选框默认开启（SOCKS5 远端解析，由 Firefox / 监听模式消费者读取；PAC 恒输出 SOCKS5）。
- **删除保护与引用重定向**：被其他情景模式引用的代理不能直接删除，界面会列出引用者名单；可编辑一个虚拟代理，点「以本代理取代…」把指向旧代理的引用（Switch 规则、启动代理、快捷切换、站点规则等）整体改指向新代理，再删除旧代理。名称以单下划线 `_` 开头表示「隐藏」（列表带标签，弹窗常用切换弱化显示）；以双下划线 `__` 开头为系统保留名，前后端都拒绝创建/改名。
- **全局代理**：没有命中站点规则时使用的代理；切换 `system` 会把代理控制权交还浏览器，此时站点规则不生效，界面会直接提示。
- **子链接覆盖**：
  - 勾选「覆盖子域名」：规则对 `*.example.com` 生效（含 `example.com` 本身）。
  - 填写「子路径」：只对 `example.com/news/*` 这类路径生效，`*` 匹配任意段；子域名与子路径可以组合。
- **子资源继承代理（可开关）**：访问已命中白名单的网站时，其引用的第三方脚本、样式、图片等子资源自动沿用该页面命中的代理；关闭后子资源按自身域名重新匹配规则。每条规则还可单独设 `subresource: false` 退出继承。
- **优先级**：站点白名单 > 原有 SwitchProfile 规则 > 全局代理。命中白名单的请求不会被其他规则覆盖。
- **自动切换（SwitchProfile）**：选项页可查看 / 添加 / 删除 SwitchProfile 的条件规则（域名通配符、URL 通配符、域名正则、URL 正则、关键字、Bypass、IP/CIDR、域名层数、星期、时间段），并可设置默认代理。规则集可整批导入 / 导出：支持 Switchy 行格式（`条件类型 模式 目标代理`）、AutoProxy 与 Omega JSON；导入时校验目标代理存在性，可选严格整批原子拒绝或跳过无效行并报告。也可在「自动切换 → 规则集地址（仅 https）」从仓库 URL 直接导入（例如 `https://fastly.jsdelivr.net/gh/gfwlist/gfwlist/gfwlist.txt`）：只接受 https、不携带凭据、最多 5 次重定向、15 秒超时、10 MiB 上限，自动识别 GFWList（Base64）/ AutoProxy / Switchy / Omega JSON；`@@` 例外规则写入默认/例外目标，无法表达的规则逐行报告。跨源重定向若浏览器隐藏了 Location，会返回 `REDIRECT_ERROR` 并提示改用最终直链。
- **常规设置**：启动时使用的代理、切换代理后刷新当前页、图标角标显示代理名、启用快捷切换（`-enableQuickSwitch`）、在图标菜单显示检查项（`-showInspectMenu`）、新条件添加到底部（`-addConditionsToBottom`）、自定义 CSS 等。
- **加规则不打断全局**：全新安装默认 `system` 时加第一条站点规则，自动把全局切到 `direct`（不是切到规则的目标代理——那会把所有流量都送进同一代理）；只有命中规则的站点走代理，其余直连。
- **运行时性能**：白名单匹配结果带容量上限（2048）的 LRU 决策缓存，配置变更或开关切换时自动失效，避免每个请求重复遍历规则与正则。已移除 25 秒 keepAlive 定时器（不再定期唤醒 Service Worker）；内容脚本直接读 `chrome.storage.local`，不再每个页面发消息。网络监控的 1 秒轮询改为仅在有挂起请求时续约的一次性 `setTimeout` 链；位置伪装关闭时内容脚本不注入 `page.js`/`worker-relay.js`、不 patch Worker/URL，也不发额外消息；配置广播去重，冷启动且从未激活过时跳过全标签广播。真实 Chrome 159 headless 实测（冷启/页面 5 次采样中位数）：Service Worker 冷启 `tabs.sendMessage` 6→0、`tabs.query` 4→2、`storage.local.get` 3→1、`storage.session.get` 2→3（读取会话内激活标记）、收到 `geoSpoofTopUrl` 6→0；位置伪装关闭时 7 帧的 relay 注入 7→0、Worker patch 7→0；慢请求完成后 `activeIntervals` 1→0、`intervalTicks` 9→0、`pendingTimeouts` 0。冷启 wake round-trip 164.1→175.6 ms、zeroBackground mark 49.2→56.0 ms 两组样本区间重叠，不宣称冷启延迟改善；堆内存约 5.07 MB 持平。复现：`node tools/e2e/perf-bench.js`；报告见 `docs/audit/v2-perf.md`。
- **更多代理类型**：PAC 脚本 / PAC URL 代理（选项页编辑，校验 http(s)、拒绝 `file://`；可下载 `.pac` 文件，勾选「压缩」生成紧凑脚本，文件名 `OmegaProfile_<名称>.pac`）、规则列表代理（Switchy / AutoProxy / Omega 三种格式，可填订阅源 URL、自定义请求头、匹配/默认代理与下载周期，支持手动「立即更新」）、虚拟代理等上游 profile 类型。
- **网络监控与临时规则**：弹窗可进入网络监控页（按标签页查看命中代理的请求，开关 `-monitorWebRequests`）：11 列（序号、时间、状态、状态码、类型、方法、域名、地址、远端 IP、大小、缓存、情景模式），支持按时间/状态码/大小表头排序、按文本/状态码/类型/方法/缓存/情景模式/域名/IP 过滤、URL 复制与 17 字段详情，并可从详情或请求错误提示里一键「加为规则」。临时规则页支持条件类型与模式、一次性增删与「清空全部」。
- **失败资源提示口径（v2 修复）**：弹窗的网络错误提示与工具栏角标只统计真实失败的外部资源（连接被拒、连接重置、DNS 失败、跨域被站点拒绝等）。超过 5 秒仍未收到响应头的请求只标为「慢」而不计入失败；已取消 / 中止（`net::ERR_ABORTED`）的请求会收尾为「已取消」并清掉进行中计数，不再永久停在「开始」或「超时」；真实失败若随后收到响应（如错误→完成）也会回滚错误计数，汇总项归零即移除。被页面策略或调试拦截挡下的请求不计入。提示文案改为「$COUNT$ 个外部资源加载失败 / 部分外部资源未成功加载」，并说明常见原因（资源服务器不可达、网络或广告拦截、跨域被站点拒绝），同时明确站点代理与扩展本身没有失效、也没有拦截这些请求，页面正常时可忽略。
- **同步与备份**：备份页支持 Gist / WebDAV / 内置 `storage.sync` 三后端推送、拉取、冲突强制覆盖与重置；同步状态四态（pristine / sync / conflict / disabled）。错误按 401/403（凭据无效或无权限）、404（资源不存在：Gist ID/文件）、冲突、网络不可达分类显示。内置 `storage.sync` 分支发送 `syncBackendType: 'builtin'` + `useBuiltInSync: true`，但底层仍由 Gist 后端传输，实际可用需填写 Gist ID 与 Token（界面会保留这两个字段）。另支持**在线恢复**：填 http/https 备份地址，10 秒超时下载并校验 JSON，成功前不改动本机配置；以及 PAC 导出/下载。
- **弹窗**：查看当前页命中结果、快捷切换器（常用情景模式，可键盘操作）、添加站点规则、切换全局代理、进入各子页；支持键盘快捷键与快捷键帮助对话框、请求错误批量添加规则、外部（其他扩展管理的）情景模式保存；固定 368 px 宽，不塌陷。弹窗、网络监控页、临时规则页均已接入自托管 i18n。

### 位置与信号伪装

- **位置与时区伪装**：设置经纬度、精度、时区偏移后，覆盖 `navigator.geolocation`（含 `watchPosition`）、`navigator.permissions.query`、`Date` 的本地时间 getter/setter、`Date.prototype.getTimezoneOffset`、`Intl.DateTimeFormat` 及其 `resolvedOptions().timeZone`。
- **作用范围**：全部站点 / 仅白名单 / 白名单以外；站点列表支持 `example.com`、`*.example.com`、`=mail.example.com`，以及 `geosite:<组名>[@属性]` 站点组与 `list:https://…` 外链列表令牌。语法错误的令牌保存时被拒绝并指出原因；未知的 `geosite` 组名不阻止保存，但会在作用范围下方和保存提示里给出警告。
- **每站点位置**：可视化编辑器用多 chip 维护站点（普通域名、`geosite:`、`list:` 均可），每个位置可设经纬度、精度、时区偏移或 IANA 时区、标签、是否复用主位置；更具体的规则优先，不匹配的站点仍用主位置。旧的「站点 | 纬度 | 经度 | 时区偏移 | 精度 | 标签」文本格式仍兼容并双向同步。
- **语言伪装（可选）**：同时改写 `navigator.language` / `navigator.languages`、各 `Intl` 构造器的默认区域与 `resolvedOptions().locale`，以及 `Accept-Language` 请求头（通过 `declarativeNetRequest` 动态规则下发，保证脚本层与网络层一致，不会自相矛盾）。语言来源三种模式：`off`（不改写）、`match`（按伪时区自动匹配，内置静态时区→语言表，不联网；每站点位置的时区参与推断，所以东京与巴黎的站点各自看到 `ja-JP` / `fr-FR`；无法推断时保持浏览器原生）、`custom`（手填语言标签，带候选 datalist 与 BCP-47 校验，非法标签前后端都返回中文错误 `INVALID_LANGUAGE`）。`match` 模式不改写 `Accept-Language` 请求头（逐站点请求头不在 DNR 能力内）；`custom` 模式由后台按标签页会话构造请求头规则并下发。
- **Worker 内同样伪装**：把时区与语言注入 `Worker` / `SharedWorker` 作用域，避免 worker 里的 `Date` 暴露真实时区。
- **限制 WebRTC 泄露**：把 `RTCPeerConnection` 的 `iceTransportPolicy` 固定为 `relay`，不暴露 host 候选。
- **反指纹加固**：被覆盖的函数 `toString()` 返回 `[native code]`，与原生函数无法区分；F1–F8 形状对照（描述符标志、`instanceof`、`[[Prototype]]`、`name`、`getStats` 异步函数形状等），iframe 覆盖继承 iframe 自己的 `Function.prototype` 与其自身的 `Worker`。`Worker` 在设置到达前由中继脚本接管，设置到达后再启动页面代码；DOM 插入的时间文本（偏移 ISO、距当前 ≤10 s）也被改写。
- **精度与随机化**：选项页「精度与随机化」卡片提供三组控件——位置精度 `off / 100m / 200m / 500m / 1km / 2km / 5km / 10km`（写入 `locationPrecision`，近似时按半径在圆盘内确定性均匀偏移）；换点节拍 `never / session / hour / day`（`precisionCadence`，只注册一次性 `chrome.alarms`，无常驻定时器）；上报精度 `auto / fixed / range`（`accuracySetting`：自动按位置与设备类型推断，或固定 1–10000 米，或给出最小/最大范围）。主位置与每站点位置的默认 accuracy 统一为 45 米。摘要行实时显示当前选择。配置变化后后台 `GeoSpoofFanout` 向已打开的标签页广播热更新（无需重装扩展；页面内已经执行过的早期脚本仍需刷新才重新注入）。
- **每站点位置可视化编辑器**：城市搜索（Nominatim，按需启用）、收藏（最多 50）、每行来源与状态、筛选（全部/生效中/部分生效/未使用）、8 个结构化错误码与告警条；站点组目录由后台按需下载并缓存（`chrome.alarms` 每周刷新，失败保留旧副本）；外链 `list:https://…` 列表同样按需下载并缓存（24 小时 TTL、失败保留旧副本并冷却 5 分钟）。
- **VPN 同步（可选）**：检测出口 IP 与归属地后自动写入位置（4 个 IP echo 顺序 failover、4 个 geo 服务、三层缓存、九步闸门），需授予可选权限 `idle`；关闭即清缓存。所有可能外发的端点在「关于 → 外发请求清单」逐项列明当前状态（按需启用 / 默认关闭 / 未使用），包括 `cdn.geospoof.com/geo-tz/` 当前**未使用**（时区由内置 IANA 表与 Intl 解析，不请求该域）。
- **时区伪装（注入层）**：改写页面内 `Date` / `Intl` / `Intl.DateTimeFormat().resolvedOptions().timeZone` 与 Worker（经中继）的时区表现；不申请 `debugger` 权限、不附加调试器，因此不会出现 Chrome「已开始调试此浏览器」提示条。HTTP 时间头、Cookie 过期时间与浏览器进程层时区不在范围。
- **界面语言**：随包提供 `简体中文 (zh_CN)` 与 `English (en)` 两套完整词典；`uiLanguage` 可选跟随浏览器 / 简体中文 / English，中文各变体（zh-TW、zh-HK、zh-Hant 等）统一归到 `zh_CN`，其他无字典语言回退到中文。选项页、弹窗、网络监控页、临时规则页共用同一词典；动态生成的部分提示仍为中文（已知限制）。

### 其他

- **苹果风格界面（v2 打磨）**：圆角卡片、iOS 开关、分段控件、系统字体与深浅色自适应；内容卡片、输入框与引导弹窗使用不透明实色表面（避免滚动时下层文字透出），引导弹窗为 22 px 圆角 + 8 px 背景模糊；桌面端只有右侧内容区单滚动（无外层第二条滚动条），面板标题保留读屏聚焦但不再出现蓝色大焦点框；≤480 px 手机断点下整页单滚动、表单 16 px 防缩放、触控目标 ≥38/32 px 且无横向溢出；弹窗固定 368 px 宽，页头、卡片与输入框实色分隔，页脚保留玻璃质感并在主体内部滚动时固定可见。
- **导入 / 导出**：全部配置（代理、站点规则、位置与信号伪装）可导出为 JSON，也可粘贴导入；重复与无效项自动跳过。
- **规则搜索**：按站点、代理或子路径即时过滤规则表。

## 环境要求

- 桌面 Firefox 112+（Manifest V3，`browser.proxy`）。
- Firefox for Android 120+（已在 manifest 声明 `gecko_android.strict_min_version = 120.0`）。
- Chrome / Chromium 120+（Manifest V3；Chrome 版通过 PAC 实现站点规则）。
- 构建需要 Node.js 18+ 与 npm。

## 构建与测试

```bash
npm install
npm run build     # 编译 CoffeeScript、打包三个 bundle、生成 dist/
npm test          # mocha：匹配引擎、Options API、后台分流、Chrome PAC 下发、UI（jsdom）
npm run verify    # 校验 dist/manifest.json、本地化、页面引用与 bundle API
npm run build:chrome   # Chrome MV3 包，输出 dist-chrome/
npm run verify:chrome  # 校验 dist-chrome/
npm run package:chrome # 生成 ZeroOmega-Chrome-Mobile.zip
```

`build:chrome` / `verify:chrome` 在 Windows、macOS、Linux 上行为一致（构建脚本读参数或 `TARGET` 环境变量，不依赖 POSIX 的 `TARGET=chrome` 前置赋值）。

依赖库已放在 `vendor/zero-dependencies/`（moment、csso、iframeResizer 等），构建不需要联网。

### 真实 Chrome 端到端验证

`tools/e2e/` 下有一套不依赖测试框架的 E2E 脚本，直接驱动本机 Chrome（headless）加载 `dist-chrome/`，用本地站点与本地 HTTP 代理验证分流是否真的生效：

```bash
npm run build:chrome
npm run e2e:chrome   # 16 项检查：PAC 写入、命中走代理、非命中直连、子域名、规则热更新、总开关
npm run e2e:setup    # 13 项检查：全新安装 → 界面填代理 → 选全局代理 → 加规则 → 真实分流
npm run e2e:fresh    # 5 项检查：全新安装只加一条规则即可走代理，未命中站点保持直连
npm run e2e:spoof    # 20 项检查：侧栏导航、时区/语言/Geolocation/权限/反指纹、Accept-Language、弹窗宽度、引导弹窗与单滚动布局
npm run e2e:geosites # 8 项检查：每站点位置、allowlist / denylist 作用范围
npm run e2e:langmap  # 11 项检查：语言 match 模式，两站点按各自时区得到 ja-JP / fr-FR，off 与 custom 不回归
npm run e2e:precision # 6 项检查：精度与位置随机化（同种子同结果、均匀性）
npm run e2e:badge    # 15 项检查：工具栏角标状态机（代理异常 / 检查菜单 / 命中结果 / 错误计数 / 颜色）
npm run e2e:rulelist # 20 项检查：选项页真实点击——新建代理 proxyDNS、__ 保留名拒绝、常规开关、精度卡片回读、非法语言拒绝、关于页外发清单/边界计数、删除代理
npm run e2e:shots    # 输出 options / popup 多宽度截图到 tools/e2e/shots/
npm run e2e:popup    # 校验规则较多时弹窗主体内部滚动、页脚固定
```

覆盖点：扩展加载、service worker 启动、PAC 写入 `chrome.proxy.settings`、白名单站点经代理转发（由代理侧日志确认）、非白名单站点直连（代理侧无记录）、`coverSubdomain` 多级子域名、新增规则后 PAC 自动刷新且立即生效、总开关关闭后回退直连。

`shots.js` 用 `Target.createTarget` + `Emulation.setDeviceMetricsOverride` 在 380 / 768 / 1280 三种宽度渲染选项页；弹窗在无头 action 窗口里的视口由浏览器给（实测极小），因此另开标签页注入 `chrome.tabs.query` 桩后按 368×600 设计尺寸渲染，两种结果都会落盘。

## 在 Firefox 中加载

1. 打开 `about:debugging#/runtime/this-firefox`。
2. 点击「临时载入附加组件」。
3. 选择本仓库的 `dist/manifest.json`。

正式分发需要在 AMO 签名或用 `web-ext sign` 生成已签名包；本仓库的 [Releases](https://github.com/Blackcat-guo/ZeroOmega/releases) 只提供未签名 zip。

### Firefox for Android

- 上游 ZeroOmega 3.5.2 在 AMO 上标记为兼容 Firefox for Android 120+。Android 端支持 `browser.proxy.onRequest`，但不支持 `browser.proxy.settings`（调用会抛异常），因此扩展会自动回退到 `ListenerProxyImpl`。
- 本二创已把站点代理白名单同时接入 `FirefoxProxyImpl`（桌面）与 `ListenerProxyImpl`（Android 实际使用的实现），两端分流行为一致。
- 手机版 Firefox 无法通过 `about:debugging` 临时载入：稳定版只允许安装 AMO 签名的扩展。要在手机上使用，需要先把本扩展提交 AMO 签名（unlisted 渠道即可），再在 Firefox for Android 的扩展页安装；开发调试可用 `web-ext run --target=firefox-android`（需 adb 与 Nightly/调试版）。

## 在 Chrome 中加载

1. 下载本仓库的 `ZeroOmega-Chrome-Mobile.zip`（或自行 `npm run build:chrome` 后使用 `dist-chrome/`）。
2. 打开 `chrome://extensions`，右上角开启「开发者模式」。
3. 点「加载已解压的扩展程序」，选择解压后的目录（内含 `manifest.json` 的那一层）。

首次使用四步（前两步必做，后两步按需）：

1. 点扩展图标 →「管理全部站点代理」进入选项页。
2. 在「代理服务器」里填自己的代理地址（本机 v2ray / Clash / SS 客户端如 `127.0.0.1:10809`，或远程代理），保存。
3. 在「站点规则」里填站点、选目标代理并保存。**全新安装默认全局是 `system`，此时 PAC 不会写入、站点规则不生效**；保存第一条规则时后台会自动把全局切到 `direct`（只让命中站点走该规则的代理，其余直连），选项页的全局下拉与提示会同步刷新。也可以随时在「常规 → 全局代理」手动选择：选具体代理表示未命中站点也走它，选 `direct` 表示未命中直连，选 `system` 会把代理控制权交还浏览器并使站点规则失效（界面会直接提示）。
4. 可选：在「位置与时区」「信号伪装」里配置并保存伪装；在「备份与迁移」里配置同步或在线恢复。保存后刷新已打开的网页。

- 桌面 Chrome / Chromium：按上面步骤加载 `dist-chrome/`。
- 手机端：Chrome for Android 官方版目前不提供扩展安装入口；`com.chrome.dev`（Chrome Dev）是否可用取决于该版本是否开启扩展支持。若设置或 `chrome://extensions` 出现扩展入口，可把 `dist-chrome/` 目录导入；若没有入口，需要换用支持 Chrome 扩展的 Chromium 分支（如 Kiwi、Edge Canary 等）。
- Chrome 版站点规则写入 `chrome.proxy.settings` 的 PAC：命中站点走规则指定的 profile，其他站点回退全局代理。由于 Chrome 没有 `proxy.onRequest`，第三方子资源继承不会像 Firefox 那样逐请求生效；需要覆盖第三方资源域名时请把对应域名也加入站点规则。
- 权限：`proxy`、`tabs`、`alarms`、`storage`、`unlimitedStorage`、`webRequest`、`contextMenus`、`webRequestAuthProvider`、`declarativeNetRequest`（改写 `Accept-Language`）、`privacy`（WebRTC 网络层策略 `chrome.privacy.network.webRTCIPHandlingPolicy`，仅在开启「限制 WebRTC」时写入 `disable_non_proxied_udp`，关闭即清除）；可选权限仅 `idle`（VPN 同步的活动触发，未授权时降级）。**不申请 `debugger` 与 `webNavigation`**，不会附加调试器或显示调试提示条。不使用任何常驻 `setInterval`：网络监控改为只在有挂起请求时续约的一次性 `setTimeout` 链，队列清空即停；其余周期/延时任务仅用 `chrome.alarms`（站点组每周刷新、一次性的精度换点）。
- **从旧版升级**：旧版曾声明 `debugger` 权限并可选申请 `webNavigation`；本版已全部移除，可在扩展详情页确认权限列表不再包含调试器，也不会再出现 Chrome「已开始调试此浏览器」提示条。旧版开启过「引擎级时区（实验）」的配置升级后该能力不再存在、不再生效，时区伪装自动仅走注入层（页面内 `Date`/`Intl` 与经中继的 Worker；HTTP 时间头、Cookie 过期时间与浏览器进程层时区为真实值），无需手动迁移，存储键与既有配置保持不变。`privacy` 为必需权限，Chrome 更新后可能提示确认；若不想授予，可自行从 manifest 移除该项（WebRTC 网络层策略会静默降级，注入层限制仍可用）。
- Chrome 的 PAC 是**静态写入**的，没有逐请求回调，因此实现上有两处必须特别注意（已修复并有回归测试）：
  - 当站点白名单有效时，即使当前 profile 是 `DirectProfile` 或 `FixedProfile`，也必须改走 `pac_script` 模式。直接下发 `mode: 'direct'` / `mode: 'fixed_servers'` 会让规则被静默忽略——这两种模式只能表达「全部直连 / 全部走代理」，无法按站点分流。
  - `siteProxyRules` / `siteProxyEnabled` / `siteProxySubresourceEnabled` 不是 profile key，改动它们不会触发上游 `_setOptions` 的 profile 变更逻辑。已显式监听这三个 key，变化后重新下发 PAC，否则新增规则要等切换 profile 才生效。

## 使用

1. 打开要单独走代理的网站，点击工具栏中的扩展图标。
2. 在「为当前站点指定代理」中选择目标代理（例如某个 FixedProfile，或 `direct` 表示直连）。
3. 按需勾选「包含子域名」、填写子路径，点击「添加站点代理」。
4. 选项页（弹窗底部「管理全部站点代理」）可以编辑或删除规则。

匹配示例：

| 规则 | 命中 |
| --- | --- |
| `example.com`，不勾子域名，无子路径 | `https://example.com/` 的全部路径 |
| `example.com`，勾选子域名 | `example.com` 与 `a.b.example.com` |
| `example.com`，子路径 `/news/*` | `example.com/news/a/b`，不匹配 `/newsx` |
| 勾选子域名 + 子路径 `/docs/*` | `a.example.com/docs/x`，不匹配 `a.example.com/blog` |

## 配合本机代理客户端（Android）

扩展只决定「哪些站点走哪个代理」，代理链路本身由 v2rayNG / Clash / Sing-box 等客户端负责，两者通过本机端口衔接：

1. 在客户端里确认本地监听端口已开启（例如 SOCKS5 `10808`、HTTP `10809`，或 Clash 的 `7890`），并保持内核运行。
2. 打开扩展选项页 →「代理服务器」，按实际端口新建一个代理（例如 SOCKS5 `127.0.0.1:10808`）。
3. 为需要代理的站点添加规则，目标代理选刚建的代理；其余站点由「常规」里的全局代理决定。
4. 如果客户端以 VPN 方式接管了全部流量，系统层路由会先于扩展生效，扩展里的 `direct` 规则可能无法绕过 VPN。此时请在客户端的「分应用代理」中排除浏览器，或按当前版本能力关闭 VPN、仅保留本地端口。

## 目录

- `src/`：上游 CoffeeScript 源码（omega-pac / omega-target / omega-target-chromium-extension 等）。
- `ui/`：替换上游 Angular 链路的自包含弹窗页与选项页。
- `build/`：构建脚本（`build.js`）、PO 转 messages.json（`locales.js`）、产物校验（`validate.js`）。
- `vendor/zero-dependencies/`：构建所需的第三方库副本。
- `test/`：mocha 单元/集成测试与 jsdom UI 测试。
- `tools/e2e/`：真实 Chrome 的 E2E 驱动（`run.js`）、本地站点与代理（`server.js`、`proxy.js`）、截图脚本（`shots.js`）及各功能流程脚本（`spoof-flow.js`、`fresh-install.js`、`rulelist-flow.js`、`badge-flow.js` 等）。
- `docs/`：上游功能审计（`docs/audit/`）、完整开发方案（`FEATURE_PLAN_FULL.md`）与剩余差距收口计划（`REMAINING_PLAN.md`）。
- `dist/`：Firefox 构建产物。
- `dist-chrome/`：Chrome MV3 构建产物。

## 与上游的关系

- 上游项目：https://github.com/zero-peak/ZeroOmega （本项目 **OmegaGeo** 为其 GPL-3.0 二创，产品名称与上游区分，版权与出处归上游作者所有）
- 本项目保留上游源码结构、构建方式与 GPL-3.0 许可；新增/修改的部分包括：
  - `OmegaPac.SiteProxy` 匹配引擎。
  - `siteProxyRules` 持久化与 CRUD API（schemaVersion 3）。
  - Firefox `proxy.onRequest` 白名单优先分流。
  - Chrome MV3 构建目标，站点规则包装进 PAC（`_wrapSiteProxyPac`）。
  - Chrome 端 PAC 下发修正：有效站点规则存在时统一走 `pac_script`（不再被 `direct` / `fixed_servers` 吞掉）；`siteProxyRules` / `siteProxyEnabled` / `siteProxySubresourceEnabled` 变化后自动重新下发 PAC。
  - `siteProxyEnabled` 总开关，在 `FirefoxProxyImpl` 与 `ListenerProxyImpl` 两端门控白名单。
  - 选项页规则搜索、全量配置导入导出与左侧导航布局。
  - 自包含弹窗/选项页与 PO→messages.json 本地化转换。
  - jsdom UI 测试、构建校验与可复现的构建依赖。
  - 位置伪装（GeoSpoof 行为对齐的独立实现）：Geolocation / Date / Intl / 语言 / Worker / WebRTC / 反指纹 / DOM 插入时间、每站点位置、精度与随机化、站点组与 list 链接、城市搜索、VPN 同步（注入层时区；不接管浏览器调试器）。
  - 剩余差距收口批次：自动切换规则集导入导出、按协议凭据与删除引用保护/取代、PAC 下载与在线恢复、同步 builtin 参数与错误分类、精度卡片与 accuracy 三态、令牌与语言校验、网络监控 11 列与临时规则增强、弹窗快捷切换/快捷键/请求错误批量加规则、GeoSpoof 热更新广播、自托管 i18n（zh_CN / en，四个页面接入）。
  - v2 打磨批次：统一品牌 **OmegaGeo**（保留上游 GPL 版权与内部键）；规则集支持仓库 https URL 导入（GFWList/AutoProxy/Switchy/Omega，逐行报告与结构化错误码）；修复 6 条控制台报错；彻底移除 `chrome.debugger` 与调试提示条；「加载失败的资源列表」不再把慢请求/已取消请求误报为失败，真实网络错误才计数；网络监控轮询/内容脚本按需注入/后台广播去重等性能优化；苹果风界面打磨（不透明卡片与引导弹窗、单滚动条与无焦点大框、手机断点、弹窗实色分隔）。

## 许可

上游 ZeroOmega 采用 GPL-3.0。本项目 **OmegaGeo** 作为其二创同样以 GPL-3.0 发布，见 `LICENSE`。
