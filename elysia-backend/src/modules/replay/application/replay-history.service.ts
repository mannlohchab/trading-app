// Everything across a user's sessions (dashboard, all trades, analytics) and the two things the
// terminal reports besides trades: cancelled orders and active time.
import { computeAnalytics, filterTrades, type AnalyticsFilter } from '../domain/analytics';
import { notFound, ReplayError, sessionFinished } from '../domain/errors';
import { computeOverview, tradeList, tradeListCsv, type TradeListFilter, type TradeSort } from '../domain/history';
import { addReplayActivitySchema, addReplayOrdersSchema, bulkTagSchema, parseBody, type ReplayMode } from '../domain/replay-session';
import type { ReplayHistoryRepository, ReplaySessionRepository } from './ports';

type Query = Record<string, string | undefined>;

const invalid = (field: string, message: string) => new ReplayError('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: message });
/** "a,b" -> ["a", "b"]; blank -> undefined. */
const list = (raw: string | undefined) => {
  const items = (raw ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return items.length ? items : undefined;
};
const oneOf = <T extends string>(raw: string | undefined, values: readonly T[]) => (values.includes(raw as T) ? (raw as T) : undefined);

const ms = (raw: string | undefined, name: string) => {
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw invalid(name, 'Must be a Unix millisecond timestamp.');
  return n;
};

const minutes = (raw: string | undefined, name: string) => {
  if (!raw) return undefined;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (!m) throw invalid(name, 'Use HH:MM.');
  return Number(m[1]) * 60 + Number(m[2]);
};

const zone = (raw: string | undefined) => {
  if (!raw) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw });
  } catch {
    throw invalid('timezone', 'Unknown timezone.');
  }
  return raw;
};

const listFilter = (q: Query): TradeListFilter => ({
  sessions: list(q.sessions),
  status: list(q.status)?.filter((s): s is 'closed' | 'cancelled' => s === 'closed' || s === 'cancelled'),
  symbols: list(q.symbols),
  side: oneOf(q.side, ['BUY', 'SELL'] as const),
  outcome: oneOf(q.outcome, ['win', 'loss'] as const),
  tags: list(q.tags),
});

export class ReplayHistoryService {
  constructor(
    private readonly sessions: ReplaySessionRepository,
    private readonly history: ReplayHistoryRepository,
  ) {}

  /** Every closed, non-voided trade of the user's sessions, oldest taken first (for the assistant's review of their trading). */
  async closedTrades(userId: string) {
    const [sessions, trades] = await Promise.all([this.history.sessions(userId), this.history.trades(userId)]);
    const names = new Map(sessions.map(s => [s.id, s.name]));
    return trades
      .map(t => ({ ...t, session_name: names.get(t.session_id) ?? null }))
      .sort((a, b) => a.taken_at - b.taken_at || a.id.localeCompare(b.id));
  }

  async overview(userId: string, q: Query) {
    const [sessions, trades, activity] = await Promise.all([this.history.sessions(userId), this.history.trades(userId), this.history.activity(userId)]);
    return computeOverview(sessions, trades, activity, {
      mode: oneOf<ReplayMode>(q.mode, ['practice', 'prop']),
      from: ms(q.from, 'from'),
      to: ms(q.to, 'to'),
    });
  }

  private async rows(userId: string, q: Query) {
    const [sessions, trades, orders] = await Promise.all([this.history.sessions(userId), this.history.trades(userId), this.history.orders(userId)]);
    const sort = oneOf<TradeSort>(q.sort, ['taken', 'chart', 'return']) ?? 'taken';
    const rows = tradeList(sessions, trades, orders, listFilter(q), sort, oneOf(q.dir, ['asc', 'desc'] as const) ?? 'desc');
    return { rows, trades, orders };
  }

  /** One page of closed trades and cancelled orders, plus what there is to filter by. */
  async trades(userId: string, q: Query) {
    const { rows, trades, orders } = await this.rows(userId, q);
    const size = Math.min(100, Math.max(1, Math.trunc(Number(q.page_size)) || 10));
    const pages = Math.max(1, Math.ceil(rows.length / size));
    const page = Math.min(pages, Math.max(1, Math.trunc(Number(q.page)) || 1));
    return {
      rows: rows.slice((page - 1) * size, page * size),
      total: rows.length,
      page,
      page_size: size,
      facets: {
        symbols: [...new Set([...trades, ...orders].map(t => t.symbol_key))].sort(),
        tags: [...new Set(trades.flatMap(t => t.tags))].sort(),
      },
    };
  }

  async exportCsv(userId: string, q: Query) {
    return tradeListCsv((await this.rows(userId, q)).rows);
  }

  async tag(userId: string, body: unknown) {
    const input = parseBody(bulkTagSchema, body);
    return { ok: true, updated: await this.history.tagTrades({ userId, ...input }) };
  }

