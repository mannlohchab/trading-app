import { useEffect, useId, useRef, useState } from "react";
import { money } from "../../lib/backtests/stats";

export interface EquityPoint {
  time: number;
  equity: number;
}

const PAD = { l: 8, r: 8, t: 10, b: 18 };

/** Equity curve as an inline SVG area chart, with a baseline at the starting value and a hover readout. */
export function EquityChart({ points, height = 200, currency = "USD", baseline, lines = [] }: { points: EquityPoint[]; height?: number; currency?: string; baseline?: number; lines?: { value: number; label: string; color: string }[] }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  // Draw at the real width so lines and text keep their size on wide screens.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setW(Math.max(240, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [points.length >= 2]);
  if (points.length < 2) return <div className="flex items-center justify-center rounded-lg border border-ex-border text-body text-ex-muted" style={{ height }}>Not enough trades to draw a curve yet.</div>;

  const t0 = points[0]!.time;
  const t1 = points[points.length - 1]!.time;
  const values = points.map((p) => p.equity).concat(baseline != null ? [baseline] : [], lines.map((l) => l.value));
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  // A batch can share a timestamp, including the initial balance and first fill.
  const byOrder = points.some((p, i) => i > 0 && p.time <= points[i - 1]!.time);
  const x = (i: number) => {
    const fraction = byOrder ? i / (points.length - 1) : (points[i]!.time - t0) / (t1 - t0);
    return PAD.l + fraction * (W - PAD.l - PAD.r);
  };
  const y = (v: number) => PAD.t + (1 - (v - lo) / span) * (height - PAD.t - PAD.b);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.equity).toFixed(1)}`).join(" ");
  const base = y(baseline ?? points[0]!.equity);
  const area = `${line} L${x(points.length - 1).toFixed(1)},${base.toFixed(1)} L${x(0).toFixed(1)},${base.toFixed(1)} Z`;
  const last = points[points.length - 1]!.equity;
  const up = last >= (baseline ?? points[0]!.equity);
  const color = up ? "var(--color-ex-up)" : "var(--color-ex-down)";
  const h = hover != null ? points[hover]! : null;

  return (
    <div ref={box} className="relative">
      <svg viewBox={`0 0 ${W} ${height}`} width={W} height={height} role="img" aria-label={`Equity curve from ${money(points[0]!.equity, currency)} to ${money(last, currency)}`} className="block max-w-full" onMouseLeave={() => setHover(null)} onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const cursor = (e.clientX - r.left) / r.width * W;
        let best = 0;
        points.forEach((_, i) => { if (Math.abs(x(i) - cursor) < Math.abs(x(best) - cursor)) best = i; });
        setHover(best);
      }}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1={PAD.l} x2={W - PAD.r} y1={base} y2={base} stroke="var(--color-ex-border-strong)" strokeDasharray="4 4" />
        {lines.map((l) => (
          <g key={l.label}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(l.value)} y2={y(l.value)} stroke={l.color} strokeOpacity="0.6" strokeDasharray="2 4" />
            <text x={W - PAD.r} y={y(l.value) + (y(l.value) < height / 2 ? 11 : -4)} textAnchor="end" fill={l.color} fontSize="10">{l.label}</text>
          </g>
        ))}
        <path d={area} fill={`url(#${id})`} />
        <path d={line} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" />
        {h && (
          <>
            <line x1={x(hover!)} x2={x(hover!)} y1={PAD.t} y2={height - PAD.b} stroke="var(--color-ex-crosshair)" strokeDasharray="3 3" />
            <circle cx={x(hover!)} cy={y(h.equity)} r="3.5" fill={color} />
          </>
        )}
        <text x={PAD.l} y={height - 4} className="fill-ex-muted" fontSize="12">{byOrder ? "Start" : new Date(t0).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</text>
        <text x={W - PAD.r} y={height - 4} textAnchor="end" className="fill-ex-muted" fontSize="12">{byOrder ? `Trade ${points.length - 1}` : new Date(t1).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</text>
      </svg>
      {h && (
        <div className="pointer-events-none absolute right-2 top-1 rounded-md border border-ex-border bg-ex-panel-2 px-2 py-1 text-micro text-ex-text">
          {money(h.equity, currency)} · {new Date(h.time).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
        </div>
      )}
    </div>
  );
}
