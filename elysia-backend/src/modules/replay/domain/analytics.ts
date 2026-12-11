// Session analytics: one canonical copy of the maths, pure functions over a session's closed trades.
// The dashboard, the CSV export and the public share all read the result of computeAnalytics.
// Daily P&L, months and weekdays follow the exit time; hour and trading session follow the entry time.
// All times are Unix milliseconds in UTC.

export type AnalyticsTrade = {
  symbol_key: string;
  side: 'LONG' | 'SHORT';
  entry_time: number;
  exit_time: number;
  net: number;
  r_multiple: number | null;
  tags: string[];
  playbook_id: string | null;
};

export type AnalyticsFilter = {
  symbol?: string;
  side?: 'LONG' | 'SHORT';
  tag?: string;
  playbook?: string;
  /** Inclusive bounds on the exit time. */
  from?: number;
  to?: number;
};

export type BreakdownRow = { key: string; trades: number; wins: number; net: number; win_rate: number };

export type Analytics = {
  summary: {
    trades: number;
    wins: number;
    losses: number;
    win_rate: number;
    net: number;
    return_pct: number;
    gross_profit: number;
    gross_loss: number;
    /** Null when there are no losing trades. */
    profit_factor: number | null;
    expectancy: number;
    avg_win: number;
    avg_loss: number;
    avg_r: number | null;
    best: number;
    worst: number;
    max_drawdown: number;
    max_drawdown_pct: number;
    max_win_streak: number;
    max_loss_streak: number;
  };
  equity: { t: number; balance: number }[];
  daily: { date: string; net: number; trades: number }[];
  breakdowns: Record<'weekday' | 'hour' | 'month' | 'session' | 'symbol' | 'side' | 'tag' | 'playbook', BreakdownRow[]>;
};

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Asia / London / New York by UTC hour of entry. */
export function tradingSession(entryTime: number): string {
  const h = new Date(entryTime).getUTCHours();
  if (h < 7) return 'Asia';
  if (h < 13) return 'London';
  if (h < 21) return 'New York';
  return 'Off hours';
}

const round = (n: number, dp = 6) => Math.round(n * 10 ** dp) / 10 ** dp;

export function filterTrades<T extends AnalyticsTrade>(trades: T[], f: AnalyticsFilter): T[] {
  return trades.filter(t =>
    (!f.symbol || t.symbol_key === f.symbol) &&
    (!f.side || t.side === f.side) &&
    (!f.tag || t.tags.includes(f.tag)) &&
    (!f.playbook || t.playbook_id === f.playbook) &&
    (f.from === undefined || t.exit_time >= f.from) &&
    (f.to === undefined || t.exit_time <= f.to));
}

function breakdown(trades: AnalyticsTrade[], keysOf: (t: AnalyticsTrade) => string[], order?: string[]): BreakdownRow[] {
  const map = new Map<string, { trades: number; wins: number; net: number }>();
  for (const t of trades) {
    for (const key of keysOf(t)) {
      const row = map.get(key) ?? { trades: 0, wins: 0, net: 0 };
      row.trades += 1;
      if (t.net > 0) row.wins += 1;
      row.net += t.net;
      map.set(key, row);
    }
  }
  const rows = [...map].map(([key, r]) => ({
    key, trades: r.trades, wins: r.wins, net: round(r.net, 4), win_rate: round(r.wins / r.trades, 4),
  }));
  if (order) return rows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  return rows.sort((a, b) => a.key.localeCompare(b.key));
}

