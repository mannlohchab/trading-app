import { and, asc, eq } from 'drizzle-orm';
import { aiUserLessons } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { LessonRepository } from '../application/ports';
import type { Lesson, LessonInput, LessonKind, LessonSource } from '../domain/lessons';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const view = (r: typeof aiUserLessons.$inferSelect): Lesson => ({
  id: r.id, kind: r.kind as LessonKind, title: r.title, content: r.content, source: r.source as LessonSource, createdAt: r.createdAt, updatedAt: r.updatedAt,
});
const mine = (userId: string, id: string) => and(eq(aiUserLessons.id, id), eq(aiUserLessons.userId, userId));

export class DrizzleLessonRepository implements LessonRepository {
  constructor(private readonly db: AppDatabase) {}

  async list(userId: string) {
    const rows = await this.db.select().from(aiUserLessons).where(eq(aiUserLessons.userId, userId)).orderBy(asc(aiUserLessons.createdAt), asc(aiUserLessons.id));
    return rows.map(view);
  }

  async find(userId: string, id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.db.select().from(aiUserLessons).where(mine(userId, id));
    return row ? view(row) : null;
  }

  async add(userId: string, lesson: LessonInput, source: LessonSource) {
    const [row] = await this.db.insert(aiUserLessons).values({ userId, ...lesson, source }).returning();
    return view(row!);
  }

  async update(userId: string, id: string, lesson: LessonInput) {
    if (!UUID.test(id)) return null;
    // updated_at is set by the table's trigger; set here too so stores without it stay correct.
    const [row] = await this.db.update(aiUserLessons).set({ ...lesson, updatedAt: new Date() }).where(mine(userId, id)).returning();
    return row ? view(row) : null;
  }

  async remove(userId: string, id: string) {
    if (!UUID.test(id)) return false;
    const rows = await this.db.delete(aiUserLessons).where(mine(userId, id)).returning({ id: aiUserLessons.id });
    return rows.length > 0;
  }
}
