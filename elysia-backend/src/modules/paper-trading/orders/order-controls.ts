import { dec, type Decimal } from '../../backtesting';
import type { ExecutionSettings } from '../execution/execution.types';
import { decideFill, isStale } from '../execution/order-fill.engine';
import { maxQuoteAgeMs } from '../instruments/contract-specs';
import { PaperError } from '../paper-trading.errors';
import type { PositionSide, Quote, SymbolRules } from '../paper-trading.types';
import { validateProtection, type Protection } from '../positions/protection';
import { validateAgainstSymbol, type OrderDraft } from './order-manager';

export type ProtectionChanges = Partial<Protection>;
export type EditOrderInput = ProtectionChanges & { quantity?: Decimal; price?: Decimal; stopPrice?: Decimal; expiresAt?: string | null };

export const isStop = (type: OrderDraft['type']) => type === 'STOP_MARKET' || type === 'STOP_LIMIT';
export const isLimit = (type: OrderDraft['type']) => type === 'LIMIT' || type === 'STOP_LIMIT';

export const freshQuote = (quote: Quote | null, now: Date, rules: SymbolRules) =>
  quote && !isStale(quote, now.getTime(), maxQuoteAgeMs(rules.exchange)) ? quote : null;

export function orderReference(order: OrderDraft, quote: Quote | null): Decimal | null {
  if (isLimit(order.type)) return order.price ?? null;
  if (order.type === 'STOP_MARKET') return order.stopPrice ?? null;
  return quote ? (order.side === 'BUY' ? quote.ask : quote.bid) ?? quote.last : null;
}

export function validateOrder(draft: OrderDraft, rules: SymbolRules, reference: Decimal, quote: Quote | null, protection: ProtectionChanges, checkStop: boolean, reduceOnly = false) {
  const fields = validateAgainstSymbol(draft, rules, reference);
  if (isLimit(draft.type) !== (draft.price !== undefined)) fields.price = isLimit(draft.type) ? 'A limit price is required.' : 'Only limit orders take a price.';
  if (isStop(draft.type) !== (draft.stopPrice !== undefined)) fields.stopPrice = isStop(draft.type) ? 'A stop price is required.' : 'Only stop orders take a stop price.';
  if (checkStop && draft.stopPrice && quote && (draft.side === 'BUY' ? dec.cmp(draft.stopPrice, quote.last) <= 0 : dec.cmp(draft.stopPrice, quote.last) >= 0)) {
    fields.stopPrice = 'Would trigger immediately.';
  }
  const side: PositionSide = draft.side === 'BUY' ? 'LONG' : 'SHORT';
  Object.assign(fields, validateProtection(protection, side, reference, rules.tickSize));
  if (reduceOnly) {
    for (const field of ['stopLoss', 'takeProfit', 'trailingDistance'] as const) {
      if (protection[field] != null) fields[field] = 'Only an entry order can attach protection.';
    }
  }
  if (Object.keys(fields).length) throw new PaperError('INVALID_ORDER', "The order does not meet the symbol's trading rules.", { fields });
}

export function marketableLimit(draft: OrderDraft, quote: Quote | null, now: Date, rules: SymbolRules, execution: ExecutionSettings) {
  return !!quote && isLimit(draft.type) && decideFill(
    { side: draft.side, type: 'LIMIT', limitPrice: draft.price!, stopPrice: null, triggered: false, marketableOnArrival: true },
    quote, now.getTime(), { ...execution, maxQuoteAgeMs: maxQuoteAgeMs(rules.exchange), tickSize: rules.tickSize },
  ).kind === 'fill';
}
