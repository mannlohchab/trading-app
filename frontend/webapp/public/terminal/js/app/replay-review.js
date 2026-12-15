// Review of a finished backtesting session: what the trader did, rebuilt from the stored trades
// (GET /api/replay/sessions/:id/trades) at any replay moment T. Pure: no DOM, no fetch; replay.js
// draws it, tests/terminal/replay-review.test.js covers it.
//
// Units: trade rows carry unix MILLISECONDS (entry_time, exit_time); their legs, the replay clock T
// and the chart fills all use unix SECONDS. A leg is one exit fill of the trip ({qty, exit, exit_ts,
// net, ...}); scale-ins are not stored, so the entry shows as one fill at the average price.

const EPS = 1e-3;                                          // ms -> s rounding

/** Trades that count: not voided by a rewind, with finite times. */
export function liveTrades(trades) {
  return (Array.isArray(trades) ? trades : []).filter(t => t && !t.voided_at && Number.isFinite(t.entry_time) && Number.isFinite(t.exit_time));
}

/** The trip's exit fills, oldest first; a trade saved without legs exits once at its exit price. */
export function exitsOf(t) {
  const legs = Array.isArray(t.legs) ? t.legs.filter(l => l && Number.isFinite(l.exit_ts) && Number.isFinite(l.exit) && Number(l.qty) > 0) : [];
  if (legs.length) return legs.map(l => ({ ts: l.exit_ts, price: l.exit, qty: Number(l.qty), net: Number.isFinite(l.net) ? l.net : 0 })).sort((a, b) => a.ts - b.ts);
  return [{ ts: t.exit_time / 1000, price: Number(t.exit_price), qty: Number(t.qty), net: Number(t.net) || 0 }];
}

/** Chart fills (the shape TradingOverlay draws) of one symbol's trades up to T. */
export function reviewFills(trades, key, T) {
  const out = [];
  for (const t of liveTrades(trades)) {
    if (t.symbol_key !== key) continue;
    const entryTs = t.entry_time / 1000, long = t.side !== 'SHORT';
    if (entryTs > T + EPS) continue;
    out.push({ side: long ? 'BUY' : 'SELL', qty: Number(t.qty), price: Number(t.entry_price), ts: entryTs, realized: null, bracket: false, otype: 'MARKET', reason: null, seq: t.seq });
    const exits = exitsOf(t);
    exits.forEach((x, i) => {
      if (x.ts > T + EPS) return;
      const last = i === exits.length - 1;
      out.push({ side: long ? 'SELL' : 'BUY', qty: x.qty, price: x.price, ts: x.ts, realized: x.net, bracket: false, otype: 'MARKET', reason: last ? t.exit_reason || null : 'PARTIAL', seq: t.seq });
    });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

/** The position open on `key` at T: {qty (signed), avg, trade}, or null when flat. */
export function openTradeAt(trades, key, T) {
  for (const t of liveTrades(trades)) {
    if (t.symbol_key !== key) continue;
    if (t.entry_time / 1000 > T + EPS || t.exit_time / 1000 <= T + EPS) continue;
    const closed = exitsOf(t).filter(x => x.ts <= T + EPS).reduce((s, x) => s + x.qty, 0);
    const rem = +(Number(t.qty) - closed).toFixed(10);
    if (rem > 0) return { qty: t.side === 'SHORT' ? -rem : rem, avg: Number(t.entry_price), trade: t };
  }
  return null;
}

/** Account at T: realized P&L (partial exits included), closed trips, wins, and the balance. */
export function reviewSummary(trades, T, startingBalance) {
  let realized = 0, closed = 0, wins = 0;
  const live = liveTrades(trades);
  for (const t of live) {
    for (const x of exitsOf(t)) if (x.ts <= T + EPS) realized += x.net;
    if (t.exit_time / 1000 <= T + EPS) { closed++; if (Number(t.net) > 0) wins++; }
  }
  return { realized, closed, wins, total: live.length, balance: Number(startingBalance) + realized };
}

/** Trades closed by T, newest first. */
export function closedBy(trades, T) {
  return liveTrades(trades).filter(t => t.exit_time / 1000 <= T + EPS).sort((a, b) => b.exit_time - a.exit_time || b.seq - a.seq);
}

/** Every moment something happened (entries and exits), unix seconds, ascending, unique. */
export function eventTimes(trades) {
  const set = new Set();
  for (const t of liveTrades(trades)) {
    set.add(t.entry_time / 1000);
    for (const x of exitsOf(t)) set.add(x.ts);
  }
  return [...set].sort((a, b) => a - b);
}

/** The first event after T, or null. */
export function nextEventTime(times, T) {
  for (const x of times) if (x > T + 0.5) return x;
  return null;
}

/** The last event before T, or null. */
export function prevEventTime(times, T) {
  for (let i = times.length - 1; i >= 0; i--) if (times[i] < T - 0.5) return times[i];
  return null;
}
