import { expect, test } from 'bun:test';
import { templateMenuItems, withLook } from '../../public/terminal/js/app/drawing-templates.js';
import { DEFAULT_STYLE, lookOf } from '../../public/terminal/js/drawings/manager.js';

test('automatic style inheritance holds the look, not the words or position size', () => {
  const look = lookOf({ ...DEFAULT_STYLE, color: '#123456', text: 'entry', qty: 5, riskAmount: 100 }, true);
  expect([look.color, look.width, look.bold, 'text' in look, 'qty' in look, 'riskAmount' in look]).toEqual(['#123456', 2, false, false, false, false]);
});

test('merging an unnamed style without text changes the look and keeps the drawing’s own words', () => {
  const saved = lookOf({ ...DEFAULT_STYLE, color: '#00ff00', width: 4 }, true);
  const s = withLook({ ...DEFAULT_STYLE, bold: true, text: 'support', qty: 3 }, saved);
  expect([s.color, s.width, s.bold, s.text, s.qty]).toEqual(['#00ff00', 4, false, 'support', 3]);
});

test('the Templates menu lists only the styles of the tool in use, by their own names', () => {
  const style = (name, tool) => ({ name, data: { type: 'style', tool, style: {} } });
  const saved = { styles: [style('Swing Low', 'trend'), style('Demand zone', 'rect')] };
  const labels = (tool, sel) => templateMenuItems(null, { drawings: { tool, items: [], selected: () => sel } }, saved).map(i => i.label || i.head);
  const has = (l) => [l.includes('Swing Low'), l.includes('Demand zone')];
  expect(has(labels('cursor', { tool: 'trend' }))).toEqual([true, false]);
  expect(has(labels('rect', { tool: 'trend' }))).toEqual([false, true]);
  expect(has(labels('cursor', null))).toEqual([false, false]);
});

test('the Templates menu has no drawing set, indicator or chart template sections', () => {
  const items = templateMenuItems(null, { drawings: { tool: 'trend', items: [{}], selected: () => null } }, { styles: [] });
  expect(items.map(i => i.head || i.label)).toEqual(['Trend line templates', 'Save as template…']);
});
