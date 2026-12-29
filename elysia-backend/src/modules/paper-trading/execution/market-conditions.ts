// Prices and costs of simulated execution. Tables are in pips and base units, as indicated.
import { dec, type Decimal } from '../../backtesting';
import { marketOpen, nearRollover, nextOpen } from '../../market/domain/trading-hours';
import { contractSpec, isForex } from '../instruments/contract-specs';
import type { Quote, SymbolRules } from '../paper-trading.types';
import type { AccountType } from './trading-costs';

type Market = Pick<SymbolRules, 'exchange' | 'symbol'>;

const FOREX_MARKETS = {
  EURUSD: { spreadPips: { STANDARD: '1', RAW: '0.1' }, depth: '1000000', maxQuantity: '10000000' },
  USDJPY: { spreadPips: { STANDARD: '1.2', RAW: '0.2' }, depth: '1000000', maxQuantity: '10000000' },
  GBPUSD: { spreadPips: { STANDARD: '1.4', RAW: '0.3' }, depth: '1000000', maxQuantity: '10000000' },
  AUDUSD: { spreadPips: { STANDARD: '1.3', RAW: '0.2' }, depth: '1000000', maxQuantity: '10000000' },
  USDCAD: { spreadPips: { STANDARD: '1.5', RAW: '0.3' }, depth: '1000000', maxQuantity: '10000000' },
  USDCHF: { spreadPips: { STANDARD: '1.6', RAW: '0.3' }, depth: '1000000', maxQuantity: '10000000' },
  NZDUSD: { spreadPips: { STANDARD: '1.8', RAW: '0.4' }, depth: '1000000', maxQuantity: '10000000' },
  USDINR: { spreadPips: { STANDARD: '100', RAW: '25' }, depth: '100000', maxQuantity: '1000000' },
  EURINR: { spreadPips: { STANDARD: '150', RAW: '35' }, depth: '100000', maxQuantity: '1000000' },
  GBPINR: { spreadPips: { STANDARD: '180', RAW: '40' }, depth: '100000', maxQuantity: '1000000' },
  JPYINR: { spreadPips: { STANDARD: '15', RAW: '4' }, depth: '100000', maxQuantity: '1000000' },
  XAUUSD: { spreadPips: { STANDARD: '3', RAW: '0.4' }, depth: '200', maxQuantity: '5000' },
  default: { spreadPips: { STANDARD: '1.8', RAW: '0.4' }, depth: '500000', maxQuantity: '5000000' },
} satisfies Record<string, { spreadPips: Record<AccountType, Decimal>; depth: Decimal; maxQuantity: Decimal }>;

const CRYPTO_MARKETS = {
  BTCUSDT: { maxQuantity: '500' },
  ETHUSDT: { maxQuantity: '10000' },
  default: { maxQuantity: '10000000' },
} satisfies Record<string, { maxQuantity: Decimal }>;

const forexMarket = (symbol: string) => FOREX_MARKETS[symbol as keyof typeof FOREX_MARKETS] ?? FOREX_MARKETS.default;

export function typicalSpread(market: Market, accountType: AccountType): Decimal {
  const { pipSize } = contractSpec(market.exchange, market.symbol);
  return pipSize ? dec.mul(pipSize, forexMarket(market.symbol).spreadPips[accountType]) : '0';
}

export const maxQuantity = ({ exchange, symbol }: Market): Decimal => isForex(exchange)
  ? forexMarket(symbol).maxQuantity
  : (CRYPTO_MARKETS[symbol as keyof typeof CRYPTO_MARKETS] ?? CRYPTO_MARKETS.default).maxQuantity;

/** Ordinary capacity at the current price per update, rounded to a tradable size. */
export function liquidityAt(rules: SymbolRules, quote: Quote): Decimal {
  // A ticker gives daily turnover, not a book. Use 1 bp of it as a depth estimate and keep
  // unknown/quiet markets tradable with a small floor in quote currency.
  const depth = isForex(rules.exchange) ? forexMarket(rules.symbol).depth
    : dec.div(dec.max(['10000', dec.div(quote.quoteVolume ?? '0', '10000')]), quote.last);
  return dec.max([rules.lotSize, dec.floorToStep(depth, rules.lotSize)]);
}

/** Excess movement above a small noise floor, capped so one violent print cannot dominate execution. */
function fastMarketBps({ exchange }: Market, quote: Quote): Decimal {
  return dec.min(['20', dec.max(['0', dec.sub(quote.volatilityBps ?? '0', isForex(exchange) ? '5' : '15')])]);
}

/** The account's executable bid/ask, after applying the same spread for marks and orders. */
export function tradableQuote(raw: Quote, market: Market & Pick<SymbolRules, 'tickSize'>, accountType: AccountType, news: boolean): Quote {
  if (!isForex(market.exchange)) return raw;
  const bid = raw.last;
  let spread = dec.max([typicalSpread(market, accountType), raw.ask === null ? '0' : dec.sub(raw.ask, bid)]);
  const fast = dec.add('1', dec.div(fastMarketBps(market, raw), '20'));
  spread = dec.mul(spread, fast);
  if (nearRollover(raw.time)) spread = dec.mul(spread, '3');
  if (news) spread = dec.mul(spread, '2');
  return { ...raw, bid, ask: dec.ceilToStep(dec.add(bid, spread), market.tickSize) };
}

// Bps for each further multiple of ordinary depth an order needs, and the most size alone can cost.
// One EURUSD pip is about 1 bp, so forex and gold are far tighter than crypto.
const SIZE_IMPACT = { forex: { perDepth: '0.2', max: '5' }, crypto: { perDepth: '1', max: '30' } };

/** Bps added to the market/stop price, based on the quantity wanted from this quote relative to ordinary depth. */
export function extraSlippageBps(market: Market, quote: Quote, quantity: Decimal, depth: Decimal, news: boolean): Decimal {
  const { perDepth, max } = isForex(market.exchange) ? SIZE_IMPACT.forex : SIZE_IMPACT.crypto;
  const impact = dec.min([max, dec.mul(perDepth, dec.max(['0', dec.sub(dec.div(quantity, depth), '1')]))]);
  return dec.add(dec.add(fastMarketBps(market, quote), impact), news ? '5' : '0');
}

export const paperMarketOpen = ({ exchange, symbol }: Market, ms: number) => !isForex(exchange) || marketOpen(symbol, ms);

export function paperNextOpen(market: Market, ms: number): string | null {
  const open = isForex(market.exchange) ? nextOpen(market.symbol, ms) : null;
  return open === null ? null : new Date(open).toISOString();
}
