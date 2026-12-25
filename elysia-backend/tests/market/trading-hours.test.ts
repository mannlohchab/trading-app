import { expect, test } from 'bun:test';
import { closuresBetween, forexBarTraded, forexOpen, lastTraded, marketOpen, withoutClosedMarket } from '../../src/modules/market/domain/trading-hours';
import type { Candle } from '../../src/modules/market/domain/types';

const at = (day: number, h: number, m = 0) => Date.UTC(2026, 11, day, h, m); // December 2026: the 18th is a Friday
const bar = (openTime: number): Candle => ({ openTime, closeTime: openTime, open: '1', high: '1', low: '1', close: '1', volume: '0', quoteVolume: null, trades: null, isClosed: true });

test('forex is open from Sunday 17:00 to Friday 17:00 New York time', () => {
  expect(forexOpen(at(16, 12))).toBe(true); // Wednesday
  expect(forexOpen(at(18, 21, 59))).toBe(true); // Friday 16:59 New York
  expect(forexOpen(at(18, 22))).toBe(false);
  expect(forexOpen(at(19, 12))).toBe(false); // Saturday
  expect(forexOpen(at(20, 21, 59))).toBe(false);
  expect(forexOpen(at(20, 22))).toBe(true); // Sunday 17:00 New York
});

test('a bar is kept when any part of it was trading time', () => {
  expect(forexBarTraded('EURUSD', '1m', at(18, 21, 59))).toBe(true);
  expect(forexBarTraded('EURUSD', '1m', at(18, 22))).toBe(false);
  expect(forexBarTraded('EURUSD', '1h', at(19, 3))).toBe(false); // Saturday night
  // A 4-hour bar from 20:00 on Sunday holds the open at 22:00; one from 20:00 on Friday holds the close.
  expect(forexBarTraded('EURUSD', '4h', at(20, 20))).toBe(true);
  expect(forexBarTraded('EURUSD', '4h', at(18, 20))).toBe(true);
  expect(forexBarTraded('EURUSD', '4h', at(19, 0))).toBe(false);
  // Daily bars: Saturday is not a session, Sunday's holds the evening open.
  expect(forexBarTraded('EURUSD', '1d', at(19, 0))).toBe(false);
  expect(forexBarTraded('EURUSD', '1d', at(20, 0))).toBe(true);
  expect(forexBarTraded('EURUSD', '1w', at(19, 0))).toBe(true);
});

test('only forex is filtered', () => {
  const candles = [bar(at(18, 21)), bar(at(19, 4)), bar(at(20, 22))];
  expect(withoutClosedMarket('FOREX', 'EURUSD', '1h', candles).map(c => c.openTime)).toEqual([at(18, 21), at(20, 22)]);
  expect(withoutClosedMarket('BINANCE', 'BTCUSDT', '1h', candles)).toHaveLength(3);
});

const gold = (ms: number) => marketOpen('XAUUSD', ms);

test('gold opens an hour after forex on Sunday and breaks for an hour every day', () => {
  expect([gold(at(20, 22, 59)), gold(at(20, 23))]).toEqual([false, true]); // Sunday 18:00 New York
  expect([gold(at(16, 21, 59)), gold(at(16, 22)), gold(at(16, 22, 59)), gold(at(16, 23))]).toEqual([true, false, false, true]);
  expect([gold(at(18, 21, 59)), gold(at(18, 22)), gold(at(18, 23, 30)), gold(at(19, 12))]).toEqual([true, false, false, false]);
  expect([gold(Date.UTC(2026, 6, 8, 20, 59)), gold(Date.UTC(2026, 6, 8, 21)), gold(Date.UTC(2026, 6, 8, 22))]).toEqual([true, false, true]); // summer time
  expect(marketOpen('EURUSD', at(16, 22))).toBe(true); // currencies have no daily break
});

