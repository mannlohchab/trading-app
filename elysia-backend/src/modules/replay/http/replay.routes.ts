// HTTP for the vendored terminal's replay sessions, mounted at /api/v1/terminal/replay. The
// terminal calls '/api/replay/...'; its API helper rewrites that to '/api/v1/terminal/replay/...'.
// Errors follow the terminal module's shape: {detail, code} (plus fields for validation).
import { Elysia } from 'elysia';
import { z } from 'zod';
import { HttpError } from '../../../http/errors';
import type { UserGuard } from '../../identity';
import type { ReplaySessionService } from '../application/replay-session.service';
import type { ReplayTradeService } from '../application/replay-trade.service';
import type { ReplayAnalyticsService } from '../application/replay-analytics.service';
import { parseFilter } from '../application/replay-analytics.service';
import type { ReplayPlaybookService } from '../application/replay-playbook.service';
import type { ReplayHistoryService } from '../application/replay-history.service';
import type { ReplayEventsService } from '../application/replay-events.service';
import { notFound, ReplayError, type ReplayErrorCode } from '../domain/errors';

const PREFIX = '/api/v1/terminal/replay';

const STATUS: Record<ReplayErrorCode, 400 | 404 | 409 | 413> = {
  NOT_FOUND: 404,
  VALIDATION_ERROR: 400,
  OUT_OF_RANGE: 400,
  TOO_MANY_TRADES: 400,
  STATE_TOO_LARGE: 413,
  REWIND_NOT_ALLOWED: 409,
  SESSION_FINISHED: 409,
};

export function replayRoutes(deps: {
  sessions: ReplaySessionService;
  trades: ReplayTradeService;
  events: ReplayEventsService;
  playbooks: ReplayPlaybookService;
  analytics: ReplayAnalyticsService;
  history: ReplayHistoryService;
  requireActiveUser: UserGuard;
}) {
  const { sessions, trades, events, playbooks, analytics, history } = deps;
  const routes = new Elysia({ prefix: PREFIX })
    .onError(({ error, code, set }) => {
      if (error instanceof ReplayError) {
        set.status = STATUS[error.code];
        return { detail: error.message, code: error.code, ...(error.fields ? { fields: error.fields } : {}) };
      }
      // The identity guard throws HttpError(401/403); answer it in the same shape.
      if (error instanceof HttpError) {
        set.status = error.status;
        const errorCode = typeof error.payload.code === 'string' ? error.payload.code : undefined;
        return { detail: error.message, ...(errorCode ? { code: errorCode } : {}) };
      }
      if (code === 'PARSE') {
        set.status = 400;
        return { detail: 'Request body must be JSON.', code: 'INVALID_JSON' };
      }
      return undefined;
    })
    // Public, read-only: a shared session's analytics by its unguessable token. Declared before the
    // sign-in guard below, which only applies to routes registered after it.
    .get('/shared/:token', async ({ params }) => await analytics.shared(params.token))
    .resolve(({ request }) => deps.requireActiveUser(request));

  /** Unknown ids and other users' sessions are both "not found". */
  const id = (raw: string) => {
    if (!z.uuid().safeParse(raw).success) throw notFound();
    return raw;
  };

  // ---- sessions
  routes.get('/sessions', async ({ user }) => await sessions.list(user.id));
  routes.post('/sessions', async ({ user, body }) =>
    Response.json(await sessions.create(user.id, body), { status: 201 }));
  routes.get('/sessions/:id', async ({ user, params }) => await sessions.get(user.id, id(params.id)));
  routes.patch('/sessions/:id', async ({ user, params, body }) => await sessions.patch(user.id, id(params.id), body));
  routes.delete('/sessions/:id', async ({ user, params }) => await sessions.remove(user.id, id(params.id)));

  // ---- lifecycle: start, finish (read-only from then on), re-attempt (a fresh copy of the setup)
  routes.post('/sessions/:id/start', async ({ user, params }) => await sessions.start(user.id, id(params.id)));
  routes.post('/sessions/:id/finish', async ({ user, params }) => await sessions.finish(user.id, id(params.id)));
  routes.post('/sessions/:id/reattempt', async ({ user, params }) =>
    Response.json(await sessions.reattempt(user.id, id(params.id)), { status: 201 }));

  // ---- replay clock and opaque client state
  routes.put('/sessions/:id/state', async ({ user, params, body }) =>
    await sessions.saveState(user.id, id(params.id), body));

  // ---- trades (idempotent by (session_id, seq))
  routes.post('/sessions/:id/trades', async ({ user, params, body }) =>
    await trades.add(user.id, id(params.id), body));
  // Voided trades stay out of the way unless the client asks for them.
  routes.get('/sessions/:id/trades', async ({ user, params, query }) =>
    await trades.list(user.id, id(params.id), query.include === 'voided'));

  routes.patch('/sessions/:id/trades/:tradeId', async ({ user, params, body }) =>
    await trades.patch(user.id, id(params.id), id(params.tradeId), body));

  // ---- across sessions: dashboard, all trades, analytics
  routes.get('/overview', async ({ user, query }) => await history.overview(user.id, query));
  routes.get('/analytics', async ({ user, query }) => await history.analytics(user.id, query));
  const csv = (body: string, file: string) =>
    new Response(body, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${file}.csv"` } });
  routes.get('/analytics/export.csv', async ({ user, query }) => csv(await history.exportAnalytics(user.id, query), 'backtest-analytics'));
  routes.get('/trades', async ({ user, query }) => await history.trades(user.id, query));
  routes.get('/trades/export.csv', async ({ user, query }) =>
    csv(await history.exportCsv(user.id, query), 'backtest-trades'));
  routes.patch('/trades', async ({ user, body }) => await history.tag(user.id, body));

  // ---- what the terminal reports besides trades
  routes.post('/sessions/:id/orders', async ({ user, params, body }) => await history.addOrders(user.id, id(params.id), body));
  routes.post('/sessions/:id/activity', async ({ user, params, body }) => await history.addActivity(user.id, id(params.id), body));

  // ---- journal playbooks (per user)
  routes.get('/playbooks', async ({ user }) => await playbooks.list(user.id));
  routes.post('/playbooks', async ({ user, body }) => Response.json(await playbooks.create(user.id, body), { status: 201 }));
  routes.patch('/playbooks/:id', async ({ user, params, body }) => await playbooks.patch(user.id, id(params.id), body));
  routes.delete('/playbooks/:id', async ({ user, params }) => await playbooks.remove(user.id, id(params.id)));

  // ---- analytics, export, share (filters: symbol, side, tag, playbook, from, to)
  routes.get('/sessions/:id/analytics', async ({ user, params, query }) =>
    await analytics.analytics(user.id, id(params.id), parseFilter(query)));
  routes.get('/sessions/:id/export.csv', async ({ user, params, query }) => {
    const { name, csv } = await analytics.exportCsv(user.id, id(params.id), parseFilter(query));
    const file = name.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 60) || 'session';
    return new Response(csv, {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${file}.csv"` },
    });
  });
  routes.post('/sessions/:id/share', async ({ user, params }) => await analytics.share(user.id, id(params.id)));
  routes.delete('/sessions/:id/share', async ({ user, params }) => await analytics.unshare(user.id, id(params.id)));

  // ---- rewind: move the clock back and void the trades it skipped (practice sessions only)
  routes.post('/sessions/:id/rewind', async ({ user, params, body }) =>
    await sessions.rewind(user.id, id(params.id), body));

  // ---- stored economic events (global; the replay's go-to-news)
  routes.get('/events', async ({ query }) => await events.list(query));

  return routes;
}
