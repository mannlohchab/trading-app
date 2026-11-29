// The pieces around the chart canvas: the drawing-tool rail on the left, the range / clock / scale
// bar along the bottom, and the bar-close countdown under the last-price label.
import { useEffect, useState, type ReactNode } from "react";
import type { Interval } from "../../lib/types";
import type { ChartController, ScaleMode } from "./chart-controller";
import { intervalMs } from "./period";

// ---- Drawing rail -------------------------------------------------------------------------

export type DrawingTool = "cursor" | "hline";

interface DrawingRailProps {
  tool: DrawingTool;
  onToolChange: (tool: DrawingTool) => void;
  magnet: boolean;
  onToggleMagnet: () => void;
  drawingsVisible: boolean;
  onToggleDrawingsVisible: () => void;
  drawingCount: number;
  onClearDrawings: () => void;
}

export function DrawingRail({
  tool,
  onToolChange,
  magnet,
  onToggleMagnet,
  drawingsVisible,
  onToggleDrawingsVisible,
  drawingCount,
  onClearDrawings,
}: DrawingRailProps) {
  return (
    <div className="flex w-12 shrink-0 flex-col items-center gap-1.5 border-r border-chart-border bg-chart-panel py-2.5">
      <RailBtn label="Crosshair" active={tool === "cursor"} onClick={() => onToolChange("cursor")}>
        <path d="M12 4v16M4 12h16" />
      </RailBtn>
      <RailBtn
        label="Horizontal line (click the chart to place it)"
        active={tool === "hline"}
        onClick={() => onToolChange(tool === "hline" ? "cursor" : "hline")}
      >
        <path d="M3 12h18" />
        <circle cx="12" cy="12" r="2" fill="currentColor" />
      </RailBtn>

      <div className="mt-auto flex flex-col items-center gap-1">
        <RailBtn label={magnet ? "Magnet on" : "Magnet off"} active={magnet} onClick={onToggleMagnet}>
          <path d="M6 4v8a6 6 0 0012 0V4M6 8h4M14 8h4" />
        </RailBtn>
        <RailBtn
          label={drawingsVisible ? "Hide drawings" : "Show drawings"}
          active={!drawingsVisible}
          onClick={onToggleDrawingsVisible}
        >
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
          {!drawingsVisible && <path d="M3 3l18 18" />}
        </RailBtn>
        <RailBtn label="Remove all drawings" disabled={drawingCount === 0} onClick={onClearDrawings}>
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
        </RailBtn>
      </div>
    </div>
  );
}

function RailBtn({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`relative flex size-9 items-center justify-center rounded-md disabled:opacity-30 ${
        active
          ? "bg-chart-hover text-chart-accent before:absolute before:-left-1.5 before:h-6 before:w-0.5 before:rounded-full before:bg-chart-accent"
          : "text-chart-text/80 hover:bg-chart-hover hover:text-chart-text"
      }`}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </button>
  );
}

// ---- Bottom bar ---------------------------------------------------------------------------

const DAY = 86_400_000;

export interface RangePreset {
  id: string;
  interval: Interval;
  /** How much history to show, in ms; "ytd" since 1 January; null for everything loaded. */
  span: number | "ytd" | null;
}

/** Each range picks an interval that fits it in one request (the backend serves up to 1000 bars). */
export const RANGES: RangePreset[] = [
  { id: "1D", interval: "5m", span: DAY },
  { id: "5D", interval: "15m", span: 5 * DAY },
  { id: "1M", interval: "1h", span: 30 * DAY },
  { id: "3M", interval: "4h", span: 91 * DAY },
  { id: "6M", interval: "1d", span: 182 * DAY },
  { id: "YTD", interval: "1d", span: "ytd" },
  { id: "1Y", interval: "1d", span: 365 * DAY },
  { id: "5Y", interval: "1w", span: 5 * 365 * DAY },
  { id: "All", interval: "1w", span: null },
];

