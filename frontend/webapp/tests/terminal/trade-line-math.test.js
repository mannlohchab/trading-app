import { expect, test } from 'bun:test';
import { placeFocusLabels, planOrder, protectionIssue, snapTradePrice, stopOrderIssue, tradeDecimal, tradePreview, stackLabels } from '../../public/terminal/js/app/trade-line-math.js';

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

test('gold and BTC sized prices print without float noise', () => {
  const plan = { tool: 'long', pts: [{ t: 0, p: 3987.3386654908877 }, { t: 0, p: 3896.5400940623163 }, { t: 0, p: 4168.93580834803 }] };
  expect(planOrder(plan, 0.01, 3616)).toMatchObject({ price: '3987.34', stopLoss: '3896.54', takeProfit: '4168.94' });
  for (const [v, tick] of [[97123.456, 0.01], [118000.07, 0.01], [1.067149, 0.00001], [0.00001234, 0.00000001], [100, 1]]) {
    const text = tradeDecimal(snapTradePrice(v, tick));
    expect(text.replace(/^0\.0*|\./g, '').length).toBeLessThanOrEqual(9);
    expect(Number(text)).toBeCloseTo(v, -Math.log10(tick) - 1);
  }
});

test('a Long / Short position becomes an order with entry, stop loss and take profit on the tick', () => {
  const plan = (tool, ...prices) => ({ tool, pts: prices.map(p => ({ t: 0, p })) });
  expect(planOrder(plan('long', 1.067149, 1.066302, 1.069021), 0.00001, 1.06771))
    .toEqual({ side: 'buy', type: 'limit', price: '1.06715', stopLoss: '1.0663', takeProfit: '1.06902' });
  expect(planOrder(plan('long', 1.07, 1.069, 1.072), 0.00001, 1.06771).type).toBe('stop');
  expect(planOrder(plan('short', 1.07, 1.071, 1.068), 0.00001, 1.06771)).toMatchObject({ side: 'sell', type: 'limit' });
  expect(planOrder(plan('short', 1.06, 1.061, 1.058), 0.00001, 1.06771).type).toBe('stop');
  expect(planOrder(plan('long', 1, -1, 3), 0.01, 2)).toBeNull();
  expect(planOrder(plan('rect', 1, 2), 0.01, 2)).toBeNull();
});

test('focused trade labels keep off candles, each other and the right edge', () => {
  const area = { left: 0, right: 1000, top: 0, bottom: 400 }, H = 20, w = 200;
  const at = (labels, span, cover = () => 0) => placeFocusLabels(labels, span, area, H, cover).map(p => ({ ...p, w }));
  const trade = [{ y: 100, w, out: -1 }, { y: 104, w, out: -1 }, { y: 300, w, out: 1 }];
  expect(at(trade.slice(0, 1), { x0: 400, x1: 500 })[0]).toMatchObject({ x: 508, y: 100 });
  for (const span of [{ x0: 400, x1: 500 }, { x0: 900, x1: 1000 }, { x0: 0, x1: 40 }]) {
    const boxes = at(trade, span);
    for (const b of boxes) { expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + w).toBeLessThanOrEqual(1000); }
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(Math.abs(a.y - b.y) >= H || Math.abs(a.x - b.x) >= w).toBe(true);
  }
  const candles = r => (r.x + r.w > 505 && r.y < 115 && r.y + r.h > 85 ? 5 : 0);   // right of the box, at the line's height
  const [moved] = at(trade.slice(0, 1), { x0: 400, x1: 500 }, candles);
  expect(candles({ x: moved.x, y: moved.y - H / 2, w, h: H })).toBe(0);
});
