import { describe, expect, test } from 'bun:test';
import { ProviderUnavailableError } from '../../src/modules/market/application/errors';
import type { CandleRepository, FeedEvent, FeedStatus, InstrumentRepository } from '../../src/modules/market/application/ports';
import type { Candle, Topic } from '../../src/modules/market/domain/types';
import { EODHD_LISTINGS } from '../../src/modules/market/infrastructure/eodhd/eodhd-catalog';
import { EodhdHttp, type EodhdBar, type EodhdInterval, type EodhdQuote } from '../../src/modules/market/infrastructure/eodhd/eodhd-http';
import { EodhdVolumeScale, startScale } from '../../src/modules/market/infrastructure/eodhd/eodhd-volume';
import { EodhdLiveFeed, forexOpen, type EodhdMinuteLog, type EodhdSocket } from '../../src/modules/market/infrastructure/eodhd/eodhd-live-feed';
import { EodhdMinuteStore } from '../../src/modules/market/infrastructure/eodhd/eodhd-minute-store';
import { EodhdRestProvider } from '../../src/modules/market/infrastructure/eodhd/eodhd-rest.provider';
import { FOREX_LISTINGS } from '../../src/modules/market/infrastructure/tradingview/tradingview-catalog';

/** Unix ms of a UTC time on 2026-12-09 (a Wednesday). */
const utc = (h: number, m: number, s = 0, day = 9) => Date.UTC(2026, 11, day, h, m, s);
const NOW = utc(10, 30);
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

describe('catalog', () => {
  test('lists the same pairs as the other forex sources, plus gold', () => {
    expect(EODHD_LISTINGS.map(l => l.symbol)).toEqual([...FOREX_LISTINGS.map(l => l.symbol), 'XAUUSD']);
    expect(EODHD_LISTINGS.find(l => l.symbol === 'XAUUSD')?.precision).toBe(2);
    expect(EODHD_LISTINGS.find(l => l.symbol === 'USDJPY')?.precision).toBe(3);
  });

  test('knows when spot forex trades', () => {
    expect(forexOpen(utc(10, 0))).toBe(true); // Wednesday
    expect(forexOpen(utc(12, 0, 0, 12))).toBe(false); // Saturday
    expect(forexOpen(utc(20, 0, 0, 13))).toBe(false); // Sunday before the open
    expect(forexOpen(utc(22, 0, 0, 13))).toBe(true); // Sunday evening
    expect(forexOpen(utc(23, 0, 0, 11))).toBe(false); // Friday night
  });

  test('opens and closes at 17:00 New York time, through daylight saving', () => {
    // Winter (EST, UTC-5): the week runs Sunday 22:00 to Friday 22:00 UTC.
    expect(forexOpen(Date.UTC(2026, 11, 18, 21, 30))).toBe(true); // Friday 16:30 New York
    expect(forexOpen(Date.UTC(2026, 11, 18, 22, 0))).toBe(false); // Friday 17:00 New York: closed
    expect(forexOpen(Date.UTC(2026, 11, 20, 21, 30))).toBe(false); // Sunday 16:30 New York
    expect(forexOpen(Date.UTC(2026, 11, 20, 22, 0))).toBe(true); // Sunday 17:00 New York: open
    // Summer (EDT, UTC-4): an hour earlier in UTC.
    expect(forexOpen(Date.UTC(2026, 6, 10, 21, 0))).toBe(false); // Friday 17:00 New York
    expect(forexOpen(Date.UTC(2026, 6, 10, 20, 59))).toBe(true);
    expect(forexOpen(Date.UTC(2026, 6, 12, 21, 0))).toBe(true); // Sunday 17:00 New York
    expect(forexOpen(Date.UTC(2026, 6, 12, 20, 59))).toBe(false);
  });
});

function fakeFetch(handler: (url: URL) => Response) {
  const calls: URL[] = [];
  const fetch = async (url: string) => {
    const u = new URL(url);
    calls.push(u);
    return handler(u);
  };
  return { calls, fetch };
}
const client = (fetch: (url: string) => Promise<Response>, now = () => NOW) => new EodhdHttp({ apiKey: 'eod-secret', fetch, now, sleep: async () => {} });

describe('HTTP client', () => {
  test('reads intraday bars in seconds and sends the key as api_token', async () => {
    const { calls, fetch } = fakeFetch(() => Response.json([
      { timestamp: 1797400860, gmtoffset: 0, open: 1.2, high: 1.3, low: 1.1, close: 1.25, volume: null },
      { timestamp: 1797400800, gmtoffset: 0, open: 1.1, high: 1.2, low: 1.0, close: 1.2, volume: 5 },
      { timestamp: 1797400920, open: 'NA', high: 1, low: 1, close: 1 },
    ]));
    const bars = await client(fetch).intraday('EURUSD', '1m', 1797400000_000, 1797401000_000);
    expect(bars.map(b => b.time)).toEqual([1797400800_000, 1797400860_000]);
    expect(bars.map(b => b.volume)).toEqual([5, 0]);
    const url = calls[0]!;
    expect(url.pathname).toBe('/api/intraday/EURUSD.FOREX');
    expect(url.searchParams.get('api_token')).toBe('eod-secret');
    expect(url.searchParams.get('from')).toBe('1797400000');
    expect(url.searchParams.get('interval')).toBe('1m');
  });

  test('reads daily bars by UTC date', async () => {
    const { calls, fetch } = fakeFetch(() => Response.json([{ date: '2026-12-08', open: 1.07, high: 1.08, low: 1.06, close: 1.075, volume: 12918210 }]));
    const bars = await client(fetch).daily('EURUSD', utc(0, 0, 0, 1), NOW);
    expect(bars).toEqual([{ time: utc(0, 0, 0, 8), open: 1.07, high: 1.08, low: 1.06, close: 1.075, volume: 12918210 }]);
    expect(calls[0]!.searchParams.get('from')).toBe('2026-12-01');
    expect(calls[0]!.searchParams.get('to')).toBe('2026-12-09');
  });

  test('batches quotes and accepts a single object for one pair', async () => {
    const { calls, fetch } = fakeFetch(url => {
      const codes = [url.pathname.split('/').at(-1)!, ...(url.searchParams.get('s')?.split(',') ?? [])];
      const rows = codes.map(code => ({ code, timestamp: NOW / 1000, open: 1.1, high: 1.2, low: 1.0, close: 1.15, previousClose: 1.12 }));
      return Response.json(rows.length === 1 ? rows[0] : rows);
    });
    const quotes = await client(fetch).quotes(FOREX_LISTINGS.map(l => l.symbol));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.searchParams.get('s')!.split(',')).toHaveLength(10);
    expect(quotes.get('JPYINR')).toEqual({ time: NOW, open: 1.1, high: 1.2, low: 1.0, close: 1.15, prevClose: 1.12 });
    expect((await client(fetch).quotes(['EURUSD'])).size).toBe(1);
  });

  test('a refused key blocks further requests for a minute without leaking the key', async () => {
    let now = NOW;
    const { calls, fetch } = fakeFetch(() => new Response('Unauthenticated', { status: 401 }));
    const http = client(fetch, () => now);
    const error = await http.quotes(['EURUSD']).catch(e => e);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(error.message).toContain('EODHD_API_KEY');
    expect(error.message).not.toContain('eod-secret');
    await expect(http.quotes(['EURUSD'])).rejects.toThrow('retrying later');
    expect(calls).toHaveLength(1);
    now += 61_000;
    await http.quotes(['EURUSD']).catch(() => {});
    expect(calls).toHaveLength(2);
  });

  test('network errors do not carry the URL', async () => {
    const http = client(async url => { throw new Error(`connect failed ${url}`); });
    const error = await http.daily('EURUSD', NOW - DAY, NOW).catch(e => e);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(error.message).not.toContain('eod-secret');
  });
});

