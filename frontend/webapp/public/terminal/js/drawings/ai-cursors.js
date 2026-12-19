// Cursors that draw the assistant's marks. When the AI puts drawings on the chart, up to three glowing
// cursors fly in from the right (where the chat is), each with a pill naming the mark it is drawing, and
// draw them one after another: travel to the first point, press (a ring pulses), drag while the mark
// grows behind the cursor, release (another ring), then the mark's labels fade in. Fast cursors leave a
// short trail of fading copies.
//
// Everything here is drawing only: the marks are already in the store with their final points (saved,
// undoable). A mark waiting for its cursor is hidden, one being drawn is grown or clipped at render time.
// Positions are worked out from time and price each frame, so panning or zooming mid-animation is fine.
import { TOOLS } from './tools.js';
import { clamp, hexA } from '../core/util.js';

const MOVE = 200;          // ms to fly to a mark's first point
const PRESS = 40;          // ms held at the first point before dragging
const DRAG = 230;          // ms to drag the mark out
const RELEASE = 30;        // ms held at the end before moving on
const TAP = 110;           // ms for a one-click mark (text)
const FADE = 280;          // ms for a finished mark's labels to fade in
const RING = 420;          // ms a click ring lasts
const STAGGER = 90;        // ms between cursors setting off
const EXIT = 380;          // ms for a cursor to fade out after its last mark
const TRAIL = [[14, 0.4], [28, 0.24], [42, 0.12]];   // ghost copies: [ms behind, opacity]
const MAX_CURSORS = 3;
const FONT = '-apple-system, BlinkMacSystemFont, Trebuchet MS, Roboto, sans-serif';

