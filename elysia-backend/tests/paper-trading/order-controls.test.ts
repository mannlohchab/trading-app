import { afterAll, beforeAll, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { paperOrders } from '../../src/db/schema';
import { PaperExecutionEngine } from '../../src/modules/paper-trading/execution/paper-execution.engine';
import { FOREX_OPEN, forexSetup, fx, fxAndProcess, reconciled, type App, type Http } from './fixtures';

const paper = '/api/v1/paper';
let t: App, c: Http, userId: string;

beforeAll(async () => {
  const s = await forexSetup();
  t = s.t; c = s.c; userId = s.user.id;
  await c.patch(`${paper}/accounts/${s.account.id}`, { status: 'CLOSED' });
});
afterAll(() => t.close?.());

async function account(settings: Record<string, unknown> = {}) {
  t.clock.current = new Date(FOREX_OPEN);
  t.paperTrading.services.quotes.invalidate('FOREX');
  const response = await c.post(`${paper}/accounts`, { name: 'Orders', initialBalance: '10000', ...settings });
  expect(response.status).toBe(201);
  return response.body.id as string;
}

const place = (accountId: string, fields: Record<string, unknown> = {}) => c.post(`${paper}/orders`, {
  accountId, exchange: 'FOREX', symbol: 'EURUSD', side: 'BUY', type: 'MARKET', quantity: '10000', ...fields,
});
const getOrder = async (id: string) => (await c.get(`${paper}/orders/${id}`)).body;
const edit = (id: string, fields: Record<string, unknown>) => c.patch(`${paper}/orders/${id}`, fields);
const getPosition = async (accountId: string) => (await c.get(`${paper}/accounts/${accountId}/portfolio`)).body.openPositions[0];
const sync = (id: string, fields: Record<string, unknown>) => c.put(`${paper}/positions/${id}/protection`, fields);

async function legs(accountId: string) {
  const rows = await t.paperTrading.services.orderRepo.list(userId, { accountId, limit: 30, offset: 0 });
  return rows.rows.filter(o => o.source === 'PROTECTIVE' && o.status === 'OPEN');
}

test('entry protection validates both sides and tick size, resizes on adds and closes, and exits OCO', async () => {
  const id = await account();
  fx(t, 'EURUSD', '1.1');
  const invalid = await place(id, { stopLoss: '1.11', takeProfit: '1.09', trailingDistance: '0.000001' });
  expect(invalid.status).toBe(400);
  expect(Object.keys(invalid.body.fields).sort()).toEqual(['stopLoss', 'takeProfit', 'trailingDistance']);
  const entry = (await place(id, { stopLoss: '1.09', takeProfit: '1.13' })).body;
  expect(entry).toMatchObject({ status: 'FILLED', stopLoss: '1.09', takeProfit: '1.13' });
  const [a, b] = await legs(id);
  expect(a?.ocoGroup).toBeTruthy();
  expect(a?.ocoGroup).toBe(b?.ocoGroup);
  expect([a, b].every(o => o?.parentOrderId === entry.id && o?.reduceOnly)).toBe(true);

  await place(id, { quantity: '5000' });
  const p = await getPosition(id);
  expect(p).toMatchObject({ quantity: '15000', stopLoss: '1.09', takeProfit: '1.13', trailingDistance: null });
  expect((await legs(id)).map(o => o.quantity)).toEqual(['15000.000000000000', '15000.000000000000']);

  const part = await c.post(`${paper}/positions/${p.id}/close`, { quantity: '6000', clientOrderId: 'trim' });
  expect(part.body).toMatchObject({ order: { status: 'FILLED', quantity: '6000', clientOrderId: 'trim' }, position: { quantity: '9000' } });
  expect((await c.post(`${paper}/positions/${p.id}/close`, { quantity: '6000', clientOrderId: 'trim' })).body.order.id).toBe(part.body.order.id);
  expect((await legs(id)).map(o => o.quantity)).toEqual(['9000.000000000000', '9000.000000000000']);

  await fxAndProcess(t, 'EURUSD', '1.13');
  expect((await getOrder(a!.id)).status).toBe(a!.orderType === 'LIMIT' ? 'FILLED' : 'CANCELLED');
  expect((await getOrder(b!.id)).status).toBe(b!.orderType === 'LIMIT' ? 'FILLED' : 'CANCELLED');
  expect((await c.get(`${paper}/accounts/${id}/analytics`)).body.trades[0]).toMatchObject({ netPnl: 268.5, exit: 'Take profit' });
  await reconciled(t, id);
});

test('short protection can be replaced, edited in its original OCO group, or removed on reversal', async () => {
  const id = await account();
  fx(t, 'EURUSD', '1.1');
  expect((await place(id, { side: 'SELL', stopLoss: '1.09', takeProfit: '1.11' })).body.fields).toMatchObject({
    stopLoss: expect.any(String), takeProfit: expect.any(String),
  });
  await place(id, { side: 'SELL', stopLoss: '1.12', takeProfit: '1.08' });
  const p = await getPosition(id);
  const replacement = await sync(p.id, { stopLoss: '1.13', takeProfit: '1.07', trailingDistance: null });
  expect(replacement.body).toMatchObject({ side: 'SHORT', stopLoss: '1.13', takeProfit: '1.07' });
  const pair = await legs(id);
  const stop = pair.find(o => o.orderType === 'STOP_MARKET')!;
  expect((await edit(stop.id, { stopPrice: '1.14' })).body).toMatchObject({ id: stop.id, stopPrice: '1.14', ocoGroup: stop.ocoGroup });
  expect((await getPosition(id)).stopLoss).toBe('1.14');
  expect((await sync(p.id, { stopLoss: null, takeProfit: '1.07', trailingDistance: null })).body.stopLoss).toBeNull();
  expect((await getOrder(stop.id)).status).toBe('CANCELLED');
  await place(id, { quantity: '15000' });
  expect(await getPosition(id)).toMatchObject({ side: 'LONG', quantity: '5000', stopLoss: null, takeProfit: null });
  expect(await legs(id)).toHaveLength(0);
  await reconciled(t, id);
});

test('a stop crossed when the entry fills starts working on the next price', async () => {
  const id = await account();
  // Enter at the ask of 1.1, already past the 1.09 stop on the last price.
  fx(t, 'EURUSD', '1.08', '1.1');
  await place(id, { stopLoss: '1.09' });
  const stop = (await legs(id))[0]!;
  await t.paperTrading.engine.refresh();
  await t.paperTrading.engine.processSymbol('FOREX:EURUSD');
  expect((await getOrder(stop.id)).status).toBe('OPEN');
  await fxAndProcess(t, 'EURUSD', '1.08');
  expect((await getOrder(stop.id))).toMatchObject({ status: 'FILLED', averageFillPrice: '1.08' });
  expect((await c.get(`${paper}/accounts/${id}/analytics`)).body.trades[0]).toMatchObject({ netPnl: -200, exit: 'Stop' });
  await reconciled(t, id);
});

test('short trailing anchor advances by whole ticks, survives a new execution service, and labels the exit', async () => {
  const id = await account();
  fx(t, 'EURUSD', '1.1');
  await place(id, { side: 'SELL', trailingDistance: '0.01' });
  const stop = (await legs(id))[0]!;
  expect((await getOrder(stop.id))).toMatchObject({ stopPrice: '1.1101', trailingDistance: '0.01' });
  await fxAndProcess(t, 'EURUSD', '1.099999');
  expect((await t.paperTrading.services.orderRepo.get(stop.id))?.trailingAnchor).toBe('1.100100000000');
  await fxAndProcess(t, 'EURUSD', '1.07');
  expect((await getOrder(stop.id)).stopPrice).toBe('1.0801');
  expect(await getPosition(id)).toMatchObject({ stopLoss: '1.0801', trailingDistance: '0.01' });
  t.clock.advance(16);
  await fxAndProcess(t, 'EURUSD', '1.079');
  expect((await getOrder(stop.id)).stopPrice).toBe('1.0801');

  const old = t.paperTrading.services;
  const fresh = new PaperExecutionEngine({
    db: t.db, repo: old.repo, rates: old.rates, margin: old.margin, news: old.news, overnight: old.overnight, clock: t.clock, log: () => {},
  });
  fx(t, 'EURUSD', '1.085');
  await fresh.fill(stop.id, old.quotes.latest('FOREX', 'EURUSD')!);
  expect((await getOrder(stop.id))).toMatchObject({ status: 'FILLED', averageFillPrice: '1.0851' });
  expect((await c.get(`${paper}/accounts/${id}/analytics`)).body.trades[0]).toMatchObject({ netPnl: 149, exit: 'Trailing stop' });
  await reconciled(t, id);
});

test('repeated limit edits adjust exact reservations, reject unaffordable edits, and fill at the touch', async () => {
  const id = await account({ accountType: 'RAW' });
  fx(t, 'EURUSD', '1.1', '1.1001');
  const placed = await place(id, { type: 'LIMIT', price: '1.09' });
  expect(placed.body.reservedAmount).toBe('1090.35');
  const oid = placed.body.id;
  expect((await edit(oid, { price: '1.08', quantity: '20000' })).body.reservedAmount).toBe('2160.7');
  expect((await edit(oid, { price: '1.07', quantity: '10000' })).body.reservedAmount).toBe('1070.35');
  expect((await edit(oid, { quantity: '200000' })).body.code).toBe('INSUFFICIENT_BALANCE');
  expect((await getOrder(oid)).reservedAmount).toBe('1070.35');
  expect((await edit(oid, { price: '1.11' })).body).toMatchObject({ status: 'FILLED', averageFillPrice: '1.1001', commission: '0.35', reservedAmount: '0' });
  expect((await edit(oid, { quantity: '11000' })).status).toBe(409);
  fx(t, 'EURUSD', '1.1101');
  const exit = await c.post(`${paper}/positions/${(await getPosition(id)).id}/close`);
  expect(exit.body.order.commission).toBe('0.35');
  expect((await c.get(`${paper}/accounts/${id}/portfolio`)).body).toMatchObject({ cashBalance: '10099.3', totalFees: '0.7' });
  await reconciled(t, id);
});

test('editing the remainder of a partially filled entry can resize its reserve and protection', async () => {
  const id = await account();
  fx(t, 'EURUSD', '1.0999');
  const placed = await place(id, { type: 'LIMIT', price: '1.1', stopLoss: '1.08' });
  // Part A produces this state when some quantity was filled and the balance is still working.
  await t.db.update(paperOrders).set({ status: 'PARTIALLY_FILLED', quantity: '20000' }).where(eq(paperOrders.id, placed.body.id));
  expect((await edit(placed.body.id, { quantity: '9000' })).body.fields.quantity).toContain('filled');
  expect((await edit(placed.body.id, { quantity: '25000', stopLoss: '1.07' })).body)
    .toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '10000', reservedAmount: '1650' });
  expect(await getPosition(id)).toMatchObject({ quantity: '10000', stopLoss: '1.07' });
  expect((await edit(placed.body.id, { quantity: '10000' })).body).toMatchObject({ status: 'FILLED', quantity: '10000', reservedAmount: '0' });
  await reconciled(t, id);
});

