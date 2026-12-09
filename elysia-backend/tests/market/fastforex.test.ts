import { describe, expect, test } from 'bun:test';
import { ProviderUnavailableError } from '../../src/modules/market/application/errors';
import type { FeedEvent, FeedStatus } from '../../src/modules/market/application/ports';
import { FASTFOREX_LISTINGS } from '../../src/modules/market/infrastructure/fastforex/fastforex-catalog';
import { FastForexHistoryLimitError, FastForexHttp, type FastForexBar, type FastForexQuote } from '../../src/modules/market/infrastructure/fastforex/fastforex-http';
import { FastForexLiveFeed, type FastForexSocket } from '../../src/modules/market/infrastructure/fastforex/fastforex-live-feed';
import { FastForexRestProvider } from '../../src/modules/market/infrastructure/fastforex/fastforex-rest.provider';
import { bucketStart, UTC_OFFSET_MS } from '../../src/modules/market/infrastructure/ist-time';
import { FOREX_LISTINGS } from '../../src/modules/market/infrastructure/tradingview/tradingview-catalog';

/** Unix ms of a UTC time on 2026-12-09 (a Wednesday). */
const utc = (h: number, m: number, s = 0, day = 9) => Date.UTC(2026, 11, day, h, m, s);
const NOW = utc(10, 30);
const MIN = 60_000;
const HOUR = 3_600_000;

describe('UTC candle buckets', () => {
  test('forex days, weeks and 4h bars follow UTC', () => {
    const t = utc(10, 47, 12);
    expect(bucketStart(t, '15m', 0, UTC_OFFSET_MS)).toBe(utc(10, 45));
    expect(bucketStart(t, '4h', 0, UTC_OFFSET_MS)).toBe(utc(8, 0));
    expect(bucketStart(t, '1d', 0, UTC_OFFSET_MS)).toBe(utc(0, 0));
    expect(bucketStart(t, '1w', 0, UTC_OFFSET_MS)).toBe(utc(0, 0, 0, 7)); // Monday
    expect(bucketStart(t, '1M', 0, UTC_OFFSET_MS)).toBe(utc(0, 0, 0, 1));
  });
});

describe('catalog', () => {
  test('lists the same pairs as before with sensible precision', () => {
    expect(FASTFOREX_LISTINGS.map(l => l.symbol)).toEqual(FOREX_LISTINGS.map(l => l.symbol));
    expect(FASTFOREX_LISTINGS.find(l => l.symbol === 'EURUSD')?.precision).toBe(5);
    expect(FASTFOREX_LISTINGS.find(l => l.symbol === 'USDJPY')?.precision).toBe(3);
    expect(FASTFOREX_LISTINGS.find(l => l.symbol === 'USDINR')?.precision).toBe(4);
  });
});

type Call = { url: URL; headers: Record<string, string> };
function fakeFetch(handler: (url: URL) => Response) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push({ url: u, headers: init?.headers as Record<string, string> });
    return handler(u);
  };
  return { calls, fetch };
}

