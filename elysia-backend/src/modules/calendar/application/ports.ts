// What the calendar's economic-event store needs, as plain types and interfaces. The Drizzle
// implementation lives in infrastructure/; the replay module imports only this read side.

export type EconomicImpact = 'low' | 'medium' | 'high' | 'holiday';

/** One stored event, in the repository's camelCase shape (NUMERIC-free, so nothing to convert). */
export type EconomicEventRecord = {
  id: string;
  source: string;
  eventTime: number;
  currency: string;
  title: string;
  impact: EconomicImpact | null;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** Identity of an event: (source, event_time, currency, title) is unique, so this upserts. */
export type EconomicEventUpsert = {
  source: string;
  eventTime: number;
  currency: string;
  title: string;
  impact: EconomicImpact | null;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
};

export type EconomicEventFilter = {
  /** Inclusive bounds on event_time, Unix milliseconds. */
  from: number;
  to: number;
  /** Omitted or empty means every currency. */
  currencies?: string[];
  /** Omitted or empty means every impact level. */
  impact?: EconomicImpact[];
};

/** The read side the replay module uses to serve GET /replay/events. */
export type EconomicEventsReader = {
  query(filter: EconomicEventFilter): Promise<EconomicEventRecord[]>;
  /** min/max event_time stored overall, or null when nothing is stored (the UI's "no events before …"). */
  coverage(): Promise<{ from: number; to: number } | null>;
};

export type EconomicEventRepository = EconomicEventsReader & {
  /** Idempotent by (source, event_time, currency, title): a repeat writes no second row. */
  upsertMany(events: EconomicEventUpsert[]): Promise<number>;
};
