// The whole path: the real Elysia API in front of the real Express community service (SQLite,
// ffmpeg, HLS), talking to each other over HTTP in both directions.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compose } from '../../../community-service/src/composition';
import { loadConfig } from '../../../community-service/src/config';
import { ElysiaClient } from '../../../community-service/src/research/elysia-client';
import { instrument, ticker } from '../helpers/fake-market';
import { createTestApp, TEST_COMMUNITY_SECRET, TEST_ORIGIN } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const BASE = '/api/v1/community';
const DESK_NOTE = 'Bitcoin slipped while the rest of the board held up, with most of the heavily traded pairs higher on the day. Solana led on volume and price, and the smaller names followed it rather than Bitcoin. Watch whether that leadership lasts into the next session, because breadth this strong rarely survives a weak Bitcoin for long.';

let t: Awaited<ReturnType<typeof createTestApp>>;
let community: Awaited<ReturnType<typeof compose>>;
let communityServer: import('node:http').Server;
let elysiaServer: ReturnType<typeof Bun.serve>;
let dataDir: string;
let asha: Awaited<ReturnType<typeof activeUser>>;
let ravi: Awaited<ReturnType<typeof activeUser>>;
const modelCalls: string[] = [];

/** A multipart upload through the gateway, as the browser sends it. */
const upload = (who: typeof asha, bytes: Uint8Array, name: string, type: string) => {
  const form = new FormData();
  form.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>], { type }), name);
  return t.app.request(`${BASE}/media`, { method: 'POST', headers: { Cookie: who.c.cookie, Origin: TEST_ORIGIN }, body: form });
};
/** Media links are absolute (for the mobile app); the test follows their path through the gateway. */
const media = (url: string, headers?: Record<string, string>) => t.app.request(new URL(url).pathname, { headers });

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'tg-integration-'));
  // The service calls back into this API, so the API needs a real port before the service starts.
  elysiaServer = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: request => t.app.handle(request) });
  const config = loadConfig({
    COMMUNITY_SERVICE_SECRET: TEST_COMMUNITY_SECRET, COMMUNITY_DATA_DIR: dataDir, ELYSIA_URL: `http://127.0.0.1:${elysiaServer.port}`,
    IMAGE_MAX_MB: '1', VIDEO_MAX_MB: '2', DAILY_RESEARCH_HOUR_UTC: '0',
  });
  const elysia = new ElysiaClient({ baseUrl: config.elysiaUrl, secret: config.internalSecret });
  community = await compose(config, { instruments: elysia, research: elysia, log: () => {} });
  communityServer = community.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => communityServer.once('listening', () => resolve()));

  t = await createTestApp({
    community: {
      url: `http://127.0.0.1:${(communityServer.address() as AddressInfo).port}`,
      script: { complete: async input => { modelCalls.push(input.user); return { text: DESK_NOTE, model: 'test-model' }; } },
    },
  });
  // A market wide enough to write research about.
  t.provider.instruments.push(instrument('XRPUSDT', 'XRP', 'USDT'), instrument('DOGEUSDT', 'DOGE', 'USDT'), instrument('BNBUSDT', 'BNB', 'USDT'));
  t.provider.tickers.push(ticker('XRPUSDT', '2.41', '3.1', '80000000'), ticker('DOGEUSDT', '0.312', '-3.1', '70000000'), ticker('BNBUSDT', '705.1', '0.4', '60000000'));
  await t.market.catalog.sync('BINANCE');
  asha = await activeUser(t, 'Asha Trader');
  ravi = await activeUser(t, 'Ravi Analyst');
});
afterAll(async () => {
  await new Promise<void>(resolve => communityServer.close(() => resolve()));
  await community.close();
  await elysiaServer.stop(true);
  await t.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('a user in the community, through the gateway', () => {
  test('the feed opens with tradinggurukul.ai’s welcome post', async () => {
    const feed = await asha.c.get(`${BASE}/feed`);
    expect(feed.status).toBe(200);
    expect(feed.body.posts).toHaveLength(1);
    expect(feed.body.posts[0]).toMatchObject({ isOwn: false, author: { username: 'tradinggurukul.ai', displayName: 'TradingGurukul AI', verified: true } });
  });

  test('post with a symbol (checked against this API’s market data), like, reply, thread', async () => {
    const created = await asha.c.post(`${BASE}/posts`, { content: 'BTC reclaimed the 200-day MA.', symbol: 'btc/usdt' });
    expect(created.status).toBe(201);
    const post = created.body.post;
    expect(post).toMatchObject({ symbol: 'BTCUSDT', exchange: 'BINANCE', isOwn: true, author: { id: asha.user.id, displayName: 'Asha Trader' } });
    expect((await asha.c.post(`${BASE}/posts`, { content: 'x', symbol: 'NOPEUSDT' })).body.fields.symbol).toContain('Unknown');

    expect((await ravi.c.put(`${BASE}/posts/${post.id}/like`)).body).toEqual({ liked: true, likeCount: 1 });
    const reply = await ravi.c.post(`${BASE}/posts`, { content: 'Target?', parentId: post.id });
    expect(reply.body.post).toMatchObject({ parentId: post.id, replyTo: { id: asha.user.id }, author: { displayName: 'Ravi Analyst' } });

    const thread = await asha.c.get(`${BASE}/posts/${post.id}/thread`);
    expect(thread.body.post).toMatchObject({ likeCount: 1, replyCount: 1, liked: false });
    expect(thread.body.replies.map((p: any) => p.content)).toEqual(['Target?']);
    expect((await ravi.c.delete(`${BASE}/posts/${post.id}`)).status).toBe(403);
    expect((await ravi.c.put(`${BASE}/users/${asha.user.id}/follow`)).body).toEqual({ following: true });
    expect((await ravi.c.get(`${BASE}/feed?tab=following`)).body.posts.map((p: any) => p.id)).toEqual([post.id]);
  });

  test('an image upload is streamed to the service and its link works without a session', async () => {
    const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    const uploaded = await upload(asha, png, 'chart.png', 'image/png');
    expect(uploaded.status).toBe(201);
    const item = ((await uploaded.json()) as any).media;
    expect(item).toMatchObject({ kind: 'image', status: 'ready' });
    expect(item.url).toBe(`${TEST_ORIGIN}/api/v1/community-media/${item.id}/image.png`);

    const post = (await asha.c.post(`${BASE}/posts`, { content: 'Chart attached', mediaIds: [item.id] })).body.post;
    expect(post.imageUrl).toBe(item.url);
    const served = await media(item.url);
    expect([served.status, served.headers.get('content-type'), served.headers.get('cross-origin-resource-policy')]).toEqual([200, 'image/png', 'cross-origin']);
    expect(new Uint8Array(await served.arrayBuffer()).slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  });

  test('the service’s upload limits come back through the gateway as they are', async () => {
    const tooBig = new Uint8Array(3 * 1024 * 1024);
    const res = await upload(asha, tooBig, 'huge.bin', 'application/octet-stream');
    expect(res.status).toBe(413);
    expect(((await res.json()) as any).code).toBe('PAYLOAD_TOO_LARGE');
    const notMedia = await upload(asha, new TextEncoder().encode('<svg/>'), 'x.svg', 'image/svg+xml');
    expect(notMedia.status).toBe(400);
  });

  test.skipIf(!hasFfmpeg)('a video goes up through the gateway and plays back as HLS', async () => {
    const clip = join(dataDir, 'clip.mp4');
    const made = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=24:duration=5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
    expect(made.status).toBe(0);

    const uploaded = await upload(asha, new Uint8Array(readFileSync(clip)), 'clip.mp4', 'video/mp4');
    expect(uploaded.status).toBe(201);
    const item = ((await uploaded.json()) as any).media;
    expect(item).toMatchObject({ kind: 'video', status: 'processing', width: 640, height: 480 });
    const post = (await asha.c.post(`${BASE}/posts`, { content: 'Watch the reclaim', mediaIds: [item.id] })).body.post;
    expect(post.pending).toBe(true);
    expect((await ravi.c.get(`${BASE}/posts/${post.id}`)).status).toBe(404);

    await community.queue.idle();
    const ready = (await asha.c.get(`${BASE}/media/${item.id}`)).body.media;
    expect(ready).toMatchObject({ status: 'ready', progress: 100, url: `${TEST_ORIGIN}/api/v1/community-media/${item.id}/master.m3u8` });
    expect((await ravi.c.get(`${BASE}/posts/${post.id}`)).body.post).toMatchObject({ pending: false, media: [ready] });

    // What a player does: master playlist → rendition playlist → segments (with range requests), no cookies.
    const master = await media(ready.url);
    expect([master.status, master.headers.get('content-type'), master.headers.get('access-control-allow-origin')]).toEqual([200, 'application/vnd.apple.mpegurl', '*']);
    const variants = (await master.text()).split('\n').filter(l => l.endsWith('index.m3u8'));
    expect(variants).toEqual(['v0/index.m3u8', 'v1/index.m3u8']);
    const base = ready.url.replace('master.m3u8', '');
    const playlist = await (await media(`${base}${variants[1]}`)).text();
    const segments = playlist.split('\n').filter(l => l.endsWith('.ts'));
    expect(segments).toEqual(['seg_000.ts', 'seg_001.ts']);
    const whole = await media(`${base}v1/${segments[0]}`);
    const bytes = new Uint8Array(await whole.arrayBuffer());
    expect([whole.status, whole.headers.get('content-type'), bytes[0]]).toEqual([200, 'video/mp2t', 0x47]);
    const part = await media(`${base}v1/${segments[0]}`, { Range: 'bytes=188-375' });
    expect([part.status, part.headers.get('content-range')]).toEqual([206, `bytes 188-375/${bytes.length}`]);
    expect((await media(ready.posterUrl)).headers.get('content-type')).toBe('image/jpeg');
  }, 60_000);
});

describe('tradinggurukul.ai’s daily research, end to end', () => {
  test('the service asks this API for the note and posts it as a thread', async () => {
    const result = await community.research.tick();
    expect(result).toMatchObject({ status: 'posted', parts: 3 });
    expect(modelCalls).toHaveLength(1);
    expect(modelCalls[0]).toContain('Majors: BTC 73,886 (−2.70%); ETH 2,093 (+4.20%); SOL 180.50 (+9.10%)');

    const picks = await asha.c.get(`${BASE}/feed?tab=editors`);
    const lead = picks.body.posts[0];
    expect(lead).toMatchObject({ symbol: 'BTCUSDT', exchange: 'BINANCE', isEditorsPick: true, replyCount: 2, author: { username: 'tradinggurukul.ai', verified: true } });
    expect(lead.content).toStartWith('Daily Research · ');
    expect(lead.content).toContain(DESK_NOTE);
    expect(lead.content).toContain('BTC 73,886 (−2.70%) · ETH 2,093 (+4.20%) · SOL 180.50 (+9.10%)');
    const thread = await asha.c.get(`${BASE}/posts/${lead.id}/thread`);
    expect(thread.body.replies.map((p: any) => p.content.split('\n')[0])).toEqual(['Movers among the most traded pairs (24h)', 'Where the volume is (24h)']);

    // Asked again the same day: nothing new, and no second model call.
    expect((await community.research.tick()).status).toBe('exists');
    expect(modelCalls).toHaveLength(1);
  });
});

describe('leaving', () => {
  test('an account that asks to be deleted disappears from the community', async () => {
    const leaver = await activeUser(t, 'Leaver');
    const post = (await leaver.c.post(`${BASE}/posts`, { content: 'last words' })).body.post;
    expect((await asha.c.get(`${BASE}/posts/${post.id}`)).status).toBe(200);
    expect((await leaver.c.post('/api/v1/me/deletion-request', { confirm: true })).status).toBe(202);
    await Bun.sleep(100);
    expect((await asha.c.get(`${BASE}/posts/${post.id}`)).status).toBe(404);
    expect((await leaver.c.get(`${BASE}/feed`)).status).toBe(401);
  });
});
