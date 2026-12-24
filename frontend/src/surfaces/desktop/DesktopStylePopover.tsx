import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import MinuteClock from "./MinuteClock";
import {GlassLens,useGlassSurface} from "./LiquidGlass";
import { Check, Droplets, Layers, Palette, RotateCcw, X } from "lucide-react";
import { appearanceStyle, defaultAppearance, finishes, pageBackdrops, type Appearance, type PageBackdrop } from "./desktopAppearance";
import "./desktopStylePopover.css";

type Props = { value: Appearance; onChange: (value: Appearance) => void; disabled?: boolean; backgroundPage?: string; presetGap?: number };

function MaterialSample({value,backgroundPage}:Pick<Props,"value"|"backgroundPage">){
  const liquid=value.material!=="frosted";
  const background=(backgroundPage && value.backgrounds[backgroundPage]) || (value.mode==="dark"||value.mode==="airy"?"night":"daylight");
  const url=pageBackdrops[background].url;
  const demo=useGlassSurface<HTMLDivElement>(liquid,value.motion,url);
  return <div ref={demo} className="dw-material-demo" aria-hidden="true" data-appearance={value.mode}
    data-material={liquid?"liquid":"frosted"} data-motion={value.motion}
    style={{...appearanceStyle(value),backgroundImage:"url("+url+")"}}>
    <div className="dw-material-sample dw-sample-time"><GlassLens/><MinuteClock visible/></div>
    {value.tiles&&<div className="dw-material-sample dw-sample-icon"><GlassLens/><img alt="" src="/favicon.png"/></div>}
  </div>;
}

export function AppearanceControls({ value, onChange, backgroundPage, presetGap = 6 }: Props) {
  function changeBackdrop(choice?: PageBackdrop) {
    if (!backgroundPage) return;
    const backgrounds = { ...value.backgrounds };
    if (choice) backgrounds[backgroundPage] = choice;
    else delete backgrounds[backgroundPage];
    onChange({ ...value, backgrounds });
  }
  return <>
    <div role="group" className="dw-material-choice" data-motion={value.motion} aria-label="桌面材质">
      {([["liquid","液态玻璃",Droplets],["frosted","磨砂玻璃",Layers]] as const).map(([material,label,Icon])=>
        <button key={material} type="button" aria-pressed={(value.material??"liquid")===material}
          onClick={()=>onChange({...value,material})}><Icon size={15}/>{label}</button>)}
    </div>
    <MaterialSample value={value} backgroundPage={backgroundPage}/>
    <div className="dw-finishes" role="group" aria-label="玻璃配色">
      {finishes.map(finish => (
        <button key={finish.id} type="button" aria-pressed={value.mode === finish.id}
          style={{ "--sample": finish.tint } as CSSProperties}
          onClick={() => onChange({ ...value, mode: finish.id, strength: finish.strength,
            ...(finish.id === "airy" && { tiles: false }) })}>
          <span data-tone={finish.id}>
            {value.mode === finish.id && <Check size={15} aria-hidden="true"/>}
          </span>
          {finish.name}
        </button>
      ))}
    </div>
    <div className="dw-style-sliders">
      <label>
        玻璃浓度
        <input type="range" min="48" max="100" step="1" aria-label="玻璃浓度" value={value.strength}
          onChange={e => onChange({ ...value, strength: e.target.valueAsNumber })}/>
        <output>{value.strength}%</output>
      </label>
      <label>
        圆角
        <input type="range" min="6" max="30" aria-label="圆角" value={value.radius}
          onChange={e => onChange({ ...value, radius: e.target.valueAsNumber })}/>
        <output>{value.radius}px</output>
      </label>
      <label>
        格子间距
        <input type="range" min="2" max="18" aria-label="格子间距" value={value.gap ?? presetGap}
          onChange={e => onChange({ ...value, gap: e.target.valueAsNumber })}/>
        <output>{value.gap ? value.gap + "px" : "默认"}</output>
      </label>
      <label>
        名称字号
        <input type="range" min="10" max="14" step="1" aria-label="名称字号" disabled={!value.labels} value={value.labelSize ?? 12}
          onChange={e => onChange({ ...value, labelSize: e.target.valueAsNumber })}/>
        <output>{value.labelSize ?? 12}px</output>
      </label>
    </div>
    <div className="dw-clock-faces" role="group" aria-label="时钟字体">
      <span>时钟字体</span>
      {([["regular","标准"],["light","纤细"],["digital","等宽"]] as const).map(([face,label]) =>
        <button key={face} type="button" aria-pressed={(value.clockFace ?? "regular") === face}
          onClick={() => onChange({...value,clockFace:face})}>{label}</button>)}
    </div>
    <div className="dw-style-checks">
      {([["tiles", "图标底板"], ["labels", "显示名称"], ["motion", "动态光效"]] as const).map(([id,name]) =>
        <label key={id}>{name}<input type="checkbox" checked={value[id]}
          onChange={event => onChange({ ...value, [id]: event.target.checked })}/></label>
      )}
    </div>
    {backgroundPage && <fieldset className="dw-backdrop-options">
      <legend>组件底图</legend>
      <button type="button" aria-pressed={!value.backgrounds[backgroundPage]} onClick={()=>changeBackdrop()}>默认</button>
      {(Object.keys(pageBackdrops) as PageBackdrop[]).map(choice=>
        <button type="button" key={choice} aria-pressed={value.backgrounds[backgroundPage] === choice} onClick={()=>changeBackdrop(choice)}>
          <span data-wall={choice}/>{pageBackdrops[choice].name}
        </button>
      )}
    </fieldset>}
    <button type="button" className="dw-style-reset" onClick={() => onChange({...defaultAppearance, icons:value.icons, backgrounds:value.backgrounds})}>
      <RotateCcw size={13} aria-hidden="true"/>恢复默认样式
    </button>
  </>;
}

