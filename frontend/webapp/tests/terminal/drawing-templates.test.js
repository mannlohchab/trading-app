import { expect, test } from 'bun:test';
import { copiesOf, withLook } from '../../public/terminal/js/app/drawing-templates.js';
import { DEFAULT_STYLE, lookOf } from '../../public/terminal/js/drawings/manager.js';

test('a saved style holds the look, not the words or position size', () => {
  const look = lookOf({ ...DEFAULT_STYLE, color: '#123456', text: 'entry', qty: 5, riskAmount: 100 }, true);
  expect([look.color, look.width, look.bold, 'text' in look, 'qty' in look, 'riskAmount' in look]).toEqual(['#123456', 2, false, false, false, false]);
});

test('applying a style changes the look and keeps the drawing’s own words', () => {
  const saved = lookOf({ ...DEFAULT_STYLE, color: '#00ff00', width: 4 }, true);
  const s = withLook({ ...DEFAULT_STYLE, bold: true, text: 'support', qty: 3 }, saved);
  expect([s.color, s.width, s.bold, s.text, s.qty]).toEqual(['#00ff00', 4, false, 'support', 3]);
});

test('applying a set adds new drawings at the same points on the chart’s symbol', () => {
  const set = [{ id: 'd1', tool: 'trend', symbol: 'FX:EURUSD', pts: [{ t: 60, p: 1.1 }, { t: 120, p: 1.2 }], style: { color: '#fff' } }];
  const [c] = copiesOf(set, 'FX:GBPUSD');
  expect([c.id === 'd1', c.symbol, c.pts, set[0].symbol]).toEqual([false, 'FX:GBPUSD', set[0].pts, 'FX:EURUSD']);
});
