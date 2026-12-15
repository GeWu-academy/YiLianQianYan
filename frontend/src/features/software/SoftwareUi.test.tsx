import {describe, expect, it} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import SoftwareSessionPanel, {SoftwareWindowStage} from "./SoftwareSessionPanel";
import SoftwareRegistrationDialog from "./SoftwareRegistrationDialog";
import SoftwareDialogs from "./SoftwareDialogs";
import {emptySoftwareDraft, softwareRegistrationDraft} from "./softwareForm";
import type {SoftwareRegistration, SoftwareSession} from "../../api/software";
const registration: SoftwareRegistration = {id: "wechat", revision: 1, name: "微信", adapter: "wechat", executable: "C:/Apps/Weixin.exe", workspace_id: null, allow_observe: false, allow_actions: false};
const session: SoftwareSession = {id: "session", registration_id: "wechat", generation: 1, state: "active", launched_by_host: false, last_error: null, window: {identity: {hwnd: "12", pid: 100, process_started_at: "133577982328123456", executable: registration.executable, class_name: "WeChatFixture"}, mode: "independent", visible: true, focused: false, minimized: false, embedding_supported: false, reason: "此版本尚未验证嵌入，请保留独立窗口"}};
const noop = () => {};
const button = (html: string, label: string) => html.match(/<button\b[\s\S]*?<\/button>/g)?.find(markup => markup.includes(label)) ?? "";
const panel = (value: SoftwareSession, currentRegistration = registration, fullAccess=false) => renderToStaticMarkup(<SoftwareSessionPanel onGrantAccess={noop} fullAccess={fullAccess} onReadChat={noop} registration={currentRegistration} session={value} sessions={[value]} available busy={false} onSession={noop} onDiscover={noop} onLaunch={noop} onEdit={noop} onHistory={noop} onDelete={noop} onDetails={noop} onMode={noop} onStop={noop} onResume={noop} onRelease={noop} onReview={noop} />);
describe("software workbench truthful states", () => {
 it("offers the narrow WeChat grant separately from full access", () => {
  expect(panel(session)).toContain("允许 AI 读取微信正文");
  expect(panel(session)).not.toContain("允许 AI 读取和操作");
  expect(panel(session,registration,true)).toContain("允许 AI 读取和操作");
  expect(panel(session,{...registration,adapter:"generic"})).not.toContain("允许 AI 读取微信正文");
 });
 it("separates an isolated desktop from an embedded or directly focusable HWND", () => {
  const isolated={...session,window:{...session.window,mode:"isolated",reason:null}};
  const view=panel(isolated);
  expect(view).toContain("隔离桌面");
  expect(button(view,"找回窗口")).toBe("");
  expect(button(view,"嵌回忆涟千言")).toBe("");
  const stage=renderToStaticMarkup(<SoftwareWindowStage name="测试程序" busy={false} session={isolated} onMount={noop}/>);
  expect(stage).toContain("桌面位置");
  expect(stage).toContain("后台监管");
 });
 it("shows the independent Windows desktop choice on explicit launch", () => {
  const view=renderToStaticMarkup(<SoftwareDialogs dialog="launch" registration={registration}
   candidates={[]} candidate="" onCandidate={noop} history={[]} busy={false} error="" reviewed={false} onReviewed={noop}
   onClose={noop} onConfirm={noop} isolated onIsolated={noop}/>);
  expect(view).toContain("当前桌面");
  expect(view).toContain("隔离桌面");
  expect(view).toContain("返回主桌面");
 });
 it("requires observation and a live WeChat session to read the visible chat", () => {
  const authorized = {...registration, allow_observe: true, allow_actions: false};
  expect(button(panel(session), "读取当前群聊")).toContain('disabled=""');
  const enabled = button(panel(session, authorized), "读取当前群聊");
  expect(enabled).not.toBe("");
  expect(enabled).not.toContain('disabled=""');
  expect(button(panel(session, {...authorized, adapter: "generic"}), "读取当前群聊")).toBe("");
 });
 it("keeps the embedded toolbar compact while preserving its primary window controls", () => {
  const html = panel({...session, window: {...session.window, mode: "embedded", embedding_supported: true, reason: null}});
  expect(button(html, "会话详情")).not.toBe("");
  expect(html).not.toContain(registration.executable);
  expect(html).not.toContain("WeChatFixture");
  expect(html).not.toContain("强制结束宿主可能来不及恢复");
  expect(button(html, "独立显示")).not.toBe("");
  expect(button(html, "停止 AI 操作")).not.toBe("");
  expect(button(html, "断开会话…")).not.toBe("");
 });
 it("keeps full window identity, executable and ownership available in the details dialog", () => {
  const html=renderToStaticMarkup(<SoftwareDialogs dialog="details" registration={registration} session={session} candidates={[]} candidate="" onCandidate={noop} history={[]} busy={false} error="" reviewed={false} onReviewed={noop} onClose={noop} onConfirm={noop} />);
  expect(html).toContain("软件会话详情");
  expect(html).toContain(registration.executable);
  expect(html).toContain("WeChatFixture");
  expect(html).toContain("附着已有进程；仍由用户管理");
  expect(html).toContain("连接不会登录或退出微信");
 });
 it("does not present cached embedded and visible flags as live after the original window is lost", () => {
  const html = panel({...session, state: "lost", last_error: "window_closed: The selected window no longer exists", window: {...session.window, mode: "embedded", visible: true, focused: true}});
  expect(html).toContain("原窗口已失效");
  expect(html).toContain("window_closed: The selected window no longer exists");
  expect(html).not.toContain("窗口不可用");
  expect(html).not.toContain("主窗嵌入");
  expect(html).not.toContain("可见</dd>");
  expect(html).not.toContain("可见 · 前台");
  expect(html).not.toContain("强制结束宿主可能来不及恢复");
  expect(button(html, "重新连接软件")).not.toContain('disabled=""');
  expect(button(html, "重新连接软件")).not.toBe("");
 });
 it("does not offer unverified embedding or imply ownership of attached processes", () => {
  const html = panel(session);
  expect(button(html, "嵌回忆涟千言")).toContain('disabled=""');
  expect(button(html, "会话详情")).not.toBe("");
  expect(html).toContain("此版本尚未验证嵌入");
  expect(html).toContain("控件观察关闭");
 });
 it("offers inspection of uncertain results without a replay button", () => {
  const html = panel({...session, state: "result_unknown"});
  expect(html).toContain("核对未知结果");
  expect(html).toContain("不会自动重复原动作");
  expect(html).not.toContain("重试原动作</button>");
 });
 it("shows the actual active window state and lets the user find an independent window", () => {
  const minimized = panel({...session, window: {...session.window, minimized: true}});
  expect(minimized).toContain("独立窗口");
  expect(minimized).toContain("窗口已最小化");
  expect(button(minimized, "找回窗口")).not.toContain('disabled=""');
  expect(button(minimized, "找回窗口")).not.toBe("");
  const embedded = panel({...session, window: {...session.window, mode: "embedded", visible: true, focused: false}});
  expect(embedded).toContain("窗口未聚焦");
  expect(button(embedded, "独立显示")).not.toBe("");
 });
 it("starts registration permissions unchecked and explains the privacy boundary", () => {
  const html = renderToStaticMarkup(<SoftwareRegistrationDialog draft={emptySoftwareDraft()} workspaces={[]} active={false} busy={false} error="" onDraft={noop} onSave={noop} onClose={noop} />);
  expect(html).not.toContain('checked=""');
  expect(html).toContain('<option value="generic"');
  expect(html).toContain("观察可能包含当前界面的私密名称");
  expect(html).toContain("操作沿用当前审批模式");
  expect(html).toContain("禁止规则仍然生效");
 });
 it("exposes the full access preset on connected WeChat without changing its saved choices",()=>{
  const html=renderToStaticMarkup(<SoftwareRegistrationDialog active fullAccess registration={registration}
   draft={softwareRegistrationDraft(registration)} workspaces={[]} busy={false} error="" onDraft={noop} onSave={noop} onClose={noop}/>);
  expect(html).toContain("应用完全权限");
  expect(html).toContain("逐条核对");
  expect(html).not.toContain('checked=""');
  expect(html.match(/<input[^>]*type="checkbox"[^>]*disabled/g)).toBeNull();
 });
 it("never preselects one of multiple windows", () => {
  const candidates = [session.window, {...session.window, identity: {...session.window.identity, hwnd: "99", pid: 200}}];
  const html = renderToStaticMarkup(<SoftwareDialogs dialog="discover" registration={registration} candidates={candidates} candidate="" onCandidate={noop} history={[]} busy={false} error="" reviewed={false} onReviewed={noop} onClose={noop} onConfirm={noop} />);
  expect(html).not.toContain('checked=""');
  expect(html).toContain("PID 100");
  expect(html).toContain("PID 200");
  expect(button(html, "连接所选窗口")).toContain('disabled=""');
 });
 it("identifies an occupied candidate and keeps window discovery available", () => {
  const other = {...session.window, identity: {...session.window.identity, hwnd: "99"}};
  const html = renderToStaticMarkup(<SoftwareDialogs dialog="discover" registration={registration} session={session} sessions={[session]}
   candidates={[session.window, other]} candidate="12" onCandidate={noop} history={[]} busy={false} error="" reviewed={false}
   onReviewed={noop} onClose={noop} onConfirm={noop} onRescan={noop}/>);
  expect(html).toContain("当前窗口");
  expect(html).toContain("可连接 1 个窗口");
  expect(html).toContain("重新查找");
  expect(html).not.toContain('checked=""');
  expect(button(html, "连接所选窗口")).toContain('disabled=""');
 });
 it("offers a rescan and only a confirmed launch path when discovery finds nothing", () => {
  const html = renderToStaticMarkup(<SoftwareDialogs dialog="discover" registration={registration} candidates={[]} candidate=""
   onCandidate={noop} history={[]} busy={false} error="" reviewed={false} onReviewed={noop} onClose={noop} onConfirm={noop}
   onRescan={noop} onLaunch={noop} mutationBlocked/>);
  expect(button(html, "重新查找")).not.toBe("");
  expect(button(html, "启动程序…")).toContain('disabled=""');
  expect(button(html, "连接所选窗口")).toBe("");
 });
 it("shows a way back from independent display and a distinct way to find a hidden embedded window", () => {
  const visible = {...session, window: {...session.window, embedding_supported: true}};
  const stage = renderToStaticMarkup(<SoftwareWindowStage session={visible} name="软件" busy={false} onMount={noop}/>);
  expect(stage).toContain("正在独立显示");
  expect(button(stage, "嵌回忆涟千言")).not.toBe("");
  const page = panel(visible);
  expect(page.match(/嵌回忆涟千言/g)).toHaveLength(1);
  expect(page.split('class="sw-stage"')[0]).not.toContain("嵌回忆涟千言");
  const hidden = {...visible, window: {...visible.window, mode: "embedded", visible: false}};
  expect(button(panel(hidden), "找回窗口")).not.toBe("");
  expect(button(panel(hidden), "解除嵌入")).not.toBe("");
  expect(renderToStaticMarkup(<SoftwareWindowStage session={{...hidden, state: "lost"}} name="软件" busy={false} onMount={noop}/>)).toBe("");
 });
 it("shows only registration removal and keeps the executable path visible before launch", () => {
  const html = renderToStaticMarkup(<SoftwareDialogs dialog="launch" registration={registration} candidates={[]} candidate="" onCandidate={noop} history={[]} busy={false} error="" reviewed={false} onReviewed={noop} onClose={noop} onConfirm={noop} />);
  expect(html).toContain(registration.executable);
  expect(html).toContain("不会结束已有微信进程");
  expect(html).toContain("确认启动此 EXE");
 });
 it("keeps a no-session unknown launch recoverable from history without offering a replay", () => {
  const html = renderToStaticMarkup(<SoftwareDialogs dialog="history" registration={registration} candidates={[]} candidate="" onCandidate={noop} history={[{operation_id: "unknown-launch", action: "launch", registration_id: "wechat", session_id: null, state: "result_unknown", reason: "进程可能已启动，需核对窗口", created_at: 10}]} busy={false} error="" reviewed={false} onReviewed={noop} onClose={noop} onConfirm={noop} onReviewLaunch={noop} />);
  expect(html).toContain("核对启动结果");
  expect(html).toContain("unknown-launch");
  expect(html).not.toContain("重试启动");
 });
 it("keeps save available when revoking permissions on an active canonical-path registration", () => {
  const current = {...registration, executable: "\\\\?\\F:\\Apps\\Weixin.exe", allow_observe: true, allow_actions: true};
  const draft = {...softwareRegistrationDraft(current), allow_observe: false, allow_actions: false};
  const html = renderToStaticMarkup(<SoftwareRegistrationDialog registration={current} draft={draft} workspaces={[]} active busy={false} error="" onDraft={noop} onSave={noop} onClose={noop} />);
  expect(html).toContain('value="F:\\Apps\\Weixin.exe"');
  expect(button(html, "保存登记")).not.toContain('disabled=""');
  expect(html).not.toContain("请填写本机现有 EXE");
 });
});

