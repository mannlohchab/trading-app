import { and, eq } from 'drizzle-orm';
import { paperAccounts, paperOrders, paperStrategyInstances } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { Logger } from '../../../logger';
import { dec, type Decimal } from '../../backtesting';
import { normalizeSymbol } from '../../market/domain/rules';
import { convertible, type CurrencyConverter } from '../accounts/currency';
import { LedgerWriter, lockAccount } from '../accounts/ledger';
import { leverageFor, usableFloating, type MarginService } from '../accounts/margin';
import type { ExecutionSettings } from '../execution/execution.types';
import { paperMarketOpen, paperNextOpen } from '../execution/market-conditions';
import type { MarketNews } from '../execution/market-news';
import { executionFor, feeFor } from '../execution/trading-costs';
import { maxQuoteAgeMs } from '../instruments/contract-specs';
import { endOrder, lockOpenPosition, positionState, type OrderMetadata, type OrderRow, type PaperExecutionEngine } from '../execution/paper-execution.engine';
import { ORDER_LIMITS, PAPER_CURRENCY, PAPER_EXCHANGE } from '../paper-trading.constants';
import { isPaused } from '../accounts/challenge';
import { PaperError } from '../paper-trading.errors';
import type { PaperTradingRepository } from '../paper-trading.repository';
import type { MarketPrices, OrderSource, OrderType } from '../paper-trading.types';
import { openingQuantity, reducibleQuantity } from '../positions/position-manager';
import { countOpenPositions } from '../positions/position.repository';
import { reservationFor, reservationPrice } from './order-manager';
import { OPEN_STATUSES, type OrderRepository } from './order.repository';
import { freshQuote, marketableLimit, orderReference, validateOrder, type EditOrderInput, type ProtectionChanges } from './order-controls';
import { isExpired, orderExpiry, type TimeInForce } from './order-expiry';
import { editOrder } from './edit-order';
import { deadlineExpired } from '../strategies/strategy-deadline';

export type PlaceOrderInput = ProtectionChanges & {
  accountId: string;
  /** BINANCE when left out. */
  exchange?: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  type: OrderType;
  quantity: Decimal;
  price?: Decimal;
  stopPrice?: Decimal;
  timeInForce?: TimeInForce;
  expiresAt?: string;
  reduceOnly?: boolean;
  idempotencyKey?: string;
};
export type PlaceOrderOptions = {
  source?: OrderSource;
  strategyInstanceId?: string;
  strategyVersionId?: string;
  execution?: ExecutionSettings;
  metadata?: OrderMetadata;
  close?: { positionId: string; full: boolean };
};

export const orderView = (o: OrderRow & { symbol: string; exchange: string }) => ({
  id: o.id, accountId: o.paperAccountId, exchange: o.exchange, symbol: o.symbol, side: o.side, type: o.orderType,
  quantity: dec.from(o.quantity), price: o.price && dec.from(o.price), stopPrice: o.stopPrice && dec.from(o.stopPrice),
  status: o.status, filledQuantity: dec.from(o.filledQuantity), averageFillPrice: o.averageFillPrice && dec.from(o.averageFillPrice),
  commission: dec.from(o.commission), reservedAmount: dec.from(o.reservedAmount), timeInForce: o.timeInForce, reduceOnly: o.reduceOnly,
  stopLoss: o.stopLoss && dec.from(o.stopLoss), takeProfit: o.takeProfit && dec.from(o.takeProfit),
  trailingDistance: o.trailingDistance && dec.from(o.trailingDistance), expiresAt: o.expiresAt, parentOrderId: o.parentOrderId ?? (o.source === 'PROTECTIVE' ? (o.metadata as OrderMetadata).entryOrderId ?? null : null),
  source: o.source, strategyInstanceId: o.strategyInstanceId, clientOrderId: o.idempotencyKey ?? (o.metadata as OrderMetadata).closeClientOrderId ?? null, ocoGroup: o.ocoGroup, rejectReason: o.rejectReason,
  createdAt: o.createdAt, updatedAt: o.updatedAt, triggeredAt: o.triggeredAt, filledAt: o.filledAt, cancelledAt: o.cancelledAt,
});

