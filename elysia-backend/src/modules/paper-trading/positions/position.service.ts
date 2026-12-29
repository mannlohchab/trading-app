import { dec } from '../../backtesting';
import type { CurrencyConverter } from '../accounts/currency';
import { accountPnl, markPrice, usableMark } from '../accounts/margin';
import { tradableQuote } from '../execution/market-conditions';
import type { MarketNews } from '../execution/market-news';
import type { AccountType } from '../execution/trading-costs';
import type { OrderService } from '../orders/order.service';
import { PaperError } from '../paper-trading.errors';
import type { PaperTradingRepository } from '../paper-trading.repository';
import type { MarketPrices } from '../paper-trading.types';
import { exposure } from '../portfolio/pnl.service';
import { positionState, type PositionRow } from '../execution/paper-execution.engine';
import type { PositionRepository } from './position.repository';

export class PositionService {
  constructor(private readonly deps: { positions: PositionRepository; orders: OrderService; repo: PaperTradingRepository; prices: MarketPrices; rates: CurrencyConverter; news: MarketNews; clock: { now(): Date } }) {}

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
    return {
      id: p.id, accountId: p.paperAccountId, exchange: p.exchange, symbol: p.symbol, side: p.side, status: p.status,
      quantity: dec.from(p.quantity), averageEntryPrice: dec.from(p.averageEntryPrice), collateral: dec.from(p.collateral),
      costBasis: dec.from(p.costBasis), leverage: p.leverage, quoteAsset: p.quoteAsset, conversionRate: rate, swap: dec.from(p.swap),
      markPrice: mark, markTime, unrealizedPnl: mark && rate ? dec.round(accountPnl(state, { price: mark, rate }), 8) : p.status === 'OPEN' ? null : '0',
      exposure: mark && rate ? dec.round(dec.mul(exposure(state, mark), rate), 8) : '0',
      realizedPnl: dec.from(p.realizedPnl), totalFees: dec.from(p.totalFees),
      openedAt: p.openedAt, updatedAt: p.updatedAt, closedAt: p.closedAt,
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

  /** Closes the whole position with a reduce-only market order. Repeating the request returns the same order. */
  async close(userId: string, id: string, source: 'CLOSE' | 'LIQUIDATION' = 'CLOSE') {
    const p = await this.deps.positions.getForUser(userId, id);
    if (!p) throw new PaperError('NOT_FOUND', 'Position not found.');
    if (p.status !== 'OPEN') throw new PaperError('NO_POSITION', 'This position is already closed.');
    const { order } = await this.deps.orders.place(userId, {
      accountId: p.paperAccountId, exchange: p.exchange, symbol: p.symbol, side: p.side === 'LONG' ? 'SELL' : 'BUY', type: 'MARKET',
      quantity: dec.from(p.quantity), reduceOnly: true,
      // The engine must be able to try a liquidation again if the first one could not fill.
      idempotencyKey: source === 'CLOSE' ? `close:${p.id}` : undefined,
    }, { source });
    return { order, position: await this.get(userId, id) };
  }
}
