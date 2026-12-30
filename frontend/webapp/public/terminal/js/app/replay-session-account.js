// Backtesting session account (pure, client-side; unit-tested in tests/terminal/replay-session-account.test.js).
//
// One account per session, one ReplayBook per symbol, one balance:
//   balance  = starting balance + sum over books of (realised - charges)
//   equity   = balance + sum over books of unrealised at that symbol's replay price
//   sizing   = book.sizeForRisk(session balance, ...) so risk % follows the whole account, not one symbol
//   seq      = one counter across books, so round trips map 1:1 onto replay_trades (unique per session)
//   highest  = mark() keeps the equity now and the highest seen; both are saved with the account (and so rewound)
// Rewind keeps a ring of snapshots (SnapshotRing): the newest snapshot at or before the target time is restored.
import { ReplayBook } from './replay-account.js';

const r2 = x => Math.round(x * 100) / 100;
const plainIns = ins => ({ key: ins.key, display: ins.display, type: ins.type, exch: ins.exch, tick: ins.tick, contract: ins.contract, lot: ins.lot, step: ins.step });

export class SessionAccount {
  /** opts: {capital, ccy, product, costs, autoBreakeven} - the same options every book of the session gets. */
  constructor({ capital = 100_000, ccy = 'USD', product = 'MIS', costs = {}, autoBreakeven = null } = {}) {
    this.capital = +capital; this.ccy = ccy; this.product = product; this.costs = costs; this.autoBreakeven = autoBreakeven;
    this.books = new Map(); this.nextSeq = 1;
    this._forgetEquity();
  }
  /** equitySince: replay time (seconds) recording began. equityPartial: the session had traded before that. */
  _forgetEquity() { this.equity = null; this.peakEquity = null; this.equitySince = null; this.equityPartial = false; }
  _make(ins) {
    const b = new ReplayBook({ ins, capital: this.capital, ccy: this.ccy, product: this.product, costs: this.costs, autoBreakeven: this.autoBreakeven });
    b.seqAlloc = () => this.nextSeq++;
    return b;
  }
  /** The book for an instrument, created on first use. */
  bookFor(ins) {
    let b = this.books.get(ins.key);
    if (!b) { b = this._make(ins); this.books.set(ins.key, b); }
    return b;
  }
  get(key) { return this.books.get(key) || null; }

  get balance() {
    let x = this.capital;
    for (const b of this.books.values()) x += b.pos.realized - b.pos.charges;
    return x;
  }
  /** prices: {key: replay price}. A book with an open position and no price counts no unrealised P&L. */
  summary(prices = {}) {
    let realized = 0, charges = 0, unrealized = 0;
    for (const [key, b] of this.books) { realized += b.pos.realized; charges += b.pos.charges; unrealized += b.unrealized(prices[key]); }
    const balance = this.capital + realized - charges;
    return { initial: this.capital, balance: r2(balance), equity: r2(balance + unrealized), realized: r2(realized), unrealized: r2(unrealized), charges: r2(charges), net: r2(realized - charges) };
  }
  /** Record the equity at these replay prices. Nothing is recorded while an open position has no price. */
  mark(prices, T) {
    let balance = this.capital, open = 0;
    for (const [key, b] of this.books) {
      if (b.pos.qty && prices[key] == null) return;
      balance += b.pos.realized - b.pos.charges; open += b.unrealized(prices[key]);
    }
    if (this.equitySince == null) { this.equitySince = T; this.equityPartial = [...this.books.values()].some(b => b.fills.length > 0); }
    this.equity = r2(balance + open);
    this.peakEquity = Math.max(this.peakEquity ?? this.equity, this.equity, r2(balance));   // never below the balance
  }
  /** Risk-based size on the session balance (not one book's). 0 when the inputs cannot size a position. */
  sizeForRisk(key, riskPct, entry, sl) {
    const b = this.books.get(key); if (!b) return 0;
    return b.sizeForRisk(this.balance, riskPct, entry, sl);
  }
  /** Closed round trips of every book, ordered by seq. */
  roundTrips() {
    const out = [];
    for (const b of this.books.values()) out.push(...b.roundTrips);
    return out.sort((a, b) => a.seq - b.seq);
  }
  /** Any open position or working order anywhere in the session. */
  busy() {
    for (const b of this.books.values()) if (b.pos.qty || b.working().length) return true;
    return false;
  }
  /** Drain every book's events, tagged with the symbol key. */
  drainEvents() {
    const out = [];
    for (const [key, b] of this.books) for (const e of b.events.splice(0)) out.push({ ...e, key });
    return out;
  }

  toJSON() {
    const books = {};
    for (const [key, b] of this.books) books[key] = { ins: plainIns(b.ins), book: b.toJSON() };
    const equity = this.equitySince == null ? {} : { equity: this.equity, peakEquity: this.peakEquity, equitySince: this.equitySince, equityPartial: this.equityPartial };
    return { v: 2, capital: this.capital, nextSeq: this.nextSeq, books, ...equity };
  }
  /** Restores v2 state, or a Phase 1 v1 state ({book}) whose single book belongs to `v1Ins`. */
  load(j, v1Ins = null) {
    this.books = new Map(); this.nextSeq = 1;
    this._forgetEquity();
    if (!j) return this;
    if (Number.isFinite(j.equity) && Number.isFinite(j.peakEquity) && Number.isFinite(j.equitySince)) {
      this.equity = j.equity; this.peakEquity = j.peakEquity; this.equitySince = j.equitySince; this.equityPartial = j.equityPartial === true;
    }
    if (j.v === 2 && j.books) {
      for (const [key, x] of Object.entries(j.books)) {
        const b = this._make({ ...x.ins, key }); b.load(x.book); this.books.set(key, b);
      }
      this.nextSeq = Math.max(Number(j.nextSeq) || 1, this._maxSeq() + 1);
      return this;
    }
    if (j.book && v1Ins) {
      const b = this._make(v1Ins); b.load(j.book); this.books.set(v1Ins.key, b);
      this.nextSeq = Math.max(Number(j.book.nextSeq) || 1, this._maxSeq() + 1);
    }
    return this;
  }
  _maxSeq() {
    let m = 0;
    for (const b of this.books.values()) {
      for (const t of b.roundTrips) if (t.seq > m) m = t.seq;
      if (b._trip && b._trip.seq > m) m = b._trip.seq;
    }
    return m;
  }
}

/**
 * Rewind snapshots, oldest first, at most `max` (the oldest are dropped). Times are the replay clock in seconds.
 * push(T, data) stores a deep copy; a push at or before the newest time replaces every snapshot from that time on
 * (the timeline after a rewind is a new one). at(T) is the newest snapshot with time <= T.
 */
export class SnapshotRing {
  constructor(max = 500) { this.max = max; this.items = []; }
  push(T, data) {
    while (this.items.length && this.items[this.items.length - 1].T >= T) this.items.pop();
    this.items.push({ T, data: structuredClone(data) });
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
  }
  at(T) {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i].T <= T) return { T: this.items[i].T, data: structuredClone(this.items[i].data) };
    return null;
  }
  /** Forget everything after T (call after restoring a rewind target). */
  truncateAfter(T) { while (this.items.length && this.items[this.items.length - 1].T > T) this.items.pop(); }
  get oldest() { return this.items.length ? this.items[0].T : null; }
  get size() { return this.items.length; }
}
