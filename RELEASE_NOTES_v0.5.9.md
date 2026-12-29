# v0.5.9 — 浏览器操作提速与局部工作流

[中文](#中文) | [English](#english)

## 中文

本次更新优化网页操作、局部快照和 iframe 调度，并加入操作后验证、区域截图和侧边栏会话检索。

### 新增与改进

- 静态操作不再固定等待 250 ms；DOM 变化会立即触发条件检查，持续变化时使用有界静默窗口。
- `browser_click` 与 `browser_type` 支持 `waitFor`，可在原文档验证元素状态；超时或断连不会自动重放写操作。
- `browser_snapshot` 支持 `region` 与 `frame`，`browser_get_text` 支持 `frame`。整页与局部快照拥有独立增量基线，不回退到整页。
- iframe 热读取不再重复注入内容脚本，最多同时读取两个子帧，保持结果顺序与失败隔离。
- `browser_screenshot({region})` 在扩展内裁剪目标与视口的可见交集，不发送整图回退，不返回点选 ID。
- Firefox 侧边栏支持按会话标题搜索、键盘选择，以及阅读历史时的新回复提示。
- 权限切换改由扩展后台立即通知宿主，并在连接恢复后补同步，避免等待侧边栏渲染导致下一次模型步骤仍读到旧权限。

### 兼容性

- 宿主与扩展版本均为 **0.5.9**，双端兼容区间仍为 `>=0.5.7 <0.6.0`。
- DSH peer 下限保持 `>=0.2.3-alpha.2`；DSH 0.3.x 的宿主插件下限保持 0.5.8。
- 局部读取、操作后验证和区域截图通过能力协商启用。旧扩展不支持时明确提示更新，既有工具不受影响。

## English

This release speeds up browser actions, scoped snapshots and iframe scheduling, and adds post-action verification, region capture and conversation search.

### New and improved

- Static actions no longer incur a fixed 250 ms wait. DOM changes trigger condition checks immediately, with a bounded quiet window for changing pages.
- `browser_click` and `browser_type` accept `waitFor` for verification in the original document. Timeouts and disconnects never replay a write.
- `browser_snapshot` accepts `region` and `frame`; `browser_get_text` accepts `frame`. Full-page and scoped delta baselines stay independent.
- Warm iframes retain their content scripts, with at most two child-frame reads in flight and ordered, failure-isolated results.
- `browser_screenshot({region})` crops the visible intersection inside the extension, never substitutes a full viewport and returns no click ID.
- The Firefox sidebar adds title filtering, keyboard selection and a new-reply notice that preserves reading position.
- Permission changes are forwarded immediately by the extension background and synchronized again after reconnects, so the next model step no longer has to wait for a sidebar render before seeing the new level.

### Compatibility

- Host and extension versions are **0.5.9**. The peer range remains `>=0.5.7 <0.6.0` on both sides.
- DSH peer requirements stay at `>=0.2.3-alpha.2`; DSH 0.3.x still requires host plugin 0.5.8 or later.
- Scoped reads, post-action verification and region capture use capability negotiation. Existing tools remain available on older extensions.
