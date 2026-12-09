import type { FeedEvent, FeedStatus, LiveFeed } from '../../application/ports';
import type { Timeframe } from '../../domain/market-options';
import { normalizeDecimal } from '../../domain/rules';
import type { Candle, Topic } from '../../domain/types';
import { DHAN_SEGMENT, DHAN_SEGMENT_CODE, FOREX, type DhanContract, type DhanContractBook } from './dhan-contracts';
import { FEED_REQUEST, feedRequests, parseFeedMessage, type DhanPacket } from './dhan-feed-parser';
import { tokenExpiry, type DhanCredentials } from './dhan-http';
import { makeTicker, price } from './dhan-rest.provider';
import { bucketStart, nextBucketStart } from '../ist-time';

/** The subset of the WebSocket API the feed uses (lets tests supply a fake). */
export type DhanSocket = {
  readyState: number;
  binaryType: string;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
};

type Options = DhanCredentials & {
  contracts: DhanContractBook;
  /** Latest REST candle for a symbol and timeframe, so a live bar starts from the real open. */
  seed?: (symbol: string, timeframe: Timeframe) => Promise<Candle | null>;
  url?: string;
  createSocket?: (url: string) => DhanSocket;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  debounceMs?: number;
  /** How often to re-check which contract is front month (contracts roll monthly). */
  resyncMs?: number;
  log?: (message: string, error?: unknown) => void;
};

const OPEN = 1;
const MAX_INSTRUMENTS = 5000; // Dhan's per-connection limit
/** Disconnect codes that mean the credentials or subscription are wrong; retrying soon won't help. */
const FATAL_CODES = new Set([806, 807, 808, 809, 810]);
const DISCONNECT_REASON: Record<number, string> = {
  805: 'too many connections or requests', 806: 'Data APIs not subscribed', 807: 'access token expired',
  808: 'authentication failed', 809: 'access token invalid', 810: 'client id invalid',
};

type QuoteState = { ltp: number; open?: number; high?: number; low?: number; prevClose?: number; volume?: number; bid?: number; ask?: number };
type BarState = { candle: Candle; lastVolume: number | null; partial: boolean };

/**
 * One connection to Dhan's live market feed, subscribed in Full mode to the contracts behind the wanted
 * FOREX topics. Dhan streams ticks only, so candles are built here from ticks.
 */
export class DhanLiveFeed implements LiveFeed {
  readonly exchange = FOREX;
  private topics: Topic[] = [];
  private bySecurity = new Map<string, DhanContract>();
  private active = new Set<string>();
  private quotes = new Map<string, QuoteState>();
  private bars = new Map<string, BarState>();
  private seeds = new Map<string, Candle | null>(); // null: requested, not answered yet
  private socket: DhanSocket | null = null;
  private eventListeners: ((e: FeedEvent) => void)[] = [];
  private statusListeners: ((s: FeedStatus) => void)[] = [];
  private currentStatus: FeedStatus = 'idle';
  private syncTimer: unknown;
  private reconnectTimer: unknown;
  private resyncTimer: unknown;
  private liveTimer: unknown;
  private attempts = 0;
  private fatalCode: number | null = null;
  private stopped = false;
  private syncing = false;
  private syncAgain = false;

  constructor(private readonly options: Options) {}

  get status() { return this.currentStatus; }
  onEvent(listener: (e: FeedEvent) => void) { this.eventListeners.push(listener); }
  onStatus(listener: (s: FeedStatus) => void) { this.statusListeners.push(listener); }

  setTopics(topics: Topic[]) {
    this.topics = topics.filter(t => t.exchange === FOREX);
    const wantedBars = new Set(this.topics.flatMap(t => (t.kind === 'candles' ? [`${t.symbol}:${t.timeframe}`] : [])));
    for (const key of this.bars.keys()) if (!wantedBars.has(key)) this.bars.delete(key);
    for (const key of this.seeds.keys()) if (!wantedBars.has(key)) this.seeds.delete(key);
    this.clear(this.syncTimer);
    this.syncTimer = this.timer(() => void this.sync(), this.options.debounceMs ?? 250);
  }

  stop() {
    this.stopped = true;
    this.topics = [];
    [this.syncTimer, this.reconnectTimer, this.resyncTimer, this.liveTimer].forEach(t => this.clear(t));
    this.closeSocket();
    this.setStatus('idle');
  }

