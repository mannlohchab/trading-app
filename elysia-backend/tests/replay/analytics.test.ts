// Session analytics maths (hand-computed fixtures), plus the journal, export and share routes.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { computeAnalytics, tradesToCsv, tradingSession, type AnalyticsTrade } from '../../src/modules/replay/domain/analytics';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

const HOUR = 3_600_000;
// Monday 2024-01-01 00:00 UTC
const T0 = Date.UTC(2024, 0, 1);
const trade = (net: number, entryHour: number, over: Partial<AnalyticsTrade> = {}): AnalyticsTrade => ({
  symbol_key: 'FX:EURUSD', side: 'LONG', entry_time: T0 + entryHour * HOUR, exit_time: T0 + entryHour * HOUR + 1000,
  net, r_multiple: null, tags: [], playbook_id: null, ...over,
});

describe('computeAnalytics', () => {
  // +100, -50, -50, +200 on a 1000 account: balance 1100, 1050, 1000, 1200.
  const trades = [
    trade(100, 1, { r_multiple: 2, tags: ['breakout'] }),
    trade(-50, 8, { r_multiple: -1, tags: ['breakout', 'news'], side: 'SHORT' }),
    trade(-50, 14, { r_multiple: -1 }),
    trade(200, 25, { r_multiple: 4, symbol_key: 'FX:GBPUSD' }),
  ];
  const a = computeAnalytics(trades, 1000);

  test('summary', () => {
    expect(a.summary).toMatchObject({
      trades: 4, wins: 2, losses: 2, win_rate: 0.5, net: 200, return_pct: 0.2,
      gross_profit: 300, gross_loss: 100, profit_factor: 3, expectancy: 50,
      avg_win: 150, avg_loss: -50, avg_r: 1, best: 200, worst: -50,
      max_win_streak: 1, max_loss_streak: 2,
    });
  });

  test('drawdown is measured from the running peak', () => {
    // Peak 1100, trough 1000 → 100, 9.0909%.
    expect(a.summary.max_drawdown).toBe(100);
    expect(a.summary.max_drawdown_pct).toBeCloseTo(100 / 1100, 5);
    expect(a.equity.map(p => p.balance)).toEqual([1000, 1100, 1050, 1000, 1200]);
  });

  test('the largest cash loss and percentage loss can occur at different peaks', () => {
    const result = computeAnalytics([trade(-50, 1), trade(950, 2), trade(-100, 3)], 100);
    expect(result.summary).toMatchObject({ max_drawdown: 100, max_drawdown_pct: 0.5 });
  });

  test('daily P&L and breakdowns', () => {
    expect(a.daily).toEqual([
      { date: '2024-01-01', net: 0, trades: 3 },
      { date: '2024-01-02', net: 200, trades: 1 },
    ]);
    expect(a.breakdowns.session.map(r => [r.key, r.net])).toEqual([['Asia', 300], ['London', -50], ['New York', -50]]);
    expect(a.breakdowns.symbol.map(r => r.key)).toEqual(['FX:EURUSD', 'FX:GBPUSD']);
    expect(a.breakdowns.side.find(r => r.key === 'SHORT')).toMatchObject({ trades: 1, wins: 0, net: -50 });
    expect(a.breakdowns.tag.find(r => r.key === 'breakout')).toMatchObject({ trades: 2, wins: 1, net: 50, win_rate: 0.5 });
    expect(a.breakdowns.weekday.map(r => r.key)).toEqual(['Monday', 'Tuesday']);
  });

  test('filters', () => {
    expect(computeAnalytics(trades, 1000, { tag: 'news' }).summary.trades).toBe(1);
    expect(computeAnalytics(trades, 1000, { side: 'SHORT' }).summary.net).toBe(-50);
    expect(computeAnalytics(trades, 1000, { symbol: 'FX:GBPUSD' }).summary.net).toBe(200);
    expect(computeAnalytics(trades, 1000, { from: T0 + 10 * HOUR }).summary.trades).toBe(2);
  });

  test('empty and loss-free sets', () => {
    const empty = computeAnalytics([], 1000);
    expect(empty.summary).toMatchObject({ trades: 0, win_rate: 0, net: 0, profit_factor: null, avg_r: null, max_drawdown: 0 });
    expect(empty.equity).toEqual([{ t: 0, balance: 1000 }]);
    expect(computeAnalytics([trade(10, 1)], 1000).summary.profit_factor).toBeNull();
  });

  test('trading sessions follow the UTC entry hour', () => {
    expect([0, 6, 7, 12, 13, 20, 21, 23].map(h => tradingSession(T0 + h * HOUR)))
      .toEqual(['Asia', 'Asia', 'London', 'London', 'New York', 'New York', 'Off hours', 'Off hours']);
  });
});

describe('tradesToCsv', () => {
  test('quotes cells and neutralises formulas', () => {
    const csv = tradesToCsv([{ ...trade(5, 1, { tags: ['a', 'b'] }), seq: 1, qty: 1, entry_price: 1, exit_price: 2, gross: 6, charges: 1, exit_reason: null, notes: '=HYPERLINK("x"),hi' }]);
    const [head, row] = csv.trim().split('\n');
    expect(head).toStartWith('seq,symbol,side');
    expect(row).toContain('a|b');
    expect(row).toContain(`"'=HYPERLINK(""x""),hi"`);
  });
});

let t: Awaited<ReturnType<typeof createTestApp>>;
const M = '/api/v1/terminal/replay';
const RANGE = { range_start: 1_700_000_000_000, range_end: 1_700_086_400_000 };

