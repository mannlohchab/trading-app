// MarketDataProvider for spot forex over FastForex. Candles come from the OHLC history (bid
// prices, no volume; Premium plan), paged 100 bars at a time. Tickers combine the live bid from
// the feed (stream or polled quotes) with today's and yesterday's daily bar for the change, high
// and low. FastForex days run 00:00–24:00 UTC, so candles are UTC-aligned.
import type { MarketDataProvider } from '../../application/ports';
import type { Timeframe } from '../../domain/market-options';
import { normalizeDecimal } from '../../domain/rules';
import type { Candle, Instrument, Ticker } from '../../domain/types';
import { aggregate, bucketStart, UTC_OFFSET_MS } from '../ist-time';
import { FASTFOREX_LISTINGS, FOREX_EXCHANGE, listingToInstrument, type FastForexListing } from './fastforex-catalog';
import { FastForexHistoryLimitError, OHLC_PAGE_LIMIT, type FastForexBar, type FastForexHttp, type FastForexInterval, type FastForexQuote } from './fastforex-http';

/** Most OHLC requests per candle load: 1,000 base bars. Each request counts against the monthly quota. */
const MAX_REQUESTS = 10;
const STATS_TTL_MS = 15 * 60_000;

/** FastForex serves 1-minute, hourly and daily bars; every other timeframe is built from those. */
const SOURCE: Record<Timeframe, { interval: FastForexInterval; ratio: number }> = {
  '1m': { interval: 'PT1M', ratio: 1 },
  '5m': { interval: 'PT1M', ratio: 5 },
  '15m': { interval: 'PT1M', ratio: 15 },
  '30m': { interval: 'PT1M', ratio: 30 },
  '1h': { interval: 'PT1H', ratio: 1 },
  '4h': { interval: 'PT1H', ratio: 4 },
  '1d': { interval: 'P1D', ratio: 1 },
  '1w': { interval: 'P1D', ratio: 6 },
  '1M': { interval: 'P1D', ratio: 26 },
};

/** Today's session so far (UTC day) and the previous day's close. */
export type DailyStats = { open: number; high: number; low: number; prevClose?: number };

/** Live prices for symbols: the feed's cache, filled from the stream or polled quotes. */
export interface FastForexPriceSource {
  prices(symbols: string[]): Promise<Map<string, FastForexQuote>>;
}

export const price = (value: number, precision: number) => normalizeDecimal(value.toFixed(precision));

/** A ticker from the live bid and the day's bar: change is measured from the previous day's close. */
export function makeTicker(listing: FastForexListing, quote: FastForexQuote, stats: DailyStats | undefined, time: number): Ticker | null {
  const last = quote.bid;
  if (!(last > 0) || !Number.isFinite(last)) return null;
  const p = listing.precision;
  const base = stats?.prevClose && stats.prevClose > 0 ? stats.prevClose : stats?.open && stats.open > 0 ? stats.open : last;
  const change = last - base;
  return {
    exchange: FOREX_EXCHANGE,
    symbol: listing.symbol,
    lastPrice: price(last, p),
    priceChange: price(change, p),
    priceChangePercent: normalizeDecimal(((change / base) * 100).toFixed(3)),
    openPrice: price(stats?.open ?? last, p),
    highPrice: price(Math.max(stats?.high ?? last, last), p),
    lowPrice: price(Math.min(stats?.low ?? last, last), p),
    // Spot forex has no exchange volume.
    volume: '0',
    quoteVolume: '0',
    bidPrice: price(quote.bid, p),
    askPrice: quote.ask > 0 ? price(quote.ask, p) : null,
    time,
  };
}

export class FastForexRestProvider implements MarketDataProvider {
  readonly exchange = FOREX_EXCHANGE;
  private readonly bySymbol: Map<string, FastForexListing>;
  private stats = new Map<string, { at: number; stats: DailyStats }>();
  private pendingStats = new Map<string, Promise<DailyStats | undefined>>();
  /** Set after construction: the feed needs the provider (seeds, stats) and the provider needs the feed (prices). */
  priceSource?: FastForexPriceSource;

  constructor(private readonly options: {
    http: FastForexHttp;
    listings?: FastForexListing[];
    now?: () => number;
    log?: (message: string, error?: unknown) => void;
  }) {
    this.bySymbol = new Map((options.listings ?? FASTFOREX_LISTINGS).map(l => [l.symbol, l]));
  }

  listing(symbol: string) { return this.bySymbol.get(symbol); }

