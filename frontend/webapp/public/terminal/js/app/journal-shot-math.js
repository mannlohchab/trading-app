// Screenshots to the journal: the parts with no chart or DOM in them. Which timeframes to picture, which candles a
// replay may show in a picture, and how the pictures are written into a journal row.
import { TF_LIST, bucket, tfSeconds } from './feed.js';
import { aggregateBars, lastLE } from './replay-engine.js';

/** The timeframes the server has history for, shortest first. */
export const SHOT_TFS = ['1m', '5m', '15m', '30m', '1H', '4H', '1D', '1W', '1M'];
export const DEFAULT_SHOT_TFS = ['15m', '1H', '1D'];
/** Pictures one journal cell holds (the journal API's limit). */
export const IMAGES_PER_CELL = 12;
const TITLE_MAX = 300;

/** The remembered choices, whatever was stored: { tfs, journal }. */
export function shotPrefs(raw) {
  const tfs = Array.isArray(raw?.tfs) ? SHOT_TFS.filter(tf => raw.tfs.includes(tf)) : [];
  return { tfs: tfs.length ? tfs : [...DEFAULT_SHOT_TFS], journal: typeof raw?.journal === 'string' ? raw.journal : null };
}

/** The timeframes on offer: the server's, and the chart's own (its picture is taken from the screen). */
export function shotChoices(chartTf) {
  return SHOT_TFS.includes(chartTf) || !TF_LIST.includes(chartTf) ? [...SHOT_TFS] : [...SHOT_TFS, chartTf].sort((a, b) => tfSeconds(a) - tfSeconds(b));
}

export const tfShort = tf => { const n = parseInt(tf), u = tf.slice(-1); return u === 'm' ? n + 'm' : u === 'H' ? n + 'h' : u === 's' ? n + 's' : n === 1 ? u : n + u; };

// ------------------------------------------------------------------ candles of a replay picture
/** The longest a candle can last: months differ in length, and a month must not count as closed before its last day. */
export function maxSpan(tf) {
  if (!tf.endsWith('M')) return tfSeconds(tf);
  const n = parseInt(tf);
  return ({ 1: 31, 2: 62, 3: 92, 6: 184, 12: 366 }[n] ?? n * 31) * 86400;
}

/** Index of the last candle that had closed by T (-1: none). The server sends the candle holding T with its final
 *  close, so that one may not be shown. T is the last second seen, hence T + 1. */
export function lastClosed(times, tf, T) {
  let k = lastLE(times, T);
  while (k >= 0 && times[k] + maxSpan(tf) > T + 1) k--;
  return k;
}

/** Bars up to and including index k. */
export function cutBars(B, k) { return Object.fromEntries(Object.entries(B).map(([f, a]) => [f, a.slice(0, k + 1)])); }

const LADDER = ['1D', '1H', '1m'];

/**
 * The candle still being formed at T, built only from finer candles that had closed by T, and closed at the price the
 * replay shows. `load(tf, from, T)` returns bars. Null when nothing has traded in it yet.
 */
export async function formingBar({ tf, bars, T, price, exch, tzoff = 0, load }) {
  const k = lastClosed(bars.time, tf, T);
  let start = bars.time[k + 1];
  if (start == null || start > T) {                               // the server left the running candle out
    start = bucket(T, tf, exch, tzoff);
    if (k >= 0 && start <= bars.time[k]) return null;
  }
  const parts = [];
  let from = start;
  for (const finer of LADDER) {
    if (tfSeconds(finer) >= tfSeconds(tf) || from > T) continue;
    const b = await load(finer, from, T), last = lastClosed(b.time, finer, T);
    const part = last < 0 ? null : aggregateBars(cutBars(b, last), from, T, start);
    if (!part) continue;
    parts.push(part);
    from = b.time[last] + tfSeconds(finer);
  }
  if (!parts.length) return null;
  const bar = { time: start, open: parts[0].open, high: Math.max(...parts.map(p => p.high)), low: Math.min(...parts.map(p => p.low)),
    close: parts.at(-1).close, volume: parts.reduce((s, p) => s + p.volume, 0) };
  return pinPrice(bar, price);
}

/** The bar with its close at `price`, so every picture of a set ends on the same price. */
export function pinPrice(bar, price) {
  if (!bar || !Number.isFinite(price)) return bar;
  return { ...bar, close: price, high: Math.max(bar.high, price), low: Math.min(bar.low, price) };
}

