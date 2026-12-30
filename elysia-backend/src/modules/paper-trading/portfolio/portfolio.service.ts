// Portfolio aggregation: balances come from the account row (kept in step with the ledger in the same
// transaction as every change), positions are marked with current prices. No ledger replay per request.
import { DAY_MS, newYorkClose } from '../execution/new-york-close';
import { dec } from '../../backtesting';
import { accountView } from '../accounts/account.service';
import { marginState } from '../accounts/margin';
import type { AccountRepository } from '../accounts/account.repository';
import type { AppDatabase } from '../../../db/types';
import type { OrderRepository } from '../orders/order.repository';
import { MARGIN, ORDER_LIMITS } from '../paper-trading.constants';
import { PaperError } from '../paper-trading.errors';
import type { PositionRepository } from '../positions/position.repository';
import type { PositionService } from '../positions/position.service';
import type { TradeAnalyticsQuery } from '../paper-trading.schemas';
import { returnPercent } from './pnl.service';
import { pastTrades, tradeAnalytics } from './trade-analytics';

export class PortfolioService {
  constructor(private readonly deps: { db: AppDatabase; clock: { now(): Date }; orders: OrderRepository; accounts: AccountRepository; positions: PositionRepository; positionService: PositionService }) {}

  async summary(userId: string, accountId: string) {
    const account = await this.deps.accounts.getForUser(userId, accountId);
    if (!account) throw new PaperError('NOT_FOUND', 'Paper account not found.');
    const a = accountView(account);
    const now = this.deps.clock.now().getTime();
    const day = Math.floor(now / DAY_MS) * DAY_MS;
    const close = newYorkClose(day);
    const start = new Date(now >= close ? close : newYorkClose(day - DAY_MS));
    const [openOrders, open, priorCash] = await Promise.all([
      this.deps.orders.countOpen(this.deps.db, accountId),
      this.deps.positions.openForAccount(accountId),
      a.challenge ? undefined : this.deps.accounts.cashBefore(accountId, start),
    ]);
    // Standard accounts record cash, so the daily result includes the full floating P&L.
    const opening = a.challenge
      ? (a.challenge.dayEnd > now ? a.challenge.dayStartEquity : null)
      : (priorCash == null ? a.initialBalance : dec.from(priorCash));
    const positions = await Promise.all(open.map(p => this.deps.positionService.view(p)));
    const unpriced = positions.filter(p => p.unrealizedPnl === null).map(p => p.symbol);
    const unrealized = dec.sum(positions.map(p => p.unrealizedPnl ?? '0'));
    // Without a fresh price a position is valued at cost (unrealized 0) and listed in `unpricedSymbols`.
    const equity = dec.add(a.cashBalance, unrealized);
    const margin = marginState(a.cashBalance, a.reservedBalance, positions.map(p => ({
      side: p.side, quantity: p.quantity, averageEntryPrice: p.averageEntryPrice, collateral: p.collateral, leverage: p.leverage,
      mark: p.markPrice && p.conversionRate ? { price: p.markPrice, rate: p.conversionRate } : null,
    })));
    return {
      accountId, name: a.name, currency: a.currency, status: a.status,
      accountType: a.accountType, forexLeverage: a.forexLeverage, cryptoLeverage: a.cryptoLeverage,
      initialBalance: a.initialBalance,
      cashBalance: a.cashBalance,
      /** What new orders can use: free margin. Without leveraged positions, cash minus what is reserved. */
      availableBalance: dec.round(margin.freeMargin, 12),
      usedMargin: margin.usedMargin,
      marginEquity: dec.round(margin.equity, 8),
      /** Equity ÷ used margin in percent; null without leveraged positions. */
      marginLevel: margin.marginLevel,
      marginCallLevel: MARGIN.callLevel, stopOutLevel: MARGIN.stopOutLevel, marginCallAt: a.marginCallAt,
      reservedBalance: a.reservedBalance,
      totalEquity: dec.round(equity, 8),
      realizedPnl: a.realizedPnl,
      unrealizedPnl: dec.round(unrealized, 8),
      totalFees: a.totalFees,
      totalSwap: a.totalSwap,
      todayPnl: opening == null || unpriced.length ? null : dec.round(dec.sub(equity, opening), 8),
      netPnl: dec.round(dec.sub(equity, a.initialBalance), 8),
      returnPercent: returnPercent(equity, a.initialBalance),
      totalExposure: dec.round(dec.sum(positions.map(p => p.exposure)), 8),
      /** What this account may still open; enforced again when an order is placed. */
      limits: {
        openOrders, maxOpenOrders: ORDER_LIMITS.maxOpenOrdersPerAccount,
        openPositions: positions.length, maxOpenPositions: ORDER_LIMITS.maxOpenPositionsPerAccount,
        maxOrdersPerMinute: ORDER_LIMITS.maxOrdersPerMinute,
      },
      openPositions: positions,
      challenge: a.challenge,
      unpricedSymbols: unpriced,
      valuedAt: new Date(now).toISOString(),
    };
  }

