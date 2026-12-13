import { describe, expect, it } from "vitest";
import { AGENT_STATUS_LABELS, resolveAgentStatus } from "./agentStatus";

describe("resolveAgentStatus", () => {
  it("does not infer a successful action from an ended stream", () => {
    expect(AGENT_STATUS_LABELS.finished).toBe("本轮已结束");
    expect(resolveAgentStatus({ connection: "error", hasApproval: false, isLoading: false, finished: true })).toBe("error");
  });

  it("prioritizes the observable approval state", () => {
    expect(
      resolveAgentStatus({
        connection: "connected",
        hasApproval: true,
        isLoading: true,
        finished: false,
      }),
    ).toBe("approval");
  });

  it("shows finished only for the short done lifecycle", () => {
    expect(
      resolveAgentStatus({
        connection: "connected",
        hasApproval: false,
        isLoading: false,
        finished: true,
      }),
    ).toBe("finished");
  });

  it("falls back to idle when no run is active", () => {
    expect(
      resolveAgentStatus({
        connection: "idle",
        hasApproval: false,
        isLoading: false,
        finished: false,
      }),
    ).toBe("idle");
  });
});
