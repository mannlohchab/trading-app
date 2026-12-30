import { expect, test } from 'bun:test';
import { Chart, timeScaleSpacing } from '../../public/terminal/js/core/chart.js';
import { renderSeries } from '../../public/terminal/js/core/series.js';

function fixture() {
  const pane = { id: 'main', top: 0, height: 500, min: 100, max: 200, auto: true };
  return Object.assign(Object.create(Chart.prototype), {
    W: 1070, H: 528, view: { spacing: 10, end: 509 }, disp: { time: Array(500) },
    settings: { marginTop: 10, marginBottom: 20, scaleMode: 'normal', rightOffset: 10 },
    panes: [pane], compares: [], top: { style: {} }, invalidate() {}, emit() {},
    _hit: e => ({ ...e, pane }),
  });
}

test('wheel zoom stays under the pointer while following and reverses without drift', () => {
  const c = fixture(), x = 321, index = c.indexAtX(x);
  for (const deltaY of [-100, 100]) {
    c._wheel({ x, deltaY, deltaX: 0, area: 'plot', preventDefault() {} });
    expect(c.xOf(index)).toBeCloseTo(x, 8);
  }
  expect(c.view.spacing).toBeCloseTo(10);
  c.zoomBy(0.001);
  expect(c.view.spacing).toBe(4);
  expect(timeScaleSpacing(10, 999, 999, 1000)).toBe(10);
});

test('panning uses actual pane margins and direction, double click restores auto', () => {
  for (const inverted of [true, false]) {
    const c = fixture(), p = c.mainPane;
    c.settings.inverted = inverted;
    const y = c.yOf(p, 150);
    c._drag = { kind: 'pan', x: 200, y, end: c.view.end, pane: p };
    c._move({ x: 220, y: y + 35 });
    expect(c.yOf(p, 150)).toBeCloseTo(y + 35);
    expect(c.view.end).toBe(507);
    expect(p.auto).toBe(false);
    c._dbl({ area: 'price' });
    expect(p.auto).toBe(true);
  }
});

test('price zoom keeps its pivot and cannot flatten the range indefinitely', () => {
  const c = fixture(), p = c.mainPane, y = c.yOf(p, 125);
  for (let i = 0; i < 30; i++) c._scalePrice(p, p.min, p.max, 2, 125);
  expect(c.yOf(p, 125)).toBeCloseTo(y);
  expect(p.max - p.min).toBe(1200);
});

test('compressed candles retain a gap and distinguish small moves from dojis', () => {
  const bodies = [];
  const ch = {
    disp: { open: [1, 1], close: [1.01, 1], high: [2, 2], low: [0, 0] },
    theme: {}, settings: { type: 'candles', candleWidth: 0.5 }, view: { spacing: 4 },
    indicators: new Map(), xOf: i => i * 4, yOf: (_, v) => v,
  };
  renderSeries(ch, { beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    fillRect: (x, y, w, h) => bodies.push([x, w, h]) }, {}, 0, 1);
  expect(bodies).toEqual([[-1, 3, 2], [3, 3, 1]]);
});

test('wheel detents zoom by 10% and fractional trackpad steps compose', () => {
  for (const deltas of [[-100], [-120], [-50, -50]]) {
    const c = fixture();
    for (const deltaY of deltas) {
      c._wheel({ x: 450, deltaY, deltaX: 0, area: 'plot', preventDefault() {} });
    }
    expect(c.view.spacing).toBeCloseTo(11, 8);
  }
});

test('pinch tracks the midpoint and resumes pan with either remaining finger', () => {
  for (const lifted of [1, 2]) {
    const c = fixture();
    c._touches = new Map();
    c.top.setPointerCapture = () => {};
    c.plus = { style: {} };
    const finger = (pointerId, x) => ({ pointerId, x, y: 250, area: 'plot' });
    const anchor = c.indexAtX(450);
    expect(c._touchDown(finger(1, 350))).toBe(false);
    c._drag = { kind: 'pan' };
    expect(c._touchDown(finger(2, 550))).toBe(true);
    c._touchMove(finger(1, 340));
    c._touchMove(finger(2, 600));
    expect(c.view.spacing).toBeCloseTo(13.4, 2);
    expect(c.xOf(anchor)).toBeCloseTo(470);
    c._touchMove(finger(1, 350));
    c._touchMove(finger(2, 550));
    expect(c.view.spacing).toBeCloseTo(10);
    expect(c._touchEnd({ pointerId: lifted })).toBe(true);
    expect(c._drag.moved).toBe(true);
    c._move(finger(3 - lifted, lifted === 1 ? 600 : 400));
    expect(c.xOf(anchor)).toBeCloseTo(500);
    expect(c._touchEnd({ pointerId: 3 - lifted })).toBe(false);
    expect(c._touches.size).toBe(0);
  }
});

test('a second contact leaves active tools and axis drags alone', () => {
  const c = fixture();
  c._touches = new Map([[1, {}]]);
  for (const kind of ['drawing', 'trading', 'alert', 'pscale', 'tscale']) {
    c._drag = { kind };
    expect(c._touchDown({ pointerId: 2, area: 'plot' })).toBe(true);
    expect(c._drag.kind).toBe(kind);
    expect(c._touches.size).toBe(1);
  }
});

test('small trackpad pinch deltas compose without a wheel-sized jump', () => {
  const c = fixture();
  for (let i = 0; i < 5; i++)
    c._wheel({ x: 450, deltaY: -10, deltaX: 0, ctrlKey: true, area: 'plot', preventDefault() {} });
  expect(c.view.spacing).toBeCloseTo(10.488, 3);
});
