// Bar Replay (TradingView-style). One controller per replay session, created by main.js toggleReplay():
//   - picking: a dashed vertical line follows the mouse on the replayed chart; a click picks the start bar
//   - replay engine: the next bars are rebuilt update by update from real 1-second klines (Binance) or from seconds
//     simulated inside 1-minute candles (replay-engine.js), so the current bar forms tick by tick; Nx = N updates per
//     real second, so 1x with 1-second updates is real time
//   - bottom replay toolbar (Select bar / play / step / speed / update interval / jump to real time / exit)
//   - Replay Trading: a separate client-side account (replay-account.js) with its own panel, position
//     line (trading-overlay.js in replay mode); legend BUY/SELL and the "+" menu route here while replay runs.
import { get, post, put, apiUrl } from './api.js';
import { ICON, toast, menu, modal, closePop } from './ui.js';
import * as util from '../core/util.js';
import { esc, fmtPrice } from '../core/util.js';
import { tfSeconds, tfLabel, bucket } from './feed.js';
import { qtyStep, fmtQty, roundTick, orderTypeAt, isGlobal } from './paper-math.js';
import * as E from './replay-engine.js';
import { ReplayBook, panelOrders, panelHistory } from './replay-account.js';
import { ActivityMeter } from './replay-activity.js';
import { sessionBookOpts, sessionClock, pendingCancelled, resendCancelled, pendingTrades, chunkTrades, maxSeq, nextSessionOpen, newsCurrencies, rewindTarget } from './replay-session.js';
import { SessionAccount, SnapshotRing } from './replay-session-account.js';
import { SymbolTrack } from './replay-track.js';
import { ReplayTicket } from './replay-ticket.js';
import { defaultStopDistance, levelFor } from './ticket-math.js';
import { liveTrades, openTradeAt, reviewSummary, closedBy, eventTimes, nextEventTime, prevEventTime } from './replay-review.js';

