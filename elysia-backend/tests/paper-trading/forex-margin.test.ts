import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { paperAccounts } from '../../src/db/schema';
import { forexSetup, fx, fxAndProcess, reconciled, setup, tick, tickAndProcess, type App, type Http } from './fixtures';

let t: App, c: Http;
const account = async (extra: Record<string, unknown> = {}) => {
  t.clock.advance(16); // Keep the price moves in each case independent.
  return (await c.post('/api/v1/paper/accounts', { name: 'A', initialBalance: '10000', ...extra })).body.id as string;
};
const order = (accountId: string, o: Record<string, unknown>) => c.post('/api/v1/paper/orders', { accountId, exchange: 'FOREX', symbol: 'EURUSD', type: 'MARKET', ...o });
const portfolio = async (id: string) => (await c.get(`/api/v1/paper/accounts/${id}/portfolio`)).body;

beforeAll(async () => { const s = await forexSetup(); t = s.t; c = s.c; await s.c.patch(`/api/v1/paper/accounts/${s.account.id}`, { status: 'CLOSED' }); });
afterAll(() => t.close?.());

describe('forex and gold', () => {
  test('one lot of EURUSD at 1:10: margin, spread cost and profit in dollars', async () => {
    const id = await account({ forexLeverage: 50 });
    fx(t, 'EURUSD', '1.10000', '1.10010');
    const o = (await order(id, { side: 'BUY', quantity: '100000' })).body;
    expect(o).toMatchObject({ exchange: 'FOREX', status: 'FILLED', averageFillPrice: '1.1001', commission: '0' });
    let p = await portfolio(id);
    // 110,010 of cost at 1:50 = 2,200.20 of margin; valued at the bid, the spread is already a loss.
    expect(p).toMatchObject({ usedMargin: '2200.2', unrealizedPnl: '-10', totalEquity: '9990', availableBalance: '7789.8', marginLevel: '454.05' });
    fx(t, 'EURUSD', '1.10110', '1.10120'); // +10 pips = $100
    p = await portfolio(id);
    expect(p).toMatchObject({ unrealizedPnl: '100', totalEquity: '10100', availableBalance: '7899.8' });
    expect((await c.post(`/api/v1/paper/positions/${p.openPositions[0].id}/close`)).status).toBe(200);
    p = await portfolio(id);
    expect(p).toMatchObject({ cashBalance: '10100', reservedBalance: '0', realizedPnl: '100', marginLevel: null, usedMargin: '0' });
    await reconciled(t, id);
  });

  test('one lot at 1:1000 on a small account needs a tenth of the margin of 1:100, and is stopped out by a small move', async () => {
    const id = await account({ forexLeverage: 1000, initialBalance: '500' });
    fx(t, 'EURUSD', '1.10000', '1.10010');
    expect((await order(id, { side: 'BUY', quantity: '100000' })).body.status).toBe('FILLED');
    expect(await portfolio(id)).toMatchObject({ initialBalance: '500', usedMargin: '110.01', totalEquity: '490', openPositions: [{ leverage: 1000 }] });
    await fxAndProcess(t, 'EURUSD', '1.0955'); // −45 pips: about $50 of equity left, under half the margin.
    expect((await portfolio(id)).openPositions).toEqual([]);
    await reconciled(t, id);
  });

  test('a short on a yen pair converts its profit into dollars at the closing rate', async () => {
    const id = await account({ forexLeverage: 20 });
    fx(t, 'USDJPY', '160');
    expect((await order(id, { symbol: 'USDJPY', side: 'SELL', quantity: '100000' })).body.status).toBe('FILLED');
    expect(await portfolio(id)).toMatchObject({ usedMargin: '5000', totalExposure: '100007.5', unrealizedPnl: '-7.5' });
    fx(t, 'USDJPY', '156.25');
    const p = await portfolio(id);
    expect(p.unrealizedPnl).toBe('2392.32'); // (160 − 156.262 ask) × 100,000 ÷ 156.25
    await c.post(`/api/v1/paper/positions/${p.openPositions[0].id}/close`);
    expect(await portfolio(id)).toMatchObject({ cashBalance: '12392.32', reservedBalance: '0' });
    await reconciled(t, id);
    const past = (await c.get(`/api/v1/paper/accounts/${id}/analytics`)).body.trades[0];
    expect(past).toMatchObject({ side: 'SHORT', quantity: 100000, entryPrice: 160, exitPrice: 156.262, netPnl: 2392.32, returnPct: 0.478464 });
  });

  test('a cross needs its conversion pair: refused without a rate, converted with one', async () => {
    const id = await account();
    fx(t, 'EURINR', '100');
    expect((await order(id, { symbol: 'EURINR', side: 'BUY', quantity: '10000' })).body.code).toBe('STALE_PRICE');
    fx(t, 'USDINR', '80');
    expect((await order(id, { symbol: 'EURINR', side: 'BUY', quantity: '10000' })).body.status).toBe('FILLED');
    fx(t, 'EURINR', '101');
    expect(await portfolio(id)).toMatchObject({ usedMargin: '1250.1875', unrealizedPnl: '123.125' });
    await reconciled(t, id);
  });

  test('quantities are whole 0.01 lots, and a RAW account pays commission per lot', async () => {
    const id = await account({ accountType: 'RAW', forexLeverage: 100 });
    fx(t, 'XAUUSD', '4000.00');
    fx(t, 'EURUSD', '1.1');
    expect((await order(id, { side: 'BUY', quantity: '1500' })).body.fields.quantity).toContain('multiple');
    expect((await order(id, { symbol: 'XAUUSD', side: 'BUY', quantity: '50' })).body).toMatchObject({ status: 'FILLED', commission: '1.75' });
    const i = (await c.get(`/api/v1/paper/instruments/XAUUSD?accountId=${id}&exchange=FOREX`)).body;
    expect(i).toMatchObject({ contractSize: '100', pipSize: '0.1', quantityStep: '1', leverage: 100, commissionPerLot: '3.5', conversionRate: '1', marketOpen: true });
    await reconciled(t, id);
  });

  test('an order needs its margin to be free; open losses reduce what is free', async () => {
    const id = await account(); // 1:10
    fx(t, 'EURUSD', '1');
    expect((await order(id, { side: 'BUY', quantity: '101000' })).body.code).toBe('INSUFFICIENT_BALANCE');
    expect((await order(id, { side: 'BUY', quantity: '80000' })).body.status).toBe('FILLED');
    expect((await portfolio(id)).availableBalance).toBe('1991.2'); // 10,000 − 8,000.80 margin − 8 spread
    fx(t, 'EURUSD', '0.98'); // −1,608
    expect((await portfolio(id)).availableBalance).toBe('391.2');
    expect((await order(id, { side: 'BUY', quantity: '10000' })).body.code).toBe('INSUFFICIENT_BALANCE');
    await reconciled(t, id);
  });
});

