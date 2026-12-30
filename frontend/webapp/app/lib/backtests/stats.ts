// Results of a manual backtesting (replay) session, computed from its closed trades. Pure.
export interface ReplayTrade {
  id?: string;
  seq: number;
  symbol_key: string;
  side: "LONG" | "SHORT";
  qty: number;
  entry_price: number;
  exit_price: number;
  entry_time: number;
  exit_time: number;
  gross: number;
  charges: number;
  net: number;
  r_multiple: number | null;
  /** What the stop set on the entry order risked; null without one. A stop added later is not in it. */
  initial_risk?: number | null;
  exit_reason: string | null;
  entry_type?: string | null;
  notes?: string | null;
  tags?: string[];
  playbook_id?: string | null;
  checklist?: Record<string, boolean> | null;
  voided_at?: number | null;
}

export interface SessionStats {
  trades: number;
  wins: number;
  losses: number;
  /** 0–100, or null with no trades. */
  winRate: number | null;
  net: number;
  grossProfit: number;
  grossLoss: number;
  /** null when there is no losing trade (undefined ratio). */
  profitFactor: number | null;
  /** Average net per trade. */
  expectancy: number | null;
  /** Average R multiple over the trades that have one. */
  avgR: number | null;
  /** Largest peak-to-trough fall of the account, in money, and as % of the peak. */
  maxDrawdown: number;
  maxDrawdownPct: number;
  best: ReplayTrade | null;
  worst: ReplayTrade | null;
}

export interface EquityPoint {
  time: number;
  equity: number;
}

/** Voided trades (undone by a rewind) never count. Ordered by exit time, then seq. */
export const liveTrades = (trades: ReplayTrade[]) =>
  trades.filter((t) => !t.voided_at).sort((a, b) => a.exit_time - b.exit_time || a.seq - b.seq);

/** Account value after each closed trade, starting from the session's starting balance at `startTime`. */
export function equityCurve(trades: ReplayTrade[], startingBalance: number, startTime: number): EquityPoint[] {
  const points: EquityPoint[] = [{ time: startTime, equity: startingBalance }];
  let equity = startingBalance;
  for (const t of liveTrades(trades)) {
    equity += t.net;
    points.push({ time: t.exit_time, equity });
  }
  return points;
}

export function computeStats(all: ReplayTrade[], startingBalance: number): SessionStats {
  const trades = liveTrades(all);
  const wins = trades.filter((t) => t.net > 0);
  const losses = trades.filter((t) => t.net < 0);
  const grossProfit = wins.reduce((s, t) => s + t.net, 0);
  const grossLoss = -losses.reduce((s, t) => s + t.net, 0);
  const net = trades.reduce((s, t) => s + t.net, 0);
  const rs = trades.map((t) => t.r_multiple).filter((r): r is number => r != null && Number.isFinite(r));

  let peak = startingBalance;
  let equity = startingBalance;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  for (const t of trades) {
    equity += t.net;
    peak = Math.max(peak, equity);
    const dd = peak - equity;
    maxDrawdown = Math.max(maxDrawdown, dd);
    if (peak > 0) maxDrawdownPct = Math.max(maxDrawdownPct, (dd / peak) * 100);
  }

  const byNet = [...trades].sort((a, b) => a.net - b.net);
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? (wins.length / trades.length) * 100 : null,
    net,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    expectancy: trades.length ? net / trades.length : null,
    avgR: rs.length ? rs.reduce((s, r) => s + r, 0) / rs.length : null,
    maxDrawdown,
    maxDrawdownPct,
    best: byNet.length && byNet[byNet.length - 1]!.net > 0 ? byNet[byNet.length - 1]! : null,
    worst: byNet.length && byNet[0]!.net < 0 ? byNet[0]! : null,
  };
}

/** Where a session is in its life: set up, being traded, or finished (read-only). */
export type ReplayPhase = "ready" | "running" | "finished";

/** One attempt of a session's family (the first attempt and its re-attempts). */
export interface ReplayAttempt {
  id: string;
  attempt_no: number;
  phase: ReplayPhase;
  started_at: number | null;
  finished_at: number | null;
  stats: { trades: number; wins: number; net: number; avg_r: number | null };
}

/** Session summary as the list endpoint returns it. */
export interface ReplaySession {
  id: string;
  name: string;
  description?: string | null;
  mode: "practice" | "prop";
  status: "ACTIVE" | "PASSED" | "FAILED" | "ARCHIVED";
  currency: string;
  starting_balance: number;
  range_start: number;
  range_end: number;
  symbols: string[];
  clock_time: number;
  share_token?: string | null;
  prop_rules?: { profitTargetPct: number; maxDailyLossPct: number; maxTotalLossPct: number } | null;
  costs?: { spread?: number; commissionPerLot?: number; commissionPct?: number };
  risk?: { defaultRiskPct?: number; autoBreakevenR?: number };
  phase: ReplayPhase;
  started_at: number | null;
  finished_at: number | null;
  attempt_of: string | null;
  attempt_no: number;
  created_at: number;
  updated_at: number;
  /** From GET /sessions/:id only: what the terminal saved, its shape its own. */
  state?: unknown;
  /** From GET /sessions/:id only: every attempt of this session's family, oldest first. */
  attempts?: ReplayAttempt[];
  /** From the list endpoint only. */
  stats?: { trades: number; wins: number; net: number; avg_r: number | null };
}

// ---- formatting
export const money = (value: number, currency = "USD", signed = false) => {
  const sign = signed && value > 0 ? "+" : value < 0 ? "−" : "";
  const abs = Math.abs(value);
  try {
    return sign + new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(abs);
  } catch {
    // USDT is not an ISO currency code.
    return `${sign}${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
  }
};
export const pct = (value: number | null, digits = 1) => (value == null ? "—" : `${value.toFixed(digits)}%`);
export const rFmt = (value: number | null) => (value == null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(2)}R`);
export const shortDate = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
/** "NSE:RELIANCE" → "RELIANCE". */
export const symbolName = (key: string) => key.split(":").pop() ?? key;

/**
 * The value range an equity chart draws. When every point is equal (a breakeven trade, or no trade
 * yet) the range has no height, so it is widened around the value and the line sits in the middle
 * of the chart instead of along its bottom edge.
 */
export function equityRange(values: number[]): { lo: number; hi: number } {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (hi > lo) return { lo, hi };
  const pad = Math.max(Math.abs(lo) * 0.005, 1);
  return { lo: lo - pad, hi: hi + pad };
}