export function rangeSpanMs(range: RangePreset): number | null {
  if (range.span !== "ytd") return range.span;
  const now = new Date();
  return now.getTime() - new Date(now.getFullYear(), 0, 1).getTime();
}

interface ChartFooterProps {
  onRange: (range: RangePreset) => void;
  scaleMode: ScaleMode;
  onScaleModeChange: (mode: ScaleMode) => void;
  autoScale: boolean;
  onAutoScale: () => void;
}

export function ChartFooter({ onRange, scaleMode, onScaleModeChange, autoScale, onAutoScale }: ChartFooterProps) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-1 border-t border-chart-border bg-chart-panel px-3 text-body">
      {RANGES.map((range) => (
        <button
          key={range.id}
          type="button"
          onClick={() => onRange(range)}
          className="h-7 min-w-9 rounded-md px-2 font-medium text-chart-text/80 hover:bg-chart-hover hover:text-chart-text"
        >
          {range.id}
        </button>
      ))}

      <div className="ml-auto flex items-center gap-0.5">
        <Clock />
        <div className="mx-1.5 h-4 w-px bg-chart-border" />
        <ScaleBtn active={scaleMode === "percent"} onClick={() => onScaleModeChange(scaleMode === "percent" ? "normal" : "percent")}>
          %
        </ScaleBtn>
        <ScaleBtn active={scaleMode === "log"} onClick={() => onScaleModeChange(scaleMode === "log" ? "normal" : "log")}>
          log
        </ScaleBtn>
        <ScaleBtn active={autoScale} onClick={onAutoScale}>
          auto
        </ScaleBtn>
      </div>
    </div>
  );
}

function ScaleBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`h-7 rounded-md px-2 font-medium hover:bg-chart-hover ${
        active ? "text-chart-accent" : "text-chart-text/80 hover:text-chart-text"
      }`}
    >
      {children}
    </button>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");

function utcOffsetLabel(date: Date): string {
  const minutes = -date.getTimezoneOffset();
  if (minutes === 0) return "UTC";
  const sign = minutes > 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  const m = abs % 60;
  return `UTC${sign}${Math.floor(abs / 60)}${m ? `:${pad(m)}` : ""}`;
}

/** Ticks on its own so the rest of the chart doesn't re-render every second. */
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span className="px-1 font-mono text-body text-chart-text/80" suppressHydrationWarning>
      {pad(now.getHours())}:{pad(now.getMinutes())}:{pad(now.getSeconds())} {utcOffsetLabel(now)}
    </span>
  );
}

// ---- Bar-close countdown ------------------------------------------------------------------

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * Time left in the forming bar, drawn just under the price axis's last-price label. Lightweight
 * Charts can't put two lines in one axis label, so this is an HTML box placed over the axis.
 */
export function BarCountdown({ controller, interval }: { controller: ChartController | null; interval: Interval }) {
  const [state, setState] = useState<{ y: number; width: number; up: boolean; text: string } | null>(null);

  useEffect(() => {
    const span = intervalMs(interval);
    if (!controller || span === null) {
      setState(null);
      return;
    }
    const update = () => {
      const bar = controller.lastBar();
      const label = controller.lastPriceLabel();
      if (!bar || !label) {
        setState(null);
        return;
      }
      setState({ ...label, text: formatRemaining(bar.time + span - Date.now()) });
    };
    update();
    const id = window.setInterval(update, 1000);
    const stopView = controller.onViewChange(update);
    return () => {
      window.clearInterval(id);
      stopView();
    };
  }, [controller, interval]);

  if (!state) return null;
  return (
    <div
      className="pointer-events-none absolute z-10 px-1.5 font-mono text-label leading-[18px] text-white"
      style={{
        top: state.y + 10,
        left: `calc(100% - ${state.width}px)`,
        background: state.up ? "var(--color-chart-up)" : "var(--color-chart-down)",
      }}
    >
      {state.text}
    </div>
  );
}
