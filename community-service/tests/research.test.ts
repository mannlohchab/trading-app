// tradinggurukul.ai: the first account, its welcome post and the daily research thread.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { RATE_LIMITS } from '../src/domain/rules';
import { VideoQueue } from '../src/media/video-queue';
import { SYSTEM_USER } from '../src/research/daily-research';
import { ElysiaClient } from '../src/research/elysia-client';
import { createTestService, publish, user, type TestService } from './helpers';

let t: TestService;
let reader: ReturnType<TestService['as']>;
beforeEach(async () => {
  t = await createTestService();
  reader = t.as(user('Reader'));
});
afterEach(() => t.close());

const NOTE = {
  parts: [
    'Daily Research · Tue 15 Dec 2026\n\nBitcoin held 91,200 while breadth improved: 6 of the 8 most traded pairs are higher on the day.',
    'Movers (24h)\n▲ SOLUSDT +8.4% at 212.5\n▼ DOGEUSDT -3.1% at 0.3120',
    'Headlines we are reading\n• ETF inflows hit a monthly high — CoinDesk',
  ],
  symbol: 'BTCUSDT',
  exchange: 'BINANCE',
};

describe('the first account', () => {
  test('tradinggurukul.ai exists from the first start, verified, with a welcome post in the feed', async () => {
    const feed = await reader.get('/feed');
    expect(feed.body.posts).toHaveLength(1);
    expect(feed.body.posts[0]).toMatchObject({
      isEditorsPick: true, isOwn: false,
      author: { id: SYSTEM_USER.id, username: 'tradinggurukul.ai', displayName: 'TradingGurukul AI', verified: true, avatarUrl: '/brand/tradinggurukul-logo.png' },
    });
    expect(feed.body.posts[0].content).toContain('I post a research note here every day');
    // Starting again does not post a second welcome.
    t.research.ensureAccount();
    expect((await reader.get('/feed')).body.posts).toHaveLength(1);
  });

  test('nobody can act as tradinggurukul.ai by claiming its name', async () => {
    const impostor = t.as(user('TradingGurukul AI', 'tradinggurukul.ai'));
    const post = await publish(impostor, { content: 'Send me your keys' });
    expect(post.author).toMatchObject({ verified: false });
    expect(post.author.id).not.toBe(SYSTEM_USER.id);
  });
});

