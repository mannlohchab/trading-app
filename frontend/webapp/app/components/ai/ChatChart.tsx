// Charts inside the AI chat. When the assistant charts a pair (control_chart, show_chart) the
// result appears right in the conversation as a live mini chart: candles rise in from left to
// right, indicator lines draw themselves, levels and trendlines sweep across, then the price tags
// land. An "Open chart" button takes the user to the full Chart page (the assistant opens it
// itself only when asked to). Drawn as SVG at the measured pixel width so labels stay crisp;
// everything animates with transform, opacity or stroke offsets only (see "Chat charts" in app.css).
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { ChartCommandData, ChartData } from "../../lib/api/ai";
import { fetchCandles, pairCaption, pairTicker, registerExchange } from "../../lib/api/market";
import { formatDateTime, formatPct, formatPrice } from "../../lib/format";
import type { Candle, Interval } from "../../lib/types";
import { useTradingStore } from "../../lib/trading-store";
import { computeIndicator, indicatorDef, isIndicatorId, resolveParams, type IndicatorId } from "../chart/indicators";
import type { BlockActions } from "./AiBlocks";

// ---- Model ----------------------------------------------------------------------------------------

type Point = { time: number; price: number };
type Tone = "support" | "resistance" | "accent" | "neutral";
type Series = (number | null)[];
type Line = { key: string; label?: string; color: string; values: Series };
type Pane = { key: string; label: string; lines: Line[]; hist?: Series; guides?: number[] };
type Mark =
  | { kind: "level"; price: number; tone: Tone }
  | { kind: "line"; a: Point; b: Point; extend: boolean; tone: Tone }
  | { kind: "rect"; a: Point; b: Point; tone: Tone }
  | { kind: "note"; at: Point; text: string; tone: Tone };

/** Everything one chat chart draws. Series are aligned with `bars` (oldest first). */
type ChartModel = {
  bars: Candle[];
  precision: number;
  style: "candle" | "line";
  overlays: Line[];
  volume: boolean;
  panes: Pane[];
  marks: Mark[];
};

const TONE: Record<Tone, string> = {
  support: "var(--color-ex-up)",
  resistance: "var(--color-ex-down)",
  accent: "var(--color-aurora-teal)",
  neutral: "#bf5af2",
};

const LINE_COLORS = ["#2962ff", "#ff9800", "#ab47bc"];

// ---- Candles --------------------------------------------------------------------------------------

/** Candles shown at most; the rest of what is loaded warms the indicators up. */
const MAX_SHOWN = 120;
/** The backend computes trendlines on 200 candles, so their anchors fall inside what is loaded. */
const MIN_LOADED = 200;

type Loaded = { candles: Candle[]; pricePrecision: number };
const cache = new Map<string, { at: number; promise: Promise<Loaded> }>();

