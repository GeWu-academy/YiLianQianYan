# 忆涟千言桌面交互改版

变更基于本地 develop 的 4c290d45，工作分支为 feat/interactive-workbench。范围涵盖主工作窗口、桌面首页、聊天、命令中心、今日计划、动态和共享页面样式。专业画布、资源管理、设置等页面继续沿用各自的业务结构。Windows 壁纸组件、桌宠、美术资源、后台权限策略和数据库协议没有改动。

## 操作路径

- 桌面可以写草稿。Enter 或右箭头进入聊天，Shift + Enter 换行。切到其他页面后再回来，未交接的草稿在当前窗口内保留。切换档案或重启会清空这份临时草稿。拖入文件沿用本地资源上传和预览流程，确认打开聊天后会同时交接文字与附件。发送仍由用户操作。
- 纸船可以用鼠标拖动或左右键移动，点击会追加一条可编辑的灵感。再次换灵感只替换未改写的模板。湖景选择保存在本机，可切换云霞、晴川、星夜。系统选择减少动态效果时停用浮动和涟漪。
- 常用应用支持拖动、Alt + 左右键和自定义弹窗。初次使用显示七个入口。已有顺序和主动清空的列表继续生效。最近使用按更新时间合并对话和使用中的空间，最多显示四条，可以按来源筛选。
- 主窗口顶栏高 44 像素。点左上角的纸船返回桌面。窗口列表、台前调度、状态栏位置、服务状态和时间集中在右侧「更多」（…）里。打开新页面时，顶栏不会增加按钮。
- Ctrl + K 或点顶栏的放大镜打开命令中心。支持搜索应用、关键词、快捷键和主题，方向键选择，Enter 确认，Esc 退回。中文输入法候选确认和命令执行分开处理。
- 新对话支持写作、计划、探索、编程共 24 条模板。点击后选中第一个可编辑字段，用户已经写下的内容会保留。
- 需要补充信息时，底部输入区切换到「等你回答」。选择或填写后按 Enter 继续当前轮次。点「另开任务」可以单独发起并行工作。各个问题独立保留临时草稿，服务端确认后才在聊天里展示问答。操作审批依然需要单独核对。
- 桌面提供今日安排的添加和完成操作。完成环按事项计数，分段不重复计入，推迟项不计入今天。今日页可查看计时和近七日回顾，无记录的日期不作为零处理。
- 动态页面可以给本人手写的动态附加五种心情。心情名可以搜索，复用现有本机动态存储。窄屏先聚焦输入框即可看到心情选项。原有的点赞、评论和跟进记录仍可用。

## 设计依据

