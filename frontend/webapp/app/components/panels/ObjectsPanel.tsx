// Objects and data window dock panel (TradingView-style) for the chart on the Chart page (our
// terminal): the bar under the cursor (or the last bar) with its indicator values, and the drawings
// on the pair with per-object delete.
import { formatCompact, formatDateTime, formatPct, formatPrice } from "../../lib/format";
import { useTerminal } from "../../lib/terminal-bridge/bridge";
import { clearChartObjects, removeChartObject, useChartInspection } from "../../lib/terminal-bridge/inspector";
import { EmptyState } from "../ui/Skeleton";
import { PanelHeader } from "./PanelHeader";

export function ObjectsPanel({ onClose }: { onClose: () => void }) {
  const t = useTerminal();
  const chart = useChartInspection();
  const dec = chart?.priceDecimals;
  const bar = chart?.bar ?? null;
  const change = bar && bar.open > 0 ? ((bar.close - bar.open) / bar.open) * 100 : null;
  const indicatorText = (v: number | null, overlay: boolean) =>
    v === null ? "—" : Math.abs(v) >= 1e5 ? formatCompact(v) : overlay ? formatPrice(v, dec) : v.toFixed(2);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader title="Objects & data" onClose={onClose} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!chart ? (
          <p className="px-3 py-3 text-label text-ex-muted">The chart is still loading.</p>
        ) : (
          <>
            <SectionTitle>
              Data window — {chart.pair} · {chart.timeframe}
              {chart.hovering ? "" : " (live)"}
            </SectionTitle>
            {!bar ? (
              <p className="px-3 pb-3 text-label text-ex-muted">No bar on the chart yet.</p>
            ) : (
              <dl className="px-3 pb-2 font-mono text-label">
                <DataRow label="Time" value={formatDateTime(bar.time)} />
                <DataRow label="Open" value={formatPrice(bar.open, dec)} />
                <DataRow label="High" value={formatPrice(bar.high, dec)} />
                <DataRow label="Low" value={formatPrice(bar.low, dec)} />
                <DataRow label="Close" value={formatPrice(bar.close, dec)} />
                {change !== null && <DataRow label="Change" value={formatPct(change)} tone={change >= 0 ? "up" : "down"} />}
                <DataRow label="Volume" value={formatCompact(bar.volume)} />
                {chart.indicators.map((item) => (
                  <DataRow
                    key={item.id}
                    label={item.label}
                    value={item.values.map((v) => indicatorText(v.value, item.overlay)).join("  ") || "—"}
                    muted={!item.visible}
                  />
                ))}
              </dl>
            )}

            <SectionTitle
              action={
                chart.objects.length > 0 && t ? (
                  <button type="button" onClick={() => clearChartObjects(t)} className="text-micro text-ex-muted hover:text-ex-down">
                    Remove all
                  </button>
                ) : undefined
              }
            >
              Objects on this chart ({chart.objects.length})
            </SectionTitle>
            {chart.objects.length === 0 ? (
              <EmptyState title="No drawings" description="Lines, fibs and notes drawn on this pair, by you or TradingGurukul AI, are listed here." />
            ) : (
              <ul className="pb-3">
                {chart.objects.map((d) => (
                  <li key={d.id} className={`group flex items-center gap-2 px-3 py-1.5 hover:bg-ex-panel-2 ${d.hidden ? "opacity-50" : ""}`}>
                    <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: d.color }} />
                    <span className="flex-1 truncate text-label text-ex-text">
                      {d.label}
                      {d.text ? ` — ${d.text}` : ""}
                      {d.byAi && <span className="ml-1.5 text-micro text-ex-muted">AI</span>}
                    </span>
                    <span className="shrink-0 font-mono text-micro text-ex-muted">{d.price !== null ? formatPrice(d.price, dec) : ""}</span>
                    <button
                      type="button"
                      aria-label={`Delete ${d.label}`}
                      title="Delete"
                      onClick={() => t && removeChartObject(t, d.id)}
                      disabled={!t}
                      className="shrink-0 rounded px-1 text-ex-muted opacity-0 hover:text-ex-down focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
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