test('a stop-limit persists its trigger through a gap and waits for the limit', async () => {
  const id = await account();
  fx(t, 'EURUSD', '1.1');
  expect((await place(id, { type: 'STOP_LIMIT', price: '1.115' })).body.fields.stopPrice).toBeDefined();
  expect((await place(id, { type: 'STOP_LIMIT', price: '1.115', stopPrice: '1.09' })).body.fields.stopPrice).toContain('trigger');
  const placed = await place(id, { type: 'STOP_LIMIT', stopPrice: '1.11', price: '1.115' });
  expect(placed.body).toMatchObject({ status: 'OPEN', reservedAmount: '1115', triggeredAt: null });
  await fxAndProcess(t, 'EURUSD', '1.12');
  const triggered = await getOrder(placed.body.id);
  expect(triggered).toMatchObject({ status: 'OPEN', triggeredAt: t.clock.now().toISOString() });
  await fxAndProcess(t, 'EURUSD', '1.114');
  expect((await getOrder(placed.body.id))).toMatchObject({ status: 'FILLED', averageFillPrice: '1.115', triggeredAt: triggered.triggeredAt });
  await reconciled(t, id);
});

test('DAY and GTD reject fills at expiry before a sweep and release their reservations on sweep', async () => {
  const id = await account();
  t.clock.current = new Date('2026-03-06T20:00:00Z');
  fx(t, 'EURUSD', '1.1');
  const day = (await place(id, { type: 'LIMIT', price: '1.09', timeInForce: 'DAY' })).body;
  expect(day).toMatchObject({ status: 'OPEN', expiresAt: '2026-03-06T22:00:00.000Z' });
  t.clock.current = new Date('2026-03-06T21:59:59Z');
  await fxAndProcess(t, 'EURUSD', '1.08');
  expect((await getOrder(day.id)).status).toBe('OPEN');
  expect((await edit(day.id, { quantity: '12000' })).status).toBe(409);
  await t.paperTrading.engine.sweep();
  expect((await getOrder(day.id))).toMatchObject({ status: 'EXPIRED', reservedAmount: '0' });

  t.clock.current = new Date('2026-03-09T15:00:00Z');
  fx(t, 'EURUSD', '1.1');
  const summer = (await place(id, { type: 'LIMIT', price: '1.09', timeInForce: 'DAY' })).body;
  expect(summer.expiresAt).toBe('2026-03-09T21:00:00.000Z');
  expect((await edit(summer.id, { expiresAt: null })).body).toMatchObject({ timeInForce: 'GTC', expiresAt: null });
  const gtd = (expiresAt: string) => place(id, { type: 'LIMIT', price: '1.09', timeInForce: 'GTD', expiresAt });
  expect((await gtd('2026-03-08T22:00:00Z')).body.fields.expiresAt).toBeDefined();
  expect((await gtd('2026-07-01T22:00:00Z')).body.fields.expiresAt).toBeDefined();
  const good = (await gtd('2026-03-09T16:00:00Z')).body;
  expect((await edit(good.id, { expiresAt: '2026-03-09T15:30:00Z' })).body.expiresAt).toBe('2026-03-09T15:30:00.000Z');
  t.clock.current = new Date('2026-03-09T16:00:00Z');
  await t.paperTrading.engine.sweep();
  expect((await getOrder(good.id)).status).toBe('EXPIRED');
  await reconciled(t, id);
});

