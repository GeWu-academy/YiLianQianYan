import {saveLayout,type DesktopPage,type Snapshot} from "./desktopWorkbenchApi";
import {buildScene,sceneForPage,type Arrangement} from "./sceneLayout";

export function savedArrangement(pages:DesktopPage[],choice:Arrangement){
  return pages.find(p=>sceneForPage(p)?.id===choice.id);
}

// Keep using the revisioned layout library. Its records are sets of widgets
// on the same Explorer surface, including entries created by older versions.
export async function chooseArrangement(snapshot:Snapshot,pages:DesktopPage[],choice:Arrangement,monitor:string|null,accept:(saved:Snapshot)=>void){
  const existing=savedArrangement(pages,choice);
  if(existing)return existing.id;
  const next=buildScene(snapshot.layout,snapshot.revision,choice,monitor);
  const saved=await saveLayout(snapshot.scope,snapshot.revision,next.layout);
  if(!saved.layout.pages.some(p=>p.id===next.page.id))throw new Error("布局未保存，请刷新后重试。");
  accept(saved);
  return next.page.id;
}
