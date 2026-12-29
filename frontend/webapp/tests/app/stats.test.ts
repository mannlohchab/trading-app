import { expect, test } from "bun:test";
import { computeAnalytics } from "../../../../elysia-backend/src/modules/replay/domain/analytics";
import { computeStats, equityCurve, type ReplayTrade } from "../../app/lib/backtests/stats";

const t = (seq: number, net: number, exit: number, r: number | null = null, voided: number | null = null): ReplayTrade => ({
  seq, symbol_key: "FX:EURUSD", side: "LONG", qty: 1, entry_price: 1, exit_price: 1, entry_time: exit - 1, exit_time: exit,
  gross: net, charges: 0, net, r_multiple: r, exit_reason: null, voided_at: voided,
});

test("empty session", () => {
  const s = computeStats([], 10_000);
  expect(s.trades).toBe(0);
  expect(s.winRate).toBeNull();
  expect(s.profitFactor).toBeNull();
  expect(s.maxDrawdown).toBe(0);
});

test("stats over wins and losses, ignoring voided trades", () => {
  const trades = [t(0, 300, 10, 1.5), t(1, -100, 20, -1), t(2, -200, 30, -2), t(3, 500, 40, 2), t(4, 9999, 50, 9, 123)];
  const s = computeStats(trades, 1000);
  expect(s.trades).toBe(4);
  expect(s.wins).toBe(2);
  expect(s.winRate).toBe(50);
  expect(s.net).toBe(500);
  expect(s.profitFactor).toBeCloseTo(800 / 300);
  expect(s.expectancy).toBe(125);
  expect(s.avgR).toBeCloseTo(0.125);
  // equity 1000 → 1300 → 1200 → 1000 → 1500: deepest fall is 300 from the 1300 peak
  expect(s.maxDrawdown).toBe(300);
  expect(s.maxDrawdownPct).toBeCloseTo((300 / 1300) * 100);
  expect(s.best?.seq).toBe(3);
  expect(s.worst?.seq).toBe(2);
});

test("equity curve starts at the balance and orders by exit time", () => {
  const curve = equityCurve([t(1, -50, 30), t(0, 100, 20)], 1000, 5);
  expect(curve).toEqual([{ time: 5, equity: 1000 }, { time: 20, equity: 1100 }, { time: 30, equity: 1050 }]);
});

test("local replay stats agree with the API when cash and percentage drawdowns peak separately", () => {
  const trades = [t(0, -50, 10), t(1, 950, 20), t(2, -100, 30)];
  const local = computeStats(trades, 100);
  const { summary } = computeAnalytics(trades.map(row => ({ ...row, tags: [], playbook_id: null })), 100);
  expect(local.maxDrawdown).toBe(100);
  expect(local.maxDrawdownPct).toBe(50);
  expect(local.maxDrawdown).toBe(summary.max_drawdown);
  expect(local.maxDrawdownPct).toBe(summary.max_drawdown_pct * 100);
  expect(local.net).toBe(summary.net);
  expect(local.winRate).toBeCloseTo(summary.win_rate * 100, 2);
  expect(local.profitFactor).toBeCloseTo(summary.profit_factor!, 4);
  expect(local.expectancy).toBeCloseTo(summary.expectancy, 4);
});
