import { and, asc, eq, inArray } from 'drizzle-orm';
import { paperOrders } from '../../../db/schema';
import { dec, type Decimal } from '../../backtesting';
import type { LedgerWriter } from '../accounts/ledger';
import type { ExecutionSettings } from '../execution/execution.types';
import type { OrderMetadata, OrderRow } from '../execution/paper-execution.engine';
import { triggerPrice } from '../execution/order-fill.engine';
import { endOrder } from '../orders/end-order';
import { isExpired } from '../orders/order-expiry';
import { OPEN_STATUSES } from '../orders/order.repository';
import type { Db, Tx } from '../paper-trading.repository';
import type { PositionSide, Quote } from '../paper-trading.types';
import type { PositionState } from './position-manager';

export type Protection = { stopLoss: Decimal | null; takeProfit: Decimal | null; trailingDistance: Decimal | null };
export const noProtection: Protection = { stopLoss: null, takeProfit: null, trailingDistance: null };

export function validateProtection(p: Partial<Protection>, side: PositionSide, reference: Decimal, tick: Decimal) {
  const errors: Record<string, string> = {};
  for (const field of ['stopLoss', 'takeProfit', 'trailingDistance'] as const) {
    const value = p[field];
    if (value == null) continue;
    if (dec.cmp(value, '0') <= 0 || !dec.isMultipleOf(value, tick)) errors[field] = `Must be a positive multiple of the tick size ${tick}.`;
    else if (field !== 'trailingDistance') {
      const below = (field === 'stopLoss') === (side === 'LONG');
      const cmp = dec.cmp(value, reference);
      if (below ? cmp >= 0 : cmp <= 0) errors[field] = `Must be ${below ? 'below' : 'above'} the reference price ${reference}.`;
    }
  }
  return errors;
}

export function workingProtection(db: Db, accountId: string, symbolId: string) {
  return db.select().from(paperOrders).where(and(
    eq(paperOrders.paperAccountId, accountId), eq(paperOrders.symbolId, symbolId),
    eq(paperOrders.source, 'PROTECTIVE'), inArray(paperOrders.status, OPEN_STATUSES),
  )).orderBy(asc(paperOrders.createdAt), asc(paperOrders.id));
}

export function protectionOf(orders: OrderRow[]): Protection {
  const stop = orders.find(o => o.orderType === 'STOP_MARKET');
  const take = orders.find(o => o.orderType === 'LIMIT');
  const fixed = stop?.trailingDistance ? stop.stopLoss : stop?.stopPrice;
  return {
    stopLoss: fixed ? dec.from(fixed) : null,
    takeProfit: take?.price ? dec.from(take.price) : null,
    trailingDistance: stop?.trailingDistance ? dec.from(stop.trailingDistance) : null,
  };
}

/** The position displays the stop that would execute, including any move in its trail. */
export function protectionView(orders: OrderRow[]): Protection {
  const activeStop = orders.find(o => o.orderType === 'STOP_MARKET')?.stopPrice;
  return { ...protectionOf(orders), stopLoss: activeStop ? dec.from(activeStop) : null };
}

/** An entry's explicit prices take precedence over its strategy percentages. */
export function entryProtection(entry: OrderRow, position: PositionState, tick: Decimal): Protection | undefined {
  const { stopLoss, takeProfit, trailingDistance } = entry;
  if (stopLoss || takeProfit || trailingDistance) return { stopLoss, takeProfit, trailingDistance };
  const strategy = (entry.metadata as OrderMetadata).protective;
  if (!strategy) return;
  const atPercent = (n: number, above: boolean) => {
    const change = dec.div(String(n), '100');
    const factor = above ? dec.add('1', change) : dec.sub('1', change);
    const price = dec.roundToStep(dec.mul(position.averageEntryPrice, factor), tick);
    return dec.cmp(price, tick) < 0 ? tick : price;
  };
  const long = position.side === 'LONG';
  return {
    stopLoss: strategy.stopLossPercent === undefined ? null : atPercent(strategy.stopLossPercent, !long),
    takeProfit: strategy.takeProfitPercent === undefined ? null : atPercent(strategy.takeProfitPercent, long),
    trailingDistance: null,
  };
}

export function trailingStop(side: 'BUY' | 'SELL', anchor: Decimal, distance: Decimal, tick: Decimal, fixed: Decimal | null): Decimal {
  const sell = side === 'SELL';
  const raw = sell ? dec.floorToStep(dec.sub(anchor, distance), tick) : dec.ceilToStep(dec.add(anchor, distance), tick);
  if (fixed && (sell ? dec.cmp(fixed, raw) > 0 : dec.cmp(fixed, raw) < 0)) return fixed;
  return dec.cmp(raw, tick) < 0 ? tick : raw;
}

type SyncProtection = {
  accountId: string; userId: string; symbolId: string; position: PositionState | null;
  orders: OrderRow[]; now: Date; tick: Decimal; execution: ExecutionSettings;
  requested?: Protection; reference?: Decimal; entry?: OrderRow; quote?: Quote;
  /** Keep a partially executed leg in the group while its sibling is still working. */
  filledOrderId?: string;
};

/**
 * Keeps at most one stop and one take profit working, each covering the remaining position.
 * Caller holds the account and existing order locks, then the position lock. A new entry can
 * replace the prices. Other fills keep the working prices and the trailing anchor.
 */
