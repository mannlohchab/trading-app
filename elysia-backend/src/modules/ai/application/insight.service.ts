import { findPatterns, tradeStats } from '../domain/trading-patterns';
import type { Finding, Insight, InsightStatus, PatternTrade } from '../domain/insights';
import { INSIGHT_LIMITS } from '../domain/insights';
import type { InsightRepository, TradeHistorySource } from './memory-ports';

const DEFAULT_STALE_MS = 30 * 60 * 1000; // 30 minutes
// Cap the refresh-time map so it does not grow with the user base over a long process lifetime.
const MAX_TRACKED_USERS = 5_000;

export class InsightService {
  private readonly staleMs: number;
  private readonly findFn: (trades: PatternTrade[]) => Finding[];
  private readonly now: () => Date;
  private readonly log: (message: string, error?: unknown) => void;

  // Per-user last refresh time; oldest entries are dropped past MAX_TRACKED_USERS.
  private readonly lastRefresh = new Map<string, number>();
  // A running refresh promise per user; re-used so concurrent callers share one run.
  private readonly inFlight = new Map<string, Promise<{ insights: Insight[]; trades: number }>>();

  constructor(private readonly deps: {
    insights: InsightRepository;
    history: TradeHistorySource;
    find?: (trades: PatternTrade[]) => Finding[];
    now?: () => Date;
    staleMs?: number;
    log?: (message: string, error?: unknown) => void;
  }) {
    this.staleMs = deps.staleMs ?? DEFAULT_STALE_MS;
    this.findFn = deps.find ?? findPatterns;
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? (() => {});
  }

  /** Recomputes from the user's trades and stores the result. */
  async refresh(userId: string): Promise<{ insights: Insight[]; trades: number }> {
    // If a refresh is already running for this user, wait for that one.
    const existing = this.inFlight.get(userId);
    if (existing) return existing;

    const promise = this._doRefresh(userId);
    this.inFlight.set(userId, promise);
    try {
      return await promise;
    } finally {
      this.inFlight.delete(userId);
    }
  }

  private async _doRefresh(userId: string): Promise<{ insights: Insight[]; trades: number }> {
    const trades = await this.deps.history.trades(userId);
    const findings = this.findFn(trades);
    const insights = await this.deps.insights.sync(userId, findings);
    this._recordRefresh(userId);
    return { insights, trades: trades.length };
  }

  /** Records the refresh time, dropping the oldest entry if the map is at capacity. */
  private _recordRefresh(userId: string) {
    if (!this.lastRefresh.has(userId) && this.lastRefresh.size >= MAX_TRACKED_USERS) {
      // Drop the oldest entry (insertion order is preserved in Map).
      const oldest = this.lastRefresh.keys().next().value;
      if (oldest !== undefined) this.lastRefresh.delete(oldest);
    }
    this.lastRefresh.set(userId, this.now().getTime());
  }

  /** Stored insights and how many trades the user has, without recomputing. */
  async list(userId: string): Promise<{ insights: Insight[]; trades: number }> {
    const [insights, trades] = await Promise.all([
      this.deps.insights.list(userId),
      this.deps.history.trades(userId).then(t => t.length),
    ]);
    return { insights, trades };
  }

  /** Null when missing or not this user's. */
  async setStatus(userId: string, id: string, status: InsightStatus): Promise<Insight | null> {
    return this.deps.insights.setStatus(userId, id, status);
  }

  /**
   * For the system prompt: CONFIRMED first then NEW, never DISMISSED, at most promptMax.
   * When the last refresh for this user is older than staleMs (or never happened), starts a
   * background refresh and does not wait. Never throws.
   */
  async forPrompt(userId: string): Promise<Insight[]> {
    try {
      // Trigger a background refresh when stale.
      const last = this.lastRefresh.get(userId);
      const stale = last === undefined || (this.now().getTime() - last) > this.staleMs;
      if (stale) {
        // Fire and forget; do not await.
        this.refresh(userId).catch(err => this.log('forPrompt background refresh failed', err));
      }

      const insights = await this.deps.insights.list(userId);
      const visible = insights.filter(i => i.status !== 'DISMISSED');
      // CONFIRMED first, then NEW.
      const confirmed = visible.filter(i => i.status === 'CONFIRMED');
      const newOnes = visible.filter(i => i.status === 'NEW');
      return [...confirmed, ...newOnes].slice(0, INSIGHT_LIMITS.promptMax);
    } catch (err) {
      this.log('forPrompt failed', err);
      return [];
    }
  }
}
