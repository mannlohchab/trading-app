// Adversarial cases from an independent review: ways to create money, skip a check or lose protection.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { paperOrders } from '../../src/db/schema';
import { activeUser } from '../helpers/users';
import { FOREX_OPEN, forexSetup, fx, fxAndProcess, reconciled, tick, tickAndProcess, type App, type Http } from './fixtures';

const P = '/api/v1/paper';
let t: App, c: Http, userId: string;

beforeAll(async () => {
  const s = await forexSetup();
  t = s.t; c = s.c; userId = s.user.id;
}, 60_000);
afterAll(() => t.close?.());

/** A new user and account each time, on a Tuesday with no earlier prices. */
async function account(settings: Record<string, unknown> = {}, at: Date = FOREX_OPEN) {
  t.clock.current = new Date(at);
  t.paperTrading.services.quotes.invalidate('FOREX');
  t.paperTrading.services.quotes.invalidate('BINANCE');
  const u = await activeUser(t);
  c = u.c; userId = u.user.id;
  const r = await c.post(`${P}/accounts`, { name: 'Review', initialBalance: '10000', ...settings });
  expect(r.status).toBe(201);
  return r.body.id as string;
}
const place = (accountId: string, o: Record<string, unknown> = {}) => c.post(`${P}/orders`, { accountId, exchange: 'FOREX', symbol: 'EURUSD', side: 'BUY', type: 'MARKET', quantity: '10000', ...o });
const crypto = (accountId: string, o: Record<string, unknown> = {}) => place(accountId, { exchange: 'BINANCE', symbol: 'BTCUSDT', quantity: '0.01', ...o });
const portfolio = async (id: string) => (await c.get(`${P}/accounts/${id}/portfolio`)).body;
const getOrder = async (id: string) => (await c.get(`${P}/orders/${id}`)).body;
const listOrders = async (accountId: string) => (await c.get(`${P}/orders?accountId=${accountId}&limit=100`)).body.orders;
const ledger = async (accountId: string) => (await c.get(`${P}/accounts/${accountId}/transactions?limit=200`)).body.transactions;
const refresh = () => t.paperTrading.engine.refresh();

describe('money creation', () => {
  // cash 10,000. EURUSD +2% on 500,000 units at 1:100 is +9,950 of unrealized profit. That profit
  // buys BTC in full (cost 14,050). EURUSD returns to the entry price, the stop-out closes it, and
  // the "negative balance" write-off pays back 5,171 so that the BTC stays. BTC never moves.
  test('unrealized profit cannot buy a fully paid position that a write-off then pays for', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'EURUSD', '1.1');
    expect((await place(id, { quantity: '500000' })).body.status).toBe('FILLED');
    await refresh();
    await fxAndProcess(t, 'EURUSD', '1.12');
    for (const quantity of ['0.2', '0.08']) {
      tick(t, 'BTCUSDT', '50000');
      await crypto(id, { quantity });
    }
    tick(t, 'BTCUSDT', '50000');
    await refresh();
    await fxAndProcess(t, 'EURUSD', '1.1'); // back where it was opened
    for (const p of (await portfolio(id)).openPositions) {
      tick(t, p.symbol, '50000');
      await c.post(`${P}/positions/${p.id}/close`);
    }
    await reconciled(t, id);
    // Only spreads and fees were paid.
    expect(Number((await portfolio(id)).cashBalance)).toBeLessThanOrEqual(10_000);
  });
});

