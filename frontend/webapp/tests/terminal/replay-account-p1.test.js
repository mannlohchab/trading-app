// Phase 1 (sessions) tests for public/terminal/js/app/replay-account.js: costs (spread + custom commission),
// risk sizing, partial closes, auto-breakeven, round-trip grouping and save/load. Pure: no DOM, no network.
// Run with: bun run test:terminal   (bun test tests/terminal)
import { test, expect } from 'bun:test';
import { ReplayBook, sizeForRisk, floorQty, qtyStep } from '../../public/terminal/js/app/replay-account.js';

// BINANCE settles in USDT and charges CRYPTO_FEE: 0.1% of turnover on every fill, both sides (charges.js).
const fee = (qty, px) => Math.round(Math.abs(qty) * px * 0.001 * 1e4) / 1e4;
const INS = { key: 'BINANCE:BTCUSDT', display: 'BTCUSDT', type: 'EQ', exch: 'BINANCE', tick: 0.01 };
const mkBook = (opts = {}) => new ReplayBook({ ins: INS, capital: 10_000, ccy: 'USDT', product: 'MIS', ...opts });

// ---------------------------------------------------------------- costs: spread

test('spread: buys fill at price + spread/2, sells at price - spread/2, tick-rounded', () => {
  const b = mkBook({ costs: { spread: 0.1 } });
  const buy = b.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 0);
  expect(buy.fill_price).toBe(100.05);
  expect(b.pos.avg).toBe(100.05);

  const sell = b.place({ side: 'SELL', qty: 1, otype: 'MARKET' }, 100, 10);
  expect(sell.fill_price).toBe(99.95);
  expect(b.pos.qty).toBe(0);
  expect(b.pos.realized).toBeCloseTo(-0.1, 10);                  // the round trip costs the whole spread

  // a resting limit: the spread sits on top of the price the path chose
  const c = mkBook({ costs: { spread: 0.1 } });
  c.place({ side: 'BUY', qty: 1, otype: 'LIMIT', price: 95 }, 100, 0);
  const f = c.onEntry({ t: 10, o: 99, h: 99.5, l: 94, c: 96 });
  expect(f).toHaveLength(1);
  expect(f[0].price).toBe(95.05);

  // no costs configured -> the plain replay price (the default changes nothing)
  const d = mkBook();
  expect(d.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 0).fill_price).toBe(100);
});

// ---------------------------------------------------------------- costs: custom commission

test('costs.commissionPerLot / commissionPct replace the charges.js tariff on every fill', () => {
  const b = mkBook({ costs: { commissionPerLot: 2, commissionPct: 0.1 } });
  b.place({ side: 'BUY', qty: 2, otype: 'MARKET' }, 100, 0);
  expect(b.pos.charges).toBeCloseTo(2 * 2 + 0.1 / 100 * 100 * 2, 10);       // 4.2 - charges.js would want 0.2
  b.place({ side: 'SELL', qty: 1, otype: 'MARKET' }, 110, 10);
  expect(b.pos.charges).toBeCloseTo(4.2 + (2 * 1 + 0.1 / 100 * 110 * 1), 10);   // + 2.11
  const s = b.summary(110);
  expect(s.realized).toBeCloseTo(10, 10);
  expect(s.charges).toBeCloseTo(6.31, 10);
  expect(s.balance).toBeCloseTo(10_000 + 10 - 6.31, 10);

  // the commission is charged on the spread-inclusive fill price
  const c = mkBook({ costs: { spread: 0.2, commissionPct: 1 } });
  c.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 0);
  expect(c.fills[0].price).toBe(100.1);
  expect(c.pos.charges).toBeCloseTo(1.001, 10);                             // 1% of 100.1
});

// ---------------------------------------------------------------- risk sizing

