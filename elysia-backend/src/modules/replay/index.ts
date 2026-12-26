// Replay module: named manual-backtest sessions (FX Replay-style) for the vendored terminal,
// mounted at /api/v1/terminal/replay. The terminal calls '/api/replay/...'; its API helper
// rewrites that to '/api/v1/terminal/replay/...'.
import type { AppDatabase } from '../../db/types';
import type { EconomicEventsReader } from '../calendar';
import type { UserGuard } from '../identity';
import { ReplayAnalyticsService } from './application/replay-analytics.service';
import { ReplayPlaybookService } from './application/replay-playbook.service';
import { ReplayEventsService } from './application/replay-events.service';
import { ReplaySessionService } from './application/replay-session.service';
import { ReplayTradeService } from './application/replay-trade.service';
import { ReplayHistoryService } from './application/replay-history.service';
import { DrizzleReplayHistoryRepository } from './infrastructure/drizzle-replay-history.repository';
import { replayRoutes } from './http/replay.routes';
import { DrizzleReplayPlaybookRepository, DrizzleReplaySessionRepository, DrizzleReplayTradeRepository } from './infrastructure/drizzle-replay.repository';

export { breakdown, computeAnalytics, filterTrades, type AnalyticsFilter, type AnalyticsTrade } from './domain/analytics';

export function createReplayModule(deps: { db: AppDatabase; requireActiveUser: UserGuard; events: EconomicEventsReader }) {
  const sessionRepo = new DrizzleReplaySessionRepository(deps.db);
  const tradeRepo = new DrizzleReplayTradeRepository(deps.db);
  const playbookRepo = new DrizzleReplayPlaybookRepository(deps.db);
  const sessions = new ReplaySessionService(sessionRepo);
  const trades = new ReplayTradeService(sessionRepo, tradeRepo, playbookRepo);
  const playbooks = new ReplayPlaybookService(playbookRepo);
  const analytics = new ReplayAnalyticsService(sessionRepo, tradeRepo);
  const events = new ReplayEventsService(deps.events);
  const history = new ReplayHistoryService(sessionRepo, new DrizzleReplayHistoryRepository(deps.db));
  return {
    services: { sessions, trades, events, playbooks, analytics, history },
    routes: replayRoutes({ sessions, trades, events, playbooks, analytics, history, requireActiveUser: deps.requireActiveUser }),
  };
}

export type ReplayModule = ReturnType<typeof createReplayModule>;
