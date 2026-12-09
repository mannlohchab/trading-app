// Candle-time helpers. IST by default, as the Indian sources (Dhan, TrueData) need: NSE sessions,
// request dates and candle boundaries are all IST. Pass `UTC_OFFSET_MS` for UTC-day markets (spot forex).
import type { Timeframe } from '../domain/market-options';
import { normalizeDecimal } from '../domain/rules';
import type { Candle } from '../domain/types';

export const IST_OFFSET_MS = 330 * 60_000;
export const UTC_OFFSET_MS = 0;
const MINUTE = 60_000;
const DAY = 86_400_000;

const istParts = (ms: number) => new Date(ms + IST_OFFSET_MS);

/** YYYY-MM-DD in IST. */
export const istDate = (ms: number) => istParts(ms).toISOString().slice(0, 10);
/** "YYYY-MM-DD HH:MM:SS" in IST, the format Dhan's intraday endpoint takes. */
export const istDateTime = (ms: number) => istParts(ms).toISOString().slice(0, 19).replace('T', ' ');

/** Unix ms of an IST wall-clock time such as "2026-12-09T10:15:03", "2026-12-09T10:15:03.250" or "2026-12-09". */
export function parseIstDateTime(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0', frac = '0'] = m;
  const ms = Number(frac.padEnd(3, '0').slice(0, 3));
  const utc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms) - IST_OFFSET_MS;
  return Number.isFinite(utc) ? utc : null;
}

const MINUTES: Partial<Record<Timeframe, number>> = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240 };

/**
 * Start (Unix ms) of the IST-aligned candle containing `ms`. `anchorMinutes` is a time of day (minutes
 * after IST midnight) that intraday buckets line up with: NSE equities open at 09:15 (555), so their
 * 30m, 1h and 4h bars run 09:15–09:45, 09:15–10:15 and 09:15–13:15. Daily and longer bars ignore it.
 */
export function bucketStart(ms: number, timeframe: Timeframe, anchorMinutes = 0, offsetMs = IST_OFFSET_MS): number {
  const minutes = MINUTES[timeframe];
  const local = ms + offsetMs;
  if (minutes) {
    const anchor = anchorMinutes * MINUTE;
    return Math.floor((local - anchor) / (minutes * MINUTE)) * minutes * MINUTE + anchor - offsetMs;
  }
  const day = Math.floor(local / DAY) * DAY;
  if (timeframe === '1d') return day - offsetMs;
  const d = new Date(day);
  if (timeframe === '1w') return day - ((d.getUTCDay() + 6) % 7) * DAY - offsetMs; // Monday
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - offsetMs; // 1M
}

/** Start of the candle after the one containing `ms`. */
export function nextBucketStart(ms: number, timeframe: Timeframe, anchorMinutes = 0, offsetMs = IST_OFFSET_MS): number {
  const start = bucketStart(ms, timeframe, anchorMinutes, offsetMs);
  const minutes = MINUTES[timeframe];
  if (minutes) return start + minutes * MINUTE;
  if (timeframe === '1d') return start + DAY;
  if (timeframe === '1w') return start + 7 * DAY;
  const d = new Date(start + offsetMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - offsetMs;
}

/** Groups bars into the IST-aligned buckets of `timeframe`. Input oldest first, valid OHLC. */
export function aggregate(bars: Candle[], timeframe: Timeframe, now: number, anchorMinutes = 0, offsetMs = IST_OFFSET_MS): Candle[] {
  const out: Candle[] = [];
  for (const bar of bars) {
    const openTime = bucketStart(bar.openTime, timeframe, anchorMinutes, offsetMs);
    const last = out.at(-1);
    if (last && last.openTime === openTime) {
      if (Number(bar.high) > Number(last.high)) last.high = bar.high;
      if (Number(bar.low) < Number(last.low)) last.low = bar.low;
      last.close = bar.close;
      last.volume = normalizeDecimal(String(Number(last.volume) + Number(bar.volume)));
    } else {
      const closeTime = nextBucketStart(bar.openTime, timeframe, anchorMinutes, offsetMs) - 1;
      out.push({ ...bar, openTime, closeTime, isClosed: closeTime < now });
    }
  }
  return out;
}
