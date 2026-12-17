import { describe, expect, test } from 'bun:test';
import { isSelfHostedMem0, Mem0MemoryRepository, type Mem0Fetcher } from '../../src/modules/ai/infrastructure/mem0-memory.repository';

type Call = { url: string; method: string; body: unknown; auth: string | null };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('Mem0 memory repository', () => {
  const calls: Call[] = [];
  const routes = new Map<string, (call: Call) => Response>();

  const fetch: Mem0Fetcher = async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const call = { url, method: init?.method ?? 'GET', body, auth: new Headers(init?.headers).get('authorization') };
    calls.push(call);
    const path = new URL(url).pathname;
    const handler = routes.get(`${call.method} ${path}`);
    if (!handler) return new Response('missing', { status: 500 });
    return handler(call);
  };

  const repo = new Mem0MemoryRepository({ apiKey: 'test-key', fetch });

  test('saves a fact verbatim and reads it back scoped to the user', async () => {
    calls.length = 0;
    routes.set('POST /v3/memories/add/', () => json({
      results: [{ id: 'mem-1', data: { memory: 'Prefers the 4h timeframe' }, event: 'ADD' }],
    }));
    const saved = await repo.add('user-1', 'Prefers the 4h timeframe');
    expect(saved).toMatchObject({ id: 'mem-1', content: 'Prefers the 4h timeframe' });
    const add = calls[0]!;
    expect(add.auth).toBe('Token test-key');
    expect(add.body).toEqual({
      messages: [{ role: 'user', content: 'Prefers the 4h timeframe' }],
      user_id: 'user-1',
      app_id: 'tradinggurukul',
      infer: false,
    });

    routes.set('POST /v3/memories/', call => {
      expect(call.body).toEqual({ filters: { user_id: 'user-1' } });
      expect(new URL(call.url).searchParams.get('page_size')).toBe('100');
      return json({
        results: [
          { id: 'mem-2', memory: 'Newer', user_id: 'user-1', created_at: '2026-02-02T00:00:00.000Z' },
          { id: 'mem-1', memory: 'Prefers the 4h timeframe', user_id: 'user-1', created_at: '2026-01-01T00:00:00.000Z' },
        ],
      });
    });
    const listed = await repo.list('user-1');
    expect(listed.map(m => m.id)).toEqual(['mem-1', 'mem-2']);

    routes.set('POST /v3/memories/search/', call => {
      expect(call.body).toEqual({ query: 'what timeframe?', filters: { user_id: 'user-1' }, top_k: 10 });
      expect(call.body).not.toHaveProperty('user_id');
      expect(call.body).not.toHaveProperty('agent_id');
      return json({
        results: [
          { id: 'mem-1', memory: 'Prefers the 4h timeframe', user_id: 'user-1', score: 0.9, created_at: '2026-01-01T00:00:00.000Z' },
          { id: 'other', memory: 'Someone else', user_id: 'user-2', score: 0.8 },
        ],
      });
    });
    const found = await repo.search('user-1', 'what timeframe?');
    expect(found.map(m => m.id)).toEqual(['mem-1']);
  });

  test('queues extraction from the user message only', async () => {
    calls.length = 0;
    routes.set('POST /v3/memories/add/', () => json({ event_id: 'evt-1', status: 'PENDING' }));
    const long = `I swing trade BTC. ${'x'.repeat(9_000)}`;
    await repo.observe('user-1', long);
    const body = calls[0]!.body as { messages: { role: string; content: string }[]; infer: boolean; agent_id?: string };
    expect(body.infer).toBe(true);
    expect(body.agent_id).toBeUndefined();
    expect(body.messages).toEqual([{ role: 'user', content: long.trim().slice(0, 8_000) }]);
  });

  test('deletes only a memory owned by the caller', async () => {
    routes.set('GET /v1/memories/mem-1/', () => json({ id: 'mem-1', memory: 'Prefers the 4h timeframe', user_id: 'user-1' }));
    routes.set('DELETE /v1/memories/mem-1/', () => json({ message: 'deleted' }));
    expect(await repo.remove('user-1', 'mem-1')).toBe(true);
    expect(calls.some(c => c.method === 'DELETE' && c.url.endsWith('/v1/memories/mem-1/'))).toBe(true);

    calls.length = 0;
    routes.set('GET /v1/memories/mem-2/', () => json({ id: 'mem-2', memory: 'Other', user_id: 'user-2' }));
    expect(await repo.remove('user-1', 'mem-2')).toBe(false);
    expect(calls.some(c => c.method === 'DELETE')).toBe(false);

    routes.set('GET /v1/memories/missing/', () => new Response('', { status: 404 }));
    expect(await repo.remove('user-1', 'missing')).toBe(false);
  });

  test('forget everything counts the caller\'s memories, then deletes by user', async () => {
    calls.length = 0;
    routes.set('POST /v3/memories/', () => json({
      results: [
        { id: 'mem-1', memory: 'One', user_id: 'user-1', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'mem-2', memory: 'Two', user_id: 'user-1', created_at: '2026-01-02T00:00:00.000Z' },
      ],
    }));
    routes.set('DELETE /v1/memories/', call => {
      expect(new URL(call.url).searchParams.get('user_id')).toBe('user-1');
      return json({ message: 'deleted' });
    });
    expect(await repo.removeAll('user-1')).toBe(2);

    routes.set('POST /v3/memories/', () => json({ results: [] }));
    calls.length = 0;
    expect(await repo.removeAll('user-1')).toBe(0);
    expect(calls.some(c => c.method === 'DELETE')).toBe(false);
  });

  test('a save without an id is an error', async () => {
    routes.set('POST /v3/memories/add/', () => json({ results: [] }));
    await expect(repo.add('user-1', 'Prefers the 4h timeframe')).rejects.toThrow('did not return an id');
  });
});

