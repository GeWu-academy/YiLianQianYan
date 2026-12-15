import type {SoftwareDesktops,SoftwareSession} from "../../api/software";

export function quickDestination(list:SoftwareDesktops,mode:string,last:string|null){
  const home=list.choices.find(item=>item.host);
  const current=list.choices.find(item=>item.selected);
  // A hidden window may have no Task View entry. Never infer a specific
  // destination when multiple desktops are available.
  if(list.isolated || !home)return;
  if(mode==="virtual" || (current && !current.host))return home.selected?undefined:home.id;
  const options=list.choices.filter(item=>!item.host);
  return options.find(item=>item.id===last)?.id ?? (options.length===1?options[0].id:undefined);
}

export function moveLabel(window:SoftwareSession["window"]){
  if(window.mode==="isolated")return "进入隔离桌面";
  if(window.mode==="virtual")return "移回主桌面";
  return !window.visible || window.minimized ? "恢复并移入虚拟桌面" : "移到其他桌面";
}

export type LaunchRoute="auto"|"host"|"away"|"isolated";
export function chooseRoute(route:LaunchRoute,app:{adapter:string;executable:string}):Exclude<LaunchRoute,"auto">{
 if(route!=="auto")return route;
 if(app.adapter==="wechat")return "host";
 return /(?:^|[\\/])(notepad|mspaint|wordpad)\.exe$/i.test(app.executable)?"isolated":"host";
}
