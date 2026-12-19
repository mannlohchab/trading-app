// MarketDataProvider for spot forex over EODHD. Candles come from its intraday bars (1m, 1h)
// and daily bars, with the other timeframes built from those. EODHD's REST history runs behind
// (1-minute bars end at the previous UTC day, hourly ones a few hours back, daily
// ones yesterday), so the recent end is filled from minute bars the live feed recorded, including
// minutes reloaded after a restart. Today's daily bar comes from the delayed quote. Tickers combine
// the streamed bid with the day's open, high, low and previous close from that quote.
// Days run 00:00–24:00 UTC.
import type { MarketDataProvider } from '../../application/ports';
import type { Timeframe } from '../../domain/market-options';
import type { Candle, Instrument, Ticker } from '../../domain/types';
import { makeTicker, price, type DailyStats, type ForexQuote } from '../forex-ticker';
import { aggregate, bucketStart, UTC_OFFSET_MS } from '../ist-time';
import { EODHD_LISTINGS, FOREX_EXCHANGE, listingToInstrument, type EodhdListing } from './eodhd-catalog';
import { forexOpen } from '../../domain/trading-hours';
import { INTERVAL_MS, MAX_RANGE_MS, type EodhdBar, type EodhdHttp, type EodhdInterval, type EodhdQuote } from './eodhd-http';

const DAY = 86_400_000;
/** Most intraday requests per candle load (each costs 5 API calls). */
const MAX_REQUESTS = 4;
const STATS_TTL_MS = 15 * 60_000;
/** How far behind EODHD's REST bars can be, plus a weekend, so a window still reaches real bars. */
const LAG_MS = 3 * DAY;
/** Forex trades about five days in seven: windows are widened by this much to hold enough bars. */
const SPREAD = 1.6;

/** The intervals EODHD serves; `ratio` is how many source bars make one bar of the timeframe.
 * EODHD's native 5m forex OHLC can diverge sharply from its complete 1m history, so derive 5m from 1m. */
const SOURCE: Record<Timeframe, { interval: EodhdInterval | 'd'; ratio: number }> = {
  '1m': { interval: '1m', ratio: 1 },
  '5m': { interval: '1m', ratio: 5 },
  '15m': { interval: '5m', ratio: 3 },
  '30m': { interval: '5m', ratio: 6 },
  '1h': { interval: '1h', ratio: 1 },
  '4h': { interval: '1h', ratio: 4 },
  '1d': { interval: 'd', ratio: 1 },
  '1w': { interval: 'd', ratio: 7 },
  '1M': { interval: 'd', ratio: 31 },
};

/** What the live feed gives the provider: streamed prices and the minute bars it recorded. */
export interface EodhdLiveSource {
  /** Latest streamed bid/ask for the symbols that have one (starts the stream if it is not running). */
  prices(symbols: string[]): Map<string, ForexQuote>;
  /** Recorded one-minute bars (bid) with a start in `[from, to]`, oldest first. */
  minuteBars(symbol: string, from: number, to: number): EodhdBar[];
}

export class EodhdRestProvider implements MarketDataProvider {
  readonly exchange = FOREX_EXCHANGE;
  readonly refreshClosedTimeframes = ['5m'] as const;
  private readonly bySymbol: Map<string, EodhdListing>;
  private stats = new Map<string, { at: number; quote: EodhdQuote }>();
  private pendingStats = new Map<string, Promise<void>>();
  /** Set after construction: the feed needs the provider (seeds, stats) and the provider needs the feed. */
  live?: EodhdLiveSource;
  /** Closed minutes recorded from EODHD's live feed, used only where REST omitted a minute. */
  minuteHistory?: (symbol: string, from: number, to: number) => Promise<EodhdBar[]>;

  constructor(private readonly options: {
    http: EodhdHttp;
    listings?: EodhdListing[];
    now?: () => number;
    log?: (message: string, error?: unknown) => void;
  }) {
    this.bySymbol = new Map((options.listings ?? EODHD_LISTINGS).map(l => [l.symbol, l]));
  }

