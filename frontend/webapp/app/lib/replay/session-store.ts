// One open replay session: its candles, the replay's moment, the simulated account, and saving all
// of it. A plain class (no React) so the transport, the trading rules and the saving can be tested
// with a fake feed and a fake API; the workspace reads it with useSyncExternalStore and the chart
// listens to its bar events.
import type { ReplayProgress, ReplaySession, ReplayTrade } from "../api/replay";
import type { Candle, Interval } from "../types";
import {
  EMPTY_ENGINE,
  advance,
  cancelOrder as cancelPending,
  closePosition as closeOne,
  equityOf,
  modifyOrder as modifyPending,
  modifyPosition,
  openMarket,
  orderProblem,
  placePending,
  protectionProblem,
  type ClosedTrade,
  type EngineState,
  type OrderKind,
  type PendingOrder,
  type RateFor,
  type ReplayPosition,
  type Side,
} from "./engine";
import { closeAt, spanOf, type FormingBar, type ReplayFeed } from "./feed";
import { contractSpec, conversionRate, type ContractSpec } from "./instrument";

export const REPLAY_SPEEDS = [0.5, 1, 2, 5, 10, 25] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

/** What the chart has to draw. `reset` replaces every candle; `update` adds or completes the last one. */
export type BarEvent =
  | { type: "reset"; bars: Candle[]; precision: number; keepView: boolean }
  | { type: "update"; bar: Candle }
  | { type: "prepend"; bars: Candle[] };

/** Things worth telling the user about as they happen. */
export type ReplayNotice =
  | { kind: "filled"; order: PendingOrder; position: ReplayPosition }
  | { kind: "closed"; trade: ClosedTrade }
  | { kind: "info"; message: string }
  | { kind: "error"; message: string };

export interface ReplayApi {
  getSession(id: string, signal?: AbortSignal): Promise<{ session: ReplaySession; trades: ReplayTrade[] }>;
  saveProgress(id: string, progress: ReplayProgress, options?: { keepalive?: boolean }): Promise<ReplaySession>;
  saveTrades(id: string, trades: ClosedTrade[], progress: ReplayProgress): Promise<{ session: ReplaySession; trades: ReplayTrade[] }>;
  updateTradeJournal(id: string, tradeId: string, patch: { notes?: string; tags?: string[] }): Promise<ReplayTrade>;
  resetSession(id: string, options?: { startTime?: number; startingBalance?: number }): Promise<ReplaySession>;
}

export interface ReplaySnapshot {
  phase: "loading" | "ready" | "error";
  error: string | null;
  session: ReplaySession | null;
  spec: ContractSpec | null;
  timeframe: Interval;
  /** A timeframe change or a jump is loading. */
  busy: boolean;
  /** The replay's moment, Unix ms. */
  cursor: number;
  /** The last revealed candle and its close: the price orders fill at. */
  lastBar: Candle | null;
  price: number | null;
  precision: number;
  engine: EngineState;
  /** Starting balance plus every closed trade. */
  balance: number;
  /** Balance plus open positions at the current price; null without a price or a conversion rate. */
  equity: number | null;
  /** Closed trades, oldest first. */
  trades: ReplayTrade[];
  playing: boolean;
  speed: ReplaySpeed;
  /** No more candles: the replay has reached the present (or the end of the data). */
  atEnd: boolean;
  canStepBack: boolean;
  /** Why stepping back is off, for the tooltip. */
  stepBackHint: string;
  sync: "saved" | "saving" | "error";
  /** The pair that converts profit to the account currency could not be loaded. */
  conversionMissing: boolean;
  pauseOnEvent: boolean;
}

export interface OrderInput {
  side: Side;
  type: OrderKind;
  /** Entry price for limit and stop orders. */
  price?: number;
  quantity: number;
  stopLoss: number | null;
  takeProfit: number | null;
}

const SAVE_DELAY_MS = 1500;
const TRADE_BATCH = 50;
/** Candles kept loaded ahead of the replay. */
const LOOKAHEAD = 200;
/** A jump processes at most this many candles. */
const MAX_JUMP_BARS = 200_000;