test('gold closes for holidays', () => {
  expect([gold(at(24, 18, 44)), gold(at(24, 18, 45)), gold(at(24, 23, 30)), gold(at(25, 6, 32)), gold(at(27, 22, 59)), gold(at(27, 23))])
    .toEqual([true, false, false, false, false, true]);
  expect([gold(at(31, 21, 59)), gold(at(31, 23, 30)), gold(Date.UTC(2027, 0, 1, 15)), gold(Date.UTC(2027, 0, 3, 23))]).toEqual([true, false, false, true]);
  // A Monday holiday stops at 14:30 New York and carries on at 18:00.
  expect([gold(Date.UTC(2027, 0, 18, 19, 29)), gold(Date.UTC(2027, 0, 18, 19, 30)), gold(Date.UTC(2027, 0, 18, 23))]).toEqual([true, false, true]);
});

test('the stray gold candles of Christmas 2026 are hidden, the real ones kept', () => {
  const kept = (tf: '1m' | '1h' | '1d', ...times: number[]) => withoutClosedMarket('FOREX', 'XAUUSD', tf, times.map(bar)).map(c => c.openTime);
  expect(kept('1m', at(24, 18, 44), at(24, 19), at(25, 3, 10), at(25, 6, 32))).toEqual([at(24, 18, 44)]);
  expect(kept('1h', at(24, 18), at(24, 19), at(25, 3), at(27, 23))).toEqual([at(24, 18), at(27, 23)]);
  expect(kept('1d', at(24, 0), at(25, 0), at(26, 0), at(27, 0), at(28, 0))).toEqual([at(24, 0), at(27, 0), at(28, 0)]);
});

test('the last trading time looks back over a long close', () => {
  expect(lastTraded('XAUUSD', at(27, 20))).toBe(at(24, 18, 45) - 1);
  expect(lastTraded('XAUUSD', at(16, 12, 3))).toBe(at(16, 12, 3));
});

test('upcoming closes are listed for the chart', () => {
  expect(closuresBetween('XAUUSD', at(23, 20), at(28, 0))).toEqual([[at(23, 22), at(23, 23)], [at(24, 18, 45), at(27, 23)]]);
  expect(closuresBetween('EURUSD', at(23, 20), at(28, 0))).toEqual([[at(24, 22), at(27, 22)]]);
});

test('currency pairs close for Christmas and New Year from 17:00 New York the evening before', () => {
  const open = (y: number, m: number, d: number, h: number, min = 0) => forexOpen(Date.UTC(y, m - 1, d, h, min));
  // 2026: both are Fridays, so each close runs into the weekend.
  expect([open(2026, 12, 24, 21, 59), open(2026, 12, 24, 22), open(2026, 12, 25, 14, 38), open(2026, 12, 27, 21, 59), open(2026, 12, 27, 22)])
    .toEqual([true, false, false, false, true]);
  expect([open(2026, 12, 31, 21, 59), open(2026, 12, 31, 22), open(2027, 1, 1, 15), open(2027, 1, 3, 22)]).toEqual([true, false, false, true]);
  // 2025: Christmas is a Thursday, and trading is back that evening.
  expect([open(2025, 12, 24, 22), open(2025, 12, 25, 21, 59), open(2025, 12, 25, 22), open(2025, 12, 26, 12)]).toEqual([false, false, true, true]);
  // 2028: Christmas is a Monday, so Sunday evening does not open.
  expect([open(2028, 12, 24, 23), open(2028, 12, 25, 22)]).toEqual([false, true]);
  // American holidays do not close forex.
  expect([open(2026, 11, 26, 20), open(2027, 7, 5, 15)]).toEqual([true, true]);
});

test('the stray currency candles of Christmas 2026 are hidden, the real ones kept', () => {
  const kept = (tf: '1m' | '1h' | '1d', ...times: number[]) => withoutClosedMarket('FOREX', 'EURUSD', tf, times.map(bar)).map(c => c.openTime);
  expect(kept('1m', at(24, 21, 59), at(24, 22), at(25, 14, 38), at(27, 22))).toEqual([at(24, 21, 59), at(27, 22)]);
  expect(kept('1h', at(24, 21), at(25, 3), at(27, 22))).toEqual([at(24, 21), at(27, 22)]);
  expect(kept('1d', at(24, 0), at(25, 0), at(26, 0), at(27, 0))).toEqual([at(24, 0), at(27, 0)]);
});
