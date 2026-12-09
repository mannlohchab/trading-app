// One connection to TrueData's real-time feed (wss://push.truedata.in:<port>), JSON messages.
// It subscribes to the symbols behind the wanted NSE topics plus the ones the market list asked for
// recently, keeps each symbol's session quote (from the touchline and every tick), and builds live
// candles from ticks. TrueData allows one live connection per login, so it connects only while
// something is wanted and disconnects when nothing is.
import { ProviderUnavailableError } from '../../application/errors';
import type { FeedEvent, FeedStatus, LiveFeed } from '../../application/ports';
import type { Timeframe } from '../../domain/market-options';
import { normalizeDecimal } from '../../domain/rules';
import type { Candle, Topic } from '../../domain/types';
import { bucketStart, nextBucketStart, parseIstDateTime } from '../ist-time';
import { NSE_EXCHANGE, NSE_SESSION_ANCHOR_MINUTES, TRUEDATA_NSE_LISTINGS, type TrueDataListing } from './truedata-catalog';
import { makeTicker, price, type TrueDataQuote, type TrueDataQuoteSource } from './truedata-rest.provider';

/** The subset of the WebSocket API the feed uses (lets tests supply a fake). */
export type TrueDataSocket = {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
};

export type TrueDataFeedCredentials = { user: string; password: string; port: number; url?: string };

type Options = TrueDataFeedCredentials & {
  listings?: TrueDataListing[];
  /** Latest REST candle for a symbol and timeframe, so a live bar starts from the real open. */
  seed?: (symbol: string, timeframe: Timeframe) => Promise<Candle | null>;
  createSocket?: (url: string) => TrueDataSocket;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  debounceMs?: number;
  /** How long symbols stay subscribed after the market list last asked for their tickers. */
  quoteHoldMs?: number;
  /** How long `quotes()` waits for the touchline of newly subscribed symbols. */
  quoteWaitMs?: number;
  /** Reconnect when nothing (not even a heartbeat) arrives for this long. */
  silenceMs?: number;
  /** Problems (refusals, drops, silence). */
  log?: (message: string, error?: unknown) => void;
  /** Normal events: connected, subscriptions, disconnected when idle. */
  info?: (message: string) => void;
};

const OPEN = 1;
export const TRUEDATA_FEED_URL = 'wss://push.truedata.in';
const WELCOME = 'TrueData Real Time Data Service';
/** Symbols per addsymbol/removesymbol message (TrueData's clients use the same, to stay under 65,000 characters). */
const CHUNK = 1500;

type BarState = { candle: Candle; lastVolume: number | null; partial: boolean };
type Waiter = { symbols: string[]; resolve: () => void };

const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** Messages to (un)subscribe `symbols`, in chunks. */
export function symbolRequests(method: 'addsymbol' | 'removesymbol', symbols: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < symbols.length; i += CHUNK) out.push(JSON.stringify({ method, symbols: symbols.slice(i, i + CHUNK) }));
  return out;
}

/** Touchline row: [symbol, symbolId, time, ltp, tickVolume, atp, totalVolume, open, high, low, prevClose, oi, prevOi, turnover, bid, bidQty, ask, askQty]. */
export function quoteFromTouchline(row: unknown[]): TrueDataQuote | null {
  const ltp = num(row[3]);
  if (ltp === undefined || !(ltp > 0)) return null;
  return {
    ltp, volume: num(row[6]), open: num(row[7]), high: num(row[8]), low: num(row[9]), prevClose: num(row[10]),
    turnover: num(row[13]), bid: num(row[14]), ask: num(row[16]),
  };
}

/** Trade tick: [symbolId, time, ltp, ltq, atp, totalVolume, open, high, low, prevClose, oi, prevOi, turnover, special, seq, bid?, bidQty?, ask?, askQty?]. */
export function applyTick(previous: TrueDataQuote | undefined, row: unknown[]): TrueDataQuote | null {
  const ltp = num(row[2]);
  if (ltp === undefined || !(ltp > 0)) return null;
  const keep = (v: number | undefined, old: number | undefined) => (v !== undefined && v > 0 ? v : old);
  return {
    ltp,
    volume: num(row[5]) ?? previous?.volume,
    open: keep(num(row[6]), previous?.open),
    high: keep(num(row[7]), previous?.high),
    low: keep(num(row[8]), previous?.low),
    prevClose: keep(num(row[9]), previous?.prevClose),
    turnover: num(row[12]) ?? previous?.turnover,
    // Bid and ask are only in ticks when the subscription includes them.
    bid: row.length > 15 ? num(row[15]) : previous?.bid,
    ask: row.length > 17 ? num(row[17]) : previous?.ask,
  };
}

