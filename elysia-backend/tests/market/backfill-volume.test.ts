import { expect, test } from 'bun:test';
import { volumesOf } from '../../src/scripts/backfill-forex-volume';

test('adds minute volume up per candle and leaves out one the history has not reached the end of', () => {
  const start = Date.UTC(2026, 11, 22, 10), minute = 60_000;
  const bars = Array.from({ length: 12 }, (_, i) => ({ time: start + i * minute, open: 1, high: 1, low: 1, close: 1, volume: 100 }));
  const now = start + 60 * minute;
  expect(volumesOf('EURUSD', bars, '1m', '5m', now)).toEqual([{ openTime: start, volume: '500' }, { openTime: start + 5 * minute, volume: '500' }]);
  expect(volumesOf('EURUSD', bars, '1m', '1m', now)).toHaveLength(12);
  expect(volumesOf('EURUSD', bars, '1m', '1h', now)).toEqual([]);
  expect(volumesOf('EURUSD', [], '1m', '5m', now)).toEqual([]);
});
