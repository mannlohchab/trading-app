// Lets code outside the chart (the AI assistant) change what the chart shows: indicators and their
// periods, chart style, and drawings. The chart on screen registers itself as a backend (our terminal:
// lib/terminal-bridge/agent.ts); a change made while it is still opening waits for it. Every apply
// returns an undo that touches only what the change did, never a drawing the user made.
import { addDrawings, loadDrawings, newDrawingId, replaceDrawings } from "./drawing-store";
import { CHART_TYPE_KEY, INDICATOR_CONFIG_KEY, INDICATORS_KEY, savedChartType, savedIndicatorConfig, savedIndicators } from "./chart-prefs";
import { isChartType, type ChartType } from "./chart-controller";
import type { Drawing } from "./drawings";
import { isIndicatorId, PARAMS, resolveParams, type IndicatorConfig, type IndicatorId } from "./indicators";

export type ChartControlState = { indicators: IndicatorId[]; indicatorConfig: IndicatorConfig; chartType: ChartType };

/** What the mounted chart exposes. */
export type LiveChartControl = {
  get(): ChartControlState;
  set(next: Partial<ChartControlState>): void;
};

let live: LiveChartControl | null = null;

export function registerChartControl(control: LiveChartControl) {
  live = control;
  return () => {
    if (live === control) live = null;
  };
}

function read(): ChartControlState {
  return live?.get() ?? { indicators: savedIndicators(), indicatorConfig: savedIndicatorConfig(), chartType: savedChartType() };
}

function write(next: Partial<ChartControlState>) {
  if (live) {
    live.set(next);
    return;
  }
  if (next.indicators) window.localStorage.setItem(INDICATORS_KEY, JSON.stringify(next.indicators));
  if (next.indicatorConfig) window.localStorage.setItem(INDICATOR_CONFIG_KEY, JSON.stringify(next.indicatorConfig));
  if (next.chartType) window.localStorage.setItem(CHART_TYPE_KEY, next.chartType);
}

// ---- The chart that takes the changes ---------------------------------------------------------------

export type StyleChange = {
  add: { id: IndicatorId; params?: number[] }[];
  remove: IndicatorId[];
  /** Keep only the indicators in `add`. */
  only: boolean;
  chartType?: ChartType;
};

export type ChartBackend = {
  /** Called once before a change (and before its undo), e.g. to record the chart's own undo step. */
  begin?(): void;
  /** Style (left out when the assistant has no name for it) and indicator labels now. */
  describe(): { style?: ChartType; indicators: string[] };
  restyle(change: StyleChange): { applied: string[]; undo(): void };
  drawings: {
    /** The pair's drawings the app has a form for. */
    list(symbol: string): Drawing[];
    /** All of the pair's drawings, also those `list` leaves out. */
    count(symbol: string): number;
    add(symbol: string, drawings: Drawing[]): void;
    remove(symbol: string, ids: string[] | "all"): { count: number; restore(): void };
  };
  /** Drawings made before the AI's carried tagged ids may be here: tell them by colour. */
  untaggedMarks?: boolean;
};

let backend: ChartBackend | null = null;
/** Changes made while no chart was on screen; applied in order when one is. */
const waiting: ((b: ChartBackend) => void)[] = [];
const MAX_WAITING = 20;

export function registerChartBackend(next: ChartBackend) {
  backend = next;
  for (const run of waiting.splice(0)) {
    try {
      run(next);
    } catch (e) {
      console.error("chart change failed", e);
    }
  }
  return () => {
    if (backend === next) backend = null;
  };
}

/** The React chart, and what it left in this browser's storage. */
const storageBackend: ChartBackend = {
  untaggedMarks: true,
  describe() {
    const state = read();
    return { style: state.chartType, indicators: state.indicators.filter(isIndicatorId).map((id) => indicatorLabel(id, resolveParams(id, state.indicatorConfig[id]))) };
  },
  restyle({ add, remove, only, chartType }) {
    const before = read();
    const applied: string[] = [];
    let indicators = only ? [] : before.indicators.filter((id) => !remove.includes(id));
    const indicatorConfig: IndicatorConfig = { ...before.indicatorConfig };
    for (const { id, params } of add) {
      if (!indicators.includes(id)) indicators = [...indicators, id];
      if (params) indicatorConfig[id] = { ...indicatorConfig[id], params };
      applied.push(params ? `${id}(${params.join(", ")})` : id);
    }
    for (const id of remove) applied.push(`removed ${id}`);
    const restyled = !!chartType && chartType !== before.chartType;
    if (restyled) applied.push(`${chartType} chart`);
    write({ indicators, indicatorConfig, ...(restyled ? { chartType } : {}) });
    return { applied, undo: () => write(before) };
  },
  drawings: {
    list: loadDrawings,
    count: (symbol) => loadDrawings(symbol).length,
    add: addDrawings,
    remove(symbol, ids) {
      const all = loadDrawings(symbol);
      const gone = ids === "all" ? all : all.filter((d) => ids.includes(d.id));
      if (gone.length) replaceDrawings(symbol, all.filter((d) => !gone.includes(d)));
      return {
        count: gone.length,
        restore() {
          const now = loadDrawings(symbol);
          const back = gone.filter((d) => !now.some((x) => x.id === d.id));
          if (back.length) replaceDrawings(symbol, [...now, ...back]);
        },
      };
    },
  },
};

