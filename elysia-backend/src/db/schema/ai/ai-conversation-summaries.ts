import { pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { timestamptz, updatedAt } from '../columns';
import { conversations } from './conversations';

/**
 * What was said in a chat's messages that are too old to be sent to the model again
 * (domain/chat-summary). Its own table, not columns on conversations: every update there moves
 * updated_at, which orders the chat list.
 */
export const aiConversationSummaries = pgTable('ai_conversation_summaries', {
  conversationId: uuid().primaryKey().references(() => conversations.id, { onDelete: 'cascade' }),
  summary: text().notNull(),
  /** created_at of the newest message the summary covers. */
  through: timestamptz().notNull(),
  updatedAt: updatedAt(),
});

export type AiConversationSummaryRow = typeof aiConversationSummaries.$inferSelect;
