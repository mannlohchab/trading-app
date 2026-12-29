import type { AppDatabase } from '../../../db/types';
import { dec } from '../../backtesting';
import type { CurrencyConverter } from '../accounts/currency';
import { accountPnl, markPrice, usableMark } from '../accounts/margin';
import { LedgerWriter, lockAccount } from '../accounts/ledger';
import { tradableQuote } from '../execution/market-conditions';
import type { MarketNews } from '../execution/market-news';
import { triggerPrice } from '../execution/order-fill.engine';
import { executionFor, type AccountType } from '../execution/trading-costs';
import { isForex } from '../instruments/contract-specs';
import { orderView, type OrderService } from '../orders/order.service';
import { PaperError } from '../paper-trading.errors';
import type { PaperTradingRepository } from '../paper-trading.repository';
import type { MarketPrices } from '../paper-trading.types';
import { exposure } from '../portfolio/pnl.service';
import { lockOpenPosition, positionState, type OrderMetadata, type PositionRow } from '../execution/paper-execution.engine';
import type { PositionRepository } from './position.repository';
import { isExpired } from '../orders/order-expiry';
import type { OrderRepository } from '../orders/order.repository';
import { noProtection, protectionView, syncProtection, validateProtection, workingProtection, type Protection } from './protection';

type CloseInput = { quantity?: string; clientOrderId?: string };

export class PositionService {
  constructor(private readonly deps: { db: AppDatabase; orderRepo: OrderRepository; positions: PositionRepository; orders: OrderService; repo: PaperTradingRepository; prices: MarketPrices; rates: CurrencyConverter; news: MarketNews; clock: { now(): Date } }) {}

  /** A position with its current mark. Money is in the account's currency; unrealized P/L is null when no fresh price is available. */
  async view(p: PositionRow & { symbol: string; exchange: string; quoteAsset: string; accountType: AccountType }) {
    let mark: string | null = null, markTime: number | null = null, rate: string | null = null;
    if (p.status === 'OPEN') {
      const rules = await this.deps.repo.symbolRulesById(p.symbolId);
      const [q, r] = await Promise.all([rules && this.deps.prices.quote(rules), this.deps.rates.rate(p.quoteAsset), this.deps.news.refresh()]);
      rate = r;
      if (rules && q && r && usableMark(rules, q, this.deps.clock.now().getTime())) {
        mark = markPrice(p.side, tradableQuote(q, rules, p.accountType, this.deps.news.active(rules, q.time)));
        markTime = q.time;
      }
    }
    const state = positionState(p);
    const protection = p.status === 'OPEN'
      ? protectionView((await workingProtection(this.deps.db, p.paperAccountId, p.symbolId)).filter(o => !isExpired(o, this.deps.clock.now())))
      : noProtection;
    return {
      id: p.id, accountId: p.paperAccountId, exchange: p.exchange, symbol: p.symbol, side: p.side, status: p.status,
      quantity: dec.from(p.quantity), averageEntryPrice: dec.from(p.averageEntryPrice), collateral: dec.from(p.collateral),
      costBasis: dec.from(p.costBasis), leverage: p.leverage, quoteAsset: p.quoteAsset, conversionRate: rate, swap: dec.from(p.swap),
      markPrice: mark, markTime, unrealizedPnl: mark && rate ? dec.round(accountPnl(state, { price: mark, rate }), 8) : p.status === 'OPEN' ? null : '0',
      exposure: mark && rate ? dec.round(dec.mul(exposure(state, mark), rate), 8) : '0',
      realizedPnl: dec.from(p.realizedPnl), totalFees: dec.from(p.totalFees),
      ...protection, openedAt: p.openedAt, updatedAt: p.updatedAt, closedAt: p.closedAt,
    };
  }

  async list(userId: string, f: Parameters<PositionRepository['list']>[1]) {
    const { total, rows } = await this.deps.positions.list(userId, f);
    return { positions: await Promise.all(rows.map(r => this.view(r))), total, limit: f.limit, offset: f.offset };
  }

