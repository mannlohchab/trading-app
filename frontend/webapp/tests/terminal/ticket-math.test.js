import { test, expect } from 'bun:test';
import { defaultStopDistance, levelFor, mirror, typeForEntry, planNumbers } from '../../public/terminal/js/app/ticket-math.js';
import { calendarSpan, joinPages } from '../../public/terminal/js/app/feed.js';
import { ReplayBook } from '../../public/terminal/js/app/replay-account.js';

test('stop sits below a buy and above a sell; the target on the other side', () => {
  expect(levelFor('BUY', 'sl', 1.1, 0.002, 0.00001)).toBe(1.098);
  expect(levelFor('BUY', 'tp', 1.1, 0.004, 0.00001)).toBe(1.104);
  expect(levelFor('SELL', 'sl', 1.1, 0.002, 0.00001)).toBe(1.102);
  expect(mirror(1.098, 1.1, 0.00001)).toBe(1.102);
  expect(mirror(null, 1.1, 0.00001)).toBe(null);
});

test('default stop distance: 1.5 x the average candle range, at least 10 ticks', () => {
  expect(defaultStopDistance({ high: [11, 12], low: [10, 10], close: [10, 11] }, 0.01)).toBeCloseTo(2.25);
  expect(defaultStopDistance({ high: [], low: [], close: [] }, 0.5)).toBe(5);
});

test('dragging a market entry makes a limit at a better price and a stop at a worse one', () => {
  expect(typeForEntry('BUY', 99, 100)).toBe('LIMIT');
  expect(typeForEntry('BUY', 101, 100)).toBe('STOP');
  expect(typeForEntry('SELL', 101, 100)).toBe('LIMIT');
  expect(typeForEntry('SELL', 99, 100)).toBe('STOP');
});

test('estimated loss, profit and reward to risk', () => {
  expect(planNumbers({ side: 'BUY', entry: 100, sl: 98, tp: 106, qty: 10 })).toEqual({ loss: -20, profit: 60, rr: 3 });
  expect(planNumbers({ side: 'SELL', entry: 100, sl: 102, tp: null, qty: 10 })).toEqual({ loss: -20, profit: null, rr: null });
});

test('forex takes fractional units, so a risk-sized order is accepted; shares must be whole', () => {
  const fx = new ReplayBook({ ins: { key: 'FX:EURUSD', exch: 'FX', tick: 0.00001, step: 0.01 }, capital: 50000, ccy: 'USD' });
  expect(fx.place({ side: 'BUY', qty: 595238.09, otype: 'MARKET' }, 1.1, 0).status).toBe('FILLED');
  const nse = new ReplayBook({ ins: { key: 'NSE:TCS', exch: 'NSE', tick: 0.05 } });
  expect(nse.place({ side: 'BUY', qty: 1.5, otype: 'MARKET' }, 100, 0).reject_reason).toBe('Quantity must be a whole number');
});

test('a replay window covers more clock time where the market closes', () => {
  expect(calendarSpan('BINANCE', 900, 100)).toBe(90000);
  expect(calendarSpan('FX', 900, 100)).toBeGreaterThan(calendarSpan('BINANCE', 900, 100));
  expect(calendarSpan('NSE', 900, 100)).toBeGreaterThan(calendarSpan('FX', 900, 100));
});

test('history pages that overlap join without a hole: the later page replaces a cut-off candle', () => {
  expect(joinPages([[0, 1], [900, 2]], [[900, 3], [1800, 4]])).toEqual([[0, 1], [900, 3], [1800, 4]]);
  expect(joinPages([[0, 1]], [])).toEqual([[0, 1]]);
});
