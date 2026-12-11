// HTTP and WebSocket API for the vendored terminal (frontend/webapp/public/terminal), mounted at
// /api/v1/terminal. The terminal calls '/api/<path>'; its API helper rewrites that to '/api/v1/terminal/<path>'.
// Shapes follow the terminal's own FastAPI server, including errors as {detail, code}.
import { Elysia } from 'elysia';
import { HttpError } from '../../../http/errors';
import type { UserGuard } from '../../identity';
import { MarketError } from '../../market/application/errors';
import type { LiveMarketHub, ServerMessage } from '../../market/application/live-market.hub';
import { WS_LIMITS } from '../../market/http/market.routes';
import { TerminalDocError, type TerminalDocsService } from '../application/terminal-docs.service';
import { TerminalMarketError, type TerminalMarketService } from '../application/terminal-market.service';
import { logoSvg } from '../domain/logo';
import { terminalKey, parseTerminalKey, toTerminalTick } from '../domain/terminal-shapes';

/** Account actions that belong to our identity module (Better Auth), passed in by the composition root. */
export type TerminalAccount = {
  signOut(headers: Headers): Promise<Response>;
  updateName(headers: Headers, name: string): Promise<void>;
  changePassword(headers: Headers, currentPassword: string, newPassword: string): Promise<void>;
};

type Deps = { docs: TerminalDocsService; market: TerminalMarketService; hub: LiveMarketHub; requireActiveUser: UserGuard; account: TerminalAccount };

const PREFIX = '/api/v1/terminal';
const MARKET_STATUS = { INVALID_REQUEST: 400, UNKNOWN_EXCHANGE: 404, UNKNOWN_SYMBOL: 404, PROVIDER_UNAVAILABLE: 503 } as const;
const DOC_STATUS = { UNKNOWN_KIND: 404, NOT_FOUND: 404, TOO_LARGE: 413 } as const;
const TERMINAL_MARKET_STATUS = { UNKNOWN_INSTRUMENT: 404, UNSUPPORTED_TIMEFRAME: 400 } as const;

const detail = (status: number, message: string, code?: string) =>
  Response.json({ detail: message, ...(code ? { code } : {}) }, { status });

/** Maps every expected failure to the terminal's error shape; anything else falls through to the app's handler. */
function toTerminalError(error: unknown): Response | undefined {
  if (error instanceof HttpError) return detail(error.status, error.payload.error, typeof error.payload.code === 'string' ? error.payload.code : undefined);
  if (error instanceof TerminalDocError) return detail(DOC_STATUS[error.code], error.message, error.code);
  if (error instanceof TerminalMarketError) return detail(TERMINAL_MARKET_STATUS[error.code], error.message, error.code);
  if (error instanceof MarketError) return detail(MARKET_STATUS[error.code], error.message, error.code);
  return undefined;
}

const docId = (raw: string) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new TerminalDocError('NOT_FOUND', 'Not found');
  return id;
};
const num = (raw: string | undefined) => (raw === undefined || raw === '' || !Number.isFinite(Number(raw)) ? undefined : Number(raw));
const object = (body: unknown) => (body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {});

/** What the terminal shows as its data source. There is one: our backend's live market data. */
const DATA_SOURCE = { pref: 'auto', active: 'api', api_available: true, label: 'TradingGurukul market data · live', warning: null };

