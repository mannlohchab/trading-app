import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, jsonb, pgTable, uuid, varchar } from 'drizzle-orm/pg-core';
import { timestamptz, updatedAt } from '../columns';
import { users } from '../identity/users';

/**
 * Documents the MWS Charts terminal saves per user: workspaces, watchlists, settings, chart and
 * indicator templates, scripts, strategies, journal entries and so on. `data` is whatever JSON the
 * terminal sends; the backend does not interpret it. Ids are numbers because the terminal treats them
 * as numbers.
 */
export const mwsDocs = pgTable(
  'mws_docs',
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
    check('mws_docs_visibility_chk', sql`${t.visibility} IN ('private', 'public', 'protected')`),
    index('mws_docs_user_kind_idx').on(t.userId, t.kind, t.updatedAt.desc()),
    index('mws_docs_library_idx').on(t.kind, t.visibility),
  ],
);

/** Earlier bodies of scripts and strategies, saved each time one is overwritten. */
export const mwsDocVersions = pgTable(
  'mws_doc_versions',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    docId: bigint({ mode: 'number' }).notNull().references(() => mwsDocs.id, { onDelete: 'cascade' }),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    data: jsonb().notNull(),
    savedAt: timestamptz().notNull().defaultNow(),
  },
  t => [index('mws_doc_versions_doc_idx').on(t.docId, t.version.desc())],
);

export type MwsDocRow = typeof mwsDocs.$inferSelect;