describe('account state', () => {
  // PAUSED refuses new orders, but editing a tiny resting order can make it a large market order.
  test('a paused account cannot take on more by editing an order', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'EURUSD', '1.1');
    const resting = (await place(id, { type: 'LIMIT', price: '1.05', quantity: '1000' })).body;
    await c.patch(`${P}/accounts/${id}`, { status: 'PAUSED' });
    expect((await place(id)).body.code).toBe('ACCOUNT_NOT_ACTIVE');
    fx(t, 'EURUSD', '1.1');
    await c.patch(`${P}/orders/${resting.id}`, { quantity: '500000', price: '1.2' });
    expect(await getOrder(resting.id)).toMatchObject({ filledQuantity: '0' });
  });

  // Market orders are refused while a market is closed, yet a partly filled one can be made six times
  // larger then; the addition fills at the reopening.
  test('a partly filled market order cannot be grown while its market is closed', async () => {
    const id = await account({ forexLeverage: 100 }, new Date('2026-12-18T21:59:30Z'));
    fx(t, 'USDINR', '80');
    const order = (await place(id, { symbol: 'USDINR', quantity: '150000' })).body;
    expect(order).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '100000' });
    t.clock.current = new Date('2026-12-19T12:00:00Z');
    await c.patch(`${P}/orders/${order.id}`, { quantity: '900000' });
    expect((await getOrder(order.id)).quantity).toBe('150000');
  });

  test('the margin call mark clears when the trader closes the leveraged positions', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'EURUSD', '1.1');
    await place(id, { quantity: '800000' });
    await refresh();
    await fxAndProcess(t, 'EURUSD', '1.0961');
    const called = await portfolio(id);
    expect(called.marginCallAt).not.toBeNull();
    await c.post(`${P}/positions/${called.openPositions[0].id}/close`);
    await refresh();
    await fxAndProcess(t, 'EURUSD', '1.0961');
    await t.paperTrading.engine.sweep();
    expect((await portfolio(id)).marginCallAt).toBeNull();
  });

  test('a DAY order placed while the market is closed lasts until it has traded', async () => {
    const saturday = new Date('2026-12-19T12:00:00Z');
    const id = await account({}, saturday);
    const order = (await place(id, { type: 'LIMIT', price: '1.05', timeInForce: 'DAY' })).body;
    const instrument = (await c.get(`${P}/instruments/EURUSD?accountId=${id}&exchange=FOREX`)).body;
    expect(Date.parse(order.expiresAt)).toBeGreaterThan(Date.parse(instrument.nextOpen));
  });
});

describe('input limits', () => {
  const huge = `1${'0'.repeat(25)}`;
  test('prices too large for the database are refused, not a server error', async () => {
    const id = await account();
    const status: number[] = [];
    for (const fields of [
      { type: 'LIMIT', side: 'SELL', price: huge }, { type: 'STOP_MARKET', stopPrice: huge },
      { takeProfit: huge }, { stopLoss: '1', trailingDistance: huge },
    ]) {
      fx(t, 'EURUSD', '1.1');
      status.push((await place(id, { quantity: '1000', ...fields })).status);
    }
    expect(Math.max(...status)).toBeLessThan(500);
  });

  test('leverage, quantities and page sizes are bounded', async () => {
    const id = await account();
    for (const bad of [0, 1001, 1.5, -1, '10']) expect((await c.patch(`${P}/accounts/${id}`, { forexLeverage: bad })).status).toBe(400);
    for (const bad of ['0', '-1', '1e5', 'NaN', '0.0000000000001']) expect((await place(id, { quantity: bad })).status).toBe(400);
    fx(t, 'EURUSD', '1.1');
    expect((await place(id, { quantity: '10001000' })).body.fields.quantity).toContain('maximum');
    expect((await c.get(`${P}/orders?limit=201`)).status).toBe(400);
  });
});

