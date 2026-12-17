import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SPEECH_LIMIT, SPEECH_MAX_CHARS } from '../../src/modules/ai/http/ai.routes';
import { done, text } from '../helpers/fake-ai';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

describe('POST /api/v1/ai/speech', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let u: Awaited<ReturnType<typeof activeUser>>;
  const spoken: string[] = [];
  beforeAll(async () => {
    t = await createTestApp({
      speech: {
        speak: async words => {
          spoken.push(words);
          return { bytes: new TextEncoder().encode(`audio:${words}`), contentType: 'audio/mpeg' };
        },
      },
    });
    u = await activeUser(t);
  });
  afterAll(() => t.close());

  test('returns the reply as audio', async () => {
    expect((await u.c.get('/api/v1/ai/speech')).body).toEqual({ available: true });
    const res = await u.c.post('/api/v1/ai/speech', { text: '  Price is inside the range.  ' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.body).toBe('audio:Price is inside the range.');
    expect(spoken).toEqual(['Price is inside the range.']);
  });

  test('needs a signed-in user and a text within the limit', async () => {
    expect((await client(t.app).post('/api/v1/ai/speech', { text: 'hello' })).status).toBe(401);
    expect((await u.c.post('/api/v1/ai/speech', { text: '   ' })).status).toBe(400);
    expect((await u.c.post('/api/v1/ai/speech', {})).status).toBe(400);
    expect((await u.c.post('/api/v1/ai/speech', { text: 'a'.repeat(SPEECH_MAX_CHARS + 1) })).status).toBe(400);
    expect((await u.c.post('/api/v1/ai/speech', { text: 'ok', voice: 'someone' })).status).toBe(400);
    expect((await u.c.post('/api/v1/ai/speech', { text: 'a'.repeat(SPEECH_MAX_CHARS) })).status).toBe(200);
  });

  test('limits how much one user can have read aloud, per window', async () => {
    const other = await activeUser(t);
    for (let i = 0; i < SPEECH_LIMIT.count; i++) expect((await other.c.post('/api/v1/ai/speech', { text: `line ${i}` })).status).toBe(200);
    const limited = await other.c.post('/api/v1/ai/speech', { text: 'one more' });
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('SPEECH_RATE_LIMITED');
    // Another user is not affected, and the window moves on.
    expect((await u.c.post('/api/v1/ai/speech', { text: 'still fine' })).status).toBe(200);
    t.clock.advance(SPEECH_LIMIT.windowMs / 1000 + 1);
    expect((await other.c.post('/api/v1/ai/speech', { text: 'later' })).status).toBe(200);
  });
});

describe('voice and tracking without a speech provider', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let u: Awaited<ReturnType<typeof activeUser>>;
  beforeAll(async () => {
    t = await createTestApp();
    await t.market.catalog.sync('BINANCE');
    u = await activeUser(t);
  });
  afterAll(() => t.close());

  test('the app is told to use the browser voice', async () => {
    expect((await u.c.get('/api/v1/ai/speech')).body).toEqual({ available: false });
    expect((await client(t.app).get('/api/v1/ai/speech')).status).toBe(401);
    const res = await u.c.post('/api/v1/ai/speech', { text: 'hello' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('TTS_NOT_CONFIGURED');
  });

  test('a tracking message reaches the model with the range and the voice instruction', async () => {
    t.model.script([text('Price is mid-range; watch the high.'), done()]);
    const id = (await u.c.post('/api/v1/ai/conversations', {})).body.id as string;
    const res = await u.c.post(`/api/v1/ai/conversations/${id}/messages`, {
      stream: false,
      content: 'Active tracking: start watching BTCUSDT on the 1h chart. Set the range and tell me what to watch for.',
      context: { mode: 'analysis', symbol: 'BTCUSDT', exchange: 'BINANCE', from: 'instrument', timeframe: '1h', voice: true, tracking: { low: 64000, high: 65500 } },
    });
    expect(res.status).toBe(201);
    const request = t.model.requests.at(-1)!;
    const prompt = request.messages[0]!.content as string;
    expect(prompt).toContain('watching the range 64000 to 65500');
    expect(prompt).toContain('Voice chat: this reply is read aloud');
    expect(prompt).toContain('a message that starts with "Active tracking:" comes from the app\'s tracking button');
    expect(request.tools!.map(tool => tool.name)).toContain('track_range');
  });

  test('a malformed tracking context is dropped, not rejected', async () => {
    t.model.script([text('Hello.'), done()]);
    const id = (await u.c.post('/api/v1/ai/conversations', {})).body.id as string;
    const res = await u.c.post(`/api/v1/ai/conversations/${id}/messages`, {
      stream: false, content: 'hi', context: { from: 'instrument', tracking: { low: -5, high: 'x' }, voice: 'yes' },
    });
    expect(res.status).toBe(201);
    const prompt = t.model.requests.at(-1)!.messages[0]!.content as string;
    expect(prompt).not.toContain('Active tracking is on');
    expect(prompt).not.toContain('Voice chat: this reply');
  });
});
