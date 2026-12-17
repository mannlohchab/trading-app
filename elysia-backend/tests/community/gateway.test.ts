// The community gateway against a stand-in for the Express community service: what is forwarded,
// what is held back, and what comes back.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { userProfiles } from '../../src/db/schema';
import { client, createTestApp, TEST_COMMUNITY_SECRET, TEST_ORIGIN } from '../helpers/test-app';
import { activeUser, pendingUser } from '../helpers/users';

type Seen = { method: string; path: string; search: string; headers: Record<string, string>; body: Uint8Array };

let t: Awaited<ReturnType<typeof createTestApp>>;
let asha: Awaited<ReturnType<typeof activeUser>>;
let upstream: ReturnType<typeof Bun.serve>;
let seen: Seen[] = [];
/** What the stand-in answers; reset before each test. */
let answer: (request: Seen) => Response | Promise<Response>;

beforeAll(async () => {
  upstream = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      const record: Seen = { method: request.method, path: url.pathname, search: url.search, headers: Object.fromEntries(request.headers), body: new Uint8Array(await request.arrayBuffer()) };
      seen.push(record);
      return answer(record);
    },
  });
  t = await createTestApp({ community: { url: `http://127.0.0.1:${upstream.port}`, deactivateRetryMs: [20, 20] } });
  await t.market.catalog.sync('BINANCE');
  asha = await activeUser(t, 'Asha Trader');
});
afterAll(async () => {
  await upstream.stop(true);
  await t.close();
});
beforeEach(() => {
  seen = [];
  answer = () => Response.json({ ok: true });
});

const profileOf = (request: Seen) => JSON.parse(Buffer.from(request.headers['x-user-profile']!, 'base64url').toString());

describe('who gets through', () => {
  test('a session and a verified phone are required; nothing reaches the service otherwise', async () => {
    expect((await client(t.app).get('/api/v1/community/feed')).status).toBe(401);
    const pending = await pendingUser(t);
    const denied = await pending.c.get('/api/v1/community/feed');
    expect([denied.status, denied.body.code]).toEqual([403, 'PHONE_VERIFICATION_REQUIRED']);
    expect((await client(t.app).post('/api/v1/community/media', {})).status).toBe(401);
    expect(seen).toEqual([]);
  });

  test('the service is told who is asking; the browser’s cookie is not passed on', async () => {
    const res = await asha.c.get('/api/v1/community/feed?tab=following&limit=5');
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect([request!.method, request!.path, request!.search]).toEqual(['GET', '/v1/feed', '?tab=following&limit=5']);
    expect(request!.headers).toMatchObject({ 'x-internal-secret': TEST_COMMUNITY_SECRET, 'x-user-id': asha.user.id, 'x-public-base-url': TEST_ORIGIN });
    expect(profileOf(request!)).toMatchObject({ name: 'Asha Trader', firstName: null, lastName: null });
    expect(request!.headers.cookie).toBeUndefined();
    expect(request!.headers.authorization).toBeUndefined();
    expect(request!.headers.origin).toBeUndefined();
  });

  test('a client cannot pose as someone else or as the gateway by sending the identity headers itself', async () => {
    const res = await t.app.request('/api/v1/community/feed', {
      headers: { Cookie: asha.c.cookie, Origin: TEST_ORIGIN, 'x-user-id': '00000000-0000-4000-8000-000000000001', 'x-internal-secret': 'guess', 'x-user-profile': 'e30', 'x-public-base-url': 'https://evil.example' },
    });
    expect(res.status).toBe(200);
    expect(seen[0]!.headers).toMatchObject({ 'x-user-id': asha.user.id, 'x-internal-secret': TEST_COMMUNITY_SECRET, 'x-public-base-url': TEST_ORIGIN });
    expect(profileOf(seen[0]!).name).toBe('Asha Trader');
  });

  test('the author line comes from the profile (name, username, picture)', async () => {
    const ravi = await activeUser(t, 'Ravi Analyst');
    await t.db.insert(userProfiles).values({ userId: ravi.user.id, firstName: 'Ravi', lastName: 'Kumar', profileImageUrl: 'https://cdn.example.com/ravi.png' })
      .onConflictDoUpdate({ target: userProfiles.userId, set: { firstName: 'Ravi', lastName: 'Kumar', profileImageUrl: 'https://cdn.example.com/ravi.png' } });
    await ravi.c.get('/api/v1/community/feed');
    expect(profileOf(seen[0]!)).toMatchObject({ name: 'Ravi Analyst', firstName: 'Ravi', lastName: 'Kumar', avatar: 'https://cdn.example.com/ravi.png' });
    // Looked up once a minute per user, not on every request.
    await t.db.update(userProfiles).set({ firstName: 'Changed' }).where(eq(userProfiles.userId, ravi.user.id));
    await ravi.c.get('/api/v1/community/feed');
    expect(profileOf(seen[1]!).firstName).toBe('Ravi');
  });
});

