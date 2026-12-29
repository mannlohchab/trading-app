// Seeded random trading against the whole module: whatever a trader does, in whatever order and
// however prices move, the books must stay consistent after every step.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { asc, eq } from 'drizzle-orm';
import { paperAccounts, paperOrders, paperPositions, paperTransactions, tradingSymbols } from '../../src/db/schema';
import { dec } from '../../src/modules/backtesting';
import { marketOpen } from '../../src/modules/market/domain/trading-hours';
import { activeUser } from '../helpers/users';
import { forexSetup, reconciled, tick, type App, type Http } from './fixtures';

const P = '/api/v1/paper';
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 8);
const STEPS = Number(process.env.FUZZ_STEPS ?? 160);
const FIRST = Number(process.env.FUZZ_FIRST ?? 1);

type Market = { symbol: string; exchange: 'BINANCE' | 'FOREX'; start: number; decimals: number; sizes: string[] };
const MARKETS: Market[] = [
  { symbol: 'BTCUSDT', exchange: 'BINANCE', start: 50000, decimals: 2, sizes: ['0.001', '0.01', '0.07', '0.3', '1.5'] },
  { symbol: 'ETHUSDT', exchange: 'BINANCE', start: 2000, decimals: 2, sizes: ['0.01', '0.3', '2', '7', '30'] },
  { symbol: 'EURUSD', exchange: 'FOREX', start: 1.1, decimals: 5, sizes: ['1000', '7000', '30000', '200000', '1500000'] },
  { symbol: 'USDJPY', exchange: 'FOREX', start: 150, decimals: 3, sizes: ['1000', '3000', '50000', '400000'] },
  { symbol: 'USDINR', exchange: 'FOREX', start: 85, decimals: 4, sizes: ['1000', '13000', '150000'] },
  { symbol: 'JPYINR', exchange: 'FOREX', start: 0.57, decimals: 5, sizes: ['1000', '30000', '700000'] },
  { symbol: 'XAUUSD', exchange: 'FOREX', start: 4000, decimals: 2, sizes: ['1', '7', '60', '300'] },
];
const LIVE = ['PENDING', 'OPEN', 'PARTIALLY_FILLED'];

let t: App, c: Http, names: Map<string, string>;
beforeAll(async () => {
  const s = await forexSetup();
  t = s.t; c = s.c;
  await c.patch(`${P}/accounts/${s.account.id}`, { status: 'CLOSED' });
  names = new Map((await t.db.select({ id: tradingSymbols.id, symbol: tradingSymbols.symbol }).from(tradingSymbols)).map(r => [r.id, r.symbol]));
}, 60_000);
afterAll(() => t.close?.());

function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
    chance: (p: number) => next() < p,
  };
}

