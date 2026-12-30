import { and, asc, count, desc, eq, inArray, lt } from 'drizzle-orm';
import { paperTransactions, paperAccounts, paperOrders, paperPositions, paperStrategyInstances } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { Db, Tx } from '../paper-trading.repository';

export class AccountRepository {
  constructor(private readonly db: AppDatabase) {}

  insert(tx: Tx, values: { userId: string; name: string; initialBalance: string } & Partial<Pick<typeof paperAccounts.$inferInsert, 'accountType' | 'forexLeverage' | 'cryptoLeverage' | 'challenge'>>) {
    return tx.insert(paperAccounts).values({ ...values, currentBalance: '0', currency: 'USDT' }).returning().then(r => r[0]!);
  }
  async countForUser(userId: string, db: Db = this.db) {
    const [r] = await db.select({ n: count() }).from(paperAccounts).where(and(eq(paperAccounts.userId, userId), inArray(paperAccounts.status, ['ACTIVE', 'PAUSED'])));
    return r?.n ?? 0;
  }
  async cashBefore(accountId: string, boundary: Date) {
    const t = paperTransactions;
    const [last] = await this.db.select({ balance: t.balanceAfter }).from(t)
      .where(and(eq(t.paperAccountId, accountId), lt(t.createdAt, boundary)))
      .orderBy(desc(t.createdAt), desc(t.sequence)).limit(1);
    return last?.balance;
  }
  async getForUser(userId: string, id: string) {
    const [r] = await this.db.select().from(paperAccounts).where(and(eq(paperAccounts.id, id), eq(paperAccounts.userId, userId)));
    return r ?? null;
  }
  list(userId: string, limit: number, offset: number) {
    return this.db.select().from(paperAccounts).where(eq(paperAccounts.userId, userId)).orderBy(desc(paperAccounts.createdAt)).limit(limit).offset(offset);
  }
  /** The account a user trades on until they pick another: their first active one, or a paused one (which refuses orders) when none is active. */
  async primaryForUser(userId: string) {
    const [r] = await this.db.select().from(paperAccounts).where(and(eq(paperAccounts.userId, userId), inArray(paperAccounts.status, ['ACTIVE', 'PAUSED'])))
      .orderBy(asc(paperAccounts.status), asc(paperAccounts.createdAt), asc(paperAccounts.id)).limit(1);
    return r ?? null;
  }
  async totalForUser(userId: string) {
    const [r] = await this.db.select({ n: count() }).from(paperAccounts).where(eq(paperAccounts.userId, userId));
    return r?.n ?? 0;
  }
  /** Open orders, open positions and live strategies (an account with any cannot be closed). */
  async activity(tx: Db, accountId: string) {
    const [[o], [p], [s]] = await Promise.all([
      tx.select({ n: count() }).from(paperOrders).where(and(eq(paperOrders.paperAccountId, accountId), inArray(paperOrders.status, ['PENDING', 'OPEN', 'PARTIALLY_FILLED']))),
      tx.select({ n: count() }).from(paperPositions).where(and(eq(paperPositions.paperAccountId, accountId), eq(paperPositions.status, 'OPEN'))),
      tx.select({ n: count() }).from(paperStrategyInstances).where(and(eq(paperStrategyInstances.paperAccountId, accountId), inArray(paperStrategyInstances.status, ['CREATED', 'RUNNING', 'PAUSED']))),
    ]);
    return { openOrders: o?.n ?? 0, openPositions: p?.n ?? 0, liveStrategies: s?.n ?? 0 };
  }
}
