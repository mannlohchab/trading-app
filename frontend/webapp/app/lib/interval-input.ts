import type { Interval } from "./types";

const BY_MINUTES: Record<number, Interval> = { 1: "1m", 5: "5m", 15: "15m", 30: "30m", 60: "1h", 240: "4h" };

/**
 * What the user typed on the chart to change interval, TradingView style: a bare number is minutes
 * ("15", "60", "240"); a unit picks it directly ("1h", "4H", "1d", "D", "1w", "W"). Null when it
 * isn't a supported interval.
 */
export function parseIntervalInput(text: string): Interval | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (/^\d+$/.test(t)) return BY_MINUTES[Number(t)] ?? null;
  const m = /^(\d*)([mhdw])$/.exec(t);
  if (!m) return null;
  const n = m[1] === "" ? 1 : Number(m[1]);
  switch (m[2]) {
    case "m":
      return BY_MINUTES[n] ?? null;
    case "h":
      return n === 1 ? "1h" : n === 4 ? "4h" : null;
    case "d":
      return n === 1 ? "1d" : null;
    case "w":
      return n === 1 ? "1w" : null;
  }
  return null;
}
