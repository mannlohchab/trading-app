// The pieces around the chart canvas: the drawing-tool rail on the left, the range / clock / scale
// bar along the bottom, and the bar-close countdown under the last-price label.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Interval } from "../../lib/types";
import type { ChartController, ScaleMode } from "./chart-controller";
import {
  DRAWING_COLORS,
  DRAWING_TOOLS,
  TOOL_GROUPS,
  toolDef,
  type Drawing,
  type DrawingKind,
  type ToolGroupId,
} from "./drawings";
import { intervalMs } from "./period";

// ---- Drawing rail -------------------------------------------------------------------------

const TOOL_ICONS: Record<DrawingKind, ReactNode> = {
  trend: (
    <>
      <path d="M6.3 17.7 17.7 6.3" />
      <circle cx="5" cy="19" r="1.8" />
      <circle cx="19" cy="5" r="1.8" />
    </>
  ),
  ray: (
    <>
      <path d="M6.3 17.7 21 3" />
      <circle cx="5" cy="19" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
    </>
  ),
  extended: (
    <>
      <path d="M3 21 21 3" />
      <circle cx="9" cy="15" r="1.8" />
      <circle cx="15" cy="9" r="1.8" />
    </>
  ),
  arrow: <path d="M5 19 19 5M11 5h8v8" />,
  hline: (
    <>
      <path d="M3 12h18" />
      <circle cx="12" cy="12" r="1.8" />
    </>
  ),
  hray: (
    <>
      <path d="M7 12h14" />
      <circle cx="5" cy="12" r="1.8" />
    </>
  ),
  vline: (
    <>
      <path d="M12 3v18" />
      <circle cx="12" cy="12" r="1.8" />
    </>
  ),
  fib: <path d="M3 5h18M3 9.5h18M3 14h18M3 19h18M6 19 18 5" />,
  channel: <path d="M3 14 14 3M10 21 21 10M6.5 17.5 17.5 6.5" />,
  rect: <rect x="4" y="6" width="16" height="12" rx="1" />,
  measure: <path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" />,
};

interface DrawingRailProps {
  tool: DrawingKind | null;
  onToolChange: (tool: DrawingKind | null) => void;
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
  // Each group's button shows (and starts) the tool last picked from it.
  const [lastUsed, setLastUsed] = useState<Record<ToolGroupId, DrawingKind>>({
    lines: "trend",
    fib: "fib",
    shapes: "rect",
    measure: "measure",
  });
  const [openGroup, setOpenGroup] = useState<ToolGroupId | null>(null);
  const railRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!tool) return;
    const group = toolDef(tool).group;
    setLastUsed((current) => (current[group] === tool ? current : { ...current, [group]: tool }));
  }, [tool]);

  useEffect(() => {
    if (!openGroup) return;
    const onDown = (e: PointerEvent) => {
      if (!railRef.current?.contains(e.target as Node)) setOpenGroup(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenGroup(null);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openGroup]);

  return (
    <div
      ref={railRef}
      className="relative z-20 flex w-12 shrink-0 flex-col items-center gap-1.5 border-r border-chart-border bg-chart-panel py-2.5"
    >
      <RailBtn label="Crosshair" active={tool === null} onClick={() => onToolChange(null)}>
        <path d="M12 4v16M4 12h16" />
      </RailBtn>

      {TOOL_GROUPS.map((group) => {
        const current = tool && toolDef(tool).group === group.id ? tool : lastUsed[group.id];
        const active = tool !== null && toolDef(tool).group === group.id;
        const tools = DRAWING_TOOLS.filter((t) => t.group === group.id);
        return (
          <div key={group.id} className="group/tool relative">
            <RailBtn
              label={toolDef(current).label}
              active={active}
              onClick={() => {
                setOpenGroup(null);
                onToolChange(active ? null : current);
              }}
            >
              {TOOL_ICONS[current]}
            </RailBtn>
            {tools.length > 1 && (
              <button
                type="button"
                aria-label={`More ${group.label.toLowerCase()}`}
                title={group.label}
                onClick={() => setOpenGroup((g) => (g === group.id ? null : group.id))}
                className={`absolute -right-1 bottom-0 flex h-4 w-3 items-center justify-center rounded-sm text-chart-muted hover:bg-chart-hover hover:text-chart-text ${
                  openGroup === group.id ? "opacity-100" : "opacity-60 group-hover/tool:opacity-100"
                }`}
              >
                <svg width="6" height="6" viewBox="0 0 6 6" fill="currentColor" aria-hidden>
                  <path d="M1 0l4 3-4 3z" />
                </svg>
              </button>
            )}
            {openGroup === group.id && (
              <div className="absolute left-full top-0 z-30 ml-2 w-56 overflow-hidden rounded-md border border-chart-border bg-chart-panel py-1 shadow-xl shadow-black/50">
                <div className="px-3 pb-1 pt-1.5 text-micro font-semibold uppercase tracking-wide text-chart-muted">
                  {group.label}
                </div>
                {tools.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setOpenGroup(null);
                      onToolChange(t.id);
                    }}
                    className={`flex w-full items-center gap-3 px-3 py-2 text-left text-body ${
                      tool === t.id ? "bg-chart-hover text-chart-accent" : "text-chart-text hover:bg-chart-hover"
                    }`}
                  >
                    <ToolIcon>{TOOL_ICONS[t.id]}</ToolIcon>
                    {t.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}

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

function ToolIcon({ children }: { children: ReactNode }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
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
      <ToolIcon>{children}</ToolIcon>
    </button>
  );
}

// ---- Selected drawing toolbar --------------------------------------------------------------

export function DrawingToolbar({
  drawing,
  onColor,
  onDelete,
}: {
  drawing: Drawing;
  onColor: (color: string) => void;
  onDelete: () => void;
}) {
  return (
    <div className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-1 rounded-md border border-chart-border bg-chart-panel px-2 py-1.5 shadow-xl shadow-black/40">
      <span className="flex items-center gap-1.5 pr-2 text-body text-chart-text">
        <ToolIcon>{TOOL_ICONS[drawing.kind]}</ToolIcon>
        {toolDef(drawing.kind).label}
      </span>
      <div className="mx-1 h-5 w-px bg-chart-border" />
      {DRAWING_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          title="Colour"
          aria-label={`Colour ${color}`}
          aria-pressed={drawing.color === color}
          onClick={() => onColor(color)}
          className={`size-5 rounded-full border-2 ${drawing.color === color ? "border-white" : "border-transparent hover:border-white/40"}`}
          style={{ background: color }}
        />
      ))}
      <div className="mx-1 h-5 w-px bg-chart-border" />
      <button
        type="button"
        title="Delete (Del)"
        aria-label="Delete drawing"
        onClick={onDelete}
        className="flex size-7 items-center justify-center rounded-md text-chart-text/80 hover:bg-chart-hover hover:text-chart-down"
      >
        <ToolIcon>
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
        </ToolIcon>
      </button>
    </div>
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
