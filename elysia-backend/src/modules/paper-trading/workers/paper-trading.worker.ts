// The live paper-trading engine. Runs in one process per deployment role (see config); everything it
// changes goes through idempotent, row-locked transactions, so a second running copy would only
// duplicate work, never trades.
//
//  - Market data: an internal client of the existing market hub (same single Binance WebSocket, same
//    de-duplicated upstream subscriptions). Subscribes only to tickers for symbols with open orders
//    or positions, and to candle streams for running strategies.
//  - Orders: an in-memory index of open orders, refreshed from Postgres every few seconds (one query,
//    not one per tick). Each ticker re-checks that symbol's orders; fills run per symbol in their own
//    promise chain so a slow symbol never blocks others.
//  - Strategies: a closed-candle event enqueues an evaluation job (deduplicated per instance). A
//    periodic sweep enqueues instances that fell behind (missed events, restarts, reconnects).
//  - Leveraged accounts: when a tick takes the margin level to the margin call the account is marked;
//    at the stop-out the position losing the most is closed, until the level is back above it.
//  - Shorts without leverage are force-closed when their loss reaches their collateral.
import { and, count, eq, inArray, lt } from 'drizzle-orm';
import { paperAccounts, paperOrders, paperStrategyInstances, tradingSymbols } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { Logger } from '../../../logger';
import { dec } from '../../backtesting';
import type { LiveMarketHub, ServerMessage } from '../../market/application/live-market.hub';
import { LIMITS as MARKET_LIMITS } from '../../market/domain/rules';
import type { Ticker } from '../../market/domain/types';
import type { OrderMetadata, PaperExecutionEngine } from '../execution/paper-execution.engine';
import { paperMarketOpen, tradableQuote } from '../execution/market-conditions';
import type { MarketNews } from '../execution/market-news';
import type { AccountType } from '../execution/trading-costs';
import type { OvernightService } from '../execution/overnight.service';
import type { QuoteBook } from '../execution/quote-book';
import { dueOrders } from '../orders/order-expiry';
import { OPEN_STATUSES, type OrderRepository } from '../orders/order.repository';
import type { OrderService } from '../orders/order.service';
import { CONVERSION_PAIRS, type CurrencyConverter } from '../accounts/currency';
import type { ChallengeService } from '../accounts/challenge.service';
import { accountPnl, marginState, markPrice, usableMark, type MarginPosition, type MarginService } from '../accounts/margin';
import { ENGINE, EXECUTION, MARGIN } from '../paper-trading.constants';
import type { PaperTradingRepository } from '../paper-trading.repository';
import type { SymbolRules } from '../paper-trading.types';
import { lossRatio } from '../portfolio/pnl.service';
import { PAPER_EXCHANGES } from '../instruments/contract-specs';
import type { PositionRepository } from '../positions/position.repository';
import type { PositionService } from '../positions/position.service';
import type { StrategyEvaluator } from '../strategies/strategy-evaluator';
import type { SignalProcessor } from '../strategies/signal-processor';
import type { StrategyRunnerService } from '../strategies/strategy-runner.service';

type EnginePosition = MarginPosition & Pick<SymbolRules, 'exchange' | 'symbol' | 'baseAsset' | 'quoteAsset' | 'tickSize'> & {
  id: string; userId: string; accountId: string; accountType: AccountType; costBasis: string;
};
type HubClient = { id: number; topics: Set<string> };

export class PaperTradingEngine {
  private running = false;
  private timers: ReturnType<typeof setInterval>[] = [];
  private clients: HubClient[] = [];
  private ordersBySymbol = new Map<string, string[]>();
  private positionsBySymbol = new Map<string, EnginePosition[]>();
  /** Accounts holding leveraged positions, with their cash (as of the last refresh) and every open position. */
  private marginAccounts = new Map<string, { userId: string; cash: string; called: boolean; positions: EnginePosition[] }>();
  private marginChecks = new Map<string, Promise<void>>();
  private challengeSweep: Promise<void> | null = null;
  private instancesByCandleTopic = new Map<string, string[]>();
  private symbolWork = new Map<string, { running: boolean; dirty: boolean; done: Promise<void> }>();
  private feedStatus = new Map<string, string>();
  private lastTick = new Map<string, number>();
  readonly counters = { tickers: 0, outOfOrderTickers: 0, closedCandles: 0, sweeps: 0, liquidations: 0, marginCalls: 0, expiredMarketOrders: 0, engineErrors: 0 };

