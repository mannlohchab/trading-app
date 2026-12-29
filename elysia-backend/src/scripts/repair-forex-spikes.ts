// Takes false prices (see eodhd-spikes.ts) out of stored forex and gold candles: cleans the stored
// minutes, then rebuilds the 5m to 4h candles those minutes are part of. Volume is kept, and daily
// and longer candles are left alone: they come from EODHD's own daily bars.
//
//   bun run forex:spikes --symbol EURUSD --from 2026-12-28             what would change (no writes)
//   bun run forex:spikes --symbol EURUSD --from 2026-12-28 --apply     change it
//
// Without --from every stored minute is checked. Safe to run again. Candles longer than a minute are only corrected where every minute is stored.
import { parseArgs } from 'node:util';
import { closeDatabase, db } from '../db/client';
import { completeMinuteCandles } from '../modules/market/application/forex-candle-repair';
import type { CandleRepository } from '../modules/market/application/ports';
import type { Candle } from '../modules/market/domain/types';
import { DrizzleCandleRepository } from '../modules/market/infrastructure/drizzle-candle.repository';
import { DrizzleInstrumentRepository } from '../modules/market/infrastructure/drizzle-instrument.repository';
import { EODHD_LISTINGS, FOREX_EXCHANGE, type EodhdListing } from '../modules/market/infrastructure/eodhd/eodhd-catalog';
import { withoutSpikes } from '../modules/market/infrastructure/eodhd/eodhd-spikes';
import { price } from '../modules/market/infrastructure/forex-ticker';

const TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h'] as const;

export async function repairSpikes(store: Pick<CandleRepository, 'range' | 'saveClosed'>, id: string, listing: EodhdListing, now: number, apply: boolean, from = 0) {
  const minutes = await store.range(id, '1m', { start: 0, end: now });
  const cleaned = withoutSpikes(minutes.map(c => ({
    time: c.openTime, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close),
    volume: Number(c.volume), ...(c.trades ? { ticks: c.trades } : {}),
  })));
  const text = (value: number) => price(value, listing.precision);
  const changed: Candle[] = [];
  const all = minutes.map((c, i) => {
    const b = cleaned[i]!;
    if (c.openTime < from || (b.open === Number(c.open) && b.high === Number(c.high) && b.low === Number(c.low) && b.close === Number(c.close))) return c;
    const fixed = { ...c, open: text(b.open), high: text(b.high), low: text(b.low), close: text(b.close) };
    changed.push(fixed);
    return fixed;
  });
  const counts: Record<string, number> = { '1m': changed.length };
  const write: [(typeof TIMEFRAMES)[number] | '1m', Candle[]][] = [['1m', changed]];
  for (const timeframe of TIMEFRAMES) {
    const stored = new Map((await store.range(id, timeframe, { start: minutes[0]?.openTime ?? 0, end: now })).map(c => [c.openTime, c]));
    const rebuilt = completeMinuteCandles(all, timeframe, now).flatMap(c => {
      const old = stored.get(c.openTime);
      // Only candles holding a corrected minute; the rest stay exactly as they are.
      const touched = old && changed.some(m => m.openTime >= c.openTime && m.openTime <= c.closeTime);
      return touched && (old.high !== c.high || old.low !== c.low || old.open !== c.open || old.close !== c.close) ? [{ ...c, volume: old.volume }] : [];
    });
    counts[timeframe] = rebuilt.length;
    write.push([timeframe, rebuilt]);
  }
  if (apply) for (const [timeframe, candles] of write) await store.saveClosed(id, timeframe, candles, { replace: true });
  return { counts, changed };
}

async function main() {
  const { values } = parseArgs({ options: { apply: { type: 'boolean' }, symbol: { type: 'string' }, from: { type: 'string' } } });
  const listing = EODHD_LISTINGS.find(l => l.symbol === values.symbol?.toUpperCase());
  if (!listing) throw new Error(`--symbol must be one of ${EODHD_LISTINGS.map(l => l.symbol).join(', ')}`);
  const from = values.from ? Date.parse(`${values.from}T00:00:00Z`) : 0;
  if (Number.isNaN(from)) throw new Error('--from must be a date like 2026-12-28');
  const id = (await new DrizzleInstrumentRepository(db).findActive(FOREX_EXCHANGE, [listing.symbol])).get(listing.symbol)?.id;
  if (!id) throw new Error(`${listing.symbol} is not in the catalog`);
  const { counts, changed } = await repairSpikes(new DrizzleCandleRepository(db), id, listing, Date.now(), Boolean(values.apply), from);
  const days: Record<string, number> = {};
  for (const c of changed) { const day = new Date(c.openTime).toISOString().slice(0, 10); days[day] = (days[day] ?? 0) + 1; }
  console.log(listing.symbol, values.apply ? 'corrected' : 'would correct', JSON.stringify(counts));
  console.log('minutes per day', JSON.stringify(days));
  await closeDatabase();
}

if (import.meta.main) await main();