export class TrueDataLiveFeed implements LiveFeed, TrueDataQuoteSource {
  readonly exchange = NSE_EXCHANGE;
  private readonly bySymbol: Map<string, TrueDataListing>;
  private readonly byTdSymbol: Map<string, TrueDataListing>;
  private topics: Topic[] = [];
  /** Symbol → when the market list stops needing it. */
  private holds = new Map<string, number>();
  private idToSymbol = new Map<string, string>();
  private active = new Set<string>(); // TrueData symbols subscribed on this connection
  private quoteBook = new Map<string, TrueDataQuote>();
  private bars = new Map<string, BarState>();
  private seeds = new Map<string, Candle | null>(); // null: requested, not answered yet
  private waiters: Waiter[] = [];
  private socket: TrueDataSocket | null = null;
  private ready = false;
  private maxSymbols = Infinity;
  private lastMessageAt = 0;
  private eventListeners: ((e: FeedEvent) => void)[] = [];
  private statusListeners: ((s: FeedStatus) => void)[] = [];
  private currentStatus: FeedStatus = 'idle';
  private syncTimer: unknown;
  private reconnectTimer: unknown;
  private holdTimer: unknown;
  private watchdogTimer: unknown;
  private attempts = 0;
  private fatalReason: string | null = null;
  private stopped = false;

  constructor(private readonly options: Options) {
    const listings = options.listings ?? TRUEDATA_NSE_LISTINGS;
    this.bySymbol = new Map(listings.map(l => [l.symbol, l]));
    this.byTdSymbol = new Map(listings.map(l => [l.tdSymbol, l]));
  }

  get status() { return this.currentStatus; }
  onEvent(listener: (e: FeedEvent) => void) { this.eventListeners.push(listener); }
  onStatus(listener: (s: FeedStatus) => void) { this.statusListeners.push(listener); }

  setTopics(topics: Topic[]) {
    this.topics = topics.filter(t => t.exchange === NSE_EXCHANGE && this.bySymbol.has(t.symbol) && (t.kind === 'ticker' || t.kind === 'candles'));
    const wantedBars = new Set(this.topics.flatMap(t => (t.kind === 'candles' ? [`${t.symbol}:${t.timeframe}`] : [])));
    for (const key of this.bars.keys()) if (!wantedBars.has(key)) this.bars.delete(key);
    for (const key of this.seeds.keys()) if (!wantedBars.has(key)) this.seeds.delete(key);
    this.clear(this.syncTimer);
    this.syncTimer = this.timer(() => this.sync(), this.options.debounceMs ?? 250);
  }

  /** Session quotes for app symbols, subscribing to them first if needed. Used for REST tickers. */
  async quotes(symbols: string[]): Promise<Map<string, TrueDataQuote>> {
    const wanted = symbols.filter(s => this.bySymbol.has(s));
    if (this.fatalReason) throw new ProviderUnavailableError(`TrueData live feed unavailable: ${this.fatalReason}`, 60_000);
    const until = this.now() + (this.options.quoteHoldMs ?? 10 * 60_000);
    let added = false;
    for (const s of wanted) {
      if (!this.holds.has(s)) added = true;
      this.holds.set(s, until);
    }
    if (added || !this.socket) this.sync();
    this.scheduleHoldSweep();

    const missing = () => wanted.filter(s => !this.quoteBook.has(s));
    if (missing().length) {
      await new Promise<void>(resolve => {
        const waiter: Waiter = { symbols: wanted, resolve: () => { this.clear(timeout); resolve(); } };
        const timeout = this.timer(() => { this.waiters = this.waiters.filter(w => w !== waiter); resolve(); }, this.options.quoteWaitMs ?? 6_000);
        this.waiters.push(waiter);
      });
    }
    const out = new Map<string, TrueDataQuote>();
    for (const s of wanted) {
      const q = this.quoteBook.get(s);
      if (q) out.set(s, q);
    }
    if (!out.size && wanted.length) {
      throw new ProviderUnavailableError(this.fatalReason ? `TrueData live feed unavailable: ${this.fatalReason}` : 'TrueData quotes have not arrived yet', 5_000);
    }
    return out;
  }

