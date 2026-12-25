import { expect, test } from 'bun:test';
import { createPriceCheck } from '../../src/modules/ai/domain/price-check';

test('two prices far apart for one pair give a warning with both figures, in either order', () => {
  const check = createPriceCheck();
  expect(check.note('BINANCE', 'SOLUSDT', '180.50', 'the live quote')).toBeUndefined();
  const warning = check.note('BINANCE', 'SOLUSDT', 73565, 'the last closed 1h candle', '1h')!;
  expect(warning).toContain('the live quote says 180.5');
  expect(warning).toContain('the last closed 1h candle says 73565');
  const other = createPriceCheck();
  other.note('BINANCE', 'SOLUSDT', 73565, 'the chart', '1h');
  expect(other.note('BINANCE', 'SOLUSDT', '180.50', 'the live quote')).toBeDefined();
});

test('normal movement, other pairs, old candles and missing prices give none', () => {
  const check = createPriceCheck();
  check.note('BINANCE', 'BTCUSDT', 70000, 'the live quote');
  expect(check.note('BINANCE', 'BTCUSDT', 72000, 'the chart', '1h')).toBeUndefined();
  expect(check.note('BINANCE', 'ETHUSDT', 2000, 'the chart', '1h')).toBeUndefined();
  expect(check.note('BINANCE', 'BTCUSDT', 40000, 'the chart', '1w')).toBeUndefined();
  expect(check.note('BINANCE', 'BTCUSDT', null, 'the live quote')).toBeUndefined();
});
