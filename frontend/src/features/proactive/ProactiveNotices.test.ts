import {describe, expect, it} from "vitest";
import type {ProductEvent} from "../../api/events";
import {acceptProactiveNotice} from "./ProactiveNotices";

const thread = "proactive-" + "a".repeat(64);
const makeEvent = (id: string):ProductEvent => ({
  id, type:"proactive.message", namespace:"personal", source:"proactive", timestamp:1,
  schema_version:1, payload:{conversation_id:thread, goal_id:"goal-1", title:"拖动体验"},
});

describe("proactive chat notifications", () => {
  it("deduplicates SSE replay without swallowing later updates to the same goal", () => {
    const seen = new Set<string>();
    const event = makeEvent("first");
    expect(acceptProactiveNotice(event,seen)?.path).toBe("/chat/" + thread);
    expect(acceptProactiveNotice(event,seen)).toBeNull();
    expect(acceptProactiveNotice(makeEvent("second"),seen)?.message).toContain("拖动体验");
    for(let i=0;i<200;i++)acceptProactiveNotice(makeEvent(String(i)),seen);
    expect(seen.size).toBe(128);
  });
  it("rejects unrelated, malformed and non-assistant destinations", () => {
    const seen = new Set<string>();
    const event=makeEvent("test");
    expect(acceptProactiveNotice({...event,type:"software.monitor.alert"},seen)).toBeNull();
    for(const conversation_id of ["ordinary", "../settings", undefined]) {
      expect(acceptProactiveNotice({...event,payload:{...event.payload,conversation_id}},seen)).toBeNull();
    }
    expect(seen.size).toBe(0);
  });
});