test('sizeForRisk: money risk floored to the instrument step, 0 on invalid input', () => {
  expect(sizeForRisk(10_000, 1, 100, 98)).toBe(50);                  // 100 / 2
  expect(sizeForRisk(10_000, 1, 100, 97)).toBe(33);                  // 33.33 floored down
  expect(sizeForRisk(10_000, 1, 98, 100)).toBe(50);                  // the distance is absolute (short entry)
  expect(sizeForRisk(100_000, 5, 1000, 990, 1, 75)).toBe(450);       // F&O lot: 500 -> a multiple of 75
  expect(sizeForRisk(10_000, 1, 100, 98, 1, 0.5)).toBe(50);          // a step that divides evenly
  expect(sizeForRisk(1_000, 1, 200_000, 197_000, 1, 0.00001)).toBe(0.00333);   // crypto step: 10 / 3000 floored

  expect(sizeForRisk(10_000, 1, 100, 100)).toBe(0);                  // stop on the entry: no risk per unit
  expect(sizeForRisk(10_000, 0, 100, 98)).toBe(0);                   // no risk budget
  expect(sizeForRisk(0, 1, 100, 98)).toBe(0);
  expect(sizeForRisk(-1, 1, 100, 98)).toBe(0);
  expect(sizeForRisk(NaN, 1, 100, 98)).toBe(0);
  expect(sizeForRisk(10_000, 1, NaN, 98)).toBe(0);
  expect(sizeForRisk(10_000, 1, 100, undefined)).toBe(0);
  expect(sizeForRisk(10_000, 1, 100, 98, 1, 0)).toBe(50);            // a broken step falls back to 1

  expect(qtyStep({ type: 'FUT', lot: 75 })).toBe(75);
  expect(qtyStep({ type: 'EQ', exch: 'NSE' })).toBe(1);
  expect(qtyStep({ type: 'EQ', exch: 'BINANCE' })).toBe(0.00001);
  expect(floorQty(100, { type: 'FUT', lot: 75 })).toBe(75);
  expect(floorQty(0.0033333, { exch: 'BINANCE' })).toBe(0.00333);
});

test('sizeForRisk method: the book supplies k (contract multiplier) and the instrument step', () => {
  expect(mkBook().sizeForRisk(10_000, 1, 100, 98)).toBe(50);
  expect(mkBook().sizeForRisk(1_000, 1, 200_000, 197_000)).toBe(0.00333);
  expect(mkBook().sizeForRisk(10_000, 1, 100, 100)).toBe(0);

  const fno = new ReplayBook({ ins: { key: 'NSE:NIFTY25DECFUT', display: 'NIFTY25DEC', type: 'FUT', exch: 'NSE', tick: 0.05, lot: 75 }, capital: 10_000 });
  expect(fno.sizeForRisk(100_000, 10, 25_000, 24_900)).toBe(75);     // 100 units -> one lot of 75

  const fx = new ReplayBook({ ins: { key: 'MT5:EURUSD', display: 'EURUSD', type: 'FX', exch: 'MT5', tick: 0.00001, contract: 100_000, step: 0.01 }, capital: 10_000, ccy: 'USD' });
  expect(fx.k).toBe(100_000);
  expect(fx.sizeForRisk(10_000, 1, 1.1, 1.099)).toBe(1);             // 0.001 x 100_000 = 100 money per unit
});

// ---------------------------------------------------------------- partial closes

test('closePartial: half then the rest -> one round trip with two legs, brackets follow', () => {
  const b = mkBook();
  b.place({ side: 'BUY', qty: 4, otype: 'MARKET', tp: 110, sl: 95 }, 100, 0);
  expect(b.roundTrips).toHaveLength(0);                              // still open
  expect(b.working().filter(o => o.parent_id).map(o => o.qty)).toEqual([4, 4]);

  const h = b.closePartial(0.5, 102, 10);
  expect(h.status).toBe('FILLED');
  expect(h.fill_price).toBe(102);
  expect(b.pos.qty).toBe(2);
  expect(b.roundTrips).toHaveLength(0);                              // half closed is not a round trip
  expect(b.working().filter(o => o.parent_id).map(o => o.qty)).toEqual([2, 2]);   // brackets follow the remainder

  const rest = b.closePartial(1, 104, 20);
  expect(rest.status).toBe('FILLED');
  expect(b.pos.qty).toBe(0);
  expect(b.working()).toHaveLength(0);                               // OCO sibling cancelled on the full close

  expect(b.roundTrips).toHaveLength(1);
  const tr = b.roundTrips[0];
  expect(tr).toMatchObject({
    seq: 1, symbol_key: 'BINANCE:BTCUSDT', side: 'LONG', qty: 4,
    entry_price: 100, exit_price: 103, entry_time: 0, exit_time: 20, exit_reason: 'MANUAL',
  });
  expect(tr.legs).toHaveLength(2);
  expect(tr.legs.map(l => ({ qty: l.qty, exit: l.exit }))).toEqual([{ qty: 2, exit: 102 }, { qty: 2, exit: 104 }]);
  expect(tr.gross).toBeCloseTo(12, 10);                              // 2 x 2 + 2 x 4
  const chg = fee(4, 100) + fee(2, 102) + fee(2, 104);
  expect(tr.charges).toBeCloseTo(chg, 10);
  expect(tr.net).toBeCloseTo(12 - chg, 10);
  expect(tr.initial_risk).toBeCloseTo(5 * 4, 10);                    // |100 - 95| x 4 x 1
  expect(tr.r_multiple).toBeCloseTo((12 - chg) / 20, 10);
  expect(tr.mae).toBe(0);                                            // no price updates during the trip
  expect(tr.mfe).toBe(0);
  expect(b.pos.realized).toBeCloseTo(12, 10);
});

