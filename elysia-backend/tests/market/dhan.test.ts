import { describe, expect, test } from 'bun:test';
import { ProviderUnavailableError } from '../../src/modules/market/application/errors';
import type { FeedEvent, FeedStatus } from '../../src/modules/market/application/ports';
import { contractToInstrument, DhanContractBook, frontMonthContracts, splitCsvLine } from '../../src/modules/market/infrastructure/dhan/dhan-contracts';
import { feedRequests, parseFeedMessage } from '../../src/modules/market/infrastructure/dhan/dhan-feed-parser';
import { clientIdFromToken, DhanHttp } from '../../src/modules/market/infrastructure/dhan/dhan-http';
import { DhanLiveFeed, type DhanSocket } from '../../src/modules/market/infrastructure/dhan/dhan-live-feed';
import { aggregate, DhanRestProvider } from '../../src/modules/market/infrastructure/dhan/dhan-rest.provider';
import { bucketStart, istDate, istDateTime, nextBucketStart } from '../../src/modules/market/infrastructure/dhan/dhan-time';

const HEADER = 'EXCH_ID,SEGMENT,SECURITY_ID,ISIN,INSTRUMENT,UNDERLYING_SECURITY_ID,UNDERLYING_SYMBOL,SYMBOL_NAME,DISPLAY_NAME,INSTRUMENT_TYPE,SERIES,LOT_SIZE,SM_EXPIRY_DATE,STRIKE_PRICE,OPTION_TYPE,TICK_SIZE,EXPIRY_FLAG,BRACKET_FLAG';
// Rows in the shape of Dhan's NSE_CURRENCY scrip master.
const CSV = [
  HEADER,
  'NSE,C,1094,NA,FUTCUR,1,USDINR,USDINR-Nov2026-FUT,USDINR NOV FUT,FUT,NA,1.0,2026-11-26,-0.01000,XX,0.2500,M,N',
  'NSE,C,2119,NA,FUTCUR,1,USDINR,USDINR-Dec2026-FUT,USDINR DEC FUT,FUT,NA,1.0,2026-12-29,-0.01000,XX,0.2500,M,N',
  'NSE,C,2820,NA,FUTCUR,1,USDINR,USDINR-Jan2027-FUT,USDINR JAN FUT,FUT,NA,1.0,2027-01-27,-0.01000,XX,0.2500,M,N',
  'NSE,C,3001,NA,FUTCUR,1,USDINR,USDINR-Dec2026-FUT,USDINR 04 DEC FUT,FUT,NA,1.0,2026-12-04,-0.01000,XX,0.2500,W,N',
  'NSE,C,5000,NA,OPTCUR,1,USDINR,USDINR-Dec2026-84-CE,USDINR 29 DEC 84 CALL,CUR OP,NA,1.0,2026-12-29,84.00000,CE,0.2500,M,N',
  'NSE,C,2118,NA,FUTCUR,41,EURUSD,EURUSD-Dec2026-FUT,EURUSD DEC FUT,FUT,NA,1.0,2026-12-29,-0.01000,XX,0.0100,M,N',
  'NSE,C,2200,NA,FUTCUR,43,USDJPY,USDJPY-Dec2026-FUT,USDJPY DEC FUT,FUT,NA,1.0,2026-12-29,-0.01000,XX,1.0000,M,N',
  'BSE,C,9999,NA,FUTCUR,600,USDINR,USDINR,USDINR DEC FUT,FUTCUR,NA,1.0,2026-12-29,-0.01000,XX,0.2500,M,N',
  'NSE,C,1009,NA,FUTCUR,79,11NSETEST,11NSETEST-Dec2036-FUT,11NSETEST DEC FUT,FUT,NA,1.0,2036-12-29,-0.01000,XX,0.2500,M,N',
].join('\n');

// 2026-11-30 10:00 IST
const NOW = Date.UTC(2026, 10, 30, 4, 30);

