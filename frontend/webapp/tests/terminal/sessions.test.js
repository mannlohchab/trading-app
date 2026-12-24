import { expect, test } from 'bun:test';
import { parseSessionRange, sessionDay, sessionWindow, tzOffsetSec, tradingSessions, SESSION_PRESETS } from '../../public/terminal/js/indicators/sessions.js';
import { computeIndicator, resolveInputs, INDICATORS } from '../../public/terminal/js/indicators/registry.js';

const utc = (s) => Date.parse(s + 'Z') / 1000;

/** 15-minute bars from `from` to `to` (UTC), price rising by 1 a bar from 100. */
function bars15(from, to) {
  const time = [], open = [], high = [], low = [], close = [], volume = [];
  for (let t = utc(from), k = 0; t < utc(to); t += 900, k++) {
    time.push(t); open.push(100 + k); high.push(101 + k); low.push(99 + k); close.push(100.5 + k); volume.push(10);
  }
  const f = (a) => Float64Array.from(a);
  return { time: f(time), open: f(open), high: f(high), low: f(low), close: f(close), volume: f(volume) };
}

const only = (key, time) => [{ ...SESSION_PRESETS.find((s) => s.key === key), ...(time ? { time } : {}) }];

test('session ranges parse with or without colons and refuse nonsense', () => {
  expect(parseSessionRange('08:00-17:00')).toEqual([480, 1020]);
  expect(parseSessionRange('0930-1600')).toEqual([570, 960]);
  expect(parseSessionRange('22:00-07:00')).toEqual([1320, 420]);
  expect(parseSessionRange('09:00-09:00')).toBeNull();
  expect(parseSessionRange('25:00-26:00')).toBeNull();
  expect(parseSessionRange('london')).toBeNull();
  expect(parseSessionRange(undefined)).toBeNull();
});

test('time zone offsets follow daylight saving', () => {
  expect(tzOffsetSec('Europe/London', utc('2026-01-15T12:00:00'))).toBe(0);
  expect(tzOffsetSec('Europe/London', utc('2026-07-15T12:00:00'))).toBe(3600);
  expect(tzOffsetSec('America/New_York', utc('2026-01-15T12:00:00'))).toBe(-5 * 3600);
  expect(tzOffsetSec('America/New_York', utc('2026-07-15T12:00:00'))).toBe(-4 * 3600);
  expect(tzOffsetSec('Asia/Kolkata', utc('2026-07-15T12:00:00'))).toBe(19800);
});

test('London opens at 08:00 London time: 08:00 UTC in winter, 07:00 UTC in summer', () => {
  const [w] = tradingSessions(bars15('2026-01-15T00:00:00', '2026-01-15T23:45:00'), only('london'), 900);
  const wb = bars15('2026-01-15T00:00:00', '2026-01-15T23:45:00');
  expect(wb.time[w.i0]).toBe(utc('2026-01-15T08:00:00'));
  expect(wb.time[w.i1]).toBe(utc('2026-01-15T16:45:00'));
  const sb = bars15('2026-07-15T00:00:00', '2026-07-15T23:45:00');
  const [s] = tradingSessions(sb, only('london'), 900);
  expect(sb.time[s.i0]).toBe(utc('2026-07-15T07:00:00'));
  expect(sb.time[s.i1]).toBe(utc('2026-07-15T15:45:00'));
});

test('a box carries the high, low, open, close and average close of its bars', () => {
  const b = bars15('2026-01-15T00:00:00', '2026-01-15T23:45:00');
  const [x] = tradingSessions(b, only('london'), 900);
  expect(x.hi).toBe(b.high[x.i1]);
  expect(x.lo).toBe(b.low[x.i0]);
  expect(x.open).toBe(b.open[x.i0]);
  expect(x.close).toBe(b.close[x.i1]);
  expect(x.avg).toBeCloseTo((b.close[x.i0] + b.close[x.i1]) / 2, 9);
  expect(x.live).toBe(false);
  expect(x.endIndex).toBe(x.i1);
  expect(x.openAt).toBe(utc('2026-01-15T08:00:00'));
  expect(x.closeAt).toBe(utc('2026-01-15T17:00:00'));
});

