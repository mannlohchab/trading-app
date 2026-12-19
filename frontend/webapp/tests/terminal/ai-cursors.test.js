// Cursors drawing the assistant's marks (public/terminal/js/drawings/ai-cursors.js), through the drawing
// manager as the chart uses it: marks wait hidden for their cursor, grow while dragged, labels fade in after.
import { describe, test, expect, beforeEach } from 'bun:test';

let T = 0;
globalThis.performance = { now: () => T };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};

const { DrawingManager } = await import('../../public/terminal/js/drawings/manager.js');
const { DrawingStore } = await import('../../public/terminal/js/drawings/manager.js');

/** A chart 1000 px wide, one bar per 10 px, one price unit per px going up from 500. */
function fakeChart() {
  return {
    plotX0: 0, plotW: 1000, W: 1070, mainPane: { top: 0, height: 500 },
    meta: { instrument: { key: 'FX:EURUSD' }, tf: '1m' },
    invalidations: 0,
    invalidate() { this.invalidations++; },
    timeToIndex: (t) => t / 60,
    xOf: (i) => i * 10,
    yOf: (_p, price) => 500 - price,
  };
}

const mark = (id, tool, pts, color = '#26a69a', text) => ({ id, tool, symbol: 'FX:EURUSD', pts, style: { color, width: 2, ...(text ? { text } : {}) } });
const at = (bar, price) => ({ t: bar * 60, p: price });

let store, m;
beforeEach(() => {
  T = 1000;
  store = new DrawingStore();
  m = new DrawingManager(fakeChart(), store);
});
const tick = (to) => { T = to; m.anim.frame(); };

describe('assistant cursors', () => {
  test('a mark waits hidden for its cursor, then shows', () => {
    store.add(mark('ai-tl-1', 'trend', [at(10, 100), at(50, 200)]));
    m.animate([{ id: 'ai-tl-1', label: 'Trendline' }]);
    tick(1000);
    expect(m.visibleItems.map((d) => d.id)).toEqual([]);
    tick(1000 + 200 + 40 + 1);   // flown in and pressed
    expect(m.visibleItems.map((d) => d.id)).toEqual(['ai-tl-1']);
  });

  test('a trendline grows from its first point while dragged, and is whole after', () => {
    store.add(mark('ai-tl-1', 'trend', [at(10, 100), at(50, 200)]));
    m.animate([{ id: 'ai-tl-1', label: 'Trendline' }]);
    tick(1000 + 240 + 115);   // half way through the drag
    const [line] = m.geom(store.list[0]);
    expect(line.a).toEqual([100, 400]);
    expect(line.b[0]).toBeGreaterThan(100);
    expect(line.b[0]).toBeLessThan(500);
    tick(1000 + 240 + 230 + 1);
    expect(m.geom(store.list[0])[0].b).toEqual([500, 300]);
  });

  test('labels fade in only once the mark is drawn', () => {
    store.add(mark('ai-nt-1', 'callout', [at(10, 100), at(30, 150)], '#bf5af2', 'Entry here'));
    m.animate([{ id: 'ai-nt-1', label: 'Note' }]);
    tick(1000 + 300);
    expect(m.anim.labelAlpha('ai-nt-1')).toBe(0);
    tick(1000 + 470 + 140);
    expect(m.anim.labelAlpha('ai-nt-1')).toBeCloseTo(0.5, 1);
    tick(1000 + 470 + 280);
    expect(m.anim.labelAlpha('ai-nt-1')).toBe(1);
  });

  test('a horizontal line is swept across the chart behind the cursor', () => {
    store.add(mark('ai-sr-1', 'hline', [at(10, 100)], '#ef5350'));
    m.animate([{ id: 'ai-sr-1', label: 'Resistance' }]);
    tick(1000 + 240 + 115);
    const cut = m.anim.clip(store.list[0]);
    expect(cut.x0).toBe(14);
    expect(cut.x1).toBeGreaterThan(14);
    expect(cut.x1).toBeLessThan(986);
    tick(1000 + 471);
    expect(m.anim.clip(store.list[0])).toBeNull();
  });

  test('marks are shared among at most three cursors, which work at once', () => {
    for (let i = 0; i < 7; i++) store.add(mark(`ai-lv-${i}`, 'hray', [at(5 + i, 50 + i * 60)], '#22d3ee'));
    m.animate(store.list.map((d) => ({ id: d.id, label: 'Level' })));
    expect(m.anim.cursors.length).toBe(3);
    expect(m.anim.cursors.map((c) => c.marks.length).sort()).toEqual([2, 2, 3]);
    // Three marks at a time: after the first stroke of every cursor, three are on the chart.
    tick(1000 + 2 * 90 + 240 + 1);
    expect(m.visibleItems.length).toBe(3);
    // Done in about three strokes, not seven.
    tick(1000 + 2 * 90 + 3 * 500);
    expect(m.visibleItems.length).toBe(7);
  });

  test('the user\'s own drawings are never held back', () => {
    store.add(mark('mine', 'trend', [at(1, 10), at(5, 20)], '#2962ff'));
    store.add(mark('ai-tl-1', 'trend', [at(10, 100), at(50, 200)]));
    m.animate([{ id: 'ai-tl-1', label: 'Trendline' }]);
    tick(1000);
    expect(m.visibleItems.map((d) => d.id)).toEqual(['mine']);
  });

  test('removing a mark mid-way stops the cursors and shows the rest as they are', () => {
    store.add(mark('ai-tl-1', 'trend', [at(10, 100), at(50, 200)]));
    store.add(mark('ai-tl-2', 'trend', [at(60, 100), at(80, 200)]));
    m.animate([{ id: 'ai-tl-1', label: 'Trendline' }, { id: 'ai-tl-2', label: 'Trendline' }]);
    tick(1050);
    store.remove('ai-tl-1');
    tick(1060);
    expect(m.anim.active).toBe(false);
    expect(m.visibleItems.map((d) => d.id)).toEqual(['ai-tl-2']);
  });

  test('switching the chart to another pair stops the cursors', () => {
    store.add(mark('ai-tl-1', 'trend', [at(10, 100), at(50, 200)]));
    m.animate([{ id: 'ai-tl-1', label: 'Trendline' }]);
    m.ch.meta.instrument = { key: 'FX:GBPUSD' };
    tick(1010);
    expect(m.anim.active).toBe(false);
  });
});
