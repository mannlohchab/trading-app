// Statistics of a replay session, computed from its closed trades: the numbers a trader reviews after
// a manual backtest (win rate, profit factor, expectancy, R multiples, drawdown, streaks) and the
// breakdowns that show where the edge is (direction, exit, weekday, trading session, month).

export interface AnalyticsTrade {
  side: "long" | "short";
  entryTime: number;
  exitTime: number;
  pnl: number;
  rMultiple: number | null;
  exitReason: string;
}

export interface GroupStats {
  key: string;
  label: string;
  trades: number;
  wins: number;
  winRate: number | null;
  netPnl: number;
  avgR: number | null;
}

export interface EquityPoint {
  time: number;
  equity: number;
  /** Fall from the highest equity so far, in percent (0 or positive). */
  drawdownPct: number;
}

export interface ReplayAnalytics {
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  /** Percent of trades that made money; null with no trades. */
  winRate: number | null;
  netPnl: number;
  /** Net profit as a percentage of the starting balance. */
  returnPct: number;
  grossProfit: number;
  grossLoss: number;
  /** Gross profit over gross loss; null when there is no losing trade to divide by. */
  profitFactor: number | null;
  /** Average profit per trade. */
  expectancy: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  /** Average win over average loss. */
  payoff: number | null;
  avgR: number | null;
  totalR: number | null;
  /** Trades that had a stop, so an R multiple. */
  tradesWithR: number;
  best: number | null;
  worst: number | null;
  maxDrawdown: number;
  maxDrawdownPct: number;
  maxWinStreak: number;
  maxLossStreak: number;
  /** Positive: wins in a row right now; negative: losses. */
  currentStreak: number;
  avgHoldMs: number | null;
  avgWinHoldMs: number | null;
  avgLossHoldMs: number | null;
  equity: EquityPoint[];
  bySide: GroupStats[];
  byReason: GroupStats[];
  byWeekday: GroupStats[];
  bySession: GroupStats[];
  byMonth: GroupStats[];
  /** R multiples in bins, for the distribution chart. */
  rBins: { from: number; to: number; count: number }[];
}

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

function group(key: string, label: string, trades: AnalyticsTrade[]): GroupStats {
  const wins = trades.filter((t) => t.pnl > 0).length;
  return {
    key,
    label,
    trades: trades.length,
    wins,
    winRate: trades.length ? (wins / trades.length) * 100 : null,
    netPnl: trades.reduce((sum, t) => sum + t.pnl, 0),
    avgR: mean(trades.flatMap((t) => (t.rMultiple === null ? [] : [t.rMultiple]))),
  };
}

