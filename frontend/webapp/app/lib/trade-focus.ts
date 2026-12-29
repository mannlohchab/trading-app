// "View on chart": the one paper trade the chart is asked to show. Only which trade it is gets kept;
// its prices are read from the paper account every time, so a moved stop, a closed position or
// another account can never leave old levels on the chart.
import { useSyncExternalStore } from "react";
import { triggerPriceOf } from "./paper-blotter";
import { isProtective, tradeHistory, type TradeRow } from "./trade-history";
import type { Order, Position } from "./types";

export type TradeKind = "position" | "order";

export interface TradeFocus {
  accountId: string;
  kind: TradeKind;
  id: string;
  /** Opened from the order history: it stays on the chart although it is no longer working. */
  past: boolean;
  hidden: boolean;
  /** Changes each time the trade is opened or shown again: the chart then goes back to it. */
  view: number;
}

/** A position or order as the chart shows it. */
export interface ChartTrade {
  /** "position:<id>" or "order:<id>", as the terminal names its lines. */
  key: string;
  kind: TradeKind;
  id: string;
  symbol: string;
  exchange?: string;
  side: "buy" | "sell";
  /** "Long", "Buy limit"… */
  name: string;
  /** In units. */
  size: number;
  /** Null for a market order that has not filled yet. */
  entry: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  status: string;
  past: boolean;
  /** When it was executed; null for an order still waiting. The chart draws the trade from here. */
  at: number | null;
  exit?: { price: number; time: number } | null;
}

const STATUS_LABEL: Record<Order["status"], string> = { open: "Open", filled: "Filled", canceled: "Canceled", rejected: "Rejected", expired: "Expired" };

const samePair = (a: { symbol: string; exchange?: string }, b: { symbol: string; exchange?: string }) =>
  a.symbol === b.symbol && (!a.exchange || !b.exchange || a.exchange === b.exchange);

export function positionTrade(p: Position): ChartTrade {
  return {
    key: `position:${p.id}`, kind: "position", id: p.id, symbol: p.symbol, exchange: p.exchange,
    side: p.side === "long" ? "buy" : "sell", name: p.side === "long" ? "Long" : "Short",
    size: p.size, entry: p.entryPrice, stopLoss: p.stopLoss ?? null, takeProfit: p.takeProfit ?? null,
    status: "Open position", past: false, at: p.openedAt ?? null,
  };
}

function orderTrade(o: Order): ChartTrade {
  const past = o.status !== "open";
  const side = o.side === "buy" ? "Buy" : "Sell";
  return {
    key: `order:${o.id}`, kind: "order", id: o.id, symbol: o.symbol, exchange: o.exchange, side: o.side,
    name: `${side} ${o.type}`,
    size: past ? o.filledSize || o.size : o.size - o.filledSize,
    entry: (past ? o.avgFillPrice : null) ?? o.price ?? triggerPriceOf(o),
    stopLoss: o.stopLoss ?? null, takeProfit: o.takeProfit ?? null,
    status: o.rawStatus === "PARTIALLY_FILLED" ? "Partly filled" : past ? STATUS_LABEL[o.status] : "Pending", past,
    at: !past ? null : o.filledSize > 0 ? o.updatedAt : o.createdAt,
  };
}

/** What "View on chart" opens for a working order, or null when there is nothing useful to show. */
export function tradeOfOrder(o: Order, positions: Position[]): ChartTrade | null {
  if (o.status !== "open") return null;
  if (!isProtective(o)) return orderTrade(o);
  const position = positions.find((p) => samePair(p, o));
  return position ? positionTrade(position) : null;
}

/** What "View on chart" opens for a History row: the position while the trade is open, else the trade as it ended. */
export function tradeOfRow({ order, entry, exit, stopLoss, takeProfit, position }: TradeRow): ChartTrade | null {
  if (position) return positionTrade(position);
  // Never executed and without levels: there is only a price, and nothing happened at it.
  if (entry == null || (order.filledSize === 0 && stopLoss == null && takeProfit == null)) return null;
  return { ...orderTrade(order), entry, stopLoss, takeProfit, exit, ...(exit?.complete ? { status: "Closed" } : {}) };
}

type AccountTrades = { accountId: string | null; positions: Position[]; orders: Order[] };

/** The chosen trade as the account has it now; null once it is closed, canceled or on another account. */
export function resolveTrade(focus: TradeFocus | null, { accountId, positions, orders }: AccountTrades): ChartTrade | null {
  if (!focus || focus.accountId !== accountId) return null;
  if (focus.kind === "position") {
    const position = positions.find((p) => p.id === focus.id);
    return position ? positionTrade(position) : null;
  }
  if (focus.past) {
    const row = tradeHistory(orders, positions).find((r) => r.order.id === focus.id);
    return row ? tradeOfRow(row) : null;
  }
  const order = orders.find((o) => o.id === focus.id);
  if (!order) return null;
  if (order.status === "open") return tradeOfOrder(order, positions);
  // The order filled while it was on the chart: go on with the position it opened or added to.
  const position = order.status === "filled" && positions.find((p) => samePair(p, order) && (p.side === "long") === (order.side === "buy"));
  return position ? positionTrade(position) : null;
}

/** Everything open on a pair, to switch between: the position first, then the working entry orders. */
export function openTradesOn(pair: { symbol: string; exchange?: string }, positions: Position[], orders: Order[]): ChartTrade[] {
  return [
    ...positions.filter((p) => samePair(p, pair)).map(positionTrade),
    ...orders.filter((o) => o.status === "open" && !isProtective(o) && samePair(o, pair)).map(orderTrade),
  ];
}

// ---- The choice, shared by the Portfolio and Chart pages --------------------------------------------

let current: TradeFocus | null = null;
let views = 0;
const listeners = new Set<() => void>();

function set(next: TradeFocus | null) {
  current = next;
  listeners.forEach((l) => l());
}

export function focusTrade(accountId: string, trade: Pick<ChartTrade, "kind" | "id" | "past">) {
  set({ accountId, kind: trade.kind, id: trade.id, past: trade.past, hidden: false, view: ++views });
}
/** The trade on the chart goes on under another id (its order filled); the chart stays where it is. */
export function continueTradeFocus(trade: Pick<ChartTrade, "kind" | "id" | "past">) {
  if (current) set({ ...current, kind: trade.kind, id: trade.id, past: trade.past });
}
export const clearTradeFocus = () => {
  if (current) set(null);
};
export const setTradeFocusHidden = (hidden: boolean) => {
  if (current) set({ ...current, hidden, view: hidden ? current.view : ++views });
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const tradeFocus = () => current;
export const useTradeFocus = () => useSyncExternalStore(subscribe, tradeFocus, () => null);
