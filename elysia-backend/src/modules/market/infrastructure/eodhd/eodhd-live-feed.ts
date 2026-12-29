// Live forex from EODHD's WebSocket (wss://ws.eodhistoricaldata.com/ws/forex): one connection that
// streams every listed pair's bid and ask, several prices a second. Once started it stays connected,
// because it records one-minute bars for every pair. EODHD's REST history runs hours behind, and
// those bars fill the recent end of the charts. A minute is handed to `minuteLog` once the next
// minute starts, so a restart can load it back; the minute still forming stays in memory and is
// handed over when the feed stops, for the next process to continue.
// Bursts of prices are coalesced: tickers and forming candles are emitted at most every `flushMs`.
import type { FeedEvent, FeedStatus, LiveFeed } from '../../application/ports';
import type { Timeframe } from '../../domain/market-options';
import type { Candle, Topic } from '../../domain/types';
import { makeTicker, price, type DailyStats, type ForexQuote } from '../forex-ticker';
import { bucketStart, nextBucketStart, UTC_OFFSET_MS } from '../ist-time';
import { forexOpen, marketOpen } from '../../domain/trading-hours';
import { LiveCandleBuilder } from '../live-candles';
import { EODHD_LISTINGS, FOREX_EXCHANGE, type EodhdListing } from './eodhd-catalog';
import type { EodhdBar } from './eodhd-http';
import type { EodhdLiveSource } from './eodhd-rest.provider';
import { EodhdVolumeScale } from './eodhd-volume';

/** The subset of the WebSocket API the feed uses (lets tests supply a fake). */
export type EodhdSocket = {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
};

export const EODHD_STREAM_URL = 'wss://ws.eodhistoricaldata.com/ws/forex';

const MINUTE = 60_000;
/**
 * Minutes of bars kept per pair. Long enough that a restart still covers the stretch EODHD's
 * 1-minute history does not: it ends at the previous UTC day, and a weekend sits in between.
 */
export const EODHD_KEEP_MINUTES = 3 * 1440;

/** Closed one-minute bars. `load` runs at start; `save` runs once a minute has closed. */
export type EodhdMinuteLog = {
  load(symbol: string): Promise<EodhdBar[]>;
  save(symbol: string, bar: EodhdBar): Promise<void>;
};

type Options = {
  apiKey: string;
  listings?: EodhdListing[];
  /** Daily stats for tickers: the cached value, and a refresh for symbols that need one. */
  stats?: { cached(symbol: string): DailyStats | undefined; refresh(symbols: string[]): Promise<void> };
  seed?: (symbol: string, timeframe: Timeframe) => Promise<Candle | null>;
  /** Turns our price counts into volume; shared with the provider, which learns it. */
  volumeScale?: EodhdVolumeScale;
  url?: string;
  createSocket?: (url: string) => EodhdSocket;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  /** Most often tickers and forming candles are emitted per symbol. */
  flushMs?: number;
  /** How many minutes of recorded bars to keep per pair. Defaults to `EODHD_KEEP_MINUTES`. */
  keepMinutes?: number;
  /** Persists closed minutes and reloads them so a restart does not open a gap in the charts. */
  minuteLog?: EodhdMinuteLog;
  /** Reconnect when no price has arrived for this long while the market is open. */
  staleMs?: number;
  log?: (message: string, error?: unknown) => void;
  info?: (message: string) => void;
};

// Market hours live in the domain; re-exported for the feed's callers and tests.
export { forexOpen };

