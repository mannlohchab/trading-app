import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { amount, createdAt, id, ratio, timestamptz, unixMs, updatedAt } from '../columns';
import { replayTradeSide } from '../enums';
import { users } from '../identity/users';
import { replaySessions } from './replay-sessions';

/**
 * One round trip in a replay session, upserted by (session_id, seq) so a client that retries a
 * save never doubles a trade. All money and price columns are NUMERIC: exact in the database,
 * converted at the HTTP edge. Entry/exit times are Unix milliseconds.
 */
export const replayTrades = pgTable(
  'replay_trades',
  {
    id: id(),
    sessionId: uuid().notNull().references(() => replaySessions.id, { onDelete: 'cascade' }),
    /** Owner (denormalised from the session for ownership checks and per-user queries). */
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** Client-assigned position number, unique within the session. */
    seq: integer().notNull(),
    symbolKey: varchar({ length: 40 }).notNull(),
    side: replayTradeSide().notNull(),
    qty: amount().notNull(),
    entryPrice: amount().notNull(),
    exitPrice: amount().notNull(),
    entryTime: unixMs().notNull(),
    exitTime: unixMs().notNull(),
    gross: amount().notNull(),
    charges: amount().notNull(),
    net: amount().notNull(),
    /** Risk in money at entry, for R multiples; null when the client did not size by risk. */
    initialRisk: amount(),
    rMultiple: ratio(),
    /** Maximum adverse/favourable excursion against the entry price. */
    mae: amount(),
    mfe: amount(),
    exitReason: varchar({ length: 100 }),
    /** How the entry was placed: market, limit, stop or stop_limit; null for trades saved before it was recorded. */
    entryType: varchar({ length: 12 }),
    /** Entry/exit legs (partials, scale-ins): one JSON object per fill. */
    legs: jsonb().notNull().default([]),
    voidedAt: timestamptz(),
    notes: text(),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    playbookId: text(),
    checklist: jsonb(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    check('replay_trades_seq_chk', sql`${t.seq} >= 0`),
    check('replay_trades_qty_chk', sql`${t.qty} > 0`),
    check('replay_trades_price_chk', sql`${t.entryPrice} > 0 AND ${t.exitPrice} >= 0`),
    check('replay_trades_exit_time_chk', sql`${t.exitTime} >= ${t.entryTime}`),
    check('replay_trades_notes_chk', sql`length(coalesce(${t.notes}, '')) <= 5000`),
    uniqueIndex('replay_trades_session_seq_uq').on(t.sessionId, t.seq),
    index('replay_trades_session_idx').on(t.sessionId, t.createdAt),
    index('replay_trades_user_idx').on(t.userId, t.createdAt),
  ],
);

export type ReplayTradeRow = typeof replayTrades.$inferSelect;
export type NewReplayTradeRow = typeof replayTrades.$inferInsert;
