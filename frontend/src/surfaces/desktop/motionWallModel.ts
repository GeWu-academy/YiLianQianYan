import type {PageBackdrop} from "./desktopAppearance";

export const colors = {ice:"潮汐蓝",lilac:"暮光紫",sunset:"琥珀橙"} as const;
export type Colorway=keyof typeof colors;
export type WallMode="scene"|"system"|"flow";
export interface WallPreference {mode:WallMode;color:Colorway;paused:boolean}

export function motionWallKey(scope:string,page:string) {
  return "yilian.desktop.motion-wall."+JSON.stringify([scope,page]);
}

export function readWall(raw:string|null,page?:string):WallPreference {
  const defaultMode=page?.startsWith("studio-music-")?"flow":"system";
  const fallback:WallPreference={mode:defaultMode,color:"ice",paused:false};
  if(!raw)return fallback;
  try {
    const data=JSON.parse(raw);
    return {
      mode:data?.mode==="scene"||data?.mode==="system"||data?.mode==="flow"?data.mode:defaultMode,
      color:data?.color==="lilac"||data?.color==="sunset"?data.color:"ice",
      paused:data?.paused===true,
    };
  } catch {return fallback;}
}

export type WallState={
  follow:boolean;animated:boolean;playing:boolean;color:Colorway;backdrop?:PageBackdrop;
};
export function wallState(page:string|undefined,pref:WallPreference,backdrop:PageBackdrop|undefined,canAnimate:boolean):WallState {
  // The Windows home page is never covered by a scene preference.
  const animated=!!page&&pref.mode==="flow";
  return {
    follow:!!page&&pref.mode==="system",
    animated,playing:animated&&canAnimate&&!pref.paused,
    color:pref.color,backdrop:page&&pref.mode==="scene"?backdrop??"halo":undefined,
  };
}
export function motionLimit(visible:boolean,motion:boolean,lowMemory:boolean,reduced:boolean,onBattery:boolean) {
  if(!motion)return "已关闭桌面动态光效";
  if(lowMemory)return "内存紧张，自动暂停";
  if(reduced)return "系统已开启减少动画";
  if(onBattery)return "电量较低，自动暂停";
  if(!visible)return "页面隐藏，自动暂停";
  return "";
}
