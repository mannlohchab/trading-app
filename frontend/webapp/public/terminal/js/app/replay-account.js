// Replay Trading account (pure, client-side; unit-tested in tests/terminal/replay-account.test.js). A separate virtual account for
// Bar Replay, never the live paper account. Money is in the instrument's quote currency (INR for Indian markets, USDT
// for BTCUSDT ...), so no FX. The accounting mirrors server/paper.py:
//   adds        avg = (avg*|q| + price*|add|) / |q + add|
//   reduce      realised += (exit - avg) * closed_qty * direction * k        (k = contract multiplier, 1 except MT5)
//   reversal    a fill larger than the position closes it and opens the remainder at the fill price
//   charges     per fill via charges.js (same tariff as paper), attributed pro-rata to the closed quantity; a custom
//               costs {commissionPerLot, commissionPct} tariff replaces charges.js for every fill instead
//   spread      costs.spread (price units) is charged in _fill: buys fill at price + spread/2, sells at price - spread/2
//   balance     = starting capital + realised - all charges;  equity = balance + unrealised
//   sizing      sizeForRisk(balance, riskPct, entry, sl) -> qty floored to the instrument step (lot / lot step)
//   partials    closePartial(frac, px, t) closes part of the position at market; brackets follow the remainder
//   breakeven   autoBreakeven {atR}: once price is atR x initial risk in favour, the initial stop moves to the average
//               entry price once (recorded as a 'breakeven' event)
//   round trip  qty 0 -> non-zero -> 0 (or reversal) is one trip in this.roundTrips: seq, P&L, initial risk, R,
//               MAE/MFE (every price update), exit_reason and the closed legs - the replay_trades row, client-side
// Fills come from the replay price path, second by second (onEntry):
//   MARKET      the current replay price (no slippage: the replay price is the only price there is)
//   LIMIT       marketable when placed -> current price; resting -> fills when the path touches the limit: at the limit
//               when the previous replay price was on the other side, at the first price after a session gap when the
//               market opened beyond it (price improvement)
//   STOP (SL-M) triggers when the path touches the trigger: fills at the trigger, or at the first price after a session
//               gap when it opened through it (slippage)
//   STOP-LIMIT  triggers at the trigger, then works as a LIMIT at `price`
//   TP / SL     an entry's tp/sl create OCO exits (LIMIT at tp, SL-M at sl) on fill; exits are reduce-only and follow
//               the position size; when one fills the sibling is cancelled. On the same 1-second entry, the stop is
//               checked first (conservative, same order as paper.py).
import { leg, segmentFor } from './charges.js';

const OPEN_ST = ['OPEN', 'TRIGGERED'];
const r2 = x => Math.round(x * 100) / 100;
const dec = s => { const t = String(s); if (t.includes('e-')) return +t.split('e-')[1]; const d = t.split('.')[1]; return d ? d.length : 0; };
const rt = (p, tick) => tick > 0 ? +(Math.round(p / tick) * tick).toFixed(Math.min(10, dec(tick))) : p;

// ------------------------------------------------------------------ costs & sizing
const GLOBAL_EXCH = ['BINANCE', 'KRAKEN', 'MT5', 'FX'];
const DEFAULT_COSTS = { spread: 0, commissionPerLot: 0, commissionPct: 0 };
const num = v => { const n = +v; return Number.isFinite(n) && n >= 0 ? n : 0; };
const normCosts = c => ({ spread: num(c?.spread), commissionPerLot: num(c?.commissionPerLot), commissionPct: num(c?.commissionPct) });

/** Quantity step: F&O lot, global fractional step, else 1 share (same rule as paper-math.qtyStep). */
export function qtyStep(ins) {
  if (!ins) return 1;
  if (ins.type === 'FUT' || ins.type === 'OPT') return ins.lot || 1;
  if (GLOBAL_EXCH.includes(ins.exch)) return ins.step || 0.00001;
  return 1;
}
/** Round a quantity DOWN to the instrument's step (never sizes above the risk budget). */
export function floorQty(q, ins) {
  const s = qtyStep(ins); if (!(q > 0)) return 0;
  const n = Math.floor(q / s + 1e-9) * s;
  return +n.toFixed(Math.min(10, dec(s)));
}