  /** The account's past trades: figures over the ones that match the filters, and a page of them, newest first. */
  async trades(userId: string, accountId: string, q: TradeAnalyticsQuery) {
    const account = await this.deps.accounts.getForUser(userId, accountId);
    if (!account) throw new PaperError('NOT_FOUND', 'Paper account not found.');
    const [closed, releases, stops] = await Promise.all([this.deps.positions.closedForAccount(accountId), this.deps.positions.releasesForAccount(accountId), this.deps.positions.stopsForAccount(accountId)]);
    const all = pastTrades(
      closed.map(p => ({
        id: p.id, symbol: p.symbol, side: p.side, averageEntryPrice: dec.from(p.averageEntryPrice),
        realizedPnl: dec.from(p.realizedPnl), totalFees: dec.from(p.totalFees), swap: dec.from(p.swap), openedAt: p.openedAt, closedAt: p.closedAt ?? p.updatedAt,
        // A stop belongs to the position that was open on its symbol, against its side, when it was placed.
        hadStop: stops.some(s => s.symbolId === p.symbolId && s.side === (p.side === 'LONG' ? 'SELL' : 'BUY') && s.createdAt >= p.openedAt && s.createdAt <= (p.closedAt ?? p.updatedAt)),
      })),
      releases.flatMap(r => (r.positionId && r.quantity
        ? [{ positionId: r.positionId, quantity: dec.from(r.quantity), released: dec.abs(dec.from(r.reservedDelta)), cost: r.cost && dec.from(r.cost), proceeds: r.proceeds && dec.from(r.proceeds), source: r.source, orderType: r.orderType, trailing: r.trailing }]
        : [])),
    );
    const result = tradeAnalytics(all, Number(account.initialBalance), {
      symbols: q.symbols, side: q.side, outcome: q.outcome, from: q.from, to: q.to, timezone: q.timezone,
    });
    return {
      accountId, currency: account.currency,
      startingBalance: result.startingBalance,
      analytics: result.analytics,
      fees: result.fees,
      averageHoldingMs: result.averageHoldingMs,
      /** Closed trades on the account, whatever the filters. */
      allTrades: all.length,
      symbols: [...new Set(all.map(t => t.symbol_key))].sort(),
      trades: result.trades.slice(q.offset, q.offset + q.limit).map(t => ({
        id: t.id, symbol: t.symbol_key, side: t.side, quantity: t.quantity, entryPrice: t.entry_price, exitPrice: t.exit_price,
        openedAt: t.entry_time, closedAt: t.exit_time, grossPnl: t.gross, fees: t.fees, swap: t.swap, netPnl: t.net, returnPct: t.return_pct, exit: t.exit, hadStop: t.hadStop,
      })),
      total: result.trades.length, limit: q.limit, offset: q.offset,
    };
  }
}
