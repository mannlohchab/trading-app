// HTTP for the vendored terminal's replay sessions, mounted at /api/v1/terminal/replay. The
// terminal calls '/api/replay/...'; its API helper rewrites that to '/api/v1/terminal/replay/...'.
// Errors follow the terminal module's shape: {detail, code} (plus fields for validation).
import { Elysia } from 'elysia';
import { z } from 'zod';
import { HttpError } from '../../../http/errors';
import type { UserGuard } from '../../identity';
import type { ReplaySessionService } from '../application/replay-session.service';
import type { ReplayTradeService } from '../application/replay-trade.service';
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
};

export function replayRoutes(deps: {
  sessions: ReplaySessionService;
  trades: ReplayTradeService;
  events: ReplayEventsService;
  requireActiveUser: UserGuard;
}) {
  const { sessions, trades, events } = deps;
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

  // ---- replay clock and opaque client state
  routes.put('/sessions/:id/state', async ({ user, params, body }) =>
    await sessions.saveState(user.id, id(params.id), body));

  // ---- trades (idempotent by (session_id, seq))
  routes.post('/sessions/:id/trades', async ({ user, params, body }) =>
    await trades.add(user.id, id(params.id), body));
  // Voided trades stay out of the way unless the client asks for them.
  routes.get('/sessions/:id/trades', async ({ user, params, query }) =>
    await trades.list(user.id, id(params.id), query.include === 'voided'));

  // ---- rewind: move the clock back and void the trades it skipped (practice sessions only)
  routes.post('/sessions/:id/rewind', async ({ user, params, body }) =>
    await sessions.rewind(user.id, id(params.id), body));

  // ---- stored economic events (global; the replay's go-to-news)
  routes.get('/events', async ({ query }) => await events.list(query));

  return routes;
}
