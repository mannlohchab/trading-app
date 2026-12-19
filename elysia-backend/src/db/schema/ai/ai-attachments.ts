import { sql } from 'drizzle-orm';
import { check, customType, index, integer, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core';
import { createdAt, id, timestamptz } from '../columns';
import { users } from '../identity/users';
import { conversations } from './conversations';
import { messages } from './messages';

const bytea = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' });

/**
 * Files the user gave the assistant: pictures, PDFs and text files. Kept after the chat they came
 * with is deleted, so the assistant can look back at earlier uploads. `text` is what was read out
 * of a document; `summary` is what the assistant wrote about the file once, for later turns.
 */
export const aiAttachments = pgTable(
  'ai_attachments',
  {
    id: id(),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid().references(() => conversations.id, { onDelete: 'set null' }),
    /** The question it was sent with; null until it is sent. */
    messageId: uuid().references(() => messages.id, { onDelete: 'set null' }),
    kind: varchar({ length: 10, enum: ['image', 'document'] }).notNull(),
    fileName: varchar({ length: 200 }).notNull(),
    contentType: varchar({ length: 80 }).notNull(),
    byteSize: integer().notNull(),
    data: bytea().notNull(),
    text: text(),
    pages: integer(),
    summary: varchar({ length: 2000 }),
    status: varchar({ length: 12, enum: ['processing', 'ready', 'failed'] }).notNull().default('processing'),
    /** Set once the file has gone with a question; files never sent are pruned. */
    sentAt: timestamptz(),
    createdAt: createdAt(),
  },
  t => [
    index('ai_attachments_user_created_idx').on(t.userId, t.createdAt.desc()),
    index('ai_attachments_message_idx').on(t.messageId),
    check('ai_attachments_size_chk', sql`${t.byteSize} BETWEEN 1 AND 10000000 AND octet_length(${t.data}) = ${t.byteSize}`),
  ],
);

export type AiAttachmentRow = typeof aiAttachments.$inferSelect;