  stop() {
    this.stopped = true;
    this.topics = [];
    this.holds.clear();
    [this.syncTimer, this.reconnectTimer, this.holdTimer, this.watchdogTimer].forEach(t => this.clear(t));
    this.closeSocket();
    this.releaseWaiters();
    this.setStatus('idle');
  }

  /** The TrueData symbols wanted now: topics first, then recent ticker requests, up to the account's limit. */
  private wantedSymbols(): string[] {
    const now = this.now();
    for (const [s, until] of this.holds) if (until <= now) this.holds.delete(s);
    const symbols = new Set<string>([...this.topics.map(t => t.symbol), ...this.holds.keys()]);
    return [...symbols].slice(0, this.maxSymbols).map(s => this.bySymbol.get(s)!.tdSymbol);
  }

  private sync() {
    if (this.stopped) return;
    const wanted = this.wantedSymbols();
    if (!wanted.length) {
      this.clear(this.reconnectTimer);
      if (this.socket) this.options.info?.('Live feed disconnected: no NSE symbols are wanted');
      this.closeSocket();
      this.releaseWaiters();
      return this.setStatus('idle');
    }
    this.seedNewBars();
    if (this.fatalReason) return; // waits for the scheduled retry
    if (!this.socket) return this.connect();
    if (!this.ready || this.socket.readyState !== OPEN) return; // the welcome message syncs
    const next = new Set(wanted);
    const add = wanted.filter(s => !this.active.has(s));
    const remove = [...this.active].filter(s => !next.has(s));
    for (const m of symbolRequests('removesymbol', remove)) this.socket.send(m);
    for (const m of symbolRequests('addsymbol', add)) this.socket.send(m);
    if (add.length || remove.length) {
      this.options.info?.(`Live feed subscriptions: ${next.size} symbol(s)${add.length ? `, added ${add.join(', ')}` : ''}${remove.length ? `, removed ${remove.join(', ')}` : ''}`);
    }
    remove.forEach(s => {
      this.active.delete(s);
      const symbol = this.byTdSymbol.get(s)?.symbol;
      if (symbol) this.quoteBook.delete(symbol);
    });
    add.forEach(s => this.active.add(s));
  }

  private seedNewBars() {
    const seed = this.options.seed;
    if (!seed) return;
    for (const t of this.topics) {
      if (t.kind !== 'candles') continue;
      const key = `${t.symbol}:${t.timeframe}`;
      if (this.seeds.has(key) || this.bars.get(key)?.partial === false) continue;
      this.seeds.set(key, null);
      seed(t.symbol, t.timeframe).then(candle => {
        if (!candle || !this.seeds.has(key)) return;
        this.seeds.set(key, candle);
        const bar = this.bars.get(key);
        if (bar?.partial && bar.candle.openTime === candle.openTime) {
          const c = bar.candle;
          bar.candle = {
            ...c, open: candle.open,
            high: Number(candle.high) > Number(c.high) ? candle.high : c.high,
            low: Number(candle.low) < Number(c.low) ? candle.low : c.low,
            volume: Number(candle.volume) > Number(c.volume) ? candle.volume : c.volume,
          };
          bar.partial = false;
        }
      }).catch(error => this.options.log?.(`Seeding the live ${key} candle failed`, error));
    }
  }

  private connect() {
    this.setStatus(this.attempts ? 'reconnecting' : 'connecting');
    const base = (this.options.url ?? TRUEDATA_FEED_URL).replace(/\/$/, '');
    // The URL carries the password: it is never logged.
    const url = `${base}:${this.options.port}?user=${encodeURIComponent(this.options.user)}&password=${encodeURIComponent(this.options.password)}`;
    let socket: TrueDataSocket;
    try {
      socket = this.options.createSocket ? this.options.createSocket(url) : (new WebSocket(url) as unknown as TrueDataSocket);
    } catch (error) {
      this.options.log?.('Opening the TrueData feed failed', error instanceof Error ? error.message : undefined);
      return this.scheduleReconnect();
    }
    this.socket = socket;
    this.ready = false;
    this.active.clear();
    this.idToSymbol.clear();
    this.lastMessageAt = this.now();
    socket.onclose = event => {
      if (this.socket !== socket) return;
      if (this.attempts === 0 || this.attempts % 10 === 0) this.options.log?.(`TrueData feed closed${event?.code ? ` (${event.code}${event.reason ? `: ${event.reason}` : ''})` : ''}`);
      this.scheduleReconnect();
    };
    socket.onerror = () => { if (this.socket === socket) this.scheduleReconnect(); };
    socket.onmessage = event => { if (this.socket === socket) this.onMessage(event.data); };
    this.watch(socket);
  }

