// The terminal's chart, drawn with TradingView Lightweight Charts. History comes from
// `/api/v1/market/candles` (more is loaded as you scroll back), the forming bar from the market
// WebSocket's candle stream, and between candle updates from the streamed last price.
//
// Things that change on every tick (the forming bar, live P&L on position lines, the legend) live
// in small child components that read the quote themselves, so this component doesn't re-render
// with the price.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EXCHANGE, fetchCandles, pairName } from "../../lib/api/market";
import { subscribeCandles } from "../../lib/api/socket";
import { formatCompact, formatPrice, formatQty, formatUsd } from "../../lib/format";
import { useShortcuts, type Shortcut } from "../../lib/shortcuts";
import { useQuote, useTradingStore } from "../../lib/trading-store";
import type { Interval, Side } from "../../lib/types";
import { Icon } from "../ui/Icon";
import { useToast } from "../ui/Toast";
import {
  ChartController,
  isChartType,
  type ChartType,
  type FillMarkerSpec,
  type PriceLineSpec,
  type ScaleMode,
} from "./chart-controller";
import { BarCountdown, ChartFooter, DrawingRail, DrawingToolbar, TOOL_SHORTCUTS, rangeSpanMs, type RangePreset } from "./ChartChrome";
import { CHART_THEME } from "./chart-theme";
import { ChartLegend } from "./ChartLegend";
import { ChartToolbar, intervalLabel } from "./ChartToolbar";
import { DrawingHistory } from "./drawing-history";
import { loadDrawings, registerLiveChart, saveDrawings } from "./drawing-store";
import { toolDef, type Drawing, type DrawingKind } from "./drawings";
import { IndicatorSettingsDialog } from "./IndicatorSettings";
import {
  DEFAULT_INDICATORS,
  isIndicatorId,
  parseIndicatorConfig,
  type IndicatorConfig,
  type IndicatorId,
} from "./indicators";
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

const CHART_TYPE_KEY = "terminal.chartType";
const INDICATORS_KEY = "terminal.indicators";
const INDICATOR_CONFIG_KEY = "terminal.indicatorConfig";
const PREFS_KEY = "terminal.chartPrefs";

interface ChartPrefs {
  scaleMode: ScaleMode;
  autoScale: boolean;
  magnet: boolean;
  drawingsVisible: boolean;
}

const DEFAULT_PREFS: ChartPrefs = { scaleMode: "normal", autoScale: true, magnet: false, drawingsVisible: true };

function readJson(key: string): unknown {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function savedChartType(): ChartType {
  const saved = typeof window === "undefined" ? null : window.localStorage.getItem(CHART_TYPE_KEY);
  return isChartType(saved) ? saved : "candles";
}

function savedIndicators(): IndicatorId[] {
  const saved = readJson(INDICATORS_KEY);
  return Array.isArray(saved) ? saved.filter(isIndicatorId) : DEFAULT_INDICATORS;
}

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
}: {
  /** Panels that sit to the right of the chart, under the toolbar. */
  side?: ReactNode;
  /** Full-width strip under the chart, such as the paper blotter. */
  below?: ReactNode;
  toolbarEnd?: ReactNode;
  /** Sell / Buy on the chart legend. The ticket side is set either way. */
  onTrade?: (side: Side) => void;
}) {
  const { interval, setInterval, setOrderSideFocus, symbol } = useTradingStore();
  const { toast } = useToast();

  const containerRef = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<ChartController | null>(null);

  const [history, setHistory] = useState<"loading" | "ready" | "error">("loading");
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [olderLoading, setOlderLoading] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [chartType, setChartType] = useState<ChartType>(savedChartType);
  const [indicators, setIndicators] = useState<IndicatorId[]>(savedIndicators);
  const [indicatorConfig, setIndicatorConfig] = useState<IndicatorConfig>(() => parseIndicatorConfig(readJson(INDICATOR_CONFIG_KEY)));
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

  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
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

  // Create the chart once. Style and indicator changes are applied by the effects below.
  const initialRef = useRef({ chartType, indicators, indicatorConfig });
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = new ChartController(el, initialRef.current);
    setController(chart);
    return () => {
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

    controller.setInterval(interval);
    controller.setBars([]);
    setHistory("loading");
    setOlderLoading(false);

    const pending = pendingRangeRef.current?.interval === interval ? pendingRangeRef.current : null;
    pendingRangeRef.current = null;
    const limit = pending ? barsForRange(pending) : PAGE_SIZE;

    fetchCandles(symbol, interval, limit, undefined, abort.signal)
      .then(({ candles }) => {
        if (disposed) return;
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

    const stopCandles = subscribeCandles([`${EXCHANGE}:${symbol}:${interval}`], (event) => {
      if (event.symbol !== symbol || event.timeframe !== interval) return;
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
    return () => {
      unregister();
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
    link.href = controller.screenshot({ title: `${pairName(symbol)} · ${intervalLabel(interval)} · ${stamp}`, detail });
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
            <div className="relative min-h-0 min-w-0 flex-1 bg-ex-panel">
              <div ref={containerRef} className="absolute inset-0 bg-ex-panel" />
              <ChartLiveFeed controller={controller} interval={interval} />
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
                  <div role="status" className="flex items-center gap-2 rounded-md bg-ex-panel-2/90 px-3 py-2 text-body text-ex-muted">
                    <Spinner /> Loading {symbol} · {intervalLabel(interval)}…
                  </div>
                </div>
              )}
              {history === "error" && (
                <div className="absolute inset-0 z-(--z-overlay) flex items-center justify-center">
                  <div role="alert" className="max-w-xs rounded-md border border-ex-border-strong bg-ex-panel-2 p-4 text-center shadow-xl shadow-black/60">
                    <p className="text-body font-medium text-ex-text">Couldn't load the chart</p>
                    <p className="mt-1 text-label text-ex-muted">
                      {symbol} {intervalLabel(interval)} history didn't arrive. Check your connection and try again.
                    </p>
                    <button
                      type="button"
                      onClick={() => setHistoryAttempt((n) => n + 1)}
                      className="mt-3 h-7 rounded bg-ex-accent px-3 text-label font-medium text-white hover:bg-ex-accent-hover"
                    >
                      Try again
                    </button>
                  </div>
                </div>
              )}
              {intervalDraft !== null && (
                <IntervalPrompt initial={intervalDraft} onApply={applyInterval} onClose={() => setIntervalDraft(null)} />
              )}
            </div>
          </div>
          <ChartFooter
            onRange={onRange}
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
function ChartLiveFeed({ controller, interval }: { controller: ChartController | null; interval: Interval }) {
  const { symbol } = useTradingStore();
  const { ticker } = useQuote();
  useEffect(() => {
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
