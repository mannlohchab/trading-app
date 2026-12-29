// Everything across replay sessions (dashboard, all trades, analytics) and the pure helpers the
// history pages share: durations, session progress and per-period averages.
import { apiFetch } from "../api/client";
import type { Analytics } from "./insights";
import type { ReplaySession } from "./stats";

const BASE = "/api/v1/terminal/replay";

export type SessionMode = "practice" | "prop";
export type EntryType = "market" | "limit" | "stop" | "stop_limit";

export interface Overview {
  sessions: number;
  time_invested_ms: number;
  tracked_since: string | null;
  historical_ms: number;
  trades: number;
  buys: number;
  sells: number;
  wins: number;
  win_rate: number | null;
  months: { month: string; active_ms: number; trades: number; wins: number }[];
  symbols: { key: string; trades: number; wins: number }[];
}

export interface TradeListRow {
  id: string;
  status: "closed" | "cancelled";
  session_id: string;
  session_name: string;
  currency: string;
  symbol_key: string;
  side: "BUY" | "SELL";
  entry_type: EntryType | null;
  taken_at: number;
  chart_time: number;
  net: number | null;
  return_pct: number | null;
  tags: string[];
}

export interface TradePage {
  rows: TradeListRow[];
  total: number;
  page: number;
  page_size: number;
  facets: { symbols: string[]; tags: string[] };
}

export interface CrossAnalytics {
  currency: string;
  currencies: { currency: string; trades: number }[];
  starting_balance: number;
  sessions: number;
  facets: { sessions: { id: string; name: string }[]; symbols: string[]; tags: string[] };
  analytics: Analytics;
}

/** "?a=1&b=2" from the non-empty values. */
export function queryString(params: Record<string, string | number | null | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

// Activity is stored by UTC calendar day. Include today and the preceding days.
export function overviewFrom(days: number, now = Date.now()) {
  const day = 86_400_000;
  return days ? (Math.floor(now / day) - days + 1) * day : undefined;
}

export const getOverview = (p: { mode?: string; from?: number }) => apiFetch<Overview>(`${BASE}/overview${queryString(p)}`);
export const listTrades = (query: string) => apiFetch<TradePage>(`${BASE}/trades${query}`);
export const tradesCsvUrl = (query: string) => `${BASE}/trades/export.csv${query}`;
export const tagTrades = (ids: string[], add: string[], remove: string[]) =>
  apiFetch<{ ok: true; updated: number }>(`${BASE}/trades`, { method: "PATCH", body: { ids, add, remove } });
export const getCrossAnalytics = (query: string) => apiFetch<CrossAnalytics>(`${BASE}/analytics${query}`);
export const analyticsCsvUrl = (query: string) => `${BASE}/analytics/export.csv${query}`;
export const patchSession = (id: string, body: { name?: string; description?: string | null; status?: "ARCHIVED"; costs?: ReplaySession["costs"]; risk?: ReplaySession["risk"] }) =>
  apiFetch<ReplaySession>(`${BASE}/sessions/${encodeURIComponent(id)}`, { method: "PATCH", body });

// ---- formatting and maths
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The largest three units of a duration, e.g. [[1,"mo"],[26,"d"],[4,"hr"]]; months are 30 days, years 365. */
export function durationParts(ms: number): [number, string][] {
  if (ms > 0 && ms < MINUTE) return [[Math.max(1, Math.floor(ms / 1000)), "sec"]];
  const units: [number, string][] = [[365 * DAY, "yr"], [30 * DAY, "mo"], [DAY, "d"], [HOUR, "hr"], [MINUTE, "min"]];
  let rest = Math.max(0, ms);
  const all = units.map(([size, name]) => {
    const n = Math.floor(rest / size);
    rest -= n * size;
    return [n, name] as [number, string];
  });
  const first = all.findIndex(([n]) => n > 0);
  if (first < 0) return [[0, "min"]];
  return all.slice(first, first + 3).filter(([n]) => n > 0);
}

/** How far the replay clock is through the session's range, and the whole days left. */
export function progressOf(s: Pick<ReplaySession, "phase" | "range_start" | "range_end" | "clock_time">) {
  if (s.phase === "finished") return { share: 1, daysLeft: 0 };
  const share = Math.min(1, Math.max(0, (s.clock_time - s.range_start) / (s.range_end - s.range_start || 1)));
  return { share, daysLeft: Math.ceil(Math.max(0, s.range_end - s.clock_time) / DAY) };
}

/** "2026-03" → "Mar 2026". */
export const monthLabel = (key: string) =>
  new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

/** Every month from the first to the last in `rows`, so a chart's time axis has no gaps. */
export function fillMonths<T extends { month: string }>(rows: T[], empty: (month: string) => T): T[] {
  if (!rows.length) return [];
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const sorted = [...byMonth.keys()].sort();
  const out: T[] = [];
  let [y, m] = sorted[0]!.split("-").map(Number) as [number, number];
  for (;;) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push(byMonth.get(key) ?? empty(key));
    if (key >= sorted[sorted.length - 1]!) return out;
    if (++m > 12) {
      m = 1;
      y += 1;
    }
  }
}

/** Monday of the week a YYYY-MM-DD date falls in. */
function weekOf(date: string) {
  const t = Date.parse(`${date}T00:00:00Z`);
  return new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}

/** Average net of the months, weeks and days that had trades; null without any. */
export function periodAverages(daily: Analytics["daily"]) {
  const average = (key: (date: string) => string) => {
    const sums = new Map<string, number>();
    for (const d of daily) sums.set(key(d.date), (sums.get(key(d.date)) ?? 0) + d.net);
    return sums.size ? [...sums.values()].reduce((a, b) => a + b, 0) / sums.size : null;
  };
  return { month: average((d) => d.slice(0, 7)), week: average(weekOf), day: average((d) => d) };
}
