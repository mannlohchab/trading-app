import { sql } from 'drizzle-orm';
import { boolean, check, customType, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from '../columns';
import { users } from '../identity/users';

const bytea = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' });

/**
 * A trading journal laid out like a Notion database: a page (cover, icon, title, description) with
 * a table whose columns the user defines. `columns` and `view` are validated by the journal module
 * (modules/journal/domain); Postgres keeps them as JSON.
 */
export const journals = pgTable(
  'journals',
  {
    id: id(),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    title: varchar({ length: 120 }).notNull(),
    /** One emoji, or null. */
    icon: varchar({ length: 16 }),
    description: varchar({ length: 2000 }),
    /** { kind: 'gradient', value } or { kind: 'image', imageId }; null = no cover. */
    cover: jsonb(),
    columns: jsonb().notNull(),
    /** Sorts, filters and hidden columns of the table view. */
    view: jsonb().notNull().default({}),
    position: integer().notNull().default(0),
    /** The journal the Journal page opens and screenshots go to; at most one per user. */
    isMain: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    index('journals_user_position_idx').on(t.userId, t.position),
    uniqueIndex('journals_user_main_idx').on(t.userId).where(sql`${t.isMain}`),
  ],
);

/** One row of a journal: `values` maps column id to the cell value. `position` orders rows (fractional, so a row can go between two). */
export const journalEntries = pgTable(
  'journal_entries',
  {
    id: id(),
    journalId: uuid().notNull().references(() => journals.id, { onDelete: 'cascade' }),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    position: doublePrecision().notNull(),
    values: jsonb().notNull().default({}),
    /** Set when the row is deleted; it can be brought back until it is purged. */
    deletedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [index('journal_entries_journal_position_idx').on(t.journalId, t.position)],
);

/** Trade screenshots and cover pictures, stored in Postgres like community post images. */
export const journalImages = pgTable(
  'journal_images',
  {
    id: id(),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    journalId: uuid().notNull().references(() => journals.id, { onDelete: 'cascade' }),
    /** The row it belongs to; null for the journal's cover. Deleted with the row. */
    entryId: uuid().references(() => journalEntries.id, { onDelete: 'cascade' }),
    contentType: text().notNull(),
    byteSize: integer().notNull(),
    data: bytea().notNull(),
    createdAt: createdAt(),
  },
  t => [
    index('journal_images_user_idx').on(t.userId),
    index('journal_images_entry_idx').on(t.entryId),
    check('journal_images_type_chk', sql`${t.contentType} IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif')`),
    check('journal_images_size_chk', sql`${t.byteSize} BETWEEN 1 AND 3000000 AND octet_length(${t.data}) = ${t.byteSize}`),
  ],
);

export type JournalRow = typeof journals.$inferSelect;
export type JournalEntryRow = typeof journalEntries.$inferSelect;