  /**
   * The sessions and trades an analytics query is about, one currency at a time (amounts in different
   * currencies are never added). The starting balance is that of the chosen sessions that have trades.
   */
  private async select(userId: string, q: Query) {
    const [allSessions, allTrades] = await Promise.all([this.history.sessions(userId), this.history.trades(userId)]);
    const mode = oneOf<ReplayMode>(q.mode, ['practice', 'prop']);
    const inMode = allSessions.filter(s => !mode || s.mode === mode);
    const wanted = list(q.sessions);
    const chosen = inMode.filter(s => !wanted || wanted.includes(s.id));

    const traded = new Map<string, number>();
    for (const t of allTrades) traded.set(t.session_id, (traded.get(t.session_id) ?? 0) + 1);
    const perCurrency = new Map<string, number>();
    for (const s of chosen) {
      const n = traded.get(s.id);
      if (n) perCurrency.set(s.currency, (perCurrency.get(s.currency) ?? 0) + n);
    }
    const currencies = [...perCurrency].map(([currency, trades]) => ({ currency, trades })).sort((a, b) => b.trades - a.trades || a.currency.localeCompare(b.currency));
    const currency = currencies.find(c => c.currency === q.currency)?.currency ?? currencies[0]?.currency ?? 'USD';

    const sessions = chosen.filter(s => s.currency === currency && traded.has(s.id));
    const ids = new Set(sessions.map(s => s.id));
    const filter: AnalyticsFilter = {
      side: oneOf(q.side, ['LONG', 'SHORT'] as const),
      symbols: list(q.symbols),
      tags: list(q.tags),
      playbook: q.playbook || undefined,
      outcome: oneOf(q.outcome, ['win', 'loss'] as const),
      weekdays: list(q.weekdays)?.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6),
      timeFrom: minutes(q.time_from, 'time_from'),
      timeTo: minutes(q.time_to, 'time_to'),
      timezone: zone(q.timezone),
      from: ms(q.from, 'from'),
      to: ms(q.to, 'to'),
    };
    return { allTrades, inMode, sessions, trades: allTrades.filter(t => ids.has(t.session_id)), currency, currencies, filter };
  }

  async analytics(userId: string, q: Query) {
    const { allTrades, inMode, sessions, trades, currency, currencies, filter } = await this.select(userId, q);
    const startingBalance = sessions.reduce((sum, s) => sum + s.starting_balance, 0);
    const inModeIds = new Set(inMode.map(s => s.id));
    const available = allTrades.filter(t => inModeIds.has(t.session_id));
    return {
      currency,
      currencies,
      starting_balance: startingBalance,
      sessions: new Set(filterTrades(trades, filter).map(t => t.session_id)).size,
      facets: {
        sessions: inMode.map(s => ({ id: s.id, name: s.name })),
        symbols: [...new Set(available.map(t => t.symbol_key))].sort(),
        tags: [...new Set(available.flatMap(t => t.tags))].sort(),
      },
      analytics: computeAnalytics(trades, startingBalance, filter, 'taken'),
    };
  }

  /** The trades behind the analytics on screen, as CSV. */
  async exportAnalytics(userId: string, q: Query) {
    const { sessions, trades, filter } = await this.select(userId, q);
    return tradeListCsv(tradeList(sessions, filterTrades(trades, filter), [], {}, 'taken', 'asc'));
  }

  private async writable(userId: string, id: string) {
    const session = await this.sessions.get(userId, id);
    if (!session) throw notFound();
    if (session.finishedAt) throw sessionFinished();
    return session;
  }

  async addOrders(userId: string, sessionId: string, body: unknown) {
    // Ownership first: someone else's session is a 404, whatever the body says.
    const session = await this.writable(userId, sessionId);
    const { orders } = parseBody(addReplayOrdersSchema, body);
    const inside = (time: number) => time >= session.rangeStart && time <= session.rangeEnd;
    if (orders.some(o => !inside(o.placed_time) || !inside(o.cancelled_time))) {
      throw new ReplayError('OUT_OF_RANGE', 'Order times must be inside the session range.');
    }
    // One row per order even when a call repeats it; last write wins.
    const unique = [...new Map(orders.map(o => [`${o.symbol_key} ${o.order_id}`, o])).values()];
    const upserted = await this.history.upsertOrders({
      sessionId: session.id,
      userId,
      orders: unique.map(o => ({
        orderId: o.order_id, symbolKey: o.symbol_key, side: o.side, orderType: o.order_type,
        qty: o.qty, price: o.price ?? null, placedTime: o.placed_time, cancelledTime: o.cancelled_time,
      })),
    });
    return { ok: true, upserted };
  }

  async addActivity(userId: string, sessionId: string, body: unknown) {
    const session = await this.writable(userId, sessionId);
    const { active_ms } = parseBody(addReplayActivitySchema, body);
    await this.history.addActivity({ sessionId: session.id, userId, day: new Date().toISOString().slice(0, 10), activeMs: active_ms });
    return { ok: true };
  }
}