describe('HTTP client', () => {
  const client = (fetch: (url: string, init?: RequestInit) => Promise<Response>, now = () => NOW) =>
    new FastForexHttp({ apiKey: 'ff-secret', fetch, now, sleep: async () => {} });

  test('quotes up to 10 pairs per request, per one unit of the base currency', async () => {
    const { calls, fetch } = fakeFetch(url => {
      const pairs = url.searchParams.get('pairs')!.split(',');
      return Response.json({ quotes: Object.fromEntries(pairs.map(p => [p, p === 'JPYINR' ? { bid: '55.10', ask: '55.20', tsp: '1796812200000', size: 100 } : { bid: '1.1', ask: '1.2', tsp: '1796812200000', size: 1 }])) });
    });
    const quotes = await client(fetch).quotes(FOREX_LISTINGS.map(l => l.symbol));
    expect(calls.map(c => c.url.searchParams.get('pairs')!.split(',').length)).toEqual([10, 1]);
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe('https://api.fastforex.io/fx/quote');
    expect(calls[0]!.headers['X-API-KEY']).toBe('ff-secret');
    expect(calls[0]!.url.search).not.toContain('ff-secret');
    expect(quotes.get('JPYINR')).toEqual({ bid: 0.551, ask: 0.552, time: 1796812200000 });
    expect(quotes.size).toBe(11);
  });

  test('OHLC asks for Unix-ms times and returns bars oldest first', async () => {
    const { calls, fetch } = fakeFetch(() => Response.json({
      pair: 'EURUSD', interval: 'PT1M', size: 1,
      results: [{ dtm: utc(10, 29), o: 1.1, h: 1.2, l: 1.0, c: 1.15 }, { dtm: utc(10, 28), o: 1.0, h: 1.1, l: 0.9, c: 1.1 }, { dtm: 'bad', o: 1 }],
    }));
    const bars = await client(fetch).ohlc('EURUSD', 'PT1M', NOW, 2);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ pair: 'EURUSD', interval: 'PT1M', end: String(NOW), limit: '2', dtmfmt: 'TSP' });
    expect(bars.map(b => b.time)).toEqual([utc(10, 28), utc(10, 29)]);
  });

  test('a refused key fails fast for a minute without echoing it; a missing plan feature says so', async () => {
    let now = NOW;
    let status = 401;
    const { calls, fetch } = fakeFetch(() => Response.json({ error: 'Invalid API key' }, { status }));
    const http = client(fetch, () => now);
    const refused = await http.quotes(['EURUSD']).catch(e => e);
    expect(refused).toBeInstanceOf(ProviderUnavailableError);
    expect(refused.message).toContain('FASTFOREX_API_KEY');
    expect(refused.message).not.toContain('ff-secret');
    await expect(http.quotes(['EURUSD'])).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(calls).toHaveLength(1);
    now += 61_000;
    status = 403;
    const plan = await http.ohlc('EURUSD', 'PT1M', now).catch(e => e);
    expect(plan.message).toContain('Premium');
    expect(plan).not.toBeInstanceOf(FastForexHistoryLimitError);

    const trial = fakeFetch(() => Response.json({ error: 'Historical data limited during trial' }, { status: 403 }));
    const old = await client(trial.fetch, () => now).ohlc('EURUSD', 'PT1H', now - 30 * 86_400_000).catch(e => e);
    expect(old).toBeInstanceOf(FastForexHistoryLimitError);
  });
});

const bar = (time: number, o: number, h: number, l: number, c: number): FastForexBar => ({ time, open: o, high: h, low: l, close: c });

/** An OHLC source over `bars`: like FastForex, the newest `limit` bars at or before `end`. */
function fakeHttp(bars: FastForexBar[], quotes = new Map<string, FastForexQuote>()) {
  const ohlcCalls: { pair: string; interval: string; end: number; limit: number }[] = [];
  const quoteCalls: string[][] = [];
  const http = {
    ohlc: async (pair: string, interval: string, end: number, limit = 100) => {
      ohlcCalls.push({ pair, interval, end, limit });
      return bars.filter(b => b.time <= end).slice(-limit);
    },
    quotes: async (pairs: string[]) => {
      quoteCalls.push(pairs);
      return new Map([...quotes].filter(([p]) => pairs.includes(p)));
    },
    remainingQuota: async () => ({ remaining: 900_000, monthly: 1_000_000 }),
  } as unknown as FastForexHttp;
  return { http, ohlcCalls, quoteCalls };
}