describe('IST time', () => {
  test('dates and buckets follow Indian Standard Time', () => {
    expect(istDate(Date.UTC(2026, 10, 29, 19, 0))).toBe('2026-11-30'); // 00:30 IST next day
    expect(istDateTime(NOW)).toBe('2026-11-30 10:00:00');
    const t = Date.UTC(2026, 10, 30, 4, 47, 12); // 10:17:12 IST
    expect(bucketStart(t, '15m')).toBe(Date.UTC(2026, 10, 30, 4, 45)); // 10:15 IST
    expect(bucketStart(t, '1h')).toBe(Date.UTC(2026, 10, 30, 4, 30)); // 10:00 IST
    expect(bucketStart(t, '4h')).toBe(Date.UTC(2026, 10, 30, 2, 30)); // 08:00 IST
    expect(bucketStart(t, '1d')).toBe(Date.UTC(2026, 10, 29, 18, 30)); // midnight IST
    expect(bucketStart(t, '1w')).toBe(Date.UTC(2026, 10, 29, 18, 30)); // Monday 30 Nov
    expect(bucketStart(t, '1M')).toBe(Date.UTC(2026, 9, 31, 18, 30)); // 1 Nov IST
    expect(nextBucketStart(t, '1M')).toBe(Date.UTC(2026, 10, 30, 18, 30)); // 1 Dec IST
  });
});