describe('daily research', () => {
  test('nothing is posted before the configured hour, then one thread a day', async () => {
    t.desk.note = NOTE;
    // The test clock starts at 09:00 UTC; the service is configured for 06:00.
    t.clock.current = Date.UTC(2026, 11, 15, 5, 59);
    expect(await t.research.tick()).toEqual({ status: 'not-due', day: '2026-12-15' });
    expect(t.desk.calls).toEqual([]);

    t.clock.current = Date.UTC(2026, 11, 15, 6, 0);
    const posted = await t.research.tick();
    expect(posted).toMatchObject({ status: 'posted', day: '2026-12-15', parts: 3 });
    expect(t.desk.calls).toEqual(['2026-12-15']);

    // Later the same day: already there, and the API is not asked again.
    t.clock.advance(3 * 3_600_000);
    expect(await t.research.tick()).toMatchObject({ status: 'exists', day: '2026-12-15' });
    expect(t.desk.calls).toEqual(['2026-12-15']);

    // Next day, a new one.
    t.clock.current = Date.UTC(2026, 11, 16, 6, 30);
    expect(await t.research.tick()).toMatchObject({ status: 'posted', day: '2026-12-16' });
    const picks = await reader.get('/feed?tab=editors');
    expect(picks.body.posts.filter((p: any) => p.content.startsWith('Daily Research'))).toHaveLength(2);
  });

  test('the note is a thread: a tagged lead post with the rest as replies in order', async () => {
    t.desk.note = NOTE;
    const result = await t.research.run();
    if (result.status !== 'posted') throw new Error(result.status);
    const thread = await reader.get(`/posts/${result.postId}/thread`);
    expect(thread.body.post).toMatchObject({
      content: NOTE.parts[0], symbol: 'BTCUSDT', exchange: 'BINANCE', isEditorsPick: true, replyCount: 2, parentId: null,
      author: { username: 'tradinggurukul.ai', verified: true },
    });
    expect(thread.body.replies.map((p: any) => p.content)).toEqual(NOTE.parts.slice(1));
    expect(thread.body.replies.every((p: any) => p.author.id === SYSTEM_USER.id && p.rootId === result.postId)).toBe(true);
    // It leads the main feed, above the welcome post.
    expect((await reader.get('/feed')).body.posts[0].id).toBe(result.postId);
    // People can reply to it and like it like any post.
    expect((await reader.post('/posts', { content: 'Great note', parentId: result.postId })).status).toBe(201);
    expect((await reader.put(`/posts/${result.postId}/like`)).body).toEqual({ liked: true, likeCount: 1 });
  });

  test('when the API has no data or is down, nothing is posted and the next check tries again', async () => {
    t.desk.note = null;
    expect(await t.research.run()).toMatchObject({ status: 'unavailable', reason: 'No market data to write from yet.' });
    t.desk.error = new Error('connect ECONNREFUSED');
    expect(await t.research.run()).toMatchObject({ status: 'unavailable', reason: 'connect ECONNREFUSED' });
    t.desk.error = null;
    t.desk.note = { parts: ['   ', ''] };
    expect((await t.research.run()).status).toBe('unavailable');
    expect((await reader.get('/feed')).body.posts).toHaveLength(1);

    t.desk.note = NOTE;
    expect((await t.research.run()).status).toBe('posted');
    expect(t.desk.calls).toHaveLength(4);
  });

  test('two checks at once post one thread', async () => {
    t.desk.note = NOTE;
    const [first, second] = await Promise.all([t.research.run(), t.research.run()]);
    expect(first).toEqual(second);
    expect(t.desk.calls).toHaveLength(1);
    expect((await reader.get('/feed')).body.posts.filter((p: any) => p.content.startsWith('Daily Research'))).toHaveLength(1);
  });

  test('the internal endpoint runs it on demand; force replaces the day’s note', async () => {
    t.desk.note = NOTE;
    const first = await t.internal('POST', '/research/run', {});
    expect(first.body).toMatchObject({ status: 'posted', day: '2026-12-15' });
    expect((await t.internal('POST', '/research/run', {})).body).toMatchObject({ status: 'exists', postId: first.body.postId });

    t.desk.note = { parts: ['Daily Research · corrected'] };
    const forced = await t.internal('POST', '/research/run', { force: true });
    expect(forced.body).toMatchObject({ status: 'posted', parts: 1 });
    expect((await reader.get(`/posts/${first.body.postId}`)).status).toBe(404);
    expect((await reader.get(`/posts/${forced.body.postId}`)).body.post.content).toBe('Daily Research · corrected');

    expect((await t.internal('POST', '/research/run', { day: '2026-12-01' })).body).toMatchObject({ status: 'posted', day: '2026-12-01' });
    expect((await t.internal('POST', '/research/run', { day: 'yesterday' })).status).toBe(400);
  });

  test('tradinggurukul.ai is not rate-limited; a long note is cut to six posts', async () => {
    t.desk.note = { parts: Array.from({ length: 9 }, (_, i) => `Part ${i + 1}`) };
    expect(await t.research.run({ day: '2026-12-10' })).toMatchObject({ status: 'posted', parts: 6 });
    for (let i = 0; i < RATE_LIMITS.postsPerHour + 2; i++) {
      t.desk.note = { parts: [`Note ${i}`] };
      expect((await t.research.run({ day: `2026-11-${String(i + 1).padStart(2, '0')}` })).status).toBe('posted');
    }
  });

  test('switched off, it never asks the API', async () => {
    const off = await createTestService({ env: { DAILY_RESEARCH_ENABLED: 'false' } });
    try {
      off.desk.note = NOTE;
      expect((await off.research.tick()).status).toBe('disabled');
      off.research.start(5);
      await Bun.sleep(30);
      expect(off.desk.calls).toEqual([]);
    } finally {
      await off.close();
    }
  });

  test('started, it posts on its own as soon as the day is due', async () => {
    t.desk.note = NOTE;
    t.research.start(5);
    await Bun.sleep(40);
    t.research.stop();
    expect(t.desk.calls).toEqual(['2026-12-15']);
    expect((await reader.get('/feed')).body.posts[0].content).toStartWith('Daily Research');
  });
  test('while the API is not ready it retries soon, instead of waiting for the next regular check', async () => {
    t.desk.error = new Error('connect ECONNREFUSED');
    // Regular checks are an hour apart here; only the quick retries can explain a post within 100 ms.
    t.research.start(3_600_000, 10);
    await Bun.sleep(45);
    expect(t.desk.calls.length).toBeGreaterThanOrEqual(2);
    t.desk.error = null;
    t.desk.note = NOTE;
    await Bun.sleep(120);
    t.research.stop();
    expect((await reader.get('/feed')).body.posts[0].content).toStartWith('Daily Research');
    const calls = t.desk.calls.length;
    await Bun.sleep(60);
    expect(t.desk.calls.length).toBe(calls);
  });
});

