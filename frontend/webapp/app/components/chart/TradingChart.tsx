// The terminal's chart, drawn with TradingView Lightweight Charts. History comes from
// `/api/v1/market/candles` (more is loaded as you scroll back), the forming bar from the market
// WebSocket's candle stream, and between candle updates from the streamed last price.
//
// Things that change on every tick (the forming bar, live P&L on position lines, the legend) live
// in small child components that read the quote themselves, so this component doesn't re-render
// with the price.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fetchCandles, marketKey, pairTicker } from "../../lib/api/market";
import { subscribeCandles, subscribeTrades } from "../../lib/api/socket";
import { GRID_CELLS, GRID_CLASS, setActiveCell, updateActiveCell, useChartGrid, getChartGrid } from "../../lib/chart-grid";
import { formatCompact, formatPrice, formatQty, formatUsd } from "../../lib/format";
import { useShortcuts, type Shortcut } from "../../lib/shortcuts";
import { useQuote, useTradingStore } from "../../lib/trading-store";
import type { Candle, Interval, Side } from "../../lib/types";
import { MarketPicker } from "../MarketPicker";
import { Icon } from "../ui/Icon";
import { useToast } from "../ui/Toast";
import { GoToDateDialog } from "./GoToDateDialog";
import { LiquidityHeatmap } from "./LiquidityHeatmap";
import { VolumeProfile } from "./VolumeProfile";
import { ReplayBar, type ReplaySpeed } from "./ReplayBar";
import {
  ChartController,
  type ChartType,
  type FillMarkerSpec,
  type PriceLineSpec,
  type ScaleMode,
} from "./chart-controller";
import { BarCountdown, ChartFooter, DrawingRail, DrawingToolbar, TOOL_SHORTCUTS, rangeSpanMs, type RangePreset } from "./ChartChrome";
import {
  CHART_TYPE_KEY,
  INDICATOR_CONFIG_KEY,
  INDICATORS_KEY,
  readJson,
  savedChartType,
  savedIndicatorConfig,
  savedIndicators,
} from "./chart-prefs";
import { registerChartController } from "./chart-registry";
import { GridChart } from "./GridChart";
import { CHART_THEME } from "./chart-theme";
import { ChartLegend } from "./ChartLegend";
import { ChartToolbar, intervalLabel } from "./ChartToolbar";
import { DrawingHistory } from "./drawing-history";
import { loadDrawings, registerLiveChart, registerLiveChartReplace, saveDrawings } from "./drawing-store";
import { registerChartControl, type ChartControlState } from "./chart-control";
import { toolDef, type Drawing, type DrawingKind } from "./drawings";
import { IndicatorSettingsDialog } from "./IndicatorSettings";
import type { IndicatorConfig, IndicatorId } from "./indicators";
import { IntervalPrompt } from "./IntervalPrompt";
import { intervalMs } from "./period";

/** Bars per request; the backend serves at most 1000. */
const PAGE_SIZE = 500;
const MAX_PAGE = 1000;
const WEEK_MS = 7 * 86_400_000;

/** Bars needed for a range preset, so it opens fully loaded. */
function barsForRange(range: RangePreset): number {
  const span = rangeSpanMs(range);
  if (span === null) return MAX_PAGE;
  const bar = intervalMs(range.interval) ?? WEEK_MS;
  return Math.min(MAX_PAGE, Math.max(PAGE_SIZE, Math.ceil(span / bar) + 10));
}

const PREFS_KEY = "terminal.chartPrefs";

interface ChartPrefs {
  scaleMode: ScaleMode;
  autoScale: boolean;
  magnet: boolean;
  drawingsVisible: boolean;
}

const DEFAULT_PREFS: ChartPrefs = { scaleMode: "normal", autoScale: true, magnet: false, drawingsVisible: true };

function savedPrefs(): ChartPrefs {
  const saved = readJson(PREFS_KEY) as Partial<ChartPrefs> | null;
  if (!saved || typeof saved !== "object") return DEFAULT_PREFS;
  return {
    scaleMode: saved.scaleMode === "log" || saved.scaleMode === "percent" ? saved.scaleMode : "normal",
    autoScale: saved.autoScale !== false,
    magnet: saved.magnet === true,
    drawingsVisible: saved.drawingsVisible !== false,
  };
}

/** A single letter or digit with no modifier. Shift+letter is left for the panel shortcuts. */
const plainKey = (e: KeyboardEvent, re: RegExp) =>
  !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.length === 1 && re.test(e.key);

