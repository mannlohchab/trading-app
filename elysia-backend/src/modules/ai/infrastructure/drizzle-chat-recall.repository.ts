// DrizzleChatRecallRepository: search past chats and manage rolling summaries.
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { aiConversationSummaries, conversations, messages } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import { stripToolMarkup } from '../domain/tool-markup';
import type { ChatRecallRepository, PastChatHit, PastChatMessage } from '../application/memory-ports';

/** Escape ILIKE special characters so the word is matched literally. */
const escapeIlike = (word: string) => word.replace(/[%_\\]/g, c => `\\${c}`);

/** Extract at most 6 search words (letters/digits, min 2 chars each). */
function parseWords(query: string): string[] {
  return (query.match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(w => w.length >= 2)
    .slice(0, 6);
}

/** Flatten newlines/tabs to spaces. */
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Build a ~200-character snippet centred on the first occurrence of the first word.
 * "…" is added where text was cut.
 */
function snippet(text: string, words: string[]): string {
  const first = words[0] ?? '';
  const idx = first ? text.toLowerCase().indexOf(first.toLowerCase()) : -1;
  const radius = 100;
  let start = Math.max(0, idx === -1 ? 0 : idx - radius);
  let end = Math.min(text.length, start + radius * 2);
  // Adjust start if end moved
  start = Math.max(0, end - radius * 2);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return prefix + text.slice(start, end).trim() + suffix;
}

export class DrizzleChatRecallRepository implements ChatRecallRepository {
  constructor(private readonly db: AppDatabase) {}

  async search(
    userId: string,
    opts: { query: string; exceptConversationId?: string; limit: number },
  ): Promise<PastChatHit[]> {
    const words = parseWords(opts.query);
    if (words.length === 0) return [];

    // Build word-match conditions: every word must appear in the content (ILIKE '%word%').
    const wordConditions = words.map(w => ilike(messages.content, `%${escapeIlike(w)}%`));

    const baseWhere = and(
      eq(conversations.userId, userId),
      ne(conversations.status, 'DELETED'),
      // Only user and assistant messages.
      or(eq(messages.role, 'USER'), eq(messages.role, 'ASSISTANT')),
      // Not the current conversation.
      opts.exceptConversationId
        ? ne(conversations.id, opts.exceptConversationId)
        : undefined,
      ...wordConditions,
    );

    // Fetch more than limit so we can cap at 2 per conversation and still reach limit.
    const fetchLimit = opts.limit * 6;

    const rows = await this.db
      .select({
        conversationId: conversations.id,
        title: conversations.title,
        messageId: messages.id,
        role: messages.role,
        content: messages.content,
        at: messages.createdAt,
      })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(baseWhere)
      .orderBy(desc(messages.createdAt))
      .limit(fetchLimit);

    // Keep at most 2 hits per conversation, limit in total.
    const countPerConv = new Map<string, number>();
    const hits: PastChatHit[] = [];
    for (const row of rows) {
      if (hits.length >= opts.limit) break;
      const count = countPerConv.get(row.conversationId) ?? 0;
      if (count >= 2) continue;
      countPerConv.set(row.conversationId, count + 1);
      const cleanText = flat(stripToolMarkup(row.content));
      hits.push({
        conversationId: row.conversationId,
        title: row.title,
        messageId: row.messageId,
        role: row.role as 'USER' | 'ASSISTANT',
        at: row.at,
        snippet: snippet(cleanText, words),
      });
    }
    return hits;
  }

  async read(
    userId: string,
    conversationId: string,
    limit: number,
  ): Promise<{ title: string | null; summary: string | null; messages: PastChatMessage[] } | null> {
    // Reject non-UUID ids immediately to avoid Postgres errors.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(conversationId)) {
      return null;
    }

    const [conv] = await this.db
      .select({ id: conversations.id, title: conversations.title })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          eq(conversations.userId, userId),
          ne(conversations.status, 'DELETED'),
        ),
      )
      .limit(1);

    if (!conv) return null;

    // Fetch the last `limit` USER/ASSISTANT messages, oldest-first.
    const rows = await this.db
      .select({
        id: messages.id,
        role: messages.role,
        content: messages.content,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversationId),
          or(eq(messages.role, 'USER'), eq(messages.role, 'ASSISTANT')),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(limit);

    // Reverse to get oldest-first.
    const chatMessages: PastChatMessage[] = rows.reverse().map(r => ({
      id: r.id,
      role: r.role as 'USER' | 'ASSISTANT',
      content: r.content,
      createdAt: r.createdAt,
    }));

    const summaryRow = await this.getSummary(conversationId);

    return {
      title: conv.title,
      summary: summaryRow?.summary ?? null,
      messages: chatMessages,
    };
  }

  async getSummary(conversationId: string): Promise<{ summary: string; through: Date } | null> {
    const [row] = await this.db
      .select({
        summary: aiConversationSummaries.summary,
        through: aiConversationSummaries.through,
      })
      .from(aiConversationSummaries)
      .where(eq(aiConversationSummaries.conversationId, conversationId))
      .limit(1);

    return row ?? null;
  }

  async setSummary(conversationId: string, summary: string, through: Date): Promise<void> {
    // Upsert: insert or replace on conflict with the primary key.
    await this.db
      .insert(aiConversationSummaries)
      .values({ conversationId, summary, through })
      .onConflictDoUpdate({
        target: aiConversationSummaries.conversationId,
        set: { summary, through, updatedAt: sql`now()` },
      });
  }

  async unsummarised(
    conversationId: string,
    opts: { after: Date | null; keepLast: number; limit: number },
  ): Promise<PastChatMessage[]> {
    // Find the IDs of the newest `keepLast` USER/ASSISTANT messages so we can exclude them.
    const newestIds = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversationId),
          or(eq(messages.role, 'USER'), eq(messages.role, 'ASSISTANT')),
        ),
      )
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(opts.keepLast);

    const excludeIds = newestIds.map(r => r.id);

    const whereClause = and(
      eq(messages.conversationId, conversationId),
      or(eq(messages.role, 'USER'), eq(messages.role, 'ASSISTANT')),
      // Exclude the newest keepLast messages.
      excludeIds.length > 0 ? notInArray(messages.id, excludeIds) : undefined,
      // Only messages created after the `after` date (the last summarised message's createdAt).
      opts.after ? gt(messages.createdAt, opts.after) : undefined,
    );

    const rows = await this.db
      .select({
        id: messages.id,
        role: messages.role,
        content: messages.content,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(whereClause)
      .orderBy(asc(messages.createdAt), asc(messages.id))
      .limit(opts.limit);

    return rows.map(r => ({
      id: r.id,
      role: r.role as 'USER' | 'ASSISTANT',
      content: r.content,
      createdAt: r.createdAt,
    }));
  }
}
