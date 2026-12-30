// Unit tests for public/terminal/js/app/replay-account.js (pure: no DOM, no network; it imports only
// charges.js). Run with: bun run test:terminal   (bun test tests/terminal)
import { test, expect } from 'bun:test';
import { ReplayBook, applyFill, newPos, panelOrders, panelHistory } from '../../public/terminal/js/app/replay-account.js';

// BINANCE settles in USDT and charges CRYPTO_FEE: 0.1% of turnover on every fill, both sides.
// 2 @ 100 -> 0.2, 1 @ 110 -> 0.11: easy to check by hand.
const fee = (qty, px) => Math.round(Math.abs(qty) * px * 0.001 * 1e4) / 1e4;
const mkBook = (capital = 10_000) => new ReplayBook({
  ins: { key: 'BINANCE:BTCUSDT', display: 'BTCUSDT', type: 'EQ', exch: 'BINANCE', tick: 0.01 },
  capital, ccy: 'USDT', product: 'MIS',
});

// ---------------------------------------------------------------- marketable / resting orders

test('MARKET fills at the current replay price and charges the fee per fill', () => {
  const b = mkBook(10_000);
  const o = b.place({ side: 'BUY', qty: 2, otype: 'MARKET' }, 100, 0);
  expect(o.status).toBe('FILLED');
  expect(o.fill_price).toBe(100);
  expect(b.pos.qty).toBe(2);
  expect(b.pos.avg).toBe(100);
  expect(b.pos.charges).toBeCloseTo(fee(2, 100), 10);        // 0.2
  expect(b.fills).toHaveLength(1);
  expect(b.trades).toHaveLength(0);                          // nothing closed yet
  const s = b.summary(110);
  expect(s.balance).toBe(9999.8);                            // 10_000 + 0 realised - 0.2 charges
  expect(s.unrealized).toBe(20);                             // (110 - 100) * 2
  expect(s.equity).toBe(10019.8);
});

test('LIMIT rests until the path touches it, then fills at the limit (or the gapped open)', () => {
  const b = mkBook();
  const o = b.place({ side: 'BUY', qty: 1, otype: 'LIMIT', price: 95 }, 100, 0);
  expect(o.status).toBe('OPEN');
  expect(b.onEntry({ t: 10, o: 99, h: 99.5, l: 96, c: 97 })).toHaveLength(0);   // low 96 never touched 95
  const f = b.onEntry({ t: 20, o: 99, h: 99.5, l: 94, c: 96 });                 // came through 97 -> 94
  expect(f).toHaveLength(1);
  expect(f[0].price).toBe(95);                                // the limit itself
  expect(b.pos.qty).toBe(1);
  expect(b.pos.avg).toBe(95);

  // a session gap: > 60 s without an update, opening below the limit fills at the better open
  const g = mkBook();
  g.place({ side: 'BUY', qty: 1, otype: 'LIMIT', price: 95 }, 100, 0);
  const gf = g.onEntry({ t: 200, o: 90, h: 96, l: 89, c: 94 });
  expect(gf).toHaveLength(1);
  expect(gf[0].price).toBe(90);
});

test('a marketable limit fills straight away at the market', () => {
  const b = mkBook();
  const o = b.place({ side: 'BUY', qty: 1, otype: 'LIMIT', price: 105 }, 100, 0);
  expect(o.status).toBe('FILLED');
  expect(o.fill_price).toBe(100);                             // better than its own limit price
  expect(b.pos.avg).toBe(100);
});

// ---------------------------------------------------------------- stops

test('STOP fills at the trigger when the path comes through it, and at the open when it gaps', () => {
  const b = mkBook();
  const o = b.place({ side: 'BUY', qty: 1, otype: 'STOP', trigger: 105 }, 100, 0);
  expect(o.otype).toBe('SL-M');                               // STOP is the plain stop order
  expect(o.price).toBeNull();
  const f = b.onEntry({ t: 10, o: 103, h: 106, l: 102, c: 105 });
  expect(f).toHaveLength(1);
  expect(f[0].price).toBe(105);                               // crossed: fills at the trigger
  expect(o.note).toBe('stop triggered');
  expect(b.pos.qty).toBe(1);
  expect(b.pos.avg).toBe(105);

  // same stop, but the market opens through it after a session gap: slippage to the open
  const g = mkBook();
  g.place({ side: 'BUY', qty: 1, otype: 'STOP', trigger: 105 }, 100, 0);
  const gf = g.onEntry({ t: 200, o: 110, h: 112, l: 109, c: 111 });
  expect(gf).toHaveLength(1);
  expect(gf[0].price).toBe(110);
});

test('a stop on the wrong side of the market is rejected', () => {
  const b = mkBook();
  const o = b.place({ side: 'BUY', qty: 1, otype: 'STOP', trigger: 95 }, 100, 0);
  expect(o.status).toBe('REJECTED');
  expect(o.reject_reason).toContain('Buy stop must be above the current price');
  expect(b.fills).toHaveLength(0);
  expect(b.pos.qty).toBe(0);
});