export function TradingChart({
  side,
  below,
  toolbarEnd,
  onTrade,
  overlay,
}: {
  /** Panels that sit to the right of the chart, under the toolbar. */
  side?: ReactNode;
  /** Full-width strip under the chart, such as the paper blotter. */
  below?: ReactNode;
  toolbarEnd?: ReactNode;
  /** Sell / Buy on the chart legend. The ticket side is set either way. */
  onTrade?: (side: Side) => void;
  /** Floats over the chart pane (the AI bubble and the tracking button). */
  overlay?: ReactNode;
}) {
  const { interval, setInterval, setOrderSideFocus, setSymbol, symbol } = useTradingStore();
  const { toast } = useToast();

  const containerRef = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<ChartController | null>(null);

  const [history, setHistory] = useState<"loading" | "ready" | "error">("loading");
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [olderLoading, setOlderLoading] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [chartType, setChartType] = useState<ChartType>(savedChartType);
  const [indicators, setIndicators] = useState<IndicatorId[]>(savedIndicators);
  const [indicatorConfig, setIndicatorConfig] = useState<IndicatorConfig>(savedIndicatorConfig);
  const [settingsFor, setSettingsFor] = useState<IndicatorId | null>(null);
  const [seriesVisible, setSeriesVisible] = useState(true);
  /** Bumped when indicator series change, so the legend re-reads their values. */
  const [indicatorsVersion, setIndicatorsVersion] = useState(0);
  const [prefs, setPrefs] = useState<ChartPrefs>(savedPrefs);
  const [tool, setTool] = useState<DrawingKind | null>(null);
  const [drawingCount, setDrawingCount] = useState(0);
  /** A copy of the selected drawing, for the colour / delete toolbar. */
  const [selectedDrawing, setSelectedDrawing] = useState<Drawing | null>(null);
  const [undoState, setUndoState] = useState({ canUndo: false, canRedo: false });
  const [scrolledBack, setScrolledBack] = useState(false);
  /** Symbol search: null when closed, else the text it opens with. */
  const [picker, setPicker] = useState<string | null>(null);
  /** Interval typed on the chart: null when closed. */
  const [intervalDraft, setIntervalDraft] = useState<string | null>(null);
  const [goToOpen, setGoToOpen] = useState(false);
  const [heatmapOn, setHeatmapOn] = useState(() => typeof window !== "undefined" && window.localStorage.getItem("terminal.heatmap") === "1");
  const [profileOn, setProfileOn] = useState(() => typeof window !== "undefined" && window.localStorage.getItem("terminal.volumeProfile") === "1");
  /** Pair overlaid for comparison; the picker that chooses it. */
  const [compareSymbol, setCompareSymbol] = useState<string | null>(null);
  const [comparePicker, setComparePicker] = useState(false);
  /** Bar replay: non-null while replaying. */
  const [replay, setReplay] = useState<{ playing: boolean; speed: ReplaySpeed; position: number; total: number } | null>(null);
  const replayRef = useRef(false);
  const replayPosRef = useRef(0);
  const replayStartRef = useRef(0);
  const fullBarsRef = useRef<Candle[]>([]);

  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  const intervalRef = useRef(interval);
  intervalRef.current = interval;
  /** A range preset waiting for its interval's history to load. */
  const pendingRangeRef = useRef<RangePreset | null>(null);
  const historyRef = useRef(new DrawingHistory());
  const lastCountRef = useRef(0);
  /** Set while undo/redo replaces the drawings, so the change isn't recorded again. */
  const applyingRef = useRef(false);

  const updatePrefs = useCallback((patch: Partial<ChartPrefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  // ---- Multi-chart grid -----------------------------------------------------------------------
  // This full-featured pane is the grid's active cell; the other cells are GridCharts. The store's
  // pair and timeframe always belong to the active cell, in both directions.
  const gridState = useChartGrid();
  const cellCount = GRID_CELLS[gridState.grid];
  const multi = cellCount > 1;

  // What's on screen is written into the active cell (no-op when unchanged)…
  useEffect(() => {
    updateActiveCell({ symbol, interval });
  }, [symbol, interval]);

  // …and activating a cell (click, loaded layout, smaller grid) opens its pair and timeframe.
  // It reads the grid as stored NOW, not this render's copy: when the pair or timeframe changed
  // while the chart was off screen (the AI switching it from another page), the effect above has
  // just written them into the cell in this same commit, and the render's copy still holds the old
  // values. Acting on that copy put the old pair back, the effect above wrote the new one again,
  // and the two looped until React stopped them ("Maximum update depth exceeded").
  useEffect(() => {
    const grid = getChartGrid();
    const cell = grid.cells[grid.active];
    if (!cell) return;
    if (cell.symbol !== symbolRef.current) setSymbol(cell.symbol);
    if (cell.interval !== intervalRef.current) setInterval(cell.interval);
  }, [gridState, setSymbol, setInterval]);

  // Create the chart once. The pane is always the grid's first DOM child and moves cells with
  // CSS order, so its element (and this controller) survives activating another cell. Style and
  // indicator changes are applied by the effects below.
  const initialRef = useRef({ chartType, indicators, indicatorConfig });
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = new ChartController(el, initialRef.current);
    setController(chart);
    registerChartController(chart);
    return () => {
      registerChartController(null);
      chart.destroy();
      setController(null);
    };
  }, []);

  // History for the pair and interval, then older pages as the user scrolls back, plus the
  // forming candle (with real volume) from the market stream.
  useEffect(() => {
    if (!controller) return;
    const abort = new AbortController();
    let disposed = false;
    let hasMore = true;
    let loadingOlder = false;

    // A new pair or interval always leaves replay mode.
    replayRef.current = false;
    setReplay(null);

    controller.setInterval(interval);
    controller.setWatermark(symbol, `${pairTicker(symbol)} · ${intervalLabel(interval)}`);
    controller.setBars([]);
    setHistory("loading");
    setOlderLoading(false);

    const pending = pendingRangeRef.current?.interval === interval ? pendingRangeRef.current : null;
    pendingRangeRef.current = null;
    const limit = pending ? barsForRange(pending) : PAGE_SIZE;

    fetchCandles(symbol, interval, limit, undefined, abort.signal)
      .then(({ candles, pricePrecision }) => {
        if (disposed) return;
        // Decimals from the prices themselves: 2 for BTC, 5 for EUR/USD, 8 for PEPE.
        controller.setPrecision(pricePrecision);
        controller.setBars(candles);
        if (pending) controller.showSpan(rangeSpanMs(pending));
        hasMore = candles.length >= limit;
        setHistory("ready");
      })
      .catch((err) => {
        if (disposed) return;
        console.warn("candles fetch failed", err);
        setHistory("error");
      });

    const stopNearOldest = controller.onNearOldest(() => {
      const oldest = controller.oldestTime();
      if (loadingOlder || !hasMore || oldest === null) return;
      loadingOlder = true;
      setOlderLoading(true);
      fetchCandles(symbol, interval, PAGE_SIZE, oldest - 1, abort.signal)
        .then(({ candles }) => {
          if (disposed) return;
          hasMore = candles.length >= PAGE_SIZE;
          controller.prependBars(candles);
        })
        .catch((err) => {
          if (disposed) return;
          console.warn("older candles fetch failed", err);
          toast({ id: "older-history", tone: "error", title: "Couldn't load older bars", description: "Scroll back again to retry." });
        })
        .finally(() => {
          loadingOlder = false;
          if (!disposed) setOlderLoading(false);
        });
    });

    const stopCandles = subscribeCandles([`${marketKey(symbol)}:${interval}`], (event) => {
      if (event.symbol !== symbol || event.timeframe !== interval || replayRef.current) return;
      controller.updateBar(event.candle);
    });

    return () => {
      disposed = true;
      abort.abort();
      stopNearOldest();
      stopCandles();
    };
  }, [controller, symbol, interval, historyAttempt, toast]);

  useEffect(() => {
    if (!controller) return;
    return controller.onViewChange(() => setScrolledBack(controller.isScrolledBack()));
  }, [controller]);

  useEffect(() => {
    controller?.setChartType(chartType);
    window.localStorage.setItem(CHART_TYPE_KEY, chartType);
  }, [controller, chartType]);

  useEffect(() => {
    controller?.setIndicators(indicators);
    window.localStorage.setItem(INDICATORS_KEY, JSON.stringify(indicators));
    setIndicatorsVersion((n) => n + 1);
  }, [controller, indicators]);

  // The AI assistant (and other panels) change indicators and chart style through chart-control.
  const controlStateRef = useRef<ChartControlState>({ indicators, indicatorConfig, chartType });
  controlStateRef.current = { indicators, indicatorConfig, chartType };
  useEffect(
    () =>
      registerChartControl({
        get: () => controlStateRef.current,
        set: (next) => {
          if (next.indicators) setIndicators(next.indicators);
          if (next.indicatorConfig) setIndicatorConfig(next.indicatorConfig);
          if (next.chartType) setChartType(next.chartType);
        },
      }),
    [],
  );

  // The constructor already applied the saved config; this applies later edits.
  const appliedConfigRef = useRef(indicatorConfig);
  useEffect(() => {
    if (!controller || appliedConfigRef.current === indicatorConfig) return;
    appliedConfigRef.current = indicatorConfig;
    controller.setIndicatorConfig(indicatorConfig);
    window.localStorage.setItem(INDICATOR_CONFIG_KEY, JSON.stringify(indicatorConfig));
    setIndicatorsVersion((n) => n + 1);
  }, [controller, indicatorConfig]);

  useEffect(() => {
    controller?.setMagnet(prefs.magnet);
  }, [controller, prefs.magnet]);

  useEffect(() => {
    controller?.setScaleMode(prefs.scaleMode);
  }, [controller, prefs.scaleMode]);

  useEffect(() => {
    controller?.setAutoScale(prefs.autoScale);
  }, [controller, prefs.autoScale]);

  useEffect(() => {
    controller?.setSeriesVisible(seriesVisible);
  }, [controller, seriesVisible]);

  // Drawings: the layer owns them; React mirrors the count and the selection, saves changes,
  // records them for undo, and offers Undo after anything is deleted.
  const syncUndo = useCallback(() => {
    const h = historyRef.current;
    setUndoState({ canUndo: h.canUndo(), canRedo: h.canRedo() });
  }, []);

  const applyHistory = useCallback(
    (list: Drawing[] | null) => {
      if (!controller || !list) return;
      applyingRef.current = true;
      controller.drawings.setDrawings(list);
      applyingRef.current = false;
      saveDrawings(symbolRef.current, list);
      setDrawingCount(list.length);
      lastCountRef.current = list.length;
      setSelectedDrawing(null);
      syncUndo();
    },
    [controller, syncUndo],
  );
  const undo = useCallback(() => applyHistory(historyRef.current.undo()), [applyHistory]);
  const redo = useCallback(() => applyHistory(historyRef.current.redo()), [applyHistory]);

  useEffect(() => {
    if (!controller) return;
    const layer = controller.drawings;
    const snapshot = () => {
      const selected = layer.selected();
      setSelectedDrawing(selected ? { ...selected } : null);
    };
    layer.setEvents({
      onChange: (list) => {
        setDrawingCount(list.length);
        snapshot();
        saveDrawings(symbolRef.current, list);
        if (applyingRef.current) return;
        historyRef.current.record(list);
        const removed = lastCountRef.current - list.length;
        lastCountRef.current = list.length;
        syncUndo();
        if (removed > 0) {
          historyRef.current.settle();
          toast({
            id: "drawing-removed",
            title: removed === 1 ? "Drawing deleted" : `${removed} drawings removed`,
            action: { label: "Undo", onClick: undo },
          });
        }
      },
      onSelect: snapshot,
      onToolDone: () => setTool(null),
    });
    // Drawings from other panels (the AI assistant's levels) for the pair on screen.
    const unregister = registerLiveChart((pair, drawings) => {
      if (pair !== symbolRef.current) return false;
      layer.add(drawings);
      updatePrefs({ drawingsVisible: true });
      return true;
    });
    // Undo of the AI's drawings: swap the whole list for the pair on screen.
    const unregisterReplace = registerLiveChartReplace((pair, drawings) => {
      if (pair !== symbolRef.current) return false;
      layer.setDrawings(drawings);
      saveDrawings(pair, drawings);
      setDrawingCount(drawings.length);
      lastCountRef.current = drawings.length;
      historyRef.current.reset(drawings);
      syncUndo();
      return true;
    });
    return () => {
      unregister();
      unregisterReplace();
      layer.setEvents({});
    };
  }, [controller, syncUndo, toast, undo, updatePrefs]);

  useEffect(() => {
    if (!controller) return;
    const list = loadDrawings(symbol);
    controller.drawings.setDrawings(list);
    setDrawingCount(list.length);
    lastCountRef.current = list.length;
    historyRef.current.reset(list);
    syncUndo();
    setTool(null);
  }, [controller, symbol, syncUndo]);

  useEffect(() => {
    controller?.drawings.setTool(tool);
  }, [controller, tool]);

  useEffect(() => {
    controller?.drawings.setVisible(prefs.drawingsVisible);
  }, [controller, prefs.drawingsVisible]);

  const onRange = useCallback(
    (range: RangePreset) => {
      if (!controller) return;
      if (range.interval === interval && controller.hasBars()) {
        controller.showSpan(rangeSpanMs(range));
        return;
      }
      pendingRangeRef.current = range;
      setInterval(range.interval);
    },
    [controller, interval, setInterval],
  );

  // ---- Bar replay ---------------------------------------------------------------------------

  const enterReplay = useCallback(() => {
    if (!controller || !controller.hasBars()) return;
    const bars = controller.allBars();
    if (bars.length < 2) return;
    fullBarsRef.current = bars;
    const from = controller.visibleFromIndex() ?? Math.max(0, bars.length - 100);
    const start = Math.min(bars.length - 1, Math.max(1, from));
    replayRef.current = true;
    replayPosRef.current = start;
    replayStartRef.current = start;
    controller.setBars(bars.slice(0, start));
    setReplay({ playing: true, speed: 1, position: start, total: bars.length });
  }, [controller]);

  const exitReplay = useCallback(() => {
    replayRef.current = false;
    setReplay(null);
    // Refetch so the chart catches up with everything missed while paused.
    setHistoryAttempt((n) => n + 1);
  }, []);

  const stepReplay = useCallback(() => {
    if (!controller || !replayRef.current) return;
    const bars = fullBarsRef.current;
    const i = replayPosRef.current;
    if (i >= bars.length) {
      setReplay((r) => (r ? { ...r, playing: false } : r));
      return;
    }
    controller.updateBar(bars[i]);
    replayPosRef.current = i + 1;
    setReplay((r) => (r ? { ...r, position: i + 1, playing: i + 1 >= bars.length ? false : r.playing } : r));
  }, [controller]);

  const restartReplay = useCallback(() => {
    if (!controller || !replayRef.current) return;
    const start = replayStartRef.current;
    replayPosRef.current = start;
    controller.setBars(fullBarsRef.current.slice(0, start));
    setReplay((r) => (r ? { ...r, position: start } : r));
  }, [controller]);

  useEffect(() => {
    if (!replay?.playing) return;
    const id = window.setInterval(stepReplay, Math.round(1000 / replay.speed));
    return () => window.clearInterval(id);
  }, [replay?.playing, replay?.speed, stepReplay]);

  // ---- Compare symbol -------------------------------------------------------------------------

  // Opening the compared pair on the chart removes the comparison.
  useEffect(() => {
    if (compareSymbol === symbol) setCompareSymbol(null);
  }, [compareSymbol, symbol]);

  useEffect(() => {
    if (!controller || !compareSymbol) return;
    const abort = new AbortController();
    fetchCandles(compareSymbol, interval, PAGE_SIZE, undefined, abort.signal)
      .then(({ candles }) => {
        if (!abort.signal.aborted) controller.setCompareBars(candles);
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        console.warn("compare fetch failed", err);
        toast({ tone: "error", title: `Couldn't load ${compareSymbol}` });
      });
    const stop = subscribeCandles([`${marketKey(compareSymbol)}:${interval}`], (event) => {
      if (event.symbol === compareSymbol && event.timeframe === interval && !replayRef.current) {
        controller.updateCompareBar(event.candle);
      }
    });
    return () => {
      abort.abort();
      stop();
      controller.clearCompare();
    };
  }, [controller, compareSymbol, interval, toast]);

  // Compared pairs only line up on the percent scale; the previous scale returns afterwards.
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const scaleBeforeCompareRef = useRef<ScaleMode | null>(null);
  const compareActive = compareSymbol !== null;
  useEffect(() => {
    if (!compareActive) return;
    scaleBeforeCompareRef.current = prefsRef.current.scaleMode;
    updatePrefs({ scaleMode: "percent" });
    return () => updatePrefs({ scaleMode: scaleBeforeCompareRef.current ?? "normal" });
  }, [compareActive, updatePrefs]);

  // ---- Go to date -----------------------------------------------------------------------------

  const goingRef = useRef(false);
  const goToDate = useCallback(
    async (ms: number) => {
      if (!controller || goingRef.current) return;
      goingRef.current = true;
      setOlderLoading(true);
      // The pair this jump is for: if the chart moves to another pair or timeframe while history
      // loads, those candles belong to a chart that is gone and must not be added to the new one.
      const forSymbol = symbolRef.current;
      const moved = () => symbolRef.current !== forSymbol || intervalRef.current !== interval;
      try {
        let oldest = controller.oldestTime();
        let pages = 0;
        while (oldest !== null && ms < oldest && pages < 10) {
          const { candles } = await fetchCandles(forSymbol, interval, MAX_PAGE, oldest - 1);
          if (moved()) return;
          if (!candles.length) break;
          controller.prependBars(candles);
          const next = controller.oldestTime();
          if (next === oldest || candles.length < MAX_PAGE) {
            oldest = next;
            break;
          }
          oldest = next;
          pages++;
        }
        if (oldest !== null && ms < oldest) {
          toast({
            tone: "info",
            title: "Showing the oldest loaded bars",
            description: "Pick a larger timeframe to go further back.",
          });
        }
        controller.scrollToTime(ms);
      } catch (err) {
        console.warn("go to date failed", err);
        toast({ tone: "error", title: "Couldn't load history for that date" });
      } finally {
        goingRef.current = false;
        setOlderLoading(false);
      }
    },
    [controller, interval, toast],
  );

  // Full screen covers the whole terminal, so the toolbar, panels and blotter stay usable.
  useEffect(() => {
    const onFsChange = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch (err) {
      console.warn("fullscreen failed", err);
    }
  }, []);

  const toggleIndicator = useCallback((id: IndicatorId) => {
    setIndicators((active) => (active.includes(id) ? active.filter((item) => item !== id) : [...active, id]));
  }, []);

  const snapshot = useCallback(() => {
    if (!controller) return;
    const bar = controller.lastBar();
    const detail = bar
      ? `O ${formatPrice(bar.open)}   H ${formatPrice(bar.high)}   L ${formatPrice(bar.low)}   C ${formatPrice(bar.close)}   V ${formatCompact(bar.volume)}`
      : "";
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const link = document.createElement("a");
    link.href = controller.screenshot({ title: `${pairTicker(symbol)} · ${intervalLabel(interval)} · ${stamp}`, detail });
    link.download = `${symbol}-${interval}-${stamp.replace(/[- :]/g, "")}.png`;
    link.click();
    toast({ tone: "success", title: "Snapshot saved", description: link.download });
  }, [controller, interval, symbol, toast]);

  const applyInterval = useCallback(
    (iv: Interval) => {
      setIntervalDraft(null);
      setInterval(iv);
    },
    [setInterval],
  );

  const chartShortcuts = useMemo<Shortcut[]>(
    () => [
      { id: "chart.search", keys: "Mod+K", description: "Search symbols", group: "General", run: () => setPicker("") },
      {
        id: "chart.type-search",
        keys: "A–Z",
        description: "Start typing a pair to search",
        group: "General",
        match: (e) => plainKey(e, /^[a-z]$/i),
        run: (e) => setPicker(e.key.toUpperCase()),
      },
      {
        id: "chart.type-interval",
        keys: "0–9",
        description: "Type an interval: 15, 60, 4h, D…",
        group: "Chart",
        match: (e) => plainKey(e, /^[0-9]$/),
        run: (e) => setIntervalDraft(e.key),
      },
      { id: "chart.snapshot", keys: "Alt+S", description: "Take a snapshot", group: "Chart", run: () => snapshot() },
      { id: "chart.goto", keys: "Alt+G", description: "Go to date", group: "Chart", run: () => setGoToOpen(true) },
      { id: "chart.fullscreen", keys: "Shift+F", description: "Full screen", group: "Chart", run: () => void toggleFullscreen() },
      { id: "chart.latest", keys: "Alt+R", description: "Scroll to the latest bar", group: "Chart", run: () => controller?.scrollToLatest() },
      { id: "draw.undo", keys: "Mod+Z", description: "Undo drawing change", group: "Drawing", run: () => undo() },
      {
        id: "draw.redo",
        keys: "Mod+Shift+Z",
        description: "Redo drawing change",
        group: "Drawing",
        match: (e) =>
          (e.ctrlKey || e.metaKey) && !e.altKey && ((e.shiftKey && e.code === "KeyZ") || (!e.shiftKey && e.code === "KeyY")),
        run: () => redo(),
      },
      ...Object.entries(TOOL_SHORTCUTS).map(([kind, keys]) => ({
        id: `draw.${kind}`,
        keys: keys!,
        description: toolDef(kind as DrawingKind).label,
        group: "Drawing" as const,
        run: () => setTool((t) => (t === kind ? null : (kind as DrawingKind))),
      })),
    ],
    [controller, redo, snapshot, toggleFullscreen, undo],
  );
  useShortcuts(chartShortcuts);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-ex-bg">
      <ChartToolbar
        interval={interval}
        onIntervalChange={setInterval}
        chartType={chartType}
        onChartTypeChange={setChartType}
        activeIndicators={indicators}
        onToggleIndicator={toggleIndicator}
        onIndicatorSettings={() => setSettingsFor(indicators[0] ?? "MA")}
        onSnapshot={snapshot}
        fullscreen={fullscreen}
        onToggleFullscreen={() => void toggleFullscreen()}
        picker={picker}
        onPickerChange={setPicker}
        compareSymbol={compareSymbol}
        onCompareOpen={() => setComparePicker(true)}
        onCompareClear={() => setCompareSymbol(null)}
        heatmapOn={heatmapOn}
        onToggleHeatmap={() =>
          setHeatmapOn((on) => {
            window.localStorage.setItem("terminal.heatmap", on ? "0" : "1");
            return !on;
          })
        }
        replayActive={replay !== null}
        onToggleReplay={() => (replay ? exitReplay() : enterReplay())}
        profileOn={profileOn}
        onToggleProfile={() =>
          setProfileOn((on) => {
            window.localStorage.setItem("terminal.volumeProfile", on ? "0" : "1");
            return !on;
          })
        }
        end={toolbarEnd}
      />
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-ex-panel">
          <div className="flex min-h-0 flex-1">
            <DrawingRail
              tool={tool}
              onToolChange={setTool}
              magnet={prefs.magnet}
              onToggleMagnet={() => updatePrefs({ magnet: !prefs.magnet })}
              drawingsVisible={prefs.drawingsVisible}
              onToggleDrawingsVisible={() => updatePrefs({ drawingsVisible: !prefs.drawingsVisible })}
              drawingCount={drawingCount}
              onClearDrawings={() => {
                historyRef.current.settle();
                controller?.drawings.clear();
              }}
              canUndo={undoState.canUndo}
              canRedo={undoState.canRedo}
              onUndo={undo}
              onRedo={redo}
            />
            <div
              className={`min-h-0 min-w-0 flex-1 ${
                multi ? `grid gap-px bg-ex-border ${GRID_CLASS[gridState.grid]}` : "flex"
              }`}
            >
              <div
                className={`relative min-h-0 min-w-0 bg-ex-panel ${
                  multi ? "z-[1] outline outline-1 -outline-offset-1 outline-ex-accent/60" : "flex-1"
                }`}
                style={multi ? { order: gridState.active } : undefined}
              >
                <div ref={containerRef} className="absolute inset-0 bg-ex-panel" />
              <LiquidityHeatmap controller={controller} symbol={symbol} enabled={heatmapOn} />
              <VolumeProfile controller={controller} enabled={profileOn} />
              <ChartLiveFeed controller={controller} interval={interval} paused={replay !== null} />
              <VolumeSplitFeed
                controller={controller}
                symbol={symbol}
                interval={interval}
                active={indicators.includes("VOL")}
                paused={replay !== null}
              />
              <ChartOverlays controller={controller} />
              <ChartLegend
                controller={controller}
                interval={interval}
                indicatorsVersion={indicatorsVersion}
                seriesVisible={seriesVisible}
                onToggleSeries={() => setSeriesVisible((v) => !v)}
                onToggleIndicatorVisible={(id, visible) => {
                  controller?.setIndicatorVisible(id, visible);
                  setIndicatorsVersion((n) => n + 1);
                }}
                onRemoveIndicator={toggleIndicator}
                onEditIndicator={setSettingsFor}
                onTradeClick={(next) => {
                  setOrderSideFocus(next);
                  onTrade?.(next);
                }}
              />
              <BarCountdown controller={controller} interval={interval} />
              {tool && (
                <div className="pointer-events-none absolute bottom-10 left-1/2 z-(--z-overlay) -translate-x-1/2 whitespace-nowrap rounded-md bg-ex-hover px-3 py-1.5 text-body text-ex-text shadow-lg">
                  {toolDef(tool).label}: {toolDef(tool).hint} · Esc to cancel
                </div>
              )}
              {selectedDrawing && !tool && (
                <DrawingToolbar
                  drawing={selectedDrawing}
                  onColor={(color) => controller?.drawings.setColor(selectedDrawing.id, color)}
                  onText={(text) => controller?.drawings.setText(selectedDrawing.id, text)}
                  onDelete={() => controller?.drawings.remove(selectedDrawing.id)}
                />
              )}
              {overlay}
              {scrolledBack && history === "ready" && (
                <button
                  type="button"
                  onClick={() => controller?.scrollToLatest()}
                  aria-label="Scroll to the latest bar (Alt+R)"
                  title="Scroll to the latest bar (Alt+R)"
                  className="absolute bottom-9 right-20 z-(--z-overlay) grid size-7 place-items-center rounded border border-ex-border-strong bg-ex-panel-2 text-ex-text shadow-lg hover:bg-ex-hover"
                >
                  <Icon size={14} strokeWidth={2}>
                    <path d="m6 6 6 6-6 6M13 6l6 6-6 6" />
                  </Icon>
                </button>
              )}
              {olderLoading && (
                <div className="pointer-events-none absolute bottom-9 left-3 z-(--z-overlay) flex items-center gap-2 rounded bg-ex-panel-2 px-2 py-1 text-label text-ex-muted">
                  <Spinner /> Loading older bars…
                </div>
              )}
              {history === "loading" && (
                <div className="pointer-events-none absolute inset-0 z-(--z-overlay) flex items-center justify-center">
                  <div role="status" className="lg lg--strong reveal-fade flex items-center gap-2 rounded-full px-3.5 py-2 text-body text-ex-muted">
                    <Spinner /> Loading {symbol} · {intervalLabel(interval)}…
                  </div>
                </div>
              )}
              {history === "error" && (
                <div className="absolute inset-0 z-(--z-overlay) flex items-center justify-center">
                  <div role="alert" className="lg lg--strong lg-blur lg-rim modal-in relative max-w-xs rounded-2xl p-5 text-center">
                    <p className="text-body font-medium text-ex-text">Couldn't load the chart</p>
                    <p className="mt-1 text-label text-ex-muted">
                      {symbol} {intervalLabel(interval)} history didn't arrive. Check your connection and try again.
                    </p>
                    <button
                      type="button"
                      onClick={() => setHistoryAttempt((n) => n + 1)}
                      className="mt-3 h-7 rounded bg-ex-accent px-3 text-label font-medium text-ex-on-accent hover:bg-ex-accent-hover"
                    >
                      Try again
                    </button>
                  </div>
                </div>
              )}
              {intervalDraft !== null && (
                <IntervalPrompt initial={intervalDraft} onApply={applyInterval} onClose={() => setIntervalDraft(null)} />
              )}
              {replay && (
                <ReplayBar
                  playing={replay.playing}
                  speed={replay.speed}
                  position={replay.position}
                  total={replay.total}
                  onPlayPause={() => setReplay((r) => (r ? { ...r, playing: !r.playing } : r))}
                  onStep={stepReplay}
                  onSpeed={(speed) => setReplay((r) => (r ? { ...r, speed } : r))}
                  onRestart={restartReplay}
                  onExit={exitReplay}
                />
              )}
              </div>
              {multi &&
                gridState.cells.slice(0, cellCount).map((cell, i) =>
                  i === gridState.active ? null : (
                    <GridChart
                      key={`cell-${i}`}
                      symbol={cell.symbol}
                      interval={cell.interval}
                      order={i}
                      onActivate={() => setActiveCell(i)}
                    />
                  ),
                )}
            </div>
          </div>
          <ChartFooter
            onRange={onRange}
            onGoToDate={() => setGoToOpen(true)}
            scaleMode={prefs.scaleMode}
            onScaleModeChange={(scaleMode) => updatePrefs({ scaleMode })}
            autoScale={prefs.autoScale}
            onAutoScale={() => updatePrefs({ autoScale: !prefs.autoScale })}
          />
        </div>
        {side}
      </div>
      {below}
      <IndicatorSettingsDialog
        open={settingsFor !== null}
        initial={settingsFor ?? "MA"}
        config={indicatorConfig}
        onSave={setIndicatorConfig}
        onClose={() => setSettingsFor(null)}
      />
      <GoToDateDialog open={goToOpen} onClose={() => setGoToOpen(false)} onGo={(ms) => void goToDate(ms)} />
      <MarketPicker
        open={comparePicker}
        onClose={() => setComparePicker(false)}
        onPick={(picked) => setCompareSymbol(picked === symbol ? null : picked)}
      />
    </div>
  );
}

