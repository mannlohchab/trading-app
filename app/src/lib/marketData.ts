// Backend market data (`/api/v1/market`: Binance spot, and forex as NSE currency futures from Dhan)
// in the shapes the screens render.
// Prices arrive as exact decimal strings; they become numbers here for display only.
import type { ChartCandle } from '@/components/charts/chartHtml';
import type { QuoteLike } from '@/components/markets/InstrumentRow';
import { api } from './api';
import { DEMO_MODE } from './demoMode';
import { marketAssets } from './marketAssets';
import type { HistoryResponse } from './marketHistory';
import { candlePrecision, decimalsOf } from './pricePrecision';

export { candlePrecision, decimalsOf };

export const EXCHANGE = 'BINANCE';
/** Forex pairs (USDINR, EURUSD, …): front-month NSE currency futures served by the backend from Dhan. */
export const FOREX = 'FOREX';
const isForex = (exchange?: string) => exchange?.toUpperCase() === FOREX;
/** `&exchange=` for non-default exchanges (the backend defaults to Binance). */
const exchangeParam = (exchange: string) => (exchange === EXCHANGE ? '' : `&exchange=${encodeURIComponent(exchange)}`);
/** NSE currency futures tick in 0.0025 rupees / 0.0001 dollars, and 0.01 when priced in yen. */
const forexPrecision = (quoteCurrency?: string) => (quoteCurrency === 'JPY' ? 2 : 4);

export type BackendTicker = {
  exchange: string; symbol: string; lastPrice: string; priceChange: string; priceChangePercent: string;
  openPrice: string; highPrice: string; lowPrice: string; volume: string; quoteVolume: string;
  bidPrice: string | null; askPrice: string | null; time: number;
};
export type BackendCandle = {
  openTime: number; closeTime: number; open: string; high: string; low: string; close: string; volume: string; isClosed: boolean;
};
export type BackendInstrument = {
  exchange: string; symbol: string; baseAsset: string; quoteAsset: string; pricePrecision: number | null;
  quantityPrecision: number | null; tickSize: string | null; stepSize: string | null; isActive: boolean;
  metadata: Record<string, unknown>;
};

export type DetailQuote = QuoteLike & { open?: number; high?: number; low?: number; close?: number; volume?: number; bid?: number; ask?: number };

const NAMES: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', BNB: 'BNB', SOL: 'Solana', XRP: 'XRP', DOGE: 'Dogecoin', ADA: 'Cardano', TRX: 'TRON',
  AVAX: 'Avalanche', LINK: 'Chainlink', DOT: 'Polkadot', LTC: 'Litecoin', BCH: 'Bitcoin Cash', SHIB: 'Shiba Inu',
  TON: 'Toncoin', SUI: 'Sui', NEAR: 'NEAR Protocol', APT: 'Aptos', UNI: 'Uniswap', ATOM: 'Cosmos', XLM: 'Stellar',
  PEPE: 'Pepe', USDC: 'USD Coin', FDUSD: 'First Digital USD', ARB: 'Arbitrum', OP: 'Optimism', FIL: 'Filecoin',
  ETC: 'Ethereum Classic', HBAR: 'Hedera', ICP: 'Internet Computer', AAVE: 'Aave', TAO: 'Bittensor', WLD: 'Worldcoin',
};

/** Human name for a pair, e.g. BTCUSDT → "Bitcoin", USDINR → "USD / INR". Falls back to "BASE / QUOTE". */
export function pairName(symbol: string, base?: string, quote?: string, exchange = EXCHANGE) {
  const [b, q] = base && quote ? [base, quote] : marketAssets(symbol, exchange) ?? [symbol, ''];
  if (isForex(exchange)) return `${b} / ${q}`;
  return NAMES[b] ?? (q ? `${b} / ${q}` : b);
}



const num = (value: string | null | undefined) => (value == null ? undefined : Number(value));

export function tickerToQuote(t: BackendTicker): DetailQuote {
  const assets = marketAssets(t.symbol, t.exchange);
  const forex = isForex(t.exchange);
  const currency = assets?.[1] ?? (forex ? 'INR' : 'USDT');
  return {
    symbol: t.symbol, exchange: t.exchange, name: pairName(t.symbol, undefined, undefined, t.exchange), currency,
    assetClass: forex ? 'forex' : 'crypto', pricePrecision: forex ? forexPrecision(currency) : decimalsOf(t.lastPrice),
    ltp: Number(t.lastPrice), change: Number(t.priceChange), changePercent: Number(t.priceChangePercent),
    // Binance reports a rolling 24h window (close = 24h open); forex reports the session (close = previous close).
    open: num(t.openPrice), high: num(t.highPrice), low: num(t.lowPrice),
    close: forex ? Number(t.lastPrice) - Number(t.priceChange) : num(t.openPrice), volume: num(t.volume),
    bid: num(t.bidPrice), ask: num(t.askPrice), source: forex ? 'dhan' : 'binance', asOf: t.time / 1000,
  };
}

export const candleToChart = (c: BackendCandle): ChartCandle => ({
  time: c.openTime / 1000, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close), volume: Number(c.volume),
});

type ListSort = 'volume' | 'gainers' | 'losers';
export type ExploreData = { crypto: QuoteLike[]; forex: QuoteLike[]; constituents: QuoteLike[]; isDemo: boolean };

