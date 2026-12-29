import { and, eq, gte, sql } from 'drizzle-orm';
import { paperTransactions } from '../../../db/schema';
import { dec, type Decimal } from '../../backtesting';
import type { Tx } from '../paper-trading.repository';
import type { OrderSide, Quote, SymbolRules } from '../paper-trading.types';
import type { ExecutionSettings, FillDecision } from './execution.types';
import { extraSlippageBps, liquidityAt } from './market-conditions';
import { marketFillPrice } from './order-fill.engine';
import type { OrderRow } from './paper-execution.engine';

export type FillProgress = {
  count: number;
  quoteTime: number;
  notional: Decimal;
};

/** Use the original ledger keys for the first fill, including when an unfilled order ends. */
export const fillKey = (id: string, count: number) => count === 0 ? `order:${id}` : `order:${id}:${count + 1}`;

export const recordedFills = (order: OrderRow) => (order.metadata.fillProgress as FillProgress | undefined)?.count ?? (dec.isZero(order.filledQuantity) ? 0 : 1);

export function fillProgress(order: OrderRow, quoteTime: number, quantity: Decimal, price: Decimal): FillProgress {
  const prior = order.metadata.fillProgress as FillProgress | undefined;
  // Older rows have no fill progress; their stored total and average are sufficient to resume them.
  const notional = prior?.notional ?? dec.mul(order.filledQuantity, order.averageFillPrice ?? '0');
  return { count: recordedFills(order) + 1, quoteTime, notional: dec.add(notional, dec.mul(quantity, price)) };
}

function needsTouchLiquidity(order: OrderRow, fill: Extract<FillDecision, { kind: 'fill' }>): boolean {
  // Explicit closes and stop-outs execute in one go. Strategies also submit synchronous signals.
  if (order.source === 'CLOSE' || order.source === 'LIQUIDATION' || order.source === 'STRATEGY') return false;
  return order.price === null || fill.liquidity === 'taker' || dec.cmp(fill.reference, order.price) === 0;
}

/** Each account simulates its own market. Orders on its same side share the quote's touch depth. */
async function remainingDepth(tx: Tx, order: OrderRow, rules: SymbolRules, quoteTime: number, side: OrderSide, depth: Decimal): Promise<Decimal> {
  // The account lock serializes readers and writers. The timestamp bound uses the ledger's account
  // and creation-time index; the remaining filters identify previous fills on this observation.
  const [row] = await tx.select({
    used: sql<string>`coalesce(sum((${paperTransactions.metadata}->>'quantity')::numeric), 0)::text`,
  }).from(paperTransactions).where(and(
    eq(paperTransactions.paperAccountId, order.paperAccountId),
    eq(paperTransactions.transactionType, 'ORDER_FILL'),
    gte(paperTransactions.createdAt, new Date(quoteTime - 60_000)),
    sql`${paperTransactions.metadata}->>'symbol' = ${rules.symbol}`,
    sql`${paperTransactions.metadata}->>'exchange' = ${rules.exchange}`,
    sql`${paperTransactions.metadata}->>'side' = ${side}`,
    sql`${paperTransactions.metadata}->>'quoteTime' = ${String(quoteTime)}`,
    sql`${paperTransactions.metadata}->>'usesTouchDepth' = 'true'`,
  ));
  return dec.floorToStep(dec.max(['0', dec.sub(depth, row!.used)]), rules.lotSize);
}

export async function allocateFill(tx: Tx, order: OrderRow, rules: SymbolRules, quote: Quote, news: boolean, settings: ExecutionSettings,
  eligible: Decimal, decision: Extract<FillDecision, { kind: 'fill' }>) {
  const side = order.side as OrderSide;
  const depth = liquidityAt(rules, quote);
  const usesTouchDepth = needsTouchLiquidity(order, decision);
  const available = usesTouchDepth ? await remainingDepth(tx, order, rules, quote.time, side, depth) : depth;
  const quantity = usesTouchDepth ? dec.min([eligible, available]) : eligible;
  const marketLike = order.orderType === 'MARKET' || order.orderType === 'STOP_MARKET';
  const slippage = marketLike ? extraSlippageBps(rules, quote, dec.add(eligible, dec.sub(depth, available)), depth, news) : '0';
  const price = marketLike ? marketFillPrice(side, quote, dec.add(String(settings.slippageBps), slippage), rules.tickSize) : decision.price;
  return { quantity, price, usesTouchDepth };
}

/** Release just the filled share. The final fill takes all remaining reservation, including rounding dust. */
export const reservationSlice = (reserved: Decimal, quantity: Decimal, remaining: Decimal, complete: boolean) =>
  complete ? reserved : dec.mulDiv(reserved, quantity, remaining);