test('closePartial: bad fractions are rejected and the size rounds down to the step', () => {
  const b = mkBook();
  expect(b.closePartial(0.5, 100, 0)).toBeNull();                    // nothing open
  b.place({ side: 'BUY', qty: 5, otype: 'MARKET' }, 100, 0);
  expect(b.closePartial(0, 100, 1)).toMatchObject({ error: expect.any(String) });
  expect(b.closePartial(-1, 100, 1)).toMatchObject({ error: expect.any(String) });
  expect(b.closePartial(NaN, 100, 1)).toMatchObject({ error: expect.any(String) });
  expect(b.closePartial(0.5, 101, 1).qty).toBe(2.5);                 // crypto keeps fractional sizes
  expect(b.pos.qty).toBe(2.5);

  const nse = new ReplayBook({ ins: { key: 'NSE:RELIANCE', display: 'RELIANCE', type: 'EQ', exch: 'NSE', tick: 0.05 }, capital: 10_000 });
  nse.place({ side: 'BUY', qty: 5, otype: 'MARKET' }, 100, 0);
  expect(nse.closePartial(0.5, 101, 1).qty).toBe(2);                 // 2.5 -> whole shares only
  expect(nse.pos.qty).toBe(3);

  const fno = new ReplayBook({ ins: { key: 'NSE:NIFTY25DECFUT', display: 'NIFTY25DEC', type: 'FUT', exch: 'NSE', tick: 0.05, lot: 75 }, capital: 10_000 });
  fno.place({ side: 'BUY', qty: 150, otype: 'MARKET' }, 25_000, 0);
  expect(fno.closePartial(0.5, 25_100, 1).qty).toBe(75);             // one whole lot
  expect(fno.closePartial(0.4, 25_100, 2)).toMatchObject({ error: expect.any(String) });   // 30 < one lot
  expect(fno.pos.qty).toBe(75);
});

// ---------------------------------------------------------------- auto breakeven

test('autoBreakeven: moves the stop to the average entry once, a later return exits there', () => {
  const b = mkBook({ autoBreakeven: { atR: 1 } });
  b.place({ side: 'BUY', qty: 1, otype: 'MARKET', sl: 95, tp: 130 }, 100, 0);
  const sl = b.working().find(o => o.otype === 'SL-M');
  expect(sl.trigger).toBe(95);
  expect(b.be).toMatchObject({ dist: 5, done: false });              // 1R = 5 price points here
  expect(b._trip.initial_risk).toBe(5);

  b.onEntry({ t: 10, o: 100, h: 104, l: 99, c: 103 });              // 104 < 100 + 1 x 5: untouched
  expect(sl.trigger).toBe(95);
  expect(b.events.filter(e => e.event === 'breakeven')).toHaveLength(0);

  b.onEntry({ t: 20, o: 103, h: 106, l: 102, c: 105 });              // 106 >= 105: the stop moves, once
  expect(sl.trigger).toBe(100);
  expect(sl.note).toBe('breakeven');
  expect(b.be.done).toBe(true);
  expect(b.events.filter(e => e.event === 'breakeven')).toHaveLength(1);

  b.onEntry({ t: 30, o: 105, h: 112, l: 104, c: 110 });              // further in profit: no second move
  expect(sl.trigger).toBe(100);
  expect(b.events.filter(e => e.event === 'breakeven')).toHaveLength(1);
  expect(b.pos.qty).toBe(1);

  const f = b.onEntry({ t: 40, o: 110, h: 111, l: 99, c: 100 });      // back to the entry: the parked stop fills at 100
  expect(f).toHaveLength(1);
  expect(f[0].price).toBe(100);
  expect(f[0].reason).toBe('BREAKEVEN');
  expect(b.pos.qty).toBe(0);
  expect(b.pos.realized).toBe(0);                                     // flat: no profit, no loss (charges excluded)

  const tr = b.roundTrips[0];
  expect(tr).toMatchObject({ seq: 1, side: 'LONG', qty: 1, entry_price: 100, exit_price: 100, exit_time: 40, exit_reason: 'BREAKEVEN', gross: 0, initial_risk: 5 });
  expect(tr.legs).toHaveLength(1);
  expect(tr.net).toBeCloseTo(-0.2, 10);                               // 0.1% in, 0.1% out
  expect(tr.r_multiple).toBeCloseTo(-0.04, 10);

  // the mirror image: a short parks its stop at the entry when the price falls 1R
  const s = mkBook({ autoBreakeven: { atR: 1 } });
  s.place({ side: 'SELL', qty: 1, otype: 'MARKET', sl: 105, tp: 70 }, 100, 0);
  const ssl = s.working().find(o => o.otype === 'SL-M');
  expect(ssl.trigger).toBe(105);
  s.onEntry({ t: 10, o: 100, h: 100, l: 96, c: 97 });                 // 96 > 100 - 5: untouched
  expect(ssl.trigger).toBe(105);
  s.onEntry({ t: 20, o: 97, h: 98, l: 94, c: 95 });                   // 94 <= 95: parked at the entry
  expect(ssl.trigger).toBe(100);
  expect(s.events.filter(e => e.event === 'breakeven')).toHaveLength(1);
  const sf = s.onEntry({ t: 30, o: 95, h: 101, l: 94, c: 100 });      // rallies back into the parked stop
  expect(sf).toHaveLength(1);
  expect(sf[0].price).toBe(100);
  expect(s.pos.qty).toBe(0);
  expect(s.pos.realized).toBeCloseTo(0, 10);
  expect(s.roundTrips[0]).toMatchObject({ side: 'SHORT', exit_reason: 'BREAKEVEN', exit_price: 100, initial_risk: 5 });
  expect(s.roundTrips[0].gross).toBeCloseTo(0, 10);
});