describe('REST provider', () => {
  test('pages 1-minute history 100 bars at a time and builds 5m candles in UTC', async () => {
    const minutes = Array.from({ length: 1000 }, (_, i) => bar(NOW - (1000 - i) * MIN, 1.1, 1.1 + i / 1e5, 1.09, 1.1));
    const { http, ohlcCalls } = fakeHttp(minutes);
    const p = new FastForexRestProvider({ http, now: () => NOW });
    const ones = await p.fetchCandles('EURUSD', '1m', { limit: 250 });
    expect(ohlcCalls.map(c => c.limit)).toEqual([100, 100, 50]);
    expect(ohlcCalls[1]!.end).toBe(NOW - 100 * MIN - 1);
    expect(ones).toHaveLength(250);
    expect(ones.at(-1)).toMatchObject({ openTime: NOW - MIN, volume: '0' });

    const fives = await p.fetchCandles('EURUSD', '5m', { limit: 20 });
    expect(fives).toHaveLength(20);
    expect(fives.every(c => c.openTime % (5 * MIN) === 0)).toBe(true);
    expect(fives.at(-1)).toMatchObject({ openTime: utc(10, 25), open: '1.1', low: '1.09' });
  });

  test('stops when history runs out and caps each load at 10 requests', async () => {
    const hours = Array.from({ length: 2000 }, (_, i) => bar(NOW - (2000 - i) * HOUR, 1, 1.01, 0.99, 1));
    const { http, ohlcCalls } = fakeHttp(hours);
    const p = new FastForexRestProvider({ http, now: () => NOW });
    const fourHours = await p.fetchCandles('GBPUSD', '4h', { limit: 300 });
    expect(ohlcCalls).toHaveLength(10);
    expect(fourHours.every(c => new Date(c.openTime).getUTCHours() % 4 === 0)).toBe(true);
    expect(fourHours.length).toBeLessThanOrEqual(251);

    const short = fakeHttp(hours.slice(-30));
    await new FastForexRestProvider({ http: short.http, now: () => NOW }).fetchCandles('GBPUSD', '1h', { limit: 300 });
    expect(short.ohlcCalls).toHaveLength(1);
    expect(await p.fetchCandles('NOPE', '1h', { limit: 10 })).toEqual([]);
  });

  test('a trial key\'s history window ends the history instead of failing the load', async () => {
    const hours = Array.from({ length: 1000 }, (_, i) => bar(NOW - (1000 - i) * HOUR, 1, 1.01, 0.99, 1));
    const { http } = fakeHttp(hours);
    const windowStart = NOW - 150 * HOUR; // pages ending before this are refused, like FastForex trials
    const ohlc = http.ohlc.bind(http);
    http.ohlc = async (pair, interval, end, limit) => {
      if (end < windowStart) throw new FastForexHistoryLimitError('Historical data limited during trial');
      return ohlc(pair, interval, end, limit);
    };
    const p = new FastForexRestProvider({ http, now: () => NOW });
    const latest = await p.fetchCandles('EURUSD', '1h', { limit: 500 });
    expect(latest).toHaveLength(200); // the two pages inside the window
    expect(await p.fetchCandles('EURUSD', '1h', { limit: 500, endTime: latest[0]!.openTime - 1 })).toEqual([]);

    // Any other refusal still fails, so the stored history is served instead.
    http.ohlc = async () => { throw new ProviderUnavailableError('FastForex plan does not include /fx/ohlc/time-series'); };
    await expect(p.fetchCandles('EURUSD', '1h', { limit: 10 })).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  test('tickers use the live bid and the day bars, refreshed at most every 15 minutes', async () => {
    let now = NOW;
    const days = [bar(utc(0, 0, 0, 8), 1.16, 1.17, 1.15, 1.165), bar(utc(0, 0), 1.165, 1.168, 1.162, 1.166)];
    const { http, ohlcCalls } = fakeHttp(days);
    const p = new FastForexRestProvider({ http, now: () => now });
    p.priceSource = { prices: async () => new Map([['EURUSD', { bid: 1.17, ask: 1.17002, time: now }]]) };
    const [t] = await p.fetchTickers(['EURUSD', 'NOPE']);
    expect(t).toMatchObject({
      exchange: 'FOREX', symbol: 'EURUSD', lastPrice: '1.17', priceChange: '0.005', priceChangePercent: '0.429',
      openPrice: '1.165', highPrice: '1.17', lowPrice: '1.162', bidPrice: '1.17', askPrice: '1.17002', volume: '0',
    });
    expect(ohlcCalls.map(c => [c.pair, c.interval, c.limit])).toEqual([['EURUSD', 'P1D', 2]]);
    await p.fetchTickers(['EURUSD']);
    expect(ohlcCalls).toHaveLength(1);
    now += 16 * MIN;
    await p.fetchTickers(['EURUSD']);
    expect(ohlcCalls).toHaveLength(2);
  });
});

class FakeSocket implements FastForexSocket {
  readyState = 1;
  sent: any[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onclose: ((event?: { code?: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; this.readyState = 3; }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
  /** The server's connect, auth and subscribe replies. */
  handshake(subscribeStatus = 200) {
    this.receive({ op: 'connect', status: 200, msg: 'Connected to server' });
    this.receive({ op: 'auth', status: 200, msg: 'Authenticated OK' });
    this.receive({ op: 'subscribe', status: subscribeStatus, msg: subscribeStatus === 200 ? 'Subscribed' : 'No access to requested stream' });
  }
}

function liveFeed(options: { streaming: boolean; maxStreamPairs?: number; quotes?: Map<string, FastForexQuote> }) {
  let now = NOW;
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; at: number }[] = [];
  const events: FeedEvent[] = [];
  const statuses: FeedStatus[] = [];
  const logs: string[] = [];
  const infos: string[] = [];
  const quotes = options.quotes ?? new Map(['EURUSD', 'GBPUSD', 'USDJPY', 'USDINR'].map(p => [p, { bid: 1.5, ask: 1.5001, time: NOW }]));
  const fake = fakeHttp([], quotes);
  const feed = new FastForexLiveFeed({
    apiKey: 'ff-secret', http: fake.http, streaming: options.streaming, maxStreamPairs: options.maxStreamPairs ?? 2, pollMs: 60_000,
    stats: { cached: () => ({ open: 1.4, high: 1.6, low: 1.3, prevClose: 1.45 }), refresh: async () => {} },
    createSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; },
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, at: now + ms }; timers.push(t); return t; },
    clearTimer: t => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); },
    log: m => logs.push(m), info: m => infos.push(m),
  });
  feed.onEvent(e => events.push(e));
  feed.onStatus(s => statuses.push(s));
  const advance = async (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = timers.filter(t => t.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = Math.max(now, due.at);
      timers.splice(timers.indexOf(due), 1);
      due.fn();
      await Bun.sleep(0);
    }
    now = target;
    await Bun.sleep(0);
  };
  return { feed, sockets, events, statuses, logs, infos, advance, quoteCalls: fake.quoteCalls, setNow: (t: number) => { now = t; } };
}