describe('contracts', () => {
  test('splits quoted CSV fields', () => {
    expect(splitCsvLine('a,"say ""hi""",')).toEqual(['a', 'say "hi"', '']);
  });

  test('picks the nearest unexpired monthly NSE future per pair', () => {
    const map = frontMonthContracts(CSV, '2026-11-30');
    expect([...map.keys()].sort()).toEqual(['EURUSD', 'USDINR', 'USDJPY']);
    expect(map.get('USDINR')).toMatchObject({ securityId: '2119', expiry: '2026-12-29', tickSize: '0.0025', pricePrecision: 4 });
    expect(map.get('EURUSD')).toMatchObject({ tickSize: '0.0001', pricePrecision: 4 });
    expect(map.get('USDJPY')).toMatchObject({ tickSize: '0.01', pricePrecision: 2 });
    // On expiry day the contract is dropped for the next one.
    expect(frontMonthContracts(CSV, '2026-12-29').get('USDINR')?.securityId).toBe('2820');
    expect(frontMonthContracts(CSV, '2027-02-01').size).toBe(0);
  });

  test('instruments describe the contract behind the symbol', () => {
    const inst = contractToInstrument(frontMonthContracts(CSV, '2026-11-30').get('USDINR')!);
    expect(inst).toMatchObject({ exchange: 'FOREX', symbol: 'USDINR', baseAsset: 'USD', quoteAsset: 'INR', marketType: 'FUTURES', tickSize: '0.0025' });
    expect(inst.metadata).toMatchObject({ source: 'DHAN', securityId: '2119', contract: 'USDINR-Dec2026-FUT', expiry: '2026-12-29' });
  });

  test('the book caches, reloads on a new IST day and keeps unexpired contracts when a reload fails', async () => {
    let now = NOW, loads = 0, fail = false;
    const book = new DhanContractBook({ now: () => now, load: async () => { loads++; if (fail) throw new Error('down'); return CSV; } });
    await Promise.all([book.contracts(), book.contracts()]);
    expect(loads).toBe(1);
    now += 3_600_000;
    await book.contracts();
    expect(loads).toBe(1);
    now = Date.UTC(2026, 11, 29, 4, 30); // USDINR Dec expires today
    fail = true;
    const kept = await book.contracts();
    expect(loads).toBe(2);
    expect(kept.has('USDINR')).toBe(false);
    await expect(book.contract('USDINR')).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
});

function packet(code: number, size: number, securityId: number, fill: (v: DataView) => void, segment = 3) {
  const v = new DataView(new ArrayBuffer(size));
  v.setUint8(0, code);
  v.setInt16(1, size, true);
  v.setUint8(3, segment);
  v.setUint32(4, securityId, true);
  fill(v);
  return new Uint8Array(v.buffer);
}
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out.buffer;
};
const full = (id: number, ltp: number, o: { volume?: number; open?: number; high?: number; low?: number; bid?: number; ask?: number } = {}) =>
  packet(8, 162, id, v => {
    v.setFloat32(8, ltp, true);
    v.setInt32(22, o.volume ?? 0, true);
    v.setInt32(34, 777, true); // OI
    v.setFloat32(46, o.open ?? ltp, true);
    v.setFloat32(54, o.high ?? ltp, true);
    v.setFloat32(58, o.low ?? ltp, true);
    v.setFloat32(74, o.bid ?? 0, true);
    v.setFloat32(78, o.ask ?? 0, true);
  });
const prevClose = (id: number, value: number) => packet(6, 16, id, v => v.setFloat32(8, value, true));

describe('feed parser', () => {
  test('reads full, quote, prev close and disconnect packets, several per message', () => {
    const quote = packet(4, 50, 2119, v => {
      v.setFloat32(8, 84.5, true); v.setInt32(14, 1_800_000_000, true); v.setInt32(22, 1234, true);
      v.setFloat32(34, 84.1, true); v.setFloat32(42, 84.6, true); v.setFloat32(46, 84.0, true);
    });
    const packets = parseFeedMessage(concat(full(2119, 84.25, { volume: 50, open: 84, high: 84.5, low: 83.9, bid: 84.2475, ask: 84.25 }), prevClose(2119, 84.1), quote));
    expect(packets.map(p => p.kind)).toEqual(['full', 'prevClose', 'quote']);
    const f = packets[0] as Extract<typeof packets[number], { kind: 'full' }>;
    expect(f).toMatchObject({ segment: 3, securityId: '2119', volume: 50, oi: 777 });
    expect(f.ltp).toBeCloseTo(84.25, 4);
    expect(f.open).toBeCloseTo(84, 4);
    expect(f.bid).toBeCloseTo(84.2475, 4);
    expect(packets[2]).toMatchObject({ kind: 'quote', volume: 1234, ltt: 1_800_000_000 });
    expect(parseFeedMessage(packet(50, 10, 0, v => v.setInt16(8, 807, true)))).toEqual([{ kind: 'disconnect', segment: 3, securityId: '0', code: 807 }]);
    expect(parseFeedMessage(new Uint8Array([99, 0, 0, 0, 0, 0, 0, 0]).buffer)).toEqual([]);
  });

  test('builds subscribe messages in batches of 100', () => {
    const ids = Array.from({ length: 150 }, (_, i) => String(i));
    const messages = feedRequests(21, 'NSE_CURRENCY', ids).map(m => JSON.parse(m));
    expect(messages.map(m => m.InstrumentCount)).toEqual([100, 50]);
    expect(messages[0]).toMatchObject({ RequestCode: 21, InstrumentCount: 100 });
    expect(messages[0].InstrumentList[0]).toEqual({ ExchangeSegment: 'NSE_CURRENCY', SecurityId: '0' });
  });
});

describe('HTTP client', () => {
  test('sends credentials as headers and explains rejected tokens', async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const http = new DhanHttp({
      clientId: '1100', accessToken: 'tok', now: () => NOW, sleep: async () => {},
      fetch: async (url, init) => {
        seen.push({ url, init });
        return seen.length === 1 ? Response.json({ data: {}, status: 'success' })
          : Response.json({ errorType: 'Invalid_Authentication', errorCode: 'DH-901', errorMessage: 'Client ID or user generated access token is invalid or expired.' }, { status: 401 });
      },
    });
    await http.post('/marketfeed/quote', { NSE_CURRENCY: [1] }, 'quote');
    expect(seen[0]!.url).toBe('https://api.dhan.co/v2/marketfeed/quote');
    expect(seen[0]!.init?.headers).toMatchObject({ 'access-token': 'tok', 'client-id': '1100' });
    const error: any = await http.post("/marketfeed/quote", {}, "quote").catch(e => e);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(error.message).toContain('DH-901');
    // Then it backs off instead of retrying a bad token.
    expect(await http.post('/marketfeed/quote', {}, 'quote').catch(e => e.message)).toContain('cooldown');
    expect(seen).toHaveLength(2);
  });

  test('reads the market quote API\'s error shape', async () => {
    const http = new DhanHttp({ clientId: 'c', accessToken: 't', now: () => NOW, sleep: async () => {},
      fetch: async () => Response.json({ data: { 808: 'Authentication Failed - Client ID or Token invalid' }, status: 'failed' }, { status: 401 }) });
    const message = await http.post('/marketfeed/quote', {}, 'quote').catch(e => (e as Error).message);
    expect(message).toContain('808: Authentication Failed');
  });

  test('paces market-quote calls to one per second', async () => {
    let now = 0;
    const waits: number[] = [];
    const http = new DhanHttp({ clientId: 'c', accessToken: 't', now: () => now, sleep: async ms => { waits.push(ms); }, fetch: async () => Response.json({}) });
    await Promise.all([http.post('/a', {}, 'quote'), http.post('/a', {}, 'quote'), http.post('/b', {}, 'data')]);
    expect(waits).toEqual([1050]); // the second quote call waits; the data call has its own budget
  });

  test('reads the client id from the access token', () => {
    const payload = Buffer.from(JSON.stringify({ iss: 'dhan', dhanClientId: '1100123456', exp: 1 })).toString('base64url');
    expect(clientIdFromToken(`x.${payload}.y`)).toBe('1100123456');
    expect(clientIdFromToken('not-a-jwt')).toBeUndefined();
  });
});

