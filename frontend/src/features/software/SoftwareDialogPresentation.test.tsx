import {renderToStaticMarkup} from "react-dom/server";
import {describe, expect, it} from "vitest";
import type {SoftwareRegistration, SoftwareSession} from "../../api/software";
import SoftwareDialogs from "./SoftwareDialogs";
import SoftwareDesktopDialog from "./SoftwareDesktopDialog";
import SoftwareRegistrationDialog from "./SoftwareRegistrationDialog";
import {softwareRegistrationDraft} from "./softwareForm";

const noop = () => {};
const app: SoftwareRegistration = {
  id: "notes", name: "工作笔记", executable: "C:/Apps/" + "长目录/".repeat(24) + "Notes.exe",
  adapter: "generic", workspace_id: "archived", revision: 3, allow_observe: false, allow_actions: false,
};
const session: SoftwareSession = {
  id: "current", registration_id: app.id, state: "active", generation: 1, launched_by_host: false, last_error: null,
  window: {
    identity: {hwnd:"4096", pid: 256, process_started_at:"134381000000000001", executable:app.executable, class_name:"NoteWindow"},
    mode:"independent", visible:true, minimized:false, focused:false, embedding_supported:true, reason:null,
  },
};
const common = {registration:app, session, onClose:noop, busy:false, error:""};
const button = (html:string, name:string) => html.match(/<button\b[\s\S]*?<\/button>/g)?.find(item=>item.includes(name));

describe("software dialog presentation and action boundaries", () => {
  it("locks the active target while allowing live permission changes", () => {
    const html = renderToStaticMarkup(<SoftwareRegistrationDialog {...common} active workspaces={[]}
      draft={softwareRegistrationDraft(app)} onDraft={noop} onSave={noop}/>);
    expect(html).toContain(app.executable);
    expect(html).toContain("原项目已归档或暂不可用");
    const controls = html.match(/<input[^>]+type="checkbox"[^>]*>/g) ?? [];
    expect(controls).toHaveLength(4);
    expect(controls.some(input=>input.includes('disabled=""'))).toBe(false);
    expect(html).toContain("连接中可以直接调整 AI 许可");
    expect(html).toMatch(/<select[^>]*disabled/);
  });

  it("keeps raw candidate details available without opening them or selecting a window", () => {
    const html = renderToStaticMarkup(<SoftwareDialogs {...common} dialog="discover" candidates={[session.window]}
      candidate="" onCandidate={noop} history={[]} reviewed={false} onReviewed={noop} onConfirm={noop}/>);
    const detail = html.match(/<details>[\s\S]+?<\/details>/)?.[0];
    expect(detail).toContain("PID 256 · NoteWindow · HWND 4096");
    expect(detail).toContain(app.executable);
    expect(html).not.toContain('checked=""');
    expect(button(html,"连接所选窗口")).toContain('disabled=""');
  });

  it("requires observation for a new preview but keeps removal available for the pinned window", () => {
    const render = (pinned?:string) => renderToStaticMarkup(<SoftwareDesktopDialog {...common} pinned={pinned}
      onRestore={noop} onReconnect={noop} onMove={noop} onPreview={noop} onVisit={noop}/>);
    expect(button(render(),"固定到桌面")).toContain('disabled=""');
    expect(button(render("other"),"替换当前桌面预览")).toContain('disabled=""');
    const remove = button(render(session.id),"移除桌面预览");
    expect(remove).toBeDefined();
    expect(remove).not.toContain('disabled=""');
  });
});
