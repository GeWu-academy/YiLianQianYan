import { describe, expect, it } from "vitest";
import triggers from "../features/skills/SkillTriggers.tsx?raw";
import skillsPageSource from "./SkillsPage.tsx?raw";

describe("Skills capability surface", () => {
  it("keeps real skill APIs while using the shared page states", () => {
    expect(skillsPageSource).toContain("capability-page skills-page page-canvas");
    expect(skillsPageSource).toContain("ui-opt-capabilities");
    expect(skillsPageSource).toContain("ui-opt-skills");
    expect(skillsPageSource).toContain("skills-split-layout");
    expect(skillsPageSource).toContain("listSkills");
    expect(skillsPageSource).toContain("loadSkill");
    expect(skillsPageSource).toContain("createSkill");
    expect(skillsPageSource).toContain("updateSkill");
    expect(skillsPageSource).toContain("deleteSkill");
    expect(skillsPageSource).toMatch(/ManagementFrame/);
    expect(skillsPageSource).toContain("ErrorState");
    expect(skillsPageSource).toContain("Skeleton");
    expect(skillsPageSource).toContain('aria-label="搜索技能"');
  });

  it("does not invent unsupported skill metadata or actions", () => {
    expect(skillsPageSource).not.toMatch(/>已启用</);
    expect(skillsPageSource).not.toContain("版本");
    expect(skillsPageSource).not.toMatch(/<Button[^>]*>\s*安装/);
    expect(skillsPageSource).not.toContain("测试技能");
  });

  it("shows enabled triggers only for the active server-side rule and prepares a chat request", () => {
    expect(skillsPageSource).toContain("selectedSkill.triggers");
    expect(triggers).toContain('scene.active?"已启用"');
    expect(triggers).toContain('navigate("/chat",{state:{suggestedText}})');
    expect(triggers).toContain('previewSkillTrigger({message');
    expect(triggers).not.toContain("set_skill_trigger(");
  });

  it("only shows installation evidence supplied by the selected skill", () => {
    expect(skillsPageSource).toContain("selectedSkill.verification && <Verification report={selectedSkill.verification}");
    expect(skillsPageSource).toContain('aria-label="安装验证记录"');
    expect(skillsPageSource).toContain("labels[report.status]");
    expect(skillsPageSource).toContain("report.checks");
    expect(skillsPageSource).toContain("report.verified_at");
    expect(skillsPageSource).toContain("未做功能自检");
  });
});
