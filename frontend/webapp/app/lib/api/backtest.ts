// The Backtest space on elysia-backend: saved strategies (`/api/v1/strategies`) and historical
// backtests (`/api/v1/backtests`), including each finished run's full analysis. Shapes mirror
// elysia-backend/src/modules/backtesting (service view) and research/analysis.ts.
import { apiFetch } from "./client";

export const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export type IndicatorType = "PRICE" | "VOLUME" | "SMA" | "EMA" | "RSI" | "MACD" | "BOLLINGER";
export type Indicator =
  | { type: "PRICE" }
  | { type: "VOLUME" }
  | { type: "SMA" | "EMA" | "RSI"; period: number }
  | { type: "MACD"; fast: number; slow: number; signal: number; line: "MACD" | "SIGNAL" | "HISTOGRAM" }
  | { type: "BOLLINGER"; period: number; stdDev: number; band: "UPPER" | "MIDDLE" | "LOWER" };
export type Operand = Indicator | { type: "VALUE"; value: number };
export type Operator = "GT" | "LT" | "CROSSES_ABOVE" | "CROSSES_BELOW";
export type Condition = { left: Indicator; operator: Operator; right: Operand };

export type StrategyDefinition = {
  market: { exchange: string; symbol: string; timeframe: Timeframe };
  direction: "LONG" | "SHORT";
  entry: { conditions: Condition[]; pyramiding?: number };
  exit: {
    conditions: Condition[];
    stopLossPercent?: number;
    takeProfitPercent?: number;
    trailingStop?: { activationPercent: number; offsetPercent: number };
    partialTakeProfits?: { profitPercent: number; quantityPercent: number }[];
  };
  risk: { positionSizePercent: number };
};

export type StrategySummary = {
  id: string;
  name: string;
  description: string | null;
  source: string;
  latestVersion: number;
  updatedAt: string;
};
export type StrategyDetail = StrategySummary & { versionId: string; definition: StrategyDefinition };

export type RunStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";

/** Engine summary; money and percentages are exact decimal strings. */
export type RunSummary = Record<string, string | number | null> & {
  totalTrades?: number;
  totalReturnPercent?: string;
  maxDrawdownPercent?: string;
  winRatePercent?: string | null;
  profitFactor?: string | null;
};

export type BacktestRun = {
  id: string;
  status: RunStatus;
  strategy: { id?: string; versionId: string; version?: number; name?: string };
  market: { exchange?: string; symbol?: string; timeframe: string };
  range: { start: number; end: number };
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  error: { message: string | null; code: string | null } | null;
  summary: RunSummary | null;
  settings?: { initialCapital: string; commissionPercent: string; slippageTicks: number; positionSizing: { type: string; value: string } };
  symbol?: { tickSize: string; lotSize: string; baseAsset: string; quoteAsset: string };
  warnings?: { code: string; message: string }[];
  dataset?: { candles: number; missingCandles: number; firstOpenTime: number; lastCloseTime: number } | null;
  assumptions?: Record<string, string>;
};

export type CheckStatus = "pass" | "warn" | "fail";
type Spread = { p5: number; p25: number; p50: number; p75: number; p95: number };

export type BacktestAnalysis = {
  version: 1;
  score: number;
  verdict: "robust" | "promising" | "fragile" | "unprofitable" | "insufficient_data";
  headline: string;
  checks: { id: string; label: string; status: CheckStatus; detail: string; weight: number }[];
  performance: {
    initialCapital: number; finalEquity: number; netProfit: number; totalReturnPercent: number;
    cagrPercent: number | null; buyAndHoldReturnPercent: number | null; excessReturnPercent: number | null;
    exposurePercent: number | null; years: number;
    bestMonthPercent: number | null; worstMonthPercent: number | null; positiveMonthsPercent: number | null;
  };
  risk: {
    maxDrawdownPercent: number; maxDrawdown: number;
    maxDrawdownStart: number | null; maxDrawdownTrough: number | null; maxDrawdownRecovery: number | null;
    longestDrawdownMs: number; drawdownEpisodes: number; averageDrawdownPercent: number | null; ulcerIndex: number;
    volatilityAnnualPercent: number | null; sharpe: number | null; sortino: number | null; calmar: number | null;
    recoveryFactor: number | null; valueAtRisk95Percent: number | null;
    sampling: { period: "day" | "bucket"; periodMs: number; periodsPerYear: number; observations: number };
  };
  trades: {
    total: number; wins: number; losses: number; breakEven: number; winRatePercent: number | null;
    grossProfit: number; grossLoss: number; profitFactor: number | null; expectancy: number | null; expectancyPercent: number | null;
    payoffRatio: number | null; averageWin: number | null; averageLoss: number | null; largestWin: number | null; largestLoss: number | null;
    maxConsecutiveWins: number; maxConsecutiveLosses: number;
    averageDurationMs: number | null; averageWinDurationMs: number | null; averageLossDurationMs: number | null;
    totalFees: number; costDragPercent: number | null; kellyPercent: number | null; sqn: number | null; tStatistic: number | null;
    bestTradeShareOfProfitPercent: number | null; netProfitWithoutBestTrade: number | null;
  };
  bySide: { side: string; trades: number; winRatePercent: number | null; netProfit: number; profitFactor: number | null }[];
  byExitReason: { reason: string; trades: number; winRatePercent: number | null; netProfit: number }[];
  distribution: { binWidthPercent: number; bins: { from: number; to: number; count: number }[] };
  monthly: { year: number; month: number; returnPercent: number }[];
  yearly: { year: number; returnPercent: number }[];
  equity: { time: number; equity: number; drawdownPercent: number }[];
  price: {
    candles: [number, number, number, number, number][];
    markers: { time: number; price: number; kind: "entry" | "exit"; side: string; profit?: number }[];
  } | null;
  monteCarlo: {
    runs: number; seed: number; tradesPerRun: number; method: "bootstrap";
    finalReturnPercent: Spread; maxDrawdownPercent: Spread;
    probabilityOfLossPercent: number; probabilityOfRuinPercent: number;
  } | null;
  notes: string[];
};

