import { check, index, pgTable, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createdAt, id, updatedAt } from '../columns';
import { users } from '../identity/users';

/**
 * What the user taught the assistant: their own strategies and setups, corrections of its
 * mistakes, how they want answers, and terms they define. Every lesson goes into the prompt of
 * every later turn, so the assistant works the way this trader does. Written by the assistant's
 * learn tool or by the user in Customize AI; the user can edit and delete each one.
 */
export const aiUserLessons = pgTable(
  'ai_user_lessons',
  {
    id: id(),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** STRATEGY | CORRECTION | STYLE | TERM (domain/lessons). */
    kind: varchar({ length: 16 }).notNull(),
    title: varchar({ length: 80 }).notNull(),
    content: varchar({ length: 1200 }).notNull(),
    /** AI when the assistant saved it from the chat, USER when typed in Customize AI. */
    source: varchar({ length: 8 }).notNull().default('AI'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    index('ai_user_lessons_user_created_idx').on(t.userId, t.createdAt),
    check('ai_user_lessons_kind_chk', sql`${t.kind} in ('STRATEGY', 'CORRECTION', 'STYLE', 'TERM')`),
    check('ai_user_lessons_source_chk', sql`${t.source} in ('AI', 'USER')`),
    check('ai_user_lessons_title_chk', sql`length(btrim(${t.title})) > 0`),
    check('ai_user_lessons_content_chk', sql`length(btrim(${t.content})) > 0`),
  ],
);

export type AiUserLessonRow = typeof aiUserLessons.$inferSelect;
