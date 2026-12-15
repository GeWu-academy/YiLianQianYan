# 项目导航与历史契约快照

## 使用边界

来源是 2026-10-24 对 `ChaoDaiShi/YiLianQianYan` 的检查，基线提交为 `b406a50a9a08ff570980335647af26de73228aaf`。这是定位线索，**每次实施必须读取当前代码**；不得声称此处为“最新版本”，不得据此覆盖后续新增能力。

固定版本入口：
https://github.com/ChaoDaiShi/YiLianQianYan/tree/b406a50a9a08ff570980335647af26de73228aaf

当时使用 React、TypeScript、Vite、Tailwind、Zustand；不要为套用本技能更换技术栈。已有 PageShell、Button、Input、Textarea、Modal、ConfirmDialog、EmptyState、Badge，以及 SearchField、FilterBar、ErrorState、Skeleton、ProgressBar、Drawer。具体接口和路径以当前搜索结果为准。

## 知识库定位

- 路由 `/knowledge` → `frontend/src/pages/KnowledgePage.tsx`。
- 主页面：`frontend/src/features/knowledge/KnowledgeLibrary.tsx`。
- 导入：同目录 `KnowledgeImportDialog.tsx`、`useKnowledgeImport.ts`、`knowledgeImportModel.ts`。
- AI 构建：同目录 `KnowledgeBuildPanel.tsx`。
- 前端契约：`frontend/src/api/knowledge.ts`、`knowledgeBuild.ts`、`resources.ts`。
- 后端必要核对：`backend/src/api/knowledge.rs`、`knowledge_build.rs`，以及 `backend/src/db/knowledge.rs`。

此前 Mock 浏览器基线发现过窄屏列表溢出、加载错误同时展示空态。把它们视为回归测试场景，不在未重验时断言当前仍有该问题。此前概念图并未被批准为页面模板，尤其不能据此强制常驻三栏详情。

## 不能被视觉方案改写的历史契约

### 普通文件导入

- 文件先上传资源，再提交知识文档创建；前端按文件串行等待真实请求结果。它不是通用后台批任务队列。
- 有完成数量、当前路径，以及 imported／existing／failed／skipped 结果；文件计数不是解析百分比。
- 若总文件数已知，可显示明确标注为“文件处理进度”的已完成数量／总数百分比，不能称为当前文件解析进度。当前前端会话中保留状态并重新打开弹窗，不等于刷新后恢复或后台持久化；关闭弹窗能否继续处理，须核对状态与执行逻辑是否随组件卸载丢失。
- “停止后续导入”在当前请求完成后停止下一个文件；不是即时取消当前请求。隐藏弹窗不等于停止，刷新也不保证恢复批次。
- 当时没有失败项专用重试、断点续传、持久化批任务恢复；不能只画一个按钮或 Toast 就宣称具备。
- 普通文件不会自动归入当前筛选分类；文件夹导入根据目录归属处理。改变归属行为属于显式功能变更，不是样式调整。
- 前端当时限制单文件 25 MiB，PDF 仅提取文本层；不宣传扫描 OCR 或任意格式／大小。

### 列表、搜索、全文与移除

- 可使用名称、字符数、分块数、创建时间及归属路径；不要捏造更新时间、质量分或解析状态。
- 搜索为名称／正文关键词匹配，不是语义相关度排名。摘录字符位置不是 PDF 页码，也不代表已有跳页高亮。
- 全文弹窗显示提取文本，原文件可下载；不是 PDF／Office 原版式在线阅读器。
- 移出知识库删除文档、关联分块和全部分类归属，保留原始资源；不能写成“只移出当前分类”或承诺撤销。

### AI 构建是另一条任务链

- 创建返回 202，具有真实异步状态：queued、researching、synthesizing、completed、failed、cancelled、interrupted。
- 展示服务端阶段、查询／来源／轮次数量；没有统一完成百分比或预计剩余时间。
- 关闭弹窗只影响前端轮询，不等于停止后台构建；停止有单独接口。
- 当时没有独立 retry／resume；失败后重新创建任务不等于断点恢复。
- “来源正文／搜索摘录／仅标题”不能一律包装为已阅读全文；来源优先级不是权威认证。
- 真实可用性依赖模型与检索服务配置；静态有接口或 Mock 成功不能证明真实 AI 流程已通过。

如果本次请求要超出上述边界，先核对当前代码是否已支持；未支持时明确说明是新增功能，不能作为“前端美化”悄悄引入。