export class EodhdLiveFeed implements LiveFeed, EodhdLiveSource {
  readonly exchange = FOREX_EXCHANGE;
  private readonly bySymbol: Map<string, EodhdListing>;
  private readonly candles: LiveCandleBuilder;
  private topics: Topic[] = [];
  private quoteBook = new Map<string, ForexQuote>();
  private minutes = new Map<string, EodhdBar[]>();
  /** Running volume per pair since the process started; charts add the increase to their forming bar. */
  private volumeCounter = new Map<string, number>();
  private readonly volumeScale: EodhdVolumeScale;
  private dirty = new Set<string>();
  private socket: EodhdSocket | null = null;
  private subscribed = false;
  private started = false;
  private stopped = false;
  private attempts = 0;
  private lastMessageAt = 0;
  private loggedNotices = new Set<string>();
  private minuteLog?: EodhdMinuteLog;
  private restored = false;
  private restoring = false;
  private loggedRestoreFailure = false;
  private restoreTask: Promise<void> = Promise.resolve();
  private flushTimer: unknown;
  private reconnectTimer: unknown;
  private watchdogTimer: unknown;
  private eventListeners: ((e: FeedEvent) => void)[] = [];
  private statusListeners: ((s: FeedStatus) => void)[] = [];
  private currentStatus: FeedStatus = 'idle';

  constructor(private readonly options: Options) {
    this.bySymbol = new Map((options.listings ?? EODHD_LISTINGS).map(l => [l.symbol, l]));
    this.minuteLog = options.minuteLog;
    this.volumeScale = options.volumeScale ?? new EodhdVolumeScale();
    this.candles = new LiveCandleBuilder({
      bucketStart: (ms, tf) => bucketStart(ms, tf, 0, UTC_OFFSET_MS),
      nextBucketStart: (ms, tf) => nextBucketStart(ms, tf, 0, UTC_OFFSET_MS),
      seed: options.seed,
      emit: (topic, candle) => this.emit({ type: 'candle', topic, candle }),
      log: options.log,
    });
  }

  get status() { return this.currentStatus; }
  onEvent(listener: (e: FeedEvent) => void) { this.eventListeners.push(listener); }
  onStatus(listener: (s: FeedStatus) => void) { this.statusListeners.push(listener); }

  setTopics(topics: Topic[]) {
    this.topics = topics.filter(t => t.exchange === FOREX_EXCHANGE && this.bySymbol.has(t.symbol) && (t.kind === 'ticker' || t.kind === 'candles'));
    this.candles.want(this.topics);
    this.refreshTickerStats();
    if (this.topics.length) this.start();
  }

  prices(symbols: string[]): Map<string, ForexQuote> {
    this.start();
    const out = new Map<string, ForexQuote>();
    for (const s of symbols) {
      const q = this.quoteBook.get(s);
      if (q) out.set(s, q);
    }
    return out;
  }

  minuteBars(symbol: string, from: number, to: number): EodhdBar[] {
    // Minutes from a close recorded before prices were checked against the market's hours stay hidden.
    return (this.minutes.get(symbol) ?? []).filter(b => b.time >= from && b.time <= to && marketOpen(symbol, b.time)).map(b => this.withVolume(symbol, b));
  }

  /**
   * Where closed minutes are kept. Installed before `begin` so the first start reloads them.
   * A log attached after the stream is already up still loads whatever is stored.
   */
  useMinuteLog(log: EodhdMinuteLog) {
    this.minuteLog = log;
    if (this.started) this.kickRestore();
  }

  /** Opens the stream (and reloads stored minutes) without waiting for a chart to ask for forex. */
  begin() { this.start(); }

  /** Resolves when the latest attempt to reload stored minutes has finished. */
  whenRestored() { return this.restoreTask; }

  /** Closes the stream, then saves the minute still forming for every pair so a restart does not lose it. */
  async stop() {
    this.stopped = true;
    this.topics = [];
    [this.flushTimer, this.reconnectTimer, this.watchdogTimer].forEach(t => this.clear(t));
    this.flushTimer = this.reconnectTimer = this.watchdogTimer = undefined;
    this.closeSocket();
    this.setStatus('idle');
    await Promise.all([...this.minutes].map(([symbol, bars]) => {
      const last = bars.at(-1);
      return last && this.closedMinute(symbol, last);
    }));
  }

