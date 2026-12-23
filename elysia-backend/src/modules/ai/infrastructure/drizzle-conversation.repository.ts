import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, not, notLike, or, sql } from 'drizzle-orm';
import { conversations, messages } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import { historyReferences, stripReferenceEcho } from '../domain/tool-context';
import type { Conversation, ConversationRepository, MessageMetadata, StoredMessage } from '../application/ports';

type MessageRow = typeof messages.$inferSelect;
const toMessage = (r: MessageRow): StoredMessage => ({
  id: r.id, conversationId: r.conversationId, role: r.role, content: r.role === 'ASSISTANT' ? stripReferenceEcho(r.content) : r.content, metadata: r.metadata as MessageMetadata,
  modelProvider: r.modelProvider, modelName: r.modelName, tokenUsage: r.tokenUsage, createdAt: r.createdAt,
});
const toConversation = (r: typeof conversations.$inferSelect): Conversation => ({
  id: r.id, title: r.title, page: r.page, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
});

/** Messages before `m` in (created_at, id) order, the order the chat is shown in. */
const earlierThan = (m: Pick<StoredMessage, 'id' | 'createdAt'>) =>
  or(lt(messages.createdAt, m.createdAt), and(eq(messages.createdAt, m.createdAt), lt(messages.id, m.id)))!;

export class DrizzleConversationRepository implements ConversationRepository {
  constructor(private readonly db: AppDatabase) {}

  async recentActivity(userId: string, { since, except }: { since: Date; except?: string }) {
    const mine = and(eq(conversations.userId, userId), ne(conversations.status, 'DELETED'));
    const symbol = sql<string>`upper(call->'arguments'->>'symbol')`;
    const timeframe = sql<string | null>`call->'arguments'->>'timeframe'`;
    const [topics, markets] = await Promise.all([
      this.db.select({ title: conversations.title, at: conversations.updatedAt }).from(conversations)
        // Messages sent by the tracking button are not something the user asked.
        .where(and(mine, gte(conversations.updatedAt, since), isNotNull(conversations.title), notLike(conversations.title, 'Active tracking:%'), except ? ne(conversations.id, except) : undefined))
        .orderBy(desc(conversations.updatedAt)).limit(4),
      this.db.select({ symbol, timeframe, uses: sql<number>`count(*)::int` })
        .from(messages)
        .innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .innerJoin(sql`jsonb_array_elements(case when jsonb_typeof(${messages.metadata}->'toolCalls') = 'array' then ${messages.metadata}->'toolCalls' else '[]'::jsonb end) as call`, sql`true`)
        .where(and(mine, eq(messages.role, 'ASSISTANT'), gte(messages.createdAt, since), sql`call->>'ok' = 'true'`, sql`${symbol} ~ '^[A-Z0-9]{2,30}$'`))
        .groupBy(symbol, timeframe).orderBy(sql`3 desc`, sql`1`).limit(5),
    ]);
    return { topics: topics.map(t => ({ title: t.title!, at: t.at })), markets };
  }

  async create(userId: string, title: string | null, page: string | null = null) {
    const [row] = await this.db.insert(conversations).values({ userId, title, page }).returning();
    return toConversation(row!);
  }

