import { test, expect } from 'bun:test';
import { SessionAccount, SnapshotRing } from '../../public/terminal/js/app/replay-session-account.js';
import { SymbolTrack } from '../../public/terminal/js/app/replay-track.js';
import * as E from '../../public/terminal/js/app/replay-engine.js';

const BTC = { key: 'BINANCE:BTCUSDT', display: 'BTCUSDT', type: 'CRYPTO', exch: 'BINANCE', tick: 0.01, step: 0.001 };
const ETH = { key: 'BINANCE:ETHUSDT', display: 'ETHUSDT', type: 'CRYPTO', exch: 'BINANCE', tick: 0.01, step: 0.001 };
const flat = { commissionPerLot: 0, commissionPct: 0, spread: 0 };
const acct = () => new SessionAccount({ capital: 10_000, ccy: 'USDT', costs: { ...flat, commissionPct: 0.0000001 } });
const px = (b, p, t) => b.onEntry({ t, o: p, h: p, l: p, c: p });

test('one balance across books: realised P&L of two symbols adds up', () => {
  const a = acct(), b1 = a.bookFor(BTC), b2 = a.bookFor(ETH);
  b1.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 1); b1.closePosition(110, 2);       // +10
  b2.place({ side: 'SELL', qty: 2, otype: 'MARKET' }, 50, 3); b2.closePosition(45, 4);        // +10
  const s = a.summary({});
  expect(s.realized).toBe(20);
  expect(a.balance).toBeCloseTo(10_020, 2);
  expect(s.equity).toBeCloseTo(10_020, 2);
});

test('equity uses each symbol\'s own price', () => {
  const a = acct();
  a.bookFor(BTC).place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 1);
  a.bookFor(ETH).place({ side: 'BUY', qty: 2, otype: 'MARKET' }, 50, 1);
  const s = a.summary({ [BTC.key]: 105, [ETH.key]: 49 });
  expect(s.unrealized).toBe(3);                                         // +5 - 2
  expect(a.busy()).toBe(true);
});

test('trip numbers are unique across books, in the order trips open', () => {
  const a = acct(), b1 = a.bookFor(BTC), b2 = a.bookFor(ETH);
  b1.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 1);
  b2.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 50, 2);
  b2.closePosition(51, 3); b1.closePosition(101, 4);
  b2.place({ side: 'SELL', qty: 1, otype: 'MARKET' }, 52, 5); b2.closePosition(50, 6);
  expect(a.roundTrips().map(t => [t.seq, t.symbol_key])).toEqual([[1, BTC.key], [2, ETH.key], [3, ETH.key]]);
});

test('sizeForRisk sizes on the session balance', () => {
  const a = acct(), b2 = a.bookFor(ETH);
  b2.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 1); b2.closePosition(200, 2);          // balance ~10,100
  a.bookFor(BTC);
  expect(a.sizeForRisk(BTC.key, 1, 1000, 990)).toBeCloseTo(10.1, 2);                          // 101 risk / 10 per unit
  expect(a.sizeForRisk('nope', 1, 1000, 990)).toBe(0);
});

test('toJSON / load round trip keeps books, positions and the trip counter', () => {
  const a = acct(), b1 = a.bookFor(BTC);
  b1.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 1); b1.closePosition(110, 2);
  a.bookFor(ETH).place({ side: 'BUY', qty: 2, otype: 'MARKET' }, 50, 3);
  const back = new SessionAccount({ capital: 10_000, ccy: 'USDT' }).load(JSON.parse(JSON.stringify(a.toJSON())));
  expect([...back.books.keys()]).toEqual([BTC.key, ETH.key]);
  expect(back.get(ETH.key).pos.qty).toBe(2);
  expect(back.balance).toBeCloseTo(a.balance, 6);
  back.get(ETH.key).closePosition(55, 4);
  expect(back.roundTrips().map(t => t.seq)).toEqual([1, 2]);           // the open ETH trip kept seq 2
  back.bookFor(BTC).place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 5);
  back.get(BTC.key).closePosition(101, 6);
  expect(back.roundTrips().map(t => t.seq)).toEqual([1, 2, 3]);
});

test('load accepts the Phase 1 single-book state', () => {
  const a = acct(), b = a.bookFor(BTC);
  b.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 1); b.closePosition(90, 2);
  const v1 = { book: b.toJSON(), v: 1 };
  const back = new SessionAccount({ capital: 10_000, ccy: 'USDT' }).load(v1, BTC);
  expect(back.get(BTC.key).roundTrips).toHaveLength(1);
  back.get(BTC.key).place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 3); back.get(BTC.key).closePosition(100, 4);
  expect(back.roundTrips().map(t => t.seq)).toEqual([1, 2]);
});