describe('ownership', () => {
  test('another user cannot read or change an order, position or account', async () => {
    const id = await account();
    fx(t, 'EURUSD', '1.1');
    const resting = (await place(id, { type: 'LIMIT', price: '1.05' })).body;
    await place(id);
    const position = (await portfolio(id)).openPositions[0];
    const other = (await activeUser(t)).c;
    const protection = { stopLoss: '1.05', takeProfit: null, trailingDistance: null };
    const attempts = [
      other.get(`${P}/orders/${resting.id}`), other.patch(`${P}/orders/${resting.id}`, { quantity: '1000' }), other.post(`${P}/orders/${resting.id}/cancel`),
      other.get(`${P}/positions/${position.id}`), other.put(`${P}/positions/${position.id}/protection`, protection),
      other.post(`${P}/positions/${position.id}/close`), other.post(`${P}/positions/${position.id}/close`, { quantity: '1000' }),
      other.get(`${P}/accounts/${id}`), other.patch(`${P}/accounts/${id}`, { forexLeverage: 100 }), other.get(`${P}/accounts/${id}/portfolio`),
      other.get(`${P}/accounts/${id}/transactions`), other.get(`${P}/accounts/${id}/analytics`),
      other.get(`${P}/instruments/EURUSD?accountId=${id}&exchange=FOREX`),
      other.post(`${P}/orders`, { accountId: id, exchange: 'FOREX', symbol: 'EURUSD', side: 'SELL', type: 'MARKET', quantity: '1000' }),
    ];
    for (const attempt of await Promise.all(attempts)) expect(attempt.status).toBe(404);
    expect((await other.get(`${P}/orders?accountId=${id}`)).body.total).toBe(0);
    expect((await other.get(`${P}/positions?accountId=${id}`)).body.total).toBe(0);
    expect((await getOrder(resting.id)).status).toBe('OPEN');
  });
});

describe('repeated and concurrent events', () => {
  test('the same price processed many times at once fills a triggered order once', async () => {
    const id = await account();
    fx(t, 'EURUSD', '1.1');
    const stop = (await place(id, { type: 'STOP_MARKET', stopPrice: '1.101', quantity: '50000' })).body;
    await refresh();
    fx(t, 'EURUSD', '1.102');
    await Promise.all(Array.from({ length: 8 }, () => t.paperTrading.engine.processSymbol('FOREX:EURUSD')));
    expect(await getOrder(stop.id)).toMatchObject({ status: 'FILLED', filledQuantity: '50000' });
    expect((await ledger(id)).filter((e: any) => e.type === 'ORDER_FILL')).toHaveLength(1);
    await reconciled(t, id);
  });

  test('depth is not handed out twice for one price', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'USDINR', '80'); // 100,000 per update
    const order = (await place(id, { symbol: 'USDINR', quantity: '250000' })).body;
    expect(order).toMatchObject({ status: 'PARTIALLY_FILLED', filledQuantity: '100000' });
    await refresh();
    await Promise.all(Array.from({ length: 5 }, () => t.paperTrading.engine.processSymbol('FOREX:USDINR')));
    expect((await getOrder(order.id)).filledQuantity).toBe('100000');
    await fxAndProcess(t, 'USDINR', '80');
    await fxAndProcess(t, 'USDINR', '80');
    expect(await getOrder(order.id)).toMatchObject({ status: 'FILLED', filledQuantity: '250000' });
    await reconciled(t, id);
  });

  test('simultaneous identical requests: one order, one close', async () => {
    const id = await account();
    fx(t, 'EURUSD', '1.1');
    const opened = await Promise.all(Array.from({ length: 5 }, () => place(id, { clientOrderId: 'once' })));
    expect(new Set(opened.map(r => r.body.id)).size).toBe(1);
    const p = (await portfolio(id)).openPositions[0];
    await Promise.all(Array.from({ length: 5 }, () => c.post(`${P}/positions/${p.id}/close`)));
    expect((await listOrders(id)).filter((o: any) => o.status === 'FILLED')).toHaveLength(2);
    expect((await portfolio(id)).openPositions).toEqual([]);
    await reconciled(t, id);
  });

  test('a stop firing while the trader closes does not close twice or open the other side', async () => {
    const id = await account();
    fx(t, 'EURUSD', '1.1');
    await place(id, { stopLoss: '1.09', takeProfit: '1.12' });
    await refresh();
    const p = (await portfolio(id)).openPositions[0];
    fx(t, 'EURUSD', '1.089');
    await Promise.all([
      t.paperTrading.engine.processSymbol('FOREX:EURUSD'),
      c.post(`${P}/positions/${p.id}/close`),
      c.post(`${P}/positions/${p.id}/close`, { quantity: '4000', clientOrderId: 'part' }),
      t.paperTrading.engine.processSymbol('FOREX:EURUSD'),
    ]);
    expect((await portfolio(id)).openPositions).toEqual([]);
    const sold = (await ledger(id)).filter((e: any) => e.type === 'ORDER_FILL' && e.metadata.side === 'SELL');
    expect(sold.reduce((sum: number, e: any) => sum + Number(e.metadata.quantity), 0)).toBe(10000);
    expect((await listOrders(id)).filter((o: any) => ['PENDING', 'OPEN', 'PARTIALLY_FILLED'].includes(o.status))).toEqual([]);
    await reconciled(t, id);
  });

  test('IOC takes what one price offers and drops the rest; FOK takes all or nothing', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'USDINR', '80');
    const fok = (await place(id, { symbol: 'USDINR', quantity: '150000', timeInForce: 'FOK' })).body;
    expect(fok).toMatchObject({ status: 'CANCELLED', filledQuantity: '0', reservedAmount: '0' });
    fx(t, 'USDINR', '80');
    const ioc = (await place(id, { symbol: 'USDINR', quantity: '150000', timeInForce: 'IOC' })).body;
    expect(ioc).toMatchObject({ status: 'CANCELLED', filledQuantity: '100000', reservedAmount: '0' });
    await refresh();
    await fxAndProcess(t, 'USDINR', '80');
    expect((await getOrder(ioc.id)).filledQuantity).toBe('100000');
    await reconciled(t, id);
  });
});

