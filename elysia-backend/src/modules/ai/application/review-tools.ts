// review_my_trading and set_insight_status: let the assistant read the user's replay trade stats
// and mark patterns they agree or disagree with.
import { z } from 'zod';
import type { PatternTrade } from '../domain/insights';
import { tradeStats, type TradeStats } from '../domain/trading-patterns';
import type { TradeHistorySource } from './memory-ports';
import type { InsightService } from './insight.service';
import { defineTool, ToolInputError, type AssistantTool } from './tool-definition';

// Flatten newlines from user data so strings are safe in a prompt or JSON value.
const flat = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

export function createReviewTools(
  deps: {
    service: InsightService;
    history: TradeHistorySource;
    stats?: (trades: PatternTrade[]) => TradeStats;
    now?: () => Date;
  },
  userId: string,
): AssistantTool[] {
  const statsFn = deps.stats ?? tradeStats;
  const now = deps.now ?? (() => new Date());

  const reviewTool: AssistantTool = {
    ...defineTool(
      'review_my_trading',
      'Read the user\'s own replay practice trades for a period: totals, breakdowns by side, pair, market session, weekday and tag, the patterns the app noticed, and the most recent trades. Use it when they ask how they are trading, what to work on, to review a session or week, or to check their trades against their own rules. These are simulated trades on past data.',
      z.strictObject({
        days: z.int().min(1).max(365).default(30).describe('Period length ending now; filters on takenAt'),
        symbol: z.string().max(40).optional().describe('Optional: match trades whose symbol equals this or ends with ":" + this (case-insensitive)'),
        side: z.enum(['LONG', 'SHORT']).optional().describe('Optional: filter by trade side'),
        session: z.string().max(120).optional().describe('Optional: only the replay session with this name (as the user wrote it); the period then covers all of it'),
        limit: z.int().min(1).max(60).default(25).describe('How many recent trades to list, newest first'),
      }),
      async ({ days, symbol, side, session, limit }) => {
        const to = now();
        const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);

        const allTrades = await deps.history.trades(userId);

        // One session by name: all of it, whenever it was traded. A name that matches nothing gives
        // no trades, so the model says so instead of reviewing the wrong ones.
        const wanted = session ? flat(session).toLowerCase() : '';
        let trades = wanted
          ? allTrades.filter(t => { const name = t.sessionName?.toLowerCase() ?? ''; return name === wanted || (wanted.length >= 3 && name.includes(wanted)); })
          : allTrades.filter(t => t.takenAt >= from.getTime() && t.takenAt <= to.getTime());

        // Filter by symbol (case-insensitive: exact match or ends with ":symbol").
        if (symbol) {
          const sym = symbol.toLowerCase();
          trades = trades.filter(t => {
            const ts = t.symbol.toLowerCase();
            return ts === sym || ts.endsWith(':' + sym);
          });
        }

        // Filter by side.
        if (side) {
          trades = trades.filter(t => t.side === side);
        }

        const period = {
          days,
          from: from.toISOString(),
          to: to.toISOString(),
        };

        if (trades.length === 0) {
          return {
            result: {
              period,
              trades: [],
              note: wanted
                ? `No replay trades in a session named "${flat(session!)}". Sessions with trades: ${[...new Set(allTrades.map(t => t.sessionName).filter((n): n is string => !!n))].slice(-8).map(flat).join(', ') || 'none'}.`
                : 'No replay trades in this period.',
            },
          };
        }

        const stats = statsFn(trades);

        // Patterns from service (exclude DISMISSED).
        const { insights } = await deps.service.list(userId);
        const patterns = insights
          .filter(i => i.status !== 'DISMISSED')
          .map(i => ({
            id: i.id,
            title: flat(i.title),
            detail: flat(i.detail),
            status: i.status,
          }));

        // Most recent trades (newest takenAt first), limited.
        const sorted = [...trades].sort((a, b) => b.takenAt - a.takenAt).slice(0, limit);
        const tradeSummaries = sorted.map(t => ({
          id: t.id,
          // Show the part after the last colon.
          symbol: flat(t.symbol.includes(':') ? t.symbol.slice(t.symbol.lastIndexOf(':') + 1) : t.symbol),
          side: t.side,
          ...(t.sessionName && !wanted && { session: flat(t.sessionName) }),
          entry: new Date(t.entryTime).toISOString().slice(0, 16),  // ISO minute UTC
          exit: new Date(t.exitTime).toISOString().slice(0, 16),
          net: t.net,
          r: t.rMultiple,
          tags: t.tags.map(flat),
          entryType: t.entryType ? flat(t.entryType) : null,
        }));

        return {
          result: {
            period,
            stats,
            patterns,
            trades: tradeSummaries,
            note: 'Simulated replay trades. A group under 8 trades is too small to call a habit.',
          },
        };
      },
    ),
    parallel: true,
  };

  const setStatusTool = defineTool(
    'set_insight_status',
    'Mark one noticed pattern as confirmed when the user agrees it describes them, or dismissed when they say it is wrong or not useful. Only on what the user said, never on your own judgement.',
    z.strictObject({
      id: z.string().min(1).max(64).describe('Id of the pattern, from "What the app noticed in their trades" or from review_my_trading'),
      status: z.enum(['CONFIRMED', 'DISMISSED']),
    }),
    async ({ id, status }) => {
      const insight = await deps.service.setStatus(userId, id, status);
      if (!insight) {
        throw new ToolInputError('No pattern with that id. Use an id from "What the app noticed in their trades" or from review_my_trading.');
      }
      return { result: { id: insight.id, status: insight.status } };
    },
  );

  return [reviewTool, setStatusTool];
}
