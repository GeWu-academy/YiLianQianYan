import type {Card,DesktopPage} from "./desktopWorkbenchApi";
import {DESKTOP_COLUMNS,firstVacancy,MAX_CARDS_PER_PAGE} from "./workbenchGrid";

export function inShelf(card:Card){
  return card.kind==="game"&&!card.group_id&&!!card.resource_id;
}

// A standalone shelf owns an ordered list of shortcut IDs. Project just
// those entries for the shared poster UI, never the host page's game icons.
export function shelfEntries(shelf:Card):Card[]{
  return (shelf.shortcuts??[]).map((id,x)=>({
    id,kind:"game",resource_id:id,x,y:0,w:1,h:1,
  }));
}
export function replaceGames(page:DesktopPage,ids:string[]){
  const saved=page.cards.filter(inShelf);
  const next={...page,cards:page.cards.filter(c=>!inShelf(c)||ids.includes(c.resource_id!))};
  const added=new Set(saved.map(c=>c.resource_id));
  for(const id of ids){
    if(added.has(id))continue;
    if(next.cards.length>=MAX_CARDS_PER_PAGE)throw new Error("这页已满，请减少选择。");
    const card:Card={id:crypto.randomUUID(),kind:"game",resource_id:id,x:0,y:0,w:3,h:4};
    const place=firstVacancy(next,card,DESKTOP_COLUMNS,{x:1,y:2});
    if(!place)throw new Error("画布空间不足，请减少选择。");
    next.cards.push({...card,...place});
    added.add(id);
  }
  return next;
}
export function switchGame(page:DesktopPage,id:string,step:number){
  const games=page.cards.filter(inShelf);
  const target=games[games.findIndex(g=>g.id===id)+step];
  if(!target)return page;
  const cards=[...page.cards];
  const a=cards.findIndex(c=>c.id===id),b=cards.indexOf(target);
  if(a===-1)return page;
  [cards[a],cards[b]]=[cards[b],cards[a]];
  return {...page,cards};
}
