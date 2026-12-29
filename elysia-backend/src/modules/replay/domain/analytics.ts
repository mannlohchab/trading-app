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
  /** When the trade was taken in real time; orders trades that come from several sessions. */
  taken_at?: number;
};

export type AnalyticsFilter = {
  symbol?: string;
  side?: 'LONG' | 'SHORT';
  tag?: string;
  playbook?: string;
  /** Inclusive bounds on the exit time. */
  from?: number;
  to?: number;
  /** Any of these (cross-session filters). */
  symbols?: string[];
  tags?: string[];
  outcome?: 'win' | 'loss';
  /** Weekdays of the entry, 0 = Sunday, in `timezone`. */
  weekdays?: number[];
  /** Entry time of day in minutes after midnight in `timezone`, inclusive; from > to wraps midnight. */
  timeFrom?: number;
  timeTo?: number;
  /** IANA zone for weekdays, hours, days and months. UTC when absent. */
  timezone?: string;
};

/** `profit` is the sum of the winning trades, `loss` of the losing ones (zero or below); net is both. */
export type BreakdownRow = { key: string; trades: number; wins: number; net: number; win_rate: number; profit: number; loss: number };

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

export type LocalTime = { date: string; month: string; weekday: number; hour: number; minute: number };

/** Calendar parts of an instant in a zone (UTC by default). The returned function reuses one formatter. */
export function localClock(timezone?: string): (ms: number) => LocalTime {
  if (!timezone || timezone === 'UTC') {
    return ms => {
      const d = new Date(ms);
      const date = d.toISOString().slice(0, 10);
      return { date, month: date.slice(0, 7), weekday: d.getUTCDay(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
    };
  }
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23', weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  return ms => {
    const parts = Object.fromEntries(format.formatToParts(ms).map(p => [p.type, p.value]));
    const month = `${parts.year}-${parts.month}`;
    return { date: `${month}-${parts.day}`, month, weekday: WEEKDAYS.indexOf(parts.weekday!), hour: Number(parts.hour), minute: Number(parts.minute) };
  };
}

export function filterTrades<T extends AnalyticsTrade>(trades: T[], f: AnalyticsFilter): T[] {
  const byClock = f.weekdays?.length || f.timeFrom !== undefined || f.timeTo !== undefined;
  const clock = byClock ? localClock(f.timezone) : null;
  const inClock = (t: AnalyticsTrade) => {
    if (!clock) return true;
    const at = clock(t.entry_time);
    if (f.weekdays?.length && !f.weekdays.includes(at.weekday)) return false;
    const minutes = at.hour * 60 + at.minute, from = f.timeFrom ?? 0, to = f.timeTo ?? 1439;
    return from <= to ? minutes >= from && minutes <= to : minutes >= from || minutes <= to;
  };
  return trades.filter(t =>
    (!f.symbols?.length || f.symbols.includes(t.symbol_key)) &&
    (!f.tags?.length || f.tags.some(tag => t.tags.includes(tag))) &&
    (!f.outcome || (f.outcome === 'win' ? t.net > 0 : t.net < 0)) &&
    inClock(t) &&
    (!f.symbol || t.symbol_key === f.symbol) &&
    (!f.side || t.side === f.side) &&
    (!f.tag || t.tags.includes(f.tag)) &&
    (!f.playbook || t.playbook_id === f.playbook) &&
    (f.from === undefined || t.exit_time >= f.from) &&
    (f.to === undefined || t.exit_time <= f.to));
}

export function breakdown<T extends AnalyticsTrade>(trades: T[], keysOf: (t: T) => string[], order?: string[]): BreakdownRow[] {
  const map = new Map<string, { trades: number; wins: number; net: number; profit: number; loss: number }>();
  for (const t of trades) {
    for (const key of keysOf(t)) {
      const row = map.get(key) ?? { trades: 0, wins: 0, net: 0, profit: 0, loss: 0 };
      row.trades += 1;
      if (t.net > 0) row.wins += 1;
      row.net += t.net;
      if (t.net > 0) row.profit += t.net;
      else row.loss += t.net;
      map.set(key, row);
    }
  }
  const rows = [...map].map(([key, r]) => ({
    key, trades: r.trades, wins: r.wins, net: round(r.net, 4), win_rate: round(r.wins / r.trades, 4),
    profit: round(r.profit, 4), loss: round(r.loss, 4),
  }));
  if (order) return rows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  return rows.sort((a, b) => a.key.localeCompare(b.key));
}

export function computeAnalytics(
  allTrades: AnalyticsTrade[],
  startingBalance: number,
  filter: AnalyticsFilter = {},
  /** 'taken' orders the equity curve by when trades were taken: sessions can replay the same dates. */
  order: 'chart' | 'taken' = 'chart',
): Analytics {
  const at = (t: AnalyticsTrade) => (order === 'taken' ? t.taken_at ?? t.exit_time : t.exit_time);
  const trades = filterTrades(allTrades, filter).sort((a, b) => at(a) - at(b) || a.exit_time - b.exit_time);
  const clock = localClock(filter.timezone);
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
  const equity = [{ t: trades[0] ? (order === 'taken' ? at(trades[0]) : trades[0].entry_time) : 0, balance: startingBalance }];
  for (const t of trades) {
    balance += t.net;
    equity.push({ t: at(t), balance: round(balance, 4) });
    peak = Math.max(peak, balance);
    const dd = peak - balance;
    maxDd = Math.max(maxDd, dd);
    if (peak > 0) maxDdPct = Math.max(maxDdPct, dd / peak);
  }

  let winStreak = 0, lossStreak = 0, maxWin = 0, maxLoss = 0;
  for (const t of trades) {
    if (t.net > 0) { winStreak += 1; lossStreak = 0; } else if (t.net < 0) { lossStreak += 1; winStreak = 0; } else { winStreak = 0; lossStreak = 0; }
    maxWin = Math.max(maxWin, winStreak);
    maxLoss = Math.max(maxLoss, lossStreak);
  }

  const dailyMap = new Map<string, { net: number; trades: number }>();
  for (const t of trades) {
    const date = clock(t.exit_time).date;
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
      weekday: breakdown(trades, t => [WEEKDAYS[clock(t.exit_time).weekday]!], WEEKDAYS),
      hour: breakdown(trades, t => [String(clock(t.entry_time).hour).padStart(2, '0')]),
      month: breakdown(trades, t => [clock(t.exit_time).month]),
      session: breakdown(trades, t => [tradingSession(t.entry_time)], sessionOrder),
      symbol: breakdown(trades, t => [t.symbol_key]),
      side: breakdown(trades, t => [t.side]),
      tag: breakdown(trades, t => t.tags),
      playbook: breakdown(trades, t => (t.playbook_id ? [t.playbook_id] : [])),
    },
  };
}

export const csvCell = (v: unknown) => {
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