  private start() {
    if (this.started || this.stopped) return;
    this.started = true;
    this.options.info?.(`Live feed starting: streaming ${this.bySymbol.size} pairs`);
    this.kickRestore();
    this.connect();
    this.scheduleWatchdog();
  }

  private connect() {
    if (this.stopped) return;
    this.closeSocket();
    this.setStatus(this.attempts > 0 ? 'reconnecting' : 'connecting');
    const base = this.options.url ?? EODHD_STREAM_URL;
    const url = `${base}${base.includes('?') ? '&' : '?'}api_token=${encodeURIComponent(this.options.apiKey)}`;
    let socket: EodhdSocket;
    try {
      socket = this.options.createSocket ? this.options.createSocket(url) : (new WebSocket(url) as unknown as EodhdSocket);
    } catch {
      this.options.log?.('Opening the EODHD stream failed');
      return this.scheduleReconnect();
    }
    this.socket = socket;
    this.lastMessageAt = this.now();
    socket.onclose = event => {
      if (this.socket !== socket) return;
      if (this.attempts === 0 || this.attempts % 10 === 0) this.options.log?.(`EODHD stream closed${event?.code ? ` (${event.code}${event.reason ? `: ${event.reason}` : ''})` : ''}`);
      this.scheduleReconnect();
    };
    socket.onerror = () => { if (this.socket === socket) this.scheduleReconnect(); };
    socket.onmessage = event => { if (this.socket === socket) this.onMessage(socket, event.data); };
  }

  private onMessage(socket: EodhdSocket, raw: unknown) {
    const text = typeof raw === 'string' ? raw : raw instanceof ArrayBuffer || ArrayBuffer.isView(raw) ? new TextDecoder().decode(raw as ArrayBuffer) : null;
    if (text === null) return;
    let msg: any;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    this.lastMessageAt = this.now();

    if (typeof msg.s === 'string') {
      const bid = Number(msg.b);
      const ask = Number(msg.a);
      const t = Number(msg.t);
      if (this.bySymbol.has(msg.s) && bid > 0) this.onPrice(msg.s, { bid, ask: ask > 0 ? ask : bid, time: Number.isFinite(t) && t > 0 ? t : this.now() });
      return;
    }
    const code = Number(msg.status_code ?? msg.status);
    const message = String(msg.message ?? '').slice(0, 200);
    if (code === 200 && !this.subscribed) {
      // "Authorized": ask for every listed pair on this one connection.
      socket.send(JSON.stringify({ action: 'subscribe', symbols: [...this.bySymbol.keys()].join(',') }));
      this.subscribed = true;
      this.attempts = 0;
      this.options.info?.(`Stream connected: ${[...this.bySymbol.keys()].join(', ')}`);
      this.setStatus('live');
    } else if (code === 401 || code === 403) {
      this.options.log?.(`EODHD refused the stream login (${code}${message ? `: ${message}` : ''}); check EODHD_API_KEY. Retrying in 5 minutes`);
      this.closeSocket();
      this.setStatus('reconnecting');
      this.clear(this.reconnectTimer);
      this.reconnectTimer = this.timer(() => { this.reconnectTimer = undefined; this.connect(); }, 5 * MINUTE);
    } else if (code && code !== 200) {
      // e.g. 422 "Only limited symbols allowed for demo": some pairs get no prices.
      const notice = `${code}: ${message}`;
      if (!this.loggedNotices.has(notice)) {
        this.loggedNotices.add(notice);
        this.options.log?.(`EODHD stream notice (${notice})`);
      }
    }
  }

