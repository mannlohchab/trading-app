// Active tracking: while it is on, TradingGurukul AI keeps a price range marked on the chart and the app
// watches it. When the price leaves the range the app tells the assistant, which marks the new
// range and says what to do. The assistant sets ranges with its track_range tool; this file keeps
// what is being watched (in this browser) and decides when a move counts as leaving the range.
import { useSyncExternalStore } from "react";

export type TrackedRange = {
  symbol: string;
  /** The chart timeframe the range was computed on. */
  interval: string;
  low: number;
  high: number;
  /** Unix ms when the assistant set it. */
  setAt: number;
};

export type TrackingStatus =
  /** Nothing asked yet for the pair on screen. */
  | "idle"
  /** Waiting for the assistant to set (or re-set) the range. */
  | "requesting"
  /** A range is set and the price is being watched. */
  | "watching";

export type TrackingState = {
  /** Something is being tracked, or a range has been asked for. */
  on: boolean;
  /** Ranges set recently, newest first; one per pair and timeframe. */
  ranges: TrackedRange[];
  status: TrackingStatus;
  /**
   * The chart ("SYMBOL|timeframe") the user pressed Track on and whose range the assistant has not
   * set yet. Tracking only ever asks the assistant about this chart: opening another pair or
   * timeframe never starts a request by itself. Not saved: a reload does not ask again either.
   */
  wanted: string | null;
};

/** How a chart is named in `wanted`. */
export const chartKey = (symbol: string, interval: string) => `${symbol}|${interval}`;

const KEY = "rivume.tracking";
const MAX_RANGES = 12;
/** A saved range is reused when the user comes back to its pair within this long. */
export const RANGE_MAX_AGE_MS = 12 * 3_600_000;

/** The message prefix the assistant recognises as coming from the tracking button. */
export const TRACKING_PREFIX = "Active tracking:";

// ---- Deciding when price has left the range --------------------------------------------------------

export type Watch = {
  /** When this watch began: the range was set, or the user came (back) to this chart. */
  since?: number;
  /** When the price was first seen outside the range in the current excursion. */
  outsideSince: number | null;
  /** False after a break was reported, until the price is back inside or the range is old. */
  armed: boolean;
  /** When the assistant was last asked to re-mark. */
  lastFiredAt: number;
  /** Requests made, for the hourly cap. */
  fired: number[];
};

export const newWatch = (): Watch => ({ outsideSince: null, armed: true, lastFiredAt: 0, fired: [] });

export const TRACKING_RULES = {
  /** The price must stay outside this long (and be seen outside again) before it counts. */
  confirmMs: 15_000,
  /** At least this long between two requests to the assistant. */
  cooldownMs: 90_000,
  /** At most this many requests an hour, so tracking never eats the day's AI allowance. */
  maxPerHour: 10,
  /** How far past an edge counts as outside, as a share of the range's height. */
  bufferShare: 0.04,
  /** After a break, a price still outside the new range is reported again once this long has passed. */
  rearmMs: 10 * 60_000,
} as const;

export type Breakout = { side: "above" | "below"; edge: number; price: number };

/**
 * One price tick against the watched range. Returns the updated watch and, when the price has
 * clearly left the range and the assistant may be asked again, the break to report.
 */
