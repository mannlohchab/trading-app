import { index, jsonb, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from '../columns';
import { users } from '../identity/users';

/** A named setup a trader tags trades with, with an optional checklist of rules to confirm. */
export const replayPlaybooks = pgTable(
  'replay_playbooks',
  {
    id: id(),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: varchar({ length: 60 }).notNull(),
    description: text(),
    /** Array of checklist item labels. */
    checklist: jsonb().$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [index('replay_playbooks_user_idx').on(t.userId, t.createdAt)],
);

export type ReplayPlaybookRow = typeof replayPlaybooks.$inferSelect;
