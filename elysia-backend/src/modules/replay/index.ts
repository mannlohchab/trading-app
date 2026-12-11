// Replay module: named manual-backtest sessions (FX Replay-style) for the vendored terminal,
// mounted at /api/v1/terminal/replay. The terminal calls '/api/replay/...'; its API helper
// rewrites that to '/api/v1/terminal/replay/...'.
import type { AppDatabase } from '../../db/types';
import type { EconomicEventsReader } from '../calendar';
import type { UserGuard } from '../identity';
import { ReplayEventsService } from './application/replay-events.service';
import { ReplaySessionService } from './application/replay-session.service';
import { ReplayTradeService } from './application/replay-trade.service';
import { replayRoutes } from './http/replay.routes';
import { DrizzleReplaySessionRepository, DrizzleReplayTradeRepository } from './infrastructure/drizzle-replay.repository';

export function createReplayModule(deps: { db: AppDatabase; requireActiveUser: UserGuard; events: EconomicEventsReader }) {
  const sessionRepo = new DrizzleReplaySessionRepository(deps.db);
  const tradeRepo = new DrizzleReplayTradeRepository(deps.db);
  const sessions = new ReplaySessionService(sessionRepo);
  const trades = new ReplayTradeService(sessionRepo, tradeRepo);
  const events = new ReplayEventsService(deps.events);
  return {
    services: { sessions, trades, events },
    routes: replayRoutes({ sessions, trades, events, requireActiveUser: deps.requireActiveUser }),
  };
}

export type ReplayModule = ReturnType<typeof createReplayModule>;