export function terminalRoutes(deps: Deps) {
  const { docs, market, hub } = deps;

  // Open to signed-out visitors: the terminal asks who is signed in before showing anything.
  const open = new Elysia({ prefix: PREFIX })
    .get('/auth/me', async ({ request }) => {
      const signedIn = await deps.requireActiveUser(request).catch(() => null);
      if (!signedIn) return { user: null, first_run: false };
      const { user } = signedIn;
      return {
        user: { id: user.id, email: user.email, name: user.name, role: 'user', verified: true, plan: 'free', created: Math.floor(new Date(user.createdAt).getTime() / 1000) },
        first_run: false, platform_feed: false, mt5: false, mt5_dir: '', own_broker: false,
        data_source: DATA_SOURCE, live_trading_enabled: false, no_login: false,
      };
    })
    .post('/auth/logout', ({ request }) => deps.account.signOut(request.headers));

  const routes = new Elysia({ prefix: PREFIX })
    .onError(({ error }) => toTerminalError(error))
    .resolve(({ request }) => deps.requireActiveUser(request));

  // ---- account
  routes.get('/auth/sessions', () => []);
  routes.post('/auth/profile', async ({ request, body }) => {
    await deps.account.updateName(request.headers, String(object(body).name ?? '').trim().slice(0, 60));
    return { ok: true };
  });
  routes.post('/auth/password', async ({ request, body }) => {
    const b = object(body);
    await deps.account.changePassword(request.headers, String(b.old ?? ''), String(b.new ?? ''));
    return { ok: true };
  });

  // ---- instruments and market data
  routes.get('/instruments/search', ({ query }) =>
    market.search({ q: query.q, exch: query.exch || undefined, type: query.type || undefined, limit: num(query.limit) }));
  routes.get('/instruments/get', ({ query }) => market.instrument(query.key ?? ''));
  routes.get('/history', ({ query }) =>
    market.history({ key: query.key ?? '', tf: query.tf ?? '1D', start: num(query.start), end: num(query.end) }));
  // Registered before the 501 catch-all below, so it outranks routes.all('/*').
  routes.get('/history/coverage', ({ query }) => market.coverage(query.key ?? ''));
  routes.get('/quote', ({ query }) => market.quotes((query.keys ?? '').split(',')));
  routes.get('/logo/*', ({ params, set }) => {
    set.headers['Content-Type'] = 'image/svg+xml';
    set.headers['Cache-Control'] = 'private, max-age=86400';
    return logoSvg(decodeURIComponent(params['*']));
  });

  // ---- saved documents and the shared script library
  routes.get('/docs/:kind', ({ user, params, query }) => docs.list(user.id, params.kind, query.include === 'data'));
  routes.get('/docs/:kind/:id', ({ user, params }) => docs.get(user.id, params.kind, docId(params.id)));
  routes.post('/docs/:kind', ({ user, params, body }) => docs.create(user.id, params.kind, object(body)));
  routes.put('/docs/:kind/:id', ({ user, params, body }) => docs.update(user.id, params.kind, docId(params.id), object(body)));
  routes.delete('/docs/:kind/:id', ({ user, params }) => docs.delete(user.id, params.kind, docId(params.id)));
  routes.get('/docs/:kind/:id/versions', ({ user, params }) => docs.versions(user.id, params.kind, docId(params.id)));
  routes.get('/library/scripts', () => docs.library());
  routes.get('/library/scripts/:id/use', ({ params }) => docs.useLibraryScript(docId(params.id)));

  // ---- not built yet: empty answers where the terminal reads them on start-up, so its shell still loads
  routes.get('/data/source', () => DATA_SOURCE);
  routes.post('/data/source', () => DATA_SOURCE);
  routes.get('/data/fx', () => ({ oanda: {} }));
  routes.get('/broker/status', () => ({ own: null, platform_access: false, live_trading_enabled: false, supported: [], planned: [] }));
  routes.get('/watchlists/presets', () => []);
  routes.get('/events', () => ({ news: [], events: [], sector: null, errors: [], note: '', sources: [] }));
  routes.get('/alerts', () => []);
  routes.get('/alerts/events', () => []);
  routes.get('/alerts/channels', () => ({ app: true, browser: true, webhook: false, email: false, telegram: false, notes: 'Alerts are not available yet.' }));
  routes.get('/paper/chart', () => ({ meta: {}, positions: [], orders: [], fills: [] }));
  routes.all('/*', () => detail(501, 'Not available yet', 'NOT_IMPLEMENTED'));

  return new Elysia().use(open).use(routes).use(liveRoute(deps));
}

/**
 * The terminal's live feed at /api/v1/terminal/ws, bridged onto our LiveMarketHub. Client → server:
 * {"op":"sub","keys":[...]}, {"op":"unsub","keys":[...]}, {"op":"ping"}. Server → client: hello,
 * ticks {key: tick} (a snapshot after each sub, then every update) and pong. Unauthenticated
 * connections are closed with 4401, which the terminal treats as signed out.
 */
