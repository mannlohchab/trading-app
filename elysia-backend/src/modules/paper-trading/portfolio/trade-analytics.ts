// Past trades of a paper account and their figures (pure). A trade is one closed position, from the
// first fill to the last, however many orders built or reduced it. The figures come from the same
// maths as the replay analytics (computeAnalytics), plus how long trades were held and how they ended.
import { dec, type Decimal } from '../../backtesting';
import { breakdown, computeAnalytics, filterTrades, type AnalyticsFilter, type AnalyticsTrade } from '../../replay';

/** A reduction of a position, from the ledger (POSITION_MARGIN_RELEASE) and the order that made it. */
export type PositionRelease = { positionId: string; quantity: Decimal; released: Decimal;
  /** Cost and proceeds of the closed part in the quote currency. Absent on trades from before leverage, whose released margin was their cost. */
  cost?: Decimal | null; proceeds?: Decimal | null; source: string | null; orderType: string | null; trailing?: boolean };

export type ClosedPosition = {
  id: string; symbol: string; side: 'LONG' | 'SHORT'; averageEntryPrice: Decimal; realizedPnl: Decimal; totalFees: Decimal; swap?: Decimal; openedAt: Date; closedAt: Date;
  /** A stop loss or trailing stop was working at some point while it was open. */
  hadStop?: boolean;
};

export type PastTrade = AnalyticsTrade & {
  id: string;
  /** Total quantity closed, and the average prices over it. Null when the ledger does not have them. */
  quantity: number | null;
  entry_price: number;
  exit_price: number | null;
  gross: number;
  fees: number;
  /** Overnight costs (negative when credited); part of the net P&L. */
  swap: number;
  /** Net P&L over the money the position took to open: its margin, or its full cost without leverage. */
  return_pct: number | null;
  exit: string;
  hadStop: boolean;
};

export const HOLDING_TIMES = ['Under 1 hour', '1 to 4 hours', '4 to 24 hours', '1 to 7 days', 'Over a week'];
const HOUR = 3_600_000;

export function holdingTime(ms: number): string {
  const limits = [HOUR, 4 * HOUR, 24 * HOUR, 7 * 24 * HOUR];
  const i = limits.findIndex(limit => ms < limit);
  return HOLDING_TIMES[i < 0 ? limits.length : i]!;
}

/** What ended the trade: the order that closed the last of the position. */
export function exitLabel(source: string | null, orderType: string | null, trailing = false): string {
  if (source === 'LIQUIDATION') return 'Liquidation';
  if (source === 'STRATEGY') return 'Strategy exit';
  if (source === 'CLOSE') return 'Position closed';
  if (orderType === 'STOP_MARKET' || orderType === 'STOP_LIMIT') return trailing ? 'Trailing stop' : 'Stop';
  if (orderType === 'LIMIT') return source === 'PROTECTIVE' ? 'Take profit' : 'Limit order';
  return orderType === 'MARKET' ? 'Market order' : 'Other';
}

/** Closed positions with their size and exit price, which the position row no longer has. `releases` in ledger order. */
export function pastTrades(positions: ClosedPosition[], releases: PositionRelease[]): PastTrade[] {
  const byPosition = new Map<string, PositionRelease[]>();
  for (const r of releases) byPosition.set(r.positionId, [...(byPosition.get(r.positionId) ?? []), r]);
  return positions.map(p => {
    const parts = byPosition.get(p.id) ?? [];
    const quantity = dec.sum(parts.map(r => r.quantity));
    const margin = dec.sum(parts.map(r => r.released));
    const cost = dec.sum(parts.map(r => r.cost ?? r.released));
    const known = dec.cmp(quantity, '0') > 0 && dec.cmp(margin, '0') > 0;
    const swap = p.swap ?? '0';
    const net = dec.sub(dec.sub(p.realizedPnl, p.totalFees), swap);
    // Older rows have no proceeds. Long: P&L = proceeds − cost. Short: P&L = cost − what buying back cost.
    const proceeds = parts.length && parts.every(r => r.proceeds) ? dec.sum(parts.map(r => r.proceeds!))
      : p.side === 'LONG' ? dec.add(cost, p.realizedPnl) : dec.sub(cost, p.realizedPnl);
    const last = parts.at(-1);
    return {
      id: p.id, symbol_key: p.symbol, side: p.side, hadStop: !!p.hadStop,
      entry_time: p.openedAt.getTime(), exit_time: p.closedAt.getTime(),
      quantity: known ? Number(quantity) : null,
      entry_price: Number(known ? dec.div(cost, quantity) : p.averageEntryPrice),
      exit_price: known ? Number(dec.div(proceeds, quantity)) : null,
      gross: Number(p.realizedPnl), fees: Number(p.totalFees), swap: Number(swap), net: Number(net),
      return_pct: known ? Number(dec.div(net, margin)) : null,
      exit: exitLabel(last?.source ?? null, last?.orderType ?? null, last?.trailing),
      // Paper orders carry no planned risk, tags or playbook.
      r_multiple: null, tags: [], playbook_id: null,
    };
  });
}

export function tradeAnalytics(all: PastTrade[], initialBalance: number, filter: AnalyticsFilter) {
  // A period starts from what the account had made by then, not from its first deposit.
  const from = filter.from;
  const before = from === undefined ? 0 : all.filter(t => t.exit_time < from).reduce((sum, t) => sum + t.net, 0);
  const startingBalance = initialBalance + before;
  const trades = filterTrades(all, filter).sort((a, b) => b.exit_time - a.exit_time || b.entry_time - a.entry_time);
  const analytics = computeAnalytics(trades, startingBalance, { timezone: filter.timezone });
  const held = trades.reduce((sum, t) => sum + (t.exit_time - t.entry_time), 0);
  return {
    startingBalance,
    trades,
    analytics: {
      ...analytics,
      breakdowns: {
        ...analytics.breakdowns,
        duration: breakdown(trades, t => [holdingTime(t.exit_time - t.entry_time)], HOLDING_TIMES),
        exit: breakdown(trades, t => [t.exit]),
      },
    },
    fees: trades.reduce((sum, t) => sum + t.fees, 0),
    averageHoldingMs: trades.length ? Math.round(held / trades.length) : null,
  };
}
