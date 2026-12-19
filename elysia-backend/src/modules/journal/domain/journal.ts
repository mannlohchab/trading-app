// Journal rules. Pure functions: no framework, database or I/O.
//
// A journal is a Notion-style database: typed columns the user defines, rows whose `values` map a
// column id to a cell value. These functions check what the app sends and keep stored values in
// step with the columns (a renamed option keeps its id; a changed column type converts its cells).

export const COLUMN_TYPES = ['title', 'text', 'number', 'date', 'select', 'multi_select', 'checkbox', 'url', 'images'] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

/** Notion's tag colours. */
export const COLORS = ['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
export type Color = (typeof COLORS)[number];

export type SelectOption = { id: string; label: string; color: Color };
export type Column = { id: string; name: string; type: ColumnType; options?: SelectOption[]; width?: number };

export type Cover = { kind: 'gradient'; value: string } | { kind: 'image'; imageId: string };
export const GRADIENTS = ['sunset', 'ocean', 'forest', 'dusk', 'gold', 'graphite', 'candles', 'aurora'] as const;

export type SortRule = { columnId: string; dir: 'asc' | 'desc' };
export type FilterRule = { columnId: string; op: FilterOp; value?: string };
export const FILTER_OPS = ['is', 'is_not', 'contains', 'not_contains', 'empty', 'not_empty', 'gt', 'lt', 'checked', 'unchecked'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export type View = { sorts?: SortRule[]; filters?: FilterRule[]; hidden?: string[]; wrap?: boolean };

export type CellValue = string | number | boolean | string[] | null;
export type Values = Record<string, CellValue>;

export const JOURNAL_LIMITS = {
  journalsPerUser: 50,
  columns: 40,
  options: 60,
  entries: 5000,
  textChars: 5000,
  titleChars: 300,
  urlChars: 2000,
  imagesPerCell: 12,
  /** Per stored picture; the app sends ~1600px JPEGs, far smaller. */
  imageBytes: 2_500_000,
  imagesPerUser: 3000,
} as const;

const ID = /^[A-Za-z0-9_-]{1,24}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A short random id for a column or option. */
export const newKey = (): string => crypto.randomUUID().replace(/-/g, '').slice(0, 10);

// --- Templates --------------------------------------------------------------------------------

const opt = (label: string, color: Color): SelectOption => ({ id: label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || newKey(), label, color });

export const TEMPLATES = {
  /** The layout traders keep in Notion: one row per trade, with bias, result, R and the lesson. */
  live: {
    title: 'Live Journal',
    icon: '📈',
    cover: { kind: 'gradient', value: 'gold' } as Cover,
    columns: [
      { id: 'sr', name: 'SR No.', type: 'title', width: 110 },
      { id: 'date', name: 'Date', type: 'date', width: 120 },
      { id: 'bias', name: 'Daily Bias', type: 'select', width: 120, options: [opt('Bullish', 'green'), opt('Bearish', 'red'), opt('Neutral', 'gray')] },
      { id: 'news', name: 'News', type: 'select', width: 110, options: [opt('-', 'green'), opt('High impact', 'red'), opt('Medium impact', 'orange')] },
      { id: 'result', name: 'Result', type: 'select', width: 120, options: [opt('TP', 'green'), opt('SL', 'red'), opt('Breakeven', 'blue')] },
      { id: 'pnl', name: 'P&L', type: 'text', width: 100 },
      { id: 'trade', name: 'Trade', type: 'images', width: 160 },
      { id: 'theory', name: 'Trade Theory', type: 'text', width: 230 },
      { id: 'dol', name: 'D.O.L Hit?', type: 'select', width: 110, options: [opt('Yes', 'green'), opt('No', 'red')] },
      { id: 'learning', name: 'Learning', type: 'text', width: 300 },
    ] satisfies Column[],
  },
  blank: {
    title: 'Untitled journal',
    icon: null,
    cover: null,
    columns: [
      { id: 'name', name: 'Name', type: 'title', width: 220 },
      { id: 'date', name: 'Date', type: 'date', width: 130 },
      { id: 'tags', name: 'Tags', type: 'multi_select', width: 180, options: [] },
      { id: 'notes', name: 'Notes', type: 'text', width: 300 },
    ] satisfies Column[],
  },
} as const;
export type TemplateId = keyof typeof TEMPLATES;

// --- Validation -------------------------------------------------------------------------------

export type Checked<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

/** The columns as the app sent them, cleaned; exactly one title column, first. */
export function checkColumns(input: unknown): Checked<Column[]> {
  const errors: Record<string, string> = {};
  if (!Array.isArray(input) || !input.length) return { ok: false, errors: { columns: 'A journal needs at least one column.' } };
  if (input.length > JOURNAL_LIMITS.columns) return { ok: false, errors: { columns: `At most ${JOURNAL_LIMITS.columns} columns.` } };
  const seen = new Set<string>();
  const out: Column[] = [];
  input.forEach((raw, i) => {
    const c = raw as Partial<Column>;
    const at = `columns.${i}`;
    if (!c || typeof c !== 'object') { errors[at] = 'Not a column.'; return; }
    if (typeof c.id !== 'string' || !ID.test(c.id)) { errors[`${at}.id`] = 'Bad column id.'; return; }
    if (seen.has(c.id)) { errors[`${at}.id`] = 'Column ids must be unique.'; return; }
    seen.add(c.id);
    const name = typeof c.name === 'string' ? c.name.trim().slice(0, 60) : '';
    if (!COLUMN_TYPES.includes(c.type as ColumnType)) { errors[`${at}.type`] = 'Unknown column type.'; return; }
    const col: Column = { id: c.id, name: name || 'Untitled', type: c.type as ColumnType };
    if (typeof c.width === 'number' && Number.isFinite(c.width)) col.width = Math.round(Math.min(800, Math.max(60, c.width)));
    if (col.type === 'select' || col.type === 'multi_select') {
      const options = Array.isArray(c.options) ? c.options : [];
      if (options.length > JOURNAL_LIMITS.options) { errors[`${at}.options`] = `At most ${JOURNAL_LIMITS.options} options.`; return; }
      const ids = new Set<string>();
      col.options = [];
      for (const o of options) {
        if (!o || typeof o.id !== 'string' || !ID.test(o.id) || ids.has(o.id)) { errors[`${at}.options`] = 'Bad or repeated option id.'; return; }
        ids.add(o.id);
        const label = typeof o.label === 'string' ? o.label.trim().slice(0, 60) : '';
        col.options.push({ id: o.id, label: label || 'Option', color: COLORS.includes(o.color as Color) ? (o.color as Color) : 'default' });
      }
    }
    out.push(col);
  });
  if (Object.keys(errors).length) return { ok: false, errors };
  const titles = out.filter(c => c.type === 'title');
  if (titles.length !== 1) return { ok: false, errors: { columns: 'A journal has exactly one title column.' } };
  // The title column leads, as in Notion.
  return { ok: true, value: [titles[0]!, ...out.filter(c => c.type !== 'title')] };
}

export function checkCover(input: unknown): Checked<Cover | null> {
  if (input === null) return { ok: true, value: null };
  const c = input as Partial<{ kind: string; value: string; imageId: string }>;
  if (c?.kind === 'gradient' && GRADIENTS.includes(c.value as (typeof GRADIENTS)[number])) return { ok: true, value: { kind: 'gradient', value: c.value! } };
  if (c?.kind === 'image' && typeof c.imageId === 'string' && UUID.test(c.imageId)) return { ok: true, value: { kind: 'image', imageId: c.imageId } };
  return { ok: false, errors: { cover: 'Pick a gradient or an uploaded picture.' } };
}

/** Sorts, filters and hidden columns, keeping only those that name a column that exists. */
export function cleanView(input: unknown, columns: Column[]): View {
  const v = (input && typeof input === 'object' ? input : {}) as View;
  const ids = new Set(columns.map(c => c.id));
  return {
    sorts: (Array.isArray(v.sorts) ? v.sorts : []).filter(s => s && ids.has(s.columnId) && (s.dir === 'asc' || s.dir === 'desc')).slice(0, 5).map(s => ({ columnId: s.columnId, dir: s.dir })),
    filters: (Array.isArray(v.filters) ? v.filters : []).filter(f => f && ids.has(f.columnId) && FILTER_OPS.includes(f.op)).slice(0, 10)
      .map(f => ({ columnId: f.columnId, op: f.op, ...(typeof f.value === 'string' ? { value: f.value.slice(0, 200) } : {}) })),
    hidden: (Array.isArray(v.hidden) ? v.hidden : []).filter(id => typeof id === 'string' && ids.has(id) && id !== columns[0]?.id),
    wrap: v.wrap === true,
  };
}

/** One cell as the app sent it, checked against its column; null clears it. */
export function checkValue(column: Column, value: unknown): { ok: true; value: CellValue } | { ok: false; message: string } {
  if (value === null || value === undefined || value === '') return { ok: true, value: null };
  switch (column.type) {
    case 'title':
    case 'text': {
      if (typeof value !== 'string') return { ok: false, message: 'Expected text.' };
      const max = column.type === 'title' ? JOURNAL_LIMITS.titleChars : JOURNAL_LIMITS.textChars;
      return value.length > max ? { ok: false, message: `At most ${max} characters.` } : { ok: true, value };
    }
    case 'number': {
      const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(/,/g, '')) : NaN;
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, message: 'Expected a number.' };
    }
    case 'date':
      return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? { ok: true, value } : { ok: false, message: 'Expected a date (YYYY-MM-DD).' };
    case 'select': {
      if (typeof value !== 'string' || !column.options?.some(o => o.id === value)) return { ok: false, message: 'Not one of the options.' };
      return { ok: true, value };
    }
    case 'multi_select': {
      if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !column.options?.some(o => o.id === v))) return { ok: false, message: 'Not among the options.' };
      const unique = [...new Set(value as string[])];
      return { ok: true, value: unique.length ? unique : null };
    }
    case 'checkbox':
      return typeof value === 'boolean' ? { ok: true, value: value || null } : { ok: false, message: 'Expected true or false.' };
    case 'url': {
      if (typeof value !== 'string' || value.length > JOURNAL_LIMITS.urlChars) return { ok: false, message: 'Expected a link.' };
      try {
        const url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
        return url.protocol === 'http:' || url.protocol === 'https:' ? { ok: true, value: url.toString() } : { ok: false, message: 'Only web links.' };
      } catch {
        return { ok: false, message: 'Expected a link.' };
      }
    }
    case 'images': {
      if (!Array.isArray(value) || value.length > JOURNAL_LIMITS.imagesPerCell || value.some(v => typeof v !== 'string' || !UUID.test(v))) {
        return { ok: false, message: `Up to ${JOURNAL_LIMITS.imagesPerCell} pictures.` };
      }
      const unique = [...new Set(value as string[])];
      return { ok: true, value: unique.length ? unique : null };
    }
  }
}

