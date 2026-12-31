import { expect, test, mock } from 'bun:test';
import { Chart } from '../../public/terminal/js/core/chart.js';
import { TradingOverlay } from '../../public/terminal/js/app/trading-overlay.js';

for (const kind of ['pos', 'order']) {
  test(`price shortcut clears the ${kind} close button before the pointer reaches it`, () => {
    const chart = { settings: {}, n: 1, plotX0: 0, plotW: 400, plus: { style: {} }, invalidate() {} };
    const cell = { ins: { key: 'EURUSD' } };
    const actions = { closePosition: mock(), cancelOrder: mock() };
    const overlay = new TradingOverlay(chart, cell, actions);
    overlay.data.key = cell.ins.key;
    const order = { id: 42 };
    overlay.hits = [{ act: 'x', x: 378, y: 90, w: 18, h: 20, L: { kind, o: order } }];
    const hit = { area: 'plot', pane: { id: 'main' }, x: 387, y: 100 };
    for (const y of [70, 82, 100, 118, 130]) {
      Chart.prototype._updatePlus.call(chart, { ...hit, y });
      expect(chart.plus.style.display).toBe(y === 70 || y === 130 ? 'grid' : 'none');
    }
    Chart.prototype._updatePlus.call(chart, hit);
    expect(overlay.pointerDown(hit)).toBe(true);
    overlay.pointerUp();
    if (kind === 'pos') expect(actions.closePosition).toHaveBeenCalledWith(cell);
    else expect(actions.cancelOrder).toHaveBeenCalledWith(cell, order);
  });
}
test('the add button stays clear of an alert label so its X can be clicked', () => {
  const chart = { plus: { style: {} }, plotX0: 0, plotW: 400, _alertHit: [{ a: {}, y: 100, label: [250, 90, 120, 20], x: [370, 90, 22, 20] }] };
  for (const y of [70, 82, 100, 118, 130]) {
    Chart.prototype._updatePlus.call(chart, { area: 'plot', pane: { id: 'main' }, x: 381, y });
    expect(chart.plus.style.display).toBe(y === 70 || y === 130 ? 'grid' : 'none');
  }
});
test('historical fills stay off the chart even with a saved executions preference', () => {
  const chart = { settings: { tradeExecutions: true }, n: 1, plotX0: 0, plotW: 400, invalidate() {} };
  const key = 'EURUSD';
  const overlay = new TradingOverlay(chart, { ins: { key } }, {});
  const data = { key, orders: [], fills: ['BUY', 'SELL'].map(side => ({ side, qty: 100, price: 1, ts: 1 })) };
  const canvas = { save() {}, restore() {}, fill: mock(), fillText: mock() };
  overlay.setData(data);
  expect(overlay.on).toBe(true);
  overlay.render(canvas, {});
  chart.replayCut = 1;
  overlay.setReplayData(data);
  expect(overlay.on).toBe(true);
  overlay.render(canvas, {});
  expect(canvas.fill).not.toHaveBeenCalled();
  expect(canvas.fillText).not.toHaveBeenCalled();
});
