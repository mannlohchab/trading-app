// Live forex from FastForex. With streaming on the plan, one WebSocket (wss://fastforex.wsdx.io,
// "fx1s" stream: at most one bid/ask per second per pair) carries up to `maxStreamPairs` pairs;
// any other wanted pair, or every pair without streaming, is polled from /fx/quote, slowly, to
// protect the monthly call quota. Prices drive the tickers and live candles (built from the bid).
// Wanted pairs are the ones behind FOREX topics plus the ones the market list asked for recently.
import type { FeedEvent, FeedStatus, LiveFeed } from '../../application/ports';
import type { Timeframe } from '../../domain/market-options';
import type { Candle, Topic } from '../../domain/types';
import { bucketStart, nextBucketStart, UTC_OFFSET_MS } from '../ist-time';
import { LiveCandleBuilder } from '../live-candles';
import { FASTFOREX_LISTINGS, FOREX_EXCHANGE, type FastForexListing } from './fastforex-catalog';
import type { FastForexHttp, FastForexQuote } from './fastforex-http';
import { makeTicker, price, type DailyStats, type FastForexPriceSource } from './fastforex-rest.provider';

/** The subset of the WebSocket API the feed uses (lets tests supply a fake). */
export type FastForexSocket = {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
};

export const FASTFOREX_STREAM_URL = 'wss://fastforex.wsdx.io';

type Options = {
  apiKey: string;
  http: FastForexHttp;
  /** The plan includes WebSocket streaming. */
  streaming: boolean;
  /** Pairs per streaming connection on the plan (FastForex's standard allowance is 5). */
  maxStreamPairs?: number;
  /** How often pairs that are not streamed are polled. */
  pollMs?: number;
  listings?: FastForexListing[];
  /** Daily stats for tickers: the cached value, and a refresh for symbols that need one. */
  stats?: { cached(symbol: string): DailyStats | undefined; refresh(symbols: string[]): Promise<void> };
  seed?: (symbol: string, timeframe: Timeframe) => Promise<Candle | null>;
  url?: string;
  createSocket?: (url: string) => FastForexSocket;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  debounceMs?: number;
  /** How long pairs stay wanted after the market list last asked for their tickers. */
  quoteHoldMs?: number;
  /** How often to log the remaining monthly quota while the feed is in use. */
  quotaCheckMs?: number;
  log?: (message: string, error?: unknown) => void;
  info?: (message: string) => void;
};

const OPEN = 1;

export class FastForexLiveFeed implements LiveFeed, FastForexPriceSource {
  readonly exchange = FOREX_EXCHANGE;
  private readonly bySymbol: Map<string, FastForexListing>;
  private readonly candles: LiveCandleBuilder;
  private topics: Topic[] = [];
  private holds = new Map<string, number>();
  private quoteBook = new Map<string, FastForexQuote>();
  private socket: FastForexSocket | null = null;
  /** Pairs the current socket was opened for. */
  private socketPairs: string[] = [];
  private streamLive = false;
  /** Pairs that should be streamed now (the socket may still be connecting or waiting to reconnect). */
  private streamTarget: string[] = [];
  /** No new connection before this time (reconnect backoff). */
  private reconnectAt = 0;
  /** Set while streaming is unavailable (not on the plan, or the key was refused). */
  private streamPausedUntil = 0;
  private pollPairs: string[] = [];
  private pollOk: boolean | null = null;
  private pollTimer: unknown;
  private polling = false;
  private syncTimer: unknown;
  private reconnectTimer: unknown;
  private holdTimer: unknown;
  private attempts = 0;
  private lastQuotaCheck = -Infinity;
  private eventListeners: ((e: FeedEvent) => void)[] = [];
  private statusListeners: ((s: FeedStatus) => void)[] = [];
  private currentStatus: FeedStatus = 'idle';
  private stopped = false;

  constructor(private readonly options: Options) {
    this.bySymbol = new Map((options.listings ?? FASTFOREX_LISTINGS).map(l => [l.symbol, l]));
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
    const tickerSymbols = [...new Set(this.topics.filter(t => t.kind === 'ticker').map(t => t.symbol))];
    if (tickerSymbols.length) void this.options.stats?.refresh(tickerSymbols);
    this.clear(this.syncTimer);
    this.syncTimer = this.timer(() => this.sync(), this.options.debounceMs ?? 250);
  }

  /** Latest bid/ask for symbols, for REST tickers. Pairs with no price yet are fetched once now. */
  async prices(symbols: string[]): Promise<Map<string, FastForexQuote>> {
    const wanted = symbols.filter(s => this.bySymbol.has(s));
    const until = this.now() + (this.options.quoteHoldMs ?? 10 * 60_000);
    let added = false;
    for (const s of wanted) {
      if (!this.holds.has(s)) added = true;
      this.holds.set(s, until);
    }
    if (added) this.sync();
    this.scheduleHoldSweep();
    const missing = wanted.filter(s => !this.quoteBook.has(s));
    if (missing.length) {
      const quotes = await this.options.http.quotes(missing);
      for (const [symbol, q] of quotes) if (this.bySymbol.has(symbol) && !this.quoteBook.has(symbol)) this.onPrice(symbol, q);
    }
    const out = new Map<string, FastForexQuote>();
    for (const s of wanted) {
      const q = this.quoteBook.get(s);
      if (q) out.set(s, q);
    }
    return out;
  }

