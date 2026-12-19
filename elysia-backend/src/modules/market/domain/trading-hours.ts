// When spot forex trades. Pure: no framework or I/O.
//
// The week runs from Sunday 17:00 to Friday 17:00 New York time: 22:00 UTC in winter and 21:00 UTC
// in summer, which New York time follows by itself. Outside those hours data vendors still send the
// odd quote, often far from the price; those are not trading and must not become candles.
import type { Candle } from './types';
import type { Timeframe } from './market-options';

const MINUTE = 60_000;
const NEW_YORK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
/** The answer for the last minute asked about: prices arrive several a millisecond, all in the same minute. */
let last = { minute: Number.NaN, open: false };

export function forexOpen(ms: number): boolean {
  const minute = Math.floor(ms / MINUTE);
  if (minute === last.minute) return last.open;
  const parts = NEW_YORK.formatToParts(new Date(ms));
  const day = WEEKDAYS[parts.find(p => p.type === 'weekday')?.value ?? ''] ?? 0;
  const hour = Number(parts.find(p => p.type === 'hour')?.value ?? 0);
  const open = day === 6 ? false : day === 0 ? hour >= 17 : day === 5 ? hour < 17 : true;
  last = { minute, open };
  return open;
}

/** Length of a bar, for the timeframes a closed market can fall entirely inside. */
const BAR_MS: Partial<Record<Timeframe, number>> = {
  '1m': MINUTE, '5m': 5 * MINUTE, '15m': 15 * MINUTE, '30m': 30 * MINUTE, '1h': 60 * MINUTE, '4h': 240 * MINUTE, '1d': 1440 * MINUTE,
};

/**
 * Whether a forex bar covers any trading time. A bar wholly inside the weekend close is a stray quote,
 * not a candle. Weekly and monthly bars always span trading days.
 */
export function forexBarTraded(timeframe: Timeframe, openTime: number): boolean {
  const length = BAR_MS[timeframe];
  if (!length) return true;
  if (forexOpen(openTime) || forexOpen(openTime + length - 1)) return true;
  // A bar longer than the close (none today) could hold the open in its middle.
  return length > 49 * 60 * MINUTE;
}

/** Candles of `exchange` without forex bars from while the market was shut. */
export function withoutClosedMarket(exchange: string, timeframe: Timeframe, candles: Candle[]): Candle[] {
  return exchange === 'FOREX' ? candles.filter(c => forexBarTraded(timeframe, c.openTime)) : candles;
}
