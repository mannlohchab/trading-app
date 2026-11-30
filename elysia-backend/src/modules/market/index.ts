// Market module: instrument catalog, tickers, candles and live data. Crypto from Binance, forex
// (NSE currency futures) from Dhan. Other sources are added by registering more adapters.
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
