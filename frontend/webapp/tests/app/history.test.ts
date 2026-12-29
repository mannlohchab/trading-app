// Pure helpers of the replay history pages.
import { describe, expect, test } from "bun:test";
import { ticks } from "../../app/components/backtests/BarChart";
import { durationParts, fillMonths, overviewFrom, periodAverages, progressOf, queryString } from "../../app/lib/backtests/history";

const DAY = 86_400_000;

describe("history helpers", () => {
  test("dashboard windows include today and start at midnight UTC across year boundaries", () => {
    const now = Date.UTC(2026, 0, 2, 19, 30);
    expect(overviewFrom(0, now)).toBeUndefined();
    expect(overviewFrom(7, now)).toBe(Date.UTC(2025, 11, 27));
    for (const days of [7, 30, 90, 365]) {
      expect(overviewFrom(days, now)).toBe(Date.UTC(2026, 0, 3) - days * DAY);
    }
  });

  test("durations show the largest three units", () => {
    expect(durationParts(50_000)).toEqual([[50, "sec"]]);
    expect(durationParts(60_000)).toEqual([[1, "min"]]);
    expect(durationParts(0)).toEqual([[0, "min"]]);
    expect(durationParts(90 * 60_000)).toEqual([[1, "hr"], [30, "min"]]);
    expect(durationParts(56 * DAY + 4 * 3_600_000 + 60_000)).toEqual([[1, "mo"], [26, "d"], [4, "hr"]]);
    expect(durationParts(365 * DAY + 2 * 3_600_000)).toEqual([[1, "yr"]]);
  });

  test("session progress", () => {
    const s = { phase: "running" as const, range_start: 0, range_end: 10 * DAY, clock_time: 2.5 * DAY };
    expect(progressOf(s)).toEqual({ share: 0.25, daysLeft: 8 });
    expect(progressOf({ ...s, phase: "finished" })).toEqual({ share: 1, daysLeft: 0 });
  });

  test("months have no gaps", () => {
    const out = fillMonths([{ month: "2025-11", n: 1 }, { month: "2026-02", n: 2 }], (month) => ({ month, n: 0 }));
    expect(out.map((m) => `${m.month}:${m.n}`)).toEqual(["2025-11:1", "2025-12:0", "2026-01:0", "2026-02:2"]);
  });

  test("average gain per traded month, week and day", () => {
    // Fri 2 Jan and Mon 5 Jan 2026 are different weeks of one month.
    const daily = [{ date: "2026-01-02", net: 106.56, trades: 1 }, { date: "2026-01-05", net: -8.4, trades: 1 }];
    const a = periodAverages(daily);
    expect(a.month).toBeCloseTo(98.16);
    expect(a.week).toBeCloseTo(49.08);
    expect(a.day).toBeCloseTo(49.08);
    expect(periodAverages([])).toEqual({ month: null, week: null, day: null });
  });

  test("query strings drop empty values", () => {
    expect(queryString({ a: "", b: undefined, c: 0, d: "x y" })).toBe("?c=0&d=x+y");
    expect(queryString({})).toBe("");
  });

  test("axis ticks cover the data with round steps", () => {
    expect(ticks(0, 119)).toEqual([0, 50, 100, 150]);
    expect(ticks(-8.4, 106.56)).toEqual([-50, 0, 50, 100, 150]);
  });
});
