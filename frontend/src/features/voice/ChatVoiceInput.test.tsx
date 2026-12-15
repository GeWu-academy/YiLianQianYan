import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChatVoiceInput, type ChatVoiceControls } from "./ChatVoiceInput";

const controls: ChatVoiceControls = {
  status: "listening",
  volume: 47,
  start: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
  subscribeFinal: () => () => undefined,
};

describe("ChatVoiceInput contract", () => {
  it("offers an explicit microphone with a measured listening indicator", () => {
    const html = renderToStaticMarkup(
      <ChatVoiceInput controls={controls} />,
    );
    expect(html).toContain('aria-label="停止录音"');
    expect(html).toContain("正在听取");
    expect(html).toContain("47%");
    expect(html).toContain("chat-voice-meter-bar");
    expect(html).toContain("停止录音");
    expect(html).toContain("取消语音输入");
    expect(html).not.toContain("与小涟语音对话");
  });

  it.each(["acquiring", "listening", "transcribing"] as const)(
    "keeps a visible cancel action while %s",
    (status) => {
      const html = renderToStaticMarkup(
        <ChatVoiceInput controls={{ ...controls, status }} />,
      );
      expect(html).toContain("取消语音输入");
    },
  );

  it("does not show an unusable capture control without an audio owner",()=>{
    expect(renderToStaticMarkup(<ChatVoiceInput controls={null}/>)).toBe("");
  });
});
