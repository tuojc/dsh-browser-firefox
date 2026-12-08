# awesome-dsh-plugins 收录提交稿

> 按 [AdamPlatin123/awesome-dsh-plugins](https://github.com/AdamPlatin123/awesome-dsh-plugins) 的收录规范准备。
> 规范要点（来自 [PLUGINS.md](https://github.com/AdamPlatin123/awesome-dsh-plugins/blob/main/PLUGINS.md)）：
> - 分类体系：🔌 单插件 / 🧰 插件集 / 🎓 技能 / 📡 远程渠道 / 🛠 基础设施 / 💬 社区 / 🔬 研究 / ❓ 未分类
> - 插件名与 repo 名一致；npm scope 用 `@dsh-external/*`（勿占用 `@deepseek-ai/*`）
> - repo 打 `dsh-plugin` topic（打了之后每日 02:00 全量扫描也会自动收录，PR 登记更快）
> - 「运行级」一列由雷达 k8s 实测判定，新提交先留「待测」

## 一、PR 标题

```
Add dsh-browser-firefox to 🔌 单插件
```

## 二、目录表格行（可复用）

> 表格列为：`| 插件 | 仓库 | 说明 | 运行级 |`
>
> 以下为更新后的参考文案，不是第 277 号 PR 的原文，也不代表目录已更新。

```markdown
| dsh-browser-firefox | [tuojc/dsh-browser-firefox](https://github.com/tuojc/dsh-browser-firefox) | DSH 宿主插件 + Firefox 扩展，通过 token 认证的 WebSocket 操作用户自己的 Firefox。结构化快照用于精确定位；支持图像输入的模型可直接读取截图。模型按任务选择标签组，来源明确的派生页可继承来源组。扩展见 [Mozilla Add-ons](https://addons.mozilla.org/firefox/addon/dsh-browser-firefox/)。 | 待测 |
```

## 三、目录说明正文（可复用）

```markdown
## 插件信息

- **名称**：dsh-browser-firefox
- **仓库**：https://github.com/tuojc/dsh-browser-firefox
- **分类**：🔌 单插件
- **topic**：已添加 `dsh-plugin`

## 说明

DSH 浏览器控制插件的 Firefox 版（一个 DSH 插件 + 一个 Firefox 扩展），自
[Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser)（MIT）移植。

- 插件与扩展经 token 认证的 WebSocket 桥接，默认在本机回环连接；通过扩展的盾牌菜单控制浏览器权限。
- 结构化快照可按编号定位控件；图像路由可直接读取由 DSH 附件服务保存的原生截图。提供点击、悬停、拖拽、滚动及条件等待等工具。
- 标签按任务分组，不按域名推断；可沿用当前组或显式选择新组、命名组。同一组内复用 URL，切换已有标签不移动分组。
- 侧边栏可继续会话并处理提问与审批；DOM 工具使用预编译操作，不执行任意 JavaScript。需要 Firefox 140+。

Firefox 扩展的公开版本见 Mozilla Add-ons（AMO）：
https://addons.mozilla.org/firefox/addon/dsh-browser-firefox/

## 运行级

新提交，留「待测」，由雷达 k8s 实测判定。
```

## 四、执行记录（2026-08-22 已全部完成 ✅）

- [x] repo 公开并推送：<https://github.com/tuojc/dsh-browser-firefox>（origin 指向自己，upstream 保留上游 `Lum1104/dsh-browser`；已推送 main + tags；浅克隆已 `git fetch --unshallow` 补全）
- [x] repo 已加 topic：`dsh-plugin`、`deepseek-harness`、`firefox`、`firefox-addon`、`webextension`、`browser-automation`、`agent`
- [x] 仓库主页已设为 AMO 链接
- [x] 表格行中的仓库地址已替换为 `tuojc/dsh-browser-firefox`
- [x] 「运行级」列填「待测」（由雷达实测判定）
- [x] PR 已提交：<https://github.com/AdamPlatin123/awesome-dsh-plugins/pull/277>（fork → 分支 `add-dsh-browser-firefox` → 追加表格行）