export async function syncProtection(tx: Tx, ledger: LedgerWriter, input: SyncProtection) {
  const { accountId, userId, symbolId, position, now, tick, execution, requested, entry, quote } = input;
  const orders = [];
  for (const order of input.orders) {
    if (isExpired(order, now)) await endOrder(tx, ledger, order, 'EXPIRED', 'Order reached its expiry', now);
    else orders.push(order);
  }
  const desired = requested ?? protectionOf(orders);
  const side = position?.side === 'LONG' ? 'SELL' : 'BUY';
  const group = orders.find(o => o.ocoGroup)?.ocoGroup ?? crypto.randomUUID();
  const parent = entry ?? orders.find(o => o.parentOrderId);
  const parentOrderId = entry?.id ?? parent?.parentOrderId ?? null;
  for (const orderType of ['STOP_MARKET', 'LIMIT'] as const) {
    const stop = orderType === 'STOP_MARKET';
    const price = stop ? null : desired.takeProfit;
    const distance = stop ? desired.trailingDistance : null;
    const fixed = stop ? desired.stopLoss : null;
    const candidates = orders.filter(o => o.orderType === orderType);
    const existing = candidates.find(o => o.id === input.filledOrderId) ?? candidates[0];
    const keep = position && (price || fixed || distance) ? existing : undefined;
    for (const other of candidates) {
      if (other !== keep) await endOrder(tx, ledger, other, 'CANCELLED', position ? 'Protection removed' : 'Position closed', now);
    }
    if (!position || !(price || fixed || distance)) continue;

    // Replacing a trail starts from the new reference. Resizing it leaves its high/low intact.
    const sameDistance = !!distance && !!keep?.trailingDistance && dec.cmp(distance, keep.trailingDistance) === 0;
    const preserveAnchor = sameDistance && (!requested || !entry);
    const anchor = distance ? (preserveAnchor ? keep?.trailingAnchor : null) ?? input.reference ?? position.averageEntryPrice : null;
    const stopPrice = distance ? trailingStop(side, anchor!, distance, tick, fixed) : fixed;
    const oldPrice = stop ? keep?.stopPrice : keep?.price;
    const newPrice = stop ? stopPrice : price;
    const changed = dec.cmp(oldPrice ?? '0', newPrice ?? '0') !== 0;
    const metadata = keep?.metadata as OrderMetadata | undefined;
    const trailRevision = distance && !preserveAnchor ? crypto.randomUUID() : metadata?.trailRevision;
    const values = {
      price, stopPrice, stopLoss: distance ? fixed : null, trailingDistance: distance, trailingAnchor: anchor,
      quantity: dec.add(position.quantity, keep?.filledQuantity ?? '0'), ocoGroup: group,
      ...(parent && { parentOrderId, strategyInstanceId: parent.strategyInstanceId, strategyVersionId: parent.strategyVersionId }),
      ...(requested && {
        ...(changed && { triggeredAt: null }),
        metadata: { ...metadata, execution: metadata?.execution ?? execution, trailRevision, ...(quote && changed && { protectionAfter: quote.time }) },
      }),
    };
    if (keep) {
      await tx.update(paperOrders).set(values).where(eq(paperOrders.id, keep.id));
    } else {
      await tx.insert(paperOrders).values({
        ...values, paperAccountId: accountId, userId, symbolId, side, orderType, status: 'OPEN', source: 'PROTECTIVE', reduceOnly: true,
        metadata: { execution, trailRevision, ...(quote && { protectionAfter: quote.time }) }, createdAt: now,
      });
    }
  }
}

type FillProtection = {
  order: OrderRow; linked: OrderRow[]; position: PositionState | null; previousClosed: boolean;
  opened: boolean; newPosition: boolean; now: Date; tick: Decimal; execution: ExecutionSettings; quote: Quote; forex: boolean;
  /** Updated row when this fill leaves an executable remainder of the order. */
  remainder?: OrderRow;
};

export async function syncProtectionAfterFill(tx: Tx, ledger: LedgerWriter, input: FillProtection) {
  const { order, linked, position, previousClosed, opened, newPosition, now, tick, execution, quote, forex, remainder } = input;
  const working: OrderRow[] = [];
  for (const other of linked) {
    // A stop or target for part of the position leaves its sibling protecting the rest.
    const siblingFilled = !remainder && !position && order.ocoGroup !== null && other.ocoGroup === order.ocoGroup;
    if (siblingFilled || (previousClosed && other.reduceOnly)) {
      await endOrder(tx, ledger, other, 'CANCELLED', siblingFilled ? 'Other order in its OCO group filled' : 'Position closed', now);
    } else if (other.source === 'PROTECTIVE') working.push(other);
  }

  if (!position) return;
  if (remainder?.source === 'PROTECTIVE') working.push(remainder);
  const requested = opened && (dec.isZero(order.filledQuantity) || newPosition) ? entryProtection(order, position, tick) : undefined;
  if (!working.length && !requested) return;
  await syncProtection(tx, ledger, {
    accountId: order.paperAccountId, userId: order.userId, symbolId: order.symbolId, position,
    orders: working, now, tick, execution, requested, entry: requested ? order : undefined,
    reference: triggerPrice(position.side === 'LONG' ? 'SELL' : 'BUY', quote, forex), quote, filledOrderId: remainder?.id,
  });
}