/** Stablecoins and fiat tokens priced near 1 USDT: noise in discovery lists, still searchable and tradable. */
const PEGGED = new Set(['USDC', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'USDE', 'USD1', 'RLUSD', 'BFUSD', 'XUSD', 'EUR', 'EURI', 'AEUR', 'PAXG', 'XAUT']);
export const isPegged = (symbol: string) => PEGGED.has(marketAssets(symbol, EXCHANGE)?.[0] ?? '');

/** Forex pairs, or none when the server has no forex source (Dhan not configured or unavailable). */
async function fetchForexTickers(sort: ListSort, signal?: AbortSignal): Promise<DetailQuote[]> {
  try {
    const { tickers } = await api<{ tickers: BackendTicker[] }>(`/api/v1/market/tickers?exchange=${FOREX}&sort=${sort}&limit=20`, { signal });
    return tickers.map(tickerToQuote);
  } catch (error) {
    if (signal?.aborted) throw error;
    return [];
  }
}

/** Most active USDT pairs (or top gainers/losers) with 24h statistics, without stablecoin pairs, plus forex pairs. */
export async function fetchTickerList(sort: ListSort = 'volume', limit = 30, signal?: AbortSignal): Promise<ExploreData> {
  if (DEMO_MODE) return api<ExploreData>('/api/market/explore', { signal });
  const [{ tickers }, forex] = await Promise.all([
    api<{ tickers: BackendTicker[] }>(`/api/v1/market/tickers?quote=USDT&sort=${sort}&limit=${limit + 15}`, { signal }),
    fetchForexTickers(sort, signal),
  ]);
  const crypto = tickers.filter(t => !isPegged(t.symbol)).slice(0, limit).map(tickerToQuote);
  return { crypto, forex, constituents: [], isDemo: false };
}

export async function fetchQuote(symbol: string, signal?: AbortSignal, exchange = EXCHANGE): Promise<{ quote: DetailQuote; isDemo: boolean }> {
  if (DEMO_MODE) return api(`/api/market/quote/${encodeURIComponent(symbol)}?exchange=${exchange}`, { signal });
  const { tickers } = await api<{ tickers: BackendTicker[] }>(`/api/v1/market/tickers?symbols=${encodeURIComponent(symbol)}${exchangeParam(exchange)}`, { signal });
  if (!tickers[0]) throw new Error(`${symbol} has no price right now.`);
  return { quote: tickerToQuote(tickers[0]), isDemo: false };
}

export type CandlesResponse = { candles: ChartCandle[]; source?: 'binance' | 'dhan' | 'demo'; pricePrecision?: number; currency?: string };

/** OHLCV, oldest first, with times in seconds as the charts expect. */
export async function fetchCandles(symbol: string, timeframe: string, limit = 500, signal?: AbortSignal, exchange = EXCHANGE): Promise<CandlesResponse> {
  if (DEMO_MODE) return api(`/api/market/candles/${encodeURIComponent(symbol)}?exchange=${exchange}&timeframe=${timeframe}`, { signal });
  const res = await api<{ candles: BackendCandle[] }>(`/api/v1/market/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}&limit=${limit}${exchangeParam(exchange)}`, { signal });
  const candles = res.candles.map(candleToChart);
  const forex = isForex(exchange);
  const currency = marketAssets(symbol, exchange)?.[1] ?? (forex ? 'INR' : 'USDT');
  return { candles, source: forex ? 'dhan' : 'binance', currency,
    pricePrecision: forex ? forexPrecision(currency) : candlePrecision(res.candles) };
}

/** Closing prices for sparklines and previews. */
export async function fetchHistory(symbol: string, timeframe: string, limit = 300, signal?: AbortSignal, exchange = EXCHANGE): Promise<HistoryResponse> {
  if (DEMO_MODE) return api(`/api/market/candles/${encodeURIComponent(symbol)}?exchange=${exchange}&timeframe=${timeframe}&liveOnly=true`, { signal });
  const { candles, source = 'binance' } = await fetchCandles(symbol, timeframe, limit, signal, exchange);
  const live = source === 'dhan' ? 'dhan' as const : 'binance' as const;
  return { candles: candles.map(c => ({ time: c.time, close: c.close, source: live })), isDemo: false, source: live };
}

export type SearchResult = { symbol: string; exchange: string; name: string };

/** Search the instrument catalog (USDT pairs, then forex pairs). */
export async function searchPairs(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  if (DEMO_MODE) return (await api<{ results: SearchResult[] }>(`/api/market/search?q=${encodeURIComponent(query)}`, { signal })).results;
  const q = query.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const qs = q ? `&q=${encodeURIComponent(q)}` : '';
  const [crypto, forex] = await Promise.all([
    api<{ symbols: BackendInstrument[] }>(`/api/v1/market/symbols?quote=USDT&limit=50${qs}`, { signal }),
    api<{ symbols: BackendInstrument[] }>(`/api/v1/market/symbols?exchange=${FOREX}&limit=20${qs}`, { signal }).catch(error => {
      if (signal?.aborted) throw error;
      return { symbols: [] as BackendInstrument[] };
    }),
  ]);
  return [...crypto.symbols, ...forex.symbols].map(s => ({ symbol: s.symbol, exchange: s.exchange, name: pairName(s.symbol, s.baseAsset, s.quoteAsset, s.exchange) }));
}

/** Trading rules (tick, lot step, minimum notional) for one pair. */
export async function fetchInstrument(symbol: string, signal?: AbortSignal): Promise<BackendInstrument | null> {
  const { symbols } = await api<{ symbols: BackendInstrument[] }>(`/api/v1/market/symbols?q=${encodeURIComponent(symbol)}&limit=20`, { signal });
  return symbols.find(s => s.symbol === symbol) ?? null;
}