  private onPrice(symbol: string, q: ForexQuote) {
    // The market is shut: a stray quote is not a price, so it moves no candle, minute or ticker.
    if (!marketOpen(symbol, q.time)) return;
    this.quoteBook.set(symbol, q);
    this.record(symbol, q.bid, q.time);
    const counter = (this.volumeCounter.get(symbol) ?? 0) + this.volumeScale.of(symbol);
    this.volumeCounter.set(symbol, counter);
    const listing = this.bySymbol.get(symbol)!;
    const p = price(q.bid, listing.precision);
    let wanted = false;
    for (const topic of this.topics) {
      if (topic.symbol !== symbol) continue;
      wanted = true;
      if (topic.kind === 'candles') this.candles.update(topic, p, q.time, counter, { quiet: true });
    }
    if (!wanted) return;
    this.dirty.add(symbol);
    if (this.flushTimer === undefined) this.flushTimer = this.timer(() => this.flush(), this.options.flushMs ?? 250);
  }

  /** Emits the latest ticker and forming candles for each symbol that had prices since the last flush. */
  private flush() {
    this.flushTimer = undefined;
    const now = this.now();
    for (const symbol of this.dirty) {
      const q = this.quoteBook.get(symbol);
      if (!q) continue;
      for (const topic of this.topics) {
        if (topic.symbol !== symbol) continue;
        if (topic.kind === 'ticker') {
          const ticker = makeTicker(this.bySymbol.get(symbol)!, q, this.options.stats?.cached(symbol), now);
          if (ticker) this.emit({ type: 'ticker', topic, ticker: { ...ticker, volumeCounter: Math.round(this.volumeCounter.get(symbol) ?? 0) } });
        } else if (topic.kind === 'candles') {
          const candle = this.candles.forming(topic);
          if (candle) this.emit({ type: 'candle', topic, candle });
        }
      }
    }
    this.dirty.clear();
  }

  /** Adds a price to the pair's one-minute bar, dropping bars older than `keepMinutes`. */
  private record(symbol: string, bid: number, at: number) {
    const time = Math.floor(at / MINUTE) * MINUTE;
    let bars = this.minutes.get(symbol);
    if (!bars) this.minutes.set(symbol, bars = []);
    const last = bars.at(-1);
    if (last && last.time > time) return; // late price
    if (last && last.time === time) {
      if (bid > last.high) last.high = bid;
      if (bid < last.low) last.low = bid;
      last.close = bid;
      last.ticks = (last.ticks ?? 0) + 1;
      return;
    }
    // The previous minute has had its last price. Hand off a copy; the forming minute stays here.
    if (last) void this.closedMinute(symbol, last);
    bars.push({ time, open: bid, high: bid, low: bid, close: bid, ticks: 1 });
    const keepFrom = time - this.keepMinutes() * MINUTE;
    if (bars[0]!.time < keepFrom) bars.splice(0, bars.findIndex(b => b.time >= keepFrom));
  }

  /** Writes one finished minute. Failures stay in the log's own retry; this only reports them. */
  private async closedMinute(symbol: string, bar: EodhdBar) {
    // Called on the log itself: a detached `save` loses `this`, and EodhdMinuteStore needs it.
    const log = this.minuteLog;
    if (!log) return;
    try {
      await log.save(symbol, this.withVolume(symbol, bar));
    } catch (error) {
      this.options.log?.(`Saving the ${symbol} minute at ${bar.time} failed`, error);
    }
  }

  private withVolume(symbol: string, bar: EodhdBar): EodhdBar {
    return { ...bar, volume: this.volumeScale.volume(symbol, bar) };
  }

  /** Loads stored minutes once. A failed attempt is tried again from the watchdog. */
  private kickRestore() {
    if (!this.minuteLog || this.restoring || this.restored) return;
    this.restoring = true;
    this.restoreTask = this.restoreMinutes().finally(() => { this.restoring = false; });
  }

  private async restoreMinutes() {
    const log = this.minuteLog;
    if (!log) return;
    let failed = false;
    await Promise.all([...this.bySymbol.keys()].map(async symbol => {
      try {
        this.mergeStored(symbol, await log.load(symbol));
      } catch (error) {
        failed = true;
        if (!this.loggedRestoreFailure) {
          this.loggedRestoreFailure = true;
          this.options.log?.('Restoring minute bars failed', error);
        }
      }
    }));
    if (failed) return;
    this.restored = true;
    this.loggedRestoreFailure = false;
  }