export class OrderService {
  constructor(private readonly deps: {
    db: AppDatabase; repo: PaperTradingRepository; orders: OrderRepository; execution: PaperExecutionEngine; prices: MarketPrices; rates: CurrencyConverter; margin: MarginService; news: MarketNews; clock: { now(): Date }; log: Logger;
  }) {}

  /** Judges a challenge account just before a new trade, so one placed right after a limit is hit is refused. */
  beforeEntry?: (accountId: string) => Promise<void>;

  /**
   * Places a simulated order: validates it, reserves funds under the account lock, then — for
   * market orders and limits that are already marketable — fills it immediately on a fresh quote.
   * Market orders are refused rather than filled on a stale or missing price.
   */
  async place(userId: string, input: PlaceOrderInput, opts: PlaceOrderOptions = {}) {
    const symbolCode = normalizeSymbol(input.symbol);
    const exchange = input.exchange ?? PAPER_EXCHANGE;
    const rules = symbolCode ? await this.deps.repo.symbolRules(exchange, symbolCode) : null;
    if (!rules) throw new PaperError('UNKNOWN_SYMBOL', `${input.symbol} is not an active ${exchange} market.`);
    // Accounts hold USDT. Crypto pairs must be priced in it; forex amounts are converted to it.
    if (exchange === PAPER_EXCHANGE ? rules.quoteAsset !== PAPER_CURRENCY : !convertible(rules.quoteAsset)) throw new PaperError('UNKNOWN_SYMBOL', `Paper accounts trade ${PAPER_CURRENCY} pairs only; ${rules.symbol} is priced in ${rules.quoteAsset}.`);
    const [owner] = await this.deps.db.select({ id: paperAccounts.id }).from(paperAccounts).where(and(eq(paperAccounts.id, input.accountId), eq(paperAccounts.userId, userId)));
    if (!owner) throw new PaperError('NOT_FOUND', 'Paper account not found.');
    const retryClose = opts.close && input.idempotencyKey === `close:${opts.close.positionId}`;
    if (input.idempotencyKey) {
      const existing = await this.deps.orders.byIdempotencyKey(this.deps.db, input.accountId, input.idempotencyKey);
      if (existing && (!retryClose || !isRetryableClose(existing, opts.close!.positionId))) {
        checkCloseKey(existing, opts);
        return { order: orderView((await this.deps.orders.get(existing.id))!), duplicate: true };
      }
    }
    const now = this.deps.clock.now();
    const isOpen = paperMarketOpen(rules, now.getTime());
    if (input.type === 'MARKET' && !isOpen) {
      throw new PaperError('MARKET_CLOSED', `${rules.symbol} is closed.`, { nextOpen: paperNextOpen(rules, now.getTime()) });
    }
    const maxAge = maxQuoteAgeMs(exchange);
    const [rate, marks, rawQuote] = await Promise.all([
      this.deps.rates.rate(rules.quoteAsset), this.deps.margin.marks(input.accountId), isOpen ? this.deps.prices.quote(rules) : null,
      isOpen && this.deps.news.refresh(),
    ]);
    if (!rate) throw new PaperError('STALE_PRICE', `No price to convert ${rules.quoteAsset} into USD yet. Try again shortly.`);

    const news = rawQuote ? this.deps.news.active(rules, rawQuote.time) : false;
    const draft = { side: input.side, type: input.type, quantity: input.quantity, price: input.price, stopPrice: input.stopPrice };
    const expiresAt = orderExpiry(input.timeInForce ?? 'GTC', input.expiresAt, now, paperNextOpen(rules, now.getTime()));
    const closing = opts.source === 'CLOSE' || opts.source === 'LIQUIDATION';
    const immediate = input.timeInForce === 'IOC' || input.timeInForce === 'FOK';
    if (!closing && !input.reduceOnly) await this.beforeEntry?.(input.accountId);

    const order = await this.deps.db.transaction(async tx => {
      const account = await lockAccount(tx, input.accountId, userId);
      if (!account) throw new PaperError('NOT_FOUND', 'Paper account not found.');
      if (account.status !== 'ACTIVE' && opts.source !== 'CLOSE' && opts.source !== 'LIQUIDATION') {
        throw new PaperError('ACCOUNT_NOT_ACTIVE', `The account is ${account.status.toLowerCase()}; it cannot take new orders.`);
      }
      if (account.challenge && account.challenge.status !== 'ACTIVE' && opts.source !== 'CLOSE' && opts.source !== 'LIQUIDATION' && !input.reduceOnly) {
        throw new PaperError('CHALLENGE_ENDED', `This challenge was ${account.challenge.status.toLowerCase()}; start a new account to keep trading.`);
      }
      if (account.challenge && isPaused(account.challenge, now.getTime()) && !closing && !input.reduceOnly) {
        throw new PaperError('CHALLENGE_PAUSED', 'The daily loss limit was hit. No new trades until 5 pm New York time.');
      }
      if (input.idempotencyKey) {
        const existing = await this.deps.orders.byIdempotencyKey(tx, account.id, input.idempotencyKey);
        if (existing) {
          checkCloseKey(existing, opts);
          if (!retryClose || !isRetryableClose(existing, opts.close!.positionId)) return { row: existing, duplicate: true as const };
          // Free the canonical full-close key for a new attempt, preserving it in the old order's view.
          await tx.update(paperOrders).set({
            idempotencyKey: null, metadata: { ...existing.metadata, closeClientOrderId: input.idempotencyKey },
          }).where(eq(paperOrders.id, existing.id));
        }
      }
      const pricedAt = this.deps.clock.now();
      if (input.type === 'MARKET' && !paperMarketOpen(rules, pricedAt.getTime())) {
        throw new PaperError('MARKET_CLOSED', `${rules.symbol} is closed.`, { nextOpen: paperNextOpen(rules, pricedAt.getTime()) });
      }
      const execution = opts.execution ?? executionFor(account.accountType, exchange);
      const quote = freshQuote(rawQuote, pricedAt, rules, account.accountType, news);
      const reference = orderReference(draft, quote);
      if (!reference) {
        if (input.type !== 'MARKET') throw new PaperError('INVALID_ORDER', 'The order needs a price.', { fields: { [input.type === 'STOP_MARKET' ? 'stopPrice' : 'price']: 'Required.' } });
        throw new PaperError('STALE_PRICE', `No fresh price for ${rules.symbol}; market orders need a price under ${maxAge / 1000} s old.`);
      }
      validateOrder(draft, rules, reference, quote, input, true, input.reduceOnly, closing || (opts.source === 'STRATEGY' && input.reduceOnly === true));
      const marketableOnArrival = input.type === 'LIMIT' && marketableLimit(draft, quote, pricedAt, rules, execution);
      const executeNow = input.type === 'MARKET' || marketableOnArrival;
      if (opts.source === 'STRATEGY' && opts.strategyInstanceId) {
        const [instance] = await tx.select().from(paperStrategyInstances).where(eq(paperStrategyInstances.id, opts.strategyInstanceId)).for('update');
        if (!instance || instance.userId !== userId || instance.paperAccountId !== account.id || instance.status !== 'RUNNING' || deadlineExpired(instance.configuration, this.deps.clock.now().getTime())) {
          throw new PaperError('INVALID_TRANSITION', 'The strategy stopped, paused or reached its deadline before order submission.');
        }
      }
      if (!opts.source || opts.source === 'USER') {
        const recent = await this.deps.orders.countSince(tx, account.id, new Date(now.getTime() - 60_000));
        if (recent >= ORDER_LIMITS.maxOrdersPerMinute) throw new PaperError('RATE_LIMITED', `At most ${ORDER_LIMITS.maxOrdersPerMinute} orders per minute per account.`);
      }
      // Closing a position is always allowed: the limit is on orders a trader leaves working.
      if (!closing && (await this.deps.orders.countOpen(tx, account.id)) >= ORDER_LIMITS.maxOpenOrdersPerAccount) {
        throw new PaperError('LIMIT_EXCEEDED', `At most ${ORDER_LIMITS.maxOpenOrdersPerAccount} open orders per account.`);
      }
      const positionRow = await lockOpenPosition(tx, account.id, rules.id);
      const position = positionRow && positionState(positionRow);
      const reduceOnly = input.reduceOnly ?? false;
      if (reduceOnly && dec.isZero(reducibleQuantity(position, input.side, input.quantity))) {
        throw new PaperError('NO_POSITION', 'A reduce-only order needs an opposite open position to reduce.');
      }
      if (opts.close && positionRow?.id !== opts.close.positionId) throw new PaperError('NO_POSITION', 'This position is already closed.');
      const quantity = opts.close?.full ? position!.quantity : input.quantity;
      if (opts.close && dec.cmp(quantity, position!.quantity) > 0) {
        throw new PaperError('INVALID_ORDER', 'The close quantity exceeds the position.', { fields: { quantity: 'Exceeds the open quantity.' } });
      }
      const opening = openingQuantity(position, input.side, quantity, reduceOnly);
      if (!positionRow && dec.cmp(opening, '0') > 0 && (await countOpenPositions(tx, account.id)) >= ORDER_LIMITS.maxOpenPositionsPerAccount) {
        throw new PaperError('LIMIT_EXCEEDED', `At most ${ORDER_LIMITS.maxOpenPositionsPerAccount} open positions per account.`);
      }
      // Reduce-only orders reserve nothing: they only release collateral. Their fee is paid from cash at fill.
      const price = reservationPrice(draft, quote && reference);
      const leverage = positionRow && positionRow.side === (input.side === 'BUY' ? 'LONG' : 'SHORT') ? positionRow.leverage : leverageFor(account, exchange);
      const reserve = reduceOnly ? '0' : reservationFor(opening, price, rate, leverage, feeFor(execution, rules, quantity, price, rate));

      const [row] = await tx.insert(paperOrders).values({
        paperAccountId: account.id, userId, symbolId: rules.id, side: input.side, orderType: input.type, quantity,
        price: input.price ?? null, stopPrice: input.stopPrice ?? null, status: input.type === 'MARKET' ? 'PENDING' : 'OPEN',
        stopLoss: input.stopLoss ?? null, takeProfit: input.takeProfit ?? null, trailingDistance: input.trailingDistance ?? null, expiresAt,
        timeInForce: input.timeInForce ?? 'GTC', reduceOnly, idempotencyKey: input.idempotencyKey ?? null,
        source: opts.source ?? 'USER', strategyInstanceId: opts.strategyInstanceId ?? null, strategyVersionId: opts.strategyVersionId ?? null,
        reservedAmount: reserve, metadata: {
          ...opts.metadata, execution, marketableOnArrival, ...(opts.close && { closePositionId: opts.close.positionId }),
          ...((immediate || marketableOnArrival) && { arrivalQuoteTime: executeNow ? quote!.time : null }),
        }, createdAt: now,
      }).returning();
      const ledger = new LedgerWriter(tx, account, now);
      if (marks.size) ledger.floating = usableFloating((await this.deps.margin.state(tx, account, marks)).floatingPnl, leverage);
      if (!dec.isZero(reserve)) ledger.reserve(`order:${row!.id}:reserve`, reserve, row!.id, `Reserved for ${input.type} ${input.side} ${input.quantity} ${rules.symbol}`);
      await ledger.commit();
      return { row: row!, duplicate: false as const, executeNow };
    });

    if (order.duplicate) return { order: orderView((await this.deps.orders.get(order.row.id))!), duplicate: true };
    this.deps.log('info', 'Paper order created', { orderId: order.row.id, accountId: input.accountId, symbol: rules.symbol, side: input.side, type: input.type, quantity: input.quantity, source: opts.source ?? 'USER' });

    // Immediate execution: market orders and marketable limits fill now on the fresh quote.
    if (rawQuote && order.executeNow) await this.deps.execution.fill(order.row.id, rawQuote);
    if (immediate) await this.endIfOpen(order.row.id, 'EXPIRED', `${input.timeInForce} order was not immediately executable`);
    return { order: orderView((await this.deps.orders.get(order.row.id))!), duplicate: false };
  }

