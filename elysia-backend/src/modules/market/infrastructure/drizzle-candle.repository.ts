import { and, count, desc, eq, gte, inArray, lt, lte, max, min, sql } from 'drizzle-orm';
import { marketCandles } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { CandleCoverage, CandleRepository } from '../application/ports';
import { isTimeframe, TIMEFRAMES, type Timeframe } from '../domain/market-options';
import { normalizeDecimal } from '../domain/rules';
import type { Candle } from '../domain/types';

const CHUNK = 500;
const dec = (v: string | null) => (v === null ? null : normalizeDecimal(v));

type Row = typeof marketCandles.$inferSelect;

const toCandle = (r: Row): Candle => ({
  openTime: r.openTime, closeTime: r.closeTime,
  open: dec(r.open)!, high: dec(r.high)!, low: dec(r.low)!, close: dec(r.close)!,
  volume: dec(r.volume)!, quoteVolume: dec(r.quoteVolume), trades: r.tradesCount, isClosed: r.isClosed,
});

export class DrizzleCandleRepository implements CandleRepository {
  constructor(private readonly db: AppDatabase) {}

  async saveClosed(symbolId: string, timeframe: Timeframe, candles: Candle[], options: { replace?: boolean; merge?: boolean; fillVolume?: boolean } = {}) {
    const closed = candles.filter(c => c.isClosed);
    for (let i = 0; i < closed.length; i += CHUNK) {
      const insert = this.db
        .insert(marketCandles)
        .values(closed.slice(i, i + CHUNK).map(c => ({
          symbolId, timeframe,
          openTime: c.openTime, closeTime: c.closeTime,
          open: c.open, high: c.high, low: c.low, close: c.close,
          volume: c.volume, quoteVolume: c.quoteVolume, tradesCount: c.trades,
          isClosed: true,
        })));
      const target = [marketCandles.symbolId, marketCandles.timeframe, marketCandles.openTime];
      if (options.replace) await insert.onConflictDoUpdate({ target, set: {
        closeTime: sql`excluded.close_time`, open: sql`excluded.open`, high: sql`excluded.high`,
        low: sql`excluded.low`, close: sql`excluded.close`, volume: sql`excluded.volume`,
        quoteVolume: sql`excluded.quote_volume`, tradesCount: sql`coalesce(excluded.trades_count, ${marketCandles.tradesCount})`, isClosed: true,
      } });
      // The stored part came first: its open stays, and the later part brings the close.
      else if (options.merge) await insert.onConflictDoUpdate({ target, set: {
        high: sql`greatest(${marketCandles.high}, excluded.high)`, low: sql`least(${marketCandles.low}, excluded.low)`, close: sql`excluded.close`,
        // The later part may already count the stored one (the feed reloads it), so they are not added.
        volume: sql`greatest(${marketCandles.volume}, excluded.volume)`, tradesCount: sql`greatest(${marketCandles.tradesCount}, excluded.trades_count)`,
      } });
      // A trade count marks an estimated volume (EODHD minutes recorded live); a row without one is official.
      else if (options.fillVolume) await insert.onConflictDoUpdate({ target, set: { volume: sql`excluded.volume` }, setWhere: sql`excluded.volume > 0 and excluded.volume <> ${marketCandles.volume} and (${marketCandles.volume} = 0 or (${marketCandles.tradesCount} is not null and excluded.trades_count is null))` });
      else await insert.onConflictDoNothing({ target });
    }
  }

  /** Missing volumes and live tick estimates on closed forex candles in [start, before). */
  async volumeTargets(symbolId: string, start: number, before: number) {
    const c = marketCandles;
    const rows = await this.db.select({ timeframe: c.timeframe, openTime: c.openTime, volume: c.volume })
      .from(c).where(and(
        eq(c.symbolId, symbolId), inArray(c.timeframe, TIMEFRAMES), eq(c.isClosed, true),
        gte(c.openTime, start), lt(c.openTime, before), lt(c.closeTime, before),
        sql`(${c.volume} = 0 or ${c.tradesCount} is not null)`,
      ));
    return rows.flatMap(r => isTimeframe(r.timeframe) ? [{ timeframe: r.timeframe, openTime: r.openTime, volume: Number(r.volume) }] : []);
  }

