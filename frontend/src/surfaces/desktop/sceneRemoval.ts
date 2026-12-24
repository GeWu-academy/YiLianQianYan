import type {DesktopPage,Layout} from "./desktopWorkbenchApi";
import {isMediaCard,mediaOwnerId} from "./workbenchGrid";
import {sceneForPage} from "./sceneLayout";
import {motionWallKey} from "./motionWallModel";

export function removalNote(page:DesktopPage){
  const type=sceneForPage(page)?.id;
  const media=page.cards.some(card=>isMediaCard(card.kind))?"页内组件的本地媒体副本":type==="music"?"本地歌单和音频副本":type==="album"?"本页照片副本":type==="arcade"?"本页自选封面":"";
  return "从草稿移除「"+page.name+"」和其中的卡片。"+(media?"完成保存后将清除"+media+"，原文件会保留。":"空间、对话和审批会保留。");
}
// Clean up only removed cards and pages after the editor's revision-checked save.
// Layout restores and switching profiles must never discard local media.
export async function clearRemovedScenes(scope:string,original:Layout,saved:Layout){
  const kept=new Set(saved.pages.flatMap(p=>p.cards.map(c=>c.id)));
  for(const page of original.pages){
    for(const card of page.cards){
      if(!isMediaCard(card.kind)||kept.has(card.id))continue;
      const id=mediaOwnerId(card);
      if(card.kind==="music_visualizer")await (await import("./musicLibrary")).clearMusicPage(scope,id);
      else await (await import("./sceneImages")).clearSceneImages(scope,id);
    }
    if(saved.pages.some(p=>p.id===page.id))continue;
    const kind=sceneForPage(page)?.id;
    if(kind==="music")await (await import("./musicLibrary")).clearMusicPage(scope,page.id);
    if(kind==="album"||kind==="arcade")await (await import("./sceneImages")).clearSceneImages(scope,page.id);
    localStorage.removeItem(motionWallKey(scope,page.id));
  }
}