function provider(responses: Record<string, (body: any) => unknown>, now = NOW) {
  const calls: { path: string; body: any }[] = [];
  const http = new DhanHttp({
    clientId: 'c', accessToken: 't', now: () => now, sleep: async () => {},
    fetch: async (url, init) => {
      const path = url.replace('https://api.dhan.co/v2', '');
      const body = JSON.parse(String(init?.body));
      calls.push({ path, body });
      return Response.json(responses[path]!(body));
    },
  });
  const contracts = new DhanContractBook({ load: async () => CSV, now: () => now });
  return { calls, rest: new DhanRestProvider({ http, contracts, now: () => now }), contracts };
}

describe('REST provider', () => {
  test('tickers come from the market quote endpoint, rounded to the tick', async () => {
    const { calls, rest } = provider({
      '/marketfeed/quote': () => ({
        status: 'success',
        data: { NSE_CURRENCY: {
          2119: { last_price: 84.25250244140625, volume: 120000, ohlc: { open: 84.1, close: 84.0, high: 84.3, low: 84.05 }, depth: { buy: [{ price: 84.25 }], sell: [{ price: 84.255 }] } },
          2118: { last_price: 0, ohlc: {} },
        } },
      }),
    });
    const tickers = await rest.fetchTickers();
    expect(calls[0]!.body).toEqual({ NSE_CURRENCY: [2119, 2118, 2200] });
    expect(tickers).toHaveLength(1); // EURUSD without a trade and USDJPY missing are skipped
    expect(tickers[0]).toMatchObject({
      exchange: 'FOREX', symbol: 'USDINR', lastPrice: '84.2525', priceChange: '0.2525', priceChangePercent: '0.301',
      openPrice: '84.1', highPrice: '84.3', lowPrice: '84.05', volume: '120000', bidPrice: '84.25', askPrice: '84.255', time: NOW,
    });
  });

  test('intraday candles use IST dates, and 30m is built from 15m bars', async () => {
    const t0 = Date.UTC(2026, 10, 30, 3, 30) / 1000; // 09:00 IST
    const { calls, rest } = provider({
      '/charts/intraday': () => ({
        open: [84, 84.1, 84.2, 84.3], high: [84.15, 84.25, 84.35, 84.4], low: [83.95, 84.05, 84.15, 84.25],
        close: [84.1, 84.2, 84.3, 84.35], volume: [10, 20, 30, 40], timestamp: [t0, t0 + 900, t0 + 1800, t0 + 2700],
      }),
    });
    const candles = await rest.fetchCandles('USDINR', '30m', { limit: 10 });
    expect(calls[0]).toMatchObject({ path: '/charts/intraday', body: { securityId: '2119', exchangeSegment: 'NSE_CURRENCY', instrument: 'FUTCUR', interval: '15', toDate: '2026-11-30 10:00:00' } });
    expect(candles).toEqual([
      { openTime: t0 * 1000, closeTime: t0 * 1000 + 1_800_000 - 1, open: '84', high: '84.25', low: '83.95', close: '84.2', volume: '30', quoteVolume: null, trades: null, isClosed: true },
      { openTime: t0 * 1000 + 1_800_000, closeTime: t0 * 1000 + 3_600_000 - 1, open: '84.2', high: '84.4', low: '84.15', close: '84.35', volume: '70', quoteVolume: null, trades: null, isClosed: true },
    ]);
  });

  test('long intraday ranges are fetched in windows of at most 90 days', async () => {
    const { calls, rest } = provider({ '/charts/intraday': () => ({ open: [], high: [], low: [], close: [], volume: [], timestamp: [] }) });
    await rest.fetchCandles('USDINR', '1h', { limit: 1000 });
    expect(calls).toHaveLength(2);
    const span = (b: any) => (Date.parse(b.toDate.replace(' ', 'T')) - Date.parse(b.fromDate.replace(' ', 'T'))) / 86_400_000;
    expect(calls.map(c => span(c.body))).toEqual([90, 88]);
    expect(calls[1]!.body.toDate).toBe(calls[0]!.body.fromDate);
  });

  test('daily candles start at IST midnight and weeks are built from days', async () => {
    const day = (d: number) => Date.UTC(2026, 10, d, -5, -30); // midnight IST
    const { calls, rest } = provider({
      '/charts/historical': () => ({ open: [84, 84.2, 84.4], high: [84.3, 84.5, 84.6], low: [83.9, 84.1, 84.3], close: [84.2, 84.4, 84.5], volume: [1, 2, 3], timestamp: [day(26), day(27), day(30)].map(t => t / 1000) }),
    });
    const weeks = await rest.fetchCandles('USDINR', '1w', { limit: 5 });
    expect(calls[0]!.body).toMatchObject({ expiryCode: 0, toDate: '2026-12-01' });
    expect(weeks.map(w => [w.openTime, w.open, w.close, w.volume])).toEqual([[day(23), '84', '84.4', '3'], [day(30), '84.4', '84.5', '3']]);
  });

  test('aggregate leaves single bars untouched', () => {
    const bar = { openTime: 0, closeTime: 59_999, open: '1', high: '2', low: '0.5', close: '1.5', volume: '3', quoteVolume: null, trades: null, isClosed: true };
    expect(aggregate([bar], '1m', 1e9)).toEqual([{ ...bar, openTime: bucketStart(0, '1m') }]);
  });
});