function Spinner() {
  return <span aria-hidden className="size-3.5 animate-spin rounded-full border-2 border-ex-border-strong border-t-ex-accent" />;
}

/**
 * Between candle updates, moves the forming bar with the streamed last price, rolling over at each
 * period boundary. Volume comes from the candle stream; the ticker carries no size.
 */
function ChartLiveFeed({ controller, interval, paused = false }: { controller: ChartController | null; interval: Interval; paused?: boolean }) {
  const { symbol } = useTradingStore();
  const { ticker } = useQuote();
  useEffect(() => {
    if (paused) return;
    const last = ticker.last;
    const current = controller?.lastBar();
    if (!controller || !current || !(last > 0) || ticker.symbol !== symbol) return;
    const span = intervalMs(interval);
    const bucket = span === null ? current.time : Math.floor(Date.now() / span) * span;
    controller.updateBar(
      bucket > current.time
        ? { time: bucket, open: last, high: last, low: last, close: last, volume: 0 }
        : { ...current, close: last, high: Math.max(current.high, last), low: Math.min(current.low, last) },
    );
  }, [controller, ticker.last, ticker.symbol, symbol, interval]);
  return null;
}

/**
 * Splits each live volume bar into bought (green) and sold (red) from the trade stream: each
 * print's quantity lands in its bar's bucket on the aggressor's side. Binance serves no past
 * aggressor data, so the split starts with the bars formed while the chart is open.
 */
