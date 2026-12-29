import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import { exchanges, paperOrders, paperPositions, paperTransactions, tradingSymbols } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import { paperAccounts } from '../../../db/schema';
import type { Db } from '../paper-trading.repository';

export async function countOpenPositions(db: Db, accountId: string) {
  const [r] = await db.select({ n: count() }).from(paperPositions).where(and(eq(paperPositions.paperAccountId, accountId), eq(paperPositions.status, 'OPEN')));
  return r?.n ?? 0;
}

export class PositionRepository {
  constructor(private readonly db: AppDatabase) {}

  private base() {
    return this.db.select({ p: paperPositions, symbol: tradingSymbols.symbol, exchange: exchanges.code, quoteAsset: tradingSymbols.quoteAsset, userId: paperAccounts.userId, accountType: paperAccounts.accountType }).from(paperPositions)
      .innerJoin(paperAccounts, eq(paperAccounts.id, paperPositions.paperAccountId))
      .innerJoin(tradingSymbols, eq(tradingSymbols.id, paperPositions.symbolId)).innerJoin(exchanges, eq(exchanges.id, tradingSymbols.exchangeId));
  }
  async getForUser(userId: string, id: string) {
    const [r] = await this.base().where(and(eq(paperPositions.id, id), eq(paperAccounts.userId, userId)));
    return r ? { ...r.p, symbol: r.symbol, exchange: r.exchange, quoteAsset: r.quoteAsset, accountType: r.accountType } : null;
  }
  async list(userId: string, f: { accountId?: string; status?: 'OPEN' | 'CLOSED'; limit: number; offset: number }) {
    const where = and(eq(paperAccounts.userId, userId), f.accountId ? eq(paperPositions.paperAccountId, f.accountId) : undefined, f.status ? eq(paperPositions.status, f.status) : undefined);
    const [rows, [total]] = await Promise.all([
      this.base().where(where).orderBy(desc(paperPositions.openedAt), desc(paperPositions.id)).limit(f.limit).offset(f.offset),
      this.db.select({ n: count() }).from(paperPositions).innerJoin(paperAccounts, eq(paperAccounts.id, paperPositions.paperAccountId)).where(where),
    ]);
    return { total: total?.n ?? 0, rows: rows.map(r => ({ ...r.p, symbol: r.symbol, exchange: r.exchange, quoteAsset: r.quoteAsset, accountType: r.accountType })) };
  }
  async openForAccount(accountId: string) {
    const rows = await this.base().where(and(eq(paperPositions.paperAccountId, accountId), eq(paperPositions.status, 'OPEN')));
    return rows.map(r => ({ ...r.p, symbol: r.symbol, exchange: r.exchange, quoteAsset: r.quoteAsset, accountType: r.accountType }));
  }
  async closedForAccount(accountId: string) {
    const rows = await this.base().where(and(eq(paperPositions.paperAccountId, accountId), eq(paperPositions.status, 'CLOSED')));
    return rows.map(r => ({ ...r.p, symbol: r.symbol, exchange: r.exchange, quoteAsset: r.quoteAsset }));
  }
  /** Every protective stop the account has had, whatever became of it. */
  stopsForAccount(accountId: string) {
    return this.db.select({ symbolId: paperOrders.symbolId, side: paperOrders.side, createdAt: paperOrders.createdAt }).from(paperOrders)
      .where(and(eq(paperOrders.paperAccountId, accountId), eq(paperOrders.source, 'PROTECTIVE'), eq(paperOrders.orderType, 'STOP_MARKET')));
  }
  /** Every reduction of the account's positions, in ledger order, with the order that made it. */
  releasesForAccount(accountId: string) {
    return this.db.select({
      positionId: sql<string | null>`${paperTransactions.metadata}->>'positionId'`,
      quantity: sql<string | null>`${paperTransactions.metadata}->>'quantity'`,
      cost: sql<string | null>`${paperTransactions.metadata}->>'cost'`,
      proceeds: sql<string | null>`${paperTransactions.metadata}->>'proceeds'`,
      trailing: sql<boolean>`coalesce((${paperTransactions.metadata}->>'trailing')::boolean, false)`,
      reservedDelta: paperTransactions.reservedDelta, source: paperOrders.source, orderType: paperOrders.orderType,
    }).from(paperTransactions).leftJoin(paperOrders, eq(paperOrders.id, paperTransactions.orderId))
      .where(and(eq(paperTransactions.paperAccountId, accountId), eq(paperTransactions.transactionType, 'POSITION_MARGIN_RELEASE')))
      .orderBy(asc(paperTransactions.sequence));
  }
  /** All open positions with symbols, for the engine (marks and short liquidation). */
  openForEngine() {
    return this.db.select({ p: paperPositions, symbol: tradingSymbols.symbol, exchange: exchanges.code, quoteAsset: tradingSymbols.quoteAsset,
      baseAsset: tradingSymbols.baseAsset, tickSize: tradingSymbols.priceTickSize, userId: paperAccounts.userId, accountType: paperAccounts.accountType,
      cash: paperAccounts.currentBalance, marginCallAt: paperAccounts.marginCallAt }).from(paperPositions)
      .innerJoin(paperAccounts, eq(paperAccounts.id, paperPositions.paperAccountId))
      .innerJoin(tradingSymbols, eq(tradingSymbols.id, paperPositions.symbolId)).innerJoin(exchanges, eq(exchanges.id, tradingSymbols.exchangeId))
      .where(eq(paperPositions.status, 'OPEN'));
  }
}