/** A fake EodhdHttp serving generated bars that end `lagMs` before now, like EODHD's REST history. */
function fakeHttp(options: { lagMs?: number; quote?: EodhdQuote; dailyUntil?: number } = {}) {
  const calls: string[] = [];
  const step: Record<EodhdInterval, number> = { '1m': MIN, '5m': 5 * MIN, '1h': HOUR };
  const bar = (time: number): EodhdBar => ({ time, open: 1.1, high: 1.11, low: 1.09, close: 1.105 });
  const http = {
    async intraday(_symbol: string, interval: EodhdInterval, from: number, to: number) {
      calls.push(`intraday:${interval}`);
      const last = Math.min(to, NOW - (options.lagMs ?? 0));
      const out: EodhdBar[] = [];
      for (let t = Math.ceil(from / step[interval]) * step[interval]; t <= last; t += step[interval]) out.push(bar(t));
      return out;
    },
    async daily(_symbol: string, from: number, to: number) {
      calls.push('daily');
      const out: EodhdBar[] = [];
      for (let t = Math.ceil(from / DAY) * DAY; t <= Math.min(to, options.dailyUntil ?? utc(0, 0, 0, 8)); t += DAY) out.push(bar(t));
      return out;
    },
    async quotes(symbols: string[]) {
      calls.push(`quotes:${symbols.join(',')}`);
      const quote = options.quote ?? { time: NOW - MIN, open: 1.1, high: 1.12, low: 1.09, close: 1.115, prevClose: 1.1 };
      return new Map(symbols.map(s => [s, quote]));
    },
  };
  return { calls, http: http as unknown as EodhdHttp };
}