const onScreen = (): ChartBackend | null => backend ?? (live ? storageBackend : null);

// ---- What is on it ----------------------------------------------------------------------------------

const INDICATOR_LABEL: Record<IndicatorId, string> = { VOL: "Volume", MA: "MA", EMA: "EMA", BOLL: "Bollinger", RSI: "RSI", MACD: "MACD" };

/** How the AI is told about an indicator: "EMA(20)", "Bollinger(20, 2)", "Volume". */
export function indicatorLabel(id: IndicatorId, params: number[]): string {
  return id === "VOL" || !params.length ? INDICATOR_LABEL[id] : `${INDICATOR_LABEL[id]}(${params.join(", ")})`;
}

/**
 * What is on the main chart right now, for the AI's context: its style, indicators with their
 * periods, and how many drawings the user and the AI have made on `symbol`.
 */
export function chartSnapshot(symbol: string): { style?: ChartType; indicators: string[]; drawings: number; aiDrawings: number } {
  const b = onScreen() ?? storageBackend;
  const { style, indicators } = b.describe();
  const ai = b.drawings.list(symbol).filter((d) => markOn(b, d) !== null).length;
  return { ...(style ? { style } : {}), indicators: indicators.slice(0, 10), drawings: Math.min(1000, b.drawings.count(symbol) - ai), aiDrawings: Math.min(1000, ai) };
}

export type IndicatorRequest = { id: string; params?: number[] };

// ---- Which drawings the AI made -------------------------------------------------------------------
// The AI's drawings carry ids "ai-<mark>-…" so they can be erased later, all of them or one kind.

export type MarkTag = "support_resistance" | "trendline" | "level" | "note" | "range" | "fib" | "position" | "drawing";
const TAG_CODE: Record<MarkTag, string> = { support_resistance: "sr", trendline: "tl", level: "lv", note: "nt", range: "rg", fib: "fb", position: "ps", drawing: "dr" };
const CODE_TAG: Record<string, MarkTag> = { sr: "support_resistance", tl: "trendline", lv: "level", nt: "note", rg: "range", fb: "fib", ps: "position", dr: "drawing" };

export const aiDrawingId = (tag?: MarkTag) => `ai-${tag ? TAG_CODE[tag] : "x"}-${newDrawingId()}`;

/** Drawn by the AI before its drawings were tagged: colours the AI uses and the drawing palette never offers. */
const LEGACY_AI_COLORS = new Set(["#30d158", "#ff453a", "#22d3ee", "#bf5af2"]);
const LEGACY_AI_KINDS = new Set(["hline", "ray", "text"]);

/** The kind of AI mark a drawing is, or null when the user drew it. */
export function aiMarkOf(d: Drawing): MarkTag | "other" | null {
  if (d.id.startsWith("ai-")) return CODE_TAG[d.id.split("-")[1] ?? ""] ?? "other";
  if (!LEGACY_AI_KINDS.has(d.kind) || !LEGACY_AI_COLORS.has(d.color.toLowerCase())) return null;
  if (d.kind === "ray") return "trendline";
  if (d.kind === "text") return "note";
  return d.color.toLowerCase() === "#22d3ee" ? "level" : "support_resistance";
}

/** The AI's mark on this chart; by id alone where its drawings were always tagged. */
const markOn = (b: ChartBackend, d: Drawing) => (b.untaggedMarks || d.id.startsWith("ai-") ? aiMarkOf(d) : null);

export type DrawingRemoval = { scope: "ai" | "all"; marks?: string[] };

/** Whether a removal erases the active-tracking range (all of the AI's drawings, or that kind). */
export function removesRange(removal: DrawingRemoval): boolean {
  return removal.scope === "all" || !removal.marks?.length || removal.marks.includes("range");
}

function removes(b: ChartBackend, d: Drawing, removal: DrawingRemoval): boolean {
  const mark = markOn(b, d);
  if (!mark) return false;
  return !removal.marks?.length || removal.marks.includes(mark);
}

export type ChartChange = {
  symbol: string;
  indicators?: { add?: IndicatorRequest[]; remove?: string[]; only?: boolean };
  chartType?: string;
  /** Erased first, so "replace the levels" clears the old ones before drawing the new. */
  removeDrawings?: DrawingRemoval;
  drawings?: Drawing[];
};

