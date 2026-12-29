import { test, expect, afterEach } from 'bun:test';
import { setTimezone, zonedEpoch, isoDate, fmtDate, fmtTime } from '../../public/terminal/js/core/util.js';

afterEach(() => setTimezone('Asia/Kolkata'));
const at = iso => Date.parse(iso) / 1000;

test('zonedEpoch reads a date and time in the chart zone, not always Kolkata', () => {
  setTimezone('Asia/Kolkata');
  expect(zonedEpoch('2026-12-29', '09:15')).toBe(at('2026-12-29T03:45:00Z'));
  setTimezone('UTC');
  expect(zonedEpoch('2026-12-29', '09:15')).toBe(at('2026-12-29T09:15:00Z'));
  setTimezone('America/New_York');
  expect(zonedEpoch('2026-12-29', '09:15')).toBe(at('2026-12-29T14:15:00Z'));   // EST, UTC-5
  expect(zonedEpoch('2026-07-01', '09:15')).toBe(at('2026-07-01T13:15:00Z'));   // EDT, UTC-4
});

test('zonedEpoch survives the daylight-saving change', () => {
  setTimezone('America/New_York');
  expect(zonedEpoch('2026-03-08', '09:00')).toBe(at('2026-03-08T13:00:00Z'));   // after the spring-forward
  expect(zonedEpoch('2026-03-08', '01:00')).toBe(at('2026-03-08T06:00:00Z'));   // before it
});

test('zonedEpoch round-trips with the chart formatting', () => {
  setTimezone('America/New_York');
  const t = zonedEpoch('2026-12-29', '17:30');
  expect(fmtTime(t)).toBe('17:30');
  expect(fmtDate(t)).toBe('29 Dec 26');
  expect(isoDate(t)).toBe('2026-12-29');
});

test('zonedEpoch rejects an unreadable date', () => {
  expect(zonedEpoch('', '09:15')).toBeNaN();
});
