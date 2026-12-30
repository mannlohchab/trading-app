// Bar Replay engine (pure: no DOM, no network). Unit-tested in tests/terminal/replay-engine.test.js.
//
// - candlePath(): a second-by-second price path inside one candle that reproduces its O, H, L, C exactly: it starts at
//   the open, visits the nearer extreme first (|O-H| < |O-L| -> high then low, else low then high), then the other
//   extreme, and ends at the close. Between those anchors it adds small seeded noise (a Brownian bridge, so the anchors
//   stay exact), rounds to the tick size and never leaves [L, H]. Same candle + same seed -> same path.
// - Stream: the flat list of replay updates (one entry per second: t, o, h, l, c, v, src). Real 1-second klines go in
//   as they are; 1-minute candles are expanded with candlePath(); chart bars with no finer data are expanded the same
//   way (src tells which, so the UI can say so).
// - replayView(): what the chart may show at replay time T: every bar that closed before T plus the bar being formed,
//   aggregated from the stream entries with t <= T only (no look-ahead).
// - advance(): the next stream position for an update interval (tick / 1s / 1m / 5m ... 4h / one chart bar).

export const SRC_REAL = 0, SRC_MIN = 1, SRC_BAR = 2;
export const SRC_LABEL = ['Real 1-second data', 'Seconds simulated from 1-minute candles', 'Simulated inside chart bars (no finer data)'];

/** 32-bit FNV-1a hash of a string (stable seed for a candle). */
export function hashSeed(s) {
  let h = 0x811c9dc5;
  s = String(s);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
/** mulberry32: small deterministic PRNG in [0, 1). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const tickDec = tick => { const s = String(tick); if (s.includes('e-')) return +s.split('e-')[1]; const d = s.split('.')[1]; return d ? d.length : 0; };
export function roundTo(p, tick) { if (!(tick > 0)) return p; return +(Math.round(p / tick) * tick).toFixed(Math.min(12, tickDec(tick) + 2)); }

/** Price path of `n` steps inside one candle. Returns an array: [0] = open, [n-1] = close, contains high and low. */
export function candlePath(o, h, l, c, n = 60, { tick = 0, seed = 1, noise = 0.06 } = {}) {
  n = Math.max(1, Math.floor(n));
  h = Math.max(h, o, c); l = Math.min(l, o, c);                // tolerate inconsistent source candles
  if (n === 1) return [c];
  if (n === 2) return [o, c];
  if (n === 3) return [o, (o === h || c === h) ? l : (o === l || c === l) ? h : (Math.abs(o - h) < Math.abs(o - l) ? h : l), c];   // too short to show both extremes unless O or C is one
  const R = rng(seed);
  const highFirst = Math.abs(o - h) < Math.abs(o - l);
  const e1 = highFirst ? h : l, e2 = highFirst ? l : h;
  // first extreme in the first ~40% of the candle, the second in the last ~45% (never the last step: that is the close)
  const aMax = Math.max(1, Math.floor((n - 2) * 0.4));
  const a = 1 + Math.floor(R() * aMax);
  const bLo = Math.max(a + 1, Math.floor((n - 1) * 0.55));
  const b = Math.min(n - 2, bLo + Math.floor(R() * Math.max(1, n - 1 - bLo)));
  const out = new Array(n);
  const anchors = [[0, o], [a, e1], [b, e2], [n - 1, c]];
  const sigma = (h - l) * noise;
  for (let s = 0; s < anchors.length - 1; s++) {
    const [i0, p0] = anchors[s], [i1, p1] = anchors[s + 1], m = i1 - i0;
    out[i0] = p0;
    if (m <= 1) continue;
    const W = [0];                                              // random walk, then pinned at both ends (Brownian bridge)
    for (let k = 1; k <= m; k++) W.push(W[k - 1] + (R() * 2 - 1) * sigma);
    for (let k = 1; k < m; k++) {
      const base = p0 + (p1 - p0) * k / m, br = W[k] - W[m] * k / m;
      let p = roundTo(base + br, tick);
      if (p > h) p = h; if (p < l) p = l;
      out[i0 + k] = p;
    }
  }
  out[n - 1] = c;
  return out;
}

/** Split a volume over n steps proportionally (whole numbers stay whole and the parts add up exactly). */
export function splitVolume(v, n) {
  const out = new Array(n); v = +v || 0;
  const whole = Number.isInteger(v);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const cum = whole ? Math.round(v * (i + 1) / n) : v * (i + 1) / n;
    out[i] = cum - prev; prev = cum;
  }
  return out;
}

