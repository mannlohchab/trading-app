import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { paperTransactions } from '../../src/db/schema';
import { MarketNews } from '../../src/modules/paper-trading/execution/market-news';
import { forexSetup, fx, fxAndProcess, reconciled, setup, tick, tickAndProcess, type App, type Http } from './fixtures';

const API = '/api/v1/paper';
const order = (c: Http, id: string, fields: Record<string, unknown> = {}) =>
  c.post(`${API}/orders`, { accountId: id, symbol: 'BTCUSDT', type: 'MARKET', side: 'BUY', quantity: '1', ...fields });
const readOrder = async (c: Http, id: string) => (await c.get(`${API}/orders/${id}`)).body;
const readPortfolio = async (c: Http, id: string) => (await c.get(`${API}/accounts/${id}/portfolio`)).body;
const newAccount = async (c: Http, fields: Record<string, unknown> = {}) =>
  (await c.post(`${API}/accounts`, { name: 'Market fills', initialBalance: '100000', ...fields })).body.id as string;

describe('forex execution conditions', () => {
  let t: App, c: Http;
  const fxOrder = (id: string, fields: Record<string, unknown> = {}) =>
    order(c, id, { exchange: 'FOREX', symbol: 'EURUSD', quantity: '1000', ...fields });
  const instrument = async (id: string, symbol = 'EURUSD') =>
    (await c.get(`${API}/instruments/${symbol}?exchange=FOREX&accountId=${id}`)).body;

  beforeAll(async () => { ({ t, c } = await forexSetup()); });
  afterAll(() => t.close());

  test('the spread floor depends on account type and a wider live spread wins', async () => {
    const standard = await newAccount(c, { forexLeverage: 100 });
    const raw = await newAccount(c, { forexLeverage: 100, accountType: 'RAW' });
    fx(t, 'EURUSD', '1.1');
    expect((await fxOrder(standard, { quantity: '100000' })).body).toMatchObject({ averageFillPrice: '1.1001', commission: '0' });
    expect((await fxOrder(raw, { side: 'SELL', quantity: '100000' })).body).toMatchObject({ averageFillPrice: '1.1', commission: '3.5' });
    expect(await readPortfolio(c, standard)).toMatchObject({ unrealizedPnl: '-10', usedMargin: '1100.1' });
    expect(await readPortfolio(c, raw)).toMatchObject({ unrealizedPnl: '-1', usedMargin: '1100', openPositions: [{ markPrice: '1.10001' }] });
    expect(await instrument(standard)).toMatchObject({ typicalSpread: '0.0001', maxQuantity: '10000000', marketOpen: true, nextOpen: null });
    expect(await instrument(raw)).toMatchObject({ typicalSpread: '0.00001' });
    expect(await instrument(standard, 'EURINR')).toMatchObject({ typicalSpread: '0.015', maxQuantity: '1000000' });
    expect(await instrument(standard, 'XAUUSD')).toMatchObject({ typicalSpread: '0.3', maxQuantity: '5000' });
    fx(t, 'EURUSD', '1.1', '1.10025');
    expect(await readPortfolio(c, raw)).toMatchObject({ unrealizedPnl: '-25', openPositions: [{ markPrice: '1.10025' }] });
    expect((await fxOrder(standard)).body.averageFillPrice).toBe('1.10025');
    await reconciled(t, standard);
    await reconciled(t, raw);
  });

  test('forex limits and stops see the tradable side', async () => {
    const id = await newAccount(c);
    t.clock.advance(16);
    fx(t, 'EURUSD', '1.1');
    expect((await fxOrder(id, { type: 'STOP_MARKET', stopPrice: '1.10009' })).body.code).toBe('INVALID_ORDER');
    const limit = (await fxOrder(id, { type: 'LIMIT', price: '1.10005' })).body;
    const buy = (await fxOrder(id, { type: 'STOP_MARKET', stopPrice: '1.1002' })).body;
    const sell = (await fxOrder(id, { side: 'SELL', type: 'STOP_MARKET', stopPrice: '1.0999' })).body;
    expect(limit.status).toBe('OPEN'); // Bid is below the limit, but ask is above it.
    await fxAndProcess(t, 'EURUSD', '1.1001');
    expect(await readOrder(c, buy.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1.1002' });
    expect((await readOrder(c, limit.id)).status).toBe('OPEN');
    await fxAndProcess(t, 'EURUSD', '1.0999');
    expect(await readOrder(c, sell.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1.0999' });
    expect(await readOrder(c, limit.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1.10005' });
    await reconciled(t, id);
  });

  test('fast forex ticks widen the spread and add slippage to a market fill', async () => {
    const id = await newAccount(c);
    fx(t, 'AUDUSD', '1');
    fx(t, 'AUDUSD', '1.01');
    fx(t, 'AUDUSD', '1.02');
    // Spread doubles to .00026. The 20 bps cap moves 1.02026 to 1.02230052, rounded up to the tick.
    const buy = (await fxOrder(id, { symbol: 'AUDUSD' })).body;
    expect(buy).toMatchObject({ status: 'FILLED', averageFillPrice: '1.02231' });
    expect(await readPortfolio(c, id)).toMatchObject({ unrealizedPnl: '-2.31', openPositions: [{ markPrice: '1.02' }] });
    await reconciled(t, id);
  });

  test('stored high-impact news and New York rollover widen spreads independently', async () => {
    const id = await newAccount(c);
    const eventTime = Date.parse('2026-12-15T21:30:00Z');
    await t.calendar.events.upsertMany([{ eventTime, currency: 'EUR', impact: 'high', title: 'Test release', source: 'test', actual: null, forecast: null, previous: null }]);
    t.clock.current = new Date(eventTime);
    fx(t, 'EURUSD', '1.1');
    fx(t, 'GBPUSD', '1.2');
    // EUR high-impact release doubles the spread, then adds five bps: 1.1002 × 1.0005.
    expect((await fxOrder(id)).body.averageFillPrice).toBe('1.10076');
    expect((await fxOrder(id, { symbol: 'GBPUSD' })).body.averageFillPrice).toBe('1.20014');

    t.clock.current = new Date('2026-12-15T21:59:00Z');
    fx(t, 'EURUSD', '1.1');
    // 16:59 New York. The one-pip spread triples, with no extra market slippage.
    expect((await fxOrder(id)).body.averageFillPrice).toBe('1.1003');
    await reconciled(t, id);
  });

  test('forex waits through the weekend and fills stops and limits at the opening gap', async () => {
    const id = await newAccount(c);
    const leveraged = await newAccount(c, { forexLeverage: 100, initialBalance: '10000' });
    t.clock.current = new Date('2026-12-18T21:45:00Z');
    fx(t, 'EURUSD', '1.1');
    expect((await fxOrder(leveraged, { quantity: '800000' })).body.status).toBe('FILLED');

    t.clock.current = new Date('2026-12-18T22:01:00Z');
    const rejected = await fxOrder(id, { clientOrderId: 'weekend-market' });
    const nextOpen = '2026-12-20T22:00:00.000Z';
    expect(rejected.status).toBe(409);
    expect(rejected.body).toMatchObject({ code: 'MARKET_CLOSED', details: { nextOpen } });
    expect(await instrument(id)).toMatchObject({ marketOpen: false, nextOpen });
    const stop = (await fxOrder(id, { type: 'STOP_MARKET', stopPrice: '1.101', clientOrderId: 'weekend-stop' })).body;
    const limit = (await fxOrder(id, { type: 'LIMIT', side: 'SELL', price: '1.101' })).body;
    expect([stop.status, limit.status]).toEqual(['OPEN', 'OPEN']);
    const liquidations = t.paperTrading.engine.counters.liquidations;
    await fxAndProcess(t, 'EURUSD', '0.9'); // Off-hours vendor print would have wiped out the leveraged account.
    await fxAndProcess(t, 'EURUSD', '1.2'); // Would have reached both resting orders.
    expect(t.paperTrading.engine.counters.liquidations).toBe(liquidations);
    expect((await readOrder(c, stop.id)).status).toBe('OPEN');
    expect((await readOrder(c, limit.id)).status).toBe('OPEN');
    await reconciled(t, leveraged);
    await reconciled(t, id);

    t.clock.current = new Date(nextOpen);
    await fxAndProcess(t, 'EURUSD', '1.105');
    expect(await readOrder(c, stop.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1.1053' }); // Gap + rollover spread.
    expect(await readOrder(c, limit.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1.105' });
    expect((await fxOrder(id, { type: 'STOP_MARKET', stopPrice: '1.101', clientOrderId: 'weekend-stop' })).body.id).toBe(stop.id);
    expect((await readPortfolio(c, leveraged)).openPositions).toHaveLength(1);
    await reconciled(t, leveraged);
    await reconciled(t, id);
  });

  test('gold has a daily closure and a smaller maximum order than a major pair', async () => {
    const id = await newAccount(c);
    t.clock.current = new Date('2026-12-21T22:30:00Z');
    const response = await fxOrder(id, { symbol: 'XAUUSD' });
    expect(response.status).toBe(409);
    expect(response.body.details.nextOpen).toBe('2026-12-21T23:00:00.000Z');
    expect(await instrument(id)).toMatchObject({ marketOpen: true, nextOpen: null });
    t.clock.current = new Date('2026-12-21T23:00:00Z');
    fx(t, 'XAUUSD', '4000');
    const tooLarge = await fxOrder(id, { symbol: 'XAUUSD', quantity: '5001' });
    expect(tooLarge.body).toMatchObject({ code: 'INVALID_ORDER', fields: { quantity: 'Quantity is above the maximum 5000.' } });
    await reconciled(t, id);
  });
});

describe('large forex orders', () => {
  let t: App, c: Http;
  const fxOrder = (id: string, fields: Record<string, unknown>) => order(c, id, { exchange: 'FOREX', symbol: 'EURUSD', ...fields });

  beforeAll(async () => { ({ t, c } = await forexSetup()); });
  afterAll(() => t.close());

  test('size costs a major pair fractions of a pip, and earlier fills on the same price count towards it', async () => {
    const id = await newAccount(c, { forexLeverage: 100, initialBalance: '1000000' });
    t.clock.advance(16);
    fx(t, 'EURUSD', '1.1');
    // Seven times ordinary depth adds 6 × 0.2 bps: 1.1001 × 1.00012 = 1.100232, rounded up.
    expect((await fxOrder(id, { quantity: '7000000' })).body).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '1000000', averageFillPrice: '1.10024' });
    const other = await newAccount(c, { forexLeverage: 100 });
    expect((await fxOrder(other, { quantity: '999000' })).body.averageFillPrice).toBe('1.1001');
    // Only 1,000 units are left at this price. Asking for 2,000 is barely past the depth, not twice it.
    expect((await fxOrder(other, { quantity: '2000' })).body).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '1000', averageFillPrice: '1.10011' });
    await reconciled(t, id);
    await reconciled(t, other);
  });

  test('a part-filled order that runs out of money keeps its fill and is cancelled, not rejected', async () => {
    const id = await newAccount(c, { forexLeverage: 100 });
    t.clock.advance(16);
    fx(t, 'EURUSD', '1.1');
    const entry = (await fxOrder(id, { quantity: '7000000' })).body;
    expect(entry).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '1000000' });
    await fxAndProcess(t, 'EURUSD', '1.06');
    const ended = await readOrder(c, entry.id);
    expect(ended).toMatchObject({ status: 'CANCELLED', filledQuantity: '1000000', reservedAmount: '0' });
    expect(ended.rejectReason).toStartWith('Insufficient available balance');
    expect((await readPortfolio(c, id)).openPositions[0]).toMatchObject({ quantity: '1000000' });
    await reconciled(t, id);
  });
});

describe('crypto execution and liquidity', () => {
  let t: App, c: Http;
  const cryptoTick = (price: string, quoteVolume = '100000000') => tick(t, 'BTCUSDT', price, { bid: price, ask: price, quoteVolume });
  async function account() {
    t.clock.advance(16); // Each test starts with a calm market.
    return newAccount(c);
  }

  beforeAll(async () => { ({ t, c } = await setup()); });
  afterAll(() => t.close());

  test('small crypto market orders still slip 5 bps; crypto stops use last, even when the ask crosses', async () => {
    const id = await account();
    cryptoTick('1000');
    expect((await order(c, id)).body).toMatchObject({ averageFillPrice: '1000.5', commission: '1.0005' });
    const stop = (await order(c, id, { type: 'STOP_MARKET', stopPrice: '1001' })).body;
    await tickAndProcess(t, 'BTCUSDT', '1000', { bid: '999', ask: '1002' });
    expect((await readOrder(c, stop.id)).status).toBe('OPEN');
    await tickAndProcess(t, 'BTCUSDT', '1001', { bid: '999', ask: '1002' });
    expect(await readOrder(c, stop.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1002.51' });
    const i = (await c.get(`${API}/instruments/BTCUSDT?accountId=${id}`)).body;
    expect(i).toMatchObject({ typicalSpread: '0', maxQuantity: '500', marketOpen: true, nextOpen: null });
    await reconciled(t, id);
  });

  test('volatility expires from the short rolling window; stored news affects crypto too', async () => {
    const id = await account();
    cryptoTick('1000');
    cryptoTick('1010');
    cryptoTick('1020');
    expect((await order(c, id)).body.averageFillPrice).toBe('1022.55'); // 5 + 20 bps.
    t.clock.advance(16);
    cryptoTick('1020');
    expect((await order(c, id)).body.averageFillPrice).toBe('1020.51');
    t.clock.advance(61);
    const eventTime = t.clock.now().getTime();
    await t.calendar.events.upsertMany([{ eventTime, currency: 'USD', impact: 'high', title: 'Test release', source: 'test', actual: null, forecast: null, previous: null }]);
    const query = t.calendar.events.query.bind(t.calendar.events);
    let reads = 0;
    t.calendar.events.query = async filter => { reads++; return query(filter); };
    try {
      cryptoTick('1020');
      expect((await order(c, id)).body.averageFillPrice).toBe('1021.02'); // 5 + 5 bps.
      cryptoTick('1020');
      await Promise.all([readPortfolio(c, id), order(c, id)]);
      expect(reads).toBe(1);
      const absent = new MarketNews(() => eventTime);
      await absent.refresh();
      expect(absent.active({ exchange: 'BINANCE', baseAsset: 'BTC', quoteAsset: 'USDT' }, eventTime)).toBe(false);
    } finally {
      t.calendar.events.query = query;
    }
    t.clock.advance(11 * 60);
    await reconciled(t, id);
  });

  test('large market orders use multiple updates, weigh average price by volume and deduplicate fills', async () => {
    const id = await account();
    cryptoTick('1000', '200000000'); // 20 units of depth.
    const first = t.paperTrading.services.quotes.latest('BINANCE', 'BTCUSDT')!;
    const entry = (await order(c, id, { quantity: '25', clientOrderId: 'large-market' })).body;
    expect(entry).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '20', averageFillPrice: '1000.53', commission: '20.0106', reservedAmount: '5105.1' });
    await reconciled(t, id);
    await Promise.all(Array.from({ length: 4 }, () => t.paperTrading.services.execution.fill(entry.id, first)));
    expect((await readOrder(c, entry.id)).filledQuantity).toBe('20');

    cryptoTick('1010', '200000000');
    const second = t.paperTrading.services.quotes.latest('BINANCE', 'BTCUSDT')!;
    const outcomes = await Promise.all(Array.from({ length: 4 }, () => t.paperTrading.services.execution.fill(entry.id, second)));
    expect(outcomes.filter(result => result.outcome === 'filled')).toHaveLength(1);
    // 20 × 1000.53 + 5 × 1010.51 = 25063.15; average 1002.526, fees 25.06315.
    expect(await readOrder(c, entry.id)).toMatchObject({ status: 'FILLED', filledQuantity: '25', averageFillPrice: '1002.526', commission: '25.06315', reservedAmount: '0' });
    const fills = (await t.db.select().from(paperTransactions).where(eq(paperTransactions.orderId, entry.id))).filter(e => e.transactionType === 'ORDER_FILL');
    expect(fills.map(f => f.entryKey).sort()).toEqual([`order:${entry.id}:2:fill`, `order:${entry.id}:fill`]);
    const p = await readPortfolio(c, id);
    expect(p.openPositions[0]).toMatchObject({ quantity: '25', collateral: '25063.15' });

    // At $1000 ordinary depth is just 10. An explicit close still completes in one order.
    t.clock.advance(16);
    cryptoTick('1000');
    const closed = (await c.post(`${API}/positions/${p.openPositions[0].id}/close`)).body;
    expect(closed.order).toMatchObject({ status: 'FILLED', filledQuantity: '25', averageFillPrice: '999.35' });
    expect(closed.position).toMatchObject({ status: 'CLOSED', realizedPnl: '-79.4' });
    expect((await order(c, id, { quantity: '501' })).body.fields.quantity).toBe('Quantity is above the maximum 500.');
    await reconciled(t, id);
  });

  test('a touched resting limit shares depth with other orders and fills the rest when traded through', async () => {
    const id = await account();
    cryptoTick('1010');
    const first = (await order(c, id, { type: 'LIMIT', price: '1000', quantity: '25' })).body;
    const second = (await order(c, id, { type: 'LIMIT', price: '1000', quantity: '12' })).body;
    cryptoTick('1000');
    const touched = t.paperTrading.services.quotes.latest('BINANCE', 'BTCUSDT')!;
    await t.paperTrading.services.execution.fill(first.id, touched);
    await t.paperTrading.services.execution.fill(second.id, touched);
    expect(await readOrder(c, first.id)).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '10', averageFillPrice: '1000', commission: '10', reservedAmount: '15015' });
    expect(await readOrder(c, second.id)).toMatchObject({ status: 'OPEN', filledQuantity: '0' });
    await reconciled(t, id);

    await tickAndProcess(t, 'BTCUSDT', '999');
    expect(await readOrder(c, first.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1000', filledQuantity: '25', commission: '25', reservedAmount: '0' });
    expect(await readOrder(c, second.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1000', filledQuantity: '12', reservedAmount: '0' });
    await reconciled(t, id);
  });

  test('a partial stop stays triggered even after price retreats, and a partial limit can be cancelled', async () => {
    const id = await account();
    cryptoTick('1000');
    const stop = (await order(c, id, { type: 'STOP_MARKET', stopPrice: '1010', quantity: '20' })).body;
    await tickAndProcess(t, 'BTCUSDT', '1020', { quoteVolume: '102000000' });
    const partial = await readOrder(c, stop.id);
    expect(partial).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '10', averageFillPrice: '1020.62', triggeredAt: expect.any(String) });
    t.clock.advance(16);
    await tickAndProcess(t, 'BTCUSDT', '1000');
    expect(await readOrder(c, stop.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1010.56', triggeredAt: partial.triggeredAt });

    cryptoTick('1010');
    const limit = (await order(c, id, { type: 'LIMIT', price: '1000', quantity: '19' })).body;
    await tickAndProcess(t, 'BTCUSDT', '1000');
    expect(await readOrder(c, limit.id)).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '10', reservedAmount: '9009' });
    const cancelled = (await c.post(`${API}/orders/${limit.id}/cancel`)).body;
    expect(cancelled).toMatchObject({ status: 'CANCELLED', filledQuantity: '10', averageFillPrice: '1000', reservedAmount: '0' });
    await reconciled(t, id);
  });

  test('FOK does not book a partial trade, while IOC books its fill and cancels its remainder', async () => {
    const id = await account();
    cryptoTick('1000');
    const fok = (await order(c, id, { type: 'LIMIT', price: '1010', quantity: '25', timeInForce: 'FOK' })).body;
    expect(fok).toMatchObject({ status: 'CANCELLED', filledQuantity: '0', commission: '0', reservedAmount: '0' });
    expect((await readPortfolio(c, id)).openPositions).toEqual([]);
    const ioc = (await order(c, id, { type: 'LIMIT', price: '1010', quantity: '25', timeInForce: 'IOC' })).body;
    expect(ioc).toMatchObject({ status: 'CANCELLED', filledQuantity: '10', averageFillPrice: '1000', commission: '10', reservedAmount: '0' });
    await tickAndProcess(t, 'BTCUSDT', '1000');
    expect((await readOrder(c, ioc.id)).filledQuantity).toBe('10');
    const whole = (await order(c, id, { quantity: '10', timeInForce: 'FOK' })).body;
    expect(whole).toMatchObject({ status: 'FILLED', filledQuantity: '10', averageFillPrice: '1000.5', reservedAmount: '0' });
    await reconciled(t, id);
  });

  test('the sweep expires an unfilled market remainder and releases its reservation', async () => {
    const id = await account();
    cryptoTick('1000');
    const entry = (await order(c, id, { quantity: '13' })).body;
    expect(entry).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '10', averageFillPrice: '1000.53', reservedAmount: '3063.06' });
    t.clock.advance(61);
    await t.paperTrading.engine.sweep();
    expect(await readOrder(c, entry.id)).toMatchObject({ status: 'EXPIRED', filledQuantity: '10', averageFillPrice: '1000.53', reservedAmount: '0' });
    await reconciled(t, id);
  });
});
