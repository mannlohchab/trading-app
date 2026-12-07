// The pieces around the chart canvas: the drawing-tool rail on the left, the range / clock / scale
// bar along the bottom, and the bar-close countdown under the last-price label.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Interval } from "../../lib/types";
import type { ChartController, ScaleMode } from "./chart-controller";
import {
  DRAWING_COLORS,
  DRAWING_TOOLS,
  FIXED_COLOR,
  TOOL_GROUPS,
  toolDef,
  type Drawing,
  type DrawingKind,
  type ToolGroupId,
} from "./drawings";
import { intervalMs } from "./period";
import { displayKeys } from "../../lib/shortcuts";
import { useDismiss } from "../ui/dismiss";
import { Caret, Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuTitle } from "../ui/Menu";
import { Separator } from "../ui/Separator";
import { useTooltip } from "../ui/Tooltip";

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
  brush: <path d="M4 19c2.5 0 3.5-1.5 3.5-3.5S9 12 11 12s3 1.5 5-1 2.5-5 4-6" />,
  path: (
    <>
      <path d="M4 18 9 8l6 7 5-9" />
      <circle cx="4" cy="18" r="1.5" />
      <circle cx="9" cy="8" r="1.5" />
      <circle cx="15" cy="15" r="1.5" />
      <circle cx="20" cy="6" r="1.5" />
    </>
  ),
  long: (
    <>
      <rect x="4" y="4" width="16" height="9" rx="1" />
      <path d="M4 13h16M4 13v6h16v-6M12 10V6M10 8l2-2 2 2" />
    </>
  ),
  short: (
    <>
      <rect x="4" y="11" width="16" height="9" rx="1" />
      <path d="M4 11h16M4 11V5h16v6M12 14v4M10 16l2 2 2-2" />
    </>
  ),
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  callout: <path d="M4 5h16v10h-9l-4 4v-4H4z" />,
  measure: <path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" />,
};

/** Hotkeys for the most used tools, as in TradingView. Registered in TradingChart. */
export const TOOL_SHORTCUTS: Partial<Record<DrawingKind, string>> = {
  trend: "Alt+T",
  hline: "Alt+H",
  hray: "Alt+J",
  vline: "Alt+V",
  fib: "Alt+F",
};

const RAIL_KEY = "terminal.railTools";
const DEFAULT_LAST_USED: Record<ToolGroupId, DrawingKind> = {
  lines: "trend",
  fib: "fib",
  positions: "long",
  shapes: "rect",
  annotation: "text",
  measure: "measure",
};

function savedLastUsed(): Record<ToolGroupId, DrawingKind> {
  try {
    const saved = JSON.parse(window.localStorage.getItem(RAIL_KEY) ?? "null") as Record<string, unknown> | null;
    const out = { ...DEFAULT_LAST_USED };
    for (const group of TOOL_GROUPS) {
      const kind = saved?.[group.id];
      if (DRAWING_TOOLS.some((t) => t.id === kind && t.group === group.id)) out[group.id] = kind as DrawingKind;
    }
    return out;
  } catch {
    return DEFAULT_LAST_USED;
  }
}

