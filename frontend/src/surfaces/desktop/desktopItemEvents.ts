import type { Card } from "./desktopWorkbenchApi";
import type { Point } from "./WorkbenchMenu";
import { isShortcut } from "./workbenchGrid";

export type ItemDialog =
  | { kind:"iconEditor"; pageId:string; id:string; slot?:string; from?:Point }
  | { kind:"icon"; pageId:string; id:string; slot?:string; point:Point }
  | { kind:"cardSettings"; pageId:string; id:string; point:Point }
  | { kind:"gridContents"; pageId:string; id:string }
  | { kind:"card"; card:Card; pageId:string };

function targetAt(target:EventTarget) {
  const el=target as Element;
  const card=el.closest<HTMLElement>(".dw-card[data-card]");
  const slot=el.closest<HTMLElement>("[data-slot-id]")?.dataset.slotId;
  if (!card) return;
  return {id:card.dataset.card!,element:card,slot,
    icon:!!slot || card.dataset.kind==="application" || card.dataset.kind==="game"};
}

export function desktopItemEvents({pageId,busy,editing,dialog,menu,closeMenu,openMenu,setDialog,begin,loadShortcuts}:{
  pageId?:string; busy:boolean; editing:boolean; dialog?:string; menu:boolean;
  closeMenu:()=>void; openMenu:(point:Point)=>void; setDialog:(next:ItemDialog|null)=>void;
  begin:(target:ItemDialog)=>Promise<void>;loadShortcuts:()=>void;
}) {
  function editIcon(id:string,slot?:string,click?:React.MouseEvent){
    if (!pageId || busy) return;
    const from=click?.detail ? {x:click.clientX,y:click.clientY} : undefined;
    const target:ItemDialog={kind:"iconEditor",pageId,id,slot,from};
    closeMenu();
    if (editing) setDialog(target);
    else {setDialog(null); void begin(target);}
  }
  function configure(card:Card,slot?:string,click?:React.MouseEvent){
    if (!pageId) return;
    if (slot || isShortcut(card.kind)) return editIcon(card.id,slot,click);
    if (card.kind==="grid") {
      loadShortcuts();
      setDialog({kind:"gridContents",pageId,id:card.id});
    } else setDialog({kind:"card",card,pageId});
  }
  return {editIcon,configure,bindings:{
    onKeyDownCapture(event:React.KeyboardEvent){
      if (event.key!=="F2" || dialog || menu || busy) return;
      const target=targetAt(event.target);
      if (!target?.icon) return;
      event.preventDefault();
      editIcon(target.id,target.slot);
    },
    onContextMenuCapture(event:React.MouseEvent){
      if (!pageId || busy || (dialog && dialog!=="cardSettings" && dialog!=="icon")) return;
      const target=targetAt(event.target);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      const {id,slot,element,icon}=target;
      const rect=element.getBoundingClientRect();
      const point=event.clientX||event.clientY ? {x:event.clientX,y:event.clientY} : {x:rect.left+12,y:rect.top+12};
      if (icon) setDialog({kind:"icon",pageId,id,slot,point});
      else if (editing) setDialog({kind:"cardSettings",pageId,id,point});
      else openMenu(point);
    }
  }};
}