  stop() {
    this.stopped = true;
    this.topics = [];
    this.holds.clear();
    [this.syncTimer, this.reconnectTimer, this.holdTimer].forEach(t => this.clear(t));
    this.stopPolling();
    this.closeSocket();
    this.streamTarget = [];
    this.setStatus('idle');
  }

  private wanted(): string[] {
    const now = this.now();
    for (const [s, until] of this.holds) if (until <= now) this.holds.delete(s);
    return [...new Set([...this.topics.map(t => t.symbol), ...this.holds.keys()])];
  }

  private sync() {
    if (this.stopped) return;
    const wanted = this.wanted();
    if (!wanted.length) {
      if (this.socket || this.pollPairs.length) this.options.info?.('Live feed stopped: no FOREX pairs are wanted');
      this.clear(this.reconnectTimer);
      this.reconnectAt = 0;
      this.closeSocket();
      this.stopPolling();
      this.streamTarget = [];
      return this.setStatus('idle');
    }
    this.checkQuota();
    const canStream = this.options.streaming && this.now() >= this.streamPausedUntil;
    const streamed = canStream ? wanted.slice(0, Math.max(0, this.options.maxStreamPairs ?? 5)) : [];
    const polled = wanted.filter(s => !streamed.includes(s));

    this.streamTarget = streamed;
    // FastForex has no unsubscribe: a different set of streamed pairs means a new connection.
    if (streamed.join(',') !== this.socketPairs.join(',')) {
      this.closeSocket();
      if (streamed.length && this.now() >= this.reconnectAt) this.connect(streamed);
    }
    if (polled.join(',') !== this.pollPairs.join(',')) {
      const starting = !this.pollPairs.length;
      const unpriced = polled.some(s => !this.quoteBook.has(s));
      this.pollPairs = polled;
      if (polled.length) {
        this.options.info?.(`Polling ${polled.length} pair(s) every ${Math.round((this.options.pollMs ?? 60_000) / 1000)} s: ${polled.join(', ')}`);
        if (starting || unpriced) void this.poll();
        if (starting) this.schedulePoll();
      } else {
        this.stopPolling();
      }
    }
    this.updateStatus();
  }

  private connect(pairs: string[]) {
    this.socketPairs = pairs;
    this.streamLive = false;
    let socket: FastForexSocket;
    try {
      const url = this.options.url ?? FASTFOREX_STREAM_URL;
      socket = this.options.createSocket ? this.options.createSocket(url) : (new WebSocket(url) as unknown as FastForexSocket);
    } catch (error) {
      this.options.log?.('Opening the FastForex stream failed', error instanceof Error ? error.message : undefined);
      return this.scheduleReconnect();
    }
    this.socket = socket;
    socket.onclose = event => {
      if (this.socket !== socket) return;
      if (this.attempts === 0 || this.attempts % 10 === 0) this.options.log?.(`FastForex stream closed${event?.code ? ` (${event.code}${event.reason ? `: ${event.reason}` : ''})` : ''}`);
      this.scheduleReconnect();
    };
    socket.onerror = () => { if (this.socket === socket) this.scheduleReconnect(); };
    socket.onmessage = event => { if (this.socket === socket) this.onMessage(socket, event.data); };
  }

  private onMessage(socket: FastForexSocket, raw: unknown) {
    const text = typeof raw === 'string' ? raw : raw instanceof ArrayBuffer || ArrayBuffer.isView(raw) ? new TextDecoder().decode(raw as ArrayBuffer) : null;
    if (text === null) return;
    let msg: any;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const status = Number(msg.status);
    const reason = String(msg.msg ?? '').slice(0, 200);
    switch (msg.op) {
      case 'price': {
        const symbol = String(msg.sym ?? '').replace('/', '');
        const bid = Number(msg.bid);
        const ask = Number(msg.ask);
        if (!this.bySymbol.has(symbol) || !(bid > 0)) return;
        const tsp = Number(msg.tsp);
        this.onPrice(symbol, { bid, ask: ask > 0 ? ask : bid, time: Number.isFinite(tsp) && tsp > 0 ? tsp : this.now() });
        return;
      }
      case 'connect':
        socket.send(JSON.stringify({ op: 'auth', key: this.options.apiKey }));
        return;
      case 'auth':
        if (status === 200) {
          socket.send(JSON.stringify({ op: 'subscribe', stream: 'fx1s', pairs: this.socketPairs }));
        } else {
          this.pauseStream(`FastForex refused the stream login (${status}${reason ? `: ${reason}` : ''}); check FASTFOREX_API_KEY`, 300_000);
        }
        return;
      case 'subscribe':
        if (status === 200 || status === 429) {
          this.streamLive = true;
          this.attempts = 0;
          this.options.info?.(`Stream connected: ${this.socketPairs.join(', ')}`);
          // The server streams as many pairs as the plan allows and says so; the rest get no prices.
          if (status === 429) this.options.log?.(`FastForex capped the streamed pairs (${reason}); set FASTFOREX_STREAM_MAX_PAIRS to your plan's allowance`);
          this.updateStatus();
        } else if (status === 403) {
          this.pauseStream(`This FastForex plan has no streaming (${reason}); polling every pair instead. Set FASTFOREX_STREAMING=false if that is expected`, 30 * 60_000);
        } else {
          this.options.log?.(`FastForex refused the subscription (${status}${reason ? `: ${reason}` : ''})`);
          this.scheduleReconnect();
        }
        return;
      default:
        return;
    }
  }

