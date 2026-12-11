// Row parsing of the economic-events importer: CSV/NDJSON splitting, time formats, currency codes
// impact levels and the reason a row is refused. The CLI itself (bun run events:import) writes
// through the calendar's repository, which tests/calendar/economic-events-store.test.ts covers.
import { describe, expect, test } from 'bun:test';
import { readRows, toEvent } from '../../src/scripts/import-economic-events';

describe('import-economic-events row reading', () => {
  test('CSV maps columns by header name, whatever their order, and optional columns may be absent', () => {
    const { rows, format } = readRows('title,event_time,currency\r\nCPI y/y,1735689600,USD\r\n\r\n');
    expect(format).toBe('csv');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      line: 2,
      row: { event_time: '1735689600', currency: 'USD', title: 'CPI y/y', impact: undefined, actual: undefined, forecast: undefined, previous: undefined },
    });
  });

  test('CSV without a required header column is refused', () => {
    expect(() => readRows('currency,title\r\nUSD,CPI y/y\r\n')).toThrow('missing event_time');
  });

  test('NDJSON keeps JSON values and flags unparsable lines', () => {
    const { rows, format } = readRows('{"event_time":1735689600,"currency":"USD","title":"CPI y/y","impact":"high","actual":0.3}\nnot json\n');
    expect(format).toBe('ndjson');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.row).toMatchObject({ event_time: 1735689600, currency: 'USD', title: 'CPI y/y', impact: 'high', actual: 0.3 });
    expect(rows[1]!.row.__unparsable).toBe('not json');
  });
});

describe('import-economic-events row validation', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    event_time: '1735689600', currency: 'USD', title: 'CPI y/y', ...over,
  });

  test('accepts epoch seconds, epoch milliseconds and ISO-8601', () => {
    expect(toEvent(row(), 2, 'Source').event).toMatchObject({
      source: 'Source', eventTime: 1_735_689_600_000, currency: 'USD', title: 'CPI y/y',
    });
    expect(toEvent(row({ event_time: '1735689600000' }), 2, 'Source').event!.eventTime).toBe(1_735_689_600_000);
    expect(toEvent(row({ event_time: '2025-01-01T00:00:00Z' }), 2, 'Source').event!.eventTime).toBe(1_735_689_600_000);
    expect(toEvent(row({ event_time: 1_735_689_600 }), 2, 'Source').event!.eventTime).toBe(1_735_689_600_000);
  });

  test('normalises currency and impact and keeps the values as text', () => {
    const { event } = toEvent(
      row({ currency: ' eur ', impact: 'High', actual: 0.3, forecast: '', previous: '1.2' }),
      2,
      'Source',
    );
    expect(event).toMatchObject({
      currency: 'EUR', impact: 'high', actual: '0.3', forecast: null, previous: '1.2',
    });
  });

  test('a blank or missing impact is null', () => {
    expect(toEvent(row({ impact: '' }), 2, 'Source').event!.impact).toBeNull();
    expect(toEvent(row({ impact: '   ' }), 2, 'Source').event!.impact).toBeNull();
    expect(toEvent(row({ impact: undefined }), 2, 'Source').event!.impact).toBeNull();
    expect(toEvent(row({ impact: null }), 2, 'Source').event!.impact).toBeNull();
    expect(toEvent(row({ impact: 'holiday' }), 2, 'Source').event!.impact).toBe('holiday');
  });

  test('rejects unusable rows with the line number and the reason', () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ event_time: 'yesterday' }, 'line 7: event_time'],
      [{ event_time: '' }, 'line 7: event_time'],
      [{ currency: 'US' }, 'line 7: currency'],
      [{ currency: '123' }, 'line 7: currency'],
      [{ title: '   ' }, 'line 7: title'],
      [{ impact: 'extreme' }, 'line 7: impact'],
    ];
    for (const [over, message] of bad) {
      const { event, reason } = toEvent(row(over), 7, 'Source');
      expect(event, message).toBeUndefined();
      expect(reason, message).toContain(message);
      expect(reason, message).toContain('line 7');
    }
  });
});
