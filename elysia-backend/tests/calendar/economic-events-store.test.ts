// The economic_events store: idempotent upserts by (source, event_time, currency, title), and the
// calendar's weekly fetch persisting its feed without changing what GET /api/v1/calendar answers.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { economicEvents } from '../../src/db/schema';
import { createTestApp } from '../helpers/test-app';

let t: Awaited<ReturnType<typeof createTestApp>>;

/** The shape ff_calendar_thisweek.json (and the module's fixture) feeds normalizeWeek(). */
const FEED = [
  { title: 'CPI y/y', country: 'USD', date: '2026-11-23T08:30:00-05:00', impact: 'High', previous: '3.2', forecast: '3.3', actual: '3.4' },
  { title: 'Unemployment Rate', country: 'EUR', date: '2026-11-24', impact: 'Medium', previous: '6.5', forecast: '6.4', actual: '' },
  { title: 'Bank Holiday', country: 'GBP', date: '2026-12-25', impact: 'Holiday' },
];

beforeAll(async () => { t = await createTestApp({ calendarRequest: async () => Response.json(FEED) }); });
afterAll(() => t.close());

const imported = () => t.db.select().from(economicEvents).where(eq(economicEvents.source, 'Import'));
const fetched = () => t.db.select().from(economicEvents).where(eq(economicEvents.source, 'Forex Factory'));

describe('economic events store', () => {
  test('upserting the same event twice writes one row', async () => {
    const event = {
      source: 'Import', eventTime: 1_700_000_000_000, currency: 'USD', title: 'CPI y/y',
      impact: 'high' as const, actual: '3.2', forecast: '3.3', previous: '3.1',
    };
    expect(await t.calendar.events.upsertMany([event])).toBe(1);
    // A later reading of the same identity updates the row instead of adding one.
    expect(await t.calendar.events.upsertMany([{ ...event, actual: '3.4' }])).toBe(1);
    const rows = await imported();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ currency: 'USD', title: 'CPI y/y', impact: 'high', actual: '3.4', previous: '3.1' });
    expect(typeof rows[0]!.id).toBe('string');

    // A different source, time, currency or title is a different event.
    expect(await t.calendar.events.upsertMany([{ ...event, currency: 'EUR' }])).toBe(1);
    expect(await t.calendar.events.upsertMany([{ ...event, source: 'Other' }])).toBe(1);
    expect((await imported()).length + (await t.db.select().from(economicEvents).where(eq(economicEvents.source, 'Other'))).length).toBe(3);
  });

  test('the weekly fetch upserts the feed without changing the API response', async () => {
    const week = await t.calendar.service.getWeek();
    expect(week.items.map(item => item.event)).toEqual(['CPI y/y', 'Unemployment Rate', 'Bank Holiday']);

    const rows = await fetched();
    expect(rows).toHaveLength(3);
    const cpi = rows.find(row => row.title === 'CPI y/y')!;
    expect(cpi).toMatchObject({
      currency: 'USD',
      impact: 'high',
      actual: '3.4',
      forecast: '3.3',
      previous: '3.2',
      eventTime: Date.parse('2026-11-23T08:30:00-05:00'),
    });
    expect(rows.find(row => row.title === 'Unemployment Rate')).toMatchObject({
      currency: 'EUR', impact: 'medium', actual: null, eventTime: Date.parse('2026-11-24T00:00:00Z'),
    });
    expect(rows.find(row => row.title === 'Bank Holiday')).toMatchObject({
      currency: 'GBP', impact: 'holiday', eventTime: Date.parse('2026-12-25T00:00:00Z'),
    });

    // The next hour's fetch refreshes the same rows: still three, never six.
    t.clock.advance(3_601);
    FEED[0]!.actual = '3.5';
    const again = await t.calendar.service.getWeek();
    expect(again.items[0]).toMatchObject({ event: 'CPI y/y', actual: '3.5' });
    expect(await fetched()).toHaveLength(3);
    expect((await fetched()).find(row => row.title === 'CPI y/y')!.actual).toBe('3.5');
  });

  test('coverage reports the store’s overall min and max event_time', async () => {
    // Not just the feed: the imported 2023 rows reach further back, so they date the store too.
    expect(await t.calendar.events.coverage()).toEqual({
      from: 1_700_000_000_000,
      to: Date.parse('2026-12-25T00:00:00Z'),
    });
  });
});