describe('REST provider', () => {
  test('derives 5-minute forex OHLC from minute bars when native 5-minute prices are inconsistent', async () => {
    const start = utc(10, 0);
    const intervals: EodhdInterval[] = [];
    const http = {
      intraday: async (_symbol: string, interval: EodhdInterval) => {
        intervals.push(interval);
        if (interval === '5m') return [{ time: start, open: 1.07, high: 1.08, low: 1.06, close: 1.07 }];
        return [1.07249, 1.07252, 1.07255, 1.07259, 1.07265].map((open, i) => ({
          time: start + i * MIN, open, high: open + 0.0001, low: open - 0.0001, close: open + 0.00002,
        }));
      },
      daily: async () => [], quotes: async () => new Map(),
    } as unknown as EodhdHttp;
    const provider = new EodhdRestProvider({ http, now: () => NOW });
    const candles = await provider.fetchCandles('EURUSD', '5m', { limit: 1 });
    expect(intervals.length).toBeGreaterThan(0);
    expect(intervals.every(interval => interval === '1m')).toBe(true);
    expect(candles).toMatchObject([{ openTime: start, open: '1.07249', high: '1.07275', low: '1.07239', close: '1.07267' }]);
  });

  test('leaves incomplete historical 5-minute buckets empty', async () => {
    const start = utc(10, 0);
    const http = {
      intraday: async () => [0, 1, 3, 4, 5, 6, 7, 8, 9].map(i => ({
        time: start + i * MIN, open: 1.07, high: 1.08, low: 1.06, close: 1.075,
      })),
      daily: async () => [], quotes: async () => new Map(),
    } as unknown as EodhdHttp;
    const provider = new EodhdRestProvider({ http, now: () => NOW });
    const candles = await provider.fetchCandles('EURUSD', '5m', { limit: 2 });
    expect(candles.map(c => c.openTime)).toEqual([start + 5 * MIN]);
  });

  test('replays recorded EURUSD minutes and hours when REST ends eleven hours early', async () => {
    const { http } = fakeHttp({ lagMs: 11 * HOUR });
    const provider = new EodhdRestProvider({ http, now: () => NOW + 28 * DAY });
    const start = utc(9, 0);
    const recorded = Array.from({ length: 61 }, (_, i) => ({
      time: start + i * MIN, open: 1.06, high: 1.065, low: 1.059, close: 1.061, volume: 4,
    }));
    provider.minuteHistory = async (_symbol, from, to) => recorded.filter(b => b.time >= from && b.time <= to);
    const endTime = start + HOUR - 1;
    const minutes = await provider.fetchCandles('EURUSD', '1m', { limit: 60, endTime });
    expect(minutes.map(c => c.openTime)).toEqual(recorded.slice(0, 60).map(b => b.time));
    const hours = await provider.fetchCandles('EURUSD', '1h', { limit: 1, endTime });
    expect(hours[0]).toMatchObject({ openTime: start, open: '1.06', close: '1.061', volume: '240' });
  });

  test('an empty REST page still uses stored minutes before the live tail on an older replay', async () => {
    const { http } = fakeHttp();
    http.intraday = async () => [];
    const provider = new EodhdRestProvider({ http, now: () => NOW + 28 * DAY });
    const start = utc(10, 0);
    const recorded = Array.from({ length: 6 }, (_, i) => ({
      time: start + i * MIN, open: 1.07, high: 1.08, low: 1.06, close: 1.075,
    }));
    provider.minuteHistory = async (_symbol, from, to) => recorded.filter(b => b.time >= from && b.time <= to);
    const endTime = start + 5 * MIN - 1;
    expect((await provider.fetchCandles('EURUSD', '5m', { limit: 1, endTime })).map(c => c.openTime)).toEqual([start]);
    provider.live = { prices: () => new Map(), minuteBars: () => [recorded[4]!] };
    expect((await provider.fetchCandles('EURUSD', '1m', { limit: 5, endTime })).map(c => c.openTime))
      .toEqual(recorded.slice(0, 5).map(b => b.time));
  });

  test('fills only missing REST minutes from the recorded EODHD minute store', async () => {
    const start = NOW - 10 * MIN;
    const http = {
      intraday: async () => [0, 1, 3, 4, 5, 6, 7, 8, 9].map(i => ({
        time: start + i * MIN, open: 1.07, high: 1.08, low: 1.06, close: 1.075,
      })),
      daily: async () => [], quotes: async () => new Map(),
    } as unknown as EodhdHttp;
    const provider = new EodhdRestProvider({ http, now: () => NOW });
    provider.minuteHistory = async () => [
      { time: start, open: 1.5, high: 1.5, low: 1.5, close: 1.5 }, // REST wins at this time
      { time: start + 2 * MIN, open: 1.071, high: 1.082, low: 1.059, close: 1.076 },
    ];
    const candles = await provider.fetchCandles('EURUSD', '5m', { limit: 2 });
    expect(candles.map(c => c.openTime)).toEqual([start, start + 5 * MIN]);
    expect(candles[0]).toMatchObject({ open: '1.07', high: '1.082', low: '1.059', close: '1.075' });
  });

  test('fills a 15-minute hole from recorded minutes REST omitted', async () => {
    const start = utc(10, 0);
    const minutes: EodhdBar[] = [];
    for (let i = 0; i < 45; i++) {
      minutes.push({ time: start + i * MIN, open: 1.07, high: 1.08, low: 1.06, close: 1.075 });
    }
    const http = {
      // REST drops the whole second 15-minute bucket.
      intraday: async () => minutes.filter((_, i) => i < 15 || i >= 30),
      daily: async () => [], quotes: async () => new Map(),
    } as unknown as EodhdHttp;
    const provider = new EodhdRestProvider({ http, now: () => start + 60 * MIN });
    provider.minuteHistory = async () => minutes.slice(15, 30);
    const candles = await provider.fetchCandles('EURUSD', '15m', { limit: 3 });
    expect(candles.map(c => c.openTime)).toEqual([start, start + 15 * MIN, start + 30 * MIN]);
  });

  test('fills a 1-minute hole from recorded minutes REST omitted', async () => {
    const start = utc(10, 0);
    const minutes: EodhdBar[] = [0, 1, 3, 4].map(i => ({
      time: start + i * MIN, open: 1.07, high: 1.08, low: 1.06, close: 1.075,
    }));
    const http = { intraday: async () => minutes, daily: async () => [], quotes: async () => new Map() } as unknown as EodhdHttp;
    const provider = new EodhdRestProvider({ http, now: () => start + 10 * MIN });
    provider.minuteHistory = async () => [{ time: start + 2 * MIN, open: 1.071, high: 1.082, low: 1.059, close: 1.076 }];
    const candles = await provider.fetchCandles('EURUSD', '1m', { limit: 5 });
    expect(candles.map(c => c.openTime)).toEqual([0, 1, 2, 3, 4].map(i => start + i * MIN));
    expect(candles[2]).toMatchObject({ open: '1.071', high: '1.082', low: '1.059', close: '1.076' });
  });

  test('drops history bars from while the market was shut', async () => {
    const saturday = Date.UTC(2026, 11, 19, 12, 0);
    const bars: EodhdBar[] = [];
    for (let t = Date.UTC(2026, 11, 18, 18, 0); t <= saturday; t += MIN) bars.push({ time: t, open: 1.17, high: 1.18, low: 1.16, close: 1.17 });
    const http = { intraday: async () => bars, daily: async () => [], quotes: async () => new Map() } as unknown as EodhdHttp;
    const provider = new EodhdRestProvider({ http, now: () => saturday });
    const h1 = await provider.fetchCandles('EURUSD', '1h', { limit: 50 });
    // Friday 18:00 to 21:00 UTC (until 17:00 New York); nothing from the weekend.
    expect(h1.map(c => new Date(c.openTime).toISOString().slice(0, 13))).toEqual(['2026-12-18T18', '2026-12-18T19', '2026-12-18T20', '2026-12-18T21']);
  });

  test('fills the hours EODHD lags behind from the recorded minute bars', async () => {
    const { http } = fakeHttp({ lagMs: 3 * HOUR });
    const provider = new EodhdRestProvider({ http, now: () => NOW });
    const recorded: EodhdBar[] = [];
    for (let t = NOW - 2 * HOUR; t < NOW; t += MIN) recorded.push({ time: t, open: 1.2, high: 1.21, low: 1.19, close: 1.2 });
    provider.live = { prices: () => new Map(), minuteBars: (_s, from, to) => recorded.filter(b => b.time >= from && b.time <= to) };

    const m5 = await provider.fetchCandles('EURUSD', '5m', { limit: 300 });
    expect(m5).toHaveLength(300);
    expect(m5.at(-1)!.openTime).toBe(NOW - 5 * MIN);
    expect(m5.at(-1)!.close).toBe('1.2');
    // The REST bars stop three hours back; the hour before the recording is a gap, not invented.
    const times = new Set(m5.map(c => c.openTime));
    expect(times.has(NOW - 3 * HOUR)).toBe(false); // only the first minute exists; no complete 5m bar
    expect(times.has(NOW - 150 * MIN)).toBe(false);

    const h1 = await provider.fetchCandles('EURUSD', '1h', { limit: 10 });
    expect(h1.at(-1)!.openTime).toBe(utc(10, 0));
    expect(h1.at(-1)!.isClosed).toBe(false);

    const m15 = await provider.fetchCandles('EURUSD', '15m', { limit: 20 });
    expect(m15.at(-1)!.openTime).toBe(NOW - 15 * MIN);
    expect(m15.at(-1)!.close).toBe('1.2');
    const fifteens = new Set(m15.map(c => c.openTime));
    expect(fifteens.has(NOW - 3 * HOUR)).toBe(false);
    expect(fifteens.has(NOW - 150 * MIN)).toBe(false);

    const m1 = await provider.fetchCandles('EURUSD', '1m', { limit: 30 });
    expect(m1.at(-1)!.openTime).toBe(NOW - MIN);
    expect(m1.some(c => c.openTime === NOW - 150 * MIN)).toBe(false);

    const h4 = await provider.fetchCandles('EURUSD', '4h', { limit: 10 });
    expect(h4.at(-1)!.openTime).toBe(utc(8, 0));
    expect(h4.at(-1)!.isClosed).toBe(false);
  });

  test('uses recorded minutes over an overlapping stale REST minute', async () => {
    const { http } = fakeHttp({ lagMs: 3 * HOUR });
    const provider = new EodhdRestProvider({ http, now: () => NOW });
    const recorded: EodhdBar[] = [];
    for (let t = NOW - 3 * HOUR; t < NOW; t += MIN) recorded.push({ time: t, open: 1.2, high: 1.21, low: 1.19, close: 1.2 });
    provider.live = { prices: () => new Map(), minuteBars: (_s, from, to) => recorded.filter(b => b.time >= from && b.time <= to) };

    const m5 = await provider.fetchCandles('EURUSD', '5m', { limit: 300 });
    const joined = m5.find(c => c.openTime === NOW - 3 * HOUR);
    expect(joined).toMatchObject({ open: '1.2', close: '1.2' });
    expect(m5.some(c => c.openTime === NOW - 150 * MIN)).toBe(true);
    expect(m5.at(-1)!.openTime).toBe(NOW - 5 * MIN);
  });

  test('builds 15-minute to 4-hour bars from 1-minute ones, in one request even for long histories', async () => {
    for (const [timeframe, size] of [['15m', 15], ['30m', 30], ['1h', 60], ['4h', 240]] as const) {
      const { calls, http } = fakeHttp();
      const provider = new EodhdRestProvider({ http, now: () => NOW });
      const candles = await provider.fetchCandles('EURUSD', timeframe, { limit: timeframe === '4h' ? 100 : 1000 });
      expect(candles).toHaveLength(timeframe === '4h' ? 100 : 1000);
      expect(candles[1]!.openTime - candles[0]!.openTime).toBe(size * MIN);
      expect(calls.every(c => c === 'intraday:1m')).toBe(true);
      expect(calls.length).toBeGreaterThan(0);
    }
  });

  test('a page of history is reused for ten minutes, across timeframes and loads moments apart', async () => {
    const { calls, http } = fakeHttp();
    let now = NOW;
    const provider = new EodhdRestProvider({ http, now: () => now });
    await provider.fetchCandles('EURUSD', '1h', { limit: 300 });
    now += 20_000;
    await provider.fetchCandles('EURUSD', '1h', { limit: 300 });
    expect(calls).toHaveLength(1);
    now += 10 * MIN;
    await provider.fetchCandles('EURUSD', '1h', { limit: 300 });
    expect(calls).toHaveLength(2);
  });

  test('a candle built from minutes has real wicks and opens where the minutes open', async () => {
    // Minutes rise then fall inside each hour: the hourly candle must span them all.
    const start = Date.UTC(2026, 11, 16, 8, 0);
    const minutes: EodhdBar[] = [];
    for (let i = 0; i < 240; i++) {
      const p = 1.1 + Math.sin(i / 10) * 0.001;
      minutes.push({ time: start + i * MIN, open: p, high: p + 0.0002, low: p - 0.0002, close: p + 0.0001 });
    }
    const http = { intraday: async () => minutes, daily: async () => [], quotes: async () => new Map() } as unknown as EodhdHttp;
    const h1 = await new EodhdRestProvider({ http, now: () => start + 4 * HOUR }).fetchCandles('EURUSD', '1h', { limit: 4 });
    expect(h1.map(c => c.openTime)).toEqual([start, start + HOUR, start + 2 * HOUR, start + 3 * HOUR]);
    for (const [i, c] of h1.entries()) {
      const group = minutes.slice(i * 60, i * 60 + 60);
      expect(Number(c.open)).toBeCloseTo(group[0]!.open, 5);
      expect(Number(c.close)).toBeCloseTo(group.at(-1)!.close, 5);
      expect(Number(c.high)).toBeCloseTo(Math.max(...group.map(b => b.high)), 5);
      expect(Number(c.low)).toBeCloseTo(Math.min(...group.map(b => b.low)), 5);
    }
    const h4 = await new EodhdRestProvider({ http, now: () => start + 4 * HOUR }).fetchCandles('EURUSD', '4h', { limit: 1 });
    expect(h4).toHaveLength(1);
    expect(h4[0]!.openTime).toBe(start);
    expect(Number(h4[0]!.open)).toBeCloseTo(minutes[0]!.open, 5);
    expect(Number(h4[0]!.close)).toBeCloseTo(minutes.at(-1)!.close, 5);
    expect(Number(h4[0]!.high)).toBeCloseTo(Math.max(...minutes.map(b => b.high)), 5);
    expect(Number(h4[0]!.low)).toBeCloseTo(Math.min(...minutes.map(b => b.low)), 5);
  });

  test('a 4-hour candle that crosses the Friday close keeps the minutes the market was open', async () => {
    // Winter close is Friday 22:00 UTC, inside the 20:00–24:00 bucket.
    const start = Date.UTC(2026, 11, 18, 16, 0);
    const close = Date.UTC(2026, 11, 18, 22, 0);
    const minutes: EodhdBar[] = [];
    for (let t = start; t < close; t += MIN) minutes.push({ time: t, open: 1.17, high: 1.18, low: 1.16, close: 1.171 });
    const http = { intraday: async () => minutes, daily: async () => [], quotes: async () => new Map() } as unknown as EodhdHttp;
    const h4 = await new EodhdRestProvider({ http, now: () => Date.UTC(2026, 11, 19, 12, 0) }).fetchCandles('EURUSD', '4h', { limit: 4 });
    expect(h4.map(c => new Date(c.openTime).toISOString())).toEqual(['2026-12-18T16:00:00.000Z', '2026-12-18T20:00:00.000Z']);
    expect(h4.at(-1)).toMatchObject({ open: '1.17', close: '1.171', isClosed: true });
  });

  test('a couple of missing minutes keep the hour; a stretch nobody recorded does not become a candle', async () => {
    const start = Date.UTC(2026, 11, 16, 8, 0);
    const minutes: EodhdBar[] = [];
    for (let i = 0; i < 240; i++) {
      if (i === 70 || i === 71) continue; // EODHD skips a couple of minutes in the second hour
      if (i >= 125 && i < 175) continue; // most of the third hour is missing
      minutes.push({ time: start + i * MIN, open: 1.1, high: 1.11, low: 1.09, close: 1.1 });
    }
    // The page starts ten minutes into the first hour, as a clipped request would.
    const page = minutes.slice(10);
    const http = { intraday: async () => page, daily: async () => [], quotes: async () => new Map() } as unknown as EodhdHttp;
    const h1 = await new EodhdRestProvider({ http, now: () => start + 5 * HOUR }).fetchCandles('EURUSD', '1h', { limit: 10 });
    expect(h1.map(c => (c.openTime - start) / HOUR)).toEqual([1, 3]);
    // 5m stays strict: the 5-minute bucket missing two minutes is a gap.
    const m5 = await new EodhdRestProvider({ http, now: () => start + 5 * HOUR }).fetchCandles('EURUSD', '5m', { limit: 100 });
    expect(m5.some(c => c.openTime === start + 70 * MIN)).toBe(false);
    expect(m5.some(c => c.openTime === start + 75 * MIN)).toBe(true);
    // 15m keeps a bucket that is only a couple of minutes short, and drops one that is mostly missing.
    const m15 = await new EodhdRestProvider({ http, now: () => start + 5 * HOUR }).fetchCandles('EURUSD', '15m', { limit: 20 });
    expect(m15.some(c => c.openTime === start + 60 * MIN)).toBe(true);
    expect(m15.some(c => c.openTime === start + 120 * MIN)).toBe(false);
    expect(m15.some(c => c.openTime === start + 135 * MIN)).toBe(false);
  });

  test('adds today’s daily bar from the delayed quote and the live price', async () => {
    const { http } = fakeHttp();
    const provider = new EodhdRestProvider({ http, now: () => NOW });
    provider.live = { prices: () => new Map([['EURUSD', { bid: 1.13, ask: 1.1301, time: NOW }]]), minuteBars: () => [] };
    const daily = await provider.fetchCandles('EURUSD', '1d', { limit: 5 });
    expect(daily.map(c => c.openTime)).toEqual([4, 3, 2, 1, 0].map(d => utc(0, 0, 0, 9 - d)));
    expect(daily.at(-1)).toMatchObject({ open: '1.1', high: '1.13', low: '1.09', close: '1.13', isClosed: false });
  });

  test('no bar for today when the latest quote is from before today (weekend)', async () => {
    const { http } = fakeHttp({ quote: { time: NOW - 2 * DAY, open: 1, high: 1, low: 1, close: 1 } });
    const provider = new EodhdRestProvider({ http, now: () => NOW });
    const daily = await provider.fetchCandles('EURUSD', '1d', { limit: 3 });
    expect(daily.at(-1)!.openTime).toBe(utc(0, 0, 0, 8));
  });

  test('tickers use the streamed bid, else the delayed quote, with one stats request', async () => {
    const { calls, http } = fakeHttp();
    const provider = new EodhdRestProvider({ http, now: () => NOW });
    provider.live = { prices: () => new Map([['EURUSD', { bid: 1.111, ask: 1.1112, time: NOW }]]), minuteBars: () => [] };
    const tickers = await provider.fetchTickers(['EURUSD', 'GBPUSD', 'NOPE']);
    expect(tickers.map(t => [t.symbol, t.lastPrice, t.priceChangePercent])).toEqual([['EURUSD', '1.111', '1'], ['GBPUSD', '1.115', '1.364']]);
    await provider.fetchTickers(['EURUSD', 'GBPUSD']);
    expect(calls.filter(c => c.startsWith('quotes'))).toEqual(['quotes:EURUSD,GBPUSD']);
  });
});

