// Cross-session history: the dashboard overview and the all-trades list. Pure functions over plain
// rows; the per-trade maths stays in analytics.ts.
import { csvCell } from './analytics';
import type { ReplayMode, ReplayTradeSide } from './replay-session';

export type EntryType = 'market' | 'limit' | 'stop' | 'stop_limit';

export type HistorySession = {
  id: string;
  name: string;
  mode: ReplayMode;
  currency: string;
  starting_balance: number;
  range_start: number;
  clock_time: number;
  started_at: number | null;
};

export type HistoryTrade = {
  id: string;
  session_id: string;
  symbol_key: string;
  side: ReplayTradeSide;
  entry_type: EntryType | null;
  entry_time: number;
  exit_time: number;
  net: number;
  r_multiple: number | null;
  tags: string[];
  playbook_id: string | null;
  taken_at: number;
};

export type HistoryOrder = {
  id: string;
  session_id: string;
  symbol_key: string;
  side: 'BUY' | 'SELL';
  entry_type: EntryType;
  placed_time: number;
  taken_at: number;
};

/** `day` is YYYY-MM-DD (UTC). */
export type ActivityDay = { session_id: string; day: string; active_ms: number };

export type Period = { from?: number; to?: number };

const inPeriod = (ms: number, p: Period) => (p.from === undefined || ms >= p.from) && (p.to === undefined || ms <= p.to);
const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);

/**
 * Dashboard figures. Only counts, times and ratios: sessions can be in different currencies, so no
 * money is added up here. The period is about when the work was done, not the replayed dates.
 */
export function computeOverview(
  sessions: HistorySession[],
  trades: HistoryTrade[],
  activity: ActivityDay[],
  period: Period & { mode?: ReplayMode } = {},
) {
  const chosen = sessions.filter(s => !period.mode || s.mode === period.mode);
  const ids = new Set(chosen.map(s => s.id));
  const mine = activity.filter(a => ids.has(a.session_id));
  const days = mine.filter(a => inPeriod(Date.parse(`${a.day}T00:00:00Z`), period));
  const taken = trades.filter(t => ids.has(t.session_id) && inPeriod(t.taken_at, period));

  const months = new Map<string, { active_ms: number; trades: number; wins: number }>();
  const month = (key: string) => {
    const row = months.get(key) ?? { active_ms: 0, trades: 0, wins: 0 };
    months.set(key, row);
    return row;
  };
  for (const a of days) month(a.day.slice(0, 7)).active_ms += a.active_ms;
  const symbols = new Map<string, { trades: number; wins: number }>();
  for (const t of taken) {
    const m = month(monthOf(t.taken_at));
    const s = symbols.get(t.symbol_key) ?? { trades: 0, wins: 0 };
    m.trades += 1;
    s.trades += 1;
    if (t.net > 0) { m.wins += 1; s.wins += 1; }
    symbols.set(t.symbol_key, s);
  }
  const wins = taken.filter(t => t.net > 0).length;

  return {
    sessions: chosen.length,
    time_invested_ms: days.reduce((sum, a) => sum + a.active_ms, 0),
    /** The first day time was recorded for this user; null before any was. */
    tracked_since: activity.length ? activity.reduce((min, a) => (a.day < min ? a.day : min), activity[0]!.day) : null,
    historical_ms: chosen
      .filter(s => s.started_at !== null && inPeriod(s.started_at, period))
      .reduce((sum, s) => sum + Math.max(0, s.clock_time - s.range_start), 0),
    trades: taken.length,
    buys: taken.filter(t => t.side === 'LONG').length,
    sells: taken.filter(t => t.side === 'SHORT').length,
    wins,
    win_rate: taken.length ? wins / taken.length : null,
    months: [...months].sort(([a], [b]) => a.localeCompare(b)).map(([key, m]) => ({ month: key, ...m })),
    symbols: [...symbols].map(([key, s]) => ({ key, ...s })).sort((a, b) => b.trades - a.trades || a.key.localeCompare(b.key)),
  };
}

