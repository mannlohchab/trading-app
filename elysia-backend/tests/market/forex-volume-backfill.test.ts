import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { backgroundJobs, marketCandles } from '../../src/db/schema';
import { FOREX_VOLUME_JOB, ForexVolumeBackfill } from '../../src/modules/market/application/forex-volume-backfill';
import { DrizzleCandleRepository } from '../../src/modules/market/infrastructure/drizzle-candle.repository';
import { DrizzleInstrumentRepository } from '../../src/modules/market/infrastructure/drizzle-instrument.repository';
import { PostgresJobQueue, RetryableJobError, type JobRecord } from '../../src/modules/system/jobs';
import { candle, FakeForexProvider } from '../helpers/fake-market';
import { createTestDb } from '../helpers/test-db';

const MIN = 60_000, HOUR = MIN * 60, DAY = HOUR * 24;
const at = Date.parse('2026-12-29T14:00:00Z');
const bar = (time: number, volume: number) => ({ time, volume, open: 2, high: 2, low: 2, close: 2 });
const stored = (time: number, minutes = 1, volume = '0', trades: number | null = null) =>
  ({ ...candle(time, '1.05', true, minutes), volume, trades });
let database: Awaited<ReturnType<typeof createTestDb>>, candles: DrizzleCandleRepository, instruments: DrizzleInstrumentRepository;
let eur: string, gold: string, now: number;
const make = (http: ConstructorParameters<typeof ForexVolumeBackfill>[0]['http']) => new ForexVolumeBackfill({
  now: () => now, symbols: ['EURUSD', 'XAUUSD'], candles, instruments, http,
  queue: new PostgresJobQueue(database.appDb, () => new Date(now)),
});
const run = (worker: ForexVolumeBackfill, symbol = 'EURUSD') => worker.jobHandler.handle(
  { payload: { at: now, symbol } } as unknown as JobRecord, { attempt: 1, maxAttempts: 3, isLastAttempt: false },
);

beforeAll(async () => {
  database = await createTestDb();
  instruments = new DrizzleInstrumentRepository(database.appDb);
  await instruments.sync('FOREX', new FakeForexProvider().instruments);
  const ids = await instruments.findActive('FOREX', ['EURUSD', 'XAUUSD']);
  eur = ids.get('EURUSD')!.id;
  gold = ids.get('XAUUSD')!.id;
  candles = new DrizzleCandleRepository(database.appDb);
});
beforeEach(async () => {
  now = at;
  await database.db.delete(marketCandles);
  await database.db.delete(backgroundJobs);
});
afterAll(async () => { await database?.close(); });

test('one job per symbol and UTC hour survives restarts and completion', async () => {
  const http = { intraday: async () => [], daily: async () => [] };
  await make(http).schedule();
  const queue = new PostgresJobQueue(database.appDb, () => new Date(now));
  const first = await queue.claim([FOREX_VOLUME_JOB], 'test');
  expect(first?.payload).toEqual({ at, symbol: 'EURUSD' });
  await queue.complete(first!);
  now += HOUR - 1;
  await make(http).schedule();
  expect(await database.db.select().from(backgroundJobs)).toHaveLength(2);
  now++;
  await make(http).schedule();
  expect(await database.db.select().from(backgroundJobs)).toHaveLength(4);
});

test('delayed minutes fill gaps and estimates only, and a partial group waits for the next run', async () => {
  const start = at - HOUR;
  await candles.saveClosed(eur, '1m', [stored(start), stored(start + MIN, 1, '8', 2), stored(start + 2 * MIN, 1, '90'), stored(at)]);
  await candles.saveClosed(eur, '5m', [stored(start, 5)]);
  await candles.saveClosed(gold, '1m', [stored(start)]);
  const minutes = [bar(start, 10), bar(start + MIN, 20), bar(start + 2 * MIN, 90), bar(start + 4 * MIN, 50)];
  const starts: number[] = [];
  const worker = make({
    intraday: async (symbol, interval, from, to) => {
      expect([symbol, interval, to]).toEqual(['EURUSD', '1m', now - 1]);
      starts.push(from);
      return [...minutes, bar(start, 10), bar(at, 1000)];
    },
    daily: async () => { throw new Error('unnecessary daily request'); },
  });
  expect(await run(worker)).toBe('COMPLETED');
  expect(await candles.latest(eur, '1m', { limit: 5 })).toEqual([
    stored(start, 1, '10'), stored(start + MIN, 1, '20', 2), stored(start + 2 * MIN, 1, '90'), stored(at),
  ]);
  expect(await candles.latest(gold, '1m', { limit: 5 })).toEqual([stored(start)]);
  expect(await candles.latest(eur, '5m', { limit: 5 })).toEqual([stored(start, 5)]);
  minutes.push(bar(start + 3 * MIN, 40));
  now += HOUR;
  await run(worker);
  expect(await candles.latest(eur, '5m', { limit: 5 })).toEqual([stored(start, 5, '210')]);
  expect(await candles.latest(eur, '1m', { limit: 1 })).toEqual([stored(at, 1, '1000')]);
  expect(await run(worker)).toBe('COMPLETED');
  expect(starts).toEqual([start, start, start + MIN]);
  expect(await candles.latest(eur, '5m', { limit: 5 })).toEqual([stored(start, 5, '210')]);
});

test('daily sweep catches old gaps, honors gold trading hours and prefers published daily totals', async () => {
  const sunday = Date.parse('2026-12-13T00:00:00Z');
  await candles.saveClosed(gold, '1d', [stored(sunday, 1440), stored(sunday + DAY, 1440)]);
  let calls = 0;
  const worker = make({
    intraday: async () => { calls++; return Array.from({ length: 61 }, (_, i) => bar(sunday + DAY - (61 - i) * MIN, 5)); },
    daily: async () => [bar(sunday, 0), bar(sunday + DAY, 1234)],
  });
  await run(worker, 'XAUUSD');
  expect(calls).toBe(0);
  now = Date.parse('2026-12-30T06:00:00Z');
  await run(worker, 'XAUUSD');
  expect(await candles.latest(gold, '1d', { limit: 5 })).toEqual([stored(sunday, 1440, '300'), stored(sunday + DAY, 1440, '1234')]);
  await run(worker, 'XAUUSD');
  expect(calls).toBe(1);
});

test('upstream failures retry without writing, and unrelated symbols are rejected', async () => {
  await candles.saveClosed(eur, '1m', [stored(at - MIN)]);
  const worker = make({ intraday: async () => { throw new Error('offline'); }, daily: async () => [] });
  expect(await run(worker, 'BTCUSDT')).toBe('CANCELLED');
  await expect(run(worker)).rejects.toBeInstanceOf(RetryableJobError);
  expect(await candles.latest(eur, '1m', { limit: 1 })).toEqual([stored(at - MIN)]);
});
