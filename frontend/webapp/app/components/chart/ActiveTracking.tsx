// Active tracking on the chart: the button that switches it on, and the engine that runs while it
// is on. Switched on, TradingGurukul AI marks the range the price is trading in (its track_range tool) and
// the engine watches live prices. When the price clearly leaves the range, the engine tells the
// assistant in the Chart's chat, which marks the new range and says what to do; the reply also
// shows as a notice.
import { useEffect, useRef, useState } from "react";
import { useAiChat } from "../../lib/ai-chat";
import { formatPrice } from "../../lib/format";
import { pushNotification } from "../../lib/notifications";
import {
  breakoutMessage,
  cancelRangeRequest,
  chartChatVisible,
  chartKey,
  evaluateTick,
  newWatch,
  openChartChat,
  priceText,
  rangeFor,
  setTrackingStatus,
  startMessage,
  startTracking,
  stopTracking,
  trackingState,
  useTracking,
  type Breakout,
  type TrackedRange,
} from "../../lib/tracking";
import { useQuote, useTradingStore } from "../../lib/trading-store";
import { plainText } from "../../lib/plain-text";
import { RadarIcon } from "../ai/chat-parts";
import { useToast } from "../ui/Toast";
import { applyChartChange } from "./chart-control";

/** Wait this long on a pair before asking for its range, so flicking through pairs costs nothing. */
const SETTLE_MS = 1500;
/** The Chart's chat was busy: try again this soon. */
const RETRY_MS = 4000;
/** The assistant answered without marking a range: ask again after this long. */
const MISS_RETRY_MS = 20_000;
/** Tracking switches itself off after this many answers in a row without a range. */
const MAX_MISSES = 2;
/** An answer that has not finished after this long is given up on (a stalled model). */
const ANSWER_TIMEOUT_MS = 75_000;

/** Stops tracking the chart on screen: erases the range the assistant drew on it and forgets it. */
function stopHere(symbol: string, interval: string) {
  applyChartChange({ symbol, removeDrawings: { scope: "ai", marks: ["range"] } });
  stopTracking(symbol, interval);
}

/**
 * The tracking button over the chart. It is about the chart on screen: off, setting this chart's
 * range, or watching it. Another pair or timeframe shows "Track" again until it is pressed there;
 * coming back to a tracked chart picks its range up without asking the assistant again.
 */
/** The start of a reply, on one line, for a notice. */
function preview(reply: string): string {
  const text = plainText(reply).replace(/\s+/g, " ");
  return text.length > 150 ? `${text.slice(0, 149)}…` : text;
}

export function TrackingToggle() {
  const tracking = useTracking();
  const { symbol, interval, pricePrecision } = useTradingStore();
  const range = rangeFor(tracking.ranges, symbol, interval);
  const setting = !range && tracking.wanted === chartKey(symbol, interval);
  const active = !!range || setting;
  const title = range
    ? `Watching ${formatPrice(range.low, pricePrecision)} to ${formatPrice(range.high, pricePrecision)} on ${symbol}. Click to stop tracking.`
    : setting
      ? "TradingGurukul AI is marking the range. Click to stop tracking."
      : "Active tracking: TradingGurukul AI marks the range the price is in on this chart, watches it and tells you what to do when the price leaves it";

  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={active ? "Stop active tracking" : "Start active tracking"}
      title={title}
      onClick={() => (active ? stopHere(symbol, interval) : startTracking(symbol, interval))}
      className={`press lg lg-hover flex h-9 items-center gap-2 rounded-full pl-2.5 pr-3.5 text-label font-medium ${
        active ? "lg--strong text-ex-text" : "text-ex-text-2 hover:text-ex-text"
      }`}
    >
      {range ? (
        <span aria-hidden className="track-pulse mx-[3px] size-2 rounded-full bg-[var(--color-aurora-teal)]" />
      ) : (
        <RadarIcon className={`size-4 ${setting ? "animate-spin text-[var(--color-aurora-teal)] [animation-duration:1.6s]" : ""}`} />
      )}
      {!active ? (
        "Track"
      ) : range ? (
        <span className="font-mono tabular-nums">
          {formatPrice(range.low, pricePrecision)} – {formatPrice(range.high, pricePrecision)}
        </span>
      ) : (
        "Setting range…"
      )}
    </button>
  );
}

/**
 * Runs active tracking for the chart on screen. Mount once in the terminal. It messages the
 * assistant in exactly two cases: the user pressed Track on this chart (to set its range), and the
 * price has left the range being watched here (to mark the new one). Changing the pair or the
 * timeframe never sends anything: the new chart is simply not tracked until Track is pressed on it.
 */
