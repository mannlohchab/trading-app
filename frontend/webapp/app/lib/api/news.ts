// Crypto and macro headlines (`/api/v1/news`). The backend polls the sources and serves stored
// articles, newest first, with a stable keyset cursor; requests here never reach a source.
import { apiFetch } from "./client";

/** What a story may move: a coin, a currency, an FX pair or a commodity. */
export type NewsImpactKind = "crypto" | "currency" | "fx_pair" | "commodity";

export interface NewsImpact {
  /** "BTC", "USD", "EURUSD", "XAU". */
  code: string;
  kind: NewsImpactKind;
  /** "Bitcoin", "US Dollar", "EUR/USD", "Gold". */
  label: string;
}

export interface NewsArticle {
  id: string;
  title: string;
  summary: string | null;
  /** Original article (http/https only). */
  url: string;
  imageUrl: string | null;
  author: string | null;
  publisher: { key: string; name: string };
  publishedAt: string;
  /** Coin codes plus FX/commodity codes, e.g. ["BTC", "USD"]. */
  assets: string[];
  /** Classified `assets` for chips. Not in the README's example shape, so treated as optional. */
  impacts?: NewsImpact[];
  categories: string[];
  breaking: boolean;
  /** Provider ids that delivered the story. */
  sources: string[];
}

export interface NewsPage {
  articles: NewsArticle[];
  nextCursor: string | null;
}

export interface NewsSourceStatus {
  id: string;
  name: string;
  kind: "rss" | "aggregator";
  pollIntervalSeconds: number;
  status: "pending" | "ok" | "failing";
  lastSuccessAt: string | null;
  nextPollAt: string | null;
}

/** Backend page size limits. */
export const NEWS_PAGE = { default: 20, max: 50 } as const;

/** Same key the backend derives from a publisher name: "The Block" → "theblock". */
export const publisherKey = (name: string) =>
  name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "").slice(0, 50) || "unknown";

/**
 * Newest first. Filters combine: `asset` is a code such as BTC or XAU, `publisher` a publisher key
 * such as coindesk, `q` full-text search (2–100 characters; shorter text is not sent).
 */
export async function fetchNews(
  options: { limit?: number; cursor?: string; asset?: string; publisher?: string; q?: string } = {},
  signal?: AbortSignal,
): Promise<NewsPage> {
  const params = new URLSearchParams();
  if (options.limit) params.set("limit", String(Math.min(options.limit, NEWS_PAGE.max)));
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.asset && /^[A-Za-z0-9]{2,10}$/.test(options.asset)) params.set("asset", options.asset);
  if (options.publisher && /^[A-Za-z0-9]{1,50}$/.test(options.publisher)) params.set("publisher", options.publisher);
  const q = options.q?.trim();
  if (q && q.length >= 2) params.set("q", q.slice(0, 100));
  const qs = params.toString();
  return apiFetch<NewsPage>(`/api/v1/news${qs ? `?${qs}` : ""}`, { signal });
}

/** Stories flagged as breaking in the last 24 hours, newest first. No cursor. */
export async function fetchBreakingNews(limit = 20, signal?: AbortSignal): Promise<NewsArticle[]> {
  const { articles } = await apiFetch<{ articles: NewsArticle[] }>(
    `/api/v1/news/breaking?limit=${Math.min(limit, NEWS_PAGE.max)}`,
    { signal },
  );
  return articles;
}

/** Configured sources and whether their last poll worked. */
export async function fetchNewsSources(signal?: AbortSignal): Promise<NewsSourceStatus[]> {
  const { sources } = await apiFetch<{ sources: NewsSourceStatus[] }>("/api/v1/news/sources", { signal });
  return sources;
}

// Mirrors the backend's classification (modules/news/domain/impacts.ts) for articles without `impacts`.
const FX_PAIRS: Record<string, string> = { EURUSD: "EUR/USD", GBPUSD: "GBP/USD", USDJPY: "USD/JPY" };
const CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD", "CNY", "INR"]);
const COMMODITIES: Record<string, string> = { XAU: "Gold", XAG: "Silver", WTI: "Crude Oil (WTI)", COPPER: "Copper" };
const KIND_ORDER: Record<NewsImpactKind, number> = { fx_pair: 0, currency: 1, commodity: 2, crypto: 3 };

/** The article's chips: the backend's `impacts`, or its `assets` classified the same way. */
export function articleImpacts(article: NewsArticle): NewsImpact[] {
  if (article.impacts?.length) return article.impacts;
  return (article.assets ?? [])
    .map((raw): NewsImpact => {
      const code = raw.toUpperCase();
      if (FX_PAIRS[code]) return { code, kind: "fx_pair", label: FX_PAIRS[code] };
      if (CURRENCIES.has(code)) return { code, kind: "currency", label: code };
      if (COMMODITIES[code]) return { code, kind: "commodity", label: COMMODITIES[code] };
      return { code, kind: "crypto", label: code };
    })
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.code.localeCompare(b.code));
}