describe('what passes through', () => {
  test('method, path, query and JSON body go out; status, body and content type come back', async () => {
    answer = request => Response.json({ post: { id: 'p1', echo: JSON.parse(new TextDecoder().decode(request.body)) } }, { status: 201 });
    const created = await asha.c.post('/api/v1/community/posts', { content: 'BTC reclaimed the 200-day MA', symbol: 'BTCUSDT' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ post: { id: 'p1', echo: { content: 'BTC reclaimed the 200-day MA', symbol: 'BTCUSDT' } } });
    expect(created.headers.get('content-type')).toContain('application/json');
    expect([seen[0]!.method, seen[0]!.path, seen[0]!.headers['content-type']]).toEqual(['POST', '/v1/posts', 'application/json']);

    answer = () => new Response(null, { status: 204 });
    expect((await asha.c.delete('/api/v1/community/posts/abc')).status).toBe(204);
    expect([seen[1]!.method, seen[1]!.path]).toEqual(['DELETE', '/v1/posts/abc']);

    await asha.c.put('/api/v1/community/posts/abc/like');
    await asha.c.patch('/api/v1/community/posts/abc', { content: 'edited' });
    expect(seen.slice(2).map(r => [r.method, r.path])).toEqual([['PUT', '/v1/posts/abc/like'], ['PATCH', '/v1/posts/abc']]);
  });

  test('the service’s refusals reach the user as they are', async () => {
    answer = () => Response.json({ error: 'Some fields are invalid.', code: 'VALIDATION_ERROR', fields: { content: "Post can't be empty." } }, { status: 400 });
    const invalid = await asha.c.post('/api/v1/community/posts', { content: ' ' });
    expect([invalid.status, invalid.body.fields]).toEqual([400, { content: "Post can't be empty." }]);
    answer = () => Response.json({ error: 'Post not found.', code: 'NOT_FOUND' }, { status: 404 });
    expect((await asha.c.get('/api/v1/community/posts/nope')).body).toEqual({ error: 'Post not found.', code: 'NOT_FOUND' });
    answer = () => Response.json({ error: 'You can publish up to 10 posts an hour. Try again later.', code: 'RATE_LIMITED' }, { status: 429 });
    expect((await asha.c.post('/api/v1/community/posts', { content: 'x' })).status).toBe(429);
  });

  test('an upload is streamed through byte for byte', async () => {
    const bytes = new Uint8Array(3 * 1024 * 1024 + 123);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) % 251;
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'video/mp4' }), 'clip.mp4');
    answer = request => Response.json({ media: { id: 'm1', bytes: request.body.length } }, { status: 201 });
    const res = await t.app.request('/api/v1/community/media', { method: 'POST', headers: { Cookie: asha.c.cookie, Origin: TEST_ORIGIN }, body: form });
    expect(res.status).toBe(201);
    const [request] = seen;
    expect(request!.path).toBe('/v1/media');
    expect(request!.headers['content-type']).toStartWith('multipart/form-data; boundary=');
    // The multipart body arrived whole: it contains the file's bytes in one piece.
    const body = Buffer.from(request!.body);
    const start = body.indexOf(Buffer.from('\r\n\r\n')) + 4;
    expect(Bun.hash(body.subarray(start, start + bytes.length))).toBe(Bun.hash(bytes));
    expect(request!.headers['x-user-id']).toBe(asha.user.id);
  });
});

