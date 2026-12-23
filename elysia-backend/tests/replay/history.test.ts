// Cross-session history: dashboard overview, the all-trades list, analytics over several sessions,
// cancelled orders and active time.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { replayActivity, replayOrders } from '../../src/db/schema';
import { computeAnalytics, filterTrades, type AnalyticsTrade } from '../../src/modules/replay/domain/analytics';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());

const M = '/api/v1/terminal/replay';
const HOUR = 3_600_000;
// Monday 2024-01-01 00:00 UTC
const T0 = Date.UTC(2024, 0, 1);
const RANGE = { range_start: T0, range_end: T0 + 30 * 24 * HOUR };

const session = (over: Record<string, unknown> = {}) => ({
  name: 'S', mode: 'practice', currency: 'USD', starting_balance: 1000, symbols: ['FX:EURUSD'], ...RANGE, ...over,
});
const trade = (seq: number, net: number, hour: number, over: Record<string, unknown> = {}) => ({
  seq, symbol_key: 'FX:EURUSD', side: 'LONG', qty: 1, entry_price: 1.1, exit_price: 1.2,
  entry_time: T0 + hour * HOUR, exit_time: T0 + hour * HOUR + 1000, gross: net, charges: 0, net, ...over,
});
const order = (id: number, hour: number, over: Record<string, unknown> = {}) => ({
  order_id: id, symbol_key: 'FX:EURUSD', side: 'BUY', order_type: 'limit', qty: 1, price: 1.05,
  placed_time: T0 + hour * HOUR, cancelled_time: T0 + hour * HOUR + 1000, ...over,
});

async function setup() {
  const { c, user } = await activeUser(t);
  const make = async (body: Record<string, unknown>) => (await c.post(`${M}/sessions`, body)).body.id as string;
  const usd = await make(session({ name: 'Dollar' }));
  const inr = await make(session({ name: 'Rupee', currency: 'INR', starting_balance: 100_000, symbols: ['NSE:SBIN'] }));
  const prop = await make(session({ name: 'Challenge', mode: 'prop', prop_rules: { profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 10 } }));
  await c.post(`${M}/sessions/${usd}/trades`, { trades: [trade(1, 100, 1, { entry_type: 'limit' }), trade(2, -40, 26, { side: 'SHORT', entry_type: 'market', symbol_key: 'FX:GBPUSD' })] });
  await c.post(`${M}/sessions/${inr}/trades`, { trades: [trade(1, 5000, 3, { symbol_key: 'NSE:SBIN' })] });
  await c.post(`${M}/sessions/${prop}/trades`, { trades: [trade(1, -10, 4)] });
  await c.post(`${M}/sessions/${usd}/orders`, { orders: [order(7, 2)] });
  return { c, user, usd, inr, prop };
}

describe('overview', () => {
  test('counts, time replayed and time invested across sessions, without adding money', async () => {
    const { c, usd, prop } = await setup();
    await c.post(`${M}/sessions/${usd}/start`);
    await c.put(`${M}/sessions/${usd}/state`, { clock_time: T0 + 48 * HOUR, state: {} });
    expect((await c.post(`${M}/sessions/${usd}/activity`, { active_ms: 60_000 })).status).toBe(200);
    await c.post(`${M}/sessions/${usd}/activity`, { active_ms: 30_000 });
    await c.post(`${M}/sessions/${prop}/activity`, { active_ms: 5_000 });

    const all = (await c.get(`${M}/overview`)).body;
    expect(all).toMatchObject({ sessions: 3, trades: 4, buys: 3, sells: 1, wins: 2, win_rate: 0.5, time_invested_ms: 95_000, historical_ms: 48 * HOUR });
    expect(all.symbols.map((s: { key: string; trades: number }) => [s.key, s.trades])).toEqual([['FX:EURUSD', 2], ['FX:GBPUSD', 1], ['NSE:SBIN', 1]]);
    expect(all.months).toHaveLength(1);
    expect(all.tracked_since).toBe(new Date().toISOString().slice(0, 10));
    expect(all).not.toHaveProperty('net');

    const propOnly = (await c.get(`${M}/overview?mode=prop`)).body;
    expect(propOnly).toMatchObject({ sessions: 1, trades: 1, time_invested_ms: 5_000, historical_ms: 0 });
    // A period in the past holds nothing.
    expect((await c.get(`${M}/overview?from=0&to=1000`)).body).toMatchObject({ trades: 0, time_invested_ms: 0, historical_ms: 0, win_rate: null });
    expect((await c.get(`${M}/overview?from=abc`)).status).toBe(400);
  });

  test('activity is capped and refused once finished', async () => {
    const { c, usd } = await setup();
    expect((await c.post(`${M}/sessions/${usd}/activity`, { active_ms: 600_000 })).status).toBe(400);
    await c.post(`${M}/sessions/${usd}/finish`);
    expect((await c.post(`${M}/sessions/${usd}/activity`, { active_ms: 1000 })).status).toBe(409);
    expect((await c.post(`${M}/sessions/${usd}/orders`, { orders: [order(9, 2)] })).status).toBe(409);
    expect(await t.db.select().from(replayActivity).where(eq(replayActivity.sessionId, usd))).toHaveLength(0);
  });
});

