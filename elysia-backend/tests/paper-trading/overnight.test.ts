import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createPaperTradingModule } from '../../src/modules/paper-trading';
import { silentLogger } from '../../src/logger';
import { candle } from '../helpers/fake-market';
import { FOREX_OPEN, forexSetup, fx, reconciled, tick, type App, type Http } from './fixtures';

const paper = '/api/v1/paper';
let t: App, c: Http;

beforeAll(async () => {
  const s = await forexSetup();
  t = s.t; c = s.c;
});
afterAll(() => t.close?.());

async function account(settings: Record<string, unknown> = {}) {
  return (await c.post(`${paper}/accounts`, { name: 'Rollover', initialBalance: '10000', forexLeverage: 50, ...settings })).body.id as string;
}
const place = async (accountId: string, exchange: string, symbol: string, side: string, quantity: string) =>
  (await c.post(`${paper}/orders`, { accountId, exchange, symbol, quantity, side, type: 'MARKET' })).body;
const portfolio = async (id: string) => (await c.get(`${paper}/accounts/${id}/portfolio`)).body;
const funding = async (id: string) => (await c.get(`${paper}/accounts/${id}/transactions`)).body.transactions.filter((e: { type: string }) => e.type === 'FUNDING_FEE');

test('two engines catch up weekday swaps once, including a triple Wednesday for forex and gold', async () => {
  const long = await account();
  const short = await account();
  fx(t, 'EURUSD', '1.1'); fx(t, 'XAUUSD', '4000');
  expect((await place(long, 'FOREX', 'EURUSD', 'BUY', '100000')).status).toBe('FILLED');
  expect((await place(short, 'FOREX', 'EURUSD', 'SELL', '100000')).status).toBe('FILLED');
  expect((await place(long, 'FOREX', 'XAUUSD', 'BUY', '50')).status).toBe('FILLED');
  const instrument = (await c.get(`${paper}/instruments/EURUSD?exchange=FOREX&accountId=${long}`)).body;
  expect(instrument).toMatchObject({ swapLong: '-7.5', swapShort: '2.1', swapDailyPercent: null });

  const other = createPaperTradingModule({
    db: t.db, clock: t.clock, market: { service: t.market.service, hub: t.market.hub }, log: silentLogger,
    requireActiveUser: t.identity.requireActiveUser, signals: t.backtesting.signals, queue: t.backtesting.queue,
  });
  t.clock.current = new Date('2026-12-21T22:00:00Z');
  await Promise.all([t.paperTrading.engine.sweep(), other.engine.sweep()]);
  await other.engine.sweep();

  // Tue + 3×Wed + Thu + Fri + Mon = seven nights. Gold is half a lot, or $19/night.
  const longs = await portfolio(long);
  expect(longs).toMatchObject({ totalSwap: '185.5', cashBalance: '9814.5' });
  expect(longs.openPositions).toEqual(expect.arrayContaining([
    expect.objectContaining({ symbol: 'EURUSD', swap: '52.5' }), expect.objectContaining({ symbol: 'XAUUSD', swap: '133' }),
  ]));
  expect(await portfolio(short)).toMatchObject({ totalSwap: '-14.7', cashBalance: '10014.7', openPositions: [expect.objectContaining({ side: 'SHORT', swap: '-14.7' })] });
  const fees = await funding(long);
  expect(fees).toHaveLength(10);
  expect(fees.map((e: { amount: string }) => e.amount).sort()).toEqual([
    '-19', '-19', '-19', '-19', '-22.5', '-57', '-7.5', '-7.5', '-7.5', '-7.5',
  ]);
  expect(await funding(short)).toHaveLength(5);
  await reconciled(t, long);
  await reconciled(t, short);
});

test('leveraged crypto uses midnight UTC value, and a close before the sweep pays on the old size', async () => {
  t.clock.current = new Date('2026-12-18T20:00:00Z');
  const leveraged = await account({ cryptoLeverage: 5 });
  const spot = await account();
  tick(t, 'BTCUSDT', '1000');
  expect((await place(leveraged, 'BINANCE', 'BTCUSDT', 'BUY', '2')).status).toBe('FILLED');
  expect((await place(spot, 'BINANCE', 'BTCUSDT', 'BUY', '2')).status).toBe('FILLED');
  const btc = (id: string) => c.get(`${paper}/instruments/BTCUSDT?accountId=${id}`);
  expect((await btc(leveraged)).body).toMatchObject({ swapLong: null, swapShort: null, swapDailyPercent: '0.02' });
  expect((await btc(spot)).body).toMatchObject({ swapLong: null, swapShort: null, swapDailyPercent: null });

  const midnight = Date.parse('2026-12-19T00:00:00Z');
  t.provider.candles = [candle(midnight - 60_000, '2000')];
  t.clock.current = new Date(midnight);
  tick(t, 'BTCUSDT', '1000');
  const before = await portfolio(leveraged);
  const p = before.openPositions[0];
  expect((await c.post(`${paper}/positions/${p.id}/close`, { quantity: '1' })).body.position).toMatchObject({ swap: '0.8', quantity: '1' });
  // At the second midnight there is no candle or nearby tick. The last fill's mark was $999.50.
  t.clock.current = new Date('2026-12-20T00:00:00Z');
  await t.paperTrading.engine.sweep();
  expect((await portfolio(leveraged)).totalSwap).toBe('0.9999');
  expect(await funding(leveraged)).toHaveLength(2);
  expect((await portfolio(spot)).totalSwap).toBe('0');
  expect(await funding(spot)).toHaveLength(0);
  await reconciled(t, leveraged);
  await reconciled(t, spot);
  t.clock.current = new Date(FOREX_OPEN);
});
