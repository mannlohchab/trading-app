import { expect, test } from 'bun:test';
import { TradingOverlay } from '../../public/terminal/js/app/trading-overlay.js';

const key = 'FX:EURUSD';
/** Enough of the chart's time axis: 1-minute candles from t = 0, in a 1000 px wide plot. */
function fakeView() {
  return {
    view: { spacing: 8, end: 10 }, plotX0: 0, plotW: 1000, mainPane: {}, raw: { time: [0] }, _userView() {},
    timeToIndex: t => t / 60,
    xOf(i) { return this.plotX0 + this.plotW - (this.view.end - i) * this.view.spacing - this.view.spacing / 2; },
    visibleRange() { return { from: Math.ceil(this.view.end - this.plotW / this.view.spacing), to: Math.floor(this.view.end) }; },
  };
}
function setup(editProtection) {
  const errors = [];
  const chart = { settings: {}, n: 1, replayCut: null, live: { bid: 1.105, ask: 1.106, ltp: 1.1055 }, invalidate() {}, ...fakeView() };
  const cell = { feed: { noMore: true, loadMore: async () => 0 }, ins: { key, symbol: 'EURUSD', tick: 0.0001, type: 'FOREX' } };
  const overlay = new TradingOverlay(chart, cell, { editProtection, hostError: message => errors.push(message) });
  overlay.setData({
    hosted: true, key, positions: [{ id: 'p1', qty: 2000, avg: 1.10, sl: 1.09, fx: 1 }], orders: [], fills: [],
    meta: { tickSize: 0.00005, pipSize: 0.0001, contractSize: 100000 },
  });
  const stop = overlay._build().find(line => line.field === 'sl');
  overlay.hits = [{ x: 0, y: 10, w: 100, h: 20, act: 'body', L: stop }];
  return { overlay, errors };
}

const pointer = (y, price) => ({ x: 20, y, price, pane: { id: 'main' } });

test('drag shows a tick-rounded preview and restores the previous stop after a refusal', async () => {
  let reject;
  const calls = [];
  const { overlay, errors } = setup((id, body) => {
    calls.push({ id, body });
    return new Promise((resolve, fail) => { reject = fail; });
  });
  expect(overlay.pointerDown(pointer(20, 1.09))).toBe(true);
  overlay.pointerMove(pointer(30, 1.091027));
  expect(overlay._build().find(line => line.field === 'sl').price).toBe(1.09105);
  overlay.pointerUp(pointer(30, 1.091027));
  expect(calls).toEqual([{ id: 'p1', body: { stopLoss: '1.09105' } }]);
  reject(new Error('The market moved.'));
  await Promise.resolve();
  expect(errors).toEqual(['The market moved.']);
  expect(overlay._build().find(line => line.field === 'sl').price).toBe(1.09);
});

test('Escape and a wrong-side drag leave the account as it was', () => {
  const { overlay, errors } = setup(() => { throw new Error('Unexpected save'); });
  overlay.pointerDown(pointer(20, 1.09));
  overlay.pointerMove(pointer(30, 1.091));
  expect(overlay.cancelHostedDrag()).toBe(true);
  overlay.pointerUp(pointer(30, 1.091));
  expect(errors).toEqual([]);
  overlay.pointerDown(pointer(20, 1.09));
  overlay.pointerUp(pointer(30, 1.12));
  expect(errors[0]).toContain('below the current price');
  expect(overlay._build().find(line => line.field === 'sl').price).toBe(1.09);
});

const meta = { tickSize: 0.00005, pipSize: 0.0001, contractSize: 100000 };
const working = { id: 'o1', side: 'BUY', kind: 'limit', qty: 100000, price: 1.08, sl: 1.07, tp: 1.12, editable: true };
const show = (overlay, focus) => overlay.setData({ hosted: true, key, meta, fills: [], focus, orders: [working],
  positions: [{ id: 'p1', qty: 625000, avg: 1.10, sl: 1.09, fx: 1 }] });

test('a trade opened from the portfolio is the only one drawn, and the price scale keeps its levels', () => {
  const { overlay } = setup();
  show(overlay, { id: 'position:p1' });
  expect(overlay._build().map(l => l.id)).toEqual(['position:p1', 'position:p1:sl']);
  expect(overlay._text(overlay._build()[0]).t).toStartWith('Long 6.25 lots @ 1.10');
  expect(overlay.scaleLevels()).toEqual([1.10, 1.09]);
  show(overlay, { id: 'order:o1' });
  expect(overlay._build().map(l => l.price)).toEqual([1.08, 1.07, 1.12]);
  show(overlay, { id: 'order:o1', hidden: true });
  expect(overlay._build()).toEqual([]);
  expect(overlay.scaleLevels()).toEqual([]);
  show(overlay, null);
  expect(overlay._build()).toHaveLength(5);
});

test('a past trade is drawn from its own levels and cannot be dragged or closed', () => {
  const { overlay } = setup();
  show(overlay, { id: 'order:old', past: { side: 'SELL', name: 'Sell limit', qty: 100000, price: 1.11, sl: 1.12, tp: null, status: 'Filled' } });
  const lines = overlay._build();
  expect(lines.map(l => l.price)).toEqual([1.11, 1.12]);
  expect(lines.every(l => l.fixed && !l.drag)).toBe(true);
  expect(overlay._text(lines[0]).t).toBe('Sell limit 1 lots @ 1.11000 · Filled');
});

const past = { side: 'BUY', name: 'Buy limit', qty: 625000, price: 1.06675, sl: 1.0657, tp: 1.0689, status: 'Closed' };
const opened = async focus => {
  const { overlay, errors } = setup();
  Object.assign(overlay.chart, { n: 2000, settings: { rightOffset: 10 } });
  show(overlay, focus);
  await Promise.resolve();
  return { overlay, errors, chart: overlay.chart };
};

