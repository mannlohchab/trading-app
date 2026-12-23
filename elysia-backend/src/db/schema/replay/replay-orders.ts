import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { amount, createdAt, id, unixMs } from '../columns';
import { users } from '../identity/users';
import { replaySessions } from './replay-sessions';

/**
 * An order that was cancelled before it filled (filled ones show up as trades). Upserted by
 * (session_id, symbol_key, order_id): the client numbers orders per symbol.
 */
export const replayOrders = pgTable(
  'replay_orders',
  {
    id: id(),
    sessionId: uuid().notNull().references(() => replaySessions.id, { onDelete: 'cascade' }),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    symbolKey: varchar({ length: 40 }).notNull(),
    orderId: integer().notNull(),
    /** BUY or SELL. */
    side: varchar({ length: 4 }).notNull(),
    orderType: varchar({ length: 12 }).notNull(),
    qty: amount().notNull(),
    price: amount(),
    /** Replay (chart) times, Unix milliseconds. */
    placedTime: unixMs().notNull(),
    cancelledTime: unixMs().notNull(),
    createdAt: createdAt(),
  },
  t => [
    check('replay_orders_qty_chk', sql`${t.qty} > 0`),
    uniqueIndex('replay_orders_session_order_uq').on(t.sessionId, t.symbolKey, t.orderId),
    index('replay_orders_user_idx').on(t.userId, t.createdAt),
  ],
);