interface DrawingRailProps {
  tool: DrawingKind | null;
  onToolChange: (tool: DrawingKind | null) => void;
  magnet: boolean;
  onToggleMagnet: () => void;
  drawingsVisible: boolean;
  onToggleDrawingsVisible: () => void;
  drawingCount: number;
  onClearDrawings: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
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
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}: DrawingRailProps) {
  // Each group's button shows (and starts) the tool last picked from it, remembered across visits.
  const [lastUsed, setLastUsed] = useState<Record<ToolGroupId, DrawingKind>>(savedLastUsed);
  const [openGroup, setOpenGroup] = useState<ToolGroupId | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  useDismiss(openGroup !== null, () => setOpenGroup(null), [railRef]);

  useEffect(() => {
    if (!tool) return;
    const group = toolDef(tool).group;
    setLastUsed((current) => {
      if (current[group] === tool) return current;
      const next = { ...current, [group]: tool };
      window.localStorage.setItem(RAIL_KEY, JSON.stringify(next));
      return next;
    });
  }, [tool]);

  return (
    <div
      ref={railRef}
      role="toolbar"
      aria-label="Drawing tools"
      aria-orientation="vertical"
      className="relative z-(--z-raised) flex w-11 shrink-0 flex-col items-center gap-0.5 overflow-visible border-r border-ex-border bg-ex-panel py-1.5"
    >
      <RailBtn label="Crosshair" shortcut="Esc" active={tool === null} onClick={() => onToolChange(null)}>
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
              shortcut={TOOL_SHORTCUTS[current]}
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
                aria-label={`${group.label}: more tools`}
                aria-haspopup="menu"
                aria-expanded={openGroup === group.id}
                onClick={() => setOpenGroup((g) => (g === group.id ? null : group.id))}
                className={`absolute -right-1 bottom-0 flex h-4 w-3 items-center justify-center rounded-sm text-ex-muted hover:bg-ex-hover hover:text-ex-text pointer-coarse:opacity-100 ${
                  openGroup === group.id ? "opacity-100" : "opacity-60 group-hover/tool:opacity-100"
                }`}
              >
                <svg width="6" height="6" viewBox="0 0 6 6" fill="currentColor" aria-hidden>
                  <path d="M1 0l4 3-4 3z" />
                </svg>
              </button>
            )}
            {openGroup === group.id && (
              <Menu label={group.label} align="right-start" className="w-60">
                <MenuTitle>{group.label}</MenuTitle>
                {tools.map((t) => (
                  <MenuItem
                    key={t.id}
                    label={t.label}
                    hint={TOOL_SHORTCUTS[t.id]}
                    checked={tool === t.id}
                    icon={
                      <span className={tool === t.id ? "text-ex-accent" : "text-ex-muted"}>
                        <ToolIcon>{TOOL_ICONS[t.id]}</ToolIcon>
                      </span>
                    }
                    onSelect={() => {
                      setOpenGroup(null);
                      onToolChange(t.id);
                    }}
                  />
                ))}
              </Menu>
            )}
          </div>
        );
      })}

      <div className="mt-auto flex flex-col items-center gap-0.5">
        <RailBtn label="Undo" shortcut={displayKeys("Mod+Z")} disabled={!canUndo} onClick={onUndo}>
          <path d="M9 14 4 9l5-5" />
          <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
        </RailBtn>
        <RailBtn label="Redo" shortcut={displayKeys("Mod+Shift+Z")} disabled={!canRedo} onClick={onRedo}>
          <path d="m15 14 5-5-5-5" />
          <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
        </RailBtn>
        <div className="my-1 h-px w-6 bg-ex-border" />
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
        <RailBtn label="Remove all drawings" tone="danger" disabled={drawingCount === 0} onClick={onClearDrawings}>
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
        </RailBtn>
      </div>
    </div>
  );
}

function ToolIcon({ children }: { children: ReactNode }) {
  return <Icon size={18}>{children}</Icon>;
}

function RailBtn({
  label,
  shortcut,
  active,
  disabled = false,
  tone,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  tone?: "default" | "danger";
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <IconButton
      label={label}
      shortcut={shortcut}
      active={active}
      disabled={disabled}
      tone={tone}
      size="md"
      tooltip="right"
      onClick={onClick}
      className={active ? "before:absolute before:left-0 before:h-4 before:w-0.5 before:bg-ex-accent" : ""}
    >
      <ToolIcon>{children}</ToolIcon>
    </IconButton>
  );
}

// ---- Selected drawing toolbar --------------------------------------------------------------

export function DrawingToolbar({
  drawing,
  onColor,
  onText,
  onDelete,
}: {
  drawing: Drawing;
  onColor: (color: string) => void;
  onText: (text: string) => void;
  onDelete: () => void;
}) {
  const hasText = drawing.kind === "text" || drawing.kind === "callout";
  return (
    <div
      role="toolbar"
      aria-label="Selected drawing"
      className="absolute left-1/2 top-3 z-(--z-raised) flex -translate-x-1/2 items-center gap-1 rounded-md border border-ex-border bg-ex-panel-2 px-2 py-1.5 shadow-xl shadow-black/60"
    >
      <span className="flex items-center gap-1.5 whitespace-nowrap pr-2 text-body text-ex-text">
        <ToolIcon>{TOOL_ICONS[drawing.kind]}</ToolIcon>
        {toolDef(drawing.kind).label}
      </span>
      {hasText && (
        <>
          <Separator className="!h-5" />
          <DrawingTextInput key={drawing.id} value={drawing.text ?? ""} onChange={onText} />
        </>
      )}
      {!FIXED_COLOR.has(drawing.kind) && <Separator className="!h-5" />}
      {!FIXED_COLOR.has(drawing.kind) &&
        DRAWING_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={`Colour ${COLOR_NAMES[color] ?? color}`}
            aria-pressed={drawing.color === color}
            onClick={() => onColor(color)}
            className={`size-5 rounded-full border-2 ${drawing.color === color ? "border-white" : "border-transparent hover:border-white/40"}`}
            style={{ background: color }}
          />
        ))}
      <Separator className="!h-5" />
      <IconButton label="Delete drawing" shortcut="Del" tone="danger" onClick={onDelete}>
        <ToolIcon>
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
        </ToolIcon>
      </IconButton>
    </div>
  );
}

