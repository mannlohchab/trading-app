import { and, asc, gte, inArray, lte, sql } from 'drizzle-orm';
import { economicEvents } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type {
  EconomicEventFilter,
  EconomicEventRecord,
  EconomicEventRepository,
  EconomicEventUpsert,
} from '../application/ports';

export class DrizzleEconomicEventRepository implements EconomicEventRepository {
  constructor(private readonly db: AppDatabase) {}

  async upsertMany(events: EconomicEventUpsert[]): Promise<number> {
    if (!events.length) return 0;
    const written = await this.db
      .insert(economicEvents)
      .values(events)
      .onConflictDoUpdate({
        target: [economicEvents.source, economicEvents.eventTime, economicEvents.currency, economicEvents.title],
        // The newest reading of an event wins (a later import fills in actuals, the feed refreshes).
        set: {
          impact: sql`excluded.impact`,
          actual: sql`excluded.actual`,
          forecast: sql`excluded.forecast`,
          previous: sql`excluded.previous`,
          updatedAt: sql`now()`,
        },
      })
      .returning({ id: economicEvents.id });
    return written.length;
  }

  async query({ from, to, currencies, impact }: EconomicEventFilter) {
    const conditions = [gte(economicEvents.eventTime, from), lte(economicEvents.eventTime, to)];
    if (currencies?.length) conditions.push(inArray(economicEvents.currency, currencies));
    if (impact?.length) conditions.push(inArray(economicEvents.impact, impact));
    const rows = await this.db
      .select()
      .from(economicEvents)
      .where(and(...conditions))
      .orderBy(asc(economicEvents.eventTime), asc(economicEvents.currency), asc(economicEvents.title));
    return rows as EconomicEventRecord[];
  }

  async coverage() {
    // Cast through text: min/max(bigint) does not pass through the column's number mapping.
    const [row] = await this.db
      .select({ from: sql<string | null>`min(${economicEvents.eventTime})::text`, to: sql<string | null>`max(${economicEvents.eventTime})::text` })
      .from(economicEvents);
    if (!row?.from || !row.to) return null;
    return { from: Number(row.from), to: Number(row.to) };
  }
}
