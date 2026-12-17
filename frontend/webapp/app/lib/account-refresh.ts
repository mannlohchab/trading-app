// A request to reload the paper account now (TradingGurukul AI placed, cancelled or closed something on the
// server). Its own file, with no imports, so the trading store and the terminal controls can both
// use it without importing each other.
const listeners = new Set<() => void>();

/** The trading store listens here. */
export function onAccountRefreshRequested(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function requestAccountRefresh() {
  listeners.forEach((l) => l());
}
