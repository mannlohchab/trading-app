import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { exitLabel, holdingTime } from '../../src/modules/paper-trading/portfolio/trade-analytics';
import { activeUser } from '../helpers/users';
import { order, setup, tick, type App, type Http } from './fixtures';

let t: App;
beforeAll(async () => { ({ t } = await setup()); });
afterAll(() => t.close());

const HOUR = 3_600_000;
const price = (symbol: string, p: string) => tick(t, symbol, p, { bid: p, ask: p });
async function account() {
  const { c } = await activeUser(t);
  const id = (await c.post('/api/v1/paper/accounts', { name: 'P', initialBalance: '10000' })).body.id as string;
  const market = async (side: 'BUY' | 'SELL', quantity: string, symbol = 'BTCUSDT') => {
    const r = await c.post('/api/v1/paper/orders', order(id, { type: 'MARKET', side, quantity, symbol }));
    expect(r.body.status).toBe('FILLED');
  };
  return { c, id, market };
}
const analytics = async (c: Http, id: string, q = '') => (await c.get(`/api/v1/paper/accounts/${id}/analytics${q}`)).body;

describe('past trades of a paper account', () => {
  test('one trade per closed position, net of fees, with its real size and exit price', async () => {
    const { c, id, market } = await account();
    expect(await analytics(c, id)).toMatchObject({ allTrades: 0, total: 0, trades: [], averageHoldingMs: null, analytics: { summary: { trades: 0, net: 0 } } });

    // Long built in two buys, closed in two sells at different prices.
    price('BTCUSDT', '1000');
    await market('BUY', '1');
    price('BTCUSDT', '1100');
    await market('BUY', '1');
    t.clock.advance(2 * 3600);
    price('BTCUSDT', '1200');
    await market('SELL', '0.5');
    expect((await analytics(c, id)).allTrades).toBe(0); // still open
    price('BTCUSDT', '1300');
    await market('SELL', '1.5');
    // Losing short, held under an hour.
    t.clock.advance(16);
    price('BTCUSDT', '1000');
    await market('SELL', '1');
    price('BTCUSDT', '1050');
    const open = (await c.get(`/api/v1/paper/positions?accountId=${id}&status=OPEN`)).body.positions[0];
    await c.post(`/api/v1/paper/positions/${open.id}/close`);

    const r = await analytics(c, id);
    expect(r).toMatchObject({ allTrades: 2, total: 2, currency: 'USDT', startingBalance: 10000, symbols: ['BTCUSDT'] });
    const [short, long] = r.trades;
    expect(long).toMatchObject({ side: 'LONG', quantity: 2, exit: 'Market order' });
    // Fills move 5 bps against the order.
    expect(long.entryPrice).toBeCloseTo(1050 * 1.0005, 1);
    expect(long.exitPrice).toBeCloseTo(((0.5 * 1200 + 1.5 * 1300) / 2) * 0.9995, 1);
    expect(long.grossPnl).toBeCloseTo((long.exitPrice - long.entryPrice) * 2, 6);
    expect(long.netPnl).toBeCloseTo(long.grossPnl - long.fees, 6);
    expect(short).toMatchObject({ side: 'SHORT', quantity: 1, exit: 'Position closed' });
    expect(short.exitPrice).toBeCloseTo(1050 * 1.0005, 1);
    expect(short.netPnl).toBeLessThan(-50);

    // With nothing open, the trades add up to the account exactly.
    const a = (await c.get(`/api/v1/paper/accounts/${id}`)).body;
    expect(r.analytics.summary).toMatchObject({ trades: 2, wins: 1, losses: 1, win_rate: 0.5 });
    expect(r.analytics.summary.net).toBeCloseTo(Number(a.cashBalance) - 10000, 3);
    expect(r.analytics.equity.at(-1).balance).toBeCloseTo(Number(a.cashBalance), 3);
    expect(r.fees).toBeCloseTo(Number(a.totalFees), 6);
    const b = r.analytics.breakdowns;
    expect(b.duration.map((x: { key: string }) => x.key)).toEqual(['Under 1 hour', '1 to 4 hours']);
    expect(b.side.map((x: { key: string; wins: number }) => [x.key, x.wins])).toEqual([['LONG', 1], ['SHORT', 0]]);
    expect(b.exit).toHaveLength(2);
  });

  test('a reversal closes one trade; the new side stays open', async () => {
    const { c, id, market } = await account();
    price('BTCUSDT', '1000');
    await market('BUY', '1');
    await market('SELL', '3');
    const r = await analytics(c, id);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]).toMatchObject({ side: 'LONG', quantity: 1 });
  });

  test('filters, period balance and pages', async () => {
    const { c, id, market } = await account();
    const round = async (symbol: string, from: string, to: string) => {
      price(symbol, from);
      await market('BUY', '1', symbol);
      price(symbol, to);
      await market('SELL', '1', symbol);
      t.clock.advance(24 * 3600);
    };
    await round('BTCUSDT', '1000', '1100');
    await round('ETHUSDT', '100', '90');
    await round('BTCUSDT', '1000', '1200');
    const all = await analytics(c, id);
    expect(all.trades.map((x: { symbol: string }) => x.symbol)).toEqual(['BTCUSDT', 'ETHUSDT', 'BTCUSDT']);

    const btc = await analytics(c, id, '?symbols=btcusdt');
    expect(btc).toMatchObject({ total: 2, allTrades: 3, symbols: ['BTCUSDT', 'ETHUSDT'] });
    expect((await analytics(c, id, '?outcome=loss')).trades.map((x: { symbol: string }) => x.symbol)).toEqual(['ETHUSDT']);
    expect((await analytics(c, id, '?side=SHORT')).total).toBe(0);

    // The period starts from the balance after the first trade.
    const later = await analytics(c, id, `?from=${all.trades[1].closedAt}`);
    expect(later.total).toBe(2);
    expect(later.startingBalance).toBeCloseTo(10000 + all.trades[2].netPnl, 6);
    expect(later.analytics.equity.at(-1).balance).toBeCloseTo(all.analytics.equity.at(-1).balance, 3);

    const page = await analytics(c, id, '?limit=1&offset=1');
    expect(page).toMatchObject({ total: 3, limit: 1, offset: 1, analytics: { summary: { trades: 3 } } });
    expect(page.trades.map((x: { symbol: string }) => x.symbol)).toEqual(['ETHUSDT']);
  });

  test("days follow the timezone; bad input and other people's accounts are refused", async () => {
    const { c, id, market } = await account();
    price('BTCUSDT', '1000');
    await market('BUY', '1');
    await market('SELL', '1');
    const day = async (zone: string) => (await analytics(c, id, `?timezone=${zone}`)).analytics.daily[0].date;
    expect(await day('Pacific/Kiritimati')).not.toBe(await day('Pacific/Pago_Pago')); // 25 hours apart
    expect((await c.get(`/api/v1/paper/accounts/${id}/analytics?timezone=Mars/Base`)).status).toBe(400);
    expect((await c.get(`/api/v1/paper/accounts/${id}/analytics?side=UP`)).status).toBe(400);
    const { c: other } = await activeUser(t);
    expect((await other.get(`/api/v1/paper/accounts/${id}/analytics`)).status).toBe(404);
  });

  test('labels', () => {
    expect([0, HOUR, 5 * HOUR, 24 * HOUR, 8 * 24 * HOUR].map(holdingTime)).toEqual(['Under 1 hour', '1 to 4 hours', '4 to 24 hours', '1 to 7 days', 'Over a week']);
    expect(exitLabel('PROTECTIVE', 'STOP_MARKET')).toBe('Stop');
    expect(exitLabel('PROTECTIVE', 'LIMIT')).toBe('Take profit');
    expect(exitLabel('USER', 'LIMIT')).toBe('Limit order');
    expect(exitLabel(null, null)).toBe('Other');
  });
});
