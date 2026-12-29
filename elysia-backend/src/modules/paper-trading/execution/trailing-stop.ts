import { and, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { paperOrders } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import { dec, type Decimal } from '../../backtesting';
import { OPEN_STATUSES } from '../orders/order.repository';
import { trailingStop } from '../positions/protection';
import type { OrderMetadata, OrderRow } from './paper-execution.engine';

/** Update the best price with a conditional write. Concurrent ticks can only improve the anchor. */
export async function advanceTrail(db: AppDatabase, order: OrderRow, price: Decimal, tick: Decimal) {
  const { trailingAnchor: anchor, trailingDistance: distance, stopPrice } = order;
  if (!anchor || !distance || !stopPrice || order.triggeredAt || (order.side !== 'BUY' && order.side !== 'SELL')) return;
  const improvement = order.side === 'SELL' ? dec.sub(price, anchor) : dec.sub(anchor, price);
  if (dec.cmp(improvement, tick) < 0) return;
  const betterByTick = order.side === 'SELL' ? lte(paperOrders.trailingAnchor, dec.sub(price, tick)) : gte(paperOrders.trailingAnchor, dec.add(price, tick));
  const revision = (order.metadata as OrderMetadata).trailRevision ?? '';
  await db.update(paperOrders).set({
    trailingAnchor: price, stopPrice: trailingStop(order.side, price, distance, tick, order.stopLoss),
  }).where(and(
    eq(paperOrders.id, order.id), inArray(paperOrders.status, OPEN_STATUSES), isNull(paperOrders.triggeredAt),
    betterByTick, eq(paperOrders.trailingDistance, distance), sql`coalesce(${paperOrders.metadata}->>'trailRevision', '') = ${revision}`,
    order.stopLoss ? eq(paperOrders.stopLoss, order.stopLoss) : isNull(paperOrders.stopLoss),
  ));
}
