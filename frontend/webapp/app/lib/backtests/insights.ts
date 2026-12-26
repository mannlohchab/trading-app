// Journal, analytics, export and sharing for replay sessions (/api/v1/terminal/replay).
import { apiFetch } from "../api/client";
import type { ReplayTrade } from "./stats";

const BASE = "/api/v1/terminal/replay";

export interface BreakdownRow {
  key: string;
  trades: number;
  wins: number;
  net: number;
  win_rate: number;
  /** Sum of the winning trades, and of the losing ones (zero or below). */
  profit: number;
  loss: number;
}

export type BreakdownKind = "weekday" | "hour" | "month" | "session" | "symbol" | "side" | "tag" | "playbook";

export interface Analytics {
  summary: {
    trades: number;
    wins: number;
    losses: number;
    win_rate: number;
    net: number;
    return_pct: number;
    gross_profit: number;
    gross_loss: number;
    profit_factor: number | null;
    expectancy: number;
    avg_win: number;
    avg_loss: number;
    avg_r: number | null;
    best: number;
    worst: number;
    max_drawdown: number;
    max_drawdown_pct: number;
    max_win_streak: number;
    max_loss_streak: number;
  };
  equity: { t: number; balance: number }[];
  daily: { date: string; net: number; trades: number }[];
  /** duration and exit: paper trades only. */
  breakdowns: Record<BreakdownKind, BreakdownRow[]> & Partial<Record<"duration" | "exit", BreakdownRow[]>>;
}

export interface AnalyticsFilter {
  symbol?: string;
  side?: "LONG" | "SHORT";
  tag?: string;
  playbook?: string;
}

export interface Playbook {
  id: string;
  name: string;
  description: string | null;
  checklist: string[];
}

export interface SharedSession {
  name: string;
  mode: "practice" | "prop";
  currency: string;
  starting_balance: number;
  range_start: number;
  range_end: number;
  symbols: string[];
  analytics: Analytics;
}

const query = (f: AnalyticsFilter) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
};

export const getAnalytics = (id: string, f: AnalyticsFilter = {}) => apiFetch<Analytics>(`${BASE}/sessions/${id}/analytics${query(f)}`);
export const exportCsvUrl = (id: string, f: AnalyticsFilter = {}) => `${BASE}/sessions/${id}/export.csv${query(f)}`;

export const patchTrade = (sessionId: string, tradeId: string, body: { notes?: string | null; tags?: string[]; playbook_id?: string | null; checklist?: Record<string, boolean> | null }) =>
  apiFetch<ReplayTrade>(`${BASE}/sessions/${sessionId}/trades/${tradeId}`, { method: "PATCH", body });

export const listPlaybooks = () => apiFetch<Playbook[]>(`${BASE}/playbooks`);
export const createPlaybook = (body: { name: string; description?: string | null; checklist?: string[] }) => apiFetch<Playbook>(`${BASE}/playbooks`, { method: "POST", body });
export const updatePlaybook = (id: string, body: { name?: string; description?: string | null; checklist?: string[] }) => apiFetch<Playbook>(`${BASE}/playbooks/${id}`, { method: "PATCH", body });
export const deletePlaybook = (id: string) => apiFetch<{ ok: true }>(`${BASE}/playbooks/${id}`, { method: "DELETE" });

export const shareSession = (id: string) => apiFetch<{ share_token: string }>(`${BASE}/sessions/${id}/share`, { method: "POST" });
export const unshareSession = (id: string) => apiFetch<{ share_token: null }>(`${BASE}/sessions/${id}/share`, { method: "DELETE" });
export const getShared = (token: string) => apiFetch<SharedSession>(`${BASE}/shared/${encodeURIComponent(token)}`);
export const shareUrl = (token: string) => `${window.location.origin}/shared/${token}`;
