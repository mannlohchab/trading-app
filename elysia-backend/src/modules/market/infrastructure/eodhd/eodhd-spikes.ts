// Removes false prices from EODHD's 1-minute history. Some days its bars hold prices that were never
// quoted: on 2026-12-28 one EURUSD or AUDUSD minute in four jumped up to 20 bps and straight back.
// Its live stream did not have them (AUDUSD: 483 such minutes in ten days of history, none in the
// same minutes we recorded), so the recording decides wherever there is one. Minutes nobody recorded
// are judged by shape, and only where many such jumps come together: a real move stands alone.
import type { EodhdBar } from './eodhd-http';

/** Minutes on each side that say what is normal around a bar. */
const AROUND = 15;
/** Fewer bars than this around a minute say too little to judge it. */
const MIN_AROUND = 10;
/** False prices come in swarms; a real jump stands alone. Without a recording, a wick is only cut when at least this many others like it lie within `SWARM_MINUTES`. */
const SWARM = 4;
const SWARM_MINUTES = 30;
/** Minutes right after a bar: they stay busy after real news, and are quiet again after a false price. */
const AFTER = 5;
const MIN_AFTER = 3;
const PASSES = 4;
const BP = 1e-4;
const MINUTE = 60_000;

const span = (b: EodhdBar) => b.high - b.low;
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;

/**
 * `bars` (one-minute, oldest first) without false prices; bars that change are copied. `recorded`
 * holds the minutes our live feed saw. One marked with `ticks` is certainly ours, and vouches for a
 * move it contains; an older one may be a stored copy of EODHD's own history, so it cannot.
 */
export function withoutSpikes(bars: EodhdBar[], recorded: EodhdBar[] = []): EodhdBar[] {
  const seen = new Map(recorded.map(b => [b.time, b]));
  const out = [...bars];
  let look: Iterable<number> = bars.keys();
  // Spikes close together make each other look normal, so look again around the ones that went.
  for (let pass = 0; pass < PASSES; pass++) {
    const spots = [...look];
    const changed = spots.map(i => [i, judge(out, i, seen, bars)] as const).filter(([i, bar]) => bar !== out[i]);
    for (const [i, bar] of changed) out[i] = bar;
    for (const i of spots) {
      const pair = judgePair(out, i, seen, bars);
      if (!pair) continue;
      [out[i], out[i + 1]] = pair;
      changed.push([i, pair[0]], [i + 1, pair[1]]);
    }
    if (!changed.length) break;
    const again = new Set<number>();
    for (const [i] of changed) {
      for (let j = Math.max(0, i - AROUND); j <= Math.min(out.length - 1, i + AROUND); j++) again.add(j);
    }
    look = again;
  }
  return out;
}

/** The bar at `i`, or a corrected copy when it holds a false price. */
function judge(bars: EodhdBar[], i: number, seen: Map<number, EodhdBar>, original: EodhdBar[]): EodhdBar {
  const bar = bars[i]!;
  // Our own minutes come from the stream, which does not carry these prices.
  if (bar.ticks) return bar;
  const ours = seen.get(bar.time);
  // Nearly every minute stops here, before anything around it is read.
  const least = 1.5 * BP * bar.close;
  const suspect = ours && (bar.high > ours.high + least || bar.low < ours.low - least);
  if (!suspect && (ours?.ticks || !hasLoneWick(bar, 0))) return bar;
  const near = bars.slice(Math.max(0, i - AROUND), i + AROUND + 1);
  if (near.length <= MIN_AROUND) return bar;
  const after = bars.slice(i + 1, i + 1 + AFTER);
  const range = Math.max(median(near.map(span)), median(after.map(span)));
  const checked = suspect ? againstRecording(bar, ours, Math.max(1.5 * range, least), bars[i - 1], bars[i + 1]) : bar;
  if (checked !== bar || ours?.ticks || after.length < MIN_AFTER) return checked;
  return inSwarm(original, i, range, bar) ? withoutLoneWick(bar, range, median(near.map(b => b.volume ?? 0))) : bar;
}

/**
 * A false price that lasts from one minute into the next: the first closes on it and the second opens
 * on it, so neither has a clean wick. Joined into one bar they do. Returns both without it, or null.
 */
