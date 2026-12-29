import { check, index, jsonb, pgTable, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createdAt, id, updatedAt } from '../columns';
import { users } from '../identity/users';

/**
 * What the app noticed in the user's own replay trades (domain/insights, domain/trading-patterns):
 * a pattern with the numbers behind it. Computed from the trades, never written by a model. The
 * user confirms or dismisses each one; a dismissed pattern is kept so it is not shown again.
 */
export const aiInsights = pgTable(
  'ai_insights',
  {
    id: id(),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** Stable name of the pattern, e.g. "side:SHORT:weak"; one row per user and key. */
    key: varchar({ length: 80 }).notNull(),
    title: varchar({ length: 120 }).notNull(),
    detail: varchar({ length: 600 }).notNull(),
    /** The numbers and trade ids the pattern rests on (InsightEvidence). */
    evidence: jsonb().notNull(),
    /** NEW | CONFIRMED | DISMISSED. */
    status: varchar({ length: 12 }).notNull().default('NEW'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    uniqueIndex('ai_insights_user_key_idx').on(t.userId, t.key),
    index('ai_insights_user_updated_idx').on(t.userId, t.updatedAt),
    check('ai_insights_status_chk', sql`${t.status} in ('NEW', 'CONFIRMED', 'DISMISSED')`),
    check('ai_insights_title_chk', sql`length(btrim(${t.title})) > 0`),
  ],
);

export type AiInsightRow = typeof aiInsights.$inferSelect;
