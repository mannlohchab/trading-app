// Replaying a finished backtest: the run's historical candles are revealed one at a time, with the
// strategy's trades and the account's equity as they stood at each date and time. Nothing is
// simulated here: the candles are the market's history and the trades and equity are the stored
// results of the run, so the replay shows exactly what the backtest did, when.
//
// This file is the logic (which candle a trade belongs to, what the account looked like at a
// candle) plus the small bridge to TradingGurukul AI: the assistant can start a replay or jump it to a
// moment, and what is on screen is part of its context.
import type { RunTrade } from "./api/backtest";

export type ReplayBar = { time: number; open: number; high: number; low: number; close: number };

export type ReplayTrade = {
  /** 1-based, in the order the trades were opened. */
  number: number;
  side: "LONG" | "SHORT";
  entryTime: number;
  exitTime: number | null;
  entryPrice: number;
  exitPrice: number | null;
  quantity: number;
  profit: number | null;
  exitReason: string | null;
  /** The candle the trade was opened in, and the one it was closed in (null: still open at the end). */
  entryBar: number;
  exitBar: number | null;
};

export type ReplayEvent = { bar: number; kind: "entry" | "exit"; trade: ReplayTrade };

export type EquityPoint = { time: number; equity: number; drawdownPercent: number };

export type RunTimeline = {
  bars: ReplayBar[];
  /** Length of one bar in milliseconds. */
  span: number;
  trades: ReplayTrade[];
  /** Entries and exits in the order they happen. */
  events: ReplayEvent[];
  equity: EquityPoint[];
  capital: number;
};

/** Index of the bar that contains `time`: the last one opening at or before it (the first bar for anything earlier). */
export function barIndexAt(bars: { time: number }[], time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.time <= time) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

const sideOf = (side: string): "LONG" | "SHORT" => (side === "SHORT" || side === "SELL" ? "SHORT" : "LONG");

export function buildTimeline(input: { bars: ReplayBar[]; span: number; trades: RunTrade[]; equity: EquityPoint[]; capital: number }): RunTimeline {
  const bars = input.bars;
  const last = bars.length - 1;
  const trades: ReplayTrade[] = [...input.trades]
    .filter((t) => Number.isFinite(t.entryTime) && Number.isFinite(Number(t.entryPrice)))
    .sort((a, b) => a.entryTime - b.entryTime)
    .map((t, i) => {
      const entryBar = barIndexAt(bars, t.entryTime);
      const closed = t.exitTime !== null && t.exitPrice !== null;
      return {
        number: i + 1,
        side: sideOf(t.side),
        entryTime: t.entryTime,
        exitTime: closed ? t.exitTime : null,
        entryPrice: Number(t.entryPrice),
        exitPrice: closed ? Number(t.exitPrice) : null,
        quantity: Number(t.quantity) || 0,
        profit: t.profit === null ? null : Number(t.profit),
        exitReason: t.exitReason,
        entryBar,
        // A trade never closes before the candle it opened in.
        exitBar: closed ? Math.min(last, Math.max(entryBar, barIndexAt(bars, t.exitTime!))) : null,
      };
    });
  const events: ReplayEvent[] = [];
  for (const trade of trades) {
    events.push({ bar: trade.entryBar, kind: "entry", trade });
    if (trade.exitBar !== null) events.push({ bar: trade.exitBar, kind: "exit", trade });
  }
  // Within one candle: in trade order, and a trade's entry before its exit.
  events.sort((a, b) => a.bar - b.bar || a.trade.number - b.trade.number || (a.kind === "entry" ? -1 : 1));
  return { bars, span: input.span, trades, events, equity: [...input.equity].sort((a, b) => a.time - b.time), capital: input.capital };
}

