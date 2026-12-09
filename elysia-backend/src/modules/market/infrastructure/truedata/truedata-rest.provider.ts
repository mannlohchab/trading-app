// MarketDataProvider for NSE over TrueData. Candles come from the historical REST API. Tickers come
// from the live feed's quote cache (touchline + ticks), because TrueData has no batch quote endpoint and
// the market list asks for every symbol's ticker every few seconds.
import type { MarketDataProvider } from '../../application/ports';
import type { Timeframe } from '../../domain/market-options';
import { normalizeDecimal } from '../../domain/rules';
import type { Candle, Instrument, Ticker } from '../../domain/types';
import { aggregate } from '../ist-time';
import {
  listingToInstrument, NSE_EXCHANGE, NSE_PRICE_PRECISION, NSE_SESSION_ANCHOR_MINUTES,
  TRUEDATA_NSE_LISTINGS, type TrueDataListing,
} from './truedata-catalog';
import type { TrueDataBar, TrueDataHttp } from './truedata-http';

const DAY = 86_400_000;
/** Minutes NSE trades per day (09:15–15:30). */
const SESSION_MINUTES = 375;
const MAX_REQUESTS = 4;

/** TrueData serves 1/5/15/30/60-minute and daily bars; 4h, 1w and 1M are built from those. */
const SOURCE: Record<Timeframe, { interval: string; minutes: number; ratio: number; windowDays: number }> = {
  '1m': { interval: '1min', minutes: 1, ratio: 1, windowDays: 10 },
  '5m': { interval: '5min', minutes: 5, ratio: 1, windowDays: 30 },
  '15m': { interval: '15min', minutes: 15, ratio: 1, windowDays: 60 },
  '30m': { interval: '30min', minutes: 30, ratio: 1, windowDays: 90 },
  '1h': { interval: '60min', minutes: 60, ratio: 1, windowDays: 180 },
  '4h': { interval: '60min', minutes: 60, ratio: 4, windowDays: 180 },
  '1d': { interval: 'eod', minutes: SESSION_MINUTES, ratio: 1, windowDays: 365 * 20 },
  '1w': { interval: 'eod', minutes: SESSION_MINUTES, ratio: 5, windowDays: 365 * 20 },
  '1M': { interval: 'eod', minutes: SESSION_MINUTES, ratio: 22, windowDays: 365 * 20 },
};

/** A session snapshot of one symbol, from the touchline and later ticks. */
export type TrueDataQuote = {
  ltp: number;
  open?: number;
  high?: number;
  low?: number;
  prevClose?: number;
  /** Shares traded today. */
  volume?: number;
  /** Rupee value traded today. */
  turnover?: number;
  bid?: number;
  ask?: number;
};

/** Where tickers come from: the live feed, which subscribes to the symbols on demand. */
export interface TrueDataQuoteSource {
  quotes(symbols: string[]): Promise<Map<string, TrueDataQuote>>;
}

export const price = (value: number) => normalizeDecimal(value.toFixed(NSE_PRICE_PRECISION));

/** A ticker from a session snapshot: change is measured from the previous session's close. */
export function makeTicker(symbol: string, q: TrueDataQuote, time: number): Ticker | null {
  if (!(q.ltp > 0) || !Number.isFinite(q.ltp)) return null;
  const base = q.prevClose && q.prevClose > 0 ? q.prevClose : q.open && q.open > 0 ? q.open : q.ltp;
  const change = q.ltp - base;
  const positive = (v: number | undefined) => (v !== undefined && v > 0 && Number.isFinite(v) ? price(v) : null);
  const volume = Math.max(0, q.volume ?? 0);
  const turnover = q.turnover && q.turnover > 0 ? q.turnover : volume * q.ltp;
  return {
    exchange: NSE_EXCHANGE,
    symbol,
    lastPrice: price(q.ltp),
    priceChange: price(change),
    priceChangePercent: normalizeDecimal(((change / base) * 100).toFixed(3)),
    openPrice: positive(q.open) ?? price(q.ltp),
    highPrice: positive(q.high) ?? price(q.ltp),
    lowPrice: positive(q.low) ?? price(q.ltp),
    volume: normalizeDecimal(volume.toFixed(0)),
    quoteVolume: normalizeDecimal(turnover.toFixed(2)),
    bidPrice: positive(q.bid),
    askPrice: positive(q.ask),
    time,
  };
}

export class TrueDataRestProvider implements MarketDataProvider {
  readonly exchange = NSE_EXCHANGE;
  private readonly bySymbol: Map<string, TrueDataListing>;

  constructor(private readonly options: {
    http: TrueDataHttp;
    quotes: TrueDataQuoteSource;
    listings?: TrueDataListing[];
    now?: () => number;
  }) {
    this.bySymbol = new Map((options.listings ?? TRUEDATA_NSE_LISTINGS).map(l => [l.symbol, l]));
  }

  async fetchInstruments(): Promise<Instrument[]> {
    return [...this.bySymbol.values()].map(listingToInstrument);
  }

  async fetchTickers(symbols?: string[]): Promise<Ticker[]> {
    const wanted = (symbols ?? [...this.bySymbol.keys()]).filter(s => this.bySymbol.has(s));
    if (!wanted.length) return [];
    const quotes = await this.options.quotes.quotes(wanted);
    const now = this.now();
    return wanted.flatMap(symbol => {
      const q = quotes.get(symbol);
      const ticker = q ? makeTicker(symbol, q, now) : null;
      return ticker ? [ticker] : [];
    });
  }

  async fetchCandles(symbol: string, timeframe: Timeframe, { limit, endTime }: { limit: number; endTime?: number }): Promise<Candle[]> {
    const listing = this.bySymbol.get(symbol);
    if (!listing) return [];
    const source = SOURCE[timeframe];
    const now = this.now();
    const end = Math.min(endTime ?? now, now);
    const needed = limit * source.ratio;
    // Calendar days that hold `needed` bars: sessions are 375 minutes, 5 days a week, plus holidays.
    let remaining = Math.ceil(((needed * source.minutes) / SESSION_MINUTES) * (7 / 5)) + 4;
    let to = end, requests = 0;
    let bars: TrueDataBar[] = [];
    while (remaining > 0 && bars.length < needed && requests < MAX_REQUESTS) {
      const span = Math.min(remaining, source.windowDays);
      const from = to - span * DAY;
      bars = [...(await this.options.http.bars(listing.tdSymbol, source.interval, from, to)), ...bars];
      remaining -= span;
      to = from - 1;
      requests++;
    }
    const candles = aggregate(toCandles(dedupe(bars), now).filter(c => c.openTime <= end), timeframe, now, NSE_SESSION_ANCHOR_MINUTES);
    return candles.slice(-limit);
  }

  private now() { return (this.options.now ?? Date.now)(); }
}

/** Raw bars as candles; `aggregate` then sets each one's bucket, close time and closed flag. */
function toCandles(bars: TrueDataBar[], now: number): Candle[] {
  return bars
    .filter(b => b.high >= b.low && b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close) && b.low > 0)
    .map(b => ({
      openTime: b.time,
      closeTime: b.time,
      open: price(b.open),
      high: price(b.high),
      low: price(b.low),
      close: price(b.close),
      volume: normalizeDecimal(b.volume.toFixed(0)),
      quoteVolume: null,
      trades: null,
      isClosed: b.time < now,
    }));
}

function dedupe(bars: TrueDataBar[]) {
  return [...new Map(bars.map(b => [b.time, b])).values()].sort((a, b) => a.time - b.time);
}
