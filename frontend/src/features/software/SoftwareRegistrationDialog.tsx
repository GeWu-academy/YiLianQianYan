import {ProgramPicker,type Program} from "./ProgramPicker";
import {softwareDisplayExecutable} from "./softwareForm";
import {useId, useState} from "react";
import {AppWindow, FolderOpen, ShieldCheck} from "lucide-react";
import "./softwareDialogs.css";
import type {Workspace} from "../../api/workspaces";
import type {SoftwareRegistration} from "../../api/software";
import {Button, Input, Modal} from "../../components/ui";
import type {SoftwareDraft} from "./softwareForm";
import {softwareExecutableDraft, validateSoftwareDraft} from "./softwareForm";
interface Props {
 supervision?:React.ReactNode;
  returnFocusRef?: React.RefObject<HTMLElement>;
 fullAccess?: boolean; registration?: SoftwareRegistration; draft: SoftwareDraft; workspaces: Workspace[];
 active: boolean; busy: boolean; error: string; onDraft: (draft: SoftwareDraft) => void;
 onSave: (selected?:Program) => void; onClose: () => void;
}
export default function SoftwareRegistrationDialog({supervision,fullAccess,returnFocusRef, registration, draft, workspaces, active, busy, error, onDraft, onSave, onClose}: Props) {
 const change = (patch: Partial<SoftwareDraft>) => onDraft({...draft, ...patch});
 const validation = validateSoftwareDraft(draft).error;
 const [pickerError, setPickerError] = useState("");
 const [chosen,setChosen]=useState<Program>();
 const [picking, setPicking] = useState(false);
 const fileHint = useId();
 async function chooseProgram() {
  setPicking(true); setPickerError("");
  try {
   const {chooseSoftwareExecutable} = await import("../../surfaces/desktop/desktopWorkbenchApi");
   const executable = await chooseSoftwareExecutable();
   if (executable){setChosen(undefined);onDraft(softwareExecutableDraft(draft, executable));}
  } catch (error) { setPickerError(String(error)); }
  finally { setPicking(false); }
 }
 const canPick = typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__) && navigator.userAgent.includes("Windows");
 const clearPermissions = {allow_observe:false, allow_content:false, allow_window_ocr:false, allow_actions:false};
 return <Modal open returnFocusRef={returnFocusRef} layout="editor" title={registration ? "软件登记与 AI 许可" : "登记软件"} size="lg"
  className="software-dialog software-registration-dialog" onClose={() => {if (!busy) onClose();}}
  footer={<>
   {error && <p role="alert" className="software-error">{error}</p>}
   <Button variant="secondary" disabled={busy} onClick={onClose}>取消</Button>
   <Button loading={busy} disabled={busy || Boolean(validation)} onClick={()=>onSave(chosen)}>{chosen?.identity?"登记并连接":"保存登记"}</Button>
  </>}>
  <div className="software-form">
   {supervision}
   <section className="sd-program" aria-label="程序信息">
    <h4 className="sd-section-label"><AppWindow size={17} aria-hidden="true"/>程序信息</h4>
    {canPick && !registration && (chosen?<div className="program-chosen"><span><strong>{chosen.name}</strong> · {chosen.identity?"保存后直接连接此窗口":"已找到启动程序"}</span><Button size="sm" variant="secondary" disabled={busy} onClick={()=>setChosen(undefined)}>重新选择</Button></div>:
      <ProgramPicker disabled={busy||picking} choose={item=>{
        setChosen(item);
        const executable=softwareDisplayExecutable(item.executable);
        const adapter=/(?:^|[\\/])(wechat|weixin)\.exe$/i.test(executable)?"wechat":"generic";
        onDraft({...softwareExecutableDraft(draft,executable),adapter,name:item.name.slice(0,80)});
      }}/>)}
    <div className="sd-program-fields">
     <Input label="软件名称" placeholder="留空使用程序文件名" maxLength={80} value={draft.name} disabled={busy || active} onChange={event => change({name: event.target.value})} />
     <label className="software-field">适配类型
      <select value={draft.adapter} disabled={busy || active} onChange={event => change({adapter: event.target.value as SoftwareDraft["adapter"], ...clearPermissions})}>
       <option value="generic">通用 Windows 软件</option>
       <option value="wechat">Windows 微信</option>
       {(import.meta.env.DEV || draft.adapter === "generic_fixture") && <option value="generic_fixture">受控测试窗口（开发验证）</option>}
      </select>
     </label>
    </div>
    <div className="sd-program-file">
     <Input label="程序 EXE 绝对路径" value={draft.executable} title={draft.executable || undefined} aria-describedby={fileHint} disabled={busy || active}
      onChange={event => {setChosen(undefined);onDraft(softwareExecutableDraft(draft, event.target.value))}} placeholder="C:\Apps\Example.exe"/>
     {canPick && <Button variant="secondary" size="sm" disabled={busy || active || picking} onClick={chooseProgram}>
      <FolderOpen size={15} aria-hidden="true"/>选择程序…
     </Button>}
    </div>
    {pickerError && <p role="alert" className="software-error">{pickerError}</p>}
    <label className="software-field">所属项目
     <select value={draft.workspace_id} disabled={busy || active} onChange={event => change({workspace_id:event.target.value, ...clearPermissions})}>
      <option value="">个人软件（未关联项目）</option>
      {draft.workspace_id && !workspaces.some(item => item.id === draft.workspace_id && item.status === "active") && <option value={draft.workspace_id}>原项目已归档或暂不可用</option>}
      {workspaces.filter(item => item.status === "active").map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
     </select>
    </label>
    {active ? <p id={fileHint} className="software-notice">连接中可以直接调整 AI 许可，收回许可会暂停自动化。更换程序或项目需要先断开。</p>
     : <p id={fileHint} className="sd-note">仅登记已有程序，无需填写启动参数。更换路径、适配类型或项目后，请重新勾选 AI 许可。</p>}
    {validation && (draft.name || draft.executable) && <p className="software-hint" role="status">{validation}</p>}
   </section>
   <fieldset className="software-permissions">
    <legend><span className="sd-section-label"><ShieldCheck size={17} aria-hidden="true"/>本软件的 AI 许可</span></legend>
    {draft.adapter === "wechat" && <p className="sd-wechat-access">读取微信会话需允许观察和读取可见文字。发送消息须逐条核对收件人和正文，单次发送无需打开下方许可。</p>}
    <div className="sd-access-presets">
     <Button size="sm" variant="secondary" disabled={busy}
       onClick={()=>change({allow_observe:true,allow_content:true,allow_actions:true})}>
       {fullAccess ? "应用完全权限" : "允许读取和操作"}
     </Button>
     <Button size="sm" variant="ghost" disabled={busy} onClick={()=>change(clearPermissions)}>全部关闭</Button>
     <span>{fullAccess ? "已选完全权限，保存后可直接执行获准操作" : "操作沿用当前审批模式"}</span>
    </div>
    <label className="sd-observe">
     <input type="checkbox" checked={draft.allow_observe} disabled={busy}
      onChange={event => change({allow_observe: event.target.checked, allow_content: event.target.checked && draft.allow_content, allow_window_ocr: event.target.checked && draft.allow_window_ocr, allow_actions: event.target.checked && draft.allow_actions})}/>
     <span>允许 AI 观察已连接窗口的控件名称与结构</span>
    </label>
    <p>观察可能包含当前界面的私密名称。{!draft.allow_observe && "勾选下方许可时会同时开启观察。"}
     {draft.adapter === "wechat" && "连接微信后，还可以框选可见群聊，核对文字后带入对话。"}</p>
    <div className="sd-permission-options">
     <label><input type="checkbox" checked={draft.allow_content} disabled={busy} onChange={event => change({allow_observe:event.target.checked||draft.allow_observe, allow_content:event.target.checked})}/><span>允许 AI 读取可见控件文字和文档片段</span></label>
     <label><input type="checkbox" checked={draft.allow_window_ocr} disabled={busy} onChange={event => change({allow_observe:event.target.checked||draft.allow_observe, allow_window_ocr:event.target.checked})}/><span>允许在本机识别整个目标窗口的可见文字，并把文字提供给 AI</span></label>
     <label><input type="checkbox" checked={draft.allow_actions} disabled={busy} onChange={event => change({allow_observe:event.target.checked||draft.allow_observe, allow_actions:event.target.checked})}/><span>允许 AI 请求控件操作</span></label>
    </div>
    <p>读取和操作包括控件观察、可见文字与控件操作。整窗识别单独选择，禁止规则仍然生效。</p>
   </fieldset>
  </div>
 </Modal>;
}