const INITIAL: ReplaySnapshot = {
  phase: "loading",
  error: null,
  session: null,
  spec: null,
  timeframe: "1h",
  busy: false,
  cursor: 0,
  lastBar: null,
  price: null,
  precision: 2,
  engine: EMPTY_ENGINE,
  balance: 0,
  equity: null,
  trades: [],
  playing: false,
  speed: 1,
  atEnd: false,
  canStepBack: false,
  stepBackHint: "",
  sync: "saved",
  conversionMissing: false,
  pauseOnEvent: true,
};

const message = (err: unknown) => (err instanceof Error && err.message ? err.message : "Something went wrong.");

export class ReplaySessionStore {
  private snapshot: ReplaySnapshot = INITIAL;
  private readonly listeners = new Set<() => void>();
  private readonly barListeners = new Set<(event: BarEvent) => void>();
  private readonly noticeListeners = new Set<(notice: ReplayNotice) => void>();

  private session: ReplaySession | null = null;
  private spec: ContractSpec | null = null;
  private feed: ReplayFeed | null = null;
  private conversionFeed: ReplayFeed | null = null;
  /** Daily closes of the conversion pair (crosses only). */
  private daily: Candle[] = [];
  private conversionMissing = false;

  private timeframe: Interval = "1h";
  private cursor = 0;
  private precision = 2;
  private history: Candle[] = [];
  private forming: FormingBar | null = null;
  private future: Candle[] = [];
  /** No candles exist after the loaded ones. */
  private dataEnd = false;
  private loadingForward: Promise<void> | null = null;
  private loadingOlder = false;
  private noOlder = false;

  private engine: EngineState = EMPTY_ENGINE;
  private trades: ReplayTrade[] = [];
  private unsaved: ClosedTrade[] = [];
  private savingTrades = false;
  private dirty = false;
  private sync: ReplaySnapshot["sync"] = "saved";
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = 3000;

  private phase: ReplaySnapshot["phase"] = "loading";
  private error: string | null = null;
  private busy = false;
  private playing = false;
  private speed: ReplaySpeed = 1;
  private pauseOnEvent = true;
  private playTimer: ReturnType<typeof setInterval> | null = null;
  /** Bumped whenever the candle set is replaced, so late loads for an old set are dropped. */
  private generation = 0;
  private disposed = false;

  constructor(
    private readonly deps: {
      api: ReplayApi;
      /** The candle feed of a pair on the session's exchange. */
      feedFor: (symbol: string, exchange: string) => ReplayFeed;
      now?: () => number;
    },
  ) {}

  // ---- Subscriptions --------------------------------------------------------------------------------

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  /** Chart events. A new listener is sent the current candles straight away. */
  onBars(listener: (event: BarEvent) => void) {
    this.barListeners.add(listener);
    if (this.phase === "ready") listener({ type: "reset", bars: this.shownBars(), precision: this.precision, keepView: false });
    return () => {
      this.barListeners.delete(listener);
    };
  }

  onNotice(listener: (notice: ReplayNotice) => void) {
    this.noticeListeners.add(listener);
    return () => {
      this.noticeListeners.delete(listener);
    };
  }

  private notify(notice: ReplayNotice) {
    this.noticeListeners.forEach((l) => l(notice));
  }

  private emitBars(event: BarEvent) {
    this.barListeners.forEach((l) => l(event));
  }

  private emitReset(keepView = false) {
    this.emitBars({ type: "reset", bars: this.shownBars(), precision: this.precision, keepView });
  }

  /** Candles on the chart: history plus what has formed of the candle the replay is inside. */
  private shownBars(): Candle[] {
    return this.forming?.partial ? [...this.history, this.forming.partial] : this.history.slice();
  }

  private lastBar(): Candle | null {
    return this.forming?.partial ?? this.history.at(-1) ?? null;
  }

  private rateAt(time: number): RateFor {
    const spec = this.spec;
    if (!spec) return () => NaN;
    const pairPrice = spec.conversion.kind === "pair" ? closeAt(this.daily, time) : null;
    return (price) => conversionRate(spec.conversion, price, pairPrice);
  }

  /** Average high–low range of the last `count` revealed candles: a yardstick for a first stop. */
  averageRange(count = 14): number | null {
    const bars = this.history.slice(-count);
    if (!bars.length) return null;
    return bars.reduce((sum, b) => sum + (b.high - b.low), 0) / bars.length;
  }

  /** Quote → account currency rate for a trade closed at `price` right now. */
  rate(price: number): number {
    return this.rateAt(this.cursor)(price);
  }

