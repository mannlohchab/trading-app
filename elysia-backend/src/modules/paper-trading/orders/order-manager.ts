// Order checks against symbol rules and the reservation an order needs (pure).
import { dec, type Decimal } from '../../backtesting';
import { marginFor } from '../accounts/margin';
import { maxQuantity } from '../execution/market-conditions';
import { EXECUTION } from '../paper-trading.constants';
import type { OrderSide, OrderType, SymbolRules } from '../paper-trading.types';

export type OrderDraft = { side: OrderSide; type: OrderType; quantity: Decimal; price?: Decimal; stopPrice?: Decimal };

/** Field errors for an order against the symbol's tick, lot, minimum quantity and minimum notional. */
export function validateAgainstSymbol(order: OrderDraft, rules: SymbolRules, referencePrice: Decimal, closingPosition = false): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!dec.isMultipleOf(order.quantity, rules.lotSize)) errors.quantity = `Quantity must be a multiple of the lot size ${rules.lotSize}.`;
  else if (rules.minQuantity && dec.cmp(order.quantity, rules.minQuantity) < 0) errors.quantity = `Quantity is below the minimum ${rules.minQuantity}.`;
  else if (!closingPosition && dec.cmp(order.quantity, maxQuantity(rules)) > 0) errors.quantity = `Quantity is above the maximum ${maxQuantity(rules)}.`;
  for (const field of ['price', 'stopPrice'] as const) {
    const v = order[field];
    if (v !== undefined && !dec.isMultipleOf(v, rules.tickSize)) errors[field] = `${field} must be a multiple of the tick size ${rules.tickSize}.`;
  }
  // A position can fall below the entry minimum after it opens. It must still be possible to exit.
  if (!closingPosition && !errors.quantity && rules.minNotional && dec.cmp(dec.mul(order.quantity, referencePrice), rules.minNotional) < 0) {
    errors.quantity = `Order value is below the minimum notional ${rules.minNotional} ${rules.quoteAsset}.`;
  }
  return errors;
}

/** Price used to size the reservation: the limit, the stop, or the current price, plus headroom where the fill price is unknown. */
export function reservationPrice(order: OrderDraft, marketPrice: Decimal | null): Decimal {
  const buffer = dec.add('1', dec.div(EXECUTION.reservationBufferPercent, '100'));
  if (order.type === 'LIMIT' || order.type === 'STOP_LIMIT') return order.price!;
  const base = order.type === 'STOP_MARKET' ? order.stopPrice! : marketPrice!;
  return dec.mul(base, buffer);
}

/**
 * Amount to reserve when the order is placed, in the account's currency: margin for the quantity that
 * would open or add to a position, plus the commission on the whole order.
 */
export function reservationFor(openingQuantity: Decimal, price: Decimal, rate: Decimal, leverage: number, fee: Decimal): Decimal {
  return dec.add(marginFor(dec.mul(openingQuantity, price), rate, leverage), fee);
}
