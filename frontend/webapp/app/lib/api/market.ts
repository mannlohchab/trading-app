// Market data from elysia-backend (`/api/v1/market`, Binance spot). Prices arrive as exact decimal
// strings and become numbers here for display only. Shapes ported from app/src/lib/marketData.ts.
import { marketAssets } from "../marketAssets";
import { candlePrecision, decimalsOf } from "../pricePrecision";
import type { Candle, Interval, Ticker } from "../types";
import { ApiError, apiFetch } from "./client";

export const EXCHANGE = "BINANCE";
export const DEFAULT_SYMBOL = "BTCUSDT";
/**
 * The other exchanges the backend serves: FOREX (spot forex, from EODHD or another configured
 * source) and NSE equities. Each is only listed when the backend has its data source.
 */
export const EXTRA_EXCHANGES = ["FOREX", "NSE"] as const;

/** Forex pairs use six letters, like EURUSD. */
export const isForexExchange = (exchange: string) => exchange === "FOREX";

// ---- Symbol → exchange registry ----------------------------------------------------------------
// Symbols stay bare strings everywhere ("EURUSD", "RELIANCE"); this map remembers which exchange
// each one trades on, persisted so a saved non-crypto pair still loads after a reload.

const EXCHANGES_KEY = "terminal.symbolExchanges";
let exchangeMap: Map<string, string> | null = null;

function exchanges(): Map<string, string> {
  if (exchangeMap) return exchangeMap;
  exchangeMap = new Map();
  if (typeof window !== "undefined") {
    try {
      const saved = JSON.parse(window.localStorage.getItem(EXCHANGES_KEY) ?? "{}");
      if (saved && typeof saved === "object") {
        for (const [symbol, exchange] of Object.entries(saved)) {
          if (typeof exchange === "string") exchangeMap.set(symbol, exchange);
        }
      }
    } catch {
      // Unreadable storage: everything defaults to Binance until the market list loads.
    }
  }
  return exchangeMap;
}

export function registerExchange(symbol: string, exchange: string) {
  const map = exchanges();
  if ((map.get(symbol) ?? EXCHANGE) === exchange) return;
  map.set(symbol, exchange);
  try {
    window.localStorage.setItem(EXCHANGES_KEY, JSON.stringify(Object.fromEntries([...map].filter(([, e]) => e !== EXCHANGE))));
  } catch {
    // Full or blocked storage: the in-memory map still works for this session.
  }
}

export function exchangeOf(symbol: string): string {
  return exchanges().get(symbol) ?? EXCHANGE;
}

/** Stream-topic key for a pair: "FOREX:EURUSD", "BINANCE:BTCUSDT". */
export const marketKey = (symbol: string) => `${exchangeOf(symbol)}:${symbol}`;

export interface BackendTicker {
  exchange: string;
  symbol: string;
  lastPrice: string;
  priceChange: string;
  priceChangePercent: string;
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
  quoteVolume: string;
  bidPrice: string | null;
  askPrice: string | null;
  time: number;
}

export interface BackendCandle {
  openTime: number;
  closeTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  isClosed: boolean;
}

export interface BackendInstrument {
  exchange: string;
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  pricePrecision: number | null;
  quantityPrecision: number | null;
  tickSize: string | null;
  stepSize: string | null;
  isActive: boolean;
  metadata: Record<string, unknown>;
}

const NAMES: Record<string, string> = {
  BTC: "Bitcoin", ETH: "Ethereum", BNB: "BNB", SOL: "Solana", XRP: "XRP", DOGE: "Dogecoin",
  ADA: "Cardano", TRX: "TRON", AVAX: "Avalanche", LINK: "Chainlink", DOT: "Polkadot",
  LTC: "Litecoin", BCH: "Bitcoin Cash", SHIB: "Shiba Inu", TON: "Toncoin", SUI: "Sui",
  NEAR: "NEAR Protocol", APT: "Aptos", UNI: "Uniswap", ATOM: "Cosmos", XLM: "Stellar",
  PEPE: "Pepe", ARB: "Arbitrum", OP: "Optimism", FIL: "Filecoin", ETC: "Ethereum Classic",
  HBAR: "Hedera", ICP: "Internet Computer", AAVE: "Aave", TAO: "Bittensor", WLD: "Worldcoin",
};

/** Spot forex pairs and metals with a name people say out loud. */
const FX_NAMES: Record<string, string> = {
  XAUUSD: "Gold / US Dollar", XAGUSD: "Silver / US Dollar",
};

