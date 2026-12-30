import { expect, test } from 'bun:test';
import { timeScaleSpacing } from '../../public/terminal/js/core/chart.js';
import { DrawingManager, DrawingStore, clearSlot } from '../../public/terminal/js/drawings/manager.js';
import { TOOLS, FIB_LEVELS, defaultStyle, distanceText, pipSize } from '../../public/terminal/js/drawings/tools.js';

const EURUSD = { key: 'FX:EURUSD', symbol: 'EURUSD', type: 'FOREX', tick: 0.00001 };

/** A chart stand-in: 10px a bar, price 0-200 over 0-200px (y down), ten bars of O 100 H 120 L 80 C 110. */
function setup(instrument = EURUSD) {
  const n = 10, fill = (v) => Array(n).fill(v);
  const pane = { id: 'main', top: 0, height: 200 };
  const ch = {
    n, plotX0: 0, plotW: 400, mainPane: pane, priceDec: 5, settings: {}, view: { spacing: 10 },
    meta: { instrument, tf: '1m' }, disp: { open: fill(100), high: fill(120), low: fill(80), close: fill(110) },
    xOf: (i) => i * 10, indexAtX: (x) => x / 10, indexToTime: (i) => i * 60, timeToIndex: (t) => t / 60,
    yOf: (_, p) => 200 - p, priceAt: (_, y) => 200 - y, invalidate() {},
  };
  return new DrawingManager(ch, new DrawingStore());
}
const add = (dm, tool, pts, style = {}) => { const d = { id: tool, tool, symbol: EURUSD.key, pts, style }; dm.store.add(d); return d; };
const texts = (dm, d) => dm.geom(d).filter((p) => p.k === 'text').map((p) => p.text);

test('dragging the time axis keeps the grabbed candle under the pointer', () => {
  const right = 1000, x0 = 300, bars = (right - x0) / 10;       // the candle grabbed is 70 bars from the right edge
  for (const x of [100, 299, 500, 900]) expect(right - bars * timeScaleSpacing(10, x0, x, right)).toBeCloseTo(x, 6);
  expect(timeScaleSpacing(10, 300, 500, right)).toBeLessThan(10);    // right squeezes
  expect(timeScaleSpacing(10, 300, 100, right)).toBeGreaterThan(10); // left stretches
  expect(timeScaleSpacing(10, 300, 5000, right)).toBe(0.5);          // past the edge: the limit, never negative
});

test('Ctrl sticks a point to the high or low, never the open or close', () => {
  const dm = setup();
  const at = (y, ctrl) => { dm.mods.ctrl = ctrl; return dm.fromPx(30, y).p; };
  expect(at(92, true)).toBe(120);       // price 108: the close (110) is nearer, the high wins
  expect(at(105, true)).toBe(80);
  expect(at(150, false)).toBe(50);      // no Ctrl, no magnet: where it was clicked
  dm.magnet = true;
  expect(at(92, true)).toBe(120);       // Ctrl still sticks with the magnet on
  expect(at(92, false)).toBe(110);      // the magnet alone keeps open / high / low / close
});

test('the crosshair follows Ctrl only for tools that snap', () => {
  const dm = setup(); dm.mods.ctrl = true;
  expect(dm.ctrlSnap).toBe(false);
  for (const [tool, on] of [['fibret', true], ['long', true], ['rect', true], ['text', false], ['brush', false]]) { dm.tool = tool; expect(dm.ctrlSnap).toBe(on); }
});

test('long and short labels carry the ratio and pips, only while selected', () => {
  const dm = setup();
  const d = add(dm, 'long', [{ t: 0, p: 100 }, { t: 600, p: 90 }, { t: 600, p: 125 }]);
  expect(texts(dm, d)).toEqual([]);
  expect(dm.geom(d).filter((p) => p.k === 'rect')).toHaveLength(2);
  dm.sel = d.id;
  const t = texts(dm, d);
  expect(t).toHaveLength(3);
  expect(t.some((x) => x.includes('Risk/Reward 1 : 2.50'))).toBe(true);
  expect(t.filter((x) => x.includes('pips'))).toHaveLength(2);
  dm.deselect();
  expect(texts(dm, d)).toEqual([]);
});

