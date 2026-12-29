// Market module: instrument catalog, tickers, candles and live data. Crypto from Binance; forex
// from EODHD (spot), FastForex (spot), Dhan (NSE currency futures) or the TradingView gateway, in
// that order of preference; NSE equities and indices from TrueData or the gateway. Other sources are added by
// registering more adapters.
import type { AppDatabase } from '../../db/types';
import type { UserGuard } from '../identity';
import { PostgresJobQueue } from '../system/jobs';
import { InstrumentCatalogService } from './application/instrument-catalog.service';
import { LiveMarketHub } from './application/live-market.hub';
import { ForexVolumeBackfill } from './application/forex-volume-backfill';
import { ForexCandleRepair } from './application/forex-candle-repair';
import { MarketDataService } from './application/market-data.service';
import type { CandleRepository, Clock, InstrumentRepository, LiveFeed, MarketDataProvider } from './application/ports';
import { BinanceLiveFeed } from './infrastructure/binance/binance-live-feed';
import { BinanceRestProvider } from './infrastructure/binance/binance-rest.provider';
import { DhanContractBook } from './infrastructure/dhan/dhan-contracts';
import { DhanHttp, type DhanCredentials } from './infrastructure/dhan/dhan-http';
import { DhanLiveFeed } from './infrastructure/dhan/dhan-live-feed';
import { DhanRestProvider } from './infrastructure/dhan/dhan-rest.provider';
import { DrizzleCandleRepository } from './infrastructure/drizzle-candle.repository';
import { EodhdHttp } from './infrastructure/eodhd/eodhd-http';
import { EodhdLiveFeed } from './infrastructure/eodhd/eodhd-live-feed';
import { EodhdMinuteStore } from './infrastructure/eodhd/eodhd-minute-store';
import { EodhdRestProvider } from './infrastructure/eodhd/eodhd-rest.provider';
import { FastForexHttp } from './infrastructure/fastforex/fastforex-http';
import { FastForexLiveFeed } from './infrastructure/fastforex/fastforex-live-feed';
import { FastForexRestProvider } from './infrastructure/fastforex/fastforex-rest.provider';
import { DrizzleInstrumentRepository } from './infrastructure/drizzle-instrument.repository';
import { MemoryCache } from './infrastructure/memory-cache';
import { FOREX_EXCHANGE, FOREX_LISTINGS, NSE_EXCHANGE, NSE_LISTINGS } from './infrastructure/tradingview/tradingview-catalog';
import { TradingViewHttp, type TradingViewCredentials } from './infrastructure/tradingview/tradingview-http';
import { TradingViewLiveFeed } from './infrastructure/tradingview/tradingview-live-feed';
import { TradingViewRestProvider } from './infrastructure/tradingview/tradingview-rest.provider';
import { TrueDataHttp } from './infrastructure/truedata/truedata-http';
import { TrueDataLiveFeed, type TrueDataFeedCredentials } from './infrastructure/truedata/truedata-live-feed';
import { TrueDataRestProvider } from './infrastructure/truedata/truedata-rest.provider';
import { marketRoutes } from './http/market.routes';

export type { LiveFeed, MarketDataProvider } from './application/ports';
export type { Candle, Instrument, Ticker } from './domain/types';

/** One exchange's adapters. `feed` is optional for sources without live streaming. */
export type ExchangeAdapters = {
  provider: MarketDataProvider;
  feed?: LiveFeed;
  /** Direct REST history for volume repairs, without live estimates or chart caches. */
  volumeHistory?: Pick<EodhdHttp, 'intraday' | 'daily'>;
  /**
   * Called once the candle and instrument repositories exist. EODHD uses it to keep minute bars
   * in Postgres and, on the API process, to open the stream without waiting for the first chart.
   */
  whenReady?: (deps: { candles: CandleRepository; instruments: InstrumentRepository; connect: boolean }) => void;
};

export const binanceAdapters = (): ExchangeAdapters => ({ provider: new BinanceRestProvider(), feed: new BinanceLiveFeed() });

/** Public list of NSE currency instruments (Dhan redirects it to a signed download). */
const DHAN_INSTRUMENTS_URL = 'https://api.dhan.co/v2/instrument/NSE_CURRENCY';

/** Forex as the FOREX exchange: front-month NSE currency futures through Dhan's Data APIs. */
export function dhanAdapters(credentials: DhanCredentials): ExchangeAdapters {
  const dhanLog = (message: string, error?: unknown) => console.warn(`[market:dhan] ${message}`, error ?? '');
  const contracts = new DhanContractBook({
    load: async () => {
      const response = await fetch(DHAN_INSTRUMENTS_URL, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`instrument list HTTP ${response.status}`);
      return response.text();
    },
    log: dhanLog,
  });
  const provider = new DhanRestProvider({ http: new DhanHttp(credentials), contracts });
  const feed = new DhanLiveFeed({
    ...credentials,
    contracts,
    seed: (symbol, timeframe) => provider.fetchCandles(symbol, timeframe, { limit: 1 }).then(c => c.at(-1) ?? null),
    log: dhanLog,
  });
  return { provider, feed };
}

