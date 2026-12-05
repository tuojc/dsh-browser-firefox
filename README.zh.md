# dsh-browser-firefox

[English](README.md) | 中文

Firefox 版的 DeepSeek Harness 浏览器操作插件，让模型直接读取并操作你**正在使用的 Firefox 标签页**，登录态、会话与 Cookie 全程保留。

- **后台静默操作**：导航与点击链接一律新建标签页（不覆盖当前页、不抢焦点），Agent 在后台完成操作。
- **常驻运行**：扩展加载后即常驻并保持桥接连接，无需先点开侧边栏。
- **会话级分组**：每个 dsh 对话固定一个带颜色的标签页组，组名取自目标域名（如 `bilibili.com`）。
- **卡片跟随你**：问答与审批卡片出现在**你最近操作的那一侧**——在侧边栏发消息就进侧边栏，在 dsh web 发消息就进 dsh web。

本项目从 [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser)（MIT 许可）移植为 Firefox 版，保留原作者版权（见 [LICENSE](./LICENSE)）。

---

## 这是什么

[dsh](https://github.com/deepseek-ai/deepseek-harness)（DeepSeek Harness）是 DeepSeek 的开源插件式 Agent 框架。本仓库提供配套的两个组件：

| 组件 | 位置 | 作用 |
|---|---|---|
| **bridge 插件** | `plugin/` | 装在 dsh web 里的本地服务端（WebSocket 桥） |
| **Firefox 扩展** | `extension/` | 装在 Firefox 里，实际操作浏览器标签页 |

页面被转成带编号交互元素清单的结构化文本，模型按编号操作元素；遇到文本无法表达的内容（图片、图表、验证码）时，`browser_screenshot` 把截图作为**原生图像块**直接送入对话上下文，模型直接看图。

## 快速开始

### 第 1 步：安装 bridge 插件

> **前置要求**：dsh 版本需 **≥ 0.2.3-alpha.2**。0.2.2 及更早的 WebServer 路由认证与网关契约不兼容，会被 dsh 的兼容性检查跳过或导致扩展无法连接。插件与 Firefox 扩展必须同版本，否则侧边栏顶部会出现版本不一致的黄色横幅。

```sh
dsh plugin --profile web add dsh-browser-firefox@latest
```

**安装后重启 `dsh web` 生效。**

### 第 2 步：安装 Firefox 扩展

扩展已上架 Firefox 扩展商店，直接安装👉 [DSH 浏览器助手 - addons.mozilla.org](https://addons.mozilla.org/zh-CN/firefox/addon/dsh-browser-firefox/)（也可在 AMO 搜索「dsh 浏览器助手」）。

### 第 3 步：填写 token（仅首次）

```sh
cat ~/.dsh/ext-bridge-token   # 复制输出
```

打开扩展侧边栏 → 右上角 ⚙️ 设置 → 把复制的内容粘贴到 **Token** 一栏 → 保存并连接。（桥地址留空即可自动探测；探测范围见下方「端口发现」。）

> **为什么 Firefox 必须填 token（0.3.1 起，与上游同步的安全收紧）**：Firefox 扩展的 `moz-extension://` Origin 是每次安装随机生成的 UUID，无法据此辨认扩展身份，所以 bridge 要求 Firefox 客户端一律出示 token。没填或填错时，面板会显示「需要 Token」横幅引导你完成这一步。

### 验证

```sh
# bridge 发现端点应返回 WS 地址
curl -s http://127.0.0.1:3080/ext/bridge-config
# => {"wsUrl":"ws://127.0.0.1:3080/ext/bridge"}
```

**端口发现**：扩展按顺序探测 `3080`、`3081`、`3090`（`dsh web` 常用端口）、`14389`（历史端口）与 `43189`–`43198`（插件的发现信标段）。若你的 dsh 跑在别的端口，直接在扩展设置里手填 `ws://127.0.0.1:<端口>` 即可。

## 更新组件

插件与扩展**必须同版本**，更新时两端一起换：

- **插件**：`dsh plugin --profile web add dsh-browser-firefox@latest`，然后重启 `dsh web`
- **扩展**：在 Firefox 附加组件站更新，或 `about:debugging` 重新载入新的构建

版本不一致时，侧边栏顶部会出现黄色横幅提示（两端握手时会互相核对版本号）；侧边栏 **设置页的「版本」卡片**同时列出扩展与 dsh 插件的当前版本，并提示附加组件站上的新版本。

从源码构建扩展时，请以 `extension/manifest.example.json` 为模板并同步 `permissions` 与 CSP `connect-src`（真实 `manifest.json` 含个人 gecko.id，不入库）：模板缺 `webNavigation` 会丢失 iframe 聚合快照，缺 `https://addons.mozilla.org` 会让更新检查被 CSP 拦掉。

## 功能

| 能力 | 工具 | 说明 |
|---|---|---|
| 读取页面 | `browser_snapshot` | 结构化文本快照：标题/URL/正文/编号控件/表单字段（敏感值掩码）；`delta: true` 只返回变化；`region` 只读某区域；含 iframe 时自动聚合（主帧 80% 预算，其余小节附后） |
| 点击元素 | `browser_click` | 按编号点击；若是 http/https 链接则**后台新开标签页**，否则普通点击 |
| 填写表单 | `browser_type` | 输入文本；`replace` 先清空再输入 |
| 按键 | `browser_press` | Enter / Tab / Escape / 方向键等 |
| 滚动 | `browser_scroll` | 视口滚动（up/down/top/bottom） |
| 导航 | `browser_navigate` | **后台静默新建标签页**打开 URL，不覆盖当前页 |
| 历史 | `browser_back` / `browser_forward` | 当前标签页内后退/前进 |
| 刷新 | `browser_reload` | 重新加载当前标签页 |
| 读区域 | `browser_get_text` | 懒加载内容 / 局部文本 |
| 等待 | `browser_wait` | 页面加载与渲染稳定检测 |
| 截图 | `browser_screenshot` | 按需截取当前视口（视觉兜底），图像作为原生图像块直接进模型上下文。`fullPage` / `region` 参数目前为预留占位，尚未实现 |
| DOM 操作 | `browser_evaluate` | **受限的预编译操作**（Firefox 禁止扩展注入任意 JS）：`count` / `getText` / `click` / `setValue` / `querySelectorAll`，用 CSS 选择器定位，支持 `index` 与 `frame` |
| 列出标签页 | `browser_list_tabs` | 列出当前会话分组内的所有标签页（`*` 标记工作标签页） |
| 打开标签页 | `browser_open_tab` | 后台开新页（归组），返回标签页 id |
| 切换工作页 | `browser_follow_tab` | 后续操作作用于指定标签页 |
| 关闭标签页 | `browser_close_tab` | 只能关闭本会话打开/归入本组的标签页；用户自己的标签页会被拒绝 |

### 问答卡片

助手经 `ask_user_question` 提问时，问题卡片出现在侧边栏底部——在浏览器里选择/填写/放弃即可，不必切到 dsh web。

**卡片会在你最近操作的那一侧弹出。** 桥能看到这个会话最近一条消息是从哪发出的：侧边栏发的经过桥，dsh web 发的只留在宿主日志里。所以：

- 你**在侧边栏**发过消息 → 卡片进侧边栏
- 你**在 dsh web** 发过消息 → 卡片进 dsh web
- 侧边栏**没打开** → 一律进 dsh web

子会话（subagent）里的提问也会归到父会话的卡片上，不会漏掉；待处理项属于其它会话时侧边栏给出一键切换提示，同一会话有多项时显示剩余数量。

> **已知局限**：插件无法得知 dsh web 窗口是否在前台。若你从侧边栏切到 dsh web 但不发消息，卡片仍会进侧边栏。由 `answerTimeoutMs`（默认 10 分钟）兜底——超时未答即结算为「用户未回答」，不会永久卡住回合。

### 审批卡片

宿主需要权限确认时（工具调用审批、权限询问），卡片出现在侧边栏：显示工具名与原因，点「允许一次」或「拒绝」即完成该次确认，不必切到 dsh web。路由规则与问答卡片相同。侧边栏关闭期间到达的审批会缓存，重新打开即重放；桥断开时自动回落给 dsh web。

### 权限级别

输入区盾牌按钮选择权限级别——锁定（不碰页面）/ 只读（默认，可读不可动）/ 读写（全自动）；按钮按当前级别着色（锁定=红、读写=黄），被拒绝的调用会告诉模型当前级别与切换方法。

### 附件

输入区回形针按钮可添加图片（走宿主多模态通道，张数/尺寸等限制跟随宿主投影），以及**其他任意文件**。非图片文件原样上传到本地 DSH，并通过 prompt receipt 引用；由 DSH 自己的工具和技能判断能否读取、如何读取，Office/PDF 渲染和文档中的图片也交给 DSH 处理。扩展不再解析文档，也不把正文拼进消息，附件只显示紧凑卡片。文件上限 20 MiB。也可直接粘贴；消息历史中的图片经 `session/attachment` 回读渲染，点击可放大。

### 后台静默操作

`browser_navigate` 与点击链接都用 `active:false` 新建标签页——浏览器**停留当前页、不切走**。扩展内部维护「工作标签页」，后续 `browser_snapshot`/点击等操作静默作用在这个后台标签页上。

工作标签页被关掉后，后续操作会明确报「工作标签页已关闭，请重新 snapshot」，而不会静默改到另一个页面执行——快照的编号属于特定页面，换页面执行会点错东西。

### 常驻运行

Firefox MV3 的 background 默认是 event page，空闲 45-90 秒会休眠。本扩展用 3 个错峰的 alarm（每 20 秒）持续保活，使 background 常驻、WebSocket 桥常连——Agent 随时能操作浏览器，无需先点侧边栏。

### 截图（视觉兜底）

当页面内容是图片/公式/验证码等无法用文本表达时，模型可调 `browser_screenshot` 截图：图像存入宿主附件库并作为**原生图像块**直接返回给模型查看（支持视觉的 DeepSeek 路由原生读图；纯文本路由由宿主自动降级为占位符）。不再产生本地临时文件。

### 会话级标签页组

每个 dsh **会话固定一个 Firefox 标签页组**：该会话内导航/点击链接新建的标签页都归入同一组，颜色自动分配（蓝/绿/红/紫…循环），**组名取自目标域名**（去 `www.` 前缀，如 `bilibili.com`）——不同会话不同颜色、不同域名，连续性工作聚在一起。

## 配置

插件配置写在 profile 的 `cordis.patch.yml`（`~/.dsh/profiles/web/cordis.patch.yml`）里 `bridge-browser` 那一行：

| 字段 | 默认 | 说明 |
|---|---|---|
| `token` | 自动生成 | 固定 bearer token。留空则首次启动生成并持久化到 `~/.dsh/ext-bridge-token`（`0600`） |
| `toolTimeoutMs` | `60000` | 单次浏览器工具调用的超时 |
| `snapshotMaxChars` | `12000` | 单次快照的渲染字符上限（保护模型上下文） |
| `maxInteractiveItems` | `120` | 单次快照的交互元素上限 |
| `sessionWorkspacePath` | `~/.dsh/browser-sessions` | 扩展创建会话所用的工作区。设为空串则不分组 |
| `deferSessionCreate` | `true` | 会话延迟到首条消息才真正创建（打开侧边栏不聊天不留痕迹） |
| `preferWebAnswerer` | `true` | 无法判断谁更活跃时（会话尚无消息）是否优先给 dsh web |
| `answerTimeoutMs` | `600000` | 卡片无人应答多久后结算（10 分钟）；`0` 关闭该兜底 |
| `discoveryBeacon` | `true` | 是否绑定发现信标端口（43189–43198），让临时端口的 Desktop 实例也能被找到 |

## 架构

```
sidebar panel (React) ◄─port─► background script ◄─WS─► dsh bridge 插件
                                    │
                 tabs.sendMessage (DSH_ACTION / DSH_RESOLVE_ELEMENT)
                                    ▼
                           content script (快照 / 动作 / 元素解析 / 隐私)
```

- **bridge 插件**（`plugin/`）：token 认证的 WebSocket 服务端、工具分发、会话标识透传；挂载 `/ext/bridge`（WS）与 `/ext/bridge-config`（地址自动发现），另有发现信标在 43189–43198 跟踪临时端口。
- **扩展 background**（`extension/src/background/`）：桥连接（指数退避重连 + alarm 保活）、工具分流（导航/链接在 background 新建标签页并分组，其余分发到 content script）、标签页组管理。
- **content script**（`extension/src/content/`）：纯文本快照、稳定编号、元素解析、动作执行、敏感字段掩码。
- **panel**（`extension/src/panel/`）：React 侧边栏对话界面，Markdown 渲染（已消毒）。
- **协议**：`plugin/src/protocol.ts` 是两端共享的帧格式定义（`tool.call` 帧含 `expiresAt`/`sessionId`/`title`；超时或取消时服务端以 `tool.cancel` 撤回调用）。`ui.attached` 帧上报侧边栏在场状态，用于判断卡片能否显示。协议存在版本号，旧插件遇到不认识的帧会断开，因此两端必须同版本。

## 从源码构建

前置要求：Node.js `>=26.12.1`、pnpm 11.x、Firefox `>=140`（标签页组需要）。

> **从源码 clone 后**，先执行 `cp extension/manifest.example.json extension/manifest.json`，并把其中 `gecko.id` 改成你自己的唯一邮箱（提交 AMO 签名需要，仓库不含个人 manifest）。

```sh
pnpm install
pnpm build          # 依次构建 bridge 插件 + 扩展
pnpm typecheck      # 类型检查
pnpm test           # 单元测试
```

构建产物：

| 组件 | 分发方式 | 本地产物 |
|---|---|---|
| 插件 | 发布到 npm（`dsh-browser-firefox`），用户一行命令安装 | `plugin/lib/`（构建输出） |
| 扩展 | 提交 AMO（Firefox 扩展商店） | `extension/dsh-browser-firefox.zip`（安装包）、`extension/dsh-browser-firefox-extension-source.zip`（AMO 审核用源码包） |

`pnpm build` 不会打 zip，需按 [AGENTS.md](./AGENTS.md) 的打包步骤手动生成。

## 目录结构

```
plugin/                                 # dsh 侧 bridge 插件（npm 包 dsh-browser-firefox）
  src/                                  # 源码（协议 / 服务端 / 工具 / 问答 / 审批）
  lib/                                  # 构建产物
  cordis.patch.yml                      # 插件注册配置
  icon.svg                              # 插件在 dsh 插件列表中的图标
extension/                              # Firefox 扩展
  src/background/                       # 桥连接 / 工具分流 / 分组管理
  src/content/                          # 快照 / 动作 / 元素解析
  src/panel/                            # React 侧边栏
  _locales/                             # 清单文案本地化（zh_CN、en）
  src/browser.d.ts                      # browser.* 类型声明
  manifest.json                         # Firefox MV3 清单
  dist/                                 # 构建产物
  dsh-browser-firefox.zip               # 加载 / 提交包
  dsh-browser-firefox-extension-source.zip  # 源码包
scripts/install-firefox.sh              # 一键安装（跨电脑）
README.md / README.zh.md / PRIVACY.md / LICENSE
package.json / pnpm-workspace.yaml / pnpm-lock.yaml
```

## 安全

- **bridge 路径自带 token 认证**。桥以宿主 owner 身份访问网关，因此非回环客户端被限制在**命名空间白名单**内（`session` / `workspace` / `userQuestions`），其余一律拒绝——包括 `terminal/*`、`dynamicCordisRunner/*`、`pluginManager/*`、`commands/execute`、`workspaceFiles/*` 等可执行命令或代码的端点。新增的宿主端点默认被拒。
- **Firefox 扩展一律要求 token**：`moz-extension://` Origin 是每次安装随机生成的 UUID，无法据此辨认扩展身份，不构成安全边界。
- **页面文本被标记为不可信**：所有页面派生内容（快照、区域文本、DOM 读取）在送入模型前包裹在带随机 nonce 的边界中，页面无法伪造闭合标签来注入指令。这是纵深防御，动作的实际闸门仍是宿主审批与扩展权限级别。
- **敏感字段掩码**：密码、支付卡号等敏感输入在快照中一律掩码为 `••••`（匹配依据包括字段名、`aria-label`、关联 `<label>` 文本与 `autocomplete` 语义，如 `cc-*`、`current-password`、`one-time-code`）。
- **导航/点击链接只在后台新建标签页**，不覆盖、不抢用户当前页面。
- **仅限本机回环使用**：桥地址是 `ws://` 明文，token 与页面内容在传输中不加密。如需远程部署（`dsh web --host 0.0.0.0`），请在前面自建 wss/TLS 反向代理，不要在不可信网络直接暴露 3080 端口。

## 许可

MIT © 2026 Yuxiang Lin（原 [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser) 作者）；Firefox port modifications © 2026 tuojc。保留原版权声明与 MIT 协议。
