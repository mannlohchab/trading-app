// Unit tests for public/terminal/js/app/replay-engine.js (pure: no DOM, no network).
// Run with: bun run test:terminal   (bun test tests/terminal)
import { test, expect } from 'bun:test';
import {
  candlePath, buildEntries, replayView, advance, hashSeed, emptyStream,
  intervalsFor, resolveInterval, stepUnit, intervalShort,
  SRC_MIN, SRC_BAR,
} from '../../public/terminal/js/app/replay-engine.js';
import { bucket } from '../../public/terminal/js/app/feed.js';

const T0 = 1_700_000_040;                       // minute-aligned unix seconds

/** {time,open,high,low,close,volume} arrays from [t,o,h,l,c,v] rows. */
function toRaw(rows) {
  const raw = { time: [], open: [], high: [], low: [], close: [], volume: [] };
  for (const [t, o, h, l, c, v] of rows) {
    raw.time.push(t); raw.open.push(o); raw.high.push(h); raw.low.push(l); raw.close.push(c); raw.volume.push(v ?? 0);
  }
  return raw;
}

/** One entry per second from T0: flat at 100, a spike to 200 at +179 s, 999 from +240 s on. */
function flatStream(n = 300) {
  const S = emptyStream();
  for (let i = 0; i < n; i++) {
    const p = i === 179 ? 200 : i >= 240 ? 999 : 100;
    S.t.push(T0 + i); S.o.push(p); S.h.push(p); S.l.push(p); S.c.push(p); S.v.push(1); S.src.push(SRC_MIN);
  }
  return S;
}

const VIEW_RAW = toRaw([
  [T0, 100, 105, 99, 104, 10],
  [T0 + 60, 104, 106, 103, 105, 10],
  [T0 + 120, 105, 200, 104, 106, 10],
  [T0 + 180, 106, 108, 105, 107, 10],
]);

// ---------------------------------------------------------------- candlePath

test('candlePath passes through O/H/L/C and never leaves the range', () => {
  const p = candlePath(100, 110, 90, 105, 12, { tick: 0.01, seed: 7, noise: 0 });
  expect(p).toHaveLength(12);
  expect(p[0]).toBe(100);                                  // starts at the open
  expect(p[11]).toBe(105);                                 // ends at the close
  expect(Math.min(...p)).toBe(90);                         // visits the low
  expect(Math.max(...p)).toBe(110);                        // visits the high
  for (const x of p) { expect(x).toBeGreaterThanOrEqual(90); expect(x).toBeLessThanOrEqual(110); }
  // |O-H| == |O-L| is not "high first" -> the low comes before the high
  expect(p.indexOf(90)).toBeLessThan(p.indexOf(110));
  // the nearer extreme first: the high is only 5 from the open while the low is 20 away
  const up = candlePath(100, 105, 80, 90, 12, { tick: 0.01, seed: 7, noise: 0 });
  expect(up.indexOf(105)).toBeLessThan(up.indexOf(80));
});

test('candlePath is deterministic per seed and differs between seeds', () => {
  const a = candlePath(100, 110, 90, 105, 20, { tick: 0.01, seed: 42 });
  const b = candlePath(100, 110, 90, 105, 20, { tick: 0.01, seed: 42 });
  const c = candlePath(100, 110, 90, 105, 20, { tick: 0.01, seed: 43 });
  expect(a).toEqual(b);
  expect(a).not.toEqual(c);
  expect(a[0]).toBe(100);
  expect(a[19]).toBe(105);
});

test('candlePath edge cases: 1..3 steps and an inconsistent source candle', () => {
  expect(candlePath(100, 110, 90, 105, 1)).toEqual([105]);
  expect(candlePath(100, 110, 90, 105, 2)).toEqual([100, 105]);
  expect(candlePath(100, 110, 90, 105, 3)).toEqual([100, 90, 105]);   // low is nearer the open than the high
  // a candle whose low sits above its close is repaired to O=100 H=100 L=96 C=96
  const p = candlePath(100, 95, 98, 96, 6, { noise: 0 });
  expect(p[0]).toBe(100);
  expect(p[5]).toBe(96);
  expect(Math.max(...p)).toBe(100);
  expect(Math.min(...p)).toBe(96);
});

// ---------------------------------------------------------------- replayView

