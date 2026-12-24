import {Check,ChevronRight,Columns2,Gamepad2,Headphones,House,Images,LayoutPanelTop,ListChecks,PanelsTopLeft} from "lucide-react";
import {useWorkbenchAppearance} from "./desktopAppearance";
import {AppearanceControls} from "./DesktopStylePopover";
import type {DesktopPage,Snapshot,WindowState} from "./desktopWorkbenchApi";
import {MotionWallControls} from "./MotionWall";
import {collections,isCurated,layoutTitle,presetName,presets,sceneForPage,type Arrangement} from "./sceneLayout";
import {chooseArrangement} from "./layoutSelection";
import {setWorkbenchOpen} from "./desktopWorkbenchApi";
import "./desktopScenes.css";

function Preview({id}:{id:string}){
  return <span className="ds-study" data-model={id} aria-hidden="true">
    <i className="ds-ridge"/><i className="ds-ridge ds-ridge-front"/>
    {id!=="blank"&&<i className="ds-icons"/>}{id==="blank"?null:id==="arcade"?<span className="ds-posters"><i/><i/><i/><i/></span>:id==="music"?<span className="ds-player">
      <i/><b/>{Array.from({length:19},(_,i)=><em key={i} style={{height:(10+Math.abs(Math.sin(i*.79)*Math.cos(i*.31))*30)+"%"}}/>)}
    </span>:<>
      {id==="routine"&&<span className="ds-days-mini"><b>09:41</b><i/></span>}
      <span className="ds-tasks-mini"><strong/><i/><i/><i/></span>
      {id==="routine"&&<span className="ds-launch-mini"><i/><i/><i/><i/><i/></span>}
    </>}
  </span>;
}

export default function DesktopScenes({snapshot,state,pages,current,busy,run,onSaved}:{
  snapshot:Snapshot;state:WindowState;pages:DesktopPage[];current:DesktopPage;busy:boolean;
  run:(action:()=>Promise<unknown>,notice:string)=>Promise<void>;onSaved:(snapshot:Snapshot)=>void;
}){
  const {appearance,save}=useWorkbenchAppearance(snapshot.scope);
  const curated=isCurated(pages);
  const selected=sceneForPage(current);
  const title=current.id===pages[0].id?"原布局":layoutTitle(current);
  const shortcuts=collections.filter(s=>s.id!=="music");
  async function activate(choice:Arrangement|DesktopPage){
    const id="cards" in choice?choice.id:await chooseArrangement(snapshot,pages,choice,state.activeMonitorId,onSaved);
    localStorage.setItem("yilian.desktop.page."+snapshot.scope,id);
    if(!state.open)await setWorkbenchOpen(true);
  }
  function use(choice:Arrangement|DesktopPage){
    const name="cards" in choice?choice.id===pages[0].id&&!curated?"原布局":layoutTitle(choice):presetName(choice);
    return run(()=>activate(choice),"已切换到「"+name+"」");
  }
  return <>
    <section className="ds-gallery" aria-label="桌面布局预设">
      <header><strong><LayoutPanelTop size={17}/>选择布局</strong>
        {!curated&&current.id!==pages[0].id&&<button type="button" disabled={busy} onClick={()=>void use(pages[0])}><House size={14}/>返回原布局</button>}
      </header>
      {curated?<div className="ds-layouts" role="group" aria-label="切换桌面布局">
        {pages.map(page=>{
          const kind=sceneForPage(page)?.id;
          const Icon=kind==="arcade"?Gamepad2:kind==="halo"?PanelsTopLeft:House;
          const active=state.open&&current.id===page.id;
          return <button key={page.id} type="button" aria-label={page.name} aria-pressed={active} disabled={busy} onClick={()=>void use(page)}>
            <Preview id={kind==="halo"?"routine":kind??"blank"}/>
            <span className="ds-label"><Icon/><strong>{page.name}</strong>{active?<Check/>:<ChevronRight/>}</span>
            <small>{kind==="arcade"?"常玩游戏与快捷入口":kind==="halo"?"月历、待办和常用应用":page.cards.length?"自定义组件":"只显示壁纸"}</small>
          </button>;
        })}
      </div>:<>
      <div className="ds-layouts" role="group" aria-label="切换桌面布局">
        {presets.map((scene,i)=>{
          const Icon=[ListChecks,PanelsTopLeft,Headphones][i];
          const active=state.open&&selected===scene;
          return <button type="button" key={scene.id} aria-label={presetName(scene)} disabled={busy} aria-pressed={active}
            onClick={()=>void use(scene)}>
            <Preview id={scene.id}/>
            <span className="ds-label"><Icon/><strong>{presetName(scene)}</strong>{active?<Check/>:<ChevronRight/>}</span>
            <small>{["只留待办，优先看今天","月历、待办、快捷栏","音乐播放器与律动光效"][i]}</small>
          </button>;
        })}
      </div>
      <div className="ds-tools" role="group" aria-label="应用与媒体">
        {shortcuts.map((s,i)=>{
          const Icon=[Columns2,Gamepad2,Images][i];
          return <button type="button" key={s.id} aria-pressed={selected===s&&state.open} disabled={busy} onClick={()=>void use(s)}><Icon/>{s.name}</button>;
        })}
      </div>
      </>}
      <footer><span>保留 Windows 原壁纸。右键桌面空白处可添加组件或切换布局。</span>
        {!curated&&pages.length>1&&<select aria-label="已保存的布局" title={title} disabled={busy} value={current.id}
          onChange={e=>{const page=pages.find(p=>p.id===e.target.value);if(page)void use(page);}}>
          {pages.map((p,i)=><option key={p.id} value={p.id}>{i===0?"原布局":layoutTitle(p)}</option>)}
        </select>}
      </footer>
    </section>
    <details className="ds-adjust"><summary>材质、配色和细节</summary><section className="dw-style-inline" aria-label="桌面样式">
      <MotionWallControls scope={snapshot.scope} pageId={current.id} motion={appearance.motion} lowMemory={snapshot.low_memory}/>
      <AppearanceControls value={appearance} onChange={save} backgroundPage={current.id}/>
    </section></details>
  </>;
}