function judgePair(bars: EodhdBar[], i: number, seen: Map<number, EodhdBar>, original: EodhdBar[]): [EodhdBar, EodhdBar] | null {
  const a = bars[i]!, b = bars[i + 1];
  if (!b || b.time - a.time !== MINUTE || a.ticks || b.ticks || seen.get(a.time)?.ticks || seen.get(b.time)?.ticks) return null;
  const joined: EodhdBar = { time: a.time, open: a.open, close: b.close, high: Math.max(a.high, b.high), low: Math.min(a.low, b.low), volume: ((a.volume ?? 0) + (b.volume ?? 0)) / 2 };
  const top = Math.max(joined.open, joined.close), bottom = Math.min(joined.open, joined.close);
  // Both minutes hold clean wicks of their own, if any: `judge` deals with those.
  if ((a.close <= top && b.open <= top) && (a.close >= bottom && b.open >= bottom)) return null;
  if (!hasLoneWick(joined, 0)) return null;
  const near = bars.slice(Math.max(0, i - AROUND), i + AROUND + 2);
  const after = bars.slice(i + 2, i + 2 + AFTER);
  if (near.length <= MIN_AROUND || after.length < MIN_AFTER) return null;
  const range = Math.max(median(near.map(span)), median(after.map(span)));
  if (!inSwarm(original, i, range, joined)) return null;
  const cut = withoutLoneWick(joined, range, median(near.map(x => x.volume ?? 0)));
  if (cut === joined) return null;
  const into = (x: EodhdBar): EodhdBar => {
    const pull = (price: number) => Math.min(cut.high, Math.max(cut.low, price));
    return { ...x, open: pull(x.open), high: pull(x.high), low: pull(x.low), close: pull(x.close) };
  };
  return [into(a), into(b)];
}

/** Pulls prices the stream never came near back to the range it recorded. */
function againstRecording(bar: EodhdBar, ours: EodhdBar, slack: number, before?: EodhdBar, after?: EodhdBar): EodhdBar {
  const off = (price: number) => price > ours.high + slack || price < ours.low - slack;
  // Open and close both elsewhere: the two sources disagree on the price itself, which is no spike.
  if (off(bar.open) && off(bar.close)) return bar;
  // The next minute carries on from an odd close (or the last one led to an odd open): the price
  // really moved, and the recording missed it.
  if (off(bar.close) && after && Math.abs(after.open - bar.close) < slack) return bar;
  if (off(bar.open) && before && Math.abs(before.close - bar.open) < slack) return bar;
  if (![bar.open, bar.high, bar.low, bar.close].some(off)) return bar;
  const pull = (price: number) => (off(price) ? Math.min(ours.high, Math.max(ours.low, price)) : price);
  const open = pull(bar.open), close = pull(bar.close);
  return { ...bar, open, close, high: Math.max(open, close, pull(bar.high)), low: Math.min(open, close, pull(bar.low)) };
}

/** A wick that is long for its surroundings and stands on one side of a small body. */
function hasLoneWick(bar: EodhdBar, range: number) {
  const top = Math.max(bar.open, bar.close), bottom = Math.min(bar.open, bar.close);
  const up = bar.high - top, down = bottom - bar.low, wick = Math.max(up, down);
  return wick > 4 * range && wick > 2 * BP * bar.close && top - bottom < 0.35 * wick && Math.min(up, down) < 0.35 * wick;
}

const wickUp = (b: EodhdBar) => b.high - Math.max(b.open, b.close) > Math.min(b.open, b.close) - b.low;

/** Whether enough other minutes around `i`, as they first arrived, have a lone wick on the same side. */
function inSwarm(original: EodhdBar[], i: number, range: number, bar: EodhdBar): boolean {
  if (!hasLoneWick(bar, range)) return false;
  let others = 0;
  for (let j = Math.max(0, i - SWARM_MINUTES); j <= Math.min(original.length - 1, i + SWARM_MINUTES); j++) {
    const other = original[j]!;
    if (Math.abs(j - i) > 1 && Math.abs(other.time - bar.time) <= SWARM_MINUTES * MINUTE && hasLoneWick(other, range) && wickUp(other) === wickUp(bar)) others++;
  }
  return others >= SWARM;
}

/** Cuts a lone wick that came without the burst of price updates a real move brings. */
function withoutLoneWick(bar: EodhdBar, range: number, volume: number): EodhdBar {
  // No volume to compare: the shape alone cannot tell a spike from news, so the bar stays.
  if (!hasLoneWick(bar, range) || !volume || !bar.volume || bar.volume > 2.5 * volume) return bar;
  const top = Math.max(bar.open, bar.close), bottom = Math.min(bar.open, bar.close);
  return bar.high - top > bottom - bar.low ? { ...bar, high: top } : { ...bar, low: bottom };
}
