// The web app ↔ our charting terminal on the Chart page. The terminal (public/terminal) runs in a
// same-origin iframe and exposes itself as window.terminal; this module finds it, tells the rest
// of the app when it is there, and runs commands on it (queued until it has started).
import { useSyncExternalStore } from "react";

// ---- What the app uses of the terminal (public/terminal/js/app/main.js, cell.js, core/chart.js) ----

/** Bars as columns; times in unix seconds. */
export type TerminalBars = { time: ArrayLike<number>; open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number> };

export type TerminalIndicator = {
  id: string;
  def: { id: string; name: string; short?: string; overlay?: boolean; plots?: { key: string; title?: string; color?: string; offset?: number; type?: string }[]; inputs?: { key: string; type?: string }[] };
  inputs: Record<string, unknown>;
  style: Record<string, { color?: string } | undefined>;
  visible: boolean;
  pane: string;
  result: { plots?: Record<string, ArrayLike<number>> } | null;
};

/** An indicator as the terminal saves it (chart.getState, app.restoreIndicator). */
export type TerminalIndicatorState = { id: string; def: string; inputs: Record<string, unknown>; [key: string]: unknown };

export type TerminalDrawing = {
  id: string;
  tool: string;
  symbol: string;
  pts: { t?: number; p?: number; fx?: number; fy?: number }[];
  style: { color: string; text?: string; [key: string]: unknown };
  hidden?: boolean;
  locked?: boolean;
  [key: string]: unknown;
};

type Unsubscribe = () => void;
type On<E extends string, A extends unknown[]> = (event: E, handler: (...args: A) => void) => Unsubscribe;

export type TerminalChart = {
  /** The chart's main canvas: candles, indicators and drawings (the crosshair is on another layer). */
  cv: HTMLCanvasElement;
  n: number;
  disp: TerminalBars | null;
  raw: TerminalBars;
  priceDec: number;
  /** The latest tick. */
  live: { ltp?: number } | null;
  replayCut: number | null;
  settings: { type: string; typeParams?: unknown; colors?: { up?: string; down?: string }; [key: string]: unknown };
  /** Live palette, including any candle body colours the user picked in Chart settings. */
  theme: { up: string; down: string; [key: string]: string };
  meta: { tf?: string; intraday?: boolean; instrument?: { key: string } };
  indicators: Map<string, TerminalIndicator>;
  addIndicator(def: unknown, inputs?: Record<string, unknown>, style?: Record<string, unknown>, opts?: Record<string, unknown>): string;
  removeIndicator(id: string): void;
  updateIndicator(id: string, inputs?: Record<string, unknown>, style?: Record<string, unknown>, visible?: boolean): void;
  setType(type: string, params?: unknown): void;
  /** The bar index at the right edge, and pixels per bar. */
  view: { end: number; spacing: number };
  plotW: number;
  timeToIndex(seconds: number): number;
  invalidate(): void;
  on: On<"crosshair", [{ t: number; price: number | null; i: number } | null]> & On<"data" | "tick" | "change" | "render", unknown[]>;
};

export type TerminalCell = {
  id: string;
  el: HTMLElement;
  ins: { key: string; exch: string; symbol: string; display: string; tick?: number } | null;
  tf: string;
  chart: TerminalChart;
  drawings: {
    items: TerminalDrawing[];
    selected(): TerminalDrawing | null | undefined;
    store: TerminalDrawingStore;
    /** Cursors draw these marks on the chart (drawings/ai-cursors.js); the label is shown on each cursor. */
    animate?(marks: { id: string; label: string }[]): void;
  };
  /** Saved indicators that go on the chart once its first candles are there. */
  _pendingIndicators?: unknown[] | null;
  setSymbol(key: string, tf?: string): Promise<void>;
  getState(): { indicators: TerminalIndicatorState[] };
};

export type TerminalDrawingStore = {
  list: TerminalDrawing[];
  forSymbol(key: string): TerminalDrawing[];
  add(d: TerminalDrawing): void;
  remove(id: string): void;
  replaceAll(list: TerminalDrawing[]): void;
  on(event: "change", handler: (...args: unknown[]) => void): Unsubscribe;
};

export type TerminalPanels = { right: string | null; bottom: string | null };

