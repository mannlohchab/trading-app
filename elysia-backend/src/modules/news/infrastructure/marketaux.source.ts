// Marketaux (https://www.marketaux.com/documentation): financial news tagged with stock/crypto/forex entities.
// The free plan allows 100 requests a day and 3 articles per request. The token travels in the query
// string, so URLs are never logged or put into errors.
import { NewsSourceUnavailableError } from '../application/errors';
import type { NewsSource } from '../application/ports';
import type { RawNewsItem } from '../domain/article';
import { SourceGate, type FetchOptions } from './http-fetch';

type Entry = {
  title?: unknown; description?: unknown; snippet?: unknown; url?: unknown; image_url?: unknown; published_at?: unknown; source?: unknown;
  entities?: { symbol?: unknown; sentiment_score?: unknown }[] | null;
};

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export class MarketauxSource implements NewsSource {
  readonly id = 'marketaux';
  readonly name = 'Marketaux';
  readonly kind = 'aggregator' as const;
  private readonly gate: SourceGate;

  constructor(private readonly config: { apiKey: string; baseUrl?: string; intervalMs: number; limit?: number }, options: FetchOptions = {}) {
    this.gate = new SourceGate(this.name, options);
  }

  get intervalMs() { return this.config.intervalMs; }

  async fetchLatest(): Promise<RawNewsItem[]> {
    const base = (this.config.baseUrl ?? 'https://api.marketaux.com').replace(/\/+$/, '');
    const query = new URLSearchParams({ api_token: this.config.apiKey, language: 'en', filter_entities: 'true', limit: String(this.config.limit ?? 3) });
    const body = await this.gate.json<{ data?: unknown }>(`${base}/v1/news/all?${query}`);
    if (!Array.isArray(body?.data)) throw new NewsSourceUnavailableError(`${this.name} returned an unexpected response`);
    return (body.data as Entry[]).flatMap((e): RawNewsItem[] => {
      const title = str(e?.title), url = str(e?.url);
      if (!title || !url) return [];
      const published = str(e.published_at) ? new Date(e.published_at as string) : null;
      const scores = (e.entities ?? []).map(x => x?.sentiment_score).filter((s): s is number => typeof s === 'number');
      return [{
        url, title,
        summary: str(e.description) ?? str(e.snippet),
        imageUrl: str(e.image_url),
        publisher: str(e.source) ?? this.name,
        publishedAt: published && !Number.isNaN(published.getTime()) ? published : null,
        assets: (e.entities ?? []).map(x => str(x?.symbol)?.split(/[:.]/)[0] ?? null).filter((s): s is string => !!s),
        metadata: scores.length ? { sentimentScore: Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(3)) } : {},
      }];
    });
  }
}
