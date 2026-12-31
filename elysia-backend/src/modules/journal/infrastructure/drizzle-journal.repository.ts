import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, max, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { journalEntries, journalImages, journals, type JournalEntryRow, type JournalRow } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { Entry, Journal, JournalFields, JournalRepository, NewJournal } from '../application/ports';
import { mergeValues, type Column, type Cover, type Values, type View } from '../domain/journal';

const J = journals;
const E = journalEntries;
const I = journalImages;

const toJournal = (r: JournalRow): Journal => ({
  id: r.id,
  title: r.title,
  icon: r.icon,
  description: r.description,
  cover: (r.cover as Cover | null) ?? null,
  columns: r.columns as Column[],
  view: (r.view as View) ?? {},
  isMain: r.isMain,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const toEntry = (r: JournalEntryRow): Entry => ({ id: r.id, position: r.position, values: (r.values as Values) ?? {}, createdAt: r.createdAt, updatedAt: r.updatedAt });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class DrizzleJournalRepository implements JournalRepository {
  constructor(private readonly db: AppDatabase) {}

  async list(userId: string) {
    const rows = await this.db
      .select({ id: J.id, title: J.title, icon: J.icon, cover: J.cover, isMain: J.isMain, updatedAt: J.updatedAt, entryCount: count(E.id) })
      .from(J)
      .leftJoin(E, and(eq(E.journalId, J.id), isNull(E.deletedAt)))
      .where(eq(J.userId, userId))
      .groupBy(J.id)
      .orderBy(asc(J.position), asc(J.createdAt));
    return rows.map(r => ({ ...r, cover: (r.cover as Cover | null) ?? null, entryCount: Number(r.entryCount) }));
  }

  async count(userId: string) {
    const [row] = await this.db.select({ n: count() }).from(J).where(eq(J.userId, userId));
    return Number(row?.n ?? 0);
  }

  async create(userId: string, journal: NewJournal) {
    const [last] = await this.db.select({ p: max(J.position) }).from(J).where(eq(J.userId, userId));
    const [row] = await this.db.insert(J).values({ userId, ...journal, position: (last?.p ?? -1) + 1 }).returning();
    return toJournal(row!);
  }

  async openMain(userId: string, first: NewJournal) {
    const marked = async () => {
      const [row] = await this.db.select().from(J).where(and(eq(J.userId, userId), eq(J.isMain, true)));
      return row && toJournal(row);
    };
    const current = await marked();
    if (current) return current;
    // Two tabs may get here together: the unique index lets one of them win and the other reads its result.
    const [fullest] = await this.db
      .select({ id: J.id })
      .from(J)
      .leftJoin(E, and(eq(E.journalId, J.id), isNull(E.deletedAt)))
      .where(eq(J.userId, userId))
      .groupBy(J.id)
      .orderBy(desc(count(E.id)), desc(J.updatedAt))
      .limit(1);
    if (fullest) {
      const set = await this.setMain(userId, fullest.id);
      if (set) return set;
    }
    const [row] = await this.db.insert(J).values({ userId, ...first, isMain: true }).onConflictDoNothing().returning();
    return row ? toJournal(row) : (await marked())!;
  }

  async setMain(userId: string, journalId: string) {
    if (!UUID.test(journalId)) return null;
    return this.db.transaction(async tx => {
      // Locks the user's journals, so two changes at once can't both mark one.
      const own = await tx.select({ id: J.id }).from(J).where(eq(J.userId, userId)).orderBy(asc(J.id)).for('update');
      if (!own.some(j => j.id === journalId)) return null;
      await tx.update(J).set({ isMain: false }).where(and(eq(J.userId, userId), eq(J.isMain, true)));
      const [row] = await tx.update(J).set({ isMain: true }).where(eq(J.id, journalId)).returning();
      return toJournal(row!);
    });
  }

  async get(userId: string, journalId: string) {
    if (!UUID.test(journalId)) return null;
    const [row] = await this.db.select().from(J).where(and(eq(J.id, journalId), eq(J.userId, userId)));
    return row ? toJournal(row) : null;
  }

  async update(userId: string, journalId: string, fields: JournalFields) {
    if (!UUID.test(journalId)) return null;
    const [row] = await this.db.update(J).set(fields).where(and(eq(J.id, journalId), eq(J.userId, userId))).returning();
    return row ? toJournal(row) : null;
  }

  async replaceColumns(
    userId: string,
    journalId: string,
    columns: Column[],
    view: View,
    migrate: (before: Column[], values: Values) => { values: Values; droppedImages: string[] },
  ) {
    if (!UUID.test(journalId)) return null;
    return this.db.transaction(async tx => {
      const [locked] = await tx.select().from(J).where(and(eq(J.id, journalId), eq(J.userId, userId))).for('update');
      if (!locked) return null;
      const before = locked.columns as Column[];
      const rows = await tx.select().from(E).where(eq(E.journalId, journalId)).orderBy(asc(E.position)).for('update');
      const dropped: string[] = [];
      const entries: Entry[] = [];
      for (const row of rows) {
        const current = (row.values as Values) ?? {};
        const next = migrate(before, current);
        dropped.push(...next.droppedImages);
        let stored = row;
        if (JSON.stringify(next.values) !== JSON.stringify(current)) {
          [stored = row] = await tx.update(E).set({ values: next.values }).where(eq(E.id, row.id)).returning();
        }
        // Deleted rows are converted too, so they still fit when brought back.
        if (!row.deletedAt) entries.push(toEntry(stored));
      }
      const [updated] = await tx.update(J).set({ columns, view }).where(eq(J.id, journalId)).returning();
      if (dropped.length) await tx.delete(I).where(and(eq(I.journalId, journalId), inArray(I.id, dropped)));
      return { journal: toJournal(updated!), entries, droppedImages: dropped };
    });
  }

  async remove(userId: string, journalId: string) {
    if (!UUID.test(journalId)) return false;
    const rows = await this.db.delete(J).where(and(eq(J.id, journalId), eq(J.userId, userId))).returning({ id: J.id });
    return rows.length > 0;
  }

  async entries(journalId: string) {
    const rows = await this.db.select().from(E).where(and(eq(E.journalId, journalId), isNull(E.deletedAt))).orderBy(asc(E.position), asc(E.createdAt));
    return rows.map(toEntry);
  }

  async entryCount(journalId: string) {
    const [row] = await this.db.select({ n: count() }).from(E).where(and(eq(E.journalId, journalId), isNull(E.deletedAt)));
    return Number(row?.n ?? 0);
  }

  async nextPosition(journalId: string) {
    const [row] = await this.db.select({ p: max(E.position) }).from(E).where(eq(E.journalId, journalId));
    return (row?.p ?? 0) + 1024;
  }

  async createEntry(userId: string, journalId: string, entry: { position: number; values: Values }) {
    const [row] = await this.db.insert(E).values({ userId, journalId, ...entry }).returning();
    // Adding a row counts as editing the journal (the sidebar sorts by it).
    await this.db.update(J).set({ updatedAt: sql`now()` }).where(eq(J.id, journalId));
    return toEntry(row!);
  }

  async getEntry(journalId: string, entryId: string) {
    if (!UUID.test(entryId)) return null;
    const [row] = await this.db.select().from(E).where(and(eq(E.id, entryId), eq(E.journalId, journalId), isNull(E.deletedAt)));
    return row ? toEntry(row) : null;
  }

  async updateEntry(journalId: string, entryId: string, change: { values?: Values; position?: number }) {
    if (!UUID.test(entryId)) return null;
    return this.db.transaction(async tx => {
      const [row] = await tx.select().from(E).where(and(eq(E.id, entryId), eq(E.journalId, journalId), isNull(E.deletedAt))).for('update');
      if (!row) return null;
      const before = toEntry(row);
      const set: Partial<typeof E.$inferInsert> = {};
      if (change.values) set.values = mergeValues(before.values, change.values);
      if (change.position !== undefined) set.position = change.position;
      if (!Object.keys(set).length) return { before, after: before };
      const [updated] = await tx.update(E).set(set).where(eq(E.id, entryId)).returning();
      await tx.update(J).set({ updatedAt: sql`now()` }).where(eq(J.id, journalId));
      return { before, after: toEntry(updated!) };
    });
  }

  async removeEntry(journalId: string, entryId: string) {
    if (!UUID.test(entryId)) return false;
    const rows = await this.db.update(E).set({ deletedAt: new Date() })
      .where(and(eq(E.id, entryId), eq(E.journalId, journalId), isNull(E.deletedAt))).returning({ id: E.id });
    return rows.length > 0;
  }

  async restoreEntry(journalId: string, entryId: string) {
    if (!UUID.test(entryId)) return null;
    const [row] = await this.db.update(E).set({ deletedAt: null }).where(and(eq(E.id, entryId), eq(E.journalId, journalId), isNotNull(E.deletedAt))).returning();
    return row ? toEntry(row) : null;
  }

  async deletedEntries(journalId: string) {
    const rows = await this.db.select().from(E).where(and(eq(E.journalId, journalId), isNotNull(E.deletedAt))).orderBy(desc(E.deletedAt));
    return rows.map(r => ({ ...toEntry(r), deletedAt: r.deletedAt! }));
  }

  async purgeDeleted(journalId: string, before: Date) {
    await this.db.delete(E).where(and(eq(E.journalId, journalId), lt(E.deletedAt, before)));
  }

  async imageCount(userId: string) {
    const [row] = await this.db.select({ n: count() }).from(I).where(eq(I.userId, userId));
    return Number(row?.n ?? 0);
  }

  async saveImage(image: { userId: string; journalId: string; entryId: string | null; contentType: string; bytes: Uint8Array }) {
    const [row] = await this.db.insert(I).values({
      userId: image.userId,
      journalId: image.journalId,
      entryId: image.entryId,
      contentType: image.contentType,
      byteSize: image.bytes.length,
      data: image.bytes,
    }).returning({ id: I.id });
    return row!.id;
  }

  async copyImages(fromEntryId: string, toEntryId: string, ids: string[]) {
    const map = new Map<string, string>();
    if (!ids.length) return map;
    const rows = await this.db.select().from(I).where(and(eq(I.entryId, fromEntryId), inArray(I.id, ids)));
    for (const r of rows) {
      const [copy] = await this.db.insert(I).values({
        userId: r.userId, journalId: r.journalId, entryId: toEntryId, contentType: r.contentType, byteSize: r.byteSize, data: r.data,
      }).returning({ id: I.id });
      map.set(r.id, copy!.id);
    }
    return map;
  }

  async image(userId: string, imageId: string) {
    if (!UUID.test(imageId)) return null;
    const [row] = await this.db.select({ contentType: I.contentType, data: I.data }).from(I).where(and(eq(I.id, imageId), eq(I.userId, userId)));
    return row ?? null;
  }

  async pruneImages(journalId: string, entryId: string | null, keep: string[], removed: string[], graceMs: number) {
    const owner = entryId === null ? and(eq(I.journalId, journalId), isNull(I.entryId)) : and(eq(I.journalId, journalId), eq(I.entryId, entryId));
    const cutoff = new Date(Date.now() - graceMs);
    const which: SQL[] = [lt(I.createdAt, cutoff)];
    const removedNotKept = removed.filter(id => !keep.includes(id) && UUID.test(id));
    if (removedNotKept.length) which.push(inArray(I.id, removedNotKept));
    const conditions = [owner, or(...which)];
    if (keep.length) conditions.push(notInArray(I.id, keep.filter(id => UUID.test(id))));
    await this.db.delete(I).where(and(...conditions));
  }
}

