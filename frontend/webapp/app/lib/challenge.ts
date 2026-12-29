// The figures of a prop firm challenge dashboard, from what the server judges the account by.
import type { Account, Challenge } from "./types";

/** How much of a loss limit is used. `floor` is the equity at which the challenge fails. */
export interface LossLimit {
  floor: number;
  limit: number;
  used: number | null;
  left: number | null;
  /** 0 to 1. */
  share: number;
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));

function lossLimit(from: number, floor: number, equity: number | null): LossLimit {
  const limit = from - floor;
  const used = equity == null ? null : Math.max(0, from - equity);
  return { floor, limit, used, left: equity == null ? null : Math.max(0, equity - floor), share: used == null || limit <= 0 ? 0 : clamp(used / limit) };
}

export function challengeFigures(challenge: Challenge, account: Pick<Account, "startingBalance" | "cashBalance" | "equity">) {
  const start = account.startingBalance;
  const target = Number(challenge.targetBalance);
  // Only banked profit counts towards the target.
  const profit = account.cashBalance - start;
  return {
    profit,
    profitPct: start > 0 ? (profit / start) * 100 : 0,
    targetProfit: target - start,
    toTarget: Math.max(0, target - account.cashBalance),
    targetShare: target > start ? clamp(profit / (target - start)) : 0,
    openPnl: account.equity == null ? null : account.equity - account.cashBalance,
    daily: lossLimit(Number(challenge.dayStartEquity), Number(challenge.dailyLossEquity), account.equity),
    total: lossLimit(start, Number(challenge.maxLossEquity), account.equity),
  };
}

// A trading day runs from 17:00 to 17:00 New York, so seven hours later is that day's date there.
const newYorkDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
/** "2026-12-29": the trading day a moment falls in. */
export const tradingDay = (time: number) => newYorkDate.format(time + 7 * 3_600_000);

/** Trading days on which at least one trade was opened. */
export const tradingDays = (openedAt: number[]) => new Set(openedAt.map(tradingDay)).size;

export interface Day {
  net: number;
  trades: number;
}

/** Closed profit and loss of each trading day. */
export function dailyResults(trades: { closedAt: number; netPnl: number }[]): Map<string, Day> {
  const days = new Map<string, Day>();
  for (const t of trades) {
    const key = tradingDay(t.closedAt);
    const day = days.get(key) ?? { net: 0, trades: 0 };
    days.set(key, { net: day.net + t.netPnl, trades: day.trades + 1 });
  }
  return days;
}

const sum = (days: (Day | undefined)[]): Day => days.reduce<Day>((all, d) => ({ net: all.net + (d?.net ?? 0), trades: all.trades + (d?.trades ?? 0) }), { net: 0, trades: 0 });

/** The weeks of a month (`month` is "2026-12"), Sunday first, each with its total; `total` also counts the days traded. */
export function calendarMonth(month: string, days: Map<string, Day>) {
  const [year, index] = month.split("-").map(Number) as [number, number];
  const lead = new Date(Date.UTC(year, index - 1, 1)).getUTCDay();
  const length = new Date(Date.UTC(year, index, 0)).getUTCDate();
  const cells = Array.from({ length: Math.ceil((lead + length) / 7) * 7 }, (_, i) => {
    const date = i - lead + 1;
    if (date < 1 || date > length) return null;
    const key = `${month}-${String(date).padStart(2, "0")}`;
    return { key, date, day: days.get(key) };
  });
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => {
    const week = cells.slice(i * 7, i * 7 + 7);
    return { cells: week, total: sum(week.map((c) => c?.day)) };
  });
  const traded = cells.flatMap((c) => (c?.day ? [c.day] : []));
  return { weeks, total: { ...sum(traded), days: traded.length } };
}

export const shiftMonth = (month: string, by: number) => {
  const [year, index] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7);
};

/** The best day's part of everything the winning days made (0 to 1); null before a winning day. */
export function bestDayShare(days: Map<string, Day>): number | null {
  const won = [...days.values()].map((d) => d.net).filter((n) => n > 0);
  return won.length ? Math.max(...won) / won.reduce((a, b) => a + b, 0) : null;
}

/** The part of the trades that had a stop (0 to 1); null when there is none to tell from. */
export function stopShare(trades: { hadStop?: boolean }[]): number | null {
  const known = trades.filter((t) => t.hadStop !== undefined);
  return known.length ? known.filter((t) => t.hadStop).length / known.length : null;
}

/** "09:54:09" until the daily limit restarts. */
export function untilReset(dayEnd: number, now: number): string {
  const seconds = Math.ceil((dayEnd - now) / 1000);
  if (seconds <= 0) return "Restarting…";
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map((n) => String(n).padStart(2, "0")).join(":");
}