export function emptyStream() { return { t: [], o: [], h: [], l: [], c: [], v: [], src: [] }; }
function push(S, t, o, h, l, c, v, src) { S.t.push(t); S.o.push(o); S.h.push(h); S.l.push(l); S.c.push(c); S.v.push(v); S.src.push(src); }

/** Expand one candle [t, o, h, l, c, v] into `n` entries `step` seconds apart. */
export function expandCandle(row, n, step, { tick = 0, seed = 1, src = SRC_MIN } = {}) {
  const [t, o, h, l, c, v] = row;
  const p = candlePath(o, h, l, c, n, { tick, seed }), vol = splitVolume(v, n);
  const S = emptyStream();
  for (let i = 0; i < n; i++) push(S, t + Math.round(i * step), p[i], p[i], p[i], p[i], vol[i], src);
  return S;
}

/**
 * Build stream entries for the chart bars [k0, k1) of `raw` (arrays time/open/high/low/close/volume, bar k spans
 * [raw.time[k], end(k))) from finer rows: kind 'real1s' (1-second klines, used as they are) or 'min' (1-minute candles,
 * 60 simulated seconds each). Chart bars without any finer row are expanded from the chart bar itself.
 */
export function buildEntries(raw, k0, k1, tfSec, rows, kind, { key = '', tick = 0 } = {}) {
  const S = emptyStream();
  const end = k => Math.min(raw.time[k] + tfSec, k + 1 < raw.time.length ? raw.time[k + 1] : Infinity);
  rows = (rows || []).slice().sort((a, b) => a[0] - b[0]);
  let j = 0;
  for (let k = k0; k < k1 && k < raw.time.length; k++) {
    const a = raw.time[k], e = end(k);
    while (j < rows.length && rows[j][0] < a) j++;
    const j0 = j;
    while (j < rows.length && rows[j][0] < e) j++;
    if (j > j0) {
      for (let q = j0; q < j; q++) {
        const r = rows[q];
        if (kind === 'real1s') push(S, r[0], r[1], r[2], r[3], r[4], r[5] || 0, SRC_REAL);
        else {
          const x = expandCandle(r, 60, 1, { tick, seed: hashSeed(key + ':' + r[0]), src: SRC_MIN });
          for (let i = 0; i < 60; i++) if (x.t[i] < e) push(S, x.t[i], x.o[i], x.h[i], x.l[i], x.c[i], x.v[i], SRC_MIN);
        }
      }
    } else {
      // no finer data for this bar: simulate inside the chart bar itself (one step per minute, 4..1440 steps)
      const span = Math.max(1, (isFinite(e) ? e : a + tfSec) - a);
      const n = Math.max(4, Math.min(1440, Math.round(span / 60)));
      const [o, h, l, c] = [raw.open[k], raw.high[k], raw.low[k], raw.close[k]];
      // The seed is the candle's identity - symbol key + candle time + OHLC - and nothing else: no chart
      // timeframe, no ':bar:' namespace, no step count. The same source candle therefore expands to the
      // same prices whichever chart (5m, 1H, ...) reads it, and two different candles that happen to share
      // a bar start time never reuse one another's path. Only the step count follows the bar's span.
      const x = expandCandle([a, o, h, l, c, raw.volume[k] || 0], n, span / n, { tick, seed: hashSeed(key + ':' + a + ':' + [o, h, l, c].join(':')), src: SRC_BAR });
      for (let i = 0; i < n; i++) push(S, x.t[i], x.o[i], x.h[i], x.l[i], x.c[i], x.v[i], SRC_BAR);
    }
  }
  return S;
}