// ------------------------------------------------------------------ the journal row
const isEmpty = v => v == null || v === '' || (Array.isArray(v) && !v.length);

/** The column pictures go to: the first picture column shown, else a hidden one, else null. */
export function imageColumn(journal) {
  const all = journal.columns.filter(c => c.type === 'images'), hidden = new Set(journal.view?.hidden || []);
  return all.find(c => !hidden.has(c.id)) || all[0] || null;
}

/** The journal's columns with a new picture column at the end. */
export function withImageColumn(columns) {
  const ids = new Set(columns.map(c => c.id));
  let id = 'shots'; for (let n = 2; ids.has(id); n++) id = 'shots' + n;
  return [...columns, { id, name: 'Screenshots', type: 'images', width: 160 }];
}

/** Title of a new row: the next number in a numbered journal, else what the picture shows. */
export function nextTitle(column, entries, fallback) {
  const titles = entries.map(e => String(e.values?.[column.id] ?? '').trim()).filter(Boolean);
  const nums = titles.filter(t => /^\d{1,9}$/.test(t)).map(Number);
  const numbered = titles.length ? nums.length * 2 > titles.length : /^(s\.?\s*r\.?|s\.?\s*no|no\b|#|number|serial)/i.test(column.name);
  return (numbered ? String(Math.max(0, ...nums) + 1) : fallback).slice(0, TITLE_MAX);
}

/** Cells of a new row: title, date, and the pair when the journal has a column for it. */
export function newRowValues(journal, entries, shot) {
  const values = {};
  const title = journal.columns.find(c => c.type === 'title');
  if (title) values[title.id] = nextTitle(title, entries, `${shot.symbol} · ${shot.tfs.join(', ')}`);
  const date = journal.columns.find(c => c.type === 'date');
  if (date) values[date.id] = shot.date;
  const pair = journal.columns.find(c => /^(symbol|pair|instrument|ticker|market|asset)s?$/i.test(c.name.trim()));
  if (pair?.type === 'text') values[pair.id] = shot.symbol;
  if (pair?.type === 'select') {
    const plain = s => s.toUpperCase().replace(/[^A-Z0-9]/g, ''), o = pair.options?.find(x => plain(x.label) === plain(shot.symbol));
    if (o) values[pair.id] = o.id;
  }
  return values;
}

/** Rows a picture can be added to, newest first: { id, label, count }. */
export function rowChoices(journal, entries, max = 30) {
  const col = imageColumn(journal), title = journal.columns.find(c => c.type === 'title'), date = journal.columns.find(c => c.type === 'date');
  return entries.slice(-max).reverse().map(e => {
    const v = e.values || {}, name = title && !isEmpty(v[title.id]) ? String(v[title.id]) : 'Untitled row';
    return { id: e.id, label: [name.slice(0, 60), date && v[date.id]].filter(Boolean).join(' · '), count: col ? (v[col.id] || []).length : 0 };
  });
}

/**
 * Saves pictures into a journal. `call(method, path, body)` talks to /api/v1/journals.
 * `row` null makes a new row, which is removed again if a picture cannot be stored. Resolves to { journal, entryId }.
 */
export async function saveShots(call, { journalId, row, images, shot }) {
  let { journal, entries } = await call('GET', '/' + journalId);
  let entry = row ? entries.find(e => e.id === row) : null;
  if (row && !entry) throw new Error('That row was deleted. Pick another one.');
  let col = imageColumn(journal);
  const had = entry && col ? entry.values?.[col.id] || [] : [];
  if (had.length + images.length > IMAGES_PER_CELL) throw new Error(`A row holds up to ${IMAGES_PER_CELL} pictures and this one has ${had.length}. Choose a new row.`);
  if (!col) {
    const r = await call('PATCH', '/' + journalId, { columns: withImageColumn(journal.columns) });
    journal = r.journal; col = imageColumn(journal);
  }
  const created = !entry;
  if (created) entry = (await call('POST', `/${journalId}/entries`, { values: newRowValues(journal, entries, shot) })).entry;
  try {
    const ids = [];
    for (const image of images) ids.push((await call('POST', `/${journalId}/images`, { image, entryId: entry.id })).id);
    await call('PATCH', `/${journalId}/entries/${entry.id}`, { values: { [col.id]: [...had, ...ids] } });
  } catch (e) {
    if (created) await call('DELETE', `/${journalId}/entries/${entry.id}`).catch(() => { });
    throw e;
  }
  return { journal, entryId: entry.id };
}