/** Risk-based size (pure): qty so that |entry - sl| * qty * k = balance * riskPct / 100, floored down to `step`.
 *  Returns 0 when the inputs are invalid or the stop sits on the entry (no risk per unit). */
export function sizeForRisk(balance, riskPct, entry, sl, k = 1, step = 1) {
  if (![balance, riskPct, entry, sl, k].every(Number.isFinite)) return 0;
  const risk = balance * riskPct / 100, per = Math.abs(entry - sl) * k;
  if (!(risk > 0) || !(per > 0)) return 0;
  const s = Number.isFinite(step) && step > 0 ? step : 1;
  const q = Math.floor(risk / per / s + 1e-9) * s;
  const out = +q.toFixed(Math.min(10, dec(s)));
  return out > 0 ? out : 0;
}

export function newPos() { return { qty: 0, avg: 0, realized: 0, charges: 0, open_charges: 0, opened: null, fills: 0 }; }

/** Port of server/paper.py apply_fill: average-price method. Returns the closed trade segments. */
export function applyFill(p, side, qty, price, chg = 0, k = 1, ts = 0) {
  const q = side === 'BUY' ? qty : -qty, P = p.qty, out = [];
  p.charges += chg; p.fills += 1;
  if (P === 0 || (P > 0) === (q > 0)) {
    const nw = P + q;
    p.avg = P === 0 ? price : (p.avg * Math.abs(P) + price * Math.abs(q)) / Math.abs(nw);
    p.qty = nw; p.open_charges += chg;
    if (P === 0) p.opened = ts;
    return out;
  }
  const m = Math.min(Math.abs(q), Math.abs(P)), d = P > 0 ? 1 : -1;
  const gross = (price - p.avg) * m * d * k;
  const entryCh = p.open_charges * m / Math.abs(P), exitCh = chg * m / Math.abs(q);
  p.open_charges -= entryCh; p.realized += gross;
  out.push({ side: d > 0 ? 'LONG' : 'SHORT', qty: m, entry: p.avg, exit: price, entry_ts: p.opened, exit_ts: ts, gross, charges: entryCh + exitCh, net: gross - entryCh - exitCh });
  if (Math.abs(q) <= Math.abs(P)) {
    p.qty = +(P + q).toFixed(10);
    if (Math.abs(p.qty) < 1e-12) { p.qty = 0; p.avg = 0; p.open_charges = 0; p.opened = null; }
  } else {
    const rem = Math.abs(q) - m;
    p.qty = q > 0 ? rem : -rem; p.avg = price; p.open_charges = chg * rem / Math.abs(q); p.opened = ts;
  }
  return out;
}

/** How an entry order was placed, as replay_trades and replay_orders name it. */
export const ENTRY_TYPE = { MARKET: 'market', LIMIT: 'limit', 'SL-M': 'stop', SL: 'stop_limit' };

export class ReplayBook {
  /** costs: {spread (price units), commissionPerLot, commissionPct} - when a commission is set it replaces the
   *  charges.js tariff on every fill (commissionPerLot * qty + commissionPct/100 * price * qty).
   *  autoBreakeven: {atR} (or null) - park the initial stop at breakeven once price is atR x initial risk in favour. */
  constructor({ ins = {}, capital = 1_000_000, ccy = 'INR', product = 'MIS', costs = {}, autoBreakeven = null } = {}) {
    this.ins = { key: ins.key, display: ins.display, type: ins.type || 'EQ', exch: ins.exch || 'NSE', tick: ins.tick || 0.05, contract: ins.contract, lot: ins.lot, step: ins.step };
    this.product = product; this.ccy = ccy;
    this.k = this.ins.exch === 'MT5' ? (+ins.contract || 1) : 1;
    this.seg = segmentFor(this.ins.type, product, this.ins.exch);
    this.costs = normCosts(costs);
    const atR = typeof autoBreakeven === 'number' ? autoBreakeven : autoBreakeven?.atR;
    this.autoBE = +atR > 0 ? { atR: +atR } : null;
    this.reset(capital);
  }
  reset(capital = this.initial || 1_000_000) {
    this.initial = capital; this.pos = newPos(); this.orders = []; this.fills = []; this.trades = []; this.nextId = 1; this.events = [];
    this.roundTrips = []; this._trip = null; this._seq = 1; this.be = null;
  }
  charge(side, qty, px) {
    const c = this.costs;
    if (c.commissionPerLot || c.commissionPct) {                       // session tariff, in place of charges.js
      const q = Math.abs(qty) || 0;
      return +(c.commissionPerLot * q + c.commissionPct / 100 * px * q).toFixed(8);
    }
    return leg(side, qty, px, this.seg, this.k).total;
  }

