// What the house method (domain/house-lessons) needs to know about a pair, computed from real
// candles so the model never works it out itself: the Asian and London ranges with their sweeps,
// and the latest break of structure (BOS) and change of character (CHoCH). Pure.
import type { AnnotationCandle, ChartDrawingSpec, MarkTag } from './chart-annotations';

type Bar = { t: number; h: number; l: number; c: number };
const toBars = (candles: AnnotationCandle[]): Bar[] => candles
  .map(c => ({ t: c.openTime, h: Number(c.high), l: Number(c.low), c: Number(c.close) }))
  .filter(b => [b.h, b.l, b.c].every(Number.isFinite));

export type PricePoint = { time: number; price: number };
export type Extremes = { high: PricePoint; low: PricePoint };

/** The highest high and lowest low of some candles, with the candle that first made each. */
export function extremes(candles: AnnotationCandle[]): Extremes | null {
  let high: PricePoint | null = null, low: PricePoint | null = null;
  for (const b of toBars(candles)) {
    if (!high || b.h > high.price) high = { time: b.t, price: b.h };
    if (!low || b.l < low.price) low = { time: b.t, price: b.l };
  }
  return high && low ? { high, low } : null;
}

// ---- Sessions -------------------------------------------------------------------------------------

const londonClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' });
const londonHour = (t: number) => Number(londonClock.format(t));
const DAY = 86_400_000;

export type SessionDay = {
  /** UTC date. */
  date: string;
  asian: Extremes;
  /** Null until London has opened that day. */
  london: Extremes | null;
};

/**
 * The Asian range and London's range of the last `days` trading days, newest last, from hourly
 * candles. The Asian range runs from the Tokyo open (09:00 there, 00:00 UTC) until London opens
 * (08:00 there), so an hour both are open counts as London and cannot sweep itself.
 */
export function sessionDays(hourly: AnnotationCandle[], days = 5): SessionDay[] {
  const byDay = new Map<number, { asian: AnnotationCandle[]; london: AnnotationCandle[] }>();
  for (const c of hourly) {
    const day = Math.floor(c.openTime / DAY) * DAY;
    if ([0, 6].includes(new Date(day).getUTCDay())) continue;
    const hour = londonHour(c.openTime);
    const entry = byDay.get(day) ?? { asian: [], london: [] };
    if (hour >= 8 && hour < 17) entry.london.push(c);
    else if (hour < 8) entry.asian.push(c);
    byDay.set(day, entry);
  }
  // The oldest day may have been cut off by the candle limit: only days seen from the Tokyo open count.
  const first = hourly[0]?.openTime ?? 0;
  return [...byDay].sort(([a], [b]) => a - b).filter(([day]) => day >= first).flatMap(([day, s]) => {
    const asian = extremes(s.asian);
    return asian ? [{ date: new Date(day).toISOString().slice(0, 10), asian, london: extremes(s.london) }] : [];
  }).slice(-days);
}

/** The days as the model reads them. */
export const sessionFacts = (days: SessionDay[]) => days.map(d => ({
  date: d.date,
  asianHigh: d.asian.high.price,
  asianLow: d.asian.low.price,
  ...(d.london
    ? { londonHigh: d.london.high.price, londonLow: d.london.low.price, asianHighSweep: d.london.high.price >= d.asian.high.price, asianLowSweep: d.london.low.price <= d.asian.low.price }
    : { london: 'not open yet' }),
}));

// ---- Structure --------------------------------------------------------------------------------------

export type StructureBreak = { direction: 'bullish' | 'bearish'; level: PricePoint; brokenAt: number };
export type Structure = {
  trend: 'up' | 'down' | 'unclear';
  bos: StructureBreak | null;
  choch: StructureBreak | null;
};

/**
 * Follows price candle by candle. The high (low) to beat is the latest swing that `side` candles on
 * each side confirm; a swing counts only once those candles have closed, as it would live. Returns
 * every break in order, and whether it turned the trend.
 */
function breaks(list: Bar[], side: number, by: 'close' | 'wick'): (StructureBreak & { turned: boolean })[] {
  const out: (StructureBreak & { turned: boolean })[] = [];
  let high: PricePoint | null = null, low: PricePoint | null = null;
  let trend: StructureBreak['direction'] | null = null;
  const isSwing = (i: number, key: 'h' | 'l') => {
    for (let k = 1; k <= side; k++) {
      const a = list[i - k], b = list[i + k];
      if (!a || !b) return false;
      if (key === 'h' ? !(list[i]!.h >= a.h && list[i]!.h > b.h) : !(list[i]!.l <= a.l && list[i]!.l < b.l)) return false;
    }
    return true;
  };
  list.forEach((bar, i) => {
    const up = by === 'close' ? bar.c : bar.h, down = by === 'close' ? bar.c : bar.l;
    const hit = (direction: StructureBreak['direction'], level: PricePoint) => {
      out.push({ direction, level, brokenAt: bar.t, turned: trend !== null && trend !== direction });
      trend = direction;
    };
    if (high && up > high.price) { hit('bullish', high); high = null; }
    if (low && down < low.price) { hit('bearish', low); low = null; }
    // Swings this candle confirms are there to break from the next one on.
    const s = i - side;
    if (s >= side && isSwing(s, 'h')) high = { time: list[s]!.t, price: list[s]!.h };
    if (s >= side && isSwing(s, 'l')) low = { time: list[s]!.t, price: list[s]!.l };
  });
  return out;
}

const plain = ({ direction, level, brokenAt }: StructureBreak): StructureBreak => ({ direction, level, brokenAt });

/**
 * The latest BOS (a close past the last swing of three candles a side) and the latest CHoCH (a wick
 * past the last small swing, against the small trend until then). Null with too few candles.
 */
export function marketStructure(candles: AnnotationCandle[]): Structure | null {
  const list = toBars(candles.filter(c => c.isClosed));
  if (list.length < 20) return null;
  const bos = breaks(list, 3, 'close').at(-1);
  const choch = breaks(list, 1, 'wick').filter(b => b.turned).at(-1);
  return { trend: !bos ? 'unclear' : bos.direction === 'bullish' ? 'up' : 'down', bos: bos ? plain(bos) : null, choch: choch ? plain(choch) : null };
}

const breakFact = (b: StructureBreak | null) => b && { direction: b.direction, broke: b.direction === 'bullish' ? 'a swing high' : 'a swing low', level: b.level.price, levelMadeAt: new Date(b.level.time).toISOString(), brokenAt: new Date(b.brokenAt).toISOString() };
export const structureFacts = (s: Structure | null) => s && { trend: s.trend, lastBos: breakFact(s.bos), lastChoch: breakFact(s.choch) };

// ---- Marks -------------------------------------------------------------------------------------------

/** A flat line from the candle that made a price to `until`, with its label at the start. */
export function flatLine(from: PricePoint, until: number, text: string, color: ChartDrawingSpec['color'], tag: MarkTag): ChartDrawingSpec[] {
  return [
    { kind: 'trend', points: [from, { time: Math.max(until, from.time), price: from.price }], color, tag },
    { kind: 'text', points: [from], color, text, tag },
  ];
}

/** CHoCH is named at the end of its line, so its label stays clear of a BOS made close by. */
export const breakDrawing = (name: 'BOS' | 'CHoCH', b: StructureBreak): ChartDrawingSpec[] =>
  flatLine(b.level, b.brokenAt, name, b.direction === 'bullish' ? 'support' : 'resistance', 'drawing')
    .map(d => (name === 'CHoCH' && d.kind === 'text' ? { ...d, points: [{ time: b.brokenAt, price: b.level.price }] } : d));
