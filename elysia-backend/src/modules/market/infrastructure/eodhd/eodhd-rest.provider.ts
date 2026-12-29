// MarketDataProvider for spot forex over EODHD. Intraday candles come from its 1-minute bars,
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
import { forexBarTraded, lastTraded, marketOpen } from '../../domain/trading-hours';
import { INTERVAL_MS, MAX_RANGE_MS, type EodhdBar, type EodhdHttp, type EodhdInterval, type EodhdQuote } from './eodhd-http';
import { withoutSpikes } from './eodhd-spikes';
import { EodhdVolumeScale } from './eodhd-volume';

const DAY = 86_400_000;
/** Most intraday requests per candle load (each costs 5 API calls). */
const MAX_REQUESTS = 4;
const STATS_TTL_MS = 15 * 60_000;
/** How far behind EODHD's REST bars can be, plus a weekend, so a window still reaches real bars. */
const LAG_MS = 3 * DAY;
/** How far back recorded minutes are read to check EODHD's history for false prices. */
const RECORDED_MS = 14 * DAY;
/** Forex trades about five days in seven: windows are widened by this much to hold enough bars. */
const SPREAD = 1.6;
const HOUR = 3_600_000;
/** EODHD's REST history only grows about once a day (the live feed fills the recent end), so a page
 * of bars is reused for a while: a chart of hourly candles reads 18,000 minutes, several seconds. */
const PAGE_TTL_MS = 10 * 60_000;
const PAGE_CACHE_MAX = 16;

/** The intervals EODHD serves; `ratio` is how many source bars make one bar of the timeframe.
 * EODHD's own 5m and 1h forex bars are sampled, not built from every price: on EURUSD over a
 * week, 58% of its 5m bars and 10% of its 1h bars have no wicks, and each opens on average 0.8
 * and 1.4 pips from the previous close (0.1 pip when built from its 1m bars), so charts look
 * broken. Every intraday timeframe is therefore built from 1m. 4h UTC buckets that cross the
 * Friday close keep only the minutes the market was open. */
