import { describe, expect, test } from 'bun:test';
import type { Candle } from '../../src/modules/market/domain/types';
import { aggregate, UTC_OFFSET_MS } from '../../src/modules/market/infrastructure/ist-time';

const NOW = Date.parse('2026-06-02T00:00:00Z');

/** One 1m bar at an ISO time. */
const m = (time: string, { o = '1', h = o, l = o, c = o, v = '10' }: { o?: string; h?: string; l?: string; c?: string; v?: string } = {}): Candle => {
  const openTime = Date.parse(time);
  return { openTime, closeTime: openTime + 59_999, open: o, high: h, low: l, close: c, volume: v, quoteVolume: null, trades: null, isClosed: true };
};

/** The importer's call: 1-minute rows into UTC buckets. */
const derive = (bars: Candle[], timeframe: '5m' | '15m' | '30m' | '1h' | '4h' | '1d', now = NOW) =>
  aggregate(bars, timeframe, now, 0, UTC_OFFSET_MS);

describe('derive aggregation (UTC buckets)', () => {
  test('5m bars take the open, extremes and close of their 1m rows, summing volume', () => {
    const rows = [
      m('2026-06-01T10:00:00Z', { o: '10', h: '12', l: '9', c: '11', v: '1' }),
      m('2026-06-01T10:01:00Z', { o: '11', h: '15', l: '10', c: '14', v: '2' }),
      m('2026-06-01T10:02:00Z', { o: '14', h: '14', l: '8', c: '9', v: '3' }),
      m('2026-06-01T10:03:00Z', { o: '9', h: '10', l: '9', c: '10', v: '4' }),
      m('2026-06-01T10:04:00Z', { o: '10', h: '11', l: '10', c: '11', v: '5' }),
      m('2026-06-01T10:05:00Z', { o: '11', h: '13', l: '11', c: '12', v: '6' }),
      m('2026-06-01T10:06:00Z', { o: '12', h: '12', l: '7', c: '8', v: '7' }),
    ];
    const out = derive(rows, '5m');
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      openTime: Date.parse('2026-06-01T10:00:00Z'), closeTime: Date.parse('2026-06-01T10:05:00Z') - 1,
      open: '10', high: '15', low: '8', close: '11', volume: '15', isClosed: true,
    });
    // The last bucket is partial (two rows) and still written.
    expect(out[1]).toMatchObject({
      openTime: Date.parse('2026-06-01T10:05:00Z'), closeTime: Date.parse('2026-06-01T10:10:00Z') - 1,
      open: '11', high: '13', low: '7', close: '8', volume: '13',
    });
    // The input rows are left alone.
    expect(rows[0]).toMatchObject({ openTime: Date.parse('2026-06-01T10:00:00Z'), close: '11' });
  });

  test('1d buckets are UTC days, split at midnight', () => {
    const out = derive([
      m('2026-06-01T23:58:00Z', { o: '5', h: '6', l: '5', c: '6' }),
      m('2026-06-01T23:59:00Z', { o: '6', h: '7', l: '6', c: '7' }),
      m('2026-06-02T00:00:00Z', { o: '8', h: '9', l: '8', c: '9' }),
    ], '1d');
    expect(out.map(c => [c.openTime, c.closeTime, c.open, c.close])).toEqual([
      [Date.parse('2026-06-01T00:00:00Z'), Date.parse('2026-06-02T00:00:00Z') - 1, '5', '7'],
      [Date.parse('2026-06-02T00:00:00Z'), Date.parse('2026-06-03T00:00:00Z') - 1, '8', '9'],
    ]);
  });

  test('4h buckets line up on the UTC 4-hour grid', () => {
    const out = derive([m('2026-06-01T15:59:00Z'), m('2026-06-01T16:00:00Z')], '4h');
    expect(out.map(c => c.openTime)).toEqual([Date.parse('2026-06-01T12:00:00Z'), Date.parse('2026-06-01T16:00:00Z')]);
    expect(out[0]!.closeTime).toBe(Date.parse('2026-06-01T16:00:00Z') - 1);
  });

  test('15m and 30m buckets keep only bars that have closed by `now` marked open otherwise', () => {
    const fifteen = derive([m('2026-06-01T10:00:00Z'), m('2026-06-01T10:15:00Z')], '15m', Date.parse('2026-06-01T10:20:00Z'));
    expect(fifteen.map(c => c.isClosed)).toEqual([true, false]); // second bucket is still forming
    const late = derive([m('2026-06-01T10:00:00Z'), m('2026-06-01T10:30:00Z')], '30m', Date.parse('2026-06-01T11:00:00Z'));
    expect(late.map(c => c.isClosed)).toEqual([true, true]);
    expect(late[0]).toMatchObject({ openTime: Date.parse('2026-06-01T10:00:00Z'), closeTime: Date.parse('2026-06-01T10:30:00Z') - 1 });
  });

  test('gaps do not merge buckets, and 1h bars stay one per hour', () => {
    const out = derive([m('2026-06-01T10:00:00Z'), m('2026-06-01T10:20:00Z'), m('2026-06-01T11:00:00Z')], '1h');
    expect(out.map(c => [c.openTime, c.closeTime])).toEqual([
      [Date.parse('2026-06-01T10:00:00Z'), Date.parse('2026-06-01T11:00:00Z') - 1],
      [Date.parse('2026-06-01T11:00:00Z'), Date.parse('2026-06-01T12:00:00Z') - 1],
    ]);
  });
});
