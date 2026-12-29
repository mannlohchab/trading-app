// Watches challenge accounts: marks them to market, records a pass or a fail, and then stops the
// account trading by cancelling its entry orders and closing what is open.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { paperAccounts, paperOrders, paperPositions } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { Logger } from '../../../logger';
import { dec } from '../../backtesting';
import { OPEN_STATUSES } from '../orders/order.repository';
import type { OrderService } from '../orders/order.service';
import type { PositionRepository } from '../positions/position.repository';
import type { PositionService } from '../positions/position.service';
import { isPaused, judge } from './challenge';
import { lockAccount } from './ledger';

export class ChallengeService {
  constructor(private readonly deps: { db: AppDatabase; positions: PositionRepository; positionService: PositionService; orders: OrderService; clock: { now(): Date }; log: Logger }) {}

  /** Every challenge still running, and ended ones that could not be wound down yet (a closed market). */
  async sweep() {
    const status = sql`${paperAccounts.challenge}->>'status'`;
    const rows = await this.deps.db.select({ id: paperAccounts.id }).from(paperAccounts).where(and(
      inArray(paperAccounts.status, ['ACTIVE', 'PAUSED']),
      sql`(${status} = 'ACTIVE' OR (${status} IN ('PASSED', 'FAILED') AND (
        EXISTS (SELECT 1 FROM ${paperPositions} WHERE ${paperPositions.paperAccountId} = ${paperAccounts.id} AND ${paperPositions.status} = 'OPEN')
        OR EXISTS (SELECT 1 FROM ${paperOrders} WHERE ${paperOrders.paperAccountId} = ${paperAccounts.id} AND ${inArray(paperOrders.status, [...OPEN_STATUSES])} AND NOT ${paperOrders.reduceOnly}))))`,
    ));
    for (const { id } of rows) {
      await this.check(id).catch(e => this.deps.log('error', 'Paper challenge check failed', { accountId: id, error: e instanceof Error ? e.message : String(e) }));
    }
  }

  async check(accountId: string) {
    const [account] = await this.deps.db.select().from(paperAccounts).where(eq(paperAccounts.id, accountId));
    if (!account?.challenge) return;
    if (account.challenge.status !== 'ACTIVE') return this.windDown(accountId, account.userId);
    const open = await this.deps.positions.openForAccount(accountId);
    const views = await Promise.all(open.map(p => this.deps.positionService.view(p)));
    // Judging with a position left out could fail or pass an account that did neither.
    if (views.some(p => p.unrealizedPnl === null)) return;
    const unrealized = dec.sum(views.map(p => p.unrealizedPnl!));

    const outcome = await this.deps.db.transaction(async tx => {
      const locked = await lockAccount(tx, accountId);
      // A fill since the positions were read would make the figures wrong; the next look sees it.
      if (!locked?.challenge || locked.ledgerSequence !== account.ledgerSequence) return false;
      const cash = dec.from(locked.currentBalance);
      const next = judge(locked.challenge, { initialBalance: dec.from(locked.initialBalance), cash, equity: dec.add(cash, unrealized), openPositions: views.length }, this.deps.clock.now().getTime());
      const paused = isPaused(next, this.deps.clock.now().getTime());
      if (next === locked.challenge) return paused ? 'paused' : false;
      await tx.update(paperAccounts).set({ challenge: next }).where(eq(paperAccounts.id, accountId));
      if (next.status === 'ACTIVE') return paused ? 'paused' : false;
      this.deps.log('info', 'Paper challenge ended', { accountId, status: next.status, reason: next.reason });
      return 'ended';
    });
    if (outcome === 'ended') await this.windDown(accountId, account.userId);
    // Waiting orders would open a trade later, so they go; what is already open stays.
    if (outcome === 'paused') await this.cancelEntries(accountId, 'The daily loss limit was hit');
  }

  private async cancelEntries(accountId: string, reason: string) {
    const entries = await this.deps.db.select({ id: paperOrders.id }).from(paperOrders).where(and(
      eq(paperOrders.paperAccountId, accountId), inArray(paperOrders.status, [...OPEN_STATUSES]), eq(paperOrders.reduceOnly, false),
    ));
    for (const o of entries) await this.deps.orders.endIfOpen(o.id, 'CANCELLED', reason);
  }

  private async windDown(accountId: string, userId: string) {
    await this.cancelEntries(accountId, 'The challenge has ended');
    for (const p of await this.deps.positions.openForAccount(accountId)) {
      // A market that is closed refuses the close; the sweep tries again.
      await this.deps.positionService.close(userId, p.id, 'LIQUIDATION').catch(e => this.deps.log('warn', 'Paper challenge could not close a position yet', { positionId: p.id, error: e instanceof Error ? e.message : String(e) }));
    }
  }
}
