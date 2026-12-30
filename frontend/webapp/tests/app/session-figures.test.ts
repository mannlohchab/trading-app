import { describe, expect, test } from "bun:test";
import { recordedEquity, sessionFigures } from "../../app/lib/backtests/session-figures";
import type { ReplayTrade } from "../../app/lib/backtests/stats";

const at = (iso: string) => Date.parse(iso);
const trade = (seq: number, net: number, exit: string, more: Partial<ReplayTrade> = {}): ReplayTrade => ({
  seq, symbol_key: "FX:EURUSD", side: "LONG", qty: 1, entry_price: 1, exit_price: 1, entry_time: at(exit) - 60_000,
  exit_time: at(exit), gross: net, charges: 0, net, r_multiple: null, initial_risk: null, exit_reason: null, ...more,
});
const session = { starting_balance: 10_000, clock_time: at("2025-05-20T12:00:00Z"), state: {} };
const curve = (...balances: number[]) => ({ equity: balances.map((balance, t) => ({ t, balance })) });

describe("sessionFigures", () => {
  test("cuts days at 5 pm New York and leaves voided trades out", () => {
    const f = sessionFigures(session, curve(10_000, 10_100, 9_800), [
      trade(1, 100, "2025-03-04T21:59:00Z", { initial_risk: 50 }), // 16:59 New York: 4 March
      trade(2, -300, "2025-03-04T22:01:00Z", { entry_time: at("2025-03-04T21:00:00Z") }), // 17:01: 5 March
      trade(3, -900, "2025-03-05T15:00:00Z", { voided_at: 1 }),
    ]);
    expect([...f.days.keys()]).toEqual(["2025-03-04", "2025-03-05"]);
    expect([f.worstDay?.day, f.worstDay?.net, f.latestDay?.day, f.latestDay?.net]).toEqual(["2025-03-05", -300, "2025-03-05", -300]);
    expect(f.share(f.worstDay!.net)).toBe(3);
    expect(f.highestBalance).toBe(10_100);
    expect(f.tradingDays).toBe(1); // both were opened on 4 March
    expect(f.stopShare).toBe(0.5);
    expect(f.home).toEqual({ day: "2025-03-05", label: "Latest trade" });
  });

  test("with no trades opens on the replay's month and claims nothing", () => {
    const f = sessionFigures(session, curve(10_000), []);
    expect([f.worstDay, f.latestDay, f.bestDayShare, f.stopShare, f.equity, f.tradingDays]).toEqual([null, null, null, null, null, 0]);
    expect(f.highestBalance).toBe(10_000);
    expect(f.home).toEqual({ day: "2025-05-20", label: "Replay date" });
  });

  test("has no worst day without a losing one", () => {
    expect(sessionFigures(session, curve(10_000, 10_050), [trade(1, 50, "2025-03-04T12:00:00Z")]).worstDay).toBeNull();
  });

  test("reads the recorded equity, never below the highest balance", () => {
    const state = { account: { equity: 9_900, peakEquity: 10_020, equitySince: 1_700_000_000, equityPartial: true } };
    expect(sessionFigures({ ...session, state }, curve(10_000, 10_300), []).equity).toEqual({ current: 9_900, highest: 10_300, since: 1_700_000_000_000, partial: true });
  });

  test("reads an old or odd state as not recorded", () => {
    for (const state of [undefined, null, {}, { account: null }, { account: { v: 2, books: {} } }, { account: { equity: "1", peakEquity: 2, equitySince: 3 } }])
      expect(recordedEquity(state)).toBeNull();
  });
});
