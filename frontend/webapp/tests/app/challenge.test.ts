import { describe, expect, test } from "bun:test";
import { bestDayShare, calendarMonth, challengeFigures, dailyResults, shiftMonth, stopShare, tradingDays, untilReset } from "../../app/lib/challenge";
import type { Challenge } from "../../app/lib/types";

const challenge: Challenge = {
  profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 10, status: "ACTIVE",
  targetBalance: "11000", maxLossEquity: "9000", dailyLossEquity: "9700", dayStartEquity: "10200", dayEnd: 0,
};

describe("challengeFigures", () => {
  test("counts banked profit for the target and open positions for the loss limits", () => {
    const f = challengeFigures(challenge, { startingBalance: 10_000, cashBalance: 10_250, equity: 9_950 });
    expect(f.profit).toBe(250);
    expect(f.toTarget).toBe(750);
    expect(f.targetShare).toBe(0.25);
    expect(f.openPnl).toBe(-300);
    expect(f.daily).toEqual({ floor: 9700, limit: 500, used: 250, left: 250, share: 0.5 });
    expect(f.total).toEqual({ floor: 9000, limit: 1000, used: 50, left: 950, share: 0.05 });
  });

  test("never goes below nothing used or past the limit", () => {
    const up = challengeFigures(challenge, { startingBalance: 10_000, cashBalance: 12_000, equity: 12_000 });
    expect([up.targetShare, up.toTarget, up.total.used, up.daily.share]).toEqual([1, 0, 0, 0]);
    const down = challengeFigures(challenge, { startingBalance: 10_000, cashBalance: 8_800, equity: 8_800 });
    expect([down.targetShare, down.total.left, down.total.share]).toEqual([0, 0, 1]);
  });

  test("leaves the limits unread while a position has no price", () => {
    const f = challengeFigures(challenge, { startingBalance: 10_000, cashBalance: 10_000, equity: null });
    expect([f.openPnl, f.daily.used, f.daily.left, f.daily.share]).toEqual([null, null, null, 0]);
  });
});

test("tradingDays splits days at 17:00 New York", () => {
  const before = Date.parse("2026-12-28T21:59:00Z"); // 16:59 New York
  const after = Date.parse("2026-12-28T22:01:00Z");
  expect(tradingDays([before, after])).toBe(2);
  expect(tradingDays([after, after + 3_600_000])).toBe(1);
});

test("untilReset", () => {
  expect(untilReset(9 * 3_600_000 + 54 * 60_000 + 9_000, 0)).toBe("09:54:09");
  expect(untilReset(0, 1)).toBe("Restarting…");
});

test("the calendar totals closed trades by trading day and week", () => {
  const days = dailyResults([
    { closedAt: Date.parse("2026-12-01T12:00:00Z"), netPnl: 30 },
    { closedAt: Date.parse("2026-12-01T13:00:00Z"), netPnl: -10 },
    { closedAt: Date.parse("2026-12-08T23:00:00Z"), netPnl: 60 }, // after 17:00: the 9th
  ]);
  const { weeks, total } = calendarMonth("2026-12", days);
  expect(weeks).toHaveLength(5);
  expect(weeks[0]!.cells[2]).toEqual({ key: "2026-12-01", date: 1, day: { net: 20, trades: 2 } });
  expect(weeks[1]!.cells[3]!.day).toEqual({ net: 60, trades: 1 });
  expect(total).toEqual({ net: 80, trades: 3, days: 2 });
  expect(bestDayShare(days)).toBe(0.75);
  expect(bestDayShare(new Map())).toBeNull();
  expect([shiftMonth("2026-12", 1), shiftMonth("2027-01", -1)]).toEqual(["2027-01", "2026-12"]);
});

test("stopShare", () => {
  expect(stopShare([{ hadStop: true }, { hadStop: false }])).toBe(0.5);
  expect(stopShare([{}])).toBeNull();
});