  // ------------------------------------------------------------ orders
  /** o: {side, qty, otype: MARKET|LIMIT|SL-M|SL (STOP = SL-M), price?, trigger?, tp?, sl?}. px = current replay price. */
  place(o, px, t) {
    if (px != null) { this.last = px; this.lastT = t; }
    const tick = this.ins.tick;
    const x = { id: this.nextId++, side: o.side, qty: +o.qty, otype: o.otype === 'STOP' ? 'SL-M' : o.otype, price: o.price != null && o.price !== '' ? rt(+o.price, tick) : null,
      trigger: o.trigger != null && o.trigger !== '' ? rt(+o.trigger, tick) : null, tp: o.tp ? rt(+o.tp, tick) : null, sl: o.sl ? rt(+o.sl, tick) : null,
      parent_id: o.parent_id || null, status: 'OPEN', created: t, updated: t, note: o.note || null, fill_reason: o.fill_reason || null };
    const err = this._validate(x, px);
    if (err) { x.status = 'REJECTED'; x.reject_reason = err; this.orders.push(x); return x; }
    if (x.otype === 'MARKET') { x.price = x.trigger = null; }
    if (x.otype === 'LIMIT') x.trigger = null;
    if (x.otype === 'SL-M') x.price = null;
    this.orders.push(x);
    if (x.otype === 'MARKET') this._fill(x, px, t);
    else if (x.otype === 'LIMIT' && ((x.side === 'BUY' && px <= x.price) || (x.side === 'SELL' && px >= x.price))) this._fill(x, px, t);   // marketable limit: fills now, at the market
    return x;
  }
  _validate(x, px) {
    if (x.side !== 'BUY' && x.side !== 'SELL') return 'Side must be BUY or SELL';
    if (!['MARKET', 'LIMIT', 'SL', 'SL-M'].includes(x.otype)) return 'Order type must be MARKET, LIMIT, STOP or STOP LIMIT';
    if (!(x.qty > 0)) return 'Quantity must be positive';
    if (qtyStep(this.ins) >= 1 && Math.abs(x.qty - Math.round(x.qty)) > 1e-9) return 'Quantity must be a whole number';
    if ((x.otype === 'LIMIT' || x.otype === 'SL') && !(x.price > 0)) return 'Limit price required';
    if ((x.otype === 'SL' || x.otype === 'SL-M') && !(x.trigger > 0)) return 'Stop price required';
    const buy = x.side === 'BUY';
    if (!x.parent_id && (x.otype === 'SL' || x.otype === 'SL-M') && px) {
      if (buy && x.trigger <= px) return `Buy stop must be above the current price (${px}); use a limit order to buy below the market`;
      if (!buy && x.trigger >= px) return `Sell stop must be below the current price (${px}); use a limit order to sell above the market`;
    }
    if (!x.parent_id) {
      const ref = x.otype === 'MARKET' ? px : x.otype === 'SL-M' ? x.trigger : x.price;
      if (x.sl && ref && ((buy && x.sl >= ref) || (!buy && x.sl <= ref))) return `Stop loss must be ${buy ? 'below' : 'above'} the entry price (${ref})`;
      if (x.tp && ref && ((buy && x.tp <= ref) || (!buy && x.tp >= ref))) return `Take profit must be ${buy ? 'above' : 'below'} the entry price (${ref})`;
    }
    return null;
  }
  working() { return this.orders.filter(o => OPEN_ST.includes(o.status)); }
  cancel(id, note) { const o = this.orders.find(x => x.id === id); if (!o || !OPEN_ST.includes(o.status)) return null; o.status = 'CANCELLED'; o.cancelled = this.lastT ?? o.created; o.note = note || o.note; return o; }
  modify(id, ch, px, t) {
    const o = this.orders.find(x => x.id === id); if (!o || !OPEN_ST.includes(o.status)) return { error: 'Only working orders can be modified' };
    const m = { ...o }; for (const f of ['qty', 'price', 'trigger', 'sl', 'tp']) if (f in ch) m[f] = ch[f] == null || ch[f] === '' ? null : (f === 'qty' ? +ch[f] : rt(+ch[f], this.ins.tick));
    const err = this._validate({ ...m, parent_id: o.parent_id }, o.status === 'OPEN' ? px : null);
    if (err) return { error: err };
    Object.assign(o, m, { updated: t });
    this._check({ t, o: px, h: px, l: px, c: px });                // a limit dragged through the market fills now
    return { order: o };
  }
  /** Position-level TP / SL (drag out of the position line). body: {tp?: price|null, sl?: price|null}. */
  setBrackets(body, px, t) {
    const P = this.pos.qty; if (!P) return { error: 'No open position' };
    const long = P > 0, exitSide = long ? 'SELL' : 'BUY';
    const kids = this.working().filter(o => o.parent_id);
    const group = kids[0]?.parent_id || this._lastEntryId || 'pos';
    for (const [f, otype] of [['sl', 'SL-M'], ['tp', 'LIMIT']]) {
      if (!(f in body)) continue;
      const mine = kids.filter(o => o.otype === otype), v = body[f];
      if (v == null || v === '' || v === 0) { for (const k of mine) this.cancel(k.id, f.toUpperCase() + ' removed'); continue; }
      const p = rt(+v, this.ins.tick);
      if (f === 'sl' && ((long && p >= px) || (!long && p <= px))) return { error: `Stop loss must be ${long ? 'below' : 'above'} the current price (${px})` };
      if (f === 'tp' && ((long && p <= px) || (!long && p >= px))) return { error: `Take profit must be ${long ? 'above' : 'below'} the current price (${px})` };
      if (mine.length) { const k = mine[0]; k.qty = Math.abs(P); if (otype === 'LIMIT') k.price = p; else k.trigger = p; k.updated = t; for (const e of mine.slice(1)) this.cancel(e.id, 'replaced by position bracket'); }
      else this.orders.push({ id: this.nextId++, side: exitSide, qty: Math.abs(P), otype, price: otype === 'LIMIT' ? p : null, trigger: otype === 'SL-M' ? p : null, tp: null, sl: null, parent_id: group, status: 'OPEN', created: t, updated: t, note: 'bracket exit' });
    }
    return { ok: true };
  }
  closePosition(px, t) {
    const P = this.pos.qty; if (!P) return null;
    return this.place({ side: P > 0 ? 'SELL' : 'BUY', qty: Math.abs(P), otype: 'MARKET', note: 'close position' }, px, t);
  }
  /** Close `frac` (0 < frac <= 1) of the open position at market, reduce-only and rounded down to the lot step.
   *  The OCO brackets keep following the remainder (_sync shrinks them). Returns the fill order, null when flat. */
  closePartial(frac, px, t) {
    const P = this.pos.qty; if (!P) return null;
    const f = +frac;
    if (!Number.isFinite(f) || f <= 0) return { error: 'Fraction must be greater than 0' };
    const q = floorQty(Math.abs(P) * Math.min(f, 1), this.ins);
    if (!(q > 0)) return { error: 'Nothing to close: the quantity rounds down to zero at this instrument step' };
    return this.place({ side: P > 0 ? 'SELL' : 'BUY', qty: q, otype: 'MARKET', note: 'close partial', fill_reason: q < Math.abs(P) ? 'PARTIAL' : 'MANUAL' }, px, t);
  }