test('pips by market', () => {
  expect(distanceText(0.00245, EURUSD)).toBe('24.5 pips');
  expect(distanceText(0.245, { type: 'FOREX', symbol: 'USDJPY', tick: 0.001 })).toBe('24.5 pips');
  expect(distanceText(2.5, { type: 'FOREX', symbol: 'XAUUSD', tick: 0.01 })).toBe('25.0 pips');
  expect(pipSize({ type: 'CRYPTO', symbol: 'BTCUSDT' })).toBeNull();
  expect(distanceText(5, { type: 'EQ', symbol: 'RELIANCE', tick: 0.05 })).toBe('100 ticks');
});

test('rectangle: border can go; its text stays on, or shows only while selected if asked', () => {
  const dm = setup(), pts = [{ t: 0, p: 100 }, { t: 600, p: 50 }];
  const d = add(dm, 'rect', pts, { text: 'Supply' });
  expect(dm.geom(d)[0].stroke).toBe(true);
  expect(texts(dm, d)).toEqual(['Supply']);
  d.style.textOnSelect = true; expect(texts(dm, d)).toEqual([]);
  dm.sel = d.id; expect(texts(dm, d)).toEqual(['Supply']);
  d.style.border = false; expect(dm.geom(d)[0].stroke).toBe(false);
});

test('an unticked fib level is not drawn', () => {
  const dm = setup(), pts = [{ t: 0, p: 100 }, { t: 600, p: 50 }];
  const all = texts(dm, add(dm, 'fibret', pts)).length;
  const levels = FIB_LEVELS.map((l) => ({ ...l, on: l.v !== 0.236 }));
  const left = texts(dm, { id: 'b', tool: 'fibret', pts, style: { levels } });
  expect(left).toHaveLength(all - 1);
  expect(left.some((x) => x.startsWith('0.236'))).toBe(false);
  expect(TOOLS.fibret.fib).toBe(true);
});

test('double-clicking to place a drawing does not open its settings; double-clicking it later does', () => {
  const hit = (x, y) => ({ x, y }), left = { button: 0 };
  for (const [tool, points] of [['long', [[50, 100]]], ['hline', [[50, 100]]], ['trend', [[50, 100], [150, 60]]], ['rect', [[50, 100], [150, 60]]]]) {
    const dm = setup(); let opened = 0;
    dm.on('edit', () => opened++);
    const press = ([x, y]) => { dm.pointerDown(hit(x, y), left); dm.pointerUp(hit(x, y), left); };
    const last = points.at(-1);
    dm.setTool(tool);
    points.forEach(press);
    press(last);                                   // the second half of the double-click
    expect(dm.dblclick(hit(...last))).toBe(true);  // handled, so the chart's own settings stay closed too
    expect([tool, dm.items.length, opened]).toEqual([tool, 1, 0]);
    press(last); press(last); dm.dblclick(hit(...last));
    expect([tool, opened]).toEqual([tool, 1]);
  }
});

test('a trend line carries its own text along the line, above it, whichever way it was drawn', () => {
  const dm = setup();
  const pts = [{ t: 0, p: 100 }, { t: 600, p: 200 }];             // (0,100) to (100,0): up at 45 degrees
  expect(texts(dm, add(dm, 'trend', pts, { width: 2 }))).toEqual([]);
  for (const p of [pts, [...pts].reverse()]) {
    dm.sel = 'x';
    const [text] = dm.geom({ id: 'x', tool: 'trend', pts: p, style: { width: 2, text: 'Breakout' } }).filter((g) => g.k === 'text');
    expect(text).toMatchObject({ text: 'Breakout', align: 'center', baseline: 'bottom' });
    expect(text.rot).toBeCloseTo(-Math.PI / 4, 6);                // reads left to right, never upside down
    expect(text.x).toBeLessThan(50); expect(text.y).toBeLessThan(50);   // above the middle of the line
  }
});

