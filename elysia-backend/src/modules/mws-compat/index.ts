// MWS Charts compatibility module: the API the vendored MWS Charts terminal (frontend/webapp/public/mws)
// expects, mounted at /api/v1/mws and served from our own modules. It only translates shapes; market
// data comes from the market module and the terminal's saved documents live in mws_docs.
import type { AppDatabase } from '../../db/types';
import type { UserGuard } from '../identity';
import type { LiveMarketHub } from '../market/application/live-market.hub';
import type { MarketDataService } from '../market/application/market-data.service';
import { MwsDocsService } from './application/mws-docs.service';
import { MwsMarketService } from './application/mws-market.service';
import { mwsRoutes, type MwsAccount } from './http/mws.routes';
import { DrizzleMwsDocRepository } from './infrastructure/drizzle-mws-docs.repository';

export type { MwsAccount } from './http/mws.routes';

export function createMwsCompatModule(deps: {
  db: AppDatabase;
  requireActiveUser: UserGuard;
  market: { service: MarketDataService; hub: LiveMarketHub };
  account: MwsAccount;
  clock?: { now: () => Date };
}) {
  const docs = new MwsDocsService(new DrizzleMwsDocRepository(deps.db));
  const market = new MwsMarketService(deps.market.service, deps.clock);
  return {
    docs,
    market,
    routes: mwsRoutes({ docs, market, hub: deps.market.hub, requireActiveUser: deps.requireActiveUser, account: deps.account }),
  };
}

/** Account actions for the terminal, done through Better Auth's server API. */
export function betterAuthAccount(auth: {
  api: {
    signOut(input: { headers: Headers; asResponse: true }): Promise<Response>;
    updateUser(input: { headers: Headers; body: { name: string } }): Promise<unknown>;
    changePassword(input: { headers: Headers; body: { currentPassword: string; newPassword: string } }): Promise<unknown>;
  };
}): MwsAccount {
  return {
    signOut: async headers => {
      const response = await auth.api.signOut({ headers, asResponse: true });
      const out = Response.json({ ok: true }, { status: response.ok ? 200 : response.status });
      for (const cookie of response.headers.getSetCookie()) out.headers.append('Set-Cookie', cookie);
      return out;
    },
    updateName: async (headers, name) => { await auth.api.updateUser({ headers, body: { name } }); },
    changePassword: async (headers, currentPassword, newPassword) => {
      await auth.api.changePassword({ headers, body: { currentPassword, newPassword } });
    },
  };
}

export type MwsCompatModule = ReturnType<typeof createMwsCompatModule>;