export type RunTrade = {
  id: string; side: string; entryTime: number; exitTime: number | null;
  entryPrice: string; exitPrice: string | null; quantity: string; profit: string | null; fees: string;
  exitReason: string | null; profitPercent?: string;
};

export type TestSettings = {
  candles?: number;
  range?: { start: number; end: number };
  initialCapital?: string;
  commissionPercent?: string;
  slippageTicks?: number;
};

// ---- Strategies -----------------------------------------------------------------------------------

export async function listStrategies(signal?: AbortSignal): Promise<StrategySummary[]> {
  const { strategies } = await apiFetch<{ strategies: StrategySummary[] }>("/api/v1/strategies?limit=50", { signal });
  return strategies;
}

export function getStrategy(id: string, signal?: AbortSignal): Promise<StrategyDetail> {
  return apiFetch<StrategyDetail>(`/api/v1/strategies/${encodeURIComponent(id)}`, { signal });
}

export function createStrategy(name: string, definition: StrategyDefinition, description?: string): Promise<StrategyDetail> {
  return apiFetch<StrategyDetail>("/api/v1/strategies", { method: "POST", body: { name, ...(description ? { description } : {}), definition } });
}

// ---- Runs -----------------------------------------------------------------------------------------

export function createRun(strategyId: string, settings: TestSettings): Promise<BacktestRun> {
  const { candles, range, initialCapital, commissionPercent, slippageTicks } = settings;
  const runSettings = {
    ...(initialCapital ? { initialCapital } : {}),
    ...(commissionPercent ? { commissionPercent } : {}),
    ...(slippageTicks !== undefined ? { slippageTicks } : {}),
  };
  return apiFetch<BacktestRun>("/api/v1/backtests", {
    method: "POST",
    body: {
      strategyId,
      ...(range ? { range } : { candles: candles ?? 1000 }),
      ...(Object.keys(runSettings).length ? { settings: runSettings } : {}),
    },
  });
}

export async function listRuns(signal?: AbortSignal): Promise<BacktestRun[]> {
  const { backtests } = await apiFetch<{ backtests: BacktestRun[] }>("/api/v1/backtests?limit=40", { signal });
  return backtests;
}

export function getRun(id: string, signal?: AbortSignal): Promise<BacktestRun> {
  return apiFetch<BacktestRun>(`/api/v1/backtests/${encodeURIComponent(id)}`, { signal });
}

export function getAnalysis(id: string, signal?: AbortSignal) {
  return apiFetch<{ backtestId: string; status: RunStatus; analysis: BacktestAnalysis | null }>(
    `/api/v1/backtests/${encodeURIComponent(id)}/analysis`,
    { signal },
  );
}

export function getTrades(id: string, limit: number, offset: number, signal?: AbortSignal) {
  return apiFetch<{ total: number; trades: RunTrade[] }>(`/api/v1/backtests/${encodeURIComponent(id)}/trades?limit=${limit}&offset=${offset}`, { signal });
}

export function cancelRun(id: string): Promise<BacktestRun> {
  return apiFetch<BacktestRun>(`/api/v1/backtests/${encodeURIComponent(id)}/cancel`, { method: "POST" });
}

export const isActive = (status: RunStatus) => status === "PENDING" || status === "RUNNING";

// ---- Markets --------------------------------------------------------------------------------------

const FX_CODES = new Set(["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD", "INR", "CNH", "SGD", "HKD", "SEK", "NOK", "DKK", "ZAR", "MXN", "TRY", "PLN", "XAU", "XAG"]);

/** Spot forex and metals (EURUSD, XAUUSD) are on FX; everything else is Binance crypto. Same rule as the backend. */
export function exchangeForSymbol(symbol: string): "FOREX" | "BINANCE" {
  const s = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length === 6 && FX_CODES.has(s.slice(0, 3)) && FX_CODES.has(s.slice(3)) ? "FOREX" : "BINANCE";
}

export const POPULAR_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "XAUUSD"];
