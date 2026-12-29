// Contract sizes and price units per market (pure). Quantities everywhere in the module are units of
// the base asset (euros, ounces, bitcoin); lots exist only here and in what clients display.
import { dec, type Decimal } from '../../backtesting';
import { FOREX_EXCHANGE } from '../../market/infrastructure/eodhd/eodhd-catalog';
import { EXECUTION, PAPER_EXCHANGE } from '../paper-trading.constants';

export const PAPER_EXCHANGES = [PAPER_EXCHANGE, FOREX_EXCHANGE] as const;
export type PaperExchange = (typeof PAPER_EXCHANGES)[number];

export type ContractSpec = {
  /** Units of the base asset in one lot; null where the market does not trade in lots (crypto). */
  contractSize: Decimal | null;
  /** One pip in price; null where the market has no pips. */
  pipSize: Decimal | null;
  /** Smallest quantity change and smallest order, in units. Null: the exchange's own rules apply. */
  quantityStep: Decimal | null;
};

export const isForex = (exchange: string) => exchange === FOREX_EXCHANGE;

/** Forex: a lot is 100,000 of the base currency. Gold: a lot is 100 ounces. Both trade from 0.01 lot. */
export function contractSpec(exchange: string, symbol: string): ContractSpec {
  if (!isForex(exchange)) return { contractSize: null, pipSize: null, quantityStep: null };
  const contractSize = symbol.startsWith('XAU') ? '100' : '100000';
  const pipSize = symbol.startsWith('XAU') ? '0.1' : symbol.endsWith('JPY') ? '0.01' : '0.0001';
  return { contractSize, pipSize, quantityStep: dec.mul(contractSize, '0.01') };
}

/** Quotes older than this are stale. Currency pairs can go some seconds without a new price. */
export const maxQuoteAgeMs = (exchange: string) => (isForex(exchange) ? EXECUTION.forexMaxQuoteAgeMs : EXECUTION.maxQuoteAgeMs);
