// Indicators computed in the browser from the loaded candles. Lightweight Charts only draws series,
// so each indicator here turns bars into one or more plots (lines or histograms).
import type { Candle } from "../../lib/types";
import { CHART_THEME } from "./chart-theme";

export type IndicatorId = "MA" | "EMA" | "BOLL" | "VOL" | "RSI" | "MACD";

export interface IndicatorDef {
  id: IndicatorId;
  label: string;
  /** Parameters shown in the menu and legend. */
  params: string;
  /** Short name shown in the chart legend. */
  short: string;
  /** "main" overlays the price; "sub" gets its own pane below it. */
  pane: "main" | "sub";
  /** Drawn on its own hidden scale along the bottom of the price pane (volume). */
  bottomOverlay?: boolean;
}

export const INDICATORS: IndicatorDef[] = [
  { id: "VOL", label: "Volume", short: "Vol", params: "20", pane: "main", bottomOverlay: true },
  { id: "MA", label: "Moving Average", short: "MA", params: "20", pane: "main" },
  { id: "EMA", label: "Exponential MA", short: "EMA", params: "50", pane: "main" },
  { id: "BOLL", label: "Bollinger Bands", short: "BB", params: "20, 2", pane: "main" },
  { id: "RSI", label: "Relative Strength", short: "RSI", params: "14", pane: "sub" },
  { id: "MACD", label: "MACD", short: "MACD", params: "12, 26, 9", pane: "sub" },
];

export const DEFAULT_INDICATORS: IndicatorId[] = ["VOL", "EMA"];

export function indicatorDef(id: IndicatorId): IndicatorDef {
  return INDICATORS.find((d) => d.id === id)!;
}

export function isIndicatorId(value: unknown): value is IndicatorId {
  return INDICATORS.some((d) => d.id === value);
}

export interface IndicatorPlot {
  key: string;
  type: "line" | "histogram";
  color: string;
  /** One value per bar; null where the indicator isn't defined yet. */
  values: (number | null)[];
  /** Per-bar colours for histograms. */
  colors?: string[];
  /** Horizontal guides, e.g. RSI 70/30. */
  levels?: number[];
  /** Plots with a volume-like scale rather than the pair's price precision. */
  volume?: boolean;
  /** False to leave this plot's value out of the chart legend. */
  legend?: boolean;
}

type Series = (number | null)[];

function sma(values: number[], period: number): Series {
  const out: Series = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** EMA seeded with the SMA of the first `period` values. Nulls in the input are skipped. */
function ema(values: Series, period: number): Series {
  const out: Series = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev: number | null = null;
  let seed = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null) continue;
    if (prev === null) {
      seed += v;
      count += 1;
      if (count === period) {
        prev = seed / period;
        out[i] = prev;
      }
      continue;
    }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function bollinger(closes: number[], period: number, mult: number) {
  const mid = sma(closes, period);
  const upper: Series = new Array(closes.length).fill(null);
  const lower: Series = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    const m = mid[i] as number;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) variance += (closes[j] - m) ** 2;
    const sd = Math.sqrt(variance / period);
    upper[i] = m + mult * sd;
    lower[i] = m - mult * sd;
  }
  return { mid, upper, lower };
}

/** Wilder's RSI. */
function rsi(closes: number[], period: number): Series {
  const out: Series = new Array(closes.length).fill(null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const g = Math.max(change, 0);
    const l = Math.max(-change, 0);
    if (i <= period) {
      gain += g;
      loss += l;
      if (i < period) continue;
      gain /= period;
      loss /= period;
    } else {
      gain = (gain * (period - 1) + g) / period;
      loss = (loss * (period - 1) + l) / period;
    }
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

export function computeIndicator(id: IndicatorId, bars: Candle[]): IndicatorPlot[] {
  const closes = bars.map((b) => b.close);
  switch (id) {
    case "MA":
      return [{ key: "MA", type: "line", color: "#f7a600", values: sma(closes, 20) }];
    case "EMA":
      return [{ key: "EMA", type: "line", color: "#2962ff", values: ema(closes, 50) }];
    case "BOLL": {
      const { mid, upper, lower } = bollinger(closes, 20, 2);
      return [
        { key: "BOLL.upper", type: "line", color: "#2196f3", values: upper },
        { key: "BOLL.mid", type: "line", color: "#ff9800", values: mid },
        { key: "BOLL.lower", type: "line", color: "#2196f3", values: lower },
      ];
    }
    case "VOL":
      return [
        {
          key: "VOL",
          type: "histogram",
          color: CHART_THEME.volumeUp,
          values: bars.map((b) => b.volume),
          colors: bars.map((b) => (b.close >= b.open ? CHART_THEME.volumeUp : CHART_THEME.volumeDown)),
          volume: true,
        },
        {
          key: "VOL.ma",
          type: "line",
          color: CHART_THEME.volumeMa,
          values: sma(bars.map((b) => b.volume), 20),
          volume: true,
          legend: false,
        },
      ];
    case "RSI":
      return [{ key: "RSI", type: "line", color: "#7e57c2", values: rsi(closes, 14), levels: [70, 30] }];
    case "MACD": {
      const fast = ema(closes, 12);
      const slow = ema(closes, 26);
      const macd = fast.map((f, i) => (f === null || slow[i] === null ? null : f - (slow[i] as number)));
      const signal = ema(macd, 9);
      const hist = macd.map((m, i) => (m === null || signal[i] === null ? null : m - (signal[i] as number)));
      return [
        {
          key: "MACD.hist",
          type: "histogram",
          color: CHART_THEME.volumeUp,
          values: hist,
          colors: hist.map((h) => ((h ?? 0) >= 0 ? CHART_THEME.volumeUp : CHART_THEME.volumeDown)),
        },
        { key: "MACD.macd", type: "line", color: "#2962ff", values: macd },
        { key: "MACD.signal", type: "line", color: "#ff6d00", values: signal },
      ];
    }
  }
}