export function TrackingEngine() {
  const tracking = useTracking();
  const { symbol, interval } = useTradingStore();
  const { ticker } = useQuote();
  // On the Chart page this is the Chart's chat: tracking waits while it is answering something else.
  const { send, stop, busy } = useAiChat();
  const { toast } = useToast();
  const range = rangeFor(tracking.ranges, symbol, interval);

  const watch = useRef(newWatch());
  /** The pair and timeframe a request is in flight for. */
  const asking = useRef<string | null>(null);
  /** The engine stopped its own request (the pair changed), as opposed to the user pressing Stop. */
  const cancelled = useRef(false);
  /** Answers in a row that came back without a range. */
  const misses = useRef(0);
  const [retry, setRetry] = useState(0);
  const here = `${symbol}|${interval}`;
  const hereRef = useRef(here);
  hereRef.current = here;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  /** Sends a tracking message to the Chart's chat and deals with how it ends. */
  const ask = async (message: string, sym: string, tf: string, onUnsent: (why: "busy" | "missed") => void) => {
    const key = `${sym}|${tf}`;
    const startedAt = Date.now();
    asking.current = key;
    cancelled.current = false;
    setTrackingStatus("requesting");
    // A model that stalls mid-answer would leave tracking waiting for good: stop the answer and
    // count it as one that marked nothing.
    let timedOut = false;
    const watchdog = window.setTimeout(() => {
      timedOut = true;
      stop();
    }, ANSWER_TIMEOUT_MS);
    const result = await send(message, { page: "chart" });
    window.clearTimeout(watchdog);
    asking.current = null;
    const now = trackingState();
    // Switched off (for this chart) while the assistant was answering.
    if (!rangeFor(now.ranges, sym, tf) && now.wanted !== key) return;
    if (result === null) {
      // The Chart's chat is answering something else: wait for it.
      onUnsent("busy");
      window.setTimeout(() => setRetry((n) => n + 1), RETRY_MS);
      return;
    }
    if (cancelled.current) {
      setTrackingStatus("idle");
      return;
    }
    if (!result.ok && !timedOut) {
      giveUp(sym, tf);
      toast({
        id: "tracking",
        tone: result.error ? "error" : "info",
        title: "Active tracking is off",
        description: result.error ?? "You stopped the assistant while it was marking the range.",
      });
      return;
    }
    const set = rangeFor(now.ranges, sym, tf);
    if (!set || set.setAt < startedAt) {
      // The assistant answered without marking a range. Once is a slip: keep what is being watched
      // and ask again shortly. Twice in a row and tracking stops rather than spend more messages.
      if (++misses.current >= MAX_MISSES) {
        misses.current = 0;
        giveUp(sym, tf);
        toast({ id: "tracking", tone: "error", title: "Active tracking is off", description: `TradingGurukul AI could not mark a range on ${sym}. Try again in a moment.` });
        return;
      }
      onUnsent("missed");
      setTrackingStatus(set ? "watching" : "idle");
      window.setTimeout(() => setRetry((n) => n + 1), MISS_RETRY_MS);
      return;
    }
    misses.current = 0;
    // With a chat on screen the reply is already in view. Otherwise the "chart updated" notice of
    // this reply is replaced by the start of what the assistant said, with a way to read the rest.
    if (chartChatVisible()) return;
    toast({
      id: "ai-chart",
      tone: "info",
      title: `${sym} · watching ${priceText(set.low)} – ${priceText(set.high)}`,
      description: preview(result.text) || undefined,
      duration: 12_000,
      action: { label: "Open chat", onClick: openChartChat },
    });
  };
  const askRef = useRef(ask);
  askRef.current = ask;

  // The chart moved on. A request still in flight for the other chart is dropped, and a range that
  // was asked for but not set yet is no longer wanted: the user would otherwise get an answer about
  // a chart they left, or a new request the moment they came back.
  useEffect(() => {
    if (asking.current && asking.current !== here) {
      cancelled.current = true;
      stop();
    }
    const wanted = trackingState().wanted;
    if (wanted && wanted !== here) cancelRangeRequest();
  }, [here, stop]);

  // Track was pressed on this chart and it has no range yet: ask for one (shortly, so a slip of the
  // finger costs nothing; and after an answer that marked nothing, not before the retry delay).
  const rangeKey = range ? `${range.low}:${range.high}:${range.setAt}` : "";
  const wantedHere = tracking.wanted === here;
  const notBefore = useRef(0);
  useEffect(() => {
    if (!wantedHere || rangeKey) return;
    const timer = window.setTimeout(() => {
      if (Date.now() < notBefore.current) return;
      if (asking.current || busyRef.current || hereRef.current !== here || trackingState().wanted !== here) return;
      void askRef.current(startMessage(symbol, interval), symbol, interval, (why) => {
        if (why === "missed") notBefore.current = Date.now() + MISS_RETRY_MS - SETTLE_MS;
      });
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [wantedHere, rangeKey, here, symbol, interval, retry, busy]);

  // A new range, or coming (back) to a chart, starts a new watch: it reports nothing until the
  // price has been seen inside the range, however long ago the range was set.
  useEffect(() => {
    watch.current = { ...watch.current, outsideSince: null, armed: false, since: Date.now() };
    if (rangeKey) setTrackingStatus("watching");
  }, [rangeKey, here]);
  useEffect(() => {
    misses.current = 0;
    notBefore.current = 0;
  }, [here, wantedHere]);

  // Each price tick against the range.
  const last = ticker.symbol === symbol ? ticker.last : 0;
  useEffect(() => {
    if (!range || !(last > 0) || asking.current || busy) return;
    const before = watch.current;
    const { watch: next, breakout } = evaluateTick(range, last, Date.now(), before);
    watch.current = next;
    if (!breakout) return;
    report(breakout, range);
    void askRef.current(breakoutMessage(symbol, interval, range, breakout), symbol, interval, (why) => {
      // Not sent: the break is still to be reported. Sent but no new range came back: report it
      // again after the usual pause between requests.
      watch.current = why === "busy" ? { ...watch.current, armed: true, lastFiredAt: before.lastFiredAt, fired: before.fired } : { ...watch.current, armed: true };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last, rangeKey, retry, busy]);

  return null;
}

/** The assistant could not set (or re-set) this chart's range: stop tracking it, keep the others. */
function giveUp(symbol: string, interval: string) {
  if (trackingState().wanted === chartKey(symbol, interval)) cancelRangeRequest();
  else stopHere(symbol, interval);
}

function report(b: Breakout, range: TrackedRange) {
  pushNotification({
    kind: "alert",
    title: `${range.symbol} left its tracking range`,
    body: `Broke ${b.side} ${priceText(b.edge)} · now ${priceText(b.price)}. TradingGurukul AI is marking the new range.`,
  });
}
