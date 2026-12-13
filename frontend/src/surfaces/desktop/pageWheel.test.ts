import { describe, expect, it } from "vitest";
import { domWheelUnits, PageWheel } from "./pageWheel";

describe("wheel page turns", () => {
  it("retains fractions but turns immediately on a reversed detent", () => {
    const wheel = new PageWheel();
    expect([30, 30, 60, -120, 240].map((n, i) => wheel.consume(n, i * 10))).toEqual([0,0,1,-1,2]);
    expect(wheel.consume(80, 100)).toBe(0);
    expect(wheel.consume(60, 420)).toBe(0);
    expect(wheel.consume(-120, 421)).toBe(-1);
  });
  it("normalizes vertical browser wheel units", () => {
    expect(domWheelUnits(100,0)).toBe(120);
    expect(domWheelUnits(-3,1)).toBe(-120);
    expect(domWheelUnits(1,2)).toBe(120);
    expect(domWheelUnits(12,0)).toBe(30);
  });
});
