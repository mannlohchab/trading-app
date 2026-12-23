import { and, asc, desc, eq, gt, gte, isNull, or, sql, type SQL } from 'drizzle-orm';
import { replayOrders, replayPlaybooks, replaySessions, replayTrades, type NewReplaySessionRow } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type {
  ReplayPlaybookRecord,
  ReplayPlaybookRepository,
  ReplaySessionPatch,
  ReplaySessionRecord,
  ReplaySessionRepository,
  PracticeStats,
  ReplayTradeRecord,
  ReplayTradeRepository,
  ReplayTradeUpsert,
} from '../application/ports';

/** NUMERIC columns take strings: exact in the database, no float drift on the way in. */
const decimal = (value: number | null | undefined) => (value == null ? null : String(value));

type NewSession = Parameters<ReplaySessionRepository['create']>[0];

export class DrizzleReplaySessionRepository implements ReplaySessionRepository {
  constructor(private readonly db: AppDatabase) {}

  /** Ownership scope: a session outside it does not exist as far as the API is concerned. */
  private owner(userId: string, id: string) {
    return and(eq(replaySessions.id, id), eq(replaySessions.userId, userId));
  }

  async list(userId: string) {
    const rows = await this.db
      .select()
      .from(replaySessions)
      .where(eq(replaySessions.userId, userId))
      .orderBy(desc(replaySessions.updatedAt), desc(replaySessions.id));
    return rows as ReplaySessionRecord[];
  }

  async tradeStats(userId: string) {
    const rows = await this.db
      .select({
        sessionId: replayTrades.sessionId,
        trades: sql<number>`count(*)::int`,
        wins: sql<number>`count(*) filter (where ${replayTrades.net} > 0)::int`,
        net: sql<string>`coalesce(sum(${replayTrades.net}), 0)`,
        avgR: sql<string | null>`avg(${replayTrades.rMultiple})`,
      })
      .from(replayTrades)
      .where(and(eq(replayTrades.userId, userId), isNull(replayTrades.voidedAt)))
      .groupBy(replayTrades.sessionId);
    return new Map(
      rows.map(r => [r.sessionId, { trades: r.trades, wins: r.wins, net: Number(r.net), avgR: r.avgR == null ? null : Number(r.avgR) }]),
    );
  }

  async get(userId: string, id: string) {
    const [row] = await this.db.select().from(replaySessions).where(this.owner(userId, id));
    return (row as ReplaySessionRecord | undefined) ?? null;
  }

  async create(input: NewSession) {
    const { costs, risk, propRules, attemptOf, attemptNo, ...rest } = input;
    const [row] = await this.db
      .insert(replaySessions)
      .values({
        ...rest,
        startingBalance: String(input.startingBalance),
        costs,
        risk,
        propRules: propRules ?? null,
        attemptOf: attemptOf ?? null,
        attemptNo: attemptNo ?? 1,
      })
      .returning();
    return row as ReplaySessionRecord;
  }

  async family(userId: string, rootId: string) {
    const rows = await this.db
      .select()
      .from(replaySessions)
      .where(and(eq(replaySessions.userId, userId), or(eq(replaySessions.id, rootId), eq(replaySessions.attemptOf, rootId))))
      .orderBy(asc(replaySessions.attemptNo), asc(replaySessions.createdAt));
    return rows as ReplaySessionRecord[];
  }

  async markStarted(userId: string, id: string) {
    await this.db
      .update(replaySessions)
      .set({ startedAt: new Date() })
      .where(and(this.owner(userId, id), isNull(replaySessions.startedAt)));
    return this.get(userId, id);
  }

  async markFinished(userId: string, id: string) {
    // A session finished without a Start press (opened by an old link) counts as started then too.
    await this.db
      .update(replaySessions)
      .set({ finishedAt: new Date(), startedAt: sql`coalesce(${replaySessions.startedAt}, now())` })
      .where(and(this.owner(userId, id), isNull(replaySessions.finishedAt)));
    return this.get(userId, id);
  }

  async update(userId: string, id: string, patch: ReplaySessionPatch) {
    const changes: Partial<NewReplaySessionRow> = {};
    if (patch.name !== undefined) changes.name = patch.name;
    if (patch.description !== undefined) changes.description = patch.description;
    if (patch.status !== undefined) changes.status = patch.status;
    if (patch.costs !== undefined) changes.costs = patch.costs;
    if (patch.risk !== undefined) changes.risk = patch.risk;
    const [row] = await this.db
      .update(replaySessions)
      .set(changes)
      .where(this.owner(userId, id))
      .returning();
    return (row as ReplaySessionRecord | undefined) ?? null;
  }