export function computeAnalytics(allTrades: AnalyticsTrade[], startingBalance: number, filter: AnalyticsFilter = {}): Analytics {
  const trades = filterTrades(allTrades, filter).sort((a, b) => a.exit_time - b.exit_time);
  const wins = trades.filter(t => t.net > 0);
  const losses = trades.filter(t => t.net < 0);
  const grossProfit = wins.reduce((s, t) => s + t.net, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.net, 0));
  const net = trades.reduce((s, t) => s + t.net, 0);
  const rs = trades.map(t => t.r_multiple).filter((r): r is number => r !== null);

  // Equity curve, drawdown from the running peak (starting balance counts as the first peak).
  let balance = startingBalance;
  let peak = startingBalance;
  let maxDd = 0;
  let maxDdPct = 0;
  const equity = [{ t: trades[0]?.entry_time ?? 0, balance: startingBalance }];
  for (const t of trades) {
    balance += t.net;
    equity.push({ t: t.exit_time, balance: round(balance, 4) });
    peak = Math.max(peak, balance);
    const dd = peak - balance;
    if (dd > maxDd) { maxDd = dd; maxDdPct = peak > 0 ? dd / peak : 0; }
  }

  let winStreak = 0, lossStreak = 0, maxWin = 0, maxLoss = 0;
  for (const t of trades) {
    if (t.net > 0) { winStreak += 1; lossStreak = 0; } else if (t.net < 0) { lossStreak += 1; winStreak = 0; } else { winStreak = 0; lossStreak = 0; }
    maxWin = Math.max(maxWin, winStreak);
    maxLoss = Math.max(maxLoss, lossStreak);
  }

  const dailyMap = new Map<string, { net: number; trades: number }>();
  for (const t of trades) {
    const date = new Date(t.exit_time).toISOString().slice(0, 10);
    const d = dailyMap.get(date) ?? { net: 0, trades: 0 };
    d.net += t.net;
    d.trades += 1;
    dailyMap.set(date, d);
  }

  const n = trades.length;
  const sessionOrder = ['Asia', 'London', 'New York', 'Off hours'];
  return {
    summary: {
      trades: n,
      wins: wins.length,
      losses: losses.length,
      win_rate: n ? round(wins.length / n, 4) : 0,
      net: round(net, 4),
      return_pct: startingBalance > 0 ? round(net / startingBalance, 6) : 0,
      gross_profit: round(grossProfit, 4),
      gross_loss: round(grossLoss, 4),
      profit_factor: grossLoss > 0 ? round(grossProfit / grossLoss, 4) : null,
      expectancy: n ? round(net / n, 4) : 0,
      avg_win: wins.length ? round(grossProfit / wins.length, 4) : 0,
      avg_loss: losses.length ? round(-grossLoss / losses.length, 4) : 0,
      avg_r: rs.length ? round(rs.reduce((s, r) => s + r, 0) / rs.length, 4) : null,
      best: n ? Math.max(...trades.map(t => t.net)) : 0,
      worst: n ? Math.min(...trades.map(t => t.net)) : 0,
      max_drawdown: round(maxDd, 4),
      max_drawdown_pct: round(maxDdPct, 6),
      max_win_streak: maxWin,
      max_loss_streak: maxLoss,
    },
    equity,
    daily: [...dailyMap].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({ date, net: round(d.net, 4), trades: d.trades })),
    breakdowns: {
      weekday: breakdown(trades, t => [WEEKDAYS[new Date(t.exit_time).getUTCDay()]!], WEEKDAYS),
      hour: breakdown(trades, t => [String(new Date(t.entry_time).getUTCHours()).padStart(2, '0')]),
      month: breakdown(trades, t => [new Date(t.exit_time).toISOString().slice(0, 7)]),
      session: breakdown(trades, t => [tradingSession(t.entry_time)], sessionOrder),
      symbol: breakdown(trades, t => [t.symbol_key]),
      side: breakdown(trades, t => [t.side]),
      tag: breakdown(trades, t => t.tags),
      playbook: breakdown(trades, t => (t.playbook_id ? [t.playbook_id] : [])),
    },
  };
}

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formulas in user-written text.
  if (/^[=+\-@\t\r]/.test(s) && typeof v === 'string') s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export type CsvTrade = AnalyticsTrade & {
  seq: number; qty: number; entry_price: number; exit_price: number; gross: number; charges: number;
  exit_reason: string | null; notes: string | null;
};

export function tradesToCsv(trades: CsvTrade[]): string {
  const head = ['seq', 'symbol', 'side', 'qty', 'entry_time', 'entry_price', 'exit_time', 'exit_price', 'gross', 'charges', 'net', 'r_multiple', 'exit_reason', 'tags', 'playbook', 'notes'];
  const lines = trades.map(t => [
    t.seq, t.symbol_key, t.side, t.qty, new Date(t.entry_time).toISOString(), t.entry_price,
    new Date(t.exit_time).toISOString(), t.exit_price, t.gross, t.charges, t.net, t.r_multiple,
    t.exit_reason, t.tags.join('|'), t.playbook_id, t.notes,
  ].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\n') + '\n';
}
