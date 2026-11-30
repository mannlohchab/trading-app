// The terminal's chart, drawn with TradingView Lightweight Charts. History comes from
// `/api/v1/market/candles` (more is loaded as you scroll back), the forming bar from the market
// WebSocket's candle stream, and between candle updates from the streamed last price.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EXCHANGE, fetchCandles } from "../../lib/api/market";
import { subscribeCandles } from "../../lib/api/socket";
import { formatPrice, formatQty } from "../../lib/format";
import { useTradingStore } from "../../lib/trading-store";
import type { Candle, Side } from "../../lib/types";
import {
  ChartController,
  isChartType,
  type ChartType,
  type FillMarkerSpec,
  type PriceLineSpec,
  type ScaleMode,
} from "./chart-controller";
import {
  BarCountdown,
  ChartFooter,
  DrawingRail,
  DrawingToolbar,
  rangeSpanMs,
  type RangePreset,
} from "./ChartChrome";
import { CHART_THEME } from "./chart-theme";
import { ChartLegend, type OhlcSnapshot } from "./ChartLegend";
import { ChartToolbar } from "./ChartToolbar";
import { loadDrawings, registerLiveChart, saveDrawings } from "./drawing-store";
import { toolDef, type Drawing, type DrawingKind } from "./drawings";
import { DEFAULT_INDICATORS, isIndicatorId, type IndicatorId } from "./indicators";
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

function savedChartType(): ChartType {
  const saved = typeof window === "undefined" ? null : window.localStorage.getItem(CHART_TYPE_KEY);
  return isChartType(saved) ? saved : "candles";
}

function savedIndicators(): IndicatorId[] {
  try {
    const saved = JSON.parse(window.localStorage.getItem(INDICATORS_KEY) ?? "null");
    if (Array.isArray(saved)) return saved.filter(isIndicatorId);
  } catch {
    // Fall through to the defaults.
  }
  return DEFAULT_INDICATORS;
}