  private onPrice(symbol: string, q: FastForexQuote) {
    this.quoteBook.set(symbol, q);
    const listing = this.bySymbol.get(symbol)!;
    const now = this.now();
    for (const topic of this.topics) {
      if (topic.symbol !== symbol) continue;
      if (topic.kind === 'ticker') {
        const ticker = makeTicker(listing, q, this.options.stats?.cached(symbol), now);
        if (ticker) this.emit({ type: 'ticker', topic, ticker });
      } else if (topic.kind === 'candles') {
        this.candles.update(topic, price(q.bid, listing.precision), q.time);
      }
    }
  }

  private async poll() {
    if (this.polling || !this.pollPairs.length) return;
    this.polling = true;
    try {
      const quotes = await this.options.http.quotes(this.pollPairs);
      for (const [symbol, q] of quotes) if (this.bySymbol.has(symbol)) this.onPrice(symbol, q);
      if (this.pollOk === false) this.options.info?.('Polling recovered');
      this.pollOk = true;
    } catch (error) {
      if (this.pollOk !== false) this.options.log?.('Polling FastForex quotes failed', error instanceof Error ? error.message : error);
      this.pollOk = false;
    } finally {
      this.polling = false;
      this.updateStatus();
    }
  }

  private schedulePoll() {
    this.clear(this.pollTimer);
    this.pollTimer = this.timer(() => {
      this.pollTimer = undefined;
      if (!this.pollPairs.length || this.stopped) return;
      void this.poll();
      this.schedulePoll();
    }, this.options.pollMs ?? 60_000);
  }

  private stopPolling() {
    this.clear(this.pollTimer);
    this.pollTimer = undefined;
    this.pollPairs = [];
    this.pollOk = null;
  }

  private pauseStream(message: string, ms: number) {
    this.options.log?.(message);
    this.streamPausedUntil = this.now() + ms;
    this.closeSocket();
    this.clear(this.reconnectTimer);
    this.reconnectAt = 0;
    this.sync(); // the pairs move to polling
    this.reconnectTimer = this.timer(() => this.sync(), ms);
  }

  private scheduleReconnect() {
    this.closeSocket();
    if (this.stopped || !this.wanted().length) return this.updateStatus();
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempts++, 5)) + Math.floor(Math.random() * 500);
    this.reconnectAt = this.now() + delay;
    this.clear(this.reconnectTimer);
    this.reconnectTimer = this.timer(() => { this.reconnectAt = 0; this.sync(); }, delay);
    this.updateStatus();
  }

  /** Logs the calls left this month, at most every 6 hours while the feed is in use. */
  private checkQuota() {
    const now = this.now();
    if (now - this.lastQuotaCheck < (this.options.quotaCheckMs ?? 6 * 3_600_000)) return;
    this.lastQuotaCheck = now;
    this.options.http.remainingQuota().then(q => {
      if (!q) return;
      const message = `Monthly quota: ${q.remaining.toLocaleString('en-US')} of ${q.monthly.toLocaleString('en-US')} calls left`;
      if (q.remaining < q.monthly * 0.1) this.options.log?.(message); else this.options.info?.(message);
    }).catch(() => { /* usage is informational */ });
  }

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

  private updateStatus() {
    if (!this.wanted().length) return this.setStatus('idle');
    const streaming = this.streamTarget.length > 0;
    const streamOk = !streaming || this.streamLive;
    const pollingOk = !this.pollPairs.length || this.pollOk === true;
    if (streamOk && pollingOk) return this.setStatus('live');
    const failed = (streaming && !this.streamLive && this.attempts > 0) || this.pollOk === false;
    this.setStatus(failed ? 'reconnecting' : 'connecting');
  }

  private closeSocket() {
    const socket = this.socket;
    this.socket = null;
    this.socketPairs = [];
    this.streamLive = false;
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
