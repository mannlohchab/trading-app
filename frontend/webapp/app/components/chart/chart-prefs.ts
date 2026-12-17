// Chart style saved in this browser (type, indicators, their settings), read by the main chart
// and by the secondary charts of a multi-chart layout so every cell looks the same.
import { isChartType, type ChartType } from "./chart-controller";
import { DEFAULT_INDICATORS, isIndicatorId, parseIndicatorConfig, type IndicatorConfig, type IndicatorId } from "./indicators";

export const CHART_TYPE_KEY = "terminal.chartType";
export const INDICATORS_KEY = "terminal.indicators";
export const INDICATOR_CONFIG_KEY = "terminal.indicatorConfig";

export function readJson(key: string): unknown {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

export function savedChartType(): ChartType {
  const saved = typeof window === "undefined" ? null : window.localStorage.getItem(CHART_TYPE_KEY);
  return isChartType(saved) ? saved : "candles";
}

export function savedIndicators(): IndicatorId[] {
  const saved = readJson(INDICATORS_KEY);
  return Array.isArray(saved) ? saved.filter(isIndicatorId) : DEFAULT_INDICATORS;
}

export function savedIndicatorConfig(): IndicatorConfig {
  return parseIndicatorConfig(readJson(INDICATOR_CONFIG_KEY));
}
