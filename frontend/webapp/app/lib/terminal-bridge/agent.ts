// The assistant's hands and eyes on our terminal: its chart changes (indicators, style, drawings)
// and layout commands act on the terminal's charts, and what is on them is read back for its
// context. Registered while the terminal is on screen (routes/chart.tsx).
import { indicatorLabel, registerChartBackend, type ChartBackend, type StyleChange } from "../../components/chart/chart-control";
import { isChartType } from "../../components/chart/chart-controller";
import type { Drawing } from "../../components/chart/drawings";
import { resolveParams } from "../../components/chart/indicators";
import { exchangeOf } from "../api/market";
import type { Interval } from "../types";
import type { TerminalApp, TerminalCell, TerminalDrawing, TerminalIndicatorState } from "./bridge";
import { markLabel } from "./drawings";
import { fromTerminalDrawing, fromTerminalIndicator, fromTerminalTf, sameInputs, toTerminalDrawing, toTerminalIndicator, toTerminalKey, toTerminalTf } from "./convert";

const keyOf = (symbol: string) => toTerminalKey(symbol, exchangeOf(symbol));

// ---- Indicators and style ---------------------------------------------------------------------------

/** The user's indicators on a chart; a replay's own overlays are not theirs. */
const indicatorsOf = (cell: TerminalCell) => cell.getState().indicators.filter((x) => !x.def.startsWith("replay"));

/** A label the assistant's context accepts: letters and spaces, then plain numbers in brackets. */
function labelOf(t: TerminalApp, x: TerminalIndicatorState): string | null {
  const known = fromTerminalIndicator(x.def, x.inputs);
  if (known) return indicatorLabel(known.id, known.params);
  const def = t.indicators.INDICATORS[x.def] as { name?: string } | undefined;
  const name = (def?.name ?? "").replace(/[^A-Za-z]+/g, " ").trim().slice(0, 20).trim();
  return name || null;
}

/**
 * Runs `fn` on the active chart once its saved indicators are on it. While a chart loads they wait
 * for the first candles; a change made before that would miss them or add them twice.
 */
function whenLoaded(t: TerminalApp, fn: (cell: TerminalCell) => void) {
  const cell = t.activeCell;
  if (cell && !cell._pendingIndicators?.length) {
    fn(cell);
    return;
  }
  const off = t.on("symbol", (c) => {
    if (c !== t.activeCell) return;
    off();
    fn(c);
  });
}

/** Colours for a second, third… line of one indicator, so EMA 20 and EMA 50 are told apart. */
const EXTRA_COLORS = ["#ff9800", "#ab47bc", "#26a69a", "#ec407a", "#ffd54f"];
function extraStyle(def: unknown, already: number): Record<string, unknown> {
  const plots = (def as { plots?: { key: string }[] }).plots ?? [];
  if (!already || plots.length !== 1) return {};
  return { [plots[0]!.key]: { color: EXTRA_COLORS[(already - 1) % EXTRA_COLORS.length] } };
}

/**
 * Scrolls the chart when something drawn ends past its right edge (a trade plan reaches into the
 * coming bars). Again after the pair or timeframe it was drawn for has loaded, which resets the view.
 */
function reveal(t: TerminalApp, key: string, until: number) {
  const show = () => {
    const cell = t.activeCell;
    if (!cell || cell.ins?.key !== key || !cell.chart.n) return;
    const { chart } = cell;
    const end = Math.min(chart.timeToIndex(until) + 6, chart.n - 1 + (chart.plotW / chart.view.spacing) * 0.5);
    if (end <= chart.view.end || chart.view.end < chart.n - 1) return;
    chart.view.end = end;
    chart.invalidate();
  };
  show();
  const off = t.on("symbol", show);
  setTimeout(off, 5000);
}

/**
 * Cursors fly in and draw the assistant's new marks (drawings/ai-cursors.js), once the chart shows
 * the pair they were drawn for. Only marks just drawn: ones already on the chart show as they are.
 */
