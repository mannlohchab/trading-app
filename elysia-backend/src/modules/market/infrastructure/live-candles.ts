// Builds live candles from a stream of prices, for sources that stream prices but not bars
// (TrueData ticks, FastForex and EODHD quotes). Each candle topic gets a forming bar; a bar is emitted as
// closed when the first price of the next bucket arrives, but only if it was seen from its start.
import type { Timeframe } from '../domain/market-options';
import { normalizeDecimal } from '../domain/rules';
import type { Candle, Decimal, Topic } from '../domain/types';

type CandleTopic = Topic & { kind: 'candles' };
type BarState = { candle: Candle; lastVolume: number | null; partial: boolean };

export type LiveCandleOptions = {
  /** Start of the bucket containing `ms`, and of the next one. */
  bucketStart: (ms: number, timeframe: Timeframe) => number;
  nextBucketStart: (ms: number, timeframe: Timeframe) => number;
  /** Latest REST candle for a symbol and timeframe, so the first live bar starts from the real open. */
  seed?: (symbol: string, timeframe: Timeframe) => Promise<Candle | null>;
  emit: (topic: CandleTopic, candle: Candle) => void;
  log?: (message: string, error?: unknown) => void;
};

export class LiveCandleBuilder {
  private bars = new Map<string, BarState>();
  private seeds = new Map<string, Candle | null>(); // null: requested, not answered yet

  constructor(private readonly options: LiveCandleOptions) {}

  /** The candle topics now wanted: drops bars nobody wants and seeds the new ones. */
  want(topics: Topic[]) {
    const candleTopics = topics.filter((t): t is CandleTopic => t.kind === 'candles');
    const wanted = new Set(candleTopics.map(key));
    for (const k of this.bars.keys()) if (!wanted.has(k)) this.bars.delete(k);
    for (const k of this.seeds.keys()) if (!wanted.has(k)) this.seeds.delete(k);
    const seed = this.options.seed;
    if (!seed) return;
    for (const t of candleTopics) {
      const k = key(t);
      if (this.seeds.has(k) || this.bars.get(k)?.partial === false) continue;
      this.seeds.set(k, null);
      seed(t.symbol, t.timeframe).then(candle => {
        if (!candle || !this.seeds.has(k)) return;
        this.seeds.set(k, candle);
        const bar = this.bars.get(k);
        if (bar?.partial && bar.candle.openTime === candle.openTime) {
          const c = bar.candle;
          bar.candle = {
            ...c, open: candle.open,
            high: Number(candle.high) > Number(c.high) ? candle.high : c.high,
            low: Number(candle.low) < Number(c.low) ? candle.low : c.low,
            volume: Number(candle.volume) > Number(c.volume) ? candle.volume : c.volume,
          };
          bar.partial = false;
        }
      }).catch(error => this.options.log?.(`Seeding the live ${k} candle failed`, error));
    }
  }

  /**
   * One price for `topic` at `at` (Unix ms). `dayVolume` is the session's running total where the
   * source has one; each bar gets the increase since the previous price. `quiet` skips emitting the
   * forming bar (a bar that closes is still emitted), for sources that coalesce bursts of prices
   * and emit `forming()` on their own schedule.
   */
  update(topic: CandleTopic, price: Decimal, at: number, dayVolume?: number, options?: { quiet?: boolean }) {
    const k = key(topic);
    const { bucketStart, nextBucketStart } = this.options;
    const openTime = bucketStart(at, topic.timeframe);
    let bar = this.bars.get(k);
    if (bar && bar.candle.openTime > openTime) return; // a late price for a bar already passed
    if (!bar || bar.candle.openTime !== openTime) {
      if (bar && !bar.partial) this.options.emit(topic, { ...bar.candle, isClosed: true });
      const seed = this.seeds.get(k);
      const seeded = seed && seed.openTime === openTime ? seed : null;
      bar = {
        candle: seeded
          ? { ...seeded, isClosed: false }
          : { openTime, closeTime: nextBucketStart(at, topic.timeframe) - 1, open: price, high: price, low: price, close: price, volume: '0', quoteVolume: null, trades: null, isClosed: false },
        // The price that opens the bar traded since the previous one, so its volume belongs here.
        lastVolume: seeded ? null : bar?.lastVolume ?? null,
        // A bar not seen from its start (the first one after subscribing) is never stored as closed.
        partial: !seeded && !bar,
      };
      this.bars.set(k, bar);
    }
    const c = bar.candle;
    if (Number(price) > Number(c.high)) c.high = price;
    if (Number(price) < Number(c.low)) c.low = price;
    c.close = price;
    if (dayVolume !== undefined) {
      // A running total resets each session.
      const delta = bar.lastVolume === null ? 0 : dayVolume >= bar.lastVolume ? dayVolume - bar.lastVolume : dayVolume;
      c.volume = normalizeDecimal(String(Number(c.volume) + delta));
      bar.lastVolume = dayVolume;
    }
    if (!options?.quiet) this.options.emit(topic, { ...c });
  }

  /** A copy of the bar now forming for `topic`, if a price has arrived for it. */
  forming(topic: CandleTopic): Candle | undefined {
    const bar = this.bars.get(key(topic));
    return bar ? { ...bar.candle } : undefined;
  }
}

const key = (t: CandleTopic) => `${t.symbol}:${t.timeframe}`;
