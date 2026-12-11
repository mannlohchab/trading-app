// Query shape of GET /replay/events, as a plain zod schema (as in replay-session.ts): zod is used
// as a pure schema library, so the HTTP layer only parses and the service only filters.
import { z } from 'zod';
import { ReplayError } from './errors';

const DAY_MS = 86_400_000;
/** The UI browses a slice of history; wider windows are refused rather than paged. */
export const MAX_EVENT_WINDOW_MS = 92 * DAY_MS;
export const EVENT_IMPACTS = ['low', 'medium', 'high', 'holiday'] as const;
export type EventImpact = (typeof EVENT_IMPACTS)[number];

/** Unix milliseconds as a query string ("1700000000000") or already a number. */
const unixMs = z.union([z.number().int(), z.string().regex(/^\d{1,15}$/, 'must be Unix milliseconds')]);

export const listReplayEventsSchema = z.object({
  from: unixMs,
  to: unixMs,
  /** Comma-separated currency codes; absent means every currency. */
  currencies: z.string().optional(),
  /** Comma-separated impact levels; absent means every level. */
  impact: z.string().optional(),
});

export type ReplayEventsQuery = z.infer<typeof listReplayEventsSchema>;

const invalid = (field: string, message: string) =>
  new ReplayError('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: message });

/** "USD,EUR" → ['USD', 'EUR']; blank means no filter. Anything that is not a code is refused. */
export function parseCurrencies(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const values = raw.split(',').map(value => value.trim().toUpperCase()).filter(Boolean);
  for (const value of values) {
    if (!/^[A-Z]{1,10}$/.test(value)) throw invalid('currencies', `"${value}" is not a currency code.`);
  }
  return values;
}

/** "high,medium" → ['high', 'medium']; blank means no filter. */
export function parseImpacts(raw: string | undefined): EventImpact[] | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const values = raw.split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  for (const value of values) {
    if (!(EVENT_IMPACTS as readonly string[]).includes(value)) {
      throw invalid('impact', `"${value}" is not an impact level (${EVENT_IMPACTS.join(', ')}).`);
    }
  }
  return values as EventImpact[];
}