  private balance(): number {
    return (this.session?.startingBalance ?? 0) + this.trades.reduce((sum, t) => sum + t.pnl, 0);
  }

  private stepBackState(): { ok: boolean; hint: string } {
    const last = this.history.at(-1);
    if (this.phase !== "ready" || this.busy || !last || !this.session) return { ok: false, hint: "" };
    if (this.engine.positions.length || this.engine.orders.length) return { ok: false, hint: "Rewinding is off while a trade or an order is open" };
    if (this.forming || last.time < this.session.startTime) return { ok: false, hint: "This is where the session started" };
    if (this.engine.lockTime !== null && last.time < this.engine.lockTime) return { ok: false, hint: "The replay cannot rewind past your last trade" };
    return { ok: true, hint: "" };
  }

  private publish() {
    const last = this.lastBar();
    const price = last?.close ?? null;
    const balance = this.balance();
    const equity = price === null ? null : equityOf(balance, this.engine.positions, price, this.rateAt(this.cursor));
    const back = this.stepBackState();
    this.snapshot = {
      phase: this.phase,
      error: this.error,
      session: this.session,
      spec: this.spec,
      timeframe: this.timeframe,
      busy: this.busy,
      cursor: this.cursor,
      lastBar: last,
      price,
      precision: this.precision,
      engine: this.engine,
      balance,
      equity: equity !== null && Number.isFinite(equity) ? equity : null,
      trades: this.trades,
      playing: this.playing,
      speed: this.speed,
      atEnd: this.dataEnd && !this.future.length && !this.forming,
      canStepBack: back.ok,
      stepBackHint: back.hint,
      sync: this.sync,
      conversionMissing: this.conversionMissing,
      pauseOnEvent: this.pauseOnEvent,
    };
    this.listeners.forEach((l) => l());
  }

  // ---- Loading --------------------------------------------------------------------------------------

  async load(id: string, signal?: AbortSignal) {
    // A store that was closed can be opened again (React runs effects twice in development).
    this.disposed = false;
    this.setPlaying(false);
    this.phase = "loading";
    this.error = null;
    this.publish();
    try {
      const { session, trades } = await this.deps.api.getSession(id, signal);
      if (this.disposed || signal?.aborted) return;
      this.session = session;
      // The account currency was fixed when the session was created: a cross converts through its
      // dollar pair only when the session is counted in dollars.
      const spec = contractSpec(session.symbol, session.exchange, () => session.currency === "USD");
      this.spec = { ...spec, currency: session.currency };
      this.feed = this.deps.feedFor(session.symbol, session.exchange);
      this.timeframe = session.timeframe;
      this.cursor = session.cursorTime;
      this.engine = { ...EMPTY_ENGINE, ...session.state };
      this.trades = trades;
      this.unsaved = [];
      this.dirty = false;
      this.sync = "saved";
      await this.loadConversion(signal);
      await this.openWindow(this.timeframe, signal, true);
      if (this.disposed || signal?.aborted) return;
      this.phase = "ready";
      this.emitReset();
      this.afterChange();
    } catch (err) {
      if (this.disposed || signal?.aborted) return;
      this.phase = "error";
      this.error = message(err);
      this.publish();
    }
  }

