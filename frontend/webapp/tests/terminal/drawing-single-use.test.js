import { expect, test } from 'bun:test';
import { templateData, templateMenuItems } from '../../public/terminal/js/app/drawing-templates.js';
import { DrawingManager, DrawingStore } from '../../public/terminal/js/drawings/manager.js';
import { TOOLS } from '../../public/terminal/js/drawings/tools.js';
import { applyDrawModes, drawModes } from '../../public/terminal/js/app/lefttoolbar.js';

/** A chart stand-in: 10px a bar, price 0-200 over 0-200px (y down). */
function setup() {
  const fill = (v) => Array(10).fill(v), pane = { id: 'main', top: 0, height: 200 };
  const ch = {
    n: 10, plotX0: 0, plotW: 400, mainPane: pane, priceDec: 5, settings: {}, view: { spacing: 10 },
    meta: { instrument: { key: 'FX:EURUSD', type: 'FOREX', tick: 0.00001 }, tf: '1m' },
    disp: { open: fill(100), high: fill(120), low: fill(80), close: fill(110) },
    xOf: (i) => i * 10, indexAtX: (x) => x / 10, indexToTime: (i) => i * 60, timeToIndex: (t) => t / 60,
    yOf: (_, p) => 200 - p, priceAt: (_, y) => 200 - y, invalidate() {},
  };
  return new DrawingManager(ch, new DrawingStore());
}

/** Draws one `tool` the way a mouse would: clicks, a drag for freehand, Enter / double-click for polylines. */
function draw(dm, tool) {
  const T = TOOLS[tool], h = (k) => ({ x: 20 + k * 40, y: 60 + (k % 2) * 50 });
  dm.setTool(tool);
  if (T.n === -2) { dm.pointerDown(h(0), {}); dm.pointerMove(h(1), {}); return dm.pointerUp(h(1), {}); }
  const clicks = T.position ? 1 : T.n === -1 ? 3 : T.n;
  for (let k = 0; k < clicks; k++) { dm.hover(h(k), {}); dm.pointerDown(h(k), {}); dm.pointerUp(h(k), {}); }
  if (T.n === -1) { dm.hover(h(clicks), {}); dm.finishPoly(); }
}

test('every drawing tool drops back to the cursor after one drawing', () => {
  for (const tool of Object.keys(TOOLS)) {
    const dm = setup(), seen = [];
    dm.on('tool', (t) => seen.push(t));
    draw(dm, tool);
    expect([tool, dm.items.length, dm.tool, dm.creating]).toEqual([tool, 1, 'cursor', null]);
    expect(seen).toEqual([tool, 'cursor']);   // the toolbar re-renders off this
    expect(dm.sel).toBe(dm.items[0].id);      // the new drawing stays selected
    dm.hover({ x: 300, y: 10 }, {}); dm.pointerDown({ x: 300, y: 10 }, {});
    expect(dm.items.length).toBe(1);          // the next click draws nothing
  }
});

test('Stay in drawing mode keeps the tool until it is turned off', () => {
  const dm = setup(); dm.stay = true;
  draw(dm, 'trend'); draw(dm, 'trend');
  expect([dm.items.length, dm.tool]).toEqual([2, 'trend']);
});

test('a saved Stay in drawing mode is dropped; turning it on lasts for this visit only', () => {
  const cell = { drawings: setup(), chart: { invalidate() {} } };
  const app = { prefs: { drawModes: { stay: true, magnet: true } }, cells: [cell] };
  applyDrawModes(app);
  expect(cell.drawings.stay).toBe(false);
  expect(drawModes(app)).not.toHaveProperty('stay');
  expect(cell.drawings.magnet).toBe(true);
  app.stayInDrawing = true; applyDrawModes(app);
  expect(cell.drawings.stay).toBe(true);
});

for (const tool of ['trend', 'ray']) test(`Templates updates the selected ${tool} and redraws its label without moving it`, () => {
  const dm = setup();
  draw(dm, tool);
  const source = dm.selected();
  Object.assign(source.style, { text: 'Swing High', color: '#123456', width: 4, dash: 'dashed', qty: 8 });
  source.vis = { H: { on: false, min: 1, max: 24 } };
  const saved = { name: 'High', data: templateData(source) };
  draw(dm, tool);
  const d = dm.selected(), pts = structuredClone(d.pts), id = d.id;
  d.style.text = 'old';
  let redraws = 0, commits = 0, toolbar;
  dm.ch.invalidate = () => redraws++;
  dm.on('commit', () => commits++);
  const items = templateMenuItems({ drawBar: (_, drawing) => toolbar = drawing }, { drawings: dm }, { styles: [saved] });
  items.find(item => item.label === 'High').action();
  expect(dm.selected()).toBe(d);
  expect(toolbar).toBe(d);
  expect([d.id, d.pts]).toEqual([id, pts]);
  expect(d.style).toMatchObject({ color: '#123456', width: 4, dash: 'dashed', text: 'Swing High' });
  expect(d.style.qty).toBeUndefined();
  expect(dm.geom(d).some(p => p.k === 'text' && p.text === 'Swing High')).toBe(true);
  expect(d.vis).toEqual(source.vis);
  expect(d.vis).not.toBe(saved.data.vis);
  expect(redraws).toBeGreaterThan(0);
  expect(commits).toBe(1);
});

for (const tool of ['trend', 'ray']) test(`legacy ${tool} templates use their name unless text was explicitly saved`, () => {
  const dm = setup();
  draw(dm, tool);
  const d = dm.selected(), pts = structuredClone(d.pts);
  d.style.text = 'old';
  const styles = [
    { name: 'Swing High', data: { tool, style: { color: '#123456' } } },
    { name: 'Clear', data: { tool, style: { text: '' } } },
  ];
  const items = templateMenuItems({ drawBar() {} }, { drawings: dm }, { styles });
  items.find(item => item.label === 'Swing High').action();
  expect(dm.geom(d).some(p => p.k === 'text' && p.text === 'Swing High')).toBe(true);
  expect(d.style.color).toBe('#123456');
  expect(dm.selected()).toBe(d);
  expect(d.pts).toEqual(pts);
  items.find(item => item.label === 'Clear').action();
  expect(d.style.text).toBe('');
});