test('a bodyless full close retries an expired or rejected close with the same public key', async () => {
  for (const status of ['EXPIRED', 'REJECTED'] as const) {
    const id = await account();
    fx(t, 'EURUSD', '1.1');
    await place(id);
    const p = await getPosition(id);
    const [failed] = await t.db.insert(paperOrders).values({
      paperAccountId: id, userId, symbolId: (await t.paperTrading.services.repo.symbolRules('FOREX', 'EURUSD'))!.id,
      side: 'SELL', quantity: '10000', reduceOnly: true, orderType: 'MARKET', status, source: 'CLOSE', idempotencyKey: `close:${p.id}`,
    }).returning();
    const response = await t.app.request(`${paper}/positions/${p.id}/close`, { method: 'POST', headers: { Cookie: c.cookie } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ order: { status: 'FILLED', clientOrderId: `close:${p.id}` }, position: { status: 'CLOSED' } });
    expect(await getOrder(failed!.id)).toMatchObject({ status, clientOrderId: `close:${p.id}` });
    await reconciled(t, id);
    await c.patch(`${paper}/accounts/${id}`, { status: 'CLOSED' });
  }
});

test('repricing a protective limit preserves OCO and executes a now-marketable take profit', async () => {
  const id = await account();
  fx(t, 'EURUSD', '1.1');
  await place(id, { stopLoss: '1.09', takeProfit: '1.15' });
  const pair = await legs(id);
  const take = pair.find(o => o.orderType === 'LIMIT')!;
  const stop = pair.find(o => o.orderType === 'STOP_MARKET')!;
  fx(t, 'EURUSD', '1.13');
  const updated = await edit(take.id, { price: '1.12' });
  expect(updated.body).toMatchObject({ ocoGroup: stop.ocoGroup, status: 'FILLED', averageFillPrice: '1.13' });
  expect((await getOrder(stop.id)).status).toBe('CANCELLED');
  expect((await c.get(`${paper}/accounts/${id}/analytics`)).body.trades[0]).toMatchObject({ netPnl: 299, exit: 'Take profit' });
  await reconciled(t, id);
});
