import { eq } from 'drizzle-orm';
import { paperOrders } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import { dec } from '../../backtesting';
import type { CurrencyConverter } from '../accounts/currency';
import { LedgerWriter, lockAccount } from '../accounts/ledger';
import { leverageFor, markPrice, usableFloating, usableMark, type MarginService } from '../accounts/margin';
import { maxQuantity, paperMarketOpen, paperNextOpen, tradableQuote } from '../execution/market-conditions';
import type { MarketNews } from '../execution/market-news';
import { triggerPrice } from '../execution/order-fill.engine';
import { lockOpenPosition, positionState, settingsOf, type OrderMetadata, type OrderRow, type PaperExecutionEngine, type PositionRow } from '../execution/paper-execution.engine';
import { feeFor } from '../execution/trading-costs';
import { isForex } from '../instruments/contract-specs';
import { PaperError } from '../paper-trading.errors';
import type { PaperTradingRepository } from '../paper-trading.repository';
import type { MarketPrices, OrderSide, SymbolRules } from '../paper-trading.types';
import { openingQuantity } from '../positions/position-manager';
import { protectionOf, syncProtection, trailingStop, validateProtection, workingProtection } from '../positions/protection';
import { endOrder } from './end-order';
import { freshQuote, marketableLimit, orderReference, validateOrder, type EditOrderInput } from './order-controls';
import { isExpired, orderExpiry } from './order-expiry';
import { reservationFor, reservationPrice } from './order-manager';
import { OPEN_STATUSES, type OrderRepository } from './order.repository';

type EditDeps = {
  db: AppDatabase; orders: OrderRepository; repo: PaperTradingRepository; prices: MarketPrices; rates: CurrencyConverter;
  execution: PaperExecutionEngine; margin: MarginService; news: MarketNews; clock: { now(): Date };
};

const isLive = (order: OrderRow) => OPEN_STATUSES.some(status => status === order.status);
const cannotEdit = (status: string) => new PaperError('NOT_CANCELLABLE', `This order is already ${status.toLowerCase()}.`, { status });

function protectiveEdit(order: OrderRow, input: EditOrderInput, position: PositionRow, reference: string, rules: SymbolRules) {
  if (order.orderType === 'LIMIT') {
    if (input.stopLoss !== undefined || input.trailingDistance !== undefined) {
      throw new PaperError('INVALID_ORDER', 'This order is a take profit.', { fields: { [input.stopLoss !== undefined ? 'stopLoss' : 'trailingDistance']: 'Edit the stop order instead.' } });
    }
    const price = input.price ?? (input.takeProfit === undefined ? order.price : input.takeProfit);
    const fields = input.price !== undefined || input.takeProfit !== undefined
      ? validateProtection({ takeProfit: price }, position.side, position.averageEntryPrice, rules.tickSize) : {};
    if (Object.keys(fields).length) throw new PaperError('INVALID_ORDER', 'Invalid protection.', { fields });
    return { price, stopPrice: null, stopLoss: null, takeProfit: null, trailingDistance: null, trailingAnchor: null, remove: price === null };
  }
  if (input.takeProfit !== undefined) {
    throw new PaperError('INVALID_ORDER', 'This order is a stop.', { fields: { takeProfit: 'Edit the limit order instead.' } });
  }
  const original = protectionOf([order]);
  const stopLoss = input.stopPrice ?? (input.stopLoss === undefined ? original.stopLoss : input.stopLoss);
  const trailingDistance = input.trailingDistance === undefined ? original.trailingDistance : input.trailingDistance;
  const fields = validateProtection({
    stopLoss: input.stopPrice !== undefined || input.stopLoss !== undefined ? stopLoss : null,
    trailingDistance,
  }, position.side, reference, rules.tickSize);
  if (fields.stopLoss && input.stopPrice !== undefined) {
    fields.stopPrice = fields.stopLoss;
    delete fields.stopLoss;
  }
  if (Object.keys(fields).length) throw new PaperError('INVALID_ORDER', 'Invalid protection.', { fields });
  const sameTrail = trailingDistance && original.trailingDistance && dec.cmp(trailingDistance, original.trailingDistance) === 0;
  const trailingAnchor = trailingDistance ? (sameTrail ? order.trailingAnchor : null) ?? reference : null;
  const stopPrice = trailingDistance ? trailingStop(order.side as OrderSide, trailingAnchor!, trailingDistance, rules.tickSize, stopLoss) : stopLoss;
  return { price: null, stopPrice, stopLoss: trailingDistance ? stopLoss : null, takeProfit: null, trailingDistance, trailingAnchor, remove: stopPrice === null };
}

