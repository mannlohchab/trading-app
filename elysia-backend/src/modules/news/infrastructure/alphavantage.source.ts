// Alpha Vantage NEWS_SENTIMENT (https://www.alphavantage.co/documentation/#news-sentiment).
// The free plan allows 25 requests a day, shared with the earnings calendar, so the default poll is slow.
// The key travels in the query string, so URLs are never logged or put into errors.
import { NewsSourceUnavailableError } from '../application/errors';
import type { NewsSource } from '../application/ports';
import type { RawNewsItem } from '../domain/article';
import { SourceGate, type FetchOptions } from './http-fetch';

type Entry = {
  title?: unknown; url?: unknown; time_published?: unknown; summary?: unknown; banner_image?: unknown; source?: unknown;
  authors?: unknown; ticker_sentiment?: { ticker?: unknown; relevance_score?: unknown }[] | null;
  overall_sentiment_score?: unknown; overall_sentiment_label?: unknown; topics?: { topic?: unknown }[] | null;
};

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** "20240131T093000" (UTC) → Date. */
export function parseAlphaVantageTime(value: unknown): Date | null {
  const m = typeof value === 'string' ? /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?$/.exec(value) : null;
  if (!m) return null;
  const date = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "CRYPTO:BTC" / "FOREX:USD" → "BTC" / "USD". */
const symbolOf = (ticker: unknown) => str(ticker)?.split(':').pop() ?? null;

export class AlphaVantageNewsSource implements NewsSource {
  readonly id = 'alphavantage';
  readonly name = 'Alpha Vantage';
  readonly kind = 'aggregator' as const;
  private readonly gate: SourceGate;

  constructor(private readonly config: { apiKey: string; baseUrl?: string; intervalMs: number; topics?: string }, options: FetchOptions = {}) {
    this.gate = new SourceGate(this.name, options);
  }

  get intervalMs() { return this.config.intervalMs; }

  async fetchLatest(): Promise<RawNewsItem[]> {
    const base = (this.config.baseUrl ?? 'https://www.alphavantage.co').replace(/\/+$/, '');
    const query = new URLSearchParams({ function: 'NEWS_SENTIMENT', sort: 'LATEST', limit: '50', apikey: this.config.apiKey });
    if (this.config.topics) query.set('topics', this.config.topics);
    const body = await this.gate.json<{ feed?: unknown; Information?: unknown; Note?: unknown }>(`${base}/query?${query}`);
    // Quota and key problems come back as HTTP 200 with a message instead of a feed.
    if (!Array.isArray(body?.feed)) {
      const limited = str(body?.Information) ?? str(body?.Note);
      throw new NewsSourceUnavailableError(limited ? `${this.name} refused the request (quota or key)` : `${this.name} returned an unexpected response`, limited ? 60 * 60_000 : undefined);
    }
    return (body.feed as Entry[]).flatMap((e): RawNewsItem[] => {
      const title = str(e?.title), url = str(e?.url);
      if (!title || !url) return [];
      const tickers = (e.ticker_sentiment ?? []).filter(t => Number(t?.relevance_score ?? 0) >= 0.3).map(t => symbolOf(t?.ticker)).filter((t): t is string => !!t);
      return [{
        url, title,
        summary: str(e.summary),
        imageUrl: str(e.banner_image),
        author: Array.isArray(e.authors) ? str(e.authors[0]) : null,
        publisher: str(e.source) ?? this.name,
        publishedAt: parseAlphaVantageTime(e.time_published),
        categories: (e.topics ?? []).map(t => str(t?.topic)).filter((t): t is string => !!t),
        assets: tickers,
        metadata: {
          ...(typeof e.overall_sentiment_score === 'number' && { sentimentScore: e.overall_sentiment_score }),
          ...(str(e.overall_sentiment_label) && { sentiment: e.overall_sentiment_label }),
        },
      }];
    });
  }
}