  private async sync() {
    if (this.stopped) return;
    if (this.syncing) { this.syncAgain = true; return; }
    this.syncing = true;
    try {
      if (!this.topics.length) {
        this.clear(this.reconnectTimer);
        this.clear(this.resyncTimer);
        this.closeSocket();
        this.setStatus('idle');
        return;
      }
      let contracts: Map<string, DhanContract>;
      try { contracts = await this.options.contracts.contracts(); } catch (error) {
        this.options.log?.('Dhan contracts unavailable; live forex paused', error);
        return this.scheduleReconnect();
      }
      const symbols = new Set(this.topics.map(t => t.symbol));
      const next = new Map<string, DhanContract>();
      for (const symbol of symbols) {
        const c = contracts.get(symbol);
        if (c && next.size < MAX_INSTRUMENTS) next.set(c.securityId, c);
      }
      for (const id of this.bySecurity.keys()) if (!next.has(id)) this.quotes.delete(id);
      this.bySecurity = next;
      this.seedNewBars();
      this.scheduleResync();

      if (!next.size) { this.closeSocket(); return this.setStatus('idle'); }
      if (!this.socket) return this.connect();
      if (this.socket.readyState !== OPEN) return; // onopen syncs
      const add = [...next.keys()].filter(id => !this.active.has(id));
      const remove = [...this.active].filter(id => !next.has(id));
      for (const m of feedRequests(FEED_REQUEST.unsubscribeFull, DHAN_SEGMENT, remove)) this.socket.send(m);
      for (const m of feedRequests(FEED_REQUEST.subscribeFull, DHAN_SEGMENT, add)) this.socket.send(m);
      remove.forEach(id => this.active.delete(id));
      add.forEach(id => this.active.add(id));
    } finally {
      this.syncing = false;
      if (this.syncAgain) { this.syncAgain = false; void this.sync(); }
    }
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
    if (this.fatalCode !== null) return; // waits for the scheduled retry
    // Dhan accepts the WebSocket with an expired token and then drops it without a reason, so check first.
    const expiresAt = tokenExpiry(this.options.accessToken);
    if (expiresAt !== undefined && expiresAt <= this.now()) {
      this.options.log?.(`Dhan access token expired at ${new Date(expiresAt).toISOString()}; live forex is off until DHAN_ACCESS_TOKEN is replaced`);
      return this.onServerDisconnect(807, false);
    }
    this.setStatus(this.attempts ? 'reconnecting' : 'connecting');
    const base = this.options.url ?? 'wss://api-feed.dhan.co';
    const url = `${base}?version=2&token=${encodeURIComponent(this.options.accessToken)}&clientId=${encodeURIComponent(this.options.clientId)}&authType=2`;
    let socket: DhanSocket;
    try {
      socket = this.options.createSocket ? this.options.createSocket(url) : (new WebSocket(url) as unknown as DhanSocket);
      socket.binaryType = 'arraybuffer';
    } catch (error) {
      this.options.log?.('Opening the Dhan feed failed', error);
      return this.scheduleReconnect();
    }
    this.socket = socket;
    this.active.clear();
    socket.onopen = () => {
      if (this.socket !== socket) return;
      void this.sync();
      // Dhan is silent outside market hours; an open connection that stays up is live.
      this.clear(this.liveTimer);
      this.liveTimer = this.timer(() => { if (this.socket === socket && socket.readyState === OPEN) this.markLive(); }, 5_000);
    };
    socket.onclose = event => {
      if (this.socket !== socket) return;
      if (this.attempts === 0 || this.attempts % 10 === 0) this.options.log?.(`Dhan feed closed${event?.code ? ` (${event.code}${event.reason ? `: ${event.reason}` : ''})` : ''}`);
      this.scheduleReconnect();
    };
    socket.onerror = () => { if (this.socket === socket) this.scheduleReconnect(); };
    socket.onmessage = event => { if (this.socket === socket) this.onMessage(event.data); };
  }

