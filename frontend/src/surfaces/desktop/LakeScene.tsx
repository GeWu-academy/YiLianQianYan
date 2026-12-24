import { useEffect, useRef, useState } from "react";
import { Moon, Sun, Sunset } from "lucide-react";
import { useTheme } from "../../theme";
import { drawLake, lakes, type Lake } from "./lakeLandscape";

const choices = [["dawn",Sunset],["breeze",Sun],["moon",Moon]] as const;
const sceneKey = "yilian.desktop.lake";
const clamp = (x: number) => Math.min(93, Math.max(62, x));

export default function LakeScene({ inspire }: { inspire: () => void }) {
  const { resolvedScheme } = useTheme();
  const [choice, setChoice] = useState(() => choices.find(([id]) => id === localStorage.getItem(sceneKey))?.[0]);
  const scene: Lake = choice ?? (resolvedScheme === "dark" ? "moon" : "dawn");
  const canvas = useRef<HTMLCanvasElement>(null);
  const [position, setPosition] = useState(74);
  const [moving, setMoving] = useState(false);
  const origin = useRef<number>();
  const dragged = useRef(false);
  useEffect(() => {
    const node = canvas.current!;
    const resize = new ResizeObserver(() => drawLake(node, scene));
    resize.observe(node);
    return () => resize.disconnect();
  }, [scene]);
  const choose = (id: Lake) => {
    setChoice(id);
    localStorage.setItem(sceneKey,id);
  };
  return <>
    <canvas className="lake-sky" ref={canvas} aria-hidden="true"/>
    <div className="lake-wash" aria-hidden="true"/>
    <button type="button" className="lake-boat" title="点纸船找灵感，拖动或按左右键让它航行"
      aria-label="纸船，点击找灵感，左右键移动" style={{ left: position+"%" }}
      data-moving={moving}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        origin.current = e.clientX;
        dragged.current = false;
      }}
      onPointerMove={e => {
        if (origin.current === undefined || Math.abs(e.clientX-origin.current)<4 && !dragged.current) return;
        const rect = canvas.current!.getBoundingClientRect();
        dragged.current = true;
        setMoving(true);
        setPosition(clamp(100*(e.clientX-rect.left)/rect.width));
      }}
      onLostPointerCapture={() => { origin.current=undefined; setMoving(false); }}
      onKeyDown={e => {
        if(e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          setPosition(x=>clamp(x+(e.key==="ArrowRight"?4:-4)));
        }
      }}
      onClick={e => { if (e.detail===0 || !dragged.current) inspire(); }}>
      <svg viewBox="0 0 140 100" aria-hidden="true">
        <ellipse cx="70" cy="85" rx="47" ry="3.3" fill="#543d9a" opacity=".44"/>
        <path d="M21 86h100m-77 6h69m-60 4h36M12 90h22" stroke="#fff" opacity=".8" strokeLinecap="round"/>
        <path d="m19 58 48-53 32 48-38 23Z" fill="#fff9ef"/>
        <path d="m67 5 32 48-32 19Z" fill="#d4b8ff"/>
        <path d="m67 5-4 51-35 3Z" fill="#fff"/>
        <path d="m6 45 58 19 70-26-25 44-64 2Z" fill="#a28af8"/>
        <path d="m6 45 58 19-19 20Z" fill="#ffe2ef"/>
        <path d="m134 38-25 44-64 2Z" fill="#fff9fa"/>
        <path d="m6 45 58 19 70-26-70 31Z" fill="#fff"/>
        <path d="m45 84 64-2 8-15Z" fill="#e4d5ff"/>
      </svg>
    </button>
    <div className="lake-choices" role="group" aria-label="桌面风景">
      {choices.map(([id,Icon])=><button key={id} type="button" aria-label={lakes[id].name}
        aria-pressed={scene===id} title={lakes[id].name} onClick={()=>choose(id)}><Icon size={16}/></button>)}
    </div>
  </>;
}