describe('self-hosted Mem0 server', () => {
  type HostedCall = Call & { apiKey: string | null };
  const calls: HostedCall[] = [];
  const routes = new Map<string, (call: HostedCall) => Response>();
  const fetch: Mem0Fetcher = async (url, init) => {
    const headers = new Headers(init?.headers);
    const call = {
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: headers.get('authorization'),
      apiKey: headers.get('x-api-key'),
    };
    calls.push(call);
    const handler = routes.get(`${call.method} ${new URL(url).pathname}`);
    return handler ? handler(call) : new Response('missing', { status: 500 });
  };
  const repo = new Mem0MemoryRepository({ apiKey: 'admin-key', baseUrl: 'http://trading-mem0:8000/', fetch });

  test('any base URL other than the Platform is self-hosted', () => {
    expect(isSelfHostedMem0(undefined)).toBe(false);
    expect(isSelfHostedMem0('https://api.mem0.ai')).toBe(false);
    expect(isSelfHostedMem0('http://trading-mem0:8000')).toBe(true);
  });

  test('uses the server paths and the X-API-Key header', async () => {
    calls.length = 0;
    routes.set('POST /memories', () => json({ results: [{ id: 'm-1', memory: 'Trades only BTC', event: 'ADD' }] }));
    const saved = await repo.add('user-1', 'Trades only BTC');
    expect(saved.id).toBe('m-1');
    expect(saved.createdAt.getTime()).toBeGreaterThan(0);
    expect(calls[0]!.apiKey).toBe('admin-key');
    expect(calls[0]!.auth).toBeNull();
    expect(calls[0]!.body).toEqual({
      messages: [{ role: 'user', content: 'Trades only BTC' }],
      user_id: 'user-1',
      metadata: { app_id: 'tradinggurukul' },
      infer: false,
    });

    await repo.observe('user-1', 'I am a beginner');
    expect((calls[1]!.body as { infer: boolean }).infer).toBe(true);

    routes.set('GET /memories', call => {
      const query = new URL(call.url).searchParams;
      expect(query.get('user_id')).toBe('user-1');
      expect(query.get('top_k')).toBe('100');
      return json({ results: [{ id: 'm-1', memory: 'Trades only BTC', user_id: 'user-1', created_at: '2026-12-18T00:00:00+00:00' }] });
    });
    expect((await repo.list('user-1')).map(m => m.content)).toEqual(['Trades only BTC']);

    routes.set('POST /search', call => {
      expect(call.body).toEqual({ query: 'what do I trade?', filters: { user_id: 'user-1' }, top_k: 10 });
      return json({ results: [{ id: 'm-1', memory: 'Trades only BTC', user_id: 'user-1', score: 0.8 }] });
    });
    expect((await repo.search('user-1', 'what do I trade?')).map(m => m.id)).toEqual(['m-1']);
  });

  test('deletes one memory or all of a user\'s', async () => {
    calls.length = 0;
    routes.set('GET /memories/m-1', () => json({ id: 'm-1', memory: 'Trades only BTC', user_id: 'user-1' }));
    routes.set('DELETE /memories/m-1', () => json({ message: 'Memory deleted successfully' }));
    expect(await repo.remove('user-1', 'm-1')).toBe(true);
    routes.set('GET /memories/gone', () => new Response('null', { status: 200 }));
    expect(await repo.remove('user-1', 'gone')).toBe(false);

    routes.set('GET /memories', () => json({ results: [{ id: 'm-1', memory: 'One', user_id: 'user-1' }] }));
    routes.set('DELETE /memories', call => {
      expect(new URL(call.url).searchParams.get('user_id')).toBe('user-1');
      return json({ message: 'All relevant memories deleted' });
    });
    expect(await repo.removeAll('user-1')).toBe(1);
  });
});
