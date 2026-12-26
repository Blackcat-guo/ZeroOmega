# 站点代理白名单实施计划（OmegaGeo，Firefox 优先；基于 ZeroOmega 二创）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 ZeroOmega（CoffeeScript 工程）基础上二创一个 Firefox 扩展，新增「站点代理白名单」：为指定网站选择代理，并可覆盖其子链接（子域名 `*.站点` 与子路径 `站点/路径/*` 可组合）。

**Architecture:** 保留上游 CoffeeScript 源码，用现代构建链（coffee-script 1.12.7 编译 + browserify 17 + coffeeify 1.1.0 打包 standalone UMD）复现三个核心 bundle；后台分流逻辑集成站点白名单（优先级最高）；UI 用自包含轻量 HTML/JS 页面替换失效的 bower/Angular 链，通过 `chrome.runtime.sendMessage` + `chrome.storage` 与后台通信。

**Tech Stack:** CoffeeScript 1.x、browserify 17、coffeeify 1.1.0、coffee-script 1.12.7、mocha+chai（测试）、Firefox WebExtension MV3（`browser.proxy` API）、纯 HTML/JS（UI）。

**Spec:** `zeroomega-fork/DESIGN.md`（本计划实现该设计）。

## Global Constraints
- 保留上游 CoffeeScript 源码与 GPL-3.0 许可；README 注明上游 zero-peak/ZeroOmega 二创。
- 构建链：coffee-script 1.12.7 + coffeeify 1.1.0（CS1.x 兼容）+ browserify 17；**不得**用 coffeeify 3.x（CS2 不兼容上游语法）。
- Firefox MV3：权限 `proxy, tabs, alarms, storage, unlimitedStorage, webRequest, webRequestBlocking, contextMenus`；host `<all_urls>`。
- 站点白名单优先级：**白名单 > SwitchProfile 规则 > 默认 profile**。
- 子链接语义：`coverSubdomain` 覆盖 `*.站点`；`paths` 覆盖 `站点/路径/*`（`*` 匹配任意段）；二者可组合。
- 不读取/回显本机凭据；构建产物放 `dist/`，交付可加载包。

## File Structure
- `src/omega-pac/` 上游规则引擎（改：新增 `src/site_proxy.coffee`、`index.coffee` 导出）
- `src/omega-target/` 核心配置（改：`default_options.coffee` 加 `siteProxyRules`、`options.coffee` 加 CRUD + schemaVersion 3）
- `src/omega-target-chromium-extension/` 扩展模块（改：`src/module/proxy/proxy_impl_firefox.coffee` 集成白名单；后台消息处理）
- `ui/` **新增**自包含 UI：`popup.html/js`、`options.html/js`
- `build/build.js` **新增**现代构建脚本（编译 + 打包 + 组装 `dist/`）
- `test/` 单元测试（mocha，`coffee-script/register`）
- `dist/` 构建产物（可加载的 Firefox 扩展）

## Tasks

### Task 1：脚手架与构建链（让上游可构建）
- [x] 复制上游源码到 `src/`：`omega-pac`、`omega-target`、`omega-target-chromium-extension`（含 overlay、src、index）、`omega-locales`、图标。
- [x] 建 `package.json`：build 依赖 `coffee-script@1.12.7`、`browserify@17`、`coffeeify@1.1.0`、`mocha`、`chai`；scripts `build`、`test`。
- [x] 写 `build/build.js`：编译各包 `src/**/*.coffee` → `js/`；browserify 三个入口产出 `omega_pac.min.js`、`omega_target.min.js`、`omega_target_chromium_extension.min.js`（standalone）；拉取 `zero-dependencies` 库到 `dist/lib/zero-dependencies/`；组装 `dist/`（overlay、manifest-firefox.json→manifest.json、编译 js、bundles、_locales、img、ui）。
- [x] 运行 `npm run build`，验证 `dist/` 结构完整、三个 bundle 在 node 下可加载且导出正确（OmegaPac/OmegaTarget/OmegaTargetChromium）。
- [x] 提交。

### Task 2：SiteProxy 匹配引擎（TDD）
- [x] 写失败测试 `test/site_proxy.coffee`：精确 host 命中、子域名命中、子路径命中、子域名+子路径组合、未命中、port/path 剥离、`*` 通配。
- [x] 运行测试确认失败。
- [x] 实现 `src/omega-pac/src/site_proxy.coffee`：`SiteProxy.match(rule, request)`，host 匹配（精确/子域名）+ path 通配匹配，返回 profileName 或 null。
- [x] 在 `src/omega-pac/index.coffee` 导出 `SiteProxy`。
- [x] 运行测试确认通过。
- [x] 提交。