/** Short names for the NSE catalog. */
const NSE_NAMES: Record<string, string> = {
  NIFTY: "Nifty 50", BANKNIFTY: "Nifty Bank", RELIANCE: "Reliance Industries", TCS: "Tata Consultancy",
  HDFCBANK: "HDFC Bank", ICICIBANK: "ICICI Bank", INFY: "Infosys", SBIN: "State Bank of India",
  BHARTIARTL: "Bharti Airtel", ITC: "ITC", LT: "Larsen & Toubro", HCLTECH: "HCL Technologies",
  AXISBANK: "Axis Bank", KOTAKBANK: "Kotak Mahindra Bank", BAJFINANCE: "Bajaj Finance", MARUTI: "Maruti Suzuki",
  SUNPHARMA: "Sun Pharma", TITAN: "Titan", TATAMOTORS: "Tata Motors", TATASTEEL: "Tata Steel",
  WIPRO: "Wipro", ADANIENT: "Adani Enterprises", NTPC: "NTPC", POWERGRID: "Power Grid",
  ULTRACEMCO: "UltraTech Cement", ASIANPAINT: "Asian Paints",
};

/** The pair's base and quote, exchange-aware: EURUSD → [EUR, USD], RELIANCE → [RELIANCE, INR]. */
export function pairAssets(symbol: string): [string, string] {
  const exchange = exchangeOf(symbol);
  if (isForexExchange(exchange)) return [symbol.slice(0, 3), symbol.slice(3)];
  if (exchange === "NSE") return [symbol, "INR"];
  return marketAssets(symbol) ?? [symbol, ""];
}

/** Human name for a pair, e.g. BTCUSDT → "Bitcoin", RELIANCE → "Reliance Industries". */
export function pairName(symbol: string): string {
  const exchange = exchangeOf(symbol);
  if (exchange === "NSE") return NSE_NAMES[symbol] ?? symbol;
  if (isForexExchange(exchange)) return FX_NAMES[symbol] ?? `${symbol.slice(0, 3)} / ${symbol.slice(3)}`;
  const assets = marketAssets(symbol);
  if (!assets) return symbol;
  return NAMES[assets[0]] ?? `${assets[0]} / ${assets[1]}`;
}

const FX_CCY: Record<string, string> = {
  USD: "US Dollar", EUR: "Euro", GBP: "British Pound", JPY: "Japanese Yen", CHF: "Swiss Franc",
  AUD: "Australian Dollar", CAD: "Canadian Dollar", NZD: "New Zealand Dollar", INR: "Indian Rupee",
  CNH: "Chinese Yuan", SGD: "Singapore Dollar", XAU: "Gold", XAG: "Silver",
};

/** Canonical ticker shown as the primary instrument label: EURUSD, BTCUSDT, RELIANCE. */
export function pairTicker(symbol: string): string {
  return symbol;
}

/** Secondary name under the ticker. Null when it would only repeat the symbol. */
export function pairCaption(symbol: string): string | null {
  const exchange = exchangeOf(symbol);
  let name: string;
  if (exchange === "NSE") name = NSE_NAMES[symbol] ?? symbol;
  else if (isForexExchange(exchange)) {
    name = FX_NAMES[symbol] ?? [symbol.slice(0, 3), symbol.slice(3)].map((c) => FX_CCY[c] ?? c).join(" / ");
  } else name = pairName(symbol);
  const compact = name.replace(/[\s/·]/g, "").toUpperCase();
  return !name || compact === symbol.toUpperCase() ? null : name;
}

/** Stablecoins and fiat tokens priced near 1 USDT: noise in the market list. */
const PEGGED = new Set([
  "USDC", "FDUSD", "TUSD", "USDP", "DAI", "USDE", "USD1", "RLUSD", "BFUSD", "XUSD",
  "EUR", "EURI", "AEUR", "PAXG", "XAUT",
]);
const isPegged = (symbol: string) => PEGGED.has(marketAssets(symbol)?.[0] ?? "");

const num = (value: string | null | undefined) => (value == null ? 0 : Number(value));

export function tickerFromBackend(t: BackendTicker): Ticker {
  return {
    symbol: t.symbol,
    last: num(t.lastPrice),
    change24h: num(t.priceChange),
    changePct24h: num(t.priceChangePercent),
    open24h: num(t.openPrice),
    high24h: num(t.highPrice),
    low24h: num(t.lowPrice),
    volume24h: num(t.volume),
    quoteVolume24h: num(t.quoteVolume),
    bid: num(t.bidPrice),
    ask: num(t.askPrice),
    time: t.time,
    pricePrecision: decimalsOf(t.lastPrice),
  };
}

export function candleFromBackend(c: BackendCandle): Candle {
  return {
    time: c.openTime,
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
    volume: Number(c.volume),
  };
}

