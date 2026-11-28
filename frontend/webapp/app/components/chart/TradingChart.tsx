// The terminal's chart, drawn with TradingView Lightweight Charts. History comes from
// `/api/v1/market/candles` (more is loaded as you scroll back), the forming bar from the market
// WebSocket's candle stream, and between candle updates from the streamed last price.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EXCHANGE, fetchCandles } from "../../lib/api/market";
import { subscribeCandles } from "../../lib/api/socket";
import { formatPrice, formatQty } from "../../lib/format";
import { useTradingStore } from "../../lib/trading-store";
import type { Candle } from "../../lib/types";
import {
  ChartController,
  isChartType,
  type ChartType,
  type FillMarkerSpec,
  type PriceLineSpec,
} from "./chart-controller";
import { CHART_THEME } from "./chart-theme";
import { ChartLegend, type OhlcSnapshot } from "./ChartLegend";
import { ChartToolbar } from "./ChartToolbar";
import { DEFAULT_INDICATORS, isIndicatorId, type IndicatorId } from "./indicators";
import { intervalMs } from "./period";

/** Bars per request; the backend serves at most 1000. */
const PAGE_SIZE = 500;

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
  bar && { open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume };

export function TradingChart() {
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

    fetchCandles(symbol, interval, PAGE_SIZE, undefined, abort.signal)
      .then(({ candles }) => {
        if (disposed) return;
        controller.setBars(candles);
        hasMore = candles.length >= PAGE_SIZE;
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
  }, [controller, indicators]);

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
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden border-r border-ex-border bg-chart-bg">
      <div ref={panelRef} className="flex min-h-0 min-w-0 flex-1 flex-col bg-chart-panel">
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
        />
        <div className="relative min-h-0 flex-1 bg-chart-panel">
          <ChartLegend
            symbol={ticker.symbol}
            interval={interval}
            ohlc={ohlc}
            bid={ticker.bid}
            ask={ticker.ask}
            precision={pricePrecision}
            seriesVisible={seriesVisible}
            onToggleSeries={() => setSeriesVisible((v) => !v)}
            onTradeClick={setOrderSideFocus}
          />
          <div ref={containerRef} className="absolute inset-0 bg-chart-panel" />
          {loading && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-xs text-chart-muted">
              Loading chart…
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