test('session hours follow the chart timezone', () => {
  const w = sessionWindow('Europe/London', '08:00-17:00', utc('2026-01-15T12:00:00'));
  expect(w).toEqual({ openAt: utc('2026-01-15T08:00:00'), closeAt: utc('2026-01-15T17:00:00') });
  const summer = sessionWindow('Europe/London', '08:00-17:00', utc('2026-07-15T12:00:00'));
  expect(summer).toEqual({ openAt: utc('2026-07-15T07:00:00'), closeAt: utc('2026-07-15T16:00:00') });
});

test('a range past midnight is one box per night', () => {
  const b = bars15('2026-01-14T00:00:00', '2026-01-16T00:00:00');
  const boxes = tradingSessions(b, [{ key: 'x', name: 'Night', tz: 'UTC', time: '22:00-03:00', color: '#000' }], 900);
  expect(boxes.map((x) => [b.time[x.i0], b.time[x.i1]])).toEqual([
    [utc('2026-01-14T00:00:00'), utc('2026-01-14T02:45:00')],
    [utc('2026-01-14T22:00:00'), utc('2026-01-15T02:45:00')],
    [utc('2026-01-15T22:00:00'), utc('2026-01-15T23:45:00')],
  ]);
  expect(sessionDay(utc('2026-01-15T01:00:00'), 'UTC', 1320, 180)).toBe(sessionDay(utc('2026-01-14T23:00:00'), 'UTC', 1320, 180));
});

test('the session still running reaches out to its scheduled close', () => {
  const b = bars15('2026-01-15T00:00:00', '2026-01-15T10:00:00');   // last bar opens 09:45 UTC, London closes 17:00
  const [x] = tradingSessions(b, only('london'), 900);
  expect(x.live).toBe(true);
  expect(x.i1).toBe(b.time.length - 1);
  expect(x.endIndex).toBe(x.i1 + 28);   // 10:00 .. 16:45: 28 more 15-minute bars
});

test('daily and slower charts get no sessions', () => {
  const b = bars15('2026-01-15T00:00:00', '2026-01-15T23:45:00');
  expect(tradingSessions(b, only('london'), 86400)).toEqual([]);
  expect(tradingSessions(b, only('london'), undefined)).toEqual([]);
});

test('the indicator draws Tokyo, London and New York by default, each in its colour', () => {
  const b = bars15('2026-01-15T00:00:00', '2026-01-16T00:00:00');
  const r = computeIndicator('sessions', b, {}, { tfSec: 900 });
  expect([...new Set(r.boxes.map((x) => x.name))]).toEqual(['Tokyo', 'London', 'New York']);
  expect(r.boxes.find((x) => x.name === 'London').color).toBe('#ff9800');
  expect(r.hours.map((x) => x.name)).toEqual(['Tokyo', 'London', 'New York']);
  expect(r.hours.find((x) => x.name === 'London').text).toMatch(/^\d{2}:\d{2}–\d{2}:\d{2}$/);
  const custom = computeIndicator('sessions', b, { tokyo: false, newyork: false, india: true, londonColor: '#ff0000', londonTime: '09:00-10:00' }, { tfSec: 900 });
  expect(custom.boxes.map((x) => x.name)).toEqual(['India', 'London']);
  const lon = custom.boxes.find((x) => x.name === 'London');
  expect([lon.color, b.time[lon.i0], b.time[lon.i1]]).toEqual(['#ff0000', utc('2026-01-15T09:00:00'), utc('2026-01-15T09:45:00')]);
});

test('a bad hours field leaves that session off instead of failing', () => {
  const b = bars15('2026-01-15T00:00:00', '2026-01-16T00:00:00');
  const r = computeIndicator('sessions', b, { londonTime: 'soon' }, { tfSec: 900 });
  expect(r.boxes.some((x) => x.name === 'London')).toBe(false);
  expect(r.boxes.some((x) => x.name === 'Tokyo')).toBe(true);
  expect(resolveInputs(INDICATORS.sessions, { londonTime: 930 }).londonTime).toBe('930');
});
