// HTTP client for api.tradingviewapi.com (third-party TradingView data gateway): batch quotes and
// OHLCV candles with the API key as a Bearer token. The key stays server-side.
import { ProviderUnavailableError } from '../../application/errors';

export type TradingViewCredentials = { apiKey: string; baseUrl?: string };

export const TRADINGVIEW_BASE_URL = 'https://api.tradingviewapi.com';

/** Quote fields the adapter asks for (everything it maps, nothing more). */
export const QUOTE_FIELDS = 'lp,ch,chp,open_price,high_price,low_price,prev_close_price,volume,bid,ask,pricescale,minmov';

export type TvQuote = {
  lp?: number;
  ch?: number;
  chp?: number;
  open_price?: number;
  high_price?: number;
  low_price?: number;
  prev_close_price?: number;
  volume?: number;
  bid?: number | null;
  ask?: number | null;
  pricescale?: number;
  minmov?: number;
};

export type TvBar = { time?: number; open?: number; close?: number; max?: number; min?: number; volume?: number };

const TIMEOUT_MS = 20_000;

export class TradingViewHttp {
  private readonly baseUrl: string;

  constructor(private readonly credentials: TradingViewCredentials) {
    this.baseUrl = (credentials.baseUrl ?? TRADINGVIEW_BASE_URL).replace(/\/$/, '');
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${this.credentials.apiKey}`, 'Content-Type': 'application/json', ...init.headers },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ProviderUnavailableError('TradingView API is unreachable');
    }
    if (response.status === 429) throw new ProviderUnavailableError('TradingView API rate limit', 5_000);
    if (!response.ok) throw new ProviderUnavailableError(`TradingView API HTTP ${response.status}`);
    const body = (await response.json().catch(() => null)) as { success?: boolean; error?: string; data?: unknown } | null;
    if (!body || body.success === false) throw new ProviderUnavailableError(`TradingView API error: ${body?.error ?? 'bad response'}`);
    return body.data as T;
  }

  /** Quotes for TradingView symbols ("NSE:RELIANCE"), keyed by that symbol. Failed ones are left out. */
  async quotes(tvSymbols: string[]): Promise<Map<string, TvQuote>> {
    const out = new Map<string, TvQuote>();
    // The batch endpoint takes at most 10 symbols per request.
    for (let i = 0; i < tvSymbols.length; i += 10) {
      const data = await this.request<{ data?: { success?: boolean; symbol?: string; data?: TvQuote }[] }>('/api/quote/batch', {
        method: 'POST',
        body: JSON.stringify({ symbols: tvSymbols.slice(i, i + 10), fields: QUOTE_FIELDS }),
      });
      for (const item of data?.data ?? []) {
        if (item?.success && item.symbol && item.data) out.set(item.symbol, item.data);
      }
    }
    return out;
  }

  /** Bars for a TradingView symbol, newest first as served. `to` is Unix seconds. */
  async bars(tvSymbol: string, timeframe: string, options: { range: number; to?: number }): Promise<TvBar[]> {
    const params = new URLSearchParams({ timeframe, range: String(options.range) });
    if (options.to !== undefined) params.set('to', String(options.to));
    const data = await this.request<{ history?: TvBar[] }>(
      `/api/price/ohlcv/${encodeURIComponent(tvSymbol)}?${params.toString()}`,
      { method: 'GET' },
    );
    return data?.history ?? [];
  }
}