class FakeSocket implements EodhdSocket {
  sent: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; }
  receive(msg: unknown) { this.onmessage?.({ data: JSON.stringify(msg) }); }
}

function feedHarness(extra: { minuteLog?: EodhdMinuteLog } = {}) {
  let now = NOW;
  const sockets: FakeSocket[] = [];
  const timers = new Map<number, { at: number; fn: () => void }>();
  let nextId = 1;
  const events: FeedEvent[] = [];
  const statuses: FeedStatus[] = [];
  const logs: string[] = [];
  const feed = new EodhdLiveFeed({
    apiKey: 'eod-secret',
    createSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; },
    now: () => now,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: id => { timers.delete(id as number); },
    log: m => logs.push(m),
    minuteLog: extra.minuteLog,
  });
  feed.onEvent(e => events.push(e));
  feed.onStatus(s => statuses.push(s));
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = target;
  };
  const tick = (symbol: string, bid: number, at = now) => sockets.at(-1)!.receive({ s: symbol, a: bid + 0.0001, b: bid, dc: '0.1', dd: '0.001', ppms: true, t: at });
  return { feed, sockets, events, statuses, logs, advance, tick, setNow: (t: number) => { now = t; } };
}

const ticker = (symbol: string): Topic => ({ exchange: 'FOREX', symbol, kind: 'ticker' }) as Topic;
const candles = (symbol: string, timeframe = '1m'): Topic => ({ exchange: 'FOREX', symbol, kind: 'candles', timeframe }) as Topic;