export type TerminalApp = {
  ready?: boolean;
  activeCell: TerminalCell | null;
  cells: TerminalCell[];
  theme: "dark" | "light";
  replay: unknown;
  /** The alert popup and its ringing sound. */
  onAlert(alert: { symbol: string; message: string; price: number; sound?: { name?: string; volume?: number; duration?: number }; browser: boolean }): void;
  rightOpen?: string | null;
  bottomOpen?: string | null;
  ws: { layout: string; sync: Record<string, boolean> } | null;
  wsName?: string;
  drawingStore: TerminalDrawingStore;
  /** The user's terminal settings; `tz` is the time zone the chart's time axis shows. */
  prefs?: { tz?: string };
  drawingTools: Record<string, { name: string; n: number }>;
  indicators: { INDICATORS: Record<string, unknown> };
  /** Its REST client; paths as the terminal writes them ("/api/docs/workspace"). */
  api: { get(path: string): Promise<unknown>; post(path: string, body?: unknown): Promise<unknown>; put(path: string, body?: unknown): Promise<unknown> };
  restoreIndicator(cell: TerminalCell, state: TerminalIndicatorState): void;
  loadWorkspace(id?: string): Promise<void>;
  collectWorkspace(): unknown;
  /** Hands alert and paper-account requests to the app (host.ts). */
  setHostApi(handler: ((method: string, path: string, body?: unknown) => unknown) | null): void;
  emit(event: "alerts"): void;
  emit(event: "paper", detail: { event: "local" }): void;
  /** The liquidity heatmap: the pair whose order book it wants, and where the books go. */
  liquidity: { key: string | null; push(key: string, book: { time: number; bids: [number, number][]; asks: [number, number][] }): void };
  planToTicket(cell: TerminalCell, drawing: TerminalDrawing): void;
  openSymbol(key: string, tf?: string): void;
  setTf(cell: TerminalCell, tf: string): Promise<void>;
  setTheme(theme: "dark" | "light"): void;
  setActive(cell: TerminalCell): void;
  setLayout(key: string): void;
  openRight(id: string | null): Promise<void>;
  openBottom(id: string | null): Promise<void>;
  addIndicator(cell: TerminalCell, def: unknown, inputs?: Record<string, unknown>): string;
  history(cell: TerminalCell): void;
  dirty(cell?: TerminalCell, drawings?: boolean): void;
  saveNow(): Promise<void>;
  on: On<"symbol" | "active", [TerminalCell]> &
    On<"hostpanel", [string]> &
    On<"hostkey", [{ key: string; code: string; shiftKey: boolean }]> &
    On<"hostpointer", []> &
    On<"liquidity", [string | null]> &
    On<"replay", [boolean]> &
    On<"hosttrade", [{ key: string; side: "buy" | "sell"; type: "market" | "limit" | "stop"; price: string | null; stopLoss?: string; takeProfit?: string; suggested?: boolean; /** Only for a ticket already open. */ follow?: boolean }]> &
    On<"theme", ["dark" | "light"]> &
    On<"panels", [TerminalPanels]> &
    On<"bar" | "bars" | "tick", [TerminalCell, ...unknown[]]>;
};

// ---- Attaching -------------------------------------------------------------------------------------

let current: TerminalApp | null = null;
const listeners = new Set<() => void>();
/** Commands given before the terminal had started; run, in order, once it has. */
const queue: ((t: TerminalApp) => void)[] = [];
const MAX_QUEUED = 50;

function notify() {
  listeners.forEach((l) => l());
}

function flush(t: TerminalApp) {
  for (const run of queue.splice(0)) {
    try {
      run(t);
    } catch (e) {
      console.error("terminal command failed", e);
    }
  }
}

/**
 * Follows the terminal in `frame`: it is "attached" once it has started (has a chart), and again
 * after the frame reloads. Returns the function that lets it go (the Chart page unmounting).
 */
export function attachTerminal(frame: HTMLIFrameElement): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = () => {
    if (stopped) return;
    const t = (frame.contentWindow as (Window & { terminal?: TerminalApp }) | null)?.terminal;
    if (!t?.ready || !t.activeCell) {
      timer = setTimeout(poll, 200);
      return;
    }
    current = t;
    flush(t);
    notify();
  };
  const reload = () => {
    clearTimeout(timer);
    if (current) {
      current = null;
      notify();
    }
    poll();
  };
  frame.addEventListener("load", reload);
  poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
    frame.removeEventListener("load", reload);
    current = null;
    notify();
  };
}

/** The terminal on screen, or null (not on the Chart page, or still starting). */
export const currentTerminal = (): TerminalApp | null => current;

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useTerminal(): TerminalApp | null {
  return useSyncExternalStore(subscribe, currentTerminal, () => null);
}

/** Runs `fn` on the terminal now, or as soon as it has started. */
export function withTerminal(fn: (t: TerminalApp) => void) {
  if (current) {
    fn(current);
    return;
  }
  if (queue.length >= MAX_QUEUED) queue.shift();
  queue.push(fn);
}

/** A replay is on the chart: its pair, timeframe and drawings belong to it until it ends. */
export const terminalInReplay = (): boolean => !!current?.replay;

/** A timeframe asked for while the terminal was not there (the assistant opening the Chart page). */
let requestedTf: string | null = null;
export const requestTimeframe = (tf: string) => {
  requestedTf = tf;
};
export const requestedTimeframe = () => requestedTf;
export const clearRequestedTimeframe = () => {
  requestedTf = null;
};

/** The window the terminal runs in (for events and observers that belong to that document). */
export function terminalWindow(t: TerminalApp): (Window & typeof globalThis) | null {
  return (t.activeCell?.el.ownerDocument.defaultView as (Window & typeof globalThis) | null) ?? null;
}

/** The terminal's timeframe on the active chart ("1H", "2H", "15s"…), or null without a terminal. */
export function terminalTimeframe(): string | null {
  return current?.activeCell?.tf ?? null;
}