  constructor(private readonly deps: {
    db: AppDatabase; hub: LiveMarketHub; quotes: QuoteBook; execution: PaperExecutionEngine; orders: OrderRepository; orderService: OrderService;
    positions: PositionRepository; positionService: PositionService; strategies: StrategyRunnerService; evaluator: StrategyEvaluator; signals: SignalProcessor;
    repo: PaperTradingRepository; rates: CurrencyConverter; margin: MarginService; news: MarketNews; overnight: OvernightService; challenges: ChallengeService; clock: { now(): Date }; log: Logger;
  }) {}

  async start() {
    if (this.running) return;
    this.running = true;
    await this.refresh();
    await this.sweep();
    this.timers.push(
      setInterval(() => void this.refresh().catch(e => this.error('refresh', e)), ENGINE.refreshIntervalMs),
      setInterval(() => void this.checkChallenges(), ENGINE.refreshIntervalMs),
      setInterval(() => void this.sweep().catch(e => this.error('sweep', e)), ENGINE.sweepIntervalMs),
      setInterval(() => void this.metrics().then(m => this.deps.log('info', 'Paper engine metrics', m)).catch(e => this.error('metrics', e)), ENGINE.metricsIntervalMs),
    );
    this.deps.log('info', 'Paper trading engine started', {});
  }

  async stop() {
    this.running = false;
    this.timers.forEach(clearInterval);
    this.timers = [];
    for (const c of this.clients) this.deps.hub.disconnect(c.id);
    this.clients = [];
    await Promise.allSettled([...this.symbolWork.values()].map(w => w.done));
  }

  // ---- Subscriptions and indexes --------------------------------------------------------------

  /** Reloads open orders, positions and live strategies, and aligns hub subscriptions with them. */
  async refresh() {
    const [orders, positions, instances] = await Promise.all([
      this.deps.orders.openForEngine(),
      this.deps.positions.openForEngine(),
      this.deps.db.select({ id: paperStrategyInstances.id, timeframe: paperStrategyInstances.timeframe, symbol: tradingSymbols.symbol })
        .from(paperStrategyInstances).innerJoin(tradingSymbols, eq(tradingSymbols.id, paperStrategyInstances.symbolId))
        .where(inArray(paperStrategyInstances.status, ['CREATED', 'RUNNING'])),
    ]);
    const bySymbol = new Map<string, string[]>();
    for (const o of orders) bySymbol.set(`${o.exchange}:${o.symbol}`, [...(bySymbol.get(`${o.exchange}:${o.symbol}`) ?? []), o.id]);
    this.ordersBySymbol = bySymbol;
    const pos = new Map<string, EnginePosition[]>();
    const accounts: PaperTradingEngine['marginAccounts'] = new Map();
    for (const { p, symbol, exchange, baseAsset, quoteAsset, tickSize, userId, accountType, cash, marginCallAt } of positions) {
      if (!tickSize) continue;
      const key = `${exchange}:${symbol}`;
      const position: EnginePosition = {
        id: p.id, userId, accountId: p.paperAccountId, accountType, exchange, symbol, baseAsset, quoteAsset, tickSize,
        side: p.side, quantity: dec.from(p.quantity), averageEntryPrice: dec.from(p.averageEntryPrice),
        costBasis: dec.from(p.costBasis), collateral: dec.from(p.collateral), leverage: p.leverage,
      };
      pos.set(key, [...(pos.get(key) ?? []), position]);
      const account = accounts.get(p.paperAccountId) ?? { userId, cash: dec.from(cash), called: marginCallAt !== null, positions: [] };
      account.positions.push(position);
      accounts.set(p.paperAccountId, account);
    }
    for (const [id, a] of accounts) if (!a.positions.some(p => p.leverage > 1)) accounts.delete(id);
    this.positionsBySymbol = pos;
    this.marginAccounts = accounts;
    // Profit in other currencies follows their dollar pair, so that pair is streamed too.
    const conversions = [...new Set(positions.map(p => p.quoteAsset))].filter(asset => asset in CONVERSION_PAIRS);
    await Promise.all(conversions.map(asset => this.deps.rates.rate(asset)));
    const candles = new Map<string, string[]>();
    for (const i of instances) {
      const topic = `candles:BINANCE:${i.symbol}:${i.timeframe}`;
      candles.set(topic, [...(candles.get(topic) ?? []), i.id]);
    }
    this.instancesByCandleTopic = candles;

    const wanted = new Set<string>([
      ...[...bySymbol.keys(), ...pos.keys()].map(k => `ticker:${k}`),
      ...conversions.map(asset => `ticker:${PAPER_EXCHANGES[1]}:${CONVERSION_PAIRS[asset]!.symbol}`),
      ...candles.keys(),
    ]);
    await this.align(wanted);
  }

