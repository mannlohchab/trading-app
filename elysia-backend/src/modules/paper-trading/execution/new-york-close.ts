// 17:00 New York falls on the same UTC date. Ask Intl for the offset on that date,
// so both the spring and autumn changes follow New York time.
const newYorkHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' });

export const DAY_MS = 86_400_000;

export function newYorkClose(utcDay: number): number {
  const probe = utcDay + 22 * 3_600_000;
  return probe + (17 - Number(newYorkHour.format(probe))) * 3_600_000;
}

export function nextNewYorkClose(now: number): number {
  const day = Math.floor(now / DAY_MS) * DAY_MS;
  const today = newYorkClose(day);
  return today > now ? today : newYorkClose(day + DAY_MS);
}