  async delete(userId: string, id: string) {
    const rows = await this.db.delete(replaySessions).where(this.owner(userId, id)).returning({ id: replaySessions.id });
    return rows.length > 0;
  }

  async saveState(userId: string, id: string, state: { clockTime: number; state: unknown }) {
    const rows = await this.db
      .update(replaySessions)
      .set({ clockTime: state.clockTime, state: state.state })
      .where(this.owner(userId, id))
      .returning({ id: replaySessions.id });
    return rows.length > 0;
  }

  async setShareToken(userId: string, id: string, token: string | null) {
    const [row] = await this.db.update(replaySessions).set({ shareToken: token }).where(this.owner(userId, id)).returning();
    return (row as ReplaySessionRecord | undefined) ?? null;
  }

  async findByShareToken(token: string) {
    const [row] = await this.db.select().from(replaySessions).where(eq(replaySessions.shareToken, token));
    return (row as ReplaySessionRecord | undefined) ?? null;
  }

  async rewind({ userId, id, to }: { userId: string; id: string; to: number }) {
    // One transaction: the clock and the voided trades must agree, whatever happens in between.
    return this.db.transaction(async tx => {
      const [session] = await tx
        .update(replaySessions)
        .set({ clockTime: to })
        .where(this.owner(userId, id))
        .returning({ id: replaySessions.id });
      if (!session) return null;
      const voided = await tx
        .update(replayTrades)
        .set({ voidedAt: new Date() })
        .where(and(eq(replayTrades.sessionId, id), gt(replayTrades.exitTime, to), isNull(replayTrades.voidedAt)))
        .returning({ id: replayTrades.id });
      // Cancellations from that point on are undone; the client sends again any that still stand.
      await tx.delete(replayOrders).where(and(eq(replayOrders.sessionId, id), gte(replayOrders.cancelledTime, to)));
      return { clockTime: to, voided: voided.length };
    });
  }
}

export class DrizzleReplayPlaybookRepository implements ReplayPlaybookRepository {
  constructor(private readonly db: AppDatabase) {}

  private owner(userId: string, id: string) {
    return and(eq(replayPlaybooks.id, id), eq(replayPlaybooks.userId, userId));
  }

  async list(userId: string) {
    return (await this.db.select().from(replayPlaybooks).where(eq(replayPlaybooks.userId, userId))
      .orderBy(asc(replayPlaybooks.createdAt))) as ReplayPlaybookRecord[];
  }

  async get(userId: string, id: string) {
    const [row] = await this.db.select().from(replayPlaybooks).where(this.owner(userId, id));
    return (row as ReplayPlaybookRecord | undefined) ?? null;
  }

  async create(input: { userId: string; name: string; description: string | null; checklist: string[] }) {
    const [row] = await this.db.insert(replayPlaybooks).values(input).returning();
    return row as ReplayPlaybookRecord;
  }

  async update(userId: string, id: string, patch: { name?: string; description?: string | null; checklist?: string[] }) {
    const [row] = await this.db.update(replayPlaybooks).set(patch).where(this.owner(userId, id)).returning();
    return (row as ReplayPlaybookRecord | undefined) ?? null;
  }

  async delete(userId: string, id: string) {
    const rows = await this.db.delete(replayPlaybooks).where(this.owner(userId, id)).returning({ id: replayPlaybooks.id });
    return rows.length > 0;
  }
}

export class DrizzleReplayTradeRepository implements ReplayTradeRepository {
  constructor(private readonly db: AppDatabase) {}

  async practiceStats(userId: string, since: Date): Promise<PracticeStats> {
    const where = and(eq(replayTrades.userId, userId), isNull(replayTrades.voidedAt), gte(replayTrades.createdAt, since));
    const grouped = async (key: SQL<string>) => {
      const rows = await this.db
        .select({
          key,
          trades: sql<number>`count(*)::int`,
          wins: sql<number>`count(*) filter (where ${replayTrades.net} > 0)::int`,
          avgR: sql<string | null>`avg(${replayTrades.rMultiple})`,
        })
        .from(replayTrades)
        .where(where)
        .groupBy(sql`1`)
        .orderBy(sql`2 desc`, sql`1`)
        .limit(5);
      return rows.map(r => ({ ...r, avgR: r.avgR == null ? null : Number(r.avgR) }));
    };
    const [symbols, sides, tags] = await Promise.all([
      grouped(sql<string>`${replayTrades.symbolKey}`),
      grouped(sql<string>`${replayTrades.side}::text`),
      grouped(sql<string>`unnest(${replayTrades.tags})`),
    ]);
    return { symbols, sides, tags };
  }

