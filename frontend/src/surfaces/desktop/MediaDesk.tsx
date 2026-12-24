import {WidgetLight} from "./MotionWall";
import {lazy,Suspense} from "react";
import type {Card,DesktopPage,MediaKind,Snapshot} from "./desktopWorkbenchApi";
import {shelfEntries} from "./gameShelfLayout";
import {mediaOwnerId,upsertCard} from "./workbenchGrid";
import type {CollectionId} from "./sceneLayout";
import "./mediaDesk.css";

const Album=lazy(()=>import("./PhotoWall"));
const Shelf=lazy(()=>import("./GameShelf"));
const Music=lazy(()=>import("./MusicVisualizer"));

type MediaProps={
  page:DesktopPage;snapshot:Snapshot;busy:boolean;
  onMove:(next:DesktopPage)=>void;onOpen:(card:Card)=>void;visible:boolean;motion:boolean;
};
const mediaViews={game_shelf:"arcade",music_visualizer:"music",photo_wall:"album"} as const;

export function MediaWidget({kind,card,page,onMove,editing,...props}:MediaProps & {kind:MediaKind;card:Card;editing:boolean}){
  // The card ID follows moves across groups and pages. Keep it separate
  // from the older page-owned media stores and from other cards on the page.
  const collection:DesktopPage={id:mediaOwnerId(card),name:"",groups:[],cards:shelfEntries(card)};
  return <MediaDesk {...props} page={collection} kind={mediaViews[kind]} embedded editing={editing}
    onMove={next=>onMove(upsertCard(page,{...card,shortcuts:next.cards.map(c=>c.resource_id!)}))}/>;
}
export default function MediaDesk({kind,page,companion,snapshot,busy,onMove,onOpen,visible,motion,embedded,editing}:MediaProps & {
  kind:Exclude<CollectionId,"apps">;companion?:DesktopPage;embedded?:boolean;editing?:boolean;
}){
  const props={scope:snapshot.scope,pageId:page.id,visible,motion,lowMemory:snapshot.low_memory};
  return <div className="md-desk" ref={element=>{if(element)element.inert=!!editing;}} data-embedded={embedded||undefined} data-desktop-region="" onWheel={event=>event.stopPropagation()}>
    {!embedded&&<WidgetLight/>}
    <Suspense fallback={<div role="status" className="md-loading">正在加载组件…</div>}>
      {kind==="album"?<Album {...props}/>:kind==="music"?<Music {...props}/>:<Shelf page={page} companion={companion} motion={motion} visible={visible} snapshot={snapshot} busy={busy} onMove={onMove} onOpen={onOpen}/>}
    </Suspense>
  </div>;
}
