// The previous trading day's high and low (PDH / PDL). Pure: computed from daily candles, so the
// assistant never has to work them out from other numbers.

export type PreviousDay = { date: string; high: number; low: number };

type DailyCandle = { openTime: number; high: string | number; low: string | number };

const DAY = 86_400_000;

/**
 * High and low of the last full trading day before `now`. Days are UTC days, like the chart's daily
 * candles. Forex has a two-hour Sunday candle, which is not a trading day of its own: on a Monday
 * the previous day is Friday.
 */
export function previousDay(daily: DailyCandle[], now: number, exchange: string): PreviousDay | null {
  const today = Math.floor(now / DAY) * DAY;
  const day = daily
    .filter(c => c.openTime < today)
    .filter(c => exchange !== 'FOREX' || ![0, 6].includes(new Date(c.openTime).getUTCDay()))
    .reduce<DailyCandle | null>((latest, c) => (!latest || c.openTime > latest.openTime ? c : latest), null);
  if (!day) return null;
  return { date: new Date(day.openTime).toISOString().slice(0, 10), high: Number(day.high), low: Number(day.low) };
}
