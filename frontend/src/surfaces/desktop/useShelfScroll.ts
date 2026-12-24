import {useCallback,useLayoutEffect,useRef,useState,type KeyboardEvent} from "react";

export function useShelfScroll(count:number,motion:boolean) {
  const ref=useRef<HTMLDivElement>(null);
  const [range,setRange]=useState({first:0,last:0,prev:false,next:false});
  const smooth=()=>motion&&!matchMedia("(prefers-reduced-motion: reduce)").matches;
  useLayoutEffect(()=>{
    const line=ref.current;
    if(!line)return;
    let target=line.scrollLeft;
    let frame=0;
    const max=()=>Math.max(0,line.scrollWidth-line.clientWidth);
    function measure(){
      if(!line)return;
      const card=line.querySelector("article");
      if(!card)return;
      const stride=card.offsetWidth+parseFloat(getComputedStyle(line).columnGap);
      const first=Math.min(count,1+Math.floor((line.scrollLeft+2)/stride));
      const last=Math.min(count,Math.max(first,Math.round((line.scrollLeft+line.clientWidth)/stride)));
      const prev=line.scrollLeft>2,next=line.scrollLeft+2<max();
      setRange(old=>old.first===first&&old.last===last&&old.prev===prev&&old.next===next?old:{first,last,prev,next});
    }
    function stop(){cancelAnimationFrame(frame);frame=0;}
    function glide(){
      const diff=target-line!.scrollLeft;
      if(Math.abs(diff)<1.5){line!.scrollLeft=target;frame=0;return;}
      line!.scrollLeft+=diff*.24;
      frame=requestAnimationFrame(glide);
    }
    const wheel=(event:WheelEvent)=>{
      if(event.ctrlKey||event.metaKey||!max()||Math.abs(event.deltaX)>=Math.abs(event.deltaY))return;
      event.preventDefault();event.stopPropagation();
      const unit=event.deltaMode===1?34:event.deltaMode===2?line.clientWidth:1;
      const delta=event.deltaY*unit;
      target=Math.max(0,Math.min(max(),(frame?target:line.scrollLeft)+delta));
      if(!motion||matchMedia("(prefers-reduced-motion: reduce)").matches){stop();line.scrollLeft=target;}
      else if(!frame)frame=requestAnimationFrame(glide);
    };
    const observer=new ResizeObserver(()=>{stop();measure();});
    observer.observe(line);
    const first=line.querySelector("article");
    if(first)observer.observe(first);
    line.addEventListener("scroll",measure,{passive:true});
    line.addEventListener("wheel",wheel,{passive:false});
    line.addEventListener("pointerdown",stop);
    line.addEventListener("shelf-jump",stop);
    measure();
    return ()=>{stop();observer.disconnect();line.removeEventListener("scroll",measure);line.removeEventListener("wheel",wheel);
      line.removeEventListener("pointerdown",stop);line.removeEventListener("shelf-jump",stop);};
  },[count,motion]);
  function move(direction:number){
    const line=ref.current;
    const card=line?.querySelector("article");
    if(!line||!card)return;
    line.dispatchEvent(new Event("shelf-jump"));
    const stride=card.offsetWidth+parseFloat(getComputedStyle(line).columnGap);
    line.scrollBy({left:direction*stride*Math.max(1,Math.floor((line.clientWidth+10)/stride)),behavior:smooth()?"smooth":"instant"});
  }
  const reveal=useCallback((id?:string)=>{
    const line=ref.current;
    if(!line)return;
    line.dispatchEvent(new Event("shelf-jump"));
    const card=id&&Array.from(line.querySelectorAll<HTMLElement>("article")).find(el=>el.dataset.id===id);
    if(!card){line.scrollLeft=0;return;}
    const box=card.getBoundingClientRect(),view=line.getBoundingClientRect();
    if(box.left<view.left+1)line.scrollLeft+=box.left-view.left-3;
    if(box.right>view.right-1)line.scrollLeft+=box.right-view.right+3;
  },[]);
  function keys(event:KeyboardEvent<HTMLDivElement>){
    if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)||event.altKey||event.ctrlKey)return;
    const deck=event.currentTarget;
    const item=(event.target as HTMLElement).closest("article");
    if(!item)return;
    event.preventDefault();event.stopPropagation();
    const cards=Array.from(deck.querySelectorAll("article"));
    const next=event.key==="Home"?0:event.key==="End"?cards.length-1:cards.indexOf(item)+(event.key==="ArrowLeft"?-1:1);
    const dest=cards[next];
    if(!dest)return;
    dest.querySelector<HTMLButtonElement>("button:enabled")?.focus({preventScroll:true});
    reveal(dest.dataset.id);
  }
  return {ref,range,move,keys,reveal};
}