const COLOR_NAMES: Record<string, string> = {
  "#2962ff": "blue",
  "#f23645": "red",
  "#089981": "green",
  "#ff9800": "orange",
  "#e040fb": "pink",
  "#d1d4dc": "grey",
};

/**
 * The text of a text or callout drawing, edited in place. It takes focus when the drawing is
 * selected (including right after placing it). Enter or Esc finishes; Shift+Enter adds a line.
 */
function DrawingTextInput({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <textarea
      ref={ref}
      aria-label="Drawing text"
      rows={1}
      value={draft}
      maxLength={500}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      className="h-7 w-48 resize-none rounded border border-ex-field bg-ex-bg px-2 py-1 text-body leading-5 text-ex-text outline-none focus:border-ex-accent focus-visible:outline-none"
    />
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
  onGoToDate: () => void;
  scaleMode: ScaleMode;
  onScaleModeChange: (mode: ScaleMode) => void;
  autoScale: boolean;
  onAutoScale: () => void;
}

const RANGE_NAME: Record<string, string> = {
  "1D": "1 day",
  "5D": "5 days",
  "1M": "1 month",
  "3M": "3 months",
  "6M": "6 months",
  YTD: "Year to date",
  "1Y": "1 year",
  "5Y": "5 years",
  All: "All history",
};

export function ChartFooter({ onRange, onGoToDate, scaleMode, onScaleModeChange, autoScale, onAutoScale }: ChartFooterProps) {
  const [rangesOpen, setRangesOpen] = useState(false);
  const rangesRef = useRef<HTMLDivElement>(null);
  useDismiss(rangesOpen, () => setRangesOpen(false), [rangesRef]);
  return (
    <div className="flex h-8 shrink-0 items-center gap-0.5 border-t border-ex-border bg-ex-panel px-2 text-label">
      {/* Wide: every range inline. Narrow: one button that opens them. */}
      <div className="hidden items-center gap-0.5 md:flex">
        {RANGES.map((range) => (
          <FooterBtn key={range.id} label={`${RANGE_NAME[range.id]} of ${range.interval} bars`} onClick={() => onRange(range)}>
            {range.id}
          </FooterBtn>
        ))}
      </div>
      <div ref={rangesRef} className="relative md:hidden">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={rangesOpen}
          onClick={() => setRangesOpen((o) => !o)}
          className="flex h-6 items-center gap-1 rounded px-1.5 font-medium text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
        >
          Range
          <Caret />
        </button>
        {rangesOpen && (
          <Menu label="Date range" align="top-start" className="w-44">
            {RANGES.map((range) => (
              <MenuItem
                key={range.id}
                label={RANGE_NAME[range.id]}
                hint={range.interval}
                onSelect={() => {
                  setRangesOpen(false);
                  onRange(range);
                }}
              />
            ))}
          </Menu>
        )}
      </div>

      <Separator className="mx-1" />
      <FooterBtn label="Go to date (Alt+G)" onClick={onGoToDate}>
        <Icon size={13} strokeWidth={1.7} className="mx-auto">
          <rect x="4" y="5" width="16" height="15" rx="1.5" />
          <path d="M4 9.5h16M8 3v4M16 3v4" />
        </Icon>
      </FooterBtn>

      <div className="ml-auto flex items-center gap-0.5">
        <Clock />
        <Separator className="mx-1.5" />
        <FooterBtn
          label="Percent scale"
          active={scaleMode === "percent"}
          onClick={() => onScaleModeChange(scaleMode === "percent" ? "normal" : "percent")}
        >
          %
        </FooterBtn>
        <FooterBtn label="Log scale" active={scaleMode === "log"} onClick={() => onScaleModeChange(scaleMode === "log" ? "normal" : "log")}>
          log
        </FooterBtn>
        <FooterBtn label="Fit prices to the visible bars" active={autoScale} onClick={onAutoScale}>
          auto
        </FooterBtn>
      </div>
    </div>
  );
}

function FooterBtn({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const tip = useTooltip(label, undefined, "top");
  return (
    <>
      <button
        type="button"
        {...tip.triggerProps}
        aria-label={label}
        aria-pressed={active}
        onClick={onClick}
        className={`h-6 min-w-8 rounded px-1.5 font-medium hover:bg-ex-panel-2 ${
          active ? "text-ex-accent" : "text-ex-muted hover:text-ex-text"
        }`}
      >
        {children}
      </button>
      {tip.tooltip}
    </>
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
    <span className="px-1 font-mono text-label text-ex-muted" suppressHydrationWarning>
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
      className={`pointer-events-none absolute z-(--z-overlay) px-1.5 font-mono text-label leading-[18px] text-white ${
        state.up ? "bg-ex-up-strong" : "bg-ex-down-strong"
      }`}
      style={{ top: state.y + 10, left: `calc(100% - ${state.width}px)` }}
    >
      {state.text}
    </div>
  );
}