export function evaluateTick(
  range: Pick<TrackedRange, "low" | "high" | "setAt">,
  price: number,
  now: number,
  watch: Watch,
  rules: typeof TRACKING_RULES = TRACKING_RULES,
): { watch: Watch; breakout: Breakout | null } {
  if (!(price > 0) || !(range.high > range.low)) return { watch, breakout: null };
  const buffer = (range.high - range.low) * rules.bufferShare;
  const side = price > range.high + buffer ? "above" : price < range.low - buffer ? "below" : null;
  if (!side) {
    // Back between the edges (or only brushing one): the next exit is a new break.
    const inside = price <= range.high && price >= range.low;
    if (watch.outsideSince === null && (watch.armed || !inside)) return { watch, breakout: null };
    return { watch: { ...watch, outsideSince: null, armed: watch.armed || inside }, breakout: null };
  }
  let next = watch;
  if (next.outsideSince === null) next = { ...next, outsideSince: now };
  // Reported once; a price that never comes back is reported again when the range has gone stale.
  // Stale is counted from when this watch began too: coming back to a chart whose range is old and
  // already broken must not make the assistant speak up a few seconds after the chart opens.
  if (!next.armed && now - Math.max(next.lastFiredAt, range.setAt, next.since ?? 0) >= rules.rearmMs) next = { ...next, armed: true };
  if (!next.armed) return { watch: next, breakout: null };
  if (now - next.outsideSince! < rules.confirmMs) return { watch: next, breakout: null };
  if (now - next.lastFiredAt < rules.cooldownMs) return { watch: next, breakout: null };
  const fired = next.fired.filter((t) => now - t < 3_600_000);
  if (fired.length >= rules.maxPerHour) return { watch: { ...next, fired }, breakout: null };
  return {
    watch: { ...next, armed: false, lastFiredAt: now, fired: [...fired, now] },
    breakout: { side, edge: side === "above" ? range.high : range.low, price },
  };
}

/** Prices in messages: enough digits for a forex pair, no trailing zeros. */
export function priceText(value: number): string {
  if (!Number.isFinite(value)) return "?";
  const digits = value >= 1000 ? 2 : value >= 10 ? 3 : value >= 0.1 ? 5 : 8;
  return String(Number(value.toFixed(digits)));
}

/** What the app tells the assistant when tracking starts on a pair. */
export function startMessage(symbol: string, timeframe: string): string {
  return `${TRACKING_PREFIX} start watching ${symbol} on the ${timeframe} chart. Set the range and tell me what to watch for.`;
}

/** What the app tells the assistant when the price leaves the range. */
export function breakoutMessage(symbol: string, timeframe: string, range: Pick<TrackedRange, "low" | "high">, b: Breakout): string {
  const edge = b.side === "above" ? "above the range high" : "below the range low";
  return `${TRACKING_PREFIX} ${symbol} on the ${timeframe} chart broke ${edge} ${priceText(b.edge)} (range ${priceText(range.low)} to ${priceText(range.high)}); the price is now ${priceText(b.price)}. Mark the new range and tell me what to do.`;
}

/** A tracking message as the short line shown in the chat instead of a typed-message bubble. */
export function trackingLine(content: string): string | null {
  if (!content.startsWith(TRACKING_PREFIX)) return null;
  const rest = content.slice(TRACKING_PREFIX.length).trim();
  const cut = rest.search(/\. (Set|Mark) the /);
  const line = (cut > 0 ? rest.slice(0, cut) : rest).replace(/\.$/, "");
  return line ? line[0]!.toUpperCase() + line.slice(1) : "Update";
}

// ---- The store ------------------------------------------------------------------------------------

function isRange(value: unknown): value is TrackedRange {
  const r = value as TrackedRange | null;
  return !!r && typeof r === "object" && typeof r.symbol === "string" && typeof r.interval === "string" &&
    Number.isFinite(r.low) && Number.isFinite(r.high) && r.high > r.low && r.low > 0 && Number.isFinite(r.setAt);
}

export function parseTracking(raw: unknown): Pick<TrackingState, "on" | "ranges"> {
  if (!raw || typeof raw !== "object") return { on: false, ranges: [] };
  const r = raw as { on?: unknown; ranges?: unknown };
  return { on: r.on === true, ranges: Array.isArray(r.ranges) ? r.ranges.filter(isRange).slice(0, MAX_RANGES) : [] };
}

const EMPTY: TrackingState = { on: false, ranges: [], status: "idle", wanted: null };
let state: TrackingState = EMPTY;
let loaded = false;
const listeners = new Set<() => void>();

function snapshot(): TrackingState {
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    try {
      const saved = parseTracking(JSON.parse(window.localStorage.getItem(KEY) ?? "null"));
      // "On" with nothing to watch (a request that never finished before a reload) is off.
      state = { ...EMPTY, ...saved, on: saved.on && saved.ranges.length > 0 };
    } catch {
      // Unreadable storage: tracking starts off.
    }
  }
  return state;
}

