// Lets code outside the chart (the AI assistant) change what the main chart shows: indicators and
// their periods, chart style, and drawings. When the chart is mounted the change is live; when it
// isn't (the AI acts from another page and the chart page is still loading) the change is written
// to the same saved preferences the chart reads when it mounts. Every apply returns an undo.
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

/** How the AI is told about an indicator: "EMA(20)", "Bollinger(20, 2)", "Volume". */
const INDICATOR_LABEL: Record<IndicatorId, string> = { VOL: "Volume", MA: "MA", EMA: "EMA", BOLL: "Bollinger", RSI: "RSI", MACD: "MACD" };

/**
 * What is on the main chart right now, for the AI's context: its style, indicators with their
 * periods, and how many drawings the user and the AI have made on `symbol`.
 */
export function chartSnapshot(symbol: string): { style: ChartType; indicators: string[]; drawings: number; aiDrawings: number } {
  const state = read();
  const indicators = state.indicators.filter(isIndicatorId).map((id) => {
    const params = resolveParams(id, state.indicatorConfig[id]);
    return id === "VOL" || !params.length ? INDICATOR_LABEL[id] : `${INDICATOR_LABEL[id]}(${params.join(", ")})`;
  });
  const drawings = loadDrawings(symbol);
  const ai = drawings.filter((d) => aiMarkOf(d) !== null).length;
  return { style: state.chartType, indicators: indicators.slice(0, 10), drawings: Math.min(1000, drawings.length - ai), aiDrawings: Math.min(1000, ai) };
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

export type DrawingRemoval = { scope: "ai" | "all"; marks?: string[] };

/** Whether a removal erases the active-tracking range (all of the AI's drawings, or that kind). */
export function removesRange(removal: DrawingRemoval): boolean {
  return removal.scope === "all" || !removal.marks?.length || removal.marks.includes("range");
}

function removes(d: Drawing, removal: DrawingRemoval): boolean {
  if (removal.scope === "all") return true;
  const mark = aiMarkOf(d);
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

/** Applies a change to the chart and returns a function that restores the previous state. */
export function applyChartChange(change: ChartChange): { undo: () => void; applied: string[]; removed: number } {
  const before = read();
  const drawingsBefore = loadDrawings(change.symbol);
  const applied: string[] = [];
  const next: Partial<ChartControlState> = {};

  if (change.indicators) {
    const add = (change.indicators.add ?? []).filter((r): r is { id: IndicatorId; params?: number[] } => isIndicatorId(r.id));
    const remove = new Set((change.indicators.remove ?? []).filter(isIndicatorId));
    let list = change.indicators.only ? [] : before.indicators.filter((id) => !remove.has(id));
    const config: IndicatorConfig = { ...before.indicatorConfig };
    for (const r of add) {
      if (!list.includes(r.id)) list = [...list, r.id];
      const params = clampParams(r.id, r.params);
      if (params) config[r.id] = { ...config[r.id], params };
      applied.push(params ? `${r.id}(${params.join(", ")})` : r.id);
    }
    for (const id of remove) applied.push(`removed ${id}`);
    next.indicators = list;
    next.indicatorConfig = config;
  }
  if (change.chartType && isChartType(change.chartType) && change.chartType !== before.chartType) {
    next.chartType = change.chartType;
    applied.push(`${change.chartType} chart`);
  }
  if (Object.keys(next).length) write(next);

  let removed = 0;
  if (change.removeDrawings) {
    const removal = change.removeDrawings;
    const keep = drawingsBefore.filter((d) => !removes(d, removal));
    removed = drawingsBefore.length - keep.length;
    if (removed) replaceDrawings(change.symbol, keep);
    applied.push(removed ? `erased ${removed} drawing${removed === 1 ? "" : "s"}` : "nothing to erase");
  }

  // A line already on the chart at the same price (the AI re-marking a level) is not drawn twice.
  const present = loadDrawings(change.symbol);
  const sameLine = (a: Drawing, b: Drawing) =>
    a.kind === "hline" && b.kind === "hline" && Math.abs(a.points[0]!.price - b.points[0]!.price) <= Math.abs(a.points[0]!.price) * 1e-9;
  const added = (change.drawings ?? []).filter((d) => !present.some((p) => sameLine(d, p)));
  if (added.length) {
    addDrawings(change.symbol, added);
    applied.push(`${added.length} drawing${added.length === 1 ? "" : "s"}`);
  }

  return {
    applied,
    removed,
    undo: () => {
      write({ indicators: before.indicators, indicatorConfig: before.indicatorConfig, chartType: before.chartType });
      // Back to exactly the drawings that were there: erased ones return, added ones go.
      if (added.length || removed) replaceDrawings(change.symbol, drawingsBefore);
    },
  };
}