class FakeSocket implements DhanSocket {
  readyState = 0;
  binaryType = 'blob';
  sent: any[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onclose: ((event?: { code?: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(data: ArrayBuffer | Uint8Array) { this.onmessage?.({ data }); }
}

function liveFeed(seed?: (symbol: string, tf: any) => Promise<any>) {
  let now = NOW + 10 * 60_000; // 10:10 IST
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; at: number }[] = [];
  const events: FeedEvent[] = [];
  const statuses: FeedStatus[] = [];
  const feed = new DhanLiveFeed({
    clientId: '1100', accessToken: 'tok',
    contracts: new DhanContractBook({ load: async () => CSV, now: () => now }),
    seed,
    createSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; },
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, at: now + ms }; timers.push(t); return t; },
    clearTimer: t => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); },
    log: () => {},
  });
  feed.onEvent(e => events.push(e));
  feed.onStatus(s => statuses.push(s));
  const advance = async (ms: number) => {
    now += ms;
    for (;;) {
      const due = timers.filter(t => t.at <= now).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      due.fn();
      await Bun.sleep(0);
    }
    await Bun.sleep(0);
  };
  return { feed, sockets, events, statuses, advance, setNow: (t: number) => { now = t; } };
}

describe('live feed', () => {
  test('does not connect with an expired token', async () => {
    const payload = Buffer.from(JSON.stringify({ dhanClientId: '1100', exp: NOW / 1000 - 60 })).toString('base64url');
    const sockets: FakeSocket[] = [];
    const timers: (() => void)[] = [];
    const feed = new DhanLiveFeed({
      clientId: '1100', accessToken: `x.${payload}.y`, contracts: new DhanContractBook({ load: async () => CSV, now: () => NOW }),
      createSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; },
      now: () => NOW, setTimer: fn => { timers.push(fn); return fn; }, clearTimer: () => {}, log: () => {},
    });
    feed.setTopics([{ kind: 'ticker', exchange: 'FOREX', symbol: 'USDINR' }]);
    timers.shift()!();
    await Bun.sleep(0);
    expect(sockets).toHaveLength(0);
    expect(feed.status).toBe('reconnecting');
    feed.stop();
  });


  test('subscribes the front-month contracts in Full mode and streams tickers', async () => {
    const { feed, sockets, events, statuses, advance } = liveFeed();
    feed.setTopics([{ kind: 'ticker', exchange: 'FOREX', symbol: 'USDINR' }, { kind: 'ticker', exchange: 'FOREX', symbol: 'EURUSD' }, { kind: 'ticker', exchange: 'BINANCE', symbol: 'BTCUSDT' }]);
    await advance(250);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('wss://api-feed.dhan.co?version=2&token=tok&clientId=1100&authType=2');
    expect(sockets[0]!.binaryType).toBe('arraybuffer');
    sockets[0]!.open();
    await advance(0);
    expect(sockets[0]!.sent).toEqual([{ RequestCode: 21, InstrumentCount: 2, InstrumentList: [{ ExchangeSegment: 'NSE_CURRENCY', SecurityId: '2119' }, { ExchangeSegment: 'NSE_CURRENCY', SecurityId: '2118' }] }]);

    sockets[0]!.receive(concat(prevClose(2119, 84), full(2119, 84.5, { volume: 10, open: 84.1, high: 84.6, low: 84.05, bid: 84.4975, ask: 84.5 }), full(4242, 1)));
    expect(statuses).toEqual(['connecting', 'live']);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'ticker', topic: { symbol: 'USDINR' }, ticker: { symbol: 'USDINR', lastPrice: '84.5', priceChange: '0.5', openPrice: '84.1', bidPrice: '84.4975', askPrice: '84.5' } });

    // Dropping a topic unsubscribes its contract; dropping all closes the connection.
    feed.setTopics([{ kind: 'ticker', exchange: 'FOREX', symbol: 'USDINR' }]);
    await advance(250);
    expect(sockets[0]!.sent.at(-1)).toMatchObject({ RequestCode: 22, InstrumentList: [{ SecurityId: '2118' }] });
    feed.setTopics([]);
    await advance(250);
    expect(sockets[0]!.closed).toBe(true);
    expect(sockets[0]!.sent.at(-1)).toEqual({ RequestCode: 12 });
    expect(feed.status).toBe('idle');
  });

  test('builds candles from ticks and closes a bar only if it was seen from its start', async () => {
    const { feed, sockets, events, advance } = liveFeed();
    feed.setTopics([{ kind: 'candles', exchange: 'FOREX', symbol: 'USDINR', timeframe: '1m' }]);
    await advance(250);
    sockets[0]!.open();
    await advance(1000);
    const ticks: [number, number, number][] = [[0, 84.1, 100], [20_000, 84.3, 110], [40_000, 84.0, 130], [60_000, 84.2, 135], [125_000, 84.25, 140]];
    let last = 0;
    for (const [at, ltp, volume] of ticks) { await advance(at - last); last = at; sockets[0]!.receive(full(2119, ltp, { volume })); }
    const candles = events.filter(e => e.type === 'candle').map(e => (e as Extract<FeedEvent, { type: 'candle' }>).candle);
    // The first, partially observed minute is never emitted as closed.
    const closed = candles.filter(c => c.isClosed);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ open: '84.2', high: '84.2', low: '84.2', close: '84.2', volume: '5' });
    expect(candles.at(-1)).toMatchObject({ open: '84.25', close: '84.25', volume: '5', isClosed: false });
    expect(candles[2]).toMatchObject({ open: '84.1', high: '84.3', low: '84', close: '84', volume: '30' });
  });

  test('a REST seed gives the first live bar its real open', async () => {
    const { feed, sockets, events, advance } = liveFeed(async () => ({
      openTime: bucketStart(NOW + 10 * 60_000, '1h'), closeTime: 0, open: '83.9', high: '84.4', low: '83.8', close: '84', volume: '500', quoteVolume: null, trades: null, isClosed: false,
    }));
    feed.setTopics([{ kind: 'candles', exchange: 'FOREX', symbol: 'USDINR', timeframe: '1h' }]);
    await advance(250);
    sockets[0]!.open();
    await advance(0);
    sockets[0]!.receive(full(2119, 84.5, { volume: 1000 }));
    sockets[0]!.receive(full(2119, 84.45, { volume: 1010 }));
    const last = events.at(-1) as Extract<FeedEvent, { type: 'candle' }>;
    expect(last.candle).toMatchObject({ open: '83.9', high: '84.5', low: '83.8', close: '84.45', volume: '510' });
  });

  test('reconnects after a drop and backs off for five minutes when the token is rejected', async () => {
    const { feed, sockets, statuses, advance } = liveFeed();
    feed.setTopics([{ kind: 'ticker', exchange: 'FOREX', symbol: 'USDINR' }]);
    await advance(250);
    sockets[0]!.open();
    await advance(0);
    sockets[0]!.onclose?.({ code: 1006 });
    expect(feed.status).toBe('reconnecting');
    await advance(1600);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    await advance(0);
    expect(sockets[1]!.sent[0]).toMatchObject({ RequestCode: 21 });

    sockets[1]!.receive(packet(50, 10, 0, v => v.setInt16(8, 807, true)));
    expect(sockets[1]!.closed).toBe(true);
    await advance(60_000);
    expect(sockets).toHaveLength(2);
    await advance(240_000);
    expect(sockets).toHaveLength(3);
    expect(statuses).toContain('reconnecting');
  });
});
