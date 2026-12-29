import { afterAll, beforeAll, expect, test } from 'bun:test';
import { forexSetup, fx, fxAndProcess, reconciled, tick, tickAndProcess, type App, type Http } from './fixtures';

const API = '/api/v1/paper';
let t: App, c: Http;
beforeAll(async () => { ({ t, c } = await forexSetup()); });
afterAll(() => t.close());

const account = async (initialBalance = '100000') =>
  (await c.post(`${API}/accounts`, { name: 'Combined fills', initialBalance, forexLeverage: 50 })).body.id as string;
const place = (accountId: string, fields: Record<string, unknown>) =>
  c.post(`${API}/orders`, { accountId, symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', ...fields });
const getOrder = async (id: string) => (await c.get(`${API}/orders/${id}`)).body;
const portfolio = async (id: string) => (await c.get(`${API}/accounts/${id}/portfolio`)).body;
const legs = async (id: string) => {
  const { orders } = (await c.get(`${API}/orders?accountId=${id}`)).body;
  return {
    stop: orders.find((o: { source: string; type: string }) => o.source === 'PROTECTIVE' && o.type === 'STOP_MARKET'),
    take: orders.find((o: { source: string; type: string }) => o.source === 'PROTECTIVE' && o.type === 'LIMIT'),
  };
};

test('protection grows with a partially filled entry and stays paired when the stop fills in parts', async () => {
  const id = await account();
  tick(t, 'BTCUSDT', '1000');
  const entry = (await place(id, { quantity: '25', stopLoss: '950', takeProfit: '1050' })).body;
  expect(entry).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '10', averageFillPrice: '1001.25' });
  const { stop, take } = await legs(id);
  expect(stop).toMatchObject({ quantity: '10', stopPrice: '950', parentOrderId: entry.id });
  expect(take).toMatchObject({ quantity: '10', price: '1050', parentOrderId: entry.id, ocoGroup: stop.ocoGroup });
  await reconciled(t, id);

  await tickAndProcess(t, 'BTCUSDT', '1020', { quoteVolume: '204000000' });
  expect(await getOrder(entry.id)).toMatchObject({ status: 'FILLED', filledQuantity: '25', averageFillPrice: '1012.806' });
  expect(await getOrder(stop.id)).toMatchObject({ quantity: '25', status: 'OPEN' });
  expect(await getOrder(take.id)).toMatchObject({ quantity: '25', status: 'OPEN' });

  t.clock.advance(16);
  await tickAndProcess(t, 'BTCUSDT', '940', { quoteVolume: '188000000' });
  // Depth is 20. Size adds 1.25 bps to the usual 5, so 940 × 0.999375 rounds down to 939.41.
  expect(await getOrder(stop.id)).toMatchObject({ quantity: '25', status: 'PARTIALLY_FILLED', filledQuantity: '20', averageFillPrice: '939.41', ocoGroup: stop.ocoGroup });
  expect(await getOrder(take.id)).toMatchObject({ quantity: '5', status: 'OPEN', ocoGroup: stop.ocoGroup });
  expect((await portfolio(id)).openPositions[0]).toMatchObject({ quantity: '5', stopLoss: '950', takeProfit: '1050' });
  await reconciled(t, id);

  await tickAndProcess(t, 'BTCUSDT', '1000');
  expect(await getOrder(stop.id)).toMatchObject({ status: 'FILLED', filledQuantity: '25', averageFillPrice: '951.428' });
  expect(await getOrder(take.id)).toMatchObject({ status: 'CANCELLED' });
  expect(await portfolio(id)).toMatchObject({ openPositions: [], cashBalance: '98416.44415', realizedPnl: '-1534.45', totalFees: '49.10585', reservedBalance: '0' });
  await reconciled(t, id);
});

test('a GTD stop-limit edits just its unfilled reserve and expires after another partial fill', async () => {
  const id = await account();
  t.clock.advance(16);
  tick(t, 'BTCUSDT', '1000');
  const expiresAt = new Date(t.clock.now().getTime() + 35_000).toISOString();
  const o = (await place(id, { type: 'STOP_LIMIT', quantity: '25', stopPrice: '1010', price: '1030', timeInForce: 'GTD', expiresAt })).body;
  await tickAndProcess(t, 'BTCUSDT', '1015', { quoteVolume: '101500000' });
  const partial = await getOrder(o.id);
  expect(partial).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '10', averageFillPrice: '1015', reservedAmount: '15465.45', triggeredAt: expect.any(String) });
  const edited = (await c.patch(`${API}/orders/${o.id}`, { quantity: '22', price: '1020' })).body;
  expect(edited).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '10', reservedAmount: '12252.24', triggeredAt: partial.triggeredAt, expiresAt });
  await reconciled(t, id);

  await tickAndProcess(t, 'BTCUSDT', '1020', { quoteVolume: '102000000' });
  expect(await getOrder(o.id)).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '20', averageFillPrice: '1017.5', commission: '20.35', reservedAmount: '2042.04' });
  t.clock.advance(35);
  await t.paperTrading.engine.sweep();
  expect(await getOrder(o.id)).toMatchObject({ status: 'EXPIRED', filledQuantity: '20', reservedAmount: '0' });
  await reconciled(t, id);
});

