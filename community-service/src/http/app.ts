// The Express app. Three surfaces:
//   /v1/*        the community API. Only the Elysia gateway calls it: every request carries the
//                shared secret and the signed-in user the gateway authenticated.
//   /media/*     images and HLS video files, public (links hold an unguessable id).
//   /internal/*  operations for the gateway and for ops (shared secret, no user).
import { timingSafeEqual } from 'node:crypto';
import express, { type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { contentTypeOf, SERVABLE_FILE } from '../domain/media';
import { displayName, isUuid, PAGE, REPLY_PAGE, safeImageUrl } from '../domain/rules';
import { MediaError, type MediaService } from '../media/media.service';
import type { MediaStorage } from '../media/storage';
import type { CommunityRepository } from '../repository';
import type { DailyResearch } from '../research/daily-research';
import { CommunityError, FEED_TABS, PROFILE_KINDS, type CommunityService, type Viewer } from '../service';

export type AppDeps = {
  service: CommunityService;
  media: MediaService;
  repo: CommunityRepository;
  storage: MediaStorage;
  research: DailyResearch;
  internalSecret: string;
  /** Media link origin when the gateway does not send one. */
  publicBaseUrl: string;
  imageMaxBytes: number;
  status?: () => Record<string, unknown>;
  log?: (level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>) => void;
};

const STATUS = { VALIDATION_ERROR: 400, FORBIDDEN: 403, NOT_FOUND: 404, PAYLOAD_TOO_LARGE: 413, RATE_LIMITED: 429, UNAVAILABLE: 503 } as const;

const validationError = (res: Response, fields: Record<string, string>) =>
  res.status(400).json({ error: 'Some fields are invalid.', code: 'VALIDATION_ERROR', fields });

function parse<S extends z.ZodType>(schema: S, value: unknown, res: Response, where: '(body)' | '(query)'): z.infer<S> | undefined {
  const parsed = schema.safeParse(value ?? {});
  if (parsed.success) return parsed.data;
  const fields: Record<string, string> = {};
  for (const issue of parsed.error.issues) fields[issue.path.join('.') || where] ??= issue.message;
  validationError(res, fields);
  return undefined;
}

const feedQuery = z.object({
  tab: z.enum(FEED_TABS).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE.max).optional(),
  author: z.string().max(64).optional(),
  kind: z.enum(PROFILE_KINDS).optional(),
  symbol: z.string().max(40).optional(),
  exchange: z.string().max(20).optional(),
});
const pageQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(REPLY_PAGE.max).optional(),
});
// Lengths are checked again (after clean-up) by the domain; these bounds only stop oversized input early.
const createPost = (imageChars: number) => z.object({
  content: z.string().max(20_000).nullish(),
  symbol: z.string().max(40).nullish(),
  exchange: z.string().max(20).nullish(),
  /** Base64 data URL of a JPEG, PNG, WebP or GIF (older app builds; new clients upload to /media). */
  image: z.string().max(imageChars).nullish(),
  imageUrl: z.string().max(imageChars).nullish(),
  mediaIds: z.array(z.string().max(64)).max(8).nullish(),
  parentId: z.string().max(64).nullish(),
});
const editPost = z.object({ content: z.string().max(20_000) });
const createComment = z.object({ content: z.string().max(8_000), parentId: z.string().max(64).nullish() });
const report = z.object({ reason: z.string().trim().min(1).max(100), details: z.string().max(2_000).nullish() });
const runResearch = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), force: z.boolean().optional() });

type Locals = { viewer: Viewer };
const viewerOf = (res: Response) => (res.locals as Locals).viewer;
/** Express 5 types a path parameter as possibly repeated; ours never are. */
const param = (req: Request, name: string): string => {
  const value = req.params[name];
  return Array.isArray(value) ? value.join('/') : (value ?? '');
};