  private async loadConversion(signal?: AbortSignal) {
    const conversion = this.spec?.conversion;
    this.daily = [];
    this.conversionMissing = false;
    if (conversion?.kind !== "pair") return;
    this.conversionFeed = this.deps.feedFor(conversion.symbol, this.session!.exchange);
    try {
      this.daily = await this.conversionFeed.dailyCloses(this.cursor, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
    }
    this.conversionMissing = !this.daily.length;
  }

  /** Reloads the conversion pair's closes once the replay has run past the ones loaded. */
  private refreshConversion() {
    const lastDay = this.daily.at(-1);
    if (this.spec?.conversion.kind !== "pair" || !this.conversionFeed || !lastDay) return;
    const now = (this.deps.now ?? Date.now)();
    if (this.cursor < lastDay.time + 3 * 86_400_000 || lastDay.time + 4 * 86_400_000 > now) return;
    const feed = this.conversionFeed;
    this.conversionFeed = null; // one reload at a time
    void feed
      .dailyCloses(this.cursor)
      .then((daily) => {
        if (daily.length) this.daily = daily;
      })
      .catch(() => {})
      .finally(() => {
        this.conversionFeed = feed;
      });
  }

  /**
   * Loads the candles of `timeframe` around the cursor and makes them the current set. Nothing changes
   * when they cannot be shown (no candles there), so a failed timeframe change leaves the chart as it was.
   */
  private async openWindow(timeframe: Interval, signal?: AbortSignal, initial = false) {
    const feed = this.feed!;
    const generation = ++this.generation;
    const window = await feed.open(timeframe, this.cursor, signal);
    if (generation !== this.generation) return false;
    const symbol = this.session?.symbol ?? "this pair";
    let history = window.history;
    let cursor = this.cursor;
    let moved = false;

    if (history.length < 2 && !window.forming) {
      const fresh = initial && !this.trades.length && !this.engine.positions.length && !this.engine.orders.length;
      if (!history.length && !window.future.length) {
        throw new Error(`There are no ${timeframe} candles for ${symbol} around this date. Try a larger timeframe${fresh ? " or a later start" : ""}.`);
      }
      if (window.future.length > 2 && fresh) {
        // A start before the pair's first candle: begin where its history does, with some context shown.
        history = [...history, ...window.future.splice(0, Math.min(120, window.future.length - 1))];
        cursor = history.at(-1)!.time + spanOf(timeframe);
        moved = true;
      } else if (!history.length) {
        throw new Error(`${timeframe} history for ${symbol} does not go back this far. Pick a larger timeframe.`);
      }
    }

    this.timeframe = timeframe;
    this.precision = window.pricePrecision;
    this.history = history;
    this.forming = window.forming;
    this.future = window.future;
    this.cursor = cursor;
    this.dataEnd = !window.future.length && !window.forming;
    this.loadingForward = null;
    this.noOlder = false;
    if (moved) {
      this.dirty = true;
      const from = new Date(history[0]!.time).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
      this.notify({ kind: "info", message: `${timeframe} history for ${symbol} starts on ${from}. The replay starts there.` });
    }
    return true;
  }

  // ---- Transport ------------------------------------------------------------------------------------

  private ensureFuture() {
    if (this.loadingForward || this.dataEnd || !this.feed) return;
    const last = this.future.at(-1) ?? this.forming?.full ?? this.history.at(-1);
    const generation = this.generation;
    const timeframe = this.timeframe;
    this.loadingForward = this.feed
      .forward(timeframe, last ? last.time : this.cursor - spanOf(timeframe))
      .then((bars) => {
        if (generation !== this.generation) return;
        if (bars.length) this.future.push(...bars);
        else this.dataEnd = true;
      })
      .catch((err) => {
        if (generation !== this.generation) return;
        this.setPlaying(false);
        this.notify({ kind: "error", message: `Couldn't load more candles: ${message(err)}` });
      })
      .finally(() => {
        if (generation !== this.generation) return;
        this.loadingForward = null;
        this.publish();
      });
  }

  /** Reveals the next candle without telling the chart. Returns it, or null when none is loaded. */
  private reveal(): { bar: Candle; events: boolean } | null {
    let bar: Candle;
    let segment: Candle;
    if (this.forming) {
      bar = this.forming.full;
      segment = this.forming.remainder ?? this.forming.full;
      this.forming = null;
    } else {
      const next = this.future.shift();
      if (!next) return null;
      bar = segment = next;
    }
    this.history.push(bar);
    this.cursor = bar.time + spanOf(this.timeframe);
    const result = advance(this.engine, segment, this.cursor, this.rateAt(this.cursor));
    this.engine = result.state;
    for (const fill of result.filled) this.notify({ kind: "filled", ...fill });
    if (result.closed.length) this.book(result.closed);
    this.dirty = true;
    return { bar, events: result.closed.length > 0 || result.filled.length > 0 };
  }

  /**
   * Without the rate that turns a cross's profit into the account currency, a stop or a target hit
   * could not be valued: the replay waits (and asks for the rate again) while anything is open.
   */
  private blockedByConversion(): boolean {
    if (!this.conversionMissing || (!this.engine.positions.length && !this.engine.orders.length)) return false;
    this.setPlaying(false);
    this.notify({ kind: "error", message: "The conversion rate for this pair could not be loaded, so open trades cannot be valued. Trying again…" });
    void this.loadConversion().then(() => this.publish());
    return true;
  }

  /** Forward one candle. False when there is nothing to reveal (yet). */
  step(): boolean {
    if (this.phase !== "ready" || this.busy || this.blockedByConversion()) return false;
    const revealed = this.reveal();
    if (!revealed) {
      this.ensureFuture();
      if (this.dataEnd) this.setPlaying(false);
      this.publish();
      return false;
    }
    this.emitBars({ type: "update", bar: revealed.bar });
    if (this.future.length < LOOKAHEAD) this.ensureFuture();
    if (revealed.events && this.playing && this.pauseOnEvent) this.setPlaying(false);
    this.refreshConversion();
    this.afterChange();
    return true;
  }

  /** Back one candle. Only while no trade is open, and never past the last trade or the session's start. */
  stepBack(): boolean {
    if (!this.stepBackState().ok) return false;
    this.setPlaying(false);
    const bar = this.history.pop()!;
    this.future.unshift(bar);
    this.cursor = bar.time;
    this.dirty = true;
    this.emitReset(true);
    this.afterChange();
    return true;
  }

  private setPlaying(playing: boolean) {
    if (playing === this.playing) return;
    this.playing = playing;
    this.restartTimer();
  }

  private restartTimer() {
    if (this.playTimer) clearInterval(this.playTimer);
    this.playTimer = null;
    if (!this.playing) return;
    this.playTimer = setInterval(() => {
      if (!this.step() && this.dataEnd) this.setPlaying(false);
    }, Math.round(1000 / this.speed));
  }

  play() {
    if (this.phase !== "ready" || this.snapshot.atEnd) return;
    this.setPlaying(true);
    this.publish();
  }

  pause() {
    this.setPlaying(false);
    this.publish();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  setSpeed(speed: ReplaySpeed) {
    this.speed = speed;
    this.restartTimer();
    this.publish();
  }

  setPauseOnEvent(on: boolean) {
    this.pauseOnEvent = on;
    this.publish();
  }

  /** Shows another timeframe at the same moment. Open trades carry over. */
  async setTimeframe(timeframe: Interval): Promise<void> {
    if (this.phase !== "ready" || this.busy || timeframe === this.timeframe) return;
    this.setPlaying(false);
    this.busy = true;
    this.publish();
    try {
      if (await this.openWindow(timeframe)) {
        this.dirty = true;
        this.emitReset();
      }
    } catch (err) {
      // The chart keeps its candles; a load of more of them that was under way was dropped with the
      // failed switch, so it has to be allowed to start again.
      this.loadingForward = null;
      this.notify({ kind: "error", message: message(err) });
    } finally {
      this.busy = false;
      this.afterChange();
    }
  }

  /**
   * Fast-forwards to `time`, playing every candle on the way through the simulator (so stops, targets
   * and resting orders behave exactly as if it had been watched).
   */
  async jumpTo(time: number): Promise<void> {
    if (this.phase !== "ready" || this.busy || !this.feed || this.blockedByConversion()) return;
    if (time <= this.cursor) {
      this.notify({ kind: "info", message: "The replay only jumps forward. Use step back to rewind." });
      return;
    }
    this.setPlaying(false);
    this.busy = true;
    this.publish();
    const generation = this.generation;
    const span = spanOf(this.timeframe);
    let moved = 0;
    try {
      while (moved < MAX_JUMP_BARS) {
        const next = this.forming?.full ?? this.future[0];
        if (!next) {
          if (this.dataEnd) break;
          await (this.loadingForward ?? (this.ensureFuture(), this.loadingForward));
          if (generation !== this.generation) return;
          if (!this.future.length) break;
          continue;
        }
        if (next.time + span > time) break;
        this.reveal();
        moved++;
      }
    } finally {
      this.busy = false;
      if (generation === this.generation) {
        this.emitReset();
        this.refreshConversion();
        this.afterChange();
        if (!moved) this.notify({ kind: "info", message: "There are no candles between here and that date." });
      }
    }
  }

  /** Older candles for scrolling back; they are context, not part of the replay. */
  async loadOlder(): Promise<void> {
    const first = this.history[0];
    if (this.phase !== "ready" || this.loadingOlder || this.noOlder || !first || !this.feed) return;
    this.loadingOlder = true;
    const generation = this.generation;
    try {
      const older = await this.feed.backward(this.timeframe, first.time);
      if (generation !== this.generation) return;
      if (!older.length) {
        this.noOlder = true;
        return;
      }
      this.history = [...older, ...this.history];
      this.emitBars({ type: "prepend", bars: older });
    } catch {
      // Scrolling back again retries.
    } finally {
      this.loadingOlder = false;
    }
  }

  // ---- Trading --------------------------------------------------------------------------------------

  private book(closed: ClosedTrade[]) {
    this.trades = [...this.trades, ...closed.map((t) => ({ ...t, notes: "", tags: [] }))];
    this.unsaved.push(...closed);
    for (const trade of closed) this.notify({ kind: "closed", trade });
    void this.flushTrades();
  }

  /** Places an order at the replay's moment. Returns why it was refused, or null. */
  placeOrder(input: OrderInput): string | null {
    const price = this.lastBar()?.close ?? null;
    if (this.phase !== "ready" || price === null) return "The chart is still loading.";
    if (this.balance() <= 0) return "The balance is used up. Reset the session to keep practising.";
    const entry = input.type === "market" ? price : (input.price ?? NaN);
    const problem = orderProblem({ ...input, price: entry }, price);
    if (problem) return problem;
    const rate = this.rate(entry);
    if (!Number.isFinite(rate)) return "The conversion rate for this pair is not available right now.";
    if (input.stopLoss !== null) {
      const risk = Math.abs(entry - input.stopLoss) * input.quantity * rate;
      if (risk > this.balance()) return "That size would lose more than the whole balance at the stop loss. Reduce the size.";
    }
    const common = { side: input.side, quantity: input.quantity, time: this.cursor, stopLoss: input.stopLoss, takeProfit: input.takeProfit, timeframe: this.timeframe };
    this.engine = input.type === "market" ? openMarket(this.engine, { ...common, price }) : placePending(this.engine, { ...common, type: input.type, price: entry });
    this.dirty = true;
    this.afterChange();
    return null;
  }

  /** Closes a position (or a share of it, 0–1) at the current price. */
  closePosition(id: string, fraction = 1): string | null {
    const price = this.lastBar()?.close ?? null;
    if (price === null) return "There is no price yet.";
    if (!Number.isFinite(this.rate(price))) return "The conversion rate for this pair is not available right now.";
    const result = closeOne(this.engine, id, { price, time: this.cursor, rate: this.rateAt(this.cursor), fraction });
    if (!result.closed) return "That position is no longer open.";
    this.engine = result.state;
    this.dirty = true;
    this.book([result.closed]);
    this.afterChange();
    return null;
  }

  closeAll(): string | null {
    for (const position of [...this.engine.positions]) {
      const problem = this.closePosition(position.id);
      if (problem) return problem;
    }
    return null;
  }

  /** Moves a position's stop loss and/or take profit (null removes it). */
  setProtection(id: string, levels: { stopLoss?: number | null; takeProfit?: number | null }): string | null {
    const position = this.engine.positions.find((p) => p.id === id);
    const price = this.lastBar()?.close ?? null;
    if (!position || price === null) return "That position is no longer open.";
    const next = { stopLoss: levels.stopLoss === undefined ? position.stopLoss : levels.stopLoss, takeProfit: levels.takeProfit === undefined ? position.takeProfit : levels.takeProfit };
    const problem = protectionProblem(position.side, next, price);
    if (problem) return problem;
    this.engine = modifyPosition(this.engine, id, next);
    this.dirty = true;
    this.afterChange();
    return null;
  }

  /** Stop loss to the entry price: the trade can no longer lose. */
  breakEven(id: string): string | null {
    const position = this.engine.positions.find((p) => p.id === id);
    if (!position) return "That position is no longer open.";
    const problem = this.setProtection(id, { stopLoss: position.entryPrice });
    return problem ? "The price has to be beyond the entry before the stop can move there." : null;
  }

  cancelOrder(id: string) {
    this.engine = cancelPending(this.engine, id);
    this.dirty = true;
    this.afterChange();
  }

  /** Changes a resting order's entry, stop or target. */
  modifyOrder(id: string, patch: { price?: number; stopLoss?: number | null; takeProfit?: number | null }): string | null {
    const order = this.engine.orders.find((o) => o.id === id);
    const price = this.lastBar()?.close ?? null;
    if (!order || price === null) return "That order is no longer resting.";
    const next = { ...order, ...patch };
    const problem = orderProblem({ side: next.side, type: next.type, price: next.price, quantity: next.quantity, stopLoss: next.stopLoss, takeProfit: next.takeProfit }, price);
    if (problem) return problem;
    this.engine = modifyPending(this.engine, id, patch);
    this.dirty = true;
    this.afterChange();
    return null;
  }

  /** Saves a trade's journal note and tags. */
  async updateJournal(clientId: string, patch: { notes?: string; tags?: string[] }): Promise<string | null> {
    const session = this.session;
    let trade = this.trades.find((t) => t.clientId === clientId);
    if (!session || !trade) return "That trade is not in this session.";
    if (!trade.id) {
      await this.flushTrades();
      trade = this.trades.find((t) => t.clientId === clientId);
      if (!trade?.id) return "The trade is still being saved. Try again in a moment.";
    }
    try {
      const saved = await this.deps.api.updateTradeJournal(session.id, trade.id, patch);
      this.trades = this.trades.map((t) => (t.clientId === clientId ? { ...t, notes: saved.notes, tags: saved.tags } : t));
      this.publish();
      return null;
    } catch (err) {
      return message(err);
    }
  }

  /** Starts the session over: no trades, the balance and the replay back at the start. */
  async reset(options: { startTime?: number; startingBalance?: number } = {}): Promise<string | null> {
    const session = this.session;
    if (!session) return "The session is not loaded.";
    this.setPlaying(false);
    this.cancelTimers();
    try {
      await this.deps.api.resetSession(session.id, options);
    } catch (err) {
      return message(err);
    }
    await this.load(session.id);
    return null;
  }

  // ---- Saving ---------------------------------------------------------------------------------------

  private progress(): ReplayProgress {
    return { cursorTime: this.cursor, state: this.engine, timeframe: this.timeframe };
  }

  private afterChange() {
    // A save a moment after the first change, not after the last one: while the replay plays there
    // is a change every candle, and a timer restarted each time would never fire.
    if (this.dirty && !this.disposed && !this.saveTimer) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null;
        void this.saveNow();
      }, SAVE_DELAY_MS);
    }
    this.publish();
  }

  private cancelTimers() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.saveTimer = this.retryTimer = null;
  }

  private failed() {
    this.sync = "error";
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (!this.disposed) {
      this.retryTimer = setTimeout(() => void (this.unsaved.length ? this.flushTrades() : this.saveNow()), this.retryMs);
      this.retryMs = Math.min(30_000, this.retryMs * 2);
    }
    this.publish();
  }

  private succeeded() {
    this.retryMs = 3000;
    this.sync = this.unsaved.length || this.dirty ? "saving" : "saved";
  }

  /** Saves where the replay is and what is open. Closed trades go first when any are waiting. */
  private async saveNow(keepalive = false): Promise<void> {
    const session = this.session;
    if (!session) return;
    if (this.unsaved.length) return this.flushTrades();
    if (!this.dirty) return;
    this.dirty = false;
    this.sync = "saving";
    this.publish();
    try {
      await this.deps.api.saveProgress(session.id, this.progress(), { keepalive });
      this.succeeded();
      this.publish();
    } catch {
      this.dirty = true;
      this.failed();
    }
  }

  /** Stores closed trades together with the progress they produced; retried until it works. */
  private async flushTrades(): Promise<void> {
    const session = this.session;
    if (!session || this.savingTrades || !this.unsaved.length) return;
    this.savingTrades = true;
    this.sync = "saving";
    this.publish();
    try {
      while (this.unsaved.length) {
        const batch = this.unsaved.slice(0, TRADE_BATCH);
        this.dirty = false;
        const saved = await this.deps.api.saveTrades(session.id, batch, this.progress());
        const ids = new Map(saved.trades.map((t) => [t.clientId, t.id]));
        this.trades = this.trades.map((t) => (t.id || !ids.has(t.clientId) ? t : { ...t, id: ids.get(t.clientId) }));
        this.unsaved = this.unsaved.filter((t) => !batch.includes(t));
      }
      this.succeeded();
      this.publish();
    } catch {
      this.dirty = true;
      this.failed();
    } finally {
      this.savingTrades = false;
    }
  }

  /** Saves at once (the page is being hidden or left). */
  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    void this.saveNow(true);
  }

  /** Stops the replay and saves it. Subscribers stay: they unsubscribe themselves. */
  dispose() {
    this.setPlaying(false);
    this.flush();
    this.disposed = true;
    this.generation++;
    this.cancelTimers();
  }
}
