import { useState } from "react";
import { Button, ErrorState, Modal } from "../../components/ui";
import { acknowledgeBrowserUnknown, type UnknownBrowserOperation, type BrowserTab } from "../../api/browser";
const labels: Record<string,string> = {open:"打开页面",navigate:"导航",click:"点击",fill:"输入",scroll:"滚动",back:"后退",forward:"前进",reload:"刷新",close:"关闭"};
function displayUrl(raw:string){try{const url=new URL(raw);return url.origin+url.pathname;}catch{return "当前地址不可解析";}}
export function needsBrowserReview(message: string) {
 return message.includes("unknown_requires_review") || message.startsWith("操作结果不确定");
}
function matchesTab(operation: UnknownBrowserOperation, tab?: BrowserTab) {
 return !!tab && operation.target?.tab_id === tab.tab_id && operation.target.session_id === tab.session_id;
}
export function reviewForTab(operations: UnknownBrowserOperation[], current: BrowserTab | undefined, detached: boolean) {
 const relevant = operations.filter(op => matchesTab(op, current));
 return detached ? relevant : [...relevant, ...operations.filter(op => !matchesTab(op, current))];
}
export default function UnknownBrowserReview({operations,tabs,onClose,onReviewed,onInspect}:{operations:UnknownBrowserOperation[];tabs:BrowserTab[];onClose:()=>void;onReviewed:()=>void;onInspect:(tabId:string)=>void}) {
 const [confirmed,setConfirmed]=useState<Record<string,boolean>>({}),[pending,setPending]=useState(""),[error,setError]=useState("");
 async function review(operation:UnknownBrowserOperation){setPending(operation.operation_id);setError("");try{await acknowledgeBrowserUnknown(operation.operation_id,!!confirmed[operation.operation_id]);setConfirmed(old=>({...old,[operation.operation_id]:false}));onReviewed();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setPending("");}}
 return <Modal open title="审阅不确定的浏览器操作" size="lg" onClose={onClose}><p className="mb-3 text-sm">请先查看操作结果，再勾选确认。确认后不会自动重试，仍需你决定下一步。其他标签页可以照常使用。</p>{error&&<ErrorState title="审阅未完成" description={error}/>}{!operations.length?<p role="status">没有待审阅操作。</p>:operations.slice(0,32).map(operation=>{const tab=tabs.find(t=>matchesTab(operation,t));return <article key={operation.operation_id} className="browser-site-row"><strong>{labels[operation.action]||operation.action} · 结果不确定</strong>{!tab&&<p>{operation.target?"原标签页已关闭或不在此窗口中，可到相关页面核对。":"这次打开未绑定具体标签页，不会阻止新建页面。"}</p>}<details><summary>操作详情</summary><p className="break-all">操作编号：{operation.operation_id}</p><p className="break-all">原会话：{operation.target?.session_id||"打开阶段未绑定"} · 标签：{operation.target?.tab_id||"未绑定"} · 原页面代次：{operation.target?.navigation_id??"未知"}</p></details>{tab&&<><p className="break-all">当前页面：{displayUrl(tab.url)} · 当前代次 {tab.navigation_id}（仅当前身份，不是过去操作的成功证明）</p><Button variant="secondary" size="sm" onClick={()=>onInspect(tab.tab_id)}>查看实际会话</Button></>}<label className="my-3 flex items-start gap-2 text-sm"><input type="checkbox" checked={!!confirmed[operation.operation_id]} disabled={!!pending} onChange={e=>setConfirmed(old=>({...old,[operation.operation_id]:e.target.checked}))}/>我已核对操作结果，理解原操作不会自动重试</label><Button size="sm" disabled={!confirmed[operation.operation_id]||!!pending} loading={pending===operation.operation_id} onClick={()=>void review(operation)}>{tab?"确认审阅，解除后续操作暂停":"确认已审阅"}</Button></article>})}{operations.length>32&&<p role="status" className="mt-3 text-xs">仅展示前 32 项；完成审阅后可继续检查其余记录。</p>}</Modal>;
}