export function appendStream(S, X) { for (const f of ['t', 'o', 'h', 'l', 'c', 'v', 'src']) for (const x of X[f]) S[f].push(x); return S; }
/** Drop the first `n` entries (memory trim); returns n. */
export function trimStream(S, n) { for (const f of ['t', 'o', 'h', 'l', 'c', 'v', 'src']) S[f].splice(0, n); return n; }

function lastLE(arr, v) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= v) lo = m + 1; else hi = m; } return lo - 1; }
export { lastLE };

/** Aggregate stream entries [i0, i1] into one bar. */
export function aggregate(S, i0, i1, time) {
  let h = -Infinity, l = Infinity, v = 0;
  for (let i = i0; i <= i1; i++) { if (S.h[i] > h) h = S.h[i]; if (S.l[i] < l) l = S.l[i]; v += S.v[i]; }
  return { time, open: S.o[i0], high: h, low: l, close: S.c[i1], volume: v };
}

/**
 * What the replayed chart shows at stream position `pos` (replay time T = S.t[pos]):
 *   cut     index of the last chart bar shown from history (closed before T)
 *   partial the bar being formed, aggregated from stream entries with t <= T (null before the first update)
 * `streamStart` is the start time of the first bar the stream covers. Only data with t <= T is read.
 */
export function replayView(raw, S, pos, streamStart, startCut) {
  if (pos < 0 || !S.t.length) return { cut: startCut, partial: null, T: null };
  const T = S.t[pos];
  const k = lastLE(raw.time, T);
  if (k < 0) return { cut: startCut, partial: null, T };
  if (raw.time[k] < streamStart) return { cut: k, partial: null, T };
  // first stream entry of bar k (entries are sorted; search back from pos, never forward)
  let i0 = pos;
  { let lo = 0, hi = pos; while (lo < hi) { const m = (lo + hi) >> 1; if (S.t[m] < raw.time[k]) lo = m + 1; else hi = m; } i0 = lo; }
  if (i0 > pos) return { cut: k - 1, partial: null, T };
  return { cut: k - 1, partial: aggregate(S, i0, pos, raw.time[k]), T };
}

/** Aggregate a partial bar for another chart of the same symbol from bars (display bars of the replayed chart). */
export function aggregateBars(B, from, T, time) {
  let i0 = -1, h = -Infinity, l = Infinity, v = 0, o = null, c = null;
  for (let i = 0; i < B.time.length; i++) {
    if (B.time[i] < from || B.time[i] > T) continue;
    if (i0 < 0) { i0 = i; o = B.open[i]; }
    if (B.high[i] > h) h = B.high[i]; if (B.low[i] < l) l = B.low[i]; v += B.volume[i] || 0; c = B.close[i];
  }
  return i0 < 0 ? null : { time, open: o, high: h, low: l, close: c, volume: v };
}

/**
 * Next stream position after `pos` for an update interval: 'tick' | '1s' -> next entry; '1m' -> last entry of the next
 * entry's minute; 'bar' -> last entry of the next entry's chart bar; { sec, bucketOf } -> last entry of the next entry's
 * candle of that length, on the market's candle grid (bucketOf(t) = start of the candle holding t). A step taken from
 * inside a candle therefore completes it. Returns -1 when the stream has no next entry, and `needMore: true` when the
 * unit may continue past the loaded data (load more before stepping).
 */
export function advance(S, pos, interval, raw, loadedTo) {
  const j = pos + 1, n = S.t.length;
  if (j >= n) return { pos: -1, needMore: true };
  if (interval === 'tick' || interval === '1s') return { pos: j, needMore: false };
  let q = j, unitEnd;
  if (typeof interval === 'object') {
    const start = interval.bucketOf(S.t[j]);
    unitEnd = start + interval.sec;
    while (q + 1 < n && interval.bucketOf(S.t[q + 1]) === start) q++;
  } else {
    if (interval === '1m') unitEnd = Math.floor(S.t[j] / 60) * 60 + 60;
    else { const k = lastLE(raw.time, S.t[j]); unitEnd = k + 1 < raw.time.length ? raw.time[k + 1] : Infinity; }
    while (q + 1 < n && S.t[q + 1] < unitEnd) q++;
  }
  return { pos: q, needMore: q + 1 >= n && unitEnd > loadedTo };
}