describe('all trades', () => {
  test('lists trades and cancelled orders together, filtered, sorted and paged', async () => {
    const { c, usd } = await setup();
    const all = (await c.get(`${M}/trades?page_size=50&sort=chart&dir=asc`)).body;
    expect(all.total).toBe(5);
    expect(all.rows.map((r: { status: string; net: number | null }) => [r.status, r.net])).toEqual([
      ['closed', 100], ['cancelled', null], ['closed', 5000], ['closed', -10], ['closed', -40],
    ]);
    expect(all.rows[0]).toMatchObject({ session_name: 'Dollar', side: 'BUY', entry_type: 'limit', currency: 'USD', return_pct: 0.1 });
    expect(all.facets.symbols).toEqual(['FX:EURUSD', 'FX:GBPUSD', 'NSE:SBIN']);

    // Cancelled orders have no return and stay last in both directions.
    for (const dir of ['asc', 'desc']) {
      const rows = (await c.get(`${M}/trades?sort=return&dir=${dir}&page_size=50`)).body.rows;
      expect(rows.at(-1).status).toBe('cancelled');
    }
    const page = (await c.get(`${M}/trades?page_size=2&page=3&sort=chart&dir=asc`)).body;
    expect(page).toMatchObject({ total: 5, page: 3, page_size: 2 });
    expect(page.rows.map((r: { net: number }) => r.net)).toEqual([-40]);

    expect((await c.get(`${M}/trades?sessions=${usd}&outcome=win`)).body.total).toBe(1);
    expect((await c.get(`${M}/trades?side=SELL`)).body.total).toBe(1);
    expect((await c.get(`${M}/trades?status=cancelled`)).body.total).toBe(1);

    const csv = await c.get(`${M}/trades/export.csv?sessions=${usd}`);
    expect(csv.status).toBe(200);
  });

  test('bulk tags touch only the owner\'s trades', async () => {
    const { c } = await setup();
    const rows = (await c.get(`${M}/trades?status=closed&page_size=50`)).body.rows;
    const ids = rows.map((r: { id: string }) => r.id);
    const other = (await activeUser(t)).c;
    expect((await other.patch(`${M}/trades`, { ids, add: ['stolen'] })).body).toEqual({ ok: true, updated: 0 });
    expect((await c.patch(`${M}/trades`, { ids, add: ['a', 'b'] })).body.updated).toBe(4);
    await c.patch(`${M}/trades`, { ids, remove: ['a'] });
    const after = (await c.get(`${M}/trades?tags=b&page_size=50`)).body;
    expect(after.total).toBe(4);
    expect(after.facets.tags).toEqual(['b']);
    expect((await c.patch(`${M}/trades`, { ids })).status).toBe(400);
  });

  test('another user sees nothing and cannot add orders', async () => {
    const { usd } = await setup();
    const other = (await activeUser(t)).c;
    expect((await other.get(`${M}/trades`)).body.total).toBe(0);
    expect((await other.get(`${M}/overview`)).body.trades).toBe(0);
    expect((await other.get(`${M}/analytics?sessions=${usd}`)).body.analytics.summary.trades).toBe(0);
    expect((await other.post(`${M}/sessions/${usd}/orders`, { orders: [order(1, 2)] })).status).toBe(404);
    expect((await client(t.app).get(`${M}/trades`)).status).toBe(401);
  });
});

