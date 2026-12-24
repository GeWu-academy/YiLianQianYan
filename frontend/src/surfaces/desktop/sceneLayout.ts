import type {Card,DesktopPage,DesktopPlan,Layout} from "./desktopWorkbenchApi";
import {DESKTOP_COLUMNS,initialDesktopLayout} from "./workbenchGrid";
import type {PageBackdrop} from "./desktopAppearance";

type Frame = readonly [x:number,y:number,w:number,h:number];
export interface Scene {
  id:PageBackdrop;
  name:string;
  detail:string;
  clock:Frame;
  tasks:Frame;
  dock:Frame;
}

export const scenes:Scene[]=[
  {id:"halo",name:"光屿",detail:"月历与清单并排，常用入口放在下方",clock:[11,1,4,7],tasks:[15,1,6,7],dock:[8,9,6,1]},
  {id:"daylight",name:"晨间",detail:"左侧集中安排，右侧留给壁纸",clock:[1,1,6,2],tasks:[1,3,6,6],dock:[1,9,6,1]},
  {id:"night",name:"静夜",detail:"居中显示时钟与待办，专注手头的事",clock:[8,1,6,2],tasks:[8,3,6,6],dock:[8,9,6,1]},
];

export type CollectionId="apps"|"arcade"|"album"|"music";
export interface CollectionScene {
  id:CollectionId; name:string; detail:string; backdrop:PageBackdrop;
}
export const collections:CollectionScene[]=[
  {id:"apps",name:"应用分区",detail:"分组添加应用，在网格、列表与图标间切换",backdrop:"night"},
  {id:"arcade",name:"游戏架",detail:"挑选快捷方式，使用本地 Steam 封面或自选图片",backdrop:"night"},
  {id:"album",name:"照片墙",detail:"选择本机照片，拼贴、排序或自动轮播",backdrop:"night"},
  {id:"music",name:"音乐律动",detail:"播放本地音乐，让频谱和背景光随声音变化",backdrop:"night"},
];
// Existing layout records keep their ids (including user media libraries).
// A preset stores only the widget arrangement, never a replacement desktop.
export type DeskPreset={id:"focus"|"routine";name:string;detail:string};
export const focus:DeskPreset={id:"focus",name:"专注",detail:"只留待办，今天到期的事优先显示"};
export const routine:DeskPreset={id:"routine",name:"日常",detail:"月历、清单和快捷栏集中摆放，点日期查看当天事项"};
export const entertainment=collections.find(c=>c.id==="music")!;
export const presets=[focus,routine,entertainment];
export type Arrangement=Scene|CollectionScene|DeskPreset;
export const allScenes:Arrangement[]=[...scenes,...collections,focus,routine];
export function presetName(scene:Arrangement){
  return scene.id==="music"?"娱乐":scene.name;
}
export function isMedia(scene?:Arrangement){
  return scene?.id==="music"||scene?.id==="album"||scene?.id==="arcade";
}
// Unlike a legacy empty page, a deliberately blank page remains selectable.
export const isBlankPage=(page?:DesktopPage)=>!!page?.id.startsWith("blank-");
export const isCurated=(pages:DesktopPage[])=>pages.some(isBlankPage);
export function layoutTitle(page:DesktopPage){
  const kind=sceneForPage(page);
  return kind?.id==="music"&&page.name==="音乐律动"?"娱乐":page.name;
}
export function sceneForPage(page?:DesktopPage){
  return allScenes.find(scene=>page?.id.startsWith("studio-"+scene.id+"-"));
}

