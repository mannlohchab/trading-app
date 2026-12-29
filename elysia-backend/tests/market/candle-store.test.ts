import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { marketCandles } from '../../src/db/schema';
import { MarketDataService } from '../../src/modules/market/application/market-data.service';
import type { Candle } from '../../src/modules/market/domain/types';
import { DrizzleCandleRepository } from '../../src/modules/market/infrastructure/drizzle-candle.repository';
import { DrizzleInstrumentRepository } from '../../src/modules/market/infrastructure/drizzle-instrument.repository';
import { MemoryCache } from '../../src/modules/market/infrastructure/memory-cache';
import { FakeProvider, candle, instrument } from '../helpers/fake-market';
import { createTestDb } from '../helpers/test-db';

const HOUR = 3_600_000, START = Date.parse('2026-06-01T00:00:00Z');
type Database = Awaited<ReturnType<typeof createTestDb>>;

let database: Database, store: DrizzleCandleRepository, market: MarketDataService, symbolId: string, otherId: string;
beforeAll(async () => {
  database = await createTestDb();
  const instruments = new DrizzleInstrumentRepository(database.appDb);
  await instruments.sync('BINANCE', [instrument('BTCUSDT', 'BTC', 'USDT'), instrument('ETHUSDT', 'ETH', 'USDT')]);
  symbolId = (await instruments.findActive('BINANCE', ['BTCUSDT'])).get('BTCUSDT')!.id;
  otherId = (await instruments.findActive('BINANCE', ['ETHUSDT'])).get('ETHUSDT')!.id;
  store = new DrizzleCandleRepository(database.appDb);
  market = new MarketDataService({
    providers: [new FakeProvider()], instruments, candles: store,
    cache: new MemoryCache(() => START), clock: { now: () => new Date(START + 10 * HOUR) },
  });
});
afterAll(async () => { await database?.close(); });
beforeEach(async () => { await database.db.delete(marketCandles); });

/** `count` hourly candles starting at START: 100, 101, ... */
const hourly = (count: number, from = START): Candle[] =>
  Array.from({ length: count }, (_, i) => candle(from + i * HOUR, String(100 + i), true, 60));

describe('candle store range', () => {
  test('merge joins the later part of a candle to the stored part', async () => {
    const part = (open: string, high: string, low: string, close: string): Candle => ({ ...candle(START, close, true, 1), open, high, low, close });
    await store.saveClosed(symbolId, '1m', [part('1.05', '1.07', '1.04', '1.06')], { merge: true });
    await store.saveClosed(symbolId, '1m', [part('1.06', '1.065', '1.02', '1.03')], { merge: true });
    expect(await store.latest(symbolId, '1m', { limit: 5 })).toMatchObject([{ open: '1.05', high: '1.07', low: '1.02', close: '1.03' }]);
  });

  test('fillVolume supplies a missing or estimated volume and leaves prices and official volume alone', async () => {
    const at = (volume: string, close: string, trades: number | null, i = 0): Candle => ({ ...candle(START + i * 60_000, close, true, 1), volume, trades });
    const read = async () => (await store.latest(symbolId, '1m', { limit: 5 })).map(c => [c.close, c.volume, c.trades]);
    await store.saveClosed(symbolId, '1m', [at('0', '1.05', null, 0), at('300', '1.06', 8, 1), at('900', '1.07', null, 2)]);
    await store.saveClosed(symbolId, '1m', [at('0', '2', null, 0), at('0', '2', null, 1), at('0', '2', null, 2)], { fillVolume: true });
    expect(await read()).toEqual([['1.05', '0', null], ['1.06', '300', 8], ['1.07', '900', null]]);
    await store.saveClosed(symbolId, '1m', [at('500', '2', null, 0), at('400', '2', null, 1), at('100', '2', 3, 2)], { fillVolume: true });
    expect(await read()).toEqual([['1.05', '500', null], ['1.06', '400', 8], ['1.07', '900', null]]);
    expect(await store.fillVolumes(symbolId, '1m', [{ openTime: START, volume: '1' }, { openTime: START + 60_000, volume: '450' }, { openTime: START + 9 * 60_000, volume: '5' }])).toBe(1);
    expect(await read()).toEqual([['1.05', '500', null], ['1.06', '450', 8], ['1.07', '900', null]]);
  });

  test('adds stored minute volume up per UTC day', async () => {
    const minute = (time: number, volume: string): Candle => ({ ...candle(time, '1.05', true, 1), volume });
    await store.saveClosed(symbolId, '1m', [minute(START, '5'), minute(START + 23 * HOUR, '7'), minute(START + 24 * HOUR, '9')]);
    expect(await store.minuteVolumeByDay(symbolId, { start: START, end: START + 48 * HOUR })).toEqual(new Map([[START, 12], [START + 24 * HOUR, 9]]));
  });

  test('provider correction replaces a stored closed bar only when requested', async () => {
    await store.saveClosed(symbolId, '5m', [candle(START, '1.07', true, 5)]);
    await store.saveClosed(symbolId, '5m', [candle(START, '1.08', true, 5)]);
    expect((await store.latest(symbolId, '5m', { limit: 1 }))[0]?.close).toBe('1.07');
    await store.saveClosed(symbolId, '5m', [candle(START, '1.08', true, 5)], { replace: true });
    expect((await store.latest(symbolId, '5m', { limit: 1 }))[0]?.close).toBe('1.08');
  });

  test('returns stored candles ascending inside [start, end], bounds included', async () => {
    await store.saveClosed(symbolId, '1h', hourly(10));
    const rows = await store.range(symbolId, '1h', { start: START + 2 * HOUR, end: START + 5 * HOUR });
    expect(rows.map(r => r.openTime)).toEqual([START + 2 * HOUR, START + 3 * HOUR, START + 4 * HOUR, START + 5 * HOUR]);
    expect(rows[0]).toMatchObject({ open: '102', close: '102', isClosed: true, quoteVolume: '100', trades: 5 });
    expect(await store.range(symbolId, '1h', { start: START + 6 * HOUR, end: START + 9 * HOUR })).toHaveLength(4);
    expect(await store.range(symbolId, '1h', { start: START + 10 * HOUR, end: START + 11 * HOUR })).toEqual([]);
  });

  test('a limit keeps the newest bars of the window, still ascending', async () => {
    await store.saveClosed(symbolId, '1h', hourly(10));
    const rows = await store.range(symbolId, '1h', { start: START, end: START + 9 * HOUR, limit: 3 });
    expect(rows.map(r => r.openTime)).toEqual([START + 7 * HOUR, START + 8 * HOUR, START + 9 * HOUR]);
  });

  test('isolates the symbol and the timeframe', async () => {
    await store.saveClosed(symbolId, '1h', hourly(3));
    await store.saveClosed(otherId, '1h', hourly(3, START + 100 * HOUR));
    await store.saveClosed(symbolId, '5m', [candle(START, '7', true, 5)]);
    expect((await store.range(symbolId, '1h', { start: START, end: START + 1000 * HOUR })).map(r => r.openTime))
      .toEqual([START, START + HOUR, START + 2 * HOUR]);
    expect(await store.range(otherId, '1h', { start: START, end: START + 1000 * HOUR })).toHaveLength(3);
    expect(await store.range(symbolId, '5m', { start: START, end: START + 1000 * HOUR })).toHaveLength(1);
  });
});

