import {it,expect} from "vitest";
import {quickDestination,moveLabel} from "./desktopMove";
import type {SoftwareSession} from "../../api/software";
const host={id:"home",host:true,selected:false};
const away={id:"away",host:false,selected:false};
const list={isolated:false,choices:[host,away]};
it("offers a real destination even when a hidden tray window has no desktop",()=>{
  expect(quickDestination(list,"independent",null)).toBe("away");
  expect(quickDestination(list,"virtual",null)).toBe("home");
  expect(quickDestination({...list,choices:[host]},"independent",null)).toBeUndefined();
  expect(quickDestination({...list,isolated:true},"independent",null)).toBeUndefined();
});
it("uses the last valid choice and asks when several alternatives exist",()=>{
 const many={...list,choices:[host,away,{...away,id:"another"}]};
 expect(quickDestination(many,"independent","removed")).toBeUndefined();
 expect(quickDestination(many,"independent","another")).toBe("another");
 expect(quickDestination({...list,choices:[host,{...away,selected:true}]},"independent","away")).toBe("home");
});
it("announces recovery without confusing an isolated desktop with Task View",()=>{
 const win={visible:false,minimized:false,mode:"independent"} as SoftwareSession["window"];
 expect(moveLabel(win)).toBe("恢复并移入虚拟桌面");
 expect(moveLabel({...win,visible:true,minimized:true})).toBe("恢复并移入虚拟桌面");
 expect(moveLabel({...win,mode:"virtual"})).toBe("移回主桌面");
 expect(moveLabel({...win,mode:"isolated"})).toBe("进入隔离桌面");
});