/** A partial update of a row's cells: unknown columns are refused, nulls clear. */
export function checkValues(columns: Column[], input: unknown): Checked<Values> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: { values: 'Expected an object of cells.' } };
  const out: Values = {};
  const errors: Record<string, string> = {};
  for (const [key, raw] of Object.entries(input)) {
    const column = columns.find(c => c.id === key);
    if (!column) { errors[`values.${key}`] = 'No such column.'; continue; }
    const checked = checkValue(column, raw);
    if (checked.ok) out[key] = checked.value;
    else errors[`values.${key}`] = checked.message;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: out };
}

/** Merges a checked patch into stored values; null removes a cell. */
export function mergeValues(current: Values, patch: Values): Values {
  const next: Values = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return next;
}

/** Plain text of a cell, for converting it to a text column (and for the assistant). */
export function cellText(column: Column, value: CellValue): string {
  if (value === null) return '';
  if (column.type === 'select') return column.options?.find(o => o.id === value)?.label ?? '';
  if (column.type === 'multi_select') return (value as string[]).map(id => column.options?.find(o => o.id === id)?.label).filter(Boolean).join(', ');
  if (column.type === 'checkbox') return value ? 'Yes' : '';
  if (column.type === 'images') return '';
  return String(value);
}

/**
 * A row's values after the columns changed: cells of removed columns go, cells of a column whose
 * type changed are converted where that makes sense (text ↔ select by label, number ↔ text…), and
 * select cells whose option was deleted are cleared. Returns the new values and any picture ids
 * that are no longer used.
 */
