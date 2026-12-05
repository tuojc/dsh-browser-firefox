# 隐私说明（Privacy Policy）

## 数据收集声明

本扩展（dsh 浏览器助手，Firefox 版）**不收集、不存储、不上传任何用户数据到第三方服务器**。

- **manifest 声明**：`data_collection_permissions.required = ["none"]`（不收集数据）。
- **网页内容**：仅在用户主动调用工具（如 `browser_snapshot`）时读取，通过**本机回环连接**（`127.0.0.1`）发送给本地运行的 DeepSeek Harness，再由用户在 Harness 中配置的模型 API 处理。网页内容不离开用户的设备与用户主动选择的模型服务之外。
- **认证信息**：bridge 的 bearer token 生成于本机 `~/.dsh/ext-bridge-token`（`0600` 权限），仅用于本地扩展 ↔ 本地 Harness 的鉴权，不收集、不上传。
- **本地存储**：扩展仅在本机 `browser.storage.local` 保存设置（桥地址、token、页面共享偏好），不涉及远程。
- **敏感字段**：密码、支付卡号等敏感输入在快照中一律掩码为 `••••`，不出页面。识别依据包括字段 `id`/`name`/`aria-label`、关联 `<label>` 文本以及 `autocomplete` 语义（`cc-*`、`current-password`、`new-password`、`one-time-code` 等）。
- **截图与图片附件**：`browser_screenshot` 与用户主动添加的图片附件经本机回环存入本地 Harness 的附件库，随用户配置发送给模型服务；扩展不在本地磁盘保存任何截图临时文件。
- **文档附件**：用户主动选择的任意文件原样存入本地 DSH 附件存储，扩展不在本地解析其内容。只有 DSH 读取文件或模型处理时，相应内容才按用户配置交由模型服务处理。

## 安全

- **桥路径自带 token 认证**。桥以宿主 owner 身份访问网关，因此非回环客户端被限制在**命名空间白名单**内（`session` / `workspace` / `userQuestions`）；`terminal/*`、`dynamicCordisRunner/*`、`pluginManager/*`、`commands/execute`、`workspaceFiles/*` 等可执行命令或代码的端点一律拒绝，新增的宿主端点默认被拒。
- **Firefox 扩展一律要求 token**：`moz-extension://` Origin 是每次安装随机生成的 UUID，不构成身份边界。
- **页面文本被视为不可信数据**：所有页面派生内容（快照、区域文本、DOM 读取）在送入模型前被包裹在带随机 nonce 的边界标签中，页面无法伪造闭合标签来注入指令。这是纵深防御，动作的实际闸门仍是宿主审批与扩展权限级别。

## 联系方式

（提交 AMO 时请填写你的联系方式。）