  /** Sets the volume of rows already stored, touching nothing else. Returns how many changed. */
  async fillVolumes(symbolId: string, timeframe: Timeframe, volumes: { openTime: number; volume: string }[]) {
    let changed = 0;
    for (let i = 0; i < volumes.length; i += CHUNK) {
      const rows = volumes.slice(i, i + CHUNK).filter(v => Number(v.volume) > 0);
      if (!rows.length) continue;
      const values = sql.join(rows.map(v => sql`(${v.openTime}::bigint, ${v.volume}::numeric)`), sql`, `);
      const updated = await this.db.update(marketCandles).set({ volume: sql`v.volume` })
        .from(sql`(values ${values}) as v(open_time, volume)`)
        .where(and(
          eq(marketCandles.symbolId, symbolId), eq(marketCandles.timeframe, timeframe),
          eq(marketCandles.isClosed, true), sql`${marketCandles.openTime} = v.open_time`,
          sql`(${marketCandles.volume} = 0 or ${marketCandles.tradesCount} is not null)`,
          sql`${marketCandles.volume} <> v.volume`,
        ))
        .returning({ id: marketCandles.id });
      changed += updated.length;
    }
    return changed;
  }

  async latest(symbolId: string, timeframe: Timeframe, { limit, endTime }: { limit: number; endTime?: number }) {
    const rows = await this.db
      .select()
      .from(marketCandles)
      .where(and(
        eq(marketCandles.symbolId, symbolId),
        eq(marketCandles.timeframe, timeframe),
        endTime !== undefined ? lte(marketCandles.openTime, endTime) : undefined,
      ))
      .orderBy(desc(marketCandles.openTime))
      .limit(limit);
    return rows.reverse().map(toCandle);
  }

  async range(symbolId: string, timeframe: Timeframe, { start, end, limit }: { start: number; end: number; limit?: number }) {
    const query = this.db
      .select()
      .from(marketCandles)
      .where(and(
        eq(marketCandles.symbolId, symbolId),
        eq(marketCandles.timeframe, timeframe),
        gte(marketCandles.openTime, start),
        lte(marketCandles.openTime, end),
      ))
      .orderBy(desc(marketCandles.openTime)); // newest first so `limit` clips the oldest, then reversed below
    const rows = limit === undefined ? await query : await query.limit(Math.max(1, Math.floor(limit)));
    return rows.reverse().map(toCandle);
  }

  async minuteVolumeByDay(symbolId: string, { start, end }: { start: number; end: number }) {
    const day = sql<string>`(${marketCandles.openTime} / 86400000)`;
    const rows = await this.db
      .select({ day, volume: sql<string>`sum(${marketCandles.volume})` })
      .from(marketCandles)
      .where(and(
        eq(marketCandles.symbolId, symbolId), eq(marketCandles.timeframe, '1m'),
        gte(marketCandles.openTime, start), lte(marketCandles.openTime, end),
      ))
      .groupBy(sql`1`);
    return new Map(rows.map(r => [Number(r.day) * 86_400_000, Number(r.volume)]));
  }

  async coverage(symbolId: string) {
    const rows = await this.db
      .select({
        timeframe: marketCandles.timeframe,
        from: min(marketCandles.openTime),
        to: max(marketCandles.openTime),
        bars: count(),
      })
      .from(marketCandles)
      .where(eq(marketCandles.symbolId, symbolId))
      .groupBy(marketCandles.timeframe);
    const out: Partial<Record<Timeframe, CandleCoverage>> = {};
    for (const row of rows) {
      if (row.from === null || row.to === null || !isTimeframe(row.timeframe)) continue;
      out[row.timeframe] = { from: row.from, to: row.to, bars: row.bars };
    }
    return out;
  }
}
