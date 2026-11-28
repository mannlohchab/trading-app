import type { Interval } from "../../lib/types";

export const INTERVALS: Interval[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

const MINUTE_MS = 60_000;
const SPAN_MS: Record<Interval, number | null> = {
  "1m": MINUTE_MS,
  "5m": 5 * MINUTE_MS,
  "15m": 15 * MINUTE_MS,
  "30m": 30 * MINUTE_MS,
  "1h": 60 * MINUTE_MS,
  "4h": 240 * MINUTE_MS,
  "1d": 1440 * MINUTE_MS,
  // Binance weeks start on Monday, which epoch-aligned buckets would miss.
  "1w": null,
};

/** Bar duration in ms, used to roll the forming candle over from ticker updates. Null for weekly bars. */
export function intervalMs(interval: Interval): number | null {
  return SPAN_MS[interval];
}

/** Daily and weekly bars open at 00:00 UTC, so they're labelled by UTC date rather than local time. */
export function isDailyOrLonger(interval: Interval): boolean {
  return interval === "1d" || interval === "1w";
}