function VolumeSplitFeed({
  controller,
  symbol,
  interval,
  active,
  paused = false,
}: {
  controller: ChartController | null;
  symbol: string;
  interval: Interval;
  /** Only while the volume indicator is shown. */
  active: boolean;
  paused?: boolean;
}) {
  useEffect(() => {
    if (!controller || !active || paused) return;
    const span = intervalMs(interval);
    if (span === null) return;
    const totals = new Map<number, { buy: number; sell: number }>();
    const unsubscribe = subscribeTrades([marketKey(symbol)], (trade) => {
      if (trade.symbol !== symbol) return;
      const bucket = Math.floor(trade.time / span) * span;
      const entry = totals.get(bucket) ?? { buy: 0, sell: 0 };
      // Buyer-maker means the print hit the bid: an aggressive sell.
      if (trade.isBuyerMaker) entry.sell += trade.quantity;
      else entry.buy += trade.quantity;
      totals.set(bucket, entry);
      if (totals.size > 500) totals.delete(totals.keys().next().value as number);
      controller.setTradeVolume(bucket, entry.buy, entry.sell);
    });
    return () => {
      unsubscribe();
      controller.clearTradeVolume();
    };
  }, [controller, symbol, interval, active, paused]);
  return null;
}

/**
 * Resting orders (dashed), open positions (solid, with live P&L) and the user's fills. Specs are
 * serialized, so the 3 s account poll, which returns new arrays with the same content, doesn't
 * redraw them; a moving P&L only retitles the line.
 */