  listing(symbol: string) { return this.bySymbol.get(symbol); }

  async fetchInstruments(): Promise<Instrument[]> {
    return [...this.bySymbol.values()].map(listingToInstrument);
  }

  async fetchTickers(symbols?: string[]): Promise<Ticker[]> {
    const wanted = (symbols ?? [...this.bySymbol.keys()]).filter(s => this.bySymbol.has(s));
    if (!wanted.length) return [];
    const live = this.live?.prices(wanted) ?? new Map<string, ForexQuote>();
    await this.refreshStats(wanted);
    const now = this.now();
    return wanted.flatMap(symbol => {
      // Before the stream's first price (or while the market is shut) the delayed quote stands in.
      const delayed = this.stats.get(symbol)?.quote;
      const quote = live.get(symbol) ?? (delayed ? { bid: delayed.close, ask: delayed.close, time: delayed.time } : undefined);
      const ticker = quote ? makeTicker(this.bySymbol.get(symbol)!, quote, this.cachedStats(symbol), now) : null;
      return ticker ? [ticker] : [];
    });
  }

  /** The day's stats as last fetched (possibly a few minutes old), without a request. */
  cachedStats(symbol: string): DailyStats | undefined {
    const q = this.stats.get(symbol)?.quote;
    return q ? { open: q.open, high: q.high, low: q.low, prevClose: q.prevClose } : undefined;
  }

  /** Fetches, in one request, the daily stats that are missing or older than 15 minutes. Failures keep the old values. */
  async refreshStats(symbols: string[]): Promise<void> {
    const now = this.now();
    const today = bucketStart(now, '1d', 0, UTC_OFFSET_MS);
    const stale = symbols.filter(s => {
      if (!this.bySymbol.has(s) || this.pendingStats.has(s)) return false;
      const cached = this.stats.get(s);
      // A new UTC day starts a new session: yesterday's stats no longer apply.
      return !cached || now - cached.at >= STATS_TTL_MS || bucketStart(cached.at, '1d', 0, UTC_OFFSET_MS) !== today;
    });
    if (stale.length) {
      const pending = this.options.http.quotes(stale)
        .then(quotes => { for (const [symbol, quote] of quotes) if (this.bySymbol.has(symbol)) this.stats.set(symbol, { at: now, quote }); })
        .catch(error => this.options.log?.(`Daily stats for ${stale.join(', ')} failed`, error instanceof Error ? error.message : error))
        .finally(() => { for (const s of stale) this.pendingStats.delete(s); });
      for (const s of stale) this.pendingStats.set(s, pending);
    }
    await Promise.all(symbols.map(s => this.pendingStats.get(s)));
  }