test('replayView exposes only bars closed before T plus the bar being formed', () => {
  const S = flatStream();
  for (let pos = 0; pos < S.t.length; pos++) {
    const v = replayView(VIEW_RAW, S, pos, T0, -1);
    const T = S.t[pos];
    expect(v.T).toBe(T);
    if (v.cut >= 0) expect(VIEW_RAW.time[v.cut]).toBeLessThan(T);      // every closed bar ended before T
    expect(v.partial.time).toBe(VIEW_RAW.time[v.cut + 1]);             // the partial bar is the next one
    expect(v.partial.high).toBeLessThanOrEqual(Math.max(...S.h.slice(0, pos + 1)));  // nothing after T is read
  }
  // T = T0+100: bar 0 is closed, bar 1 is being formed from entries T0+60..T0+100 (41 of them)
  const early = replayView(VIEW_RAW, S, 100, T0, -1);
  expect(early.cut).toBe(0);
  expect(early.partial).toEqual({ time: T0 + 60, open: 100, high: 100, low: 100, close: 100, volume: 41 });
  // the spike at +179 s belongs to bar 2 and is invisible one second earlier
  expect(replayView(VIEW_RAW, S, 178, T0, -1).partial.high).toBe(100);
  const spike = replayView(VIEW_RAW, S, 179, T0, -1);
  expect(spike.cut).toBe(1);
  expect(spike.partial.high).toBe(200);
  // the 999s start at +240 s: bar 3 must not show them before their time
  const before = replayView(VIEW_RAW, S, 239, T0, -1);
  expect(before.cut).toBe(2);
  expect(before.partial.high).toBe(100);
  const at = replayView(VIEW_RAW, S, 240, T0, -1);
  expect(at.cut).toBe(2);
  expect(at.partial.high).toBe(999);
});

test('replayView: no data yet, and history before the stream starts', () => {
  const S = flatStream();
  expect(replayView(VIEW_RAW, emptyStream(), -1, T0, 7)).toEqual({ cut: 7, partial: null, T: null });
  expect(replayView(VIEW_RAW, S, -1, T0, 7)).toEqual({ cut: 7, partial: null, T: null });
  // T is before streamStart: show everything the chart already has, form nothing
  expect(replayView(VIEW_RAW, S, 30, T0 + 120, -1)).toEqual({ cut: 0, partial: null, T: T0 + 30 });
});

// ---------------------------------------------------------------- advance

function stepStream() {
  const S = emptyStream();
  for (let i = 0; i < 30; i++) { S.t.push(T0 + i * 10); S.o.push(1); S.h.push(1); S.l.push(1); S.c.push(1); S.v.push(0); S.src.push(SRC_MIN); }
  return S;
}
const STEP_RAW = toRaw([[T0, 1, 1, 1, 1, 0], [T0 + 180, 1, 1, 1, 1, 0], [T0 + 360, 1, 1, 1, 1, 0]]);

test('advance steps one entry for tick/1s and the whole unit for 1m and bar', () => {
  const S = stepStream();
  expect(advance(S, 0, '1s', STEP_RAW, T0 + 1000)).toEqual({ pos: 1, needMore: false });
  expect(advance(S, 0, 'tick', STEP_RAW, T0 + 1000)).toEqual({ pos: 1, needMore: false });
  // '1m': last entry of the minute the next entry falls in (entries run T0+0..T0+290, 10 s apart)
  expect(advance(S, 0, '1m', STEP_RAW, T0 + 1000)).toEqual({ pos: 5, needMore: false });    // next entry T0+10 -> minute ends T0+60
  expect(advance(S, 5, '1m', STEP_RAW, T0 + 1000)).toEqual({ pos: 11, needMore: false });   // T0+60..T0+110
  // 'bar': last entry of the chart bar (3-minute bars here) the next entry falls in
  expect(advance(S, 0, 'bar', STEP_RAW, T0 + 1000)).toEqual({ pos: 17, needMore: false });  // bar ends T0+180
  expect(advance(S, 17, 'bar', STEP_RAW, T0 + 1000)).toEqual({ pos: 29, needMore: false }); // bar ends T0+360
});

