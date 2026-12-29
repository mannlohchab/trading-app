// Closed EODHD minute bars in `market_candles`. The live feed writes a minute once the next one
// starts and reads the recent window back on startup, so a restart does not open a hole between
// EODHD's lagged REST history and the ticks that arrive after the process is up again.
import type { CandleRepository, InstrumentRepository } from '../../application/ports';
import { isValidCandle } from '../../domain/rules';
import type { Candle } from '../../domain/types';
import { price } from '../forex-ticker';
import { EODHD_LISTINGS, FOREX_EXCHANGE, type EodhdListing } from './eodhd-catalog';
import type { EodhdBar } from './eodhd-http';
import { EODHD_KEEP_MINUTES, type EodhdMinuteLog } from './eodhd-live-feed';

const MINUTE = 60_000;
/** Minutes held when the catalog does not have symbol ids yet, so the first few closes are not dropped. */
const MAX_UNSAVED = 500;

export class EodhdMinuteStore implements EodhdMinuteLog {
  private readonly bySymbol: Map<string, EodhdListing>;
  private readonly ids = new Map<string, string>();
  private readonly unsaved = new Map<string, EodhdBar>();
  private lookup: Promise<void> | null = null;
  private flushChain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: {
    candles: CandleRepository;
    instruments: InstrumentRepository;
    listings?: EodhdListing[];
    keepMinutes?: number;
    log?: (message: string, error?: unknown) => void;
  }) {
    this.bySymbol = new Map((deps.listings ?? EODHD_LISTINGS).map(l => [l.symbol, l]));
  }

  /** Stored minutes in the retention window, oldest first. Throws while no forex instrument is synced yet. */
  async load(symbol: string): Promise<EodhdBar[]> {
    const id = await this.symbolId(symbol);
    if (!id) {
      if (this.ids.size === 0) throw new Error('Forex instruments are not in the catalog yet');
      return [];
    }
    const end = Date.now();
    const start = end - (this.deps.keepMinutes ?? EODHD_KEEP_MINUTES) * MINUTE;
    const candles = await this.deps.candles.range(id, '1m', { start, end });
    return candles.map(toBar);
  }

  /** Recorded minutes for a history window; REST uses these only for missing timestamps. */
  async range(symbol: string, from: number, to: number): Promise<EodhdBar[]> {
    const id = await this.symbolId(symbol);
    if (!id) return [];
    const candles = await this.deps.candles.range(id, '1m', { start: from, end: to });
    return candles.map(toBar);
  }

  /** Volume per UTC day: the stored daily candle's, or its stored minutes added up. */
  async dailyVolumes(symbol: string, from: number, to: number): Promise<Map<number, number>> {
    const id = await this.symbolId(symbol);
    if (!id) return new Map();
    const [days, summed] = await Promise.all([
      this.deps.candles.range(id, '1d', { start: from, end: to }),
      this.deps.candles.minuteVolumeByDay(id, { start: from, end: to }),
    ]);
    for (const day of days) if (Number(day.volume) > 0) summed.set(day.openTime, Number(day.volume));
    return summed;
  }

  /** Inserts one closed minute. A minute that arrives before its symbol id exists is written on a later save. */
  async save(symbol: string, bar: EodhdBar): Promise<void> {
    this.unsaved.set(`${symbol}:${bar.time}`, bar);
    while (this.unsaved.size > MAX_UNSAVED) {
      const oldest = this.unsaved.keys().next().value;
      if (oldest === undefined) break;
      this.unsaved.delete(oldest);
    }
    await this.flush();
  }

  private flush(): Promise<void> {
    const run = this.flushChain.then(() => this.drain());
    this.flushChain = run.catch(() => {});
    return run;
  }

  private async drain() {
    const blocked: [string, EodhdBar][] = [];
    while (this.unsaved.size) {
      const next = this.unsaved.entries().next().value as [string, EodhdBar] | undefined;
      if (!next) break;
      const [key, bar] = next;
      this.unsaved.delete(key);
      const symbol = key.slice(0, key.lastIndexOf(':'));
      const listing = this.bySymbol.get(symbol);
      if (!listing) continue;
      const id = await this.symbolId(symbol);
      if (!id) {
        blocked.push([key, bar]);
        if (this.ids.size === 0) break; // the catalog is not synced yet; nothing else can be written either
        continue;
      }
      const candle = toCandle(listing, bar);
      if (!isValidCandle(candle)) {
        this.deps.log?.(`Skipping an invalid ${symbol} minute at ${bar.time}`);
        continue;
      }
      try {
        // A restart splits a minute in two: the stopping process stored its part, this adds the rest.
        await this.deps.candles.saveClosed(id, '1m', [candle], { merge: true });
      } catch (error) {
        this.unsaved.set(key, bar);
        for (const [blockedKey, blockedBar] of blocked) if (!this.unsaved.has(blockedKey)) this.unsaved.set(blockedKey, blockedBar);
        throw error;
      }
    }
    for (const [key, bar] of blocked) if (!this.unsaved.has(key)) this.unsaved.set(key, bar);
  }

  private async symbolId(symbol: string): Promise<string | undefined> {
    const cached = this.ids.get(symbol);
    if (cached) return cached;
    await this.refreshIds();
    return this.ids.get(symbol);
  }

  /** Looks the listings up again until every pair has an id. An empty catalog is not cached. */
  private refreshIds(): Promise<void> {
    if (this.ids.size >= this.bySymbol.size) return Promise.resolve();
    this.lookup ??= this.deps.instruments.findActive(FOREX_EXCHANGE, [...this.bySymbol.keys()])
      .then(found => { for (const [symbol, instrument] of found) if (this.bySymbol.has(symbol)) this.ids.set(symbol, instrument.id); })
      .finally(() => { this.lookup = null; });
    return this.lookup;
  }
}

/** `trades` holds how many prices the stream delivered in the minute; `volume` is the scaled count. */
const toBar = (c: Candle): EodhdBar => ({
  time: c.openTime, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close),
  volume: Number(c.volume), ...(c.trades ? { ticks: c.trades } : {}),
});

function toCandle(listing: EodhdListing, bar: EodhdBar): Candle {
  const p = listing.precision;
  return {
    openTime: bar.time,
    closeTime: bar.time + MINUTE - 1,
    open: price(bar.open, p), high: price(bar.high, p), low: price(bar.low, p), close: price(bar.close, p),
    volume: String(bar.volume ?? 0), quoteVolume: null, trades: bar.ticks ?? null, isClosed: true,
  };
}