// ---------------------------------------------------------------- round trips: R, MAE / MFE

test('round trip: R-multiple and MAE/MFE over a hand-built price path', () => {
  // FX has no charges (charges.js NO_FEE), so every number below is hand-checkable.
  const b = new ReplayBook({ ins: { key: 'FX:XAUUSD', display: 'XAUUSD', type: 'CUR', exch: 'FX', tick: 0.01 }, capital: 10_000, ccy: 'USD', product: 'NRML' });
  b.place({ side: 'BUY', qty: 1, otype: 'MARKET', sl: 90, tp: 120 }, 100, 0);
  expect(b.roundTrips).toHaveLength(0);
  expect(b._trip).toMatchObject({ seq: 1, side: 'LONG', qty: 1, entry_price: 100, entry_time: 0, initial_risk: 10, mae: 0, mfe: 0, r_multiple: null });

  b.onEntry({ t: 10, o: 99, h: 99.5, l: 95, c: 96 });                // -5 at the low
  expect(b._trip.mae).toBe(-5);
  expect(b._trip.mfe).toBe(0);

  b.onEntry({ t: 20, o: 96, h: 110, l: 96, c: 108 });                // +10 at the high
  expect(b._trip.mae).toBe(-5);
  expect(b._trip.mfe).toBe(10);

  const f = b.onEntry({ t: 30, o: 108, h: 121, l: 107, c: 119 });     // takes profit at 120 (extremes counted first)
  expect(f).toHaveLength(1);
  expect(f[0].price).toBe(120);
  expect(f[0].reason).toBe('TP');
  expect(b.roundTrips).toHaveLength(1);
  expect(b._trip).toBeNull();
  expect(b.roundTrips[0]).toMatchObject({
    seq: 1, symbol_key: 'FX:XAUUSD', side: 'LONG', qty: 1,
    entry_price: 100, exit_price: 120, entry_time: 0, exit_time: 30,
    gross: 20, charges: 0, net: 20, initial_risk: 10, r_multiple: 2,
    mae: -5, mfe: 21, exit_reason: 'TP',
  });
  expect(b.roundTrips[0].legs).toEqual([
    { side: 'LONG', qty: 1, entry: 100, exit: 120, entry_ts: 0, exit_ts: 30, gross: 20, charges: 0, net: 20 },
  ]);

  // the next trip takes the next seq; a manual close records its own reason
  b.place({ side: 'SELL', qty: 1, otype: 'MARKET' }, 119, 40);
  expect(b.roundTrips).toHaveLength(1);
  expect(b._trip).toMatchObject({ seq: 2, side: 'SHORT', entry_price: 119, entry_time: 40, initial_risk: null });
  expect(b.closePosition(119, 50)).not.toBeNull();
  expect(b.roundTrips[1]).toMatchObject({ seq: 2, side: 'SHORT', gross: 0, exit_reason: 'MANUAL', initial_risk: null, r_multiple: null });
  expect(b.roundTrips[1].net).toBeCloseTo(0, 10);
  expect(b.roundTrips.map(t => t.seq)).toEqual([1, 2]);
});