test('advance reports needMore when the unit runs past the loaded data', () => {
  const S = stepStream();
  expect(advance(S, 28, '1m', STEP_RAW, T0 + 250)).toEqual({ pos: 29, needMore: true });    // the minute ends at T0+300 > loadedTo
  expect(advance(S, 28, '1m', STEP_RAW, T0 + 400)).toEqual({ pos: 29, needMore: false });
  expect(advance(S, 29, '1m', STEP_RAW, T0 + 400)).toEqual({ pos: -1, needMore: true });    // nothing after the last entry
  expect(advance(S, 29, '1s', STEP_RAW, T0 + 400)).toEqual({ pos: -1, needMore: true });
});

// ---------------------------------------------------------------- buildEntries

/** 12 one-minute candles: T0 .. T0+11 min. */
const MIN_ROWS = Array.from({ length: 12 }, (_, i) => [T0 + i * 60, 100 + i, 101.5 + i, 99.5 + i, 101 + i, 10 + i]);
const M5_RAW = toRaw([
  [T0, 100, 106, 99, 105, 60],
  [T0 + 300, 105, 111, 104, 110, 65],
  [T0 + 600, 110, 116, 109, 115, 30],
]);
const H1_RAW = toRaw([[T0, 100, 126, 99, 115, 195]]);

test('buildEntries: the same 1m rows give identical prices on a 5m and a 1H chart', () => {
  const m5 = buildEntries(M5_RAW, 0, 3, 300, MIN_ROWS, 'min', { key: 'NSE:TEST', tick: 0.01 });
  const h1 = buildEntries(H1_RAW, 0, 1, 3600, MIN_ROWS, 'min', { key: 'NSE:TEST', tick: 0.01 });
  expect(m5.t).toHaveLength(12 * 60);
  expect(m5.t[0]).toBe(T0);
  expect(m5.t[m5.t.length - 1]).toBe(T0 + 719);              // 12 minutes of 60 simulated seconds
  expect(m5.t).toEqual(h1.t);
  expect(m5.o).toEqual(h1.o);
  expect(m5.h).toEqual(h1.h);
  expect(m5.l).toEqual(h1.l);
  expect(m5.c).toEqual(h1.c);
  expect(m5.v).toEqual(h1.v);
  expect(m5.src.every(s => s === SRC_MIN)).toBe(true);
  // same bars, same rows, only the tfSec argument differs
  const wide = buildEntries(M5_RAW, 0, 3, 3600, MIN_ROWS, 'min', { key: 'NSE:TEST', tick: 0.01 });
  expect(wide.t).toEqual(m5.t);
  expect(wide.c).toEqual(m5.c);
  expect(wide.h).toEqual(m5.h);
});

test('buildEntries: identical chart bars give identical prices for any tfSec that fits them', () => {
  const rows = [];
  // only the first two bars: a bar with no successor takes its span from tfSec (a chart's last bar is
  // as long as its timeframe), so it is the one place where the path legitimately follows tfSec.
  const a = buildEntries(M5_RAW, 0, 2, 300, rows, 'min', { key: 'NSE:TEST', tick: 0.01 });   // a 5m chart
  const b = buildEntries(M5_RAW, 0, 2, 3600, rows, 'min', { key: 'NSE:TEST', tick: 0.01 });  // the same bars read as 1H
  expect(a.t).toHaveLength(10);                               // 2 bars x 5 minutes of one step each
  expect(a.t[a.t.length - 1]).toBe(T0 + 540);                 // bar 2 runs T0+300 .. T0+540
  expect(b.t).toEqual(a.t);
  expect(b.c).toEqual(a.c);
  expect(b.h).toEqual(a.h);
  expect(b.l).toEqual(a.l);
  expect(b.src.every(s => s === SRC_BAR)).toBe(true);
});

test('buildEntries: the bar-fallback path is seeded by symbol key + candle time + OHLC', () => {
  const raw = toRaw([[T0, 100, 110, 90, 105, 500]]);
  const S = buildEntries(raw, 0, 1, 3600, [], 'min', { key: 'NSE:TEST', tick: 0.01 });
  expect(S.t).toEqual(Array.from({ length: 60 }, (_, i) => T0 + i * 60));   // one step per minute
  expect(S.src.every(s => s === SRC_BAR)).toBe(true);
  expect(S.v.reduce((s, x) => s + x, 0)).toBe(500);                          // the candle's volume, split
  const seed = hashSeed('NSE:TEST:' + T0 + ':100:110:90:105');
  expect(S.c).toEqual(candlePath(100, 110, 90, 105, 60, { tick: 0.01, seed }));
  // the seed carries the symbol key: another symbol never reuses the path
  const other = buildEntries(raw, 0, 1, 3600, [], 'min', { key: 'NSE:OTHER', tick: 0.01 });
  expect(other.c).not.toEqual(S.c);
});

