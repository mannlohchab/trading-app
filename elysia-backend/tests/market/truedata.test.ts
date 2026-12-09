import { describe, expect, test } from 'bun:test';
import { ProviderUnavailableError } from '../../src/modules/market/application/errors';
import type { FeedEvent, FeedStatus } from '../../src/modules/market/application/ports';
import type { Candle } from '../../src/modules/market/domain/types';
import { bucketStart, nextBucketStart, parseIstDateTime } from '../../src/modules/market/infrastructure/ist-time';
import { NSE_LISTINGS } from '../../src/modules/market/infrastructure/tradingview/tradingview-catalog';
import { NSE_SESSION_ANCHOR_MINUTES, TRUEDATA_NSE_LISTINGS } from '../../src/modules/market/infrastructure/truedata/truedata-catalog';
import { parseBarsCsv, trueDataTime, TrueDataHttp, type TrueDataBar } from '../../src/modules/market/infrastructure/truedata/truedata-http';
import { TrueDataLiveFeed, type TrueDataSocket } from '../../src/modules/market/infrastructure/truedata/truedata-live-feed';
import { TrueDataRestProvider, type TrueDataQuote } from '../../src/modules/market/infrastructure/truedata/truedata-rest.provider';

/** Unix ms of an IST wall-clock time on 2026-12-09 (a Wednesday). */
const ist = (h: number, m: number, s = 0, day = 9) => Date.UTC(2026, 11, day, h, m, s) - 330 * 60_000;
const NOW = ist(10, 10);

describe('time helpers', () => {
  test('request times and response timestamps are IST', () => {
    expect(trueDataTime(ist(10, 10, 5))).toBe('261209T10:10:05');
    expect(trueDataTime(ist(0, 30))).toBe('261209T00:30:00');
    expect(parseIstDateTime('2026-12-09T10:10:05')).toBe(ist(10, 10, 5));
    expect(parseIstDateTime('2026-12-09T10:10:05.250')).toBe(ist(10, 10, 5) + 250);
    expect(parseIstDateTime('2026-12-09')).toBe(ist(0, 0));
    expect(parseIstDateTime('yesterday')).toBeNull();
  });

  test('NSE intraday bars longer than 15 minutes start at :15', () => {
    const t = ist(10, 20);
    const open = NSE_SESSION_ANCHOR_MINUTES;
    expect(open).toBe(555);
    expect(bucketStart(t, '1m', open)).toBe(ist(10, 20));
    expect(bucketStart(t, '15m', open)).toBe(bucketStart(t, '15m'));
    expect(bucketStart(t, '30m', open)).toBe(ist(10, 15));
    expect(bucketStart(t, '1h', open)).toBe(ist(10, 15));
    expect(bucketStart(ist(10, 14), '1h', open)).toBe(ist(9, 15));
    expect(bucketStart(t, '4h', open)).toBe(ist(9, 15));
    expect(bucketStart(ist(15, 29), '4h', open)).toBe(ist(13, 15));
    expect(nextBucketStart(t, '1h', open)).toBe(ist(11, 15));
    expect(bucketStart(t, '1d', open)).toBe(ist(0, 0));
  });

  test('parses CSV bars, oldest first, skipping bad rows', () => {
    const csv = 'timestamp,open,high,low,close,volume,oi\r\n2026-12-08T09:16:00,2,3,1,2.5,100,0\r\n2026-12-08T09:15:00,1,2,0.5,1.5,50,\r\nbad,row\r\n';
    expect(parseBarsCsv(csv)).toEqual([
      { time: ist(9, 15, 0, 8), open: 1, high: 2, low: 0.5, close: 1.5, volume: 50 },
      { time: ist(9, 16, 0, 8), open: 2, high: 3, low: 1, close: 2.5, volume: 100 },
    ]);
    expect(parseBarsCsv('timestamp,open,high,low,close,volume,oi\n2026-12-08,10,11,9,10.5,7,0')[0]!.time).toBe(ist(0, 0, 0, 8));
  });
});