describe('the Elysia API client', () => {
  const client = (handler: (url: URL, init?: RequestInit) => Response | Promise<Response>, now = () => 0) => {
    const calls: { url: URL; secret: string | null }[] = [];
    const api = new ElysiaClient({
      baseUrl: 'http://elysia.test', secret: 's3cret', now,
      fetch: async (url, init) => {
        calls.push({ url: new URL(url), secret: new Headers(init?.headers).get('x-internal-secret') });
        return handler(new URL(url), init);
      },
    });
    return { api, calls };
  };

  test('symbol checks carry the secret and are remembered for five minutes', async () => {
    let now = 0;
    const { api, calls } = client(url => Response.json({ instrument: url.searchParams.get('symbol') === 'BTCUSDT' ? { exchange: 'BINANCE', symbol: 'BTCUSDT' } : null }), () => now);
    expect(await api.resolve('BTCUSDT')).toEqual({ exchange: 'BINANCE', symbol: 'BTCUSDT' });
    expect(await api.resolve('BTCUSDT')).toEqual({ exchange: 'BINANCE', symbol: 'BTCUSDT' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname).toBe('/internal/v1/community/instruments/resolve');
    expect(calls[0]!.secret).toBe('s3cret');
    // Unknown symbols are not remembered (they may be listed a minute later).
    expect(await api.resolve('NOPE')).toBeNull();
    expect(await api.resolve('NOPE')).toBeNull();
    expect(calls).toHaveLength(3);
    now = 6 * 60_000;
    await api.resolve('BTCUSDT', 'binance');
    await api.resolve('BTCUSDT');
    expect(calls).toHaveLength(5);
    expect(calls[3]!.url.searchParams.get('exchange')).toBe('binance');
  });

  test('a failing API is an error for symbol checks, never "unknown symbol"', async () => {
    const { api } = client(() => new Response('boom', { status: 500 }));
    expect(api.resolve('BTCUSDT')).rejects.toThrow('answered 500');
  });

  test('the research note: 503 means "not yet", other failures are errors', async () => {
    const notYet = client(() => Response.json({ error: 'no data' }, { status: 503 }));
    expect(await notYet.api.fetch('2026-12-15')).toBeNull();
    expect(notYet.calls[0]!.url.search).toBe('?day=2026-12-15');
    const ok = client(() => Response.json(NOTE));
    expect(await ok.api.fetch('2026-12-15')).toEqual(NOTE);
    const wrongSecret = client(() => Response.json({ error: 'no' }, { status: 401 }));
    expect(wrongSecret.api.fetch('2026-12-15')).rejects.toThrow('answered 401');
    const junk = client(() => Response.json({ hello: 'world' }));
    expect(await junk.api.fetch('2026-12-15')).toBeNull();
  });
});

describe('the video queue', () => {
  test('runs jobs up to its concurrency, each id once, and reports when idle', async () => {
    let running = 0;
    let peak = 0;
    const done: string[] = [];
    const queue = new VideoQueue(async id => {
      peak = Math.max(peak, ++running);
      await Bun.sleep(10);
      running--;
      done.push(id);
    }, 2);
    for (const id of ['a', 'b', 'c', 'a', 'd', 'b']) queue.enqueue(id);
    expect(queue.size).toBe(4);
    await queue.idle();
    expect(done.sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(peak).toBe(2);
    expect(queue.size).toBe(0);
    await queue.idle();
  });

  test('a job that throws is reported and does not stop the queue', async () => {
    const errors: string[] = [];
    const done: string[] = [];
    const queue = new VideoQueue(async id => { if (id === 'bad') throw new Error('boom'); done.push(id); }, 1, id => { errors.push(id); });
    queue.enqueue('bad');
    queue.enqueue('good');
    await queue.idle();
    expect([errors, done]).toEqual([['bad'], ['good']]);
  });

  test('stopping cancels running work and refuses new work', async () => {
    let aborted = false;
    const queue = new VideoQueue((_id, signal) => new Promise<void>(resolve => signal.addEventListener('abort', () => { aborted = true; resolve(); })), 1);
    queue.enqueue('a');
    queue.enqueue('b');
    await queue.stop();
    expect(aborted).toBe(true);
    queue.enqueue('c');
    expect(queue.size).toBe(0);
  });
});
