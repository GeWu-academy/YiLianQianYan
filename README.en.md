<p align="center">
  <img src="src-tauri/icons/128x128.png" width="88" height="88" alt="YiLianQianYan">
</p>

# YiLianQianYan · 忆涟千言

[简体中文](README.md) · **English** · [日本語](README.ja.md)

**Keep your conversations, project files, and Windows apps on one desktop.**

YiLianQianYan is a local-first desktop AI assistant. Turn meeting notes into a task list, check the details in chat, and save the result to a project page. When you come back tomorrow, you can pick up the discussion from that page. For actions on your computer, you can inspect the proposed operation, approve it, and check what actually changed.

[Download releases](https://github.com/GeWu-academy/YiLianQianYan/releases) · [Installation notes](docs/releases/v1.2-installation.md) · [Full guide in Chinese](docs/guide.zh-CN.md) · [Report an issue](https://github.com/GeWu-academy/YiLianQianYan/issues)

## Get started

1. **Install the app.** Choose the `-setup.exe` installer for Windows x64 or the `arm64.dmg` image for an Apple Silicon Mac. Packaged builds require neither Node.js nor Rust. This page describes `develop`. Check the release notes for features in a particular build.
2. **Connect a model.** In the setup wizard, select a provider and model, supply an API key if required, then choose **Save and test connection** (保存并测试连接). You can also configure an OpenAI-compatible endpoint later under **Models and services** (模型与服务).
3. **Try a task without granting file access.** Paste this into chat.

> Lin will organize the interview notes by Wednesday. Zhou will check the quote, but we haven't set a deadline. The review meeting is on Friday and we still need a chair. Make a table with three columns for task, owner, and deadline. Mark missing details as “To confirm” and list the questions we need to ask.

Check whether the assistant left the missing deadline and chair open. Then choose **Save to page** (保存到页面) and select a project space. You can return to the original conversation from the saved page.

## Try a task across tools

Choose a model that accepts images under **Models and services → Image understanding**. Upload a public event schedule and ask the assistant to turn it into a downloadable document. Ask it to flag unclear entries. Compare the first and last entries with the original before adding an event to your tasks.

Each service profile defaults to one request per image. In advanced settings, allow up to two requests to retry an empty or truncated answer, or up to four to try two overlapping crops of a local image if the second answer still has gaps. Retries may send the image again and incur extra charges. Model pools have their own routing rules. The assistant checks table structure and can compare returned rows and sums with totals reported from the image. Review important values yourself.

An image response can end normally and still omit a requested detail. If the service flags a missing, unclear, or conflicting item, the assistant can recheck it within your request limit. Some services omit these checks, so compare critical fields against the original.

### Check whether an answer still applies

Ask whether a museum requires reservations for its permanent and temporary exhibitions. Then ask “Can I walk into both with a child on Saturday?” With search configured, Auto mode can use the earlier context to decide which rules need checking. To limit the answer to your materials, say “Use only the attachment. Do not search the web.”

Open the tool history to see whether a search ran. The assistant can look for another source when reports conflict or a quote does not match. Several copies of one announcement still represent a single source. Check the effective dates, exceptions, and whether each cited passage supports the claim.

## Find the right tool

| Goal | Where to start |
| --- | --- |
| Compare documents or explore an idea | Attach files in **Chat** (对话). Preview web pages, PDFs, and videos, work with interactive tables, charts, and forms, or branch from a specific message. |
| Keep a project moving | Use **Spaces** (空间) to organize files, tasks, and pages. Review page versions, task steps, approvals, and outputs. |
| Check a source | Import documents into the **Library** (资料库). Search the text, use local term vectors, or configure semantic search. Open the matching passages to verify a claim. |
| Remember a preference | Review suggestions in **Memory** (记忆), choose where they apply, and inspect relationships and revisions. Memory and the document library are managed separately. |
| Reuse a process | Start with an **Agent** (智能体) preset. Connect tools through skills, workflows, or MCP. |
| Investigate a stopped task | Start with **Execution and approvals** (执行与审批), then filter **Logs** (日志) by module and severity. |

## Windows desktop

Each standard desktop page has **22 columns and 11 rows** of square cells. Icons, widgets, and game covers share the layout. Automatic placement skips occupied cells and puts extra icons on subsequent pages.

| Gesture | Result |
| --- | --- |
| Right-click an empty area | Switch between simple and edit modes. In edit mode you can add a widget directly. |
| Right-click a widget in edit mode | Change its size, appearance, or position. |
| Right-click an icon | Open it, locate it, edit its appearance, or view properties. **Show more options** opens the Windows context menu. |
| Click an icon in edit mode or press F2 on a focused icon | Preview and edit its display name, tile, caption visibility, and page. Drag to move it. |
| Ctrl + mouse wheel | Move to the previous or next page. |
| Shift + mouse wheel | Resize icons. |
| Hold a dragged icon at the top or bottom edge | Turn the page and continue dragging. Drop an icon into a group to organize related apps. |

### Work on an isolated desktop

Register a program under **Software mounting** (软件挂载). Grant observation and control separately as needed, then select **Launch program → Isolated desktop** (启动程序 → 隔离桌面). If the app exposes a Word Wrap checkbox, ask the assistant to inspect it and request approval to clear it. Open **Session details → Capability verification** (会话详情 → 能力验证) to see whether the app reported the new state.

Background actions depend on the controls exposed by Windows UI Automation. The isolated desktop shares files and accounts with your main desktop. Sending a message through the WeChat desktop client still requires the main desktop and approval for that message. If the outcome is uncertain, check the original conversation before sending again.

## Data and permissions

- Local features work without an account. The app stores settings and records in SQLite. On Windows, the default data directory is `%APPDATA%\yilianqianyan-v1`. Set `YILIAN_DATA_DIR` to use a separate directory.
- Remote models, embedding services, search, and voice providers may receive relevant inputs. Before working with sensitive documents, check the service endpoint and where the library is allowed to use the documents.
- When prompted, review the target, paths, and content before approving. Stopping a task prevents subsequent steps. It does not undo file changes or recall sent messages.

## Run from source

Tauri hosts a React, TypeScript, and Vite frontend. The local service uses Rust, Axum, and SQLite.

On Windows, install Git, Node.js 22 or 24, npm, stable Rust, the MSVC C++ Build Tools, the Windows SDK, and WebView2. For Apple Silicon, see the [macOS build guide](docs/macos-build-guide.md).

```powershell
git clone --branch develop https://github.com/GeWu-academy/YiLianQianYan.git
cd YiLianQianYan
npm ci
npm --prefix frontend ci
npm run tauri:dev
```

The desktop dev command starts Vite on port `1420` and the embedded backend on port `9420`. If the port is busy, check the system tray for another instance. To run the frontend and backend separately, follow the [control session setup](docs/guide.zh-CN.md#单独调试后端和浏览器界面).

| Task | Run from the repository root |
| --- | --- |
| Frontend tests and production build | `npm --prefix frontend test` and `npm --prefix frontend run build` |
| Rust formatting, checks, and tests | `cargo fmt --all -- --check`, `cargo check --workspace --locked`, `cargo test --workspace --locked` |
| Package on the target platform | `npm run build:windows` or `npm run build:macos` |

On Windows, cache dependencies first. Run `npm run test:offline` for the [offline regression suite](scripts/offline-regression.md) or `npm run release:offline` to run it before a low-memory build. Local model fixtures test tool behavior. They cannot measure live model accuracy or search quality. The standalone `npm run build:windows:low-memory` command skips tests.

## Further reading

These guides are in Chinese.

[Attachments and branches](docs/conversation-attachments-and-branches.md) · [Interactive replies and pages](docs/workspace-pages-rich-chat.md) · [Local embeddings and CLI](docs/architecture/local-embedding-and-cli-chat.md) · [Messaging channels](docs/message-channels.md) · [Module catalog](docs/architecture/module-catalog.md) · [Public API](docs/architecture/public-api-policy.md)

## License

Original project code is available under the [MIT License](LICENSE). Keep the copyright and permission notice in copies or substantial portions of the software. Third-party dependencies, assets, models, and services retain their own terms. See [third-party notices](THIRD_PARTY_NOTICES.md).