describe('live feed', () => {
  test('connects with the key, subscribes every pair once authorised and goes live', () => {
    const h = feedHarness();
    expect(h.sockets).toHaveLength(0);
    h.feed.setTopics([ticker('EURUSD')]);
    expect(h.sockets).toHaveLength(1);
    expect(new URL(h.sockets[0]!.url).searchParams.get('api_token')).toBe('eod-secret');
    h.sockets[0]!.receive({ status_code: 200, message: 'Authorized' });
    expect(h.sockets[0]!.sent).toEqual([{ action: 'subscribe', symbols: EODHD_LISTINGS.map(l => l.symbol).join(',') }]);
    expect(h.statuses).toEqual(['connecting', 'live']);
  });

  test('coalesces bursts of prices into one ticker and one candle per flush', () => {
    const h = feedHarness();
    h.feed.setTopics([ticker('EURUSD'), candles('EURUSD')]);
    h.sockets[0]!.receive({ status_code: 200, message: 'Authorized' });
    h.tick('EURUSD', 1.1);
    h.tick('EURUSD', 1.12);
    h.tick('EURUSD', 1.09);
    h.tick('EURUSD', 1.105);
    h.tick('GBPUSD', 1.3); // not wanted: recorded, not emitted
    expect(h.events).toHaveLength(0);
    h.advance(250);
    expect(h.events.map(e => e.type)).toEqual(['ticker', 'candle']);
    const candle = h.events.find(e => e.type === 'candle') as Extract<FeedEvent, { type: 'candle' }>;
    expect(candle.candle).toMatchObject({ open: '1.1', high: '1.12', low: '1.09', close: '1.105', openTime: utc(10, 30) });
    expect(h.feed.prices(['GBPUSD']).get('GBPUSD')?.bid).toBe(1.3);
  });

  test('records one-minute bars for every pair, even ones nobody is watching', () => {
    const h = feedHarness();
    h.feed.prices(['EURUSD']);
    h.sockets[0]!.receive({ status_code: 200 });
    h.tick('GBPUSD', 1.3, utc(10, 30, 5));
    h.tick('GBPUSD', 1.31, utc(10, 30, 40));
    h.tick('GBPUSD', 1.29, utc(10, 31, 2));
    expect(h.feed.minuteBars('GBPUSD', 0, Infinity)).toMatchObject([
      { time: utc(10, 30), open: 1.3, high: 1.31, low: 1.3, close: 1.31 },
      { time: utc(10, 31), open: 1.29, high: 1.29, low: 1.29, close: 1.29 },
    ]);
    expect(h.feed.minuteBars('GBPUSD', utc(10, 31), Infinity)).toHaveLength(1);
  });

  test('a refused key waits five minutes before trying again', () => {
    const h = feedHarness();
    h.feed.setTopics([ticker('EURUSD')]);
    h.sockets[0]!.receive({ status: 403, message: 'Server error' });
    expect(h.logs.at(-1)).toContain('EODHD_API_KEY');
    expect(h.sockets[0]!.closed).toBe(true);
    h.advance(4 * MIN);
    expect(h.sockets).toHaveLength(1);
    h.advance(MIN + 1);
    expect(h.sockets).toHaveLength(2);
  });

  test('reconnects with backoff after a close, and when the stream goes silent while the market is open', () => {
    const h = feedHarness();
    h.feed.setTopics([ticker('EURUSD')]);
    h.sockets[0]!.receive({ status_code: 200 });
    h.sockets[0]!.onclose?.({ code: 1006 });
    expect(h.feed.status).toBe('reconnecting');
    h.advance(2_000);
    expect(h.sockets).toHaveLength(2);
    h.sockets[1]!.receive({ status_code: 200 });
    h.advance(4 * MIN);
    expect(h.sockets.length).toBeGreaterThanOrEqual(3);
    expect(h.logs.some(l => l.includes('reconnecting'))).toBe(true);
  });

  test('ignores quotes that arrive while the market is shut: no candle, minute, saved bar or ticker', () => {
    const saved: number[] = [];
    const h = feedHarness({ minuteLog: { load: async () => [], save: async (_s, bar) => { saved.push(bar.time); } } });
    // Friday, the last minutes of the week.
    h.setNow(Date.UTC(2026, 11, 18, 21, 58));
    h.feed.setTopics([ticker('EURUSD'), candles('EURUSD')]);
    h.sockets[0]!.receive({ status_code: 200 });
    h.tick('EURUSD', 1.17, Date.UTC(2026, 11, 18, 21, 58, 10));
    h.tick('EURUSD', 1.171, Date.UTC(2026, 11, 18, 21, 59, 30));
    h.advance(250);
    const before = h.events.length;
    // Saturday: EODHD's stray quotes, one of them far off.
    for (const [hour, bid] of [[3, 1.1702], [4, 1.19], [5, 1.1703]] as const) {
      h.setNow(Date.UTC(2026, 11, 19, hour, 0, 5));
      h.tick('EURUSD', bid, Date.UTC(2026, 11, 19, hour, 0, 5));
      h.tick('EURUSD', bid, Date.UTC(2026, 11, 19, hour, 1, 5));
      h.advance(250);
    }
    expect(h.events.length).toBe(before);
    expect(h.feed.minuteBars('EURUSD', 0, Infinity).map(b => b.time)).toEqual([Date.UTC(2026, 11, 18, 21, 58), Date.UTC(2026, 11, 18, 21, 59)]);
    expect(saved).toEqual([Date.UTC(2026, 11, 18, 21, 58)]);
    expect(h.feed.prices(['EURUSD']).get('EURUSD')?.bid).toBe(1.171); // Friday's last price stands
  });

  test('weekend minutes stored before the check are not loaded back', async () => {
    const friday = { time: Date.UTC(2026, 11, 18, 21, 0), open: 1.17, high: 1.17, low: 1.17, close: 1.17 };
    const saturday = { time: Date.UTC(2026, 11, 19, 4, 0), open: 1.17, high: 1.19, low: 1.17, close: 1.17 };
    const h = feedHarness({ minuteLog: { load: async s => (s === 'EURUSD' ? [friday, saturday] : []), save: async () => {} } });
    h.setNow(Date.UTC(2026, 11, 19, 6, 0));
    h.feed.prices(['EURUSD']);
    await h.feed.whenRestored();
    expect(h.feed.minuteBars('EURUSD', 0, Infinity)).toMatchObject([friday]);
  });

  test('stays connected through a quiet weekend', () => {
    const h = feedHarness();
    h.setNow(utc(12, 0, 0, 12)); // Saturday
    h.feed.setTopics([ticker('EURUSD')]);
    h.sockets[0]!.receive({ status_code: 200 });
    h.advance(30 * MIN);
    expect(h.sockets).toHaveLength(1);
  });

  test('saves a minute once the next one starts, and not the minute still forming', () => {
    const saved: { symbol: string; time: number; close: number }[] = [];
    const h = feedHarness({
      minuteLog: {
        load: async () => [],
        save: async (symbol, bar) => { saved.push({ symbol, time: bar.time, close: bar.close }); },
      },
    });
    h.feed.prices(['EURUSD']);
    h.sockets[0]!.receive({ status_code: 200 });
    h.tick('GBPUSD', 1.3, utc(10, 30, 5));
    h.tick('GBPUSD', 1.31, utc(10, 30, 40));
    expect(saved).toEqual([]);
    h.tick('GBPUSD', 1.29, utc(10, 31, 2));
    expect(saved).toEqual([{ symbol: 'GBPUSD', time: utc(10, 30), close: 1.31 }]);
  });

  test('writes closed minutes through the real minute store', async () => {
    const rows: { openTime: number; close: string }[] = [];
    const minuteStore = new EodhdMinuteStore({
      candles: {
        async saveClosed(_id: string, _timeframe: string, candles: Candle[]) { rows.push(...candles); },
        async range() { return []; },
      } as unknown as CandleRepository,
      instruments: { async findActive() { return new Map([['GBPUSD', { id: 'sym-gbp' }]]); } } as unknown as InstrumentRepository,
      listings: EODHD_LISTINGS.filter(l => l.symbol === 'GBPUSD'),
    });
    const h = feedHarness({ minuteLog: minuteStore });
    h.feed.prices(['GBPUSD']);
    h.sockets[0]!.receive({ status_code: 200 });
    h.tick('GBPUSD', 1.3, utc(10, 30, 5));
    h.tick('GBPUSD', 1.29, utc(10, 31, 2));
    h.tick('GBPUSD', 1.28, utc(10, 32, 2));
    for (let i = 0; i < 20 && rows.length < 2; i++) await Bun.sleep(1);
    expect(h.logs.filter(m => m.includes('failed'))).toEqual([]);
    expect(rows.map(r => [r.openTime, r.close])).toEqual([[utc(10, 30), '1.3'], [utc(10, 31), '1.29']]);
  });

  test('reloads stored minutes and joins the stored start of a minute to its live part', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const stored = { time: utc(10, 0), open: 1.2, high: 1.2, low: 1.2, close: 1.2 };
    const h = feedHarness({
      minuteLog: {
        load: async symbol => {
          await gate;
          return symbol === 'GBPUSD' ? [stored, { time: utc(10, 30), open: 1, high: 1, low: 1, close: 1 }] : [];
        },
        save: async () => {},
      },
    });
    h.feed.prices(['EURUSD']);
    h.sockets[0]!.receive({ status_code: 200 });
    h.tick('GBPUSD', 1.4, utc(10, 30, 5));
    release();
    await h.feed.whenRestored();
    expect(h.feed.minuteBars('GBPUSD', 0, Infinity)).toMatchObject([
      stored,
      { time: utc(10, 30), open: 1, high: 1.4, low: 1, close: 1.4 },
    ]);
  });

  test('a restart inside a minute loses no candle: stop saves the forming minute and the next feed continues it', async () => {
    const db = new Map<number, EodhdBar>();
    const minuteLog: EodhdMinuteLog = {
      load: async symbol => (symbol === 'EURUSD' ? [...db.values()] : []),
      save: async (symbol, bar) => { if (symbol === 'EURUSD') db.set(bar.time, bar); },
    };
    const before = feedHarness({ minuteLog });
    before.feed.begin();
    before.sockets[0]!.receive({ status_code: 200 });
    before.tick('EURUSD', 1.0674, utc(10, 34, 59));
    before.tick('EURUSD', 1.0675, utc(10, 35, 1));
    before.tick('EURUSD', 1.0679, utc(10, 35, 10));
    await before.feed.stop();
    expect(db.get(utc(10, 35))).toEqual({ time: utc(10, 35), open: 1.0675, high: 1.0679, low: 1.0675, close: 1.0679, ticks: 2, volume: 2 * startScale('EURUSD') });

    const after = feedHarness({ minuteLog });
    after.setNow(utc(10, 35, 20));
    after.feed.begin();
    await after.feed.whenRestored();
    after.sockets[0]!.receive({ status_code: 200 });
    after.tick('EURUSD', 1.0676, utc(10, 35, 20));
    after.tick('EURUSD', 1.0677, utc(10, 36, 1));
    expect(after.feed.minuteBars('EURUSD', utc(10, 34), Infinity).map(b => b.time)).toEqual([utc(10, 34), utc(10, 35), utc(10, 36)]);
    // Two prices before the restart and one after it, each counted once.
    expect(db.get(utc(10, 35))).toEqual({ time: utc(10, 35), open: 1.0675, high: 1.0679, low: 1.0675, close: 1.0676, ticks: 3, volume: 3 * startScale('EURUSD') });
  });

  test('stop closes the socket and stays down', () => {
    const h = feedHarness();
    h.feed.setTopics([ticker('EURUSD')]);
    h.feed.stop();
    expect(h.sockets[0]!.closed).toBe(true);
    h.feed.setTopics([ticker('EURUSD')]);
    h.advance(10 * MIN);
    expect(h.sockets).toHaveLength(1);
    expect(h.feed.status).toBe('idle');
  });
});

