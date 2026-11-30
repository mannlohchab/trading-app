// Indian Standard Time helpers. NSE sessions, Dhan request dates and candle boundaries are all IST.
import type { Timeframe } from '../../domain/market-options';

export const IST_OFFSET_MS = 330 * 60_000;
const MINUTE = 60_000;
const DAY = 86_400_000;

const istParts = (ms: number) => new Date(ms + IST_OFFSET_MS);

/** YYYY-MM-DD in IST. */
export const istDate = (ms: number) => istParts(ms).toISOString().slice(0, 10);
/** "YYYY-MM-DD HH:MM:SS" in IST, the format Dhan's intraday endpoint takes. */
export const istDateTime = (ms: number) => istParts(ms).toISOString().slice(0, 19).replace('T', ' ');

const MINUTES: Partial<Record<Timeframe, number>> = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240 };

/** Start (Unix ms) of the IST-aligned candle containing `ms`. */
export function bucketStart(ms: number, timeframe: Timeframe): number {
  const minutes = MINUTES[timeframe];
  const local = ms + IST_OFFSET_MS;
  if (minutes) return Math.floor(local / (minutes * MINUTE)) * minutes * MINUTE - IST_OFFSET_MS;
  const day = Math.floor(local / DAY) * DAY;
  if (timeframe === '1d') return day - IST_OFFSET_MS;
  const d = new Date(day);
  if (timeframe === '1w') return day - ((d.getUTCDay() + 6) % 7) * DAY - IST_OFFSET_MS; // Monday
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - IST_OFFSET_MS; // 1M
}

/** Start of the candle after the one containing `ms`. */
export function nextBucketStart(ms: number, timeframe: Timeframe): number {
  const start = bucketStart(ms, timeframe);
  const minutes = MINUTES[timeframe];
  if (minutes) return start + minutes * MINUTE;
  if (timeframe === '1d') return start + DAY;
  if (timeframe === '1w') return start + 7 * DAY;
  const d = new Date(start + IST_OFFSET_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - IST_OFFSET_MS;
}
