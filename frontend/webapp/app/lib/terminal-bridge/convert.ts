// How the web app and our charting terminal (public/terminal) name the same things. Pure, so the
// mappings are unit tested (tests/app/terminal-bridge.test.ts).
import type { Interval } from "../types";

// ---- Pairs ----------------------------------------------------------------------------------------

/** The terminal names exchanges a little differently: our FOREX is its FX. */
export const toTerminalExchange = (exchange: string) => (exchange === "FOREX" ? "FX" : exchange);
export const fromTerminalExchange = (exch: string) => (exch.toUpperCase() === "FX" ? "FOREX" : exch.toUpperCase());

/** "BINANCE:BTCUSDT", "FX:EURUSD": the terminal's instrument key for a pair. */
export const toTerminalKey = (symbol: string, exchange: string) => `${toTerminalExchange(exchange)}:${symbol}`;

// ---- Timeframes -----------------------------------------------------------------------------------
// The app: 1m 5m 15m 30m 1h 4h 1d 1w. The terminal: minutes in lower case, hours, days, weeks and
// months in upper case (1H, 1D, 1W, 1M = one month), plus seconds and any other count (2H, 3m…).

const APP_INTERVALS: Interval[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

export function toTerminalTf(interval: Interval): string {
  const unit = interval.slice(-1);
  return unit === "m" ? interval : interval.slice(0, -1) + unit.toUpperCase();
}

/** The app's interval for a terminal timeframe, or null when the app has no such interval. */
export function fromTerminalTf(tf: string): Interval | null {
  const m = /^(\d+)([smHDWM])$/.exec(tf);
  if (!m) return null;
  const unit = { m: "m", H: "h", D: "d", W: "w" }[m[2] as "m" | "H" | "D" | "W"];
  if (!unit) return null;
  const interval = `${Number(m[1])}${unit}` as Interval;
  return APP_INTERVALS.includes(interval) ? interval : null;
}

// ---- Indicators -----------------------------------------------------------------------------------
// The assistant knows six indicators (components/chart/indicators.ts), each with its periods in
// order. The terminal has its own registry (public/terminal/js/indicators/registry.js) with named inputs.

export type AppIndicatorId = "VOL" | "MA" | "EMA" | "BOLL" | "RSI" | "MACD";

const INDICATOR_DEF: Record<AppIndicatorId, { def: string; inputs: string[] }> = {
  VOL: { def: "vol", inputs: ["maLength"] },
  MA: { def: "sma", inputs: ["length"] },
  EMA: { def: "ema", inputs: ["length"] },
  BOLL: { def: "bb", inputs: ["length", "mult"] },
  RSI: { def: "rsi", inputs: ["length"] },
  MACD: { def: "macd", inputs: ["fast", "slow", "signal"] },
};

/** The terminal indicator (and its inputs) for one of the assistant's. */
export function toTerminalIndicator(id: AppIndicatorId, params?: number[]): { def: string; inputs: Record<string, number> } {
  const spec = INDICATOR_DEF[id];
  const inputs: Record<string, number> = {};
  spec.inputs.forEach((key, i) => {
    const v = params?.[i];
    if (typeof v === "number" && Number.isFinite(v)) inputs[key] = v;
  });
  return { def: spec.def, inputs };
}

/** The assistant's name and periods for a terminal indicator, or null when it is not one of its six. */
export function fromTerminalIndicator(def: string, inputs: Record<string, unknown>): { id: AppIndicatorId; params: number[] } | null {
  const entry = (Object.entries(INDICATOR_DEF) as [AppIndicatorId, (typeof INDICATOR_DEF)[AppIndicatorId]][]).find(([, s]) => s.def === def);
  if (!entry) return null;
  const [id, spec] = entry;
  return { id, params: spec.inputs.map((k) => Number(inputs[k])).filter((v) => Number.isFinite(v)) };
}

/** Same inputs, as far as `want` says (an input it leaves out matches anything). */
export function sameInputs(have: Record<string, unknown>, want: Record<string, number>): boolean {
  return Object.entries(want).every(([k, v]) => Number(have[k]) === v);
}

// ---- Drawings -------------------------------------------------------------------------------------
// The app (and the assistant) store a drawing as { id, kind, points: [{ time (ms), price }], color,
// text }. The terminal as { id, tool, symbol, pts: [{ t (s), p }], style }. Points are in the same
// order except the position box: the app's is [entry, target, stop], the terminal's [entry, stop, target].

export type AppDrawingKind =
  | "trend" | "ray" | "extended" | "arrow" | "hline" | "hray" | "vline" | "channel" | "fib" | "rect" | "brush" | "path" | "long" | "short" | "text" | "callout" | "measure";

export type AppDrawing = { id: string; kind: AppDrawingKind; points: { time: number; price: number }[]; color: string; text?: string };

export type TerminalDrawingData = {
  id: string;
  tool: string;
  symbol: string;
  pts: { t?: number; p?: number; fx?: number; fy?: number }[];
  style: { color: string; text?: string; [key: string]: unknown };
  [key: string]: unknown;
};

const TOOL_OF: Record<AppDrawingKind, string> = {
  trend: "trend", ray: "ray", extended: "extended", arrow: "arrowline", hline: "hline", hray: "hray", vline: "vline",
  channel: "parallel", fib: "fibret", rect: "rect", brush: "brush", path: "path", long: "long", short: "short",
  text: "text", callout: "callout", measure: "datepricerange",
};
const KIND_OF: Record<string, AppDrawingKind> = Object.fromEntries(Object.entries(TOOL_OF).map(([kind, tool]) => [tool, kind as AppDrawingKind]));

/** The terminal's own defaults (drawings/manager.js DEFAULT_STYLE). */
const BASE_STYLE = { width: 2, dash: "solid", fillOpacity: 0.12, extendL: false, extendR: false, fontSize: 14, text: "" };
const isPosition = (kind: string) => kind === "long" || kind === "short";
const swapTail = <T,>(pts: T[]) => (pts.length === 3 ? [pts[0]!, pts[2]!, pts[1]!] : pts);

export function toTerminalDrawing(d: AppDrawing, terminalSymbol: string, now = Date.now()): TerminalDrawingData {
  const pts = d.points.map((p) => ({ t: Math.round(p.time / 1000), p: p.price }));
  return {
    id: d.id,
    tool: TOOL_OF[d.kind],
    symbol: terminalSymbol,
    pts: isPosition(d.kind) ? swapTail(pts) : pts,
    style: { ...BASE_STYLE, color: d.color, fill: d.color, ...(d.text ? { text: d.text } : {}) },
    locked: false,
    hidden: false,
    created: now,
  };
}

/** A terminal drawing as the app sees it, or null for tools and anchored points it has no form for. */
export function fromTerminalDrawing(d: TerminalDrawingData): AppDrawing | null {
  const kind = KIND_OF[d.tool];
  if (!kind || !d.pts.length || d.pts.some((p) => typeof p.t !== "number" || typeof p.p !== "number")) return null;
  const points = d.pts.map((p) => ({ time: p.t! * 1000, price: p.p! }));
  const text = typeof d.style.text === "string" && d.style.text ? d.style.text : undefined;
  return { id: d.id, kind, points: isPosition(kind) ? swapTail(points) : points, color: d.style.color, ...(text ? { text } : {}) };
}