  // ------------------------------------------------------------ fills
  _fill(o, px, t, reason) {
    if (!OPEN_ST.includes(o.status)) return;
    px = rt(px, this.ins.tick);
    const sp = this.costs.spread;
    if (sp > 0) px = rt(px + (o.side === 'BUY' ? sp / 2 : -sp / 2), this.ins.tick);   // buys pay half the spread, sells give it back
    let qty = o.qty;
    if (o.parent_id) {                                            // bracket exit: reduce-only
      const P = this.pos.qty, reduces = (P > 0 && o.side === 'SELL') || (P < 0 && o.side === 'BUY');
      if (!reduces) { o.status = 'CANCELLED'; o.note = 'position already closed'; return; }
      qty = Math.min(qty, Math.abs(P));
    }
    const P0 = this.pos.qty, signed = (o.side === 'BUY' ? 1 : -1) * qty;
    const reduces = P0 !== 0 && (P0 > 0) !== (signed > 0);
    const chg = this.charge(o.side, qty, px);
    o.status = 'FILLED'; o.fill_price = px; o.qty = qty; o.updated = t; if (reason) o.note = reason;
    // what the fill was for: the round trip records it as its exit_reason
    const why = o.parent_id
      ? (o.otype === 'LIMIT' ? 'TP' : (this.be && this.be.id === o.id && this.be.done ? 'BREAKEVEN' : 'SL'))
      : !reduces ? null
        : o.fill_reason || (Math.abs(signed) > Math.abs(P0) ? 'REVERSAL' : Math.abs(signed) < Math.abs(P0) ? 'PARTIAL' : 'MANUAL');
    const segs = applyFill(this.pos, o.side, qty, px, chg, this.k, t);
    const realized = segs.reduce((s, x) => s + x.gross, 0);
    this.trades.push(...segs);
    const f = { id: o.id, order_id: o.id, side: o.side, qty, price: px, charges: chg, ts: t, realized: segs.length ? realized : null, bracket: !!o.parent_id, otype: o.otype, reason: why };
    this.fills.push(f); this.events.push({ event: 'fill', ...f });
    this._trackTrip(o, P0, segs, why, t);                        // round trip + auto-breakeven arming
    if ((o.sl || o.tp) && !o.parent_id) {                          // bracket exits for an entry with sl / tp
      const exitSide = o.side === 'BUY' ? 'SELL' : 'BUY';
      for (const [otype, p] of [['SL-M', o.sl], ['LIMIT', o.tp]]) if (p) {
        const kid = { id: this.nextId++, side: exitSide, qty, otype, price: otype === 'LIMIT' ? p : null, trigger: otype === 'SL-M' ? p : null, tp: null, sl: null, parent_id: o.id, status: 'OPEN', created: t, updated: t, note: 'bracket exit' };
        this.orders.push(kid);
        if (this.be && this.be.id == null && otype === 'SL-M') this.be.id = kid.id;   // the stop auto-breakeven follows
      }
    }
    if (!o.parent_id) this._lastEntryId = o.id;
    if (o.parent_id) for (const s of this.orders) if (s.parent_id === o.parent_id && s.id !== o.id && OPEN_ST.includes(s.status)) { s.status = 'CANCELLED'; s.note = 'OCO sibling filled'; }
    this._sync();
  }
  _sync() {                                                       // exits follow the position (cancel when flat, shrink when larger)
    const P = this.pos.qty;
    for (const k of this.working()) {
      if (!k.parent_id) continue;
      const reduces = (P > 0 && k.side === 'SELL') || (P < 0 && k.side === 'BUY');
      if (!P || !reduces) { k.status = 'CANCELLED'; k.note = 'position closed'; }
      else if (k.qty > Math.abs(P)) k.qty = Math.abs(P);
    }
  }
  /** Round-trip grouping + auto-breakeven arming, run for every fill. A trip runs from the fill that takes the
   *  position off zero to the fill that flattens it (or reverses it). */
  _trackTrip(o, P0, segs, why, t) {
    const P1 = this.pos.qty;
    if (this._trip && P0 === 0) this._trip = null;                 // inconsistent save: flat position, trip still open
    const reversed = P0 !== 0 && P1 !== 0 && (P0 > 0) !== (P1 > 0);
    if (!this._trip && P0 === 0 && P1 !== 0) this._openTrip(o, t, P1);
    if (this._trip && segs.length) this._accrueTrip(segs, why, t);
    if (this._trip && (P1 === 0 || reversed)) this._closeTrip(why, t);
    if (reversed) this._openTrip(o, t, P1);                        // the overshoot opens a fresh trip at the fill price
    if (this._trip) {
      if (Math.abs(P1) > this._trip.qty) this._trip.qty = Math.abs(P1);
      if (P1 !== 0 && (P0 === 0 || (P0 > 0) === (P1 > 0))) this._trip.entry_price = this.pos.avg;
    }
    if (P1 === 0) this.be = null;                                  // auto-breakeven only follows a live position
    else if (P0 === 0 || reversed) this.be = !o.parent_id && o.sl ? { id: null, dist: Math.abs(this.pos.avg - o.sl), done: false } : null;
    else if (!o.parent_id && o.sl && !this.be) this.be = { id: null, dist: Math.abs(this.pos.avg - o.sl), done: false };
  }
  /** seq: this.seqAlloc (set by a SessionAccount) numbers trips across all of a session's books. */
  _openTrip(o, t, qty) {
    const dist = o.sl ? Math.abs(this.pos.avg - o.sl) : null;      // initial risk: |entry - first SL| * qty * k
    this._trip = {
      seq: this.seqAlloc ? this.seqAlloc() : this._seq++, symbol_key: this.ins.key, side: qty > 0 ? 'LONG' : 'SHORT',
      qty: Math.abs(qty), entry_price: this.pos.avg, exit_price: null,
      entry_time: this.pos.opened != null ? this.pos.opened : t, exit_time: null,
      gross: 0, charges: 0, net: 0,
      initial_risk: dist != null ? dist * Math.abs(qty) * this.k : null, r_multiple: null,
      mae: 0, mfe: 0, exit_reason: null, entry_type: ENTRY_TYPE[o.otype] || null, legs: [], _xs: 0, _xq: 0,
    };
  }
  _accrueTrip(segs, why, t) {
    const tr = this._trip;
    for (const s of segs) { tr.legs.push(s); tr.gross += s.gross; tr.charges += s.charges; tr.net += s.net; tr._xs += s.exit * s.qty; tr._xq += s.qty; }
    tr.exit_price = tr._xq ? tr._xs / tr._xq : null;                // qty-weighted average of the exits
    tr.exit_time = t;
    if (why) tr.exit_reason = why;
  }
  _closeTrip(why, t) {
    const tr = this._trip; if (!tr) return;
    tr.exit_time = t; if (why) tr.exit_reason = why;
    tr.r_multiple = tr.initial_risk ? tr.net / tr.initial_risk : null;
    delete tr._xs; delete tr._xq;
    this.roundTrips.push(tr); this._trip = null;
  }
  /** autoBreakeven: once the price has moved atR x initial risk in favour, park the initial stop at the average
   *  entry price - once. Runs after the stop checks in _check, so a stop this bar already touched still fills first. */
  _breakeven(e) {
    const be = this.be;
    if (!this.autoBE || !be || be.done || be.id == null || !this.pos.qty) return;
    const o = this.orders.find(x => x.id === be.id && OPEN_ST.includes(x.status));
    if (!o) return;
    const long = this.pos.qty > 0, avg = this.pos.avg;
    const hit = long ? e.h >= avg + this.autoBE.atR * be.dist : e.l <= avg - this.autoBE.atR * be.dist;
    if (!hit) return;
    const p = rt(avg, this.ins.tick);
    o.trigger = p; o.updated = e.t; o.note = 'breakeven';
    be.done = true;
    this.events.push({ event: 'breakeven', side: long ? 'SELL' : 'BUY', qty: Math.abs(this.pos.qty), price: p, t: e.t, atR: this.autoBE.atR, order_id: o.id, bracket: true, otype: 'SL-M', note: 'breakeven' });
  }
  /** One replay update entry {t, o, h, l, c}: check every working order against it. Returns the fills it made. */
  onEntry(e) { const n = this.fills.length; this._check(e); return this.fills.slice(n); }
  _check(e) {
    // previous replay price: tells "came through" from "gapped". A jump across a session gap (> 60 s without updates,
    // e.g. overnight) is a gap: the order fills at the first price after it, like an exchange opening auction.
    const prev = this.lastT != null && e.t - this.lastT > 60 ? null : this.last;
    this.last = e.c; this.lastT = e.t;
    if (this._trip && this.pos.qty) {                              // MAE / MFE of the open trip, on every price update
      const u1 = this.unrealized(e.l), u2 = this.unrealized(e.h);
      this._trip.mae = Math.min(this._trip.mae, u1, u2);
      this._trip.mfe = Math.max(this._trip.mfe, u1, u2);
    }
    const rows = this.working().slice().sort((a, b) => a.id - b.id);
    for (const o of rows) {
      if (!OPEN_ST.includes(o.status)) continue;                 // cancelled by an OCO fill earlier in this loop
      const buy = o.side === 'BUY';
      if (o.otype === 'LIMIT' || (o.otype === 'SL' && o.status === 'TRIGGERED')) {
        const lim = o.price;
        if (buy && e.l <= lim) this._fill(o, prev != null && prev > lim ? lim : Math.min(lim, e.o), e.t);
        else if (!buy && e.h >= lim) this._fill(o, prev != null && prev < lim ? lim : Math.max(lim, e.o), e.t);
      } else if ((o.otype === 'SL' || o.otype === 'SL-M') && o.status === 'OPEN') {
        const tr = o.trigger;
        const hit = buy ? e.h >= tr : e.l <= tr;
        if (!hit) continue;
        const crossed = prev != null && (buy ? prev < tr : prev > tr);
        const at = crossed ? tr : buy ? Math.max(tr, e.o) : Math.min(tr, e.o);   // the trigger, or the open when it gapped through
        if (o.otype === 'SL-M') this._fill(o, at, e.t, o.parent_id ? null : 'stop triggered');
        else {
          o.status = 'TRIGGERED';
          if ((buy && e.l <= o.price) || (!buy && e.h >= o.price)) this._fill(o, buy ? Math.min(o.price, at) : Math.max(o.price, at), e.t);
        }
      }
    }
    this._breakeven(e);                                            // after the stops: an untouched original stop wins
  }