function animate(t: TerminalApp, key: string, drawings: Drawing[]) {
  const marks = drawings.map((d) => ({ id: d.id, label: markLabel(d) }));
  const play = () => {
    const cell = t.activeCell;
    if (!cell || cell.ins?.key !== key || !cell.chart.n) return false;
    cell.drawings.animate?.(marks);
    return true;
  };
  if (play()) return;
  const off = t.on("symbol", () => {
    if (play()) off();
  });
  setTimeout(off, 5000);
}

function restyle(t: TerminalApp, { add, remove, only, chartType }: StyleChange): { applied: string[]; undo(): void } {
  const wanted = add.map(({ id, params }) => ({ ...toTerminalIndicator(id, params), full: toTerminalIndicator(id, resolveParams(id, params ? { params } : undefined)) }));
  const isWanted = (x: TerminalIndicatorState) => wanted.some((w) => w.def === x.def && sameInputs(x.inputs, w.inputs));
  let cancelled = false;
  let revert: (() => void) | null = null;

  whenLoaded(t, (cell) => {
    if (cancelled) return;
    const chart = cell.chart;
    const gone: TerminalIndicatorState[] = [];
    const added: string[] = [];
    const removedDefs = remove.map((id) => toTerminalIndicator(id).def);
    for (const x of indicatorsOf(cell)) {
      if (removedDefs.includes(x.def) || (only && !isWanted(x))) {
        gone.push(x);
        chart.removeIndicator(x.id);
      }
    }
    for (const w of wanted) {
      // One already there with these periods stays; the same indicator with others is another line.
      if (indicatorsOf(cell).some((x) => x.def === w.def && sameInputs(x.inputs, w.inputs))) continue;
      const def = t.indicators.INDICATORS[w.def];
      const already = indicatorsOf(cell).filter((x) => x.def === w.def).length;
      if (def) added.push(chart.addIndicator(def, w.full.inputs, extraStyle(def, already)));
    }
    const before = { type: chart.settings.type, params: chart.settings.typeParams };
    const retyped = !!chartType && chartType !== before.type;
    if (retyped) chart.setType(chartType);
    t.dirty(cell);

    revert = () => {
      // The grid was rebuilt since: these charts are gone.
      if (!t.cells.includes(cell)) return;
      for (const id of added) chart.removeIndicator(id);
      for (const x of gone) t.restoreIndicator(cell, x);
      if (retyped) chart.setType(before.type, before.params);
      t.dirty(cell);
    };
  });

  return {
    applied: [
      ...add.map(({ id, params }) => (params ? `${id}(${params.join(", ")})` : id)),
      ...remove.map((id) => `removed ${id}`),
      ...(chartType ? [`${chartType} chart`] : []),
    ],
    undo: () => {
      cancelled = true;
      revert?.();
    },
  };
}

// ---- The chart, as chart-control drives it -------------------------------------------------------------

export function terminalChart(t: TerminalApp): ChartBackend {
  const store = t.drawingStore;
  const saved = () => t.dirty(t.activeCell ?? undefined, true);
  return {
    // One step in the terminal's own undo (Ctrl+Z) for the whole change.
    begin() {
      if (t.activeCell && !t.activeCell._pendingIndicators?.length) t.history(t.activeCell);
    },
    describe() {
      const cell = t.activeCell;
      if (!cell) return { indicators: [] };
      const type = cell.chart.settings.type;
      return { ...(isChartType(type) ? { style: type } : {}), indicators: indicatorsOf(cell).map((x) => labelOf(t, x)).filter((l) => l !== null) };
    },
    restyle: (change) => restyle(t, change),
    drawings: {
      list: (symbol) => store.forSymbol(keyOf(symbol)).map(fromTerminalDrawing).filter((d): d is Drawing => d !== null),
      count: (symbol) => store.forSymbol(keyOf(symbol)).length,
      add(symbol, drawings) {
        const key = keyOf(symbol);
        for (const d of drawings) store.add(toTerminalDrawing(d, key));
        saved();
        reveal(t, key, Math.max(0, ...drawings.flatMap((d) => d.points.map((p) => p.time / 1000))));
        animate(t, key, drawings);
      },
      remove(symbol, ids) {
        const all = store.forSymbol(keyOf(symbol));
        const gone = ids === "all" ? all : all.filter((d) => ids.includes(d.id));
        for (const d of gone) store.remove(d.id);
        if (gone.length) saved();
        return {
          count: gone.length,
          // The terminal's own records go back, so nothing the app has no form for is lost.
          restore() {
            const back = gone.filter((d) => !store.list.some((x) => x.id === d.id));
            for (const d of back) store.add(d);
            if (back.length) saved();
          },
        };
      },
    },
  };
}

