import { eq } from 'drizzle-orm';
import { paperOrders } from '../../../db/schema';
import { dec } from '../../backtesting';
import type { LedgerWriter } from '../accounts/ledger';
import { fillKey, recordedFills } from '../execution/fill-liquidity';
import type { Tx } from '../paper-trading.repository';

type OrderRow = typeof paperOrders.$inferSelect;

/** Ends a live order and releases its reservation. Caller holds the order lock. */
export async function endOrder(tx: Tx, ledger: LedgerWriter, order: OrderRow, ending: 'CANCELLED' | 'EXPIRED' | 'REJECTED', reason: string, now: Date) {
  // What already filled stands, so only the rest of a part-filled order is given up.
  const status = ending === 'REJECTED' && !dec.isZero(order.filledQuantity) ? 'CANCELLED' : ending;
  const reserved = dec.from(order.reservedAmount);
  if (!dec.isZero(reserved)) ledger.release(`${fillKey(order.id, recordedFills(order))}:release`, reserved, order.id, `Order ${status.toLowerCase()}: ${reason}`);
  await tx.update(paperOrders).set({ status, reservedAmount: '0', rejectReason: reason, cancelledAt: now }).where(eq(paperOrders.id, order.id));
}
