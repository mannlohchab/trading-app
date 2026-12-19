// A secondary chart in a multi-chart layout: its own pair, timeframe and live feed, drawn in the
// user's saved style. Clicking it makes it the active cell, so the toolbar, drawings and keyboard
// act on it (the full-featured chart moves there).
import { useEffect, useRef, useState } from "react";
import { fetchCandles, marketKey, pairCaption, pairTicker } from "../../lib/api/market";
import { subscribeCandles, subscribeQuotes } from "../../lib/api/socket";
import { formatPct, formatUsd } from "../../lib/format";
import type { Interval, Ticker } from "../../lib/types";
import { ChartController } from "./chart-controller";
import { savedChartType, savedIndicatorConfig, savedIndicators } from "./chart-prefs";
import { intervalLabel } from "./ChartToolbar";
import { intervalMs } from "./period";

const PAGE_SIZE = 300;

export function GridChart({
  symbol,
  interval,
  order,
  onActivate,
}: {
  symbol: string;
  interval: Interval;
  /** CSS order inside the grid (the active pane stays the first DOM child). */
  order: number;
  onActivate: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<ChartController | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [ticker, setTicker] = useState<Ticker | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = new ChartController(el, {
      chartType: savedChartType(),
      indicators: savedIndicators(),
      indicatorConfig: savedIndicatorConfig(),
    });
    setController(chart);
    return () => {
      chart.destroy();
      setController(null);
    };
  }, []);

  // History, the streamed candle, and the last price moving the forming bar between candles.
  useEffect(() => {
    if (!controller) return;
    const abort = new AbortController();
    controller.setInterval(interval);
    controller.setWatermark(symbol, `${pairTicker(symbol)} · ${intervalLabel(interval)}`);
    controller.setBars([]);
    setTicker(null);
    setState("loading");

    fetchCandles(symbol, interval, PAGE_SIZE, undefined, abort.signal)
      .then(({ candles, pricePrecision }) => {
        if (abort.signal.aborted) return;
        controller.setPrecision(pricePrecision);
        controller.setBars(candles);
        setState("ready");
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        console.warn("grid chart candles failed", err);
        setState("error");
      });

    const stopCandles = subscribeCandles([`${marketKey(symbol)}:${interval}`], (event) => {
      if (event.symbol === symbol && event.timeframe === interval) controller.updateBar(event.candle);
    });
    const stopQuotes = subscribeQuotes([marketKey(symbol)], (quote) => {
      if (quote.symbol !== symbol) return;
      setTicker(quote.ticker);
      const last = quote.ticker.last;
      const current = controller.lastBar();
      if (!current || !(last > 0)) return;
      const span = intervalMs(interval);
      const bucket = span === null ? current.time : Math.floor(Date.now() / span) * span;
      controller.updateBar(
        bucket > current.time
          ? { time: bucket, open: last, high: last, low: last, close: last, volume: 0 }
          : { ...current, close: last, high: Math.max(current.high, last), low: Math.min(current.low, last) },
      );
    });

    return () => {
      abort.abort();
      stopCandles();
      stopQuotes();
    };
  }, [controller, symbol, interval, attempt]);

  const up = (ticker?.changePct24h ?? 0) >= 0;

  return (
    // The capture listener activates the cell on any press (header or canvas) without
    // swallowing the event, so a drag on the chart still pans it.
    <div className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-ex-panel" style={{ order }} onMouseDownCapture={onActivate}>
      <button
        type="button"
        onClick={onActivate}
        aria-label={`Open ${pairTicker(symbol)} ${intervalLabel(interval)} as the active chart`}
        className="flex h-[26px] shrink-0 items-center gap-2 border-b border-ex-border px-2 text-left hover:bg-ex-panel-2"
      >
        <span className="truncate text-label font-semibold text-ex-text">{pairTicker(symbol)}</span>
        {pairCaption(symbol) && <span className="truncate text-micro text-ex-muted">{pairCaption(symbol)}</span>}
        <span className="shrink-0 text-micro text-ex-muted">{intervalLabel(interval)}</span>
        {ticker && ticker.last > 0 && (
          <span className={`ml-auto shrink-0 font-mono text-micro ${up ? "text-ex-up" : "text-ex-down"}`}>
            {formatUsd(ticker.last)} <span className="hidden md:inline">{formatPct(ticker.changePct24h)}</span>
          </span>
        )}
      </button>
      <div className="relative min-h-0 flex-1">
        <div ref={containerRef} className="absolute inset-0" />
        {state === "loading" && (
          <div className="pointer-events-none absolute inset-0 z-(--z-overlay) flex items-center justify-center">
            <span
              role="status"
              aria-label={`Loading ${symbol}`}
              className="size-4 animate-spin rounded-full border-2 border-ex-border-strong border-t-ex-accent"
            />
          </div>
        )}
        {state === "error" && (
          <div className="absolute inset-0 z-(--z-overlay) flex items-center justify-center">
            <div role="alert" className="text-center">
              <p className="text-label text-ex-muted">Couldn't load {pairTicker(symbol)}</p>
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="mt-2 h-6 rounded bg-ex-panel-2 px-2 text-label text-ex-text hover:bg-ex-hover"
              >
                Try again
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
