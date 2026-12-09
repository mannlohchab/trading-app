// Market module: instrument catalog, tickers, candles and live data. Crypto from Binance, forex
// (NSE currency futures) from Dhan, NSE equities and indices from TrueData (or the TradingView
// gateway without TrueData credentials). Other sources are added by registering more adapters.
import type { AppDatabase } from '../../db/types';
import type { UserGuard } from '../identity';
import { InstrumentCatalogService } from './application/instrument-catalog.service';
import { LiveMarketHub } from './application/live-market.hub';
import { MarketDataService } from './application/market-data.service';
import type { Clock, LiveFeed, MarketDataProvider } from './application/ports';
import { BinanceLiveFeed } from './infrastructure/binance/binance-live-feed';
import { BinanceRestProvider } from './infrastructure/binance/binance-rest.provider';
import { DhanContractBook } from './infrastructure/dhan/dhan-contracts';
import { DhanHttp, type DhanCredentials } from './infrastructure/dhan/dhan-http';
import { DhanLiveFeed } from './infrastructure/dhan/dhan-live-feed';
import { DhanRestProvider } from './infrastructure/dhan/dhan-rest.provider';
import { DrizzleCandleRepository } from './infrastructure/drizzle-candle.repository';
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
export type ExchangeAdapters = { provider: MarketDataProvider; feed?: LiveFeed };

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
}) {
  const clock = deps.clock ?? systemClock;
  const providers = deps.exchanges.map(e => e.provider);
  const instruments = new DrizzleInstrumentRepository(deps.db);
  const candles = new DrizzleCandleRepository(deps.db);
  const catalog = new InstrumentCatalogService({ providers, instruments, clock });
  const service = new MarketDataService({ providers, instruments, candles, cache: new MemoryCache(() => clock.now().getTime()), clock, log });
  const hub = new LiveMarketHub({ feeds: deps.exchanges.flatMap(e => e.feed ?? []), instruments, candles, log });

  let syncTimer: ReturnType<typeof setInterval> | undefined;
  return {
    catalog,
    service,
    hub,
    routes: marketRoutes({ service, hub, requireActiveUser: deps.requireActiveUser, defaultExchange: deps.defaultExchange ?? providers[0]?.exchange ?? 'BINANCE' }),
    /** Syncs stale catalogs now and every few hours. */
    startCatalogSync(everyMs = 6 * 3_600_000) {
      const run = () => catalog.syncStale().then(r => console.info('[market] catalog sync', JSON.stringify(r))).catch(e => log('Catalog sync failed', e));
      void run();
      syncTimer = setInterval(run, everyMs);
    },
    stop() {
      clearInterval(syncTimer);
      hub.stop();
    },
  };
}

export type MarketModule = ReturnType<typeof createMarketModule>;