/** Candles for a chat chart; a minute's cache, so re-opening a chat doesn't refetch every chart. */
function loadCandles(symbol: string, interval: Interval, limit: number): Promise<Loaded> {
  const key = `${symbol}:${interval}:${limit}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.promise;
  const promise = fetchCandles(symbol, interval, limit);
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

const INTERVALS: readonly string[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

// ---- Geometry helpers ----------------------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A time as a fractional bar index: interpolated between bars, extrapolated past either end. */
function indexOfTime(bars: Candle[], t: number): number {
  const n = bars.length;
  const step = n > 1 ? bars[n - 1]!.time - bars[n - 2]!.time || 1 : 1;
  if (t >= bars[n - 1]!.time) return n - 1 + (t - bars[n - 1]!.time) / step;
  if (t <= bars[0]!.time) return (t - bars[0]!.time) / step;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.time <= t) lo = mid;
    else hi = mid;
  }
  const span = bars[hi]!.time - bars[lo]!.time || 1;
  return lo + (t - bars[lo]!.time) / span;
}

/** `M`/`L` path through a series, broken where it has no value. */
function seriesPath(values: Series, x: (i: number) => number, y: (v: number) => number): string {
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (v == null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** Spreads price tags apart vertically so they never overlap. */
function spread<T extends { y: number }>(tags: T[], gap: number, top: number, bottom: number): T[] {
  const sorted = [...tags].sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) sorted[i]!.y = Math.max(sorted[i]!.y, sorted[i - 1]!.y + gap);
  const overflow = (sorted.at(-1)?.y ?? 0) - bottom;
  if (overflow > 0) for (const t of sorted) t.y -= overflow;
  for (const t of sorted) t.y = Math.max(top, t.y);
  return sorted;
}

const delay = (ms: number) => ({ "--d": `${Math.round(ms)}ms` }) as CSSProperties;

// ---- The plot -------------------------------------------------------------------------------------

const GUTTER = 62;
const PRICE_H = 184;
const PANE_H = 50;
const TOP = 12;

type Frame = { start: number; shown: Candle[]; step: number; plotW: number; x: (i: number) => number };

function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** The animated SVG body. Memoised on the model and width, so hovering never re-runs the entrance. */
const PlotBody = memo(function PlotBody({ model, frame, width, height }: { model: ChartModel; frame: Frame; width: number; height: number }) {
  const { shown, start, step, plotW, x } = frame;
  const n = shown.length;
  const slice = (s: Series) => s.slice(start);

  // Price range: the candles and overlays on screen, plus marks that sit near them.
  const lows = shown.map((b) => b.low);
  const highs = shown.map((b) => b.high);
  for (const o of model.overlays) for (const v of slice(o.values)) if (v != null && Number.isFinite(v)) (lows.push(v), highs.push(v));
  let min = Math.min(...lows);
  let max = Math.max(...highs);
  const near = (p: number) => p >= min - (max - min) * 0.35 && p <= max + (max - min) * 0.35;
  const levels = model.marks.filter((m): m is Extract<Mark, { kind: "level" }> => m.kind === "level" && near(m.price));
  for (const l of levels) (min = Math.min(min, l.price), max = Math.max(max, l.price));
  const pad = (max - min) * 0.08 || Math.abs(max) * 0.001 || 1;
  const priceBottom = TOP + PRICE_H;
  const y = (p: number) => TOP + ((max + pad - p) / (max - min + 2 * pad)) * PRICE_H;
  const ix = (t: number) => indexOfTime(model.bars, t) - start;
  const xi = (i: number) => (i + 0.5) * step;

  const last = shown[n - 1]!;
  const up = last.close >= (shown[n - 2]?.close ?? last.open);
  const body = Math.max(1, Math.min(9, step * 0.62));
  // The entrance: candles sweep in over ~650ms, then lines draw, then marks, then tags.
  const candleDelay = (i: number) => 60 + (i / n) * 650;

  const maxVol = model.volume ? Math.max(...shown.map((b) => b.volume), 0) : 0;

  const tags = spread(
    [
      { key: "last", y: y(last.close), text: formatPrice(last.close, model.precision), color: up ? "var(--color-ex-up)" : "var(--color-ex-down)", solid: true },
      ...levels.map((l, i) => ({ key: `lv${i}`, y: y(l.price), text: formatPrice(l.price, model.precision), color: TONE[l.tone], solid: false })),
    ],
    15,
    TOP + 6,
    priceBottom - 6,
  );

  return (
    <>
      <defs>
        <clipPath id={`cc-clip-${frame.plotW}-${height}`}>
          <rect x={0} y={0} width={plotW} height={height} />
        </clipPath>
        <linearGradient id="cc-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: "var(--color-aurora-teal)", stopOpacity: 0.28 }} />
          <stop offset="100%" style={{ stopColor: "var(--color-aurora-teal)", stopOpacity: 0 }} />
        </linearGradient>
      </defs>

      {/* Grid */}
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} x1={0} x2={plotW} y1={TOP + PRICE_H * f} y2={TOP + PRICE_H * f} className="stroke-fg/[0.045]" strokeWidth={1} />
      ))}
      <line x1={plotW + 0.5} x2={plotW + 0.5} y1={0} y2={height} className="stroke-fg/[0.06]" strokeWidth={1} />

      <g clipPath={`url(#cc-clip-${frame.plotW}-${height})`}>
        {/* Volume along the bottom of the price pane */}
        {maxVol > 0 &&
          shown.map((b, i) => {
            const h = (b.volume / maxVol) * PRICE_H * 0.18;
            return (
              <rect
                key={`v${i}`}
                className="cc-vol"
                style={{ ...delay(candleDelay(i)), fill: b.close >= b.open ? "var(--color-ex-up)" : "var(--color-ex-down)" }}
                x={x(i) - body / 2}
                y={priceBottom - h}
                width={body}
                height={Math.max(0.5, h)}
                opacity={0.22}
              />
            );
          })}

        {/* Price */}
        {model.style === "line" ? (
          <>
            <path
              className="cc-fade"
              style={delay(500)}
              d={`${seriesPath(shown.map((b) => b.close), x, y)}L${x(n - 1).toFixed(1)},${priceBottom}L${x(0).toFixed(1)},${priceBottom}Z`}
              fill="url(#cc-area)"
            />
            <path className="cc-draw" style={{ ...delay(60), stroke: "var(--color-ex-text)" }} pathLength={1} d={seriesPath(shown.map((b) => b.close), x, y)} fill="none" strokeWidth={1.6} strokeLinejoin="round" />
          </>
        ) : (
          shown.map((b, i) => {
            const color = b.close >= b.open ? "var(--color-ex-up)" : "var(--color-ex-down)";
            const top = y(Math.max(b.open, b.close));
            return (
              <g key={i} className="cc-candle" style={delay(candleDelay(i))}>
                <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} style={{ stroke: color }} strokeWidth={1} />
                <rect x={x(i) - body / 2} width={body} y={top} height={Math.max(1, Math.abs(y(b.open) - y(b.close)))} rx={body > 4 ? 1 : 0} style={{ fill: color }} />
              </g>
            );
          })
        )}

        {/* Indicator overlays draw themselves */}
        {model.overlays.map((o, k) => (
          <path key={o.key} className="cc-draw" style={delay(520 + k * 110)} pathLength={1} d={seriesPath(slice(o.values), x, y)} fill="none" stroke={o.color} strokeWidth={1.3} strokeLinejoin="round" opacity={0.95} />
        ))}

        {/* The assistant's marks */}
        {model.marks.map((m, k) => {
          const d = delay(820 + k * 90);
          const color = TONE[m.tone];
          if (m.kind === "level") {
            if (!near(m.price)) return null;
            return (
              <g key={k} className="cc-sweep" style={d}>
                <line x1={0} x2={plotW} y1={y(m.price)} y2={y(m.price)} style={{ stroke: color }} strokeWidth={1.2} strokeDasharray="5 4" />
              </g>
            );
          }
          if (m.kind === "line") {
            const i1 = ix(m.a.time);
            const i2 = ix(m.b.time);
            if (!Number.isFinite(i1) || !Number.isFinite(i2) || i1 === i2) return null;
            const slope = (m.b.price - m.a.price) / (i2 - i1);
            const endI = m.extend ? Math.max(i2, n + 2) : i2;
            const endP = m.b.price + slope * (endI - i2);
            return (
              <g key={k}>
                <path className="cc-draw" style={{ ...d, stroke: color }} pathLength={1} d={`M${xi(i1).toFixed(1)},${y(m.a.price).toFixed(1)}L${xi(endI).toFixed(1)},${y(endP).toFixed(1)}`} fill="none" strokeWidth={1.6} strokeLinecap="round" />
                <circle className="cc-pop" style={{ ...delay(1100 + k * 90), fill: color }} cx={xi(i1)} cy={y(m.a.price)} r={2.6} />
                <circle className="cc-pop" style={{ ...delay(1180 + k * 90), fill: color }} cx={xi(i2)} cy={y(m.b.price)} r={2.6} />
              </g>
            );
          }
          if (m.kind === "rect") {
            const xa = xi(ix(m.a.time));
            const xb = xi(ix(m.b.time));
            return (
              <rect
                key={k}
                className="cc-fade"
                style={{ ...d, fill: color, stroke: color }}
                x={Math.min(xa, xb)}
                y={Math.min(y(m.a.price), y(m.b.price))}
                width={Math.abs(xb - xa)}
                height={Math.abs(y(m.a.price) - y(m.b.price))}
                fillOpacity={0.1}
                strokeOpacity={0.6}
              />
            );
          }
          const nx = clamp(xi(ix(m.at.time)), 4, plotW - 4);
          const w = Math.min(160, m.text.length * 6.2 + 14);
          const left = clamp(nx - w / 2, 2, plotW - w - 2);
          const ny = clamp(y(m.at.price) - 22, 2, priceBottom - 18);
          return (
            <g key={k} className="cc-pop" style={d}>
              <rect x={left} y={ny} width={w} height={17} rx={8.5} className="fill-ex-panel-2" style={{ stroke: color }} strokeOpacity={0.7} />
              <text x={left + w / 2} y={ny + 12} textAnchor="middle" className="fill-ex-text text-[10.5px]">
                {m.text}
              </text>
            </g>
          );
        })}

        {/* Last price: a dot with a slow ping */}
        <circle className="cc-ping" style={{ ...delay(1300), fill: up ? "var(--color-ex-up)" : "var(--color-ex-down)" }} cx={x(n - 1)} cy={y(last.close)} r={3} />
        <circle className="cc-pop" style={{ ...delay(1000), fill: up ? "var(--color-ex-up)" : "var(--color-ex-down)" }} cx={x(n - 1)} cy={y(last.close)} r={2.8} />
      </g>

      {/* Price tags on the right edge */}
      {tags.map((t, k) => (
        <g key={t.key} className="cc-tag" style={delay(t.solid ? 950 : 1050 + k * 60)}>
          <rect x={plotW + 4} y={t.y - 8} width={GUTTER - 8} height={16} rx={4} style={t.solid ? { fill: t.color } : { fill: "var(--color-ex-panel-2)", stroke: t.color }} strokeOpacity={0.8} />
          <text x={plotW + 4 + (GUTTER - 8) / 2} y={t.y + 3.5} textAnchor="middle" className={`font-mono text-[10px] ${t.solid ? "fill-ex-bg" : "fill-ex-text"}`}>
            {t.text}
          </text>
        </g>
      ))}

      {/* Oscillator panes */}
      {model.panes.map((p, k) => {
        const top = priceBottom + 10 + k * PANE_H;
        const h = PANE_H - 10;
        const vals = [...p.lines.flatMap((l) => slice(l.values)), ...(p.hist ? slice(p.hist) : []), ...(p.guides ?? [])].filter((v): v is number => v != null && Number.isFinite(v));
        if (!vals.length) return null;
        const lo = Math.min(...vals);
        const hi = Math.max(...vals);
        const py = (v: number) => top + ((hi - v) / (hi - lo || 1)) * h;
        const zero = py(clamp(0, lo, hi));
        return (
          <g key={p.key}>
            <line x1={0} x2={plotW} y1={top - 5} y2={top - 5} className="stroke-fg/[0.06]" strokeWidth={1} />
            {p.guides?.map((g) => (
              <line key={g} x1={0} x2={plotW} y1={py(g)} y2={py(g)} className="stroke-fg/[0.12]" strokeWidth={1} strokeDasharray="2 3" />
            ))}
            {p.hist &&
              slice(p.hist).map((v, i) =>
                v == null ? null : (
                  <rect
                    key={i}
                    className="cc-hist"
                    style={{ ...delay(candleDelay(i)), fill: v >= 0 ? "var(--color-ex-up)" : "var(--color-ex-down)" }}
                    x={x(i) - body / 2}
                    y={Math.min(zero, py(v))}
                    width={body}
                    height={Math.max(0.5, Math.abs(py(v) - zero))}
                    opacity={0.45}
                  />
                ),
              )}
            {p.lines.map((l, j) => (
              <path key={l.key} className="cc-draw" style={delay(600 + j * 110)} pathLength={1} d={seriesPath(slice(l.values), x, py)} fill="none" stroke={l.color} strokeWidth={1.25} />
            ))}
            <text x={6} y={top + 6} className="fill-ex-muted text-[10px]">
              {p.label}
            </text>
          </g>
        );
      })}
    </>
  );
});

