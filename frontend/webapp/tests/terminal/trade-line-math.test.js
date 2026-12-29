import { expect, test } from 'bun:test';
import { protectionIssue, snapTradePrice, stopOrderIssue, tradeDecimal, tradePreview, stackLabels } from '../../public/terminal/js/app/trade-line-math.js';

test('prices snap to the market tick without floating point tails', () => {
  expect(snapTradePrice(1.239876, 0.00005)).toBe(1.2399);
  expect(snapTradePrice(2370.03, 0.05)).toBe(2370.05);
  expect(snapTradePrice(0.0000000126, 0.000000001)).toBe(0.000000013);
  expect(tradeDecimal(0.000000013)).toBe('0.000000013');
  expect(tradeDecimal(25000)).toBe('25000');
});

test('previews use base units, pip distances and quote conversion on both sides', () => {
  const yen = { entry: 150, price: 150.2, quantity: 10_000, rate: 1 / 150, pip: 0.01 };
  const long = tradePreview({ ...yen, side: 'BUY' });
  const short = tradePreview({ ...yen, side: 'SELL' });
  expect(long.distance).toBe('+20.0 pips');
  expect(long.money).toBeCloseTo(13.33333);
  expect(short.distance).toBe('-20.0 pips');
  expect(short.money).toBeCloseTo(-13.33333);
  expect(tradePreview({ side: 'SELL', entry: 2350, price: 2349, quantity: 10, rate: 1, pip: 0.1 }))
    .toEqual({ distance: '+10.0 pips', money: 10 });
  expect(tradePreview({ side: 'BUY', entry: 50000, price: 49500, quantity: 0.2, rate: 1, pip: null }))
    .toEqual({ distance: '-1.00%', money: -100 });
});

test('stop and target prices must be on the proper side of the reference', () => {
  expect(protectionIssue('sl', 'BUY', 101, 100)).toContain('below the current price');
  expect(protectionIssue('sl', 'SELL', 99, 100)).toContain('above the current price');
  expect(protectionIssue('tp', 'SELL', 100, 100, 'order price')).toContain('below the order price');
  expect(protectionIssue('tp', 'BUY', 101, 100)).toBeNull();
  expect(stopOrderIssue('SELL', 101, 100)).toContain('below');
});

test('labels of close lines stay apart and in price order, inside the chart', () => {
  const at = (lines) => [...stackLabels(lines, 22, 10, 200)];
  expect(at([['entry', 100], ['sl', 90], ['tp', 120]])).toEqual([['sl', 90], ['entry', 112], ['tp', 134]]);
  expect(at([['sl', 185], ['entry', 195], ['tp', 199]])).toEqual([['sl', 156], ['entry', 178], ['tp', 200]]);
  expect(at([['a', 20], ['b', 150]])).toEqual([['a', 20], ['b', 150]]);
});
