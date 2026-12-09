import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, jsonb, pgTable, uuid, varchar } from 'drizzle-orm/pg-core';
import { timestamptz, updatedAt } from '../columns';
import { users } from '../identity/users';

/**
 * Documents the terminal saves per user: workspaces, watchlists, settings, chart and
 * indicator templates, scripts, strategies, journal entries and so on. `data` is whatever JSON the
 * terminal sends; the backend does not interpret it. Ids are numbers because the terminal treats them
 * as numbers.
 */
export const terminalDocs = pgTable(
  'terminal_docs',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    kind: varchar({ length: 40 }).notNull(),
    name: varchar({ length: 120 }).notNull(),
    data: jsonb().notNull(),
    visibility: varchar({ length: 12 }).notNull().default('private'),
    version: integer().notNull().default(1),
    updatedAt: updatedAt(),
  },
  t => [
    check('terminal_docs_visibility_chk', sql`${t.visibility} IN ('private', 'public', 'protected')`),
    index('terminal_docs_user_kind_idx').on(t.userId, t.kind, t.updatedAt.desc()),
    index('terminal_docs_library_idx').on(t.kind, t.visibility),
  ],
);

/** Earlier bodies of scripts and strategies, saved each time one is overwritten. */
export const terminalDocVersions = pgTable(
  'terminal_doc_versions',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    docId: bigint({ mode: 'number' }).notNull().references(() => terminalDocs.id, { onDelete: 'cascade' }),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    data: jsonb().notNull(),
    savedAt: timestamptz().notNull().defaultNow(),
  },
  t => [index('terminal_doc_versions_doc_idx').on(t.docId, t.version.desc())],
);

export type TerminalDocRow = typeof terminalDocs.$inferSelect;
