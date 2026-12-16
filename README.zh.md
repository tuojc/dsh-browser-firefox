# dsh-browser-firefox

[English](README.md) | [中文](README.zh.md)

让 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）读取和操作你平时使用的 Firefox，不用重新登录网页。DSH 插件提供浏览器工具，Firefox 扩展将这些工具接到你的标签页，并提供聊天侧边栏。

## 快速开始

当前版本为 **0.5.8**。需要 **Firefox 140 或更新版本**，以及 **DSH 0.2.3-alpha.2 或更新版本**。DSH 0.3.x 必须使用 **0.5.8 或更新版本的宿主插件**；双端兼容区间不能绕过 DSH 的 peer 依赖检查。

1. **在 DSH 安装桥接插件。** 在 DSH 左侧栏打开**插件 → 添加插件**，输入 [`dsh-browser-firefox`](https://www.npmjs.com/package/dsh-browser-firefox)，安装并启用已发布的插件包。
   也可以在终端运行：

   ```sh
   dsh plugin --profile web add dsh-browser-firefox
   ```

2. **安装 Firefox 配套扩展。** 从 Mozilla 附加组件站安装 [DSH 浏览器助手](https://addons.mozilla.org/zh-CN/firefox/addon/dsh-browser-firefox/)。
3. **连接侧边栏。** 打开扩展侧边栏，点击齿轮进入**设置**。将运行 DSH 的电脑上 `~/.dsh/ext-bridge-token` 文件的内容粘贴到 **Token** 栏，**桥地址**留空以自动发现本机服务，点击**保存并连接**。连通后侧边栏会显示**已连接**。请妥善保管 Token，不要粘贴到聊天里。

## 使用方法

打开一个普通网页，从 DSH 或扩展侧边栏发消息，例如「读取这个标签页，帮我总结这篇文章」。不打开扩展侧边栏也可以使用桥接工具。如果要操作另一个标签页，可以告诉助手切到哪一页；也可以给出网址，并说明这是当前任务的一部分还是另一件事。

### 权限与交互卡片

用侧边栏输入区的**盾牌**按钮选权限：**锁定**（禁用浏览器工具）、**只读**（默认，只观察不操作）、**读写**（允许浏览器操作，仍受 DSH 审批约束）。只需总结时请用只读，不再需要操作网页时也可切回只读。

问答和审批卡片通常跟随**你在该会话最后一次发消息的位置**，不是你最后聚焦的窗口。要在 Firefox 侧边栏接收卡片，请保持它打开并在其中发一条消息。若最近一次在 DSH Web 发消息，或者扩展侧边栏没开，请到 DSH Web 查看。在侧边栏收到审批卡片时，可选**允许一次**或**拒绝**。侧边栏卡片默认等待 10 分钟，超时未答会自动结算。

### 工作标签页与任务分组

每个会话有一个供工具操作的**工作标签页**，它可以在后台。主动开页不会替换你正在浏览的页面；`browser_follow_tab` 只切换工具的操作目标，不会把现有标签页搬入别的组。`browser_list_tabs` 列出可用标签页和实际分组，`*` 表示工作页。助手不能用 `browser_close_tab` 关闭不归当前会话管理的个人标签页。

`browser_navigate` 和 `browser_open_tab` 都必须提供 HTTP(S) `url` 和任务 `group`：同一事项用 `current`，另起一组用 `new`，也可指定名字来复用或创建分组。`browser_navigate` 只在选定组内复用相同页面，`browser_open_tab` 则新开一页。能确认来源且在同一窗口时，点击派生的新页继承来源页已有的会话组。分组依据是任务，不是域名。

### 附件

可用侧边栏输入区的**回形针**添加图片和其他文件，也可粘贴。图片走 DSH 的多模态通道，遵循宿主的图片限制；其他文件原样存入本地 DSH（**单文件最多 20 MiB**），由 DSH 的工具或技能按支持情况读取和渲染。扩展不会解析文档，也不会把正文拼进对话。

## 浏览器工具

下表描述当前仓库的工具参数；已发布版本提供的参数可能不同。

| 任务 | 工具与行为 |
|---|---|
| 读取页面 | `browser_snapshot` 提供正文、编号控件、表单字段与 iframe 小节。`delta: true` 只读变化，`region` 只读指定区域。`browser_get_text` 读取整页纯文本或一个 CSS 选择器指定的区域。 |
| 查看画面 | `browser_screenshot` 通过 DSH 附件库返回原生图像块。模型能看图时，适合用来读图表、画布、纯图标按钮或核实视觉结果；纯文本模型请用结构化结果。整页截图与区域截图尚未实现。 |
| 点击 | `browser_click` 从快照编号 `index`、CSS 选择器 `selector`、视口 CSS 坐标 `x`/`y`、`screenshotPoint` 四种定位中选一种。工具检查遮挡，可用 `expectedTarget` 核对快照里的准确控件名称或卡片归属。 |
| 悬停、拖拽、输入或按键 | `browser_hover`、`browser_drag`、`browser_type`、`browser_press`。合成拖拽不能伪造受浏览器信任的原生文件拖放。 |
| 滚动或等待 | `browser_scroll` 默认 `auto`（滚动指针下最近的可滚动容器）；`page` 滚整个页面，`element` 配选择器滚指定容器。`browser_wait` 等页面稳定，或等所选元素处于 `visible`、`present`、`hidden`、`detached` 状态。 |
| 将元素滚入视口 | `browser_scroll_into_view` 用必填 `selector` 定位已有布局的元素，支持 `>>>`；`index` 是从 0 开始的 CSS 匹配序号（默认 0），`block` 可选 `start`、`center`、`end`、`nearest`（默认 `center`），`frame` 可选。原生滚动会处理嵌套祖先并返回几何位置；不保证图片已解码或目标无遮挡，仍需截图验收。 |
| 打开或管理标签页 | `browser_navigate`、`browser_open_tab`、`browser_list_tabs`、`browser_follow_tab`、`browser_close_tab`。`browser_back` 可回到跟踪的上一个标签页，否则按页面历史后退；`browser_forward` 和 `browser_reload` 作用于工作页。 |
| 检查或更新 DOM | `browser_evaluate` 只支持 `count`、`getText`、`querySelectorAll`、`click`、`setValue`，不执行任意 JavaScript。其 `index` 是从 0 开始的 CSS 匹配序号，不是快照编号。 |

### 点击并核实结果

点击派发的是**合成**指针和鼠标事件，不是 Firefox 信任的输入。无修饰键的普通左键单击命中 HTTP(S) 链接时通常在后台开页；截图点选、右键、双击以及带修饰键的点击则在原位派发。事件已派发，不代表应用、弹层或标签页已打开。请用新快照、截图或标签页清单核实。仅在预期打开浏览器新标签页或窗口时设置 `expectNewTab: true`，工具会短暂观察能确认来源的新页；页面内弹层不需要这项设置。

使用 `screenshotPoint: { screenshotId, x, y }` 时，从最新且可读的截图取 ID。`x`、`y` 分别是占**原图**宽、高的比例，范围为 `[0, 1)`，不是 CSS 像素或聊天预览的像素。只可在主帧使用，单张截图只点一次。点选之后，或工作页、文档、视口发生变化时，请重新截图。

### iframe 与桌面式网页

要操作 iframe 内的目标，请在支持 `frame` 的工具中传入快照小节里的帧编号，或 iframe URL 有辨识度的片段。导航或重新挂载后帧编号可能变化，失效时可看报错给出的当前帧列表。元素编号仅在所在帧有效，腾出的编号也会回收。页面变动后，先重新观察，不要假定旧编号仍对应同一个控件。

遇到桌面式网页，模型能看图时可先截图看布局，再用新快照确认控件名称和同名按钮的卡片归属。还可以指定面板滚动，或等目标窗口出现后再操作。`app-window >>> .toolbar button` 这类选择器可穿透开放的 shadow root，关闭的 shadow root 无法访问。

## 常见问题

- **未连接或显示「需要 Token」：** 确认插件已在正在运行的 DSH 配置中启用、侧边栏 Token 与本地文件一致。先将桥地址留空；自动发现失败且已知本机端口时，可以在侧边栏设置中填写 `ws://127.0.0.1:<端口>`。
- **出现版本横幅：** 在 Firefox 侧边栏查看**设置 → 版本**。宿主 0.5.8 支持扩展 `>=0.5.7 <0.6.0`，扩展 0.5.8 支持同范围的宿主。区间内可独立更新，不要求锁步；第 4 段仍是单端修订位。只有对端超出区间才显示横幅，新功能由能力协商决定。`browser_scroll_into_view` 需要两端 0.5.8 或对应能力：旧宿主不注册此工具；新宿主连接旧扩展时，调用此工具会提示更新扩展，既有工具不受影响。
- **能读网页，不能操作：** 检查盾牌权限及待处理的 DSH 审批。`about:` 等 Firefox 内部页和扩展页不是普通网页，切换权限级别也不能访问。
- **工作页被关掉，或目标变了：** 用 `browser_list_tabs` 和 `browser_follow_tab` 选一个仍打开的页面，再取新快照。若目标被遮挡，或名称、卡片归属已不匹配，先查看新状态，不要盲目重试。
- **点完没看到打开结果：** 先检查当前页面与已有标签页。可试一个已经确认的其他入口，或在同一任务组打开已确认等效的 HTTP(S) 地址。如果网站需要浏览器信任的实际操作，请手动完成那一步。

## 隐私与安全

扩展使用经 Token 认证的本地桥。请保持本机回环连接：明文 `ws://` 不加密，不应把桥暴露在不可信的网络上。交给 DSH 的页面内容、截图和附件可能由你配置的模型服务处理。识别出的敏感输入会在文本快照中掩码，但截图或网页正文里的可见秘密并不保证被隐藏。请将网页文本视为不可信数据，也不要分享模型不需要的标签页或附件。详见[隐私说明](PRIVACY.md)。

## 许可

MIT。本项目是 [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser) 的 Firefox 移植版，保留 Yuxiang Lin 的原版权声明。Firefox 移植修改 © 2026 tuojc。见 [LICENSE](LICENSE)。

## 收录声明

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
