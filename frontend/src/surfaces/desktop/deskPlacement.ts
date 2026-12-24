import type {DesktopPage} from "./desktopWorkbenchApi";
import {columns as sampleW,rows as sampleH} from "./glassOptics";
import {desktopTracks,DESKTOP_COLUMNS,DESKTOP_ROWS} from "./workbenchGrid";
import {sceneForPage} from "./sceneLayout";

export type Side="left"|"right";
export type Area={x:number;y:number;width:number;height:number};
export type DeskGeometry={width:number;height:number;gap:number;icons:Area[]};

// Compare local edge density in two possible placements. Only the existing
// 120x68 wallpaper palette is used. It never includes any application window.
function complexity(box:Area,field:Uint8Array,screen:DeskGeometry){
  if(field.length!==sampleW*sampleH*3)return 0;
  const x0=Math.max(1,Math.floor(box.x/screen.width*sampleW));
  const x1=Math.min(sampleW,Math.ceil((box.x+box.width)/screen.width*sampleW));
  const y0=Math.max(1,Math.floor(box.y/screen.height*sampleH));
  const y1=Math.min(sampleH,Math.ceil((box.y+box.height)/screen.height*sampleH));
  let sum=0;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
    const i=3*(y*sampleW+x);
    for(let c=i;c<i+3;c++)sum+=Math.abs(field[c]-field[c-3])+Math.abs(field[c]-field[c-3*sampleW]);
  }
  return sum/Math.max(1,(x1-x0)*(y1-y0)*6);
}

function overlap(a:Area,b:Area){
  return Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*
    Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
}
export function preferredSide(screen:DeskGeometry,field?:Uint8Array,span=10):Side{
  const {width,height,icons}=screen;
  const t=desktopTracks(width-24,height-22,screen.gap);
  const size=t.cell+t.gap;
  const left=(width-(DESKTOP_COLUMNS*size-t.gap))/2;
  const top=(height-(DESKTOP_ROWS*size-t.gap))/2;
  function score(side:Side){
    const box={x:left+size*(side==="left"?1:DESKTOP_COLUMNS-1-span),y:top+size,
      width:size*span-t.gap,height:size*8-t.gap};
    const cover=icons.reduce((sum,icon)=>sum+overlap(box,icon),0);
    return (cover?512+cover:0)+(field?complexity(box,field,screen):0)+(side==="left"?1.25:0);
  }
  return score("left")<score("right")?"left":"right";
}

export function positionPreset(page:DesktopPage,side:Side){
  const kind=sceneForPage(page)?.id;
  if(side==="right"||page.groups.length||page.cover_id)return page;
  const original=kind==="focus"?[[15,2,6,6]]:kind==="routine"?[[11,1,4,7],[15,1,6,7],[13,8,6,1]]:[];
  if(!original.length||page.cards.length!==original.length||!page.cards.every((c,i)=>
    c.id===page.id+"-"+c.kind&&!c.display?.offset_x&&!c.display?.offset_y&&
    [c.x,c.y,c.w,c.h].every((v,k)=>v===original[i][k])))return page;
  // Translate the whole composition so neither the calendar nor the dock is reversed.
  return {...page,cards:page.cards.map(c=>({...c,x:c.x-original[0][0]+1}))};
}

// Placement may change with icon occupancy. The palette belongs to the
// whole monitor, so moving a card or choosing a different side cannot flip it.
export function glassTone(field:Uint8Array|undefined){
  if(field?.length!==sampleW*sampleH*3)return undefined;
  let sum=0,count=0;
  for(let y=7;y<sampleH-7;y++)for(let x=6;x<sampleW-6;x++){
    const i=3*(y*sampleW+x);
    sum+=field[i]*.2126+field[i+1]*.7152+field[i+2]*.0722;
    count++;
  }
  return sum/count<143?"night":"daylight";
}