describe('margin call and stop-out', () => {
  test('called at 100%, cleared on recovery, closed at 50% starting with the worst position', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'EURUSD', '0.9999'); fx(t, 'GBPUSD', '0.99986'); // Both buy at 1 after the spread.
    await order(id, { side: 'BUY', quantity: '400000' }); // margin 4,000
    await order(id, { symbol: 'GBPUSD', side: 'BUY', quantity: '100000' }); // margin 1,000
    fx(t, 'GBPUSD', '1'); // The GBP position is at break-even throughout the margin check.
    await fxAndProcess(t, 'EURUSD', '0.9875'); // −5,000: equity 5,000 = 100%
    expect((await portfolio(id))).toMatchObject({ marginLevel: '100', marginCallAt: expect.any(String) });
    t.clock.advance(16);
    await fxAndProcess(t, 'EURUSD', '0.99');
    expect((await portfolio(id)).marginCallAt).toBeNull();
    await fxAndProcess(t, 'EURUSD', '0.98125'); // −7,500: equity 2,500 = 50%
    const p = await portfolio(id);
    expect(p.openPositions.map((x: { symbol: string }) => x.symbol)).toEqual(['GBPUSD']);
    expect(p).toMatchObject({ cashBalance: '2500', marginLevel: '250', marginCallAt: null });
    await reconciled(t, id);
  });

  test('a gap past everything the account had is written off to zero', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'EURUSD', '1');
    await order(id, { side: 'BUY', quantity: '900000' });
    await fxAndProcess(t, 'EURUSD', '0.95'); // −45,000
    expect(await portfolio(id)).toMatchObject({ cashBalance: '0', reservedBalance: '0', openPositions: [] });
    await reconciled(t, id);
  });

  test('leverage changes apply to new positions only', async () => {
    const id = await account();
    fx(t, 'EURUSD', '1');
    await order(id, { side: 'BUY', quantity: '10000' });
    expect((await c.patch(`/api/v1/paper/accounts/${id}`, { forexLeverage: 100 })).body.forexLeverage).toBe(100);
    await order(id, { side: 'BUY', quantity: '10000' });
    expect(await portfolio(id)).toMatchObject({ usedMargin: '2000.2', openPositions: [{ leverage: 10 }] });
    await order(id, { side: 'SELL', quantity: '30000' }); // reverses into a new short at 1:100
    expect(await portfolio(id)).toMatchObject({ usedMargin: '100', openPositions: [{ side: 'SHORT', leverage: 100 }] });
    expect((await c.patch(`/api/v1/paper/accounts/${id}`, { forexLeverage: 1001 })).status).toBe(400);
    expect((await c.patch(`/api/v1/paper/accounts/${id}`, { cryptoLeverage: 101 })).status).toBe(400);
    await reconciled(t, id);
  });
});

test('crypto without leverage never gets a margin call or stop-out', async () => {
  const s = await setup();
  tick(s.t, 'BTCUSDT', '1000');
  await s.c.post('/api/v1/paper/orders', { accountId: s.account.id, symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '9.7' });
  await tickAndProcess(s.t, 'BTCUSDT', '100'); // −90%
  const p = (await s.c.get(`/api/v1/paper/accounts/${s.account.id}/portfolio`)).body;
  expect(p).toMatchObject({ marginLevel: null, usedMargin: '0', openPositions: [{ status: 'OPEN', leverage: 1 }] });
  const [row] = await s.t.db.select().from(paperAccounts).where(eq(paperAccounts.id, s.account.id));
  expect(row!.marginCallAt).toBeNull();
  await reconciled(s.t, s.account.id);
});