describe('candle store coverage', () => {
  test('per timeframe: first open, last open and bar count in milliseconds', async () => {
    await store.saveClosed(symbolId, '1h', hourly(10));
    await store.saveClosed(symbolId, '5m', [candle(START, '7', true, 5), candle(START + 300_000, '8', true, 5)]);
    await store.saveClosed(otherId, '1h', hourly(4, START + 500 * HOUR));
    expect(await store.coverage(symbolId)).toEqual({
      '1h': { from: START, to: START + 9 * HOUR, bars: 10 },
      '5m': { from: START, to: START + 300_000, bars: 2 },
    });
  });

  test('a symbol with no bars has no coverage', async () => {
    expect(await store.coverage(symbolId)).toEqual({});
  });
});

describe('MarketDataService stored reads', () => {
  test('storedCandles resolves the symbol and delegates to the range', async () => {
    await store.saveClosed(symbolId, '1h', hourly(6));
    const rows = await market.storedCandles({ exchange: 'binance', symbol: 'btcusdt', timeframe: '1h', start: START + HOUR, end: START + 3 * HOUR });
    expect(rows.map(r => r.openTime)).toEqual([START + HOUR, START + 2 * HOUR, START + 3 * HOUR]);
    await expect(market.storedCandles({ exchange: 'BINANCE', symbol: 'NOPEUSDT', timeframe: '1h', start: START, end: START + HOUR }))
      .rejects.toMatchObject({ code: 'UNKNOWN_SYMBOL' });
    await expect(market.storedCandles({ exchange: 'BINANCE', symbol: 'BTCUSDT', timeframe: '1h', start: START + HOUR, end: START }))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  test('candleCoverage delegates per timeframe', async () => {
    await store.saveClosed(symbolId, '1h', hourly(5));
    expect(await market.candleCoverage({ exchange: 'BINANCE', symbol: 'BTCUSDT' }))
      .toEqual({ '1h': { from: START, to: START + 4 * HOUR, bars: 5 } });
    await expect(market.candleCoverage({ exchange: 'BINANCE', symbol: 'NOPEUSDT' })).rejects.toMatchObject({ code: 'UNKNOWN_SYMBOL' });
  });
});
