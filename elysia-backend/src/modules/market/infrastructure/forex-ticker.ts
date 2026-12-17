// Tickers for spot forex sources (FastForex, EODHD): the live bid against the UTC day's bar.
// Spot forex has no exchange volume, so volumes are zero.
import { normalizeDecimal } from '../domain/rules';
import type { Ticker } from '../domain/types';
import { FOREX_EXCHANGE } from './tradingview/tradingview-catalog';

/** A live price: bid and ask per one unit of the base currency, `time` in Unix ms. */
export type ForexQuote = { bid: number; ask: number; time: number };

/** Today's session so far (UTC day) and the previous day's close. */
export type DailyStats = { open: number; high: number; low: number; prevClose?: number };

export const price = (value: number, precision: number) => normalizeDecimal(value.toFixed(precision));

/** A ticker from the live bid and the day's bar: change is measured from the previous day's close. */
export function makeTicker(listing: { symbol: string; precision: number }, quote: ForexQuote, stats: DailyStats | undefined, time: number): Ticker | null {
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
    volume: '0',
    quoteVolume: '0',
    bidPrice: price(quote.bid, p),
    askPrice: quote.ask > 0 ? price(quote.ask, p) : null,
    time,
  };
}