export type EodhdSettings = { apiKey: string; baseUrl?: string; streamUrl?: string };

/**
 * Spot forex as the FOREX exchange through EODHD: candles from its intraday and daily bars, live
 * prices from its WebSocket stream (every pair on one connection), and the day's open, high, low
 * and previous close from its delayed quotes. The stream also records minute bars that fill the
 * hours EODHD's REST history runs behind. Closed minutes are stored and reloaded, so that fill
 * survives a restart.
 */
export function eodhdAdapters(settings: EodhdSettings): ExchangeAdapters {
  const log = (message: string, error?: unknown) => console.warn(`[market:eodhd] ${message}`, error ?? '');
  const info = (message: string) => console.info(`[market:eodhd] ${message}`);
  const http = new EodhdHttp({ apiKey: settings.apiKey, baseUrl: settings.baseUrl });
  const provider = new EodhdRestProvider({ http, log });
  const feed = new EodhdLiveFeed({
    apiKey: settings.apiKey,
    url: settings.streamUrl,
    stats: { cached: s => provider.cachedStats(s), refresh: s => provider.refreshStats(s) },
    seed: (symbol, timeframe) => provider.fetchCandles(symbol, timeframe, { limit: 1 }).then(c => c.at(-1) ?? null),
    volumeScale: provider.volumeScale,
    log,
    info,
  });
  provider.live = feed;
  return {
    provider,
    feed,
    volumeHistory: http,
    whenReady({ candles, instruments, connect }) {
      const minuteStore = new EodhdMinuteStore({ candles, instruments, log });
      feed.useMinuteLog(minuteStore);
      provider.minuteHistory = (symbol, from, to) => minuteStore.range(symbol, from, to);
      provider.dailyVolumes = (symbol, from, to) => minuteStore.dailyVolumes(symbol, from, to);
      if (!connect) return;
      feed.begin();
      info('FOREX is served from EODHD; the live stream connects at startup and then stays connected');
    },
  };
}

export type FastForexSettings = { apiKey: string; streaming: boolean; maxStreamPairs: number; pollSeconds: number; baseUrl?: string };

/**
 * Spot forex as the FOREX exchange through FastForex: candles from its OHLC history (Premium plan),
 * live prices from its WebSocket stream (streaming add-on) or, for pairs it does not stream, from
 * slow quote polling that protects the monthly call quota.
 */
export function fastForexAdapters(settings: FastForexSettings): ExchangeAdapters {
  const ffLog = (message: string, error?: unknown) => console.warn(`[market:fastforex] ${message}`, error ?? '');
  const ffInfo = (message: string) => console.info(`[market:fastforex] ${message}`);
  const http = new FastForexHttp({ apiKey: settings.apiKey, baseUrl: settings.baseUrl });
  const provider = new FastForexRestProvider({ http, log: ffLog });
  const feed = new FastForexLiveFeed({
    apiKey: settings.apiKey,
    http,
    streaming: settings.streaming,
    maxStreamPairs: settings.maxStreamPairs,
    pollMs: settings.pollSeconds * 1000,
    stats: { cached: s => provider.cachedStats(s), refresh: s => provider.refreshStats(s) },
    seed: (symbol, timeframe) => provider.fetchCandles(symbol, timeframe, { limit: 1 }).then(c => c.at(-1) ?? null),
    log: ffLog,
    info: ffInfo,
  });
  provider.priceSource = feed;
  ffInfo(`FOREX is served from FastForex (${settings.streaming ? `streaming up to ${settings.maxStreamPairs} pairs, polling the rest` : 'polling'} every ${settings.pollSeconds} s); the live feed starts when forex data is first requested`);
  return { provider, feed };
}

/**
 * NSE equities and indices through TrueData: candles from the historical REST API, quotes and live
 * candles from the real-time feed. The provider's tickers read the feed's quote cache.
 */
export function trueDataAdapters(credentials: TrueDataFeedCredentials): ExchangeAdapters {
  const tdLog = (message: string, error?: unknown) => console.warn(`[market:truedata] ${message}`, error ?? '');
  const tdInfo = (message: string) => console.info(`[market:truedata] ${message}`);
  let provider: TrueDataRestProvider | undefined;
  const feed = new TrueDataLiveFeed({
    ...credentials,
    seed: (symbol, timeframe) => provider!.fetchCandles(symbol, timeframe, { limit: 1 }).then(c => c.at(-1) ?? null),
    log: tdLog,
    info: tdInfo,
  });
  provider = new TrueDataRestProvider({ http: new TrueDataHttp({ user: credentials.user, password: credentials.password, info: tdInfo }), quotes: feed });
  tdInfo(`NSE equities and indices are served from TrueData (user ${credentials.user}, live feed port ${credentials.port}); the live feed connects when NSE data is first requested`);
  return { provider, feed };
}

