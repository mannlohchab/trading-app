// Ports for the market module. One provider (and optionally one live feed) per exchange.
// Crypto exchanges, and later forex sources, are adapters behind these interfaces.
import type { Timeframe } from '../domain/market-options';
import type { Candle, Depth, Instrument, Ticker, Topic, Trade } from '../domain/types';

export interface MarketDataProvider {
  /** Exchange code this provider serves, e.g. "BINANCE". */
  readonly exchange: string;
  /** Timeframes whose provider history corrects previously stored closed bars. */
  readonly refreshClosedTimeframes?: readonly Timeframe[];
  /** Stored candles may lack volume, or hold an estimate, that this provider's history can supply. */
  readonly fillsStoredVolume?: boolean;
  fetchInstruments(): Promise<Instrument[]>;
  /** Set by providers whose symbol list is fixed in code: a missing one is synced at once. */
  fixedSymbols?(): string[];
  /** 24h tickers for `symbols`, or for every listed symbol when omitted. */
  fetchTickers(symbols?: string[]): Promise<Ticker[]>;
  /** Newest `limit` candles ending at `endTime` (or now), oldest first. */
  fetchCandles(symbol: string, timeframe: Timeframe, options: { limit: number; endTime?: number }): Promise<Candle[]>;
}

export type FeedStatus = 'idle' | 'connecting' | 'live' | 'reconnecting';
export type FeedEvent =
  | { type: 'ticker'; topic: Topic & { kind: 'ticker' }; ticker: Ticker }
  | { type: 'candle'; topic: Topic & { kind: 'candles' }; candle: Candle }
  | { type: 'depth'; topic: Topic & { kind: 'depth' }; depth: Depth }
  | { type: 'trade'; topic: Topic & { kind: 'trades' }; trade: Trade };

/** Streams live data for a set of topics on one exchange. */
export interface LiveFeed {
  readonly exchange: string;
  /** Replaces the full set of wanted topics. The feed connects, subscribes and disconnects as needed. */
  setTopics(topics: Topic[]): void;
  onEvent(listener: (event: FeedEvent) => void): void;
  onStatus(listener: (status: FeedStatus) => void): void;
  readonly status: FeedStatus;
  /** Closes the stream. A feed that still holds unsaved data returns a promise for saving it. */
  stop(): void | Promise<void>;
}

/** An active instrument plus its database id. */
export type StoredInstrument = Instrument & { id: string };

export interface InstrumentRepository {
  /** Upserts the exchange's instruments and deactivates ones it no longer lists. */
  sync(exchange: string, instruments: Instrument[]): Promise<{ upserted: number; deactivated: number }>;
  lastSyncedAt(exchange: string): Promise<Date | null>;
  listExchanges(): Promise<{ code: string; name: string; type: string }[]>;
  search(filter: { exchange: string; quoteAsset?: string; query?: string; limit: number; offset: number }): Promise<{ items: StoredInstrument[]; total: number }>;
  /** Active instruments among `symbols`, keyed by symbol. */
  findActive(exchange: string, symbols: string[]): Promise<Map<string, StoredInstrument>>;
  /** Symbols of all active instruments, optionally for one quote asset. */
  activeSymbols(exchange: string, quoteAsset?: string): Promise<Set<string>>;
}

/** How much history is stored for one symbol and timeframe: first open, last open and bar count. */
export type CandleCoverage = { from: number; to: number; bars: number };

export interface CandleRepository {
  /**
   * Stores closed candles. An existing row is kept, unless `replace` lets authoritative provider
   * history correct it, or `merge` joins the later part of a candle to the part already stored.
   * `fillVolume` keeps the stored prices but takes a volume the row lacks or only estimated.
   */
  saveClosed(symbolId: string, timeframe: Timeframe, candles: Candle[], options?: { replace?: boolean; merge?: boolean; fillVolume?: boolean }): Promise<void>;
  /** Newest `limit` stored candles ending at `endTime` (or the latest), oldest first. */
  latest(symbolId: string, timeframe: Timeframe, options: { limit: number; endTime?: number }): Promise<Candle[]>;
  /**
   * Stored candles with `openTime` in `[start, end]`, ascending. When the window holds more than
   * `limit` bars the newest ones are kept, so a caller paging backwards never loses the recent end.
   */
  range(symbolId: string, timeframe: Timeframe, options: { start: number; end: number; limit?: number }): Promise<Candle[]>;
  /** Volume of the stored 1-minute candles per UTC day (the day's start in Unix ms). */
  minuteVolumeByDay(symbolId: string, options: { start: number; end: number }): Promise<Map<number, number>>;
  /** Stored coverage per timeframe for one symbol (Unix milliseconds), only timeframes that have bars. */
  coverage(symbolId: string): Promise<Partial<Record<Timeframe, CandleCoverage>>>;
}

/** Short-lived cache with request coalescing (concurrent callers share one load). */
export interface Cache {
  getOrLoad<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T>;
}

export interface Clock {
  now(): Date;
}
