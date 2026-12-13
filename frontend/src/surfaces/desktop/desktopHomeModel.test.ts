import { describe, expect, it } from "vitest";
import { moveFavorite, readFavorites, recentConversations, recentWorkspaces } from "./desktopHomeModel";

describe("desktop favorites", () => {
  const available = ["chat", "workspaces", "knowledge", "memory", "agents"];
  it("keeps an intentionally empty desktop and restores saved order against today's catalog", () => {
    expect(readFavorites(null, available)).toEqual(["chat", "workspaces", "knowledge", "memory"]);
    expect(readFavorites("[]", available)).toEqual([]);
    expect(readFavorites('["agents","retired","chat","agents"]', available)).toEqual(["agents", "chat"]);
  });

  it("moves one pinned application without mutating the saved order", () => {
    const saved = ["memory", "agents", "chat"];
    expect(moveFavorite(saved, "chat", -1)).toEqual(["memory", "chat", "agents"]);
    expect(moveFavorite(saved, "memory", -1)).toEqual(saved);
    expect(saved).toEqual(["memory", "agents", "chat"]);
  });
});

describe("resume from desktop", () => {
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
