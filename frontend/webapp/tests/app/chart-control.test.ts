import { describe, expect, test } from "bun:test";
import { sameStart } from "../../app/components/chart/chart-control";
import type { Drawing } from "../../app/components/chart/drawings";

const line = (over: Partial<Drawing> = {}): Drawing => ({ id: "ai-lv-a", kind: "trend", color: "#fff", points: [{ time: 1000, price: 1.08 }, { time: 5000, price: 1.08 }], ...over }) as Drawing;

describe("redrawing the assistant's marks", () => {
  test("the same line reaching a newer candle is the same mark; another start, price or label is not", () => {
    expect(sameStart(line(), line({ id: "ai-lv-b", points: [{ time: 1000, price: 1.08 }, { time: 9000, price: 1.08 }] }))).toBe(true);
    expect(sameStart(line(), line({ points: [{ time: 2000, price: 1.08 }, { time: 5000, price: 1.08 }] }))).toBe(false);
    expect(sameStart(line(), line({ points: [{ time: 1000, price: 1.09 }, { time: 5000, price: 1.09 }] }))).toBe(false);
    expect(sameStart(line({ kind: "text", text: "H 1.08" }), line({ kind: "text", text: "BOS" }))).toBe(false);
    expect(sameStart(line(), line({ id: "manual" }))).toBe(false);
    expect(sameStart(line(), line({ id: "ai-dr-b" }))).toBe(false);
    expect(sameStart(line(), line({ points: [{ time: 1000, price: 1.08 }, { time: 9000, price: 1.12 }] }))).toBe(false);
    expect(sameStart(line({ kind: "rect", id: "ai-sr-a" }), line({ kind: "rect", id: "ai-sr-b" }))).toBe(true);
    // Full-width lines have their own rule (same price).
    expect(sameStart(line({ kind: "hline" }), line({ kind: "hline" }))).toBe(false);
  });
});
