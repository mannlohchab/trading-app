import { expect, test } from 'bun:test';
import { Feed } from '../../public/terminal/js/app/feed.js';
import { Chart } from '../../public/terminal/js/core/chart.js';
import { computeIndicator, INDICATORS } from '../../public/terminal/js/indicators/registry.js';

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

test('volume columns follow candle colors, previous close and live script overrides', () => {
  const disp = { open: [1, 4], close: [2, 3], volume: [10, 20] };
  const chart = { disp, theme: { up: '#007755', down: '#dd2233' }, settings: {}, indicators: new Map(),
    view: { spacing: 8 }, xOf: i => i, yOf: (_, v) => v };
  const inst = { def: INDICATORS.vol, result: computeIndicator('vol', disp), style: { ma: { visible: false } } };
  function painted() {
    const colors = [];
    Chart.prototype._renderIndicator.call(chart, { fillRect() { colors.push(this.fillStyle); } }, {}, inst, 0, 1);
    return colors;
  }
  expect(painted()).toEqual(['#007755', '#dd2233']);
  chart.settings.colorByPrev = true;
  chart.indicators.set('script', { visible: true, result: { barcolor: ['#123456'] } });
  expect(painted()).toEqual(['#123456', '#007755']);
});
