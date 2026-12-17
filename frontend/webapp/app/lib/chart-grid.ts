// Multi-chart layout: how many charts are on screen (TradingView-style grid presets), which pair
// and timeframe each cell shows, which cell is active (the toolbar and keyboard act on it), and
// named layouts saved in this browser. Same external-store pattern as notifications.
import { useSyncExternalStore } from "react";
import type { Interval } from "./types";

export type GridId = "1" | "2h" | "2v" | "4" | "6" | "8";

export interface GridCell {
  symbol: string;
  interval: Interval;
}

export interface ChartGridState {
  grid: GridId;
  /** Index of the active cell; always under GRID_CELLS[grid]. */
  active: number;
  /** All MAX_CELLS cells, so pairs survive switching to a smaller grid and back. */
  cells: GridCell[];
}

export interface NamedLayout {
  name: string;
  grid: GridId;
  cells: GridCell[];
}

export const GRID_IDS: GridId[] = ["1", "2h", "2v", "4", "6", "8"];
export const GRID_CELLS: Record<GridId, number> = { "1": 1, "2h": 2, "2v": 2, "4": 4, "6": 6, "8": 8 };
export const GRID_NAME: Record<GridId, string> = {
  "1": "Single chart",
  "2h": "2 charts side by side",
  "2v": "2 charts stacked",
  "4": "Grid of 4",
  "6": "Grid of 6",
  "8": "Grid of 8",
};
/** Tailwind grid classes per preset (all presets fill rows top to bottom). */
export const GRID_CLASS: Record<GridId, string> = {
  "1": "",
  "2h": "grid-cols-2 grid-rows-1",
  "2v": "grid-cols-1 grid-rows-2",
  "4": "grid-cols-2 grid-rows-2",
  "6": "grid-cols-3 grid-rows-2",
  "8": "grid-cols-4 grid-rows-2",
};

export const MAX_CELLS = 8;
const INTERVALS: Interval[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];
const DEFAULT_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT"];

export const GRID_KEY = "terminal.chartGrid";
const LAYOUTS_KEY = "terminal.chartLayouts";
const MAX_LAYOUTS = 20;

export function isGridId(value: unknown): value is GridId {
  return typeof value === "string" && (GRID_IDS as string[]).includes(value);
}

function isInterval(value: unknown): value is Interval {
  return typeof value === "string" && (INTERVALS as string[]).includes(value);
}

export function defaultCells(first?: Partial<GridCell>): GridCell[] {
  const cells = DEFAULT_SYMBOLS.map((symbol): GridCell => ({ symbol, interval: "1h" }));
  if (first?.symbol) cells[0] = { ...cells[0], symbol: first.symbol };
  if (first?.interval && isInterval(first.interval)) cells[0] = { ...cells[0], interval: first.interval };
  return cells;
}

function parseCells(raw: unknown, fallback: GridCell[]): GridCell[] {
  const list = Array.isArray(raw) ? raw : [];
  return fallback.map((def, i) => {
    const cell = list[i] as Partial<GridCell> | undefined;
    return {
      symbol: cell && typeof cell.symbol === "string" && cell.symbol ? cell.symbol : def.symbol,
      interval: cell && isInterval(cell.interval) ? cell.interval : def.interval,
    };
  });
}

/** Reads a saved grid, keeping only valid fields; `first` seeds cell 0 (the pair on screen). */
export function parseGridState(raw: unknown, first?: Partial<GridCell>): ChartGridState {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const grid = isGridId(r.grid) ? r.grid : "1";
  const cells = parseCells(r.cells, defaultCells(first));
  const active =
    typeof r.active === "number" && Number.isInteger(r.active) ? Math.min(GRID_CELLS[grid] - 1, Math.max(0, r.active)) : 0;
  return { grid, active, cells };
}

export function parseNamedLayouts(raw: unknown): NamedLayout[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l): l is Record<string, unknown> => !!l && typeof l === "object")
    .filter((l) => typeof l.name === "string" && l.name.length > 0 && isGridId(l.grid))
    .slice(0, MAX_LAYOUTS)
    .map((l) => ({ name: l.name as string, grid: l.grid as GridId, cells: parseCells(l.cells, defaultCells()) }));
}

// ---- Store ------------------------------------------------------------------------------------

const SERVER_STATE: ChartGridState = { grid: "1", active: 0, cells: defaultCells() };

const listeners = new Set<() => void>();
let cache: ChartGridState | null = null;

