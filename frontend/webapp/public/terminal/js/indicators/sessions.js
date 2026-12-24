// Terminal - trading sessions (Sydney, Tokyo, London, New York, India).
//
// Each session is a time range in its own market's time zone, so daylight
// saving moves it the way the market moves (London opens at 08:00 London
// time, which is 07:00 UTC in summer and 08:00 UTC in winter).
// tradingSessions() groups the bars that open inside a session into one box
// per session day: first/last bar, high, low, open, close and average close.

/** Forex session hours, local to each market. India is NSE cash hours. */
export const SESSION_PRESETS = [
  { key: 'sydney', name: 'Sydney', tz: 'Australia/Sydney', zone: 'Sydney time', time: '07:00-16:00', color: '#8b5cf6', on: false },
  { key: 'tokyo', name: 'Tokyo', tz: 'Asia/Tokyo', zone: 'Tokyo time', time: '09:00-18:00', color: '#ec4899', on: true },
  { key: 'london', name: 'London', tz: 'Europe/London', zone: 'London time', time: '08:00-17:00', color: '#ff9800', on: true },
  { key: 'newyork', name: 'New York', tz: 'America/New_York', zone: 'New York time', time: '08:00-17:00', color: '#14b8a6', on: true },
  { key: 'india', name: 'India', tz: 'Asia/Kolkata', zone: 'IST', time: '09:15-15:30', color: '#10b981', on: false },
];

/** 'HH:MM-HH:MM' (or 'HHMM-HHMM') to [startMin, endMin], or null when it does not parse. */
export function parseSessionRange(s) {
  const m = /^\s*(\d{1,2}):?(\d{2})\s*-\s*(\d{1,2}):?(\d{2})\s*$/.exec(String(s ?? ''));
  if (!m) return null;
  const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4];
  if (+m[1] > 24 || +m[3] > 24 || +m[2] > 59 || +m[4] > 59 || a > 1440 || b > 1440 || a === b) return null;
  return [a, b];
}

const fmts = new Map();
const offsets = new Map();

/** Seconds to add to UTC epoch seconds `t` to get local wall-clock time in `tz`. Cached per tz and hour. */
export function tzOffsetSec(tz, t) {
  const h = Math.floor(t / 3600);
  let cache = offsets.get(tz);
  if (!cache) { cache = new Map(); offsets.set(tz, cache); }
  let off = cache.get(h);
  if (off !== undefined) return off;
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    fmts.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(h * 3600 * 1000))) p[x.type] = +x.value;
  off = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute) / 1000 - h * 3600;
  if (cache.size > 20000) cache.clear();
  cache.set(h, off);
  return off;
}

/**
 * The session day a bar opening at `t` belongs to, or null when it is outside
 * the session. A range that wraps past midnight (start > end) counts the
 * hours after midnight with the day it started on.
 */
export function sessionDay(t, tz, start, end) {
  const local = t + tzOffsetSec(tz, t);
  const day = Math.floor(local / 86400), min = Math.floor((local - day * 86400) / 60);
  if (start < end) return min >= start && min < end ? day : null;
  if (min >= start) return day;
  if (min < end) return day - 1;
  return null;
}

/** UTC epoch seconds of local wall-clock minute `min` on local day `day` in `tz`. */
function localToUtc(tz, day, min) {
  const guess = day * 86400 + min * 60;
  let t = guess - tzOffsetSec(tz, guess);
  t = guess - tzOffsetSec(tz, t);   // second pass settles a DST change between guess and t
  return t;
}

/** Open and close (UTC seconds) of the session day that `at` falls in, or of that local day when `at` is outside it. */
export function sessionWindow(tz, time, at) {
  const r = parseSessionRange(time);
  if (!r) return null;
  const [start, end] = r;
  const local = at + tzOffsetSec(tz, at);
  let day = Math.floor(local / 86400);
  const min = Math.floor((local - day * 86400) / 60);
  if (start > end && min < end) day -= 1;
  return { openAt: localToUtc(tz, day, start), closeAt: localToUtc(tz, day + (start < end ? 0 : 1), end) };
}

/**
 * Boxes for every enabled session: { key, name, color, i0, i1, hi, lo, open,
 * close, avg, live, endIndex }. `endIndex` is where the session is scheduled
 * to end in bar units (past the last bar for a session still running), so a
 * box can be drawn out to the close. Intraday bars only (tfSec < 1 day).
 */
export function tradingSessions(bars, sessions, tfSec) {
  const out = [];
  const { time, open, high, low, close } = bars;
  const n = time.length;
  if (!n || !(tfSec > 0) || tfSec >= 86400) return out;
  for (const s of sessions) {
    const r = parseSessionRange(s.time);
    if (!r) continue;
    const [start, end] = r;
    let cur = null, curDay = null;
    const flush = () => { if (cur) { cur.avg = cur.sum / cur.count; delete cur.sum; delete cur.count; out.push(cur); } cur = null; };
    for (let i = 0; i < n; i++) {
      const d = sessionDay(time[i], s.tz, start, end);
      if (d === null) { flush(); curDay = null; continue; }
      if (d !== curDay) {
        flush(); curDay = d;
        cur = { key: s.key, name: s.name, color: s.color, day: d, i0: i, i1: i, hi: high[i], lo: low[i], open: open[i], close: close[i], sum: 0, count: 0 };
      }
      cur.i1 = i;
      if (high[i] > cur.hi) cur.hi = high[i];
      if (low[i] < cur.lo) cur.lo = low[i];
      cur.close = close[i];
      cur.sum += close[i]; cur.count++;
    }
    flush();
  }
  // The scheduled end of each session, and whether the last bar is still inside it.
  const last = time[n - 1];
  for (const b of out) {
    const s = sessions.find(x => x.key === b.key), [start, end] = parseSessionRange(s.time);
    const endT = localToUtc(s.tz, b.day + (start < end ? 0 : 1), end);
    b.openAt = localToUtc(s.tz, b.day, start);
    b.closeAt = endT;
    b.live = b.i1 === n - 1 && last + tfSec < endT;
    b.endIndex = b.live ? n - 1 + Math.max(0, Math.ceil((endT - last) / tfSec) - 1) : b.i1;
    delete b.day;
  }
  out.sort((x, y) => x.i0 - y.i0);
  return out;
}
