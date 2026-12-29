// One-way position accounting (pure, exact decimals). A position is a signed quantity per account
// and symbol: buys add, sells subtract. Reducing realizes P/L at the average entry price; crossing
// zero reverses into the opposite side at the fill price. Everything here is in the symbol's quote
// currency; margin, leverage and conversion to the account's currency are the caller's (accounts/margin.ts).
import { dec, type Decimal } from '../../backtesting';
import type { OrderSide, PositionSide } from '../paper-trading.types';

export type PositionState = {
  side: PositionSide;
  quantity: Decimal;
  averageEntryPrice: Decimal;
  /** Exact cost basis (Σ opening quantity × price, minus what was released). */
  costBasis: Decimal;
};

export type FillEffect = {
  after: PositionState | null;
  /** Quantity that reduced the existing position. */
  closedQuantity: Decimal;
  /** Quantity that opened or increased a position. */
  openedQuantity: Decimal;
  /** Gross P/L realized on the closed quantity: proceeds minus released cost basis (fees are separate). */
  realizedPnl: Decimal;
  /** Cost freed: the closed share of the position's exact cost basis (all of it on a full close). */
  costReleased: Decimal;
  /** Cost of what was opened: opened quantity × fill price. The margin it needs is cost × rate ÷ leverage. */
  costAdded: Decimal;
  reversed: boolean;
};

const ZERO = '0';
const sideOf = (s: OrderSide): PositionSide => (s === 'BUY' ? 'LONG' : 'SHORT');

export function applyFill(position: PositionState | null, side: OrderSide, quantity: Decimal, price: Decimal): FillEffect {
  if (!(dec.cmp(quantity, ZERO) > 0) || !(dec.cmp(price, ZERO) > 0)) throw new Error('Fill quantity and price must be positive');
  const direction = sideOf(side);
  const notional = dec.mul(quantity, price);

  if (!position || dec.isZero(position.quantity)) {
    return { after: { side: direction, quantity, averageEntryPrice: price, costBasis: notional }, closedQuantity: ZERO, openedQuantity: quantity, realizedPnl: ZERO, costReleased: ZERO, costAdded: notional, reversed: false };
  }

  if (position.side === direction) {
    const total = dec.add(position.quantity, quantity);
    const costBasis = dec.add(position.costBasis, notional);
    return {
      after: { side: direction, quantity: total, averageEntryPrice: dec.div(costBasis, total), costBasis },
      closedQuantity: ZERO, openedQuantity: quantity, realizedPnl: ZERO, costReleased: ZERO, costAdded: notional, reversed: false,
    };
  }

  // Opposite direction: reduce, close, or reverse.
  const fullClose = dec.cmp(quantity, position.quantity) >= 0;
  const closed = fullClose ? position.quantity : quantity;
  const released = fullClose ? position.costBasis : dec.div(dec.mul(position.costBasis, closed), position.quantity);
  const proceeds = dec.mul(closed, price);
  const realizedPnl = position.side === 'LONG' ? dec.sub(proceeds, released) : dec.sub(released, proceeds);
  const opened = dec.sub(quantity, closed);

  if (dec.cmp(opened, ZERO) > 0) {
    const costBasis = dec.mul(opened, price);
    return { after: { side: direction, quantity: opened, averageEntryPrice: price, costBasis }, closedQuantity: closed, openedQuantity: opened, realizedPnl, costReleased: released, costAdded: costBasis, reversed: true };
  }
  return {
    after: fullClose ? null : { ...position, quantity: dec.sub(position.quantity, closed), costBasis: dec.sub(position.costBasis, released) },
    closedQuantity: closed, openedQuantity: ZERO, realizedPnl, costReleased: released, costAdded: ZERO, reversed: false,
  };
}

/** Quantity of an order that would open or add to a position (the rest reduces the current one). */
export function openingQuantity(position: PositionState | null, side: OrderSide, quantity: Decimal, reduceOnly: boolean): Decimal {
  if (reduceOnly) return ZERO;
  if (!position || position.side === sideOf(side)) return quantity;
  const excess = dec.sub(quantity, position.quantity);
  return dec.cmp(excess, ZERO) > 0 ? excess : ZERO;
}

/** For reduce-only orders: the part of `quantity` that actually reduces `position`. */
export function reducibleQuantity(position: PositionState | null, side: OrderSide, quantity: Decimal): Decimal {
  if (!position || position.side === sideOf(side)) return ZERO;
  return dec.cmp(quantity, position.quantity) <= 0 ? quantity : position.quantity;
}
