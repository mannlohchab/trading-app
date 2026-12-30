// Colours for everything drawn on the chart canvas. They come from the --color-ex-* tokens in
// app.css, so the canvas and the HTML chrome can't drift apart. The fallbacks are only used where
// there is no document (the build's prerender), never in the browser.
//
// CHART_THEME is one object that is refreshed in place when the app theme changes (light/dark), so
// code reading CHART_THEME.up at paint time always gets the current colour; charts that baked
// colours into their options subscribe with onChartThemeChange and re-apply them.
import { onThemeChange } from "../../lib/theme";

function token(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(`--color-ex-${name}`).trim() || fallback;
}

/** `#rrggbb` → `rgba(r, g, b, alpha)`. */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function readTheme() {
  const light = typeof document !== "undefined" && document.documentElement.dataset.theme === "light";
  // Candles use their own, slightly calmer pair (Binance/TradingView-style) rather than the UI's
  // up/down text colours.
  const up = token("candle-up", "#2ebd85");
  const down = token("candle-down", "#f6465d");
  const mono = typeof document !== "undefined" && document.documentElement.dataset.style === "mono";
  // Drawings and lines on the chart stay blue in Mono, where the app accent is black or white.
  const accent = mono ? "#3b82f6" : token("accent", "#2962ff");
  const muted = token("muted", "#8c8f9a");
  const bg = token("chart-bg", "#0b0b0d");
  return {
    light,
    bg,
    /** Top of the canvas's vertical gradient: a breath lighter (dark) or the same white (light). */
    bgTop: light || mono ? bg : "#101114",
    grid: token("grid", "#1e222d"),
    /** Vertical grid lines are fainter than horizontal ones, so price levels read first. */
    gridVert: withAlpha(token("grid", "#1e222d"), light ? 0.7 : 0.6),
    border: token("border", "#2a2e39"),
    text: muted,
    /** Primary text, e.g. labels drawn over the chart. */
    strong: token("text", "#d1d4dc"),
    /** Label boxes on the canvas. */
    raised: token("border-strong", "#363a45"),
    crosshair: token("crosshair", "#758696"),
    /** Crosshair axis labels: dark chips in both themes, like a pro terminal. */
    labelBg: light ? "#1d1d1f" : "#3a3a3c",
    /** The symbol watermark in the middle of the chart. */
    watermark: light ? "rgba(0, 0, 0, 0.05)" : "rgba(255, 255, 255, 0.045)",
    up,
    down,
    accent,
    volumeUp: withAlpha(up, light ? 0.3 : 0.32),
    volumeDown: withAlpha(down, light ? 0.3 : 0.32),
    volumeMa: light ? "rgba(194, 130, 20, 0.9)" : "rgba(214, 160, 60, 0.85)",
    accentSoft: withAlpha(accent, 0.25),
    areaTop: withAlpha(accent, light ? 0.18 : 0.28),
    areaBottom: withAlpha(accent, 0.02),
    drawing: accent,
    /** The compared symbol's line. */
    compare: token("star", "#f7a600"),
  };
}

export const CHART_THEME = readTheme();

const chartListeners = new Set<() => void>();
if (typeof window !== "undefined") {
  onThemeChange(() => {
    Object.assign(CHART_THEME, readTheme());
    chartListeners.forEach((fn) => fn());
  });
}

/** Called after CHART_THEME has switched to the new theme's colours. */
export function onChartThemeChange(fn: () => void): () => void {
  chartListeners.add(fn);
  return () => chartListeners.delete(fn);
}

export const FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif';