  async get(userId: string, id: string) {
    const p = await this.deps.positions.getForUser(userId, id);
    if (!p) throw new PaperError('NOT_FOUND', 'Position not found.');
    return this.view(p);
  }

  async protect(userId: string, id: string, requested: Protection) {
    const p = await this.deps.positions.getForUser(userId, id);
    if (!p) throw new PaperError('NOT_FOUND', 'Position not found.');
    if (p.status !== 'OPEN') throw new PaperError('NO_POSITION', 'This position is already closed.');
    const rules = await this.deps.repo.symbolRulesById(p.symbolId);
    if (!rules) throw new PaperError('UNKNOWN_SYMBOL', 'This market is no longer tradable.');
    const [rawQuote] = await Promise.all([this.deps.prices.quote(rules), this.deps.news.refresh()]);
    const news = rawQuote ? this.deps.news.active(rules, rawQuote.time) : false;
    await this.deps.db.transaction(async tx => {
      const account = await lockAccount(tx, p.paperAccountId, userId);
      if (!account) throw new PaperError('NOT_FOUND', 'Paper account not found.');
      const orders = await workingProtection(tx, p.paperAccountId, p.symbolId).for('update');
      const position = await lockOpenPosition(tx, p.paperAccountId, p.symbolId);
      if (!position || position.id !== id) throw new PaperError('NO_POSITION', 'This position is already closed.');
      const now = this.deps.clock.now();
      const quote = rawQuote && usableMark(rules, rawQuote, now.getTime()) ? tradableQuote(rawQuote, rules, account.accountType, news) : null;
      const reference = quote ? markPrice(position.side, quote) : dec.from(position.lastMarkPrice ?? position.averageEntryPrice);
      const fields = validateProtection(requested, position.side, reference, rules.tickSize);
      if (Object.keys(fields).length) throw new PaperError('INVALID_ORDER', 'Invalid protection.', { fields });
      const ledger = new LedgerWriter(tx, account, now);
      await syncProtection(tx, ledger, {
        accountId: account.id, userId, symbolId: p.symbolId, position: positionState(position),
        orders, now, tick: rules.tickSize, execution: executionFor(account.accountType, rules.exchange),
        requested, quote: quote ?? undefined, reference: quote ? triggerPrice(position.side === 'LONG' ? 'SELL' : 'BUY', quote, isForex(rules.exchange)) : reference,
      });
      await ledger.commit();
    });
    return this.get(userId, id);
  }

  /** Submits a reduce-only close bound to this position, even if the same symbol is reopened. */
  async close(userId: string, id: string, source: 'CLOSE' | 'LIQUIDATION' = 'CLOSE', input: CloseInput = {}) {
    const p = await this.deps.positions.getForUser(userId, id);
    if (!p) throw new PaperError('NOT_FOUND', 'Position not found.');
    const full = input.quantity === undefined;
    const key = source === 'CLOSE' ? (full ? `close:${id}` : input.clientOrderId) : undefined;
    if (p.status !== 'OPEN') {
      const existing = !full && key && await this.deps.orderRepo.byIdempotencyKey(this.deps.db, p.paperAccountId, key);
      if (existing && existing.source === source && (existing.metadata as OrderMetadata).closePositionId === id) {
        return { order: orderView({ ...existing, symbol: p.symbol, exchange: p.exchange }), position: await this.view(p) };
      }
      throw new PaperError('NO_POSITION', 'This position is already closed.');
    }
    const { order } = await this.deps.orders.place(userId, {
      accountId: p.paperAccountId, exchange: p.exchange, symbol: p.symbol, side: p.side === 'LONG' ? 'SELL' : 'BUY', type: 'MARKET',
      quantity: input.quantity ?? dec.from(p.quantity), reduceOnly: true, idempotencyKey: key,
    }, { source, close: { positionId: p.id, full } });
    return { order, position: await this.get(userId, id) };
  }
}