参考 [Microsoft PowerToys 命令面板](https://learn.microsoft.com/en-us/windows/powertoys/command-palette/overview) 的搜索、最近使用与固定项排序，[Google Gemini](https://support.google.com/gemini/answer/13275745?hl=zh-Hans) 的生活化示例和 [Fluent 2](https://fluent2.microsoft.design/motion) 的状态反馈原则。首页山水由本地 Canvas 按尺寸重绘，纸船与快捷图标由 SVG 绘制。移动纸船不会重画整幅风景。

## 文件导航

| 区域 | 主要改动 | 新增 |
| --- | --- | --- |
| 主窗口 | components/layout 下的 AppShell、DesktopTaskbar 和样式，styles 下的 desktop-workspace、desktopFloatingGlass、workspace-preview | components/ui/PaperBoat.tsx |
| 桌面 | surfaces/desktop 下的 DesktopHome、DesktopFavorites、DesktopRecent、DesktopFileHandoff、desktopHome 样式和模型 | DesktopStart、DesktopGlyph、LakeScene、lakeLandscape、desktopStart.css |
| 命令中心 | components/ui/CommandPalette.tsx 和相关测试 | commandPalette.css |
| 聊天 | components/chat 下的 WorkbenchHome、ChatView、ChatInput、ComposerModelControls、ConversationSidebar 和样式 | inspirations、composerSuggestion 及其测试、chatWorkspace.css |
| 今日 | features/today 下的 TodayPage、day、today.css 和测试 | DesktopAgenda、DayProgress、WeekChart、useDayPlan 及样式 |
| 动态 | features/proactive 下的 ActivityFeed 和 feed.css | 沿用原有存储 |
| 浏览器回归 | frontend/e2e/desktop-shell-browser.mjs 与 page-motion.mjs | 交接测试覆盖原文与附件，记忆显示方式按当前名称“时间线”定位 |

## 本地验证

| 验证命令或场景 | 结果 |
| --- | --- |
| npm --prefix frontend test -- --maxWorkers=3 | 257 个文件，1,283 项通过 |
| npm --prefix frontend run build | TypeScript 与 Vite 生产构建通过，精简顶栏版最大 JS 分块为 462.01 kB |
| cargo build --locked -p yilian-backend --bin yilian-server | 本地后端构建完成 |
| cargo build --locked -p yi-lian-qian-yan --features tauri/custom-protocol --bin yi-lian-qian-yan | 本地 Windows 调试构建完成，警告清理后未产生编译警告 |
| node frontend/e2e/core-paths.mjs --desktop-shell-browser | 13 项通过，包含顶栏布局、台前调度、窗口切换、真实上传、草稿和未发送核验 |
| node frontend/e2e/core-paths.mjs --page-motion | 6 项通过，包含空间工具栏、资料库、记忆、设置和减少动态效果 |
| node frontend/e2e/core-paths.mjs --interactive-replies | 4 项通过，使用本地模拟模型 SSE，真实 Rust 服务和临时 SQLite |
| Edge 浏览器检查 | 1386×790、960×640、800×600、640×480、390×844，另测暗色、20px 字号、减少动态效果、中文输入法事件、心情搜索和评论刷新 |
| Windows 独立桌面 | 预览程序启动、内嵌服务和数据库健康、切页保留草稿、模板追加、命令中心和桌面设置均通过。另实测启动脚本创建隔离档案与 WebView2 窗口 |

本机测试证据在 target/ui-redesign、target/canvas-e2e 和 target/warning-cleanup。截图内容为独立测试档案。预览启动器在 target/ui-redesign/preview，使用独立端口 19586 和独立档案。请从启动器打开。预览程序未经签名，未安装或覆盖既有客户端。

没有验证外部模型回答、用户真实档案迁移、可见前台的物理输入、安装升级或整套原生桌面控制。计时增长和保存失败保留输入另有模拟数据检查。没有更改真实账号、上传材料或推送 Git 分支。

## 编译警告复核

生产构建通过 Vite 拆分 React、Tauri、Markdown 和图标依赖。独立浏览器和桌宠按需加载。默认 Vite 警告阈值保持不变。

本地语音识别仍使用锁定的 vosk-browser 0.0.8。构建插件 voskAssets.mjs 将包内的 Base64 Worker 和 WASM 还原为独立的本地资源。升级该依赖时需要核对上游打包格式，并在打包后的 WebView2 中验证“本地音频文件”能把中文语音转成草稿。此次测试使用系统本地合成的中文语音，核对了识别结果、Worker 和 WASM 加载状态，并确认没有提交聊天请求。

清理警告时发现的 4 项历史失败已修复。运行 `cargo test --locked --workspace --all-targets -j 3 --no-fail-fast`，56 个测试程序合计 2,095 项通过、0 项失败，7 项按原配置忽略。默认检查与 `cargo check --locked --workspace --all-targets --all-features` 均通过。

## 任务恢复与重试

Windows 首次读取的 CPU 占用率可能达到 100%。调度器现在用第一次采样建立基线，同时按可用内存限制并发。后续采样继续按原有的 3 秒间隔、CPU 阈值和内存阈值调整并发。默认并发上限仍为 3 个节点。暂停、取消、外部执行器和资源冲突规则保持原样。

在独立进程中分别验证了首次恢复、再次恢复、重试以及重载后连续恢复。另用两个进程读写同一份临时 SQLite 数据库，确认已完成节点不会重跑，暂停记录得到保留，恢复只生成一次新尝试，未启动的本地节点获得调度，外部执行器节点没有被本地调度器代为启动。

软件监控模块把告警解释函数移到 `backend/src/software/monitor/explanation.rs`，主文件由 637 行降到 568 行。函数体、权限检查、取消条件和 600 行限制均保持不变。专项验证日志保存在 `target/task-control-repair/`。