  /** Subscribes/unsubscribes hub topics, spread over internal hub clients (the hub caps topics per client). */
  private async align(wanted: Set<string>) {
    for (const c of this.clients) {
      const drop = [...c.topics].filter(t => !wanted.has(t));
      if (drop.length) { this.deps.hub.unsubscribe(c.id, drop); drop.forEach(t => c.topics.delete(t)); }
    }
    const have = new Set(this.clients.flatMap(c => [...c.topics]));
    const missing = [...wanted].filter(t => !have.has(t));
    while (missing.length) {
      let client = this.clients.find(c => c.topics.size < MARKET_LIMITS.topicsPerConnection);
      if (!client) {
        client = { id: this.deps.hub.connect(m => this.onMessage(m)), topics: new Set() };
        this.clients.push(client);
      }
      const batch = missing.splice(0, MARKET_LIMITS.topicsPerConnection - client.topics.size);
      batch.forEach(t => client!.topics.add(t));
      await this.deps.hub.subscribe(client.id, batch);
    }
  }

  // ---- Market events ---------------------------------------------------------------------------

  private onMessage(m: ServerMessage) {
    if (!this.running) return;
    if (m.type === 'ticker') this.onTicker(m.data);
    else if (m.type === 'candle' && m.data.isClosed) this.onClosedCandle(m.topic);
    else if (m.type === 'status') {
      this.feedStatus.set(m.exchange, m.status);
      // While the stream is not live its quotes are not trusted; market orders fall back to REST.
      if (m.status !== 'live') this.deps.quotes.invalidate(m.exchange);
    }
  }

  private onTicker(t: Ticker) {
    this.counters.tickers++;
    if (!paperMarketOpen(t, t.time)) return;
    if (!this.deps.quotes.observe(t.exchange, t)) { this.counters.outOfOrderTickers++; return; } // duplicate or out of order
    const key = `${t.exchange}:${t.symbol}`;
    this.lastTick.set(key, t.time);
    this.enqueueForSymbol(key);
  }

  /** Coalesces work per symbol: one pass at a time; ticks arriving meanwhile cause exactly one more pass. */
  private enqueueForSymbol(key: string) {
    const work = this.symbolWork.get(key);
    if (work?.running) { work.dirty = true; return; }
    const state = { running: true, dirty: false, done: Promise.resolve() };
    state.done = (async () => {
      do {
        state.dirty = false;
        await this.processSymbol(key).catch(e => this.error('symbol', e));
      } while (state.dirty && this.running);
      state.running = false;
    })();
    this.symbolWork.set(key, state);
  }

  /** Resolves when every queued per-symbol pass has finished (tests and shutdown). */
  async idle() {
    while ([...this.symbolWork.values()].some(w => w.running)) await Promise.allSettled([...this.symbolWork.values()].map(w => w.done));
  }

  /** Tries every open order on the symbol against the latest quote; checks margin and shorts for liquidation. */
  async processSymbol(key: string) {
    const [exchange, symbol] = key.split(':') as [string, string];
    const quote = this.deps.quotes.latest(exchange, symbol);
    if (!quote || !paperMarketOpen({ exchange, symbol }, this.deps.clock.now().getTime())) return;
    await this.deps.news.refresh();
    let changed = false;
    for (const orderId of this.ordersBySymbol.get(key) ?? []) {
      const r = await this.deps.execution.fill(orderId, quote).catch(e => { this.error('fill', e); return null; });
      if (r && r.outcome !== 'waiting' && r.outcome !== 'stale') changed = true;
    }
    for (const p of this.positionsBySymbol.get(key) ?? []) {
      if (p.side !== 'SHORT' || p.leverage > 1) continue;
      if (!usableMark(p, quote, this.deps.clock.now().getTime())) continue;
      const mark = markPrice(p.side, tradableQuote(quote, p, p.accountType, this.deps.news.active(p, quote.time)));
      if (dec.cmp(lossRatio(p, mark), EXECUTION.liquidationLossRatio) >= 0) {
        this.counters.liquidations++;
        this.deps.log('warn', 'Liquidating short position at its collateral limit', { positionId: p.id, mark });
        await this.deps.positionService.close(p.userId, p.id, 'LIQUIDATION').catch(e => this.error('liquidation', e));
        changed = true;
      }
    }
    if (changed) await this.refresh();
    const accounts = new Set((this.positionsBySymbol.get(key) ?? []).filter(p => p.leverage > 1).map(p => p.accountId));
    let closed = false;
    for (const id of accounts) if (this.marginAtRisk(id) && (await this.checkMargin(id))) closed = true;
    if (closed) await this.refresh();
  }