export type ReplayState = {
  bar: number;
  /** Open time of the candle the replay is at. */
  time: number;
  candle: ReplayBar;
  equity: number;
  returnPercent: number;
  drawdownPercent: number;
  /** Trades closed by this candle. */
  closed: number;
  wins: number;
  losses: number;
  /** Their summed profit, fees included. */
  realized: number;
  /** Trades open at this candle's close, with their paper profit at that close (before exit fees). */
  open: { trade: ReplayTrade; unrealized: number }[];
  /** The entries and exits that happened in this candle. */
  now: ReplayEvent[];
  /** The latest entry or exit at or before this candle. */
  lastEvent: ReplayEvent | null;
};

/** The account as it stood when candle `bar` closed. */
export function stateAt(timeline: RunTimeline, bar: number): ReplayState {
  const { bars, trades, events, equity, capital, span } = timeline;
  const index = Math.max(0, Math.min(bars.length - 1, Math.round(bar)));
  const candle = bars[index]!;
  const nextOpen = bars[index + 1]?.time ?? candle.time + span;

  // The last equity reading taken before the next candle opens.
  let lo = 0;
  let hi = equity.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (equity[mid]!.time < nextOpen) lo = mid + 1;
    else hi = mid;
  }
  const point = lo > 0 ? equity[lo - 1]! : null;

  let closed = 0;
  let wins = 0;
  let losses = 0;
  let realized = 0;
  const open: ReplayState["open"] = [];
  for (const trade of trades) {
    if (trade.entryBar > index) break;
    if (trade.exitBar !== null && trade.exitBar <= index) {
      closed++;
      const profit = trade.profit ?? 0;
      realized += profit;
      if (profit > 0) wins++;
      else if (profit < 0) losses++;
    } else {
      open.push({ trade, unrealized: (candle.close - trade.entryPrice) * trade.quantity * (trade.side === "LONG" ? 1 : -1) });
    }
  }
  const unrealized = open.reduce((sum, o) => sum + o.unrealized, 0);
  const value = point ? point.equity : capital + realized + unrealized;

  let lastEvent: ReplayEvent | null = null;
  const now: ReplayEvent[] = [];
  for (const event of events) {
    if (event.bar > index) break;
    lastEvent = event;
    if (event.bar === index) now.push(event);
  }

  return {
    bar: index,
    time: candle.time,
    candle,
    equity: value,
    returnPercent: capital > 0 ? ((value - capital) / capital) * 100 : 0,
    drawdownPercent: point ? point.drawdownPercent : 0,
    closed,
    wins,
    losses,
    realized,
    open,
    now,
    lastEvent,
  };
}

/** The next candle after `bar` in which a trade opens or closes, or null when there is none. */
export function nextEventBar(timeline: RunTimeline, bar: number): number | null {
  return timeline.events.find((e) => e.bar > bar)?.bar ?? null;
}

export function previousEventBar(timeline: RunTimeline, bar: number): number | null {
  for (let i = timeline.events.length - 1; i >= 0; i--) if (timeline.events[i]!.bar < bar) return timeline.events[i]!.bar;
  return null;
}

/** How many candles the replay moves in `elapsedMs` at `speed` (candles a second), carrying the remainder. */
export function advance(elapsedMs: number, speed: number, carry: number): { bars: number; carry: number } {
  const total = carry + (Math.max(0, elapsedMs) / 1000) * speed;
  // Twenty ticks of 0.1 add up to 1.9999999…: that is two candles, not one.
  const bars = Math.floor(total + 1e-9);
  return { bars, carry: Math.max(0, total - bars) };
}

export const RUN_REPLAY_SPEEDS = [1, 2, 5, 10, 25, 50] as const;
export type RunReplaySpeed = (typeof RUN_REPLAY_SPEEDS)[number];

/** Runs with more candles than this are replayed on the analysis's merged candles instead of every candle. */
export const MAX_EXACT_BARS = 6000;