function readState(): ChartGridState {
  if (cache) return cache;
  let raw: unknown = null;
  try {
    raw = JSON.parse(window.localStorage.getItem(GRID_KEY) ?? "null");
  } catch {
    // Unreadable: start from the defaults.
  }
  cache = parseGridState(raw, {
    symbol: window.localStorage.getItem("terminal.symbol") ?? undefined,
    interval: (window.localStorage.getItem("terminal.interval") ?? undefined) as Interval | undefined,
  });
  return cache;
}

function writeState(next: ChartGridState) {
  cache = next;
  try {
    window.localStorage.setItem(GRID_KEY, JSON.stringify(next));
  } catch {
    // Full or blocked storage: the in-memory state still works for this session.
  }
  listeners.forEach((l) => l());
}

export function setGrid(grid: GridId) {
  const s = readState();
  if (s.grid === grid) return;
  writeState({ ...s, grid, active: Math.min(s.active, GRID_CELLS[grid] - 1) });
}

export function setActiveCell(index: number) {
  const s = readState();
  const active = Math.min(GRID_CELLS[s.grid] - 1, Math.max(0, index));
  if (s.active === active) return;
  writeState({ ...s, active });
}

/** Writes the pair / timeframe on screen into the active cell (no-op when unchanged). */
export function updateActiveCell(patch: Partial<GridCell>) {
  const s = readState();
  const cell = s.cells[s.active];
  const next = { ...cell, ...patch };
  if (next.symbol === cell.symbol && next.interval === cell.interval) return;
  writeState({ ...s, cells: s.cells.map((c, i) => (i === s.active ? next : c)) });
}

/** Sets the grid and what its first charts show in one step (TradingGurukul AI arranging the screen). */
export function arrangeCharts(grid: GridId | undefined, charts: Partial<GridCell>[]) {
  const s = readState();
  const next = grid ?? s.grid;
  const cells = s.cells.map((cell, i) => (charts[i] ? { ...cell, ...charts[i] } : cell));
  writeState({ grid: next, active: Math.min(s.active, GRID_CELLS[next] - 1), cells });
}

/** The layouts saved in this browser, for code outside React. */
export const savedLayouts = (): NamedLayout[] => (typeof window === "undefined" ? [] : readLayouts());

export function applyNamedLayout(layout: NamedLayout) {
  const s = readState();
  writeState({ grid: layout.grid, active: Math.min(s.active, GRID_CELLS[layout.grid] - 1), cells: parseCells(layout.cells, s.cells) });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useChartGrid(): ChartGridState {
  return useSyncExternalStore(subscribe, readState, () => SERVER_STATE);
}

/** The grid as stored right now (not a render's copy, which can be one write behind). */
export function getChartGrid(): ChartGridState {
  return readState();
}

// ---- Named layouts ----------------------------------------------------------------------------

const EMPTY_LAYOUTS: NamedLayout[] = [];
const layoutListeners = new Set<() => void>();
let layoutsCache: NamedLayout[] | null = null;

function readLayouts(): NamedLayout[] {
  if (layoutsCache) return layoutsCache;
  let raw: unknown = null;
  try {
    raw = JSON.parse(window.localStorage.getItem(LAYOUTS_KEY) ?? "null");
  } catch {
    // Unreadable storage: start empty.
  }
  layoutsCache = parseNamedLayouts(raw);
  return layoutsCache;
}

function writeLayouts(list: NamedLayout[]) {
  layoutsCache = list;
  try {
    window.localStorage.setItem(LAYOUTS_KEY, JSON.stringify(list));
  } catch {
    // Full or blocked storage: the in-memory list still works for this session.
  }
  layoutListeners.forEach((l) => l());
}

/** Saves the current grid under this name, replacing a layout with the same name. */
export function saveLayoutAs(name: string) {
  const trimmed = name.trim();
  if (!trimmed) return;
  const s = readState();
  const layout: NamedLayout = { name: trimmed, grid: s.grid, cells: s.cells };
  writeLayouts([layout, ...readLayouts().filter((l) => l.name !== trimmed)].slice(0, MAX_LAYOUTS));
}

export function deleteLayout(name: string) {
  writeLayouts(readLayouts().filter((l) => l.name !== name));
}

const subscribeLayouts = (l: () => void) => {
  layoutListeners.add(l);
  return () => layoutListeners.delete(l);
};

export function useSavedLayouts(): NamedLayout[] {
  return useSyncExternalStore(subscribeLayouts, readLayouts, () => EMPTY_LAYOUTS);
}