const SV = (d, w = 18) => `<svg viewBox="0 0 18 18" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const IC = {
  select: SV('<path d="M3.5 3v12"/><path d="M15 9H6.5M9.5 6l-3 3 3 3"/>'),
  play: SV('<path d="M5.5 3.6v10.8L14.2 9z" fill="currentColor" stroke-width="1"/>'),
  pause: SV('<path d="M6 4v10M12 4v10" stroke-width="2.2"/>'),
  step: SV('<path d="M4 3.8v10.4L11.6 9z" fill="currentColor" stroke-width="1"/><path d="M14 4v10" stroke-width="1.8"/>'),
  rewind: SV('<path d="M14 3.8v10.4L6.4 9z" fill="currentColor" stroke-width="1"/><path d="M4 4v10" stroke-width="1.8"/>'),
  jump: SV('<path d="M1.8 4.4v9.2L7 9zM7.6 4.4v9.2L12.8 9z" fill="currentColor" stroke-width="1"/><path d="M15.4 4v10" stroke-width="1.8"/>'),
  close: SV('<path d="M4.5 4.5l9 9M13.5 4.5l-9 9"/>'),
  chev: SV('<path d="M5.5 7.5l3.5 3.5 3.5-3.5"/>', 14),
  bar: SV('<path d="M9 2.5v13" stroke-dasharray="2 2"/><rect x="6.5" y="6" width="5" height="6" rx=".8"/>'),
  date: SV('<rect x="2.5" y="3.5" width="13" height="12" rx="1.5"/><path d="M2.5 7h13M6 2v3M12 2v3"/>'),
  first: SV('<path d="M3.5 3v12"/><path d="M6.5 13l3-5 2.5 2.5 3-5"/>'),
  random: SV('<rect x="2.5" y="2.5" width="13" height="13" rx="2.5"/><circle cx="6" cy="6" r=".9" fill="currentColor"/><circle cx="12" cy="12" r=".9" fill="currentColor"/><circle cx="9" cy="9" r=".9" fill="currentColor"/>'),
  saved: SV('<path d="M4 2.5h10v13l-5-3.5-5 3.5z"/>'),
  pmin: SV('<path d="M4.5 12.5h9"/>', 16),
  pup: SV('<path d="M5 11l4-4 4 4"/>', 16),
  pmax: SV('<rect x="4" y="4" width="10" height="10" rx="1"/>', 16),
  prestore: SV('<rect x="3.5" y="6" width="8.5" height="8.5" rx="1"/><path d="M6.5 6V4h8v8h-2.5"/>', 16),
  pclose: SV('<path d="M5 5l8 8M13 5l-8 8"/>', 16),
  panel: SV('<rect x="2.5" y="3.5" width="13" height="11" rx="1.5"/><path d="M2.5 10.5h13"/>'),
};
const PANEL_STATES = ['open', 'min', 'max', 'hidden'];
const tfShort = tf => { const n = parseInt(tf), u = tf.slice(-1); return u === 'm' ? n + 'm' : u === 'H' ? n + 'h' : u === 's' ? n + 's' : n === 1 ? u : n + u; };
const KIND_SRC = { real1s: E.SRC_REAL, min: E.SRC_MIN, bars: E.SRC_BAR };
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (_) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* private mode */ } };

function quoteCcy(ins) {
  const ex = ins?.exch;
  if (ex === 'BINANCE') { const nm = ins.name || ''; if (nm.includes('/')) return nm.split('/').pop().trim().toUpperCase(); for (const q of ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH']) if ((ins.symbol || ins.display || '').toUpperCase().endsWith(q)) return q; return 'USDT'; }
  if (ex === 'KRAKEN') { const s = ins.symbol || ''; return s.includes('/') ? s.split('/').pop().toUpperCase() : (ins.display || '').slice(-3).toUpperCase() || 'USD'; }
  if (ex === 'MT5') { const m = (ins.display || '').toUpperCase().match(/^([A-Z]{3})([A-Z]{3})/); return m ? m[2] : 'USD'; }
  return 'INR';
}

export class Replay {
  /** session: a backtesting session record (Phase 1) — null for Quick replay, which behaves as before.
   *  opts.review: read-only playback of a finished session's stored trades (no orders, nothing saved). */
  constructor(app, cell, session = null, { review = false } = {}) {
    this.app = app; this.cell = cell; this.ins = cell.ins; this.tf = cell.tf; this.tfSec = tfSeconds(cell.tf);
    this.session = session || null;
    this.review = !!(session && review); this.reviewTrades = []; this.reviewTimes = [];
    this.picking = true; this.started = false; this.playing = false; this.realtime = false; this.gen = 0;
    this.statsHidden = lsGet('terminal.replay.statsHidden', '0') === '1';
    this.speed = +lsGet('terminal.replay.speed', 1) || 1;
    this.auto = lsGet('terminal.replay.auto', '1') === '1'; this.interval = lsGet('terminal.replay.interval', 'bar');
    this.S = E.emptyStream(); this.pos = -1;
    this.ccy = session?.currency || quoteCcy(this.ins);
    const opts = session ? sessionBookOpts(session) : {};
    if (session) {                                          // one account for the whole session, one book per symbol
      this.account = new SessionAccount({ ccy: this.ccy, product: app.tradeProduct(this.ins), ...opts });
      this.tracks = new Map();                              // other session symbols: key -> {ins, track}
      this.snaps = new SnapshotRing(500);                   // rewind points
    } else this.book = new ReplayBook({ ins: this.ins, ccy: this.ccy, product: app.tradeProduct(this.ins), ...opts });
    this._lastSeq = Number(session?.state?.lastSeq) || 0;   // highest seq already POSTed to .../trades
    this.qty = +lsGet('terminal.replay.qty.' + this.ins.key, 0) || app.tradeQty(this.ins) || (this.ins.exch === 'BINANCE' ? 0.01 : isGlobal(this.ins) ? 1 : qtyStep(this.ins));
    // Replay Trading panel: open | min (header strip only) | max | hidden; remembered per user (server-side prefs)
    const ps = app.prefs?.replayPanel;
    this.panelState = PANEL_STATES.includes(ps) ? ps : lsGet('terminal.replay.panel', '1') === '1' ? 'open' : 'min'; this.tab = 'positions';
    this._offs = [];
    this._vis = () => {
      if (document.hidden && this.playing) { this.pause(); this._resume = true; }
      else if (!document.hidden && this._resume) { this._resume = false; this.play(); }
    };
    document.addEventListener('visibilitychange', this._vis);
    this._offs.push(app.on('symbol', c => this.onSymbol(c)));
    if (session) this._offs.push(app.on('active', c => this.onActive(c)));
    this._offs.push(app.on('bars', c => { if (this.started && (c === this.cell || this.app.cells.includes(c))) this.apply(); }));
    if (this.session && !this.review) { this._unload = () => this._saveUnload(); window.addEventListener('beforeunload', this._unload); this._trackActivity(); }
    if (session) {                                          // session screen: the chart, then the account on one line
      document.body.classList.add('bt-session');
      this.panelState = 'min';
      app.openRight(null);
    }
    this.buildUI(); this.bindPick();
    if (session && !this.review) this.ticketUI = new ReplayTicket(this);
  }

  /** The moment this session's charts load around (unix seconds). */
  anchor() { return this._anchorT ?? this.T ?? (this.review ? this.session.range_start : sessionClock(this.session)) / 1000; }

  /** The active symbol's book: in a session, that symbol's book in the session account. */
  get book() { return this.account ? this.account.bookFor(this.ins) : this._book; }
  set book(b) { this._book = b; }

  // ---------------------------------------------------------------- session mode
  /** Start a backtesting session: its first symbol is already on the cell, the clock resumes at the
   *  saved clock_time (or the range start) and the saved account comes back as it was. */
  async startSession() {
    const s = this.session; if (!s) return;
    if (this.review) {                                        // review: the stored trades, from the start of the range
      try { this.reviewTrades = liveTrades(await get(`/api/replay/sessions/${s.id}/trades`)); }
      catch (e) { this.reviewTrades = []; toast('Could not load this session\'s trades: ' + e.message, 'error', 6000); }
      this.reviewTimes = eventTimes(this.reviewTrades);
    }
    const t = (this.review ? s.range_start : sessionClock(s)) / 1000;
    if (!(await this.ensureHistory(t))) toast('The session start is before the available history: opening the earliest bar', 'warn', 6000);
    const raw = this.cell.chart.raw;
    let k = E.lastLE(raw.time, t);
    if (k < 0) { k = 0; toast('The session start is before the available history: opening the earliest bar', 'warn', 6000); }
    if (k > raw.time.length - 2) k = Math.max(0, raw.time.length - 2);
    this.started = false;                                     // no flatten: the saved account comes back as it was
    const st = this.review ? {} : s.state || {};               // review: an empty account, the trades come from the server
    if (st.account) this.account.load(st.account);
    else if (st.book) this.account.load({ book: st.book }, this.ins);   // Phase 1 state: one book, the first symbol's
    this._lastSeq = Number(st.lastSeq) || 0;
    this._moving = true;
    try {
      await this.startAt(k - 1, Math.max(raw.time[k], t));  // resume at the saved moment, not its bar start
      await this._syncTracks();
    } finally { this._moving = false; }
    this.apply(); this.renderAll();
    this._markEquity();
    this._snap();
    this._scheduleSave();
    if (this.review) toast(this.reviewTrades.length ? `Replaying ${this.reviewTrades.length} trade${this.reviewTrades.length === 1 ? '' : 's'}: press play, or use Go to → Next trade` : 'This session has no trades to replay', 'info', 6000);
  }
  /** range_end (unix ms) reached: pause and say so (rather than "latest available data"). this.T is seconds. */
  _pastSessionEnd() {
    if (!this.session || this.T == null) return false;
    const end = this.session.range_end / 1000;
    if (this.T >= end) return true;
    const nx = this.pos + 1;                                  // the next entry would be past the end: nothing left to replay
    return this.started && nx < this.S.t.length && this.S.t[nx] > end;
  }

  // ---------------------------------------------------------------- time spent
  /** Counts active time on the session and reports it every minute (see replay-activity.js). */
  _trackActivity() {
    const meter = this.activity = new ActivityMeter();
    const touch = () => meter.touch();
    const events = ['pointerdown', 'keydown', 'wheel'];
    for (const e of events) window.addEventListener(e, touch, { capture: true, passive: true });
    let ticks = 0;
    const timer = setInterval(() => {
      meter.tick({ playing: this.playing, visible: !document.hidden });
      if (++ticks % 12 === 0) this._sendActivity();
    }, 5000);
    this._offs.push(() => { clearInterval(timer); for (const e of events) window.removeEventListener(e, touch, { capture: true }); });
  }
  async _sendActivity() {
    if (!this.activity || this._finished) return;
    this.activity.tick({ playing: this.playing, visible: !document.hidden });
    const ms = this.activity.take();
    if (!ms) return;
    try { await post(`/api/replay/sessions/${this.session.id}/activity`, { active_ms: ms }); }
    catch (_) { this.activity.putBack(ms); }          // best effort: it goes with the next report
  }
  /** Cancelled orders, after the state is safe: a failure here must never hold back trades or the clock. */
  async _saveCancelled() {
    const pending = pendingCancelled(this.account, this.session);
    try {
      for (const chunk of chunkTrades(pending)) {
        await post(`/api/replay/sessions/${this.session.id}/orders`, { orders: chunk.map(p => p.row) });
        for (const p of chunk) p.order.saved = true;
      }
    } catch (_) { /* still unmarked, so the next save sends them again */ }
  }

  // ---------------------------------------------------------------- session persistence
  /** Debounced save: ~3 s after the account changes, and immediately on pause / exit / unload. */
  _scheduleSave() {
    if (!this.session || this.review || this._finished) return;
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => { this._saveT = 0; this._saveState(); }, 3000);
  }
  _stateBody(lastSeq = this._lastSeq) {
    const s = this.session, raw = this.T != null ? Math.round(this.T * 1000) : sessionClock(s);
    const clock = Math.min(s.range_end, Math.max(s.range_start, raw));   // never outside the session
    return { clock_time: clock, state: { account: this.account.toJSON(), v: 2, lastSeq, tf: this.tf } };
  }
  /** Uploads new round trips (idempotent by seq) then the clock + account. Failures toast and retry on the next save. */
  async _saveState() {
    if (!this.session || this.review || this._finished) return;
    if (this._moving) { this._scheduleSave(); return; }    // repositioning: the clock is not settled yet
    clearTimeout(this._saveT); this._saveT = 0;
    if (this._saving) { this._saveAgain = true; return; }
    this._saving = true;
    try {
      const pending = pendingTrades(this.account.roundTrips(), this._lastSeq);
      for (const chunk of chunkTrades(pending)) await post(`/api/replay/sessions/${this.session.id}/trades`, { trades: chunk });
      this._lastSeq = maxSeq(pending, this._lastSeq);
      await put(`/api/replay/sessions/${this.session.id}/state`, this._stateBody());
      this._failCount = 0;
      await this._saveCancelled();
    } catch (e) {
      this._saveFailed = true;
      toast('Could not save this session: ' + e.message + ' (it will be retried)', 'warn', 5000);
      if ((this._failCount = (this._failCount || 0) + 1) <= 20) {   // bounded retry: every 5 s while the save keeps failing
        clearTimeout(this._retryT);
        this._retryT = setTimeout(() => { this._retryT = 0; this._saveState(); }, 5000);
      }
    } finally {
      this._saving = false;
      if (this._saveAgain) { this._saveAgain = false; this._saveState(); }
    }
  }
  /** beforeunload: fire-and-forget saves that outlive the page (keepalive). */
  _saveUnload() {
    if (!this.session || this.review || this._finished || this._unloaded) return;
    this._unloaded = true;
    clearTimeout(this._saveT); this._saveT = 0;
    try {
      const pending = pendingTrades(this.account.roundTrips(), this._lastSeq);
      const hdr = { 'Content-Type': 'application/json', 'X-Requested-With': 'terminal' };
      const send = (path, method, body) => fetch(apiUrl(path), { method, headers: hdr, credentials: 'same-origin', keepalive: true, body: JSON.stringify(body) }).catch(() => { });
      for (const chunk of chunkTrades(pending)) send(`/api/replay/sessions/${this.session.id}/trades`, 'POST', { trades: chunk });
      send(`/api/replay/sessions/${this.session.id}/state`, 'PUT', this._stateBody(maxSeq(pending, this._lastSeq)));
      for (const chunk of chunkTrades(pendingCancelled(this.account, this.session))) send(`/api/replay/sessions/${this.session.id}/orders`, 'POST', { orders: chunk.map(p => p.row) });
      const ms = this.activity?.take();
      if (ms) send(`/api/replay/sessions/${this.session.id}/activity`, 'POST', { active_ms: ms });
    } catch (_) { /* nothing else to do while the page is going away */ }
  }

  // ---------------------------------------------------------------- data source
  get kind() {
    const s = this.tfSec;
    // No 'real1s': /api/history rejects tf=1s (ourTimeframe() in terminal-shapes.ts has no seconds
    // interval), so every finer-data request goes out as 1m rows and is expanded with the deterministic
    // 1-minute seed in buildEntries. Restore the Binance 1-second branch once the backend serves 1s.
    if (s >= 60 && s < 7 * 86400 && !(s < 60 && !isGlobal(this.ins))) return 'min';
    return 'bars';
  }
  chunkBars() {
    const s = this.tfSec, k = this.kind;
    if (k === 'real1s') return Math.max(1, Math.floor(5400 / s));
    if (k === 'min') { const day = isGlobal(this.ins) ? 1440 : this.ins.exch === 'MCX' ? 870 : 375; return Math.max(1, Math.floor(1500 / Math.min(s / 60, day))); }
    return 300;
  }
  srcLabel() {
    if (!this.started) return this.realtime ? 'Real time' : '';
    const src = this.pos >= 0 ? this.S.src[this.pos] : KIND_SRC[this.kind];
    return E.SRC_LABEL[src] + (src === E.SRC_REAL ? ' (Binance)' : '');
  }
  async fetchRows(from, to) {
    const kind = this.kind, raw = this.cell.chart.raw;
    if (kind === 'bars') return [];
    if ((kind === 'min' && this.tfSec === 60) || (kind === 'real1s' && this.tfSec === 1)) {   // chart bars are already the fine data
      const a = util.lowerBound(raw.time, from), b = util.lowerBound(raw.time, to), out = [];
      for (let i = a; i < b; i++) out.push([raw.time[i], raw.open[i], raw.high[i], raw.low[i], raw.close[i], raw.volume[i]]);
      return out;
    }
    const tf = kind === 'real1s' ? '1s' : '1m', end = Math.min(to, Math.floor(Date.now() / 1000) + 60) - 1;
    for (let attempt = 0; ; attempt++) {
      try { return (await get(`/api/history?key=${encodeURIComponent(this.ins.key)}&tf=${tf}&start=${from}&end=${end}`)).bars || []; }
      catch (e) {
        if (e.status === 429 && attempt < 4) { await new Promise(r => setTimeout(r, 1500 * (attempt + 1))); continue; }
        if (!this._warned) { this._warned = true; toast(`Finer ${tf} history not available (${e.message}); simulating inside ${tfShort(this.tf)} bars`, 'warn', 6000); }
        return [];
      }
    }
  }
  /** Load the next chunk of chart bars (aligned to bar boundaries) into the stream. */
  loadChunk() {
    if (this._loading) return this._loading;
    if (this.noMore || !this.started) return Promise.resolve();
    const gen = this.gen, feed = this.cell.feed;
    this._loading = Promise.resolve().then(async () => {
      try {
        if (gen !== this.gen) return;
        let raw = this.cell.chart.raw, k0 = util.lowerBound(raw.time, this.loadedTo);
        if (feed.windowed && raw.time.length - k0 <= this.chunkBars() + 60) {   // a session chart holds a window: extend it
          const more = feed.loadNewer();
          if (k0 >= raw.time.length) await more;                 // nothing left to play: wait for it
          if (gen !== this.gen) return;
          raw = this.cell.chart.raw; k0 = util.lowerBound(raw.time, this.loadedTo);
        }
        if (k0 >= raw.time.length) { if (!feed.windowed) this.noMore = true; return; }
        const k1 = Math.min(raw.time.length, k0 + this.chunkBars());
        const from = raw.time[k0], to = k1 < raw.time.length ? raw.time[k1] : raw.time[k1 - 1] + this.tfSec;
        this.renderBar();
        const rows = await this.fetchRows(from, to);
        if (gen !== this.gen) return;
        const R = this.cell.chart.raw, a = util.lowerBound(R.time, from), b = util.lowerBound(R.time, to);
        const X = E.buildEntries(R, a, b, this.tfSec, rows, this.kind === 'real1s' ? 'real1s' : 'min', { key: this.ins.key, tick: this.ins.tick || 0 });
        E.appendStream(this.S, X);
        this.loadedTo = to;
        if (b >= R.time.length && !feed.windowed) this.noMore = true;
      } finally { if (gen === this.gen) { this._loading = null; this.renderBar(); } }
    });
    return this._loading;
  }

  // ---------------------------------------------------------------- start / stepping
  curInterval() {
    if (this._ivOverride) return this._ivOverride;
    return E.resolveInterval(this.tfSec, KIND_SRC[this.kind], this.auto, this.interval);
  }
  /** The step advance() takes: longer or shorter candles than the chart's follow this market's candle grid. */
  _stepUnit() {
    const u = E.stepUnit(this.curInterval(), this.tfSec);
    return typeof u === 'object' ? { sec: u.sec, bucketOf: t => bucket(t, u.tf, this.ins.exch, this.cell.feed.tzoff) } : u;
  }
  async startAt(i, resumeT = null) {
    const ch = this.cell.chart;
    if (this.cell.feed.windowed && i >= ch.raw.time.length - 2) await this.cell.feed.loadNewer();
    if (this._destroyed) return;
    const raw = ch.raw;
    if (!raw.time.length) return;
    i = util.clamp(Math.round(i), resumeT == null ? 0 : -1, raw.time.length - 1);
    if (i >= raw.time.length - 1) return toast('Pick an earlier bar: the replay needs bars after its starting point', 'warn');
    this.pause();
    if (this.started && (this.book.pos.qty || this.book.working().length)) {            // time jumps: flatten first
      const px = this.price;
      for (const o of this.book.working()) this.book.cancel(o.id, 'replay restarted');
      if (this.book.pos.qty) { this.book.closePosition(px, this.T); toast(`Replay position closed at ${fmtPrice(px, this.dec)} before moving the starting point`, 'info', 5000); }
      this.drainEvents(true);
    }
    this.gen++; this._loading = null; this._warned = false;
    this.picking = false; this.realtime = false; this.started = true; this.atEnd = false;
    this.hidePick();
    this.T0 = i < 0 ? raw.time[0] - 1 : Math.min(raw.time[i] + this.tfSec, raw.time[i + 1]) - 1;
    this.streamStart = raw.time[i + 1]; this.loadedTo = this.streamStart;
    this.S = E.emptyStream(); this.pos = -1; this.noMore = false;
    ch.replayTrading = true;
    const span = ch.plotW / ch.view.spacing;
    ch.setReplay(i, null, this.T0);
    ch.view.end = i + Math.min(ch.settings.rightOffset, Math.max(8, Math.round(span * 0.3))); ch.follow = true; ch._rtShow?.();
    this.apply(); this.renderAll();
    await this.loadChunk();
    if (resumeT != null) {
      for (let guard = 0; guard < 200; guard++) {
        if (this._destroyed) return;
        const j = E.lastLE(this.S.t, resumeT);
        if (j >= 0 && (this.loadedTo > resumeT || this.noMore)) { this.pos = j; break; }
        if (this.noMore || this.S.t[0] > resumeT) break;
        const before = this.loadedTo;
        await this.loadChunk();
        if (before === this.loadedTo) { this.pos = j; break; }
      }
      this.book.last = null; this.apply();
    }
    this.renderAll();
  }
  /** One update: 'ok' | 'wait' (data loading) | 'end' (no more data: real time reached, or the session's range_end). */
  stepOnce() {
    if (!this.started) return 'end';
    if (this._pastSessionEnd()) return 'end';
    const raw = this.cell.chart.raw;
    const a = E.advance(this.S, this.pos, this._stepUnit(), raw, this.loadedTo);
    if (a.needMore && !this.noMore) { this.loadChunk(); return 'wait'; }
    if (a.pos < 0) return this._loading ? 'wait' : 'end';
    const S = this.S;
    // A coarse step can cross a target even across a weekend or a large chart interval.
    if (this._seekTarget != null && S.t[a.pos] >= this._seekTarget)
      a.pos = Math.max(this.pos + 1, util.lowerBound(S.t, this._seekTarget));
    if (this.session) {                                       // never step past the session end, even with a whole-bar step
      const lim = E.lastLE(S.t, this.session.range_end / 1000);
      if (lim <= this.pos) return 'end';
      if (a.pos > lim) a.pos = lim;
      const nT = S.t[a.pos];
      for (const x of this.tracks.values()) if (x.track.loadedTo <= nT && !x.track.noMore) { x.track.loadChunk(); return 'wait'; }
      const k0 = E.lastLE(raw.time, this.pos >= 0 ? S.t[this.pos] : this.T0), k1 = E.lastLE(raw.time, nT);
      if (k1 > k0) this._snap();                             // the account as the previous bar ended: a rewind point
    }
    // Highest equity: entry by entry while one symbol holds all the positions and orders, else at the step's end.
    const record = !!this.session && !this.review;
    const live = record ? [...this.account.books.values()].filter(b => b.pos.qty || b.working().length) : [];
    const solo = live.length === 1 ? live[0] : null;
    const feed = (b, e) => { b.onEntry(e); if (b === solo) this.account.mark({ [b.ins.key]: e.c }, e.t); };
    for (let j = this.pos + 1; j <= a.pos; j++) feed(this.book, { t: S.t[j], o: S.o[j], h: S.h[j], l: S.l[j], c: S.c[j] });
    this.pos = a.pos;
    if (this.session) {                                       // every other session symbol moves to the same moment
      const nT = S.t[a.pos];
      for (const x of this.tracks.values()) {
        const b = this.account.bookFor(x.ins);
        x.track.advanceTo(nT, e => feed(b, e));
        if (x.track.pos > 200000) x.track.trimBefore(nT - x.track.lookbackSec);
      }
      if (record) this.account.mark({ ...this._prices(), [this.ins.key]: S.c[a.pos] }, nT);
    }
    if (this._ff) this.T = S.t[this.pos]; else this.apply();
    if (this.session ? this._hasEvents() : this.book.events.length) this.drainEvents();
    if (this._pastSessionEnd()) return 'end';
    // prefetch ~20 s of playing ahead; trim old entries (keep the bar being formed)
    const per = a.pos - (this._lastPos ?? a.pos - 1); this._lastPos = a.pos;
    const low = Math.max(900, Math.min(200_000, per * (1000 / E.speedMs(this.speed)) * 20));   // long steps: a few hours each
    if (!this.noMore && S.t.length - this.pos < low) this.loadChunk();
    if (this.pos > 150000) {
      const k = E.lastLE(raw.time, S.t[this.pos]), cut = Math.max(0, util.lowerBound(S.t, raw.time[Math.max(0, k)]) - 1);
      if (cut > 0) { E.trimStream(S, cut); this.pos -= cut; this._lastPos -= cut; }
    }
    return 'ok';
  }
  async stepForward() {
    if (this._seeking || this._finishing || this._destroyed) return;
    if (!this.started) return toast('Select a starting bar first', 'info');
    this.pause();
    for (let k = 0; k < 40; k++) {
      const r = this.stepOnce();
      if (r === 'ok') return;
      if (r === 'end') return this.reachedEnd();
      await (this._loading || new Promise(res => setTimeout(res, 100)));
    }
  }
  play() {
    if (this._seeking || this._finishing || this._destroyed) return;
    if (!this.started) return toast('Select a starting bar first', 'info');
    if (this.atEnd) return this.reachedEnd();
    this.playing = true; this._t0 = performance.now(); this._n = 0; this._loop(); this.renderBar();
  }
  pause() { if (!this.playing) return; this.playing = false; clearTimeout(this._timer); this.renderBar(); this._scheduleSave(); }
  togglePlay() { this.playing ? this.pause() : this.play(); }
  _loop() {
    if (!this.playing) return;
    const ms = E.speedMs(this.speed), due = this._t0 + (this._n + 1) * ms;
    this._timer = setTimeout(() => {
      if (!this.playing) return;
      const r = this.stepOnce();
      if (r === 'end') { this.pause(); return this.reachedEnd(); }
      const now = performance.now();
      if (r === 'ok') this._n++;
      if (r === 'wait' || now - (this._t0 + this._n * ms) > 3 * ms) this._t0 = now - this._n * ms;   // loading / lag: re-anchor, no burst
      this._loop();
    }, Math.max(0, due - performance.now()));
  }
  reachedEnd() {
    this.atEnd = true; this.pause();
    if (this._pastSessionEnd()) {
      if (this.review) return toast('End of the session replay', 'info', 5000);
      toast('Session end reached: finishing the session…', 'info', 4000);
      return this.finish({ auto: true });
    }
    toast('Replay reached the latest available data. Use Jump to real time, or select another bar.', 'info', 5000);
  }
  setSpeed(x) { this.speed = x; lsSet('terminal.replay.speed', x); if (this.playing) { this._t0 = performance.now(); this._n = 0; clearTimeout(this._timer); this._loop(); } this.renderBar(); }
  setInterval(id) { if (id === 'auto') { this.auto = !this.auto; lsSet('terminal.replay.auto', this.auto ? '1' : '0'); } else { this.auto = false; this.interval = id; lsSet('terminal.replay.auto', '0'); lsSet('terminal.replay.interval', id); } this._lastPos = null; this.renderBar(); }

  // ---------------------------------------------------------------- chart view (no look-ahead: only entries <= T)
  apply() {
    const ch = this.cell.chart, raw = ch.raw;
    if (!this.started || !raw.time.length) return;
    const startCut = E.lastLE(raw.time, this.T0);
    const v = this.pos < 0 ? { cut: startCut, partial: null, T: this.T0 } : E.replayView(raw, this.S, this.pos, this.streamStart, startCut);
    this.T = v.T ?? this.T0;
    this._setCut(ch, v.cut, v.partial);
    const b = ch.bars; this.price = b.close.length ? b.close[b.close.length - 1] : null;
    const sync = this.app.ws?.sync || {};
    for (const c of this.app.cells) {
      if (c === this.cell || !c.chart.raw.time.length) continue;
      if (c.feed.windowed && this.T > c.chart.raw.time[Math.max(0, c.chart.raw.time.length - 20)]) c.feed.loadNewer();
      const tr = this.session && c.ins ? this.tracks.get(c.ins.key) : null;
      if (tr) {                                               // another session symbol: its own track, same clock
        const r = c.chart.raw, sec = tfSeconds(c.tf), T = this.T, k = E.lastLE(r.time, T);
        if (k < 0) { this._setCut(c.chart, -1, null); continue; }
        const end = Math.min(r.time[k] + sec, k + 1 < r.time.length ? r.time[k + 1] : Infinity);
        if (end <= T + 1) { this._setCut(c.chart, k, null); continue; }
        this._setCut(c.chart, k - 1, tr.track.partial(r.time[k], T)); continue;
      }
      if (!this.session && !(sync.time || sync.crosshair)) { if (c.chart.replayCut != null) c.chart.setReplay(null); continue; }
      const r = c.chart.raw, sec = tfSeconds(c.tf), T = this.T, k = E.lastLE(r.time, T);
      if (k < 0) { this._setCut(c.chart, -1, null); continue; }
      const end = Math.min(r.time[k] + sec, k + 1 < r.time.length ? r.time[k + 1] : Infinity);
      if (end <= T + 1) { this._setCut(c.chart, k, null); continue; }
      let part = null;
      if (c.ins?.key === this.ins.key) {
        if (sec >= this.tfSec) part = E.aggregateBars(b, r.time[k], T, r.time[k]);
        else if (r.time[k] >= this.streamStart && this.pos >= 0) { const i0 = util.lowerBound(this.S.t, r.time[k]); if (i0 <= this.pos) part = E.aggregate(this.S, i0, this.pos, r.time[k]); }
      }
      this._setCut(c.chart, k - 1, part);   // a different symbol: its current bar stays hidden until it closes
    }
    this.renderClock(); this.renderPanelSoon();
  }
  _setCut(ch, cut, partial) {
    // TradingView rule: new replay bars scroll the view only while the latest bar is visible at the right edge; once the
    // user drags / scrolls back in history the view stays put until they return to the edge or press scroll-to-latest
    const n0 = ch.replayCut != null ? ch.n : null, gap = n0 != null ? ch.rightGap : 0;
    ch.setReplay(cut, partial, this.T);
    if (n0 != null) ch.followNewBars(n0);
    ch.capRightGap(gap);
  }

  // ---------------------------------------------------------------- trading
  get dec() { return this.cell.chart.priceDec ?? util.decimalsFor(this.ins.tick || 0.05); }
  owns(cell) { return cell === this.cell; }
  money(v, signed = false) {
    if (v == null || !isFinite(v)) return '—';
    const s = Math.abs(v).toLocaleString(this.ccy === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (v < 0 ? '-' : signed && v > 0 ? '+' : '') + s + ' ' + this.ccy;
  }
  canTrade() {
    if (this._seeking || this._finishing || this._destroyed) return false;
    if (this.review) { toast('This is a replay of a finished session: trading is off. Re-attempt it from the results page to trade it again.', 'info', 5000); return false; }
    if (this.realtime) { toast('Replay is showing real time: select a bar to continue replay trading', 'info'); return false; }
    if (!this.started) { toast('Select a starting bar first', 'info'); return false; }
    if (this.price == null) return false;
    return true;
  }
  order(o) {
    if (!this.canTrade()) return null;
    this._snap();
    const x = this.book.place({ qty: this.qty, ...o }, this.price, this.T);
    if (x.status === 'REJECTED') toast('Replay order rejected: ' + x.reject_reason, 'error', 6000);
    else if (x.status === 'OPEN') toast(`Replay ${x.side === 'BUY' ? 'buy' : 'sell'} ${fmtQty(x.qty)} ${x.otype === 'LIMIT' ? 'limit' : 'stop'} @ ${fmtPrice(x.price ?? x.trigger, this.dec)} placed`, 'ok');
    this.drainEvents(); return x;
  }
  /** A Buy / Sell button: fills the order panel for review. Only its Place button trades. */
  market(side) { return this.ticket({ side }); }
  closePosition() { if (!this.canTrade()) return; this._snap(); this.book.closePosition(this.price, this.T); this.drainEvents(); }
  drainEvents(quiet = false) {
    const ev = this.session ? this.account.drainEvents() : this.book.events.splice(0);
    if (!quiet) for (const f of ev) {
      const name = (f.key ? this._display(f.key) : this.ins.display) + ' (replay)';
      if (f.event === 'breakeven') this.app.fillNotice({ breakeven: true, price: f.price, symbol: name });
      else this.app.fillNotice({ side: f.side, qty: f.qty, symbol: name, fill_price: f.price, bracket: f.bracket, otype: f.otype });
    }
    if (!this._ff) this._markEquity();                        // fast-forward: stepOnce records, this.price is stale
    this._scheduleSave();                                     // any account change (quick replay: no-op)
    this.syncOverlay(); this.renderPanel(true);
  }
  _overlayData(b) {
    if (this.review) return this._reviewOverlay(b);
    return { key: b.ins.key, pos: b.pos.qty ? { qty: b.pos.qty, avg: b.pos.avg, mult: b.k, fx: 1 } : null, orders: b.working().map(o => ({ ...o })),
      meta: { mult: b.k, fx: 1 }, fmtMoney: v => this.money(v, true) };
  }
  syncOverlay() {
    const tr = this.cell.trading;
    if (tr) { if (!this.started) tr.setReplayData(null); else tr.setReplayData(this._overlayData(this.book), this.actions()); }
    if (!this.session) return;
    for (const c of this.app.cells) {                         // other charts of the session show their symbol's book
      if (c === this.cell || !c.trading) continue;
      const x = c.ins ? this.tracks.get(c.ins.key) : null;
      const b = x ? this.account.get(x.ins.key) : c.ins?.key === this.ins.key ? this.book : null;
      if (!b || !this.started) { if (c.trading.mode === 'replay') c.trading.setReplayData(null); continue; }
      c.chart.replayTrading = true;
      c.trading.setReplayData(this._overlayData(b), this._actionsFor(b, () => (x ? x.track.price : this.price)));
    }
  }
  actions() { return this._actionsFor(this.book, () => this.price); }
  /** Chart overlay actions (drag TP/SL, cancel, close) for one book at its own replay price. */
  _actionsFor(b, px) {
    if (this.review) { const off = () => { }; return { closePosition: off, cancelOrder: off, modifyOrder: off, setBrackets: off, openAccount: () => this.setPanel('open') }; }
    const res = r => { if (r?.error) toast(r.error, 'error', 5000); this.drainEvents(); };
    return {
      closePosition: () => { if (!this.canTrade()) return; this._snap(); b.closePosition(px(), this.T); this.drainEvents(); },
      cancelOrder: (c, o) => { this._snap(); b.cancel(o.id, 'cancelled'); this.drainEvents(); },
      modifyOrder: (c, o, ch) => { this._snap(); res(b.modify(o.id, ch, px(), this.T)); },
      setBrackets: (c, ch) => { this._snap(); res(b.setBrackets(ch, px(), this.T)); },
      openAccount: () => this.setPanel('open'),
    };
  }
  /** "+" menu / chart menu items at a price (main.js tradeMenuItems routes here while replay owns the chart). */
  menuItems(price) {
    if (this.review) return [{ label: 'Replay of a finished session: trading is off', icon: 'trade', disabled: true }];
    if (!this.started || this.price == null) return [{ label: 'Replay trading: select a starting bar first', icon: 'trade', disabled: true }];
    const tick = this.ins.tick || 0.05, px = roundTick(price, tick), P = fmtPrice(px, this.dec);
    const mk = side => { const t = orderTypeAt(side, px, this.price); return { label: `${side === 'BUY' ? 'Buy' : 'Sell'} ${this.ins.display} @ ${P} ${t.toLowerCase()}… (replay)`, icon: 'trade', action: () => this.ticket({ side, price: px }) }; };
    return [mk('SELL'), mk('BUY'), { label: 'Create new replay order…', icon: 'trade', action: () => this.ticket({ side: 'BUY', price: px }) }];
  }
  async ticket(pre = {}) {
    if (!this.canTrade()) return;
    if (this.ticketUI) return this.ticketUI.fill(pre);
    const dec = this.dec, px = pre.price ?? this.price;
    const riskPct = this.session ? Number(this.session.risk?.defaultRiskPct) : NaN;
    const withRisk = Number.isFinite(riskPct);                 // session mode: size the quantity from the risk %
    const el = document.createElement('div'); el.className = 'rt-ticket';
    el.innerHTML = `<div class="rt-sides"><button type="button" class="rt-side sell" data-s="SELL">Sell</button><button type="button" class="rt-side buy" data-s="BUY">Buy</button></div>
      <label class="field"><span>Order type</span><select class="select" name="otype"><option value="MARKET">Market</option><option value="LIMIT">Limit</option><option value="SL-M">Stop</option><option value="SL">Stop limit</option></select></label>
      <label class="field"><span>Quantity</span><input class="input" name="qty" type="number" step="any" min="0" value="${this.qty}"></label>
      ${withRisk ? `<label class="field"><span>Risk %</span><input class="input" name="risk" type="number" step="any" min="0" value="${riskPct}" title="Quantity = balance × risk% ÷ distance to the stop (needs a stop price)"></label>` : ''}
      <label class="field rt-f-stop"><span>Stop price</span><input class="input" name="trigger" type="number" step="any" value="${px.toFixed(dec)}"></label>
      <label class="field rt-f-lim"><span>Limit price</span><input class="input" name="price" type="number" step="any" value="${px.toFixed(dec)}"></label>
      <label class="field"><span><input type="checkbox" name="tpOn"> Take profit</span><input class="input" name="tp" type="number" step="any" placeholder="price"></label>
      <label class="field"><span><input type="checkbox" name="slOn"> Stop loss</span><input class="input" name="sl" type="number" step="any" placeholder="price"></label>
      <p class="muted" style="font-size:12px;margin:4px 0 0">Replay price ${fmtPrice(this.price, dec)} · fills come from the replayed price path, not the live market.</p>`;
    let side = pre.side || 'BUY';
    const f = n => el.querySelector(`[name="${n}"]`);
    const sync = () => {
      el.querySelectorAll('.rt-side').forEach(b => b.classList.toggle('on', b.dataset.s === side));
      const t = f('otype').value; el.querySelector('.rt-f-stop').style.display = t === 'SL' || t === 'SL-M' ? '' : 'none'; el.querySelector('.rt-f-lim').style.display = t === 'LIMIT' || t === 'SL' ? '' : 'none';
    };
    /** Session risk %: qty = balance × risk% ÷ |entry - stop|, floored to the instrument step. */
    const sizeFromRisk = () => {
      if (!withRisk) return;
      const risk = +f('risk').value, slv = f('sl').value;
      if (!(risk > 0) || !f('slOn').checked || !(slv > 0)) return;
      const t = f('otype').value;
      const entry = t === 'MARKET' ? this.price : t === 'SL-M' ? +f('trigger').value : +f('price').value;
      if (!(entry > 0)) return;
      const q = this.session ? this.account.sizeForRisk(this.ins.key, risk, entry, +slv) : this.book.sizeForRisk(this.book.summary(this.price).balance, risk, entry, +slv);
      if (q > 0) f('qty').value = q;
    };
    if (pre.price != null) f('otype').value = orderTypeAt(side, px, this.price) === 'STOP' ? 'SL-M' : 'LIMIT';
    el.onclick = e => { const b = e.target.closest('.rt-side'); if (b) { side = b.dataset.s; sync(); } };
    el.onchange = sync;
    el.oninput = e => {
      if (e.target.name === 'tp') f('tpOn').checked = !!e.target.value;
      if (e.target.name === 'sl') f('slOn').checked = !!e.target.value;
      if (['risk', 'sl', 'price', 'trigger'].includes(e.target.name)) sizeFromRisk();
    };
    // A suggested stop and target, unless this order closes the open position.
    const open = this.book.pos.qty;
    if (!open || (open > 0) === (side === 'BUY')) {
      const tick = this.ins.tick || 0.05, entry = pre.price ?? this.price, dist = defaultStopDistance(this.cell.chart.bars, tick);
      f('sl').value = levelFor(side, 'sl', entry, dist, tick).toFixed(dec); f('slOn').checked = true;
      f('tp').value = levelFor(side, 'tp', entry, dist * 2, tick).toFixed(dec); f('tpOn').checked = true;
    }
    sync();
    const v = await modal({ title: `Replay order · ${this.ins.display}`, body: el, buttons: [{ label: 'Cancel', value: null }, { label: 'Place order', primary: true, value: 1 }] });
    if (!v) return;
    sizeFromRisk();
    const otype = f('otype').value, qty = +f('qty').value;
    if (qty > 0) { this.qty = qty; if (!this.session) lsSet('terminal.replay.qty.' + this.ins.key, qty); }
    this.order({ side, otype, qty, price: otype === 'LIMIT' || otype === 'SL' ? +f('price').value : null, trigger: otype === 'SL' || otype === 'SL-M' ? +f('trigger').value : null,
      tp: f('tpOn').checked && +f('tp').value ? +f('tp').value : null, sl: f('slOn').checked && +f('sl').value ? +f('sl').value : null });
    this.renderPanel(true);
  }

  // ---------------------------------------------------------------- start points
  async pickBar() { this.pause(); this.picking = true; this.bindPick(); toast('Click a bar on the chart to start the replay from there', 'info'); this.renderBar(); }
  async ensureHistory(t) {
    const c = this.cell, times = c.chart.raw.time;
    if (c.feed.anchored && times.length && (t < times[0] || t > times[times.length - 1])) {   // far from the loaded window: load there
      this.started = false; this._anchorT = t; this._switching = true;
      try { await c.setSymbol(c.ins, c.tf); } finally { this._switching = false; this._anchorT = null; }
    }
    for (let k = 0; k < 25 && c.chart.raw.time[0] > t && !c.feed.noMore; k++) { if (!(await c.feed.loadMore())) { if (c.feed.noMore) break; await new Promise(r => setTimeout(r, 1500)); } }
    return c.chart.raw.time[0] <= t;
  }
  async pickDate() {
    const el = document.createElement('div');
    const d0 = util.isoDate(Date.now() / 1000 - 30 * 86400);
    el.innerHTML = `<label class="field"><span>Date</span><input class="input" type="date" name="d" value="${d0}"></label><label class="field"><span>Time (${esc(util.getTimezone())})</span><input class="input" type="time" name="t" value="${isGlobal(this.ins) ? '00:00' : '09:15'}"></label>
      <p class="muted" style="font-size:12px">The replay starts after the bar at this date and time.</p>`;
    const v = await modal({ title: 'Select date', body: el, buttons: [{ label: 'Cancel', value: null }, { label: 'Go to date', primary: true, value: 1 }] });
    if (!v) return;
    const dd = el.querySelector('[name=d]').value, tt = el.querySelector('[name=t]').value || '00:00';
    const t = util.zonedEpoch(dd, tt);
    if (!isFinite(t)) return toast('Date not understood', 'warn');
    if (!(await this.ensureHistory(t))) return toast('That date is before the first available bar', 'warn');
    const raw = this.cell.chart.raw, i = E.lastLE(raw.time, t);
    if (i < 0 || i >= raw.time.length - 1) return toast('That date is outside the available history', 'warn');
    return this.startAt(i);
  }
  async pickFirst() {
    const c = this.cell; toast('Loading the earliest history…', 'info', 2500);
    for (let k = 0; k < 40 && !c.feed.noMore; k++) { const n = await c.feed.loadMore(); if (!n && !c.feed.noMore) await new Promise(r => setTimeout(r, 1500)); }
    return this.startAt(0);
  }
  pickRandom() { const n = this.cell.chart.raw.time.length; if (n < 3) return; return this.startAt(Math.floor(n * 0.15 + Math.random() * n * 0.75)); }

  // ---------------------------------------------------------------- saved replays
  saveData() { return { v: 2, key: this.ins.key, tf: this.tf, t: this.T, interval: this.interval, auto: this.auto, speed: this.speed, qty: this.qty, book: this.book.toJSON() }; }
  async save() {
    if (this.session) return;      // backtesting sessions persist through PUT .../state, never /api/docs/replay
    const name = `${this.ins.display} ${tfShort(this.tf)} replay · ${util.fmtDate(this.T)} ${util.fmtTime(this.T, true)}`;
    try {
      if (this.savedId) await put('/api/docs/replay/' + this.savedId, { name, data: this.saveData() });
      else this.savedId = (await post('/api/docs/replay', { name, data: this.saveData() })).id;
      toast('Replay saved: continue it from Select bar → Saved replays', 'ok');
    } catch (e) { toast('Saving the replay failed: ' + e.message, 'error'); }
  }
  async resume(id) {
    let d; try { d = await get('/api/docs/replay/' + id); } catch (e) { return toast(e.message, 'error'); }
    const x = d.data || {};
    if (x.t == null) return toast('This saved replay has no position in time', 'warn');
    if (x.key && (x.key !== this.ins.key || x.tf !== this.tf)) {
      this._switching = true;
      try { await this.app._applySymbol(this.cell, x.key, x.tf || this.tf); } finally { this._switching = false; }
      this.ins = this.cell.ins; this.tf = this.cell.tf; this.tfSec = tfSeconds(this.tf); this.ccy = quoteCcy(this.ins);
      this.book = new ReplayBook({ ins: this.ins, ccy: this.ccy, product: this.app.tradeProduct(this.ins) });
    }
    if (!(await this.ensureHistory(x.t))) return toast('The saved replay point is outside the available history', 'warn');
    this.started = false;                                         // no flatten: the saved account comes back as it was
    if (x.book) this.book.load(x.book); else this.book.reset();
    if (x.speed) this.speed = x.speed; if (x.interval) this.interval = x.interval; if (x.auto != null) this.auto = x.auto; if (x.qty) this.qty = x.qty;
    this.savedId = id;
    const raw = this.cell.chart.raw, k = E.lastLE(raw.time, x.t);
    await this.startAt(k - 1, x.t);
    toast('Saved replay restored', 'ok');
  }

  // ---------------------------------------------------------------- symbol / interval changes
  onSymbol(c) {
    if (c !== this.cell || this._switching) { if (this.started) { if (this.session) this._syncTracks().then(() => { this.apply(); this.syncOverlay(); }); else this.apply(); } return; }
    if (this.session && c.ins && c.ins.key !== this.ins.key && this.session.symbols.includes(c.ins.key)) {   // picked another session symbol
      const T = this.T; this.ins = c.ins; this.tf = c.tf; this.tfSec = tfSeconds(c.tf); this.qty = this._defaultQty();
      this._reposition(T); return;
    }
    if (c.ins?.key === this.ins.key && this.started) {                // interval changed: continue from the same moment
      const T = this.T; this.tf = c.tf; this.tfSec = tfSeconds(c.tf); this._lastPos = null; this._scheduleSave();
      this.started = false;
      this.ensureHistory(T).then(() => { const raw = c.chart.raw, k = E.lastLE(raw.time, T); if (k < 1) return toast('Replay: that moment is not in this interval\'s history', 'warn'); this.startAt(k - 1, T); });
      return;
    }
    toast(this.session ? `Backtesting session closed: ${c.ins?.display || 'that symbol'} is not in this session (progress is saved)` : 'Bar replay ended: the symbol changed', 'info', 6000); this.destroy();
  }

  /** Session symbol dropdown: the active chart switches symbol at the same moment. Every symbol has its own book, so
   *  open positions and working orders stay where they are (and keep filling on that symbol's own prices). */
  async switchSymbol(key) {
    if (!this.session || !key || key === this.ins.key) return this.renderPanel(true);
    const T = this.T;
    this.pause(); this.started = false; this._switching = true;
    try { await this.app._applySymbol(this.cell, key, this.tf); } finally { this._switching = false; }
    if (this.cell.ins?.key === key) { this.ins = this.cell.ins; this.tf = this.cell.tf; this.tfSec = tfSeconds(this.tf); this.qty = this._defaultQty(); }
    if (T != null) await this._reposition(T); else this.renderAll();
  }
  _defaultQty() {
    const i = this.ins;
    return +lsGet('terminal.replay.qty.' + i.key, 0) || this.app.tradeQty(i) || (i.exch === 'BINANCE' ? 0.01 : isGlobal(i) ? 1 : qtyStep(i));
  }

  // ---------------------------------------------------------------- review of a finished session
  /** Overlay data for one symbol at the replay clock: the position open then (read-only). */
  _reviewOverlay(b) {
    const key = b.ins.key, T = this.T ?? -Infinity, open = openTradeAt(this.reviewTrades, key, T);
    return { key, pos: open ? { qty: open.qty, avg: open.avg, mult: b.k, fx: 1 } : null, orders: [],
      meta: { mult: b.k, fx: 1 }, fmtMoney: v => this.money(v, true), readonly: true };
  }
  async gotoNextTrade() {
    if (!this.started) return;
    const t = nextEventTime(this.reviewTimes, this.T);
    if (t == null) return toast(this.reviewTimes.length ? 'No more trades after this point' : 'This session has no trades', 'info');
    if (t >= this.session.range_end / 1000) return toast('No more trades after this point', 'info');
    // A finished session is read-only: nothing fills on the way, so jump straight there like Previous trade
    // does, instead of stepping every candle in between (a month of one-minute candles takes minutes).
    await this._reposition(t);
    this.syncOverlay();
  }
  async gotoPrevTrade() {
    if (!this.started) return;
    const t = prevEventTime(this.reviewTimes, this.T);
    if (t == null) return toast('No earlier trades', 'info');
    await this._reposition(t);
    this.syncOverlay();
  }
  _renderReviewPanel() {
    if (this.panel.contains(document.activeElement) && document.activeElement.tagName === 'SELECT') return;   // keep an open dropdown
    const el = this.panel, T = this.T ?? -Infinity, col = v => v > 0 ? 'up' : v < 0 ? 'down' : '';
    const sum = reviewSummary(this.reviewTrades, T, this.session.starting_balance);
    const opens = this.session.symbols.map(k => [k, openTradeAt(this.reviewTrades, k, T)]).filter(([, o]) => o);
    const unr = opens.reduce((s, [k, o]) => { const px = this._priceOf(k), b = this.account.get(k); return px == null ? s : s + (px - o.avg) * o.qty * (b?.k || 1); }, 0);
    const tm = t => `${util.fmtDate(t)} ${util.fmtTime(t, true)}`;
    const P = (v, key) => v == null ? '' : fmtPrice(v, key === this.ins.key ? this.dec : util.decimalsFor(this.account.get(key)?.ins.tick || 0.05));
    const head = `<div class="rt-head${this.statsHidden ? ' stats-hidden' : ''}">
        <button class="rt-title" data-a="toggle" title="${this.panelOpen ? 'Minimise' : 'Expand'}">Reviewing ${esc(this.session.name)} <span class="rt-chev${this.panelOpen ? ' open' : ''}">${IC.chev}</span></button>
        ${this.session.symbols.length > 1 ? `<label class="rt-qty" title="Session symbol (the active chart follows it)">Symbol <select class="select" data-a="sym">${this.session.symbols.map(k => `<option value="${esc(k)}" ${k === this.ins.key ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></label>` : ''}
        <span class="rt-bal" title="Balance at this point of the replay">${esc(this.money(sum.balance))}</span>
        <span class="rt-kv rt-unr"><small>Unrealized PnL</small><b class="${col(unr)}">${esc(this.money(unr, true))}</b></span>
        <span class="rt-kv"><small>Realized PnL</small><b class="${col(sum.realized)}">${esc(this.money(sum.realized, true))}</b></span>
        <span class="rt-kv"><small>Equity</small><b>${esc(this.money(sum.balance + unr))}</b></span>
        <span class="rt-kv"><small>Trades closed</small><b>${sum.closed} of ${sum.total}</b></span>
        <span style="flex:1"></span>
        <button class="btn sm" data-a="rv-prev" title="Previous trade entry or exit">Previous trade</button><button class="btn sm" data-a="rv-next" title="Next trade entry or exit">Next trade</button>
        <span class="rt-win">${this._statsButton()}${this.panelState === 'min' ? `<button data-a="pmin" title="Restore panel">${IC.pup}</button>` : `<button data-a="pmin" title="Minimise panel">${IC.pmin}</button>`}${this.panelState === 'max' ? `<button data-a="pmax" title="Restore panel size">${IC.prestore}</button>` : `<button data-a="pmax" title="Maximise panel">${IC.pmax}</button>`}<button data-a="phide" title="Hide panel (bring it back with the panel button on the replay toolbar)">${IC.pclose}</button></span>
      </div>`;
    let body = '';
    if (this.panelOpen) {
      const rows = closedBy(this.reviewTrades, T);
      const openRows = opens.map(([k, o]) => { const px = this._priceOf(k), u = px == null ? null : (px - o.avg) * o.qty * (this.account.get(k)?.k || 1);
        return `<tr><td>Open since ${tm(o.trade.entry_time / 1000)}</td><td>${esc(this._display(k))}</td><td class="${o.qty > 0 ? 'buy' : 'sell'}">${o.qty > 0 ? 'Long' : 'Short'}</td><td>${fmtQty(Math.abs(o.qty))}</td><td>${P(o.avg, k)}</td><td>${P(px, k)}</td><td class="${col(u)}">${u == null ? '—' : esc(this.money(u, true))}</td><td>open</td></tr>`; });
      const closedRows = rows.map(t => `<tr><td>${tm(t.exit_time / 1000)}</td><td>${esc(this._display(t.symbol_key))}</td><td class="${t.side === 'LONG' ? 'buy' : 'sell'}">${t.side === 'LONG' ? 'Long' : 'Short'}</td><td>${fmtQty(Number(t.qty))}</td><td>${P(Number(t.entry_price), t.symbol_key)}</td><td>${P(Number(t.exit_price), t.symbol_key)}</td><td class="${col(Number(t.net))}">${esc(this.money(Number(t.net), true))}</td><td>${esc(t.exit_reason || '')}</td></tr>`);
      body = openRows.length || closedRows.length
        ? `<div class="rt-body"><table class="rt-t"><thead><tr><th>Closed (replay time)</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Entry</th><th>Exit / last</th><th>Net PnL</th><th>Reason</th></tr></thead><tbody>${openRows.join('')}${closedRows.join('')}</tbody></table></div>`
        : `<div class="rt-body"><div class="rt-none">${this.reviewTrades.length ? 'No trades yet at this point: press play or Next trade' : 'This session has no trades'}</div></div>`;
    }
    el.innerHTML = head + body;
    el.classList.toggle('collapsed', this.panelState === 'min'); el.classList.toggle('max', this.panelState === 'max'); el.classList.toggle('hidden', this.panelState === 'hidden');
  }

  // ---------------------------------------------------------------- session: tracks, snapshots, rewind, go-to
  _snap() { if (this.session && !this.review && this.started && this.T != null) this.snaps.push(this.T, this.account.toJSON()); }
  /** Equity and its highest, saved with the session account. Not in review, nor while the clock is moving. */
  _markEquity() { if (this.session && !this.review && this.started && !this._moving && this.price != null) this.account.mark(this._prices(), this.T); }
  _hasEvents() { for (const b of this.account.books.values()) if (b.events.length) return true; return false; }
  _display(key) { return key === this.ins.key ? this.ins.display : this.tracks?.get(key)?.ins.display || this.account?.get(key)?.ins.display || key.split(':').pop(); }
  _prices() { const p = { [this.ins.key]: this.price }; for (const [k, x] of this.tracks || []) p[k] = x.track.price; return p; }
  _priceOf(key) { return key === this.ins.key ? this.price : this.tracks.get(key)?.track.price ?? null; }
  async _insFor(key) {
    const c = this.app.cells.find(x => x.ins?.key === key); if (c) return c.ins;
    const b = this.account.get(key); if (b?.ins?.tick) return b.ins;
    try { return await get('/api/instruments/get?key=' + encodeURIComponent(key)); } catch (e) { toast(`Could not load ${key}: ${e.message}`, 'warn'); return null; }
  }
  async _rows(key, tf, from, to) {
    const end = Math.min(to, Math.floor(Date.now() / 1000) + 60) - 1;
    for (let attempt = 0; ; attempt++) {
      try { return (await get(`/api/history?key=${encodeURIComponent(key)}&tf=${tf}&start=${from}&end=${end}`)).bars || []; }
      catch (e) { if (e.status === 429 && attempt < 4) { await new Promise(r => setTimeout(r, 1500 * (attempt + 1))); continue; } return []; }
    }
  }
  /** How far before T a track loads: the longest bar any chart shows of that symbol (1 day .. 7 days). */
  _lookback(key) {
    let s = 86400;
    for (const c of this.app.cells) if (c.ins?.key === key) s = Math.max(s, tfSeconds(c.tf));
    return Math.min(s, 7 * 86400);
  }
  async _ensureCellHistory(c, t) {
    for (let k = 0; k < 25 && c.chart.raw.time.length && c.chart.raw.time[0] > t && !c.feed.noMore; k++) { if (!(await c.feed.loadMore())) { if (c.feed.noMore) break; await new Promise(r => setTimeout(r, 1500)); } }
  }
  /** One track per session symbol other than the active one, all positioned at T (no fills on the way). */
  async _syncTracks() {
    if (!this.session || this.T == null) return;
    const T = this.T, endAt = this.session.range_end / 1000;
    const keys = this.session.symbols.filter(k => k !== this.ins.key);
    for (const k of [...this.tracks.keys()]) if (!keys.includes(k)) this.tracks.delete(k);
    await Promise.all(keys.map(async key => {
      let x = this.tracks.get(key);
      if (!x) {
        const ins = await this._insFor(key); if (!ins) return;
        const track = new SymbolTrack({ key, tick: ins.tick || 0,
          fetchRows: (k, f, t) => this._rows(k, '1m', f, t),
          fetchBars: async (k, f, t) => { for (const [tf, sec] of [['1H', 3600], ['1D', 86400]]) { const r = await this._rows(k, tf, f, t); if (r.length) return { tfSec: sec, rows: r }; } return null; } });
        x = { ins, track }; this.tracks.set(key, x); this.account.bookFor(ins);
      }
      x.track.lookbackSec = this._lookback(key);
      await x.track.seek(T, endAt);
    }));
    for (const b of this.account.books.values()) b.last = null;   // no limit/stop crossing is inferred across the jump
    await Promise.all(this.app.cells.filter(c => c !== this.cell && c.ins).map(c => this._ensureCellHistory(c, T)));
  }
  /** Re-seat the active stream and every track at T without flattening anything (rewind, go-to, symbol / chart switch). */
  async _reposition(T) {
    this.pause(); this._moving = true;
    try {
      await this.ensureHistory(T);
      if (this._destroyed) return;
      const raw = this.cell.chart.raw, k = E.lastLE(raw.time, T);
      if (k < 0) { toast('That moment is not in this chart\'s history', 'warn', 5000); return; }
      this.started = false;
      await this.startAt(k - 1, T);
      if (this._destroyed) return;
      await this._syncTracks();
    } finally { this._moving = false; }
    this.apply(); this.renderAll();
  }
  /** Clicking another chart of a session symbol makes it the active one, at the same moment. */
  onActive(c) {
    if (!this.started || !c || c === this.cell || !c.ins || !this.session.symbols.includes(c.ins.key)) return;
    const T = this.T;
    this.hidePick(); this._pickOff?.();
    this.cell = c; this.ins = c.ins; this.tf = c.tf; this.tfSec = tfSeconds(c.tf); this.qty = this._defaultQty();
    this.bindPick(); this.picking = false;
    this._reposition(T);
  }
  rewindBar() {
    if (this._seeking || this._finishing || this._destroyed) return;
    if (!this.session || !this.started) return;
    if (this.review) return this.gotoPrevTrade();
    const t = rewindTarget(this.cell.chart.raw.time, this.T);
    if (t == null) return toast('Nothing to rewind to', 'info');
    return this._navigate(() => this.rewindTo(t));
  }
  /** Back to the newest rewind point at or before `target`: the account as it was then; later trades are voided. */
  async rewindTo(target) {
    if (!this.session) return;
    if (this.session.mode === 'prop') return toast('Rewind is not allowed in prop firm challenges', 'warn');
    const snap = this.snaps.at(target);
    if (!snap) return toast(this.snaps.oldest != null ? `Rewind only goes back to ${util.fmtDate(this.snaps.oldest)} ${util.fmtTime(this.snaps.oldest, true)} in this visit` : 'Nothing to rewind to', 'info', 5000);
    // Check the chart before voiding trades. A checkpoint can outlive the loaded window.
    const times = this.cell.chart.raw.time;
    if (!times.length || snap.T < times[0] || snap.T >= times[times.length - 1] + this.tfSec)
      return toast('This checkpoint is outside the loaded chart history', 'warn');
    this.pause();
    while (this._saving) await new Promise(resolve => setTimeout(resolve, 25));
    if (this._destroyed) return;
    await this._saveState();
    if (this._destroyed || this._failCount) return;
    try { await post(`/api/replay/sessions/${this.session.id}/rewind`, { to: Math.round(snap.T * 1000) }); }
    catch (e) { return toast('Could not rewind: ' + e.message, 'warn', 6000); }
    if (this._destroyed) return;
    this.account.load(snap.data);
    resendCancelled(this.account, snap.T);
    this.snaps.truncateAfter(snap.T);
    this.renderPanel(true); this.syncOverlay();               // show the restored account while the data reloads
    this._lastSeq = Math.min(this._lastSeq, maxSeq(this.account.roundTrips(), 0));   // trips re-made after this point re-upload
    await this._reposition(snap.T);
    if (this._destroyed || !this.started) return;
    this.drainEvents(true);
    const advance = target > this.T && target > snap.T;
    if (advance) await this.fastForward(T => T >= target, 'the selected time', target);
    // The rewind endpoint changes the clock and voids trades. Persist the matching book before unlocking navigation.
    await this._saveState();
    if (!advance && !this._failCount) toast(`Rewound to ${this.clockText()}`, 'info');
  }
  _tracksLoading() { const l = [...(this.tracks?.values() || [])].map(x => x.track._loading).filter(Boolean); return l.length ? Promise.all(l) : null; }
  async _navigate(action) {
    if (this._seeking || this._finishing || this._destroyed || !this.started) return;
    this.pause(); this._seeking = true; this.renderBar();
    try { await action(); }
    catch (e) { if (!this._destroyed) toast('Could not navigate replay: ' + e.message, 'warn'); }
    finally { this._seeking = false; if (!this._destroyed) this.renderBar(); }
  }
  /** Process every fill on the way. A missing target must never auto-finish a session. */
  async fastForward(done, label, target = null) {
    if (!this.started || this._destroyed) return;
    if (target != null && target > this.session.range_end / 1000) return toast('No ' + label + ' within this session', 'info');
    const gen = this.gen;
    this.pause(); this._ff = true; this._seekTarget = target;
    this._ivOverride = target == null ? 'tick' : '1m';
    toast(`Fast-forwarding to ${label}…`, 'info', 2000);
    let stalled = 0, n = 0;
    try {
      while (gen === this.gen && !done(this.T)) {
        const before = this.loadedTo;
        const r = this.stepOnce();
        if (r === 'end') break;
        if (r === 'wait') {
          const tracks = [...this.tracks.values()].map(({ track }) => [track, track.loadedTo]);
          await (this._loading || this._tracksLoading());
          if (this.loadedTo !== before || tracks.some(([track, to]) => track.loadedTo !== to)) stalled = 0;
          else if (++stalled >= 4) break;
          continue;
        }
        stalled = 0;
        if (++n % 4000 === 0) await new Promise(res => setTimeout(res, 0));
      }
    } finally {
      this._ff = false; this._ivOverride = null; this._seekTarget = null; this._lastPos = null;
      if (gen === this.gen) {
        this.apply(); this.drainEvents(); this.renderAll();
        for (const c of this.app.cells) if (c.chart.replayCut != null) c.chart.scrollToEnd();
      }
    }
    if (gen !== this.gen) return;
    if (!done(this.T)) return toast(`Could not reach ${label} in available data. Stopped at ${this.clockText()}`, 'warn');
    if (target != null && this.T > target)
      return toast(`No data at the requested time. Moved to the next available update at ${this.clockText()}`, 'info');
    toast(`${label} · ${this.clockText()}`, 'info');
  }
  gotoMenu(anchor) {
    this.pause();
    anchor = this.bar?.querySelector('[data-a="goto"]') || anchor;
    const openMenu = items => menu(anchor, items.map(item => item.action
      ? { ...item, action: () => this._navigate(item.action) } : item));
    if (this.review) {
      const el = openMenu([{ head: 'Go to' },
        { label: 'Next trade entry or exit', icon: IC.step, action: () => this.gotoNextTrade() },
        { label: 'Previous trade entry or exit', icon: IC.rewind, action: () => this.gotoPrevTrade() },
        { label: 'Date…', icon: IC.date, action: () => this.gotoDate() }]);
      return this._up(el, anchor);
    }
    const open = [...this.account.books.values()].some(b => b.pos.qty);
    const items = [{ head: 'Go to' },
      { label: 'Next session open', icon: IC.step, action: () => this.gotoSessionOpen() },
      { label: 'Next day open', icon: IC.step, action: () => this.gotoSessionOpen({ day: true }) },
      { label: 'Custom…', icon: IC.date, action: () => this.customJumps() },
      { label: 'Next trade close', disabled: !open, key: open ? '' : 'No open trade', title: open ? '' : 'No open trade', icon: IC.step, action: () => this.gotoTradeClose() },
      { label: 'Next high-impact news', icon: IC.date, action: () => this.gotoNews() },
      { label: 'Date…', icon: IC.date, action: () => this.gotoDate() }];
    const el = openMenu(items); this._up(el, anchor);
  }
  async customJumps() {
    const current = this.jumpSchedule || { day: true, london: '07:00', newYork: '13:30' };
    const body = document.createElement('div');
    body.innerHTML = `<p>Next session open jumps to the earliest selected time. Times are in UTC.</p>
      <label><input type="checkbox" name="day" ${current.day ? 'checked' : ''}> Next day open</label>
      ${[['london', 'London', '07:00'], ['newYork', 'New York', '13:30']].map(([id, name, fallback]) =>
        `<div class="rb-jump"><label><input type="checkbox" name="${id}" ${current[id] ? 'checked' : ''}> ${name}</label>
        <input class="input" type="time" aria-label="${name} UTC" value="${current[id] || fallback}" required></div>`).join('')}
      <p role="alert"></p>`;
    const read = () => {
      const schedule = { day: body.querySelector('[name=day]').checked };
      for (const row of body.querySelectorAll('.rb-jump')) {
        const check = row.querySelector('[type=checkbox]'), time = row.querySelector('[type=time]');
        if (!check.checked) continue;
        if (!time.reportValidity()) return null;
        schedule[check.name] = time.value;
      }
      if (Object.values(schedule).some(Boolean)) return schedule;
      body.querySelector('[role=alert]').textContent = 'Select at least one open.';
      return null;
    };
    const schedule = await modal({ title: 'Custom session jumps', body, buttons: [
      { label: 'Cancel', value: null }, { label: 'Reset to defaults', value: 'reset' },
      { label: 'Next', primary: true, validate: read, value: read },
    ] });
    if (!schedule || this._destroyed) return;
    this.jumpSchedule = schedule === 'reset' ? null : schedule;
    if (this.jumpSchedule) return this.gotoSessionOpen();
  }
  gotoSessionOpen(schedule = this.jumpSchedule) {
    const nx = nextSessionOpen(this.T, this.ins.key, schedule);
    if (!nx) return toast('No session open found', 'info');
    return this.fastForward(T => T >= nx.t, nx.label, nx.t);
  }
  gotoTradeClose() {
    const open = [...this.account.books.values()].filter(b => b.pos.qty).map(b => [b, b.roundTrips.length]);
    if (!open.length) return toast('No open trade', 'info');
    if (!open.some(([b]) => b.working().some(o => o.side === (b.pos.qty > 0 ? 'SELL' : 'BUY'))))
      return toast('No exit order for an open trade. Set a stop or target first.', 'info');
    return this.fastForward(() => open.some(([b, n]) => b.roundTrips.length > n), 'the next trade close');
  }
  async gotoNews() {
    const cur = newsCurrencies(this.session.symbols).join(',');
    const end = this.session.range_end;
    for (let from = Math.floor(this.T * 1000); from < end;) {
      const to = Math.min(from + 92 * 86400e3, end);
      const d = await get(`/api/replay/events?from=${from}&to=${to}&impact=high&currencies=${encodeURIComponent(cur)}`);
      if (this._destroyed) return;
      const ev = d.events.find(x => x.event_time > this.T * 1000);
      if (ev) {
        const stop = ev.event_time / 1000;
        return this.fastForward(T => T >= stop, `${ev.currency} ${ev.title}`, stop);
      }
      if (!d.coverage || d.coverage.to <= to) break;
      from = to;
    }
    toast('No upcoming high-impact events available for this session', 'info');
  }
  async gotoDate() {
    const el = document.createElement('div');
    const d0 = util.isoDate(this.T);
    el.innerHTML = `<label class="field"><span>Date</span><input class="input" type="date" name="d" value="${d0}"></label><label class="field"><span>Time (${esc(util.getTimezone())})</span><input class="input" type="time" name="t" value="${util.fmtTime(this.T)}"></label>
      <p class="muted" style="font-size:12px">Later dates fast-forward (orders fill on the way); earlier dates rewind.</p>`;
    const v = await modal({ title: 'Go to date', body: el, buttons: [{ label: 'Cancel', value: null }, { label: 'Go', primary: true, value: 1 }] });
    if (!v) return;
    const dd = el.querySelector('[name=d]').value, tt = el.querySelector('[name=t]').value || '00:00';
    const t = util.zonedEpoch(dd, tt);
    if (this._destroyed) return;
    if (!isFinite(t) || util.isoDate(t) !== dd || util.fmtTime(t) !== tt) return toast('Invalid date or time', 'warn');
    if (t * 1000 < this.session.range_start || t * 1000 > this.session.range_end) return toast('Choose a time within the session', 'warn');
    if (t === this.T) return toast('Already at that time', 'info');
    if (this.review) { await this._reposition(t); this.syncOverlay(); return; }   // read-only: jump, do not step through the candles
    if (t < this.T) return this.rewindTo(t);
    return this.fastForward(T => T >= t, `${util.fmtDate(t)} ${util.fmtTime(t, true)}`, t);
  }

  // ---------------------------------------------------------------- exit / real time
  jumpToRealtime() {
    this.pause(); this.gen++; this.started = false; this.realtime = true; this.picking = false; this.hidePick();
    for (const c of this.app.cells) { c.chart.setReplay(null); c.chart.scrollToEnd(); }
    this.cell.chart.replayTrading = false; this.cell.trading?.setReplayData(null); this.app.refreshTrading();
    this.renderAll();
  }
  async exit() {
    this.pause();
    if (this.review) { this.destroy(); return this._toResults(); }
    if (this.session) {                                                   // sessions autosave: no /api/docs/replay prompt
      const v = await modal({ title: 'Leave this session?', body: `<p style="margin:0">Your progress is saved, so you can continue later from the session page. To end the session and see your results, use Finish instead.</p>`,
        buttons: [{ label: 'Cancel', value: null }, { label: 'Finish session', value: 'finish' }, { label: 'Leave', primary: true, value: 'leave' }] });
      if (!v) return;
      if (v === 'finish') return this.finish({ auto: true });
      await this._saveState();
      this.destroy();
      return this._toResults();
    }
    const body = document.createElement('div');
    body.innerHTML = `<p style="margin:0 0 12px">Save the replay to continue it later. Otherwise, your progress will be lost.</p><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="save"${this.started ? '' : ' disabled'}> Save this replay</label>`;
    const v = await modal({ title: 'Log out of this replay?', body, buttons: [{ label: 'Cancel', value: null }, { label: 'Log out', primary: true, value: 1 }] });
    if (!v) return;
    if (body.querySelector('[name=save]').checked && this.started) await this.save();
    this.destroy();
  }
  /** Back to the session's page in the web app. */
  _toResults() { if (this.session) (window.top || window).location.href = '/backtests/' + encodeURIComponent(this.session.id); }

  /**
   * Finish the session (Finish button, or the range end when auto): working orders are cancelled and
   * open positions close at the replay price (exit reason SESSION_END), everything is saved, the
   * server locks the session and the page goes to the results. On a failed save nothing is locked.
   */
  async finish({ auto = false } = {}) {
    if (!this.session || this.review || this._seeking || this._destroyed || this._finishing || this._finished) return;
    this.pause();
    if (!auto) {
      const open = [...this.account.books.values()].some(b => b.pos.qty || b.working().length);
      const v = await modal({ title: 'Finish this session?', body: `<p style="margin:0">${open ? 'Open positions close at the current replay price and working orders are cancelled. ' : ''}A finished session can no longer be traded. You will see its results, and can replay it or re-attempt the same setup.</p>`,
        buttons: [{ label: 'Cancel', value: null }, { label: 'Finish session', primary: true, value: 1 }] });
      if (!v) return;
    }
    if (this._destroyed || this._finishing) return;
    this._finishing = true; this.renderBar();
    try {
      if (this.started && this.T != null) {
        for (const [key, b] of this.account.books) {
          for (const o of b.working()) b.cancel(o.id, 'session finished');
          if (b.pos.qty) {
            const px = this._priceOf(key) ?? b.pos.avg;
            b.place({ side: b.pos.qty > 0 ? 'SELL' : 'BUY', qty: Math.abs(b.pos.qty), otype: 'MARKET', note: 'session finished', fill_reason: 'SESSION_END' }, px, this.T);
          }
        }
        this.drainEvents(true);
      }
      clearTimeout(this._saveT); this._saveT = 0; clearTimeout(this._retryT); this._retryT = 0;
      for (let i = 0; this._saving && i < 200; i++) await new Promise(r => setTimeout(r, 50));   // let a save in flight land first
      const id = this.session.id, pending = pendingTrades(this.account.roundTrips(), this._lastSeq);
      for (const chunk of chunkTrades(pending)) await post(`/api/replay/sessions/${id}/trades`, { trades: chunk });
      this._lastSeq = maxSeq(pending, this._lastSeq);
      await put(`/api/replay/sessions/${id}/state`, this._stateBody());
      await this._saveCancelled();                          // both before finishing: a finished session takes nothing
      await this._sendActivity();
      await post(`/api/replay/sessions/${id}/finish`, {});
    } catch (e) {
      this._finishing = false; this.renderBar();
      return toast('Could not finish the session: ' + e.message + '. Nothing was lost; try Finish again.', 'error', 8000);
    }
    this._finished = true; this._finishing = false;          // no more saves: the server would refuse them anyway
    this.destroy();
    toast('Session finished: opening your results…', 'ok', 3000);
    this._toResults();
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._menu?.isConnected) closePop();
    if (this.bar) this.bar.onpointerdown = this.bar.onpointermove = this.bar.onlostpointercapture = null;
    this.pause(); this.started = false; this.gen++; clearTimeout(this._panelT);
    if (this.session) { clearTimeout(this._saveT); this._saveT = 0; clearTimeout(this._retryT); this._retryT = 0; if (this._unload) { window.removeEventListener('beforeunload', this._unload); this._unload = null; } this._sendActivity(); this._saveState(); }
    document.removeEventListener('visibilitychange', this._vis);
    for (const off of this._offs) off(); this._offs = [];
    this.hidePick(); this._pickOff?.(); this._pickEl?.remove();
    this.ticketUI?.destroy(); this.ticketUI = null; document.body.classList.remove('bt-session');
    this.bar?.remove(); this.panel?.remove();
    for (const c of this.app.cells) { if (c.chart.replayCut != null) { c.chart.setReplay(null); c.chart.scrollToEnd(); } }
    for (const c of this.app.cells) { if (c.chart.replayTrading) { c.chart.replayTrading = false; c.chart.invalidate(); } c.trading?.setReplayData(null); }
    if (this.app.replay === this) {
      this.app.replay = null;
      // A symbol change can end the session without navigating away.
      if (this.session) {
        const url = new URL(location.href);
        url.searchParams.delete('session');
        url.searchParams.delete('review');
        history.replaceState(history.state, '', url);
      }
    }
    if (this.session) for (const c of this.app.cells) if (c.ins && c.feed.anchored) c.setSymbol(c.ins, c.tf);   // back to today's candles
    this.app.renderTop(); this.app.renderStrip(); this.app.refreshTrading();
  }

  // ---------------------------------------------------------------- picking line
  bindPick() {
    this._pickOff?.();
    const ch = this.cell.chart, el = this.cell.el;
    let pk = el.querySelector('.rp-pick');
    if (!pk) { pk = document.createElement('div'); pk.className = 'rp-pick hidden'; pk.innerHTML = '<div class="rp-line"></div><div class="rp-tip">Click to start replay here</div>'; el.append(pk); }
    this._pickEl = pk;
    this._pickOff = ch.on('crosshair', h => {
      if (!this.picking || !h || h.i == null) { pk.classList.add('hidden'); return; }
      const i = util.clamp(Math.round(h.i), 0, ch.n - 1), x = ch.xOf(i) + ch.view.spacing / 2, right = ch.plotX0 + ch.plotW;
      if (x > right) { pk.classList.add('hidden'); return; }
      pk.classList.remove('hidden'); pk.style.left = x + 'px'; pk.style.width = Math.max(0, right - x) + 'px';
    });
  }
  hidePick() { this._pickEl?.classList.add('hidden'); }
  pick(h) { if (!this.picking || h?.i == null || h.area !== 'plot') return false; this.startAt(util.clamp(Math.round(h.i), 0, this.cell.chart.n - 1)); return true; }

  // ---------------------------------------------------------------- UI
  buildUI() {
    const main = document.getElementById('main'), rb = document.getElementById('rangebar');
    this.bar = document.createElement('div'); this.bar.id = 'replaybar';
    this.panel = document.createElement('div'); this.panel.id = 'rtpanel';
    main.insertBefore(this.bar, rb); main.append(this.panel);
    this.bar.onclick = e => {
      const b = e.target.closest('[data-a]'); if (!b || b.disabled) return;
      const a = b.dataset.a;
      if (a === 'select') return this.selectMenu(b);
      if (a === 'play') return this.togglePlay();
      if (a === 'step') return this.stepForward();
      if (a === 'rewind') return this.rewindBar();
      if (a === 'goto') return this.gotoMenu(b);
      if (a === 'speed') return this.speedMenu(b);
      if (a === 'interval') return this.intervalMenu(b);
      if (a === 'jump') return this.jumpToRealtime();
      if (a === 'panel') return this.setPanel(this.panelState === 'hidden' ? 'open' : 'hidden');
      if (a === 'exit') return this.exit();
    };
    if (this.session) this._bindFloating();
    this.panel.onclick = e => this.onPanelClick(e);
    this.panel.onchange = e => {
      const a = e.target.dataset.a;
      if (a === 'qty') { const q = +e.target.value; if (q > 0) { this.qty = q; if (!this.session) lsSet('terminal.replay.qty.' + this.ins.key, q); this.ticketUI?.set({ units: q, riskPct: null }); } }
      if (a === 'sym') this.switchSymbol(e.target.value);
    };
    this.renderAll();
  }
  /** The session's replay bar floats over the chart: drag it by its grip; the slider sets the speed. */
  _bindFloating() {
    const place = () => {
      const f = this.bar.firstElementChild;
      if (!f || !this.barPosition) return;
      const { x, y } = this.barPosition;
      f.style.left = Math.max(0, Math.min(x, innerWidth - f.offsetWidth)) + 'px';
      f.style.top = Math.max(0, Math.min(y, innerHeight - f.offsetHeight)) + 'px';
      f.style.bottom = 'auto';
      f.style.transform = 'none';
    };
    this._placeBar = place;
    window.addEventListener('resize', place);
    this._offs.push(() => window.removeEventListener('resize', place));
    this.bar.onpointerdown = e => {
      if (!e.target.closest('.rb-grip') || e.button !== 0) return;
      e.preventDefault();
      const rect = this.bar.firstElementChild.getBoundingClientRect();
      const dx = e.clientX - rect.left, dy = e.clientY - rect.top;
      this.bar.setPointerCapture(e.pointerId);
      this.bar.onpointermove = ev => {
        if (ev.pointerId !== e.pointerId) return;
        this.barPosition = { x: ev.clientX - dx, y: ev.clientY - dy };
        place();
      };
      this.bar.onlostpointercapture = () => { this.bar.onpointermove = null; };
    };
    this.bar.oninput = e => {
      if (e.target.dataset.a !== 'speedslide') return;
      const s = [...E.SPEEDS].sort((a, b) => a.x - b.x)[+e.target.value];
      this.speed = s.x; lsSet('terminal.replay.speed', s.x);
      if (this.playing) { this._t0 = performance.now(); this._n = 0; clearTimeout(this._timer); this._loop(); }
      const label = this.bar.querySelector('[data-a="speed"]'); if (label) label.textContent = s.x + 'x';
    };
  }
  _speedSlider() {
    const at = [...E.SPEEDS].sort((a, b) => a.x - b.x).findIndex(s => s.x === this.speed);
    return `<input class="rb-speed" type="range" data-a="speedslide" min="0" max="${E.SPEEDS.length - 1}" step="1" value="${at}" title="Replay speed" aria-label="Replay speed">`;
  }
  renderAll() { this.renderBar(); this.renderPanel(true); this.syncOverlay(); this.app.renderTop(); for (const c of this.app.cells) c.chart.resize(); }
  _up(el, anchor) {   // open a menu above its toolbar button (the toolbar sits at the bottom)
    const r = anchor.getBoundingClientRect();
    const above = r.top - el.offsetHeight - 6;
    el.style.top = Math.max(4, above >= 4 ? above : Math.min(r.bottom + 6, innerHeight - el.offsetHeight - 4)) + 'px';
    el.style.left = Math.max(4, Math.min(r.left, innerWidth - el.offsetWidth - 4)) + 'px';
    this._menu = el; el.classList.add('rp-menu');
  }
  async selectMenu(anchor) {
    const items = [{ head: 'Select starting point' },
      { label: 'Bar', icon: IC.bar, action: () => this.pickBar() },
      { label: 'Date…', icon: IC.date, action: () => this.pickDate() },
      { label: 'First available date', icon: IC.first, action: () => this.pickFirst() },
      { label: 'Random bar', icon: IC.random, action: () => this.pickRandom() }];
    const el = menu(anchor, items); this._up(el, anchor);
    try {
      const saved = (await get('/api/docs/replay')).slice(0, 8);
      if (saved.length && document.body.contains(el)) {
        const more = [{ sep: 1 }, { head: 'Saved replays' }, ...saved.map(s => ({ label: s.name, icon: IC.saved, action: () => this.resume(s.id) }))];
        const el2 = menu(anchor, [...items, ...more]); this._up(el2, anchor);
      }
    } catch (_) { /* offline */ }
  }
  speedMenu(anchor) {
    const el = menu(anchor, [{ head: 'Replay speed' }, ...E.SPEEDS.map(s => ({ label: s.x + 'x', key: s.label, on: s.x === this.speed, action: () => this.setSpeed(s.x) }))]);
    this._up(el, anchor);
  }
  intervalMenu(anchor) {
    const src = KIND_SRC[this.kind], cur = this.curInterval();
    const opts = E.intervalsFor(this.tfSec, src).map(o => ({ label: o.label || tfLabel(this.tf), on: o.id === cur, key: this.auto && o.id === cur ? 'auto' : '', action: () => this.setInterval(o.id) }));
    const el = menu(anchor, [{ head: 'Update interval' }, ...opts, { sep: 1 },
      { html: `<span class="rp-auto">Auto select interval<i class="rp-sw${this.auto ? ' on' : ''}"></i></span>`, action: () => this.setInterval('auto') }]);
    this._up(el, anchor);
  }
  ivShort(id) { return E.intervalShort(id) || tfShort(this.tf); }
  renderBar() {
    if (!this.bar) return;
    const live = this.started && !this._seeking && !this._finishing, iv = this.curInterval();
    const ivName = E.intervalsFor(this.tfSec, KIND_SRC[this.kind]).find(o => o.id === iv)?.label || tfLabel(this.tf);
    const html = `${this.session ? '' : `<div class="rb-l"><span class="rb-clock" title="Replay time">${esc(this.clockText())}</span><span class="rb-src" title="Where the in-bar updates come from">${esc(this._seeking ? 'Navigating…' : this._loading && live ? 'Loading replay data…' : this.srcLabel())}</span></div>`}
      <div class="rb-m">
        ${this.session ? '' : `<button class="rb-btn rb-sel${this.picking ? ' on' : ''}" data-a="select" title="Select starting point">${IC.select}<span>Select bar</span>${IC.chev}</button>
        <span class="rb-sep"></span>`}
        ${this.session ? (this.review
          ? `<button class="rb-btn" data-a="rewind" title="Previous trade entry or exit (Shift+←)" ${live ? '' : 'disabled'}>${IC.rewind}</button>`
          : `<button class="rb-btn" data-a="rewind" title="${this.session.mode === 'prop' ? 'Rewind is not allowed in prop firm challenges' : 'Rewind one bar (Shift+←)'}" ${live && this.session.mode !== 'prop' ? '' : 'disabled'}>${IC.rewind}</button>`) : ''}
        <button class="rb-btn" data-a="play" title="${this.playing ? 'Pause' : 'Play'} (Shift+↓)" ${live ? '' : 'disabled'}>${this.playing ? IC.pause : IC.play}</button>
        <button class="rb-btn" data-a="step" title="Forward (Shift+→)" ${live ? '' : 'disabled'}>${IC.step}</button>
        <span class="rb-sep"></span>
        ${this.session ? this._speedSlider() : ''}
        <button class="rb-btn rb-txt" data-a="speed" title="Replay speed: ${esc(E.SPEEDS.find(s => s.x === this.speed)?.label || '')}">${this.speed}x</button>
        <button class="rb-btn rb-txt" data-a="interval" title="Update interval: ${esc(ivName)}${this.auto ? ' (auto)' : ''}">${this.ivShort(iv)}</button>
        <span class="rb-sep"></span>
        ${this.session ? `<button class="rb-btn rb-txt" data-a="goto" title="${this.review ? 'Go to the next or previous trade, or a date' : 'Go to the next session open, trade close, news event or a date'}" ${live ? '' : 'disabled'}>${this._seeking ? "Seeking…" : "Go to"}</button>` : `<button class="rb-btn" data-a="jump" title="Jump to real time" ${live ? '' : 'disabled'}>${IC.jump}</button>`}
      </div>
      <div class="rb-r">${this.session ? '' : `<button class="rb-btn${this.panelState !== 'hidden' ? ' on' : ''}" data-a="panel" title="${this.panelState === 'hidden' ? 'Show' : 'Hide'} the Replay Trading panel">${IC.panel}</button>`}<button class="rb-btn" data-a="exit" title="${this.session ? 'Back to the session page' : 'Exit Bar Replay'}">${IC.close}</button></div>`;
    this.bar.innerHTML = this.session ? `<div class="rb-float"><span class="rb-grip" title="Drag to move">⠿</span>${html}</div>` : html;
    if (this._seeking || this._finishing) for (const control of this.bar.querySelectorAll('button,input')) control.disabled = true;
    this._placeBar?.();
  }
  clockText() {
    if (this.picking && !this.started) return 'Click a bar to start';
    if (this.realtime) return 'Real time';
    if (!this.started || this.T == null) return '';
    return `${util.fmtDate(this.T)}  ${util.fmtTime(this.T, true)}`;
  }
  renderClock() { const el = this.bar?.querySelector('.rb-clock'); if (el) el.textContent = this.clockText(); const s = this.bar?.querySelector('.rb-src'); if (s && !this._loading && !this._seeking) s.textContent = this.srcLabel(); }
  get panelOpen() { return this.panelState === 'open' || this.panelState === 'max'; }
  setPanel(state) {
    if (!PANEL_STATES.includes(state) || state === this.panelState) return;
    this.panelState = state; lsSet('terminal.replay.panel', this.panelOpen ? '1' : '0');
    if (this.app.prefs) { this.app.prefs.replayPanel = state; this.app.savePrefs?.(); }
    this.renderPanel(true); this.renderBar();
    for (const c of this.app.cells) c.chart.resize();
  }
  renderPanelSoon() { if (this._panelT) return; this._panelT = setTimeout(() => { this._panelT = 0; this.renderPanel(); }, 200); }
  _statsButton() {
    const label = this.statsHidden ? 'Show PnL stats' : 'Hide PnL stats';
    return `<button data-a="stats" title="${label}" aria-label="${label}">${this.statsHidden ? ICON.eyeoff : ICON.eye}</button>`;
  }
  renderPanel(full = false) {
    const el = this.panel; if (!el) return;
    this.ticketUI?.refresh();
    if (this.review) return this._renderReviewPanel();
    const s = this.session ? this.account.summary(this._prices()) : this.book.summary(this.price), col = v => v > 0 ? 'up' : v < 0 ? 'down' : '';
    const nFills = this.session ? [...this.account.books.values()].reduce((n, b) => n + b.fills.length, 0) : this.book.fills.length;
    const syms = this.session?.symbols || [];
    const symSel = this.session && syms.length > 1
      ? `<label class="rt-qty" title="Session symbol (the active chart follows it)">Symbol <select class="select" data-a="sym">${syms.map(k => `<option value="${esc(k)}" ${k === this.ins.key ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></label>`
      : '';
    const head = `<div class="rt-head${this.statsHidden ? ' stats-hidden' : ''}">
        <button class="rt-title" data-a="toggle" title="${this.panelOpen ? 'Minimise' : 'Expand'}">${this.session ? esc(this.session.name) : 'Replay Trading'} <span class="rt-chev${this.panelOpen ? ' open' : ''}">${IC.chev}</span></button>
        ${symSel}
        <span class="rt-bal" data-v="bal" title="Balance (starting capital + realized P&L - charges)">${esc(this.money(s.balance))}</span>
        <span class="rt-kv rt-unr"><small>Unrealized PnL</small><b class="${col(s.unrealized)}" data-v="unr">${esc(this.money(s.unrealized, true))}</b></span>
        <span class="rt-kv"><small>Realized PnL</small><b class="${col(s.realized)}" data-v="real">${esc(this.money(s.realized, true))}</b></span>
        <span class="rt-kv"><small>Charges</small><b data-v="chg">${esc(this.money(s.charges))}</b></span>
        <span class="rt-kv"><small>Equity</small><b data-v="eq">${esc(this.money(s.equity))}</b></span>
        <span style="flex:1"></span>
        <label class="rt-qty" title="Quantity filled into the order">Qty <input class="input" data-a="qty" type="number" step="any" min="0" value="${this.qty}"></label>
        <button class="rt-btn sell" data-a="sell" title="Fill a sell order for review">Sell</button><button class="rt-btn buy" data-a="buy" title="Fill a buy order for review">Buy</button>
        <button class="btn sm" data-a="ticket" title="Limit / stop order with take profit and stop loss">Order…</button>
        ${this.session ? '' : `<button class="btn sm" data-a="reset" title="Reset the replay account">Reset</button>`}
        <span class="rt-win">${this._statsButton()}${this.panelState === 'min' ? `<button data-a="pmin" title="Restore panel">${IC.pup}</button>` : `<button data-a="pmin" title="Minimise panel">${IC.pmin}</button>`}${this.panelState === 'max' ? `<button data-a="pmax" title="Restore panel size">${IC.prestore}</button>` : `<button data-a="pmax" title="Maximise panel">${IC.pmax}</button>`}<button data-a="phide" title="Hide panel (bring it back with the panel button on the replay toolbar)">${IC.pclose}</button></span>
      </div>`;
    if (!full && el.firstElementChild && this.panelState === this._lastOpen && nFills === this._lastFills) {   // cheap path: numbers only
      const set = (k, v, c) => { const x = el.querySelector(`[data-v="${k}"]`); if (x) { x.textContent = v; if (c != null) x.className = c; } };
      set('bal', this.money(s.balance)); set('unr', this.money(s.unrealized, true), col(s.unrealized)); set('real', this.money(s.realized, true), col(s.realized));
      set('chg', this.money(s.charges)); set('eq', this.money(s.equity));
      const body = el.querySelector('.rt-body'); if (body && this.tab === 'positions') body.innerHTML = this.bodyHTML();
      return;
    }
    this._lastOpen = this.panelState; this._lastFills = nFills;
    const workingOrders = this._books().reduce((n, [, b]) => n + b.working().filter(o => !o.parent_id).length, 0);
    el.innerHTML = head + (this.panelOpen ? `<div class="rt-tabs">${['positions', 'orders', 'history'].map(t => `<button class="rt-tab${this.tab === t ? ' on' : ''}" data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}${t === 'orders' && workingOrders ? ` <small>${workingOrders}</small>` : ''}</button>`).join('')}</div><div class="rt-body">${this.bodyHTML()}</div>` : '');
    el.classList.toggle('collapsed', this.panelState === 'min'); el.classList.toggle('max', this.panelState === 'max'); el.classList.toggle('hidden', this.panelState === 'hidden');
  }
  /** [key, book] pairs shown in the panel: every book of a session, else the one replay book. */
  _books() { return this.session ? [...this.account.books.entries()] : [[this.ins.key, this.book]]; }
  bodyHTML() {
    const books = this._books(), tm = t => t == null ? '' : `${util.fmtDate(t)} ${util.fmtTime(t, true)}`;
    const decOf = key => key === this.ins.key ? this.dec : util.decimalsFor(this.account?.get(key)?.ins.tick || 0.05);
    const exitLabel = f => `${f.open ? (f.closed ? 'Partial · ' : 'Open') : ''}${esc(f.reason === 'PARTIAL' || f.reason === 'MANUAL' ? 'Manual' : f.reason || '')}`;
    const P = (v, key) => v == null ? '' : fmtPrice(v, decOf(key));
    if (!books.some(([, b]) => b.fills.length || b.orders.length)) return `<div class="rt-empty"><div>Make a trade to get started</div><div class="rt-empty-btns"><button class="rt-btn sell big" data-a="sell">Sell</button><button class="rt-btn buy big" data-a="buy">Buy</button></div></div>`;
    if (this.tab === 'positions') {
      const open = books.filter(([, b]) => b.pos.qty);
      if (!open.length) return `<div class="rt-none">No open position</div>`;
      return `<table class="rt-t"><thead><tr><th>Symbol</th><th>Side</th><th>Qty</th><th>Avg fill price</th><th>Last price</th><th>Unrealized PnL</th><th>Take profit</th><th>Stop loss</th><th></th></tr></thead><tbody>
        ${open.map(([key, b]) => {
          const p = b.pos, px = this._priceOf(key), kids = b.working().filter(o => o.parent_id), tp = kids.find(o => o.otype === 'LIMIT'), sl = kids.find(o => o.otype !== 'LIMIT');
          const u = b.unrealized(px), cost = Math.abs(p.qty) * p.avg * b.k, k = esc(key);
          return `<tr><td>${esc(this._display(key))}</td><td class="${p.qty > 0 ? 'buy' : 'sell'}">${p.qty > 0 ? 'Long' : 'Short'}</td><td>${fmtQty(Math.abs(p.qty))}</td><td>${P(p.avg, key)}</td><td>${P(px, key)}</td>
          <td class="${u > 0 ? 'up' : u < 0 ? 'down' : ''}">${esc(this.money(u, true))} (${cost ? (u / cost * 100).toFixed(2) : '0.00'}%)</td><td>${tp ? P(tp.price, key) : '—'}</td><td>${sl ? P(sl.trigger, key) : '—'}</td>
          <td><button class="btn sm" data-a="close" data-key="${k}" title="Close position at the replay price">Close</button>${this.session ? ` <button class="btn sm" data-a="close50" data-key="${k}" title="Close half of the position at the replay price">Close 50%</button>` : ''}</td></tr>`; }).join('')}</tbody></table>`;
    }
    if (this.tab === 'orders') {
      const rows = books.flatMap(([key, b]) => panelOrders(b).map(o => [key, o])).sort((a, b) => (b[1].created ?? 0) - (a[1].created ?? 0) || b[1].id - a[1].id);
      if (!rows.length) return '<div class="rt-none">No orders</div>';
      return `<table class="rt-t"><thead><tr><th>Symbol</th><th>Side</th><th>Type</th><th>Qty</th><th>Limit price</th><th>Stop price</th><th>Fill price</th><th>Take profit</th><th>Stop loss</th><th>Status</th><th>Closed qty</th><th>Avg exit price</th><th>Exit reason</th><th>Placed (replay time)</th><th></th></tr></thead><tbody>
        ${rows.map(([key, o]) => `<tr><td>${esc(this._display(key))}</td><td class="${o.side === 'BUY' ? 'buy' : 'sell'}">${o.side === 'BUY' ? 'Buy' : 'Sell'}</td><td>${{ MARKET: 'Market', LIMIT: 'Limit', 'SL-M': 'Stop', SL: 'Stop limit' }[o.otype]}</td>
          <td>${fmtQty(o.qty)}</td><td>${P(o.price, key)}</td><td>${P(o.trigger, key)}</td><td>${P(o.fill_price, key)}</td><td>${P(o.tp, key)}</td><td>${P(o.sl, key)}</td>
          <td class="rt-st ${o.status.toLowerCase()}" title="${esc(o.reject_reason || o.note || '')}">${o.status === 'OPEN' ? 'Working' : o.status[0] + o.status.slice(1).toLowerCase()}</td>
          <td>${o.trade ? fmtQty(o.trade.closed) : '—'}</td><td>${P(o.trade?.exitPrice, key)}</td><td>${o.trade ? exitLabel(o.trade) : '—'}</td><td>${tm(o.created)}</td>
          <td>${o.status === 'OPEN' || o.status === 'TRIGGERED' ? `<button class="btn sm" data-a="cancel" data-key="${esc(key)}" data-id="${o.id}">Cancel</button>` : ''}${o.children.map(c => `<button class="btn sm" data-a="cancel" data-key="${esc(key)}" data-id="${c.id}">Cancel ${c.otype === 'LIMIT' ? 'TP' : 'SL'}</button>`).join(' ')}</td></tr>`).join('')}</tbody></table>`;
    }
    const rows = books.flatMap(([key, b]) => panelHistory(b).map(f => [key, f])).sort((a, b) => (b[1].updated ?? 0) - (a[1].updated ?? 0));
    return `<table class="rt-t"><thead><tr><th>Entry time</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Avg fill price</th><th>Take profit</th><th>Stop loss</th><th>Closed qty</th><th>Avg exit price</th><th>Exit time</th><th>Exit reason</th><th>Charges</th><th>Realized PnL</th></tr></thead><tbody>
      ${rows.map(([key, f]) => `<tr><td>${tm(f.ts)}</td><td>${esc(this._display(key))}</td><td class="${f.side === 'BUY' ? 'buy' : 'sell'}">${f.side === 'BUY' ? 'Buy' : 'Sell'}</td><td>${fmtQty(f.qty)}</td><td>${P(f.price, key)}</td><td>${P(f.tp, key)}</td><td>${P(f.sl, key)}</td>
        <td>${fmtQty(f.closed)}</td><td>${P(f.exitPrice, key)}</td><td>${f.closed ? tm(f.updatedExit) : '—'}</td>
        <td>${exitLabel(f)}</td><td>${esc(this.money(f.charges))}</td>
        <td class="${f.realized > 0 ? 'up' : f.realized < 0 ? 'down' : ''}">${f.realized == null ? '—' : esc(this.money(f.realized, true))}</td></tr>`).join('')}</tbody></table>`;
  }
  async onPanelClick(e) {
    const t = e.target.closest('[data-tab]'); if (t) { this.tab = t.dataset.tab; return this.renderPanel(true); }
    const b = e.target.closest('[data-a]'); if (!b) return;
    const a = b.dataset.a;
    if (a === 'toggle') return this.setPanel(this.panelOpen ? 'min' : 'open');
    if (a === 'stats') {
      this.statsHidden = !this.statsHidden;
      lsSet('terminal.replay.statsHidden', this.statsHidden ? '1' : '0');
      return this.renderPanel(true);
    }
    if (a === 'pmin') return this.setPanel(this.panelState === 'min' ? 'open' : 'min');
    if (a === 'pmax') return this.setPanel(this.panelState === 'max' ? 'open' : 'max');
    if (a === 'phide') return this.setPanel('hidden');
    if (a === 'rv-next') return this.gotoNextTrade();
    if (a === 'rv-prev') return this.gotoPrevTrade();
    if (this.review) return;
    if (a === 'buy' || a === 'sell') return this.market(a.toUpperCase());
    if (a === 'ticket') return this.ticket();
    const key = b.dataset.key, bk = key && this.session ? this.account.get(key) : this.book, px = key ? this._priceOf(key) : this.price;
    if (a === 'close') { if (!this.canTrade() || !bk) return; this._snap(); bk.closePosition(px, this.T); return this.drainEvents(); }
    if (a === 'close50') { if (!this.canTrade() || !bk) return; this._snap(); const r = bk.closePartial(0.5, px, this.T); if (r?.error) toast(r.error, 'warn'); return this.drainEvents(); }
    if (a === 'cancel') { if (!bk) return; this._snap(); bk.cancel(+b.dataset.id, 'cancelled'); return this.drainEvents(); }
    if (a === 'reset') {
      const cap = this.session?.starting_balance || 1_000_000;
      const ok = await modal({ title: 'Reset replay account', body: `<p>Close everything and start again with ${esc(this.money(cap))}?</p>`, buttons: [{ label: 'Cancel', value: null }, { label: 'Reset', primary: true, value: 1 }] });
      if (ok) { this.book.reset(cap); this.drainEvents(true); }
    }
  }
}