function liveRoute(deps: Deps) {
  const { hub, market } = deps;
  type State = { clientId: number | null; queue: unknown[]; lastTick: number | null; windowStart: number; messages: number };
  const connections = new WeakMap<object, State>();
  const topicFor = (key: string) => { const k = parseTerminalKey(key); return k ? `ticker:${k.exchange}:${k.symbol}` : null; };
  const keysOf = (raw: unknown) => (Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string').slice(0, 100) : []);

  return new Elysia({ prefix: PREFIX }).ws('/ws', {
    async open(ws) {
      const state: State = { clientId: null, queue: [], lastTick: null, windowStart: Date.now(), messages: 0 };
      connections.set(ws.raw, state);
      const send = (message: unknown) => {
        if ((ws.raw as unknown as Pick<Bun.ServerWebSocket<unknown>, 'getBufferedAmount'>).getBufferedAmount() > WS_LIMITS.maxBufferedBytes) {
          ws.close(1013, 'Client too slow');
          return;
        }
        ws.send(JSON.stringify(message));
      };
      const signedIn = await deps.requireActiveUser(ws.data.request).catch(() => null);
      if (!connections.has(ws.raw)) return; // closed while we checked the session
      if (!signedIn) return ws.close(4401, 'Sign in to continue.');

      state.clientId = hub.connect((message: ServerMessage) => {
        if (message.type !== 'ticker') return;
        state.lastTick = message.data.time / 1000;
        send({ type: 'ticks', data: { [terminalKey(message.data.exchange, message.data.symbol)]: toTerminalTick(message.data, Date.now()) } });
      });
      send({ type: 'hello', stream: 'tradinggurukul', state: 'live' });
      for (const message of state.queue.splice(0)) handle(message);

      function handle(body: unknown) {
        const command = body as { op?: unknown; keys?: unknown } | null;
        const clientId = state.clientId!;
        if (command?.op === 'sub') {
          const keys = keysOf(command.keys);
          const topics = keys.map(topicFor).filter((t): t is string => t !== null);
          if (!topics.length) return;
          void hub.subscribe(clientId, topics);
          // The current quote straight away, so the chart and watchlist need not wait for the next tick.
          void market.quotes(keys).then(quotes => {
            const data: Record<string, unknown> = {};
            for (const [key, q] of Object.entries(quotes)) {
              const row = q as { ltp?: number; error?: string };
              if (row.ltp !== undefined && !row.error) data[key] = { ...row, mode: 'FULL', t: Date.now() / 1000, rx: Date.now() / 1000 };
            }
            if (Object.keys(data).length && connections.has(ws.raw)) send({ type: 'ticks', data });
          }).catch(() => undefined);
        } else if (command?.op === 'unsub') {
          hub.unsubscribe(clientId, keysOf(command.keys).map(topicFor).filter((t): t is string => t !== null));
        } else if (command?.op === 'ping') {
          send({ type: 'pong', t: Date.now() / 1000, feed: 'live', last_tick: state.lastTick });
        }
      }
      (state as State & { handle?: (b: unknown) => void }).handle = handle;
    },
    message(ws, message) {
      const state = connections.get(ws.raw) as (State & { handle?: (b: unknown) => void }) | undefined;
      if (!state) return;
      const now = Date.now();
      if (now - state.windowStart > WS_LIMITS.windowMs) { state.windowStart = now; state.messages = 0; }
      if (++state.messages > WS_LIMITS.messagesPerWindow) return ws.close(1008, 'Too many messages');
      if (ArrayBuffer.isView(message) || message instanceof ArrayBuffer) return ws.close(1009, 'Message too large or not text');
      let body: unknown = message;
      if (typeof message === 'string') { try { body = JSON.parse(message); } catch { return; } }
      if (state.handle) state.handle(body);
      else state.queue.push(body); // still checking the session
    },
    close(ws) {
      const state = connections.get(ws.raw);
      if (state?.clientId != null) hub.disconnect(state.clientId);
      connections.delete(ws.raw);
    },
  });
}
