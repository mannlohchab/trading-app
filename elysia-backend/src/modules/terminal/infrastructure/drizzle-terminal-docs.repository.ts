import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { terminalDocs, terminalDocVersions, users } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { LibraryScript, TerminalDoc, TerminalDocRepository } from '../application/ports';

const D = terminalDocs, V = terminalDocVersions;
const SHARED = ['public', 'protected'] as const;

export class DrizzleTerminalDocRepository implements TerminalDocRepository {
  constructor(private readonly db: AppDatabase) {}

  async list(userId: string, kind: string) {
    const rows = await this.db.select().from(D).where(and(eq(D.userId, userId), eq(D.kind, kind))).orderBy(desc(D.updatedAt), desc(D.id));
    return rows as TerminalDoc[];
  }

  async get(userId: string, kind: string, id: number) {
    const [row] = await this.db.select().from(D).where(and(eq(D.id, id), eq(D.userId, userId), eq(D.kind, kind)));
    return (row as TerminalDoc | undefined) ?? null;
  }

  async create(input: { userId: string; kind: string; name: string; data: unknown; visibility: TerminalDoc['visibility'] }) {
    const [row] = await this.db.insert(D).values(input).returning({ id: D.id });
    return row!.id;
  }

  async update(userId: string, kind: string, id: number, changes: { name: string; data: unknown; visibility: TerminalDoc['visibility'] }, archivePrevious: boolean) {
    return this.db.transaction(async tx => {
      const [current] = await tx.select().from(D).where(and(eq(D.id, id), eq(D.userId, userId), eq(D.kind, kind))).for('update');
      if (!current) return false;
      if (archivePrevious) await tx.insert(V).values({ docId: id, userId, version: current.version, data: current.data });
      await tx.update(D).set({ ...changes, version: sql`${D.version} + 1` }).where(eq(D.id, id));
      return true;
    });
  }

  async delete(userId: string, kind: string, id: number) {
    await this.db.delete(D).where(and(eq(D.id, id), eq(D.userId, userId), eq(D.kind, kind)));
  }

  async versions(userId: string, docId: number, limit: number) {
    return this.db.select({ id: V.id, version: V.version, savedAt: V.savedAt, data: V.data }).from(V)
      .where(and(eq(V.docId, docId), eq(V.userId, userId))).orderBy(desc(V.version)).limit(limit);
  }

  private librarySelect() {
    return this.db.select({ id: D.id, name: D.name, visibility: D.visibility, updatedAt: D.updatedAt, data: D.data, author: users.name })
      .from(D).innerJoin(users, eq(users.id, D.userId));
  }

  async libraryScripts(limit: number) {
    const rows = await this.librarySelect().where(and(eq(D.kind, 'script'), inArray(D.visibility, SHARED))).orderBy(desc(D.updatedAt)).limit(limit);
    return rows.map(r => ({ ...r, author: r.author ?? '' })) as LibraryScript[];
  }

  async libraryScript(id: number) {
    const [row] = await this.librarySelect().where(and(eq(D.id, id), eq(D.kind, 'script'), inArray(D.visibility, SHARED)));
    return row ? ({ ...row, author: row.author ?? '' } as LibraryScript) : null;
  }
}