/** Empty ticker shell until the first quote arrives. */
export function emptyTicker(symbol: string = DEFAULT_SYMBOL): Ticker {
  return {
    symbol, last: 0, change24h: 0, changePct24h: 0, open24h: 0, high24h: 0, low24h: 0,
    volume24h: 0, quoteVolume24h: 0, bid: 0, ask: 0, time: 0, pricePrecision: 2,
  };
}

export interface ListedMarket {
  market: string;
  exchange: string;
  base: string;
  quote: string;
  name: string;
  last: number;
  changePct24h: number;
  /** 24h volume in the quote asset. */
  volume24h: number;
  pricePrecision: number;
}

function toListed(t: BackendTicker): ListedMarket {
  if (t.exchange && t.exchange !== EXCHANGE) registerExchange(t.symbol, t.exchange);
  const [base, quote] = pairAssets(t.symbol);
  return {
    market: t.symbol, exchange: t.exchange ?? EXCHANGE, base, quote, name: pairName(t.symbol),
    last: num(t.lastPrice), changePct24h: num(t.priceChangePercent),
    volume24h: num(t.quoteVolume), pricePrecision: decimalsOf(t.lastPrice),
  };
}

/** Exchange codes the backend serves; asked once, since they only change with its configuration. */
let servedExchanges: Promise<Set<string>> | null = null;

function fetchServedExchanges(): Promise<Set<string>> {
  servedExchanges ??= apiFetch<{ exchanges: { code: string }[] }>("/api/v1/market/exchanges")
    .then((res) => new Set(res.exchanges.map((e) => e.code)))
    .catch((err) => {
      // Not remembered: the next market list asks again.
      servedExchanges = null;
      throw err;
    });
  return servedExchanges;
}

/** Most active USDT pairs, plus every forex pair and NSE name the backend lists. */
export async function fetchMarkets(limit = 60, signal?: AbortSignal): Promise<ListedMarket[]> {
  // Only exchanges the backend has a data key for: asking for the others is a 404 every time.
  const served = await fetchServedExchanges().catch(() => null);
  const [crypto, ...extra] = await Promise.allSettled([
    apiFetch<{ tickers: BackendTicker[] }>(`/api/v1/market/tickers?quote=USDT&sort=volume&limit=${limit + 15}`, { signal }),
    ...EXTRA_EXCHANGES.filter((exchange) => !served || served.has(exchange)).map((exchange) =>
      apiFetch<{ tickers: BackendTicker[] }>(`/api/v1/market/tickers?exchange=${exchange}`, { signal }),
    ),
  ]);
  // Crypto is the backbone; a gateway exchange that fails just stays out of the list this round.
  if (crypto.status === "rejected") throw crypto.reason;
  return [
    ...crypto.value.tickers.filter((t) => !isPegged(t.symbol)).slice(0, limit).map(toListed),
    ...extra.flatMap((r) => (r.status === "fulfilled" ? r.value.tickers.map(toListed) : [])),
  ];
}

/** Search the USDT pair catalog, with current prices. */
export async function searchMarkets(query: string, signal?: AbortSignal): Promise<ListedMarket[]> {
  const q = query.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!q) return [];
  const { symbols } = await apiFetch<{ symbols: BackendInstrument[] }>(
    `/api/v1/market/symbols?quote=USDT&limit=30&q=${encodeURIComponent(q)}`,
    { signal },
  );
  const active = symbols.filter((s) => s.isActive).map((s) => s.symbol);
  if (!active.length) return [];
  const { tickers } = await apiFetch<{ tickers: BackendTicker[] }>(
    `/api/v1/market/tickers?symbols=${encodeURIComponent(active.join(","))}`,
    { signal },
  );
  const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
  return active.flatMap((s) => {
    const t = bySymbol.get(s);
    return t ? [toListed(t)] : [];
  });
}

/** Current tickers for an explicit set of pairs (watchlist seeds), across exchanges. */
export async function fetchTickers(symbols: string[], signal?: AbortSignal): Promise<Ticker[]> {
  if (!symbols.length) return [];
  const byExchange = new Map<string, string[]>();
  for (const symbol of symbols) {
    const exchange = exchangeOf(symbol);
    byExchange.set(exchange, [...(byExchange.get(exchange) ?? []), symbol]);
  }
  const pages = await Promise.all(
    [...byExchange].map(([exchange, list]) =>
      apiFetch<{ tickers: BackendTicker[] }>(
        `/api/v1/market/tickers?exchange=${exchange}&symbols=${encodeURIComponent(list.join(","))}`,
        { signal },
      ),
    ),
  );
  return pages.flatMap((p) => p.tickers.map(tickerFromBackend));
}

/**
 * Current tickers for the pinned pairs. One that no longer trades, or an exchange that isn't
 * answering, only leaves its own pairs out; it throws when nothing could be fetched.
 */