describe('cancelled orders', () => {
  test('upsert is idempotent and a rewind removes later cancellations', async () => {
    const { c, usd } = await setup();
    await c.post(`${M}/sessions/${usd}/orders`, { orders: [order(7, 2, { qty: 3 }), order(8, 40)] });
    const stored = async () => t.db.select().from(replayOrders).where(eq(replayOrders.sessionId, usd));
    expect((await stored()).map(o => [o.orderId, Number(o.qty)]).sort()).toEqual([[7, 3], [8, 1]]);
    expect((await c.post(`${M}/sessions/${usd}/orders`, { orders: [order(9, 24 * 60)] })).status).toBe(400);
    await c.put(`${M}/sessions/${usd}/state`, { clock_time: T0 + 100 * HOUR, state: {} });
    await c.post(`${M}/sessions/${usd}/rewind`, { to: T0 + 10 * HOUR });
    expect((await stored()).map(o => o.orderId)).toEqual([7]);
  });
});

describe('analytics across sessions', () => {
  test('one currency at a time, over the starting balances of the sessions that traded', async () => {
    const { c, usd } = await setup();
    const a = (await c.get(`${M}/analytics?mode=practice`)).body;
    expect(a.currencies).toEqual([{ currency: 'USD', trades: 2 }, { currency: 'INR', trades: 1 }]);
    expect(a).toMatchObject({ currency: 'USD', starting_balance: 1000, sessions: 1 });
    expect(a.analytics.summary).toMatchObject({ trades: 2, net: 60 });
    expect(a.facets.tags).toEqual([]);
    const inr = (await c.get(`${M}/analytics?mode=practice&currency=INR`)).body;
    expect(inr).toMatchObject({ currency: 'INR', starting_balance: 100_000 });
    expect(inr.analytics.summary.net).toBe(5000);
    expect((await c.get(`${M}/analytics?sessions=${usd}&side=SHORT`)).body.analytics.summary.net).toBe(-40);
    const csv = await c.get(`${M}/analytics/export.csv?mode=practice`);
    expect(csv.status).toBe(200);
    expect(a.analytics.breakdowns.symbol[0]).toMatchObject({ profit: 100, loss: 0 });
    expect((await c.get(`${M}/analytics?timezone=Nowhere/City`)).status).toBe(400);
    expect((await c.get(`${M}/analytics?time_from=9am`)).status).toBe(400);
  });

  test('a session description can be set and cleared', async () => {
    const { c, usd } = await setup();
    expect((await c.patch(`${M}/sessions/${usd}`, { description: 'London breakouts' })).body.description).toBe('London breakouts');
    expect((await c.patch(`${M}/sessions/${usd}`, { description: '' })).body.description).toBeNull();
    expect((await c.patch(`${M}/sessions/${usd}`, { description: 'x'.repeat(2001) })).status).toBe(400);
  });
});

describe('cross-session maths', () => {
  const row = (net: number, hour: number, over: Partial<AnalyticsTrade> = {}): AnalyticsTrade => ({
    symbol_key: 'FX:EURUSD', side: 'LONG', entry_time: T0 + hour * HOUR, exit_time: T0 + hour * HOUR + 1000,
    net, r_multiple: null, tags: [], playbook_id: null, ...over,
  });

  test('weekday and time of day follow the timezone', () => {
    // Monday 02:00 UTC is Sunday 21:00 in New York.
    const trades = [row(1, 2), row(2, 15)];
    expect(filterTrades(trades, { weekdays: [1] }).map(x => x.net)).toEqual([1, 2]);
    expect(filterTrades(trades, { weekdays: [0], timezone: 'America/New_York' }).map(x => x.net)).toEqual([1]);
    expect(filterTrades(trades, { timeFrom: 9 * 60, timeTo: 16 * 60, timezone: 'America/New_York' }).map(x => x.net)).toEqual([2]);
    // From after to wraps midnight.
    expect(filterTrades(trades, { timeFrom: 22 * 60, timeTo: 3 * 60 }).map(x => x.net)).toEqual([1]);
    expect(computeAnalytics(trades, 100, { timezone: 'America/New_York' }).breakdowns.weekday.map(r => r.key)).toEqual(['Sunday', 'Monday']);
  });

  test("'taken' ordering builds the equity curve in the order trades were made", () => {
    // Taken second but replaying an earlier date.
    const trades = [row(-50, 100, { taken_at: 1 }), row(80, 1, { taken_at: 2 })];
    expect(computeAnalytics(trades, 100).equity.map(p => p.balance)).toEqual([100, 180, 130]);
    expect(computeAnalytics(trades, 100, {}, 'taken').equity.map(p => p.balance)).toEqual([100, 50, 130]);
  });
});
