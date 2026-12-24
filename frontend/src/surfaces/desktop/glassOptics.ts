// The Windows wallpaper painter and the two bundled page backgrounds share
// this low-resolution colour field. Only the refractive rim needs fine detail.
export const columns = 120;
export const rows = 68;
export type LensBox = { x:number; y:number; width:number; height:number; radius:number };

export function coverCrop(width:number,height:number,aspect:number) {
  const w=Math.min(width,height*aspect), h=Math.min(height,width/aspect);
  return {x:(width-w)/2,y:(height-h)/2,w,h};
}

// Signed distance to a rounded rectangle with a convex edge profile. Sampling
// along its normal pulls the colour just inside the edge back towards the rim.
export function refract(field:Uint8Array, box:LensBox, viewport:{width:number;height:number}, output:ImageData) {
  const {width:w,height:h,radius}=box;
  const r=Math.min(w/2,h/2,radius);
  const rim=Math.min(Math.max(r*.64,6),w/4,h/4,19);
  const u=columns/viewport.width, v=rows/viewport.height;
  const values=output.data;
  let index=0, luminance=0;
  for(let j=0;j<output.height;j++) {
    const y=(j+.5)*h/output.height-h/2;
    const dy=Math.abs(y)-h/2+r;
    for(let i=0;i<output.width;i++){
      const x=(i+.5)*w/output.width-w/2;
      const dx=Math.abs(x)-w/2+r;
      const ex=Math.max(0,dx), ey=Math.max(0,dy);
      const len=Math.sqrt(ex*ex+ey*ey);
      const depth=r-len-Math.min(0,Math.max(dx,dy));
      const bend=Math.min(1,Math.max(0,1-depth/rim));
      const shift=Math.min(36,rim*2.1)*bend*bend;
      const nx=Math.sign(x)*(len?ex/len:dx>dy?1:0);
      const ny=Math.sign(y)*(len?ey/len:dy>=dx?1:0);
      const px=Math.min(columns-1.001,Math.max(0,(box.x+w/2+x*.96-nx*shift)*u-.5));
      const py=Math.min(rows-1.001,Math.max(0,(box.y+h/2+y*.96-ny*shift)*v-.5));
      const a=Math.floor(px), b=Math.floor(py), fx=px-a, fy=py-b;
      const k=(b*columns+a)*3, l=k+columns*3;
      // A narrow highlight and its inner shadow give the curved edge depth
      // even where the original wallpaper is nearly a single colour.
      const incidence=-.58*nx-.81*ny;
      const caustic=Math.max(0,1-Math.abs(depth-1.9)/1.9);
      const light=bend*(6+incidence*56)+caustic*86-Math.max(0,1-Math.abs(depth-5)/3)*34;
      for(let ch=0;ch<3;ch++){
        const top=field[k+ch]*(1-fx)+field[k+3+ch]*fx;
        const bottom=field[l+ch]*(1-fx)+field[l+3+ch]*fx;
        values[index++]=top*(1-fy)+bottom*fy+light;
      }
      luminance+=values[index-3]*.2126+values[index-2]*.7152+values[index-1]*.0722;
      // Keep the moving wallpaper visible through the middle. Only the
      // refracting rim needs a dense copy of the static colour sample.
      values[index++]=Math.round(42+213*bend);
    }
  }
  return luminance/(output.width*output.height);
}
