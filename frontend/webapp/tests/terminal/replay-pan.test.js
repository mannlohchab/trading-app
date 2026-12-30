import { expect, test } from 'bun:test';
import { Chart } from '../../public/terminal/js/core/chart.js';
import { Replay } from '../../public/terminal/js/app/replay.js';

const bar = i => ({ time: 1000 + i * 60, open: 1, high: 2, low: 1, close: 2, volume: 5 });
const last = 99;

/** A replaying chart without its DOM: 1000 px wide, 10 px per bar, following the newest bar. */
function replaying() {
  const raw = { time: [], open: [], high: [], low: [], close: [], volume: [] };
  for (let i = 0; i < 300; i++) for (const [k, v] of Object.entries(bar(i))) raw[k].push(v);
  const chart = Object.assign(Object.create(Chart.prototype), {
    raw, W: 1000 + 72, H: 600, view: { spacing: 10, end: last + 10 }, follow: true, replayCut: null, _drag: null,
    settings: { type: 'candles', typeParams: {}, rightOffset: 10, autoScroll: true, leftAxis: false },
    meta: { tf: '1m', tfSec: 60 }, indicators: new Map(), top: { style: {} }, hover: null,
    invalidate() {}, emit() {}, _drawTop() {}, _legend() {}, _updatePlus() {}, _alertHit: [], _snap: h => h,
    _hit: e => ({ x: e.x, y: 100, area: 'plot', pane: { auto: true }, i: 0, sep: -1 }),
  });
  const cut = i => Replay.prototype._setCut.call({ T: raw.time[i] }, chart, i - 1, bar(i));   // bar i is being formed
  cut(last);
  const grab = x => { chart._drag = { kind: 'pan', x, y: 100, end: chart.view.end, pane: { auto: true }, moved: false }; };
  return { chart, cut, grab, drag: x => chart._move({ x }) };
}

test('dragging the chart left stays put while replay ticks', () => {
  const { chart, cut, grab, drag } = replaying();
  grab(800); drag(500);
  expect(chart.rightGap).toBe(40);
  cut(last);                                   // same bar, next tick
  expect(chart.rightGap).toBe(40);
  cut(last + 1);                               // a new bar: the view follows, the grabbed point stays under the mouse
  expect(chart.rightGap).toBe(40);
  drag(500);
  expect(chart.rightGap).toBe(40);
});

test('dragging back into history stays put while replay ticks', () => {
  const { chart, cut, grab, drag } = replaying();
  grab(200); drag(600);
  const { end } = chart.view;
  cut(last); cut(last + 1);
  expect(chart.view.end).toBe(end);
});

test('stepping or jumping back keeps the newest bar in view', () => {
  const { chart, cut, grab, drag } = replaying();
  cut(last - 1);
  expect(chart.rightGap).toBe(10);
  grab(800); drag(500);
  cut(last - 60);
  expect(chart.rightGap).toBe(40);
  chart.view.end = last - 65; chart.follow = false;   // scrolled back, then a jump to before the view
  cut(last - 90);
  expect(chart.rightGap).toBe(10);
});