// ---- Layouts --------------------------------------------------------------------------------------------
// The terminal's workspaces are the saved layouts: charts, indicators and drawings under a name.

type Workspace = { id: string; name: string };
const DOCS = "/api/docs/workspace";
const listWorkspaces = (t: TerminalApp) => t.api.get(DOCS) as Promise<Workspace[]>;
const named = (list: Workspace[], name: string) => list.find((w) => w.name.trim().toLowerCase() === name.trim().toLowerCase());

let layoutNames: string[] = [];
async function readLayoutNames(t: TerminalApp) {
  layoutNames = (await listWorkspaces(t).catch(() => [])).map((w) => w.name);
}

const LAYOUT: Record<string, string> = { "1": "a", "2h": "ab", "2v": "a/b", "4": "ab/cd", "6": "abc/def", "8": "abcd/efgh" };

export type LayoutCommand = { grid?: string; charts?: { symbol: string; timeframe?: string }[]; apply?: string; save?: string };

/** Arranges the terminal's charts, opens a saved layout or saves this one. */
export async function applyTerminalLayout(t: TerminalApp, { grid, charts = [], apply, save }: LayoutCommand): Promise<{ missingLayout?: string }> {
  const result: { missingLayout?: string } = {};
  if (apply) {
    const found = named(await listWorkspaces(t), apply);
    if (found) {
      await t.saveNow();
      await t.loadWorkspace(found.id);
    } else result.missingLayout = apply;
  }
  const layout = grid ? LAYOUT[grid] : undefined;
  if (layout && layout !== t.ws?.layout) t.setLayout(layout);
  const loading = charts.slice(0, t.cells.length).map((c, i) => {
    const cell = t.cells[i]!;
    const tf = c.timeframe ? toTerminalTf(c.timeframe as Interval) : cell.tf;
    return cell.setSymbol(keyOf(c.symbol.toUpperCase()), tf).catch((e: unknown) => console.error("chart failed to load", c.symbol, e));
  });
  if (loading.length) {
    await Promise.all(loading);
    t.dirty(t.activeCell ?? undefined);
  }
  if (save) {
    const name = save.trim();
    const data = t.collectWorkspace();
    const found = named(await listWorkspaces(t), name);
    // A copy under that name; the workspace on screen stays the one being edited.
    if (found) await t.api.put(`${DOCS}/${found.id}`, { name: found.name, data });
    else await t.api.post(DOCS, { name, data });
  }
  if (apply || save) await readLayoutNames(t);
  return result;
}

// ---- What is on the terminal ------------------------------------------------------------------------------

const PANEL_LABEL: Record<string, string> = { details: "Symbol details", calendar: "Economic calendar", news: "News", screener: "Screener", script: "Script editor", console: "Logs" };

export function terminalView(t: TerminalApp, symbol: string): { charts: string[]; panels: string[]; layouts: string[]; drawings: { drawing: Drawing | null; raw: TerminalDrawing; tool: string }[] } {
  const bottom = t.activeCell?.el.ownerDocument.getElementById("bottom")?.classList.contains("collapsed") ? null : t.bottomOpen;
  return {
    charts: t.cells.filter((c) => c.ins).map((c) => `${c.ins!.symbol} ${fromTerminalTf(c.tf) ?? c.tf}`),
    panels: [t.rightOpen, bottom].map((id) => (id ? PANEL_LABEL[id] : undefined)).filter((l) => l !== undefined),
    layouts: layoutNames,
    drawings: t.drawingStore.forSymbol(keyOf(symbol)).map((raw) => ({ raw, drawing: fromTerminalDrawing(raw), tool: t.drawingTools[raw.tool]?.name ?? "drawing" })),
  };
}

/** Hands the terminal's charts to the assistant while the terminal is on screen. */
export function connectAssistant(t: TerminalApp): () => void {
  void readLayoutNames(t);
  return registerChartBackend(terminalChart(t));
}
