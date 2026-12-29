import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, uuid, varchar } from 'drizzle-orm/pg-core';
import { amount, createdAt, id, timestamptz, updatedAt } from '../columns';
import { users } from '../identity/users';

/** A prop firm challenge: the rules the account must keep, and where it stands. */
export type PaperChallenge = {
  profitTargetPct: number;
  maxDailyLossPct: number;
  maxTotalLossPct: number;
  /** What the daily loss limit does: fail the challenge (also when absent), or stop new trades until the day ends. */
  dailyLimitAction?: 'FAIL' | 'PAUSE';
  /** Set once a PAUSE limit is hit: no new trades before this time (unix ms). */
  pausedUntil?: number;
  status: 'ACTIVE' | 'PASSED' | 'FAILED';
  /** The trading day (its 17:00 New York close, unix ms) and the equity it started with. */
  dayEnd: number;
  dayStartEquity: string;
  /** The highest and worst figures seen at the two-second looks. Absent until the first one on older accounts. */
  record?: { peakBalance: string; peakEquity: string; dayWorstLoss: string; worstDailyLoss: string };
  endedAt?: string;
  reason?: 'PROFIT_TARGET' | 'DAILY_LOSS' | 'MAX_LOSS';
};

export const paperAccounts = pgTable(
  'paper_accounts',
  {
    id: id(),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: varchar({ length: 100 }).notNull(),
    initialBalance: amount().notNull(),
    /** Cash: initial deposit + realized P/L − fees. Every change has a ledger entry. */
    currentBalance: amount().notNull(),
    /** Cash set aside for open orders and as collateral for open positions. Available = current − reserved. */
    reservedBalance: amount().notNull().default(sql`0`),
    /** Running totals, reconciled against the ledger. */
    realizedPnl: amount().notNull().default(sql`0`),
    totalFees: amount().notNull().default(sql`0`),
    /** Overnight costs paid minus credits received, in the account currency. */
    totalSwap: amount().notNull().default(sql`0`),
    /** Leverage of new forex and gold positions (10 = 1:10). Open positions keep the margin they were opened with. */
    forexLeverage: integer().notNull().default(10),
    /** Leverage of new crypto positions; 1 = fully paid, as on a spot account. */
    cryptoLeverage: integer().notNull().default(1),
    /** Forex pricing: STANDARD pays in the spread, RAW gets a tighter spread and pays a commission per lot. */
    accountType: varchar({ length: 10, enum: ['STANDARD', 'RAW'] }).notNull().default('STANDARD'),
    /** Null for a demo account. */
    challenge: jsonb().$type<PaperChallenge>(),
    /** When the margin level last fell to the margin-call level; cleared once it recovers. */
    marginCallAt: timestamptz(),
    /** Sequence number of the latest ledger entry (entries are numbered 1, 2, 3, … per account). */
    ledgerSequence: integer().notNull().default(0),
    currency: varchar({ length: 10 }).notNull().default('USDT'),
    status: varchar({ length: 20, enum: ['ACTIVE', 'PAUSED', 'CLOSED', 'ARCHIVED'] }).notNull().default('ACTIVE'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    closedAt: timestamptz(),
  },
  t => [
    check('paper_accounts_initial_balance_chk', sql`${t.initialBalance} >= 0`),
    check('paper_accounts_status_chk', sql`${t.status} IN ('ACTIVE', 'PAUSED', 'CLOSED', 'ARCHIVED')`),
    check('paper_accounts_leverage_chk', sql`${t.forexLeverage} BETWEEN 1 AND 1000 AND ${t.cryptoLeverage} BETWEEN 1 AND 100`),
    check('paper_accounts_type_chk', sql`${t.accountType} IN ('STANDARD', 'RAW')`),
    check('paper_accounts_reserved_chk', sql`${t.reservedBalance} >= 0 AND ${t.totalFees} >= 0`),
    index('paper_accounts_user_created_idx').on(t.userId, t.createdAt.desc().nullsFirst()),
  ],
);

export type PaperAccount = typeof paperAccounts.$inferSelect;
export type NewPaperAccount = typeof paperAccounts.$inferInsert;
