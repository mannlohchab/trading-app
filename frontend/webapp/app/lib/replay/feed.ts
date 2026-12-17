// Candles for a replay: a window of history around the replay's moment, more as it moves forward,
// and the candle that is still forming when the timeframe changes mid-candle.
//
// The replay must never show the future. The backend serves "the newest N candles up to a time", so
// a window is loaded ending ahead of the cursor and split here: candles that have closed by the
// cursor are history, the rest wait to be revealed. A candle that straddles the cursor (after
// switching from 15m to 4h at 10:15, say) is rebuilt from smaller candles up to the cursor.
import { fetchCandles } from "../api/market";
import type { Candle, Interval } from "../types";

export const REPLAY_INTERVALS: Interval[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

const MINUTE = 60_000;
const SPAN: Record<Interval, number> = {
  "1m": MINUTE,
  "5m": 5 * MINUTE,
  "15m": 15 * MINUTE,
  "30m": 30 * MINUTE,
  "1h": 60 * MINUTE,
  "4h": 240 * MINUTE,
  "1d": 1440 * MINUTE,
  "1w": 7 * 1440 * MINUTE,
};

/** Length of one candle. */
export const spanOf = (interval: Interval) => SPAN[interval];

/** The backend's page size. */
const PAGE = 1000;
/** Candles asked for ahead of the cursor when a window opens. */
const AHEAD = 500;

export type FetchCandles = (symbol: string, interval: Interval, limit: number, endTime: number | undefined, signal?: AbortSignal) => Promise<{ candles: Candle[]; pricePrecision: number }>;

/** Oldest first, one per open time. */
function merge(...lists: Candle[][]): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const list of lists) for (const c of list) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** Only candles that have finished by `now`: the one still forming in the real market is not history. */
const closedBy = (candles: Candle[], span: number, now: number) => candles.filter((c) => c.time + span <= now);

export interface SplitBars {
  /** Candles complete at the cursor. */
  history: Candle[];
  /** The candle the cursor is inside, whole (it holds prices from after the cursor). */
  straddling: Candle | null;
  /** Candles that open at or after the cursor. */
  future: Candle[];
}

export function splitAtCursor(bars: Candle[], interval: Interval, cursor: number): SplitBars {
  const span = spanOf(interval);
  const history: Candle[] = [];
  const future: Candle[] = [];
  let straddling: Candle | null = null;
  for (const bar of bars) {
    if (bar.time + span <= cursor) history.push(bar);
    else if (bar.time >= cursor) future.push(bar);
    else straddling = bar;
  }
  return { history, straddling, future };
}

/** One candle from several smaller ones (oldest first), opening at `time`. */
export function aggregate(bars: Candle[], time: number): Candle | null {
  if (!bars.length) return null;
  return {
    time,
    open: bars[0]!.open,
    high: Math.max(...bars.map((b) => b.high)),
    low: Math.min(...bars.map((b) => b.low)),
    close: bars.at(-1)!.close,
    volume: bars.reduce((sum, b) => sum + b.volume, 0),
  };
}

/**
 * The timeframe to rebuild a straddling candle from: the largest smaller one whose grid the cursor
 * sits on (so the rebuilt part ends exactly at the cursor) and that fits one request; failing that,
 * the finest that fits.
 */
export function detailInterval(interval: Interval, cursor: number): Interval | null {
  const span = spanOf(interval);
  const smaller = REPLAY_INTERVALS.filter((iv) => spanOf(iv) < span && span / spanOf(iv) <= PAGE);
  if (!smaller.length) return null;
  const aligned = [...smaller].reverse().find((iv) => cursor % spanOf(iv) === 0);
  return aligned ?? smaller[0]!;
}

export interface FormingBar {
  /** The whole candle, shown once the replay steps past it. */
  full: Candle;
  /** What had formed by the cursor; null when no smaller candles were available (then it is not shown). */
  partial: Candle | null;
  /** What forms after the cursor: the part the simulator still has to play. */
  remainder: Candle | null;
}

export interface ReplayWindow extends Omit<SplitBars, "straddling"> {
  forming: FormingBar | null;
  pricePrecision: number;
}

export class ReplayFeed {
  constructor(
    private readonly symbol: string,
    private readonly fetch: FetchCandles = fetchCandles,
    private readonly now: () => number = Date.now,
  ) {}

  private async page(interval: Interval, endTime: number, signal?: AbortSignal, limit = PAGE) {
    const now = this.now();
    const res = await this.fetch(this.symbol, interval, limit, Math.min(endTime, now), signal);
    return { candles: closedBy(res.candles, spanOf(interval), now), pricePrecision: res.pricePrecision };
  }

