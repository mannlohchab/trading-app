import { and, count, desc, eq, gte, lte, max, min, sql } from 'drizzle-orm';
import { marketCandles } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { CandleCoverage, CandleRepository } from '../application/ports';
import { isTimeframe, type Timeframe } from '../domain/market-options';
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

  async saveClosed(symbolId: string, timeframe: Timeframe, candles: Candle[], options: { replace?: boolean; merge?: boolean } = {}) {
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
        quoteVolume: sql`excluded.quote_volume`, tradesCount: sql`excluded.trades_count`, isClosed: true,
      } });
      // The stored part came first: its open stays, and the later part brings the close.
      else if (options.merge) await insert.onConflictDoUpdate({ target, set: {
        high: sql`greatest(${marketCandles.high}, excluded.high)`, low: sql`least(${marketCandles.low}, excluded.low)`, close: sql`excluded.close`,
      } });
      else await insert.onConflictDoNothing({ target });
    }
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
