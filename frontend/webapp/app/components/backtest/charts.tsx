// Charts for a backtest's full analysis: equity with its drawdown underneath, the price with every
// entry and exit marked (both on lightweight-charts, so they zoom and show a crosshair), the trade
// return histogram and the Monte Carlo ranges (small SVGs that follow the theme through CSS tokens).
import { useEffect, useRef } from "react";
import {
  AreaSeries,
  BaselineSeries,
  CandlestickSeries,
  ColorType,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { BacktestAnalysis } from "../../lib/api/backtest";
import { CHART_THEME, FONT_FAMILY, onChartThemeChange } from "../chart/chart-theme";

export const sec = (ms: number) => Math.floor(ms / 1000) as UTCTimestamp;

/** Lightweight-charts needs strictly increasing times: keep the last value per second. */
function increasing<T extends { time: UTCTimestamp }>(points: T[]): T[] {
  const out: T[] = [];
  for (const p of points) {
    if (out.length && out.at(-1)!.time >= p.time) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

export function baseOptions() {
  const t = CHART_THEME;
  const line = { color: t.crosshair, width: 1 as const, style: LineStyle.LargeDashed, labelBackgroundColor: t.labelBg };
  return {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: "transparent" } as const,
      textColor: t.text,
      fontFamily: FONT_FAMILY,
      fontSize: 11,
      attributionLogo: false,
      panes: { separatorColor: t.border, separatorHoverColor: t.accentSoft },
    },
    grid: { vertLines: { color: t.gridVert }, horzLines: { color: t.grid } },
    rightPriceScale: { borderVisible: false, textColor: t.text },
    crosshair: { vertLine: line, horzLine: line },
    timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
    handleScale: { axisPressedMouseMove: { time: true, price: false } },
  };
}

/** Creates a chart in `ref`, builds it, and rebuilds it when the data or the app theme changes. */
function useChart(build: (chart: IChartApi) => void, deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  const buildRef = useRef(build);
  buildRef.current = build;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let chart = createChart(el, baseOptions());
    buildRef.current(chart);
    chart.timeScale().fitContent();
    const off = onChartThemeChange(() => {
      chart.remove();
      chart = createChart(el, baseOptions());
      buildRef.current(chart);
      chart.timeScale().fitContent();
    });
    return () => {
      off();
      chart.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

/** Equity against the starting capital (green above, red below) and the drawdown pane under it. */
export function EquityChart({ analysis, className = "h-[340px]" }: { analysis: BacktestAnalysis; className?: string }) {
  return <EquityCurve points={analysis.equity} capital={analysis.performance.initialCapital} className={className} />;
}

/** The same chart from plain points, for anything with an equity history (replay sessions). */
export function EquityCurve({ points, capital, className = "h-[340px]" }: { points: { time: number; equity: number; drawdownPercent: number }[]; capital: number; className?: string }) {
  const ref = useChart(
    (chart) => {
      const t = CHART_THEME;
      const equity = chart.addSeries(BaselineSeries, {
        baseValue: { type: "price", price: capital },
        topLineColor: t.up,
        topFillColor1: withAlpha(t.up, 0.28),
        topFillColor2: withAlpha(t.up, 0.02),
        bottomLineColor: t.down,
        bottomFillColor1: withAlpha(t.down, 0.02),
        bottomFillColor2: withAlpha(t.down, 0.28),
        lineWidth: 2,
        priceLineVisible: false,
        title: "Equity",
      });
      equity.setData(increasing(points.map((p) => ({ time: sec(p.time), value: p.equity }))));
      equity.createPriceLine({ price: capital, color: t.crosshair, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: "start" });

      const dd = chart.addSeries(
        AreaSeries,
        {
          lineColor: t.down,
          topColor: withAlpha(t.down, 0.05),
          bottomColor: withAlpha(t.down, 0.35),
          lineWidth: 1,
          priceLineVisible: false,
          priceFormat: { type: "custom", formatter: (v: number) => `${v.toFixed(1)}%` },
          invertFilledArea: true,
          title: "Drawdown",
        } as Parameters<typeof chart.addSeries<"Area">>[1],
        1,
      );
      dd.setData(increasing(points.map((p) => ({ time: sec(p.time), value: p.drawdownPercent }))));
      chart.panes()[1]?.setHeight(96);
    },
    [points, capital],
  );
  return <div ref={ref} className={`w-full ${className}`} aria-label="Equity curve with drawdown" role="img" />;
}

/** Price candles with each entry (arrow) and exit (dot, green for a win, red for a loss). */
export function PriceTradesChart({ analysis, className = "h-[340px]" }: { analysis: BacktestAnalysis; className?: string }) {
  const ref = useChart(
    (chart) => {
      const t = CHART_THEME;
      const price = analysis.price;
      if (!price) return;
      const candles = chart.addSeries(CandlestickSeries, {
        upColor: t.up,
        downColor: t.down,
        wickUpColor: t.up,
        wickDownColor: t.down,
        borderVisible: false,
        priceLineVisible: false,
      });
      candles.setData(increasing(price.candles.map(([time, open, high, low, close]) => ({ time: sec(time), open, high, low, close }))));
      const markers: SeriesMarker<Time>[] = price.markers.map((m) => {
        const short = m.side === "SHORT";
        if (m.kind === "entry") {
          return {
            time: sec(m.time),
            position: short ? "aboveBar" : "belowBar",
            shape: short ? "arrowDown" : "arrowUp",
            color: t.accent,
            size: 0.8,
          };
        }
        return {
          time: sec(m.time),
          position: short ? "belowBar" : "aboveBar",
          shape: "circle",
          color: (m.profit ?? 0) >= 0 ? t.up : t.down,
          size: 0.6,
        };
      });
      createSeriesMarkers(candles, markers);
    },
    [analysis],
  );
  if (!analysis.price) return <p className="py-16 text-center text-body text-ex-muted">The price history for this run isn't available.</p>;
  return <div ref={ref} className={`w-full ${className}`} aria-label="Price chart with trade entries and exits" role="img" />;
}

export function withAlpha(color: string, alpha: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) return color;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Trade returns in bins; losing bins red, winning green, the zero line marked. */
export function ReturnHistogram({ distribution }: { distribution: BacktestAnalysis["distribution"] }) {
  const { bins } = distribution;
  if (!bins.length) return <p className="py-10 text-center text-body text-ex-muted">No closed trades.</p>;
  const max = Math.max(...bins.map((b) => b.count), 1);
  const W = 100 / bins.length;
  const zero = bins.findIndex((b) => b.from <= 0 && b.to > 0);
  return (
    <div>
      <div className="relative flex h-40 items-end gap-[2px]" role="img" aria-label="Distribution of trade returns">
        {bins.map((b, i) => {
          const win = b.from >= 0;
          const h = (b.count / max) * 100;
          return (
            <div key={i} className="group relative h-full flex-1" style={{ minWidth: 2 }}>
              <div
                className={`bar-grow absolute inset-x-0 bottom-0 rounded-t-[3px] ${win ? "bg-ex-up/70 group-hover:bg-ex-up" : "bg-ex-down/70 group-hover:bg-ex-down"}`}
                style={{ height: `${Math.max(h, b.count ? 2 : 0)}%`, animationDelay: `${i * 18}ms` }}
              />
              <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-ex-raised px-2 py-1 font-mono text-micro text-ex-text shadow-lg group-hover:block">
                {fmtRange(b.from, b.to)} · {b.count} trade{b.count === 1 ? "" : "s"}
              </div>
            </div>
          );
        })}
        {zero >= 0 && (
          <div aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-ex-text/40" style={{ left: `${(zero + (0 - bins[zero]!.from) / (bins[zero]!.to - bins[zero]!.from)) * W}%` }} />
        )}
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-micro text-ex-muted">
        <span>{fmtPct(bins[0]!.from)}</span>
        <span>trade return</span>
        <span>{fmtPct(bins.at(-1)!.to)}</span>
      </div>
    </div>
  );
}

const fmtPct = (v: number) => `${v > 0 ? "+" : ""}${Math.abs(v) < 10 ? v.toFixed(2) : v.toFixed(1)}%`;
const fmtRange = (a: number, b: number) => `${fmtPct(a)} to ${fmtPct(b)}`;

/**
 * A percentile range bar: the whiskers span 5th–95th, the box 25th–75th, the tick is the median,
 * and `actual` (the backtest's own value) is a dot.
 */
export function RangeBar({
  label,
  spread,
  actual,
  domain,
  invert = false,
}: {
  label: string;
  spread: { p5: number; p25: number; p50: number; p75: number; p95: number };
  actual?: number;
  domain: [number, number];
  /** For drawdowns: bigger is worse, so the bar is red. */
  invert?: boolean;
}) {
  const [lo, hi] = domain;
  // Drawdowns are magnitudes: no plus sign.
  const fmt = invert ? (v: number) => `${v.toFixed(1)}%` : fmtPct;
  const x = (v: number) => `${((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * 100}%`;
  const tone = invert ? "bg-ex-down" : "bg-ex-accent-soft";
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between text-label">
        <span className="text-ex-muted">{label}</span>
        <span className="font-mono text-ex-text">
          median {fmt(spread.p50)} <span className="text-ex-muted">· 90% within {fmt(spread.p5)} to {fmt(spread.p95)}</span>
        </span>
      </div>
      <div className="relative h-6">
        <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-ex-border-strong" />
        {lo < 0 && hi > 0 && <div className="absolute inset-y-0 w-px bg-ex-text/30" style={{ left: x(0) }} />}
        <div className={`absolute top-1/2 h-[2px] -translate-y-1/2 ${tone} opacity-50`} style={{ left: x(spread.p5), right: `calc(100% - ${x(spread.p95)})` }} />
        <div className={`absolute top-1/2 h-3 -translate-y-1/2 rounded-[3px] ${tone} opacity-70`} style={{ left: x(spread.p25), right: `calc(100% - ${x(spread.p75)})` }} />
        <div className="absolute top-1/2 h-4 w-[2px] -translate-y-1/2 bg-ex-text" style={{ left: x(spread.p50) }} />
        {actual !== undefined && (
          <div
            className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ex-panel bg-[var(--color-aurora-teal)]"
            style={{ left: x(actual) }}
            title={`This backtest: ${fmt(actual)}`}
          />
        )}
      </div>
    </div>
  );
}