/**
 * Indian equities (NSE) and spot forex through the TradingView data gateway: a fixed catalog of
 * top names, quotes and candles over REST, and live data by polling. `exchanges` narrows which of
 * the two to register (so Dhan can keep FOREX, and TrueData NSE, when they are configured).
 */
export function tradingViewAdapters(
  credentials: TradingViewCredentials,
  exchanges: string[] = [NSE_EXCHANGE, FOREX_EXCHANGE],
): ExchangeAdapters[] {
  const http = new TradingViewHttp(credentials);
  const tvLog = (message: string, error?: unknown) => console.warn(`[market:tradingview] ${message}`, error ?? '');
  const catalogs = [
    { exchange: NSE_EXCHANGE, listings: NSE_LISTINGS },
    { exchange: FOREX_EXCHANGE, listings: FOREX_LISTINGS },
  ];
  return catalogs
    .filter(c => exchanges.includes(c.exchange))
    .map(({ exchange, listings }) => {
      const provider = new TradingViewRestProvider({ http, exchange, listings, log: tvLog });
      return { provider, feed: new TradingViewLiveFeed({ provider, exchange, log: tvLog }) };
    });
}

const systemClock: Clock = { now: () => new Date() };
const log = (message: string, error?: unknown) => console.warn(`[market] ${message}`, error ?? '');

export function createMarketModule(deps: {
  db: AppDatabase;
  requireActiveUser: UserGuard;
  exchanges: ExchangeAdapters[];
  defaultExchange?: string;
  clock?: Clock;
  /**
   * Open long-lived market streams at startup. The API process does; the jobs worker and one-off
   * scripts do not, so a second process does not take EODHD's forex socket from the one serving charts.
   */
  connectMarketFeeds?: boolean;
}) {
  const clock = deps.clock ?? systemClock;
  const providers = deps.exchanges.map(e => e.provider);
  const instruments = new DrizzleInstrumentRepository(deps.db);
  const candles = new DrizzleCandleRepository(deps.db);
  const catalog = new InstrumentCatalogService({ providers, instruments, clock });
  const service = new MarketDataService({ providers, instruments, candles, cache: new MemoryCache(() => clock.now().getTime()), clock, log });
  const hub = new LiveMarketHub({ feeds: deps.exchanges.flatMap(e => e.feed ?? []), instruments, candles, log });
  const connect = deps.connectMarketFeeds !== false;
  for (const exchange of deps.exchanges) exchange.whenReady?.({ candles, instruments, connect });
  const eodhd = providers.find((provider): provider is EodhdRestProvider => provider instanceof EodhdRestProvider);
  const repairDeps = {
    instruments, candles, queue: new PostgresJobQueue(deps.db, () => clock.now()),
    now: () => clock.now().getTime(),
    log: (message: string, fields?: Record<string, unknown>) => console.info(`[market:repair] ${message}`, fields ?? {}),
  };
  const repair = eodhd ? new ForexCandleRepair({ ...repairDeps, provider: eodhd }) : null;
  const http = deps.exchanges.find(e => e.provider === eodhd)?.volumeHistory;
  const backfill = eodhd && http ? new ForexVolumeBackfill({ ...repairDeps, http, symbols: eodhd.fixedSymbols() }) : null;

  let syncTimer: ReturnType<typeof setInterval> | undefined;
  let repairTimer: ReturnType<typeof setInterval> | undefined;
  return {
    catalog,
    service,
    hub,
    repairJobHandlers: [...(repair ? [repair.jobHandler] : []), ...(backfill ? [backfill.jobHandler] : [])],
    routes: marketRoutes({ service, hub, requireActiveUser: deps.requireActiveUser, defaultExchange: deps.defaultExchange ?? providers[0]?.exchange ?? 'BINANCE' }),
    /** Syncs stale catalogs now and every few hours. */
    startCatalogSync(everyMs = 6 * 3_600_000) {
      const run = () => catalog.syncStale().then(r => console.info('[market] catalog sync', JSON.stringify(r))).catch(e => log('Catalog sync failed', e));
      void run();
      syncTimer = setInterval(run, everyMs);
    },
    async startRepairScheduling(everyMs = 5 * 60_000) {
      if (!repair) return;
      const run = () => Promise.all([
        repair.schedule().catch(error => log('Scheduling forex candle repair failed', error)),
        backfill?.schedule().catch(error => log('Scheduling forex volume backfill failed', error)),
      ]);
      await run();
      repairTimer = setInterval(run, everyMs);
    },
    stopRepairScheduling() { clearInterval(repairTimer); },
    /** Resolves once the feeds have saved what they still held. */
    async stop() {
      clearInterval(syncTimer);
      clearInterval(repairTimer);
      await hub.stop();
    },
  };
}

export type MarketModule = ReturnType<typeof createMarketModule>;