describe('editing a partly filled order', () => {
  test('quantity can grow, shrink to what is filled, never below it', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'USDINR', '80');
    const order = (await place(id, { symbol: 'USDINR', quantity: '250000' })).body;
    expect((await c.patch(`${P}/orders/${order.id}`, { quantity: '99000' })).body.code).toBe('INVALID_ORDER');
    expect((await c.patch(`${P}/orders/${order.id}`, { quantity: '300000' })).status).toBe(200);
    await reconciled(t, id);
    expect((await c.patch(`${P}/orders/${order.id}`, { quantity: '100000' })).body).toMatchObject({ status: 'FILLED', reservedAmount: '0', filledQuantity: '100000' });
    await reconciled(t, id);
    expect((await c.patch(`${P}/orders/${order.id}`, { quantity: '200000' })).body.code).toBe('NOT_CANCELLABLE');
  });
});

describe('margin', () => {
  test('a short is called, then stopped out, worst position first', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'EURUSD', '1.1'); fx(t, 'GBPUSD', '1.3');
    await place(id, { side: 'SELL', quantity: '400000' });
    await place(id, { side: 'SELL', symbol: 'GBPUSD', quantity: '300000' });
    await refresh();
    await fxAndProcess(t, 'EURUSD', '1.1125'); // about −5,000: equity 5,000 of 8,300 margin
    expect((await portfolio(id)).marginCallAt).not.toBeNull();
    expect((await portfolio(id)).openPositions).toHaveLength(2);
    fx(t, 'GBPUSD', '1.3');
    await fxAndProcess(t, 'EURUSD', '1.1150'); // equity below half the margin
    const after = await portfolio(id);
    expect(after.openPositions.map((p: any) => p.symbol)).toEqual(['GBPUSD']);
    expect(after.marginCallAt).not.toBeNull(); // still under the call level, above the stop-out
    expect(Number(after.marginLevel)).toBeGreaterThan(50);
    await reconciled(t, id);
  });

  // A loser without a fresh price counts as zero, so money already lost can still be spent.
  test('a losing position without a fresh price still counts against what a new order may use', async () => {
    // Its own day: the last known price must not come from another case, whose clock was rewound.
    const id = await account({ forexLeverage: 100 }, new Date('2026-12-16T15:00:00Z'));
    fx(t, 'EURUSD', '1.1');
    await place(id, { quantity: '500000' }); // margin 5,500
    fx(t, 'EURUSD', '1.092'); // −4,000: about 500 is free
    t.clock.advance(120);
    tick(t, 'BTCUSDT', '50000');
    // 3,000 USDT of BTC, paid in full.
    expect((await crypto(id, { quantity: '0.06' })).body.status).not.toBe('FILLED');
  });

  test('two symbols ticking together stop out only as much as needed', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'EURUSD', '1.1'); fx(t, 'GBPUSD', '1.3');
    await place(id, { quantity: '400000' });
    await place(id, { symbol: 'GBPUSD', quantity: '300000' });
    await refresh();
    fx(t, 'EURUSD', '1.085'); fx(t, 'GBPUSD', '1.3');
    await Promise.all([t.paperTrading.engine.processSymbol('FOREX:EURUSD'), t.paperTrading.engine.processSymbol('FOREX:GBPUSD')]);
    expect((await portfolio(id)).openPositions.map((p: any) => p.symbol)).toEqual(['GBPUSD']);
    expect((await listOrders(id)).filter((o: any) => o.source === 'LIQUIDATION')).toHaveLength(1);
    await reconciled(t, id);
  });

  // The winner's price stops arriving. It then counts as zero profit, so the account looks far
  // weaker than it is and the other side of the hedge is closed.
  test('a position without a fresh price does not cause the other one to be stopped out', async () => {
    const id = await account({ forexLeverage: 100 });
    fx(t, 'EURUSD', '1.1'); fx(t, 'GBPUSD', '1.3');
    await place(id, { side: 'BUY', quantity: '400000' });
    await place(id, { side: 'SELL', symbol: 'GBPUSD', quantity: '400000' });
    await refresh();
    fx(t, 'GBPUSD', '1.27'); // the short is +12,000
    fx(t, 'EURUSD', '1.078'); // the long is −8,800: equity is comfortably above the margin
    expect(Number((await portfolio(id)).marginEquity)).toBeGreaterThan(12_000);
    t.clock.advance(120); // no GBPUSD price for two minutes
    await fxAndProcess(t, 'EURUSD', '1.078');
    expect((await portfolio(id)).openPositions).toHaveLength(2);
  });

  test('nothing is closed while its market is closed; the gap at the open stops it out once', async () => {
    const friday = new Date('2026-12-18T21:00:00Z');
    const id = await account({ forexLeverage: 100 }, friday);
    fx(t, 'EURUSD', '1.1');
    await place(id, { quantity: '800000', stopLoss: '1.09' });
    await refresh();
    t.clock.current = new Date('2026-12-19T12:00:00Z');
    await t.paperTrading.engine.processSymbol('FOREX:EURUSD');
    await t.paperTrading.engine.sweep();
    expect((await portfolio(id)).openPositions).toHaveLength(1);
    t.clock.current = new Date('2026-12-20T22:30:00Z');
    await fxAndProcess(t, 'EURUSD', '1.07'); // gapped through both the stop and the whole balance
    const after = await portfolio(id);
    expect(after).toMatchObject({ openPositions: [], cashBalance: '0', reservedBalance: '0' });
    const adjustments = (await ledger(id)).filter((e: any) => e.type === 'ADJUSTMENT');
    expect(adjustments).toHaveLength(1);
    expect((await listOrders(id)).filter((o: any) => ['PENDING', 'OPEN', 'PARTIALLY_FILLED'].includes(o.status))).toEqual([]);
    await reconciled(t, id);
  });
});

