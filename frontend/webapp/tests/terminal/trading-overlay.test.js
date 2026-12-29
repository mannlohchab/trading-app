import { expect, test } from 'bun:test';
import { TradingOverlay } from '../../public/terminal/js/app/trading-overlay.js';

const key = 'FX:EURUSD';
function setup(editProtection) {
  const errors = [];
  const chart = { settings: {}, n: 1, replayCut: null, live: { bid: 1.105, ask: 1.106, ltp: 1.1055 }, invalidate() {} };
  const cell = { ins: { key, symbol: 'EURUSD', tick: 0.0001, type: 'FOREX' } };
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
