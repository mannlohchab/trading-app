// Community module. The community itself (posts, threads, likes, follows, images and HLS video)
// is a separate Express service, community-service. Here Elysia is only the middle:
//   - the gateway authenticates the user and forwards /api/v1/community/* to the service;
//   - media links (/api/v1/community-media/*) pass through without a session;
//   - two internal endpoints answer the service: is this symbol tradable, and today's research
//     note for the tradinggurukul.ai account.
import { Elysia } from 'elysia';
import type { AppDatabase } from '../../db/types';
import type { UserGuard } from '../identity';
import { DailyResearchWriter, type ResearchDeps } from './application/daily-research';
import type { AuthorProfiles, CommunityUpstream, InstrumentResolver } from './application/ports';
import { communityGatewayRoutes } from './http/gateway.routes';
import { communityInternalRoutes } from './http/internal.routes';
import { DrizzleAuthorProfiles } from './infrastructure/drizzle-author-profiles';

export type { AuthorProfiles, CommunityUpstream, InstrumentResolver } from './application/ports';
export type { ResearchDeps, ResearchNote } from './application/daily-research';

/** Resolves a user's symbol against the market module's active instruments. */
export function marketInstrumentResolver(market: {
  isActiveInstrument(exchange: string, symbol: string): Promise<boolean>;
  listExchanges(): Promise<{ code: string }[]>;
}): InstrumentResolver {
  return {
    async resolve(symbol, exchange) {
      const codes = exchange ? [exchange.trim().toUpperCase()] : (await market.listExchanges()).map(e => e.code);
      for (const code of codes) if (await market.isActiveInstrument(code, symbol)) return { exchange: code, symbol };
      return null;
    },
  };
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** After the first try: 5 s, 30 s, 2 min, 10 min, 1 h. */
const DEACTIVATE_RETRY_MS = [5_000, 30_000, 120_000, 600_000, 3_600_000] as const;

export function createCommunityModule(deps: {
  db: AppDatabase;
  requireActiveUser: UserGuard;
  instruments: InstrumentResolver;
  /** Where the community service listens, and the secret shared with it. */
  upstream: CommunityUpstream;
  /** Public origin of the API, for media links. */
  publicBaseUrl: string;
  /** Market data, headlines and (optionally) a model for the daily research note. */
  research: ResearchDeps;
  profiles?: AuthorProfiles;
  fetch?: Fetcher;
  /** Waits between tries at hiding a deleted account's posts (tests shorten them). */
  deactivateRetryMs?: readonly number[];
}) {
  const research = new DailyResearchWriter(deps.research);
  const send = deps.fetch ?? fetch;
  const routes = new Elysia()
    .use(communityGatewayRoutes({
      requireActiveUser: deps.requireActiveUser,
      profiles: deps.profiles ?? new DrizzleAuthorProfiles(deps.db),
      upstream: deps.upstream,
      publicBaseUrl: deps.publicBaseUrl,
      fetch: deps.fetch,
    }))
    .use(communityInternalRoutes({ secret: deps.upstream.secret, instruments: deps.instruments, research }));

  return {
    research,
    routes,
    /**
     * Hides everything an account posted when it asks to be deleted. The account can no longer sign
     * in either way, and its posts come back if the deletion is cancelled. If the community service
     * cannot be reached (a restart, a deploy), it is asked again in the background for a while, so
     * the posts do not stay public because of bad timing.
     */
    async deactivateAuthor(userId: string, attempt = 0): Promise<void> {
      let problem: string;
      try {
        const response = await send(`${deps.upstream.url.replace(/\/+$/, '')}/internal/users/${encodeURIComponent(userId)}/deactivate`, {
          method: 'POST', headers: { 'x-internal-secret': deps.upstream.secret }, signal: AbortSignal.timeout(5000),
        });
        if (response.ok) return;
        problem = `status ${response.status}`;
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      const wait = (deps.deactivateRetryMs ?? DEACTIVATE_RETRY_MS)[attempt];
      if (wait === undefined) {
        console.warn(`[community] could not hide the posts of a deleted account after ${attempt + 1} tries: ${problem}`);
        return;
      }
      const timer = setTimeout(() => void this.deactivateAuthor(userId, attempt + 1), wait);
      // Never keeps the process alive on its own.
      (timer as { unref?: () => void }).unref?.();
    },
  };
}

export type CommunityModule = ReturnType<typeof createCommunityModule>;
