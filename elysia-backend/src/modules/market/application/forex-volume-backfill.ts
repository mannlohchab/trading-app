// Delayed REST volumes arrive hours after the live feed. Keep the repair independent of
// chart traffic and never use live/sampled candles as the source of an official volume.
import { RetryableJobError, type JobHandler, type PostgresJobQueue } from '../../system/jobs';
import type { Timeframe } from '../domain/market-options';
import { forexBarTraded, marketOpen } from '../domain/trading-hours';
import type { DrizzleCandleRepository } from '../infrastructure/drizzle-candle.repository';
import { FOREX_EXCHANGE } from '../infrastructure/eodhd/eodhd-catalog';
import type { EodhdHttp } from '../infrastructure/eodhd/eodhd-http';
import { nextBucketStart, UTC_OFFSET_MS } from '../infrastructure/ist-time';
import { marketJobId } from './market-job-id';
import type { InstrumentRepository } from './ports';

export const FOREX_VOLUME_JOB = 'market.forex.volume';
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const usesDays = (tf: Timeframe) => tf === '1d' || tf === '1w' || tf === '1M';

type VolumeRow = { openTime: number; volume: string };

/** Require every trading minute. A partial nonzero total would look final on the next pass. */
function minuteSum(symbol: string, minutes: Map<number, number>, start: number, end: number) {
  let sum = 0;
  for (let t = start; t < end; t += MINUTE) {
    if (!marketOpen(symbol, t)) continue;
    const volume = minutes.get(t);
    if (!volume) return 0;
    sum += volume;
  }
  return sum;
}

export class ForexVolumeBackfill {
  constructor(private readonly deps: {
    symbols: string[];
    http: Pick<EodhdHttp, 'intraday' | 'daily'>;
    candles: Pick<DrizzleCandleRepository, 'volumeTargets' | 'fillVolumes'>;
    instruments: Pick<InstrumentRepository, 'findActive'>;
    queue: Pick<PostgresJobQueue, 'enqueueOnce'>;
    now: () => number;
    log?: (message: string, fields: Record<string, unknown>) => void;
  }) {}

  private scheduledHour?: number;

  async schedule() {
    const at = Math.floor(this.deps.now() / HOUR) * HOUR;
    if (this.scheduledHour === at) return;
    for (const symbol of this.deps.symbols) {
      await this.deps.queue.enqueueOnce({
        id: marketJobId(`${FOREX_VOLUME_JOB}:${symbol}:${at}`), type: FOREX_VOLUME_JOB,
        payload: { symbol, at }, availableAt: new Date(at), maxAttempts: 3,
      });
    }
    this.scheduledHour = at;
  }

  readonly jobHandler: JobHandler = {
    type: FOREX_VOLUME_JOB,
    handle: async job => {
      const { symbol, at } = job.payload;
      if (typeof symbol !== 'string' || !this.deps.symbols.includes(symbol) ||
          typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0 || at % HOUR !== 0 || at > this.deps.now()) return 'CANCELLED';
      try {
        await this.fill(symbol, at);
        return 'COMPLETED';
      } catch (error) {
        throw new RetryableJobError(error instanceof Error ? error.message : String(error));
      }
    },
  };

  private async fill(symbol: string, at: number) {
    const instrument = (await this.deps.instruments.findActive(FOREX_EXCHANGE, [symbol])).get(symbol);
    if (!instrument) throw new Error(`${symbol} is absent from the market catalog`);
    // Once a day include the last full month boundary, for late history and longer outages.
    const start = at - (at % DAY === 6 * HOUR ? 35 : 3) * DAY;
    const targets = (await this.deps.candles.volumeTargets(instrument.id, start, at))
      .filter(t => forexBarTraded(symbol, t.timeframe, t.openTime));
    if (!targets.length) return;

    const from = targets.reduce((earliest, t) => Math.min(earliest, t.openTime), at);
    const source = await this.deps.http.intraday(symbol, '1m', from, at - 1);
    const minutes = new Map(source.map(b => [b.time, b.volume ?? 0]));
    const daily = targets.some(t => usesDays(t.timeframe)) ? await this.deps.http.daily(symbol, from, at - 1) : [];
    const days = new Map(daily.map(b => [b.time, b.volume ?? 0]));
    const updates = new Map<Timeframe, VolumeRow[]>();
    let waiting = 0;
    for (const { timeframe, openTime, volume } of targets) {
      const end = nextBucketStart(openTime, timeframe, 0, UTC_OFFSET_MS);
      if (end > at) continue;
      let total = 0;
      if (usesDays(timeframe)) {
        for (let day = openTime; day < end; day += DAY) {
          if (!forexBarTraded(symbol, '1d', day)) continue;
          const value = days.get(day) || minuteSum(symbol, minutes, day, day + DAY);
          if (!value) { total = 0; break; }
          total += value;
        }
      } else total = minuteSum(symbol, minutes, openTime, end);
      if (!total) { waiting++; continue; }
      if (total === volume) continue;
      const rows = updates.get(timeframe) ?? [];
      rows.push({ openTime, volume: String(total) });
      updates.set(timeframe, rows);
    }
    const changed: Partial<Record<Timeframe, number>> = {};
    for (const [tf, rows] of updates) changed[tf] = await this.deps.candles.fillVolumes(instrument.id, tf, rows);
    this.deps.log?.('Forex volume backfill', { symbol, at: new Date(at).toISOString(), changed, waiting, latestMinute: source.at(-1)?.time });
  }
}
