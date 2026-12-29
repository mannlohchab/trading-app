import type { Decimal } from '../../backtesting';
import type { OrderSide, OrderType } from '../paper-trading.types';

/** What the fill rules need to know about an order. */
export type OrderForFill = {
  side: OrderSide;
  type: Exclude<OrderType, 'STOP_LIMIT'>;
  limitPrice: Decimal | null;
  stopPrice: Decimal | null;
  /** A stop-market that already triggered is executed as a market order. */
  triggered: boolean;
  /** A LIMIT order that could already execute when it arrived takes the current price (taker). */
  marketableOnArrival: boolean;
};

export type ExecutionSettings = {
  /** Commission as a percentage of the fill's value. */
  commissionPercent: Decimal;
  slippageBps: number;
  /** Commission per lot, in the account's currency (forex and gold on RAW accounts). */
  commissionPerLot?: Decimal;
};

export type FillDecision =
  | { kind: 'wait'; reason: 'NOT_TRIGGERED' | 'NOT_REACHED' }
  | { kind: 'stale'; ageMs: number }
  | { kind: 'trigger' }
  | { kind: 'fill'; price: Decimal; liquidity: 'taker' | 'maker'; reference: Decimal };
