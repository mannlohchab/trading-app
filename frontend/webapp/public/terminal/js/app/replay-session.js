// Backtesting sessions (Phase 1): the pure half of the feature — form validation, coverage text,
// session -> ReplayBook options and which round trips still have to be uploaded. No DOM, no fetch:
// dialogs.js and replay.js do the I/O, tests/terminal/replay-session.test.js covers what is here.
//
// The shapes mirror elysia-backend/src/modules/replay/domain/replay-session.ts (snake_case bodies,
// unix milliseconds for the range, unix seconds for coverage) so a body built here passes the
// backend's strict zod schema unchanged.

/** Terminal timeframe name -> seconds (same rule as feed.js tfSeconds; kept local so this module has no imports). */
const UNIT = { s: 1, m: 60, H: 3600, D: 86400, W: 604800, M: 2592000 };
export function tfSeconds(tf) {
  const n = parseInt(String(tf), 10), u = String(tf ?? '').slice(-1);
  return Number.isFinite(n) && UNIT[u] ? n * UNIT[u] : 0;
}

export const MAX_SYMBOLS = 6;
export const MAX_TRADES_PER_CALL = 200;

/** Quote currency of an instrument (INR for NSE, the quote leg for crypto / forex) — the default for a new
 *  session's currency. Deliberately not shared with replay.js's own quoteCcy(): Quick replay keeps its
 *  behaviour byte-for-byte. */