  async fetchCandles(symbol: string, timeframe: Timeframe, { limit, endTime }: { limit: number; endTime?: number }): Promise<Candle[]> {
    const listing = this.bySymbol.get(symbol);
    if (!listing) return [];
    const source = SOURCE[timeframe];
    const now = this.now();
    const end = Math.min(endTime ?? now, now);
    // Leave room for a truncated first 5m bucket when the minute page is clipped to `needed` rows.
    const needed = limit * source.ratio + (timeframe === '5m' ? 4 : 0);
    const bars = source.interval === 'd'
      ? await this.dailyBars(symbol, needed, end, now)
      : await this.intradayBars(symbol, source.interval, needed, end);
    if (timeframe === '5m' && this.minuteHistory && bars.length) {
      try {
        // Keep the supplement within the live feed's three-day recording window. REST wins
        // wherever it has a minute; the store supplies only timestamps the provider omitted.
        const stored = await this.minuteHistory(symbol, Math.max(bars[0]!.time, now - LAG_MS), end);
        const present = new Set(bars.map(b => b.time));
        bars.push(...stored.filter(b => !present.has(b.time)));
      } catch (error) {
        this.options.log?.(`Recorded minutes for ${symbol} could not be read`, error);
      }
    }
    const p = listing.precision;
    const valid = bars.filter(b => b.time <= end && b.high >= b.low && b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close));
    // An incomplete historical minute group is a gap, not a finished 5m candle. The current
    // forming bucket is allowed to be partial; the recorded minute wins over a stale REST copy.
    const sourceBars = timeframe === '5m' ? completeFiveMinuteGroups(dedupe(valid), now) : valid;
    const candles: Candle[] = sourceBars
      .map(b => ({
        openTime: b.time, closeTime: b.time,
        open: price(b.open, p), high: price(b.high, p), low: price(b.low, p), close: price(b.close, p),
        volume: '0', quoteVolume: null, trades: null, isClosed: b.time < now,
      }));
    return aggregate(candles, timeframe, now, 0, UTC_OFFSET_MS).slice(-limit);
  }

  /** Source bars ending at `end`, paged backwards, then the recorded minute bars after the last of them. */
  private async intradayBars(symbol: string, interval: EodhdInterval, needed: number, end: number): Promise<EodhdBar[]> {
    const step = INTERVAL_MS[interval];
    let bars: EodhdBar[] = [];
    let cursor = end;
    for (let requests = 0; requests < MAX_REQUESTS && bars.length < needed; requests++) {
      const window = Math.min(MAX_RANGE_MS[interval], Math.ceil((needed - bars.length) * step * SPREAD) + LAG_MS);
      const from = cursor - window;
      // Bars from while the market was shut are stray weekend quotes, not trading.
      const page = (await this.options.http.intraday(symbol, interval, from, cursor)).filter(b => b.time <= cursor && forexOpen(b.time));
      if (!page.length) break; // no older history
      bars = [...page, ...bars];
      cursor = from - 1;
    }
    bars = dedupe(bars).slice(-needed);
    // Minutes from the last REST bar forward. One that falls inside that bar is aggregated with it,
    // so ticks recorded while EODHD's final bar was still stale update its high, low and close.
    // Minutes after it extend the series. A stretch nobody recorded stays missing.
    const from = bars.at(-1)?.time ?? -Infinity;
    const tail = this.live?.minuteBars(symbol, from, end) ?? [];
    return [...bars, ...tail];
  }

  /** Daily bars ending at `end`, plus today's bar from the delayed quote and the live price. */
  private async dailyBars(symbol: string, needed: number, end: number, now: number): Promise<EodhdBar[]> {
    const from = end - (Math.ceil(needed * 1.05) + 7) * DAY;
    const bars = dedupe(await this.options.http.daily(symbol, from, end));
    const today = bucketStart(now, '1d', 0, UTC_OFFSET_MS);
    if (end < today || (bars.at(-1)?.time ?? -Infinity) >= today) return bars;
    await this.refreshStats([symbol]);
    const quote = this.stats.get(symbol)?.quote;
    // On a weekend the quote is still Friday's session: there is no bar for today.
    if (!quote || quote.time < today) return bars;
    const live = this.live?.prices([symbol]).get(symbol);
    const close = live && live.time >= quote.time ? live.bid : quote.close;
    return [...bars, { time: today, open: quote.open, high: Math.max(quote.high, close), low: Math.min(quote.low, close), close }];
  }

  private now() { return (this.options.now ?? Date.now)(); }
}

const dedupe = (bars: EodhdBar[]) => [...new Map(bars.map(b => [b.time, b])).values()].sort((a, b) => a.time - b.time);

function completeFiveMinuteGroups(bars: EodhdBar[], now: number): EodhdBar[] {
  const counts = new Map<number, number>();
  for (const bar of bars) {
    const start = bucketStart(bar.time, '5m', 0, UTC_OFFSET_MS);
    counts.set(start, (counts.get(start) ?? 0) + 1);
  }
  const forming = bucketStart(now, '5m', 0, UTC_OFFSET_MS);
  return bars.filter(bar => {
    const start = bucketStart(bar.time, '5m', 0, UTC_OFFSET_MS);
    return start === forming || counts.get(start) === 5;
  });
}
