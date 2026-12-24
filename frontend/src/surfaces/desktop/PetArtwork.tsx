import {useEffect,useRef,useState} from "react";
import {sourceBox} from "./petShape";
import type {PetPose} from "./petPreferences";

type Props={src:string;pose:PetPose;clip?:string;onLoad?:()=>void;onError?:()=>void};

// drawImage(img) only yields the first frame of animated WebP. Decode the
// actual animation on the same canvas that supplies the click silhouette.
export default function PetArtwork({src,pose,clip,onLoad,onError}:Props){
  const display=useRef<HTMLCanvasElement>(null);
  const [image,setImage]=useState<HTMLImageElement>();
  const callbacks=useRef({onLoad,onError});
  callbacks.current={onLoad,onError};
  useEffect(()=>{
    const canvas=display.current;
    if(!canvas||!image)return;
    const ctx=canvas.getContext("2d");
    if(!ctx)return;
    let alive=true,clock=0;
    let decoder:ImageDecoder|undefined;
    let current:VideoFrame|undefined;
    const paint=()=>{
      const ratio=Math.min(2,window.devicePixelRatio);
      const width=Math.round(canvas.clientWidth*ratio),height=Math.round(canvas.clientHeight*ratio);
      if(!width||!height)return;
      if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
      const box=sourceBox(image.naturalWidth,image.naturalHeight,pose,width,height);
      ctx.clearRect(0,0,width,height);
      ctx.drawImage(current??image,0,0,image.naturalWidth,box.cropHeight,box.x,box.y,box.width,box.height);
      canvas.dataset.painted="true";
    };
    async function animate(){
      const bytes=await (await fetch(image!.src)).arrayBuffer();
      if(!alive)return;
      decoder=new ImageDecoder({data:bytes,type:"image/webp"});
      await decoder.tracks.ready;
      const track=decoder.tracks.selectedTrack;
      if(!track||track.frameCount<2)return;
      let index=0;
      const next=async()=>{
        if(!alive||!decoder)return;
        if(document.hidden){clock=window.setTimeout(run,400);return;}
        const result=await decoder.decode({frameIndex:index});
        if(!alive){result.image.close();return;}
        current?.close();
        current=result.image;
        paint();
        index=(index+1)%track.frameCount;
        if(index||track.repetitionCount!==0)clock=window.setTimeout(run,Math.max(24,(current.duration??64000)/1000));
      };
      const run=()=>void next().catch(()=>{if(alive)paint();});
      run();
    }
    const observer=new ResizeObserver(paint);
    observer.observe(canvas);
    paint();
    if(clip&&src.endsWith(".webp")&&!src.endsWith("still.webp")&&typeof ImageDecoder!=="undefined")void animate().catch(()=>{if(alive)paint();});
    return ()=>{alive=false;observer.disconnect();clearTimeout(clock);current?.close();decoder?.close();};
  },[src,image,clip,pose]);

  return <>
    <img className="pet-image-source" src={src} data-pet-clip={clip} alt="" draggable={false}
      onLoad={event=>{setImage(event.currentTarget);callbacks.current.onLoad?.();}}
      onError={()=>callbacks.current.onError?.()}/>
    <canvas ref={display} className="pet-artwork" aria-hidden="true"/>
  </>;
}
