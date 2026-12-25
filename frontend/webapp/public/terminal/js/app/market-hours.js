// Whether a forex or gold market is open, from the closing times the server sends with a chart's
// history (it knows holidays and gold's daily break). Pure.

/** 'open' or 'closed' at `now` (Unix seconds); without server times, the ordinary forex week. */
export function forexMarket(info, now) {
  if (info?.closures && now < info.closuresUntil) return info.closures.some(([from, to]) => now >= from && now < to) ? 'closed' : 'open';
  const d = new Date(now * 1000), wd = d.getUTCDay(), h = d.getUTCHours();
  return wd === 6 || (wd === 0 && h < 21) || (wd === 5 && h >= 21) ? 'closed' : 'open';
}