// ---------------------------------------------------------------- update intervals
/** One entry per minute-end (t = start + 59) from `from`, `n` minutes long. */
function minuteStream(from, n) {
  const S = emptyStream();
  for (let i = 0; i < n; i++) { S.t.push(from + i * 60 + 59); S.o.push(1); S.h.push(1); S.l.push(1); S.c.push(1); S.v.push(1); S.src.push(SRC_MIN); }
  return S;
}
const at = iso => Date.parse(iso) / 1000;
const unit = (tf, sec, exch) => ({ sec, bucketOf: t => bucket(t, tf, exch) });
/** Replay times after each of `steps` steps. */
function stepTimes(S, pos, u, steps) {
  const out = [];
  for (let i = 0; i < steps; i++) { pos = advance(S, pos, u, null, Infinity).pos; out.push(new Date(S.t[pos] * 1000).toISOString().slice(11, 19)); }
  return out;
}

test('advance by 5m / 1H / 4H completes the candle in progress, then moves one whole candle at a time', () => {
  const S = minuteStream(at('2026-11-10T00:00:00Z'), 720);
  const from = 126;                                             // inside 02:06
  expect(stepTimes(S, from, unit('5m', 300, 'FX'), 2)).toEqual(['02:09:59', '02:14:59']);
  expect(stepTimes(S, from, unit('1H', 3600, 'FX'), 2)).toEqual(['02:59:59', '03:59:59']);
  expect(stepTimes(S, from, unit('4H', 14400, 'FX'), 2)).toEqual(['03:59:59', '07:59:59']);
});

test('advance follows the market grid: NSE hours open at 09:15 IST', () => {
  const S = minuteStream(at('2026-11-10T03:45:00Z'), 180);      // 09:15 IST
  expect(stepTimes(S, -1, unit('1H', 3600, 'NSE'), 2)).toEqual(['04:44:59', '05:44:59']);
});

test('advance by a candle reports needMore while it runs past the loaded data', () => {
  const S = minuteStream(at('2026-11-10T00:00:00Z'), 30), u = unit('1H', 3600, 'FX');
  expect(advance(S, 0, u, null, at('2026-11-10T00:30:00Z'))).toEqual({ pos: 29, needMore: true });
  expect(advance(S, 0, u, null, at('2026-11-10T02:00:00Z'))).toEqual({ pos: 29, needMore: false });
});

test('intervalsFor lists the fixed intervals in order and adds the chart timeframe when it is not one of them', () => {
  expect(intervalsFor(900, SRC_MIN).map(x => x.id)).toEqual(['tick', '1s', '1m', '5m', '15m', '1h', '4h']);
  expect(intervalsFor(1800, SRC_MIN).map(x => x.id)).toEqual(['tick', '1s', '1m', '5m', '15m', 'bar', '1h', '4h']);
  expect(intervalsFor(86400, SRC_MIN).map(x => x.id)).toEqual(['tick', '1s', '1m', '5m', '15m', '1h', '4h', 'bar']);
  expect(intervalsFor(604800, SRC_BAR).map(x => x.id)).toEqual(['tick', 'bar']);
});

test('a manual interval stays through chart changes; auto follows the chart', () => {
  for (const tf of [60, 900, 3600, 86400]) expect(resolveInterval(tf, SRC_MIN, false, '4h')).toBe('4h');
  expect(resolveInterval(900, SRC_MIN, true, '4h')).toBe('1m');
  expect(resolveInterval(60, SRC_MIN, true, '4h')).toBe('1s');
  expect(resolveInterval(900, SRC_MIN, false, 'bar')).toBe('15m');     // 'bar' (and older saved choices) follow the chart
  expect(resolveInterval(3600, SRC_MIN, false, 'bar')).toBe('1h');
  expect(resolveInterval(604800, SRC_BAR, false, '1h')).toBe('bar');   // weekly chart: not offered
  expect(stepUnit('15m', 900)).toBe('bar');
  expect(stepUnit('1h', 900)).toEqual({ sec: 3600, tf: '1H' });
  expect([intervalShort('1h'), intervalShort('4h'), intervalShort('bar')]).toEqual(['1H', '4H', null]);
});
