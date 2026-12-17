// The real service (Express app, SQLite, media pipeline) on a random port with a temporary data
// directory. The Elysia API is replaced by stand-ins: a symbol table and a scripted research note.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compose } from '../src/composition';
import { loadConfig } from '../src/config';
import type { ResearchNote } from '../src/research/daily-research';

export const SECRET = 'test-secret-test-secret-test-secret';
export const PUBLIC_BASE = 'http://api.test';

export const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;

export class FakeClock {
  constructor(public current = Date.UTC(2026, 11, 15, 9, 0, 0)) {}
  now = () => this.current;
  advance(ms: number) { this.current += ms; }
}

export type TestUser = { id: string; username: string | null; name: string; avatar?: string | null };
let userCount = 0;
export const user = (name: string, username: string | null = name.toLowerCase().replace(/\W+/g, '')): TestUser =>
  ({ id: `aaaaaaaa-0000-4000-8000-${String(++userCount).padStart(12, '0')}`, username, name });

export async function createTestService(options: { env?: Record<string, string>; video?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'tg-community-'));
  const clock = new FakeClock();
  const config = loadConfig({
    COMMUNITY_SERVICE_SECRET: SECRET, COMMUNITY_DATA_DIR: dataDir, PUBLIC_BASE_URL: PUBLIC_BASE, DAILY_RESEARCH_HOUR_UTC: '6',
    ...(options.video === false && { FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' }),
    ...options.env,
  });
  const market = {
    instruments: new Map([['BTCUSDT', 'BINANCE'], ['ETHUSDT', 'BINANCE'], ['EURUSD', 'FX']]),
    down: false,
    calls: 0,
  };
  /** Stands in for the Elysia API's research desk. */
  const desk = { note: null as ResearchNote | null, error: null as Error | null, calls: [] as string[] };
  const logs: { level: string; message: string; details?: Record<string, unknown> }[] = [];
  const service = await compose(config, {
    now: clock.now,
    log: (level, message, details) => { logs.push({ level, message, details }); },
    instruments: {
      async resolve(symbol, exchange) {
        market.calls++;
        if (market.down) throw new Error('market service down');
        const found = market.instruments.get(symbol);
        return found && (!exchange || exchange.toUpperCase() === found) ? { exchange: found, symbol } : null;
      },
    },
    research: {
      async fetch(day) {
        desk.calls.push(day);
        if (desk.error) throw desk.error;
        return desk.note;
      },
    },
  });
  const server = service.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const request = async (method: string, path: string, init: { headers?: Record<string, string>; body?: unknown; form?: FormData; raw?: boolean } = {}) => {
    const response = await fetch(origin + path, {
      method,
      headers: { ...(init.body !== undefined && { 'Content-Type': 'application/json' }), ...init.headers },
      body: init.form ?? (init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body)),
    });
    if (init.raw) return { status: response.status, headers: response.headers, body: new Uint8Array(await response.arrayBuffer()) as any };
    const text = await response.text();
    let body: any = text;
    try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: response.status, headers: response.headers, body };
  };

  /** A client that speaks as the Elysia gateway on behalf of `who`. */
  const as = (who: TestUser, publicBase: string | null = PUBLIC_BASE) => {
    const headers = (): Record<string, string> => ({
      'x-internal-secret': SECRET,
      'x-user-id': who.id,
      'x-user-profile': Buffer.from(JSON.stringify({ username: who.username, name: who.name, avatar: who.avatar ?? null })).toString('base64url'),
      ...(publicBase && { 'x-public-base-url': publicBase }),
    });
    return {
      who,
      get: (path: string) => request('GET', `/v1${path}`, { headers: headers() }),
      post: (path: string, body: unknown = {}) => request('POST', `/v1${path}`, { headers: headers(), body }),
      patch: (path: string, body: unknown = {}) => request('PATCH', `/v1${path}`, { headers: headers(), body }),
      put: (path: string) => request('PUT', `/v1${path}`, { headers: headers() }),
      delete: (path: string) => request('DELETE', `/v1${path}`, { headers: headers() }),
      upload: (bytes: Uint8Array | Blob, filename = 'upload.bin', type = 'application/octet-stream') => {
        const form = new FormData();
        form.append('file', bytes instanceof Blob ? bytes : new Blob([bytes as Uint8Array<ArrayBuffer>], { type }), filename);
        return request('POST', '/v1/media', { headers: headers(), form });
      },
    };
  };

  /** Path of a media link as this service serves it (the gateway maps /api/v1/community-media → /media). */
  const mediaPath = (url: string) => new URL(url).pathname.replace('/api/v1/community-media', '/media');

  return {
    ...service, config, clock, market, desk, logs, origin, request, as, mediaPath,
    internal: (method: string, path: string, body?: unknown) => request(method, `/internal${path}`, { headers: { 'x-internal-secret': SECRET }, body }),
    async close() {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await service.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export type TestService = Awaited<ReturnType<typeof createTestService>>;

/** Publishes a post and returns it. */
export async function publish(client: ReturnType<TestService['as']>, body: Record<string, unknown>) {
  const res = await client.post('/posts', body);
  if (res.status !== 201) throw new Error(`publish failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.post;
}

/** Runs ffmpeg to make a fixture file. */
export function ffmpeg(args: string[]) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args]);
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr.toString()}`);
}