describe('volume', () => {
  const at = (i: number) => utc(8, i);
  const bar = (time: number, extra: Partial<EodhdBar>): EodhdBar => ({ time, open: 1.1, high: 1.11, low: 1.09, close: 1.105, ...extra });

  test('scales our price counts to EODHD, learned from minutes that have both numbers', () => {
    const scale = new EodhdVolumeScale();
    const both = (n: number) => Array.from({ length: n }, (_, i) => i);
    scale.learn('XAUUSD', both(10).map(i => bar(at(i), { volume: 500 })), both(10).map(i => bar(at(i), { ticks: 100 })));
    expect(scale.of('XAUUSD')).toBe(startScale('XAUUSD')); // ten minutes prove nothing
    scale.learn('XAUUSD', both(40).map(i => bar(at(i), { volume: 500 })), both(40).map(i => bar(at(i), { ticks: 100 })));
    expect(scale.of('XAUUSD')).toBe(5);
    expect(scale.volume('XAUUSD', bar(at(50), { ticks: 30 }))).toBe(150);
    expect(scale.volume('XAUUSD', bar(at(50), { volume: 77 }))).toBe(77);
    expect(scale.of('EURUSD')).toBe(startScale('EURUSD'));
  });

  test('history keeps EODHD volume, adds it up per candle, and estimates only the recorded tail', async () => {
    const history = Array.from({ length: 60 }, (_, i) => bar(utc(9, i), { volume: 1000 }));
    const recorded = [...history.map(b => bar(b.time, { ticks: 100 })), ...Array.from({ length: 5 }, (_, i) => bar(utc(10, i), { ticks: 50 }))];
    const provider = new EodhdRestProvider({
      http: { ...fakeHttp().http, async intraday(_s: string, _i: EodhdInterval, from: number, to: number) { return history.filter(b => b.time >= from && b.time <= to); } } as unknown as EodhdHttp,
      now: () => utc(10, 5),
    });
    provider.minuteHistory = async (_s, from, to) => recorded.filter(b => b.time >= from && b.time <= to);
    const one = await provider.fetchCandles('EURUSD', '1m', { limit: 65 });
    expect(one.find(c => c.openTime === utc(9, 59))).toMatchObject({ volume: '1000', trades: null });
    expect(one.find(c => c.openTime === utc(10, 0))).toMatchObject({ volume: '500', trades: 50 });
    const five = await provider.fetchCandles('EURUSD', '5m', { limit: 4 });
    expect(five.slice(-3).map(c => [c.openTime, c.volume, c.trades])).toEqual([[utc(9, 50), '5000', null], [utc(9, 55), '5000', null], [utc(10, 0), '2500', null]]);
  });

  test('daily bars EODHD sends without volume take it from stored candles', async () => {
    const day = (n: number, volume: number) => bar(utc(0, 0, 0, n), { volume });
    const provider = new EodhdRestProvider({
      http: { ...fakeHttp().http, async daily() { return [day(7, 900), day(8, 0)]; } } as unknown as EodhdHttp,
      now: () => NOW,
    });
    provider.dailyVolumes = async (_s, from, to) => { expect([from, to]).toEqual([utc(0, 0, 0, 8), utc(0, 0, 0, 9) - 1]); return new Map([[from, 700]]); };
    const daily = await provider.fetchCandles('GBPUSD', '1d', { limit: 5 });
    expect(daily.slice(0, 2).map(c => c.volume)).toEqual(['900', '700']);
  });

  test('the forming candle grows and tickers carry a counter while 24h volume stays zero', () => {
    const h = feedHarness();
    const topic = { kind: 'candles' as const, exchange: 'FOREX', symbol: 'EURUSD', timeframe: '1m' as const };
    h.feed.setTopics([ticker('EURUSD'), topic]);
    h.sockets[0]!.receive({ status_code: 200 });
    for (let s = 1; s <= 4; s++) h.tick('EURUSD', 1.1, utc(10, 30, s));
    h.advance(300);
    const events = h.events as any[];
    expect(Number(events.filter(e => e.type === 'candle').at(-1).candle.volume)).toBe(3 * startScale('EURUSD'));
    expect(events.filter(e => e.type === 'ticker').at(-1).ticker).toMatchObject({ volume: '0', quoteVolume: '0', volumeCounter: 4 * startScale('EURUSD') });
  });
});

