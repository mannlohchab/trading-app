// Syncs every exchange's instrument catalog into Postgres now: `bun run market:sync`.
import { closeDatabase, db } from '../db/client';
import { InstrumentCatalogService } from '../modules/market/application/instrument-catalog.service';
import { config } from '../config';
import { binanceAdapters, dhanAdapters, fastForexAdapters, trueDataAdapters } from '../modules/market';
import { DrizzleInstrumentRepository } from '../modules/market/infrastructure/drizzle-instrument.repository';

const catalog = new InstrumentCatalogService({
  providers: [
    binanceAdapters().provider,
    ...(config.market.fastForex ? [fastForexAdapters(config.market.fastForex).provider] : []),
    ...(config.market.dhan && !config.market.fastForex ? [dhanAdapters(config.market.dhan).provider] : []),
    ...(config.market.trueData ? [trueDataAdapters(config.market.trueData).provider] : []),
  ],
  instruments: new DrizzleInstrumentRepository(db),
  clock: { now: () => new Date() },
  maxAgeMs: 0, // always sync
});
try {
  console.log(JSON.stringify(await catalog.syncStale(), null, 2));
} finally {
  await closeDatabase();
}
