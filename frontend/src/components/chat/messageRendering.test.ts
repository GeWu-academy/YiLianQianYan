import { describe, expect, it } from "vitest";
import { areMessageBubblePropsEqual } from "./MessageBubble";
import messageBubbleSource from "./MessageBubble.tsx?raw";
import conversationMarkdownSource from "./ConversationMarkdown.tsx?raw";
import messageListSource from "./MessageList.tsx?raw";
import TurnRecovery from "./TurnRecovery";
import type { Message } from "../../types";
import { renderToStaticMarkup } from "react-dom/server";
import MessageBubble from "./MessageBubble";
import StreamingText from "./StreamingText";
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";

it("links saved agenda receipts from both versions, including conversations without execution metadata", () => {
  for (const result of ["已加入今日计划", "已加入待办", "这条待办已在清单中", "未能保存待办"]) {
    const reply: Message = {id:"receipt", role:"assistant", content:result, created_at:1,
      process:{tools:[{toolCallId:"agenda-1",name:"schedule_todo",result}]}};
    const html=renderToStaticMarkup(createElement(MemoryRouter,{},createElement(MessageBubble,{message:reply})));
    expect(html.includes("/today?view=agenda"),result).toBe(!result.startsWith("未能"));
  }
});

const message: Message = {
  id: "assistant-1",
  role: "assistant",
  content: "已完成。",
  created_at: 1,
};

describe("MessageBubble render boundary", () => {
  it("shows a registered generated image alongside the reply content", () => {
    const markup = renderToStaticMarkup(createElement(MessageBubble, {
      message,
      images: [{ id: "output-1", resourceId: "resource-1", title: "莲花" }],
      onOpenImage: () => undefined,
    }));
    const visibleText = markup.replace(/<[^>]+>/g, "");
    expect(visibleText).toContain("已完成。");
    expect(visibleText).toContain("正在加载生成的图片");
    expect(visibleText.indexOf("已完成。")).toBeLessThan(visibleText.indexOf("正在加载生成的图片"));
  });

  it("keeps wide tables and code inside their own scroll containers during streaming", () => {
    const text = "| 名称 | 内容 |\n| --- | --- |\n| 字段 | 值 |\n\n```txt\nlong code line\n```";
    const streaming = renderToStaticMarkup(createElement(StreamingText, { text }));
    expect(streaming).toContain("table-scroll-container");
    expect(streaming).toContain("code-scroll-container");
  });

  it("keeps answer actions visible without hover and exposes single-message deletion", () => {
    const markup = renderToStaticMarkup(createElement(MessageBubble, { message, onDelete: () => undefined }));
    expect(markup).toContain('aria-label="回答操作"');
    expect(markup).toContain('aria-label="复制回答"');
    expect(markup).toContain('aria-label="朗读回答"');
    expect(markup).toContain('aria-label="删除这条回答"');
    expect(markup).not.toContain("group-hover:opacity-100");
    expect(markup).not.toContain("opacity-0");
  });

  it("places rollback and single-message deletion on user messages and tracks action changes", () => {
    const user = { ...message, id: "user-1", role: "user" };
    const rollback = () => undefined;
    const markup = renderToStaticMarkup(createElement(MessageBubble, { message: user, onRollback: rollback, onDelete: () => undefined }));
    expect(markup).toContain('aria-label="回退这条消息"');
    expect(markup).toContain('aria-label="删除这条消息"');
    expect(areMessageBubblePropsEqual({ message: user, onRollback: rollback }, { message: user, onRollback: () => undefined })).toBe(false);
    expect(areMessageBubblePropsEqual({ message: user }, { message: user, actionsDisabled: true })).toBe(false);
  });
  it("skips unchanged message props during streaming updates", () => {
    expect(
      areMessageBubblePropsEqual(
        { message },
        { message },
      ),
    ).toBe(true);
  });

  it("rerenders when message data changes", () => {
    expect(
      areMessageBubblePropsEqual(
        { message },
        { message: { ...message, content: "更新后的内容" } },
      ),
    ).toBe(false);
  });

  it("renders assistant text without an avatar or reserved avatar space", () => {
    expect(messageBubbleSource).not.toContain("conversation-assistant-avatar");
    expect(messageBubbleSource).not.toContain("cyrene-home-character.png");
    expect(messageListSource).not.toContain("showAssistantAvatar");
    expect(messageBubbleSource).toContain("MessageProcess");
    const markup = renderToStaticMarkup(createElement(MessageBubble, { message: { ...message, process: { reasoning: "actual received thinking", tools: [] } } }));
    expect(markup).toContain("actual received thinking");
    expect(markup).not.toContain("<img");
  });

  it("rerenders when retained process data changes", () => {
    expect(areMessageBubblePropsEqual({ message }, { message: { ...message, process: { reasoning: "actual thinking", tools: [] } } })).toBe(false);
  });

  it("routes markdown web links through the external browser opener", () => {
    expect(conversationMarkdownSource).toContain("openExternalUrl");
    expect(conversationMarkdownSource).toContain("event.preventDefault()");
  });

  it("keeps assistant TTS manual and outside the conversation write path", () => {
    expect(messageBubbleSource).toContain("朗读回答");
    expect(messageBubbleSource).toContain("onSpeak");
    expect(messageBubbleSource).not.toContain("synthesizeSpeech(");
    expect(messageBubbleSource).not.toContain("sendMessage(");
  });

  it("shows a readable error message and keeps raw fields in an error log", () => {
    expect(messageListSource).toContain("<TurnRecovery");
    const markup = renderToStaticMarkup(createElement(TurnRecovery, {
      messages: [], error: JSON.stringify({code:"ETIMEDOUT",message:"timeout on request 5012"}),
    }));
    const [notice, log] = markup.split("<details>");
    expect(notice).toContain("操作等待超时");
    expect(notice).not.toContain("timeout on request 5012");
    expect(log).toContain("查看错误日志");
    expect(log).toContain("ETIMEDOUT");
    expect(log).toContain("timeout on request 5012");
  });
});