  /**
   * Folds stored minutes into the buffer. A minute held in both was split by a restart: the stored
   * part came first, so it gives the open, and the live part keeps the close.
   */
  private mergeStored(symbol: string, stored: EodhdBar[]) {
    const now = this.now();
    const incoming = stored.filter(b =>
      b.time > 0 && b.time <= now && marketOpen(symbol, b.time) && b.high >= b.low && b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close));
    if (!incoming.length) return;
    const byTime = new Map<number, EodhdBar>();
    for (const bar of incoming) byTime.set(bar.time, { ...bar });
    const live = this.minutes.get(symbol) ?? [];
    for (const bar of live) {
      const earlier = byTime.get(bar.time);
      // The forming minute's stored prices came from the previous process, so the counts add up. A
      // minute that has closed here was already saved, and its stored count may include ours.
      const before = earlier?.ticks ?? 0, now = bar.ticks ?? 0;
      const ticks = bar === live.at(-1) ? before + now : Math.max(before, now);
      byTime.set(bar.time, earlier ? { ...bar, open: earlier.open, high: Math.max(earlier.high, bar.high), low: Math.min(earlier.low, bar.low), ticks } : bar);
    }
    const merged = [...byTime.values()].sort((a, b) => a.time - b.time);
    const keepFrom = (merged.at(-1)?.time ?? 0) - this.keepMinutes() * MINUTE;
    const kept = merged.filter(b => b.time >= keepFrom);
    if (kept.length) this.minutes.set(symbol, kept);
  }

  private keepMinutes() { return this.options.keepMinutes ?? EODHD_KEEP_MINUTES; }

  /** Every minute: reconnect a silent stream while the market is open, retry a failed minute restore, and refresh ticker stats. */
  private scheduleWatchdog() {
    this.watchdogTimer = this.timer(() => {
      if (this.stopped) return;
      const now = this.now();
      this.kickRestore();
      if (this.socket && forexOpen(now) && now - this.lastMessageAt > (this.options.staleMs ?? 3 * MINUTE)) {
        this.options.log?.(`No EODHD prices for ${Math.round((now - this.lastMessageAt) / 1000)} s while the market is open; reconnecting`);
        this.attempts++;
        this.connect();
      }
      this.refreshTickerStats();
      this.scheduleWatchdog();
    }, MINUTE);
  }

  private refreshTickerStats() {
    const symbols = [...new Set(this.topics.filter(t => t.kind === 'ticker').map(t => t.symbol))];
    if (symbols.length) void this.options.stats?.refresh(symbols);
  }

  private scheduleReconnect() {
    this.closeSocket();
    if (this.stopped) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempts++, 5)) + Math.floor(Math.random() * 500);
    this.setStatus('reconnecting');
    this.clear(this.reconnectTimer);
    this.reconnectTimer = this.timer(() => { this.reconnectTimer = undefined; this.connect(); }, delay);
  }

  private closeSocket() {
    const socket = this.socket;
    this.socket = null;
    this.subscribed = false;
    if (socket) {
      socket.onopen = socket.onclose = socket.onerror = null;
      socket.onmessage = null;
      try { socket.close(); } catch { /* already closed */ }
    }
  }

  private emit(event: FeedEvent) {
    for (const listener of this.eventListeners) listener(event);
  }

  private setStatus(status: FeedStatus) {
    if (status === this.currentStatus) return;
    this.currentStatus = status;
    for (const listener of this.statusListeners) listener(status);
  }

  private now() { return (this.options.now ?? Date.now)(); }
  private timer(fn: () => void, ms: number) { return (this.options.setTimer ?? setTimeout)(fn, ms); }
  private clear(id: unknown) { if (id !== undefined) (this.options.clearTimer ?? ((t: unknown) => clearTimeout(t as Timer)))(id); }
}