test('a turned text is clicked where it is drawn', () => {
  const dm = setup();
  const d = add(dm, 'trend', [{ t: 0, p: 100 }, { t: 600, p: 200 }], { width: 2, text: 'Breakout level' });
  expect(texts(dm, d)).toEqual(['Breakout level']);
  expect(dm._hitOne(d, 60, 24)).toBe(true);     // on the slanted words, about 11px off the line
  expect(dm._hitOne(d, 10, 35)).toBe(false);    // where the words would be if they were level
  d.style.text = '';
  expect(dm._hitOne(d, 60, 24)).toBe(false);
});

test('saving a style as default leaves out the text of a line, not of a text tool', () => {
  expect(defaultStyle({ tool: 'trend', style: { color: '#fff', text: 'Mine' } })).toEqual({ color: '#fff' });
  expect(defaultStyle({ tool: 'text', style: { text: 'Mine' } })).toEqual({ text: 'Mine' });
});

test('the text of a trend line can sit above, on or below it, at either end or the middle, in its own look', () => {
  const dm = setup();
  const text = (style, pts = [{ t: 0, p: 100 }, { t: 600, p: 100 }]) => { dm.sel = 'x'; return dm.geom({ id: 'x', tool: 'trend', pts, style: { color: '#111111', width: 2, text: 'Low', ...style } }).find((g) => g.k === 'text'); };
  expect(text({})).toMatchObject({ x: 50, y: 96, align: 'center', baseline: 'bottom', color: '#111111', bold: false, cut: false });
  expect(text({ alignV: 'bottom', alignH: 'left' })).toMatchObject({ x: 0, y: 104, align: 'left', baseline: 'top' });
  expect(text({ alignV: 'middle', alignH: 'right' })).toMatchObject({ x: 100, y: 100, align: 'right', baseline: 'middle', cut: true });
  expect(text({ alignH: 'left' }, [{ t: 600, p: 100 }, { t: 0, p: 100 }]).x).toBe(0);   // left on screen, whichever way it was drawn
  expect(text({ textColor: '#ff0000', bold: true, italic: true, fontSize: 20 })).toMatchObject({ color: '#ff0000', bold: true, italic: true, size: 20 });
});

test('the text of a rectangle keeps inside it and stays in the middle until moved', () => {
  const dm = setup(); dm.sel = 'x';
  const text = (style) => dm.geom({ id: 'x', tool: 'rect', pts: [{ t: 0, p: 200 }, { t: 600, p: 100 }], style: { text: 'OB', ...style } }).find((g) => g.k === 'text');
  expect(text({})).toMatchObject({ x: 50, y: 50, align: 'center', baseline: 'middle' });
  expect(text({ alignV: 'top', alignH: 'right' })).toMatchObject({ x: 94, y: 6, align: 'right', baseline: 'top' });
  expect(text({ alignV: 'bottom', alignH: 'left' })).toMatchObject({ x: 6, y: 94, align: 'left', baseline: 'bottom' });
});

test('drawing or dragging a position reports it once placed; selecting it does not', () => {
  const dm = setup(), placed = []; dm.on('placed', (d) => placed.push(d.pts.map((p) => p.p)));
  const at = (x, y) => ({ x, y, inPlot: true, pane: dm.ch.mainPane });
  dm.setTool('long'); dm.pointerDown(at(30, 100), { button: 0 }); dm.pointerUp(at(30, 100), {});
  expect(placed).toHaveLength(1);
  const [entry, stop, target] = placed[0];
  expect(stop).toBeLessThan(entry); expect(target).toBeGreaterThan(entry);
  const d = dm.items[0], grab = at(30, 200 - stop);
  dm.pointerDown(grab, { button: 0 }); dm.pointerUp(grab, {});
  expect(placed).toHaveLength(1);
  dm.pointerDown(grab, { button: 0 }); dm.pointerMove(at(30, 200 - stop + 15), {}); dm.pointerUp(at(30, 200 - stop + 15), {});
  expect(placed).toHaveLength(2);
  expect(d.pts[1].p).toBeCloseTo(stop - 15, 6);
});

