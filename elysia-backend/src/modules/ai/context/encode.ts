// How a tool result is written for the model: as few tokens as possible without losing anything it
// works from. Pure. Rows that repeat the same fields (trades, tickers, holdings) are written as a
// table, the field names once (after TOON); everything else stays compact JSON, which models read
// more reliably for nested data. `AI_CONTEXT_ENCODING=json` turns this off.

export type ContextEncoding = 'table' | 'json';

/** Fewer rows than this are not worth a table. */
const MIN_ROWS = 3;
/** Digits kept in decimals: prices and ratios keep all that means anything, float noise goes. */
const DIGITS = 8;
/** Figures the user's money depends on: written exactly as the source gave them. */
const EXACT_TOOLS = new Set(['get_trading_account', 'place_paper_order', 'cancel_paper_orders', 'close_paper_position', 'get_paper_account', 'create_paper_account']);

type Scalar = string | number | boolean | null;
type Row = Record<string, Scalar>;
type Table = { at: string; columns: string[]; rows: Row[] };

const isScalar = (v: unknown): v is Scalar => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(isScalar);

/** `entryTime` (epoch) says the same as `entryTimeUtc` beside it, and the model reads dates better. */
const withoutEpochTwins = (entries: [string, unknown][]) => {
  const present = new Set(entries.filter(([, v]) => v !== null).map(([k]) => k));
  return entries.filter(([k]) => !present.has(`${k}Utc`));
};

/** Never fewer than two decimals, so large amounts keep their cents. */
const round = (v: number) => (Number.isInteger(v) || !Number.isFinite(v) ? v : Number(Math.abs(v) >= 1e6 ? v.toFixed(2) : v.toPrecision(DIGITS)));

/** A plain copy with decimals rounded and tables taken out into `tables`. */
function prepare(value: unknown, at: string, tables: Table[]): unknown {
  if (typeof value === 'number') return round(value);
  if (Array.isArray(value)) {
    const items = value.map((item, i) => prepare(item, `${at}.${i}`, tables));
    if (items.length >= MIN_ROWS && items.every(isRow)) {
      const rows = items.map(row => Object.fromEntries(withoutEpochTwins(Object.entries(row as Row))) as Row);
      // A column nobody filled says nothing.
      const columns = [...new Set(rows.flatMap(Object.keys))].filter(c => rows.some(r => r[c] !== null && r[c] !== undefined));
      tables.push({ at, columns, rows });
      return `(table "${at}" below)`;
    }
    return items;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(withoutEpochTwins(Object.entries(value)).map(([k, v]) => [k, prepare(v, at ? `${at}.${k}` : k, tables)]));
  }
  return value;
}

/** Quoted only when the text could be misread: it holds a separator, a quote, a line break or spaces at an end. */
const cell = (v: Scalar | undefined): string => {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'string') return String(v);
  return v === '' || /[,"\n\r]|^\s|\s$/.test(v) ? JSON.stringify(v) : v;
};

const writeTable = (t: Table): string => [
  `table "${t.at}": ${t.rows.length} rows of ${t.columns.join(',')}`,
  ...t.rows.map(row => t.columns.map(c => cell(row[c])).join(',')),
].join('\n');

export function encodeToolResult(value: unknown, options: { encoding?: ContextEncoding; tool?: string } = {}): string {
  const json = JSON.stringify(value) ?? 'null';
  if (options.encoding === 'json' || (options.tool && EXACT_TOOLS.has(options.tool))) return json;
  const tables: Table[] = [];
  // Through JSON first: dates become text and undefined fields go, as they always have.
  const plain = JSON.parse(json);
  const prepared = prepare(plain, '', tables);
  if (!tables.length) return JSON.stringify(prepared);
  // A result that is itself a list is only its table.
  const rest = tables.length === 1 && tables[0]!.at === '' ? '' : `${JSON.stringify(prepared)}\n`;
  const short = `${rest}${tables.map(writeTable).join('\n')}`;
  return short.length < json.length ? short : json;
}
