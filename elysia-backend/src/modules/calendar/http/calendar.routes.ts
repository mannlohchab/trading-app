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
