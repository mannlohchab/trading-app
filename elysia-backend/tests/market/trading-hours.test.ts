import { expect, test } from 'bun:test';
import { forexBarTraded, forexOpen, withoutClosedMarket } from '../../src/modules/market/domain/trading-hours';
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
  expect(forexBarTraded('1m', at(18, 21, 59))).toBe(true);
  expect(forexBarTraded('1m', at(18, 22))).toBe(false);
  expect(forexBarTraded('1h', at(19, 3))).toBe(false); // Saturday night
  // A 4-hour bar from 20:00 on Sunday holds the open at 22:00; one from 20:00 on Friday holds the close.
  expect(forexBarTraded('4h', at(20, 20))).toBe(true);
  expect(forexBarTraded('4h', at(18, 20))).toBe(true);
  expect(forexBarTraded('4h', at(19, 0))).toBe(false);
  // Daily bars: Saturday is not a session, Sunday's holds the evening open.
  expect(forexBarTraded('1d', at(19, 0))).toBe(false);
  expect(forexBarTraded('1d', at(20, 0))).toBe(true);
  expect(forexBarTraded('1w', at(19, 0))).toBe(true);
});

test('only forex is filtered', () => {
  const candles = [bar(at(18, 21)), bar(at(19, 4)), bar(at(20, 22))];
  expect(withoutClosedMarket('FOREX', '1h', candles).map(c => c.openTime)).toEqual([at(18, 21), at(20, 22)]);
  expect(withoutClosedMarket('BINANCE', '1h', candles)).toHaveLength(3);
});
