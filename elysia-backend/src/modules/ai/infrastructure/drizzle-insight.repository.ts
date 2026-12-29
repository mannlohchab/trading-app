import { and, eq, inArray, notInArray } from 'drizzle-orm';
import { aiInsights } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { InsightRepository } from '../application/memory-ports';
import type { Finding, Insight, InsightEvidence, InsightStatus } from '../domain/insights';
import { INSIGHT_LIMITS } from '../domain/insights';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Pull only the InsightEvidence fields out of a Finding's evidence (drop `strength` etc. that live
// on the Finding itself, and any other extra keys the caller may have added).
function pickEvidence(e: InsightEvidence): InsightEvidence {
  return {
    trades: e.trades,
    sample: e.sample,
    ...(e.winRate !== undefined && { winRate: e.winRate }),
    ...(e.baselineWinRate !== undefined && { baselineWinRate: e.baselineWinRate }),
    ...(e.avgR !== undefined && { avgR: e.avgR }),
    ...(e.baselineAvgR !== undefined && { baselineAvgR: e.baselineAvgR }),
    ...(e.net !== undefined && { net: e.net }),
    tradeIds: e.tradeIds,
    from: e.from,
    to: e.to,
  };
}

// Defensive read of JSON evidence from the database; bad JSON → safe zeros.
function readEvidence(raw: unknown): InsightEvidence {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const r = raw as Record<string, unknown>;
    return {
      trades: typeof r.trades === 'number' ? r.trades : 0,
      sample: typeof r.sample === 'number' ? r.sample : 0,
      ...(typeof r.winRate === 'number' && { winRate: r.winRate }),
      ...(typeof r.baselineWinRate === 'number' && { baselineWinRate: r.baselineWinRate }),
      ...(r.avgR !== undefined && { avgR: typeof r.avgR === 'number' ? r.avgR : null }),
      ...(r.baselineAvgR !== undefined && { baselineAvgR: typeof r.baselineAvgR === 'number' ? r.baselineAvgR : null }),
      ...(typeof r.net === 'number' && { net: r.net }),
      tradeIds: Array.isArray(r.tradeIds) ? r.tradeIds.filter(x => typeof x === 'string') : [],
      from: typeof r.from === 'number' ? r.from : 0,
      to: typeof r.to === 'number' ? r.to : 0,
    };
  }
  return { trades: 0, sample: 0, tradeIds: [], from: 0, to: 0 };
}

function toInsight(r: typeof aiInsights.$inferSelect): Insight {
  return {
    id: r.id,
    key: r.key,
    title: r.title,
    detail: r.detail,
    evidence: readEvidence(r.evidence),
    status: r.status as InsightStatus,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export class DrizzleInsightRepository implements InsightRepository {
  constructor(private readonly db: AppDatabase) {}

  async list(userId: string, options?: { status?: InsightStatus[] }): Promise<Insight[]> {
    const rows = await this.db
      .select()
      .from(aiInsights)
      .where(
        options?.status?.length
          ? and(eq(aiInsights.userId, userId), inArray(aiInsights.status, options.status))
          : eq(aiInsights.userId, userId),
      )
      .orderBy(aiInsights.updatedAt);
    // updatedAt DESC: sort descending after fetching (Drizzle's .desc() is the same but let's stay
    // readable; with PGlite the array is usually small).
    return rows.map(toInsight).reverse();
  }

  async sync(userId: string, findings: Finding[]): Promise<Insight[]> {
    return this.db.transaction(async tx => {
      // Fetch current rows for this user.
      const existing = await tx.select().from(aiInsights).where(eq(aiInsights.userId, userId));
      const byKey = new Map(existing.map(r => [r.key, r]));
      const findingKeys = new Set(findings.map(f => f.key));

      for (const finding of findings) {
        const evidence = pickEvidence(finding.evidence);
        const title = finding.title.slice(0, INSIGHT_LIMITS.titleMax);
        const detail = finding.detail.slice(0, INSIGHT_LIMITS.detailMax);
        const existing = byKey.get(finding.key);

        if (!existing) {
          // New key → insert as NEW.
          await tx.insert(aiInsights).values({
            userId,
            key: finding.key,
            title,
            detail,
            evidence: evidence as Record<string, unknown>,
            status: 'NEW',
          });
        } else {
          // Existing key → update content, keep status.
          await tx
            .update(aiInsights)
            .set({ title, detail, evidence: evidence as Record<string, unknown>, updatedAt: new Date() })
            .where(and(eq(aiInsights.userId, userId), eq(aiInsights.key, finding.key)));
        }
      }

      // A pattern the trades no longer show goes, confirmed or not: the assistant must not keep
      // telling someone about a habit they have fixed. If it comes back, it is asked about again.
      // A dismissed one stays, so it is never raised a second time.
      const newRowsToDelete = existing.filter(
        r => r.status !== 'DISMISSED' && !findingKeys.has(r.key),
      );
      if (newRowsToDelete.length > 0) {
        await tx
          .delete(aiInsights)
          .where(
            and(
              eq(aiInsights.userId, userId),
              inArray(aiInsights.id, newRowsToDelete.map(r => r.id)),
            ),
          );
      }

      // Return rows most-recently-updated first.
      const after = await tx
        .select()
        .from(aiInsights)
        .where(eq(aiInsights.userId, userId))
        .orderBy(aiInsights.updatedAt);
      return after.map(toInsight).reverse();
    });
  }

  async setStatus(userId: string, id: string, status: InsightStatus): Promise<Insight | null> {
    if (!UUID.test(id)) return null;
    const [row] = await this.db
      .update(aiInsights)
      .set({ status, updatedAt: new Date() })
      .where(and(eq(aiInsights.id, id), eq(aiInsights.userId, userId)))
      .returning();
    return row ? toInsight(row) : null;
  }
}
