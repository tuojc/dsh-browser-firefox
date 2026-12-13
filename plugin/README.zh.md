# dsh-browser-firefox

[English](README.md) | [中文](README.zh.md)

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的 Firefox 桥接插件。在平时使用的 Firefox 中读取和操作网页，也可在扩展侧边栏与 DSH 对话。

## 快速开始

当前版本为 **0.5.8**。需要 **Firefox 140 或更新版本**，以及 **DSH 0.2.3-alpha.2 或更新版本**。DSH 0.3.x 必须使用 **0.5.8 或更新版本的宿主插件**；双端兼容区间不能绕过 DSH 的 peer 依赖检查。

1. 在 DSH 中打开**插件 → 添加插件**，输入 `dsh-browser-firefox`，安装并启用已发布的插件包。
2. 从 Mozilla 附加组件站安装配套扩展 [DSH 浏览器助手](https://addons.mozilla.org/zh-CN/firefox/addon/dsh-browser-firefox/)。
3. 在 Firefox 扩展侧边栏打开**设置**，把 `~/.dsh/ext-bridge-token` 文件的内容粘贴到 **Token** 栏，**桥地址**留空以自动发现本机服务，再点击**保存并连接**。请妥善保管 Token。

宿主 0.5.8 支持扩展 `>=0.5.7 <0.6.0`，扩展 0.5.8 支持同范围的宿主。区间内可独立更新，不要求锁步；第 4 段仍是单端修订位。只有对端超出区间才显示版本横幅，新功能由能力协商决定。

`browser_scroll_into_view` 需要两端 0.5.8 或对应能力。旧宿主不注册此工具；新宿主连接旧扩展时，调用此工具会提示更新扩展，既有工具不受影响。

## 文档

浏览器工具、权限、任务分组、附件和排错方法见[公开使用指南](https://github.com/tuojc/dsh-browser-firefox/blob/HEAD/README.zh.md)，数据处理方式见[隐私说明](https://github.com/tuojc/dsh-browser-firefox/blob/HEAD/PRIVACY.md)。

## 许可

MIT。本项目移植自 [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser)，保留原版权声明。
