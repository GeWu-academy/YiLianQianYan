import { describe, expect, it, vi } from "vitest";
import { createDesktopVoiceOwner } from "./desktopVoiceOwner";

const first = { conversation_id: "one", title: "第一段", updated_at: 1 };
const second = { conversation_id: "two", title: "第二段", updated_at: 2 };

function fixture() {
  const host = {
    updateContext: vi.fn(), start: vi.fn(async (_deliver: (text: string) => void, _finish: (error?: string) => void) => true),
    stop: vi.fn(), cancel: vi.fn(), call: vi.fn(), speak: vi.fn(),
  };
  const publish = vi.fn();
  const final = vi.fn();
  const owner = createDesktopVoiceOwner(() => host, publish, final);
  return { owner, host, publish, final };
}

describe("desktop voice owner", () => {
  it("binds a draft to its originating capture and conversation", () => {
    const { owner, host, final } = fixture();
    owner.receive({ source: "work-chat", request: { kind: "start", captureId: "old", anchor: first } });
    const late = host.start.mock.calls[0][0];
    owner.receive({ source: "work-chat", request: { kind: "context", anchor: second } });
    expect(host.cancel).toHaveBeenCalledOnce();
    owner.receive({ source: "work-chat", request: { kind: "start", captureId: "current", anchor: second } });
    owner.receive({ source: "work-chat", request: { kind: "stop", captureId: "old" } });
    expect(host.stop).not.toHaveBeenCalled();
    late("旧草稿");
    host.start.mock.calls[1][0]("新草稿");
    expect(final.mock.calls).toEqual([[{ captureId: "current", text: "新草稿" }]]);
    expect(host.updateContext).toHaveBeenLastCalledWith({
      focused_surface: "conversation", conversational_anchor: second, anchor_action: "replace", active_task: null,
    });
  });

  it("closing the chat window cancels its pending dictation and leaves a call running", () => {
    const { owner, host, final } = fixture();
    owner.receive({ source: "work-chat", request: { kind: "start", captureId: "recording", anchor: first } });
    owner.receive({ source: "work-chat", request: { kind: "closed" } });
    host.start.mock.calls[0][0]("不再回填");
    expect(final).not.toHaveBeenCalled();
    expect(host.cancel).toHaveBeenCalledOnce();
    owner.receive({ source: "work-chat", request: { kind: "call", anchor: second } });
    expect(host.call).toHaveBeenCalledWith(second);
    owner.receive({ source: "work-chat", request: { kind: "closed" } });
    expect(host.cancel).toHaveBeenCalledTimes(1);
  });

  it("routes settings preview to playback and restricts chat actions to chat", () => {
    const { owner, host } = fixture();
    owner.receive({ source: "work-settings", request: { kind: "speak", text: "试听" } });
    owner.receive({ source: "work-settings", request: { kind: "start", captureId: "drop", anchor: null } });
    expect(host.speak).toHaveBeenCalledWith("试听");
    expect(host.start).not.toHaveBeenCalled();
  });

  it("reports failed or discarded recordings to the same request so the user can start again", async () => {
    const { owner, host, final } = fixture();
    host.start.mockResolvedValueOnce(false);
    owner.receive({ source: "work-chat", request: { kind: "start", captureId: "denied", anchor: first } });
    await Promise.resolve();
    expect(final).toHaveBeenLastCalledWith({ captureId: "denied", error: expect.any(String) });
    owner.receive({ source: "work-chat", request: { kind: "start", captureId: "empty", anchor: first } });
    host.start.mock.calls[1][1]("没有录到声音");
    expect(final).toHaveBeenLastCalledWith({ captureId: "empty", error: "没有录到声音" });
    expect(owner.captureId).toBeNull();
  });
});