const tickerTopic = (symbol: string) => ({ kind: 'ticker' as const, exchange: 'FOREX', symbol });

describe('live feed', () => {
  test('streams up to the plan allowance and polls the rest', async () => {
    const { feed, sockets, events, statuses, advance, quoteCalls, infos } = liveFeed({ streaming: true, maxStreamPairs: 2 });
    feed.setTopics([tickerTopic('EURUSD'), tickerTopic('GBPUSD'), tickerTopic('USDJPY'), tickerTopic('BTCUSDT'), { kind: 'ticker', exchange: 'BINANCE', symbol: 'BTCUSDT' }]);
    await advance(250);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('wss://fastforex.wsdx.io');
    expect(quoteCalls).toEqual([['USDJPY']]);
    sockets[0]!.handshake();
    expect(sockets[0]!.sent).toEqual([{ op: 'auth', key: 'ff-secret' }, { op: 'subscribe', stream: 'fx1s', pairs: ['EURUSD', 'GBPUSD'] }]);
    expect(statuses.at(-1)).toBe('live');
    expect(infos).toContain('Stream connected: EURUSD, GBPUSD');

    sockets[0]!.receive({ op: 'price', sym: 'EURUSD', bid: '1.17001', ask: '1.17003' });
    const ticker = events.filter(e => e.type === 'ticker').map(e => (e as Extract<FeedEvent, { type: 'ticker' }>).ticker).find(t => t.symbol === 'EURUSD');
    expect(ticker).toMatchObject({ lastPrice: '1.17001', bidPrice: '1.17001', askPrice: '1.17003', priceChange: '-0.27999', openPrice: '1.4' });

    // Polled pairs refresh on the poll interval, not faster.
    await advance(59_000);
    expect(quoteCalls).toHaveLength(1);
    await advance(1_000);
    expect(quoteCalls).toHaveLength(2);

    // Changing the streamed pairs needs a new connection (there is no unsubscribe).
    feed.setTopics([tickerTopic('EURUSD'), tickerTopic('USDINR')]);
    await advance(250);
    expect(sockets[0]!.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    sockets[1]!.handshake();
    expect(sockets[1]!.sent.at(-1)).toEqual({ op: 'subscribe', stream: 'fx1s', pairs: ['EURUSD', 'USDINR'] });

    feed.setTopics([]);
    await advance(250);
    expect(sockets[1]!.closed).toBe(true);
    expect(feed.status).toBe('idle');
  });

  test('builds UTC candles from streamed bids', async () => {
    const { feed, sockets, events, advance } = liveFeed({ streaming: true });
    feed.setTopics([{ kind: 'candles', exchange: 'FOREX', symbol: 'EURUSD', timeframe: '1m' }]);
    await advance(250);
    sockets[0]!.handshake();
    const price = (bid: string, at: number) => sockets[0]!.receive({ op: 'price', sym: 'EURUSD', bid, ask: bid, tsp: at });
    price('1.17001', utc(10, 30, 20));
    price('1.17010', utc(10, 31, 0));
    price('1.16990', utc(10, 31, 30));
    price('1.17000', utc(10, 32, 1));
    const candles = events.filter(e => e.type === 'candle').map(e => (e as Extract<FeedEvent, { type: 'candle' }>).candle);
    const closed = candles.filter(c => c.isClosed);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ openTime: utc(10, 31), open: '1.1701', high: '1.1701', low: '1.1699', close: '1.1699', volume: '0' });
  });

  test('without streaming on the plan it polls every pair instead', async () => {
    const { feed, sockets, logs, advance, quoteCalls } = liveFeed({ streaming: true, maxStreamPairs: 2 });
    feed.setTopics([tickerTopic('EURUSD'), tickerTopic('GBPUSD')]);
    await advance(250);
    sockets[0]!.handshake(403);
    expect(sockets[0]!.closed).toBe(true);
    expect(logs.join('\n')).toContain('no streaming');
    expect(quoteCalls.at(-1)).toEqual(['EURUSD', 'GBPUSD']);
    await advance(0); // the poll answers
    expect(feed.status).toBe('live');
    await advance(25 * 60_000);
    expect(sockets).toHaveLength(1); // the stream is retried after 30 minutes
    await advance(5 * 60_000);
    expect(sockets).toHaveLength(2);
    expect(logs.join('\n')).not.toContain('ff-secret');
  });

  test('polling only: REST tickers fetch missing pairs once, then read the cache until the hold ends', async () => {
    const { feed, sockets, advance, quoteCalls, infos } = liveFeed({ streaming: false });
    const prices = await feed.prices(['EURUSD', 'GBPUSD', 'NOPE']);
    expect([...prices.keys()].sort()).toEqual(['EURUSD', 'GBPUSD']);
    expect(sockets).toHaveLength(0);
    const before = quoteCalls.length;
    await feed.prices(['EURUSD', 'GBPUSD']);
    expect(quoteCalls).toHaveLength(before);
    await advance(60_000);
    expect(quoteCalls.at(-1)).toEqual(['EURUSD', 'GBPUSD']);
    await advance(10 * 60_000);
    expect(feed.status).toBe('idle');
    expect(infos.at(-1)).toBe('Live feed stopped: no FOREX pairs are wanted');
    const settled = quoteCalls.length;
    await advance(5 * 60_000);
    expect(quoteCalls).toHaveLength(settled);
  });

  test('reconnects the stream with backoff and logs the remaining quota', async () => {
    const { feed, sockets, advance, infos } = liveFeed({ streaming: true });
    feed.setTopics([tickerTopic('EURUSD')]);
    await advance(250);
    sockets[0]!.handshake();
    sockets[0]!.onclose?.({ code: 1006 });
    expect(feed.status).toBe('reconnecting');
    await advance(100);
    expect(sockets).toHaveLength(1);
    await advance(2_000);
    expect(sockets).toHaveLength(2);
    expect(infos).toContain('Monthly quota: 900,000 of 1,000,000 calls left');
  });
});
