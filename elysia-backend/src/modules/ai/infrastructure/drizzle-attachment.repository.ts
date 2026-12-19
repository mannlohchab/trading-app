import { and, count, desc, eq, ilike, inArray, isNotNull, isNull, lt, notInArray, or, sum } from 'drizzle-orm';
import { aiAttachments, type AiAttachmentRow } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { Attachment, AttachmentRepository } from '../application/ports';

const A = aiAttachments;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every column but the bytes and the text. */
const meta = {
  id: A.id, userId: A.userId, conversationId: A.conversationId, messageId: A.messageId, kind: A.kind, fileName: A.fileName,
  contentType: A.contentType, byteSize: A.byteSize, pages: A.pages, summary: A.summary, status: A.status, sentAt: A.sentAt, createdAt: A.createdAt,
};
type MetaRow = Omit<AiAttachmentRow, 'data' | 'text'>;
const toAttachment = (r: MetaRow): Attachment => ({ ...r });

/** `%`, `_` and `\` typed by the user match themselves. */
const likePattern = (query: string) => `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;

/** About 240 characters of `text` around the first match of `query`. */
export function snippetAround(text: string | null, query: string | undefined): string | null {
  if (!text) return null;
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : 0;
  if (at < 0) return null;
  const start = Math.max(0, at - 80);
  const piece = text.slice(start, start + 240).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${piece}${start + 240 < text.length ? '…' : ''}`;
}

export class DrizzleAttachmentRepository implements AttachmentRepository {
  constructor(private readonly db: AppDatabase) {}

  async usage(userId: string) {
    const [row] = await this.db.select({ files: count(), bytes: sum(A.byteSize) }).from(A).where(eq(A.userId, userId));
    return { files: Number(row?.files ?? 0), bytes: Number(row?.bytes ?? 0) };
  }

  async save(input: Parameters<AttachmentRepository['save']>[0]) {
    const [row] = await this.db.insert(A).values({
      userId: input.userId, kind: input.kind, fileName: input.fileName, contentType: input.contentType,
      byteSize: input.bytes.length, data: input.bytes, text: input.text, pages: input.pages, status: input.status, summary: input.summary,
    }).returning(meta);
    return toAttachment(row!);
  }

  async find(userId: string, ids: string[]) {
    const valid = ids.filter(id => UUID.test(id));
    if (!valid.length) return [];
    const rows = await this.db.select(meta).from(A).where(and(eq(A.userId, userId), inArray(A.id, valid)));
    return rows.map(toAttachment);
  }

  async findWithText(userId: string, ids: string[]) {
    const valid = ids.filter(id => UUID.test(id));
    if (!valid.length) return [];
    const rows = await this.db.select({ ...meta, text: A.text }).from(A).where(and(eq(A.userId, userId), inArray(A.id, valid)));
    return rows.map(r => ({ ...toAttachment(r), text: r.text }));
  }

  async data(userId: string, id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.db.select({ contentType: A.contentType, data: A.data, kind: A.kind }).from(A).where(and(eq(A.id, id), eq(A.userId, userId)));
    return row ?? null;
  }

  async markSent(ids: string[], at: { conversationId: string; messageId: string; sentAt: Date }) {
    if (!ids.length) return;
    await this.db.update(A).set({ conversationId: at.conversationId, messageId: at.messageId, sentAt: at.sentAt }).where(inArray(A.id, ids));
  }

  async setSummary(id: string, summary: string | null, status: Attachment['status']) {
    await this.db.update(A).set({ summary, status }).where(eq(A.id, id));
  }

  async recent(userId: string, limit: number, excludeIds: string[] = []) {
    const rows = await this.db.select(meta).from(A)
      .where(and(eq(A.userId, userId), isNotNull(A.sentAt), excludeIds.length ? notInArray(A.id, excludeIds) : undefined))
      .orderBy(desc(A.createdAt))
      .limit(limit);
    return rows.map(toAttachment);
  }

  async search(userId: string, options: Parameters<AttachmentRepository['search']>[1]) {
    const query = options.query?.trim() || undefined;
    const pattern = query && likePattern(query);
    const rows = await this.db.select({ ...meta, text: A.text }).from(A)
      .where(and(
        eq(A.userId, userId),
        isNotNull(A.sentAt),
        options.kind ? eq(A.kind, options.kind) : undefined,
        options.excludeIds?.length ? notInArray(A.id, options.excludeIds) : undefined,
        pattern ? or(ilike(A.fileName, pattern), ilike(A.summary, pattern), ilike(A.text, pattern)) : undefined,
      ))
      .orderBy(desc(A.createdAt))
      .limit(options.limit);
    return rows.map(({ text, ...r }) => ({ ...toAttachment(r), snippet: snippetAround(text, query) }));
  }

  async remove(userId: string, id: string) {
    if (!UUID.test(id)) return false;
    const rows = await this.db.delete(A).where(and(eq(A.id, id), eq(A.userId, userId))).returning({ id: A.id });
    return rows.length > 0;
  }

  async pruneUnsent(userId: string, before: Date) {
    const rows = await this.db.delete(A).where(and(eq(A.userId, userId), isNull(A.sentAt), lt(A.createdAt, before))).returning({ id: A.id });
    return rows.length;
  }
}
