// The community gateway. Elysia is only the middle here: it checks the session, tells the
// community service who is asking, and streams the request and the answer through unchanged.
//
//   /api/v1/community/*        → <service>/v1/*      signed-in, ACTIVE users only
//   /api/v1/community-media/*  → <service>/media/*   public (image, HLS playlist and segment links)
import { Elysia } from 'elysia';
import type { UserGuard } from '../../identity';
import type { AuthorProfile, AuthorProfiles, CommunityUpstream } from '../application/ports';

type Fetcher = (url: string, init?: RequestInit & { duplex?: 'half' }) => Promise<Response>;

const API_PREFIX = '/api/v1/community';
const MEDIA_PREFIX = '/api/v1/community-media';

/** Request headers the service needs. Cookies and tokens stop here. */
const REQUEST_HEADERS = ['accept', 'content-type', 'range', 'if-none-match', 'if-modified-since', 'if-range'];
/** Response headers passed back to the client. */
const RESPONSE_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified'];
const MEDIA_RESPONSE_HEADERS = [...RESPONSE_HEADERS, 'content-security-policy', 'x-content-type-options'];

const unavailable = () => Response.json({ error: 'The community is temporarily unavailable. Try again in a moment.', code: 'COMMUNITY_UNAVAILABLE' }, { status: 503 });

const PROFILE_TTL_MS = 60_000;

export function communityGatewayRoutes(deps: {
  requireActiveUser: UserGuard;
  profiles: AuthorProfiles;
  upstream: CommunityUpstream;
  /** Public origin of this API: media links in answers start with it. */
  publicBaseUrl: string;
  fetch?: Fetcher;
  now?: () => number;
}) {
  const send: Fetcher = deps.fetch ?? fetch;
  const base = deps.upstream.url.replace(/\/+$/, '');
  const now = deps.now ?? Date.now;

  // The author line rarely changes; one lookup a minute per user is enough.
  const profileCache = new Map<string, { encoded: string; until: number }>();
  const encodedProfile = async (userId: string, fallback: AuthorProfile) => {
    const hit = profileCache.get(userId);
    if (hit && hit.until > now()) return hit.encoded;
    const profile = (await deps.profiles.find(userId).catch(() => null)) ?? fallback;
    const encoded = Buffer.from(JSON.stringify(profile)).toString('base64url');
    if (profileCache.size > 20_000) profileCache.clear();
    profileCache.set(userId, { encoded, until: now() + PROFILE_TTL_MS });
    return encoded;
  };

  const forward = async (request: Request, path: string, identity: Record<string, string>, passHeaders: string[]) => {
    const headers = new Headers(identity);
    for (const name of REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null;
    let upstream: Response;
    try {
      upstream = await send(`${base}${path}${new URL(request.url).search}`, {
        method: request.method,
        headers,
        // Streamed, never buffered: a video upload passes through in chunks.
        ...(hasBody && { body: request.body, duplex: 'half' as const }),
        redirect: 'manual',
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal.aborted) throw error;
      console.warn('[community] the community service did not answer:', error instanceof Error ? error.message : error);
      return unavailable();
    }
    // The service rejecting our secret is a deployment mistake, not something the user did.
    if (upstream.status === 401) {
      console.error('[community] the community service rejected the shared secret (COMMUNITY_SERVICE_SECRET differs between the two)');
      void upstream.body?.cancel();
      return unavailable();
    }
    const out = new Headers();
    for (const name of passHeaders) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  };

  const api = new Elysia({ prefix: API_PREFIX })
    .resolve(({ request }) => deps.requireActiveUser(request))
    .all('/*', async ({ request, user }) => {
      const path = new URL(request.url).pathname.slice(API_PREFIX.length);
      const profile = await encodedProfile(user.id, {
        username: (user as { username?: string | null }).username ?? null, name: user.name ?? null, firstName: null, lastName: null, avatar: user.image ?? null,
      });
      return forward(request, `/v1${path}`, {
        'x-internal-secret': deps.upstream.secret,
        'x-user-id': user.id,
        'x-user-profile': profile,
        'x-public-base-url': deps.publicBaseUrl.replace(/\/+$/, ''),
      }, RESPONSE_HEADERS);
    }, { parse: 'none' });

  // Media, without a session: image components and video players can't attach one. Ids are random
  // UUIDs, and the service only serves media of visible posts by active users.
  const media = new Elysia({ prefix: MEDIA_PREFIX })
    .get('/*', async ({ request, set }) => {
      const path = new URL(request.url).pathname.slice(MEDIA_PREFIX.length);
      // Players on other origins (the mobile app's web view, a CDN) may load these.
      set.headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
      set.headers['Access-Control-Allow-Origin'] = '*';
      delete set.headers['Access-Control-Allow-Credentials'];
      return forward(request, `/media${path}`, {}, MEDIA_RESPONSE_HEADERS);
    });

  return new Elysia().use(media).use(api);
}
