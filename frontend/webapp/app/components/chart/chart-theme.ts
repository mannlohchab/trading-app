// Colours for everything drawn on the chart canvas. They come from the --color-ex-* tokens in
// app.css, so the canvas and the HTML chrome can't drift apart. The fallbacks are only used where
// there is no document (the build's prerender), never in the browser.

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
  const up = token("up", "#089981");
  const down = token("down", "#f23645");
  const accent = token("accent", "#2962ff");
  const muted = token("muted", "#8c8f9a");
  return {
    bg: token("bg", "#000000"),
    grid: token("grid", "#1e222d"),
    border: token("border", "#2a2e39"),
    text: muted,
    /** Primary text, e.g. labels drawn over the chart. */
    strong: token("text", "#d1d4dc"),
    /** Label boxes on the canvas. */
    raised: token("border-strong", "#363a45"),
    crosshair: token("crosshair", "#758696"),
    labelBg: token("hover", "#2a2e39"),
    up,
    down,
    accent,
    volumeUp: withAlpha(up, 0.45),
    volumeDown: withAlpha(down, 0.45),
    volumeMa: "rgba(214, 160, 60, 0.85)",
    accentSoft: withAlpha(accent, 0.25),
    areaTop: withAlpha(accent, 0.28),
    areaBottom: withAlpha(accent, 0.02),
    drawing: accent,
    /** The compared symbol's line. */
    compare: token("star", "#f7a600"),
  } as const;
}

export const CHART_THEME = readTheme();

export const FONT_FAMILY = "'Söhne', 'Sohne', 'Soehne', ui-sans-serif, system-ui, sans-serif";
