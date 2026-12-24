import {CalendarClock,Check,Plus} from "lucide-react";
import {addWidget,calendarSize,monthOnly,widgetChoices,widgetNames,type WidgetKind} from "./deskWidgets";
import {initialDesktopLayout,DESKTOP_COLUMNS,updatePage} from "./workbenchGrid";
import {saveLayout,setWorkbenchOpen,type DesktopPage,type Snapshot} from "./desktopWorkbenchApi";
import {layoutTitle} from "./sceneLayout";
import "./widgetLibrary.css";

type Props={page:DesktopPage;snapshot:Snapshot;busy:boolean;open:boolean;
  run:(action:()=>Promise<unknown>,notice:string)=>Promise<void>;onSaved:(snapshot:Snapshot)=>void};
export default function WidgetLibrary({page,snapshot,busy,open,run,onSaved}:Props){
  const cards=page.cards;
  const clock=cards.some(c=>c.kind==="clock"&&!monthOnly(c));
  const calendar=cards.some(calendarSize);
  const agenda=cards.some(c=>c.kind==="agenda");
  const has:Partial<Record<WidgetKind,boolean>>={clock,calendar,clockCalendar:clock&&calendar,agenda};
  async function apply(kind:WidgetKind,remove=false){
    const base=initialDesktopLayout(snapshot.layout,snapshot.revision,DESKTOP_COLUMNS);
    const next=updatePage(base,page.id,p=>remove?{...p,cards:p.cards.filter(c=>c.kind!=="agenda")}:addWidget(p,kind,DESKTOP_COLUMNS,undefined,base.pages));
    const saved=await saveLayout(snapshot.scope,snapshot.revision,next);
    onSaved(saved);
    if(!remove&&!open)await setWorkbenchOpen(true);
  }
  function add(id:WidgetKind){void run(()=>apply(id),"已添加"+widgetNames[id]);}
  return <section className="dw-widget-library" aria-label="添加桌面组件">
    <header><strong>添加组件</strong><span title={layoutTitle(page)}>当前布局 · {layoutTitle(page)}</span></header>
    <div className="dw-widget-options">
      {widgetChoices.map(([id,Icon])=><button type="button" key={id} disabled={busy||has[id]} onClick={()=>add(id)}
        aria-label={has[id]?widgetNames[id]+"已添加":"添加"+widgetNames[id]}>
        <Icon size={19}/><span>{widgetNames[id]}</span>{has[id]?<Check size={14}/>:<Plus size={14}/>}
      </button>)}
    </div>
    <footer>
      {clock&&calendar&&agenda?<span>点击月历日期即可筛选待办。</span>:
        <button type="button" disabled={busy} onClick={()=>add("calendarAgenda")}><CalendarClock size={15}/>一起添加时钟月历与待办</button>}
      {agenda&&<button type="button" disabled={busy} onClick={()=>void run(()=>apply("agenda",true),"已移除组件，保留所有待办")}>移除待办组件</button>}
    </footer>
  </section>;
}