  /** One pass at a time: a slow one is not overtaken by the next. */
  checkChallenges() {
    return (this.challengeSweep ??= this.deps.challenges.sweep().catch(e => this.error('challenges', e)).finally(() => { this.challengeSweep = null; }));
  }

  // ---- Margin ----------------------------------------------------------------------------------

  /** Quick look with streamed prices and the last refresh: is the account near a margin call, or was it called? */
  private marginAtRisk(accountId: string) {
    const a = this.marginAccounts.get(accountId);
    if (!a) return false;
    // A position whose feed is silent keeps its last streamed value; with none at all, take the full look.
    if (a.positions.some(p => p.leverage > 1 && !this.deps.quotes.latest(p.exchange, p.symbol))) return true;
    const state = marginState(a.cash, '0', a.positions.map(p => {
      const quote = this.deps.quotes.latest(p.exchange, p.symbol), rate = this.deps.rates.lastRate(p.quoteAsset);
      const mark = quote && rate
        ? { price: markPrice(p.side, tradableQuote(quote, p, p.accountType, this.deps.news.active(p, quote.time))), rate } : null;
      return { ...p, mark };
    }));
    return a.called || (state.marginLevel !== null && dec.cmp(state.marginLevel, MARGIN.callLevel) <= 0);
  }

  /** One check per account at a time: two symbols ticking together must not both start closing it. */
  private async checkMargin(accountId: string): Promise<boolean> {
    const running = this.marginChecks.get(accountId);
    if (running) { await running; return false; }
    let closed = false;
    const check = this.enforceMargin(accountId).then(r => { closed = r; }).catch(e => this.error('margin', e)).finally(() => this.marginChecks.delete(accountId));
    this.marginChecks.set(accountId, check);
    await check;
    return closed;
  }

  /** Marks or clears the margin call and closes positions at the stop-out. Returns whether it closed any. */
  private async enforceMargin(accountId: string): Promise<boolean> {
    const { db, margin, clock, log } = this.deps;
    const tried = new Set<string>();
    let closed = false;
    for (;;) {
      const marks = await margin.marks(accountId);
      const [account] = await db.select().from(paperAccounts).where(eq(paperAccounts.id, accountId));
      if (!account) return closed;
      const state = await margin.state(db, account, marks);
      const level = state.marginLevel;
      const called = level !== null && dec.cmp(level, MARGIN.callLevel) <= 0;
      if (called !== (account.marginCallAt !== null)) {
        await db.update(paperAccounts).set({ marginCallAt: called ? clock.now() : null }).where(eq(paperAccounts.id, accountId));
        if (called) { this.counters.marginCalls++; log('warn', 'Paper account margin call', { accountId, marginLevel: level }); }
      }
      if (level === null || dec.cmp(level, MARGIN.stopOutLevel) > 0) return closed;
      // A position without a price cannot be closed now, and one that failed is not tried twice in a pass.
      const [worst] = state.positions.filter(p => p.leverage > 1 && p.mark && p.marketOpen && !tried.has(p.id)).sort((a, b) => dec.cmp(accountPnl(a, a.mark!), accountPnl(b, b.mark!)));
      if (!worst) return closed;
      tried.add(worst.id);
      log('warn', 'Margin stop-out: closing the position losing the most', { accountId, positionId: worst.id, marginLevel: level });
      const result = await this.deps.positionService.close(account.userId, worst.id, 'LIQUIDATION').catch(e => { this.error('stop-out', e); return null; });
      if (result?.order.status === 'FILLED') { this.counters.liquidations++; closed = true; }
    }
  }

