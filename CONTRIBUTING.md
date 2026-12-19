# 贡献指南

感谢你愿意改进忆涟千言。项目以本地优先的桌面 AI 助手为核心，主要使用 Rust、React、TypeScript 和 Tauri。

## 开始之前

- 提交 Issue 前先搜索是否已有相同问题；安全漏洞请不要公开提交，按 [安全策略](SECURITY.md) 私下报告。
- 较大的功能或行为调整建议先开 Issue 讨论范围，再提交 Pull Request。
- 参与贡献即表示你的代码将以项目的 [MIT 许可证](LICENSE) 发布；新增第三方依赖、素材或模型时，请同步更新 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 开发环境

Windows 需要 Git、Node.js 22 或 24、npm、稳定版 Rust、MSVC C++ 构建工具、Windows SDK 和 WebView2；macOS 构建步骤见 [macOS 构建指南](docs/macos-build-guide.md)。

```bash
git clone --branch develop https://github.com/GeWu-academy/YiLianQianYan.git
cd YiLianQianYan
npm ci
npm --prefix frontend ci
npm run tauri:dev
```

开发模式会启动 Vite（`1420`）和内置后端（`9420`）。需要单独调试浏览器前端与后端时，按[使用与开发指南](docs/guide.zh-CN.md)配置控制会话。

## 验证命令

在仓库根目录运行：

| 目的 | 命令 |
| --- | --- |
| 前端测试 | `npm --prefix frontend test` |
| 前端生产构建 | `npm --prefix frontend run build` |
| Rust 格式检查 | `cargo fmt --all -- --check` |
| Rust 编译检查 | `cargo check --workspace --locked` |
| Rust 测试 | `cargo test --workspace --locked` |
| 公共/私有边界检查（Windows） | `./scripts/check-private-boundary.ps1` |
| 打包 | `npm run build:windows` 或 `npm run build:macos` |

CI 会在 Pull Request 上运行 `Shared Foundation` 和 `Public Private Boundary` 两个工作流。后端源码模块受 `backend/tests/architecture_boundaries.rs` 中的 600 行上限约束，新增或拆分模块时请留意。

## 提交 Pull Request

1. 从 `develop` 创建分支，PR 也以 `develop` 为目标；分支名可使用 `feat/`、`fix/`、`docs/`、`chore/` 等前缀。
2. 提交信息沿用仓库的 Conventional Commits 风格，例如 `fix(chat): ...`、`docs(readme): ...`。
3. 在 PR 描述中说明改动原因、影响范围与执行过的验证命令；用户可见的行为变化请同步更新 `CHANGELOG.md` 的 `Unreleased` 部分。
4. 确认没有提交密钥、个人数据、本地数据库、日志或构建产物；截图与日志请先脱敏。
5. 等待 CI 通过并处理评审意见。

## 报告问题

使用仓库的 Issue 模板提交缺陷或功能建议，并尽量提供版本或提交号、运行环境、复现步骤和已脱敏的日志。
