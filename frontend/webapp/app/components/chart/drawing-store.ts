// Chart drawings saved per pair in this browser, and a way for other panels (the AI assistant) to
// add drawings: the chart takes them live when it shows that pair, otherwise they are saved for it.
import { CHART_THEME } from "./chart-theme";
import { DRAWING_COLORS, isDrawing, type Drawing } from "./drawings";

const drawingsKey = (symbol: string) => `terminal.drawings.${symbol}`;
/** Horizontal lines saved (as bare prices) before the other drawing tools existed. */
const legacyLinesKey = (symbol: string) => `terminal.hlines.${symbol}`;

function readJson(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

export function loadDrawings(symbol: string): Drawing[] {
  const saved = readJson(drawingsKey(symbol));
  if (Array.isArray(saved)) return saved.filter(isDrawing);
  const legacy = readJson(legacyLinesKey(symbol));
  if (!Array.isArray(legacy)) return [];
  return legacy
    .filter((price): price is number => typeof price === "number" && price > 0)
    .map((price, i) => ({
      id: `legacy-${i}`,
      kind: "hline" as const,
      points: [{ time: Date.now(), price }],
      color: DRAWING_COLORS[0],
    }));
}

const saveListeners = new Set<() => void>();

export function saveDrawings(symbol: string, drawings: Drawing[]) {
  window.localStorage.setItem(drawingsKey(symbol), JSON.stringify(drawings));
  saveListeners.forEach((l) => l());
}

/** Fires whenever any pair's drawings are saved (the objects panel re-reads its list). */
export function onDrawingsSaved(listener: () => void) {
  saveListeners.add(listener);
  return () => {
    saveListeners.delete(listener);
  };
}

export const newDrawingId = () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The mounted chart: returns true when it showed the drawings itself (it is on that pair). */
type LiveChart = (symbol: string, drawings: Drawing[]) => boolean;
let liveChart: LiveChart | null = null;

export function registerLiveChart(chart: LiveChart) {
  liveChart = chart;
  return () => {
    if (liveChart === chart) liveChart = null;
  };
}

/** Adds drawings to a pair's chart, live if it is showing, otherwise to its saved drawings. */
export function addDrawings(symbol: string, drawings: Drawing[]) {
  if (liveChart?.(symbol, drawings)) return;
  saveDrawings(symbol, [...loadDrawings(symbol), ...drawings]);
}

/** The mounted chart replacing its whole drawing list: true when it is on that pair. */
type LiveReplace = (symbol: string, drawings: Drawing[]) => boolean;
let liveReplace: LiveReplace | null = null;

export function registerLiveChartReplace(replace: LiveReplace) {
  liveReplace = replace;
  return () => {
    if (liveReplace === replace) liveReplace = null;
  };
}

/** Replaces a pair's drawings (used to undo the AI's drawings), live if the chart shows that pair. */
export function replaceDrawings(symbol: string, drawings: Drawing[]) {
  if (liveReplace?.(symbol, drawings)) return;
  saveDrawings(symbol, drawings);
}

/** A text label at a point. */
export function textDrawing(time: number, price: number, text: string, color: string): Drawing {
  return { id: newDrawingId(), kind: "text", points: [{ time, price }], color, text };
}

/** Support (green) and resistance (red) lines across the chart. */
export function levelDrawings(levels: { price: number; kind: "support" | "resistance" }[]): Drawing[] {
  return levels
    .filter((l) => Number.isFinite(l.price) && l.price > 0)
    .map((l) => ({
      id: newDrawingId(),
      kind: "hline" as const,
      points: [{ time: Date.now(), price: l.price }],
      color: l.kind === "support" ? CHART_THEME.up : CHART_THEME.down,
    }));
}
