// Economic events for the replay's "go to news event": one filtered window over the calendar's
// stored feed, plus the overall coverage so the UI can say "no events stored before <date>".
// Framework-free: zod query validation from the domain, the calendar's read port for storage.
import type { EconomicEventsReader, EconomicEventRecord } from '../../calendar/application/ports';
import { ReplayError } from '../domain/errors';
import {
  MAX_EVENT_WINDOW_MS,
  listReplayEventsSchema,
  parseCurrencies,
  parseImpacts,
} from '../domain/replay-events';
import { parseBody } from '../domain/replay-session';

/** A stored event as the API reports it (snake_case, Unix milliseconds). */
const eventView = (row: EconomicEventRecord) => ({
  id: row.id,
  source: row.source,
  event_time: row.eventTime,
  currency: row.currency,
  title: row.title,
  impact: row.impact,
  actual: row.actual,
  forecast: row.forecast,
  previous: row.previous,
});

export class ReplayEventsService {
  constructor(private readonly events: EconomicEventsReader) {}

  async list(query: unknown) {
    const input = parseBody(listReplayEventsSchema, query ?? {});
    const from = Number(input.from), to = Number(input.to);
    if (to <= from) {
      throw new ReplayError('VALIDATION_ERROR', 'Some fields are invalid.', { from: 'from must be before to.' });
    }
    if (to - from > MAX_EVENT_WINDOW_MS) {
      throw new ReplayError('OUT_OF_RANGE', 'The window between from and to must be at most 92 days.');
    }
    const rows = await this.events.query({ from, to, currencies: parseCurrencies(input.currencies), impact: parseImpacts(input.impact) });
    const coverage = await this.events.coverage();
    return {
      events: rows.map(eventView),
      // Overall min/max, not of this window: it dates the store, whatever was asked for.
      coverage: coverage ? { from: coverage.from, to: coverage.to } : null,
    };
  }
}
