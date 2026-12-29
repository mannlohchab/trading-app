// Converts amounts from a symbol's quote currency to the account's currency. Accounts hold USDT,
// which is treated as one US dollar.
import { dec, type Decimal } from '../../backtesting';
import { FOREX_EXCHANGE } from '../../market/infrastructure/eodhd/eodhd-catalog';
import type { PaperTradingRepository } from '../paper-trading.repository';
import type { MarketPrices, Quote } from '../paper-trading.types';

const DOLLARS = new Set(['USD', 'USDT']);

/** The pair that prices `asset` against the dollar, and whether it is quoted per dollar (USDJPY) or in dollars (EURUSD). */
export const CONVERSION_PAIRS: Record<string, { symbol: string; perDollar: boolean }> = {
  JPY: { symbol: 'USDJPY', perDollar: true }, CAD: { symbol: 'USDCAD', perDollar: true }, CHF: { symbol: 'USDCHF', perDollar: true }, INR: { symbol: 'USDINR', perDollar: true },
  EUR: { symbol: 'EURUSD', perDollar: false }, GBP: { symbol: 'GBPUSD', perDollar: false }, AUD: { symbol: 'AUDUSD', perDollar: false }, NZD: { symbol: 'NZDUSD', perDollar: false },
};

export const convertible = (asset: string) => DOLLARS.has(asset) || asset in CONVERSION_PAIRS;

const middle = (q: Quote) => (q.bid && q.ask ? dec.div(dec.add(q.bid, q.ask), '2') : q.last);

export class CurrencyConverter {
  /** The last rate seen per currency: used between refreshes, and while a market is closed. */
  private readonly known = new Map<string, Decimal>();
  constructor(private readonly deps: { repo: PaperTradingRepository; prices: MarketPrices }) {}

  /** Account currency per unit of `asset`; null when no price for it was ever seen. */
  async rate(asset: string): Promise<Decimal | null> {
    if (DOLLARS.has(asset)) return '1';
    const pair = CONVERSION_PAIRS[asset];
    if (!pair) return null;
    const rules = await this.deps.repo.symbolRules(FOREX_EXCHANGE, pair.symbol);
    const quote = rules && (await this.deps.prices.quote(rules));
    if (quote && dec.cmp(quote.last, '0') > 0) this.known.set(asset, pair.perDollar ? dec.div('1', middle(quote)) : middle(quote));
    return this.known.get(asset) ?? null;
  }

  /** The last known rate, without looking anything up. */
  lastRate(asset: string): Decimal | null {
    return DOLLARS.has(asset) ? '1' : this.known.get(asset) ?? null;
  }
}
