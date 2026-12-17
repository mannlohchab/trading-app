// Economic calendar (`/api/v1/calendar`): the provider's published week (Forex Factory), cached
// for an hour by the backend. There are no query parameters; range, impact and currency filters
// are applied here, in the browser.
import { apiFetch } from "./client";

export interface CalendarEvent {
  /** Stable within a week: currency, published time and title. */
  id: string;
  /** Event name, e.g. "Non-Farm Employment Change". */
  event: string;
  /** The feed's "country" is a currency code (USD, EUR, …). */
  country: string;
  currency: string | null;
  /** YYYY-MM-DD. For holidays it is the market-local day. */
  day: string | null;
  /** UTC instant, or null for holidays and events without a set time. */
  date: string | null;
  /** True when there is no exact time (`date` is null). */
  estimated: boolean;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  unit: string | null;
  reference: string | null;
  /** 1 low, 2 medium, 3 high; null for holidays and unrated rows. */
  importance: 1 | 2 | 3 | null;
  /** "holiday" for bank holidays, otherwise null. */
  status: string | null;
  source: string;
  url: string;
  sourceUrl: string;
  updatedAt: string | null;
  dataStale: boolean;
}

export interface CalendarFeed {
  items: CalendarEvent[];
  source: string;
  sourceUrl: string;
  fetchedAt: string;
  /** Saved data served while the provider can't be reached (at most 24 h old). */
  stale: boolean;
  isDemo: boolean;
  notice: string;
}

/** This week's events, sorted by time. 503 `CALENDAR_UNAVAILABLE` when nothing usable is cached. */
export async function fetchCalendar(signal?: AbortSignal): Promise<CalendarFeed> {
  return apiFetch<CalendarFeed>("/api/v1/calendar", { signal });
}