describe('minute store', () => {
  const listing = EODHD_LISTINGS.find(l => l.symbol === 'EURUSD')!;

  function store(options: { known?: boolean } = {}) {
    const saved: Candle[] = [];
    let known = options.known ?? true;
    const candles = {
      async saveClosed(_id: string, _timeframe: string, rows: Candle[]) {
        saved.push(...rows);
      },
      async range() { return saved; },
    };
    const instruments = {
      async findActive() {
        return known ? new Map([['EURUSD', { id: 'sym-1' }]]) : new Map();
      },
    };
    const minuteStore = new EodhdMinuteStore({
      candles: candles as unknown as CandleRepository,
      instruments: instruments as unknown as InstrumentRepository,
      listings: [listing],
    });
    return { saved, minuteStore, setKnown: (value: boolean) => { known = value; } };
  }

  test('writes a closed minute and reads it back as a bar', async () => {
    const { saved, minuteStore } = store();
    const bar = { time: NOW, open: 1.1, high: 1.2, low: 1.05, close: 1.15, volume: 760, ticks: 20 };
    await minuteStore.save('EURUSD', bar);
    expect(saved[0]).toMatchObject({ openTime: NOW, closeTime: NOW + MIN - 1, open: '1.1', high: '1.2', low: '1.05', close: '1.15', volume: '760', trades: 20, isClosed: true });
    expect(await minuteStore.load('EURUSD')).toEqual([bar]);
    expect(await minuteStore.range('EURUSD', NOW, NOW)).toEqual([bar]);
  });

  test('holds a minute until the symbol has an id, then writes it with the next one', async () => {
    const { saved, minuteStore, setKnown } = store({ known: false });
    await expect(minuteStore.load('EURUSD')).rejects.toThrow('catalog');
    await minuteStore.save('EURUSD', { time: NOW, open: 1.1, high: 1.1, low: 1.1, close: 1.1 });
    expect(saved).toHaveLength(0);
    setKnown(true);
    await minuteStore.save('EURUSD', { time: NOW + MIN, open: 1.2, high: 1.2, low: 1.2, close: 1.2 });
    expect(saved.map(c => c.openTime)).toEqual([NOW, NOW + MIN]);
  });

  test('a failed write stays queued and is sent with the next minute', async () => {
    const saved: Candle[] = [];
    let fail = true;
    const minuteStore = new EodhdMinuteStore({
      candles: {
        async saveClosed(_id: string, _timeframe: string, rows: Candle[]) {
          if (fail) throw new Error('db down');
          saved.push(...rows);
        },
        async range() { return saved; },
      } as unknown as CandleRepository,
      instruments: { async findActive() { return new Map([['EURUSD', { id: 'sym-1' }]]); } } as unknown as InstrumentRepository,
      listings: [listing],
    });
    await expect(minuteStore.save('EURUSD', { time: NOW, open: 1.1, high: 1.1, low: 1.1, close: 1.1 })).rejects.toThrow('db down');
    fail = false;
    await minuteStore.save('EURUSD', { time: NOW + MIN, open: 1.2, high: 1.2, low: 1.2, close: 1.2 });
    expect(saved.map(c => c.openTime)).toEqual([NOW, NOW + MIN]);
  });
});

