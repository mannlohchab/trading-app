import { expect, test } from "bun:test";
import { equityRange } from "../../app/lib/backtests/stats";
import { DEFAULT_CHART_TIMEZONE, formatWhen, timezoneFromPrefs, zoneName } from "../../app/lib/backtests/timezone";

const at = (iso: string) => Date.parse(iso);

test("times follow the chart's time zone", () => {
  const ms = at("2026-12-29T14:15:00Z");
  expect(formatWhen(ms, "America/New_York")).toBe("29 Dec, 09:15");
  expect(formatWhen(ms, "Asia/Kolkata")).toBe("29 Dec, 19:45");
  expect(formatWhen(ms, "UTC")).toBe("29 Dec, 14:15");
  expect(formatWhen(ms, "UTC", true)).toBe("29 Dec 26, 14:15");
});

test("midnight is 00:00, never 24:00", () => {
  expect(formatWhen(at("2026-12-30T05:00:00Z"), "America/New_York")).toBe("30 Dec, 00:00");
});

test("an unknown zone falls back to the chart default", () => {
  expect(formatWhen(at("2026-12-29T14:15:00Z"), "Not/AZone")).toBe(formatWhen(at("2026-12-29T14:15:00Z"), DEFAULT_CHART_TIMEZONE));
});

test("the saved terminal prefs decide the zone", () => {
  expect(timezoneFromPrefs({ tz: "America/New_York" })).toBe("America/New_York");
  expect(timezoneFromPrefs({})).toBe("Asia/Kolkata");
  expect(timezoneFromPrefs(null)).toBe("Asia/Kolkata");
  expect(timezoneFromPrefs({ tz: "garbage" })).toBe("Asia/Kolkata");
});

test("zone names are short and follow daylight saving", () => {
  expect(zoneName("UTC")).toBe("UTC");
  expect(zoneName("America/New_York", at("2026-12-29T12:00:00Z"))).toBe("GMT-5");
  expect(zoneName("America/New_York", at("2026-07-01T12:00:00Z"))).toBe("GMT-4");
});

test("a flat equity curve is drawn in the middle, not on the bottom edge", () => {
  const { lo, hi } = equityRange([10_000, 10_000, 10_000]);
  expect(lo).toBeLessThan(10_000);
  expect(hi).toBeGreaterThan(10_000);
  expect((10_000 - lo) / (hi - lo)).toBeCloseTo(0.5, 6);
});

test("a flat curve at zero still gets a range", () => {
  const { lo, hi } = equityRange([0, 0]);
  expect(hi - lo).toBeGreaterThan(0);
});

test("a moving curve keeps its own range", () => {
  expect(equityRange([100, 90, 120])).toEqual({ lo: 90, hi: 120 });
});