test('STOP-LIMIT triggers at the trigger, then works as a limit at its price', () => {
  const b = mkBook();
  const o = b.place({ side: 'BUY', qty: 1, otype: 'SL', price: 106, trigger: 105 }, 100, 0);
  expect(o.status).toBe('OPEN');
  // trigger hit (high 107 >= 105) but the market never traded down to 106 (low 106.5): no fill yet
  expect(b.onEntry({ t: 10, o: 104, h: 107, l: 106.5, c: 106.8 })).toHaveLength(0);
  expect(o.status).toBe('TRIGGERED');
  // now it trades through the limit: previous price 106.8 > 106 -> filled at the limit
  const f = b.onEntry({ t: 20, o: 106.4, h: 107, l: 105.9, c: 106.2 });
  expect(f).toHaveLength(1);
  expect(f[0].price).toBe(106);
  expect(b.pos.avg).toBe(106);
});

// ---------------------------------------------------------------- OCO brackets

test('OCO: the stop is checked first and the sibling is cancelled when both are hit in one entry', () => {
  const b = mkBook();
  const e = b.place({ side: 'BUY', qty: 1, otype: 'MARKET', tp: 110, sl: 95 }, 100, 0);
  expect(e.status).toBe('FILLED');
  expect(b.working().map(o => o.otype)).toEqual(['SL-M', 'LIMIT']);      // the stop is the lower id

  const f = b.onEntry({ t: 10, o: 109, h: 111, l: 94, c: 108 });        // low 94 <= 95 and high 111 >= 110
  expect(f).toHaveLength(1);
  expect(f[0].otype).toBe('SL-M');
  expect(f[0].price).toBe(95);
  expect(b.pos.qty).toBe(0);
  const tp = b.orders.find(o => o.otype === 'LIMIT');
  expect(tp.status).toBe('CANCELLED');
  expect(tp.note).toBe('OCO sibling filled');
  expect(b.pos.realized).toBeCloseTo(-5, 10);                            // 95 - 100
  expect(b.pos.charges).toBeCloseTo(fee(1, 100) + fee(1, 95), 10);      // 0.1 + 0.095
  const s = b.summary(96);
  expect(s.balance).toBe(9994.81);                            // 10_000 - 5 realised - 0.195 charges, rounded to the paisa
});

test('OCO: the take-profit cancels the stop when it fills first', () => {
  const b = mkBook();
  b.place({ side: 'BUY', qty: 1, otype: 'MARKET', tp: 110, sl: 95 }, 100, 0);
  const f = b.onEntry({ t: 10, o: 108, h: 112, l: 96, c: 109 });        // low 96 > 95: the stop is untouched
  expect(f).toHaveLength(1);
  expect(f[0].otype).toBe('LIMIT');
  expect(f[0].price).toBe(110);
  expect(b.orders.find(o => o.otype === 'SL-M').status).toBe('CANCELLED');
  expect(b.pos.qty).toBe(0);
  expect(b.pos.realized).toBeCloseTo(10, 10);                            // 110 - 100
  expect(b.working()).toHaveLength(0);
});

// ---------------------------------------------------------------- applyFill accounting

test('applyFill: adds to the position, then reduces with average-price realised P&L', () => {
  const p = newPos();
  applyFill(p, 'BUY', 2, 100, 1, 1, 100);
  expect(p).toMatchObject({ qty: 2, avg: 100, realized: 0, charges: 1, open_charges: 1, opened: 100, fills: 1 });

  const segs = applyFill(p, 'SELL', 1, 110, 0.5, 1, 200);
  expect(segs).toEqual([
    { side: 'LONG', qty: 1, entry: 100, exit: 110, entry_ts: 100, exit_ts: 200, gross: 10, charges: 1, net: 9 },
  ]);                                                                       // 0.5 entry + 0.5 exit charged
  expect(p.qty).toBe(1);
  expect(p.avg).toBe(100);
  expect(p.realized).toBe(10);
  expect(p.charges).toBeCloseTo(1.5, 10);
  expect(p.open_charges).toBeCloseTo(0.5, 10);                              // the other half of the entry fee
});

test('applyFill: a fill larger than the position reverses it at the fill price', () => {
  const p = newPos();
  applyFill(p, 'BUY', 2, 100, 1, 1, 100);
  applyFill(p, 'SELL', 1, 110, 0.5, 1, 200);

  const segs = applyFill(p, 'SELL', 3, 120, 0.6, 1, 300);                   // sells 3 against a long of 1
  expect(segs).toHaveLength(1);
  expect(segs[0]).toMatchObject({ side: 'LONG', qty: 1, entry: 100, exit: 120, gross: 20 });
  expect(segs[0].charges).toBeCloseTo(0.7, 10);                             // 0.5 entry + 0.6/3 exit
  expect(p.qty).toBe(-2);                                                   // the remainder opens short
  expect(p.avg).toBe(120);
  expect(p.opened).toBe(300);
  expect(p.realized).toBe(30);                                             // 10 + 20

  const close = applyFill(p, 'BUY', 2, 115, 0.4, 1, 400);                   // covers the short
  expect(close[0]).toMatchObject({ side: 'SHORT', qty: 2, entry: 120, exit: 115, gross: 10 });
  expect(p.qty).toBe(0);
  expect(p.avg).toBe(0);
  expect(p.opened).toBeNull();
  expect(p.realized).toBe(40);
  expect(p.charges).toBeCloseTo(2.5, 10);                                   // 1 + 0.5 + 0.6 + 0.4
});

