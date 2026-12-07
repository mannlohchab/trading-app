// Volume profile: how much traded at each price level, drawn as horizontal bars along the right
// edge of the pane. Computed from the visible bars (each candle's volume spread over its range,
// split by candle direction), so it recomputes as you pan and zoom. No extra data needed.
import { useEffect, useRef } from "react";
import type { ChartController } from "./chart-controller";
import { CHART_THEME } from "./chart-theme";

/** Widest bucket reaches this share of the pane width. */
const MAX_WIDTH = 0.26;

export function VolumeProfile({ controller, enabled }: { controller: ChartController | null; enabled: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!enabled || !controller || !canvas) return;

    const draw = () => {
      frameRef.current = 0;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const { width, height } = controller.paneMetrics();
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const bars = controller.visibleBars();
      if (bars.length < 2) return;
      let min = Infinity;
      let max = -Infinity;
      for (const b of bars) {
        if (b.low < min) min = b.low;
        if (b.high > max) max = b.high;
      }
      if (!(max > min)) return;

      const buckets = Math.max(20, Math.min(120, Math.floor(height / 5)));
      const step = (max - min) / buckets;
      const up = new Float64Array(buckets);
      const down = new Float64Array(buckets);
      for (const b of bars) {
        const into = b.close >= b.open ? up : down;
        const lo = Math.min(Math.max(0, Math.floor((b.low - min) / step)), buckets - 1);
        const hi = Math.min(Math.max(0, Math.floor((b.high - min) / step)), buckets - 1);
        const share = b.volume / (hi - lo + 1);
        for (let i = lo; i <= hi; i++) into[i] += share;
      }
      let maxVol = 0;
      let poc = 0;
      for (let i = 0; i < buckets; i++) {
        const total = up[i] + down[i];
        if (total > maxVol) {
          maxVol = total;
          poc = i;
        }
      }
      if (!(maxVol > 0)) return;

      const maxW = width * MAX_WIDTH;
      for (let i = 0; i < buckets; i++) {
        const total = up[i] + down[i];
        if (!(total > 0)) continue;
        const yTop = controller.priceToY(min + (i + 1) * step);
        const yBottom = controller.priceToY(min + i * step);
        if (yTop === null || yBottom === null) continue;
        const h = Math.max(1, yBottom - yTop - 1);
        if (yBottom < 0 || yTop > height) continue;
        const w = (total / maxVol) * maxW;
        const upW = (up[i] / total) * w;
        const alpha = i === poc ? 0.85 : 0.45;
        // Right-aligned: bought volume against the axis, sold volume extending left.
        ctx.globalAlpha = alpha;
        ctx.fillStyle = CHART_THEME.up;
        ctx.fillRect(width - upW, yTop, upW, h);
        ctx.fillStyle = CHART_THEME.down;
        ctx.fillRect(width - w, yTop, w - upW, h);
      }
      ctx.globalAlpha = 1;
      // Point of control: the price with the most traded volume.
      const pocY = controller.priceToY(min + (poc + 0.5) * step);
      if (pocY !== null) {
        ctx.strokeStyle = CHART_THEME.compare;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(width - maxW, pocY);
        ctx.lineTo(width, pocY);
        ctx.stroke();
      }
    };

    const requestDraw = () => {
      if (frameRef.current) return;
      frameRef.current = window.requestAnimationFrame(draw);
    };

    requestDraw();
    const stopView = controller.onViewChange(requestDraw);
    const stopBars = controller.onBarsChange(requestDraw);
    return () => {
      stopView();
      stopBars();
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [controller, enabled]);

  if (!enabled) return null;
  return <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute left-0 top-0 z-[1]" />;
}
