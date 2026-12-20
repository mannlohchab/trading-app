import { describe, expect, test } from 'bun:test';
import { backgroundJobs } from '../../src/db/schema';
import { ForexCandleRepair, FOREX_CANDLE_REPAIR_JOB, completeFiveMinuteCandles, completeMinuteCandles, repairSlots } from '../../src/modules/market/application/forex-candle-repair';
import type { CandleRepository, InstrumentRepository, MarketDataProvider } from '../../src/modules/market/application/ports';
import type { Candle } from '../../src/modules/market/domain/types';
import { PostgresJobQueue } from '../../src/modules/system/jobs';
import { createTestDb } from '../helpers/test-db';

const MINUTE = 60_000;
const FIVE = 5 * MINUTE;
const AT = Date.parse('2026-12-18T12:15:00Z');
const minute = (i: number, start = AT - FIVE): Candle => ({
  openTime: start + i * MINUTE, closeTime: start + (i + 1) * MINUTE - 1,
  open: String(1 + i / 100), high: String(1.02 + i / 100), low: String(0.99 + i / 100),
  close: String(1.01 + i / 100), volume: '0', quoteVolume: null, trades: null, isClosed: true,
});

describe('EURUSD repair schedule', () => {
  test('aligns the short and daily jobs to stable UTC slots', () => {
    expect(repairSlots(Date.parse('2026-12-18T12:16:00Z'))).toEqual({
      recent: Date.parse('2026-12-18T12:15:00Z'), daily: Date.parse('2026-12-18T08:00:00Z'),
    });
    expect(repairSlots(Date.parse('2026-12-18T07:59:00Z')).daily).toBe(Date.parse('2026-12-17T08:00:00Z'));
  });

  test('queues each slot once, including after a scheduler restart', async () => {
    const database = await createTestDb();
    try {
      const queue = new PostgresJobQueue(database.appDb, () => new Date(AT));
      const repair = new ForexCandleRepair({
        provider: {} as MarketDataProvider, instruments: {} as InstrumentRepository,
        candles: {} as CandleRepository, queue, now: () => AT,
      });
      await repair.schedule();
      const first = await database.db.select().from(backgroundJobs);
      const claimed = await queue.claim([FOREX_CANDLE_REPAIR_JOB], 'test-worker');
      expect(claimed).not.toBeNull();
      await queue.complete(claimed!);
      await repair.schedule();
      expect(first).toHaveLength(2);
      expect((await database.db.select().from(backgroundJobs)).map(job => job.id).sort())
        .toEqual(first.map(job => job.id).sort());
      expect(first.every(job => job.jobType === FOREX_CANDLE_REPAIR_JOB)).toBe(true);
    } finally { await database.close(); }
  });
});

describe('EURUSD repair work', () => {
  test('requires five real minutes and uses their actual OHLC', () => {
    expect(completeFiveMinuteCandles([minute(0), minute(1), minute(3), minute(4)], AT)).toEqual([]);
    expect(completeFiveMinuteCandles(Array.from({ length: 5 }, (_, i) => minute(i)), AT))
      .toMatchObject([{ openTime: AT - FIVE, open: '1', high: '1.06', low: '0.99', close: '1.05' }]);
  });

  test('rebuilds 15-minute and hourly candles from the stored minutes', () => {
    const start = Date.parse('2026-12-18T12:00:00Z');
    const before = start + 60 * MINUTE;
    const full = Array.from({ length: 60 }, (_, i) => minute(i, start));
    expect(completeMinuteCandles(full, '15m', before).map(c => c.openTime)).toEqual([start, start + 15 * MINUTE, start + 30 * MINUTE, start + 45 * MINUTE]);
    expect(completeMinuteCandles(full, '1h', before)).toMatchObject([{ openTime: start, open: '1', close: '1.6' }]);
    const holed = full.filter((_, i) => i !== 2 && i !== 3);
    expect(completeMinuteCandles(holed, '5m', before).some(c => c.openTime === start)).toBe(false);
    expect(completeMinuteCandles(holed, '15m', before).some(c => c.openTime === start)).toBe(true);
  });

  test('stores recent rebuilt candles on every intraday timeframe and refreshes delayed history daily', async () => {
    const writes: { timeframe: string; rows: Candle[]; replace?: boolean }[] = [];
    const fetched: string[] = [];
    const start = Date.parse('2026-12-18T08:00:00Z');
    const source = Array.from({ length: 240 }, (_, i) => minute(i, start));
    const provider = {
      fetchCandles: async (_symbol: string, timeframe: string) => {
        fetched.push(timeframe);
        return [{ ...minute(0, start), openTime: start, closeTime: start + FIVE - 1, isClosed: true }];
      },
    } as unknown as MarketDataProvider;
    const instruments = { findActive: async () => new Map([['EURUSD', { id: 'eurusd-id' }]]) } as unknown as InstrumentRepository;
    const candles = {
      range: async () => source,
      saveClosed: async (_id: string, timeframe: string, rows: Candle[], options?: { replace?: boolean }) => { writes.push({ timeframe, rows, replace: options?.replace }); },
    } as unknown as CandleRepository;
    const repair = new ForexCandleRepair({ provider, instruments, candles, queue: {} as PostgresJobQueue });
    const job = (mode: string) => ({ payload: { mode, at: AT } });
    expect(await repair.jobHandler.handle(job('recent') as never, { attempt: 1, maxAttempts: 4, isLastAttempt: false })).toBe('COMPLETED');
    expect(writes.map(w => w.timeframe)).toEqual(['5m', '15m', '30m', '1h', '4h']);
    expect(writes.every(w => w.replace === true)).toBe(true);
    expect(writes.find(w => w.timeframe === '4h')?.rows).toMatchObject([{ openTime: start }]);
    expect(await repair.jobHandler.handle(job('daily') as never, { attempt: 1, maxAttempts: 4, isLastAttempt: false })).toBe('COMPLETED');
    expect(fetched).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']);
    expect(writes.slice(5).every(w => w.replace === true)).toBe(true);
  });
});
