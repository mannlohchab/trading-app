// Analytics, CSV export and public share links over a session's closed, non-voided trades.
import { notFound, ReplayError } from '../domain/errors';
import { computeAnalytics, filterTrades, tradesToCsv, type AnalyticsFilter } from '../domain/analytics';
import type { ReplaySessionRecord, ReplaySessionRepository, ReplayTradeRepository } from './ports';
import { tradeView } from './replay-trade.service';

const intParam = (raw: string | undefined, name: string) => {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new ReplayError('VALIDATION_ERROR', 'Some fields are invalid.', { [name]: 'Must be a Unix millisecond timestamp.' });
  return n;
};

/** Query string to filter; unknown values simply match nothing. */
export function parseFilter(query: Record<string, string | undefined>): AnalyticsFilter {
  const side = query.side === 'LONG' || query.side === 'SHORT' ? query.side : undefined;
  return {
    symbol: query.symbol || undefined,
    side,
    tag: query.tag || undefined,
    playbook: query.playbook || undefined,
    from: intParam(query.from, 'from'),
    to: intParam(query.to, 'to'),
  };
}

const newToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Buffer.from(bytes).toString('base64url');
};

export class ReplayAnalyticsService {
  constructor(
    private readonly sessions: ReplaySessionRepository,
    private readonly trades: ReplayTradeRepository,
  ) {}

  private async load(userId: string, id: string) {
    const session = await this.sessions.get(userId, id);
    if (!session) throw notFound();
    const rows = (await this.trades.list({ sessionId: id, userId })).map(tradeView);
    return { session, rows };
  }

  async analytics(userId: string, id: string, filter: AnalyticsFilter) {
    const { session, rows } = await this.load(userId, id);
    return computeAnalytics(rows, Number(session.startingBalance), filter);
  }

  async exportCsv(userId: string, id: string, filter: AnalyticsFilter) {
    const { session, rows } = await this.load(userId, id);
    return { name: session.name, csv: tradesToCsv(filterTrades(rows, filter)) };
  }

  /** Creates the share link, or returns the existing one. */
  async share(userId: string, id: string) {
    const existing = await this.sessions.get(userId, id);
    if (!existing) throw notFound();
    if (existing.shareToken) return { share_token: existing.shareToken };
    const row = await this.sessions.setShareToken(userId, id, newToken());
    if (!row) throw notFound();
    return { share_token: row.shareToken };
  }

  async unshare(userId: string, id: string) {
    if (!(await this.sessions.setShareToken(userId, id, null))) throw notFound();
    return { share_token: null };
  }

  /** Public read: settings and analytics only. No trade notes, no user identity. */
  async shared(token: string) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notFound();
    const session: ReplaySessionRecord | null = await this.sessions.findByShareToken(token);
    if (!session) throw notFound();
    const rows = (await this.trades.list({ sessionId: session.id, userId: session.userId })).map(tradeView);
    return {
      name: session.name,
      mode: session.mode,
      currency: session.currency,
      starting_balance: Number(session.startingBalance),
      range_start: session.rangeStart,
      range_end: session.rangeEnd,
      symbols: session.symbols,
      analytics: computeAnalytics(rows.map(row => ({
        ...row, tags: [], playbook_id: null,
      })), Number(session.startingBalance)),
    };
  }
}