const toOhlc = (bar: Candle | null): OhlcSnapshot | null =>
  bar && { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume };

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
  const {
    interval,
    setInterval,
    ticker,
    setOrderSideFocus,
    fills,
    openOrders,
    stopOrders,
    positions,
    symbol,
    pricePrecision,
  } = useTradingStore();

  const panelRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<ChartController | null>(null);
  /** True while the crosshair is over a bar, so live updates don't overwrite the legend. */
  const hoveringRef = useRef(false);

  const [ohlc, setOhlc] = useState<OhlcSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [chartType, setChartType] = useState<ChartType>(savedChartType);
  const [indicators, setIndicators] = useState<IndicatorId[]>(savedIndicators);
  const [seriesVisible, setSeriesVisible] = useState(true);
  /** Bumped when indicator series change, so the legend re-reads their values. */
  const [legendTick, setLegendTick] = useState(0);
  const [tool, setTool] = useState<DrawingKind | null>(null);
  const [magnet, setMagnet] = useState(false);
  const [drawingCount, setDrawingCount] = useState(0);
  const [drawingsVisible, setDrawingsVisible] = useState(true);
  /** A copy of the selected drawing, for the colour / delete toolbar. */
  const [selectedDrawing, setSelectedDrawing] = useState<Drawing | null>(null);
  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  const [scaleMode, setScaleMode] = useState<ScaleMode>("normal");
  const [autoScale, setAutoScale] = useState(true);
  /** A range preset waiting for its interval's history to load. */
  const pendingRangeRef = useRef<RangePreset | null>(null);

  // Create the chart once. Style and indicator changes are applied by the effects below.
  const initialRef = useRef({ chartType, indicators });
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = new ChartController(el, initialRef.current);
    const stopCrosshair = chart.onCrosshair((bar) => {
      hoveringRef.current = bar !== null;
      setOhlc(toOhlc(bar ?? chart.lastBar()));
    });
    setController(chart);
    return () => {
      stopCrosshair();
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
    setOhlc(null);
    setLoading(true);

    const pending = pendingRangeRef.current?.interval === interval ? pendingRangeRef.current : null;
    pendingRangeRef.current = null;
    const limit = pending ? barsForRange(pending) : PAGE_SIZE;

    fetchCandles(symbol, interval, limit, undefined, abort.signal)
      .then(({ candles }) => {
        if (disposed) return;
        controller.setBars(candles);
        if (pending) controller.showSpan(rangeSpanMs(pending));
        hasMore = candles.length >= limit;
        setOhlc(toOhlc(controller.lastBar()));
      })
      .catch((err) => {
        if (!disposed) console.warn("candles fetch failed", err);
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });

    const stopNearOldest = controller.onNearOldest(() => {
      const oldest = controller.oldestTime();
      if (loadingOlder || !hasMore || oldest === null) return;
      loadingOlder = true;
      fetchCandles(symbol, interval, PAGE_SIZE, oldest - 1, abort.signal)
        .then(({ candles }) => {
          if (disposed) return;
          hasMore = candles.length >= PAGE_SIZE;
          controller.prependBars(candles);
        })
        .catch((err) => {
          if (!disposed) console.warn("older candles fetch failed", err);
        })
        .finally(() => {
          loadingOlder = false;
        });
    });

    const stopCandles = subscribeCandles([`${EXCHANGE}:${symbol}:${interval}`], (event) => {
      if (event.symbol !== symbol || event.timeframe !== interval) return;
      controller.updateBar(event.candle);
      if (!hoveringRef.current) setOhlc(toOhlc(controller.lastBar()));
    });

    return () => {
      disposed = true;
      abort.abort();
      stopNearOldest();
      stopCandles();
    };
  }, [controller, symbol, interval]);

  // Between candle updates, move the forming bar with the streamed last price, rolling over at
  // each period boundary. Volume comes from the candle stream; the ticker carries no size.
  useEffect(() => {
    const last = ticker.last;
    const current = controller?.lastBar();
    if (!controller || !current || !(last > 0) || ticker.symbol !== symbol) return;
    const span = intervalMs(interval);
    const bucket = span === null ? current.time : Math.floor(Date.now() / span) * span;
    controller.updateBar(
      bucket > current.time
        ? { time: bucket, open: last, high: last, low: last, close: last, volume: 0 }
        : {
            ...current,
            close: last,
            high: Math.max(current.high, last),
            low: Math.min(current.low, last),
          },
    );
    if (!hoveringRef.current) setOhlc(toOhlc(controller.lastBar()));
  }, [controller, ticker.last, ticker.symbol, symbol, interval]);

  useEffect(() => {
    controller?.setPrecision(pricePrecision);
  }, [controller, pricePrecision]);

  useEffect(() => {
    controller?.setChartType(chartType);
    window.localStorage.setItem(CHART_TYPE_KEY, chartType);
  }, [controller, chartType]);

  useEffect(() => {
    controller?.setIndicators(indicators);
    window.localStorage.setItem(INDICATORS_KEY, JSON.stringify(indicators));
    setLegendTick((n) => n + 1);
  }, [controller, indicators]);

  useEffect(() => {
    controller?.setMagnet(magnet);
  }, [controller, magnet]);

  useEffect(() => {
    controller?.setScaleMode(scaleMode);
  }, [controller, scaleMode]);

  useEffect(() => {
    controller?.setAutoScale(autoScale);
  }, [controller, autoScale]);

  // Drawings: the layer owns them; React mirrors the count and the selection, and saves changes.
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
      },
      onSelect: snapshot,
      onToolDone: () => setTool(null),
    });
    // Drawings from other panels (the AI assistant's levels) for the pair on screen.
    const unregister = registerLiveChart((pair, drawings) => {
      if (pair !== symbolRef.current) return false;
      layer.add(drawings);
      setDrawingsVisible(true);
      return true;
    });
    return () => {
      unregister();
      layer.setEvents({});
    };
  }, [controller]);

  useEffect(() => {
    if (!controller) return;
    const list = loadDrawings(symbol);
    controller.drawings.setDrawings(list);
    setDrawingCount(list.length);
    setTool(null);
  }, [controller, symbol]);

  useEffect(() => {
    controller?.drawings.setTool(tool);
  }, [controller, tool]);

  useEffect(() => {
    controller?.drawings.setVisible(drawingsVisible);
  }, [controller, drawingsVisible]);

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

  const indicatorLegend = useMemo(
    () => controller?.indicatorLegend(ohlc?.time ?? null) ?? [],
    // legendTick re-reads values after the series are rebuilt or shown/hidden.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controller, ohlc, legendTick],
  );

  useEffect(() => {
    controller?.setSeriesVisible(seriesVisible);
  }, [controller, seriesVisible]);

  // Resting orders (dashed) and open positions (solid) as price lines. Serialized so the 3 s
  // account poll, which returns new arrays with the same content, doesn't redraw them.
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
      specs.push({
        price: position.entryPrice,
        color: CHART_THEME.accent,
        title: `${position.side.toUpperCase()} ${formatQty(position.size)} @ ${formatPrice(position.entryPrice, pricePrecision)}`,
        dashed: false,
      });
    }
    return JSON.stringify(specs);
  }, [openOrders, positions, pricePrecision, stopOrders, symbol]);

  useEffect(() => {
    controller?.setPriceLines(JSON.parse(priceLinesKey) as PriceLineSpec[]);
  }, [controller, priceLinesKey]);

  // The user's own trades, marked on the bar they landed in.
  const fillsKey = useMemo(() => {
    const specs: FillMarkerSpec[] = fills
      .filter((fill) => fill.symbol === symbol && fill.price > 0)
      .map((fill) => ({
        time: fill.time,
        side: fill.side,
        text: `${fill.side === "buy" ? "B" : "S"} ${formatQty(fill.size)}`,
      }));
    return JSON.stringify(specs);
  }, [fills, symbol]);

  useEffect(() => {
    controller?.setFills(JSON.parse(fillsKey) as FillMarkerSpec[]);
  }, [controller, fillsKey]);

  useEffect(() => {
    const onFsChange = () => setFullscreen(document.fullscreenElement === panelRef.current);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    const el = panelRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        if (document.fullscreenElement) await document.exitFullscreen();
        await el.requestFullscreen();
      }
    } catch (err) {
      console.warn("fullscreen failed", err);
    }
  };

  const toggleIndicator = useCallback((id: IndicatorId) => {
    setIndicators((active) => (active.includes(id) ? active.filter((item) => item !== id) : [...active, id]));
  }, []);

  const snapshot = useCallback(() => {
    if (!controller) return;
    const link = document.createElement("a");
    link.href = controller.screenshot();
    link.download = `${symbol}-${interval}.png`;
    link.click();
  }, [controller, interval, symbol]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-chart-bg">
      <ChartToolbar
        interval={interval}
        onIntervalChange={setInterval}
        chartType={chartType}
        onChartTypeChange={setChartType}
        activeIndicators={indicators}
        onToggleIndicator={toggleIndicator}
        onSnapshot={snapshot}
        fullscreen={fullscreen}
        onToggleFullscreen={() => void toggleFullscreen()}
        end={toolbarEnd}
      />
      <div className="flex min-h-0 flex-1">
        <div ref={panelRef} className="flex min-h-0 min-w-0 flex-1 flex-col bg-chart-panel">
          <div className="flex min-h-0 flex-1">
            <DrawingRail
              tool={tool}
              onToolChange={setTool}
              magnet={magnet}
              onToggleMagnet={() => setMagnet((on) => !on)}
              drawingsVisible={drawingsVisible}
              onToggleDrawingsVisible={() => setDrawingsVisible((v) => !v)}
              drawingCount={drawingCount}
              onClearDrawings={() => controller?.drawings.clear()}
            />
            <div className="relative min-h-0 min-w-0 flex-1 bg-chart-panel">
            <ChartLegend
              symbol={ticker.symbol}
              interval={interval}
              ohlc={ohlc}
              bid={ticker.bid}
              ask={ticker.ask}
              precision={pricePrecision}
              indicators={indicatorLegend}
              seriesVisible={seriesVisible}
              onToggleSeries={() => setSeriesVisible((v) => !v)}
              onToggleIndicatorVisible={(id, visible) => {
                controller?.setIndicatorVisible(id, visible);
                setLegendTick((n) => n + 1);
              }}
              onRemoveIndicator={toggleIndicator}
              onTradeClick={(next) => {
                setOrderSideFocus(next);
                onTrade?.(next);
              }}
            />
            <div ref={containerRef} className="absolute inset-0 bg-chart-panel" />
            <BarCountdown controller={controller} interval={interval} />
            {tool && (
              <div className="pointer-events-none absolute bottom-10 left-1/2 z-10 -translate-x-1/2 rounded-md bg-chart-hover px-3 py-1.5 text-body text-chart-text shadow-lg">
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
            {fullscreen && (
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                className="absolute right-3 top-3 z-20 rounded bg-chart-raised px-2.5 py-1 text-[12px] text-chart-text hover:bg-chart-hover"
              >
                Exit full screen
              </button>
            )}
            {loading && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-body text-chart-muted">
                Loading chart…
              </div>
            )}
            </div>
          </div>
          <ChartFooter
            onRange={onRange}
            scaleMode={scaleMode}
            onScaleModeChange={setScaleMode}
            autoScale={autoScale}
            onAutoScale={() => setAutoScale((on) => !on)}
          />
        </div>
        {side}
      </div>
      {below}
    </div>
  );
}
