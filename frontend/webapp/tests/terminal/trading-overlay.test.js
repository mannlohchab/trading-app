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
