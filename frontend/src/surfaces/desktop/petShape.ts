import {poseRatio,type PetPose} from "./petPreferences";

export type PetRun = [number,number,number];
export const alphaThreshold=12;

// One span per uninterrupted row segment. Gaps (for example, a raised
// arm away from the body) must remain holes in the native region.
export function silhouette(rgba:Uint8ClampedArray,width:number,height:number) {
  const runs:PetRun[]=[];
  for(let y=0;y<height;y++){
    let start=-1;
    for(let x=0;x<=width;x++){
      const solid=x<width&&rgba[(y*width+x)*4+3]>=alphaThreshold;
      if(solid&&start<0)start=x;
      if(!solid&&start>=0){runs.push([y,start,x]);start=-1;}
    }
  }
  return runs;
}

export function trimFrame(rgba:Uint8ClampedArray,width:number,height:number) {
  let left=width,top=height,right=0,bottom=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    if(rgba[(y*width+x)*4+3]<alphaThreshold)continue;
    left=Math.min(left,x);
    top=Math.min(top,y);
    right=Math.max(right,x+1);
    bottom=y+1;
  }
  if(right<=left||bottom<=top)throw new Error("图片是全透明的，请换一张立绘。");
  return {left,top,width:right-left,height:bottom-top};
}

// Decode and store only the visible part of a local raster. This deliberately
// never stores an executable model, file path, EXIF metadata or original file.
export async function prepareIllustration(file:File){
  if(!["image/png","image/webp","image/jpeg"].includes(file.type))throw new Error("请选择 PNG、WebP 或 JPEG 图片。");
  const image=await createImageBitmap(file);
  try{
    const scale=Math.min(1,1280/Math.max(image.width,image.height));
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(image.width*scale));
    canvas.height=Math.max(1,Math.round(image.height*scale));
    const ctx=canvas.getContext("2d")!;
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
    const box=trimFrame(pixels.data,canvas.width,canvas.height);
    const visible=ctx.getImageData(box.left,box.top,box.width,box.height);
    const transparent=visible.data.some((v,i)=>i%4===3&&v<alphaThreshold);
    canvas.width=box.width;
    canvas.height=box.height;
    ctx.putImageData(visible,0,0);
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("保存图片失败")),"image/png"));
    return {blob,transparent};
  }finally{image.close();}
}

export function sourceBox(width:number,height:number,pose:PetPose,viewportWidth:number,viewportHeight:number){
  const cropHeight=height*poseRatio[pose];
  const scale=Math.min(viewportWidth/width,viewportHeight/cropHeight);
  const w=width*scale,h=cropHeight*scale;
  return {x:(viewportWidth-w)/2,y:(viewportHeight-h)/2,width:w,height:h,cropHeight};
}
