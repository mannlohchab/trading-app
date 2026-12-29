// Fills in the volume of stored forex and gold candles. Until this was kept, every one was saved as
// 0. Reads EODHD's history and updates volume only: no price changes and no row is added.
//
//   bun run forex:volume                      what would be checked (no EODHD calls, no writes)
//   bun run forex:volume --apply              every pair and timeframe
//   bun run forex:volume --apply --symbol XAUUSD
//
// Safe to run again: volumes already filled from EODHD are left alone. EODHD's history runs hours
// behind, so the newest candles need a second run (or a chart load) a day later.
import { parseArgs } from 'node:util';
import { config } from '../config';
import { closeDatabase, db } from '../db/client';
import { withoutClosedMarket } from '../modules/market/domain/trading-hours';
import type { Timeframe } from '../modules/market/domain/market-options';
import type { Candle } from '../modules/market/domain/types';
import { DrizzleCandleRepository } from '../modules/market/infrastructure/drizzle-candle.repository';
import { DrizzleInstrumentRepository } from '../modules/market/infrastructure/drizzle-instrument.repository';
import { EODHD_LISTINGS, FOREX_EXCHANGE } from '../modules/market/infrastructure/eodhd/eodhd-catalog';
import { EodhdHttp, type EodhdBar } from '../modules/market/infrastructure/eodhd/eodhd-http';
import { aggregate, nextBucketStart, UTC_OFFSET_MS } from '../modules/market/infrastructure/ist-time';

const DAY = 86_400_000;
const CHUNK = 30 * DAY;
const INTRADAY: Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '4h'];
const DAILY: Timeframe[] = ['1d', '1w', '1M'];

const asCandle = (b: EodhdBar): Candle => ({
  openTime: b.time, closeTime: b.time, open: String(b.open), high: String(b.high), low: String(b.low), close: String(b.close),
  volume: String(Math.round(b.volume ?? 0)), quoteVolume: null, trades: null, isClosed: true,
});

/** Volume per candle of `timeframe`, leaving out a last candle the source bars do not reach the end of. */
export function volumesOf(symbol: string, bars: EodhdBar[], source: '1m' | '1d', timeframe: Timeframe, now: number) {
  const last = bars.at(-1);
  if (!last) return [];
  const reached = nextBucketStart(last.time, source, 0, UTC_OFFSET_MS);
  const open = withoutClosedMarket(FOREX_EXCHANGE, symbol, source, bars.map(asCandle));
  return aggregate(open, timeframe, now, 0, UTC_OFFSET_MS)
    .filter(c => c.closeTime < reached)
    .map(c => ({ openTime: c.openTime, volume: c.volume }));
}

async function main() {
  const { values } = parseArgs({ options: { apply: { type: 'boolean' }, symbol: { type: 'string' } } });
  const settings = config.market.eodhd;
  if (!settings) throw new Error('EODHD_API_KEY is not set');
  const http = new EodhdHttp(settings);
  const store = new DrizzleCandleRepository(db);
  const symbols = EODHD_LISTINGS.map(l => l.symbol).filter(s => !values.symbol || s === values.symbol.toUpperCase());
  const instruments = await new DrizzleInstrumentRepository(db).findActive(FOREX_EXCHANGE, symbols);
  const now = Date.now();
  for (const symbol of symbols) {
    const id = instruments.get(symbol)?.id;
    if (!id) { console.log(`${symbol}: not in the catalog`); continue; }
    const coverage = await store.coverage(id);
    const oldest = (tfs: Timeframe[]) => Math.min(...tfs.flatMap(tf => coverage[tf]?.from ?? []));
    const fromMinutes = oldest(INTRADAY), fromDays = oldest(DAILY);
    if (!values.apply) {
      console.log(symbol, Object.entries(coverage).map(([tf, c]) => `${tf}:${c.bars}`).join(' '));
      continue;
    }
    const changed: Partial<Record<Timeframe, number>> = {};
    const fill = async (tfs: Timeframe[], source: '1m' | '1d', bars: EodhdBar[]) => {
      for (const tf of tfs) if (coverage[tf]) changed[tf] = (changed[tf] ?? 0) + await store.fillVolumes(id, tf, volumesOf(symbol, bars, source, tf, now));
    };
    // Chunks start and end on UTC days, which every intraday candle fits inside.
    if (Number.isFinite(fromMinutes)) for (let from = Math.floor(fromMinutes / DAY) * DAY; from < now; from += CHUNK) {
      await fill(INTRADAY, '1m', await http.intraday(symbol, '1m', from, Math.min(from + CHUNK, now) - 1));
    }
    if (Number.isFinite(fromDays)) await fill(DAILY, '1d', await http.daily(symbol, fromDays, now));
    console.log(symbol, 'filled', JSON.stringify(changed));
  }
  await closeDatabase();
}

if (import.meta.main) await main();
