import { expect, test } from 'bun:test';
import { Feed } from '../../public/terminal/js/app/feed.js';
import { computeIndicator } from '../../public/terminal/js/indicators/registry.js';

const t = 1798502400;
function history(tf, exch = 'FX') {
  return Object.assign(new Feed(), {
    tf, ins: { exch }, tzoff: 0, reconcileOn: false,
    bars: { time: [t - 86400, t], open: [1, 1], high: [2, 2], low: [1, 1], close: [2, 2], volume: [100, 200] },
  });
}
const tick = { t, open: 1, high: 2, low: 1, ltp: 2, vol: 0 };

for (const tf of ['1m', '1D']) {
  test(`FX Volume and its moving average survive snapshots and counter resets on ${tf}`, () => {
    const feed = history(tf);
    for (const cvol of [undefined, 500000, 500043, undefined, 500086, 2, 5]) {
      feed.onTick({ ...tick, cvol });
    }
    const { plots } = computeIndicator('vol', feed.bars, { maLength: 2 });
    expect([...plots.volume]).toEqual([100, 289]);
    expect(plots.ma[1]).toBe(194.5);
  });
}

test('a late tick from a closed candle cannot rewind the volume counter', () => {
  const feed = history('1m');
  feed.onTick({ ...tick, cvol: 500 });
  feed.onTick({ ...tick, t: t - 60, cvol: 100 });
  feed.onTick({ ...tick, t: t + 60, cvol: 510 });
  expect(feed.bars.volume).toEqual([100, 200, 10]);
});

test('crypto daily candles still use reported daily volume', () => {
  const feed = history('1D', 'BINANCE');
  feed.onTick({ ...tick, vol: 350 });
  expect(feed.bars.volume).toEqual([100, 350]);
});
