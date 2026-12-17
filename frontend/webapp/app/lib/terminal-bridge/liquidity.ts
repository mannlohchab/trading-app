// Feeds the terminal's liquidity heatmap (public/terminal/js/app/liquidity.js) with live order books.
import { subscribeDepth } from "../api/socket";
import type { TerminalApp } from "./bridge";

/** Streams the book of the pair the heatmap wants, while it wants one. */
export function feedLiquidity(t: TerminalApp): () => void {
  let stop: (() => void) | null = null;
  const follow = (key: string | null) => {
    stop?.();
    stop = key ? subscribeDepth([key], (e) => t.liquidity.push(key, { time: e.time, bids: e.bids, asks: e.asks })) : null;
  };
  follow(t.liquidity.key);
  const off = t.on("liquidity", follow);
  return () => {
    off();
    follow(null);
  };
}