export async function fetchPinnedTickers(symbols: string[], signal?: AbortSignal): Promise<Ticker[]> {
  const byExchange = new Map<string, string[]>();
  for (const symbol of symbols) {
    const exchange = exchangeOf(symbol);
    byExchange.set(exchange, [...(byExchange.get(exchange) ?? []), symbol]);
  }
  const pages = await Promise.allSettled(
    [...byExchange.values()].map((list) =>
      fetchTickers(list, signal).catch(async (err) => {
        // The backend refuses the whole list over one unknown symbol: ask for each on its own.
        if (!(err instanceof ApiError) || err.code !== "UNKNOWN_SYMBOL") throw err;
        const each = await Promise.allSettled(list.map((symbol) => fetchTickers([symbol], signal)));
        return each.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
      }),
    ),
  );
  const failed = pages.find((p) => p.status === "rejected");
  if (failed && pages.every((p) => p.status === "rejected")) throw failed.reason;
  return pages.flatMap((p) => (p.status === "fulfilled" ? p.value : []));
}

export async function fetchTicker(symbol: string, signal?: AbortSignal): Promise<Ticker | null> {
  const { tickers } = await apiFetch<{ tickers: BackendTicker[] }>(
    `/api/v1/market/tickers?exchange=${exchangeOf(symbol)}&symbols=${encodeURIComponent(symbol)}`,
    { signal },
  );
  return tickers[0] ? tickerFromBackend(tickers[0]) : null;
}

/** Trading rules (tick, lot step, minimum notional) for one pair. */
export async function fetchInstrument(symbol: string, signal?: AbortSignal): Promise<BackendInstrument | null> {
  const { symbols } = await apiFetch<{ symbols: BackendInstrument[] }>(
    `/api/v1/market/symbols?exchange=${exchangeOf(symbol)}&q=${encodeURIComponent(symbol)}&limit=20`,
    { signal },
  );
  return symbols.find((s) => s.symbol === symbol) ?? null;
}

/** OHLCV, oldest first. `endTime` (unix ms) pages back through history. */
export async function fetchCandles(
  symbol: string,
  interval: Interval,
  limit = 500,
  endTime?: number,
  signal?: AbortSignal,
): Promise<{ candles: Candle[]; pricePrecision: number }> {
  const q = new URLSearchParams({ symbol, exchange: exchangeOf(symbol), timeframe: interval, limit: String(limit) });
  if (endTime !== undefined) q.set("endTime", String(endTime));
  const res = await apiFetch<{ candles: BackendCandle[] }>(`/api/v1/market/candles?${q}`, { signal });
  return { candles: res.candles.map(candleFromBackend), pricePrecision: candlePrecision(res.candles) };
}

/** A ticker list for one exchange: most traded, or the biggest movers (24h). */
export async function fetchTickerList(
  params: { exchange?: string; quote?: string; sort?: "volume" | "gainers" | "losers"; limit?: number },
  signal?: AbortSignal,
): Promise<(Ticker & { exchange: string })[]> {
  const q = new URLSearchParams();
  if (params.exchange) q.set("exchange", params.exchange);
  if (params.quote) q.set("quote", params.quote);
  if (params.sort) q.set("sort", params.sort);
  if (params.limit) q.set("limit", String(params.limit));
  const { tickers } = await apiFetch<{ tickers: BackendTicker[] }>(`/api/v1/market/tickers?${q}`, { signal });
  return tickers
    .filter((t) => !(t.exchange ?? EXCHANGE).startsWith("BINANCE") || !isPegged(t.symbol))
    .map((t) => {
      const exchange = t.exchange ?? params.exchange ?? EXCHANGE;
      if (exchange !== EXCHANGE) registerExchange(t.symbol, exchange);
      return { ...tickerFromBackend(t), exchange };
    });
}

/**
 * Close-price series for list rows (oldest first), keyed by symbol: the last `limit` candles of
 * `timeframe`. Best effort: a symbol without history right now maps to an empty array.
 */
export async function fetchSparklines(
  exchange: string,
  symbols: string[],
  options: { timeframe?: Interval; limit?: number } = {},
  signal?: AbortSignal,
): Promise<Record<string, number[]>> {
  if (!symbols.length) return {};
  const q = new URLSearchParams({ exchange, symbols: symbols.join(","), timeframe: options.timeframe ?? "1h", limit: String(options.limit ?? 24) });
  const { sparklines } = await apiFetch<{ sparklines: { symbol: string; closes: string[] }[] }>(`/api/v1/market/sparklines?${q}`, { signal });
  return Object.fromEntries(sparklines.map((s) => [s.symbol, s.closes.map(Number).filter(Number.isFinite)]));
}
