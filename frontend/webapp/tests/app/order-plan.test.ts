import { describe, expect, test } from "bun:test";
import { defaultStopDistance, entryFor, entryMisplaced, movedLevel, protectionLevel } from "../../app/lib/order-plan";

const tick = "0.00001";

describe("order plan", () => {
  test("first stop distance follows the last 14 candles, with a floor", () => {
    const high = Array(20).fill(1.002), low = Array(20).fill(1);
    high[0] = 9; // older than 14 candles
    expect(defaultStopDistance({ high, low }, 0.00001, 1)).toBeCloseTo(0.003);
    expect(defaultStopDistance({ high: [1], low: [1] }, 0.00001, 1)).toBeCloseTo(0.0001);
    expect(defaultStopDistance(null, 0.01, 2000)).toBeCloseTo(4);
  });

  test("stop and target sit on the right side of the entry", () => {
    expect(protectionLevel("buy", "stop", 1.1, 0.001, tick)).toBe("1.09900");
    expect(protectionLevel("buy", "target", 1.1, 0.002, tick)).toBe("1.10200");
    expect(protectionLevel("sell", "stop", 1.1, 0.001, tick)).toBe("1.10100");
  });

  test("a new limit or stop entry waits, and stops waiting when the side flips", () => {
    for (const side of ["buy", "sell"] as const) for (const isStop of [true, false]) {
      const entry = Number(entryFor(side, isStop, 1.1, 0.001, tick));
      expect(entryMisplaced(side, entry, 1.1, isStop)).toBe(false);
      expect(entryMisplaced(side === "buy" ? "sell" : "buy", entry, 1.1, isStop)).toBe(true);
    }
  });

  test("levels keep their distance when the entry moves or the side flips", () => {
    expect(movedLevel("1.09900", 1.1, 1.2, false, tick)).toBe("1.19900");
    expect(movedLevel("1.09900", 1.1, 1.0999, true, tick)).toBe("1.10090");
  });
});
