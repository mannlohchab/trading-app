import { dec } from '../../backtesting';
import type { OrderForFill } from './execution.types';
import type { OrderMetadata, OrderRow } from './paper-execution.engine';

/** A stop-limit uses the ordinary stop trigger, then the ordinary limit pricing rules. */
export function forFill(order: OrderRow, quoteTime: number, triggered = order.triggeredAt !== null, justTriggered = false): OrderForFill {
  const type = order.orderType === 'STOP_LIMIT' ? (triggered ? 'LIMIT' : 'STOP_MARKET') : order.orderType;
  const meta = order.metadata as OrderMetadata;
  const arrival = meta.marketableOnArrival === true && (meta.arrivalQuoteTime === undefined ? dec.isZero(order.filledQuantity) : meta.arrivalQuoteTime === quoteTime);
  return {
    side: order.side as OrderForFill['side'], type, limitPrice: order.price, stopPrice: order.stopPrice,
    // A newly triggered limit can take liquidity on this tick. After that it rests at the limit.
    triggered, marketableOnArrival: arrival || (order.orderType === 'STOP_LIMIT' && justTriggered),
  };
}
