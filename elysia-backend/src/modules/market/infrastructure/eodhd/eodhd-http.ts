// Client for eodhd.com's REST API: intraday bars (/intraday, 1m, 5m and 1h), daily bars (/eod) and
// delayed quotes with the day's open, high, low and previous close (/real-time). EODHD takes the
// key only as the api_token query parameter, so URLs are never logged. Intraday requests cost 5
// API calls, the others 1 per symbol, against the plan's daily allowance.
import { ProviderUnavailableError } from '../../application/errors';
import { restTicker } from './eodhd-catalog';

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export const EODHD_BASE_URL = 'https://eodhd.com/api';

export type EodhdInterval = '1m' | '5m' | '1h';
export const INTERVAL_MS: Record<EodhdInterval, number> = { '1m': 60_000, '5m': 300_000, '1h': 3_600_000 };
/** Longest window one intraday request may span. */
export const MAX_RANGE_MS: Record<EodhdInterval, number> = { '1m': 120 * 86_400_000, '5m': 600 * 86_400_000, '1h': 7200 * 86_400_000 };

/**
 * An OHLC bar: `time` is the bar's start (Unix ms). Spot forex has no exchange volume: `volume` is
 * EODHD's count of price updates. `ticks` is set on minutes the live feed recorded: how many prices
 * our stream delivered, a small share of EODHD's count (see EodhdVolumeScale).
 */
export type EodhdBar = { time: number; open: number; high: number; low: number; close: number; volume?: number; ticks?: number };
/** A delayed quote (about a minute behind) with today's session and the previous close. */
export type EodhdQuote = { time: number; open: number; high: number; low: number; close: number; prevClose?: number };

const GAP_MS = 50;
const num = (value: unknown) => (value === null || value === undefined || value === '' || value === 'NA' ? NaN : Number(value));
const volume = (value: unknown) => Math.max(0, num(value)) || 0;
const validBar = (b: EodhdBar) => Number.isFinite(b.time) && [b.open, b.high, b.low, b.close].every(v => v > 0);

export class EodhdHttp {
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

  /** Intraday bars with a start in `[from, to]` (Unix ms), oldest first. */
  async intraday(symbol: string, interval: EodhdInterval, from: number, to: number): Promise<EodhdBar[]> {
    const body = await this.get<{ timestamp?: number; open?: unknown; high?: unknown; low?: unknown; close?: unknown; volume?: unknown }[]>(
      `/intraday/${restTicker(symbol)}`,
      { interval, from: String(Math.floor(from / 1000)), to: String(Math.floor(to / 1000)) },
    );
    return (Array.isArray(body) ? body : [])
      .map(r => ({ time: num(r?.timestamp) * 1000, open: num(r?.open), high: num(r?.high), low: num(r?.low), close: num(r?.close), volume: volume(r?.volume) }))
      .filter(validBar)
      .sort((a, b) => a.time - b.time);
  }

  /** Daily bars (UTC days) from `from` to `to` (Unix ms), oldest first. Today's bar is not there until the day ends. */
  async daily(symbol: string, from: number, to: number): Promise<EodhdBar[]> {
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const body = await this.get<{ date?: string; open?: unknown; high?: unknown; low?: unknown; close?: unknown; volume?: unknown }[]>(
      `/eod/${restTicker(symbol)}`,
      { period: 'd', from: day(from), to: day(to) },
    );
    return (Array.isArray(body) ? body : [])
      .map(r => ({ time: Date.parse(`${r?.date}T00:00:00Z`), open: num(r?.open), high: num(r?.high), low: num(r?.low), close: num(r?.close), volume: volume(r?.volume) }))
      .filter(validBar)
      .sort((a, b) => a.time - b.time);
  }

  /** Delayed quotes for pairs, keyed by pair. Pairs EODHD does not return are left out. */
  async quotes(symbols: string[]): Promise<Map<string, EodhdQuote>> {
    const out = new Map<string, EodhdQuote>();
    // EODHD suggests at most 15–20 tickers per request.
    for (let i = 0; i < symbols.length; i += 15) {
      const [first, ...rest] = symbols.slice(i, i + 15);
      if (!first) continue;
      const body = await this.get<unknown>(`/real-time/${restTicker(first)}`, rest.length ? { s: rest.map(restTicker).join(',') } : {});
      for (const r of (Array.isArray(body) ? body : [body]) as Record<string, unknown>[]) {
        const symbol = String(r?.code ?? '').replace(/\.FOREX$/, '');
        const quote = {
          time: num(r?.timestamp) * 1000,
          open: num(r?.open), high: num(r?.high), low: num(r?.low), close: num(r?.close),
          prevClose: num(r?.previousClose),
        };
        if (!symbol || !(quote.close > 0)) continue;
        out.set(symbol, {
          time: Number.isFinite(quote.time) && quote.time > 0 ? quote.time : this.now(),
          close: quote.close,
          open: quote.open > 0 ? quote.open : quote.close,
          high: quote.high > 0 ? quote.high : quote.close,
          low: quote.low > 0 ? quote.low : quote.close,
          prevClose: quote.prevClose > 0 ? quote.prevClose : undefined,
        });
      }
    }
    return out;
  }

  private async get<T>(path: string, params: Record<string, string>): Promise<T> {
    const wait = this.blockedUntil - this.now();
    if (wait > 0) throw new ProviderUnavailableError(`${this.blockReason}; retrying later`, wait);
    await this.slot();
    const query = new URLSearchParams({ ...params, fmt: 'json', api_token: this.options.apiKey }).toString();
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl ?? EODHD_BASE_URL}${path}?${query}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
      });
    } catch (error) {
      // The message of a failed fetch can carry the URL, and with it the key.
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'network error';
      throw new ProviderUnavailableError(`EODHD ${path} request failed (${reason})`);
    }
    const text = await response.text().catch(() => '');
    if (response.ok) {
      try { return JSON.parse(text) as T; } catch { throw new ProviderUnavailableError(`EODHD ${path} returned something other than JSON`); }
    }
    const reason = text.replace(/\s+/g, ' ').slice(0, 200) || `HTTP ${response.status}`;
    if (response.status === 401) {
      this.block(60_000, 'EODHD refused the API key');
      throw new ProviderUnavailableError(`EODHD refused the API key (${reason}). Check EODHD_API_KEY.`, 60_000);
    }
    if (response.status === 402) {
      this.block(15 * 60_000, 'EODHD daily API limit reached');
      throw new ProviderUnavailableError(`EODHD daily API limit reached (${reason})`, 15 * 60_000);
    }
    if (response.status === 429) {
      this.block(10_000, 'EODHD rate limit reached');
      throw new ProviderUnavailableError(`EODHD rate limited (${reason})`, 10_000);
    }
    if (response.status === 403) {
      throw new ProviderUnavailableError(`EODHD plan does not include ${path.split('/')[1]} for this pair (${reason})`, 60_000);
    }
    throw new ProviderUnavailableError(`EODHD ${path} failed (${response.status}: ${reason})`);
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