test('a DAY limit can fill in part and then expires at New York close, even on a 24-hour market', async () => {
  const id = await account();
  t.clock.current = new Date('2026-12-15T21:59:50Z');
  tick(t, 'BTCUSDT', '1010');
  const o = (await place(id, { type: 'LIMIT', quantity: '15', price: '1000', timeInForce: 'DAY' })).body;
  await tickAndProcess(t, 'BTCUSDT', '1000');
  expect(await getOrder(o.id)).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '10', reservedAmount: '5005', expiresAt: '2026-12-15T22:00:00.000Z' });
  t.clock.current = new Date('2026-12-15T21:59:59Z');
  await tickAndProcess(t, 'BTCUSDT', '999');
  await t.paperTrading.engine.sweep();
  expect(await getOrder(o.id)).toMatchObject({ status: 'EXPIRED', filledQuantity: '10', commission: '10', reservedAmount: '0' });
  await reconciled(t, id);
});

test('a full close can exit a position that has fallen below the entry minimum', async () => {
  const id = await account();
  t.clock.advance(16);
  tick(t, 'BTCUSDT', '1000');
  expect((await place(id, { quantity: '0.005' })).body.status).toBe('FILLED');
  const [p] = (await portfolio(id)).openPositions;
  tick(t, 'BTCUSDT', '600');
  const { body } = await c.post(`${API}/positions/${p.id}/close`);
  expect(body.order).toMatchObject({ status: 'FILLED', filledQuantity: '0.005', averageFillPrice: '599.7' });
  expect(body.position).toMatchObject({ status: 'CLOSED', realizedPnl: '-2.004' });
  await reconciled(t, id);
});

test('a leveraged short crosses its stop on the reopening ask and settles the weekend rollover once', async () => {
  const id = await account('10000');
  t.clock.current = new Date('2026-12-18T21:45:00Z');
  fx(t, 'EURUSD', '1.1');
  const opened = (await place(id, { exchange: 'FOREX', symbol: 'EURUSD', side: 'SELL', quantity: '100000', stopLoss: '1.115' })).body;
  expect(opened).toMatchObject({ status: 'FILLED', averageFillPrice: '1.1' });
  const [p] = (await portfolio(id)).openPositions;
  const { stop } = await legs(id);

  t.clock.current = new Date('2026-12-18T22:01:00Z');
  await fxAndProcess(t, 'EURUSD', '1.3');
  for (const body of [undefined, { quantity: '1000' }]) {
    const close = await c.post(`${API}/positions/${p.id}/close`, body);
    expect(close.status).toBe(409);
    expect(close.body).toMatchObject({ code: 'MARKET_CLOSED', details: { nextOpen: '2026-12-20T22:00:00.000Z' } });
  }
  const updated = await c.put(`${API}/positions/${p.id}/protection`, { stopLoss: '1.12', takeProfit: null, trailingDistance: null });
  expect(updated.body).toMatchObject({ stopLoss: '1.12', quantity: '100000' });
  expect((await getOrder(stop.id)).status).toBe('OPEN');

  t.clock.current = new Date('2026-12-20T22:00:00Z');
  await fxAndProcess(t, 'EURUSD', '1.13');
  expect(await getOrder(stop.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1.1303' });
  await t.paperTrading.engine.sweep();
  // 100,000 × (1.1 − 1.1303) = −3030. Friday rollover credited 2.10 once.
  expect(await portfolio(id)).toMatchObject({ openPositions: [], cashBalance: '6972.1', realizedPnl: '-3030', totalSwap: '-2.1', reservedBalance: '0' });
  await reconciled(t, id);
});

test('a short forex trail follows the ask and triggers even while the bid is below the stop', async () => {
  const id = await account();
  t.clock.current = new Date('2026-12-21T15:00:00Z');
  fx(t, 'GBPUSD', '1.2');
  const o = (await place(id, { exchange: 'FOREX', symbol: 'GBPUSD', side: 'SELL', quantity: '1000' })).body;
  expect(o).toMatchObject({ status: 'FILLED', averageFillPrice: '1.2' });
  const [p] = (await portfolio(id)).openPositions;
  expect((await c.put(`${API}/positions/${p.id}/protection`, { trailingDistance: '0.001', stopLoss: null, takeProfit: null })).body.stopLoss).toBe('1.20114');
  const { stop } = await legs(id);
  t.clock.advance(16);
  await fxAndProcess(t, 'GBPUSD', '1.199');
  expect((await getOrder(stop.id)).stopPrice).toBe('1.20014');

  t.clock.advance(16);
  await fxAndProcess(t, 'GBPUSD', '1.2');
  expect(await getOrder(stop.id)).toMatchObject({ status: 'FILLED', averageFillPrice: '1.20014' });
  expect(await portfolio(id)).toMatchObject({ realizedPnl: '-0.14', openPositions: [] });
  await reconciled(t, id);
});
