// Review of a finished session (js/app/replay-review.js): fills, the open position and the account
// at a replay moment, rebuilt from stored trade rows (ms) and their legs (seconds).
import { describe, expect, test } from 'bun:test';
import {
  liveTrades, exitsOf, reviewFills, openTradeAt, reviewSummary, closedBy, eventTimes, nextEventTime, prevEventTime,
} from '../../public/terminal/js/app/replay-review.js';

const S = 1_700_000_000;                                    // a replay moment, unix seconds
/** A long EURUSD trip: entered at S+60, half closed at S+120 (+10 net), the rest at S+300 (+30 net). */
const scaled = {
  seq: 1, symbol_key: 'FX:EURUSD', side: 'LONG', qty: 2, entry_price: 1.1, exit_price: 1.125,
  entry_time: (S + 60) * 1000, exit_time: (S + 300) * 1000, net: 40, exit_reason: 'TP',
  legs: [
    { side: 'LONG', qty: 1, entry: 1.1, exit: 1.11, entry_ts: S + 60, exit_ts: S + 120, gross: 11, charges: 1, net: 10 },
    { side: 'LONG', qty: 1, entry: 1.1, exit: 1.14, entry_ts: S + 60, exit_ts: S + 300, gross: 31, charges: 1, net: 30 },
  ],
};
/** A short GBPUSD trip saved without legs: S+200 -> S+400, -15 net. */
const plain = {
  seq: 2, symbol_key: 'FX:GBPUSD', side: 'SHORT', qty: 1, entry_price: 1.3, exit_price: 1.31,
  entry_time: (S + 200) * 1000, exit_time: (S + 400) * 1000, net: -15, exit_reason: 'SL', legs: [],
};
/** Voided by a rewind: never shown. */
const voided = { ...plain, seq: 3, symbol_key: 'FX:EURUSD', voided_at: 123, entry_time: (S + 10) * 1000, exit_time: (S + 20) * 1000 };
const trades = [scaled, plain, voided];

describe('replay review', () => {
  test('voided trades are left out', () => {
    expect(liveTrades(trades).map(t => t.seq)).toEqual([1, 2]);
    expect(liveTrades(null)).toEqual([]);
  });

  test('exits come from the legs, else one exit at the exit price', () => {
    expect(exitsOf(scaled).map(x => [x.ts, x.price, x.qty, x.net])).toEqual([[S + 120, 1.11, 1, 10], [S + 300, 1.14, 1, 30]]);
    expect(exitsOf(plain)).toEqual([{ ts: S + 400, price: 1.31, qty: 1, net: -15 }]);
  });

  test('fills appear as the clock passes them', () => {
    expect(reviewFills(trades, 'FX:EURUSD', S + 59)).toEqual([]);
    const mid = reviewFills(trades, 'FX:EURUSD', S + 150);
    expect(mid.map(f => [f.side, f.qty, f.price, f.ts, f.reason])).toEqual([['BUY', 2, 1.1, S + 60, null], ['SELL', 1, 1.11, S + 120, 'PARTIAL']]);
    const end = reviewFills(trades, 'FX:EURUSD', S + 1000);
    expect(end).toHaveLength(3);
    expect(end[2]).toMatchObject({ side: 'SELL', price: 1.14, reason: 'TP', realized: 30 });
    // a short enters with a sell and exits with a buy
    expect(reviewFills(trades, 'FX:GBPUSD', S + 1000).map(f => f.side)).toEqual(['SELL', 'BUY']);
  });

  test('the open position shrinks with partial exits and is gone after the last', () => {
    expect(openTradeAt(trades, 'FX:EURUSD', S + 30)).toBeNull();
    expect(openTradeAt(trades, 'FX:EURUSD', S + 60)).toMatchObject({ qty: 2, avg: 1.1 });
    expect(openTradeAt(trades, 'FX:EURUSD', S + 150)).toMatchObject({ qty: 1, avg: 1.1 });
    expect(openTradeAt(trades, 'FX:EURUSD', S + 300)).toBeNull();
    expect(openTradeAt(trades, 'FX:GBPUSD', S + 250)).toMatchObject({ qty: -1, avg: 1.3 });
  });

  test('the account at T counts partial exits and closed trips', () => {
    expect(reviewSummary(trades, S, 10_000)).toEqual({ realized: 0, closed: 0, wins: 0, total: 2, balance: 10_000 });
    expect(reviewSummary(trades, S + 150, 10_000)).toMatchObject({ realized: 10, closed: 0, balance: 10_010 });
    expect(reviewSummary(trades, S + 300, 10_000)).toMatchObject({ realized: 40, closed: 1, wins: 1 });
    expect(reviewSummary(trades, S + 400, 10_000)).toMatchObject({ realized: 25, closed: 2, wins: 1, balance: 10_025 });
    expect(closedBy(trades, S + 400).map(t => t.seq)).toEqual([2, 1]);
  });

  test('next and previous events step through entries and exits', () => {
    const times = eventTimes(trades);
    expect(times).toEqual([S + 60, S + 120, S + 200, S + 300, S + 400]);
    expect(nextEventTime(times, S)).toBe(S + 60);
    expect(nextEventTime(times, S + 60)).toBe(S + 120);
    expect(nextEventTime(times, S + 400)).toBeNull();
    expect(prevEventTime(times, S + 300)).toBe(S + 200);
    expect(prevEventTime(times, S + 60)).toBeNull();
  });
});