// ---------------------------------------------------------------- save / load

test('toJSON/load: costs, auto-breakeven, the open trip and finished round trips survive a reload', () => {
  const b = mkBook({ costs: { spread: 0.1, commissionPerLot: 1, commissionPct: 0.05 }, autoBreakeven: { atR: 1.5 } });
  b.place({ side: 'BUY', qty: 4, otype: 'MARKET', sl: 95 }, 100, 0); // fills at 100.05 (spread)
  b.closePartial(0.5, 102, 10);                                      // fills at 101.95, trip still open
  expect(b.roundTrips).toHaveLength(0);
  expect(b._trip).toMatchObject({ seq: 1, side: 'LONG', qty: 4, entry_price: 100.05, entry_time: 0, exit_price: 101.95, exit_time: 10, exit_reason: 'PARTIAL', legs: [expect.any(Object)] });
  expect(b._trip.initial_risk).toBeCloseTo(20.2, 10);                 // |100.05 - 95| x 4

  const j = JSON.parse(JSON.stringify(b.toJSON()));                  // as it goes to localStorage / the server
  const b2 = mkBook().load(j);
  expect(b2.costs).toEqual({ spread: 0.1, commissionPerLot: 1, commissionPct: 0.05 });
  expect(b2.autoBE).toEqual({ atR: 1.5 });
  expect(b2._seq).toBe(2);
  expect(b2.pos).toMatchObject({ qty: 2, avg: 100.05 });
  expect(b2._trip).toMatchObject({ seq: 1, side: 'LONG', qty: 4, entry_price: 100.05, exit_price: 101.95, exit_time: 10, exit_reason: 'PARTIAL' });
  expect(b2._trip.initial_risk).toBeCloseTo(20.2, 10);
  expect(b2._trip.legs).toHaveLength(1);
  expect(b2.roundTrips).toEqual([]);

  // the reload keeps the session costs: this fill still pays the spread and the custom commission
  const back = b2.closePartial(1, 104, 20);                          // fills at 103.95
  expect(back.fill_price).toBe(103.95);
  expect(b2.roundTrips).toHaveLength(1);
  const tr = b2.roundTrips[0];
  expect(tr).toMatchObject({ seq: 1, exit_price: 102.95, exit_time: 20, exit_reason: 'MANUAL', legs: [expect.any(Object), expect.any(Object)] });
  expect(tr.gross).toBeCloseTo(11.6, 6);                             // (101.95 - 100.05) x 2 + (103.95 - 100.05) x 2
  expect(tr.charges).toBeCloseTo(8.406, 6);                          // 4.2001 + 2.10195 + 2.10395
  expect(tr.net).toBeCloseTo(3.194, 6);
  expect(tr.r_multiple).toBeCloseTo(3.194 / 20.2, 6);
  expect(JSON.parse(JSON.stringify(b2.toJSON())).roundTrips).toEqual(b2.roundTrips);

  // the next trip picks up where the seq counter left off
  b2.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 30);
  b2.closePosition(101, 40);
  expect(b2.roundTrips[1].seq).toBe(2);
  expect(b2.roundTrips[1].exit_reason).toBe('MANUAL');
});

test('load: a save from before this feature still works (zero costs, no trips)', () => {
  const old = mkBook().load({
    initial: 5_000, pos: { qty: 1, avg: 100, realized: 0, charges: 0, open_charges: 0, opened: 7, fills: 1 },
    orders: [], fills: [], trades: [], nextId: 2, lastEntry: 1,
  });
  expect(old.costs).toEqual({ spread: 0, commissionPerLot: 0, commissionPct: 0 });
  expect(old.autoBE).toBeNull();
  expect(old.be).toBeNull();
  expect(old.roundTrips).toEqual([]);
  expect(old._trip).toBeNull();
  expect(old._seq).toBe(1);
  expect(old.summary(105)).toMatchObject({ initial: 5_000, balance: 5_000, unrealized: 5, equity: 5_005 });
  expect(old.sizeForRisk(10_000, 1, 100, 98)).toBe(50);

  // closing the inherited position starts no phantom trip (nothing was recorded for it)
  old.closePosition(105, 100);
  expect(old.roundTrips).toEqual([]);
  expect(old.pos.qty).toBe(0);
});
