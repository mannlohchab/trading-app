import { aiMarkOf } from "../../components/chart/chart-control";
import { CHART_THEME } from "../../components/chart/chart-theme";
import type { Drawing, DrawingKind } from "../../components/chart/drawings";

// Drawings the assistant makes on our chart carry ids "ai-<mark>-…" (chart-control.ts aiDrawingId),
// so "remove what you drew" finds them and never touches the user's own.
export const isAiDrawingId = (id: string) => id.startsWith("ai-");

const KIND_LABEL: Partial<Record<DrawingKind, string>> = {
  trend: "Trendline", ray: "Ray", extended: "Line", arrow: "Arrow", hline: "Level", hray: "Level", vline: "Time",
  channel: "Channel", fib: "Fib", rect: "Zone", brush: "Sketch", path: "Path", long: "Long", short: "Short",
  text: "Note", callout: "Note", measure: "Measure",
};

/** What the cursor drawing an assistant's mark says on its pill: Support, Trendline, Fib, Long… */
export function markLabel(d: Drawing): string {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  switch (aiMarkOf(d)) {
    case "support_resistance":
      return same(d.color, CHART_THEME.down) ? "Resistance" : same(d.color, CHART_THEME.up) ? "Support" : "Level";
    case "trendline":
      return "Trendline";
    case "level":
      return "Level";
    case "note":
      return "Note";
    case "range":
      return "Range";
    case "fib":
      return "Fib";
    default:
      return KIND_LABEL[d.kind] ?? "Drawing";
  }
}