/** Fixed update intervals (candle lengths); `tf` names the candle grid. */
const STEPS = [
  { id: '1m', sec: 60, tf: '1m', label: '1 minute', short: '1m' },
  { id: '5m', sec: 300, tf: '5m', label: '5 minutes', short: '5m' },
  { id: '15m', sec: 900, tf: '15m', label: '15 minutes', short: '15m' },
  { id: '1h', sec: 3600, tf: '1H', label: '1 hour', short: '1H' },
  { id: '4h', sec: 14400, tf: '4H', label: '4 hours', short: '4H' },
];
const stepOf = id => STEPS.find(s => s.id === id);
/** The id that means "one chart bar": the fixed interval of that length, else 'bar'. */
const barId = tfSec => STEPS.find(s => s.sec === tfSec)?.id || 'bar';
/** Short name of an update interval for the toolbar; null for the chart's own timeframe ('bar'). */
export function intervalShort(id) { return id === 'tick' ? '1T' : id === '1s' ? '1s' : stepOf(id)?.short || null; }

/** Update intervals for a chart timeframe (seconds) and stream source, shortest first. A null label is the chart timeframe. */
export function intervalsFor(tfSec, src) {
  const tick = { id: 'tick', label: '1 tick' };
  if (src === SRC_BAR) return [tick, { id: 'bar', label: null }];   // no finer data to cut into candles
  const steps = STEPS.map(({ id, label, sec }) => ({ id, label, sec }));
  if (barId(tfSec) === 'bar') steps.push({ id: 'bar', label: null, sec: tfSec });
  return [tick, { id: '1s', label: '1 second' }, ...steps.sort((a, b) => a.sec - b.sec).map(({ id, label }) => ({ id, label }))];
}
/** Auto-selected interval: a 5-minute (or shorter) bar forms second by second, up to 4 hours minute by minute, else bar by bar. */
export function autoInterval(tfSec, src) { if (src === SRC_BAR) return tfSec <= 3600 ? 'tick' : 'bar'; return tfSec <= 300 ? '1s' : tfSec <= 14400 ? '1m' : 'bar'; }
/** The interval in effect: the automatic one, else the user's choice, else (not offered on this chart) one chart bar. */
export function resolveInterval(tfSec, src, auto, choice) {
  const ids = intervalsFor(tfSec, src).map(x => x.id);
  const own = ids.includes(barId(tfSec)) ? barId(tfSec) : 'bar';
  const id = auto ? autoInterval(tfSec, src) : choice;
  return id !== 'bar' && ids.includes(id) ? id : own;
}
/** What advance() steps by: the id itself, 'bar' for the chart's own length, else the candle grid to follow. */
export function stepUnit(id, tfSec) {
  const s = stepOf(id);
  if (!s) return id;
  if (s.sec === tfSec) return 'bar';
  return id === '1m' ? id : { sec: s.sec, tf: s.tf };
}

/** TradingView speeds: Nx = N updates per real second; below 1x one update every 1/N seconds (0.3x = every 3 s, 0.2x = 5 s). */
export const SPEEDS = [
  { x: 10, ms: 100, label: '10 upd per 1 sec' }, { x: 7, ms: 1000 / 7, label: '7 upd per 1 sec' }, { x: 5, ms: 200, label: '5 upd per 1 sec' },
  { x: 3, ms: 1000 / 3, label: '3 upd per 1 sec' }, { x: 1, ms: 1000, label: '1 upd per 1 sec' }, { x: 0.5, ms: 2000, label: '1 upd per 2 sec' },
  { x: 0.3, ms: 3000, label: '1 upd per 3 sec' }, { x: 0.2, ms: 5000, label: '1 upd per 5 sec' }, { x: 0.1, ms: 10000, label: '1 upd per 10 sec' },
];
export const speedMs = x => (SPEEDS.find(s => s.x === x) || SPEEDS[4]).ms;
