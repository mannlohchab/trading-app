// Indicators computed in the browser from the loaded candles. Lightweight Charts only draws series,
// so each indicator here turns bars into one or more plots (lines or histograms).
import type { Candle } from "../../lib/types";
import { CHART_THEME } from "./chart-theme";

export type IndicatorId = "MA" | "EMA" | "BOLL" | "VOL" | "RSI" | "MACD";

export interface IndicatorDef {
  id: IndicatorId;
  label: string;
  /** Short name shown in the chart legend. */
  short: string;
  /** "main" overlays the price; "sub" gets its own pane below it. */
  pane: "main" | "sub";
  /** Drawn on its own hidden scale along the bottom of the price pane (volume). */
  bottomOverlay?: boolean;
}

export const INDICATORS: IndicatorDef[] = [
  { id: "VOL", label: "Volume", short: "Vol", pane: "main", bottomOverlay: true },
  { id: "MA", label: "Moving Average", short: "MA", pane: "main" },
  { id: "EMA", label: "Exponential MA", short: "EMA", pane: "main" },
  { id: "BOLL", label: "Bollinger Bands", short: "BB", pane: "main" },
  { id: "RSI", label: "Relative Strength", short: "RSI", pane: "sub" },
  { id: "MACD", label: "MACD", short: "MACD", pane: "sub" },
];

export interface ParamDef {
  label: string;
  default: number;
  min: number;
  max: number;
  /** 1 for lengths; smaller for multipliers. */
  step: number;
}

const length = (label: string, def: number): ParamDef => ({ label, default: def, min: 1, max: 500, step: 1 });

/** Editable parameters of each indicator, in order. */
export const PARAMS: Record<IndicatorId, ParamDef[]> = {
  VOL: [length("MA length", 20)],
  MA: [length("Length", 20)],
  EMA: [length("Length", 50)],
  BOLL: [length("Length", 20), { label: "Std dev", default: 2, min: 0.1, max: 10, step: 0.1 }],
  RSI: [length("Length", 14)],
  MACD: [length("Fast", 12), length("Slow", 26), length("Signal", 9)],
};

/** Main line colour of each indicator; null where it follows the candles (volume). */
export const DEFAULT_COLORS: Record<IndicatorId, string | null> = {
  VOL: null,
  MA: "#f7a600",
  EMA: "#2962ff",
  BOLL: "#2196f3",
  RSI: "#7e57c2",
  MACD: "#2962ff",
};

/** The user's periods and colours, per indicator. Missing values use the defaults. */
export type IndicatorConfig = Partial<Record<IndicatorId, IndicatorSettings>>;
export interface IndicatorSettings {
  params?: number[];
  color?: string;
}

/** Parameters to compute with: saved values that are in range, else defaults. */
export function resolveParams(id: IndicatorId, settings?: IndicatorSettings): number[] {
  return PARAMS[id].map((p, i) => {
    const v = settings?.params?.[i];
    return typeof v === "number" && Number.isFinite(v) && v >= p.min && v <= p.max ? (p.step === 1 ? Math.round(v) : v) : p.default;
  });
}

export function resolveColor(id: IndicatorId, settings?: IndicatorSettings): string {
  const c = settings?.color;
  return c && /^#[0-9a-f]{6}$/i.test(c) ? c : (DEFAULT_COLORS[id] ?? CHART_THEME.accent);
}

/** "20", "20 2", "12 26 9": parameters as shown in the legend. */
export function paramsLabel(id: IndicatorId, settings?: IndicatorSettings): string {
  return resolveParams(id, settings).join(" ");
}

/** Keeps only well-formed entries of a saved config. */
export function parseIndicatorConfig(raw: unknown): IndicatorConfig {
  const out: IndicatorConfig = {};
  if (!raw || typeof raw !== "object") return out;
  for (const def of INDICATORS) {
    const entry = (raw as Record<string, unknown>)[def.id];
    if (!entry || typeof entry !== "object") continue;
    const { params, color } = entry as { params?: unknown; color?: unknown };
    const settings: IndicatorSettings = {};
    if (Array.isArray(params) && params.every((n) => typeof n === "number")) settings.params = resolveParams(def.id, { params });
    if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) settings.color = color;
    out[def.id] = settings;
  }
  return out;
}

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

export function computeIndicator(id: IndicatorId, bars: Candle[], settings?: IndicatorSettings): IndicatorPlot[] {
  const closes = bars.map((b) => b.close);
  const p = resolveParams(id, settings);
  const color = resolveColor(id, settings);
  switch (id) {
    case "MA":
      return [{ key: "MA", type: "line", color, values: sma(closes, p[0]) }];
    case "EMA":
      return [{ key: "EMA", type: "line", color, values: ema(closes, p[0]) }];
    case "BOLL": {
      const { mid, upper, lower } = bollinger(closes, p[0], p[1]);
      return [
        { key: "BOLL.upper", type: "line", color, values: upper },
        { key: "BOLL.mid", type: "line", color: "#ff9800", values: mid },
        { key: "BOLL.lower", type: "line", color, values: lower },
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
          values: sma(bars.map((b) => b.volume), p[0]),
          volume: true,
          legend: false,
        },
      ];
    case "RSI":
      return [{ key: "RSI", type: "line", color, values: rsi(closes, p[0]), levels: [70, 30] }];
    case "MACD": {
      const fast = ema(closes, p[0]);
      const slow = ema(closes, p[1]);
      const macd = fast.map((f, i) => (f === null || slow[i] === null ? null : f - (slow[i] as number)));
      const signal = ema(macd, p[2]);
      const hist = macd.map((m, i) => (m === null || signal[i] === null ? null : m - (signal[i] as number)));
      return [
        {
          key: "MACD.hist",
          type: "histogram",
          color: CHART_THEME.volumeUp,
          values: hist,
          colors: hist.map((h) => ((h ?? 0) >= 0 ? CHART_THEME.volumeUp : CHART_THEME.volumeDown)),
        },
        { key: "MACD.macd", type: "line", color, values: macd },
        { key: "MACD.signal", type: "line", color: "#ff6d00", values: signal },
      ];
    }
  }
}
