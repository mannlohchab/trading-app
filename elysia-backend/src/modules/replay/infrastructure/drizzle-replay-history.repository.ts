import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { replayActivity, replayOrders, replaySessions, replayTrades } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { ReplayHistoryRepository, ReplayOrderUpsert } from '../application/ports';
import type { EntryType } from '../domain/history';

export class DrizzleReplayHistoryRepository implements ReplayHistoryRepository {
  constructor(private readonly db: AppDatabase) {}

  async sessions(userId: string) {
    const rows = await this.db
      .select({
        id: replaySessions.id, name: replaySessions.name, mode: replaySessions.mode, currency: replaySessions.currency,
        startingBalance: replaySessions.startingBalance, rangeStart: replaySessions.rangeStart,
        clockTime: replaySessions.clockTime, startedAt: replaySessions.startedAt,
      })
      .from(replaySessions)
      .where(eq(replaySessions.userId, userId));
    return rows.map(r => ({
      id: r.id, name: r.name, mode: r.mode, currency: r.currency, starting_balance: Number(r.startingBalance),
      range_start: r.rangeStart, clock_time: r.clockTime, started_at: r.startedAt?.getTime() ?? null,
    }));
  }

  async trades(userId: string) {
    const rows = await this.db
      .select({
        id: replayTrades.id, sessionId: replayTrades.sessionId, symbolKey: replayTrades.symbolKey, side: replayTrades.side,
        entryType: replayTrades.entryType, entryTime: replayTrades.entryTime, exitTime: replayTrades.exitTime,
        net: replayTrades.net, rMultiple: replayTrades.rMultiple, tags: replayTrades.tags,
        playbookId: replayTrades.playbookId, createdAt: replayTrades.createdAt,
      })
      .from(replayTrades)
      .where(and(eq(replayTrades.userId, userId), isNull(replayTrades.voidedAt)));
    return rows.map(r => ({
      id: r.id, session_id: r.sessionId, symbol_key: r.symbolKey, side: r.side, entry_type: r.entryType as EntryType | null,
      entry_time: r.entryTime, exit_time: r.exitTime, net: Number(r.net), r_multiple: r.rMultiple === null ? null : Number(r.rMultiple),
      tags: r.tags, playbook_id: r.playbookId, taken_at: r.createdAt.getTime(),
    }));
  }

  async orders(userId: string) {
    const rows = await this.db.select().from(replayOrders).where(eq(replayOrders.userId, userId));
    return rows.map(r => ({
      id: r.id, session_id: r.sessionId, symbol_key: r.symbolKey, side: r.side as 'BUY' | 'SELL',
      entry_type: r.orderType as EntryType, placed_time: r.placedTime, taken_at: r.createdAt.getTime(),
    }));
  }

  async activity(userId: string) {
    const rows = await this.db.select().from(replayActivity).where(eq(replayActivity.userId, userId));
    return rows.map(r => ({ session_id: r.sessionId, day: r.day, active_ms: r.activeMs }));
  }

  async upsertOrders({ sessionId, userId, orders }: { sessionId: string; userId: string; orders: ReplayOrderUpsert[] }) {
    if (!orders.length) return 0;
    const written = await this.db
      .insert(replayOrders)
      .values(orders.map(o => ({ ...o, sessionId, userId, qty: String(o.qty), price: o.price === null ? null : String(o.price) })))
      .onConflictDoUpdate({
        target: [replayOrders.sessionId, replayOrders.symbolKey, replayOrders.orderId],
        set: {
          side: sql`excluded.side`, orderType: sql`excluded.order_type`, qty: sql`excluded.qty`, price: sql`excluded.price`,
          placedTime: sql`excluded.placed_time`, cancelledTime: sql`excluded.cancelled_time`,
        },
      })
      .returning({ id: replayOrders.id });
    return written.length;
  }

  async addActivity(input: { sessionId: string; userId: string; day: string; activeMs: number }) {
    await this.db
      .insert(replayActivity)
      .values(input)
      .onConflictDoUpdate({
        target: [replayActivity.sessionId, replayActivity.day],
        set: { activeMs: sql`${replayActivity.activeMs} + excluded.active_ms` },
      });
  }

  async tagTrades({ userId, ids, add, remove }: { userId: string; ids: string[]; add: string[]; remove: string[] }) {
    return this.db.transaction(async tx => {
      const rows = await tx
        .select({ id: replayTrades.id, tags: replayTrades.tags })
        .from(replayTrades)
        .where(and(eq(replayTrades.userId, userId), inArray(replayTrades.id, ids)))
        .for('update');
      for (const row of rows) {
        const tags = [...new Set([...row.tags, ...add])].filter(t => !remove.includes(t)).slice(0, 20);
        await tx.update(replayTrades).set({ tags }).where(eq(replayTrades.id, row.id));
      }
      return rows.length;
    });
  }
}
