// An order started somewhere else (the chart's price menu, its Buy / Sell buttons, a Long / Short position) for the order
// ticket to pick up: it fills the ticket in, and the user sizes and places it there.
import { useSyncExternalStore } from "react";
import type { OrderType, Side } from "./types";

export type OrderDraft = { symbol: string; side: Side; type: OrderType; /** Limit or trigger price, as the pair writes it. */ price?: string; /** Prices of a whole trade plan. */ stopLoss?: string; takeProfit?: string; /** The exits are only a starting point: dropped when the order closes a position. */ suggested?: boolean };

let draft: OrderDraft | null = null;
const listeners = new Set<() => void>();

export function setOrderDraft(next: OrderDraft | null) {
  draft = next;
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export const useOrderDraft = (): OrderDraft | null => useSyncExternalStore(subscribe, () => draft, () => null);
