// Recurring EURUSD repair on the existing durable job queue. Stored live minutes repair recent
// gaps without an upstream call; the daily pass retries EODHD after its delayed history arrives.
import { createHash } from 'node:crypto';
import type { Candle } from '../domain/types';
import { normalizeDecimal } from '../domain/rules';
import { forexOpen } from '../domain/trading-hours';
import type { CandleRepository, InstrumentRepository, MarketDataProvider } from './ports';
import { RetryableJobError, type JobHandler, type PostgresJobQueue } from '../../system/jobs';

export const FOREX_CANDLE_REPAIR_JOB = 'market.forex.repair';
const SYMBOL = 'EURUSD';
const MINUTE = 60_000;
const FIVE = 5 * MINUTE;
const RECENT_INTERVAL = 15 * MINUTE;
const RECENT_LOOKBACK = 3 * 60 * MINUTE;
const DAY = 86_400_000;
const DAILY_UTC_HOUR = 8;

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

/** Only five distinct, consecutive real minutes can form a closed 5-minute candle. */
export function completeFiveMinuteCandles(minutes: Candle[], before: number): Candle[] {
  const groups = new Map<number, Candle[]>();
  for (const minute of minutes) {
    const start = Math.floor(minute.openTime / FIVE) * FIVE;
    if (start + FIVE > before) continue;
    const group = groups.get(start) ?? [];
    group.push(minute);
    groups.set(start, group);
  }
  const result: Candle[] = [];
  for (const [start, group] of groups) {
    group.sort((a, b) => a.openTime - b.openTime);
    if (group.length !== 5 || group.some((bar, i) => bar.openTime !== start + i * MINUTE) || !forexOpen(start)) continue;
    result.push({
      openTime: start, closeTime: start + FIVE - 1,
      open: group[0]!.open, high: group.reduce((a, b) => Number(a) > Number(b.high) ? a : b.high, group[0]!.high),
      low: group.reduce((a, b) => Number(a) < Number(b.low) ? a : b.low, group[0]!.low),
      close: group[4]!.close,
      volume: normalizeDecimal(String(group.reduce((sum, bar) => sum + Number(bar.volume), 0))),
      quoteVolume: null, trades: null, isClosed: true,
    });
  }
  return result.sort((a, b) => a.openTime - b.openTime);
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
    const complete = completeFiveMinuteCandles(minutes, at);
    if (complete.length) await this.deps.candles.saveClosed(id, '5m', complete);
    this.deps.log?.('Recent EURUSD candle repair', { at: new Date(at).toISOString(), complete: complete.length });
  }

  private async repairDaily(at: number) {
    const id = await this.instrumentId();
    const bars = await this.deps.provider.fetchCandles(SYMBOL, '5m', { limit: 1000, endTime: at });
    const closed = bars.filter(bar => bar.isClosed && bar.closeTime < at);
    if (closed.length) await this.deps.candles.saveClosed(id, '5m', closed, { replace: true });
    const present = new Set(closed.map(bar => bar.openTime));
    let missing = 0;
    for (let time = closed[0]?.openTime ?? at; time < (closed.at(-1)?.openTime ?? at); time += FIVE) {
      if (forexOpen(time) && !present.has(time)) missing++;
    }
    this.deps.log?.('Daily EURUSD candle repair', { at: new Date(at).toISOString(), corrected: closed.length, missing });
  }
}
