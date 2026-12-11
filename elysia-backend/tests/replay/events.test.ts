// GET /replay/events: a bounded window over the calendar's stored economic events, filtered by
// currency and impact, with the store's overall coverage so the UI can say "no events before …".
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { economicEvents } from '../../src/db/schema';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());

const M = '/api/v1/terminal/replay';
const DAY = 86_400_000;
const BASE = 1_700_000_000_000;

/** Seven events: six inside a 92-day window from BASE, one 100 days out (only in the coverage). */
const seed = [
  { source: 'Fixture', eventTime: BASE + 1_000, currency: 'USD', title: 'CPI y/y', impact: 'high' as const, actual: '3.4', forecast: '3.3', previous: '3.2' },
  { source: 'Fixture', eventTime: BASE + 2_000, currency: 'EUR', title: 'GDP q/q', impact: 'medium' as const, actual: null, forecast: '0.1', previous: '0.2' },
  { source: 'Fixture', eventTime: BASE + 3_000, currency: 'USD', title: 'Nonfarm Payrolls', impact: 'high' as const, actual: '220K', forecast: '200K', previous: '180K' },
  { source: 'Fixture', eventTime: BASE + 4_000, currency: 'JPY', title: 'BoJ Rate Decision', impact: 'low' as const, actual: null, forecast: null, previous: '0.1' },
  { source: 'Fixture', eventTime: BASE + 5_000, currency: 'USD', title: 'Thanksgiving Day', impact: 'holiday' as const, actual: null, forecast: null, previous: null },
  { source: 'Fixture', eventTime: BASE + 6_000, currency: 'GBP', title: 'Unemployment Rate', impact: null, actual: '4.2', forecast: '4.2', previous: '4.3' },
  { source: 'Fixture', eventTime: BASE + 100 * DAY, currency: 'USD', title: 'CPI y/y', impact: 'high' as const, actual: null, forecast: null, previous: null },
];

const window92 = () => `${M}/events?from=${BASE}&to=${BASE + 92 * DAY}`;
const titles = (body: { events: { title: string }[] }) => body.events.map(event => event.title);

describe('replay events', () => {
  beforeAll(async () => { await t.db.insert(economicEvents).values(seed); });

  test('returns a window in event_time order, with the store’s overall coverage', async () => {
    const { c } = await activeUser(t);
    const res = await c.get(window92());
    expect(res.status).toBe(200);
    expect(titles(res.body)).toEqual(['CPI y/y', 'GDP q/q', 'Nonfarm Payrolls', 'BoJ Rate Decision', 'Thanksgiving Day', 'Unemployment Rate']);
    expect(res.body.events[0]).toEqual({
      id: expect.any(String),
      source: 'Fixture',
      event_time: BASE + 1_000,
      currency: 'USD',
      title: 'CPI y/y',
      impact: 'high',
      actual: '3.4',
      forecast: '3.3',
      previous: '3.2',
    });
    // Coverage is the whole store, not this window: it dates what is available, so the UI can
    // say "no events stored before <date>" instead of failing.
    expect(res.body.coverage).toEqual({ from: BASE + 1_000, to: BASE + 100 * DAY });
  });

  test('filters by currency and by impact', async () => {
    const { c } = await activeUser(t);
    expect(titles((await c.get(`${window92()}&currencies=USD,EUR`)).body)).toEqual(['CPI y/y', 'GDP q/q', 'Nonfarm Payrolls', 'Thanksgiving Day']);
    expect(titles((await c.get(`${window92()}&currencies=JPY,GBP`)).body)).toEqual(['BoJ Rate Decision', 'Unemployment Rate']);
    expect(titles((await c.get(`${window92()}&impact=high,medium`)).body)).toEqual(['CPI y/y', 'GDP q/q', 'Nonfarm Payrolls']);
    expect(titles((await c.get(`${window92()}&impact=low,holiday`)).body)).toEqual(['BoJ Rate Decision', 'Thanksgiving Day']);
    // Case and spacing are forgiven; an unknown level is not.
    expect(titles((await c.get(`${window92()}&impact=HIGH`)).body)).toEqual(['CPI y/y', 'Nonfarm Payrolls']);
    const bad = await c.get(`${window92()}&impact=extreme`);
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'VALIDATION_ERROR', fields: { impact: expect.any(String) } });
    const badCurrency = await c.get(`${window92()}&currencies=US1`);
    expect(badCurrency.status).toBe(400);
    expect(badCurrency.body).toMatchObject({ code: 'VALIDATION_ERROR', fields: { currencies: expect.any(String) } });
  });

  test('caps the window at 92 days and requires from and to', async () => {
    const { c } = await activeUser(t);
    expect((await c.get(window92())).status).toBe(200);

    const wide = await c.get(`${M}/events?from=${BASE}&to=${BASE + 92 * DAY + 1}`);
    expect(wide.status).toBe(400);
    expect(wide.body).toMatchObject({ code: 'OUT_OF_RANGE' });

    const reversed = await c.get(`${M}/events?from=${BASE}&to=${BASE}`);
    expect(reversed.status).toBe(400);
    expect(reversed.body).toMatchObject({ code: 'VALIDATION_ERROR', fields: { from: expect.any(String) } });

    const missing = await c.get(`${M}/events?to=${BASE + DAY}`);
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(missing.body.fields)).toContain('from');

    const notANumber = await c.get(`${M}/events?from=yesterday&to=${BASE + DAY}`);
    expect(notANumber.status).toBe(400);
    expect(notANumber.body.code).toBe('VALIDATION_ERROR');
  });

  test('needs an active user, and an empty store answers with no coverage', async () => {
    expect((await client(t.app).get(window92())).status).toBe(401);
    expect((await client(t.app).get(window92())).body).toEqual({ detail: 'Sign in to continue.', code: 'UNAUTHENTICATED' });

    const empty = await createTestApp();
    try {
      const { c } = await activeUser(empty);
      const res = await c.get(`${M}/events?from=${BASE}&to=${BASE + DAY}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ events: [], coverage: null });
    } finally {
      await empty.close();
    }
  });
});