describe('media links', () => {
  test('are public, pass range requests through, and may be loaded from other origins', async () => {
    const segment = new Uint8Array(1000).fill(0x47);
    answer = request => {
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
      if (!range) return new Response(segment, { headers: { 'Content-Type': 'video/mp2t', 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
      const [from, to] = [Number(range[1]), Number(range[2])];
      return new Response(segment.slice(from, to + 1), { status: 206, headers: { 'Content-Type': 'video/mp2t', 'Content-Range': `bytes ${from}-${to}/${segment.length}`, 'Accept-Ranges': 'bytes' } });
    };
    const path = '/api/v1/community-media/0b0e7f3c-1111-4222-8333-444455556666/v1/seg_000.ts';
    // No cookie at all.
    const whole = await t.app.request(path);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-type')).toBe('video/mp2t');
    expect(whole.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(whole.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(whole.headers.get('access-control-allow-origin')).toBe('*');
    expect(whole.headers.get('x-content-type-options')).toBe('nosniff');
    expect(whole.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect((await whole.arrayBuffer()).byteLength).toBe(1000);
    expect(seen[0]!.path).toBe('/media/0b0e7f3c-1111-4222-8333-444455556666/v1/seg_000.ts');
    // The service is not told about any user, and gets no secret, for a public file.
    expect(seen[0]!.headers['x-user-id']).toBeUndefined();
    expect(seen[0]!.headers['x-internal-secret']).toBeUndefined();

    const part = await t.app.request(path, { headers: { Range: 'bytes=188-375' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 188-375/1000');
    expect((await part.arrayBuffer()).byteLength).toBe(188);
    expect(seen[1]!.headers.range).toBe('bytes=188-375');
  });

  test('only GET; a missing file is the service’s 404', async () => {
    answer = () => Response.json({ error: 'Media not found.', code: 'NOT_FOUND' }, { status: 404 });
    const missing = await t.app.request('/api/v1/community-media/nope/image.png');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'Media not found.', code: 'NOT_FOUND' });
    const posted = await t.app.request('/api/v1/community-media/nope/image.png', { method: 'POST', body: 'x' });
    expect(posted.status).toBe(404);
    expect(seen).toHaveLength(1);
  });
});

describe('when the service is not there', () => {
  test('a stopped service is a 503 the app can show, not a crash', async () => {
    const down = await createTestApp();
    try {
      const user = await activeUser(down, 'Lonely');
      const res = await user.c.get('/api/v1/community/feed');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: 'The community is temporarily unavailable. Try again in a moment.', code: 'COMMUNITY_UNAVAILABLE' });
      expect((await down.app.request('/api/v1/community-media/x/image.png')).status).toBe(503);
      // The rest of the API is unaffected.
      expect((await user.c.get('/api/v1/market/exchanges')).status).toBe(200);
    } finally {
      await down.close();
    }
  });

  test('a service that rejects the shared secret is reported as unavailable, never as "sign in again"', async () => {
    answer = () => Response.json({ error: 'This service only accepts requests from the TradingGurukul API.', code: 'UNAUTHENTICATED' }, { status: 401 });
    const res = await asha.c.get('/api/v1/community/feed');
    expect([res.status, res.body.code]).toEqual([503, 'COMMUNITY_UNAVAILABLE']);
  });
});

describe('what the service asks this API', () => {
  const internal = (path: string, secret: string | null = TEST_COMMUNITY_SECRET) =>
    t.app.request(`/internal/v1/community${path}`, { headers: secret ? { 'x-internal-secret': secret } : {} });

  test('needs the shared secret, with or without a user session', async () => {
    expect((await internal('/instruments/resolve?symbol=BTCUSDT', null)).status).toBe(401);
    expect((await internal('/instruments/resolve?symbol=BTCUSDT', 'wrong')).status).toBe(401);
    expect((await asha.c.get('/internal/v1/community/daily-research?day=2026-12-15')).status).toBe(401);
  });

  test('is this symbol tradable, and where', async () => {
    expect(await (await internal('/instruments/resolve?symbol=btc/usdt')).json()).toEqual({ instrument: { exchange: 'BINANCE', symbol: 'BTCUSDT' } });
    expect(await (await internal('/instruments/resolve?symbol=BTCUSDT&exchange=binance')).json()).toEqual({ instrument: { exchange: 'BINANCE', symbol: 'BTCUSDT' } });
    expect(await (await internal('/instruments/resolve?symbol=BTCUSDT&exchange=FX')).json()).toEqual({ instrument: null });
    expect(await (await internal('/instruments/resolve?symbol=NOPEUSDT')).json()).toEqual({ instrument: null });
    expect(await (await internal('/instruments/resolve?symbol=!')).json()).toEqual({ instrument: null });
    expect(await (await internal('/instruments/resolve')).json()).toEqual({ instrument: null });
  });

  test('today’s research note, or 503 while there is no market data', async () => {
    expect((await internal('/daily-research?day=tomorrow')).status).toBe(400);
    // The fake exchange lists three liquid USDT pairs: too few to call it a market view.
    const thin = await internal('/daily-research?day=2026-12-15');
    expect(thin.status).toBe(503);
    expect(((await thin.json()) as any).code).toBe('RESEARCH_UNAVAILABLE');
  });
});

describe('account deletion', () => {
  test('asking to delete an account hides its community posts through the service', async () => {
    const leaver = await activeUser(t, 'Leaver');
    const res = await leaver.c.post('/api/v1/me/deletion-request', { confirm: true });
    expect(res.status).toBe(202);
    await Bun.sleep(50);
    expect(seen.map(r => [r.method, r.path, r.headers['x-internal-secret']])).toEqual([['POST', `/internal/users/${leaver.user.id}/deactivate`, TEST_COMMUNITY_SECRET]]);
  });

  test('when the service is restarting, it is asked again until it answers', async () => {
    let calls = 0;
    answer = () => (++calls < 3 ? new Response('restarting', { status: 503 }) : Response.json({ deactivated: true }));
    const leaver = await activeUser(t, 'Unlucky Leaver');
    expect((await leaver.c.post('/api/v1/me/deletion-request', { confirm: true })).status).toBe(202);
    await Bun.sleep(250);
    expect(seen.map(r => r.path)).toEqual(Array(3).fill(`/internal/users/${leaver.user.id}/deactivate`));
  });

  test('and it gives up after the last wait instead of asking forever', async () => {
    answer = () => new Response('down', { status: 503 });
    const leaver = await activeUser(t, 'Very Unlucky Leaver');
    expect((await leaver.c.post('/api/v1/me/deletion-request', { confirm: true })).status).toBe(202);
    await Bun.sleep(300);
    expect(seen).toHaveLength(3);
  });
});