const pad = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Tue 15 Sep 2026" and "04:30", in UTC like the rest of the backtest analysis. */
export function utcDate(ms: number): string {
  const d = new Date(ms);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export function utcTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
/** Value for <input type="datetime-local"> showing UTC, and back. */
export function toUtcInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
export function fromUtcInput(value: string): number {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? Date.parse(`${value.slice(0, 16)}:00Z`) : NaN;
}

// ---- The bridge to TradingGurukul AI ------------------------------------------------------------------------

/** What the assistant (or a link) asks the replay to do. */
export type ReplayCommand = {
  runId: string;
  /** Jump to the candle at this moment (unix ms). */
  at?: number;
  /** Jump to where this trade opens (1-based). */
  trade?: number;
  /** Start or stop playing; left alone when omitted. */
  play?: boolean;
  speed?: number;
};

let pendingCommand: ReplayCommand | null = null;
const commandListeners = new Set<(command: ReplayCommand) => void>();

/** Sends a command to the replay on screen, or keeps it for the replay of that run to pick up when it opens. */
export function requestRunReplay(command: ReplayCommand) {
  pendingCommand = command;
  commandListeners.forEach((fn) => fn(command));
}

/** The command in an assistant's reply ("replay this run from …"), as the replay takes it. */
export function replayCommandOf(runId: string, replay: { at?: string; trade?: number; play?: boolean; speed?: number }): ReplayCommand {
  const at = replay.at ? Date.parse(replay.at) : NaN;
  return {
    runId,
    ...(Number.isFinite(at) && { at }),
    ...(typeof replay.trade === "number" && { trade: replay.trade }),
    play: replay.play ?? true,
    ...(typeof replay.speed === "number" && { speed: replay.speed }),
  };
}

/** Whether a command is waiting for this run (the page opens the replay for it). */
export const hasReplayCommand = (runId: string) => pendingCommand?.runId === runId;

/** The command waiting for this run, once. */
export function takeReplayCommand(runId: string): ReplayCommand | null {
  if (pendingCommand?.runId !== runId) return null;
  const command = pendingCommand;
  pendingCommand = null;
  return command;
}

export function onReplayCommand(handler: (command: ReplayCommand) => void): () => void {
  commandListeners.add(handler);
  return () => commandListeners.delete(handler);
}

/** Where a command puts the replay: the candle, or null to leave it where it is. */
export function commandBar(timeline: RunTimeline, command: Pick<ReplayCommand, "at" | "trade">): number | null {
  if (command.trade !== undefined) {
    const trade = timeline.trades[Math.max(1, Math.min(timeline.trades.length, Math.round(command.trade))) - 1];
    if (trade) return trade.entryBar;
  }
  if (command.at !== undefined && Number.isFinite(command.at) && timeline.bars.length) return barIndexAt(timeline.bars, command.at);
  return null;
}

/** The replay on screen, as the assistant is told about it with each message. */
export type RunReplayContext = {
  backtestId: string;
  /** ISO time (UTC) of the candle the replay is at. */
  at: string;
  bar: number;
  bars: number;
  playing: boolean;
  equity: number;
  returnPercent: number;
  closedTrades: number;
  wins: number;
  /** The open trade, when there is one. */
  position?: "LONG" | "SHORT";
  entryPrice?: number;
  unrealized?: number;
  price: number;
};

let onScreen: RunReplayContext | null = null;
export const setRunReplayContext = (context: RunReplayContext | null) => {
  onScreen = context;
};
export const runReplayContext = () => onScreen;

const round = (value: number, digits = 2) => Number(value.toFixed(digits));

export function replayContext(backtestId: string, timeline: RunTimeline, state: ReplayState, playing: boolean): RunReplayContext {
  const position = state.open[0];
  return {
    backtestId,
    at: new Date(state.time).toISOString(),
    bar: state.bar + 1,
    bars: timeline.bars.length,
    playing,
    equity: round(state.equity),
    returnPercent: round(state.returnPercent),
    closedTrades: state.closed,
    wins: state.wins,
    price: state.candle.close,
    ...(position && { position: position.trade.side, entryPrice: position.trade.entryPrice, unrealized: round(state.open.reduce((sum, o) => sum + o.unrealized, 0)) }),
  };
}
