// The figures of a normal (practice) session's dashboard, from its closed trades and what the terminal
// recorded. Days are trading days (5 pm New York) of the replay's own time. Pure.
import { bestDayShare, dailyResults, stopShare, tradingDay, tradingDays, type Day } from "../challenge";
import type { Analytics } from "./insights";
import { liveTrades, type ReplaySession, type ReplayTrade } from "./stats";

export interface RecordedEquity {
  /** At the last save, open positions included. */
  current: number;
  highest: number;
  /** Replay time (ms) recording began. */
  since: number;
  /** The session had already traded by then, so earlier highs are unknown. */
  partial: boolean;
}

/** The account's equity as the terminal saved it (replay-session-account.js); null when it never did. */
export function recordedEquity(state: unknown): RecordedEquity | null {
  const account = (state as { account?: Record<string, unknown> } | null | undefined)?.account;
  const { equity, peakEquity, equitySince, equityPartial } = account ?? {};
  const known = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (!known(equity) || !known(peakEquity) || !known(equitySince)) return null;
  return { current: equity, highest: peakEquity, since: equitySince * 1000, partial: equityPartial === true };
}

type DayRow = Day & { day: string };

export function sessionFigures(session: Pick<ReplaySession, "starting_balance" | "clock_time" | "state">, analytics: Pick<Analytics, "equity">, all: ReplayTrade[]) {
  const trades = liveTrades(all);
  const days = dailyResults(trades.map((t) => ({ closedAt: t.exit_time, netPnl: t.net })));
  const byDate: DayRow[] = [...days].map(([day, d]) => ({ day, ...d })).sort((a, b) => a.day.localeCompare(b.day));
  const latestDay = byDate.at(-1) ?? null;
  const worstDay = byDate.filter((d) => d.net < 0).sort((a, b) => a.net - b.net)[0] ?? null;
  const highestBalance = Math.max(session.starting_balance, ...analytics.equity.map((p) => p.balance));
  const equity = recordedEquity(session.state);
  return {
    days,
    latestDay,
    worstDay,
    highestBalance,
    equity: equity && { ...equity, highest: Math.max(equity.highest, highestBalance) },
    tradingDays: tradingDays(trades.map((t) => t.entry_time)),
    bestDayShare: bestDayShare(days),
    stopShare: stopShare(trades.map((t) => ({ hadStop: t.initial_risk === undefined ? undefined : t.initial_risk !== null }))),
    /** Where the calendar opens. */
    home: latestDay ? { day: latestDay.day, label: "Latest trade" } : { day: tradingDay(session.clock_time), label: "Replay date" },
    share: (n: number) => (session.starting_balance > 0 ? (Math.abs(n) / session.starting_balance) * 100 : 0),
  };
}