export type TradeListRow = {
  id: string;
  status: 'closed' | 'cancelled';
  session_id: string;
  session_name: string;
  currency: string;
  symbol_key: string;
  side: 'BUY' | 'SELL';
  entry_type: EntryType | null;
  /** Real time the trade was taken, and the replayed (chart) time of the entry. */
  taken_at: number;
  chart_time: number;
  net: number | null;
  /** Net as a share of the session's starting balance. */
  return_pct: number | null;
  tags: string[];
};

export type TradeListFilter = {
  sessions?: string[];
  status?: ('closed' | 'cancelled')[];
  symbols?: string[];
  side?: 'BUY' | 'SELL';
  outcome?: 'win' | 'loss';
  tags?: string[];
};

export type TradeSort = 'taken' | 'chart' | 'return';

export function tradeList(
  sessions: HistorySession[],
  trades: HistoryTrade[],
  orders: HistoryOrder[],
  filter: TradeListFilter = {},
  sort: TradeSort = 'taken',
  dir: 'asc' | 'desc' = 'desc',
): TradeListRow[] {
  const byId = new Map(sessions.map(s => [s.id, s]));
  const rows: TradeListRow[] = [];
  for (const t of trades) {
    const s = byId.get(t.session_id);
    if (!s) continue;
    rows.push({
      id: t.id, status: 'closed', session_id: s.id, session_name: s.name, currency: s.currency, symbol_key: t.symbol_key,
      side: t.side === 'LONG' ? 'BUY' : 'SELL', entry_type: t.entry_type, taken_at: t.taken_at, chart_time: t.entry_time,
      net: t.net, return_pct: s.starting_balance > 0 ? t.net / s.starting_balance : null, tags: t.tags,
    });
  }
  for (const o of orders) {
    const s = byId.get(o.session_id);
    if (!s) continue;
    rows.push({
      id: o.id, status: 'cancelled', session_id: s.id, session_name: s.name, currency: s.currency, symbol_key: o.symbol_key,
      side: o.side, entry_type: o.entry_type, taken_at: o.taken_at, chart_time: o.placed_time, net: null, return_pct: null, tags: [],
    });
  }
  const kept = rows.filter(r =>
    (!filter.sessions?.length || filter.sessions.includes(r.session_id)) &&
    (!filter.status?.length || filter.status.includes(r.status)) &&
    (!filter.symbols?.length || filter.symbols.includes(r.symbol_key)) &&
    (!filter.side || r.side === filter.side) &&
    (!filter.outcome || (r.net !== null && (filter.outcome === 'win' ? r.net > 0 : r.net < 0))) &&
    (!filter.tags?.length || filter.tags.some(tag => r.tags.includes(tag))));

  const key = (r: TradeListRow) => (sort === 'chart' ? r.chart_time : sort === 'return' ? r.net : r.taken_at);
  const sign = dir === 'asc' ? 1 : -1;
  return kept.sort((a, b) => {
    const x = key(a), y = key(b);
    // Cancelled orders have no return: they stay at the end either way round.
    if (x === null || y === null) return x === y ? b.taken_at - a.taken_at : x === null ? 1 : -1;
    return sign * (x - y) || sign * (a.chart_time - b.chart_time) || a.id.localeCompare(b.id);
  });
}

export function tradeListCsv(rows: TradeListRow[]): string {
  const head = ['session', 'status', 'taken_at', 'chart_time', 'symbol', 'side', 'entry_type', 'net', 'currency', 'return_pct', 'tags'];
  const lines = rows.map(r => [
    r.session_name, r.status, new Date(r.taken_at).toISOString(), new Date(r.chart_time).toISOString(), r.symbol_key, r.side,
    r.entry_type, r.net, r.currency, r.return_pct === null ? null : Math.round(r.return_pct * 10_000) / 100, r.tags.join('|'),
  ].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\n') + '\n';
}