describe('a pair the delayed quote has no prices for (gold)', () => {
  const noQuote = () => {
    const fake = fakeHttp();
    fake.http.quotes = async () => new Map();
    return fake.http;
  };

  test('takes the previous close from daily bars and today from minute bars', async () => {
    const provider = new EodhdRestProvider({ http: noQuote(), now: () => NOW });
    provider.live = { prices: () => new Map([['XAUUSD', { bid: 1.111, ask: 1.112, time: NOW }]]), minuteBars: () => [] };
    const [ticker] = await provider.fetchTickers(['XAUUSD']);
    // Previous close 1.105 (the last daily bar); today's range 1.09 to 1.11, widened by the live bid.
    expect(ticker).toMatchObject({ lastPrice: '1.11', openPrice: '1.1', highPrice: '1.11', lowPrice: '1.09' });
    const daily = await provider.fetchCandles('XAUUSD', '1d', { limit: 2 });
    expect(daily.at(-1)!.openTime).toBe(utc(0, 0, 0, 9));
  });
});

describe('gold over the Christmas close', () => {
  const CLOSE = Date.UTC(2026, 11, 24, 18, 45);
  // Real minutes up to the early close, then one stray quote an hour until Sunday.
  const bars: EodhdBar[] = [];
  for (let t = CLOSE - 12 * HOUR; t < CLOSE; t += MIN) bars.push({ time: t, open: 3637, high: 3638, low: 3636, close: 3637 });
  for (let t = CLOSE + 15 * MIN; t < CLOSE + 76 * HOUR; t += HOUR) bars.push({ time: t, open: 3600, high: 3600, low: 3600, close: 3600 });
  const http = {
    intraday: async (_s: string, _i: string, from: number, to: number) => bars.filter(b => b.time >= from && b.time <= to),
    daily: async () => [{ time: Date.UTC(2026, 11, 23), open: 3630, high: 3650, low: 3620, close: 3640 }], quotes: async () => new Map(),
  } as unknown as EodhdHttp;

  test('charts end at the close, even when it is longer ago than one request looks back', async () => {
    // Sunday 27 December, just before gold opens again: more than three days after the close.
    const provider = new EodhdRestProvider({ http, now: () => Date.UTC(2026, 11, 27, 22, 50) });
    provider.live = { prices: () => new Map(), minuteBars: () => [] };
    provider.minuteHistory = async (_s, from, to) => bars.filter(b => b.time >= from && b.time <= to);
    const m1 = await provider.fetchCandles('XAUUSD', '1m', { limit: 5 });
    expect(m1).toHaveLength(5);
    expect(m1.at(-1)!.openTime).toBe(CLOSE - MIN);
    const h1 = await provider.fetchCandles('XAUUSD', '1h', { limit: 3 });
    expect(h1.map(c => c.openTime)).toEqual([16, 17, 18].map(h => Date.UTC(2026, 11, 24, h)));
    expect(h1.every(c => c.low === '3636')).toBe(true);
  });

  test('stray live quotes move no price, for gold or currency pairs', () => {
    const h = feedHarness();
    h.feed.setTopics([ticker('XAUUSD'), candles('XAUUSD'), ticker('EURUSD')]);
    h.sockets[0]!.receive({ status_code: 200, message: 'Authorized' });
    const christmas = Date.UTC(2026, 11, 25, 6, 32);
    h.setNow(christmas);
    h.tick('XAUUSD', 3634.75);
    h.tick('EURUSD', 1.07);
    h.advance(1000);
    expect(h.events).toEqual([]);
    expect(h.feed.minuteBars('EURUSD', 0, christmas)).toEqual([]);
    expect(h.feed.minuteBars('XAUUSD', 0, christmas)).toEqual([]);
  });
});
