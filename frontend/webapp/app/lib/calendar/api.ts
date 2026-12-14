// Economic events and earnings dates: /api/v1/calendar.
import { apiFetch } from "../api/client";

export type Impact = "low" | "medium" | "high" | "holiday";
export type EconomicEvent = {
  id: string;
  time: string;
  allDay: boolean;
  currency: string;
  event: string;
  impact: Impact | null;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
};
export type EarningsItem = { symbol: string; name: string | null; reportDate: string; fiscalEnd: string | null; epsEstimate: number | null; currency: string | null };

export const listEvents = (from: string, to: string) => apiFetch<{ items: EconomicEvent[]; stale: boolean; source: string }>(`/api/v1/calendar/events?from=${from}&to=${to}`);
export const listEarnings = (symbol?: string) =>
  apiFetch<{ items: EarningsItem[]; stale: boolean; source: string }>(`/api/v1/calendar/earnings${symbol ? `?symbol=${encodeURIComponent(symbol)}` : ""}`);

const IST_MS = 19_800_000;
/** YYYY-MM-DD of an instant on the IST calendar. */
export const istDay = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 10);
export const istTime = (iso: string) => new Date(Date.parse(iso) + IST_MS).toISOString().slice(11, 16);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Monday of the week containing `day`. */
export const weekStart = (day: string) => {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((dow + 6) % 7));
};

export type Market = "forex" | "indian" | "crypto";
export type DayArticle = { id: string; title: string; summary: string | null; url: string; imageUrl: string | null; publisher: { key: string; name: string }; publishedAt: string; assets: string[]; breaking: boolean };
export type DayNews = { date: string; groups: Record<Market, DayArticle[]>; counts: Record<Market, number> };
/** All stories published on one IST day, grouped by market. */
export const dayNews = (date: string) => apiFetch<DayNews>(`/api/v1/news/day?date=${date}`);