  private onMessage(raw: unknown) {
    const text = typeof raw === 'string' ? raw : raw instanceof ArrayBuffer || ArrayBuffer.isView(raw) ? new TextDecoder().decode(raw as ArrayBuffer) : null;
    if (text === null) return;
    let msg: any;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    this.lastMessageAt = this.now();

    if (Array.isArray(msg.trade)) return this.onTick(msg.trade);
    if (msg.success === false) {
      const reason = String(msg.message ?? 'request refused').slice(0, 200);
      // Refused before the welcome: bad login, expired plan or another connection on this login.
      if (!this.ready) return this.onFatal(reason);
      this.options.log?.(`TrueData refused a request: ${reason}`);
      return;
    }
    if (msg.success !== true) return; // bar1min/bar5min/bidask streams are not used
    switch (msg.message) {
      case WELCOME: {
        this.ready = true;
        const max = Number(msg.maxsymbols);
        if (Number.isFinite(max) && max > 0) this.maxSymbols = max;
        const plan = [
          msg.subscription && `subscription ${msg.subscription}`,
          Number.isFinite(max) && max > 0 && `up to ${max} symbols`,
          msg.segments && `segments ${Array.isArray(msg.segments) ? msg.segments.join('/') : String(msg.segments)}`,
          msg.validity && `valid until ${msg.validity}`,
        ].filter(Boolean).join(', ');
        this.options.info?.(`Live feed connected on port ${this.options.port}${plan ? ` (${plan})` : ''}`);
        this.markLive();
        this.sync();
        return;
      }
      case 'symbols added':
      case 'touchline':
        for (const row of Array.isArray(msg.symbollist) ? msg.symbollist : []) this.onTouchline(row);
        this.resolveWaiters();
        return;
      case 'HeartBeat':
        this.markLive();
        return;
      default:
        return;
    }
  }

  private onTouchline(row: unknown) {
    if (!Array.isArray(row)) return; // TrueData sends null for symbols it does not know
    const listing = this.byTdSymbol.get(String(row[0]));
    if (!listing) return;
    this.idToSymbol.set(String(row[1]), listing.symbol);
    const q = quoteFromTouchline(row);
    if (!q) return;
    this.quoteBook.set(listing.symbol, q);
    // The touchline is a snapshot (possibly from the last session): it updates tickers, not candles.
    const now = this.now();
    for (const topic of this.topics) {
      if (topic.kind !== 'ticker' || topic.symbol !== listing.symbol) continue;
      const ticker = makeTicker(listing.symbol, q, now);
      if (ticker) this.emit({ type: 'ticker', topic, ticker });
    }
  }

  private onTick(row: unknown[]) {
    const symbol = this.idToSymbol.get(String(row[0]));
    if (!symbol) return;
    const q = applyTick(this.quoteBook.get(symbol), row);
    if (!q) return;
    this.quoteBook.set(symbol, q);
    this.markLive();
    const now = this.now();
    const tickTime = typeof row[1] === 'string' ? parseIstDateTime(row[1]) ?? now : now;
    for (const topic of this.topics) {
      if (topic.symbol !== symbol) continue;
      if (topic.kind === 'ticker') {
        const ticker = makeTicker(symbol, q, now);
        if (ticker) this.emit({ type: 'ticker', topic, ticker });
      } else if (topic.kind === 'candles') {
        this.updateBar(topic, q, tickTime);
      }
    }
  }

