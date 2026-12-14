import { Elysia } from 'elysia';
import { z } from 'zod';
import { validationError } from '../../../http/validation';
import type { UserGuard } from '../../identity';
import { InvalidNewsQueryError } from '../application/errors';
import { PAGE, type NewsQueryService } from '../application/news-query.service';

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(PAGE.max).optional(),
  cursor: z.string().max(200).optional(),
  /** Coin code, e.g. BTC. */
  asset: z.string().regex(/^[A-Za-z0-9]{2,10}$/, 'Use a coin code such as BTC.').optional(),
  /** Comma-separated codes; matches any, e.g. EUR,USD,EURUSD. */
  assets: z.string().regex(/^[A-Za-z0-9]{2,10}(,[A-Za-z0-9]{2,10}){0,7}$/, 'Use up to 8 comma-separated codes.').optional(),
  publisher: z.string().regex(/^[A-Za-z0-9]{1,50}$/, 'Use a publisher key such as coindesk.').optional(),
  q: z.string().trim().min(2).max(100).optional(),
});
const breakingQuery = z.object({ limit: z.coerce.number().int().min(1).max(PAGE.max).optional() });

export function newsRoutes(deps: { service: NewsQueryService; requireActiveUser: UserGuard }) {
  const { service } = deps;
  const routes = new Elysia({ prefix: '/api/v1/news' }).resolve(({ request }) => deps.requireActiveUser(request));

  routes.onError(({ error, set }) => {
    if (error instanceof InvalidNewsQueryError) { set.status = 400; return validationError({ [error.field]: error.message }); }
  });

  const parse = <S extends z.ZodType>(schema: S, input: unknown): { data: z.infer<S> } | { fields: Record<string, string> } => {
    const parsed = schema.safeParse(input);
    if (parsed.success) return { data: parsed.data };
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) fields[issue.path.join('.') || '(query)'] ??= issue.message;
    return { fields };
  };

  // Newest first, filterable by coin, publisher and search text: ?asset=BTC&publisher=coindesk&q=etf&cursor=…
  routes.get('/', async c => {
    const q = parse(listQuery, c.query);
    if ('fields' in q) return validationError(q.fields);
    c.set.headers['Cache-Control'] = 'private, max-age=30';
    const { assets, ...rest } = q.data;
    return await service.list({ ...rest, assets: assets?.split(',') });
  }, { parse: 'none' });

  // One IST day's stories grouped by market: ?date=YYYY-MM-DD
  routes.get('/day', async c => {
    const q = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.') }), c.query);
    if ('fields' in q) return validationError(q.fields);
    c.set.headers['Cache-Control'] = 'private, max-age=30';
    return await service.day(q.data.date);
  }, { parse: 'none' });

  routes.get('/breaking', async c => {
    const q = parse(breakingQuery, c.query);
    if ('fields' in q) return validationError(q.fields);
    c.set.headers['Cache-Control'] = 'private, max-age=30';
    return ({ articles: await service.breaking(q.data.limit) });
  }, { parse: 'none' });

  routes.get('/sources', async c => ({ sources: await service.sources() }));

  return routes;
}
