// The terminal's panel layout: which panels are open, their sizes, and the blotter's tab and
// filter. Saved as one object in this browser so the workspace comes back as it was left.
import { useCallback, useEffect, useState } from "react";

export type BlotterTab = "positions" | "open" | "stops" | "fills" | "history" | "screener";
export type SidePanel = "ai" | "order";
/** Tools that share the dock panel next to the right rail (one at a time, like TradingView). */
export type DockTool = "watchlist" | "book" | "alerts" | "flow" | "objects" | "journal" | "community";

export interface TerminalLayout {
  aiOpen: boolean;
  orderOpen: boolean;
  blotterOpen: boolean;
  /** Which dock tool is open in the shared tool panel, if any. */
  dockTool: DockTool | null;
  aiWidth: number;
  orderWidth: number;
  dockWidth: number;
  blotterHeight: number;
  blotterTab: BlotterTab;
  /** Show only rows for the pair on the chart. */
  blotterThisPair: boolean;
  /** Show equity, cash and P&L in the paper trading bar. */
  accountSummary: boolean;
}

export const LAYOUT_KEY = "terminal.layout";

/** [min, max] for each size, in px. The blotter is also held under 60% of the window. */
export const LIMITS = {
  aiWidth: [300, 640],
  orderWidth: [300, 520],
  dockWidth: [320, 600],
  blotterHeight: [120, 640],
} as const satisfies Record<string, readonly [number, number]>;

export const DEFAULT_LAYOUT: TerminalLayout = {
  aiOpen: false,
  orderOpen: false,
  blotterOpen: false,
  dockTool: null,
  aiWidth: 400,
  orderWidth: 340,
  dockWidth: 380,
  blotterHeight: 224,
  blotterTab: "positions",
  blotterThisPair: false,
  accountSummary: true,
};

/** Below this width only one side panel is open at a time; opening one closes the other. */
export const BOTH_PANELS_MIN_WIDTH = 1440;

const TABS: BlotterTab[] = ["positions", "open", "stops", "fills", "history", "screener"];
const DOCK_TOOLS: DockTool[] = ["watchlist", "book", "alerts", "flow", "objects", "journal", "community"];

export function clamp(value: number, [min, max]: readonly [number, number]): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Reads a saved layout, keeping only valid fields. `legacy` holds the per-panel keys used before
 * the layout was one object (terminal.aiOpen / terminal.blotterOpen = "1").
 */
export function parseLayout(raw: unknown, legacy: { aiOpen?: string | null; blotterOpen?: string | null } = {}): TerminalLayout {
  const out: TerminalLayout = { ...DEFAULT_LAYOUT };
  if (legacy.aiOpen != null) out.aiOpen = legacy.aiOpen === "1";
  if (legacy.blotterOpen != null) out.blotterOpen = legacy.blotterOpen === "1";
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  for (const key of ["aiOpen", "orderOpen", "blotterOpen", "blotterThisPair", "accountSummary"] as const) {
    if (typeof r[key] === "boolean") out[key] = r[key];
  }
  for (const key of ["aiWidth", "orderWidth", "dockWidth", "blotterHeight"] as const) {
    if (typeof r[key] === "number" && Number.isFinite(r[key])) out[key] = clamp(r[key], LIMITS[key]);
  }
  if (typeof r.blotterTab === "string" && TABS.includes(r.blotterTab as BlotterTab)) out.blotterTab = r.blotterTab as BlotterTab;
  if (r.dockTool === null || DOCK_TOOLS.includes(r.dockTool as DockTool)) out.dockTool = (r.dockTool ?? null) as DockTool | null;
  return out;
}

/** Opens or closes a side panel. On narrow screens opening one closes the others. */
export function toggleSidePanel(layout: TerminalLayout, panel: SidePanel, open: boolean, wide: boolean): TerminalLayout {
  const key = panel === "ai" ? "aiOpen" : "orderOpen";
  const other = panel === "ai" ? "orderOpen" : "aiOpen";
  return { ...layout, [key]: open, ...(open && !wide ? { [other]: false, dockTool: null } : {}) };
}

/** Opens a dock tool (closing the previous one), or closes it when it's already open. */
export function toggleDockTool(layout: TerminalLayout, tool: DockTool, wide: boolean): TerminalLayout {
  const open = layout.dockTool === tool ? null : tool;
  return { ...layout, dockTool: open, ...(open && !wide ? { aiOpen: false, orderOpen: false } : {}) };
}

function load(): TerminalLayout {
  if (typeof window === "undefined") return DEFAULT_LAYOUT;
  let raw: unknown = null;
  try {
    raw = JSON.parse(window.localStorage.getItem(LAYOUT_KEY) ?? "null");
  } catch {
    // Unreadable: start from the defaults.
  }
  return parseLayout(
    raw,
    raw ? {} : { aiOpen: window.localStorage.getItem("terminal.aiOpen"), blotterOpen: window.localStorage.getItem("terminal.blotterOpen") },
  );
}

const layoutListeners = new Set<() => void>();

/** The layout as saved, for code outside the Chart page. */
export const terminalLayout = (): TerminalLayout => (typeof window === "undefined" ? DEFAULT_LAYOUT : load());

/**
 * Changes the layout from outside the Chart page (TradingGurukul AI opening a panel). It is saved, and a
 * terminal that is on screen follows at once.
 */
export function changeTerminalLayout(change: (layout: TerminalLayout, wide: boolean) => TerminalLayout) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(change(load(), window.innerWidth >= BOTH_PANELS_MIN_WIDTH)));
  layoutListeners.forEach((l) => l());
}

export function useTerminalLayout() {
  const [layout, setLayout] = useState<TerminalLayout>(load);
  useEffect(() => {
    const follow = () => setLayout(load());
    layoutListeners.add(follow);
    return () => {
      layoutListeners.delete(follow);
    };
  }, []);
  const update = useCallback((change: Partial<TerminalLayout> | ((l: TerminalLayout) => TerminalLayout)) => {
    setLayout((current) => {
      const next = typeof change === "function" ? change(current) : { ...current, ...change };
      window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return [layout, update] as const;
}

/**
 * The AI chat is moving the user to the chart page: open the docked assistant there, so the
 * conversation stays in view while the assistant works on the chart.
 */
export function openAiPanelOnChart() {
  if (typeof window === "undefined") return;
  const next = toggleSidePanel(load(), "ai", true, window.innerWidth >= BOTH_PANELS_MIN_WIDTH);
  window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
}
