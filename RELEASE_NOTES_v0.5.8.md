# v0.5.8 — 兼容 DSH 0.3，新增按元素滚入视口

[中文](#中文) | [English](#english)

## 中文

本次更新让插件支持 DSH 0.3.0-rc.1，放宽双端组件版本要求，并新增按元素定位的滚动操作。

### 兼容性

- 宿主插件支持 **DSH 0.2.3-alpha.2 或更新版本**，包括 DSH 0.3.0-rc.1。
- DSH 0.3.x 必须使用宿主插件 0.5.8 或更新版本；双端兼容区间不能绕过 DSH 的 peer 依赖检查。
- 宿主 0.5.8 支持 Firefox 扩展 `>=0.5.7 <0.6.0`；扩展 0.5.8 支持同范围的宿主插件。
- 区间内两端可以独立更新，不要求同时发版；新功能按能力协商。超出版本区间时才显示版本横幅。
- 开发依赖和 CI 的 Node 版本更新为 26.13.1。

### 新增与改进

- 新增 `browser_scroll_into_view`：用 CSS 选择器把图片、正文或其他已有布局的元素滚入视口。支持匹配序号、`start` / `center` / `end` / `nearest` 对齐方式及 iframe。
- 原生滚动会处理目标的嵌套滚动祖先，不再要求目标本身是滚动容器；结果返回滚动后的几何位置，图片加载、遮挡和实际渲染仍需截图确认。
- 新宿主连接旧扩展时，既有工具照常工作，调用新滚动工具会提示更新扩展，不会发送未知动作。
- 侧边栏设置页显示当前支持的插件区间，版本提示改为“超出兼容区间”，不再笼统要求两端同时更新。

### 验证

- 两端类型检查和构建通过；插件 215 项、扩展 365 项自动测试通过。无可用 Chromium 时，Chromium 端到端用例跳过。
- 在本机 DSH 0.3.0-rc.1 上完成宿主安装和 Firefox 0.5.8 扩展重载。
- 实测旧扩展 0.5.7 与新宿主 0.5.8 可正常使用既有工具；重载新扩展后，在 Trilium 页面成功将正文标题滚入视口，并通过截图确认显示结果。

### 安装

在 DeepSeek Harness 的**插件**页安装或更新宿主插件，并从 [Firefox Add-ons](https://addons.mozilla.org/zh-CN/firefox/addon/dsh-browser-firefox/) 安装或更新扩展。商店版本可能尚未更新到 0.5.8；本页附件是本次生成的本地安装包。

### 本地产物

| 文件 | 用途 |
|---|---|
| `dsh-browser-firefox-0.5.8.tgz` | DSH 插件安装包 |
| `dsh-browser-firefox.zip` | Firefox 扩展构建包 |
| `dsh-browser-firefox-extension-source.zip` | 与扩展构建包配套的 AMO 审核源码包 |
| `SHA256SUMS` | 以上三个产物的 SHA-256 校验和 |

## English

This release adds DSH 0.3.0-rc.1 support, widens the supported component version ranges, and adds element-based viewport scrolling.

### Compatibility

- The host plugin supports **DSH 0.2.3-alpha.2 or later**, including DSH 0.3.0-rc.1.
- DSH 0.3.x requires host plugin 0.5.8 or later; the bridge compatibility range does not bypass DSH's peer checks.
- Host 0.5.8 supports Firefox extension `>=0.5.7 <0.6.0`; extension 0.5.8 supports hosts in the same range.
- Either component can update independently within that range. New features rely on capability negotiation, and the version banner appears only when a peer is outside the range.
- Development and CI now use Node 26.13.1.

### New and improved

- `browser_scroll_into_view` scrolls an existing, laid-out element into view using a CSS selector. It supports a match index, `start` / `center` / `end` / `nearest` alignment, and iframes.
- Native scrolling handles nested scrolling ancestors without requiring the target itself to be a scroll container. The result reports the post-scroll geometry; image loading, occlusion, and actual rendering still require a screenshot check.
- With a new host and an older extension, existing tools keep working. Calling the new scroll tool asks for an extension update instead of sending an unknown action.
- Sidebar settings show the supported plugin range. The version notice now reports an out-of-range peer instead of demanding that both components update together.

### Verification

- Type checks and builds pass for both components; 215 plugin tests and 365 extension tests pass. Chromium end-to-end cases are skipped when Chromium is unavailable.
- The host was installed on DSH 0.3.0-rc.1 and the Firefox 0.5.8 extension was reloaded for local verification.
- An older 0.5.7 extension kept working with host 0.5.8. After reloading the new extension, a Trilium note heading was scrolled into view and visually checked with a screenshot.

### Install

Install or update the host from DeepSeek Harness **Plugins**, and install or update the extension from [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/dsh-browser-firefox/). The store may not yet offer 0.5.8; the assets below are the locally built packages.

### Release assets

| File | Purpose |
|---|---|
| `dsh-browser-firefox-0.5.8.tgz` | DSH plugin package |
| `dsh-browser-firefox.zip` | Firefox extension build |
| `dsh-browser-firefox-extension-source.zip` | AMO review source package |
| `SHA256SUMS` | SHA-256 checksums for the three assets above |
