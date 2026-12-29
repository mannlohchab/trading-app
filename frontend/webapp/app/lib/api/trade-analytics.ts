// Past trades of the paper account and their figures (GET /api/v1/paper/accounts/:id/analytics).
import { moneyUnit } from "./paper";
import type { Analytics } from "../backtests/insights";
import { queryString } from "../backtests/history";
import { apiFetch } from "./client";

export interface PastTrade {
  id: string;
  symbol: string;
  exchange?: string;
  swap?: number | null;
  side: "LONG" | "SHORT";
  quantity: number | null;
  entryPrice: number;
  exitPrice: number | null;
  openedAt: number;
  closedAt: number;
  grossPnl: number;
  fees: number;
  netPnl: number;
  /** Share of the money put in: 0.05 is 5%. */
  returnPct: number | null;
  exit: string;
  hadStop?: boolean;
}

export interface TradeAnalytics {
  currency: string;
  /** Balance at the start of the chosen period. */
  startingBalance: number;
  analytics: Analytics;
  fees: number;
  averageHoldingMs: number | null;
  /** Closed trades on the account, whatever the filters. */
  allTrades: number;
  symbols: string[];
  trades: PastTrade[];
  total: number;
  limit: number;
  offset: number;
}

export interface TradeAnalyticsFilter {
  symbols?: string;
  side?: string;
  outcome?: string;
  from?: number;
  timezone?: string;
  limit?: number;
  offset?: number;
}

export const fetchTradeAnalytics = (accountId: string, filter: TradeAnalyticsFilter, signal?: AbortSignal) =>
  apiFetch<TradeAnalytics>(`/api/v1/paper/accounts/${encodeURIComponent(accountId)}/analytics${queryString({ ...filter })}`, { signal })
    .then((data) => ({ ...data, currency: moneyUnit(data.currency) }));