function patch(next: Partial<TrackingState>) {
  state = { ...snapshot(), ...next };
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ on: state.on, ranges: state.ranges }));
  } catch {
    // Blocked storage: tracking still works for this visit.
  }
  listeners.forEach((l) => l());
}

export function useTracking(): TrackingState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    snapshot,
    () => EMPTY,
  );
}

export const trackingState = () => snapshot();

/** Switches all tracking off (or on, with nothing asked for yet). */
export function setTracking(on: boolean) {
  patch({ on, status: "idle", wanted: null });
}

/** The user pressed Track on this chart: the assistant is asked for its range. */
export function startTracking(symbol: string, interval: string) {
  patch({ on: true, wanted: chartKey(symbol, interval), status: "idle" });
}

/** Stops tracking one chart: its range is forgotten and nothing is asked for it any more. */
export function stopTracking(symbol: string, interval: string) {
  const s = snapshot();
  const ranges = s.ranges.filter((r) => !(r.symbol === symbol && r.interval === interval));
  const wanted = s.wanted === chartKey(symbol, interval) ? null : s.wanted;
  patch({ ranges, wanted, on: wanted !== null || ranges.some((r) => Date.now() - r.setAt <= RANGE_MAX_AGE_MS), status: "idle" });
}

/** Gives up asking for a range (the user moved to another chart, or the assistant could not set one). */
export function cancelRangeRequest() {
  const s = snapshot();
  if (s.wanted === null) return;
  patch({ wanted: null, on: s.ranges.some((r) => Date.now() - r.setAt <= RANGE_MAX_AGE_MS), status: "idle" });
}

export function setTrackingStatus(status: TrackingStatus) {
  if (snapshot().status !== status) patch({ status });
}

/** The range being watched for a pair and timeframe, when it is recent enough to trust. */
export function rangeFor(ranges: TrackedRange[], symbol: string, interval: string, now = Date.now()): TrackedRange | null {
  const found = ranges.find((r) => r.symbol === symbol && r.interval === interval);
  return found && now - found.setAt <= RANGE_MAX_AGE_MS ? found : null;
}

/** The assistant set a range (track_range): watch it, and switch tracking on if it wasn't. */
export function setTrackedRange(range: Omit<TrackedRange, "setAt">, now = Date.now()) {
  if (!(range.high > range.low) || !(range.low > 0)) return;
  const s = snapshot();
  const rest = s.ranges.filter((r) => !(r.symbol === range.symbol && r.interval === range.interval));
  // The range that was asked for has arrived.
  const wanted = s.wanted === chartKey(range.symbol, range.interval) ? null : s.wanted;
  patch({ on: true, ranges: [{ ...range, setAt: now }, ...rest].slice(0, MAX_RANGES), status: "watching", wanted });
}

/** Forgets a pair's range (tracking switched off, or its marks were erased). */
export function forgetRange(symbol: string, interval?: string) {
  const s = snapshot();
  const ranges = s.ranges.filter((r) => !(r.symbol === symbol && (interval === undefined || r.interval === interval)));
  if (ranges.length !== s.ranges.length) patch({ ranges });
}

/** Whether a chat is showing on the Chart page (floating or docked), so a reply needs no notice. */
let chatVisible = false;
export const setChartChatVisible = (visible: boolean) => {
  chatVisible = visible;
};
export const chartChatVisible = () => chatVisible;

/** Opens the chart's floating chat (the tracking toast's "Open chat"). */
const OPEN_CHAT_EVENT = "rivume:open-chart-ai";
export function openChartChat() {
  window.dispatchEvent(new Event(OPEN_CHAT_EVENT));
}
export function onOpenChartChat(handler: () => void) {
  window.addEventListener(OPEN_CHAT_EVENT, handler);
  return () => window.removeEventListener(OPEN_CHAT_EVENT, handler);
}