  private onMessage(raw: unknown) {
    if (!(raw instanceof ArrayBuffer) && !ArrayBuffer.isView(raw)) return;
    let packets: DhanPacket[];
    try { packets = parseFeedMessage(raw as ArrayBuffer); } catch { return; }
    for (const p of packets) {
      if (p.kind === 'disconnect') { this.onServerDisconnect(p.code); return; }
      if (p.segment !== DHAN_SEGMENT_CODE) continue;
      const contract = this.bySecurity.get(p.securityId);
      if (!contract) continue;
      this.markLive();
      const q = this.quotes.get(p.securityId) ?? { ltp: 0 };
      if (p.kind === 'prevClose') { if (p.prevClose > 0) q.prevClose = p.prevClose; this.quotes.set(p.securityId, q); continue; }
      if (p.kind !== 'ticker' && p.kind !== 'quote' && p.kind !== 'full') continue;
      if (!(p.ltp > 0) || !Number.isFinite(p.ltp)) continue;
      q.ltp = p.ltp;
      if (p.kind !== 'ticker') {
        if (p.open > 0) q.open = p.open;
        if (p.high > 0) q.high = p.high;
        if (p.low > 0) q.low = p.low;
        if (p.volume >= 0) q.volume = p.volume;
      }
      if (p.kind === 'full') { q.bid = p.bid > 0 ? p.bid : undefined; q.ask = p.ask > 0 ? p.ask : undefined; }
      this.quotes.set(p.securityId, q);
      this.emitUpdates(contract, q);
    }
  }

  private emitUpdates(contract: DhanContract, q: QuoteState) {
    const now = this.now();
    for (const topic of this.topics) {
      if (topic.symbol !== contract.symbol) continue;
      if (topic.kind === 'ticker') {
        const ticker = makeTicker({ contract, ...q, time: now });
        if (ticker) this.emit({ type: 'ticker', topic, ticker });
      } else if (topic.kind === 'candles') {
        this.updateBar(topic, contract, q, now);
      }
      // Dhan has no depth or trade stream here; those topics are simply never emitted.
    }
  }

  private updateBar(topic: Topic & { kind: 'candles' }, contract: DhanContract, q: QuoteState, now: number) {
    const key = `${topic.symbol}:${topic.timeframe}`;
    const openTime = bucketStart(now, topic.timeframe);
    const p = price(q.ltp, contract.pricePrecision);
    let bar = this.bars.get(key);
    if (!bar || bar.candle.openTime !== openTime) {
      if (bar && bar.candle.openTime < openTime && !bar.partial) {
        this.emit({ type: 'candle', topic, candle: { ...bar.candle, isClosed: true } });
      }
      const seed = this.seeds.get(key);
      const seeded = seed && seed.openTime === openTime ? seed : null;
      bar = {
        candle: seeded
          ? { ...seeded, isClosed: false }
          : { openTime, closeTime: nextBucketStart(now, topic.timeframe) - 1, open: p, high: p, low: p, close: p, volume: '0', quoteVolume: null, trades: null, isClosed: false },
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
      const delta = bar.lastVolume === null ? 0 : q.volume >= bar.lastVolume ? q.volume - bar.lastVolume : q.volume; // day volume resets each session
      c.volume = normalizeDecimal(String(Number(c.volume) + delta));
      bar.lastVolume = q.volume;
    }
    this.emit({ type: 'candle', topic, candle: { ...c } });
  }

  private onServerDisconnect(code: number, fromServer = true) {
    const reason = DISCONNECT_REASON[code] ?? 'unknown reason';
    if (fromServer) this.options.log?.(`Dhan feed disconnected by the server: ${code} (${reason})`);
    if (FATAL_CODES.has(code)) {
      this.fatalCode = code;
      // Credentials don't fix themselves; try again in 5 minutes (e.g. after DHAN_ACCESS_TOKEN is renewed and the server restarted).
      this.closeSocket();
      this.setStatus('reconnecting');
      this.clear(this.reconnectTimer);
      this.reconnectTimer = this.timer(() => { this.fatalCode = null; void this.sync(); }, 300_000);
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect() {
    this.closeSocket();
    if (this.stopped || !this.topics.length) return this.setStatus('idle');
    this.setStatus('reconnecting');
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempts++, 5)) + Math.floor(Math.random() * 500);
    this.clear(this.reconnectTimer);
    this.reconnectTimer = this.timer(() => void this.sync(), delay);
  }

  private scheduleResync() {
    this.clear(this.resyncTimer);
    this.resyncTimer = this.timer(() => void this.sync(), this.options.resyncMs ?? 15 * 60_000);
  }

  private markLive() {
    this.attempts = 0;
    this.setStatus('live');
  }

  private closeSocket() {
    const socket = this.socket;
    this.socket = null;
    this.active.clear();
    this.clear(this.liveTimer);
    if (socket) {
      socket.onopen = socket.onclose = socket.onerror = null;
      socket.onmessage = null;
      try {
        if (socket.readyState === OPEN) socket.send(JSON.stringify({ RequestCode: FEED_REQUEST.disconnect }));
        socket.close();
      } catch { /* already closed */ }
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