  async fetchInstruments(): Promise<Instrument[]> {
    return [...this.bySymbol.values()].map(listingToInstrument);
  }

  async fetchTickers(symbols?: string[]): Promise<Ticker[]> {
    const wanted = (symbols ?? [...this.bySymbol.keys()]).filter(s => this.bySymbol.has(s));
    if (!wanted.length || !this.priceSource) return [];
    const [quotes] = await Promise.all([this.priceSource.prices(wanted), this.refreshStats(wanted)]);
    const now = this.now();
    return wanted.flatMap(symbol => {
      const q = quotes.get(symbol);
      const ticker = q ? makeTicker(this.bySymbol.get(symbol)!, q, this.cachedStats(symbol), now) : null;
      return ticker ? [ticker] : [];
    });
  }

  /** The day's stats as last fetched (possibly a few minutes old), without a request. */
  cachedStats(symbol: string): DailyStats | undefined {
    return this.stats.get(symbol)?.stats;
  }

  /** Fetches the daily stats that are missing or older than 15 minutes. Failures leave the old values. */
  async refreshStats(symbols: string[]): Promise<void> {
    const now = this.now();
    await Promise.all(symbols.filter(s => this.bySymbol.has(s)).map(symbol => {
      const cached = this.stats.get(symbol);
      // A new UTC day starts a new session: yesterday's stats no longer apply.
      if (cached && now - cached.at < STATS_TTL_MS && bucketStart(cached.at, '1d', 0, UTC_OFFSET_MS) === bucketStart(now, '1d', 0, UTC_OFFSET_MS)) return;
      let pending = this.pendingStats.get(symbol);
      if (!pending) {
        pending = this.loadStats(symbol)
          .catch(error => { this.options.log?.(`Daily stats for ${symbol} failed`, error instanceof Error ? error.message : error); return undefined; })
          .finally(() => this.pendingStats.delete(symbol));
        this.pendingStats.set(symbol, pending);
      }
      return pending;
    }));
  }

  private async loadStats(symbol: string): Promise<DailyStats | undefined> {
    const now = this.now();
    const bars = await this.options.http.ohlc(symbol, 'P1D', now, 2);
    const today = bucketStart(now, '1d', 0, UTC_OFFSET_MS);
    const current = bars.find(b => b.time >= today);
    const previous = [...bars].reverse().find(b => b.time < today);
    // Before the day's first bar (or on a weekend) the latest bar is the session.
    const session = current ?? previous;
    if (!session) return undefined;
    const stats: DailyStats = { open: session.open, high: session.high, low: session.low, prevClose: current ? previous?.close : undefined };
    this.stats.set(symbol, { at: now, stats });
    return stats;
  }

  async fetchCandles(symbol: string, timeframe: Timeframe, { limit, endTime }: { limit: number; endTime?: number }): Promise<Candle[]> {
    const listing = this.bySymbol.get(symbol);
    if (!listing) return [];
    const source = SOURCE[timeframe];
    const now = this.now();
    const end = Math.min(endTime ?? now, now);
    const needed = limit * source.ratio;
    let bars: FastForexBar[] = [];
    let cursor = end;
    for (let requests = 0; requests < MAX_REQUESTS && bars.length < needed; requests++) {
      const want = Math.min(OHLC_PAGE_LIMIT, needed - bars.length);
      let page: FastForexBar[];
      try {
        page = await this.options.http.ohlc(symbol, source.interval, cursor, want);
      } catch (error) {
        // Older than the plan keeps: serve what was fetched; no bars means no older history.
        if (error instanceof FastForexHistoryLimitError) break;
        throw error;
      }
      bars = [...page, ...bars];
      if (page.length < want) break; // no older history
      cursor = page[0]!.time - 1;
    }
    const p = listing.precision;
    const unique = [...new Map(bars.map(b => [b.time, b])).values()].sort((a, b) => a.time - b.time);
    const candles: Candle[] = unique
      .filter(b => b.time <= end && b.high >= b.low && b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close))
      .map(b => ({
        openTime: b.time, closeTime: b.time,
        open: price(b.open, p), high: price(b.high, p), low: price(b.low, p), close: price(b.close, p),
        volume: '0', quoteVolume: null, trades: null, isClosed: b.time < now,
      }));
    return aggregate(candles, timeframe, now, 0, UTC_OFFSET_MS).slice(-limit);
  }

  private now() { return (this.options.now ?? Date.now)(); }
}