  private updateBar(topic: Topic & { kind: 'candles' }, q: TrueDataQuote, at: number) {
    const key = `${topic.symbol}:${topic.timeframe}`;
    const anchor = NSE_SESSION_ANCHOR_MINUTES;
    const openTime = bucketStart(at, topic.timeframe, anchor);
    const p = price(q.ltp);
    let bar = this.bars.get(key);
    if (bar && bar.candle.openTime > openTime) return; // a late tick for a bar already passed
    if (!bar || bar.candle.openTime !== openTime) {
      if (bar && !bar.partial) this.emit({ type: 'candle', topic, candle: { ...bar.candle, isClosed: true } });
      const seed = this.seeds.get(key);
      const seeded = seed && seed.openTime === openTime ? seed : null;
      bar = {
        candle: seeded
          ? { ...seeded, isClosed: false }
          : { openTime, closeTime: nextBucketStart(at, topic.timeframe, anchor) - 1, open: p, high: p, low: p, close: p, volume: '0', quoteVolume: null, trades: null, isClosed: false },
        // The tick that opens the bar traded since the previous tick, so its volume belongs here.
        lastVolume: seeded ? null : bar?.lastVolume ?? null,
        // A bar we did not see from its start (first one after subscribing) is never stored as closed.
        partial: !seeded && !bar,
      };
      this.bars.set(key, bar);
    }
    const c = bar.candle;
    if (Number(p) > Number(c.high)) c.high = p;
    if (Number(p) < Number(c.low)) c.low = p;
    c.close = p;
    if (q.volume !== undefined) {
      // Volume in ticks is the day's total; it resets each session.
      const delta = bar.lastVolume === null ? 0 : q.volume >= bar.lastVolume ? q.volume - bar.lastVolume : q.volume;
      c.volume = normalizeDecimal(String(Number(c.volume) + delta));
      bar.lastVolume = q.volume;
    }
    this.emit({ type: 'candle', topic, candle: { ...c } });
  }

  private onFatal(reason: string) {
    this.fatalReason = reason;
    this.options.log?.(`TrueData refused the live connection: ${reason}. Retrying in 5 minutes (check TRUEDATA_USER, TRUEDATA_PASSWORD, TRUEDATA_PORT and that no other process uses this login).`);
    this.closeSocket();
    this.releaseWaiters();
    this.setStatus('reconnecting');
    this.clear(this.reconnectTimer);
    this.reconnectTimer = this.timer(() => { this.fatalReason = null; this.sync(); }, 300_000);
  }

  private scheduleReconnect() {
    this.closeSocket();
    if (this.stopped || !this.wantedSymbols().length) { this.releaseWaiters(); return this.setStatus('idle'); }
    this.setStatus('reconnecting');
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempts++, 5)) + Math.floor(Math.random() * 500);
    this.clear(this.reconnectTimer);
    this.reconnectTimer = this.timer(() => this.sync(), delay);
  }

  /** TrueData sends a heartbeat every few seconds, even outside market hours; silence means a dead link. */
  private watch(socket: TrueDataSocket) {
    const silenceMs = this.options.silenceMs ?? 45_000;
    this.clear(this.watchdogTimer);
    this.watchdogTimer = this.timer(() => {
      if (this.socket !== socket) return;
      if (this.now() - this.lastMessageAt > silenceMs) {
        this.options.log?.('TrueData feed went silent; reconnecting');
        return this.scheduleReconnect();
      }
      this.watch(socket);
    }, Math.max(1_000, Math.floor(silenceMs / 3)));
  }

  /** Drops ticker-only symbols nobody asked about lately, once their hold runs out. */
  private scheduleHoldSweep() {
    if (this.holdTimer !== undefined) return;
    const next = Math.min(...this.holds.values());
    if (!Number.isFinite(next)) return;
    this.holdTimer = this.timer(() => {
      this.holdTimer = undefined;
      this.sync();
      this.scheduleHoldSweep();
    }, Math.max(1_000, next - this.now() + 1));
  }

  private resolveWaiters() {
    this.waiters = this.waiters.filter(w => {
      if (w.symbols.some(s => !this.quoteBook.has(s))) return true;
      w.resolve();
      return false;
    });
  }

  private releaseWaiters() {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach(w => w.resolve());
  }

  private markLive() {
    if (!this.ready) return;
    this.attempts = 0;
    this.setStatus('live');
  }

  private closeSocket() {
    const socket = this.socket;
    this.socket = null;
    this.ready = false;
    this.active.clear();
    this.clear(this.watchdogTimer);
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