  // ------------------------------------------------------------ figures
  unrealized(px) { const p = this.pos; return p.qty && px != null ? (px - p.avg) * p.qty * this.k : 0; }
  /** Risk-based size for this instrument: qty so that |entry - sl| * qty * k = balance * riskPct / 100, floored
   *  down to the lot step. 0 when the inputs are invalid or sl sits on the entry. */
  sizeForRisk(balance, riskPct, entry, sl) { return sizeForRisk(balance, riskPct, entry, sl, this.k, qtyStep(this.ins)); }
  summary(px) {
    const realized = this.pos.realized, charges = this.pos.charges, unrealized = this.unrealized(px);
    const balance = this.initial + realized - charges;
    return { initial: this.initial, balance: r2(balance), equity: r2(balance + unrealized), realized: r2(realized), unrealized: r2(unrealized), charges: r2(charges), net: r2(realized - charges) };
  }
  toJSON() {
    return { initial: this.initial, product: this.product, ccy: this.ccy, pos: this.pos, orders: this.orders, fills: this.fills, trades: this.trades, nextId: this.nextId, lastEntry: this._lastEntryId || null,
      costs: { ...this.costs }, autoBE: this.autoBE ? { ...this.autoBE } : null, be: this.be ? { ...this.be } : null,
      roundTrips: this.roundTrips, openTrip: this._trip, nextSeq: this._seq };
  }
  load(j) {
    if (!j) return this;
    this.initial = j.initial; this.pos = { ...newPos(), ...j.pos }; this.orders = j.orders || []; this.fills = j.fills || []; this.trades = j.trades || [];
    this.nextId = j.nextId || 1; this._lastEntryId = j.lastEntry;
    this.costs = normCosts(j.costs);                                // old saves: zero costs -> charges.js as before
    const atR = typeof j.autoBE === 'number' ? j.autoBE : j.autoBE?.atR;
    this.autoBE = +atR > 0 ? { atR: +atR } : null;
    this.be = j.be || null;
    this.roundTrips = j.roundTrips || []; this._trip = j.openTrip || null;
    this._seq = j.nextSeq || this.roundTrips.length + 1;
    return this;
  }
}

