import {describe,expect,it} from "vitest";
import type {BrowserTab,UnknownBrowserOperation} from "../../api/browser";
import {needsBrowserReview,reviewForTab} from "./UnknownBrowserReview";

describe("browser review entry", () => {
  it("recognises native and result-unknown notices without classifying ordinary errors", () => {
    expect(needsBrowserReview("unknown_requires_review: An earlier action on this tab has an uncertain result")).toBe(true);
    expect(needsBrowserReview("操作结果不确定；请先检查页面，系统不会自动重复操作。")).toBe(true);
    expect(needsBrowserReview("无法连接网络")).toBe(false);
  });

  it("matches both tab and session, retaining other receipts only in the main review list", () => {
    const current = {session_id:"new",tab_id:"t"} as BrowserTab;
    const previous:UnknownBrowserOperation = {operation_id:"a", action:"click",target:{session_id:"old",tab_id:"t",navigation_id:1}};
    const open:UnknownBrowserOperation = {operation_id:"b",action:"open"};
    const relevant:UnknownBrowserOperation = {operation_id:"c", action:"fill",target:{session_id:"new",tab_id:"t",navigation_id:8}};
    const operations=[previous,open,relevant];
    expect(reviewForTab(operations,current,true)).toEqual([relevant]);
    expect(reviewForTab(operations,current,false)).toEqual([relevant,previous,open]);
    expect(reviewForTab(operations,undefined,true)).toEqual([]);
  });
});