  async find(userId: string, id: string) {
    const [row] = await this.db.select().from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId), ne(conversations.status, 'DELETED')));
    return row ? toConversation(row) : null;
  }

  async list(userId: string, { status, limit, before, page }: { status: 'ACTIVE' | 'ARCHIVED'; limit: number; before?: Date; page?: string }) {
    // Chats from before pages had their own belong to the main AI chat.
    const onPage = page === undefined ? undefined : page === 'home' ? or(eq(conversations.page, page), isNull(conversations.page)) : eq(conversations.page, page);
    const rows = await this.db.select().from(conversations)
      .where(and(eq(conversations.userId, userId), eq(conversations.status, status), before ? lt(conversations.updatedAt, before) : undefined, onPage))
      .orderBy(desc(conversations.updatedAt))
      .limit(limit);
    return rows.map(toConversation);
  }

  async update(userId: string, id: string, changes: { title?: string; status?: Conversation['status'] }) {
    const [row] = await this.db.update(conversations).set(changes)
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId), ne(conversations.status, 'DELETED')))
      .returning();
    return row ? toConversation(row) : null;
  }

  async messages(conversationId: string, { limit, beforeId }: { limit: number; beforeId?: string }) {
    let cursor = undefined;
    if (beforeId) {
      const [anchor] = await this.db.select({ createdAt: messages.createdAt, id: messages.id }).from(messages)
        .where(and(eq(messages.id, beforeId), eq(messages.conversationId, conversationId)));
      if (!anchor) return [];
      // (created_at, id) keyset so equal timestamps page correctly.
      cursor = or(lt(messages.createdAt, anchor.createdAt), and(eq(messages.createdAt, anchor.createdAt), lt(messages.id, anchor.id)));
    }
    const rows = await this.db.select().from(messages)
      .where(and(eq(messages.conversationId, conversationId), cursor))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(limit);
    return rows.reverse().map(toMessage);
  }

  async history(conversationId: string, limit: number, before?: Pick<StoredMessage, 'id' | 'createdAt'>) {
    const rows = await this.db.select({ role: messages.role, content: messages.content, metadata: messages.metadata }).from(messages)
      .where(and(eq(messages.conversationId, conversationId), inArray(messages.role, ['USER', 'ASSISTANT']), before ? earlierThan(before) : undefined))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(limit);
    return rows.reverse().map(row => row.role === 'ASSISTANT'
      ? { role: 'ASSISTANT' as const, content: stripReferenceEcho(row.content), references: historyReferences(row.metadata as MessageMetadata) }
      : { role: 'USER' as const, content: row.content, ...((row.metadata as MessageMetadata).attachments?.length && { attachments: (row.metadata as MessageMetadata).attachments }) })
      // Card-only replies stay for their references; the service sends only messages with text.
      .filter(row => row.content.length > 0 || row.references?.length);
  }

  async addMessage(input: Parameters<ConversationRepository['addMessage']>[0]) {
    const [row] = await this.db.insert(messages).values({
      ...(input.id && { id: input.id }),
      conversationId: input.conversationId,
      role: input.role,
      content: input.content,
      metadata: (input.metadata ?? {}) as Record<string, unknown>,
      modelProvider: input.modelProvider,
      modelName: input.modelName,
      tokenUsage: input.tokenUsage,
    }).returning();
    return toMessage(row!);
  }

  async findMessage(userId: string, conversationId: string, messageId: string) {
    const [row] = await this.db.select({ m: messages }).from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(and(eq(messages.id, messageId), eq(messages.conversationId, conversationId), eq(conversations.userId, userId), ne(conversations.status, 'DELETED')));
    return row ? toMessage(row.m) : null;
  }

  async updateMessageMetadata(messageId: string, metadata: MessageMetadata) {
    await this.db.update(messages).set({ metadata: metadata as Record<string, unknown> }).where(eq(messages.id, messageId));
  }

  async deleteMessage(messageId: string) {
    await this.db.delete(messages).where(eq(messages.id, messageId));
  }

  async deleteRange(conversationId: string, from: Pick<StoredMessage, 'id' | 'createdAt'>, before: Pick<StoredMessage, 'id' | 'createdAt'>) {
    const rows = await this.db.delete(messages)
      .where(and(eq(messages.conversationId, conversationId), not(earlierThan(from)), earlierThan(before)))
      .returning({ id: messages.id });
    return rows.length;
  }

  async touch(conversationId: string) {
    await this.db.update(conversations).set({ updatedAt: sql`now()` }).where(eq(conversations.id, conversationId));
  }
}