describe('catalog', () => {
  test('keeps the NSE symbols and maps the indices to TrueData names', () => {
    expect(TRUEDATA_NSE_LISTINGS.map(l => l.symbol)).toEqual(NSE_LISTINGS.map(l => l.symbol));
    expect(TRUEDATA_NSE_LISTINGS.find(l => l.symbol === 'NIFTY')).toEqual({ symbol: 'NIFTY', tdSymbol: 'NIFTY 50', index: true });
    expect(TRUEDATA_NSE_LISTINGS.find(l => l.symbol === 'BANKNIFTY')?.tdSymbol).toBe('NIFTY BANK');
    expect(TRUEDATA_NSE_LISTINGS.find(l => l.symbol === 'RELIANCE')).toEqual({ symbol: 'RELIANCE', tdSymbol: 'RELIANCE', index: false });
  });
});

type Call = { url: string; init?: RequestInit };
function fakeFetch(responses: (() => Response)[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected request ${url}`);
    return next();
  };
  return { calls, fetch };
}
const token = (value = 't1') => () => Response.json({ access_token: value, token_type: 'bearer', expires_in: 3600 });
const csv = (body: string) => () => new Response(body);
const BARS = 'timestamp,open,high,low,close,volume,oi\r\n2026-12-09T09:15:00,24000,24050,23990,24010,0,0\r\n';

describe('HTTP client', () => {
  const http = (fetch: (url: string, init?: RequestInit) => Promise<Response>, now = () => NOW) =>
    new TrueDataHttp({ user: 'td user', password: 's3cret&', fetch, now, sleep: async () => {} });

  test('logs in once for concurrent requests and sends the Bearer token', async () => {
    const { calls, fetch } = fakeFetch([token(), csv(BARS), csv(BARS)]);
    const client = http(fetch);
    const [a] = await Promise.all([
      client.bars('NIFTY 50', '60min', ist(9, 15, 0, 8), NOW),
      client.bars('NIFTY 50', '60min', ist(9, 15, 0, 8), NOW),
    ]);
    expect(a).toEqual([{ time: ist(9, 15), open: 24000, high: 24050, low: 23990, close: 24010, volume: 0 }]);
    expect(calls).toHaveLength(3);
    expect(calls[0]!.url).toBe('https://auth.truedata.in/token');
    expect(Object.fromEntries(new URLSearchParams(String(calls[0]!.init!.body)))).toEqual({ username: 'td user', password: 's3cret&', grant_type: 'password' });
    expect(calls[1]!.url).toBe('https://history.truedata.in/getbars?symbol=NIFTY%2050&from=261208T09:15:00&to=261209T10:10:00&response=csv&interval=60min');
    expect((calls[1]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer t1');
  });

  test('logs in again when the token is refused, and renews it before it expires', async () => {
    let now = NOW;
    const { calls, fetch } = fakeFetch([
      token('t1'), () => new Response('{"Message":"Authorization has been denied for this request."}', { status: 401 }),
      token('t2'), csv(BARS),
      token('t3'), csv(BARS),
    ]);
    const client = http(fetch, () => now);
    expect(await client.bars('RELIANCE', '1min', NOW - 60_000, NOW)).toHaveLength(1);
    expect((calls[3]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer t2');
    now += 3_600_000 - 30_000; // within a minute of expiry
    await client.bars('RELIANCE', '1min', NOW - 60_000, NOW);
    expect((calls[5]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer t3');
  });

  test('a refused login fails fast for a minute and never echoes the password', async () => {
    let now = NOW;
    const { calls, fetch } = fakeFetch([
      () => Response.json({ error: 'invalid_grant', error_description: 'The user name or password is incorrect.' }, { status: 400 }),
      token(), csv(BARS),
    ]);
    const client = http(fetch, () => now);
    const error = await client.bars('RELIANCE', '1min', NOW - 60_000, NOW).catch(e => e);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(error.message).toContain('The user name or password is incorrect.');
    expect(error.message).not.toContain('s3cret');
    await expect(client.bars('RELIANCE', '1min', NOW - 60_000, NOW)).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(calls).toHaveLength(1);
    now += 61_000;
    expect(await client.bars('RELIANCE', '1min', NOW - 60_000, NOW)).toHaveLength(1);
  });

  test('no data is an empty list; rate limits and bad parameters are errors', async () => {
    const { fetch } = fakeFetch([
      token(), csv('No data exists for NIFTY 50'),
      () => new Response('API request quota exceeded!', { status: 429 }),
    ]);
    const client = http(fetch);
    expect(await client.bars('NIFTY 50', '1min', NOW - 60_000, NOW)).toEqual([]);
    const limited = await client.bars('NIFTY 50', '1min', NOW - 60_000, NOW).catch(e => e);
    expect(limited).toBeInstanceOf(ProviderUnavailableError);
    expect(limited.retryAfterMs).toBe(2_000);
  });
});

const bar = (time: number, o: number, h: number, l: number, c: number, v = 10): TrueDataBar => ({ time, open: o, high: h, low: l, close: c, volume: v });

describe('REST provider', () => {
  function provider(bars: TrueDataBar[], now = ist(11, 0), quotes?: Map<string, TrueDataQuote>) {
    const requests: { symbol: string; interval: string; from: number; to: number }[] = [];
    const asked: string[][] = [];
    const p = new TrueDataRestProvider({
      http: { bars: async (symbol: string, interval: string, from: number, to: number) => { requests.push({ symbol, interval, from, to }); return bars.filter(b => b.time >= from && b.time <= to); } } as unknown as TrueDataHttp,
      quotes: { quotes: async symbols => { asked.push(symbols); return quotes ?? new Map(); } },
      now: () => now,
    });
    return { p, requests, asked };
  }

  test('lists the catalog as NSE instruments', async () => {
    const instruments = await provider([]).p.fetchInstruments();
    expect(instruments).toHaveLength(NSE_LISTINGS.length);
    expect(instruments.find(i => i.symbol === 'NIFTY')).toMatchObject({
      exchange: 'NSE', quoteAsset: 'INR', marketType: 'SPOT', pricePrecision: 2, metadata: { source: 'TRUEDATA', tdSymbol: 'NIFTY 50', index: true },
    });
  });

  test('hourly candles start at :15 and only past ones are closed', async () => {
    const { p, requests } = provider([bar(ist(9, 15), 24000, 24050, 23990, 24010), bar(ist(10, 15), 24010, 24100, 24000, 24080)]);
    const candles = await p.fetchCandles('NIFTY', '1h', { limit: 5 });
    expect(requests[0]).toMatchObject({ symbol: 'NIFTY 50', interval: '60min', to: ist(11, 0) });
    expect(candles.map(c => [c.openTime, c.closeTime, c.isClosed])).toEqual([
      [ist(9, 15), ist(10, 15) - 1, true],
      [ist(10, 15), ist(11, 15) - 1, false],
    ]);
    expect(candles[1]).toMatchObject({ open: '24010', high: '24100', low: '24000', close: '24080', volume: '10' });
  });

  test('4h candles are built from hourly bars of the session (09:15–13:15, 13:15–15:30)', async () => {
    const hours = [9, 10, 11, 12, 13, 14, 15].map((h, i) => bar(ist(h, 15, 0, 8), 100 + i, 101 + i, 99 + i, 100.5 + i, 10 + i));
    const { p } = provider(hours);
    const candles = await p.fetchCandles('RELIANCE', '4h', { limit: 10 });
    expect(candles).toHaveLength(2);
    expect(candles[0]).toMatchObject({ openTime: ist(9, 15, 0, 8), open: '100', high: '104', low: '99', close: '103.5', volume: '46', isClosed: true });
    expect(candles[1]).toMatchObject({ openTime: ist(13, 15, 0, 8), open: '104', high: '107', low: '103', close: '106.5', volume: '45' });
  });

  test('weekly candles come from daily bars; endTime and limit are respected', async () => {
    // Midnight IST of a 2026 date (month 0-based). 30 Nov and 7 Dec are Mondays.
    const day = (month: number, d: number) => Date.UTC(2026, month, d) - 330 * 60_000;
    const sessions: [number, number][] = [[10, 30], [11, 1], [11, 2], [11, 3], [11, 4], [11, 7], [11, 8]];
    const { p, requests } = provider(sessions.map(([m, d], i) => bar(day(m, d), 10 + i, 11 + i, 9 + i, 10.5 + i)));
    const weeks = await p.fetchCandles('TCS', '1w', { limit: 2 });
    expect(requests[0]!.interval).toBe('eod');
    expect(weeks.map(w => w.openTime)).toEqual([day(10, 30), day(11, 7)]);
    expect(weeks[0]).toMatchObject({ open: '10', high: '15', low: '9', close: '14.5', volume: '50', isClosed: true });
    expect(weeks[1]).toMatchObject({ open: '15', high: '17', low: '14', close: '16.5', volume: '20', isClosed: false });
    const before = await p.fetchCandles('TCS', '1d', { limit: 2, endTime: ist(12, 0, 0, 3) });
    expect(before.map(c => c.openTime)).toEqual([day(11, 2), day(11, 3)]);
  });

  test('skips malformed bars and unknown symbols', async () => {
    const { p, requests } = provider([bar(ist(9, 15), 10, 9, 11, 10), bar(ist(9, 16), 10, 11, 9, 10.5)]);
    expect(await p.fetchCandles('RELIANCE', '1m', { limit: 10 })).toHaveLength(1);
    expect(await p.fetchCandles('NOPE', '1m', { limit: 10 })).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  test('tickers come from the live quotes, change measured from the previous close', async () => {
    const quotes = new Map<string, TrueDataQuote>([['RELIANCE', { ltp: 1300, prevClose: 1280, open: 1285, high: 1310, low: 1282, volume: 1000, turnover: 1_300_000, bid: 1299.9, ask: 1300.1 }]]);
    const { p, asked } = provider([], NOW, quotes);
    const [t] = await p.fetchTickers(['RELIANCE', 'NOPE']);
    expect(asked[0]).toEqual(['RELIANCE']);
    expect(t).toMatchObject({
      exchange: 'NSE', symbol: 'RELIANCE', lastPrice: '1300', priceChange: '20', priceChangePercent: '1.563', openPrice: '1285',
      highPrice: '1310', lowPrice: '1282', volume: '1000', quoteVolume: '1300000', bidPrice: '1299.9', askPrice: '1300.1', time: NOW,
    });
    await p.fetchTickers();
    expect(asked[1]).toHaveLength(NSE_LISTINGS.length);
  });
});

class FakeSocket implements TrueDataSocket {
  readyState = 0;
  sent: any[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onclose: ((event?: { code?: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly url: string) { queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; this.readyState = 3; }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

const welcome = (maxsymbols = 50) => ({ success: true, message: 'TrueData Real Time Data Service', segments: '["NSEEQ"]', maxsymbols, subscription: 'tick', validity: '2027-01-01T00:00:00' });
const touchline = (symbol: string, id: string, ltp: number) =>
  [symbol, id, '2026-12-09T10:09:59', String(ltp), '5', String(ltp - 5), '1000', '1285', '1310', '1282', '1280', '0', '0', '1300000', String(ltp - 0.1), '10', String(ltp + 0.1), '12'];
const tick = (id: string, at: string, ltp: number, volume: number) =>
  ({ trade: [id, at, String(ltp), '2', '1295', String(volume), '1285', '1310', '1282', '1280', '0', '0', '1302602', '', '55', String(ltp - 0.05), '4', String(ltp + 0.05), '3'] });

function liveFeed(options: { seed?: (symbol: string, tf: any) => Promise<Candle | null> } = {}) {
  let now = NOW;
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; at: number }[] = [];
  const events: FeedEvent[] = [];
  const statuses: FeedStatus[] = [];
  const logs: string[] = [];
  const infos: string[] = [];
  const feed = new TrueDataLiveFeed({
    user: 'td user', password: 'p&ss', port: 8084,
    seed: options.seed,
    createSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; },
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, at: now + ms }; timers.push(t); return t; },
    clearTimer: t => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); },
    log: message => logs.push(message),
    info: message => infos.push(message),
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
  return { feed, sockets, events, statuses, logs, infos, advance };
}

const candlesOf = (events: FeedEvent[]) => events.filter(e => e.type === 'candle').map(e => (e as Extract<FeedEvent, { type: 'candle' }>).candle);

describe('live feed', () => {
  test('subscribes after the welcome and streams tickers from the touchline and ticks', async () => {
    const { feed, sockets, events, statuses, infos, advance } = liveFeed();
    feed.setTopics([
      { kind: 'ticker', exchange: 'NSE', symbol: 'RELIANCE' },
      { kind: 'ticker', exchange: 'NSE', symbol: 'NIFTY' },
      { kind: 'ticker', exchange: 'BINANCE', symbol: 'BTCUSDT' },
      { kind: 'depth', exchange: 'NSE', symbol: 'TCS' },
    ]);
    await advance(250);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('wss://push.truedata.in:8084?user=td%20user&password=p%26ss');
    expect(sockets[0]!.sent).toEqual([]);
    sockets[0]!.receive(welcome());
    expect(sockets[0]!.sent).toEqual([{ method: 'addsymbol', symbols: ['RELIANCE', 'NIFTY 50'] }]);
    expect(statuses).toEqual(['connecting', 'live']);
    expect(infos).toEqual([
      'Live feed connected on port 8084 (subscription tick, up to 50 symbols, segments ["NSEEQ"], valid until 2027-01-01T00:00:00)',
      'Live feed subscriptions: 2 symbol(s), added RELIANCE, NIFTY 50',
    ]);

    sockets[0]!.receive({ success: true, message: 'symbols added', symbolsadded: 2, totalsymbolsubscribed: 2, symbollist: [touchline('RELIANCE', '1001', 1300), null] });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'ticker', topic: { symbol: 'RELIANCE' }, ticker: { lastPrice: '1300', priceChange: '20', bidPrice: '1299.9' } });
    sockets[0]!.receive(tick('1001', '2026-12-09T10:10:01', 1301, 1002));
    expect(events[1]).toMatchObject({ type: 'ticker', ticker: { lastPrice: '1301', priceChange: '21', volume: '1002', bidPrice: '1300.95', askPrice: '1301.05' } });
    sockets[0]!.receive(tick('9999', '2026-12-09T10:10:01', 5, 1)); // unknown id
    expect(events).toHaveLength(2);

    feed.setTopics([{ kind: 'ticker', exchange: 'NSE', symbol: 'RELIANCE' }]);
    await advance(250);
    expect(sockets[0]!.sent.at(-1)).toEqual({ method: 'removesymbol', symbols: ['NIFTY 50'] });
    feed.setTopics([]);
    await advance(250);
    expect(sockets[0]!.closed).toBe(true);
    expect(feed.status).toBe('idle');
    expect(infos.slice(-2)).toEqual(['Live feed subscriptions: 1 symbol(s), removed NIFTY 50', 'Live feed disconnected: no NSE symbols are wanted']);
  });

  test('builds 09:15-anchored candles from ticks and closes a bar only if it was seen from its start', async () => {
    const { feed, sockets, events, advance } = liveFeed();
    feed.setTopics([{ kind: 'candles', exchange: 'NSE', symbol: 'RELIANCE', timeframe: '1h' }]);
    await advance(250);
    sockets[0]!.receive(welcome());
    sockets[0]!.receive({ success: true, message: 'symbols added', symbollist: [touchline('RELIANCE', '1001', 1300)] });
    expect(candlesOf(events)).toHaveLength(0); // the touchline is a snapshot, not a trade
    for (const [at, ltp, volume] of [['10:14:30', 1301, 1000], ['10:15:10', 1302, 1010], ['10:40:00', 1299, 1030], ['11:15:05', 1303, 1031]] as const) {
      sockets[0]!.receive(tick('1001', `2026-12-09T${at}`, ltp, volume));
    }
    const candles = candlesOf(events);
    const closed = candles.filter(c => c.isClosed);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ openTime: ist(10, 15), closeTime: ist(11, 15) - 1, open: '1302', high: '1302', low: '1299', close: '1299', volume: '30' });
    expect(candles.at(-1)).toMatchObject({ openTime: ist(11, 15), open: '1303', volume: '1', isClosed: false });
    expect(candles[0]).toMatchObject({ openTime: ist(9, 15), volume: '0' });
  });

  test('a REST seed gives the first live bar its real open', async () => {
    const seed = async (): Promise<Candle> => ({ openTime: ist(9, 15), closeTime: ist(10, 15) - 1, open: '1290', high: '1305', low: '1288', close: '1300', volume: '800', quoteVolume: null, trades: null, isClosed: false });
    const { feed, sockets, events, advance } = liveFeed({ seed });
    feed.setTopics([{ kind: 'candles', exchange: 'NSE', symbol: 'RELIANCE', timeframe: '1h' }]);
    await advance(250);
    sockets[0]!.receive(welcome());
    sockets[0]!.receive({ success: true, message: 'symbols added', symbollist: [touchline('RELIANCE', '1001', 1300)] });
    sockets[0]!.receive(tick('1001', '2026-12-09T10:12:00', 1306, 1000));
    expect(candlesOf(events).at(-1)).toMatchObject({ openTime: ist(9, 15), open: '1290', high: '1306', low: '1288', close: '1306', volume: '800' });
    sockets[0]!.receive(tick('1001', '2026-12-09T10:15:00', 1307, 1005));
    expect(candlesOf(events).filter(c => c.isClosed)).toHaveLength(1);
  });

  test('quotes() subscribes on demand, answers from the touchline and lets go after the hold', async () => {
    const { feed, sockets, advance } = liveFeed();
    const pending = feed.quotes(['RELIANCE', 'TCS', 'NOPE']);
    await advance(0);
    expect(sockets).toHaveLength(1);
    sockets[0]!.receive(welcome());
    expect(sockets[0]!.sent).toEqual([{ method: 'addsymbol', symbols: ['RELIANCE', 'TCS'] }]);
    sockets[0]!.receive({ success: true, message: 'symbols added', symbollist: [touchline('RELIANCE', '1001', 1300), touchline('TCS', '1002', 3500)] });
    const quotes = await pending;
    expect([...quotes.keys()]).toEqual(['RELIANCE', 'TCS']);
    expect(quotes.get('TCS')).toMatchObject({ ltp: 3500, prevClose: 1280, volume: 1000, turnover: 1_300_000 });

    // A second call is answered from the cache without another subscription.
    expect((await feed.quotes(['TCS'])).get('TCS')?.ltp).toBe(3500);
    expect(sockets[0]!.sent).toHaveLength(1);

    await advance(10 * 60_000 + 1_000);
    expect(sockets[0]!.closed).toBe(true);
    expect(feed.status).toBe('idle');
  });

  test('quotes() gives up when no touchline arrives', async () => {
    const { feed, sockets, advance } = liveFeed();
    const pending = feed.quotes(['RELIANCE']).catch(e => e);
    await advance(0);
    sockets[0]!.receive(welcome());
    await advance(6_000);
    expect(await pending).toBeInstanceOf(ProviderUnavailableError);
  });

  test('a refused login pauses the feed for 5 minutes and never logs the password', async () => {
    const { feed, sockets, logs, advance } = liveFeed();
    feed.setTopics([{ kind: 'ticker', exchange: 'NSE', symbol: 'RELIANCE' }]);
    await advance(250);
    sockets[0]!.receive({ success: false, message: 'User Already Connected' });
    expect(sockets[0]!.closed).toBe(true);
    expect(feed.status).toBe('reconnecting');
    expect(logs.join('\n')).toContain('User Already Connected');
    expect(logs.join('\n')).not.toContain('p&ss');
    await expect(feed.quotes(['RELIANCE'])).rejects.toBeInstanceOf(ProviderUnavailableError);
    await advance(299_000);
    expect(sockets).toHaveLength(1);
    await advance(1_000);
    expect(sockets).toHaveLength(2);
  });

  test('reconnects when the feed goes silent', async () => {
    const { feed, sockets, advance } = liveFeed();
    feed.setTopics([{ kind: 'ticker', exchange: 'NSE', symbol: 'RELIANCE' }]);
    await advance(250);
    sockets[0]!.receive(welcome());
    await advance(30_000);
    sockets[0]!.receive({ success: true, message: 'HeartBeat', timestamp: '2026-12-09T10:10:30.123' });
    await advance(30_000);
    expect(sockets[0]!.closed).toBe(false);
    await advance(30_000);
    expect(sockets[0]!.closed).toBe(true);
    await advance(2_000);
    expect(sockets).toHaveLength(2);
    sockets[1]!.receive(welcome());
    expect(sockets[1]!.sent).toEqual([{ method: 'addsymbol', symbols: ['RELIANCE'] }]);
    expect(feed.status).toBe('live');
  });

  test('stays within the account symbol limit', async () => {
    const { feed, sockets, advance } = liveFeed();
    feed.setTopics([{ kind: 'ticker', exchange: 'NSE', symbol: 'RELIANCE' }, { kind: 'ticker', exchange: 'NSE', symbol: 'TCS' }]);
    await advance(250);
    sockets[0]!.receive(welcome(1));
    expect(sockets[0]!.sent).toEqual([{ method: 'addsymbol', symbols: ['RELIANCE'] }]);
  });
});