export function createApp(deps: AppDeps) {
  const { service } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('query parser', 'simple');

  const secret = Buffer.from(deps.internalSecret);
  const requireSecret: RequestHandler = (req, res, next) => {
    const given = Buffer.from(String(req.get('x-internal-secret') ?? ''));
    if (given.length !== secret.length || !timingSafeEqual(given, secret)) {
      res.status(401).json({ error: 'This service only accepts requests from the TradingGurukul API.', code: 'UNAUTHENTICATED' });
      return;
    }
    next();
  };

  /** What the gateway last told us about each user, so the mirror is only written when something changed. */
  const seenProfiles = new Map<string, string>();
  const identify: RequestHandler = (req, res, next) => {
    const id = req.get('x-user-id');
    if (!isUuid(id)) {
      res.status(400).json({ error: 'The gateway did not identify the user.', code: 'BAD_GATEWAY_REQUEST' });
      return;
    }
    const encoded = req.get('x-user-profile') ?? '';
    if (seenProfiles.get(id) !== encoded) {
      let profile: { username?: string | null; name?: string | null; firstName?: string | null; lastName?: string | null; avatar?: string | null } = {};
      try { profile = JSON.parse(Buffer.from(encoded, 'base64url').toString() || '{}'); } catch { /* an unreadable profile leaves the name at its default */ }
      deps.repo.upsertUser({
        id: id.toLowerCase(),
        username: typeof profile.username === 'string' ? profile.username.slice(0, 60) || null : null,
        displayName: displayName(profile),
        avatarUrl: safeImageUrl(typeof profile.avatar === 'string' ? profile.avatar.slice(0, 2000) : null),
      });
      if (seenProfiles.size > 50_000) seenProfiles.clear();
      seenProfiles.set(id, encoded);
    }
    const base = req.get('x-public-base-url');
    (res.locals as Locals).viewer = { id: id.toLowerCase(), publicBaseUrl: base && /^https?:\/\/[^\s/]+$/.test(base) ? base : deps.publicBaseUrl };
    next();
  };

  // --- Health --------------------------------------------------------------------------------

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'tradinggurukul-community', video: deps.media.videoEnabled, ...deps.status?.() });
  });

  // --- Public media --------------------------------------------------------------------------

  app.get('/media/:id/*file', (req, res, next) => {
    const id = param(req, 'id');
    const file = param(req, 'file');
    const media = isUuid(id) && SERVABLE_FILE.test(file) ? deps.repo.servableMedia(id) : null;
    // An image is one file; a video is its playlists, segments and poster.
    if (!media || (media.kind === 'image' ? file !== media.file : file.startsWith('image.'))) {
      res.status(404).json({ error: 'Media not found.', code: 'NOT_FOUND' });
      return;
    }
    res.set({
      'Content-Type': contentTypeOf(file),
      // Files never change (new media means a new id), but hiding a post must take effect: keep it short-ish.
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    });
    res.sendFile(file, { root: deps.storage.dir(id), dotfiles: 'deny', cacheControl: false }, error => {
      if (!error) return;
      if (res.headersSent) { res.destroy(); return; }
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT' || (error as { status?: number }).status === 404;
      if (missing) res.status(404).type('json').json({ error: 'Media not found.', code: 'NOT_FOUND' });
      else next(error);
    });
  });

  // --- Internal operations -------------------------------------------------------------------

  const internal = express.Router();
  internal.use(requireSecret, express.json({ limit: '16kb' }));
  internal.post('/research/run', async (req, res) => {
    const body = parse(runResearch, req.body, res, '(body)');
    if (!body) return;
    res.json(await deps.research.run({ day: body.day, force: body.force }));
  });
  // An account asked to be deleted: hide what it posted (the request can still be cancelled by signing in again).
  internal.post('/users/:id/deactivate', (req, res) => {
    const id = param(req, 'id');
    const deactivated = isUuid(id) && deps.repo.deactivateUser(id.toLowerCase());
    seenProfiles.delete(id);
    res.json({ deactivated });
  });
  // The account is gone for good: remove everything it posted, liked, saved and followed.
  internal.delete('/users/:id', async (req, res) => {
    const id = param(req, 'id');
    const removed = isUuid(id) && deps.repo.deleteUser(id.toLowerCase());
    seenProfiles.delete(id);
    if (removed) void deps.media.sweep().catch(() => {});
    res.json({ removed });
  });
  const setPick = (pick: boolean): RequestHandler => (req, res) => {
    const id = param(req, 'id');
    if (!isUuid(id) || !deps.repo.setEditorsPick(id, pick)) { res.status(404).json({ error: 'Post not found.', code: 'NOT_FOUND' }); return; }
    res.json({ isEditorsPick: pick });
  };
  internal.put('/posts/:id/editors-pick', setPick(true));
  internal.delete('/posts/:id/editors-pick', setPick(false));
  // A moderator looked at a post the reports hid and found it fine: show it again and close its reports.
  internal.post('/posts/:id/unhide', (req, res) => {
    const id = param(req, 'id');
    if (!isUuid(id) || !deps.repo.unhidePost(id)) { res.status(404).json({ error: 'Post not found.', code: 'NOT_FOUND' }); return; }
    res.json({ hidden: false });
  });
  app.use('/internal', internal);

  // --- Community API -------------------------------------------------------------------------

  const api = express.Router();
  api.use(requireSecret, identify);

  const smallJson = express.json({ limit: '64kb' });
  // A legacy inline image is base64 (4 characters per 3 bytes) inside the JSON body.
  const imageChars = Math.ceil(deps.imageMaxBytes / 3) * 4 + 200;
  const postJson = express.json({ limit: imageChars + 64 * 1024 });

  // Feeds: ?tab=foryou|editors|following|saved, narrowed by &author=<userId>[&kind=posts|replies|media] or &symbol=BTCUSDT[&exchange=BINANCE].
  api.get('/feed', async (req, res) => {
    const q = parse(feedQuery, req.query, res, '(query)');
    if (!q) return;
    const { author, ...rest } = q;
    res.json(await service.feed(viewerOf(res), { ...rest, authorId: author }));
  });

  api.post('/posts', postJson, async (req, res) => {
    const body = parse(createPost(imageChars), req.body, res, '(body)');
    if (!body) return;
    const { image, imageUrl, ...rest } = body;
    res.status(201).json({ post: await service.createPost(viewerOf(res), { ...rest, image: image ?? imageUrl }) });
  });

  api.get('/posts/:id', (req, res) => { res.json(service.getPost(viewerOf(res), param(req, 'id'))); });

  api.get('/posts/:id/thread', (req, res) => {
    const q = parse(pageQuery, req.query, res, '(query)');
    if (q) res.json(service.thread(viewerOf(res), param(req, 'id'), q));
  });

  api.get('/posts/:id/replies', (req, res) => {
    const q = parse(pageQuery, req.query, res, '(query)');
    if (q) res.json(service.replies(viewerOf(res), param(req, 'id'), q));
  });

  api.patch('/posts/:id', smallJson, (req, res) => {
    const body = parse(editPost, req.body, res, '(body)');
    if (body) res.json({ post: service.editPost(viewerOf(res), param(req, 'id'), body.content) });
  });

  api.delete('/posts/:id', async (req, res) => {
    await service.deletePost(viewerOf(res), param(req, 'id'));
    res.status(204).end();
  });

  // Likes, saves and follows are idempotent: PUT sets, DELETE clears.
  api.put('/posts/:id/like', (req, res) => { res.json(service.setLike(viewerOf(res), param(req, 'id'), true)); });
  api.delete('/posts/:id/like', (req, res) => { res.json(service.setLike(viewerOf(res), param(req, 'id'), false)); });
  api.put('/posts/:id/bookmark', (req, res) => { res.json(service.setBookmark(viewerOf(res), param(req, 'id'), true)); });
  api.delete('/posts/:id/bookmark', (req, res) => { res.json(service.setBookmark(viewerOf(res), param(req, 'id'), false)); });

  // Comments: replies under the names older app builds use.
  api.get('/posts/:id/comments', (req, res) => {
    const q = parse(pageQuery, req.query, res, '(query)');
    if (q) res.json(service.comments(viewerOf(res), param(req, 'id'), q));
  });
  api.post('/posts/:id/comments', smallJson, async (req, res) => {
    const body = parse(createComment, req.body, res, '(body)');
    if (body) res.status(201).json({ comment: await service.addComment(viewerOf(res), param(req, 'id'), body) });
  });
  api.delete('/comments/:id', async (req, res) => {
    await service.deleteComment(viewerOf(res), param(req, 'id'));
    res.status(204).end();
  });

  api.post('/posts/:id/report', smallJson, (req, res) => {
    const body = parse(report, req.body, res, '(body)');
    if (body) res.status(201).json(service.report(viewerOf(res), param(req, 'id'), body));
  });

  api.get('/users/:id', (req, res) => { res.json(service.user(viewerOf(res), param(req, 'id'))); });
  api.put('/users/:id/follow', (req, res) => { res.json(service.setFollow(viewerOf(res), param(req, 'id'), true)); });
  api.delete('/users/:id/follow', (req, res) => { res.json(service.setFollow(viewerOf(res), param(req, 'id'), false)); });

  // Uploads: multipart/form-data with one `file` field. The file is streamed to disk, never held in memory.
  const upload = multer({
    storage: multer.diskStorage({ destination: deps.storage.tmpDir, filename: (_req, _file, done) => done(null, crypto.randomUUID()) }),
    limits: { fileSize: deps.media.maxUploadBytes, files: 1, fields: 4, parts: 6 },
  }).single('file');
  api.post('/media', upload, async (req, res) => {
    if (!req.file) { validationError(res, { file: 'Attach a file in the "file" field.' }); return; }
    const media = await deps.media.ingestUpload(viewerOf(res).id, req.file.path, req.file.size);
    res.status(201).json({ media: service.mediaView(viewerOf(res), media) });
  });
  api.get('/media/:id', (req, res) => { res.json({ media: service.mediaStatus(viewerOf(res), param(req, 'id')) }); });
  api.delete('/media/:id', async (req, res) => {
    await service.discardMedia(viewerOf(res), param(req, 'id'));
    res.status(204).end();
  });

  app.use('/v1', api);

  app.use((_req, res) => { res.status(404).json({ error: 'Not found' }); });

  const onError: ErrorRequestHandler = (error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) { res.destroy(); return; }
    if (error instanceof CommunityError) {
      if (error.code === 'VALIDATION_ERROR') { validationError(res, error.fields ?? { '(body)': error.message }); return; }
      res.status(STATUS[error.code]).json({ error: error.message, code: error.code });
      return;
    }
    if (error instanceof MediaError) {
      if (error.code === 'VALIDATION_ERROR') { validationError(res, { file: error.message }); return; }
      res.status(STATUS[error.code]).json({ error: error.message, code: error.code });
      return;
    }
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: `Files must be under ${Math.round(deps.media.maxUploadBytes / 1024 / 1024)} MB.`, code: 'PAYLOAD_TOO_LARGE' });
        return;
      }
      validationError(res, { file: 'Attach one file in the "file" field.' });
      return;
    }
    const known = error as { type?: string; status?: number; message?: string };
    if (known.type === 'entity.too.large') { res.status(413).json({ error: 'Request body is too large.', code: 'PAYLOAD_TOO_LARGE' }); return; }
    if (known.type === 'entity.parse.failed' || (known.status === 400 && known.type)) { res.status(400).json({ error: 'Request body must be JSON.', code: 'INVALID_JSON' }); return; }
    // busboy's errors for a malformed or cut-off multipart body.
    if (/multipart|boundary|unexpected end of form/i.test(known.message ?? '')) { validationError(res, { file: 'The upload was not a valid form.' }); return; }
    deps.log?.('error', 'Unhandled error', { method: req.method, path: req.path, error: error instanceof Error ? error.stack ?? error.message : String(error) });
    res.status(500).json({ error: 'Internal server error' });
  };
  app.use(onError);

  return app;
}
