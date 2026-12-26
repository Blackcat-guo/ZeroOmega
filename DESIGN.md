# OmegaGeo 设计：站点代理白名单（Firefox 优先；基于 ZeroOmega 二创）

> 上游：zero-peak/ZeroOmega（GPL-3.0），本工程在其 CoffeeScript 源码上二创。
> 本地参考源码：/root/workspace/create/zeroomega-ref

## 1. 目标
在上游工程基础上二创，**优先交付 Firefox 版本**。新增「站点代理白名单」：
允许为指定网站选择走哪个代理，并可覆盖该网站的**子链接**——子域名（`*.站点`）与子路径（`站点/路径/*`）可组合。

## 2. 上游基座（已取证）
- 构建链：CoffeeScript + Grunt + Browserify，多目标目录：
  - `omega-target/` 核心（options、storage、profile 模型）
  - `omega-pac/` 规则引擎（conditions、profiles、rule_list、pac_generator）
  - `omega-target-chromium-extension/` 扩展本体（background、proxy 实现、弹窗/选项页编译入口）
  - `omega-web/` 弹窗与选项页（AngularJS + CoffeeScript）
- Firefox 已有底座：`overlay/manifest-firefox.json`（MV3，权限 proxy/tabs/webRequest/webRequestBlocking/contextMenus），
  `src/module/proxy/proxy_impl_firefox.coffee` 用 `browser.proxy.onRequest` 全 URL 监听，按 profile 链 `OmegaPac.Profiles.match` 分流。
- 已有「站点走代理」基座：`omega-target/src/options.coffee:924` `addTempRule(domain, profileName, toggle)`
  生成 `*.domain` 的 HostWildcard 临时规则，但**仅子域名、临时、无独立持久化管理界面**。
- 条件系统：`OmegaPac.Conditions.match`，类型含 HostWildcardCondition / UrlWildcardCondition / BypassCondition，均为 `pattern + conditionType`。

## 3. 数据模型
options 新增**持久化**字段 `siteProxyRules: []`，每条：
```
{
  id: <string>,
  site: "example.com",          // 站点域名（去端口、去路径）
  coverSubdomain: true,         // 是否覆盖 *.example.com（子域名）
  paths: ["/news/*", "/docs/*"], // 子路径覆盖（UrlWildcard，可为空）
  profileName: "proxy"          // 目标代理 profile
}
```
存于 browser.storage.local 的 options（沿用上游 Storage），schemaVersion 升 3，提供默认空数组与迁移。

## 4. 匹配与优先级
- 新增 `OmegaPac.SiteProxy.match(rule, request)`：
  - host：request.host == site；或 coverSubdomain 且 host == site 或以 `.site` 结尾（等价 `*.site`）。
  - path：paths 中任一模式与 request.path 做通配匹配（`*` 匹配任意段）。
  - 命中返回 profileName，否则 null。
- **优先级：站点白名单 > 当前 SwitchProfile 规则 > 默认 profile**。
  集成进 `proxy_impl_firefox.coffee` 的 `onRequest`：先查白名单，命中直接返回该 profile 代理信息；
  未命中走原有 profile 链。避免与用户已有 SwitchProfile 规则冲突时白名单被覆盖。
- PAC 一致性：`omega-pac` 生成 PAC 时同步编译白名单规则，保证 PacProfile/系统代理场景行为一致。

## 5. UI
- 弹窗（omega-web）：新增「站点代理」卡片——显示当前标签站点，可「为该站点选择代理」（下拉 profile），
  勾选「覆盖子域名 / 子路径」，列出本站点已存白名单条目（可删除）。
- 选项页：新增「站点代理白名单」管理页——增删改条目、选代理、勾选覆盖范围。
- i18n：复用上游 omega-locales，补 zh_CN 文案。

## 6. 构建与交付（Firefox 优先）
- 保留上游 Grunt 构建链；npm install 后 `grunt` 产出扩展目录（overlay + 编译 JS）。
- 以 `manifest-firefox.json` 生成 Firefox 可加载包（临时加载或 web-ext 打包 xpi）。
- 若上游构建链在本机（proot Ubuntu）受阻：降级为手工 coffee 编译 + 组装目录，仍产出可加载包。

## 7. 验收标准
- 构建通过，`web-ext lint` 无阻断。
- 单测：`SiteProxy.match` 覆盖 精确命中 / 子域名 / 子路径 / 组合 / 未命中 用例。
- 真实 Firefox 临时加载：为站点选代理后，访问该站、其子域名、其子路径均走所选代理；其他站点走默认。（真机验收交用户）

## 8. 风险与降级
- 上游构建链 npm install 可能慢/受限：先试镜像，受阻则手工编译组装。
- 白名单与已有规则优先级已明确（白名单优先），避免冲突。