export function buildScene(layout:Layout,revision:number,scene:Arrangement,monitorId:string|null) {
  const base=initialDesktopLayout(layout,revision,DESKTOP_COLUMNS);
  const id="studio-"+scene.id+"-"+crypto.randomUUID();
  const make=(kind:Card["kind"],[x,y,w,h]:Frame):Card=>({id:id+"-"+kind,kind,x,y,w,h});
  const dock=make("grid","dock" in scene?scene.dock:scene.id==="routine"?[13,8,6,1]:[8,scene.id==="apps"?9:0,6,1]);
  dock.display={compact:true};
  const cards:Card[]=[];
  if("clock" in scene)cards.push(make("clock",scene.clock),make("agenda",scene.tasks));
  else if(scene.id==="focus") cards.push(make("agenda",[15,2,6,6]));
  else if(scene.id==="routine") cards.push(make("clock",[11,1,4,7]),make("agenda",[15,1,6,7]));
  else if(scene.id==="apps"){
    for(let i=0;i<3;i++){
      cards.push({...make("grid",[2+6*i,2,5,5]),id:"collection-"+i+"-"+id});
    }
  }
  const page:DesktopPage={
    id,name:presetName(scene),monitor_id:monitorId,groups:[],
    cards:scene.id==="focus"||isMedia(scene)?cards:[...cards,dock],
  };
  const next:Layout={...base,version:4,pages:[...base.pages,page]};
  return {page,layout:next};
}

export function monthCells(month:string) {
  const [year,index]=month.split("-").map(Number);
  const count=new Date(year,index,0).getDate();
  const skip=(new Date(year,index-1,1).getDay()+6)%7;
  return Array.from({length:Math.ceil((skip+count)/7)*7},(_,i)=>{
    const day=i+1-skip;
    return day<1||day>count?null:month+"-"+String(day).padStart(2,"0");
  });
}
export function stepMonth(month:string,delta:number) {
  const [year,index]=month.split("-").map(Number);
  const d=new Date(year,index-1+delta,1);
  return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0");
}
export function indexDays(plan:DesktopPlan) {
  const map=new Map<string,DesktopPlan["today"]>();
  const scheduled=new Set(plan.today.map(t=>t.id));
  for(const item of [...plan.today,...plan.upcoming]){
    // A dated deadline can coincide with the planned workday.
    for(const date of new Set([item.deadline_only?item.deadline??item.date:scheduled.has(item.id)?plan.date:item.date,item.deadline])){
      if(!date)continue;
      const rows=map.get(date)??[];
      if(!rows.some(row=>row.id===item.id))rows.push(item);
      map.set(date,rows);
    }
  }
  return map;
}

// Only reflow an unmodified scene in the compact projection. Saved coordinates
// and custom placements are still used by the regular editor.
export function compactScene(page:DesktopPage,cards:Card[],columns:number) {
  const scene=sceneForPage(page);
  if(!scene||columns>=DESKTOP_COLUMNS||columns<4)return;
  if(scene.id==="focus"&&cards.length===1&&cards[0].id===page.id+"-agenda"){
    const w=Math.min(columns,6);
    return [{...cards[0],w,x:Math.floor((columns-w)/2),y:0}];
  }
  if(scene.id==="routine"&&cards.length===3&&cards.every(c=>c.id===page.id+"-"+c.kind)){
    const side=columns>=9, width=Math.min(columns,6), left=Math.floor((columns-Math.min(columns,10))/2), center=Math.floor((columns-width)/2);
    return cards.map(card=>card.kind==="clock"?{...card,x:side?left:center,y:0,w:side?4:width,h:6}:
      card.kind==="agenda"?{...card,x:side?left+4:center,y:side?0:6,w:side?Math.min(6,columns-4):width,h:side?6:4}:
      {...card,x:center,y:side?6:10,w:width,h:1});
  }
  if(!("clock" in scene)||cards.length!==3)return;
  const frames=[scene.clock,scene.tasks,scene.dock];
  if(!cards.every((card,i)=>card.id===page.id+"-"+card.kind&&[card.x,card.y,card.w,card.h].every((n,k)=>frames[i][k]===n)))return;
  const side=scene.id==="halo"&&columns>=9;
  const width=Math.min(columns,6);
  const center=Math.floor((columns-width)/2);
  const left=Math.floor((columns-Math.min(columns,10))/2);
  const clockHeight=scene.id==="halo"?6:2;
  const agendaHeight=side?6:scene.id==="halo"?4:5;
  return [
    {...cards[0],x:side?left:center,y:0,w:side?4:width,h:clockHeight},
    {...cards[1],x:side?left+4:center,y:side?0:clockHeight,w:side?Math.min(6,columns-4):width,h:agendaHeight},
    {...cards[2],x:center,y:side?6:clockHeight+agendaHeight,w:width,h:1},
  ];
}