function ChartOverlays({ controller }: { controller: ChartController | null }) {
  const { openOrders, stopOrders, positions, fills, symbol, pricePrecision } = useTradingStore();
  const { ticker } = useQuote();
  const last = ticker.symbol === symbol ? ticker.last : 0;

  const priceLinesKey = useMemo(() => {
    const specs: PriceLineSpec[] = [];
    for (const order of [...openOrders, ...stopOrders]) {
      if (order.symbol !== symbol || order.price === null || !(order.price > 0)) continue;
      specs.push({
        price: order.price,
        color: order.side === "buy" ? CHART_THEME.up : CHART_THEME.down,
        title: `${order.side.toUpperCase()} ${order.type.toUpperCase()} ${formatQty(order.size - order.filledSize)}`,
        dashed: true,
      });
    }
    for (const position of positions) {
      if (position.symbol !== symbol || !(position.entryPrice > 0)) continue;
      const pnl =
        last > 0 ? (last - position.entryPrice) * position.size * (position.side === "long" ? 1 : -1) : position.unrealizedPnl;
      const pnlText = pnl === null ? "" : `  ${pnl >= 0 ? "+" : "−"}${formatUsd(Math.abs(pnl), 2)}`;
      specs.push({
        price: position.entryPrice,
        color: CHART_THEME.accent,
        title: `${position.side.toUpperCase()} ${formatQty(position.size)} @ ${formatPrice(position.entryPrice, pricePrecision)}${pnlText}`,
        dashed: false,
      });
    }
    return JSON.stringify(specs);
  }, [openOrders, positions, pricePrecision, stopOrders, symbol, last]);

  useEffect(() => {
    controller?.setPriceLines(JSON.parse(priceLinesKey) as PriceLineSpec[]);
  }, [controller, priceLinesKey]);

  const fillsKey = useMemo(() => {
    const specs: FillMarkerSpec[] = fills
      .filter((fill) => fill.symbol === symbol && fill.price > 0)
      .map((fill) => ({ time: fill.time, side: fill.side, text: `${fill.side === "buy" ? "B" : "S"} ${formatQty(fill.size)}` }));
    return JSON.stringify(specs);
  }, [fills, symbol]);

  useEffect(() => {
    controller?.setFills(JSON.parse(fillsKey) as FillMarkerSpec[]);
  }, [controller, fillsKey]);

  return null;
}