  async upsertMany({ sessionId, userId, trades }: { sessionId: string; userId: string; trades: ReplayTradeUpsert[] }) {
    if (!trades.length) return 0;
    const values = trades.map(trade => ({
      sessionId,
      userId,
      seq: trade.seq,
      symbolKey: trade.symbolKey,
      side: trade.side,
      qty: String(trade.qty),
      entryPrice: String(trade.entryPrice),
      exitPrice: String(trade.exitPrice),
      entryTime: trade.entryTime,
      exitTime: trade.exitTime,
      gross: String(trade.gross),
      charges: String(trade.charges),
      net: String(trade.net),
      initialRisk: decimal(trade.initialRisk),
      rMultiple: decimal(trade.rMultiple),
      mae: decimal(trade.mae),
      mfe: decimal(trade.mfe),
      exitReason: trade.exitReason ?? null,
      entryType: trade.entryType ?? null,
      legs: trade.legs,
      notes: trade.notes ?? null,
      tags: trade.tags,
      playbookId: trade.playbookId ?? null,
      checklist: trade.checklist ?? null,
    }));
    const written = await this.db
      .insert(replayTrades)
      .values(values)
      // Idempotent by (session_id, seq): a retried save replaces the row's trade data.
      .onConflictDoUpdate({
        target: [replayTrades.sessionId, replayTrades.seq],
        set: {
          symbolKey: sql`excluded.symbol_key`,
          side: sql`excluded.side`,
          qty: sql`excluded.qty`,
          entryPrice: sql`excluded.entry_price`,
          exitPrice: sql`excluded.exit_price`,
          entryTime: sql`excluded.entry_time`,
          exitTime: sql`excluded.exit_time`,
          gross: sql`excluded.gross`,
          charges: sql`excluded.charges`,
          net: sql`excluded.net`,
          initialRisk: sql`excluded.initial_risk`,
          rMultiple: sql`excluded.r_multiple`,
          mae: sql`excluded.mae`,
          mfe: sql`excluded.mfe`,
          exitReason: sql`excluded.exit_reason`,
          entryType: sql`excluded.entry_type`,
          // A trade re-taken after a rewind was taken now, not when the voided one was.
          createdAt: sql`case when ${replayTrades.voidedAt} is null then ${replayTrades.createdAt} else now() end`,
          legs: sql`excluded.legs`,
          notes: sql`excluded.notes`,
          tags: sql`excluded.tags`,
          playbookId: sql`excluded.playbook_id`,
          checklist: sql`excluded.checklist`,
          // Re-saving a seq a rewind voided brings it back: the client re-plays it after the jump.
          voidedAt: null,
        },
      })
      .returning({ id: replayTrades.id });
    return written.length;
  }

  async list({ sessionId, userId, includeVoided }: { sessionId: string; userId: string; includeVoided?: boolean }) {
    const conditions = [eq(replayTrades.sessionId, sessionId), eq(replayTrades.userId, userId)];
    if (!includeVoided) conditions.push(isNull(replayTrades.voidedAt));
    const rows = await this.db
      .select()
      .from(replayTrades)
      .where(and(...conditions))
      .orderBy(asc(replayTrades.seq));
    return rows as ReplayTradeRecord[];
  }

  async updateJournal({ sessionId, userId, tradeId, patch }: Parameters<ReplayTradeRepository['updateJournal']>[0]) {
    const set: Partial<typeof replayTrades.$inferInsert> = {};
    if (patch.notes !== undefined) set.notes = patch.notes;
    if (patch.tags !== undefined) set.tags = patch.tags;
    if (patch.playbookId !== undefined) set.playbookId = patch.playbookId;
    if (patch.checklist !== undefined) set.checklist = patch.checklist;
    const [row] = await this.db
      .update(replayTrades)
      .set(set)
      .where(and(eq(replayTrades.id, tradeId), eq(replayTrades.sessionId, sessionId), eq(replayTrades.userId, userId)))
      .returning();
    return (row as ReplayTradeRecord | undefined) ?? null;
  }
}