test('"View on chart" draws a few bars from the execution candle, not the whole chart', async () => {
  const { overlay, chart } = await opened({ id: 'order:old', view: 1, at: 500 * 60 + 20, past });
  expect(overlay.focusSpan()).toEqual({ from: 500, to: 512 });
  const box = overlay._focusBox();
  expect(box.x1 - box.x0).toBe(12 * 8);
  expect(Math.abs((box.x0 + box.x1) / 2 - 500)).toBeLessThan(10);      // in the middle of the plot
  overlay.data.focus.exitAt = 515 * 60;
  expect(overlay.focusSpan()).toEqual({ from: 500, to: 517 });         // through a near exit
  overlay.data.focus.exitAt = 1900 * 60;
  expect(overlay.focusSpan()).toEqual({ from: 500, to: 530 });         // never deep into later candles
  chart.view.end = 1500;                                               // scrolled away: nothing drawn, and the price scale is free
  expect(overlay._focusBox()).toBeNull();
  expect(overlay.scaleLevels()).toEqual([]);
});

test('opening the trade again goes back to it; an account refresh leaves the chart where the user put it', async () => {
  const focus = { id: 'order:old', view: 1, at: 500 * 60, past };
  const { overlay, chart } = await opened(focus);
  const end = chart.view.end;
  Object.assign(chart.view, { end: 1500, spacing: 60 });
  show(overlay, { ...focus });
  expect(chart.view.end).toBe(1500);
  show(overlay, { ...focus, view: 2 });
  expect(chart.view).toEqual({ end: expect.any(Number), spacing: 16 });
  expect(overlay._focusBox()).not.toBeNull();
  Object.assign(chart.view, { end: 1500, spacing: 8 });
  overlay.recentre();                                                  // new candles, e.g. another timeframe
  expect(chart.view.end).toBe(end);
});

test('a fresh trade sits left of its label room; one older than the candles says so', async () => {
  const { overlay, chart } = await opened({ id: 'order:old', view: 1, at: 1999 * 60, past });
  expect(chart.plotW - overlay._focusBox().x1).toBeGreaterThan(230);
  const old = await opened({ id: 'order:old', view: 1, at: -600, past });
  expect(old.errors[0]).toContain('longer timeframe');
  expect(old.overlay._focusBox()).toBeNull();
});

test('a label behind a page control counts as hidden', () => {
  const { overlay } = setup();
  Object.assign(overlay.chart, { n: 0, disp: {}, indexAtX: () => 0, cv: { getBoundingClientRect: () => ({ left: 100, top: 50 }) } });
  overlay.data.focus = { id: 'x', covers: [{ x: 100, y: 550, w: 140, h: 48 }] };
  const covers = overlay._coverRects();
  expect(covers).toEqual([{ x: 0, y: 500, w: 140, h: 48 }]);
  expect(overlay._covered({}, { x: 10, y: 510, w: 100, h: 20 }, covers)).toBe(200);
  expect(overlay._covered({}, { x: 150, y: 510, w: 100, h: 20 }, covers)).toBe(0);
});

test('a sideways pan that starts on × closes nothing', () => {
  const { overlay } = setup();
  const closed = [];
  overlay.actions.closePosition = (cell, id) => closed.push(id);
  const line = overlay._build().find(l => l.kind === 'pos');
  overlay.hits = [{ x: 0, y: 10, w: 20, h: 20, act: 'x', L: line }];
  const at = x => ({ x, y: 20, price: 1.1, pane: { id: 'main' } });
  overlay.pointerDown(at(10));
  overlay.pointerUp(at(200));
  expect(closed).toEqual([]);
  overlay.pointerDown(at(10));
  overlay.pointerUp(at(10));
  expect(closed).toEqual(['p1']);
});

// A sell limit at 1.27150 with the market below it has not filled, so nothing is being won or lost yet.
function pendingSell(extra = {}) {
  const { overlay } = setup();
  overlay.chart.live = { bid: 1.27124, ask: 1.27132, ltp: 1.27124 };
  overlay.setData({ hosted: true, key, meta, positions: [], fills: [], ...extra,
    orders: [{ id: 'o1', side: 'SELL', kind: 'limit', qty: 147000, price: 1.2715, sl: 1.27218, tp: 1.27015, editable: true, status: 'OPEN' }] });
  return overlay;
}

test('an unfilled sell limit shows no live profit or loss, whatever the price does', () => {
  const overlay = pendingSell();
  for (const bid of [1.27124, 1.271, 1.26, 1.27149]) {
    overlay.chart.live = { bid, ask: bid + 0.00008, ltp: bid };
    const [entry, sl, tp] = overlay._build();
    expect(overlay._text(entry)).toEqual({ t: 'Sell limit · Pending', col: null });
    // Its levels are projections from the order price, marked as such and without profit colours.
    expect(overlay._text(sl)).toEqual({ t: 'SL if filled -₹99.96', col: null });
    expect(overlay._text(tp)).toEqual({ t: 'TP if filled +₹198.45', col: null });
  }
  expect(overlay._build().some(line => line.kind === 'pos')).toBe(false);
});

test('a partly filled order stays unpriced, also when opened from the portfolio', () => {
  const overlay = pendingSell({ focus: { id: 'order:o1' } });
  expect(overlay._text(overlay._build()[0]).t).toBe('Sell limit 1.47 lots @ 1.27150 · Pending');
  overlay.data.orders[0].status = 'PARTIALLY_FILLED';
  expect(overlay._text(overlay._build()[0]).t).toBe('Sell limit 1.47 lots @ 1.27150 · Partial · rest pending');
});
