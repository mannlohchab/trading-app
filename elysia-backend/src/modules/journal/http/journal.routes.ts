import { Elysia } from 'elysia';
import { z } from 'zod';
import { limitedRequestBody } from '../../../http/limited-body';
import { parseJson, validationError } from '../../../http/validation';
import type { UserGuard } from '../../identity';
import { JournalError, type JournalService } from '../application/journal.service';
import { JOURNAL_LIMITS, TEMPLATES, type TemplateId } from '../domain/journal';

const STATUS = { VALIDATION_ERROR: 400, NOT_FOUND: 404, LIMIT_REACHED: 409 } as const;

const SMALL_BODY = 256 * 1024;
/** A picture as a base64 data URL is about 4/3 of its bytes. */
const IMAGE_BODY = Math.ceil(JOURNAL_LIMITS.imageBytes * 1.4) + 4096;

const position = z.number().finite().min(-1e15).max(1e15);
// Cell values, columns and views are checked by the domain; these bounds only stop odd input early.
const createJournal = z.strictObject({
  template: z.enum(Object.keys(TEMPLATES) as [TemplateId, ...TemplateId[]]).optional(),
  title: z.string().max(200).optional(),
});
const updateJournal = z.strictObject({
  title: z.string().max(200).optional(),
  icon: z.string().max(32).nullable().optional(),
  description: z.string().max(4000).nullable().optional(),
  cover: z.unknown().optional(),
  columns: z.array(z.unknown()).max(JOURNAL_LIMITS.columns + 10).optional(),
  view: z.unknown().optional(),
});
const createEntry = z.strictObject({ values: z.record(z.string(), z.unknown()).optional(), position: position.optional() });
const updateEntry = z.strictObject({ values: z.record(z.string(), z.unknown()).optional(), position: position.optional() });
const uploadImage = z.strictObject({ image: z.string().max(IMAGE_BODY), entryId: z.string().max(64).nullish() });

export function journalRoutes(deps: { service: JournalService; requireActiveUser: UserGuard }) {
  const { service } = deps;
  const routes = new Elysia({ prefix: '/api/v1/journals' })
    .resolve(async ({ request }) => {
      const auth = await deps.requireActiveUser(request);
      const pathname = new URL(request.url).pathname;
      const max = pathname.endsWith('/images') ? IMAGE_BODY : SMALL_BODY;
      const bodyRequest = request.method === 'GET' || request.method === 'DELETE' ? request : await limitedRequestBody(request, max);
      return { ...auth, bodyRequest };
    });
  routes.onError(({ error, set }) => {
    if (error instanceof JournalError) {
      if (error.code === 'VALIDATION_ERROR') { set.status = 400; return validationError(error.fields ?? { '(body)': error.message }); }
      set.status = STATUS[error.code];
      return { error: error.message, code: error.code };
    }
    return undefined;
  });

  /** The user's journals, for the sidebar. */
  routes.get('/', async c => ({ journals: await service.list(c.user.id) }));

  /** A new journal from a template: `live` (the trade-by-trade layout) or `blank`. */
  routes.post('/', async c => {
    const body = await parseJson(c.bodyRequest, createJournal);
    if ('response' in body) return body.response;
    c.set.status = 201;
    return await service.create(c.user.id, body.data);
  }, { parse: 'none' });

  /** The user's main journal, created the first time only. */
  routes.post('/main', async c => await service.openMain(c.user.id));

  /** Makes this the main journal. */
  routes.post('/:id/main', async c => await service.setMain(c.user.id, c.params.id));

  /** The journal with all its rows. */
  routes.get('/:id', async c => await service.get(c.user.id, c.params.id));

  /** Title, icon, description, cover, columns or view. Changing columns returns the converted rows too. */
  routes.patch('/:id', async c => {
    const body = await parseJson(c.bodyRequest, updateJournal);
    if ('response' in body) return body.response;
    return await service.update(c.user.id, c.params.id, body.data);
  }, { parse: 'none' });

  routes.delete('/:id', async c => {
    await service.remove(c.user.id, c.params.id);
    c.set.status = 204;
    return null;
  });

  routes.post('/:id/entries', async c => {
    const body = await parseJson(c.bodyRequest, createEntry);
    if ('response' in body) return body.response;
    c.set.status = 201;
    return { entry: await service.createEntry(c.user.id, c.params.id, body.data) };
  }, { parse: 'none' });

  /** Changes some cells (null clears one) or moves the row. */
  routes.patch('/:id/entries/:entryId', async c => {
    const body = await parseJson(c.bodyRequest, updateEntry);
    if ('response' in body) return body.response;
    return { entry: await service.updateEntry(c.user.id, c.params.id, c.params.entryId, body.data) };
  }, { parse: 'none' });

  routes.post('/:id/entries/:entryId/duplicate', async c => {
    c.set.status = 201;
    return { entry: await service.duplicateEntry(c.user.id, c.params.id, c.params.entryId) };
  });

  routes.delete('/:id/entries/:entryId', async c => {
    await service.removeEntry(c.user.id, c.params.id, c.params.entryId);
    c.set.status = 204;
    return null;
  });

  /** Rows deleted in the last 30 days, and bringing one back. */
  routes.get('/:id/deleted', async c => ({ entries: await service.deletedEntries(c.user.id, c.params.id) }));
  routes.post('/:id/entries/:entryId/restore', async c => ({ entry: await service.restoreEntry(c.user.id, c.params.id, c.params.entryId) }));

  /** A trade screenshot for a row (`entryId`) or a cover picture (no `entryId`), as a base64 data URL. */
  routes.post('/:id/images', async c => {
    const body = await parseJson(c.bodyRequest, uploadImage);
    if ('response' in body) return body.response;
    c.set.status = 201;
    return await service.uploadImage(c.user.id, c.params.id, body.data);
  }, { parse: 'none' });

  /** A picture's bytes. Only its owner can load it (the session cookie rides along with <img>). */
  routes.get('/images/:imageId', async c => {
    const image = await service.image(c.user.id, c.params.imageId);
    if (!image) return Response.json({ error: 'Picture not found.', code: 'NOT_FOUND' }, { status: 404 });
    return new Response(image.data as Uint8Array<ArrayBuffer>, { headers: {
      'Content-Type': image.contentType,
      // A picture never changes (a new upload gets a new id).
      'Cache-Control': 'private, max-age=86400, immutable',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    } });
  });

  return routes;
}
