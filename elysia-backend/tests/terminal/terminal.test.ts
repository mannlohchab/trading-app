import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { candle, ticker } from '../helpers/fake-market';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => {
  t = await createTestApp();
  await t.market.catalog.sync('BINANCE');
});
afterAll(() => t.close());

const M = '/api/v1/terminal';

describe('auth', () => {
  test('me: null user when signed out, the account when signed in', async () => {
    const anon = await client(t.app).get(`${M}/auth/me`);
    expect(anon.status).toBe(200);
    expect(anon.body.user).toBeNull();

    const { c, email } = await activeUser(t, 'Terminal Tester');
    const me = await c.get(`${M}/auth/me`);
    expect(me.body.user).toMatchObject({ email, name: 'Terminal Tester', role: 'user' });
    expect(typeof me.body.user.created).toBe('number');
    expect(me.body.data_source).toMatchObject({ active: 'api', api_available: true });
    expect(me.body.live_trading_enabled).toBe(false);
  });

  test('guarded endpoints answer 401 in the terminal error shape', async () => {
    const res = await client(t.app).get(`${M}/docs/workspace`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ detail: 'Sign in to continue.', code: 'UNAUTHENTICATED' });
  });

  test('logout ends the session', async () => {
    const { c } = await activeUser(t);
    expect((await c.post(`${M}/auth/logout`)).body).toEqual({ ok: true });
    expect((await c.get(`${M}/auth/me`)).body.user).toBeNull();
  });

  test('profile renames the user', async () => {
    const { c } = await activeUser(t, 'Old Name');
    expect((await c.post(`${M}/auth/profile`, { name: 'New Name' })).body).toEqual({ ok: true });
    expect((await c.get(`${M}/auth/me`)).body.user.name).toBe('New Name');
  });
});

describe('documents', () => {
  test('create, list, read, update, delete', async () => {
    const { c } = await activeUser(t);
    const created = await c.post(`${M}/docs/workspace`, { name: 'Main', data: { layout: '2', cells: [{ key: 'BINANCE:BTCUSDT' }] } });
    expect(created.status).toBe(200);
    expect(typeof created.body.id).toBe('number');
    const id = created.body.id;

    const list = await c.get(`${M}/docs/workspace`);
    expect(list.body).toHaveLength(1);
    expect(Object.keys(list.body[0]).sort()).toEqual(['id', 'name', 'updated', 'version', 'visibility']);
    expect(list.body[0]).toMatchObject({ id, name: 'Main', visibility: 'private', version: 1 });
    expect((await c.get(`${M}/docs/workspace?include=data`)).body[0].data).toEqual({ layout: '2', cells: [{ key: 'BINANCE:BTCUSDT' }] });

    expect((await c.put(`${M}/docs/workspace/${id}`, { data: { layout: '4' } })).body).toEqual({ ok: true });
    const doc = await c.get(`${M}/docs/workspace/${id}`);
    expect(doc.body).toMatchObject({ id, kind: 'workspace', name: 'Main', data: { layout: '4' }, version: 2 });

    expect((await c.delete(`${M}/docs/workspace/${id}`)).body).toEqual({ ok: true });
    expect((await c.get(`${M}/docs/workspace/${id}`)).status).toBe(404);
  });

  test('users cannot see each other’s documents', async () => {
    const a = await activeUser(t), b = await activeUser(t);
    const { body } = await a.c.post(`${M}/docs/watchlist`, { name: 'Mine', data: { items: [] } });
    expect((await b.c.get(`${M}/docs/watchlist/${body.id}`)).status).toBe(404);
    expect((await b.c.get(`${M}/docs/watchlist`)).body).toEqual([]);
    await b.c.put(`${M}/docs/watchlist/${body.id}`, { name: 'Stolen' });
    expect((await a.c.get(`${M}/docs/watchlist/${body.id}`)).body.name).toBe('Mine');
  });

  test('unknown kinds, bad ids and oversized bodies are refused', async () => {
    const { c } = await activeUser(t);
    expect(await c.get(`${M}/docs/nonsense`)).toMatchObject({ status: 404, body: { detail: 'Unknown document type' } });
    expect((await c.get(`${M}/docs/workspace/abc`)).status).toBe(404);
    const big = await c.post(`${M}/docs/journal`, { name: 'Huge', data: { text: 'x'.repeat(5_000_100) } });
    expect(big).toMatchObject({ status: 413, body: { detail: 'Document too large' } });
  });

  test('scripts keep earlier versions; only shared scripts reach the library', async () => {
    const author = await activeUser(t, 'Script Author'), reader = await activeUser(t);
    const { body } = await author.c.post(`${M}/docs/script`, { name: 'RSI cross', data: { source: 'v1', description: 'Crosses' }, visibility: 'public' });
    await author.c.put(`${M}/docs/script/${body.id}`, { data: { source: 'v2', description: 'Crosses' } });
    const versions = await author.c.get(`${M}/docs/script/${body.id}/versions`);
    expect(versions.body).toHaveLength(1);
    expect(versions.body[0]).toMatchObject({ version: 1, data: { source: 'v1' } });

    await author.c.post(`${M}/docs/script`, { name: 'Private one', data: { source: 'secret' } });
    // Non-script kinds can't be shared.
    const ws = await author.c.post(`${M}/docs/workspace`, { name: 'W', data: {}, visibility: 'public' });
    expect((await author.c.get(`${M}/docs/workspace/${ws.body.id}`)).body.visibility).toBe('private');

    const library = await reader.c.get(`${M}/library/scripts`);
    const names = library.body.map((s: { name: string }) => s.name);
    expect(names).toContain('RSI cross');
    expect(names).not.toContain('Private one');
    expect(library.body.find((s: { name: string }) => s.name === 'RSI cross')).toMatchObject({ author: 'Script Author', description: 'Crosses', source: 'v2' });
    expect((await reader.c.get(`${M}/library/scripts/${body.id}/use`)).body).toEqual({ name: 'RSI cross', source: 'v2', protected: false });
  });
});