const SOURCE: Record<Timeframe, { interval: EodhdInterval | 'd'; ratio: number }> = {
  '1m': { interval: '1m', ratio: 1 },
  '5m': { interval: '1m', ratio: 5 },
  '15m': { interval: '1m', ratio: 15 },
  '30m': { interval: '1m', ratio: 30 },
  '1h': { interval: '1m', ratio: 60 },
  '4h': { interval: '1m', ratio: 240 },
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
  /** Built from minutes: stored candles from the old sampled bars are corrected as history loads. */
  readonly refreshClosedTimeframes = ['5m', '15m', '30m', '1h', '4h'] as const;
  /** Bars stored before volume was kept hold 0; history fills it in as it loads. */
  readonly fillsStoredVolume = true;
  readonly volumeScale: EodhdVolumeScale;
  private readonly bySymbol: Map<string, EodhdListing>;
  private stats = new Map<string, { at: number; quote: EodhdQuote }>();
  private pendingStats = new Map<string, Promise<void>>();
  private pages = new Map<string, { at: number; bars: Promise<EodhdBar[]> }>();
  /** Set after construction: the feed needs the provider (seeds, stats) and the provider needs the feed. */
  live?: EodhdLiveSource;
  /** Closed minutes recorded from EODHD's live feed, used only where REST omitted a minute. */
  minuteHistory?: (symbol: string, from: number, to: number) => Promise<EodhdBar[]>;

  /** Volume per UTC day from stored candles: EODHD's daily bars carry none for several pairs. */
  dailyVolumes?: (symbol: string, from: number, to: number) => Promise<Map<number, number>>;

  constructor(private readonly options: {
    http: EodhdHttp;
    listings?: EodhdListing[];
    volumeScale?: EodhdVolumeScale;
    now?: () => number;
    log?: (message: string, error?: unknown) => void;
  }) {
    this.volumeScale = options.volumeScale ?? new EodhdVolumeScale();
    this.bySymbol = new Map((options.listings ?? EODHD_LISTINGS).map(l => [l.symbol, l]));
  }

  listing(symbol: string) { return this.bySymbol.get(symbol); }

  /** The catalog is fixed in code, so a pair added by a release can be told apart from a stale one. */
  fixedSymbols() { return [...this.bySymbol.keys()]; }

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
        .then(async quotes => {
          for (const [symbol, quote] of quotes) if (this.bySymbol.has(symbol)) this.stats.set(symbol, { at: now, quote });
          for (const symbol of stale.filter(s => !quotes.has(s))) {
            const quote = await this.quoteFromHistory(symbol, now);
            if (quote) this.stats.set(symbol, { at: now, quote });
          }
        })
        .catch(error => this.options.log?.(`Daily stats for ${stale.join(', ')} failed`, error instanceof Error ? error.message : error))
        .finally(() => { for (const s of stale) this.pendingStats.delete(s); });
      for (const s of stale) this.pendingStats.set(s, pending);
    }
    await Promise.all(symbols.map(s => this.pendingStats.get(s)));
  }

  /**
   * Day stats for a pair the delayed quote has no prices for (gold answers "NA"): the previous
   * close from daily bars, today's open, high, low and close from 1-minute bars.
   */
  private async quoteFromHistory(symbol: string, now: number): Promise<EodhdQuote | undefined> {
    const today = bucketStart(now, '1d', 0, UTC_OFFSET_MS);
    const previous = (await this.options.http.daily(symbol, today - 10 * DAY, now))
      .filter(b => b.time < today && forexBarTraded(symbol, '1d', b.time))
      .at(-1);
    if (!previous) return undefined;
    const minutes = dedupe((await this.intradayBars(symbol, '1m', Math.ceil((now - today) / 60_000) + 1, now)).filter(b => b.time >= today));
    const first = minutes[0], last = minutes.at(-1);
    // Nothing traded yet today: the time stays on the previous day, so no bar is made for today.
    if (!first || !last) return { time: previous.time, open: previous.close, high: previous.close, low: previous.close, close: previous.close, prevClose: previous.close };
    return {
      time: last.time,
      open: first.open,
      high: Math.max(...minutes.map(b => b.high)),
      low: Math.min(...minutes.map(b => b.low)),
      close: last.close,
      prevClose: previous.close,
    };
  }

  async fetchCandles(symbol: string, timeframe: Timeframe, { limit, endTime }: { limit: number; endTime?: number }): Promise<Candle[]> {
    const listing = this.bySymbol.get(symbol);
    if (!listing) return [];
    const source = SOURCE[timeframe];
    const now = this.now();
    const end = Math.min(endTime ?? now, now);
    const fromMinutes = source.interval === '1m';
    const aggregated = fromMinutes && source.ratio > 1;
    // Leave room for a truncated first bucket when the minute page is clipped to `needed` rows.
    const needed = limit * source.ratio + (aggregated ? source.ratio - 1 : 0);
    const bars = source.interval === 'd'
      ? await this.dailyBars(symbol, needed, end, now)
      : await this.intradayBars(symbol, source.interval, needed, end);
    const validBar = (b: EodhdBar) => b.time <= end && b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close);
    const valid = bars.filter(validBar);
    let stored: EodhdBar[] = [];
    if (fromMinutes && this.minuteHistory) {
      // Anchor the bounded read to the replay clock. An empty or short REST page
      // can leave only a few live minutes, well after the first requested bar.
      const anchor = lastTraded(symbol, end);
      const first = valid.length >= needed
        ? valid[0]!.time
        : anchor - Math.ceil(needed * INTERVAL_MS['1m'] * SPREAD) - LAG_MS;
      const from = Math.max(0, first, anchor - RECORDED_MS);
      try {
        const recorded = await this.minuteHistory(symbol, from, end);
        stored = recorded.filter(b => b.time >= from && validBar(b) && marketOpen(symbol, b.time));
        this.volumeScale.learn(symbol, valid, stored);
        const present = new Set(valid.map(b => b.time));
        for (const bar of stored) if (!present.has(bar.time)) valid.push(bar);
      } catch (error) {
        this.options.log?.(`Recorded minutes for ${symbol} could not be read`, error);
      }
    }
    const p = listing.precision;
    const unique = fromMinutes ? withoutSpikes(dedupe(valid), stored) : dedupe(valid);
    // A minute group with too few minutes is a gap, not a finished candle. The current forming
    // bucket is allowed to be partial; the recorded minute wins over a stale REST copy.
    const sourceBars = aggregated ? completeMinuteGroups(symbol, unique, timeframe, source.ratio, now) : unique;
    const candles: Candle[] = sourceBars
      .map(b => ({
        openTime: b.time, closeTime: b.time,
        open: price(b.open, p), high: price(b.high, p), low: price(b.low, p), close: price(b.close, p),
        volume: String(this.volumeScale.volume(symbol, b)), quoteVolume: null,
        // Marks a minute whose volume is our estimate, so EODHD's own figure can replace it later.
        trades: timeframe === '1m' ? b.ticks ?? null : null, isClosed: b.time < now,
      }));
    return aggregate(candles, timeframe, now, 0, UTC_OFFSET_MS).slice(-limit);
  }

  /** Source bars ending at `end`, paged backwards, then the recorded minute bars after the last of them. */
  private async intradayBars(symbol: string, interval: EodhdInterval, needed: number, end: number): Promise<EodhdBar[]> {
    const step = INTERVAL_MS[interval];
    let bars: EodhdBar[] = [];
    // From the last trading time: a holiday close can outlast the first page's window.
    let cursor = lastTraded(symbol, end);
    for (let requests = 0; requests < MAX_REQUESTS && bars.length < needed; requests++) {
      const window = Math.min(MAX_RANGE_MS[interval], Math.ceil((needed - bars.length) * step * SPREAD) + LAG_MS);
      const from = cursor - window;
      // Bars from while the market was shut are stray quotes, not trading.
      const page = (await this.page(symbol, interval, from, cursor)).filter(b => b.time >= from && b.time <= cursor && marketOpen(symbol, b.time));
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

  /**
   * Intraday bars covering `[from, to]`, asked for on whole hours so loads moments apart share one
   * request. Kept for PAGE_TTL_MS; a failed request is not kept.
   */
  private page(symbol: string, interval: EodhdInterval, from: number, to: number): Promise<EodhdBar[]> {
    const start = Math.floor(from / HOUR) * HOUR, stop = Math.ceil((to + 1) / HOUR) * HOUR;
    const key = `${symbol}:${interval}:${start}:${stop}`;
    const now = this.now();
    const hit = this.pages.get(key);
    if (hit && now - hit.at < PAGE_TTL_MS) return hit.bars;
    const bars = this.options.http.intraday(symbol, interval, start, stop);
    bars.catch(() => this.pages.get(key)?.bars === bars && this.pages.delete(key));
    this.pages.delete(key);
    this.pages.set(key, { at: now, bars });
    for (const [k, v] of this.pages) if (this.pages.size > PAGE_CACHE_MAX || now - v.at >= PAGE_TTL_MS) this.pages.delete(k);
    return bars;
  }

  private async withDailyVolume(symbol: string, bars: EodhdBar[]): Promise<EodhdBar[]> {
    const missing = bars.filter(b => !b.volume);
    if (!missing.length || !this.dailyVolumes) return bars;
    try {
      const volumes = await this.dailyVolumes(symbol, missing[0]!.time, missing.at(-1)!.time + DAY - 1);
      return bars.map(b => (b.volume ? b : { ...b, volume: volumes.get(b.time) ?? 0 }));
    } catch (error) {
      this.options.log?.(`Daily volume for ${symbol} could not be read`, error);
      return bars;
    }
  }

  /** Daily bars ending at `end`, plus today's bar from the delayed quote and the live price. */
  private async dailyBars(symbol: string, needed: number, end: number, now: number): Promise<EodhdBar[]> {
    const from = end - (Math.ceil(needed * 1.05) + 7) * DAY;
    const bars = await this.withDailyVolume(symbol, dedupe(await this.options.http.daily(symbol, from, end)));
    const today = bucketStart(now, '1d', 0, UTC_OFFSET_MS);
    if (end < today || (bars.at(-1)?.time ?? -Infinity) >= today) return bars;
    await this.refreshStats([symbol]);
    const quote = this.stats.get(symbol)?.quote;
    // On a weekend the quote is still Friday's session: there is no bar for today.
    if (!quote || quote.time < today) return bars;
    const live = this.live?.prices([symbol]).get(symbol);
    const close = live && live.time >= quote.time ? live.bid : quote.close;
    const volume = (this.live?.minuteBars(symbol, today, end) ?? []).reduce((sum, b) => sum + (b.volume ?? 0), 0);
    return [...bars, { time: today, open: quote.open, high: Math.max(quote.high, close), low: Math.min(quote.low, close), close, volume }];
  }

  private now() { return (this.options.now ?? Date.now)(); }
}

const dedupe = (bars: EodhdBar[]) => [...new Map(bars.map(b => [b.time, b])).values()].sort((a, b) => a.time - b.time);

/**
 * Minute bars of the buckets that can make an honest candle. A 5m bucket needs every minute the
 * market was open. Longer ones need four in five: EODHD's minute history skips a couple of minutes
 * a day, which must not delete an hour, while a stretch nobody recorded must not become a candle.
 * A 4h bucket that crosses the Friday close is measured against the minutes that were actually
 * trading, not the full 240. The oldest bucket is dropped when short, since the page may have cut
 * off its first minutes (and so its open).
 */
function completeMinuteGroups(symbol: string, bars: EodhdBar[], timeframe: Timeframe, size: number, now: number): EodhdBar[] {
  const counts = new Map<number, number>();
  for (const bar of bars) {
    const start = bucketStart(bar.time, timeframe, 0, UTC_OFFSET_MS);
    counts.set(start, (counts.get(start) ?? 0) + 1);
  }
  const forming = bucketStart(now, timeframe, 0, UTC_OFFSET_MS);
  const oldest = bars.length ? bucketStart(bars[0]!.time, timeframe, 0, UTC_OFFSET_MS) : NaN;
  const expected = new Map<number, number>();
  const openMinutes = (start: number) => {
    const hit = expected.get(start);
    if (hit !== undefined) return hit;
    let n = 0;
    for (let i = 0; i < size; i++) if (marketOpen(symbol, start + i * 60_000)) n++;
    expected.set(start, n);
    return n;
  };
  return bars.filter(bar => {
    const start = bucketStart(bar.time, timeframe, 0, UTC_OFFSET_MS);
    if (start === forming) return true;
    const want = openMinutes(start);
    if (!want) return false;
    const count = counts.get(start) ?? 0;
    const enough = want <= 5 ? want : Math.ceil(want * 0.8);
    return count >= want || (start !== oldest && count >= enough);
  });
}
