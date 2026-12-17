// What the community service asks this API for. Not under /api, so the public proxy never routes
// here, and every call must carry the shared secret.
import { timingSafeEqual } from 'node:crypto';
import { Elysia } from 'elysia';
import { HttpError } from '../../../http/errors';
import type { DailyResearchWriter } from '../application/daily-research';
import type { InstrumentResolver } from '../application/ports';

const normalizeTicker = (input: string) => {
  const symbol = input.trim().toUpperCase().replace(/[\s/\-_.:]/g, '');
  return /^[A-Z0-9]{2,30}$/.test(symbol) ? symbol : null;
};

export function communityInternalRoutes(deps: { secret: string; instruments: InstrumentResolver; research: DailyResearchWriter }) {
  const secret = Buffer.from(deps.secret);
  return new Elysia({ prefix: '/internal/v1/community' })
    .onBeforeHandle(({ request }) => {
      const given = Buffer.from(request.headers.get('x-internal-secret') ?? '');
      if (given.length !== secret.length || !timingSafeEqual(given, secret)) throw new HttpError(401, { error: 'Not allowed.', code: 'UNAUTHENTICATED' });
    })
    // Is this a symbol people can trade here, and on which exchange?
    .get('/instruments/resolve', async ({ query }) => {
      const symbol = normalizeTicker(String(query.symbol ?? ''));
      const exchange = typeof query.exchange === 'string' && query.exchange.trim() ? query.exchange.trim().slice(0, 20) : undefined;
      return { instrument: symbol ? await deps.instruments.resolve(symbol, exchange) : null };
    })
    // The research note tradinggurukul.ai posts for a UTC day.
    .get('/daily-research', async ({ query }) => {
      const day = String(query.day ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
        throw new HttpError(400, { error: 'day must be YYYY-MM-DD.', code: 'VALIDATION_ERROR' });
      }
      const note = await deps.research.write(day);
      if (!note) throw new HttpError(503, { error: 'There is no market data to write from yet.', code: 'RESEARCH_UNAVAILABLE' });
      return note;
    });
}
