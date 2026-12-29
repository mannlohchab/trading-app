import type { EconomicEventFilter, EconomicEventRecord } from '../../calendar';
import { isForex } from '../instruments/contract-specs';
import type { SymbolRules } from '../paper-trading.types';

export type MarketNewsPort = {
  query(filter: EconomicEventFilter): Promise<Pick<EconomicEventRecord, 'eventTime' | 'currency' | 'impact'>[]>;
};

const WINDOW_MS = 10 * 60_000;
const CACHE_MS = 60_000;
type Event = Awaited<ReturnType<MarketNewsPort['query']>>[number];

/** Shared cache of stored high-impact releases. Reads are coalesced and stay outside trading transactions. */
export class MarketNews {
  private events: Event[] = [];
  private refreshedAt: number | undefined;
  private pending?: Promise<void>;

  constructor(private readonly now: () => number, private readonly port?: MarketNewsPort) {}

  async refresh(): Promise<void> {
    if (!this.port) return;
    if (this.pending) return this.pending;
    const now = this.now();
    if (this.refreshedAt !== undefined && now >= this.refreshedAt && now - this.refreshedAt < CACHE_MS) return;
    this.refreshedAt = now;
    this.pending = this.port.query({ from: now - WINDOW_MS - CACHE_MS, to: now + WINDOW_MS + CACHE_MS, impact: ['high'] })
      .then(events => { this.events = events; })
      .catch(() => { /* The stored schedule is optional. Retain the last known releases if the store is unavailable. */ })
      .finally(() => { this.pending = undefined; });
    return this.pending;
  }

  active(market: Pick<SymbolRules, 'exchange' | 'baseAsset' | 'quoteAsset'>, at: number): boolean {
    const currencies = isForex(market.exchange) ? [market.baseAsset, market.quoteAsset] : ['USD'];
    return this.events.some(e => e.impact === 'high' && currencies.includes(e.currency) && Math.abs(e.eventTime - at) <= WINDOW_MS);
  }
}