test('drainEvents tags each event with its symbol', () => {
  const a = acct();
  a.bookFor(BTC).place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 1);
  a.bookFor(ETH).place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 50, 1);
  const ev = a.drainEvents();
  expect(ev.map(e => e.key).sort()).toEqual([BTC.key, ETH.key]);
  expect(a.drainEvents()).toEqual([]);
});

test('snapshot restore gives back exactly the earlier account', () => {
  const a = acct(), ring = new SnapshotRing(10), b = a.bookFor(BTC);
  b.place({ side: 'BUY', qty: 1, otype: 'MARKET', tp: 120, sl: 90 }, 100, 1);
  ring.push(10, a.toJSON());
  const before = JSON.stringify(a.toJSON());
  px(b, 125, 20);                                                       // TP fills after the snapshot
  expect(a.roundTrips()).toHaveLength(1);
  const snap = ring.at(15);
  const back = new SessionAccount({ capital: 10_000, ccy: 'USDT' }).load(snap.data);
  expect(JSON.stringify(back.toJSON())).toBe(before);
  expect(back.roundTrips()).toHaveLength(0);
  expect(back.get(BTC.key).working()).toHaveLength(2);                  // the OCO exits are working again
});

test('SnapshotRing: newest at or before T, new timeline after a rewind, bounded size', () => {
  const r = new SnapshotRing(3);
  for (const T of [10, 20, 30, 40]) r.push(T, { T });
  expect(r.size).toBe(3); expect(r.oldest).toBe(20);
  expect(r.at(35).data.T).toBe(30);
  expect(r.at(15)).toBeNull();
  r.truncateAfter(25);
  expect(r.items.map(x => x.T)).toEqual([20]);
  r.push(22, { T: 22 }); r.push(21, { T: 21 });                         // a push at/before the newest replaces it
  expect(r.items.map(x => x.T)).toEqual([20, 21]);
  const d = { a: [1] }; r.push(50, d); d.a.push(2);
  expect(r.at(50).data.a).toEqual([1]);                                 // deep copy
});

// ---------------------------------------------------------------- tracks
const T0 = 1_700_000_000 - (1_700_000_000 % 86400);                   // a UTC midnight
const minuteRows = (from, n, base = 100) => Array.from({ length: n }, (_, i) => { const o = base + i, c = o + 0.5; return [from + i * 60, o, c + 0.25, o - 0.25, c, 10]; });

function fakeFetch(rows) {
  const calls = [];
  return { calls, fetchRows: async (key, from, to) => { calls.push([from, to]); return rows.filter(r => r[0] >= from && r[0] < to); } };
}

test('track: entries never pass T and each is fed exactly once', async () => {
  const rows = minuteRows(T0, 3 * 1440);
  const f = fakeFetch(rows);
  const tr = new SymbolTrack({ key: 'K', fetchRows: f.fetchRows, chunkSec: 86400, lookbackSec: 600 });
  await tr.seek(T0 + 3600);
  expect(tr.S.t[tr.pos]).toBe(T0 + 3600);
  const seen = [];
  let T = T0 + 3600;
  for (let step = 0; step < 50; step++) {
    T += 37;
    let r; while ((r = tr.advanceTo(T, e => seen.push(e.t))) === 'wait') await tr._loading;
    expect(tr.S.t[tr.pos]).toBeLessThanOrEqual(T);
  }
  expect(seen).toEqual(Array.from({ length: 50 * 37 }, (_, i) => T0 + 3601 + i));
});

test('track: the same 1m rows give the same prices as the active chart stream (5m and 1H charts)', async () => {
  const rows = minuteRows(T0, 240);
  const tr = new SymbolTrack({ key: 'BINANCE:BTCUSDT', tick: 0.01, fetchRows: fakeFetch(rows).fetchRows, chunkSec: 4 * 3600, lookbackSec: 0 });
  await tr.seek(T0);
  for (const tf of [300, 3600]) {
    const bars = []; for (let t = T0; t < T0 + 4 * 3600; t += tf) bars.push(t);
    const raw = { time: bars, open: bars.map(() => 1), high: bars.map(() => 1), low: bars.map(() => 1), close: bars.map(() => 1), volume: bars.map(() => 0) };
    const S = E.buildEntries(raw, 0, bars.length, tf, rows, 'min', { key: 'BINANCE:BTCUSDT', tick: 0.01 });
    expect(S.t).toEqual(tr.S.t);
    expect(S.c).toEqual(tr.S.c);
  }
});

