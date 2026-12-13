import { describe, expect, it } from "vitest";
import conversationSidebarSource from "../chat/ConversationSidebar.tsx?raw";
import executionSidebarSource from "../../features/execution/ExecutionSidebar.tsx?raw";
import appShellSource from "./AppShell.tsx?raw";
import taskbarSource from "./DesktopTaskbar.tsx?raw";

describe("Shell rail visual contracts", () => {
  it("keeps the conversation rail and execution rail presentation hooks", () => {
    expect(conversationSidebarSource).toContain("conversation-sidebar");
    expect(conversationSidebarSource).toContain("conversation-list");
    expect(conversationSidebarSource).not.toContain("overflow-y-auto scrollbar-thin");
    expect(executionSidebarSource).toContain("execution-sidebar");
    expect(executionSidebarSource).toContain("execution-sidebar-content");
  });

  it("keeps theme and the taskbar on the desktop shell", () => {
    expect(appShellSource).toContain('className="app-shell');
    expect(appShellSource).toContain("data-background-mode");
    expect(appShellSource).toContain("data-color-scheme");
    expect(appShellSource).toContain("<DesktopTaskbar");
    expect(taskbarSource).toContain('aria-label="桌面任务栏"');
    expect(taskbarSource).toContain('aria-label="显示管理台"');
    expect(taskbarSource).toContain('aria-label="窗口列表"');
    expect(conversationSidebarSource).toContain("conversation-sidebar-motif");
    expect(executionSidebarSource).toContain("execution-header-motif");
  });
});