export function DesktopStylePopover({ value, onChange, disabled, backgroundPage }: Props) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  function close() {
    setHost(null);
    button.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const content = panel.current;
    const anchor = button.current;
    if (!host || !content || !anchor) return;
    const align = () => {
      const rect = anchor.getBoundingClientRect();
      const x = rect.left + rect.width / 2 - content.offsetWidth / 2;
      const y = rect.top > innerHeight / 2 ? rect.top - content.offsetHeight - 10 : rect.bottom + 10;
      content.style.left = Math.max(8,Math.min(innerWidth-content.offsetWidth-8,x)) + "px";
      content.style.top = Math.max(8,Math.min(innerHeight-content.offsetHeight-8,y)) + "px";
    };
    align();
    const measure = new ResizeObserver(align);
    measure.observe(content);
    measure.observe(anchor.parentElement!);
    window.addEventListener("resize",align);
    content.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({preventScroll:true});
    return () => { measure.disconnect(); window.removeEventListener("resize",align); };
  }, [host]);

  useEffect(() => {
    if (!host) return;
    const outside = (event: Event) => {
      if (!panel.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) setHost(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
      }
    };
    const dismiss = () => setHost(null);
    window.addEventListener("keydown",escape,true);
    window.addEventListener("blur",dismiss);
    document.addEventListener("pointerdown",outside,true);
    document.addEventListener("focusin",outside);
    document.addEventListener("desktop:close-style",dismiss);
    return () => {
      window.removeEventListener("keydown",escape,true);
      window.removeEventListener("blur",dismiss);
      document.removeEventListener("pointerdown",outside,true);
      document.removeEventListener("focusin",outside);
      document.removeEventListener("desktop:close-style",dismiss);
    };
  }, [host]);

  return <>
    <button type="button" className="dw-style-button" ref={button} aria-label="桌面样式" title="桌面样式"
      aria-haspopup="dialog" aria-expanded={!!host} aria-controls={host ? id : undefined} disabled={disabled}
      onClick={event => setHost(host ? null : event.currentTarget.closest<HTMLElement>(".dw-workbench"))}>
      <Palette size={16} aria-hidden="true"/><span>样式</span>
    </button>
    {host && createPortal(<div className="dw-style-panel dw-context" role="dialog" aria-label="桌面样式" data-desktop-region=""
      id={id} ref={panel} onContextMenu={event => event.preventDefault()}>
      <header><strong>桌面样式</strong><button type="button" aria-label="收起桌面样式" onClick={close}><X size={16}/></button></header>
      <AppearanceControls value={value} onChange={onChange} backgroundPage={backgroundPage}
        presetGap={host.dataset.density === "compact" ? 5 : 6}/>
    </div>, host)}
  </>;
}