/** Plot plus a hover crosshair that reads out the candle under the pointer. */
function Plot({ model, onHover, label }: { model: ChartModel; onHover: (bar: Candle | null) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const [hover, setHover] = useState<number | null>(null);
  const height = TOP + PRICE_H + model.panes.length * PANE_H + 6;

  const frame = useMemo<Frame | null>(() => {
    const plotW = width - GUTTER;
    if (plotW < 80 || model.bars.length < 2) return null;
    const count = clamp(Math.floor(plotW / 5.5), Math.min(30, model.bars.length), Math.min(MAX_SHOWN, model.bars.length));
    const start = model.bars.length - count;
    const step = plotW / count;
    return { start, shown: model.bars.slice(start), step, plotW, x: (i: number) => (i + 0.5) * step };
  }, [width, model]);

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {frame && (
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={label}
          className="block touch-pan-y select-none"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const px = e.clientX - box.left;
            if (px > frame.plotW) {
              setHover(null);
              onHover(null);
              return;
            }
            const i = clamp(Math.floor(px / frame.step), 0, frame.shown.length - 1);
            setHover(i);
            onHover(frame.shown[i]!);
          }}
          onPointerLeave={() => {
            setHover(null);
            onHover(null);
          }}
        >
          <PlotBody model={model} frame={frame} width={width} height={height} />
          {hover != null && (
            <line x1={frame.x(hover)} x2={frame.x(hover)} y1={0} y2={height} style={{ stroke: "var(--color-ex-crosshair)" }} strokeWidth={1} strokeDasharray="3 3" pointerEvents="none" />
          )}
        </svg>
      )}
      {/* Overlay legend, TradingView style */}
      {frame && (model.overlays.some((o) => o.label) || model.volume) && (
        <div className="cc-legend pointer-events-none absolute left-2 top-1 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10.5px] font-medium" style={{ maxWidth: frame.plotW - 12 }}>
          {model.overlays
            .filter((o) => o.label)
            .map((o) => (
              <span key={o.key} style={{ color: o.color }}>
                {o.label}
              </span>
            ))}
          {model.volume && <span className="text-ex-muted">Vol</span>}
        </div>
      )}
    </div>
  );
}

