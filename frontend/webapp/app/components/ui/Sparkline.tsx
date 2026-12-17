// A small line chart of recent prices for list rows (Market page). Colour comes from the row's
// direction (`currentColor` from text-ex-up / text-ex-down), so it follows the theme. It stretches
// to the width its parent gives it (strokes and the end dot keep their size). The line draws in
// once when the data first arrives; later refreshes just reshape it.
import { useId, useMemo } from "react";
import "./sparkline.css";

const W = 120;
const H = 32;
const PAD = 2.5;

export function Sparkline({
  values,
  up,
  className = "",
  label,
}: {
  /** Prices, oldest first. Fewer than two shows a flat placeholder. */
  values: number[];
  up: boolean;
  className?: string;
  /** Accessible summary, e.g. "EUR/USD, last 24 hours". */
  label?: string;
}) {
  const gradient = useId();
  const shape = useMemo(() => {
    if (values.length < 2) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of values) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const span = hi - lo || Math.abs(hi) * 1e-6 || 1;
    const x = (i: number) => PAD + (i / (values.length - 1)) * (W - PAD * 2);
    const y = (v: number) => PAD + (1 - (v - lo) / span) * (H - PAD * 2);
    const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(2)} ${y(v).toFixed(2)}`).join(" ");
    const last = { x: x(values.length - 1), y: y(values[values.length - 1]) };
    return { line, area: `${line} L${last.x.toFixed(2)} ${H} L${PAD} ${H} Z`, last, base: y(values[0]) };
  }, [values]);

  const tone = up ? "text-ex-up" : "text-ex-down";
  if (!shape) {
    return (
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={`block h-8 w-full text-ex-muted ${className}`} aria-hidden>
        <line x1={PAD} x2={W - PAD} y1={H / 2} y2={H / 2} stroke="currentColor" strokeOpacity="0.25" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={`block h-8 w-full overflow-visible ${tone} ${className}`} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* where the period started, so "up" and "down" read at a glance */}
      <line x1={PAD} x2={W - PAD} y1={shape.base} y2={shape.base} stroke="currentColor" strokeOpacity="0.28" strokeWidth="1" strokeDasharray="1.5 3" vectorEffect="non-scaling-stroke" />
      <path d={shape.area} fill={`url(#${gradient})`} className="spark-area" />
      <path d={shape.line} pathLength={1} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" className="spark-line" />
      {/* a zero-length round-capped stroke: stays a circle when the chart is stretched */}
      <path d={`M${shape.last.x.toFixed(2)} ${shape.last.y.toFixed(2)}h0`} stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" className="spark-dot" />
    </svg>
  );
}
