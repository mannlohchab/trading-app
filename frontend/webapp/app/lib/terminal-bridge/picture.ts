// A picture of the chart the user is looking at, sent with their message from the Chart page so
// the assistant sees what they see: candles, indicators, drawings, the price and time axes.
import { currentTerminal, type TerminalApp } from "./bridge";

/** Longest side of the picture: enough to read the axes, small enough to send with every message. */
const MAX_SIDE = 1280;

/** A JPEG data URL of the active chart, or null when there is no chart on screen. */
export function chartPicture(t: TerminalApp | null = currentTerminal()): string | null {
  const cell = t?.activeCell;
  const cv = cell?.chart.cv;
  if (!cell || !cv || !cv.width || !cv.height || !cell.chart.n) return null;
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(cv.width, cv.height));
    const w = Math.round(cv.width * scale), h = Math.round(cv.height * scale);
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const g = out.getContext("2d");
    if (!g) return null;
    g.drawImage(cv, 0, 0, w, h);
    // The legend is HTML over the canvas, so the pair and timeframe are written onto the picture.
    const label = `${cell.ins?.display ?? cell.ins?.symbol ?? ""} ${cell.tf ?? ""}`.trim();
    if (label) {
      g.font = "600 14px system-ui, sans-serif";
      const tw = g.measureText(label).width;
      g.fillStyle = t?.theme === "light" ? "rgba(255,255,255,0.85)" : "rgba(0,0,0,0.6)";
      g.fillRect(6, 6, tw + 16, 24);
      g.fillStyle = t?.theme === "light" ? "#111" : "#fff";
      g.textBaseline = "middle";
      g.fillText(label, 14, 18);
    }
    return out.toDataURL("image/jpeg", 0.82);
  } catch {
    return null;   // a tainted or lost canvas: the message goes without a picture
  }
}