// Keep the execution ledger intact. Explicit removals clear the displayed level,
// while automatic OCO/position cleanup preserves the last bracket settings.
function parentOrders(book) {
  const parents = new Map(book.orders.filter(o => !o.parent_id && o.status !== 'CANCELLED')
    .map(o => [o.id, { ...o, children: [] }]));
  for (const child of book.orders) {
    const parent = parents.get(child.parent_id);
    if (!parent) continue;
    const tp = child.otype === 'LIMIT';
    parent[tp ? 'tp' : 'sl'] = child.cancelled != null ? null : tp ? child.price : child.trigger;
    if (OPEN_ST.includes(child.status)) parent.children.push(child);
  }
  return parents;
}

export function panelOrders(book) {
  const parents = parentOrders(book);
  const rows = [...parents.values()].filter(o => o.status !== 'FILLED');
  for (const trade of tradeRows(book, parents)) {
    const entry = trade.entries[0];
    if (!entry) continue;
    rows.push({ ...entry, qty: trade.qty, fill_price: trade.price, trade,
      tp: trade.tp ?? null, sl: trade.sl ?? null,
      children: trade.entries.flatMap(o => o.children) });
  }
  return rows;
}

// Replay fills into a scratch position so older snapshots also get one row
// per round trip. A reversal splits the quantity and fee across two rows.
export function panelHistory(book) {
  return tradeRows(book, parentOrders(book));
}

