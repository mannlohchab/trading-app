// Latest prices for the execution engine: live stream quotes when fresh, else the market module's
// REST tickers (shared, cached). Nothing here can place an exchange order: it only reads prices.
import type { MarketDataService } from '../../market/application/market-data.service';
import type { Ticker } from '../../market/domain/types';
import { dec } from '../../backtesting';
import { closuresBetween } from '../../market/domain/trading-hours';
import { isForex, maxQuoteAgeMs } from '../instruments/contract-specs';
import type { MarketPrices, Quote, SymbolRules } from '../paper-trading.types';
import { paperMarketOpen } from './market-conditions';

const VOLATILITY_WINDOW_MS = 15_000;
const VOLATILITY_TICKS = 8;
const WEEK_MS = 7 * 86_400_000;

export const quoteFromTicker = (t: Ticker, source: Quote['source']): Quote => ({
  last: dec.from(t.lastPrice), bid: t.bidPrice ? dec.from(t.bidPrice) : null, ask: t.askPrice ? dec.from(t.askPrice) : null,
  time: t.time, source, quoteVolume: dec.from(t.quoteVolume),
});

export function reopened(exchange: string, symbol: string, at: number, previous?: number): boolean {
  if (!isForex(exchange)) return false;
  const from = Math.max(previous ?? at - maxQuoteAgeMs(exchange), at - WEEK_MS);
  return from < at && closuresBetween(symbol, from, at).length > 0;
}

export class QuoteBook implements MarketPrices {
  private readonly live = new Map<string, Quote>();
  private readonly history = new Map<string, Quote[]>();
  constructor(private readonly market: MarketDataService, private readonly now: () => number) {}

  /** Records a streamed ticker. Out-of-order (older) events are ignored. Returns whether it was newer. */
  observe(exchange: string, ticker: Ticker): boolean {
    const key = `${exchange}:${ticker.symbol}`;
    if (!paperMarketOpen({ exchange, symbol: ticker.symbol }, ticker.time)) return false;
    const current = this.history.get(key)?.at(-1);
    if (current && (current.time > ticker.time || (current.time === ticker.time && this.live.has(key)))) return false;
    this.live.set(key, this.record(exchange, ticker.symbol, quoteFromTicker(ticker, 'stream')));
    return true;
  }

  private record(exchange: string, symbol: string, quote: Quote): Quote {
    const key = `${exchange}:${symbol}`;
    const history = this.history.get(key) ?? [];
    const last = history.at(-1);
    if (last && last.time >= quote.time) return last.time === quote.time
      ? { ...quote, volatilityBps: last.volatilityBps, reopening: last.reopening }
      : quote;
    const reopening = reopened(exchange, symbol, quote.time, last?.time);
    const recent = reopening ? [] : history.filter(t => quote.time - t.time <= VOLATILITY_WINDOW_MS).slice(1 - VOLATILITY_TICKS);
    const prices = [...recent, quote];
    // Use the lower median of absolute tick returns. A single isolated jump is priced at the new
    // touch. Repeated large moves also increase the cost of executing at that touch.
    const moves = prices.slice(1).map((q, i) => dec.div(dec.mul(dec.abs(dec.sub(q.last, prices[i]!.last)), '10000'), prices[i]!.last)).sort(dec.cmp);
    const volatilityBps = moves.length >= 2 ? moves[Math.floor((moves.length - 1) / 2)] : '0';
    const observed = { ...quote, reopening, volatilityBps };
    this.history.set(key, [...recent, observed]);
    return observed;
  }

  latest(exchange: string, symbol: string) {
    return this.live.get(`${exchange}:${symbol}`) ?? null;
  }

  /** Marks streamed quotes unusable (e.g. the feed is reconnecting) until fresh events arrive. */
  invalidate(exchange: string) {
    for (const key of this.live.keys()) if (key.startsWith(`${exchange}:`)) this.live.delete(key);
    for (const key of this.history.keys()) if (key.startsWith(`${exchange}:`)) this.history.delete(key);
  }

  async quote(s: SymbolRules): Promise<Quote | null> {
    const streamed = this.latest(s.exchange, s.symbol);
    if (streamed && this.now() - streamed.time <= maxQuoteAgeMs(s.exchange)) return streamed;
    const closed = !paperMarketOpen(s, this.now());
    if (closed) {
      const last = this.history.get(`${s.exchange}:${s.symbol}`)?.at(-1);
      if (last) return last;
    }
    try {
      const [ticker] = await this.market.tickersFor(s.exchange, [s.symbol]);
      return ticker && paperMarketOpen(s, ticker.time) && (!streamed || ticker.time >= streamed.time)
        ? this.record(s.exchange, s.symbol, quoteFromTicker(ticker, 'rest')) : streamed;
    } catch {
      return streamed;
    }
  }
}