function groupBy(trades: AnalyticsTrade[], keys: { key: string; label: string }[], keyOf: (t: AnalyticsTrade) => string, keepEmpty = false): GroupStats[] {
  const buckets = new Map<string, AnalyticsTrade[]>(keys.map((k) => [k.key, []]));
  for (const t of trades) buckets.get(keyOf(t))?.push(t);
  return keys.map((k) => group(k.key, k.label, buckets.get(k.key)!)).filter((g) => keepEmpty || g.trades > 0);
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The forex session a moment falls in, by UTC hour. */
export function sessionOf(time: number): "asia" | "london" | "newyork" {
  const hour = new Date(time).getUTCHours();
  if (hour >= 7 && hour < 12) return "london";
  if (hour >= 12 && hour < 21) return "newyork";
  return "asia";
}

const REASONS = [
  { key: "TP", label: "Take profit" },
  { key: "SL", label: "Stop loss" },
  { key: "MANUAL", label: "Closed by hand" },
  { key: "END", label: "Session end" },
];

function rBins(values: number[]): ReplayAnalytics["rBins"] {
  if (!values.length) return [];
  // Half-R bins from -3R to +5R; anything beyond lands in the outer bins.
  const lo = -3;
  const hi = 5;
  const step = 0.5;
  const bins = Array.from({ length: (hi - lo) / step }, (_, i) => ({ from: lo + i * step, to: lo + (i + 1) * step, count: 0 }));
  for (const v of values) {
    const index = Math.min(bins.length - 1, Math.max(0, Math.floor((v - lo) / step)));
    bins[index]!.count++;
  }
  const first = bins.findIndex((b) => b.count > 0);
  const last = bins.length - 1 - [...bins].reverse().findIndex((b) => b.count > 0);
  // Keep the zero line in view so wins and losses read as sides of it.
  return bins.slice(Math.min(first, bins.findIndex((b) => b.to > 0) - 1), Math.max(last, bins.findIndex((b) => b.from >= 0)) + 1);
}

/** `trades` in any order; they are analysed in the order they closed. */
export function analyzeTrades(input: AnalyticsTrade[], startingBalance: number, startTime?: number): ReplayAnalytics {
  const trades = [...input].sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  const winners = trades.filter((t) => t.pnl > 0);
  const losers = trades.filter((t) => t.pnl < 0);
  const grossProfit = winners.reduce((sum, t) => sum + t.pnl, 0);
  const grossLoss = Math.abs(losers.reduce((sum, t) => sum + t.pnl, 0));
  const netPnl = grossProfit - grossLoss;
  const rs = trades.flatMap((t) => (t.rMultiple === null ? [] : [t.rMultiple]));
  const avgWin = mean(winners.map((t) => t.pnl));
  const avgLoss = mean(losers.map((t) => t.pnl));

  // Equity after each close, with the drawdown from the running peak.
  const equity: EquityPoint[] = [];
  let balance = startingBalance;
  let peak = startingBalance;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  if (trades.length) equity.push({ time: Math.min(startTime ?? trades[0]!.entryTime, trades[0]!.entryTime), equity: startingBalance, drawdownPct: 0 });
  let maxWinStreak = 0;
  let maxLossStreak = 0;
  let streak = 0;
  for (const t of trades) {
    balance += t.pnl;
    peak = Math.max(peak, balance);
    const drawdown = peak - balance;
    const drawdownPct = peak > 0 ? (drawdown / peak) * 100 : 0;
    maxDrawdown = Math.max(maxDrawdown, drawdown);
    maxDrawdownPct = Math.max(maxDrawdownPct, drawdownPct);
    equity.push({ time: t.exitTime, equity: balance, drawdownPct });
    if (t.pnl > 0) streak = streak > 0 ? streak + 1 : 1;
    else if (t.pnl < 0) streak = streak < 0 ? streak - 1 : -1;
    else streak = 0;
    maxWinStreak = Math.max(maxWinStreak, streak);
    maxLossStreak = Math.max(maxLossStreak, -streak);
  }

  const hold = (list: AnalyticsTrade[]) => mean(list.map((t) => t.exitTime - t.entryTime));
  const months = [...new Set(trades.map((t) => new Date(t.exitTime).toISOString().slice(0, 7)))];

  return {
    trades: trades.length,
    wins: winners.length,
    losses: losers.length,
    breakeven: trades.length - winners.length - losers.length,
    winRate: trades.length ? (winners.length / trades.length) * 100 : null,
    netPnl,
    returnPct: startingBalance > 0 ? (netPnl / startingBalance) * 100 : 0,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    expectancy: trades.length ? netPnl / trades.length : null,
    avgWin,
    avgLoss,
    payoff: avgWin !== null && avgLoss !== null && avgLoss !== 0 ? avgWin / Math.abs(avgLoss) : null,
    avgR: mean(rs),
    totalR: rs.length ? rs.reduce((a, b) => a + b, 0) : null,
    tradesWithR: rs.length,
    best: trades.length ? Math.max(...trades.map((t) => t.pnl)) : null,
    worst: trades.length ? Math.min(...trades.map((t) => t.pnl)) : null,
    maxDrawdown,
    maxDrawdownPct,
    maxWinStreak,
    maxLossStreak,
    currentStreak: streak,
    avgHoldMs: hold(trades),
    avgWinHoldMs: hold(winners),
    avgLossHoldMs: hold(losers),
    equity,
    bySide: groupBy(trades, [{ key: "long", label: "Long" }, { key: "short", label: "Short" }], (t) => t.side, true),
    byReason: groupBy(trades, REASONS, (t) => t.exitReason),
    byWeekday: groupBy(trades, [1, 2, 3, 4, 5, 6, 0].map((d) => ({ key: String(d), label: WEEKDAYS[d]! })), (t) => String(new Date(t.entryTime).getUTCDay())),
    bySession: groupBy(
      trades,
      [
        { key: "asia", label: "Asia" },
        { key: "london", label: "London" },
        { key: "newyork", label: "New York" },
      ],
      (t) => sessionOf(t.entryTime),
      true,
    ),
    byMonth: groupBy(
      trades,
      months.map((m) => ({ key: m, label: new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) })),
      (t) => new Date(t.exitTime).toISOString().slice(0, 7),
    ),
    rBins: rBins(rs),
  };
}