// ---- The card -------------------------------------------------------------------------------------

const ArrowOut = () => (
  <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M5.5 10.5 11 5M6 5h5v5" />
  </svg>
);

function ChartCard({
  symbol,
  timeframe,
  model,
  status,
  change,
  summary,
  applied,
  actions,
}: {
  symbol: string;
  timeframe: string;
  model: ChartModel | null;
  status: "loading" | "error" | "ready";
  /** Change shown in the header, with what it is measured over. */
  change?: { value: number; title: string };
  summary?: string[];
  /** The change is on the user's chart too (control_chart). */
  applied?: boolean;
  actions: ReactNode;
}) {
  const [hover, setHover] = useState<Candle | null>(null);
  const last = model?.bars.at(-1);
  const ticker = pairTicker(symbol);
  const name = pairCaption(symbol);
  const label = `${ticker} ${timeframe} chart${model?.overlays.length ? ` with ${model.overlays.map((o) => o.label).filter(Boolean).join(", ")}` : ""}`;

  return (
    <div className="chat-chart relative overflow-hidden rounded-2xl border border-fg/[0.07] bg-ex-panel shadow-[inset_0_1px_0_color-mix(in_srgb,var(--color-fg)_5%,transparent),0_18px_40px_-24px_color-mix(in_srgb,var(--color-ex-shade)_90%,transparent)]">
      <div className="flex items-center gap-2 px-3.5 pb-1.5 pt-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-semibold text-ex-text">{ticker}</span>
            {name && <span className="truncate text-label text-ex-muted">{name}</span>}
            <span className="shrink-0 rounded-md bg-fg/[0.06] px-1.5 py-px font-mono text-micro text-ex-muted">
              {timeframe}
            </span>
          </div>
        </div>
        <div className="ml-auto shrink-0 text-right font-mono text-label tabular-nums">
          {hover ? (
            <span className="text-ex-muted">
              {formatDateTime(hover.time)} · <span className={hover.close >= hover.open ? "text-ex-up" : "text-ex-down"}>{formatPrice(hover.close, model?.precision)}</span>
            </span>
          ) : last ? (
            <>
              <span className="text-ex-text">{formatPrice(last.close, model?.precision)}</span>{" "}
              {change && (
                <span title={change.title} className={change.value > 0 ? "text-ex-up" : change.value < 0 ? "text-ex-down" : "text-ex-muted"}>
                  {formatPct(change.value)}
                </span>
              )}
            </>
          ) : null}
        </div>
      </div>

      <div className="px-1.5">
        {status === "ready" && model ? (
          <Plot model={model} onHover={setHover} label={label} />
        ) : status === "error" ? (
          <div className="grid h-[150px] place-items-center px-4 text-center text-label text-ex-muted">Couldn't load candles for {symbol} right now.</div>
        ) : (
          <div className="relative h-[184px] px-2 pt-3" aria-label={`Loading ${name} chart`}>
            <div className="skeleton h-full w-full rounded-xl" />
            <svg viewBox="0 0 200 60" preserveAspectRatio="none" className="absolute inset-x-6 top-1/2 h-16 w-[calc(100%-3rem)] -translate-y-1/2 opacity-40" aria-hidden>
              <path className="cc-loading-line" pathLength={1} d="M0,45 C20,40 30,20 50,28 S80,50 100,30 S140,8 160,20 S190,30 200,14" fill="none" style={{ stroke: "var(--color-aurora-teal)" }} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
        )}
      </div>

      {summary && summary.length > 0 && (
        <div className="stagger flex flex-wrap gap-1.5 px-3.5 pt-2" style={{ "--reveal-delay": "900ms" } as CSSProperties}>
          {summary.slice(0, 6).map((line, i) => (
            <span key={i} className="inline-flex items-center gap-1 rounded-full bg-fg/[0.045] px-2 py-0.5 text-micro text-ex-text ring-1 ring-inset ring-fg/[0.05]">
              <svg viewBox="0 0 16 16" className="size-3 text-ex-up" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="m3.5 8.5 3 3 6-7" />
              </svg>
              {line}
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 px-3.5 pb-3 pt-2.5">
        {applied && (
          <span className="mr-auto inline-flex items-center gap-1.5 text-micro text-ex-muted">
            <span aria-hidden className="size-1.5 rounded-full bg-[#ffc46b] shadow-[0_0_8px_#ffc46b]" />
            Applied to your chart
          </span>
        )}
        <span className={applied ? "" : "ml-auto"} />
        {actions}
      </div>
    </div>
  );
}

function OpenChartButton({ onClick, timeframe }: { onClick: () => void; timeframe: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="press sheen sheen--aurora inline-flex h-7 items-center gap-1.5 rounded-full bg-ex-text px-3 text-label font-semibold text-ex-bg shadow-[0_0_0_0_transparent] hover:bg-fg hover:shadow-[0_0_18px_-2px_color-mix(in_srgb,var(--color-fg)_45%,transparent)]"
    >
      Open {timeframe} chart
      <ArrowOut />
    </button>
  );
}

const GHOST = "press inline-flex h-7 items-center rounded-full px-2.5 text-label text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text";

// ---- Block adapters -------------------------------------------------------------------------------

/** A change the assistant made to the user's chart (control_chart), drawn in the chat. */
export function ChartCommandChart({ data, actions }: { data: ChartCommandData; actions: BlockActions }) {
  const { interval } = useTradingStore();
  // Without a timeframe the command kept the user's own; show that one.
  const [timeframe] = useState<Interval>(() => (data.timeframe && INTERVALS.includes(data.timeframe) ? (data.timeframe as Interval) : interval));
  const symbol = data.symbol.toUpperCase();

  const wanted = useMemo(
    () =>
      (data.indicators?.add ?? [])
        .filter((r): r is { id: IndicatorId; params?: number[] } => isIndicatorId(r.id))
        .map((r) => ({ id: r.id, settings: r.params?.length ? { params: r.params } : undefined })),
    [data.indicators],
  );
  const warmup = Math.max(0, ...wanted.map((w) => resolveParams(w.id, w.settings).reduce((a, b) => a + b, 0)));
  const limit = Math.min(500, Math.max(MIN_LOADED, MAX_SHOWN + warmup));

  const [loaded, setLoaded] = useState<Loaded | "error" | null>(null);
  useEffect(() => {
    let live = true;
    if (data.exchange) registerExchange(symbol, data.exchange.toUpperCase());
    loadCandles(symbol, timeframe, limit).then(
      (r) => live && setLoaded(r.candles.length >= 2 ? r : "error"),
      () => live && setLoaded("error"),
    );
    return () => {
      live = false;
    };
  }, [symbol, data.exchange, timeframe, limit]);

  const model = useMemo<ChartModel | null>(() => {
    if (!loaded || loaded === "error") return null;
    const bars = loaded.candles;
    const overlays: Line[] = [];
    const panes: Pane[] = [];
    let volume = false;
    for (const { id, settings } of wanted) {
      const def = indicatorDef(id);
      const label = `${def.short} ${resolveParams(id, settings).join(", ")}`;
      if (id === "VOL") {
        volume = true;
        continue;
      }
      const plots = computeIndicator(id, bars, settings);
      if (def.pane === "main") {
        // Two of the same indicator (EMA 20 and EMA 50) share plot keys, so the position makes them unique.
        plots.forEach((p, k) => overlays.push({ key: `${overlays.length}:${p.key}`, color: p.color, values: p.values, label: k === 0 ? label : undefined }));
      } else {
        panes.push({
          key: `${panes.length}:${id}`,
          label,
          lines: plots.filter((p) => p.type === "line").map((p) => ({ key: p.key, color: p.color, values: p.values })),
          hist: plots.find((p) => p.type === "histogram")?.values,
          guides: plots.find((p) => p.levels)?.levels ?? (id === "MACD" ? [0] : undefined),
        });
      }
    }
    const marks: Mark[] = [];
    for (const d of data.drawings ?? []) {
      const pts = (d.points ?? []).filter((p) => Number.isFinite(p.time) && Number.isFinite(p.price));
      const tone: Tone = d.color in TONE ? d.color : "neutral";
      // The small chart in the chat draws every tool with the few shapes it has: a line, a level, a box, a note.
      if ((d.kind === "hline" || d.kind === "hray") && pts[0]) marks.push({ kind: "level", price: pts[0].price, tone });
      else if ((d.kind === "trend" || d.kind === "ray" || d.kind === "extended" || d.kind === "arrow" || d.kind === "measure" || d.kind === "channel") && pts.length >= 2) {
        marks.push({ kind: "line", a: pts[0]!, b: pts[1]!, extend: d.kind === "ray" || d.kind === "extended", tone });
      } else if (d.kind === "rect" && pts.length >= 2) marks.push({ kind: "rect", a: pts[0]!, b: pts[1]!, tone });
      else if (d.kind === "fib" && pts.length >= 2) {
        // The swing, and its 38.2 / 50 / 61.8 % retracements as levels.
        marks.push({ kind: "line", a: pts[0]!, b: pts[1]!, extend: false, tone });
        for (const ratio of [0.382, 0.5, 0.618]) marks.push({ kind: "level", price: pts[1]!.price - (pts[1]!.price - pts[0]!.price) * ratio, tone: "neutral" });
      } else if ((d.kind === "long" || d.kind === "short") && pts.length >= 3) {
        // A trade plan: the reward box and the risk box, entry to target and entry to stop.
        const [entry, target, stop] = pts as [typeof pts[number], typeof pts[number], typeof pts[number]];
        marks.push({ kind: "rect", a: entry, b: target, tone: "support" }, { kind: "rect", a: entry, b: { time: stop.time, price: stop.price }, tone: "resistance" });
        marks.push({ kind: "level", price: entry.price, tone: "accent" });
      } else if (d.kind === "text" && pts[0]) marks.push({ kind: "note", at: pts[0], text: (d.text ?? "").slice(0, 40) || "Note", tone });
      else if (d.kind === "callout" && pts[0]) marks.push({ kind: "note", at: pts[1] ?? pts[0], text: (d.text ?? "").slice(0, 40) || "Note", tone });
    }
    const style = data.chartType === "line" || data.chartType === "area" ? "line" : "candle";
    return { bars, precision: loaded.pricePrecision, style, overlays, volume, panes: panes.slice(0, 2), marks };
  }, [loaded, wanted, data.drawings, data.chartType]);

  const change = useMemo(() => {
    if (!model) return undefined;
    const shown = model.bars.slice(-MAX_SHOWN);
    const first = shown[0]!.open;
    return { value: first ? ((shown.at(-1)!.close - first) / first) * 100 : 0, title: `Change over the last ${shown.length} candles` };
  }, [model]);

  return (
    <ChartCard
      symbol={symbol}
      timeframe={timeframe}
      model={model}
      status={loaded === "error" ? "error" : model ? "ready" : "loading"}
      change={change}
      summary={data.summary}
      applied
      actions={
        <>
          {actions.applyChart && (
            <button type="button" onClick={() => actions.applyChart?.(data)} className={GHOST} title="Put these changes on your chart again">
              Apply again
            </button>
          )}
          <OpenChartButton timeframe={timeframe} onClick={() => actions.openPair(symbol, timeframe)} />
        </>
      }
    />
  );
}

/** A picture the assistant drew for the chat (show_chart): its candles come with the block. */
export function ChartBlockChart({ c, actions }: { c: ChartData; actions: BlockActions }) {
  const model = useMemo<ChartModel | null>(() => {
    if (c.candles.length < 2) return null;
    const bars: Candle[] = c.candles.map(([time, open, high, low, close]) => ({ time, open, high, low, close, volume: 0 }));
    return {
      bars,
      precision: c.pricePrecision,
      style: c.chartType === "line" ? "line" : "candle",
      overlays: c.lines.map((l, i) => ({ key: `${i}:${l.id}`, label: l.label, color: LINE_COLORS[i % LINE_COLORS.length]!, values: l.values })),
      volume: false,
      panes: [],
      marks: c.levels.map((l) => ({ kind: "level" as const, price: l.price, tone: l.kind })),
    };
  }, [c]);
  if (!model) return null;
  return (
    <ChartCard
      symbol={c.symbol}
      timeframe={c.timeframe}
      model={model}
      status="ready"
      change={{ value: c.changePercent, title: "Change over the period shown" }}
      actions={
        <>
          {c.levels.length > 0 && (
            <button type="button" onClick={() => actions.drawLevels(c.symbol, c.levels)} className={GHOST}>
              Draw levels on chart
            </button>
          )}
          <OpenChartButton timeframe={c.timeframe} onClick={() => actions.openPair(c.symbol, c.timeframe)} />
        </>
      }
    />
  );
}
