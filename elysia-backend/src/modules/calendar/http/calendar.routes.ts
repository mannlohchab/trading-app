import { Elysia } from 'elysia';
import type { UserGuard } from '../../identity';
import type { CalendarService } from '../application/calendar.service';
import type { EarningsService } from '../application/earnings.service';
import { CalendarUnavailableError } from '../domain/calendar';
import { EarningsUnavailableError } from '../domain/earnings';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function calendarRoutes(deps: { service: CalendarService; earnings?: EarningsService; requireActiveUser: UserGuard }) {
  const routes = new Elysia({ prefix: '/api/v1/calendar' }).resolve(({ request }) => deps.requireActiveUser(request));

  routes.get('/', async c => {
    c.set.headers['Cache-Control'] = 'private, no-store';
    try { return await deps.service.getWeek(); }
    catch (error) {
      if (error instanceof CalendarUnavailableError) return Response.json({ error: error.message, code: error.code }, { status: 503 });
      throw error;
    }
  }, { parse: 'none' });

  // Economic events for a date range (UTC days, at most 62), day by day in the UI:
  // ?from=YYYY-MM-DD&to=YYYY-MM-DD&impact=high,medium&currency=USD,EUR
  routes.get('/events', async c => {
    c.set.headers['Cache-Control'] = 'private, no-store';
    const q = c.query as Record<string, string | undefined>;
    if (!q.from || !q.to || !DAY.test(q.from) || !DAY.test(q.to)) return Response.json({ error: 'from and to must be YYYY-MM-DD', code: 'INVALID_QUERY' }, { status: 400 });
    const from = Date.parse(`${q.from}T00:00:00Z`), to = Date.parse(`${q.to}T23:59:59.999Z`);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > 62 * 86_400_000) return Response.json({ error: 'Choose a range of at most 62 days.', code: 'INVALID_QUERY' }, { status: 400 });
    const impact = q.impact ? q.impact.split(',').map(s => s.trim().toLowerCase()) : undefined;
    if (impact && !impact.every(i => ['low', 'medium', 'high', 'holiday'].includes(i))) return Response.json({ error: 'Invalid impact', code: 'INVALID_QUERY' }, { status: 400 });
    const currencies = q.currency ? q.currency.split(',').map(s => s.trim().toUpperCase()) : undefined;
    if (currencies && !currencies.every(cur => /^[A-Z]{3}$/.test(cur))) return Response.json({ error: 'Invalid currency', code: 'INVALID_QUERY' }, { status: 400 });
    const { items, stale } = await deps.service.range({ from, to, impact: impact as never, currencies });
    return { items, from: q.from, to: q.to, stale, source: 'Forex Factory' };
  }, { parse: 'none' });

  // Company earnings dates. Query: ?symbol=AAPL&from=YYYY-MM-DD&to=YYYY-MM-DD (all optional).
  routes.get('/earnings', async c => {
    c.set.headers['Cache-Control'] = 'private, no-store';
    const q = c.query as Record<string, string | undefined>;
    for (const key of ['from', 'to'] as const) {
      if (q[key] && !DAY.test(q[key]!)) return Response.json({ error: `${key} must be YYYY-MM-DD`, code: 'INVALID_QUERY' }, { status: 400 });
    }
    if (q.symbol && !/^[A-Za-z0-9.\-]{1,20}$/.test(q.symbol)) return Response.json({ error: 'Invalid symbol', code: 'INVALID_QUERY' }, { status: 400 });
    if (!deps.earnings) return Response.json({ error: 'The earnings calendar is not configured.', code: 'EARNINGS_UNAVAILABLE' }, { status: 503 });
    try { return await deps.earnings.get({ symbol: q.symbol, from: q.from, to: q.to }); }
    catch (error) {
      if (error instanceof EarningsUnavailableError) return Response.json({ error: error.message, code: error.code }, { status: 503 });
      throw error;
    }
  }, { parse: 'none' });
  return routes;
}
