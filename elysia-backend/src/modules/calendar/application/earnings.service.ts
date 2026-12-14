import { EARNINGS_SOURCE, EARNINGS_SOURCE_URL, EarningsUnavailableError, parseEarningsCsv, type EarningsFeed } from '../domain/earnings';

export type EarningsOptions = {
  apiKey?: string;
  request?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  baseUrl?: string;
};
export type EarningsHorizon = '3month' | '6month' | '12month';

const HOUR = 3_600_000;
// Alpha Vantage's free plan is 25 requests a day shared with news, so the list is fetched once and kept 12 hours.
const TTL = 12 * HOUR;

/** One shared upstream fetch per horizon; user filters (symbol, date range) are applied in memory. */
export class EarningsService {
  private readonly now: () => number;
  private readonly request: NonNullable<EarningsOptions['request']>;
  private saved?: { at: number; feed: EarningsFeed };
  private pending?: Promise<EarningsFeed>;
  private retryAt = 0;

  constructor(private readonly options: EarningsOptions = {}) {
    this.now = options.now ?? Date.now;
    this.request = options.request ?? fetch;
  }

  get enabled() { return !!this.options.apiKey; }

  async get(filter: { symbol?: string; from?: string; to?: string } = {}): Promise<EarningsFeed> {
    const feed = await this.load();
    const symbol = filter.symbol?.trim().toUpperCase();
    const items = feed.items.filter(e => (!symbol || e.symbol === symbol) && (!filter.from || e.reportDate >= filter.from) && (!filter.to || e.reportDate <= filter.to));
    return { ...feed, items };
  }

  private async load(): Promise<EarningsFeed> {
    if (!this.options.apiKey) throw new EarningsUnavailableError('The earnings calendar is not configured.');
    if (this.saved && this.now() - this.saved.at < TTL) return this.saved.feed;
    if (this.pending) return this.pending;
    if (this.now() < this.retryAt) return this.stale();
    this.pending = this.fetchFeed().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private stale(): EarningsFeed {
    if (this.saved) return { ...this.saved.feed, stale: true };
    throw new EarningsUnavailableError();
  }

  private async fetchFeed(): Promise<EarningsFeed> {
    try {
      const base = (this.options.baseUrl ?? 'https://www.alphavantage.co').replace(/\/+$/, '');
      const query = new URLSearchParams({ function: 'EARNINGS_CALENDAR', horizon: '3month', apikey: this.options.apiKey! });
      const response = await this.request(`${base}/query?${query}`, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new EarningsUnavailableError();
      // Quota and key problems come back as 200 with JSON instead of CSV; parseEarningsCsv rejects that.
      const items = parseEarningsCsv(await response.text());
      const at = this.now();
      const feed: EarningsFeed = { items, source: EARNINGS_SOURCE, sourceUrl: EARNINGS_SOURCE_URL, fetchedAt: new Date(at).toISOString(), stale: false };
      this.saved = { at, feed };
      this.retryAt = 0;
      return feed;
    } catch {
      this.retryAt = this.now() + HOUR;
      return this.stale();
    }
  }
}