const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);   // in-out cubic
const easeOut = (u) => 1 - Math.pow(1 - u, 3);
const lerp = (a, b, u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Dark text on light marks (cyan, green), white on dark ones. */
function inkOn(color) {
  const m = String(color).match(/[\d.]+/g);
  let r, g, b;
  if (String(color).startsWith('rgb') && m) [r, g, b] = m.map(Number);
  else {
    let h = String(color).replace('#', '');
    if (h.length === 3) h = h.split('').map((x) => x + x).join('');
    const n = parseInt(h.slice(0, 6), 16);
    r = (n >> 16) & 255; g = (n >> 8) & 255; b = n & 255;
  }
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#0b0e14' : '#ffffff';
}

export class DrawingAnimator {
  constructor(manager) {
    this.m = manager;
    this.ch = manager.ch;
    this.marks = new Map();   // drawing id -> { cursor, down, up, done, label }
    this.cursors = [];        // { marks: [id], start, end, entry: k }
    this.t = 0;
    this.key = null;
    this._raf = 0;
  }

  get active() { return this.marks.size > 0; }

  /** Draws `items` ({ id, label }) with cursors. Marks not in the chart's store are skipped. */
  play(items) {
    this.clear();
    if (reducedMotion()) return;
    const byId = new Map(this.m.items.map((d) => [d.id, d]));
    const list = items.map((x) => ({ ...x, d: byId.get(x.id) })).filter((x) => x.d && TOOLS[x.d.tool]);
    if (!list.length) return;

    // Share the marks out top to bottom, so cursors seldom cross; each goes left to right through its own.
    const plans = list.map((x) => ({ ...x, plan: this._plan(x.d) })).filter((x) => x.plan);
    plans.sort((a, b) => a.plan.S[1] - b.plan.S[1]);
    const k = Math.min(MAX_CURSORS, plans.length);
    const t0 = now();
    this.key = this.m.key;
    for (let i = 0; i < k; i++) {
      const mine = plans.slice(Math.round((i * plans.length) / k), Math.round(((i + 1) * plans.length) / k)).sort((a, b) => a.plan.S[0] - b.plan.S[0]);
      const cursor = { marks: [], start: t0 + i * STAGGER, end: 0, slot: (i + 1) / (k + 1) };
      let t = cursor.start;
      for (const x of mine) {
        const tap = TOOLS[x.d.tool].n === 1 && !this._sweeps(x.d);
        const down = t + MOVE + (tap ? 0 : PRESS);
        const up = down + (tap ? TAP : DRAG);
        this.marks.set(x.id, { cursor, start: t, down, up, tap, label: x.label || TOOLS[x.d.tool].name, color: x.d.style?.color || '#2962ff' });
        cursor.marks.push(x.id);
        t = up + RELEASE;
      }
      cursor.end = t;
      this.cursors.push(cursor);
    }
    this._tick();
  }

  /** Stops at once: every mark shows as it is. */
  clear() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    const had = this.marks.size > 0;
    this.marks.clear();
    this.cursors = [];
    if (had) this.ch.invalidate();
  }

  _tick() {
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this.ch.invalidate();
      const last = Math.max(0, ...this.cursors.map((c) => c.end + EXIT), ...[...this.marks.values()].map((x) => x.up + Math.max(FADE, RING)));
      if (now() < last) this._tick();
      else this.clear();
    });
  }

  /** Called as the chart renders; the time every mark and cursor is drawn at this frame. */
  frame() {
    if (!this.active) return;
    this.t = now();
    // The chart moved to another pair, or a mark was removed (undo, "remove what you drew"): stop.
    if (this.m.key !== this.key || [...this.marks.keys()].some((id) => !this.m.store.list.some((d) => d.id === id))) this.clear();
  }

  // ---------- what the drawing manager asks

  /** Waiting for its cursor: not drawn, not hit. */
  hides(id) { const x = this.marks.get(id); return !!x && this.t < x.down; }

  /** How far the mark is dragged out, 0..1; 1 when it is not animating. */
  _progress(x) { return x.tap ? 1 : clamp((this.t - x.down) / (x.up - x.down), 0, 1); }

  /** Opacity of a mark's labels (text, price on the axis): they fade in once it is drawn. */
  labelAlpha(id) { const x = this.marks.get(id); return x ? clamp((this.t - x.up) / FADE, 0, 1) : 1; }

  /** The mark's pixel points as the cursor has dragged them so far: the later points grow out of the first. */
  shape(d, P) {
    const x = this.marks.get(d.id);
    if (!x || x.tap || this._sweeps(d) || P.length < 2) return P;
    const u = easeOut(this._progress(x));
    if (u >= 1) return P;
    return P.map((p, k) => (k ? lerp(P[0], p, u) : p));
  }

  /** Extra clipping for a mark being drawn: lines that run to the chart's edge are revealed up to the cursor. */
  clip(d) {
    const x = this.marks.get(d.id);
    if (!x || x.tap || this._progress(x) >= 1) return null;
    const T = TOOLS[d.tool];
    const unbounded = this._sweeps(d) || d.tool === 'ray' || d.tool === 'extended' || (T.lineLike && (d.style?.extendL || d.style?.extendR));
    if (!unbounded) return null;
    const plan = this._plan(d);
    if (!plan) return null;
    const c = this._dragPoint(x, plan, d);
    if (d.tool === 'vline') return { x0: -1e6, x1: 1e6, y0: Math.min(plan.S[1], c[1]), y1: Math.max(plan.S[1], c[1]) };
    return { x0: Math.min(plan.S[0], c[0]), x1: Math.max(plan.S[0], c[0]), y0: -1e6, y1: 1e6 };
  }

  // ---------- geometry of a cursor's stroke

  /** Marks with one point that still get a stroke: horizontal and vertical lines, swept across the chart. */
  _sweeps(d) { return d.tool === 'hline' || d.tool === 'hray' || d.tool === 'vline'; }

  /** Where the cursor presses (S) and lets go (E) for a mark, in pixels, as the chart is now. */
  _plan(d) {
    const ch = this.ch, m = this.m;
    if (!d.pts?.length) return null;
    const P = d.pts.map((p) => m.toPx(p));
    if (P.some(([x, y]) => !isFinite(x) || !isFinite(y))) return null;
    const X0 = ch.plotX0, X1 = ch.plotX0 + ch.plotW, Yb = ch.mainPane.top + ch.mainPane.height;
    const inX = (x) => clamp(x, X0 + 14, X1 - 14);
    switch (d.tool) {
      case 'hline': return { S: [X0 + 14, P[0][1]], E: [X1 - 14, P[0][1]] };
      case 'hray': return { S: [inX(P[0][0]), P[0][1]], E: [X1 - 14, P[0][1]] };
      case 'vline': return { S: [P[0][0], ch.mainPane.top + 14], E: [P[0][0], Yb - 14] };
    }
    if (P.length === 1) return { S: P[0], E: P[0] };
    // A position is dragged out to its target corner; other marks to their second point.
    return { S: P[0], E: TOOLS[d.tool].position ? P[2] ?? P[1] : P[1] };
  }

  /** The cursor's tip while dragging `x` out. */
  _dragPoint(x, plan, d) {
    if (x.tap) return plan.S;
    const u = this._progress(x);
    return lerp(plan.S, plan.E, this._sweeps(d) ? ease(u) : easeOut(u));
  }

  /** Where the cursor is at time t, its colour and the label on its pill; null before it sets off. */
  _cursorAt(cursor, t) {
    const ch = this.ch;
    const entry = [ch.plotX0 + ch.plotW + 40, ch.mainPane.top + ch.mainPane.height * cursor.slot];
    const items = this.m.items;
    let prev = entry, alpha = 1;
    for (const id of cursor.marks) {
      const x = this.marks.get(id), d = items.find((it) => it.id === id);
      const plan = d && this._plan(d);
      if (!x || !plan) continue;
      if (t < x.start) return null;
      const fly = Math.min(1, (t - x.start) / MOVE);
      if (t < x.down) {
        if (prev === entry) alpha = clamp(fly * 2, 0, 1);
        return { p: lerp(prev, plan.S, ease(fly)), color: x.color, label: x.label, alpha };
      }
      if (t < x.up + RELEASE || id === cursor.marks[cursor.marks.length - 1]) {
        const p = t < x.up ? this._dragPoint(x, plan, d) : plan.E;
        if (t < cursor.end) return { p, color: x.color, label: x.label, alpha: 1 };
        const out = clamp((t - cursor.end) / EXIT, 0, 1);
        return out >= 1 ? null : { p: [p[0] + 10 * out, p[1] + 6 * out], color: x.color, label: x.label, alpha: 1 - out };
      }
      prev = plan.E;
    }
    return null;
  }

  // ---------- drawing the cursors (top layer, above the marks)

  renderTop(c) {
    if (!this.active) return;
    const ch = this.ch, t = this.t || now();
    c.save();
    c.beginPath(); c.rect(ch.plotX0, 0, ch.plotW + 60, ch.mainPane.top + ch.mainPane.height); c.clip();
    // Click rings where a cursor pressed and let go.
    const items = this.m.items;
    for (const [id, x] of this.marks) {
      const d = items.find((it) => it.id === id), plan = d && this._plan(d);
      if (!plan) continue;
      for (const [at, p] of x.tap ? [[x.down, plan.S]] : [[x.down, plan.S], [x.up, plan.E]]) {
        const u = (t - at) / RING;
        if (u < 0 || u > 1) continue;
        c.globalAlpha = 0.9 * (1 - u);
        c.strokeStyle = x.color; c.lineWidth = 1.6;
        c.beginPath(); c.arc(p[0], p[1], 4 + 13 * easeOut(u), 0, Math.PI * 2); c.stroke();
      }
    }
    for (const cursor of this.cursors) {
      const cur = this._cursorAt(cursor, t);
      if (!cur) continue;
      // The trail: where this cursor was a moment ago, fainter the older; only while it moves fast.
      for (const [back, a] of [...TRAIL].reverse()) {
        const g = this._cursorAt(cursor, t - back);
        if (g && Math.hypot(g.p[0] - cur.p[0], g.p[1] - cur.p[1]) > 6) this._drawCursor(c, g.p, cur.color, cur.label, a * cur.alpha);
      }
      this._drawCursor(c, cur.p, cur.color, cur.label, cur.alpha);
    }
    c.restore();
  }

  _drawCursor(c, [x, y], color, label, alpha) {
    if (alpha <= 0.01) return;
    c.save();
    c.globalAlpha = alpha;
    c.translate(Math.round(x), Math.round(y));
    // The arrow: white with a glow in the mark's colour, its tip on the point.
    c.beginPath();
    c.moveTo(0, 0); c.lineTo(0, 16); c.lineTo(4.2, 12.2); c.lineTo(7.2, 18.6); c.lineTo(9.8, 17.4); c.lineTo(6.9, 11.2); c.lineTo(12, 11.2); c.closePath();
    c.shadowColor = color; c.shadowBlur = 12;
    c.fillStyle = '#ffffff'; c.fill();
    c.shadowBlur = 0;
    c.lineWidth = 1.1; c.strokeStyle = 'rgba(10,12,18,0.75)'; c.stroke();
    // The pill: what it is drawing.
    c.font = `600 11px ${FONT}`;
    const w = Math.ceil(c.measureText(label).width) + 16, h = 19;
    let px = 12, py = 17;
    if (x + px + w > this.ch.W - 4) px = -w - 4;   // near the right edge the pill goes on the cursor's left
    c.shadowColor = color; c.shadowBlur = 16;
    c.fillStyle = color;
    roundRect(c, px, py, w, h, h / 2); c.fill();
    c.shadowBlur = 0;
    c.strokeStyle = hexA('#ffffff', 0.45); c.lineWidth = 1;
    roundRect(c, px + 0.5, py + 0.5, w - 1, h - 1, (h - 1) / 2); c.stroke();
    c.fillStyle = inkOn(color); c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText(label, px + 8, py + h / 2 + 0.5);
    c.restore();
  }
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.arcTo(x + w, y, x + w, y + r, r);
  c.lineTo(x + w, y + h - r); c.arcTo(x + w, y + h, x + w - r, y + h, r);
  c.lineTo(x + r, y + h); c.arcTo(x, y + h, x, y + h - r, r);
  c.lineTo(x, y + r); c.arcTo(x, y, x + r, y, r);
  c.closePath();
}
