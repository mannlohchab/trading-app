import { index, pgTable, text, uniqueIndex, varchar } from 'drizzle-orm/pg-core';
import { createdAt, id, unixMs, updatedAt } from '../columns';
import { economicImpact } from '../enums';

/**
 * Historical economic calendar events (CPI, NFP, holidays, ...) kept beyond the weekly feed so a
 * replay can jump to a news event. Events are global, not per user: identity is
 * (source, event_time, currency, title), so re-importing the same file or the calendar's weekly
 * feed upserts instead of duplicating. Times are Unix milliseconds.
 */
export const economicEvents = pgTable(
  'economic_events',
  {
    id: id(),
    /** Publisher label ("Forex Factory", an import file's --source, ...). */
    source: text().notNull(),
    eventTime: unixMs().notNull(),
    currency: varchar({ length: 10 }).notNull(),
    title: text().notNull(),
    /** null when the source does not rate the event. */
    impact: economicImpact(),
    actual: text(),
    forecast: text(),
    previous: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    uniqueIndex('economic_events_source_time_curr_title_uq').on(t.source, t.eventTime, t.currency, t.title),
    index('economic_events_event_time_idx').on(t.eventTime),
    index('economic_events_currency_event_time_idx').on(t.currency, t.eventTime),
  ],
);

export type EconomicEventRow = typeof economicEvents.$inferSelect;
export type NewEconomicEventRow = typeof economicEvents.$inferInsert;
