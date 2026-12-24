import { describe, expect, it } from "vitest";
import { desktopHistory, moveFavorite, readFavorites, recentConversations, recentWorkspaces } from "./desktopHomeModel";

describe("desktop favorites", () => {
  const available = ["chat", "workspaces", "knowledge", "memory", "agents", "connectors", "capabilities","browser"];
  it("keeps an intentionally empty desktop and restores saved order against today's catalog", () => {
    expect(readFavorites(null, available)).toEqual(["chat", "workspaces", "knowledge", "memory", "connectors", "agents", "capabilities"]);
    expect(readFavorites("[]", available)).toEqual([]);
    expect(readFavorites('["agents","retired","chat","agents"]', available)).toEqual(["agents", "chat"]);
  });

  it("moves across several shortcuts without swapping the intervening items", () => {
    const items = ["chat","workspaces","memory","connectors","agents"];
    expect(moveFavorite(items,"chat",3)).toEqual(["workspaces","memory","connectors","chat","agents"]);
    expect(moveFavorite(items,"agents",-4)).toEqual(["agents","chat","workspaces","memory","connectors"]);
    expect(moveFavorite(items,"agents",1)).toBe(items);
  });

  it("moves one pinned application without mutating the saved order", () => {
    const saved = ["memory", "agents", "chat"];
    expect(moveFavorite(saved, "chat", -1)).toEqual(["memory", "chat", "agents"]);
    expect(moveFavorite(saved, "memory", -1)).toEqual(saved);
    expect(saved).toEqual(["memory", "agents", "chat"]);
  });
});

describe("resume from desktop", () => {
  it("keeps pending conversations outside the four most recent entries and opens their review panel",()=>{
    const items=desktopHistory([...Array.from({length:6},(_,i)=>({id:String(i),title:"最近",updated_at:10+i})),
      {id:"review",title:"核对操作",updated_at:1,run_status:"waiting_approval"},
      {id:"question",title:"待回答",updated_at:2,run_status:"waiting_input"}]);
    expect(items.filter(row=>row.waiting).map(row=>row.to)).toEqual(["/chat/question","/chat/review?review=1"]);
  });
  it("opens the latest four conversations by update time, including a branch", () => {
    const history = [1, 7, 3, 9, 5].map(n => ({id: "chat/" + n, title: "会话 " + n, updated_at: n}));
    expect(recentConversations(history).map(row => row.to)).toEqual([
      "/chat/chat%2F9", "/chat/chat%2F7", "/chat/chat%2F5", "/chat/chat%2F3",
    ]);
  });

  it("omits archived spaces and links each active workspace to its own detail", () => {
    expect(recentWorkspaces([
      {id:"older", name:"笔记", status:"active", updated_at:2},
      {id:"archived", name:"旧项目", status:"archived", updated_at:9},
      {id:"project", name:"项目目录", status:"active", updated_at:7},
    ]).map(row => [row.title, row.to])).toEqual([["项目目录","/workspaces/project"], ["笔记","/workspaces/older"]]);
  });
});
