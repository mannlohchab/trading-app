// Pure helpers for backtesting sessions (js/app/replay-session.js): session -> ReplayBook options and
// which round trips still have to be POSTed to .../trades. The create-form cases live in
// tests/app/session-form.test.ts with the form.
import { describe, expect, test } from 'bun:test';
import {
  tfSeconds,
  sessionBookOpts, sessionClock,
  mapTrade, pendingTrades, chunkTrades, maxSeq,
  MAX_TRADES_PER_CALL, matchSessionSymbols,
} from '../../public/terminal/js/app/replay-session.js';

describe('matchSessionSymbols', () => {
  const rows = [
    { key: 'FX:EURUSD', display: 'EURUSD', symbol: 'EURUSD', name: 'Euro / US Dollar' },
    { key: 'FX:GBPUSD', display: 'GBPUSD', symbol: 'GBPUSD', name: 'British Pound / US Dollar' },
  ];
  const keys = q => matchSessionSymbols(rows, q).map(r => r.key);
  test('an empty search lists every session symbol', () => {
    expect(keys('')).toEqual(['FX:EURUSD', 'FX:GBPUSD']);
    expect(keys('  ')).toEqual(['FX:EURUSD', 'FX:GBPUSD']);
  });
  test('matches by symbol, name and separated pair', () => {
    for (const q of ['gbp', 'GBPUSD', 'gbp/usd', 'pound usd']) expect(keys(q)).toEqual(['FX:GBPUSD']);
    expect(keys('usd')).toHaveLength(2);
  });
  test('a symbol outside the session is not found', () => expect(keys('RELIANCE')).toEqual([]));
});

describe('tfSeconds', () => {
  test('terminal timeframe names', () => {
    expect(tfSeconds('1m')).toBe(60);
    expect(tfSeconds('1H')).toBe(3600);
    expect(tfSeconds('1D')).toBe(86400);
    expect(tfSeconds('1W')).toBe(604800);
    expect(tfSeconds('1M')).toBe(2592000);
    expect(tfSeconds('15s')).toBe(15);
  });
  test('unknown names are 0', () => {
    expect(tfSeconds('')).toBe(0);
    expect(tfSeconds('nope')).toBe(0);
    expect(tfSeconds(undefined)).toBe(0);
  });
});

describe('session options', () => {
  test('sessionBookOpts maps the record onto ReplayBook', () => {
    expect(sessionBookOpts({ starting_balance: 5000, costs: { spread: 0.1 }, risk: { autoBreakevenR: 2 } }))
      .toEqual({ capital: 5000, costs: { spread: 0.1 }, autoBreakeven: { atR: 2 } });
    expect(sessionBookOpts({ starting_balance: 5000, costs: {}, risk: {} }).autoBreakeven).toBeNull();
    expect(sessionBookOpts({ starting_balance: 5000, costs: {}, risk: { autoBreakevenR: 0 } }).autoBreakeven).toBeNull();
    expect(sessionBookOpts(null)).toEqual({ capital: 0, costs: {}, autoBreakeven: null });
  });
  test('sessionClock prefers the saved clock, then the range start', () => {
    expect(sessionClock({ clock_time: 1700000000000, range_start: 1600000000000 })).toBe(1700000000000);
    expect(sessionClock({ range_start: 1600000000000 })).toBe(1600000000000);
    expect(sessionClock({})).toBeGreaterThan(0);
  });
});

describe('trade upload', () => {
  const trip = (over = {}) => ({
    seq: 3, symbol_key: 'FX:EURUSD', side: 'LONG', qty: 0.5,
    entry_price: 1.1, exit_price: 1.12, entry_time: 1700000000, exit_time: 1700003600,
    gross: 100, charges: 2, net: 98, initial_risk: 50, r_multiple: 1.96,
    mae: -4, mfe: 120, exit_reason: 'TP', entry_type: 'limit', legs: [{ qty: 0.5 }],
    ...over,
  });

  test('mapTrade produces only backend fields', () => {
    const t = mapTrade(trip({ _xs: 1, _xq: 2, extra: 'nope' }));
    const allowed = ['seq', 'symbol_key', 'side', 'qty', 'entry_price', 'exit_price', 'entry_time', 'exit_time',
      'gross', 'charges', 'net', 'initial_risk', 'r_multiple', 'mae', 'mfe', 'exit_reason', 'entry_type', 'legs'];
    expect(Object.keys(t).every(k => allowed.includes(k))).toBe(true);
    expect(t).toEqual({ ...trip(), entry_time: 1700000000_000, exit_time: 1700003600_000 });   // seconds -> ms
  });
  test('unsendable trips are dropped or repaired', () => {
    expect(mapTrade(null)).toBeNull();
    expect(mapTrade(trip({ exit_time: null }))).toBeNull();
    expect(mapTrade(trip({ exit_price: null }))).toBeNull();
    expect(mapTrade(trip({ exit_time: 1699999999 }))).toBeNull();          // exit before entry
    expect(mapTrade(trip({ qty: 0 }))).toBeNull();
    expect(mapTrade(trip({ initial_risk: 0 })).initial_risk).toBeNull();    // backend wants positive().nullish()
    expect(mapTrade(trip({ exit_reason: 'x'.repeat(200) })).exit_reason).toHaveLength(100);
    expect(mapTrade(trip({ legs: undefined })).legs).toEqual([]);
    expect(mapTrade(trip({ mae: undefined })).mae).toBe(0);
  });
  test('pendingTrades keeps only seq > lastSeq, oldest first', () => {
    const trips = [trip({ seq: 4 }), trip({ seq: 2 }), trip({ seq: 1 }), trip({ seq: 3, exit_time: null })];
    expect(pendingTrades(trips, 1).map(t => t.seq)).toEqual([2, 4]);
    expect(pendingTrades(trips, 4)).toEqual([]);
    expect(pendingTrades(null, 0)).toEqual([]);
    expect(pendingTrades([trip({ seq: 999 })], 0).map(t => t.seq)).toEqual([999]);
  });
  test('chunkTrades respects the 200-per-call cap', () => {
    const many = Array.from({ length: 450 }, (_, i) => trip({ seq: i + 1 }));
    const chunks = chunkTrades(pendingTrades(many, 0));
    expect(chunks.length).toBe(3);
    expect(chunks.map(c => c.length)).toEqual([MAX_TRADES_PER_CALL, MAX_TRADES_PER_CALL, 50]);
    expect(chunkTrades([])).toEqual([]);
    expect(maxSeq(pendingTrades(many, 0))).toBe(450);
    expect(maxSeq([], 7)).toBe(7);
  });
});
