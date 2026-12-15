import { describe, expect, it } from "vitest";
import { defaultAppearance, parseAppearance } from "./desktopAppearance";
import { changeIcon, iconLook } from "./iconStyle";
import type { Card } from "./desktopWorkbenchApi";

const app:Card={id:"loose",kind:"application",resource_id:"file",x:0,y:0,w:1,h:1};
const grid:Card={id:"grid",kind:"grid",shortcuts:["file","other"],x:0,y:0,w:2,h:2};

describe("desktop icon styling",()=>{
  it("adds glass to a loose app and avoids a second layer inside a grid",()=>{
    expect(iconLook(defaultAppearance,app,"日历")).toEqual({tile:"glass",title:"日历",visible:true});
    expect(iconLook(defaultAppearance,grid,"日历","file").tile).toBe("none");
    expect(iconLook({...defaultAppearance,tiles:false},app,"日历").tile).toBe("none");
  });
  it("keeps per-shortcut choices on a move, reload and reset without renaming other files",()=>{
    const next=changeIcon(defaultAppearance,"file",{alias:" 日程 ",material:"mist",caption:"hide"});
    const saved=parseAppearance(JSON.stringify(next));
    const expected={tile:"mist",title:"日程",visible:false};
    expect(iconLook(saved,app,"日历")).toEqual(expected);
    expect(iconLook(saved,grid,"日历","file")).toEqual(expected);
    expect(iconLook(saved,grid,"另一个","other").title).toBe("另一个");
    expect(changeIcon(saved,"file",{})).toEqual(defaultAppearance);
    expect(app.resource_id).toBe("file");
  });
  it("applies a single label override and ignores invalid saved values",()=>{
    const next=parseAppearance(JSON.stringify({labels:false,icons:{file:{alias:2,caption:"show",material:"invalid"},other:null}}));
    expect(iconLook(next,app,"日历")).toEqual({title:"日历",visible:true,tile:"glass"});
    expect(iconLook(next,grid,"其他","other").visible).toBe(false);
  });
});