describe('market data', () => {
  test('search and get return terminal instruments', async () => {
    const { c } = await activeUser(t);
    const found = await c.get(`${M}/instruments/search?q=btc&limit=5`);
    expect(found.status).toBe(200);
    expect(found.body[0]).toMatchObject({ key: 'BINANCE:BTCUSDT', exch: 'BINANCE', symbol: 'BTCUSDT', type: 'CRYPTO', name: 'BTC / USDT', tick: 0.01, lot: 1 });
    expect((await c.get(`${M}/instruments/search?q=btc&exch=NSE`)).body).toEqual([]);

    expect((await c.get(`${M}/instruments/get?key=BINANCE:ETHUSDT`)).body).toMatchObject({ key: 'BINANCE:ETHUSDT', display: 'ETHUSDT' });
    expect(await c.get(`${M}/instruments/get?key=NSE:99926000`)).toMatchObject({ status: 404, body: { detail: 'Unknown instrument (contracts expire; search again)' } });
  });

  test('history: bars in seconds as numbers, mapped interval names, unsupported intervals refused', async () => {
    const { c } = await activeUser(t);
    const base = 1_800_000_000_000;
    t.provider.candles = [candle(base, '100', true, 60), candle(base + 3_600_000, '101.5', true, 60)];
    const res = await c.get(`${M}/history?key=BINANCE:BTCUSDT&tf=1H`);
    expect(res.status).toBe(200);
    expect(res.body.bars).toEqual([[base / 1000, 100, 100, 100, 100, 10], [base / 1000 + 3600, 101.5, 101.5, 101.5, 101.5, 10]]);
    expect(res.body).toMatchObject({ tf: '1H', native: '1H', aggregated: false, from: base / 1000, utc_sessions: true, instrument: { key: 'BINANCE:BTCUSDT' } });

    const older = await c.get(`${M}/history?key=BINANCE:BTCUSDT&tf=1H&start=${base / 1000 + 1}&end=${base / 1000 + 7200}`);
    expect(older.body.bars.map((b: number[]) => b[0])).toEqual([base / 1000 + 3600]);

    // A page of months reaches back past 1970.
    expect((await c.get(`${M}/history?key=BINANCE:BTCUSDT&tf=1M`)).status).toBe(200);
    expect(await c.get(`${M}/history?key=BINANCE:BTCUSDT&tf=3m`)).toMatchObject({ status: 400, body: { code: 'UNSUPPORTED_TIMEFRAME' } });
    expect((await c.get(`${M}/history?key=BINANCE:NOPE&tf=1D`)).status).toBe(404);
  });

  test('quote: rows by key, unknown keys reported without failing the rest', async () => {
    const { c } = await activeUser(t);
    const res = await c.get(`${M}/quote?keys=BINANCE:BTCUSDT,BINANCE:ETHUSDT,BINANCE:NOPEUSDT,garbage`);
    expect(res.status).toBe(200);
    expect(res.body['BINANCE:BTCUSDT']).toMatchObject({ key: 'BINANCE:BTCUSDT', symbol: 'BTCUSDT', ltp: 73886.01, chgp: -2.7 });
    expect(res.body['BINANCE:ETHUSDT'].ltp).toBe(2093.12);
    expect(res.body['BINANCE:NOPEUSDT']).toMatchObject({ code: 'UNKNOWN_SYMBOL' });
    expect(res.body.garbage).toMatchObject({ code: 'UNKNOWN_SYMBOL' });
  });

  test('quote: an exchange that is down marks its rows instead of failing the request', async () => {
    const { c } = await activeUser(t);
    t.provider.down = true;
    t.clock.advance(10); // past the 5-second ticker cache
    try {
      const res = await c.get(`${M}/quote?keys=BINANCE:SOLUSDT,BINANCE:ETHBTC`);
      expect(res.status).toBe(200);
      expect(res.body['BINANCE:SOLUSDT']).toMatchObject({ key: 'BINANCE:SOLUSDT', code: 'PROVIDER_UNAVAILABLE' });
      expect(res.body['BINANCE:ETHBTC']).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    } finally {
      t.provider.down = false;
    }
  });

  test('logo is a generated SVG', async () => {
    const { c } = await activeUser(t);
    const res = await t.app.request(`${M}/logo/BINANCE%3ABTCUSDT`, { headers: { Cookie: c.cookie } });
    expect(res.headers.get('content-type')).toContain('image/svg+xml');
    expect(await res.text()).toContain('>BT</text>');
  });

  test('features not built yet answer 501, start-up reads answer empty', async () => {
    const { c } = await activeUser(t);
    expect(await c.get(`${M}/options/underlyings`)).toMatchObject({ status: 501, body: { detail: 'Not available yet' } });
    expect((await c.get(`${M}/alerts`)).body).toEqual([]);
    expect((await c.get(`${M}/paper/chart?keys=BINANCE:BTCUSDT`)).body).toEqual({ meta: {}, positions: [], orders: [], fills: [] });
  });
});