  private onClosedCandle(topic: string) {
    this.counters.closedCandles++;
    for (const instanceId of this.instancesByCandleTopic.get(topic) ?? []) {
      void this.deps.strategies.schedule(instanceId).catch(e => this.error('schedule', e));
    }
  }

  // ---- Periodic recovery -----------------------------------------------------------------------

  /** Catches up strategies that missed events, retries stuck signals, expires market orders without a price. */
  async sweep() {
    this.counters.sweeps++;
    for (const order of await dueOrders(this.deps.db, this.deps.clock.now())) {
      await this.deps.orderService.endIfOpen(order.id, 'EXPIRED', 'Order reached its expiry', true);
    }
    await this.deps.overnight.sweep();
    await this.deps.strategies.expireDueInstances();
    for (const id of await this.deps.strategies.dueInstances()) await this.deps.strategies.schedule(id);

    const cutoff = new Date(this.deps.clock.now().getTime() - EXECUTION.marketOrderTimeoutMs);
    const stuck = await this.deps.db.select({ id: paperOrders.id, symbolId: paperOrders.symbolId, filledQuantity: paperOrders.filledQuantity, metadata: paperOrders.metadata }).from(paperOrders)
      .where(and(eq(paperOrders.orderType, 'MARKET'), inArray(paperOrders.status, OPEN_STATUSES), lt(paperOrders.createdAt, cutoff)));
    for (const o of stuck) {
      const rules = await this.deps.repo.symbolRulesById(o.symbolId);
      if (rules && !paperMarketOpen(rules, this.deps.clock.now().getTime())) continue;
      const quote = rules && (await this.deps.quotes.quote(rules));
      const filled = quote ? await this.deps.execution.fill(o.id, quote) : null;
      const lastFill = (o.metadata as OrderMetadata).fillProgress?.quoteTime;
      if ((!filled || filled.outcome === 'stale' || filled.outcome === 'waiting') && (lastFill === undefined || lastFill < cutoff.getTime())) {
        if (await this.deps.orderService.endIfOpen(o.id, 'EXPIRED', 'No fill within the market-order timeout', false, o.filledQuantity)) this.counters.expiredMarketOrders++;
      }
    }
  }

  // ---- Monitoring ------------------------------------------------------------------------------

  async metrics() {
    const [[accounts], [strategies], orders] = await Promise.all([
      this.deps.db.select({ n: count() }).from(paperAccounts).where(eq(paperAccounts.status, 'ACTIVE')),
      this.deps.db.select({ n: count() }).from(paperStrategyInstances).where(eq(paperStrategyInstances.status, 'RUNNING')),
      this.deps.orders.gauges(),
    ]);
    const openPositions = [...this.positionsBySymbol.values()].reduce((a, l) => a + l.length, 0);
    const p95 = (xs: number[]) => (xs.length ? Math.round([...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.95)]!) : null);
    const now = this.deps.clock.now().getTime();
    return {
      activeAccounts: accounts?.n ?? 0,
      runningStrategies: strategies?.n ?? 0,
      openPositions,
      openOrders: orders.openOrders,
      evaluationLatencyP95Ms: p95(this.deps.evaluator.metrics.latencyMs),
      orderExecutionLatencyP95Ms: p95(this.deps.execution.metrics.fillLatencyMs),
      fills: this.deps.execution.metrics.fills,
      failedExecutions: this.deps.execution.metrics.failures + this.deps.execution.metrics.rejectedFills,
      duplicateSignalsPrevented: this.deps.signals.metrics.duplicatesPrevented,
      missedCandleRecoveries: this.deps.evaluator.metrics.recoveries,
      evaluations: this.deps.evaluator.metrics.evaluations,
      evaluationCacheHits: this.deps.evaluator.metrics.cacheHits,
      subscriptions: this.clients.reduce((a, c) => a + c.topics.size, 0),
      feedStatus: Object.fromEntries(this.feedStatus),
      oldestTickAgeMs: this.lastTick.size ? Math.max(...[...this.lastTick.values()].map(t => now - t)) : null,
      ...this.counters,
    };
  }

  private error(where: string, e: unknown) {
    this.counters.engineErrors++;
    this.deps.log('error', 'Paper engine error', { where, error: e instanceof Error ? e.message : String(e) });
  }
}
