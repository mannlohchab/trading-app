// Pure logic behind the terminal UI. Run with `bun test` from frontend/webapp.
import { describe, expect, test } from "bun:test";
import { DrawingHistory } from "../app/components/chart/drawing-history";
import type { Drawing } from "../app/components/chart/drawings";
import { parseIntervalInput } from "../app/lib/interval-input";
import { DEFAULT_LAYOUT, LIMITS, clamp, parseLayout, toggleSidePanel } from "../app/lib/layout";
import { matchesCombo, type KeyLike } from "../app/lib/shortcuts";
import { pushRecent } from "../app/lib/symbol-prefs";

const line = (id: string, price = 100): Drawing => ({ id, kind: "hline", points: [{ time: 0, price }], color: "#2962ff" });
const key = (k: Partial<KeyLike> & { key: string }): KeyLike => ({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...k });

describe("DrawingHistory", () => {
  test("groups a burst of changes into one undo step", () => {
    const h = new DrawingHistory([], 400);
    h.record([line("a", 100)], 1000);
    h.record([line("a", 101)], 1100); // dragging
    h.record([line("a", 102)], 1200);
    expect(h.undo()).toEqual([]);
    expect(h.canUndo()).toBe(false);
  });

  test("a pause starts a new step, and redo restores", () => {
    const h = new DrawingHistory([], 400);
    h.record([line("a")], 1000);
    h.record([line("a"), line("b")], 2000);
    expect(h.undo()?.map((d) => d.id)).toEqual(["a"]);
    expect(h.undo()).toEqual([]);
    expect(h.redo()?.map((d) => d.id)).toEqual(["a"]);
    expect(h.redo()?.map((d) => d.id)).toEqual(["a", "b"]);
    expect(h.redo()).toBeNull();
  });

  test("settle() ends a burst even without a pause", () => {
    const h = new DrawingHistory([line("a")], 400);
    h.record([], 1000); // clear all
    h.settle();
    h.record([line("c")], 1050);
    expect(h.undo()).toEqual([]);
    expect(h.undo()?.map((d) => d.id)).toEqual(["a"]);
  });

  test("a new change clears redo, and snapshots are copies", () => {
    const h = new DrawingHistory([], 400);
    const list = [line("a", 100)];
    h.record(list, 1000);
    list[0].points[0].price = 999; // the layer mutates drawings in place
    const undone = h.undo();
    expect(undone).toEqual([]);
    h.record([line("b")], 5000);
    expect(h.canRedo()).toBe(false);
    expect(h.undo()).toEqual([]);
    expect(h.redo()?.[0].points[0].price).toBe(100);
  });

  test("reset forgets history", () => {
    const h = new DrawingHistory([], 400);
    h.record([line("a")], 1000);
    h.reset([line("x")]);
    expect(h.canUndo()).toBe(false);
  });
});

describe("parseIntervalInput", () => {
  test.each([
    ["1", "1m"],
    ["15", "15m"],
    ["60", "1h"],
    ["240", "4h"],
    ["4h", "4h"],
    ["4H", "4h"],
    ["d", "1d"],
    ["1D", "1d"],
    ["W", "1w"],
    ["30m", "30m"],
  ])("%s → %s", (input, expected) => {
    expect(parseIntervalInput(input)).toBe(expected as never);
  });

  test.each(["", "7", "2h", "3d", "abc", "120"])("%s is not an interval", (input) => {
    expect(parseIntervalInput(input)).toBeNull();
  });
});

describe("layout", () => {
  test("clamps sizes into range", () => {
    expect(clamp(10, LIMITS.aiWidth)).toBe(300);
    expect(clamp(9999, LIMITS.orderWidth)).toBe(480);
    expect(clamp(250.6, LIMITS.blotterHeight)).toBe(251);
  });

  test("parseLayout keeps valid fields and drops the rest", () => {
    const l = parseLayout({ aiOpen: true, aiWidth: 5000, blotterTab: "fills", orderWidth: "wide", junk: 1 });
    expect(l.aiOpen).toBe(true);
    expect(l.aiWidth).toBe(640);
    expect(l.blotterTab).toBe("fills");
    expect(l.orderWidth).toBe(DEFAULT_LAYOUT.orderWidth);
    expect(parseLayout({ blotterTab: "nope" }).blotterTab).toBe("positions");
  });

  test("parseLayout reads the old per-panel keys", () => {
    const l = parseLayout(null, { aiOpen: "1", blotterOpen: "0" });
    expect(l.aiOpen).toBe(true);
    expect(l.blotterOpen).toBe(false);
  });

  test("on narrow screens opening one side panel closes the other", () => {
    const both = { ...DEFAULT_LAYOUT, aiOpen: true };
    expect(toggleSidePanel(both, "order", true, false)).toMatchObject({ orderOpen: true, aiOpen: false });
    expect(toggleSidePanel(both, "order", true, true)).toMatchObject({ orderOpen: true, aiOpen: true });
    expect(toggleSidePanel({ ...both, orderOpen: true }, "order", false, false)).toMatchObject({ orderOpen: false, aiOpen: true });
  });
});

describe("matchesCombo", () => {
  test("Alt+T matches by physical key (macOS types † with Option+T)", () => {
    expect(matchesCombo("Alt+T", key({ key: "†", code: "KeyT", altKey: true }), true)).toBe(true);
    expect(matchesCombo("Alt+T", key({ key: "t", code: "KeyT" }), true)).toBe(false);
  });

  test("Mod is Cmd on macOS and Ctrl elsewhere", () => {
    expect(matchesCombo("Mod+Z", key({ key: "z", code: "KeyZ", metaKey: true }), true)).toBe(true);
    expect(matchesCombo("Mod+Z", key({ key: "z", code: "KeyZ", ctrlKey: true }), false)).toBe(true);
    expect(matchesCombo("Mod+Z", key({ key: "z", code: "KeyZ", ctrlKey: true }), true)).toBe(false);
    expect(matchesCombo("Mod+Shift+Z", key({ key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(matchesCombo("Mod+Z", key({ key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true }), false)).toBe(false);
  });

  test("symbols ignore the Shift needed to type them", () => {
    expect(matchesCombo("?", key({ key: "?", shiftKey: true }))).toBe(true);
    expect(matchesCombo("Escape", key({ key: "Escape" }))).toBe(true);
  });
});

describe("pushRecent", () => {
  test("puts the newest first, without duplicates, capped", () => {
    expect(pushRecent(["A", "B", "C"], "B")).toEqual(["B", "A", "C"]);
    expect(pushRecent(["A", "B", "C"], "D", 3)).toEqual(["D", "A", "B"]);
  });
});
