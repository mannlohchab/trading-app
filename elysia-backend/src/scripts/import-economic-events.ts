// Imports historical economic events into economic_events from a CSV or NDJSON file:
//
//   bun run events:import data/forex-factory-2024.csv --source "Forex Factory"
//
// CSV needs the header `event_time,currency,title` (plus `impact,actual,forecast,previous` when
// the file has them); NDJSON is one JSON object per line with the same keys. `event_time` may be
// epoch seconds, epoch milliseconds or an ISO-8601 timestamp. Rows are validated (currency codes,
// impact levels, timestamps) and written in batches through the calendar's repository. Identity
// is (source, event_time, currency, title), so re-running a file updates the same rows instead of
// duplicating them, and a repeat run writes nothing new.
import { parseArgs } from 'node:util';
import { closeDatabase, db } from '../db/client';
import type { EconomicEventUpsert, EconomicImpact } from '../modules/calendar/application/ports';
import { DrizzleEconomicEventRepository } from '../modules/calendar/infrastructure/drizzle-economic-event.repository';

const BATCH = 1000;
const REASONS_SHOWN = 5;
const REQUIRED = ['event_time', 'currency', 'title'] as const;
const COLUMNS = [...REQUIRED, 'impact', 'actual', 'forecast', 'previous'] as const;
const IMPACTS = ['low', 'medium', 'high', 'holiday'] as const;
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

type RawRow = Record<string, unknown>;
type Outcome = { event?: EconomicEventUpsert; reason?: string };

const usage = `Usage: bun run events:import <file.csv|file.ndjson> --source <label>
  --source  publisher label stored with the events (e.g. "Forex Factory")
  CSV header: ${COLUMNS.join(',')} (only ${REQUIRED.join(',')} are required)
  event_time: epoch seconds, epoch milliseconds or ISO-8601`;

const fail: (message: string) => never = message => {
  console.error(message);
  process.exit(1);
};

/** The value as trimmed text, or null when it is empty; numbers become their string form. */
function text(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  return value || null;
}

/** Epoch seconds, epoch milliseconds or ISO-8601 → Unix milliseconds, or null. */
function parseTime(raw: unknown): number | null {
  let value = raw;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!PLAIN_NUMBER.test(trimmed)) {
      const ms = Date.parse(trimmed);
      return Number.isFinite(ms) ? ms : null;
    }
    value = Number(trimmed);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(Math.abs(value) < 1e11 ? value * 1000 : value);
}

/** One row validated into a stored event, or the reason it was rejected. */
export function toEvent(row: RawRow, line: number, source: string): Outcome {
  const eventTime = parseTime(row.event_time);
  if (eventTime === null) {
    return { reason: `line ${line}: event_time "${String(row.event_time)}" is not epoch seconds, epoch ms or ISO-8601` };
  }
  const currency = text(row.currency)?.toUpperCase() ?? '';
  if (!/^[A-Z]{3,10}$/.test(currency)) {
    return { reason: `line ${line}: currency "${String(row.currency)}" is not a currency code` };
  }
  const title = text(row.title);
  if (!title || title.length > 500) return { reason: `line ${line}: title must be 1 to 500 characters` };
  const impact = text(row.impact)?.toLowerCase() ?? '';
  if (impact !== '' && !(IMPACTS as readonly string[]).includes(impact)) {
    return { reason: `line ${line}: impact "${String(row.impact)}" is not one of ${IMPACTS.join(', ')}` };
  }
  return {
    event: {
      source,
      eventTime,
      currency,
      title,
      impact: impact === '' ? null : impact as EconomicImpact,
      actual: text(row.actual),
      forecast: text(row.forecast),
      previous: text(row.previous),
    },
  };
}