describe('journal, analytics, export and share routes', () => {
  beforeAll(async () => { t = await createTestApp(); });
  afterAll(() => t.close());

  const setup = async () => {
    const { c } = await activeUser(t);
    const s = await c.post(`${M}/sessions`, { name: 'S', starting_balance: 1000, symbols: ['FX:EURUSD'], ...RANGE });
    const mk = (seq: number, net: number) => ({
      seq, symbol_key: 'FX:EURUSD', side: 'LONG', qty: 1, entry_price: 1, exit_price: 1.1,
      entry_time: RANGE.range_start + seq * 1000, exit_time: RANGE.range_start + seq * 1000 + 500,
      gross: net, charges: 0, net, r_multiple: net > 0 ? 2 : -1,
    });
    await c.post(`${M}/sessions/${s.body.id}/trades`, { trades: [mk(1, 100), mk(2, -50)] });
    const list = await c.get(`${M}/sessions/${s.body.id}/trades`);
    return { c, sid: s.body.id as string, trades: list.body as { id: string }[] };
  };

  test('patch journal fields and filter analytics by tag/playbook', async () => {
    const { c, sid, trades } = await setup();
    const pb = await c.post(`${M}/playbooks`, { name: 'Breakout', checklist: ['Trend', 'Retest'] });
    expect(pb.status).toBe(201);
    const patched = await c.patch(`${M}/sessions/${sid}/trades/${trades[0]!.id}`, {
      notes: 'clean', tags: ['a', 'a', 'b'], playbook_id: pb.body.id, checklist: { Trend: true, Retest: false },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ notes: 'clean', tags: ['a', 'b'], playbook_id: pb.body.id, checklist: { Trend: true, Retest: false } });

    const all = await c.get(`${M}/sessions/${sid}/analytics`);
    expect(all.body.summary).toMatchObject({ trades: 2, net: 50 });
    const byTag = await c.get(`${M}/sessions/${sid}/analytics?tag=a`);
    expect(byTag.body.summary).toMatchObject({ trades: 1, net: 100 });
    const byPb = await c.get(`${M}/sessions/${sid}/analytics?playbook=${pb.body.id}`);
    expect(byPb.body.summary.trades).toBe(1);

    expect((await c.patch(`${M}/sessions/${sid}/trades/${trades[0]!.id}`, { playbook_id: crypto.randomUUID() })).status).toBe(400);
    expect((await c.patch(`${M}/sessions/${sid}/trades/${trades[0]!.id}`, { net: 9 })).status).toBe(400);
    expect((await c.patch(`${M}/sessions/${sid}/trades/${crypto.randomUUID()}`, { notes: 'x' })).status).toBe(404);
  });

  test('journal edits and playbooks are private to the owner', async () => {
    const { c, sid, trades } = await setup();
    const { c: other } = await activeUser(t);
    expect((await other.patch(`${M}/sessions/${sid}/trades/${trades[0]!.id}`, { notes: 'x' })).status).toBe(404);
    expect((await other.get(`${M}/sessions/${sid}/analytics`)).status).toBe(404);
    expect((await other.get(`${M}/sessions/${sid}/export.csv`)).status).toBe(404);
    expect((await other.post(`${M}/sessions/${sid}/share`)).status).toBe(404);
    const pb = await c.post(`${M}/playbooks`, { name: 'Mine' });
    expect((await other.get(`${M}/playbooks`)).body).toEqual([]);
    expect((await other.patch(`${M}/playbooks/${pb.body.id}`, { name: 'x' })).status).toBe(404);
    expect((await other.delete(`${M}/playbooks/${pb.body.id}`)).status).toBe(404);
    expect((await c.delete(`${M}/playbooks/${pb.body.id}`)).body).toEqual({ ok: true });
  });

  test('csv export', async () => {
    const { c, sid } = await setup();
    const res = await c.get(`${M}/sessions/${sid}/export.csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toContain('.csv');
    expect(String(res.body).trim().split('\n')).toHaveLength(3);
  });

  test('share link: public read shows analytics only, and revoking closes it', async () => {
    const { c, sid, trades } = await setup();
    const pb = await c.post(`${M}/playbooks`, { name: 'Private strategy', checklist: [] });
    expect(pb.status).toBe(201);
    const patch = await c.patch(`${M}/sessions/${sid}/trades/${trades[0]!.id}`, {
      notes: 'private note', tags: ['private-tag'], playbook_id: pb.body.id,
    });
    expect(patch.status).toBe(200);
    const owner = await c.get(`${M}/sessions/${sid}/analytics`);
    expect(owner.body.breakdowns.tag[0].key).toBe('private-tag');
    expect(owner.body.breakdowns.playbook[0].key).toBe(pb.body.id);
    const shared = await c.post(`${M}/sessions/${sid}/share`);
    const token = shared.body.share_token as string;
    expect(token.length).toBeGreaterThanOrEqual(16);
    expect((await c.post(`${M}/sessions/${sid}/share`)).body.share_token).toBe(token); // stable

    const anon = client(t.app);
    const pub = await anon.get(`${M}/shared/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ name: 'S', starting_balance: 1000, analytics: { summary: { trades: 2, net: 50 } } });
    expect(JSON.stringify(pub.body)).not.toContain('private note');
    expect(pub.body.analytics.breakdowns).toMatchObject({ tag: [], playbook: [] });
    expect(JSON.stringify(pub.body)).not.toContain('private-tag');
    expect(JSON.stringify(pub.body)).not.toContain(pb.body.id);
    expect(Object.keys(pub.body)).not.toContain('user_id');

    expect((await anon.get(`${M}/shared/not-a-real-token-123456`)).status).toBe(404);
    expect((await c.delete(`${M}/sessions/${sid}/share`)).body).toEqual({ share_token: null });
    expect((await anon.get(`${M}/shared/${token}`)).status).toBe(404);
  });
});