  /** History up to the cursor (at least `minHistory` candles when they exist) and the first candles after it. */
  async open(interval: Interval, cursor: number, signal?: AbortSignal, minHistory = 300): Promise<ReplayWindow> {
    const span = spanOf(interval);
    // Ends on a coarse grid, so reopening the session asks for the same page (the backend caches it).
    const grid = span * 250;
    const end = Math.ceil((cursor + AHEAD * span) / grid) * grid - 1;
    const first = await this.page(interval, end, signal);
    let bars = first.candles;
    let precision = first.pricePrecision;
    let split = splitAtCursor(bars, interval, cursor);

    // Markets that close (forex weekends) fit fewer candles ahead and more behind; top up either side.
    for (let i = 0; i < 3 && split.history.length < minHistory && bars.length; i++) {
      const older = await this.page(interval, bars[0]!.time - 1, signal);
      if (!older.candles.length) break;
      precision = Math.max(precision, older.pricePrecision);
      bars = merge(older.candles, bars);
      split = splitAtCursor(bars, interval, cursor);
    }
    if (!split.future.length) {
      const last = split.straddling ?? split.history.at(-1);
      const more = await this.forward(interval, last ? last.time : cursor - span, signal);
      bars = merge(bars, more);
      split = splitAtCursor(bars, interval, cursor);
    }

    const forming = split.straddling ? await this.forming(interval, split.straddling, cursor, signal) : null;
    return { history: split.history, future: split.future, forming, pricePrecision: precision };
  }

  /** Splits the candle the cursor is inside into what had formed and what is still to come. */
  private async forming(interval: Interval, full: Candle, cursor: number, signal?: AbortSignal): Promise<FormingBar> {
    const detail = detailInterval(interval, cursor);
    if (!detail) return { full, partial: null, remainder: null };
    const span = spanOf(interval);
    const detailSpan = spanOf(detail);
    try {
      const { candles } = await this.page(detail, full.time + span - 1, signal, Math.min(PAGE, Math.ceil(span / detailSpan)));
      const inside = candles.filter((c) => c.time >= full.time && c.time < full.time + span);
      return {
        full,
        partial: aggregate(inside.filter((c) => c.time + detailSpan <= cursor), full.time),
        remainder: aggregate(inside.filter((c) => c.time + detailSpan > cursor), full.time),
      };
    } catch (err) {
      if (signal?.aborted) throw err;
      // Without the smaller candles the forming one stays hidden until the replay steps past it.
      return { full, partial: null, remainder: null };
    }
  }

  /**
   * Candles after `lastTime`, oldest first, with no hole behind them. Empty when there are none yet
   * (the replay has caught up with the present).
   */
  async forward(interval: Interval, lastTime: number, signal?: AbortSignal): Promise<Candle[]> {
    const span = spanOf(interval);
    const now = this.now();
    let reach = 900 * span;
    for (let attempt = 0; attempt < 10; attempt++) {
      const end = lastTime + reach;
      const { candles } = await this.page(interval, end, signal);
      let fresh = candles.filter((c) => c.time > lastTime);
      if (fresh.length) {
        // A closed market (a weekend at 1m) can leave the page starting after a gap: fill backwards.
        let oldest = candles[0]!.time;
        for (let back = 0; back < 20 && oldest > lastTime; back++) {
          const older = await this.page(interval, oldest - 1, signal);
          if (!older.candles.length || older.candles[0]!.time >= oldest) break;
          fresh = merge(older.candles.filter((c) => c.time > lastTime), fresh);
          oldest = older.candles[0]!.time;
        }
        return fresh;
      }
      if (end >= now) return [];
      // Nothing in that stretch (market closed, or before the pair existed): look further ahead.
      reach *= 4;
    }
    return [];
  }

  /** Candles before `firstTime`, for scrolling back through history. */
  async backward(interval: Interval, firstTime: number, signal?: AbortSignal): Promise<Candle[]> {
    return (await this.page(interval, firstTime - 1, signal)).candles.filter((c) => c.time < firstTime);
  }

  /** Daily closes of a conversion pair around `time`, for turning a cross's profit into the account currency. */
  async dailyCloses(time: number, signal?: AbortSignal): Promise<Candle[]> {
    return (await this.page("1d", time + 600 * SPAN["1d"], signal)).candles;
  }
}

/**
 * The latest daily close known at `time`: the close of the last daily candle that had finished by
 * then (a day still in progress would leak its close). Before the first candle, its open.
 */
export function closeAt(daily: Candle[], time: number): number | null {
  if (!daily.length) return null;
  const day = SPAN["1d"];
  if (time < daily[0]!.time + day) return daily[0]!.open;
  let lo = 0;
  let hi = daily.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (daily[mid]!.time + day <= time) lo = mid;
    else hi = mid - 1;
  }
  return daily[lo]!.close;
}