/** Splits the file into rows of raw field values: CSV by header name, NDJSON by key. */
export function readRows(raw: string): { rows: { line: number; row: RawRow }[]; format: string } {
  const content = raw.replace(/^\uFEFF/, '');
  const lines = content.split(/\r?\n/);
  const first = lines.find(l => l.trim() !== '') ?? '';
  if (first.trimStart().startsWith('{')) {
    const rows: { line: number; row: RawRow }[] = [];
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      let value: unknown;
      try { value = JSON.parse(line); } catch { rows.push({ line: i + 1, row: { __unparsable: line.slice(0, 80) } }); return; }
      rows.push({ line: i + 1, row: value && typeof value === 'object' && !Array.isArray(value) ? value as RawRow : { __unparsable: line.slice(0, 80) } });
    });
    return { rows, format: 'ndjson' };
  }
  const header = (lines.shift() ?? '').split(',').map(h => h.trim().toLowerCase());
  const missing = REQUIRED.filter(name => !header.includes(name));
  if (missing.length) throw new Error(`CSV header must include ${REQUIRED.join(',')}; missing ${missing.join(',')}.`);
  const at = Object.fromEntries(COLUMNS.map(name => [name, header.indexOf(name)])) as Record<(typeof COLUMNS)[number], number>;
  const rows = lines
    .map((line, i) => ({ line: i + 2, cells: line.split(',') }))
    .filter(({ cells }) => cells.some(c => c.trim() !== ''))
    .map(({ line, cells }) => ({
      line,
      row: Object.fromEntries(COLUMNS.map(name => [name, at[name] === -1 ? undefined : cells[at[name]]?.trim()])) as RawRow,
    }));
  return { rows, format: 'csv' };
}

/** One batch, collapsing rows that share an identity (one INSERT cannot upsert the same row twice). */
async function write(store: DrizzleEconomicEventRepository, events: EconomicEventUpsert[]): Promise<number> {
  const unique = [...new Map(events.map(event => [`${event.source}|${event.eventTime}|${event.currency}|${event.title}`, event])).values()];
  return unique.length ? await store.upsertMany(unique) : 0;
}

async function main() {
  const args = (() => {
    try {
      return parseArgs({
        args: process.argv.slice(2),
        allowPositionals: true,
        options: { source: { type: 'string' }, help: { type: 'boolean', short: 'h', default: false } },
      });
    } catch (error) {
      fail(`${error instanceof Error ? error.message : String(error)}\n${usage}`);
    }
  })();
  const values = args.values as { source?: string; help?: boolean };
  if (values.help) { console.log(usage); process.exit(0); }
  if (args.positionals.length !== 1 || !values.source?.trim()) fail(usage);
  const source = values.source.trim();

  const path = args.positionals[0]!;
  if (!(await Bun.file(path).exists())) fail(`No such file: ${path}`);
  let rows: { line: number; row: RawRow }[];
  let format: string;
  try {
    ({ rows, format } = readRows(await Bun.file(path).text()));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }

  const store = new DrizzleEconomicEventRepository(db);
  const rejected: string[] = [];
  let rejectedCount = 0;
  let written = 0;
  let batch: EconomicEventUpsert[] = [];
  for (const { line, row } of rows) {
    if (row.__unparsable !== undefined) {
      rejectedCount++;
      if (rejected.length < REASONS_SHOWN) rejected.push(`line ${line}: not a parsable row (${String(row.__unparsable)})`);
      continue;
    }
    const { event, reason } = toEvent(row, line, source);
    if (!event) {
      rejectedCount++;
      if (rejected.length < REASONS_SHOWN) rejected.push(reason!);
      continue;
    }
    batch.push(event);
    if (batch.length >= BATCH) { written += await write(store, batch); batch = []; }
  }
  if (batch.length) written += await write(store, batch);

  console.log(`Read ${rows.length} ${format.toUpperCase()} rows for source "${source}".`);
  console.log(`Wrote ${written} events; rejected ${rejectedCount}.`);
  for (const reason of rejected) console.log(`  ${reason}`);
  if (rejectedCount > rejected.length) console.log(`  ...and ${rejectedCount - rejected.length} more`);

  if (rows.length > 0 && written === 0) process.exitCode = 1;
  await closeDatabase();
}

if (import.meta.main) await main();