  async edit(userId: string, orderId: string, input: EditOrderInput) {
    await editOrder(this.deps, userId, orderId, input);
    return this.get(userId, orderId);
  }

  async cancel(userId: string, orderId: string) {
    const existing = await this.deps.orders.getForUser(userId, orderId);
    if (!existing) throw new PaperError('NOT_FOUND', 'Order not found.');
    const ended = await this.endIfOpen(orderId, 'CANCELLED', 'Cancelled by user');
    if (!ended) throw new PaperError('NOT_CANCELLABLE', `This order is already ${existing.status.toLowerCase()}.`, { status: existing.status });
    this.deps.log('info', 'Paper order cancelled', { orderId });
    return orderView((await this.deps.orders.get(orderId))!);
  }

  /** Ends an open order (account lock first, then the order). Returns false if it was no longer open. */
  async endIfOpen(orderId: string, status: 'CANCELLED' | 'EXPIRED' | 'REJECTED', reason: string, onlyIfDue = false, expectedFilled?: Decimal): Promise<boolean> {
    return this.deps.db.transaction(async tx => {
      const [peek] = await tx.select({ accountId: paperOrders.paperAccountId }).from(paperOrders).where(eq(paperOrders.id, orderId));
      if (!peek) return false;
      const account = (await lockAccount(tx, peek.accountId))!;
      const [order] = await tx.select().from(paperOrders).where(eq(paperOrders.id, orderId)).for('update');
      if (!order || !OPEN_STATUSES.some(status => status === order.status)) return false;
      if (expectedFilled !== undefined && dec.cmp(order.filledQuantity, expectedFilled) !== 0) return false;
      const now = this.deps.clock.now();
      if (onlyIfDue && !isExpired(order, now)) return false;
      const ledger = new LedgerWriter(tx, account, now);
      await endOrder(tx, ledger, order, status, reason, now);
      await ledger.commit();
      return true;
    });
  }

  async get(userId: string, id: string) {
    const o = await this.deps.orders.getForUser(userId, id);
    if (!o) throw new PaperError('NOT_FOUND', 'Order not found.');
    return orderView(o);
  }

  async list(userId: string, f: Parameters<OrderRepository['list']>[1]) {
    const { total, rows } = await this.deps.orders.list(userId, f);
    return { orders: rows.map(orderView), total, limit: f.limit, offset: f.offset };
  }
}

const isRetryableClose = (order: OrderRow, positionId: string) =>
  order.source === 'CLOSE' && order.idempotencyKey === `close:${positionId}` && (order.status === 'REJECTED' || order.status === 'EXPIRED');

function checkCloseKey(order: OrderRow, opts: PlaceOrderOptions) {
  if (!opts.close) return;
  const positionId = (order.metadata as OrderMetadata).closePositionId;
  if (order.source === opts.source && (positionId === opts.close.positionId || !positionId && order.idempotencyKey === `close:${opts.close.positionId}`)) return;
  throw new PaperError('INVALID_ORDER', 'The client order ID belongs to a different order.', { fields: { clientOrderId: 'Already in use.' } });
}
