// Terminal module: the API the vendored terminal (frontend/webapp/public/terminal)
// expects, mounted at /api/v1/terminal and served from our own modules. It only translates shapes; market
// data comes from the market module and the terminal's saved documents live in terminal_docs.
import type { AppDatabase } from '../../db/types';
import type { UserGuard } from '../identity';
import type { LiveMarketHub } from '../market/application/live-market.hub';
import type { MarketDataService } from '../market/application/market-data.service';
import { TerminalDocsService } from './application/terminal-docs.service';
import { TerminalMarketService } from './application/terminal-market.service';
import { terminalRoutes, type TerminalAccount } from './http/terminal.routes';
import { DrizzleTerminalDocRepository } from './infrastructure/drizzle-terminal-docs.repository';

export type { TerminalAccount } from './http/terminal.routes';

export function createTerminalModule(deps: {
  db: AppDatabase;
  requireActiveUser: UserGuard;
  market: { service: MarketDataService; hub: LiveMarketHub };
  account: TerminalAccount;
  clock?: { now: () => Date };
}) {
  const docs = new TerminalDocsService(new DrizzleTerminalDocRepository(deps.db));
  const market = new TerminalMarketService(deps.market.service, deps.clock);
  return {
    docs,
    market,
    routes: terminalRoutes({ docs, market, hub: deps.market.hub, requireActiveUser: deps.requireActiveUser, account: deps.account }),
  };
}

/** Account actions for the terminal, done through Better Auth's server API. */
export function betterAuthAccount(auth: {
  api: {
    signOut(input: { headers: Headers; asResponse: true }): Promise<Response>;
    updateUser(input: { headers: Headers; body: { name: string } }): Promise<unknown>;
    changePassword(input: { headers: Headers; body: { currentPassword: string; newPassword: string } }): Promise<unknown>;
  };
}): TerminalAccount {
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

export type TerminalModule = ReturnType<typeof createTerminalModule>;