export function migrateValues(before: Column[], after: Column[], values: Values): { values: Values; droppedImages: string[] } {
  const next: Values = {};
  const dropped: string[] = [];
  const prev = new Map(before.map(c => [c.id, c]));
  for (const [key, value] of Object.entries(values)) {
    const was = prev.get(key);
    const now = after.find(c => c.id === key);
    if (!now || !was) {
      if (was?.type === 'images' && Array.isArray(value)) dropped.push(...(value as string[]));
      continue;
    }
    let converted: CellValue = value;
    if (was.type !== now.type) {
      if (was.type === 'images' && Array.isArray(value)) dropped.push(...(value as string[]));
      const text = cellText(was, value);
      switch (now.type) {
        case 'title': case 'text': converted = text.slice(0, now.type === 'title' ? JOURNAL_LIMITS.titleChars : JOURNAL_LIMITS.textChars) || null; break;
        case 'number': {
          // The first number in the text: "+2R" → 2, "-1R, 0R" → -1, "₹1,250.50" → 1250.5.
          const match = /[-+]?\d[\d,]*(?:\.\d+)?/.exec(text);
          const n = match ? Number(match[0].replace(/,/g, '')) : NaN;
          converted = Number.isFinite(n) ? n : null;
          break;
        }
        case 'select': converted = now.options?.find(o => o.label.toLowerCase() === text.split(',')[0]?.trim().toLowerCase())?.id ?? null; break;
        case 'multi_select': {
          const ids = text.split(',').map(s => now.options?.find(o => o.label.toLowerCase() === s.trim().toLowerCase())?.id).filter((x): x is string => !!x);
          converted = ids.length ? ids : null;
          break;
        }
        case 'checkbox': converted = /^(yes|true|1|✓|x)$/i.test(text.trim()) || null; break;
        case 'date': converted = DATE.test(text) ? text : null; break;
        case 'url': converted = checkValue(now, text).ok ? (checkValue(now, text) as { value: CellValue }).value : null; break;
        case 'images': converted = null; break;
      }
    } else if (now.type === 'select') {
      converted = now.options?.some(o => o.id === value) ? value : null;
    } else if (now.type === 'multi_select') {
      const kept = (value as string[]).filter(id => now.options?.some(o => o.id === id));
      converted = kept.length ? kept : null;
    }
    if (converted !== null && converted !== '') next[key] = converted;
  }
  return { values: next, droppedImages: dropped };
}

