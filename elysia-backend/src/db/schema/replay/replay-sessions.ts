import { sql } from 'drizzle-orm';
import { type AnyPgColumn, check, index, integer, jsonb, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core';
import { amount, createdAt, id, timestamptz, unixMs, updatedAt } from '../columns';
import { replayMode, replayStatus } from '../enums';
import { users } from '../identity/users';

/**
 * A named manual-backtest session: one historical range replayed bar by bar with a virtual
 * balance. The client owns the simulation (fills, clock); the server stores settings, the opaque
 * replay state and the trades, and enforces prop rules on what it receives.
 */
export const replaySessions = pgTable(
  'replay_sessions',
  {
    id: id(),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: varchar({ length: 100 }).notNull(),
    /** The trader's own note about what this session tests. */
    description: text(),
    mode: replayMode().notNull().default('practice'),
    status: replayStatus().notNull().default('ACTIVE'),
    currency: varchar({ length: 10 }).notNull().default('USD'),
    startingBalance: amount().notNull(),
    /** Inclusive replay range, Unix milliseconds. */
    rangeStart: unixMs().notNull(),
    rangeEnd: unixMs().notNull(),
    /** Terminal instrument keys (e.g. "FX:EURUSD"): 1–6 of them, shared by every chart in the session. */
    symbols: jsonb().$type<string[]>().notNull(),
    /** {spread?, commissionPerLot?, commissionPct?} — how costs are charged to the session. */
    costs: jsonb().notNull().default({}),
    /** {defaultRiskPct?, autoBreakevenR?} — per-session risk defaults. */
    risk: jsonb().notNull().default({}),
    /** {profitTargetPct, maxDailyLossPct, maxTotalLossPct}; required when mode is 'prop'. */
    propRules: jsonb(),
    /** Replay position, Unix milliseconds; starts at range_start and only moves forward. */
    clockTime: unixMs().notNull(),
    /** Opaque client-side replay state; capped at 512 KB by the application layer. */
    state: jsonb().notNull().default({}),
    shareToken: text().unique(),
    /** Set when the user presses Start session; null while the session is only set up. */
    startedAt: timestamptz(),
    /** Set when the session is finished (button or range end); a finished session is read-only. */
    finishedAt: timestamptz(),
    /** Re-attempts point at the first attempt of the family; null on the first attempt itself. */
    attemptOf: uuid().references((): AnyPgColumn => replaySessions.id, { onDelete: 'set null' }),
    attemptNo: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    check('replay_sessions_range_chk', sql`${t.rangeStart} < ${t.rangeEnd}`),
    check('replay_sessions_balance_chk', sql`${t.startingBalance} > 0`),
    check('replay_sessions_symbols_chk', sql`jsonb_array_length(${t.symbols}) BETWEEN 1 AND 6`),
    check('replay_sessions_description_chk', sql`length(coalesce(${t.description}, '')) <= 2000`),
    index('replay_sessions_user_idx').on(t.userId, t.updatedAt),
    index('replay_sessions_attempt_idx').on(t.attemptOf),
  ],
);

export type ReplaySessionRow = typeof replaySessions.$inferSelect;
export type NewReplaySessionRow = typeof replaySessions.$inferInsert;
