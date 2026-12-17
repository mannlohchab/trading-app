// What the assistant just did that the Backtest space should show: a strategy it drafted (loaded
// into the builder) or a saved run it started or analyzed (selected, with its full analysis).
// The AI chat publishes while a reply streams; the page subscribes. The latest event is kept until
// a page takes it, so a run started from another page is waiting when the user opens Backtest.
import { useEffect, useRef } from "react";
import type { StrategyDefinition } from "./api/backtest";

export type BacktestEvent =
  | { type: "draft"; name: string; definition: StrategyDefinition; summary: string[] }
  | { type: "run"; id: string };

const listeners = new Set<(event: BacktestEvent) => void>();
let pending: BacktestEvent[] = [];

export function publishBacktestEvent(event: BacktestEvent) {
  if (listeners.size) listeners.forEach((fn) => fn(event));
  // Nobody is listening yet: keep the latest of each kind for the next page that opens.
  else pending = [...pending.filter((e) => e.type !== event.type), event];
}

/** Calls `handler` for each event, starting with any the page missed while it was closed. */
export function useBacktestEvents(handler: (event: BacktestEvent) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const fn = (event: BacktestEvent) => ref.current(event);
    listeners.add(fn);
    const missed = pending;
    pending = [];
    missed.forEach(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
}
