// Client for api.fastforex.io: live bid/ask quotes (/fx/quote) and OHLC history
// (/fx/ohlc/time-series, Premium plan). The API key goes in the X-API-KEY header, so it never
// appears in URLs or logs. Every request counts against the plan's monthly call quota.
import { ProviderUnavailableError } from '../../application/errors';

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export const FASTFOREX_BASE_URL = 'https://api.fastforex.io';

/** FastForex intervals: ISO 8601 durations. */
export type FastForexInterval = 'PT1M' | 'PT1H' | 'P1D';
/** Most bars one OHLC request returns. */
export const OHLC_PAGE_LIMIT = 100;
/** Most pairs one quote request takes. */
export const QUOTE_BATCH = 10;

export type FastForexQuote = { bid: number; ask: number; time: number };
/** An OHLC bar: `time` is the bar's start (Unix ms), prices per one unit of the base currency. */
export type FastForexBar = { time: number; open: number; high: number; low: number; close: number };

const GAP_MS = 100;

/** FastForex quotes some pairs per 100 or 1,000 units of the base currency; the app wants one unit. */
const perUnit = (value: unknown, size: unknown) => {
  const n = Number(value);
  const s = Number(size);
  return Number.isFinite(n) ? (Number.isFinite(s) && s > 0 ? n / s : n) : NaN;
};

export class FastForexHttp {
  private nextSlot = 0;
  private blockedUntil = 0;
  private blockReason = '';

  constructor(private readonly options: {
    apiKey: string;
    baseUrl?: string;
    fetch?: Fetcher;
    timeoutMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  }) {}

  /** Bid/ask for up to 10 pairs, keyed by pair. Pairs FastForex does not return are left out. */
  async quotes(pairs: string[]): Promise<Map<string, FastForexQuote>> {
    const out = new Map<string, FastForexQuote>();
    for (let i = 0; i < pairs.length; i += QUOTE_BATCH) {
      const body = await this.get<{ quotes?: Record<string, { bid?: string; ask?: string; tsp?: string; size?: number }> }>(
        '/fx/quote', { pairs: pairs.slice(i, i + QUOTE_BATCH).join(',') });
      for (const [pair, q] of Object.entries(body?.quotes ?? {})) {
        const bid = perUnit(q?.bid, q?.size);
        const ask = perUnit(q?.ask, q?.size);
        if (!(bid > 0)) continue;
        const time = Number(q?.tsp);
        out.set(pair.replace('/', ''), { bid, ask: ask > 0 ? ask : bid, time: Number.isFinite(time) && time > 0 ? time : this.now() });
      }
    }
    return out;
  }

  /** Up to 100 bars ending at `end` (Unix ms), oldest first. */
  async ohlc(pair: string, interval: FastForexInterval, end: number, limit = OHLC_PAGE_LIMIT): Promise<FastForexBar[]> {
    const body = await this.get<{ size?: number; results?: { dtm?: number | string; o?: number; h?: number; l?: number; c?: number }[] }>(
      '/fx/ohlc/time-series',
      { pair, interval, end: String(Math.floor(end)), limit: String(Math.min(OHLC_PAGE_LIMIT, Math.max(1, limit))), dtmfmt: 'TSP' },
    );
    const bars: FastForexBar[] = [];
    for (const r of body?.results ?? []) {
      const time = typeof r?.dtm === 'number' ? r.dtm : Number(r?.dtm);
      const [open, high, low, close] = [r?.o, r?.h, r?.l, r?.c].map(v => perUnit(v, body.size));
      if (!Number.isFinite(time) || ![open, high, low, close].every(v => v! > 0)) continue;
      bars.push({ time, open: open!, high: high!, low: low!, close: close! });
    }
    return bars.sort((a, b) => a.time - b.time);
  }

  /** Calls left this billing period, if FastForex reports it. */
  async remainingQuota(): Promise<{ remaining: number; monthly: number } | null> {
    const body = await this.get<{ monthly_quota?: number; current_period?: { remaining_quota?: number } }>('/usage', {});
    const remaining = Number(body?.current_period?.remaining_quota);
    const monthly = Number(body?.monthly_quota);
    return Number.isFinite(remaining) && Number.isFinite(monthly) ? { remaining, monthly } : null;
  }

  private async get<T>(path: string, params: Record<string, string>): Promise<T> {
    const wait = this.blockedUntil - this.now();
    if (wait > 0) throw new ProviderUnavailableError(`${this.blockReason}; retrying later`, wait);
    await this.slot();
    const query = new URLSearchParams(params).toString();
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl ?? FASTFOREX_BASE_URL}${path}${query ? `?${query}` : ''}`, {
        headers: { 'X-API-KEY': this.options.apiKey, accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
      });
    } catch (error) {
      throw new ProviderUnavailableError(`FastForex request failed: ${error instanceof Error ? error.message : error}`);
    }
    const json = (await response.json().catch(() => null)) as (T & { error?: string; message?: string }) | null;
    if (response.ok && json) return json;
    const reason = String(json?.error ?? json?.message ?? `HTTP ${response.status}`).slice(0, 200);
    if (response.status === 429) {
      this.block(5_000, 'FastForex rate limit or monthly quota reached');
      throw new ProviderUnavailableError(`FastForex rate limited (${reason})`, 5_000);
    }
    if (response.status === 401) {
      this.block(60_000, 'FastForex refused the API key');
      throw new ProviderUnavailableError(`FastForex refused the API key (${reason}). Check FASTFOREX_API_KEY.`, 60_000);
    }
    if (response.status === 403 && /historical data limited/i.test(reason)) {
      // Trial keys only reach back a week or two; newer history still loads.
      throw new FastForexHistoryLimitError(`FastForex history does not reach that far back on this plan (${reason})`);
    }
    if (response.status === 403) {
      // The endpoint is not on this plan (OHLC history needs Premium; quotes need Extra or Premium).
      throw new ProviderUnavailableError(`FastForex plan does not include ${path} (${reason}). Candles need the Premium plan.`, 60_000);
    }
    throw new ProviderUnavailableError(`FastForex ${path} failed (${reason})`);
  }

  private block(ms: number, reason: string) {
    this.blockedUntil = this.now() + ms;
    this.blockReason = reason;
  }

  private async slot() {
    const now = this.now();
    const at = Math.max(now, this.nextSlot);
    this.nextSlot = at + GAP_MS;
    if (at > now) await (this.options.sleep ?? Bun.sleep)(at - now);
  }

  private now() { return (this.options.now ?? Date.now)(); }
}

/** The plan's history window ends before the requested time (FastForex trials keep about a week). */
export class FastForexHistoryLimitError extends ProviderUnavailableError {
  constructor(message: string) {
    super(message);
    this.name = 'FastForexHistoryLimitError';
  }
}
