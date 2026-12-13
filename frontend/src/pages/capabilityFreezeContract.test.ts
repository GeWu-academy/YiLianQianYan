import { describe, expect, it } from "vitest";
import workspaceSurfaceSource from "../surfaces/workspace/WorkspaceSurface.tsx?raw";
import skillsSource from "./SkillsPage.tsx?raw";
import agentsSource from "./AgentsPage.tsx?raw";
import capabilitiesSource from "../features/capabilities/CapabilityRegistry.tsx?raw";
import { DESKTOP_APPS } from "../components/layout/desktopApps";

describe("Capability Center freeze and responsive contract", () => {
  it("keeps capability and agent routes in the desktop launcher and removes standalone editors", () => {
    expect(workspaceSurfaceSource).not.toContain('path="skills"');
    expect(workspaceSurfaceSource).not.toContain('path="plugins"');
    expect(workspaceSurfaceSource).toContain('path="agents"');
    expect(workspaceSurfaceSource).toContain('path="capabilities"');
    expect(DESKTOP_APPS.map(app => app.to)).toEqual(expect.arrayContaining(["/agents", "/capabilities"]));
  });

  it("defines token-based capability surfaces with responsive internal scrolling", () => {
    expect(skillsSource).toContain("capability-page skills-page page-canvas");
    expect(agentsSource).toContain("management-agent-list-scroll");
    expect(agentsSource).toContain("management-agent-editor");
    expect(capabilitiesSource).toContain("capability-list-scroll");
    expect(capabilitiesSource).toContain("capability-split-layout");
  });
});
