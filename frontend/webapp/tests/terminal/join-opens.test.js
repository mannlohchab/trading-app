import { expect, test } from 'bun:test';
import { joinOpens } from '../../public/terminal/js/core/series.js';

const bars = {
  time: Float64Array.of(0, 60, 120, 300),
  open: Float64Array.of(1.0, 1.3, 0.8, 2.0),
  high: Float64Array.of(1.2, 1.4, 0.9, 2.1),
  low: Float64Array.of(0.9, 1.25, 0.7, 1.9),
  close: Float64Array.of(1.1, 1.35, 0.85, 2.05),
};

test('consecutive candles open at the previous close, with the wick stretched to reach it', () => {
  const d = joinOpens({ ...bars, bars }, 60);
  expect([...d.open]).toEqual([1.0, 1.1, 1.35, 2.0]);
  expect([...d.low]).toEqual([0.9, 1.1, 0.7, 1.9]);
  expect([...d.high]).toEqual([1.2, 1.4, 1.35, 2.1]);
});

test('a gap in time is kept, and the recorded bars are not changed', () => {
  const d = joinOpens({ ...bars, bars }, 60);
  expect(d.open[3]).toBe(2.0);
  expect(d.bars.open[1]).toBe(1.3);
  expect(bars.low[1]).toBe(1.25);
});
