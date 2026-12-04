# dsh-browser-firefox

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）的 Firefox 浏览器操作 bridge 插件。与 Firefox 扩展「[DSH 浏览器助手](https://addons.mozilla.org/zh-CN/firefox/addon/dsh-%E6%B5%8F%E8%A7%88%E5%99%A8%E5%8A%A9%E6%89%8B/)」配套使用，让模型读取并操作你正在使用的 Firefox 标签页（登录态保留、后台静默新开标签页、会话级标签页组）。

完整文档与源码：<https://github.com/tuojc/dsh-browser-firefox>

## 安装

需要 dsh **≥ 0.2.3-alpha.2**；配套 Firefox 扩展需与插件同版本（否则侧边栏会出现版本横幅）。

```sh
dsh plugin --profile web add dsh-browser-firefox@latest
```

安装后重启 `dsh web` 生效。首次启动会在 `~/.dsh/ext-bridge-token` 生成 bearer token（`0600` 权限）。

## 配套扩展与 token

1. 从 AMO 安装 Firefox 扩展：[DSH 浏览器助手](https://addons.mozilla.org/zh-CN/firefox/addon/dsh-%E6%B5%8F%E8%A7%88%E5%99%A8%E5%8A%A9%E6%89%8B/)。
2. 打开扩展侧边栏 → 设置 → 把 `~/.dsh/ext-bridge-token` 的内容粘贴到 Token 一栏 → 保存并连接（桥地址留空即可自动探测 3080/3081/3090 与发现信标段 43189–43198）。

> Firefox 的 `moz-extension://` Origin 是每次安装随机生成的 UUID，不构成身份边界，因此 0.3.1 起 Firefox 客户端必须出示 token（与上游 [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser) 同步的安全收紧）。

## 提供的工具

`browser_snapshot`（结构化文本快照，支持 `delta` / `region` / iframe 聚合）、`browser_click`、`browser_type`、`browser_press`、`browser_scroll`、`browser_navigate`（后台新标签页）、`browser_back` / `browser_forward` / `browser_reload`、`browser_get_text`、`browser_wait`、`browser_evaluate`（受限预编译 DOM 操作，非任意 JS）、`browser_screenshot`（视觉兜底，图像作为原生图像块进模型上下文）、`browser_list_tabs`、`browser_open_tab`、`browser_follow_tab`、`browser_close_tab`。

共 17 个工具。页面渲染为带编号交互元素清单的文本；截图存入宿主附件库并以**原生图像块**返回给模型，不产生本地临时文件。

## 交互卡片

宿主发起的 `ask_user_question` 与权限审批，卡片会推给扩展侧边栏——但**只在侧边栏是你最近操作的那一侧时**。插件按「本会话最后一条消息从哪发出」判断归属：侧边栏发的经过桥（插件直接看到），dsh web 发的只留在宿主日志里，通过消息的 `rpcId` 归因区分。侧边栏未打开时一律交给 dsh web。

`answerTimeoutMs`（默认 10 分钟）保底：无人应答的卡片会被结算，不会永久占用回合。

## 安全

桥以宿主 owner 身份访问网关，因此非回环客户端被限制在命名空间白名单内（`session` / `workspace` / `userQuestions`），`terminal/*`、`dynamicCordisRunner/*`、`pluginManager/*` 等可执行端点默认拒绝。页面派生文本在送入模型前包裹在带随机 nonce 的不可信边界中。

## 许可

MIT。本项目是 [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser) 的 Firefox 移植版，保留原作者版权。
