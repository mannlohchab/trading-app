// Backtesting sessions: the pure half of the terminal side — session -> ReplayBook options and which
// round trips still have to be uploaded. No DOM, no fetch: replay.js does the I/O,
// tests/terminal/replay-session.test.js covers what is here. The create form (validation, coverage
// notes) moved to the web app: app/lib/backtests/session-form.ts.
//
// The shapes mirror elysia-backend/src/modules/replay/domain/replay-session.ts (snake_case bodies,
// unix milliseconds for the range, unix seconds for coverage) so a body built here passes the
// backend's strict zod schema unchanged.

import { ENTRY_TYPE } from './replay-account.js';

/** Terminal timeframe name -> seconds (same rule as feed.js tfSeconds; kept local so this module needs no chart code). */
const UNIT = { s: 1, m: 60, H: 3600, D: 86400, W: 604800, M: 2592000 };
export function tfSeconds(tf) {
  const n = parseInt(String(tf), 10), u = String(tf ?? '').slice(-1);
  return Number.isFinite(n) && UNIT[u] ? n * UNIT[u] : 0;
}

export const MAX_TRADES_PER_CALL = 200;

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

/** Symbol search inside a session: the session's own instruments that match what was typed (all of them for an empty
 *  search). Every word must match; "gbp/usd" and "gbp usd" both find GBPUSD. */
export function matchSessionSymbols(rows, query = '') {
  const words = String(query).toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  return rows.filter(r => {
    const hay = [r.key, r.display, r.symbol, r.name].filter(Boolean).join(' ').toUpperCase();
    return words.every(w => hay.includes(w));
  });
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
    entry_type: t.entry_type || null,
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

// ------------------------------------------------------------------ cancelled orders
/**
 * Orders cancelled before filling that the server does not have yet, as {order, row} (row: replay_orders
 * body). Bracket exits are left out, as are orders cancelled before cancel times were recorded. Times are
 * kept inside the session range. Set order.saved once the row is stored.
 */
export function pendingCancelled(account, session) {
  const out = [];
  const lo = Number(session?.range_start), hi = Number(session?.range_end);
  const at = sec => Math.min(hi, Math.max(lo, Math.round(sec * 1000)));
  for (const [key, b] of account?.books || []) {
    for (const o of b.orders) {
      if (o.status !== 'CANCELLED' || o.parent_id || o.saved || o.cancelled == null) continue;
      const type = ENTRY_TYPE[o.otype], price = o.price ?? o.trigger;
      if (!type || !(o.qty > 0)) continue;
      out.push({
        order: o,
        row: {
          order_id: o.id, symbol_key: key, side: o.side === 'SELL' ? 'SELL' : 'BUY', order_type: type, qty: Number(o.qty),
          price: price > 0 ? Number(price) : null, placed_time: at(o.created), cancelled_time: at(Math.max(o.created, o.cancelled)),
        },
      });
    }
  }
  return out;
}

/** After a rewind to T (seconds) the server drops cancellations from T on: send again those still in the account. */
export function resendCancelled(account, T) {
  for (const b of account?.books?.values() || []) for (const o of b.orders) if (o.saved && o.cancelled >= T) delete o.saved;
}

// ---------------------------------------------------------------- Phase 2: go-to and rewind helpers
const INDIAN = ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'CDS'];
const exchOf = key => String(key || '').split(':')[0].toUpperCase();

/**
 * The next trading-session open strictly after T (unix seconds).
 * Indian exchanges: 09:00 (MCX/CDS) or 09:15 IST on the next weekday. Forex: Asia 00:00, London 07:00, New York 13:30 UTC on weekdays.
 * Crypto (24/7): the same three opens, every day. Returns {t, label}.
 */
export function nextSessionOpen(T, key, custom = null) {
  const ex = exchOf(key), day = 86400;
  const d0 = Math.floor(T / day) * day;
  if (custom) {
    const candidates = [];
    if (custom.day) {
      const next = nextSessionOpen(d0 + day - 1, key);
      if (next) candidates.push(next);
    }
    for (const [name, time] of [['London', custom.london], ['New York', custom.newYork]]) {
      if (!time) continue;
      const [h, m] = time.split(':').map(Number);
      for (let d = 0; d < 4; d++) {
        const t = d0 + d * day + h * 3600 + m * 60;
        const wd = new Date(t * 1000).getUTCDay();
        if (t <= T || (!['BINANCE', 'KRAKEN'].includes(ex) && (wd === 0 || wd === 6))) continue;
        candidates.push({ t, label: name + ' open (' + time + ' UTC)' });
        break;
      }
    }
    return candidates.sort((a, b) => a.t - b.t)[0] || null;
  }
  if (INDIAN.includes(ex)) {
    const early = ex === 'MCX' || ex === 'CDS';
    for (let d = 0; d < 10; d++) {
      const t = d0 + d * day + 3 * 3600 + (early ? 30 : 45) * 60;
      const wd = new Date(t * 1000).getUTCDay();
      if (t > T && wd !== 0 && wd !== 6) return { t, label: early ? 'Market open (09:00 IST)' : 'Market open (09:15 IST)' };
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