export function quoteCurrency(ins) {
  const ex = ins?.exch;
  if (ex === 'BINANCE') {
    const nm = ins.name || '';
    if (nm.includes('/')) return nm.split('/').pop().trim().toUpperCase();
    for (const q of ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH']) if ((ins.symbol || ins.display || '').toUpperCase().endsWith(q)) return q;
    return 'USDT';
  }
  if (ex === 'KRAKEN') { const s = ins.symbol || ''; return s.includes('/') ? s.split('/').pop().toUpperCase() : (ins.display || '').slice(-3).toUpperCase() || 'USD'; }
  if (ex === 'MT5') { const m = (ins.display || '').toUpperCase().match(/^([A-Z]{3})([A-Z]{3})/); return m ? m[2] : 'USD'; }
  if (ex === 'FX') { const m = (ins.display || ins.symbol || '').toUpperCase().match(/^([A-Z]{3})([A-Z]{3})/); return m ? m[2] : 'USD'; }
  return 'INR';
}

// ------------------------------------------------------------------ history coverage
const ymdSec = s => new Date(s * 1000).toISOString().slice(0, 10);
const ymdMs = ms => new Date(ms).toISOString().slice(0, 10);

/** One symbol's coverage ({tf: {from, to, bars}} in unix SECONDS): 1m when stored, else the smallest tf. */
export function coverageInfo(cov) {
  if (!cov || typeof cov !== 'object') return null;
  const rows = Object.entries(cov).filter(([, v]) => v && Number.isFinite(v.from) && Number.isFinite(v.to));
  if (!rows.length) return null;
  const pick = rows.find(([tf]) => tf === '1m') || rows.slice().sort((a, b) => tfSeconds(a[0]) - tfSeconds(b[0]))[0];
  return { tf: pick[0], from: pick[1].from, to: pick[1].to, bars: pick[1].bars ?? null };
}

/** 'History available from <date> to <date>' or 'No stored history - provider data only'. */
export function coverageMessage(cov) {
  const i = coverageInfo(cov);
  return i ? `History available from ${ymdSec(i.from)} to ${ymdSec(i.to)}` : 'No stored history - provider data only';
}

/** Coverage lines + a non-blocking warning for the chosen range start.
 *  symbols: [{key, display}], coverages: {key: coverage}, rangeStartMs: unix ms or null. */
export function coverageReport(symbols = [], coverages = {}, rangeStartMs = null) {
  const lines = symbols.map(s => ({ key: s.key, display: s.display || s.key, text: coverageMessage(coverages?.[s.key]) }));
  const infos = symbols.map(s => ({ s, i: coverageInfo(coverages?.[s.key]) })).filter(x => x.i);
  const from = infos.length ? Math.min(...infos.map(x => x.i.from)) : null;
  const to = infos.length ? Math.max(...infos.map(x => x.i.to)) : null;
  let warning = null;
  if (from != null && Number.isFinite(rangeStartMs)) {
    const startSec = Math.floor(rangeStartMs / 1000);
    const early = infos.filter(x => startSec < x.i.from);
    if (early.length) {
      const first = Math.min(...early.map(x => x.i.from));
      warning = `The chosen start (${ymdMs(rangeStartMs)}) is before stored history for ${early.map(x => x.s.display || x.s.key).join(', ')} (from ${ymdSec(first)}); those charts open at the earliest available bar.`;
    }
  }
  return { lines, from, to, warning };
}

// ------------------------------------------------------------------ session form
const isBlank = v => v === undefined || v === null || String(v).trim() === '';
/** Blank -> null (field omitted), unparseable -> NaN (invalid), else the number. */
const numOrNull = v => (isBlank(v) ? null : Number(v));

/** Dates 'YYYY-MM-DD' -> inclusive unix ms range (local midnight .. end of day), or null when blank/unordered. */
export function rangeFromDates(start, end) {
  if (!start || !end) return null;
  const a = Date.parse(`${start}T00:00:00`), b = Date.parse(`${end}T23:59:59.999`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return a < b ? { range_start: a, range_end: b } : null;
}

/** Client-side mirror of createReplaySessionSchema. Returns {ok, errors} keyed like the backend's `fields`. */
export function validateSessionForm(v = {}) {
  const e = {};
  const name = String(v.name ?? '').trim();
  if (!name) e.name = 'Name is required.';
  else if (name.length > 100) e.name = 'Name must be at most 100 characters.';
  if (!['practice', 'prop'].includes(v.mode)) e.mode = 'Choose practice or prop.';
  if (!/^[A-Z]{3,10}$/.test(String(v.currency ?? '').trim())) e.currency = 'Use an uppercase currency code such as USD.';
  const bal = numOrNull(v.starting_balance);
  if (bal == null || !Number.isFinite(bal) || !(bal > 0)) e.starting_balance = 'Starting balance must be greater than zero.';

  const syms = Array.isArray(v.symbols) ? v.symbols : [];
  if (syms.length < 1 || syms.length > MAX_SYMBOLS) e.symbols = `Choose 1 to ${MAX_SYMBOLS} symbols.`;
  else if (new Set(syms).size !== syms.length) e.symbols = 'Symbols must be unique.';
  else if (syms.some(k => typeof k !== 'string' || k.length < 1 || k.length > 40)) e.symbols = `Choose 1 to ${MAX_SYMBOLS} symbols.`;

  const rs = v.range_start, re = v.range_end;
  if (!Number.isFinite(rs) || !Number.isInteger(rs)) e.range_start = 'Choose a start date.';
  if (!Number.isFinite(re) || !Number.isInteger(re)) e.range_end = 'Choose an end date.';
  if (!e.range_start && !e.range_end && rs >= re) e.range_start = 'The start date must be before the end date.';

  for (const [k, label] of [['spread', 'Spread'], ['commissionPerLot', 'Commission per unit'], ['commissionPct', 'Commission %']]) {
    const n = numOrNull(v.costs?.[k]);
    if (n == null) continue;
    if (!Number.isFinite(n) || n < 0) e[`costs.${k}`] = `${label} must be zero or more.`;
  }
  const drp = numOrNull(v.risk?.defaultRiskPct);
  if (drp != null && (!Number.isFinite(drp) || drp < 0 || drp > 100)) e['risk.defaultRiskPct'] = 'Default risk must be between 0 and 100%.';
  const be = numOrNull(v.risk?.autoBreakevenR);
  if (be != null && (!Number.isFinite(be) || be < 0)) e['risk.autoBreakevenR'] = 'Auto-breakeven R must be zero or more.';

  if (v.mode === 'prop') {
    for (const [k, label] of [['profitTargetPct', 'Profit target'], ['maxDailyLossPct', 'Max daily loss'], ['maxTotalLossPct', 'Max total loss']]) {
      const n = numOrNull(v.prop_rules?.[k]);
      if (n == null || !Number.isFinite(n) || !(n > 0)) e[`prop_rules.${k}`] = `${label} must be greater than zero.`;
    }
  }
  return { ok: Object.keys(e).length === 0, errors: e };
}

/** The POST /api/replay/sessions body for a valid form (undefined optional numbers are omitted). */
export function buildSessionBody(v) {
  const { ok, errors } = validateSessionForm(v);
  if (!ok) return { ok, errors, body: null };
  const pick = (obj, keys) => {
    const out = {};
    for (const k of keys) { const n = numOrNull(obj?.[k]); if (n != null && Number.isFinite(n)) out[k] = n; }
    return out;
  };
  const body = {
    name: String(v.name).trim(),
    mode: v.mode,
    currency: String(v.currency).trim(),
    starting_balance: Number(v.starting_balance),
    range_start: v.range_start,
    range_end: v.range_end,
    symbols: [...v.symbols],
    costs: pick(v.costs, ['spread', 'commissionPerLot', 'commissionPct']),
    risk: pick(v.risk, ['defaultRiskPct', 'autoBreakevenR']),
    prop_rules: null,
  };
  if (v.mode === 'prop') body.prop_rules = pick(v.prop_rules, ['profitTargetPct', 'maxDailyLossPct', 'maxTotalLossPct']);
  return { ok: true, errors: {}, body };
}

/** ReplayBook options for a session record: {capital, costs, autoBreakeven}. */
export function sessionBookOpts(s) {
  const atR = Number(s?.risk?.autoBreakevenR);
  return {
    capital: Number(s?.starting_balance) || 0,
    costs: { ...(s?.costs || {}) },
    autoBreakeven: Number.isFinite(atR) && atR > 0 ? { atR } : null,
  };
}

/** Replay clock for a session: its saved clock_time, else the start of its range (unix ms). */
export function sessionClock(s) {
  const t = Number(s?.clock_time);
  if (Number.isFinite(t) && t > 0) return t;
  const r = Number(s?.range_start);
  return Number.isFinite(r) ? r : Date.now();
}

// ------------------------------------------------------------------ trade upload
/** One ReplayBook round trip -> a replay_trades row (strict snake_case body). null when it cannot be sent. */
export function mapTrade(t) {
  if (!t || !Number.isFinite(t.seq) || t.exit_time == null || t.exit_price == null) return null;
  const n = (x, fallback = null) => (Number.isFinite(x) ? x : fallback);
  const out = {
    seq: Math.round(t.seq),
    symbol_key: String(t.symbol_key || ''),
    side: t.side === 'SHORT' ? 'SHORT' : 'LONG',
    qty: Number(t.qty),
    entry_price: Number(t.entry_price),
    exit_price: Number(t.exit_price),
    entry_time: Math.round(t.entry_time * 1000),             // replay seconds -> unix ms (replay_trades)
    exit_time: Math.round(t.exit_time * 1000),
    gross: n(t.gross, 0), charges: n(t.charges, 0), net: n(t.net, 0),
    initial_risk: n(t.initial_risk), r_multiple: n(t.r_multiple),
    mae: n(t.mae, 0), mfe: n(t.mfe, 0),
    exit_reason: t.exit_reason ? String(t.exit_reason).slice(0, 100) : null,
    legs: Array.isArray(t.legs) ? t.legs : [],
  };
  if (!out.symbol_key || !(out.qty > 0) || !(out.entry_price > 0) || !(out.exit_price >= 0) || out.exit_time < out.entry_time) return null;
  if (out.initial_risk != null && !(out.initial_risk > 0)) out.initial_risk = null;   // backend: positive().nullish()
  return out;
}

/** Round trips with seq > lastSeq, oldest first, as replay_trades rows (invalid ones are dropped). */
export function pendingTrades(roundTrips, lastSeq = 0) {
  return (Array.isArray(roundTrips) ? roundTrips : [])
    .filter(t => Number.isFinite(t?.seq) && t.seq > lastSeq)
    .sort((a, b) => a.seq - b.seq)
    .map(mapTrade)
    .filter(Boolean);
}

/** POST .../trades accepts at most MAX_TRADES_PER_CALL rows per call. */
export function chunkTrades(trades, n = MAX_TRADES_PER_CALL) {
  const out = [];
  for (let i = 0; i < trades.length; i += n) out.push(trades.slice(i, i + n));
  return out;
}

/** Highest seq among uploaded rows (or `fallback` when there are none). */
export function maxSeq(trades, fallback = 0) {
  let m = fallback;
  for (const t of trades || []) if (Number.isFinite(t?.seq) && t.seq > m) m = t.seq;
  return m;
}

// ---------------------------------------------------------------- Phase 2: go-to and rewind helpers
const INDIAN = ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'CDS'];
const exchOf = key => String(key || '').split(':')[0].toUpperCase();

/**
 * The next trading-session open strictly after T (unix seconds).
 * Indian exchanges: 09:15 IST on the next weekday. Forex: Asia 00:00, London 07:00, New York 13:30 UTC on weekdays.
 * Crypto (24/7): the same three opens, every day. Returns {t, label}.
 */
export function nextSessionOpen(T, key) {
  const ex = exchOf(key), day = 86400;
  const d0 = Math.floor(T / day) * day;
  if (INDIAN.includes(ex)) {
    for (let d = 0; d < 10; d++) {
      const t = d0 + d * day + 3 * 3600 + 45 * 60;                        // 09:15 IST = 03:45 UTC
      const wd = new Date(t * 1000).getUTCDay();
      if (t > T && wd !== 0 && wd !== 6) return { t, label: 'Market open (09:15 IST)' };
    }
  }
  const opens = [[0, 'Asia open (00:00 UTC)'], [7 * 3600, 'London open (07:00 UTC)'], [13.5 * 3600, 'New York open (13:30 UTC)']];
  const weekdaysOnly = ex !== 'BINANCE' && ex !== 'KRAKEN';
  for (let d = 0; d < 10; d++) for (const [off, label] of opens) {
    const t = d0 + d * day + off, wd = new Date(t * 1000).getUTCDay();
    if (t > T && (!weekdaysOnly || (wd !== 0 && wd !== 6))) return { t, label };
  }
  return null;
}

/** Currencies whose news moves the session's symbols: both legs of an FX pair, USD for crypto, INR for Indian markets. */
export function newsCurrencies(keys) {
  const out = new Set();
  for (const key of keys || []) {
    const ex = exchOf(key), sym = String(key).split(':').pop().toUpperCase();
    if (INDIAN.includes(ex)) { out.add('INR'); continue; }
    if (ex === 'BINANCE' || ex === 'KRAKEN') { out.add('USD'); continue; }
    const m = sym.match(/^([A-Z]{3})\/?([A-Z]{3})$/);
    if (m) { out.add(m[1]); out.add(m[2]); } else out.add('USD');
  }
  return [...out];
}

/**
 * Rewind one bar of the active chart: the start of the bar being formed, or of the previous bar when T is already
 * at a bar start. barTimes ascending (seconds). null when there is nothing earlier.
 */
export function rewindTarget(barTimes, T) {
  let lo = 0, hi = barTimes.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (barTimes[m] <= T) lo = m + 1; else hi = m; }
  const k = lo - 1;
  if (k < 0) return null;
  if (T > barTimes[k]) return barTimes[k];
  return k > 0 ? barTimes[k - 1] : null;
}
