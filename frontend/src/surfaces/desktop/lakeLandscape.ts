// Draw the static light, mountains and reflections once per size or palette change.
// Boat movement and ripples are separate elements, so dragging never repaints the sky.
export const lakes = {
  dawn: {
    name: "云霞", sky: ["#9991f5","#ffc0d4","#ffe6c8"], water: ["#ffd9dc","#c7aff6","#9186e6"],
    ridges: ["#eba5b8","#c689c3","#9671c3","#6353a7","#41367c"], light:"#fffad5", reflection:"#fff6bc",
  },
  breeze: {
    name: "晴川", sky: ["#6db8ef","#ace1fa","#fff4d5"], water: ["#d4f9f6","#7acdd7","#5494d3"],
    ridges: ["#96c5d1","#6daac5","#528cb6","#35668e","#244569"], light:"#fffecd", reflection:"#fffad0",
  },
  moon: {
    name: "星夜", sky: ["#292262","#6053b6","#d98fca"], water: ["#a28ed7","#524fa7","#272564"],
    ridges: ["#9366af","#655397","#463579","#302660","#201948"], light:"#fffbed", reflection:"#ede5ff",
  },
};
export type Lake = keyof typeof lakes;

export function drawLake(canvas: HTMLCanvasElement, scene: Lake) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  const palette = lakes[scene];
  const night = scene === "moon";
  const horizon = h * .59;
  const sunX = w * (w < 590 ? .82 : .78), sunY = h * .322;
  let seed = 1567;
  const random = () => ((seed = seed * 16807 % 2147483647) / 2147483647);

  function gradient(y: number, bottom: number, colors: string[]) {
    const fill = ctx.createLinearGradient(0, y, 0, bottom);
    colors.forEach((color, i) => fill.addColorStop(i / (colors.length - 1), color));
    return fill;
  }
  function oval(x: number, y: number, width: number, height: number, color: string) {
    ctx.beginPath();
    ctx.ellipse(x, y, width, height, 0, 0, Math.PI*2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  function glow(x: number, y: number, size: number, color: string) {
    const fill = ctx.createRadialGradient(x, y, 1, x, y, size);
    fill.addColorStop(0, color);
    fill.addColorStop(1, color.slice(0,7)+"00");
    ctx.fillStyle = fill;
    ctx.fillRect(x-size,y-size,size*2,size*2);
  }

  ctx.fillStyle = gradient(0, horizon, palette.sky);
  ctx.fillRect(0, 0, w, h);
  glow(sunX, sunY, h*1.13, night ? "#cbaaff66" : "#fff4cde6");
  glow(sunX, sunY, h*.35, palette.light+"99");
  const radius = Math.min(h*.127,w*.071);
  oval(sunX, sunY, radius, radius, palette.light);
  // Long streaks of high clouds, or stars in the night scene.
  for (let i = 0; i < (night ? 145 : 18); i++) {
    const x = random()*w, y = random()*h*.44;
    if (night) oval(x,y, .35+random()*.7,.8,"#ffffffbd");
    else for(let j=0; j<9; j++) {
      oval(x+random()*110,y+random()*7,6+random()*52,.35+random()*.9,"#ffffff32");
    }
  }
  if (!night) {
    ctx.strokeStyle = palette.ridges[3];
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    for(const [px,py,r] of [[.619,.24,7],[.64,.18,5],[.66,.28,4],[.91,.295,6],[.926,.25,4]]) {
      const x = px*w, y = py*h;
      ctx.beginPath(); ctx.moveTo(x-r,y-2);
      ctx.quadraticCurveTo(x-2,y-2,x,y+1); ctx.quadraticCurveTo(x+2,y-3,x+r,y-4);
      ctx.stroke();
    }
  }
  ctx.fillStyle = gradient(horizon,h,palette.water);
  ctx.fillRect(0,horizon,w,h-horizon);
  // Keep the gap between ridges under the sun. A stepped waterline gives the
  // nearer headlands their own reflections, including their pine silhouettes.
  function ridge(profile: number[], depth: number, edge: number, trees: number) {
    const floor = horizon + h * edge;
    const color = palette.ridges[depth];
    const points: [number,number][] = [];
    const step = Math.max(1,w/980);
    for(let x = 0; x < w+step; x+=step) {
      const t = Math.min(1,x/w)*(profile.length-1), i = Math.floor(t);
      const height = profile[i] + ((profile[i+1]??profile[i])-profile[i])*(t-i);
      const noise = Math.sin(t*11)*1.6 + Math.sin(t*32)*.7 + random()*1.5;
      points.push([x, floor - height*h + noise]);
    }
    const outline = new Path2D(), forest = new Path2D();
    outline.moveTo(0,floor);
    for(const [x,y] of points) {
      outline.lineTo(x,Math.min(floor,y));
      if (!trees || y > floor-3 || random() > .6) continue;
      const size = (.14+random()**3)*trees;
      for(let j=0;j<3;j++) {
        const sy = y-size*j*.23, half = size*(.16-j*.028);
        forest.moveTo(x-half,sy+2); forest.lineTo(x,sy-size*.49); forest.lineTo(x+half,sy+2); forest.closePath();
      }
    }
    outline.lineTo(w,floor);
    outline.closePath();
    outline.addPath(forest);
    ctx.fillStyle = gradient(floor-h*.32,floor,[color,color,palette.ridges[Math.max(0,depth-1)]]);
    ctx.fill(outline);
    ctx.save(); ctx.translate(0,floor); ctx.scale(1,-.56); ctx.translate(0,-floor);
    ctx.fillStyle=color+"52";ctx.fill(outline);ctx.restore();
  }
  ridge([.2,.3,.2,.1,.2,.23,.09,.24,.32,.18,.24,.13,.06,.115,.24,.15,.19],0,0,0);
  ridge([.1,.14,.2,.12,.21,.17,.21,.13,.20,.24,.105,.074,.016,.044,.08,.23,.33],1,.018,0);
  ridge([.1,.13,.25,.1,.3,.17,.15,.26,.12,.09,.053,.022,-.01,-.02,.052,.135,.175],2,.042,4);
  ridge([.03,.09,.2,.14,.3,.12,.1,.175,.07,.047,.019,-.02,-.01,-.02,-.01,.062,.12],3,.075,10);
  ridge([.05,.04,.08,.05,.1,.12,.06,.03,-.04,-.01,-.01,-.01,-.01,-.01,-.03,.022,.081],4,.13,h*.129);

  ctx.save();
  ctx.beginPath();ctx.rect(0,horizon,w,h-horizon);ctx.clip();
  glow(sunX,horizon+h*.1,h*.44,palette.reflection+"94");
  for(let i=0;i<680;i++){
    const reach = random();
    const bright = i<190;
    const x = bright ? sunX + (random()-.5)*(random()+.25)*(58+reach*90) : w*random();
    const y = horizon + (bright ? .05+reach*.36 : reach*.41)*h;
    const color = bright ? palette.light : random()>.4 ? "#ffffff" : palette.ridges[3];
    oval(x,y,random()*(bright?10:21)+1,.2+random()*.51, color+(bright?"ae":"43"));
  }
  ctx.restore();
}
