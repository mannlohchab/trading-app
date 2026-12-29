import type { OrderForFill } from './execution.types';
import type { OrderRow } from './paper-execution.engine';

/** A stop-limit uses the ordinary stop trigger, then the ordinary limit pricing rules. */
export function forFill(order: OrderRow, triggered = order.triggeredAt !== null, justTriggered = false): OrderForFill {
  const type = order.orderType === 'STOP_LIMIT' ? (triggered ? 'LIMIT' : 'STOP_MARKET') : order.orderType;
  return {
    side: order.side as OrderForFill['side'], type, limitPrice: order.price, stopPrice: order.stopPrice,
    // A newly triggered limit can take liquidity on this tick. After that it rests at the limit.
    triggered, marketableOnArrival: (order.metadata as { marketableOnArrival?: boolean }).marketableOnArrival === true || (order.orderType === 'STOP_LIMIT' && justTriggered),
  };
}
