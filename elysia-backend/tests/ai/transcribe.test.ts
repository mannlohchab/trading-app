import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { TRANSCRIBE_LIMIT, TRANSCRIBE_MAX_CHARS } from '../../src/modules/ai/http/ai.routes';
import { OpenRouterStt } from '../../src/modules/ai/infrastructure/openrouter-stt';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

describe('/api/v1/ai/transcribe', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let u: Awaited<ReturnType<typeof activeUser>>;
  beforeAll(async () => {
    t = await createTestApp({ transcriber: { transcribe: async audio => `heard ${audio}` } });
    u = await activeUser(t);
  });
  afterAll(() => t.close());

  test('returns the words for a signed-in user', async () => {
    expect((await u.c.get('/api/v1/ai/transcribe')).body).toEqual({ available: true });
    const res = await u.c.post('/api/v1/ai/transcribe', { audio: 'UklGRg==' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ text: 'heard UklGRg==' });
    expect((await client(t.app).post('/api/v1/ai/transcribe', { audio: 'UklGRg==' })).status).toBe(401);
  });

  test('refuses anything that is not base64 audio within the limit', async () => {
    expect((await u.c.post('/api/v1/ai/transcribe', {})).status).toBe(400);
    expect((await u.c.post('/api/v1/ai/transcribe', { audio: 'data:audio/wav;base64,AAAA' })).status).toBe(400);
    expect((await u.c.post('/api/v1/ai/transcribe', { audio: 'A'.repeat(TRANSCRIBE_MAX_CHARS + 2048) })).status).toBe(413);
  });

  test('limits recordings per user', async () => {
    const other = await activeUser(t);
    for (let i = 0; i < TRANSCRIBE_LIMIT.count; i++) expect((await other.c.post('/api/v1/ai/transcribe', { audio: 'AAAA' })).status).toBe(200);
    const limited = await other.c.post('/api/v1/ai/transcribe', { audio: 'AAAA' });
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('TRANSCRIBE_RATE_LIMITED');
  });
});

describe('OpenRouterStt', () => {
  const stt = (respond: () => Response, seen: { url?: string; body?: unknown } = {}) =>
    new OpenRouterStt({
      apiKey: 'test-key', model: 'fish-audio/transcribe-2-pro:free',
      fetch: async (url, init) => { seen.url = url; seen.body = JSON.parse(String(init?.body)); return respond(); },
    });

  test('sends the WAV to the transcription endpoint and returns the trimmed text', async () => {
    const seen: { url?: string; body?: unknown } = {};
    expect(await stt(() => Response.json({ text: ' buy gold ' }), seen).transcribe('AAAA')).toBe('buy gold');
    expect(seen.url).toBe('https://openrouter.ai/api/v1/audio/transcriptions');
    expect(seen.body).toEqual({ model: 'fish-audio/transcribe-2-pro:free', input_audio: { data: 'AAAA', format: 'wav' } });
  });

  test('leaves out the speaker and sound markers the model adds', async () => {
    const heard = '<|speaker:0|> [volume up] मेरा stop loss <|speaker:1|> कहाँ लगाना चाहिए?';
    expect(await stt(() => Response.json({ text: heard })).transcribe('AAAA')).toBe('मेरा stop loss कहाँ लगाना चाहिए?');
    expect(await stt(() => Response.json({ text: '<|speaker:0|> [noise]' })).transcribe('AAAA')).toBe('');
  });

  test('reports the free limit and a bad reply plainly', async () => {
    expect(stt(() => new Response('slow down', { status: 429 })).transcribe('AAAA')).rejects.toMatchObject({ code: 'AI_RATE_LIMITED' });
    expect(stt(() => Response.json({})).transcribe('AAAA')).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
  });
});
