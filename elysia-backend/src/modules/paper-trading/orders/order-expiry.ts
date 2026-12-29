import { and, inArray, lte } from 'drizzle-orm';
import { paperOrders } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import { DAY_MS, nextNewYorkClose } from '../execution/new-york-close';
import { PaperError } from '../paper-trading.errors';
import { OPEN_STATUSES } from './order.repository';

export type TimeInForce = typeof paperOrders.$inferSelect['timeInForce'];

/** `nextOpen` is set while the market is closed: a DAY order then lasts through the first day it can trade. */
export function orderExpiry(tif: TimeInForce, expiresAt: string | null | undefined, now: Date, nextOpen: string | null = null): Date | null {
  if (tif === 'GTD') {
    const expiry = expiresAt ? new Date(expiresAt) : null;
    if (expiry && expiry > now && expiry.getTime() <= now.getTime() + 90 * DAY_MS) return expiry;
    throw new PaperError('INVALID_ORDER', 'Invalid order expiry.', { fields: { expiresAt: 'Choose a time in the future, at most 90 days away.' } });
  }
  if (expiresAt != null) throw new PaperError('INVALID_ORDER', 'Invalid order expiry.', { fields: { expiresAt: 'Only GTD orders take an expiry time.' } });
  return tif === 'DAY' ? new Date(nextNewYorkClose(nextOpen ? Date.parse(nextOpen) : now.getTime())) : null;
}

export const isExpired = (order: { expiresAt: Date | null }, now: Date) => order.expiresAt !== null && order.expiresAt <= now;

export function dueOrders(db: AppDatabase, now: Date) {
  return db.select({ id: paperOrders.id }).from(paperOrders)
    .where(and(inArray(paperOrders.status, OPEN_STATUSES), lte(paperOrders.expiresAt, now)));
}
