// First prices for the order ticket's entry, stop loss and take profit, and where they go when the side or the
// order type changes. The same rules as the backtest order panel (public/terminal/js/app/ticket-math.js).
import { priceAtTick } from "./paper-sizing";
import type { Side } from "./types";

type Range = { high: ArrayLike<number>; low: ArrayLike<number> };

/** 1.5 x the average range of the last 14 candles, never under 10 price steps; 0.2% of the price without candles. */
export function defaultStopDistance(bars: Range | null | undefined, tick: number, price: number): number {
  const n = bars?.high.length ?? 0;
  let sum = 0, count = 0;
  for (let i = Math.max(0, n - 14); i < n; i++) {
    const range = bars!.high[i] - bars!.low[i];
    if (Number.isFinite(range)) { sum += range; count++; }
  }
  return Math.max(count ? sum / count * 1.5 : price * 0.002, tick * 10);
}

/** Stop or target `distance` away from the entry, on the side that suits the trade. */
export function protectionLevel(side: Side, kind: "stop" | "target", entry: number, distance: number, tick: string): string {
  return priceAtTick(entry + ((side === "buy") === (kind === "target") ? distance : -distance), tick);
}

/** Where a new limit (better price) or stop (worse price) entry waits. */
export function entryFor(side: Side, isStop: boolean, price: number, distance: number, tick: string): string {
  return priceAtTick(price + ((side === "buy") === isStop ? distance : -distance), tick);
}

/** True for a limit or stop entry that wouldn't wait: it is on the wrong side of the price. */
export function entryMisplaced(side: Side, entry: number, price: number, isStop: boolean): boolean {
  return (side === "buy") === isStop ? entry <= price : entry >= price;
}

export const mirrorPrice = (price: number, around: number) => 2 * around - price;

/** A level kept at its distance from the entry when the entry moves; `flip` puts it on the entry's other side. */
export function movedLevel(level: string, entry: number, nextEntry: number, flip: boolean, tick: string): string {
  const offset = Number(level) - entry;
  return Number.isFinite(offset) ? priceAtTick(nextEntry + (flip ? -offset : offset), tick) : level;
}