describe('overnight', () => {
  test('Wednesday is charged three nights once, however often and concurrently it is swept', async () => {
    const id = await account({ forexLeverage: 100 }, new Date('2026-12-16T15:00:00Z')); // Wednesday
    fx(t, 'EURUSD', '1.1');
    expect((await place(id, { quantity: '100000' })).body.status).toBe('FILLED');
    t.clock.current = new Date('2026-12-16T22:05:00Z');
    await Promise.all(Array.from({ length: 6 }, () => t.paperTrading.services.overnight.sweep()));
    await t.paperTrading.services.overnight.sweep();
    const fees = () => ledger(id).then(l => l.filter((e: any) => e.type === 'FUNDING_FEE').map((e: any) => e.amount));
    expect(await fees()).toEqual(['-22.5']);
    t.clock.current = new Date('2026-12-21T15:00:00Z'); // Thursday and Friday, nothing for the weekend
    await t.paperTrading.services.overnight.sweep();
    expect(await fees()).toEqual(['-22.5', '-7.5', '-7.5']);
    await reconciled(t, id);
  });
});

describe('protection', () => {
  // A trader halves the stop's quantity with PATCH. When it fills, the take profit is cancelled as its
  // OCO sibling and the other half of the position is left with no protection at all.
  test('a partial-quantity stop leaves the rest of the position protected', async () => {
    const id = await account();
    fx(t, 'EURUSD', '1.1');
    await place(id, { quantity: '20000', stopLoss: '1.09', takeProfit: '1.12' });
    const stop = (await listOrders(id)).find((o: any) => o.type === 'STOP_MARKET');
    expect((await c.patch(`${P}/orders/${stop.id}`, { quantity: '10000' })).status).toBe(200);
    await refresh();
    await fxAndProcess(t, 'EURUSD', '1.089');
    const [left] = (await portfolio(id)).openPositions;
    expect(left.quantity).toBe('10000');
    expect([left.stopLoss, left.takeProfit]).not.toEqual([null, null]);
  });
});

