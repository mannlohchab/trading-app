// Imports candle history into market_candles from a CSV or NDJSON file:
//
//   bun run candles:import data/EURUSD-1m.csv --exchange FOREX --symbol EURUSD --tf 1m --derive
//
// CSV needs the header `time,open,high,low,close,volume`; NDJSON is one JSON object per line with
// the same keys. `time` may be epoch seconds, epoch milliseconds or an ISO-8601 timestamp. Rows are
// validated with the dataset's own rules (finite prices, OHLC bounds, strictly increasing time) and
// written in batches through the market repository's `saveClosed` path. `--derive` also writes 5m,
// 15m, 30m, 1h, 4h and 1d bars aggregated from the 1-minute rows in UTC buckets.
// Runs are deliberately not logged in market_candle_imports yet.
import { parseArgs } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import { closeDatabase, db } from '../db/client';
import { exchanges, tradingSymbols } from '../db/schema';
import type { AppDatabase } from '../db/types';
import { ohlcBoundsIssue } from '../modules/backtesting/datasets/import';
import { dec } from '../modules/backtesting/utils/decimal';
import { nextOpenTime } from '../modules/backtesting/utils/validation';
import { isTimeframe, type Timeframe } from '../modules/market/domain/market-options';
import { normalizeExchange, normalizeSymbol } from '../modules/market/domain/rules';
import type { Candle } from '../modules/market/domain/types';
import { DrizzleCandleRepository } from '../modules/market/infrastructure/drizzle-candle.repository';
import { DrizzleInstrumentRepository } from '../modules/market/infrastructure/drizzle-instrument.repository';
import { aggregate, UTC_OFFSET_MS } from '../modules/market/infrastructure/ist-time';

const BATCH = 1000;
const REASONS_SHOWN = 5;
const COLUMNS = ['time', 'open', 'high', 'low', 'close', 'volume'] as const;
const DERIVED: Timeframe[] = ['5m', '15m', '30m', '1h', '4h', '1d'];
const PLAIN_DECIMAL = /^-?\d+(?:\.\d+)?$/;
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
/** Quote assets worth splitting off a concatenated symbol when creating one (BTCUSDT → BTC/USDT). */
const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BUSD', 'USD', 'EUR', 'GBP', 'JPY', 'INR', 'BTC', 'ETH', 'BNB'];

type RawRow = Record<string, unknown>;
type Outcome = { candle?: Candle; reason?: string };

const usage = `Usage: bun run candles:import <file.csv|file.ndjson> --exchange <CODE> --symbol <SYM> [--tf 1m] [--derive]
  --exchange  exchange code the symbol lives on (BINANCE, FOREX, NSE, ...)
  --symbol    symbol to import into (created when the catalog does not know it)
  --tf        timeframe of the file's rows (default 1m)
  --derive    also write 5m, 15m, 30m, 1h, 4h and 1d bars from 1-minute rows (UTC buckets)`;

const fail: (message: string) => never = message => {
  console.error(message);
  process.exit(1);
};

/** The value as an exact decimal string, or null when it is not a finite number. */
function decimal(raw: unknown): string | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? dec.from(raw) : null;
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  if (PLAIN_DECIMAL.test(text)) return text;
  const value = Number(text);
  return Number.isFinite(value) ? dec.from(value) : null;
}

/** Epoch seconds, epoch milliseconds or ISO-8601 → Unix milliseconds, or null. */
function parseTime(raw: unknown): number | null {
  let value = raw;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!PLAIN_NUMBER.test(text)) {
      const ms = Date.parse(text);
      return Number.isFinite(ms) ? ms : null;
    }
    value = Number(text);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(Math.abs(value) < 1e11 ? value * 1000 : value);
}

/** One row validated into a closed candle, or the reason it was rejected. */
export function toCandle(row: RawRow, timeframe: Timeframe, line: number, lastTime: number, now: number): Outcome {
  const openTime = parseTime(row.time);
  if (openTime === null) return { reason: `line ${line}: time "${String(row.time)}" is not epoch seconds, epoch ms or ISO-8601` };
  const open = decimal(row.open), high = decimal(row.high), low = decimal(row.low), close = decimal(row.close), volume = decimal(row.volume);
  for (const [name, value] of [['open', open], ['high', high], ['low', low], ['close', close], ['volume', volume]] as const) {
    if (value === null) return { reason: `line ${line}: ${name} "${String(row[name])}" is not a finite number` };
  }
  const issue = ohlcBoundsIssue({ open: open!, high: high!, low: low!, close: close! });
  if (issue) return { reason: `line ${line}: ${issue}` };
  if (dec.cmp(volume!, '0') < 0) return { reason: `line ${line}: volume is negative` };
  if (openTime <= lastTime) {
    return { reason: `line ${line}: ${openTime === lastTime ? 'duplicate' : 'out-of-order'} time ${openTime}` };
  }
  const closeTime = nextOpenTime(timeframe, openTime) - 1;
  return {
    candle: { openTime, closeTime, open: open!, high: high!, low: low!, close: close!, volume: volume!, quoteVolume: null, trades: null, isClosed: closeTime < now },
  };
}

/** Splits the file into rows of raw field values: CSV by header name, NDJSON by key. */
export function readRows(raw: string): { rows: { line: number; row: RawRow }[]; format: string } {
  const text = raw.replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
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
  const missing = COLUMNS.filter(name => !header.includes(name));
  if (missing.length) fail(`CSV header must be ${COLUMNS.join(',')}; missing ${missing.join(',')}.`);
  const at = Object.fromEntries(COLUMNS.map(name => [name, header.indexOf(name)])) as Record<(typeof COLUMNS)[number], number>;
  const rows = lines
    .map((line, i) => ({ line: i + 2, cells: line.split(',') }))
    .filter(({ cells }) => cells.some(c => c.trim() !== ''))
    .map(({ line, cells }) => ({ line, row: Object.fromEntries(COLUMNS.map(name => [name, cells[at[name]]?.trim()])) as RawRow }));
  return { rows, format: 'csv' };
}