export async function editOrder(deps: EditDeps, userId: string, orderId: string, input: EditOrderInput) {
  const existing = await deps.orders.getForUser(userId, orderId);
  if (!existing) throw new PaperError('NOT_FOUND', 'Order not found.');
  if (!isLive(existing) || isExpired(existing, deps.clock.now())) throw cannotEdit(isLive(existing) ? 'EXPIRED' : existing.status);
  if (existing.source !== 'USER' && existing.source !== 'PROTECTIVE') {
    throw new PaperError('NOT_CANCELLABLE', 'Only user orders and protective orders can be edited.');
  }
  const rules = await deps.repo.symbolRulesById(existing.symbolId);
  if (!rules) throw new PaperError('UNKNOWN_SYMBOL', 'This market is no longer tradable.');
  const [rawQuote, rate, marks] = await Promise.all([
    deps.prices.quote(rules), deps.rates.rate(rules.quoteAsset), deps.margin.marks(existing.paperAccountId), deps.news.refresh(),
  ]);
  const news = rawQuote ? deps.news.active(rules, rawQuote.time) : false;

  const immediate = await deps.db.transaction(async tx => {
    const account = await lockAccount(tx, existing.paperAccountId, userId);
    if (!account) throw new PaperError('NOT_FOUND', 'Paper account not found.');
    const [order] = await tx.select().from(paperOrders).where(eq(paperOrders.id, orderId)).for('update');
    const now = deps.clock.now();
    if (!order || !isLive(order) || isExpired(order, now)) throw cannotEdit(order && isLive(order) ? 'EXPIRED' : order?.status ?? 'CANCELLED');
    const reprices = input.quantity !== undefined || input.price !== undefined || input.stopPrice !== undefined;
    if (account.status !== 'ACTIVE' && order.source === 'USER' && !order.reduceOnly && reprices) {
      throw new PaperError('ACCOUNT_NOT_ACTIVE', `The account is ${account.status.toLowerCase()}; this order can only be cancelled.`);
    }
    // What is left of an order already due at the market price is a new market order: none are taken while it is closed.
    const dueAtMarket = order.orderType === 'MARKET' || order.orderType === 'STOP_MARKET' && order.triggeredAt !== null;
    if (dueAtMarket && input.quantity !== undefined && dec.cmp(input.quantity, order.quantity) > 0 && !paperMarketOpen(rules, now.getTime())) {
      throw new PaperError('MARKET_CLOSED', `${rules.symbol} is closed.`, { nextOpen: paperNextOpen(rules, now.getTime()) });
    }
    const quote = freshQuote(rawQuote, now, rules, account.accountType, news);
    const mark = quote ?? (rawQuote && usableMark(rules, rawQuote, now.getTime()) ? tradableQuote(rawQuote, rules, account.accountType, news) : null);
    const quantity = input.quantity ?? order.quantity;
    const remaining = dec.sub(quantity, order.filledQuantity);
    if (dec.isNegative(remaining)) throw new PaperError('INVALID_ORDER', 'The quantity is already filled in part.', { fields: { quantity: 'Cannot be less than the filled quantity.' } });
    const protectionChanged = input.stopLoss !== undefined || input.takeProfit !== undefined || input.trailingDistance !== undefined;
    const siblings = order.source === 'USER' && protectionChanged && dec.cmp(order.filledQuantity, '0') > 0
      ? await workingProtection(tx, account.id, order.symbolId).for('update') : [];
    const position = await lockOpenPosition(tx, account.id, order.symbolId);
    const side = order.side as OrderSide;
    const type = order.orderType;
    const protect = order.source === 'PROTECTIVE';
    if (!protect && input.quantity !== undefined && dec.cmp(quantity, maxQuantity(rules)) > 0) {
      throw new PaperError('INVALID_ORDER', 'The order does not meet the symbol’s trading rules.', { fields: { quantity: `Quantity is above the maximum ${maxQuantity(rules)}.` } });
    }
    const settings = settingsOf(order);
    const metadata = order.metadata as OrderMetadata;
    const ledger = new LedgerWriter(tx, account, now);
    const tif = input.expiresAt === undefined ? order.timeInForce : input.expiresAt === null ? 'GTC' : 'GTD';
    const expiresAt = input.expiresAt === undefined ? order.expiresAt : orderExpiry(tif, input.expiresAt, now);

    let values = {
      price: input.price ?? order.price, stopPrice: input.stopPrice ?? order.stopPrice,
      stopLoss: input.stopLoss === undefined ? order.stopLoss : input.stopLoss,
      takeProfit: input.takeProfit === undefined ? order.takeProfit : input.takeProfit,
      trailingDistance: input.trailingDistance === undefined ? order.trailingDistance : input.trailingDistance,
      trailingAnchor: order.trailingAnchor,
    };
    if (protect) {
      if (!position) throw new PaperError('NO_POSITION', 'This position is already closed.');
      const unsupported = type === 'LIMIT' ? 'stopPrice' : 'price';
      if (input[unsupported] !== undefined) throw new PaperError('INVALID_ORDER', 'Invalid price for this order type.', { fields: { [unsupported]: 'Does not apply to this order.' } });
      if (input.quantity !== undefined && dec.cmp(remaining, position.quantity) > 0) {
        throw new PaperError('INVALID_ORDER', 'The protection quantity exceeds the position.', { fields: { quantity: 'Exceeds the open quantity.' } });
      }
      const { remove, ...leg } = protectiveEdit(order, input, position, mark ? markPrice(position.side, mark) : position.lastMarkPrice ?? position.averageEntryPrice, rules);
      if (remove) {
        await endOrder(tx, ledger, order, 'CANCELLED', 'Protection removed', now);
        await ledger.commit();
        return null;
      }
      values = leg;
    }

    const draft = { type, side, quantity, price: values.price ?? undefined, stopPrice: values.stopPrice ?? undefined };
    const reference = orderReference(draft, mark);
    if (!reference) throw new PaperError('STALE_PRICE', 'A fresh price is needed to edit this order.');
    const recheckProtection = !protect && (protectionChanged || input.price !== undefined || input.stopPrice !== undefined);
    const resizedRemainder = input.quantity !== undefined && !dec.isZero(remaining) && !dec.isZero(order.filledQuantity);
    validateOrder(resizedRemainder ? { ...draft, quantity: remaining } : draft, rules, reference, quote, recheckProtection ? values : {},
      !protect && input.stopPrice !== undefined && !order.triggeredAt, !protect && order.reduceOnly, protect);
    if (dec.isZero(remaining) && dec.isZero(order.filledQuantity)) {
      throw new PaperError('INVALID_ORDER', 'Invalid quantity.', { fields: { quantity: 'Must be positive.' } });
    }

    const leverage = position && position.side === (side === 'BUY' ? 'LONG' : 'SHORT') ? position.leverage : leverageFor(account, rules.exchange);
    let reserved = '0';
    if (!order.reduceOnly && !dec.isZero(remaining)) {
      if (!rate) throw new PaperError('STALE_PRICE', `No price to convert ${rules.quoteAsset} into the account currency yet.`);
      const price = reservationPrice(draft, reference);
      reserved = reservationFor(openingQuantity(position && positionState(position), side, remaining, false), price, rate, leverage, feeFor(settings, rules, remaining, price, rate));
    }
    const delta = dec.sub(reserved, order.reservedAmount);
    const key = `order:${order.id}:edit:${crypto.randomUUID()}`;
    if (dec.isNegative(delta)) ledger.release(`${key}:release`, dec.abs(delta), order.id, 'Reservation reduced on edit');
    else if (!dec.isZero(delta)) {
      if (marks.size) ledger.floating = usableFloating((await deps.margin.state(tx, account, marks)).floatingPnl, leverage);
      ledger.reserve(`${key}:reserve`, delta, order.id, 'Reservation increased on edit');
    }

    const limitEdited = input.price !== undefined || protect && input.takeProfit !== undefined;
    const marketable = limitEdited && (type === 'LIMIT' || order.triggeredAt !== null) && marketableLimit(draft, quote, now, rules, settings);
    await tx.update(paperOrders).set({
      ...values, quantity, timeInForce: tif, expiresAt, reservedAmount: reserved,
      ...(dec.isZero(remaining) && { status: 'FILLED', filledAt: order.filledAt ?? now }),
      ...(protect && (input.stopPrice !== undefined || protectionChanged) && { triggeredAt: null }),
      metadata: {
        ...metadata,
        ...(limitEdited && { marketableOnArrival: marketable, arrivalQuoteTime: marketable ? quote!.time : null }),
        ...(marketable && { protectionAfter: undefined }),
        ...(protect && input.trailingDistance !== undefined && { trailRevision: crypto.randomUUID() }),
      },
    }).where(eq(paperOrders.id, orderId));
    if (!protect && protectionChanged && position && metadata.fill?.positionId === position.id && position.side === (side === 'BUY' ? 'LONG' : 'SHORT')) {
      await syncProtection(tx, ledger, {
        accountId: account.id, userId, symbolId: order.symbolId, orders: siblings, position: positionState(position),
        now, tick: rules.tickSize, execution: settings, requested: values, entry: order, quote: mark ?? undefined,
        reference: mark ? triggerPrice(position.side === 'LONG' ? 'SELL' : 'BUY', mark, isForex(rules.exchange)) : reference,
      });
    }
    await ledger.commit();
    return marketable && !dec.isZero(remaining) ? rawQuote : null;
  });

  if (immediate) await deps.execution.fill(orderId, immediate);
}