describe('behaviour of existing unleveraged crypto accounts', () => {
  // Before this change a market buy filled at the ask plus 5 bps, whatever the recent prices did.
  // A 50 USDT order now pays up to 20 bps more after a few jumpy ticks (and 5 more around news).
  // Item 6 of the plan asks for slippage that varies: this is the intended extra cost while the price is jumping.
  test('a market order costs more only while the price keeps jumping', async () => {
    const id = await account();
    for (const price of ['50000', '50200', '50000', '50200', '50000']) tick(t, 'BTCUSDT', price);
    expect((await crypto(id, { quantity: '0.001' })).body.averageFillPrice).toBe('50125'); // 5 + 20 bps
    t.clock.advance(16);
    tick(t, 'BTCUSDT', '50000');
    expect((await crypto(id, { quantity: '0.001' })).body.averageFillPrice).toBe('50025');
  });
  test('in a calm market price, fee and reservation are as before, and nothing is margined', async () => {
    const id = await account();
    tick(t, 'BTCUSDT', '50000');
    const order = (await crypto(id, { quantity: '0.1' })).body;
    expect(order).toMatchObject({ status: 'FILLED', averageFillPrice: '50025', commission: '5.0025', reservedAmount: '0' });
    await refresh();
    await tickAndProcess(t, 'BTCUSDT', '100'); // a collapse: a fully paid long is never closed
    const p = await portfolio(id);
    expect(p).toMatchObject({ usedMargin: '0', marginLevel: null, marginCallAt: null });
    expect(p.openPositions).toHaveLength(1);
    t.clock.current = new Date('2026-12-18T15:00:00Z');
    await t.paperTrading.services.overnight.sweep();
    expect((await ledger(id)).some((e: any) => e.type === 'FUNDING_FEE')).toBe(false);
    await reconciled(t, id);
  });
});

describe('account type', () => {
  test('cannot change while something is open, so a trade pays one kind of cost throughout', async () => {
    const id = await account({ accountType: 'RAW' });
    fx(t, 'EURUSD', '1.1');
    await place(id, { quantity: '50000' });
    const open = (await portfolio(id)).openPositions[0];
    expect((await c.patch(`${P}/accounts/${id}`, { accountType: 'STANDARD' })).body.code).toBe('ACCOUNT_NOT_EMPTY');
    expect((await c.patch(`${P}/accounts/${id}`, { accountType: 'RAW', forexLeverage: 20 })).status).toBe(200); // unchanged type is fine
    fx(t, 'EURUSD', '1.1');
    await c.post(`${P}/positions/${open.id}/close`);
    expect((await portfolio(id)).totalFees).toBe('3.5');
    expect((await c.patch(`${P}/accounts/${id}`, { accountType: 'STANDARD' })).body.accountType).toBe('STANDARD');
  });
});

test('unrealized profit still supports leveraged positions', async () => {
  const id = await account({ forexLeverage: 100 });
  fx(t, 'EURUSD', '1.1');
  await place(id, { quantity: '800000' }); // margin 8,800.80 of 10,000
  fx(t, 'EURUSD', '1.12');
  expect((await place(id, { quantity: '500000' })).body.status).toBe('FILLED'); // 5,600 more
  await reconciled(t, id);
});
