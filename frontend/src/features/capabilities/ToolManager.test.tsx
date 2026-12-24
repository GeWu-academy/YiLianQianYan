import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { TurnTools } from "../../api/chat";
import type { RuntimeTool } from "../../api/system";
import TurnToolDetails from "../execution/TurnToolDetails";
import { directoryTools, systemGroupFor, ToolTurnDetails } from "./ToolManager";

const launch: RuntimeTool = {
  name: "open_application", description: "打开 Windows 桌面应用", parameters: {},
  risk_level: "high", requires_approval: true,
};
const launchReason = "当前智能体或能力组合未提供此工具。";
const denied: TurnTools = { available_tools: [], unavailable_tool_reasons: { open_application: launchReason } };

function renderDetail(turn: TurnTools | null) {
  return renderToStaticMarkup(<MemoryRouter>
    <ToolTurnDetails tool={launch} turn={turn} conversationId="room/a" />
  </MemoryRouter>);
}

describe("turn-specific tool directory", () => {
  it("merges scoped tools only while their turn exists and preserves actual metadata", () => {
    const turn = { available_tools:["open_application","update_memory","run_workflow","update_memory"] };
    const rows = directoryTools([launch], turn);
    expect(rows.map(t => t.name)).toEqual(["open_application","update_memory","run_workflow"]);
    expect(rows[0]).toBe(launch);
    for (const tool of rows.slice(1)) {
      expect(tool.description).toContain("需要本轮提供");
      expect(tool.risk_level).toBeUndefined();
      expect(tool.requires_approval).toBeUndefined();
      const html = renderToStaticMarkup(<MemoryRouter>
        <ToolTurnDetails tool={tool} turn={turn} conversationId="a" />
      </MemoryRouter>);
      expect(html).toContain("本轮已提供");
      expect(html).toContain("本轮快照");
      expect(html).not.toContain("默认需要审批");
      expect(html).not.toContain("低风险");
    }
    expect(directoryTools([launch], null)).toEqual([launch]);
  });

  it("retains an excluded session tool's reason without granting workflow access", () => {
    const turn = {available_tools:[], unavailable_tool_reasons:{run_workflow:"此轮未绑定工作流"}};
    const [tool] = directoryTools([],turn);
    const html = renderToStaticMarkup(<MemoryRouter>
      <ToolTurnDetails tool={tool} turn={turn} conversationId="a" />
    </MemoryRouter>);
    expect(html).toContain("本轮未提供");
    expect(html).toContain("此轮未绑定工作流");
    expect(html).not.toContain("本轮已提供");
  });

  it("does not imply that existing system groups grant unrelated tools", () => {
    expect(systemGroupFor("open_application")?.id).toBe("desktop");
    expect(systemGroupFor("visible_browser_observe")?.id).toBe("browser");
    expect(systemGroupFor("set_skill_trigger")?.id).toBe("planning");
    expect(systemGroupFor("update_memory")?.id).toBe("memory");
    for (const name of ["ai_search","workspace_git_write","workspace_lsp","run_workflow"]) {
      expect(systemGroupFor(name)).toBeUndefined();
    }
  });

  it("preserves approval and verification guidance for an available desktop launcher", () => {
    const html = renderDetail({ available_tools: ["open_application"], reasons: ["desktop_launch"] });
    expect(html).toContain("本轮已提供");
    expect(html).toContain("默认需要审批");
    expect(html).toContain("窗口切到前台并通过验证");
    expect(html).toContain('href="/chat/room%2Fa?review=1"');
    expect(html).toContain('href="/settings?section=permissions"');
    expect(html).toContain('href="/setup?permissions=1"');
  });

  it("explains exclusions even when no tools were supplied", () => {
    const html = renderDetail(denied);
    expect(html).toContain("本轮未提供");
    expect(html).toContain(launchReason);
    expect(html).toContain("工具组");
    expect(html).toContain('href="/capabilities?category=harness"');
    expect(renderDetail({ available_tools: [] })).toContain("未返回具体原因");
    expect(renderDetail({ available_tools: [], reasons: ["manual_chat"] })).toContain("切换到自动或工作模式");
  });

  it("does not equate missing snapshots with denied or available tools", () => {
    for (const turn of [null, { scope: "read" } as const]) {
      const html = renderDetail(turn);
      expect(html).toContain("本轮状态未知");
      expect(html).not.toContain("本轮未提供");
      expect(html).not.toContain("本轮已提供");
    }
  });

  it("links from the execution sidebar to the right conversation and exact tool", () => {
    for (const interaction of [denied, { available_tools: ["open_application"], reasons: ["desktop_launch"] }]) {
      const html = renderToStaticMarkup(<MemoryRouter>
        <TurnToolDetails interaction={interaction} conversationId="room/a" />
      </MemoryRouter>);
      expect(html).toContain("打开应用");
      expect(html).toContain("category=tool&amp;conversation=room%2Fa&amp;tool=open_application");
      expect(html).toContain(interaction === denied ? launchReason : "启动结果以窗口验证为准");
    }
  });
});