// ---------------------------------------------------------------- figures

test('summary: balance = capital + realised - charges, equity = balance + unrealised', () => {
  const b = mkBook(10_000);
  b.place({ side: 'BUY', qty: 2, otype: 'MARKET' }, 100, 0);                // fee 0.2
  b.place({ side: 'SELL', qty: 1, otype: 'MARKET' }, 110, 100);             // fee 0.11, realises 10
  const s = b.summary(105);
  expect(s.initial).toBe(10_000);
  expect(s.realized).toBe(10);
  expect(s.charges).toBe(0.31);
  expect(s.balance).toBe(10009.69);                                         // 10_000 + 10 - 0.31
  expect(s.unrealized).toBe(5);                                             // (105 - 100) * 1 left open
  expect(s.equity).toBe(10014.69);
  expect(s.net).toBe(9.69);
  expect(s.balance).toBeCloseTo(s.initial + s.realized - s.charges, 10);
});

test('panel keeps edited brackets on one parent and shows the recorded stop fill', () => {
  const b = mkBook();
  const limit = b.place({ side: 'BUY', qty: 1, otype: 'LIMIT', price: 90 }, 100, 0);
  b.cancel(limit.id);
  b.place({ side: 'BUY', qty: 2, otype: 'MARKET', sl: 95, tp: 110 }, 100, 1);
  b.setBrackets({ sl: 96 }, 100, 2);
  expect(panelOrders(b)).toHaveLength(1);
  expect(panelOrders(b)[0].children).toHaveLength(2);
  b.onEntry({ t: 3, o: 94, h: 94, l: 94, c: 94 });
  expect(panelOrders(b)).toMatchObject([{ sl: 96, tp: 110, children: [] }]);
  expect(panelHistory(b)).toMatchObject([{ price: 100, qty: 2, closed: 2, exitPrice: b.fills[1].price, reason: 'SL', realized: b.fills[1].realized, sl: 96, tp: 110 }]);
  expect(b.fills).toHaveLength(2);
});

test('panel combines partial closes and apportions reversal fees', () => {
  const b = mkBook();
  b.place({ side: 'SELL', qty: 3, otype: 'MARKET' }, 100, 1);
  b.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 94, 2);
  expect(panelHistory(b)).toMatchObject([{ open: true, closed: 1, realized: 6 }]);
  b.place({ side: 'BUY', qty: 4, otype: 'MARKET' }, 97, 3);
  b.closePosition(99, 4);
  const rows = panelHistory(b);
  expect(panelOrders(b)).toMatchObject([{ side: "SELL", qty: 3 }, { side: "BUY", qty: 2 }]);
  expect(rows).toMatchObject([{ qty: 3, exitPrice: 96, realized: 12, reason: 'REVERSAL' }, { qty: 2, price: 97, realized: 4, reason: 'MANUAL' }]);
  rows.forEach((row, i) => expect(row.charges).toBeCloseTo(b.roundTrips[i].charges, 9));
});

test('panel clears removed stops and merges a short take profit', () => {
  const b = mkBook();
  b.place({ side: 'SELL', qty: 2, otype: 'MARKET', sl: 105, tp: 90 }, 100, 1);
  b.setBrackets({ sl: null }, 100, 2);
  expect(panelOrders(b)[0].sl).toBeNull();
  b.onEntry({ t: 3, o: 100, h: 100, l: 89, c: 90 });
  expect(panelHistory(b)).toMatchObject([{ side: 'SELL', qty: 2, exitPrice: 90, reason: 'TP', realized: 20 }]);
});

test('Orders retains the entry through partial and full manual closes', () => {
  const b = mkBook();
  const entry = b.place({ side: 'BUY', qty: 4, otype: 'MARKET', sl: 95, tp: 110 }, 100, 1);
  const exit = b.place({ side: 'SELL', qty: 2, otype: 'LIMIT', price: 105 }, 100, 2);
  expect(panelOrders(b).map(o => o.id)).toContain(exit.id);
  b.onEntry({ t: 3, o: 100, h: 105, l: 99, c: 105 });
  expect(panelOrders(b)).toMatchObject([{ id: entry.id, qty: 4, trade: { closed: 2, open: true } }]);
  b.closePosition(103, 4);
  expect(panelOrders(b)).toMatchObject([{ id: entry.id, qty: 4, fill_price: 100, trade: { closed: 4, exitPrice: 104, reason: 'MANUAL', realized: 16 } }]);
  expect(b.fills).toHaveLength(3);
});
