import {useMemo,useSyncExternalStore} from "react";
import type {Card,DesktopPage,Entry,Layout} from "./desktopWorkbenchApi";
import {inShelf} from "./gameShelfLayout";
import {calendarSize,monthOnly} from "./deskWidgets";

export type GamePreference={count:number;last:number;pinned:boolean};
export type GameLibrary={manual:boolean;items:Record<string,GamePreference>};
const changed="yilian:game-library";
const prefKey=(scope:string)=>"yilian.game-launches.v1."+scope;
function load(key:string){
  try{return localStorage.getItem(key);}catch{return null;}
}
export function readLibrary(raw:string|null):GameLibrary{
  const result:GameLibrary={manual:false,items:{}};
  if(!raw)return result;
  try {
    const saved=JSON.parse(raw);
    result.manual=saved.manual===true;
    for(const [id,item] of Object.entries(saved.items??{}) as [string,GamePreference][]){
      if(!item||!Number.isSafeInteger(item.count)||item.count<0||!Number.isFinite(item.last))continue;
      result.items[id]={count:item.count,last:item.last,pinned:item.pinned===true};
    }
  }catch{/* Use saved layout order when no usage record is readable. */}
  return result;
}
function update(scope:string,apply:(prefs:GameLibrary)=>void){
  const key=prefKey(scope);
  const prefs=readLibrary(load(key));
  apply(prefs);
  try{localStorage.setItem(key,JSON.stringify(prefs));}catch{return false;}
  window.dispatchEvent(new Event(changed));
  return true;
}
function subscribe(listener:()=>void){
  window.addEventListener(changed,listener);
  window.addEventListener("storage",listener);
  return ()=>{window.removeEventListener(changed,listener);window.removeEventListener("storage",listener);};
}
export function useGameLibrary(scope:string){
  const raw=useSyncExternalStore(subscribe,()=>load(prefKey(scope)),()=>null);
  const prefs=useMemo(()=>readLibrary(raw),[raw]);
  return {
    prefs,
    pin:(id:string)=>update(scope,p=>{
      const item=p.items[id]??{count:0,last:0,pinned:false};
      p.items[id]={...item,pinned:!item.pinned};
    }),
    setManual:(manual:boolean)=>update(scope,p=>{p.manual=manual;}),
  };
}

export function isGameRoom(p:DesktopPage){
  return /^(?:我的)?(?:游戏|游戏页|游戏中心|games)$/i.test(p.name.trim())&&!p.id.startsWith("studio-")&&!p.cover_id&&!p.groups.length&&
    p.cards.some(c=>c.kind==="game"||c.kind==="application")&&
    p.cards.every(c=>c.kind==="game"||c.kind==="application"||c.kind==="clock"&&!monthOnly(c)&&!calendarSize(c));
}
export function gameRoomShelf(page:DesktopPage|undefined,pages:DesktopPage[]){
  if(page?.id.startsWith("studio-arcade-")&&page.cards.some(c=>c.kind==="application")&&
    page.cards.every(c=>!c.group_id&&(c.kind==="application"||c.kind==="game"||c.kind==="clock"&&!monthOnly(c)&&!calendarSize(c))))return page;
  if(!page||!isGameRoom(page))return;
  return pages.find(p=>p.id.startsWith("studio-arcade-")&&p.cards.some(inShelf));
}
export function initialFavorites(pages:DesktopPage[]){
  return new Set(pages.filter(p=>!p.id.startsWith("studio-")&&/^(?:我的)?(?:游戏|游戏页|游戏中心|games)$/i.test(p.name.trim()))
    .flatMap(p=>p.cards.filter(inShelf).map(c=>c.resource_id!)));
}
export function recordGameLaunch(scope:string,layout:Layout,id:string){
  // Only the existing command's successful return counts. No system history
  // or polling of the user's processes and no failure counted as playtime.
  if(!layout.pages.some(p=>p.cards.some(c=>c.kind==="game"&&c.resource_id===id||c.kind==="game_shelf"&&c.shortcuts?.includes(id))))return;
  update(scope,p=>{
    const item=p.items[id]??{count:0,last:0,pinned:false};
    p.items[id]={...item,count:item.count+1,last:Date.now()};
  });
}
export function usageLabel(playtime:Entry["playtime"],count=0){
  if(playtime?.minutes){
    const hours=playtime.minutes/60;
    return "Steam · "+(hours>=1?Number(hours.toFixed(1))+" 小时":playtime.minutes+" 分钟");
  }
  return count?"启动 "+count+" 次":"";
}
export function orderGames(cards:Card[],prefs:GameLibrary,seeds:Set<string>,available?:Map<string,Entry>|Set<string>){
  const stats=(id:string)=>available instanceof Map?available.get(id)?.playtime:undefined;
  // One successful handoff and an hour played have the same weight.
  // Recent Steam minutes receive a bonus, without changing displayed hours.
  const usage=(id:string,local?:GamePreference)=>{
    const steam=stats(id);
    return (local?.count??0)*60+(steam?.minutes??0)+2*(steam?.recent??0);
  };
  const last=(id:string,local?:GamePreference)=>Math.max(local?.last??0,stats(id)?.last??0);
  return cards.slice().sort((a,b)=>{
    const left=a.resource_id!,right=b.resource_id!;
    const l=prefs.items[left],r=prefs.items[right];
    const pinned=Number(!!r?.pinned)-Number(!!l?.pinned);
    if(pinned||prefs.manual)return pinned;
    const ready=available?Number(available.has(right))-Number(available.has(left)):0;
    return ready||usage(right,r)-usage(left,l)||last(right,r)-last(left,l)||Number(seeds.has(right))-Number(seeds.has(left));
  });
}
