import type {Card,DesktopPage} from "./desktopWorkbenchApi";
import {firstScreenVacancy,MAX_CARDS_PER_PAGE,upsertCard,widgets,type PlacementAnchor} from "./workbenchGrid";
import {AudioLines,CalendarClock,CalendarDays,Clock3,Gamepad2,Images,LayoutGrid,ListChecks} from "lucide-react";

export const widgetNames={
  clock:"时钟",
  calendar:"月历",
  clockCalendar:"时钟月历",
  agenda:"待办清单",
  calendarAgenda:"时钟月历与待办",
  game_shelf:widgets.game_shelf.name,
  app_container:"应用容器",
  photo_wall:widgets.photo_wall.name,
  music_visualizer:widgets.music_visualizer.name,
} as const;
export const widgetChoices=[
  ["clock",Clock3],["calendar",CalendarDays],["clockCalendar",CalendarClock],["agenda",ListChecks],
  ["game_shelf",Gamepad2],["app_container",LayoutGrid],["photo_wall",Images],["music_visualizer",AudioLines],
] as const;
export type WidgetKind=keyof typeof widgetNames;
export function isWidget(name:string):name is WidgetKind{
  return Object.prototype.hasOwnProperty.call(widgetNames,name);
}
export function monthOnly(card:Card){
  return card.kind==="clock"&&card.id.startsWith("month-");
}
export function calendarSize(card:Card){
  return card.kind==="clock"&&!card.display?.compact&&
    (monthOnly(card)?card.w>=3&&card.h>=4:card.w>=4&&card.h>=6);
}
export function sameWidget(a:Card,b:Card){
  return a.kind===b.kind&&(a.kind!=="clock"||monthOnly(a)===monthOnly(b));
}
export function widgetLabel(card:Card){
  return card.kind==="agenda"?widgetNames.agenda:monthOnly(card)?widgetNames.calendar:
    calendarSize(card)?widgetNames.clockCalendar:widgetNames.clock;
}

// Use the existing revisioned cards so editing, undo and moving to another
// monitor keep working. A calendar-only card uses a persistent id prefix.
export function addWidget(page:DesktopPage,kind:WidgetKind,columns:number,at?:PlacementAnchor,pages:DesktopPage[]=[page]) {
  let next=page;
  const time=page.cards.find(c=>c.kind==="clock"&&!monthOnly(c));
  const month=page.cards.find(monthOnly);
  const todo=page.cards.find(c=>c.kind==="agenda");
  const hasMonth=page.cards.some(calendarSize);
  const combined=kind==="clockCalendar"||kind==="calendarAgenda";
  const near=at??{x:Math.max(0,columns-(kind==="calendarAgenda"?10:5)),y:1,firstRow:0,endRow:11};
  function place(type:Card["kind"]|"month",width:number,height:number,anchor:PlacementAnchor,previous?:Card){
    if(!previous&&next.cards.length>=MAX_CARDS_PER_PAGE)throw new Error("布局已满，先移除一个组件。");
    const id=previous?.id??(type==="month"?"month-":type==="grid"?"collection-":"")+crypto.randomUUID();
    const card:Card={...previous,id,kind:type==="month"?"clock":type,x:0,y:0,w:Math.min(columns,width),h:height};
    if(type==="game_shelf"&&!page.cards.some(c=>c.kind===type)){
      const shelf=pages.find(p=>p.id.startsWith("studio-arcade-"));
      const ids=(shelf??page).cards.flatMap(c=>c.kind==="game"&&!c.group_id&&c.resource_id?[c.resource_id]:[]);
      if(ids.length)card.shortcuts=[...new Set(ids)];
    }
    if(previous?.display?.compact)card.display={...previous.display,compact:false};
    const space=firstScreenVacancy({...next,cards:next.cards.filter(c=>c.id!==id)},card,columns,anchor);
    if(!space)throw new Error("没有足够的空位，先在编辑模式调整一下布局。");
    const saved={...card,...space};
    next=upsertCard(next,saved);
    return saved;
  }
  if(kind==="app_container"){
    place("grid",4,4,near);
    return next;
  }
  if(kind==="game_shelf"||kind==="photo_wall"||kind==="music_visualizer"){
    const {w,h}=widgets[kind];
    place(kind,w,h,near);
    return next;
  }
  let left:Card|undefined;
  if(kind==="clock"&&!time)place("clock",4,2,near);
  if(kind==="calendar"&&!hasMonth)place("month",4,5,near,month);
  if(combined&&!time&&!month){
    // Find one free rectangle for the pair before falling back to separate slots.
    if(!todo&&kind==="calendarAgenda"&&columns>=10){
      const pair:Card={id:"",kind:"clock",x:0,y:0,w:10,h:7};
      const rect=firstScreenVacancy(next,pair,columns,near);
      if(rect&&rect.y+7<=(near.endRow??11))left=place("clock",4,7,rect);
    }
    left??=place("clock",4,7,near);
  }else if(combined&&!time&&month)place("clock",4,2,near);
  else if(combined&&time&&!hasMonth)left=place("clock",4,7,{...near,x:time.x,y:time.y},time);
  if((kind==="agenda"||kind==="calendarAgenda")&&!todo){
    const neighbor=left??month??time;
    place("agenda",6,7,neighbor&&kind==="calendarAgenda"?{...near,x:neighbor.x+neighbor.w,y:neighbor.y}:near);
  }
  return next;
}