### Task 3：siteProxyRules 存储与 API（TDD）
- [x] 写失败测试 `test/site_proxy_options.coffee`：`addSiteProxyRule`/`removeSiteProxyRule`/`getSiteProxyRules`/`querySiteProxyRule`、schemaVersion 3 迁移、默认空数组。
- [x] 运行测试确认失败。
- [x] 改 `src/omega-target/src/default_options.coffee`：加 `siteProxyRules: []`、`schemaVersion: 3`。
- [x] 改 `src/omega-target/src/options.coffee`：实现 CRUD + 迁移；`querySiteProxyRule` 基于 `OmegaPac.SiteProxy.match`（`applyProfile` 重算留待 Task4 分流时接入）。
- [x] 运行测试确认通过（31 passing）。
- [x] 提交（本地建仓 `zeroomega-fork`，commit a1ce2d2，不配远端）。

### Task 4：集成进 Firefox 分流路径
- [x] 改 `src/omega-target-chromium-extension/src/module/proxy/proxy_impl_firefox.coffee` `onRequest`：先查 `OmegaPac.SiteProxy.match(siteProxyRules, request)`，命中则以其 profile 为起点走现有 profile 链，未命中走原逻辑。
- [x] 新增 `test/proxy_impl_firefox.coffee` 集成测试（命中覆盖默认、未命中走默认链、命中不存在 profile 回退）。
- [x] 运行 `npm run build` 确认编译/打包通过（`npm test` 34 passing）。
- [x] 提交（commit 1ec2f34）。

### Task 5：自包含 UI（弹窗 + 选项页）
- [x] 写 `ui/popup.html` + `ui/popup.js`：当前标签站点展示、为该站点选择代理（profile 下拉）、勾选覆盖子域名/子路径、本站点已存条目列表与删除。
- [x] 写 `ui/options.html` + `ui/options.js`：站点代理白名单增删改、选代理、勾选覆盖范围（编辑走新增的 `updateSiteProxyRule`）。
- [x] UI 通过 `chrome.runtime.sendMessage` 调后台；读取走 `getSiteProxyRules`/`getSiteProxyProfiles`，不直连 storage。
- [x] jsdom UI 测试（`test/ui_pages.coffee`）覆盖弹窗增删、非 http(s) 提示、选项页增改删；提交。

### Task 6：后台消息与存储变更接线
- [x] 复用 `background.coffee:458` 的通用消息分发：Options 新增的 `getSiteProxyRules`、`addSiteProxyRule`、`removeSiteProxyRule`、`updateSiteProxyRule`、`getSiteProxyProfiles` 自动暴露给 UI；当前站点由弹窗 `tabs.query` 获取。
- [x] 规则变更由 `_setOptions` 原地更新共享的 options 对象，Firefox `onRequest` 立即读取新规则，无需重新 `applyProfile`（集成测试固化）。
- [x] 运行 `npm run build` 与 `npm test` 通过（43 passing）。
- [x] 提交。

### Task 7：构建、校验与交付
- [x] 全量 `npm run build` + `npm test` 通过（43 passing）。
- [x] 校验 `dist/manifest.json`（MV3、权限、gecko id）与页面/本地化引用：`npm run verify` 69 项检查通过。
- [x] 打包 `dist/` → `release/zeroomega-siteproxy-firefox-3.5.2.zip`（manifest.json 位于压缩包根）。
- [x] 交付可加载目录 `dist/` 与 zip；真机验收步骤见 README（Firefox 临时加载 → 为站点选代理 → 验证站点/子域名/子路径分流）。
- [x] 提交。

## Review Focus
- **子域名匹配边界**：`example.com` 不应误匹配 `notexample.com`；`*.example.com` 应含 `a.example.com` 与 `example.com` 本身。
- **子路径通配**：`/news/*` 应匹配 `/news/a/b`，不匹配 `/newsx`；大小写与尾斜杠需明确。
- **优先级冲突**：白名单命中时不得被 SwitchProfile 规则或默认 profile 覆盖。
- **存储迁移**：从 schemaVersion 2 升级时保留用户已有配置，不丢 profile。
- **UI 无后台时降级**：后台未就绪时 UI 应显示可读错误而非白屏。