describe('live feed', () => {
  let port = 0;
  beforeAll(() => { t.app.listen({ port: 0 }); port = t.app.server!.port!; });

  const open = (cookie?: string) => {
    const ws = new WebSocket(`ws://localhost:${port}${M}/ws`, { headers: cookie ? { Cookie: cookie } : {} } as any);
    const messages: any[] = [];
    const waiters: (() => void)[] = [];
    ws.onmessage = e => { messages.push(JSON.parse(String(e.data))); waiters.splice(0).forEach(w => w()); };
    const next = async (pred: (m: any) => boolean, ms = 2000) => {
      const deadline = Date.now() + ms;
      for (;;) {
        const found = messages.find(pred);
        if (found) return found;
        if (Date.now() > deadline) throw new Error(`timed out; got ${JSON.stringify(messages)}`);
        await new Promise<void>(r => { waiters.push(r); setTimeout(r, 50); });
      }
    };
    return { ws, messages, next };
  };

  test('closes with 4401 without a session', async () => {
    const { ws } = open();
    const code = await new Promise<number>(resolve => { ws.onclose = e => resolve(e.code); });
    expect(code).toBe(4401);
  });

  test('hello, snapshot on sub, live ticks, pong, and unsub stops updates', async () => {
    const { c } = await activeUser(t);
    const { ws, messages, next } = open(c.cookie);
    expect(await next(m => m.type === 'hello')).toEqual({ type: 'hello', stream: 'tradinggurukul', state: 'live' });

    ws.send(JSON.stringify({ op: 'sub', keys: ['BINANCE:BTCUSDT'] }));
    const snapshot = await next(m => m.type === 'ticks');
    expect(snapshot.data['BINANCE:BTCUSDT']).toMatchObject({ key: 'BINANCE:BTCUSDT', ltp: 73886.01 });

    // Wait until the hub has the subscription, then push a live ticker.
    for (let i = 0; i < 40 && !t.feed.topics.some(tp => tp.symbol === 'BTCUSDT'); i++) await Bun.sleep(25);
    t.feed.emit({ type: 'ticker', topic: { kind: 'ticker', exchange: 'BINANCE', symbol: 'BTCUSDT' }, ticker: { ...ticker('BTCUSDT', '75000', '1.5', '1'), time: Date.now() } });
    const live = await next(m => m.type === 'ticks' && m.data['BINANCE:BTCUSDT']?.ltp === 75000);
    const tick = live.data['BINANCE:BTCUSDT'];
    expect(tick.chgp).toBe(1.5);
    expect(Math.abs(tick.rx - tick.t)).toBeLessThan(5);

    ws.send(JSON.stringify({ op: 'ping' }));
    expect(await next(m => m.type === 'pong')).toMatchObject({ feed: 'live' });

    ws.send(JSON.stringify({ op: 'unsub', keys: ['BINANCE:BTCUSDT'] }));
    for (let i = 0; i < 40 && t.feed.topics.some(tp => tp.symbol === 'BTCUSDT'); i++) await Bun.sleep(25);
    expect(t.feed.topics.some(tp => tp.symbol === 'BTCUSDT')).toBe(false);
    const count = messages.length;
    t.feed.emit({ type: 'ticker', topic: { kind: 'ticker', exchange: 'BINANCE', symbol: 'BTCUSDT' }, ticker: ticker('BTCUSDT', '76000', '2', '1') });
    await Bun.sleep(100);
    expect(messages.length).toBe(count);
    ws.close();
  });
});