/** Picture ids used anywhere in a row. */
export function imagesIn(columns: Column[], values: Values): string[] {
  return columns.filter(c => c.type === 'images').flatMap(c => (Array.isArray(values[c.id]) ? (values[c.id] as string[]) : []));
}

// --- Pictures ---------------------------------------------------------------------------------

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

function sniffImageType(bytes: Uint8Array): ImageType | null {
  const at = (offset: number, ...values: number[]) => values.every((v, i) => bytes[offset + i] === v);
  if (bytes.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (bytes.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (bytes.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (bytes.length >= 6 && (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) return 'image/gif';
  return null;
}

/** A base64 data URL of a JPEG, PNG, WebP or GIF (the type is read from the bytes; SVG is refused). */
export function decodeImage(input: string): { ok: true; contentType: ImageType; bytes: Uint8Array } | { ok: false; message: string } {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/]+={0,2})$/i.exec(input.trim());
  if (!match) return { ok: false, message: 'Attach a JPEG, PNG, WebP or GIF picture.' };
  const base64 = match[1]!;
  const tooBig = { ok: false as const, message: `Pictures must be under ${JOURNAL_LIMITS.imageBytes / 1_000_000} MB.` };
  if (Math.floor((base64.length * 3) / 4) > JOURNAL_LIMITS.imageBytes + 2) return tooBig;
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  if (!bytes.length) return { ok: false, message: 'The picture is empty.' };
  if (bytes.length > JOURNAL_LIMITS.imageBytes) return tooBig;
  const contentType = sniffImageType(bytes);
  return contentType ? { ok: true, contentType, bytes } : { ok: false, message: 'Attach a JPEG, PNG, WebP or GIF picture.' };
}