test('track: partial bar aggregates only entries up to T', async () => {
  const rows = minuteRows(T0, 120);
  const tr = new SymbolTrack({ key: 'K', fetchRows: fakeFetch(rows).fetchRows, chunkSec: 7200, lookbackSec: 600 });
  await tr.seek(T0 + 600 + 30);                                          // 10.5 minutes in
  const p = tr.partial(T0 + 300);                                        // a 5m bar that started at minute 5
  const j0 = tr.S.t.indexOf(T0 + 300);
  expect(p).toEqual(E.aggregate(tr.S, j0, tr.pos, T0 + 300));
  expect(p.close).toBe(tr.price);
  expect(tr.partial(T0 + 900)).toBeNull();                               // a bar that has not started
});

test('track: no 1m rows falls back to coarser candles, simulated inside each candle', async () => {
  const hours = [[T0, 100, 110, 95, 105, 50], [T0 + 3600, 105, 108, 101, 102, 40]];
  const tr = new SymbolTrack({ key: 'K', fetchRows: async () => [], fetchBars: async () => ({ tfSec: 3600, rows: hours }), chunkSec: 7200, lookbackSec: 0 });
  await tr.seek(T0);
  const first = tr.S.t.filter(t => t < T0 + 3600).length;
  expect(first).toBe(60);
  const hi = Math.max(...tr.S.h.slice(0, 60)), lo = Math.min(...tr.S.l.slice(0, 60));
  expect([tr.S.o[0], hi, lo, tr.S.c[59]]).toEqual([100, 110, 95, 105]);
});

test('track: endAt stops loading at the session end', async () => {
  const f = fakeFetch(minuteRows(T0, 5 * 1440));
  const tr = new SymbolTrack({ key: 'K', fetchRows: f.fetchRows, chunkSec: 86400, lookbackSec: 0 });
  await tr.seek(T0, T0 + 86400 + 10);
  let r; let T = T0 + 3 * 86400;
  while ((r = tr.advanceTo(T)) === 'wait') await tr._loading;
  expect(tr.noMore).toBe(true);
  expect(f.calls.length).toBe(2);                                        // day 1 and day 2, nothing after the end
});

test('highest equity: recorded with open positions, saved, restored by a rewind', () => {
  const a = acct(), b = a.bookFor(BTC), ring = new SnapshotRing();
  a.mark({}, 1);
  expect([a.equity, a.peakEquity, a.equitySince, a.equityPartial]).toEqual([10_000, 10_000, 1, false]);
  b.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 2);
  a.mark({ [BTC.key]: 140 }, 3);
  ring.push(3, a.toJSON());
  a.mark({ [BTC.key]: 180 }, 4); a.mark({ [BTC.key]: 90 }, 5);
  expect([a.equity, a.peakEquity]).toEqual([9990, 10_080]);
  a.mark({}, 6);                                                        // an open position without a price: nothing new
  expect(a.equity).toBe(9990);

  const back = new SessionAccount({ capital: 10_000 }).load(JSON.parse(JSON.stringify(a.toJSON())));
  expect([back.equity, back.peakEquity, back.equitySince, back.equityPartial]).toEqual([9990, 10_080, 1, false]);
  a.load(ring.at(3).data);
  expect([a.equity, a.peakEquity]).toEqual([10_040, 10_040]);
});

test('highest equity is never below the balance', () => {
  const a = acct(), b = a.bookFor(BTC);
  b.place({ side: 'BUY', qty: 2, otype: 'MARKET' }, 100, 1);
  b.closePartial(0.5, 150, 2);                                        // +50 banked, the rest then falls
  a.mark({ [BTC.key]: 60 }, 3);
  expect(a.peakEquity).toBeCloseTo(a.balance, 2);
  expect(a.equity).toBeLessThan(a.peakEquity);
});

test('an old save without equity loads and records from then on, marked as partial', () => {
  const a = acct(), b = a.bookFor(BTC);
  b.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 1); b.closePosition(150, 2);
  const old = JSON.parse(JSON.stringify(a.toJSON()));
  expect('peakEquity' in old).toBe(false);
  const back = new SessionAccount({ capital: 10_000 }).load(old);
  expect([back.equity, back.peakEquity, back.equitySince]).toEqual([null, null, null]);
  back.mark({}, 50);
  expect([back.equitySince, back.equityPartial]).toEqual([50, true]);
  expect(back.peakEquity).toBeCloseTo(back.balance, 2);
});