test('a new drawing takes the look last given to its tool, and a saved default until then', () => {
  const dm = setup(), place = (tool) => { dm.setTool(tool); for (const [x, y] of [[50, 100], [150, 60]]) { dm.pointerDown({ x, y }, { button: 0 }); dm.pointerUp({ x, y }, {}); } return dm.items.at(-1); };
  const first = place('trend');
  dm.remember('trend', { color: '#000000', text: 'Mine', qty: 5 });
  expect(dm.lastStyles.trend).toEqual({ color: '#000000' });          // never the words or a size
  dm.remember('trend', { width: 4 });
  expect(place('trend').style).toMatchObject({ color: '#000000', width: 4, text: '' });
  expect(place('rect').style.color).toBe('#ff9800');                  // each tool on its own
  dm.saveDefault({ tool: 'trend', style: { ...first.style, color: '#ff0000', text: 'x' } });
  expect(place('trend').style).toMatchObject({ color: '#ff0000', width: 2, text: '' });
  dm.remember('trend', { color: '#00ff00' });                          // styling again wins over the default
  expect(place('trend').style.color).toBe('#00ff00');
  dm.remember('trend', { color: '#ff9800', width: 2 }, true);          // a whole look hides the default's settings
  dm.styleDefaults.trend.bold = true;
  expect(place('trend').style).toMatchObject({ color: '#ff9800', bold: false });
});

test('new drawings do not share level lists, and undoing a drawing keeps the remembered look', () => {
  const dm = setup();
  dm.remember('fibret', { levels: [{ v: 0.5, c: '#000000' }] });
  const a = dm.newStyle('fibret'); a.levels[0].v = 9;
  expect(dm.newStyle('fibret').levels[0].v).toBe(0.5);
  dm.store.replaceAll([]);
  expect(dm.lastStyles.fibret.levels).toHaveLength(1);
});

test('lines and shapes carry text that stays anchored; blank text leaves nothing to click', () => {
  const dm = setup(), pts = { hline: [{ t: 0, p: 100 }], hray: [{ t: 0, p: 100 }], vline: [{ t: 600, p: 100 }] };
  dm.ch.plotW = 400;
  for (const tool of Object.keys(TOOLS).filter((k) => TOOLS[k].label)) {
    const p = pts[tool] || [{ t: 0, p: 100 }, { t: 600, p: 50 }, { t: 1200, p: 60 }].slice(0, TOOLS[tool].n);
    const d = add(dm, tool, p, { text: 'Zone' });
    expect([tool, texts(dm, d)]).toEqual([tool, ['Zone']]);
    d.style.text = '  ';
    expect([tool, dm.textBounds(d)]).toEqual([tool, []]);
    dm.store.remove(d.id);
  }
  const d = add(dm, 'ray', [{ t: 0, p: 100 }, { t: 600, p: 100 }]);
  dm.setStyle(d, { text: ' \n ' });
  expect(d.style.text).toBe('');
});

test('the floating toolbar steps under the words it would cover, or over them at the bottom', () => {
  const words = [[100, 40, 200, 60]];
  expect(clearSlot(100, 44, 300, 40, [], 0, 500)).toBe(44);
  expect(clearSlot(100, 44, 300, 40, words, 0, 500)).toBe(66);
  expect(clearSlot(100, 44, 300, 40, [[500, 40, 600, 60]], 0, 500)).toBe(44);   // words off to the side
  expect(clearSlot(100, 440, 300, 40, [[100, 450, 200, 470]], 0, 500)).toBe(404);
});
