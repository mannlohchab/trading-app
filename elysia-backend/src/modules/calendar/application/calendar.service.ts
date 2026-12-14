import { CALENDAR_SOURCE, CALENDAR_SOURCE_URL, CalendarUnavailableError, normalizeWeek, type CalendarEvent, type CalendarFeed } from '../domain/calendar';
import type { EconomicEventFilter, EconomicEventRepository, EconomicEventUpsert } from './ports';

export type CalendarRequest = (url: string, init?: RequestInit) => Promise<Response>;
export type CalendarOptions = { request?: CalendarRequest; now?: () => number; events?: EconomicEventRepository };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FEED_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';

/**
 * One feed item as a stored event, or null when it has no usable timestamp: `date` is the exact
 * publish time, `day` alone (holidays, estimates) places the event at that day's UTC midnight.
 */
export function toStoredEvent(item: CalendarEvent): EconomicEventUpsert | null {
  const eventTime = item.date ? Date.parse(item.date) : item.day ? Date.parse(`${item.day}T00:00:00Z`) : NaN;
  if (!Number.isFinite(eventTime) || !item.currency) return null;
  const impact = item.status === 'holiday'
    ? 'holiday'
    : item.importance === 3 ? 'high' : item.importance === 2 ? 'medium' : item.importance === 1 ? 'low' : null;
  return {
    source: item.source, eventTime, currency: item.currency, title: item.event,
    impact, actual: item.actual, forecast: item.forecast, previous: item.previous,
  };
}

export type StoredEventView = {
  id: string; time: string; /** True when only the day is known (holidays, estimates): no clock time. */ allDay: boolean;
  currency: string; event: string; impact: string | null; actual: string | null; forecast: string | null; previous: string | null;
};

const viewOf = (e: { eventTime: number; currency: string; title: string; impact: string | null; actual: string | null; forecast: string | null; previous: string | null; source: string }): StoredEventView => ({
  id: JSON.stringify([e.source, e.eventTime, e.currency, e.title]), time: new Date(e.eventTime).toISOString(),
  allDay: e.impact === 'holiday' || e.eventTime % DAY === 0, currency: e.currency, event: e.title, impact: e.impact,
  actual: e.actual, forecast: e.forecast, previous: e.previous,
});

const matches = (e: StoredEventView, f: EconomicEventFilter) =>
  (!f.currencies?.length || f.currencies.includes(e.currency)) && (!f.impact?.length || (e.impact !== null && (f.impact as string[]).includes(e.impact)));

/** One shared weekly fetch per API process. User filters never multiply upstream requests. */
export class CalendarService {
  private readonly now: () => number;
  private readonly request: CalendarRequest;
  private readonly events?: EconomicEventRepository;
  private saved?: { at: number; feed: CalendarFeed };
  private pending?: Promise<CalendarFeed>;
  private retryAt = 0;

  constructor(options: CalendarOptions = {}) {
    this.now = options.now ?? Date.now;
    this.request = options.request ?? fetch;
    this.events = options.events;
  }

  async getWeek(): Promise<CalendarFeed> {
    if (this.saved && this.now() - this.saved.at < HOUR) return this.saved.feed;
    if (this.pending) return this.pending;
    if (this.now() < this.retryAt) return this.staleOrThrow();
    this.pending = this.load().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  /** Events between two instants from the store, filling it from the weekly feed first. Without a store, this week's feed. */
  async range(filter: EconomicEventFilter): Promise<{ items: StoredEventView[]; stale: boolean }> {
    let stale = false;
    try { stale = (await this.getWeek()).stale; } catch { stale = true; }
    if (!this.events) {
      const items = (this.saved?.feed.items ?? []).map(toStoredEvent).filter((e): e is EconomicEventUpsert => e !== null)
        .filter(e => e.eventTime >= filter.from && e.eventTime <= filter.to);
      return { items: items.map(viewOf).filter(e => matches(e, filter)), stale };
    }
    const rows = await this.events.query(filter);
    return { items: rows.map(viewOf), stale };
  }

  private staleOrThrow(): CalendarFeed {
    if (this.saved && this.now() - this.saved.at <= DAY) return { ...this.saved.feed, stale: true };
    throw new CalendarUnavailableError();
  }

  private async load(): Promise<CalendarFeed> {
    try {
      const response = await this.request(FEED_URL, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12_000) });
      if (!response.ok) {
        const retry = response.headers.get('Retry-After');
        const seconds = retry === null ? NaN : Number(retry);
        const delay = Number.isFinite(seconds) ? seconds * 1000 : retry ? Date.parse(retry) - this.now() : 0;
        const minimum = response.status === 429 ? 15 * 60_000 : 60_000;
        this.retryAt = this.now() + Math.min(DAY, Math.max(minimum, Number.isFinite(delay) ? delay : 0));
        throw new CalendarUnavailableError();
      }
      const items = normalizeWeek(await response.json());
      // The store is a side effect of the fetch: it never changes what the API answers.
      if (this.events) {
        try {
          const stored = items.map(toStoredEvent).filter((event): event is EconomicEventUpsert => event !== null);
          await this.events.upsertMany(stored);
        } catch { /* the feed itself is still good; the store can be backfilled later */ }
      }
      const at = this.now();
      const feed: CalendarFeed = {
        items, source: CALENDAR_SOURCE, sourceUrl: CALENDAR_SOURCE_URL,
        fetchedAt: new Date(at).toISOString(), stale: false, isDemo: false,
        notice: 'Published weekly schedule. Times may change. Forecast and previous values are supplied when available; actual results may be unavailable.',
      };
      this.saved = { at, feed };
      this.retryAt = 0;
      return feed;
    } catch {
      this.retryAt = Math.max(this.retryAt, this.now() + 60_000);
      return this.staleOrThrow();
    }
  }
}
