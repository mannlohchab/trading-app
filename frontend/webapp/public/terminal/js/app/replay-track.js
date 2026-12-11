// Per-symbol replay track (no DOM; network only through the injected fetchers; unit-tested in
// tests/terminal/replay-track.test.js).
//
// A backtesting session drives every symbol from one clock T (seconds). The active chart keeps its own stream
// (replay.js); every other session symbol gets a SymbolTrack that builds its price path from 1-minute rows, so the
// path does not depend on which chart timeframe shows it:
//   - 1m rows are expanded with exactly the seeds replay.js uses (buildEntries 'min'), so a symbol on two charts, or
//     on the active chart and in a track, replays the same prices
//   - a window with no 1m rows falls back to coarser candles (fetchBars), simulated inside each candle
//   - advanceTo(T, onEntry) feeds every entry with t <= T exactly once, in order (fills happen there); nothing after
//     T is ever handed out
//   - partial(barStart, T) aggregates the entries of the bar being formed, for the charts' current bar
import * as E from './replay-engine.js';

const DAY = 86400;
const toRaw = rows => ({ time: rows.map(r => r[0]), open: rows.map(r => r[1]), high: rows.map(r => r[2]), low: rows.map(r => r[3]), close: rows.map(r => r[4]), volume: rows.map(r => r[5] || 0) });

export class SymbolTrack {
  /**
   * fetchRows(key, from, to)          -> [[t, o, h, l, c, v], ...] 1-minute rows with from <= t < to (seconds)
   * fetchBars(key, from, to)          -> {tfSec, rows} coarser candles for the same window, or null
   * chunkSec                          how much time one load covers (1 day: 1,440 rows, one history page)
   * lookbackSec                       how far before a seek target to load, so the bar being formed is complete
   */
  constructor({ key, tick = 0, fetchRows, fetchBars = null, chunkSec = DAY, lookbackSec = DAY }) {
    this.key = key; this.tick = tick; this.fetchRows = fetchRows; this.fetchBars = fetchBars;
    this.chunkSec = chunkSec; this.lookbackSec = lookbackSec;
    this.gen = 0; this.reset(0);
  }
  reset(from) {
    this.S = E.emptyStream(); this.pos = -1; this.start = from; this.loadedTo = from; this.noMore = false; this._loading = null; this.gen++;
  }
  /** Last entry at or before T (the track's current price), or null. */
  get price() { return this.pos >= 0 ? this.S.c[this.pos] : null; }

  async _build(from, to) {
    const rows = await this.fetchRows(this.key, from, to) || [];
    if (rows.length) return E.buildEntries(toRaw(rows), 0, rows.length, 60, rows, 'min', { key: this.key, tick: this.tick });
    const coarse = this.fetchBars ? await this.fetchBars(this.key, from, to) : null;
    if (coarse?.rows?.length) {
      const r = coarse.rows.filter(x => x[0] >= from && x[0] < to);
      if (r.length) return E.buildEntries(toRaw(r), 0, r.length, coarse.tfSec, [], 'min', { key: this.key, tick: this.tick });
    }
    return E.emptyStream();
  }
  /** Load the next chunk after loadedTo. `until` (optional) stops loading once covered. */
  loadChunk() {
    if (this._loading) return this._loading;
    if (this.noMore) return Promise.resolve();
    const gen = this.gen, from = this.loadedTo, to = from + this.chunkSec;
    this._loading = (async () => {
      try {
        const X = await this._build(from, to);
        if (gen !== this.gen) return;
        // keep the stream strictly increasing even if a fetch overlaps what is loaded
        const last = this.S.t.length ? this.S.t[this.S.t.length - 1] : -Infinity;
        let i0 = 0; while (i0 < X.t.length && X.t[i0] <= last) i0++;
        if (i0) for (const f of ['t', 'o', 'h', 'l', 'c', 'v', 'src']) X[f].splice(0, i0);
        E.appendStream(this.S, X);
        this.loadedTo = to;
        if (this.endAt != null && to >= this.endAt) this.noMore = true;
      } finally { if (gen === this.gen) this._loading = null; }
    })();
    return this._loading;
  }
  /** Load until the stream covers T (or no more data / maxChunks reached). */
  async ensure(T, maxChunks = 60) {
    for (let i = 0; i < maxChunks && this.loadedTo <= T && !this.noMore; i++) await this.loadChunk();
    return this.loadedTo > T || this.noMore;
  }
  /**
   * Jump to T without feeding anything to a book (session open, rewind, go-to): reload from T - lookback and
   * place the cursor on the last entry at or before T. `endAt` (seconds, optional) stops loading past the session end.
   */
  async seek(T, endAt = null) {
    this.endAt = endAt;
    const from = Math.floor((T - this.lookbackSec) / 60) * 60;
    this.reset(from);
    await this.ensure(T);
    this.pos = E.lastLE(this.S.t, T);
    return this.pos;
  }
  /**
   * Feed every entry with pos < j and t <= T to onEntry, in order, and move the cursor. Returns 'ok', or 'wait' when
   * the stream does not reach T yet (a load has been started; call again once it lands).
   */
  advanceTo(T, onEntry) {
    const S = this.S;
    while (this.pos + 1 < S.t.length && S.t[this.pos + 1] <= T) {
      this.pos++;
      onEntry?.({ t: S.t[this.pos], o: S.o[this.pos], h: S.h[this.pos], l: S.l[this.pos], c: S.c[this.pos] });
    }
    if (this.loadedTo <= T && !this.noMore) { this.loadChunk(); return 'wait'; }
    if (!this.noMore && S.t.length - this.pos < 600) this.loadChunk();   // prefetch: less than ~10 minutes left
    return 'ok';
  }
  /** The bar being formed from barStart up to the cursor (entries with t <= T only), or null. */
  partial(barStart, T = this.pos >= 0 ? this.S.t[this.pos] : -Infinity) {
    if (this.pos < 0) return null;
    const S = this.S, i1 = Math.min(this.pos, E.lastLE(S.t, T));
    if (i1 < 0) return null;
    let lo = 0, hi = i1 + 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (S.t[m] < barStart) lo = m + 1; else hi = m; }
    if (lo > i1) return null;
    return E.aggregate(S, lo, i1, barStart);
  }
  /** Drop entries before t (memory), keeping the cursor on the same entry. */
  trimBefore(t) {
    const n = Math.min(this.pos, E.lastLE(this.S.t, t - 1) + 1);
    if (n > 0) { E.trimStream(this.S, n); this.pos -= n; this.start = this.S.t[0] ?? this.start; }
  }
}
