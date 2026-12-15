<p align="center">
  <img src="src-tauri/icons/128x128.png" width="88" height="88" alt="YiLianQianYan">
</p>

# 忆涟千言 · YiLianQianYan

**简体中文** · [English](README.en.md) · [日本語](README.ja.md)

**把对话、项目资料和正在使用的软件放在同一张桌面上。**

忆涟千言是一款本地优先的桌面 AI 助手。你可以从一段会议记录开始，在对话里核对待办，把结果存进项目空间，第二天再从桌面接着做。需要操作电脑时，你可以查看 AI 准备做什么、批准具体操作，并核对执行结果。

[下载发行版](https://github.com/GeWu-academy/YiLianQianYan/releases) · [安装说明](docs/releases/v1.2-installation.md) · [使用与开发指南](docs/guide.zh-CN.md) · [反馈问题](https://github.com/GeWu-academy/YiLianQianYan/issues)

## 第一次使用

1. **安装应用。** Windows x64 选择 `-setup.exe`，Apple Silicon Mac 选择 `arm64.dmg`。安装包无需 Node.js 或 Rust。下文介绍 `develop` 分支的功能，已发布版本以各自的发行说明为准。
2. **连接模型。** 在初始化向导中选择服务商和模型，按需填写 API Key，点击「保存并测试连接」。也可以稍后在「模型与服务」中配置兼容 OpenAI 接口的服务。
3. **试一条不需要文件权限的任务。** 把下面这段话直接发给助手。

> 周三前由小林整理访谈记录。小周负责核对报价，日期待定。周五开评审会，还没指定主持人。请整理成「事项、负责人、截止时间」三列表格，没说清的地方写“待确认”，最后列出需要追问的问题。

检查表格里有没有凭空出现的日期或人名。确认后，选择「保存到页面」，把结果放进项目空间。后续可以从页面回到原对话，查到当时的上下文。

## 按任务选择入口

| 我想做什么 | 从哪里开始 |
| --- | --- |
| 读材料、比较方案 | 在**对话**中添加附件，预览网页、PDF 和视频。回答可包含表格、图表和表单，也可以从某一条消息分支讨论。 |
| 持续推进一个项目 | 用**空间**组织文件、任务和页面。页面有版本记录，任务可以查看执行轨迹、审批和成果。 |
| 从原文找依据 | 在**资料库**导入文档，选择正文搜索、本地词项向量或配置好的语义检索，打开命中的片段核对来源。 |
| 让助手记住偏好 | 在**记忆**中审阅候选、调整适用范围，通过关系图和版本记录查看变化。记忆与资料库独立管理。 |
| 重复使用同一套做法 | 选择**智能体**预设，或用技能、工作流和 MCP 连接已有工具。 |
| 查清任务停在哪里 | 打开**执行与审批**查看本次操作，再到**日志**按模块和级别筛选。 |

## Windows 桌面

普通桌面页使用 **22 列 × 11 行**正方形格子。组件、图标和游戏封面共用这套布局。自动排列会避开已占用的位置，放不下的图标进入后续页面。

| 操作 | 效果 |
| --- | --- |
| 在桌面空白处点右键 | 切换精简或编辑模式。在编辑模式下可以直接添加组件。 |
| 在编辑模式下右键点击组件 | 调整尺寸、外观和布局。 |
| 右键点击单个图标 | 打开、定位、编辑或查看属性。「显示更多选项」打开 Windows 原生菜单。 |
| 在编辑模式下单击图标，或聚焦后按 F2 | 预览和修改显示名称、底板、名称显示方式及所在页面。拖动仍用于移动。 |
| 按住 Ctrl 滚动鼠标滚轮 | 切换上一页或下一页。 |
| 按住 Shift 滚动鼠标滚轮 | 调整图标大小。 |
| 拖动图标到屏幕上沿或下沿并停留 | 翻页后继续拖放。拖入收纳格可以整理同类应用。 |

### 让 AI 在隔离桌面工作

在「软件挂载」登记程序，按需授权观察和操作，选择「启动程序 → 隔离桌面」。如果程序提供「自动换行」复选框，可以让助手先查看它的状态，确认后再取消勾选。到「会话详情 → 能力验证」查看控件回读结果。

后台操作取决于应用提供的 Windows UI 自动化控件。隔离桌面与主桌面共享文件和账号。微信桌面端发送消息仍需要主桌面和单条确认。如果显示「发送结果未确认」，请先检查原会话，避免重复发送。

## 数据与权限

- 本地核心功能无需登录。配置和业务记录保存在本机 SQLite 中。Windows 默认数据目录为 `%APPDATA%\yilianqianyan-v1`，可通过 `YILIAN_DATA_DIR` 指定独立目录。
- 使用远程模型、向量服务、搜索或语音时，相关输入可能发往你配置的服务。处理敏感材料前，请先核对模型地址和资料库的使用范围。
- 需要审批时，核对目标、路径和内容后再决定。停止任务会阻止后续执行，已写入的文件或已发出的消息不会自动撤回。

## 从源码运行

桌面端采用 Tauri，界面使用 React、TypeScript 和 Vite，本地服务使用 Rust、Axum 和 SQLite。

Windows 需要 Git、Node.js 22 或 24、npm、稳定版 Rust、MSVC C++ 构建工具、Windows SDK 和 WebView2。Mac 请先看 [macOS 构建指南](docs/macos-build-guide.md)。

```powershell
git clone --branch develop https://github.com/GeWu-academy/YiLianQianYan.git
cd YiLianQianYan
npm ci
npm --prefix frontend ci
npm run tauri:dev
```

开发模式会启动 Vite（`1420`）和内置后端（`9420`）。若端口已被占用，请检查托盘中是否已有应用实例。需要单独运行浏览器前端和后端时，请按[分离调试说明](docs/guide.zh-CN.md#单独调试后端和浏览器界面)配置控制会话。

| 目的 | 在仓库根目录运行 |
| --- | --- |
| 前端测试与生产构建 | `npm --prefix frontend test` 和 `npm --prefix frontend run build` |
| Rust 格式、编译和测试 | `cargo fmt --all -- --check`、`cargo check --workspace --locked`、`cargo test --workspace --locked` |
| 在对应平台打包 | `npm run build:windows` 或 `npm run build:macos` |

## 更多文档

[附件与对话分支](docs/conversation-attachments-and-branches.md) · [交互式回答与页面](docs/workspace-pages-rich-chat.md) · [本地向量与 CLI](docs/architecture/local-embedding-and-cli-chat.md) · [消息渠道](docs/message-channels.md) · [模块目录](docs/architecture/module-catalog.md) · [公共 API](docs/architecture/public-api-policy.md)

## 许可

项目原创代码采用 [MIT 许可证](LICENSE)。分发副本或实质性部分时请保留版权和许可声明。第三方依赖、素材、模型及服务适用各自的授权条件，详见[第三方许可清单](THIRD_PARTY_NOTICES.md)。
