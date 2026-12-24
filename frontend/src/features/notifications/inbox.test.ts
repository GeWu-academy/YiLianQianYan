import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProductEvent } from "../../api/events";
import { addIncoming, groupNotices, inbox, incoming, markRead, noticePath, noticeTime } from "./inbox";

const time = (minute: number) => new Date(2026, 11, 18, 9, minute).getTime();
function software(id: string, at = time(0), app = "wx", kind = "wechat_messages_received"): ProductEvent {
  return {
    id: "event" + id, namespace:"software", type:"software.monitor.alert", timestamp:at, schema_version:1, source:"test",
    payload:{registration_id:app,software_name:"私人窗口",alert:{id,kind,observed_at:at,summary:"私人摘要",explanation:"私人正文"}},
  };
}
function stubStorage(value = "[]") {
  const data = new Map([["yilian.inbox.v1", value]]);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", { getItem:(key: string)=>data.get(key), setItem:(key: string, next: string)=>data.set(key,next) });
  return data;
}
afterEach(()=>vi.unstubAllGlobals());
describe("notification inbox", () => {
  it("keeps legacy reminders visible without rewriting their ids or read state", () => {
    stubStorage(JSON.stringify([10,13,14,15].map((minute,i)=>({
      id:String(i), title:"微信会话有新消息",path:"/desktop/apps/wx",at:time(minute),read:i===0
    }))));
    const groups=groupNotices(inbox());
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({unread:3,latest:{id:"3",title:"微信新消息"}});
    expect(groups[0].items.map(i=>i.id)).toEqual(["3","2","1","0"]);
    expect(noticePath(groups[0].latest)).toBe("/desktop/apps/wx/notifications/3");
  });
  it("splits groups by source, kind, day and ten-minute gaps even with interleaved events", () => {
    const rows = [
      software("a",time(0)), software("b",time(1),"wx2"), software("c",time(5),"wx","unread_increased"),
      software("d",time(10)),software("e",time(21)),software("f",time(-541)),software("g",time(-540))
    ].map(e=>incoming(e)!);
    expect(groupNotices(rows).map(g=>g.items.map(i=>i.id))).toEqual([["e"],["d","a"],["c"],["b"],["g"],["f"]]);
  });
  it("marks just the visible snapshot read and stores no text or software names", () => {
    const data=stubStorage();
    addIncoming(software("one"));
    const snapshot=inbox();
    addIncoming(software("two"));
    expect(addIncoming(software("one"))).toBeUndefined();
    markRead(snapshot);
    expect(inbox().map(row=>row.read)).toEqual([false,true]);
    expect(data.get("yilian.inbox.v1")).not.toContain("私人");
    expect(incoming({...software("three"), type:"software.monitor.explained"})).toBeUndefined();
  });
  it("preserves the actual goal link, keeping unrelated follow-ups separate", () => {
    const rows=["项目 A","项目 B","项目 A"].map((goal_id,i)=>incoming({...software(String(i)),
      type:"proactive.message",payload:{goal_id}})!);
    expect(groupNotices(rows)).toHaveLength(2);
    expect(noticePath(rows[0])).toBe("/proactive?goal="+encodeURIComponent("项目 A"));
  });
  it("keeps precise timestamps available while abbreviating familiar dates", () => {
    const now = new Date(2026,11,18,16,45);
    expect(noticeTime(time(4),now)).toBe("09:04");
    expect(noticeTime(time(4)-86400000,now)).toBe("昨天 09:04");
    expect(noticeTime(time(4)-2*86400000,now)).toBe("12/16 09:04");
    expect(noticeTime(new Date(2025,9,1,0,1).getTime(),now)).toBe("2025/10/1 00:01");
  });
});
