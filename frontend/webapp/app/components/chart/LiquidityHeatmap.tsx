// Liquidity heatmap: paints the order book's levels over the chart as it streams, so resting
// bid liquidity (green) and ask liquidity (red) leave a trail behind the price. History starts
// when the heatmap is switched on — exchanges don't serve past order books.
import { useEffect, useRef } from "react";
import { marketKey } from "../../lib/api/market";
import { subscribeDepth, type DepthEvent } from "../../lib/api/socket";
import type { ChartController } from "./chart-controller";
import { CHART_THEME } from "./chart-theme";

interface Snapshot {
  time: number;
  bids: [number, number][];
  asks: [number, number][];
}

/** ~15 minutes of once-a-second snapshots. */
const MAX_SNAPSHOTS = 900;

function parseRgb(color: string): [number, number, number] {
  const hex = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (hex) return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16)];
  const rgb = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : [128, 128, 128];
}

export function LiquidityHeatmap({
  controller,
  symbol,
  enabled,
}: {
  controller: ChartController | null;
  symbol: string;
  enabled: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const snapsRef = useRef<Snapshot[]>([]);
  const frameRef = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!enabled || !controller || !canvas) return;
    snapsRef.current = [];
    const up = parseRgb(CHART_THEME.up);
    const down = parseRgb(CHART_THEME.down);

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

      const snaps = snapsRef.current;
      if (!snaps.length) return;
      let maxQty = 0;
      for (const s of snaps) {
        for (const [, q] of s.bids) maxQty = Math.max(maxQty, q);
        for (const [, q] of s.asks) maxQty = Math.max(maxQty, q);
      }
      if (!(maxQty > 0)) return;

      for (let i = 0; i < snaps.length; i++) {
        const snap = snaps[i];
        const x0 = controller.msToX(snap.time);
        if (x0 === null || x0 > width) continue;
        const next = snaps[i + 1];
        // The latest book extends to the pane's edge: resting liquidity projected forward.
        const x1 = next ? (controller.msToX(next.time) ?? x0 + 1) : width;
        const w = Math.max(1, x1 - x0);
        if (x0 + w < 0) continue;

        for (const [side, color] of [
          [snap.bids, up],
          [snap.asks, down],
        ] as const) {
          // Band height from the spacing of this snapshot's levels.
          for (let l = 0; l < side.length; l++) {
            const [price, qty] = side[l];
            const y = controller.priceToY(price);
            if (y === null || y < -4 || y > height + 4) continue;
            const neighbor = side[l + 1] ?? side[l - 1];
            const yn = neighbor ? controller.priceToY(neighbor[0]) : null;
            const h = yn === null || yn === undefined ? 1 : Math.max(1.5, Math.min(8, Math.abs(yn - y)));
            const alpha = Math.min(0.85, 0.1 + Math.sqrt(qty / maxQty) * 0.75);
            ctx.fillStyle = `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
            ctx.fillRect(x0, y - h / 2, w, h);
          }
        }
      }
    };

    const requestDraw = () => {
      if (frameRef.current) return;
      frameRef.current = window.requestAnimationFrame(draw);
    };

    const unsubscribe = subscribeDepth([marketKey(symbol)], (event: DepthEvent) => {
      if (event.symbol !== symbol) return;
      const snaps = snapsRef.current;
      snaps.push({ time: event.time, bids: event.bids, asks: event.asks });
      if (snaps.length > MAX_SNAPSHOTS) snaps.splice(0, snaps.length - MAX_SNAPSHOTS);
      requestDraw();
    });
    const stopView = controller.onViewChange(requestDraw);
    const stopBars = controller.onBarsChange(requestDraw);

    return () => {
      unsubscribe();
      stopView();
      stopBars();
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [controller, symbol, enabled]);

  if (!enabled) return null;
  return <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute left-0 top-0 z-[1]" />;
}