function tradeRows(book, orders) {
  const rows = [], pos = newPos();
  let row;
  for (const f of book.fills) {
    const [exit] = applyFill(pos, f.side, f.qty, f.price, f.charges, book.k, f.ts);
    if (exit) {
      row.updatedExit = f.ts;
      row.exitValue += exit.qty * exit.exit;
      row.closed += exit.qty;
      row.exitPrice = row.exitValue / row.closed;
      row.realized = (row.realized ?? 0) + exit.gross;
      row.charges += f.charges * exit.qty / f.qty;
      row.reason = f.reason || (f.bracket ? (f.otype === 'LIMIT' ? 'TP' : 'SL') : 'MANUAL');
      row.updated = f.ts;
      row.open = pos.qty !== 0 && exit.qty === f.qty;
      if (!row.open) row = null;
    }
    const added = f.qty - (exit?.qty ?? 0);
    if (added <= 0) continue;
    if (!row) {
      row = { entries: [], ts: f.ts, side: f.side, open: true, qty: 0, closed: 0, entryValue: 0, exitValue: 0, charges: 0 };
      rows.push(row);
    }
    row.updated = f.ts;
    row.entryValue += added * f.price;
    row.qty += added;
    row.price = row.entryValue / row.qty;
    row.charges += f.charges * added / f.qty;
    const order = orders.get(f.order_id ?? f.id);
    if (order) row.entries.push(order);
    if (order?.tp != null) row.tp = order.tp;
    if (order?.sl != null) row.sl = order.sl;
  }
  return rows;
}