/** Keeps each parameter inside the indicator's allowed range; drops extras. */
function clampParams(id: IndicatorId, params: number[] | undefined): number[] | undefined {
  if (!params?.length) return undefined;
  const defs = PARAMS[id];
  const out = defs.map((def, i) => {
    const v = Number(params[i]);
    if (!Number.isFinite(v)) return def.default;
    return Math.min(def.max, Math.max(def.min, def.step >= 1 ? Math.round(v) : v));
  });
  return out;
}

/** Only replace tagged AI levels and zones whose right edge moved. */
export function sameStart(a: Drawing, b: Drawing) {
  if (!a.id.startsWith("ai-") || !b.id.startsWith("ai-") || a.kind !== b.kind || a.color !== b.color) return false;
  const tag = aiMarkOf(a);
  if (tag !== aiMarkOf(b) || !a.points[0] || !b.points[0]) return false;
  if (a.points[0].time !== b.points[0].time || a.points[0].price !== b.points[0].price) return false;
  if (a.kind === "text") return (tag === "level" || tag === "drawing") && !!a.text && a.text === b.text;
  if (!a.points[1] || !b.points[1] || a.points[1].price !== b.points[1].price) return false;
  if (a.kind === "rect") return tag === "support_resistance";
  return a.kind === "trend" && a.points[0].price === a.points[1].price &&
    (tag === "level" || (tag === "drawing" && a.points[1].time === b.points[1].time));
}

export type AppliedChange = {
  undo: () => void;
  applied: string[];
  removed: number;
  /** No chart is on screen yet: the change is made when it opens (undo before that cancels it). */
  waiting?: boolean;
};

/** Applies a change to the chart and returns a function that takes it back. */
export function applyChartChange(change: ChartChange): AppliedChange {
  const b = onScreen();
  if (b) return applyTo(b, change);
  let done: AppliedChange | null = null;
  let cancelled = false;
  if (waiting.length >= MAX_WAITING) waiting.shift();
  waiting.push((chart) => {
    if (!cancelled) done = applyTo(chart, change);
  });
  return {
    applied: [],
    removed: 0,
    waiting: true,
    undo: () => {
      cancelled = true;
      done?.undo();
    },
  };
}

function applyTo(b: ChartBackend, change: ChartChange): AppliedChange {
  const { symbol, removeDrawings: removal } = change;
  const applied: string[] = [];
  b.begin?.();

  let restyled: { undo(): void } | null = null;
  const chartType = isChartType(change.chartType) ? change.chartType : undefined;
  if (change.indicators || chartType) {
    const { add = [], remove = [], only = false } = change.indicators ?? {};
    const result = b.restyle({
      add: add.filter((r): r is { id: IndicatorId; params?: number[] } => isIndicatorId(r.id)).map((r) => ({ id: r.id, params: clampParams(r.id, r.params) })),
      remove: remove.filter(isIndicatorId),
      only,
      chartType,
    });
    applied.push(...result.applied);
    restyled = result;
  }

  let erased = { count: 0, restore: () => {} };
  if (removal) {
    erased = b.drawings.remove(symbol, removal.scope === "all" ? "all" : b.drawings.list(symbol).filter((d) => removes(b, d, removal)).map((d) => d.id));
    applied.push(erased.count ? `erased ${erased.count} drawing${erased.count === 1 ? "" : "s"}` : "nothing to erase");
  }

  // A line already on the chart at the same price (the AI re-marking a level) is not drawn twice.
  const present = b.drawings.list(symbol);
  const sameLine = (x: Drawing, y: Drawing) =>
    x.kind === "hline" && y.kind === "hline" && Math.abs(x.points[0]!.price - y.points[0]!.price) <= Math.abs(x.points[0]!.price) * 1e-9;
  const added = (change.drawings ?? []).filter((d) => !present.some((p) => sameLine(d, p)));
  // The same mark drawn again (yesterday's high, now reaching a newer candle) replaces the old one.
  const stale = present.filter((p) => markOn(b, p) !== null && added.some((d) => sameStart(d, p)));
  const replaced = stale.length ? b.drawings.remove(symbol, stale.map((d) => d.id)) : null;
  if (added.length) {
    b.drawings.add(symbol, added);
    applied.push(`${added.length} drawing${added.length === 1 ? "" : "s"}`);
  }

  return {
    applied,
    removed: erased.count,
    undo: () => {
      b.begin?.();
      restyled?.undo();
      // By id, so anything the user drew or changed since stays as it is.
      if (added.length) b.drawings.remove(symbol, added.map((d) => d.id));
      replaced?.restore();
      erased.restore();
    },
  };
}
