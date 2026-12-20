// Recurring EURUSD repair on the existing durable job queue. Stored live minutes repair recent
// gaps on every intraday timeframe without an upstream call; the daily pass retries EODHD after
// its delayed history arrives and replaces stored candles on every chart timeframe.
import { createHash } from 'node:crypto';
import type { Timeframe } from '../domain/market-options';
import type { Candle } from '../domain/types';
import { normalizeDecimal } from '../domain/rules';
import { forexOpen } from '../domain/trading-hours';
import { bucketStart, nextBucketStart, UTC_OFFSET_MS } from '../infrastructure/ist-time';
import type { CandleRepository, InstrumentRepository, MarketDataProvider } from './ports';
import { RetryableJobError, type JobHandler, type PostgresJobQueue } from '../../system/jobs';

export const FOREX_CANDLE_REPAIR_JOB = 'market.forex.repair';
const SYMBOL = 'EURUSD';
const MINUTE = 60_000;
const RECENT_INTERVAL = 15 * MINUTE;
/** Matches the live feed's stored-minute window, so a 4h candle can be rebuilt from those minutes. */
const RECENT_LOOKBACK = 3 * 24 * 60 * MINUTE;
const DAY = 86_400_000;
const DAILY_UTC_HOUR = 8;
const RECENT_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h'] as const;
const DAILY_TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'] as const;
const SIZE: Record<(typeof RECENT_TIMEFRAMES)[number], number> = { '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240 };

type Mode = 'recent' | 'daily';
type Log = (message: string, fields?: Record<string, unknown>) => void;

/** Stable UUID: a restarted scheduler cannot enqueue a completed slot again. */
function slotId(mode: Mode, at: number): string {
  const hex = createHash('sha256').update(`${FOREX_CANDLE_REPAIR_JOB}:${SYMBOL}:${mode}:${at}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function repairSlots(now: number) {
  return {
    recent: Math.floor(now / RECENT_INTERVAL) * RECENT_INTERVAL,
    daily: Math.floor((now - DAILY_UTC_HOUR * 3_600_000) / DAY) * DAY + DAILY_UTC_HOUR * 3_600_000,
  };
}

function openMinutes(start: number, size: number) {
  let n = 0;
  for (let i = 0; i < size; i++) if (forexOpen(start + i * MINUTE)) n++;
  return n;
}

/** Closed candles of `timeframe` that the stored minutes can honestly form. */
export function completeMinuteCandles(minutes: Candle[], timeframe: (typeof RECENT_TIMEFRAMES)[number], before: number): Candle[] {
  const size = SIZE[timeframe];
  const groups = new Map<number, Candle[]>();
  for (const minute of minutes) {
    const start = bucketStart(minute.openTime, timeframe, 0, UTC_OFFSET_MS);
    if (nextBucketStart(start, timeframe, 0, UTC_OFFSET_MS) > before) continue;
    const group = groups.get(start) ?? [];
    group.push(minute);
    groups.set(start, group);
  }
  const result: Candle[] = [];
  for (const [start, group] of groups) {
    group.sort((a, b) => a.openTime - b.openTime);
    const want = openMinutes(start, size);
    if (!want) continue;
    const enough = want <= 5 ? want : Math.ceil(want * 0.8);
    if (group.length < enough) continue;
    if (want <= 5 && group.some((bar, i) => bar.openTime !== start + i * MINUTE)) continue;
    result.push({
      openTime: start, closeTime: nextBucketStart(start, timeframe, 0, UTC_OFFSET_MS) - 1,
      open: group[0]!.open,
      high: group.reduce((a, b) => Number(a) > Number(b.high) ? a : b.high, group[0]!.high),
      low: group.reduce((a, b) => Number(a) < Number(b.low) ? a : b.low, group[0]!.low),
      close: group.at(-1)!.close,
      volume: normalizeDecimal(String(group.reduce((sum, bar) => sum + Number(bar.volume), 0))),
      quoteVolume: null, trades: null, isClosed: true,
    });
  }
  return result.sort((a, b) => a.openTime - b.openTime);
}

/** Only five distinct, consecutive real minutes can form a closed 5-minute candle. */
export function completeFiveMinuteCandles(minutes: Candle[], before: number): Candle[] {
  return completeMinuteCandles(minutes, '5m', before);
}

export class ForexCandleRepair {
  readonly jobHandler: JobHandler = {
    type: FOREX_CANDLE_REPAIR_JOB,
    handle: async job => {
      const mode = job.payload.mode, at = job.payload.at;
      if ((mode !== 'recent' && mode !== 'daily') || typeof at !== 'number' || !Number.isSafeInteger(at)) return 'CANCELLED';
      try {
        if (mode === 'recent') await this.repairRecent(at);
        else await this.repairDaily(at);
      } catch (error) {
        throw new RetryableJobError(error instanceof Error ? error.message : String(error));
      }
      return 'COMPLETED';
    },
  };

  constructor(private readonly deps: {
    provider: Pick<MarketDataProvider, 'fetchCandles'>;
    instruments: InstrumentRepository;
    candles: CandleRepository;
    queue: Pick<PostgresJobQueue, 'enqueueOnce'>;
    now?: () => number;
    log?: Log;
  }) {}

  async schedule() {
    const { recent, daily } = repairSlots((this.deps.now ?? Date.now)());
    for (const [mode, at] of [['recent', recent], ['daily', daily]] as const) {
      await this.deps.queue.enqueueOnce({
        id: slotId(mode, at), type: FOREX_CANDLE_REPAIR_JOB,
        payload: { mode, at }, availableAt: new Date(at), maxAttempts: 4,
      });
    }
  }

  private async instrumentId() {
    const instrument = (await this.deps.instruments.findActive('FOREX', [SYMBOL])).get(SYMBOL);
    if (!instrument) throw new Error(`${SYMBOL} is absent from the market catalog`);
    return instrument.id;
  }

  private async repairRecent(at: number) {
    const id = await this.instrumentId();
    const minutes = await this.deps.candles.range(id, '1m', { start: at - RECENT_LOOKBACK, end: at - 1 });
    const written: Record<string, number> = {};
    for (const timeframe of RECENT_TIMEFRAMES) {
      const complete = completeMinuteCandles(minutes, timeframe, at);
      written[timeframe] = complete.length;
      // Replace: a previously stored sampled or partial candle must not survive the rebuild.
      if (complete.length) await this.deps.candles.saveClosed(id, timeframe, complete, { replace: true });
    }
    this.deps.log?.('Recent EURUSD candle repair', { at: new Date(at).toISOString(), written });
  }

  private async repairDaily(at: number) {
    const id = await this.instrumentId();
    const corrected: Record<string, number> = {};
    const missing: Record<string, number> = {};
    for (const timeframe of DAILY_TIMEFRAMES) {
      const bars = await this.deps.provider.fetchCandles(SYMBOL, timeframe, { limit: 1000, endTime: at });
      const closed = bars.filter(bar => bar.isClosed && bar.closeTime < at);
      corrected[timeframe] = closed.length;
      if (closed.length) await this.deps.candles.saveClosed(id, timeframe, closed, { replace: true });
      missing[timeframe] = countMissing(closed, timeframe, at);
    }
    this.deps.log?.('Daily EURUSD candle repair', { at: new Date(at).toISOString(), corrected, missing });
  }
}

function countMissing(closed: Candle[], timeframe: Timeframe, at: number) {
  if (!closed.length) return 0;
  const present = new Set(closed.map(bar => bar.openTime));
  let missing = 0;
  for (let time = closed[0]!.openTime; time < (closed.at(-1)?.openTime ?? at); time = nextBucketStart(time, timeframe, 0, UTC_OFFSET_MS)) {
    if (timeframe === '1d' || timeframe === '1w' || timeframe === '1M' || forexOpen(time) || forexOpen(nextBucketStart(time, timeframe, 0, UTC_OFFSET_MS) - 1)) {
      if (!present.has(time)) missing++;
    }
  }
  return missing;
}
