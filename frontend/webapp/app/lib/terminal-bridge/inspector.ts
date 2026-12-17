// What the Objects & data panel reads from the terminal's active chart: the bar under the cursor
// (the last bar while the cursor is off the chart) with each indicator's values, and the drawings
// on the pair. Re-read whenever any of it changes.
import { useEffect, useState } from "react";
import type { Candle } from "../types";
import { isAiDrawingId } from "./drawings";
import { useTerminal, type TerminalApp, type TerminalCell, type TerminalIndicator } from "./bridge";

export type IndicatorValues = { id: string; label: string; visible: boolean; overlay: boolean; values: { name: string; value: number | null; color?: string }[] };
export type ChartObject = { id: string; label: string; color: string; price: number | null; text?: string; byAi: boolean; hidden: boolean };

export type ChartInspection = {
  pair: string;
  timeframe: string;
  hovering: boolean;
  bar: Candle | null;
  indicators: IndicatorValues[];
  objects: ChartObject[];
  priceDecimals: number;
};

function barAt(cell: TerminalCell, i: number): Candle | null {
  const d = cell.chart.disp;
  if (!d || i < 0 || i >= d.time.length) return null;
  return { time: d.time[i]! * 1000, open: d.open[i]!, high: d.high[i]!, low: d.low[i]!, close: d.close[i]!, volume: d.volume[i]! };
}

function indicatorValues(inst: TerminalIndicator, i: number): IndicatorValues {
  const inputs = (inst.def.inputs ?? []).filter((x) => x.type !== "color" && x.type !== "bool").map((x) => inst.inputs[x.key]).filter((v) => v !== undefined && v !== "");
  const values = (inst.def.plots ?? [])
    .filter((p) => p.type !== "zigzag" && inst.result?.plots?.[p.key])
    .map((p) => {
      const v = inst.result!.plots![p.key]![i - (p.offset ?? 0)];
      return { name: p.title ?? p.key, value: typeof v === "number" && Number.isFinite(v) ? v : null, color: inst.style[p.key]?.color ?? p.color };
    });
  return { id: inst.id, overlay: inst.pane === "main", label: `${inst.def.short ?? inst.def.name}${inputs.length ? ` ${inputs.join(" ")}` : ""}`, visible: inst.visible, values };
}

function inspect(t: TerminalApp, hoverIndex: number | null): ChartInspection | null {
  const cell = t.activeCell;
  if (!cell?.ins) return null;
  const n = cell.chart.n;
  const i = hoverIndex !== null ? Math.max(0, Math.min(n - 1, hoverIndex)) : n - 1;
  const objects = cell.drawings.items.map((d): ChartObject => ({
    id: d.id,
    label: t.drawingTools[d.tool]?.name ?? d.tool,
    color: d.style.color,
    price: d.pts.find((p) => typeof p.p === "number")?.p ?? null,
    ...(d.style.text ? { text: String(d.style.text) } : {}),
    byAi: isAiDrawingId(d.id),
    hidden: !!d.hidden,
  }));
  return {
    pair: cell.ins.display,
    timeframe: cell.tf,
    hovering: hoverIndex !== null,
    bar: n ? barAt(cell, i) : null,
    indicators: [...cell.chart.indicators.values()].filter((x) => !x.def.id.startsWith("replay")).map((x) => indicatorValues(x, i)),
    objects,
    priceDecimals: cell.chart.priceDec,
  };
}

/** The active chart as the Objects & data panel shows it; null while the terminal is not there. */
export function useChartInspection(): ChartInspection | null {
  const t = useTerminal();
  const [state, setState] = useState<ChartInspection | null>(null);

  useEffect(() => {
    if (!t) {
      setState(null);
      return;
    }
    let hover: number | null = null;
    let frame = 0;
    let cellOffs: (() => void)[] = [];
    const win = t.activeCell?.el.ownerDocument.defaultView ?? window;
    const refresh = () => {
      if (frame) return;
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        setState(inspect(t, hover));
      });
    };
    const follow = () => {
      cellOffs.forEach((off) => off());
      hover = null;
      const cell = t.activeCell;
      cellOffs = cell
        ? [
            cell.chart.on("crosshair", (h) => {
              hover = h ? h.i : null;
              refresh();
            }),
            cell.chart.on("change", refresh),
            cell.chart.on("data", refresh),
          ]
        : [];
      refresh();
    };
    follow();
    const offs = [t.on("active", follow), t.on("symbol", follow), t.on("bar", refresh), t.drawingStore.on("change", refresh)];
    return () => {
      offs.forEach((off) => off());
      cellOffs.forEach((off) => off());
      if (frame) win.cancelAnimationFrame(frame);
    };
  }, [t]);

  return state;
}

/** Deletes one drawing from the active chart (one undo step in the terminal). */
export function removeChartObject(t: TerminalApp, id: string) {
  const cell = t.activeCell;
  if (!cell) return;
  t.history(cell);
  t.drawingStore.remove(id);
  t.dirty(cell, true);
}

/** Deletes every drawing on the active chart's pair. */
export function clearChartObjects(t: TerminalApp) {
  const cell = t.activeCell;
  if (!cell) return;
  t.history(cell);
  for (const d of cell.drawings.items) t.drawingStore.remove(d.id);
  t.dirty(cell, true);
}
