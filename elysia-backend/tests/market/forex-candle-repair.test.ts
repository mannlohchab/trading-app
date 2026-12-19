import { describe, expect, test } from 'bun:test';
import { backgroundJobs } from '../../src/db/schema';
import { ForexCandleRepair, FOREX_CANDLE_REPAIR_JOB, completeFiveMinuteCandles, repairSlots } from '../../src/modules/market/application/forex-candle-repair';
import type { CandleRepository, InstrumentRepository, MarketDataProvider } from '../../src/modules/market/application/ports';
import type { Candle } from '../../src/modules/market/domain/types';
import { PostgresJobQueue } from '../../src/modules/system/jobs';
import { createTestDb } from '../helpers/test-db';

const MINUTE = 60_000;
const FIVE = 5 * MINUTE;
const AT = Date.parse('2026-12-18T12:15:00Z');
const minute = (i: number): Candle => ({
  openTime: AT - FIVE + i * MINUTE, closeTime: AT - FIVE + (i + 1) * MINUTE - 1,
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

  test('stores recent complete minutes without overwriting and refreshes delayed history daily', async () => {
    const writes: { timeframe: string; rows: Candle[]; replace?: boolean }[] = [];
    const source = Array.from({ length: 5 }, (_, i) => minute(i));
    const provider = { fetchCandles: async () => [{ ...minute(0), openTime: AT - FIVE, closeTime: AT - 1, isClosed: true }] } as unknown as MarketDataProvider;
    const instruments = { findActive: async () => new Map([['EURUSD', { id: 'eurusd-id' }]]) } as unknown as InstrumentRepository;
    const candles = {
      range: async () => source,
      saveClosed: async (_id: string, timeframe: string, rows: Candle[], options?: { replace?: boolean }) => { writes.push({ timeframe, rows, replace: options?.replace }); },
    } as unknown as CandleRepository;
    const repair = new ForexCandleRepair({ provider, instruments, candles, queue: {} as PostgresJobQueue });
    const job = (mode: string) => ({ payload: { mode, at: AT } });
    expect(await repair.jobHandler.handle(job('recent') as never, { attempt: 1, maxAttempts: 4, isLastAttempt: false })).toBe('COMPLETED');
    expect(writes[0]).toMatchObject({ timeframe: '5m', replace: undefined, rows: [{ openTime: AT - FIVE }] });
    expect(await repair.jobHandler.handle(job('daily') as never, { attempt: 1, maxAttempts: 4, isLastAttempt: false })).toBe('COMPLETED');
    expect(writes[1]).toMatchObject({ timeframe: '5m', replace: true, rows: [{ openTime: AT - FIVE }] });
  });
});
