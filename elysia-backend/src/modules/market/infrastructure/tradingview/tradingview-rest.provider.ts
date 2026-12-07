// MarketDataProvider over the TradingView data gateway: a fixed catalog of listings whose
// precision comes from the live quote (pricescale/minmov), 24h-style tickers built from session
// quotes, and OHLCV history mapped to the module's candles.
import type { MarketDataProvider } from '../../application/ports';
import type { Timeframe } from '../../domain/market-options';
import { normalizeDecimal } from '../../domain/rules';
import type { Candle, Instrument, Ticker } from '../../domain/types';
import type { TvListing } from './tradingview-catalog';
import type { TradingViewHttp, TvQuote } from './tradingview-http';

/** TradingView resolution codes per timeframe, and each bar's nominal span. */
export const TV_TIMEFRAME: Record<Timeframe, { code: string; spanMs: number }> = {
  '1m': { code: '1', spanMs: 60_000 },
  '5m': { code: '5', spanMs: 300_000 },
  '15m': { code: '15', spanMs: 900_000 },
  '30m': { code: '30', spanMs: 1_800_000 },
  '1h': { code: '60', spanMs: 3_600_000 },
  '4h': { code: '240', spanMs: 14_400_000 },
  '1d': { code: 'D', spanMs: 86_400_000 },
  '1w': { code: 'W', spanMs: 7 * 86_400_000 },
  '1M': { code: 'M', spanMs: 30 * 86_400_000 },
};

const str = (value: number | undefined | null, precision: number) =>
  normalizeDecimal((value ?? 0).toFixed(precision));

export class TradingViewRestProvider implements MarketDataProvider {
  private readonly bySymbol = new Map<string, TvListing>();
  private readonly byTvSymbol = new Map<string, TvListing>();
  /** Decimals per app symbol, learned from quotes (fallbackPrecision until then). */
  private readonly precision = new Map<string, number>();

  constructor(
    private readonly deps: {
      http: TradingViewHttp;
      exchange: string;
      listings: TvListing[];
      log?: (message: string, error?: unknown) => void;
      now?: () => number;
    },
  ) {
    for (const listing of deps.listings) {
      this.bySymbol.set(listing.symbol, listing);
      this.byTvSymbol.set(listing.tvSymbol, listing);
    }
  }

  get exchange(): string {
    return this.deps.exchange;
  }

  private precisionOf(listing: TvListing, quote?: TvQuote): number {
    if (quote?.pricescale && quote.pricescale > 0) {
      const decimals = Math.max(0, Math.round(Math.log10(quote.pricescale)));
      this.precision.set(listing.symbol, decimals);
      return decimals;
    }
    return this.precision.get(listing.symbol) ?? listing.fallbackPrecision;
  }

  async fetchInstruments(): Promise<Instrument[]> {
    // Precision and tick size come from the quotes; the catalog itself is fixed.
    let quotes = new Map<string, TvQuote>();
    try {
      quotes = await this.deps.http.quotes(this.deps.listings.map(l => l.tvSymbol));
    } catch (error) {
      this.deps.log?.('instrument quotes failed; using fallback precision', error);
    }
    return this.deps.listings.map(listing => {
      const quote = quotes.get(listing.tvSymbol);
      const decimals = this.precisionOf(listing, quote);
      const tick = quote?.pricescale && quote.pricescale > 0 ? (quote.minmov ?? 1) / quote.pricescale : 10 ** -decimals;
      return {
        exchange: this.deps.exchange,
        symbol: listing.symbol,
        baseAsset: listing.baseAsset,
        quoteAsset: listing.quoteAsset,
        marketType: listing.marketType,
        pricePrecision: decimals,
        quantityPrecision: listing.marketType === 'FOREX' ? 2 : 0,
        tickSize: normalizeDecimal(tick.toFixed(Math.max(decimals, 2))),
        stepSize: listing.marketType === 'FOREX' ? '0.01' : '1',
        isActive: true,
        metadata: { tvSymbol: listing.tvSymbol, ...(listing.index ? { index: true } : {}) },
      } satisfies Instrument;
    });
  }

  /** A ticker from the session quote: change is against the previous session's close. */
  tickerFrom(listing: TvListing, quote: TvQuote, time: number): Ticker | null {
    const last = quote.lp;
    if (!(typeof last === 'number' && last > 0)) return null;
    const p = this.precisionOf(listing, quote);
    const base = quote.prev_close_price && quote.prev_close_price > 0 ? quote.prev_close_price : (quote.open_price ?? last);
    const positive = (v: number | null | undefined) => (typeof v === 'number' && v > 0 ? str(v, p) : null);
    const volume = Math.max(0, quote.volume ?? 0);
    return {
      exchange: this.deps.exchange,
      symbol: listing.symbol,
      lastPrice: str(last, p),
      priceChange: str(quote.ch ?? last - base, p),
      priceChangePercent: normalizeDecimal((quote.chp ?? (base > 0 ? ((last - base) / base) * 100 : 0)).toFixed(3)),
      openPrice: positive(quote.open_price) ?? str(last, p),
      highPrice: positive(quote.high_price) ?? str(last, p),
      lowPrice: positive(quote.low_price) ?? str(last, p),
      volume: normalizeDecimal(volume.toFixed(2)),
      quoteVolume: normalizeDecimal((volume * last).toFixed(2)),
      bidPrice: positive(quote.bid),
      askPrice: positive(quote.ask),
      time,
    };
  }

  async fetchTickers(symbols?: string[]): Promise<Ticker[]> {
    const listings = (symbols ?? this.deps.listings.map(l => l.symbol))
      .map(s => this.bySymbol.get(s))
      .filter((l): l is TvListing => l !== undefined);
    if (!listings.length) return [];
    const quotes = await this.deps.http.quotes(listings.map(l => l.tvSymbol));
    const now = this.deps.now?.() ?? Date.now();
    return listings
      .map(listing => {
        const quote = quotes.get(listing.tvSymbol);
        return quote ? this.tickerFrom(listing, quote, now) : null;
      })
      .filter((t): t is Ticker => t !== null);
  }

  async fetchCandles(symbol: string, timeframe: Timeframe, options: { limit: number; endTime?: number }): Promise<Candle[]> {
    const listing = this.bySymbol.get(symbol);
    if (!listing) return [];
    const { code, spanMs } = TV_TIMEFRAME[timeframe];
    const bars = await this.deps.http.bars(listing.tvSymbol, code, {
      range: Math.max(1, Math.min(5000, options.limit)),
      ...(options.endTime !== undefined ? { to: Math.floor(options.endTime / 1000) } : {}),
    });
    const p = this.precisionOf(listing);
    const now = this.deps.now?.() ?? Date.now();
    const oldestFirst = bars
      .filter(b => typeof b.time === 'number' && b.time > 0)
      .sort((a, b) => a.time! - b.time!);
    return oldestFirst.map((bar, i) => {
      const openTime = bar.time! * 1000;
      const next = oldestFirst[i + 1];
      // Session bars (daily and up) don't span the nominal width exactly; the next bar's start wins.
      const closeTime = next ? next.time! * 1000 - 1 : openTime + spanMs - 1;
      return {
        openTime,
        closeTime,
        open: str(bar.open, p),
        high: str(bar.max, p),
        low: str(bar.min, p),
        close: str(bar.close, p),
        volume: normalizeDecimal(Math.max(0, bar.volume ?? 0).toFixed(2)),
        quoteVolume: null,
        trades: null,
        isClosed: closeTime < now,
      } satisfies Candle;
    });
  }
}
