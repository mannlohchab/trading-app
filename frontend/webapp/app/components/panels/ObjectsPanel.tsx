// Objects and data window dock panel (TradingView-style): the bar under the cursor (or the last
// bar) with its indicator values, and the drawings on the pair with per-object delete.
import { useEffect, useState } from "react";
import { pairName } from "../../lib/api/market";
import { formatCompact, formatDateTime, formatPct, formatPrice } from "../../lib/format";
import { useTradingStore } from "../../lib/trading-store";
import type { Candle } from "../../lib/types";
import { useActiveChartController } from "../chart/chart-registry";
import type { IndicatorLegend } from "../chart/chart-controller";
import { loadDrawings, onDrawingsSaved } from "../chart/drawing-store";
import { toolDef, type Drawing } from "../chart/drawings";
import { intervalLabel } from "../chart/ChartToolbar";
import { EmptyState } from "../ui/Skeleton";
import { PanelHeader } from "./PanelHeader";

export function ObjectsPanel({ onClose }: { onClose: () => void }) {
  const { symbol, interval, pricePrecision } = useTradingStore();
  const controller = useActiveChartController();
  const [bar, setBar] = useState<Candle | null>(null);
  const [hovering, setHovering] = useState(false);
  const [legend, setLegend] = useState<IndicatorLegend[]>([]);
  const [drawings, setDrawings] = useState<Drawing[]>([]);

  // The bar under the crosshair; the last bar (live) while the cursor is off the chart.
  useEffect(() => {
    if (!controller) return;
    const update = (hovered: Candle | null) => {
      setHovering(hovered !== null);
      const next = hovered ?? controller.lastBar();
      setBar(next);
      setLegend(controller.indicatorLegend(next?.time ?? null));
    };
    update(null);
    const stopCross = controller.onCrosshair(update);
    const stopBars = controller.onBarsChange(() => {
      // Only live updates while not inspecting a past bar.
      setHovering((h) => {
        if (!h) {
          const next = controller.lastBar();
          setBar(next);
          setLegend(controller.indicatorLegend(next?.time ?? null));
        }
        return h;
      });
    });
    return () => {
      stopCross();
      stopBars();
    };
  }, [controller]);

  // Drawings for the pair on screen, re-read whenever any chart saves drawings.
  useEffect(() => {
    const refresh = () => setDrawings(loadDrawings(symbol));
    refresh();
    return onDrawingsSaved(refresh);
  }, [symbol]);

  const change = bar && bar.open > 0 ? ((bar.close - bar.open) / bar.open) * 100 : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader title="Objects & data" onClose={onClose} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <SectionTitle>
          Data window — {pairName(symbol)} · {intervalLabel(interval)}
          {hovering ? "" : " (live)"}
        </SectionTitle>
        {!bar ? (
          <p className="px-3 pb-3 text-label text-ex-muted">No bar on the chart yet.</p>
        ) : (
          <dl className="px-3 pb-2 font-mono text-label">
            <DataRow label="Time" value={formatDateTime(bar.time)} />
            <DataRow label="Open" value={formatPrice(bar.open, pricePrecision)} />
            <DataRow label="High" value={formatPrice(bar.high, pricePrecision)} />
            <DataRow label="Low" value={formatPrice(bar.low, pricePrecision)} />
            <DataRow label="Close" value={formatPrice(bar.close, pricePrecision)} />
            {change !== null && (
              <DataRow label="Change" value={formatPct(change)} tone={change >= 0 ? "up" : "down"} />
            )}
            <DataRow label="Volume" value={formatCompact(bar.volume)} />
            {legend.map((item) => (
              <DataRow
                key={item.def.id}
                label={`${item.def.short} ${item.params}`.trim()}
                value={
                  item.values
                    .map((v) => (v.value === null ? "—" : v.volume ? formatCompact(v.value) : formatPrice(v.value, pricePrecision)))
                    .join("  ") || "—"
                }
                muted={!item.visible}
              />
            ))}
          </dl>
        )}

        <SectionTitle
          action={
            drawings.length > 0 && controller ? (
              <button
                type="button"
                onClick={() => controller.drawings.clear()}
                className="text-micro text-ex-muted hover:text-ex-down"
              >
                Remove all
              </button>
            ) : undefined
          }
        >
          Objects on this chart ({drawings.length})
        </SectionTitle>
        {drawings.length === 0 ? (
          <EmptyState title="No drawings" description="Lines, fibs and notes you draw on this pair are listed here." />
        ) : (
          <ul className="pb-3">
            {drawings.map((d) => (
              <li key={d.id} className="group flex items-center gap-2 px-3 py-1.5 hover:bg-ex-panel-2">
                <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: d.color }} />
                <span className="flex-1 truncate text-label text-ex-text">
                  {toolDef(d.kind).label}
                  {d.text ? ` — ${d.text}` : ""}
                </span>
                <span className="shrink-0 font-mono text-micro text-ex-muted">
                  {d.points[0] ? formatPrice(d.points[0].price, pricePrecision) : ""}
                </span>
                <button
                  type="button"
                  aria-label={`Delete ${toolDef(d.kind).label}`}
                  title="Delete"
                  onClick={() => controller?.drawings.remove(d.id)}
                  disabled={!controller}
                  className="shrink-0 rounded px-1 text-ex-muted opacity-0 hover:text-ex-down focus-visible:opacity-100 group-hover:opacity-100"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between px-3 pb-1 pt-3">
      <h3 className="text-micro font-semibold uppercase tracking-wide text-ex-muted">{children}</h3>
      {action}
    </div>
  );
}

function DataRow({ label, value, tone, muted }: { label: string; value: string; tone?: "up" | "down"; muted?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <dt className={`truncate font-sans ${muted ? "text-ex-muted line-through" : "text-ex-muted"}`}>{label}</dt>
      <dd className={`shrink-0 ${tone === "up" ? "text-ex-up" : tone === "down" ? "text-ex-down" : "text-ex-text"}`}>{value}</dd>
    </div>
  );
}
