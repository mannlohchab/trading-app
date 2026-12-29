// When spot forex and spot gold trade. Pure: no framework or I/O.
//
// Forex runs from Sunday 17:00 to Friday 17:00 New York time: 22:00 UTC in winter and 21:00 UTC in
// summer, which New York time follows by itself. It also closes for Christmas and New Year's Day.
// Gold follows the CME metals session: Sunday 18:00
// to Friday 17:00, with a break from 17:00 to 18:00 every day, and it closes for holidays. Outside
// those hours data vendors still send the odd quote, often far from the price; those are not
// trading and must not become candles.
import type { Candle } from './types';
import type { Timeframe } from './market-options';

const MINUTE = 60_000;
const NEW_YORK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

type NewYorkTime = { date: string; day: number; minutes: number };
/** The last minute asked about: prices arrive several a millisecond, all in the same minute. */
let last: { minute: number; time: NewYorkTime } | undefined;

function newYork(ms: number): NewYorkTime {
  const minute = Math.floor(ms / MINUTE);
  if (last?.minute === minute) return last.time;
  const part: Record<string, string> = {};
  for (const { type, value } of NEW_YORK.formatToParts(new Date(ms))) part[type] = value;
  const time = { date: `${part.year}-${part.month}-${part.day}`, day: WEEKDAYS[part.weekday ?? ''] ?? 0, minutes: Number(part.hour) * 60 + Number(part.minute) };
  last = { minute, time };
  return time;
}

const at = (hour: number, minute = 0) => hour * 60 + minute;

/**
 * The two days currency pairs do not trade, as New York month and day. A forex day runs from 17:00 to
 * 17:00, so each close starts at 17:00 the evening before. The same dates every year: nothing to
 * update. Other bank holidays only thin the market; it stays open.
 */
const FOREX_HOLIDAYS = new Set(['12-25', '01-01']);
const FOREX_HOLIDAY_EVES = new Set(['12-24', '12-31']);

/** Whether currency pairs are trading. Forex has no exchange: these are the hours brokers usually keep. */
export function forexOpen(ms: number): boolean {
  const { date, day, minutes } = newYork(ms);
  const evening = minutes >= at(17);
  if (day === 6 || (day === 0 && !evening) || (day === 5 && evening)) return false;
  return !(evening ? FOREX_HOLIDAY_EVES : FOREX_HOLIDAYS).has(date.slice(5));
}

/**
 * Days gold keeps other hours, by New York date: when it closes, and whether it opens again at 18:00
 * that evening. From CME's Globex metals calendar as published for these dates; CME confirms hours
 * about two weeks ahead. Dates past the end of the list get the ordinary week, so add each new year.
 */
const GOLD_HOLIDAYS: Record<string, { closes: number; reopens: boolean }> = {
  '2026-12-24': { closes: at(13, 45), reopens: false }, // Christmas Eve
  '2026-12-25': { closes: 0, reopens: false },
  '2026-12-31': { closes: at(17), reopens: false }, // no evening session into New Year's Day
  '2027-01-01': { closes: 0, reopens: false },
  '2027-01-18': { closes: at(14, 30), reopens: true }, // Martin Luther King Jr. Day
  '2027-02-15': { closes: at(14, 30), reopens: true }, // Presidents' Day
  '2027-03-25': { closes: at(17), reopens: false }, // no evening session into Good Friday
  '2027-03-26': { closes: 0, reopens: false },
  '2027-05-31': { closes: at(14, 30), reopens: true }, // Memorial Day
  '2027-06-18': { closes: at(13), reopens: false }, // Juneteenth, observed
  '2027-07-05': { closes: at(14, 30), reopens: true }, // Independence Day, observed
  '2027-09-06': { closes: at(14, 30), reopens: true }, // Labor Day
  '2027-11-25': { closes: at(14, 30), reopens: true }, // Thanksgiving
  '2027-11-26': { closes: at(14, 45), reopens: false },
  '2027-12-23': { closes: at(17), reopens: false }, // no evening session into Christmas, observed
  '2027-12-24': { closes: 0, reopens: false },
};

function goldOpen(ms: number): boolean {
  const { date, day, minutes } = newYork(ms);
  const evening = minutes >= at(18);
  if (day === 6) return false;
  if (day === 0) return evening;
  const holiday = GOLD_HOLIDAYS[date];
  if (minutes < (holiday?.closes ?? at(17))) return true;
  return evening && day !== 5 && (holiday?.reopens ?? true);
}

/** Whether a FOREX-exchange symbol is trading: gold keeps its own hours, every currency pair the forex week and its two holidays. */
export const marketOpen = (symbol: string, ms: number): boolean => (symbol === 'XAUUSD' ? goldOpen(ms) : forexOpen(ms));

/** Every open and close falls on a quarter hour. */
const QUARTER = 15 * MINUTE;

/** The next session open, or null if the symbol is already trading. */
export function nextOpen(symbol: string, ms: number): number | null {
  if (marketOpen(symbol, ms)) return null;
  let slot = (Math.floor(ms / QUARTER) + 1) * QUARTER;
  for (let i = 0; i < 7 * 96; i++, slot += QUARTER) if (marketOpen(symbol, slot)) return slot;
  return null;
}

/** Forex dealers roll their books at 17:00 New York time. */
export const nearRollover = (ms: number) => Math.abs(newYork(ms).minutes - at(17)) <= 10;

/** The latest moment up to `ms` the symbol was trading, so a long close is not mistaken for missing history. */
export function lastTraded(symbol: string, ms: number): number {
  if (marketOpen(symbol, ms)) return ms;
  let slot = Math.floor(ms / QUARTER) * QUARTER;
  for (let i = 0; i < 7 * 96; i++, slot -= QUARTER) if (marketOpen(symbol, slot - 1)) return slot - 1;
  return ms;
}

/** The closes between `from` and `to` as [start, end) in Unix milliseconds, cut to that window. */
export function closuresBetween(symbol: string, from: number, to: number): [number, number][] {
  const closures: [number, number][] = [];
  for (let slot = Math.floor(from / QUARTER) * QUARTER; slot < to; slot += QUARTER) {
    if (marketOpen(symbol, slot)) continue;
    const previous = closures.at(-1);
    if (previous?.[1] === slot) previous[1] = slot + QUARTER;
    else closures.push([slot, slot + QUARTER]);
  }
  return closures;
}

/** Length of a bar, for the timeframes a closed market can fall entirely inside. */
const BAR_MS: Partial<Record<Timeframe, number>> = {
  '1m': MINUTE, '5m': 5 * MINUTE, '15m': 15 * MINUTE, '30m': 30 * MINUTE, '1h': 60 * MINUTE, '4h': 240 * MINUTE, '1d': 1440 * MINUTE,
};

/**
 * Whether a forex or gold bar covers any trading time. A bar wholly inside a close is a stray quote,
 * not a candle. Weekly and monthly bars always span trading days.
 */
export function forexBarTraded(symbol: string, timeframe: Timeframe, openTime: number): boolean {
  const length = BAR_MS[timeframe];
  if (!length) return true;
  if (marketOpen(symbol, openTime) || marketOpen(symbol, openTime + length - 1)) return true;
  // A bar longer than the close (none today) could hold the open in its middle.
  return length > 49 * 60 * MINUTE;
}

/** Candles of `exchange` without forex bars from while the market was shut. */
export function withoutClosedMarket(exchange: string, symbol: string, timeframe: Timeframe, candles: Candle[]): Candle[] {
  return exchange === 'FOREX' ? candles.filter(c => forexBarTraded(symbol, timeframe, c.openTime)) : candles;
}