async function run(seed: number) {
  const r = random(seed);
  t.clock.current = new Date(t.clock.current.getTime() + 3 * 86_400_000);
  while (!marketOpen('XAUUSD', t.clock.now().getTime())) t.clock.advance(3600);
  t.paperTrading.services.quotes.invalidate('FOREX');
  t.paperTrading.services.quotes.invalidate('BINANCE');

  c = (await activeUser(t)).c; // accounts per user are limited
  const leverage = () => r.pick([1, 1, 2, 5, 10, 30, 100]);
  const balance = r.pick(['500', '5000', '20000']), forexLeverage = leverage(), cryptoLeverage = leverage();
  const created = await c.post(`${P}/accounts`, { name: `fuzz ${seed}`, initialBalance: balance, forexLeverage, cryptoLeverage, accountType: r.pick(['STANDARD', 'RAW']) });
  expect(created.status).toBe(201);
  const accountId = created.body.id as string;
  const log: string[] = [];
  const prices = new Map(MARKETS.map(m => [m.symbol, m.start]));
  const price = (m: Market, offsetPercent = 0) => (prices.get(m.symbol)! * (1 + offsetPercent / 100)).toFixed(m.decimals);

  const feed = (m: Market) => {
    const last = price(m);
    const spread = m.exchange === 'FOREX' ? (prices.get(m.symbol)! * r.next() * 0.0002) : (prices.get(m.symbol)! * 0.0001);
    tick(t, m.symbol, last, { exchange: m.exchange, bid: last, ask: (Number(last) + spread).toFixed(m.decimals), quoteVolume: r.pick(['1', '50000000', '3000000000']) });
  };
  const feedAll = () => MARKETS.forEach(feed);
  const process_ = async (m: Market) => {
    await t.paperTrading.engine.refresh();
    await t.paperTrading.engine.processSymbol(`${m.exchange}:${m.symbol}`);
    // After the engine has seen a price, no account stays below the stop-out while it can still close something.
    if (!marketOpen(m.symbol, t.clock.now().getTime()) && m.exchange === 'FOREX') return;
    if (!(await openPositions()).some(p => names.get(p.symbolId) === m.symbol && p.leverage > 1)) return;
    const [account] = await t.db.select().from(paperAccounts).where(eq(paperAccounts.id, accountId));
    const marks = await t.paperTrading.services.margin.marks(accountId);
    const state = await t.paperTrading.services.margin.state(t.db, account!, marks);
    if (state.marginLevel !== null && Number(state.marginLevel) <= 50 && state.positions.some(p => p.leverage > 1 && p.mark && p.marketOpen)) {
      throw new Error(`seed ${seed}: margin level ${state.marginLevel} left below the stop-out\n${log.slice(-12).join('\n')}`);
    }
  };

  const orders = () => t.db.select().from(paperOrders).where(eq(paperOrders.paperAccountId, accountId)).orderBy(asc(paperOrders.createdAt), asc(paperOrders.id));
  const positions = () => t.db.select().from(paperPositions).where(eq(paperPositions.paperAccountId, accountId));

  async function check(step: string) {
    const fail = (message: string) => { throw new Error(`seed ${seed}, ${step}: ${message}\n${log.slice(-12).join('\n')}`); };
    const result = await t.paperTrading.services.accounts.reconcile(accountId);
    if (!result.ok) fail(result.mismatches.join('; '));
    const [account] = await t.db.select().from(paperAccounts).where(eq(paperAccounts.id, accountId));
    if (dec.isNegative(dec.from(account!.reservedBalance))) fail('negative reserved balance');
    const [all, held] = await Promise.all([orders(), positions()]);
    const open = held.filter(p => p.status === 'OPEN');
    if (new Set(open.map(p => p.symbolId)).size !== open.length) fail('two open positions on one symbol');
    for (const p of open) {
      if (!(dec.cmp(p.quantity, '0') > 0)) fail('open position without quantity');
      if (dec.isNegative(dec.from(p.collateral))) fail('negative collateral');
    }
    for (const o of all) {
      const live = LIVE.includes(o.status);
      if (dec.isNegative(dec.from(o.reservedAmount))) fail(`negative reservation on ${o.id}`);
      if (!live && !dec.isZero(dec.from(o.reservedAmount))) fail(`${o.status} order still reserves ${o.reservedAmount}`);
      if (dec.cmp(o.filledQuantity, o.quantity) > 0) fail(`order ${o.orderType} filled ${o.filledQuantity} of ${o.quantity}`);
      if (live && o.status !== 'PARTIALLY_FILLED' && !dec.isZero(dec.from(o.filledQuantity))) fail(`${o.status} order with fills`);
      if (live && o.source === 'PROTECTIVE') {
        const p = open.find(x => x.symbolId === o.symbolId);
        if (!p) fail(`protective ${o.orderType} outlives its position (${names.get(o.symbolId)})`);
        if (o.side !== (p!.side === 'LONG' ? 'SELL' : 'BUY')) fail('protective order on the wrong side');
        const remaining = dec.sub(o.quantity, o.filledQuantity);
        if (dec.cmp(remaining, p!.quantity) > 0) fail(`protective ${remaining} exceeds position ${p!.quantity}`);
      }
    }
    for (const symbolId of new Set(open.map(p => p.symbolId))) {
      for (const type of ['STOP_MARKET', 'LIMIT']) {
        if (all.filter(o => LIVE.includes(o.status) && o.source === 'PROTECTIVE' && o.symbolId === symbolId && o.orderType === type).length > 1) fail(`two protective ${type}`);
      }
    }

    // An independent book, built only from the trades: positions, fees and cash must agree with it.
    const entries = await t.db.select().from(paperTransactions).where(eq(paperTransactions.paperAccountId, accountId)).orderBy(asc(paperTransactions.sequence));
    const book = new Map<string, { quantity: number; average: number }>();
    let realized = 0, fees = 0, swap = 0, writtenOff = 0, deposit = 0;
    for (const e of entries) {
      const m = e.metadata as Record<string, any>;
      if (e.transactionType === 'INITIAL_DEPOSIT') deposit += Number(e.amount);
      if (e.transactionType === 'FUNDING_FEE') swap -= Number(e.amount);
      if (e.transactionType === 'ADJUSTMENT') writtenOff += Number(e.amount);
      if (e.transactionType === 'TRADING_FEE') fees -= Number(e.amount);
      if (e.transactionType === 'REALIZED_PNL') realized += Number(e.amount);
      if (e.transactionType !== 'ORDER_FILL') continue;
      const signed = Number(m.quantity) * (m.side === 'BUY' ? 1 : -1);
      const now = book.get(m.symbol) ?? { quantity: 0, average: 0 };
      const total = now.quantity + signed;
      if (now.quantity === 0 || Math.sign(now.quantity) === Math.sign(signed)) {
        book.set(m.symbol, { quantity: total, average: (now.average * Math.abs(now.quantity) + Number(m.price) * Math.abs(signed)) / Math.abs(total) });
      } else if (Math.abs(total) < 1e-9) book.set(m.symbol, { quantity: 0, average: 0 });
      else book.set(m.symbol, { quantity: total, average: Math.sign(total) === Math.sign(now.quantity) ? now.average : Number(m.price) });
    }
    for (const [symbol, expected] of book) {
      const p = open.find(x => names.get(x.symbolId) === symbol);
      const quantity = p ? Number(p.quantity) * (p.side === 'LONG' ? 1 : -1) : 0;
      if (Math.abs(quantity - expected.quantity) > 1e-7) fail(`${symbol} position ${quantity}, trades say ${expected.quantity}`);
      if (p && Math.abs(Number(p.averageEntryPrice) / expected.average - 1) > 1e-7) fail(`${symbol} entry ${p.averageEntryPrice}, trades say ${expected.average}`);
    }
    const cash = deposit + realized - fees - swap + writtenOff;
    if (Math.abs(cash - Number(account!.currentBalance)) > 1e-5) fail(`cash ${account!.currentBalance} ≠ ${cash}`);

    const summary = (await c.get(`${P}/accounts/${accountId}/portfolio`)).body;
    const unrealized = summary.openPositions.reduce((s: number, p: any) => s + Number(p.unrealizedPnl ?? 0), 0);
    if (Math.abs(Number(summary.totalEquity) - (Number(account!.currentBalance) + unrealized)) > 1e-5) fail(`equity ${summary.totalEquity} ≠ cash ${account!.currentBalance} + ${unrealized}`);
  }

  const liveOrders = async () => (await orders()).filter(o => LIVE.includes(o.status));
  const openPositions = async () => (await positions()).filter(p => p.status === 'OPEN');
  /** Half the orders are sized against what the account can carry, so margin calls and stop-outs happen. */
  const size = (m: Market) => {
    if (r.chance(0.5)) return r.pick(m.sizes);
    const dollars = Number(balance) * (m.exchange === 'FOREX' ? forexLeverage : cryptoLeverage) * r.pick([0.02, 0.1, 0.25, 0.7]);
    const unit = m.symbol === 'USDJPY' || m.symbol === 'USDINR' ? 1 : m.symbol === 'JPYINR' ? prices.get('JPYINR')! / prices.get('USDINR')! : prices.get(m.symbol)!;
    const step = m.exchange === 'BINANCE' ? '0.00001' : m.symbol === 'XAUUSD' ? '1' : '1000';
    const units = dec.floorToStep((dollars / unit).toFixed(8), step);
    return dec.isZero(units) ? step : units;
  };
  const marketOf = (symbolId: string) => MARKETS.find(m => m.symbol === names.get(symbolId))!;
  const protection = (m: Market, side: 'BUY' | 'SELL', reference: number) => {
    const at = (percent: number) => (reference * (1 + percent / 100)).toFixed(m.decimals);
    const sign = side === 'BUY' ? 1 : -1;
    return {
      ...(r.chance(0.6) && { stopLoss: at(-sign * r.pick([0.05, 0.3, 2])) }),
      ...(r.chance(0.5) && { takeProfit: at(sign * r.pick([0.05, 0.3, 2])) }),
      ...(r.chance(0.3) && { trailingDistance: (reference * r.pick([0.0005, 0.003, 0.02])).toFixed(m.decimals) }),
    };
  };
  const outcomes = new Map<string, number>();
  const note = (what: string, response: { status: number; body: any }) => {
    log.push(`  ${what} -> ${response.status} ${response.body?.code ?? response.body?.status ?? response.body?.order?.status ?? ''}`);
    if (response.status >= 500) throw new Error(`seed ${seed}: server error on ${what}\n${log.slice(-6).join('\n')}`);
    const key = response.body?.code ?? 'ok';
    outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
  };

  feedAll();
  await t.paperTrading.services.rates.rate('JPY');
  await t.paperTrading.services.rates.rate('INR');

  for (let step = 0; step < STEPS; step++) {
    const m = r.pick(MARKETS);
    const action = r.int(0, 99);
    const label = `step ${step}`;
    log.push(`${label} action ${action} ${m.symbol} @ ${price(m)} ${t.clock.now().toISOString()}`);
    if (action < 34) {
      feed(m);
      const side = r.pick(['BUY', 'SELL'] as const);
      const type = r.pick(['MARKET', 'MARKET', 'MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT'] as const);
      const away = r.pick([0.02, 0.1, 0.5, 2]) * (side === 'BUY' ? 1 : -1);
      const marketable = r.chance(0.25);
      const stopPrice = type.startsWith('STOP') ? price(m, away) : undefined;
      const limit = type === 'LIMIT' ? price(m, marketable ? Math.abs(away) * (side === 'BUY' ? 1 : -1) : -away)
        : type === 'STOP_LIMIT' ? price(m, away + (r.chance(0.5) ? 0.1 : -0.1) * (side === 'BUY' ? 1 : -1)) : undefined;
      const reduceOnly = r.chance(0.15);
      const timeInForce = stopPrice ? r.pick(['GTC', 'GTC', 'DAY']) : r.pick(['GTC', 'GTC', 'GTC', 'IOC', 'FOK', 'DAY']);
      const body = {
        accountId, exchange: m.exchange, symbol: m.symbol, side, type, quantity: size(m), timeInForce, reduceOnly,
        ...(limit && { price: limit }), ...(stopPrice && { stopPrice }),
        ...(!reduceOnly && r.chance(0.4) && protection(m, side, Number(limit ?? stopPrice ?? price(m)))),
      };
      note(`place ${JSON.stringify(body).slice(40)}`, await c.post(`${P}/orders`, body));
    } else if (action < 37) {
      // A crash against something held: big enough, at its leverage, to reach a margin call or beyond.
      const held = await openPositions();
      if (!held.length) continue;
      const p = r.pick(held), pm = marketOf(p.symbolId);
      const move = r.pick([30, 70, 110, 300]) / Math.max(p.leverage, 2);
      prices.set(pm.symbol, prices.get(pm.symbol)! * Math.max(0.3, 1 + (p.side === 'LONG' ? -move : move) / 100));
      feedAll();
      for (const x of MARKETS) await process_(x);
    } else if (action < 62) {
      const move = r.chance(0.15) ? r.pick([1, 3, 12]) : r.pick([0.02, 0.1, 0.4]);
      prices.set(m.symbol, prices.get(m.symbol)! * (1 + (r.next() - 0.5) * 2 * move / 100));
      feed(m);
      await process_(m);
      if (r.chance(0.2)) await process_(m); // the same price again changes nothing
    } else if (action < 70) {
      const live = await liveOrders();
      if (!live.length) continue;
      const o = r.pick(live), om = marketOf(o.symbolId);
      feed(om);
      const body: Record<string, unknown> = {};
      const near = (value: string) => (Number(value) * (1 + (r.next() - 0.5) / 100)).toFixed(om.decimals);
      if (r.chance(0.4)) body.quantity = r.chance(0.3) && o.status === 'PARTIALLY_FILLED' ? dec.from(o.filledQuantity) : r.pick(om.sizes);
      if (o.price && r.chance(0.5)) body.price = r.chance(0.3) ? price(om, o.side === 'BUY' ? 0.3 : -0.3) : near(o.price);
      if (o.stopPrice && r.chance(0.4)) body.stopPrice = near(o.stopPrice);
      if (r.chance(0.3)) body.stopLoss = r.chance(0.3) ? null : price(om, r.pick([-1, 1]));
      if (r.chance(0.3)) body.takeProfit = r.chance(0.3) ? null : price(om, r.pick([-1, 1]));
      if (r.chance(0.2)) body.trailingDistance = r.chance(0.3) ? null : (prices.get(om.symbol)! * 0.004).toFixed(om.decimals);
      if (!Object.keys(body).length) continue;
      note(`edit ${o.source} ${o.orderType} ${o.status} ${JSON.stringify(body)}`, await c.patch(`${P}/orders/${o.id}`, body));
    } else if (action < 75) {
      const live = await liveOrders();
      if (live.length) { const o = r.pick(live); note(`cancel ${o.source} ${o.orderType}`, await c.post(`${P}/orders/${o.id}/cancel`)); }
    } else if (action < 82) {
      const held = await openPositions();
      if (!held.length) continue;
      const p = r.pick(held), pm = marketOf(p.symbolId);
      feed(pm);
      const body = r.chance(0.6) ? { quantity: r.chance(0.3) ? dec.floorToStep(dec.div(p.quantity, '2'), pm.exchange === 'BINANCE' ? '0.00001' : pm.symbol === 'XAUUSD' ? '1' : '1000') : r.pick(pm.sizes), clientOrderId: `c-${seed}-${step}` } : {};
      note(`close ${JSON.stringify(body)}`, await c.post(`${P}/positions/${p.id}/close`, body));
    } else if (action < 87) {
      const held = await openPositions();
      if (!held.length) continue;
      const p = r.pick(held), pm = marketOf(p.symbolId);
      feed(pm);
      const legs = protection(pm, p.side === 'LONG' ? 'BUY' : 'SELL', prices.get(pm.symbol)!);
      const body = { stopLoss: null, takeProfit: null, trailingDistance: null, ...legs };
      note(`protect ${JSON.stringify(body)}`, await c.put(`${P}/positions/${p.id}/protection`, body));
    } else if (action < 89) {
      note('settings', await c.patch(`${P}/accounts/${accountId}`, { forexLeverage: leverage(), cryptoLeverage: leverage(), accountType: r.pick(['STANDARD', 'RAW']), status: r.chance(0.15) ? 'PAUSED' : 'ACTIVE' }));
    } else if (action < 93) {
      t.clock.advance(r.pick([20, 70, 700, 3600 * 5, 3600 * 20]));
      await t.paperTrading.engine.sweep();
      feedAll();
      await t.paperTrading.engine.sweep();
      if (r.chance(0.5)) for (const x of MARKETS) await process_(x);
    } else if (action < 94) {
      // Friday evening to Sunday night, then a gap.
      while (new Date(t.clock.now()).getUTCDay() !== 6) t.clock.advance(3600);
      MARKETS.filter(x => x.exchange === 'BINANCE').forEach(feed);
      for (const x of MARKETS) await process_(x);
      await t.paperTrading.engine.sweep();
      while (!marketOpen('XAUUSD', t.clock.now().getTime())) t.clock.advance(1800);
      for (const x of MARKETS) prices.set(x.symbol, prices.get(x.symbol)! * (1 + (r.next() - 0.5) * 8 / 100));
      feedAll();
      for (const x of MARKETS) await process_(x);
    } else {
      feedAll();
      for (const x of MARKETS) await process_(x);
    }
    await check(label);
  }
  await reconciled(t, accountId);
  const entries = await t.db.select().from(paperTransactions).where(eq(paperTransactions.paperAccountId, accountId));
  const count = (type: string) => entries.filter(e => e.transactionType === type).length;
  const all = await orders();
  return {
    fills: count('ORDER_FILL'), overnight: count('FUNDING_FEE'), writeOffs: count('ADJUSTMENT'),
    stopOuts: all.filter(o => o.source === 'LIQUIDATION' && o.status === 'FILLED').length,
    protective: all.filter(o => o.source === 'PROTECTIVE' && !dec.isZero(o.filledQuantity)).length,
    partial: all.filter(o => (o.metadata as any).fillProgress?.count > 1).length,
    outcomes: Object.fromEntries(outcomes),
  };
}

describe('random trading keeps the books consistent', () => {
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
    test(`seed ${seed}`, async () => {
      const summary = await run(seed);
      if (process.env.FUZZ_VERBOSE) console.log(seed, JSON.stringify(summary));
      expect(summary.fills).toBeGreaterThan(0);
    }, 60_000);
  }
});