/** Resolves the symbol like the market module does, creating it when the catalog lacks it. */
export async function resolveSymbol(database: AppDatabase, exchange: string, symbol: string): Promise<string> {
  const instruments = new DrizzleInstrumentRepository(database);
  const found = (await instruments.findActive(exchange, [symbol])).get(symbol);
  if (found) return found.id;
  const [row] = await database.select({ id: exchanges.id }).from(exchanges).where(eq(exchanges.code, exchange));
  if (!row) fail(`Exchange ${exchange} is not in the exchanges table; check --exchange (migrations seed BINANCE, FOREX and NSE).`);
  const quote = QUOTES.find(q => symbol.endsWith(q) && symbol.length > q.length) ?? '';
  const base = quote ? symbol.slice(0, -quote.length) : symbol;
  // Same row shape and conflict target as DrizzleInstrumentRepository.sync (without its catalog-wide
  // deactivation pass, which would switch off every other symbol of the exchange).
  await database
    .insert(tradingSymbols)
    .values({ exchangeId: row.id, symbol, baseAsset: base, quoteAsset: quote, assetType: exchange === 'FOREX' ? 'FOREX' : 'SPOT' })
    .onConflictDoUpdate({
      target: [tradingSymbols.exchangeId, tradingSymbols.symbol],
      set: { baseAsset: base, quoteAsset: quote, isActive: true, updatedAt: sql`now()` },
    });
  const created = (await instruments.findActive(exchange, [symbol])).get(symbol);
  if (!created) fail(`Could not create ${exchange}:${symbol}.`);
  console.log(`Created symbol ${exchange}:${symbol} (${base}/${quote || '—'}).`);
  return created.id;
}

async function main() {
  const args = (() => {
    try {
      return parseArgs({
        args: process.argv.slice(2),
        allowPositionals: true,
        options: {
          exchange: { type: 'string' }, symbol: { type: 'string' }, tf: { type: 'string', default: '1m' },
          derive: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
        },
      });
    } catch (error) {
      fail(`${error instanceof Error ? error.message : String(error)}\n${usage}`);
    }
  })();
  const values = args.values as { exchange?: string; symbol?: string; tf?: string; derive?: boolean; help?: boolean };
  const positionals = args.positionals;
  if (values.help) { console.log(usage); process.exit(0); }
  if (positionals.length !== 1 || !values.exchange || !values.symbol) fail(usage);
  const exchange = normalizeExchange(values.exchange) ?? fail(`--exchange "${values.exchange}" is not a valid exchange code.`);
  const symbol = normalizeSymbol(values.symbol) ?? fail(`--symbol "${values.symbol}" is not a valid symbol.`);
  const timeframe = values.tf ?? '1m';
  if (!isTimeframe(timeframe)) fail(`--tf "${timeframe}" is not one of ${['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'].join(', ')}.`);
  if (values.derive && timeframe !== '1m') fail('--derive aggregates 1-minute rows, so it needs --tf 1m.');

  const path = positionals[0]!;
  if (!(await Bun.file(path).exists())) fail(`No such file: ${path}`);
  const { rows, format } = readRows(await Bun.file(path).text());

  const now = Date.now();
  const symbolId = await resolveSymbol(db, exchange, symbol);
  const store = new DrizzleCandleRepository(db);
  const valid: Candle[] = [];
  const batch: Candle[] = [];
  const rejected: string[] = [];
  let rejectedCount = 0, lastTime = -Infinity;
  const write = async (tf: Timeframe, candles: Candle[]) => {
    for (let i = 0; i < candles.length; i += BATCH) await store.saveClosed(symbolId, tf, candles.slice(i, i + BATCH));
  };

  for (const { line, row } of rows) {
    if (row.__unparsable !== undefined) { rejectedCount++; if (rejected.length < REASONS_SHOWN) rejected.push(`line ${line}: not a parsable row (${String(row.__unparsable)})`); continue; }
    const { candle, reason } = toCandle(row, timeframe, line, lastTime, now);
    if (!candle) { rejectedCount++; if (rejected.length < REASONS_SHOWN) rejected.push(reason!); continue; }
    lastTime = candle.openTime;
    valid.push(candle);
    batch.push(candle);
    if (batch.length >= BATCH) { await write(timeframe, batch); batch.length = 0; }
  }
  if (batch.length) await write(timeframe, batch);

  console.log(`Read ${rows.length} ${format.toUpperCase()} rows for ${exchange}:${symbol} ${timeframe}.`);
  console.log(`Wrote ${valid.length} candles; rejected ${rejectedCount}.`);
  for (const reason of rejected) console.log(`  ${reason}`);
  if (rejectedCount > rejected.length) console.log(`  ...and ${rejectedCount - rejected.length} more`);

  if (values.derive && valid.length) {
    for (const tf of DERIVED) {
      const bars = aggregate(valid, tf, now, 0, UTC_OFFSET_MS);
      await write(tf, bars);
      console.log(`Derived ${tf}: ${bars.length} bars.`);
    }
  }

  if (rows.length > 0 && valid.length === 0) process.exitCode = 1;
  await closeDatabase();
}

if (import.meta.main) await main();
