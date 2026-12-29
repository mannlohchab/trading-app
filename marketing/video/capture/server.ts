// A private TradingGurukul API for filming: the real modules on an in-memory
// Postgres (PGlite), live public Binance prices, and a seeded demo account.
// No Docker. With AGENT=mimo the MiMo settings are read from elysia-backend/.env (and
// nothing else). Restart it before every capture run.
import { createApp } from '../../../elysia-backend/src/app';
import { clientIpResolver } from '../../../elysia-backend/src/http/client-ip';
import { silentLogger } from '../../../elysia-backend/src/logger';
import { createAiModule, MIMO_DEFAULT_MODEL, MIMO_MODELS, MimoChatProvider } from '../../../elysia-backend/src/modules/ai';
import { readFileSync } from 'node:fs';
import { backtestGateway } from '../../../elysia-backend/src/modules/ai/infrastructure/gateways';
import { backtestResearchGateway } from '../../../elysia-backend/src/modules/ai/infrastructure/backtest-research.gateway';
import { createLiveTestingGateway } from '../../../elysia-backend/src/modules/ai/infrastructure/live-testing.gateway';
import { createBacktestingModule } from '../../../elysia-backend/src/modules/backtesting';
import { createCalendarModule } from '../../../elysia-backend/src/modules/calendar';
import { createCommunityModule, marketInstrumentResolver } from '../../../elysia-backend/src/modules/community';
import { ConsoleSmsSender, createIdentityModule } from '../../../elysia-backend/src/modules/identity';
import { binanceAdapters, createMarketModule } from '../../../elysia-backend/src/modules/market';
import { createNewsModule } from '../../../elysia-backend/src/modules/news';
import { createPaperTradingModule } from '../../../elysia-backend/src/modules/paper-trading';
import { createPortfolioModule, marketPriceSource } from '../../../elysia-backend/src/modules/portfolio';
import { createProfilesModule } from '../../../elysia-backend/src/modules/profiles';
import { createStrategiesModule } from '../../../elysia-backend/src/modules/strategies';
import { betterAuthAccount, createTerminalModule } from '../../../elysia-backend/src/modules/terminal';
import { startJobRunner } from '../../../elysia-backend/src/composition';
import { StandInModel, STAND_IN_MODEL } from './stand-in';
import { createTestDb } from '../../../elysia-backend/tests/helpers/test-db';

const PORT = Number(process.env.PORT ?? 4411);
const ORIGIN = `http://localhost:${PORT}`;
const WEB = process.env.WEB_ORIGIN ?? 'http://localhost:5411';
const MOBILE = process.env.MOBILE_ORIGIN ?? 'http://localhost:8481';
export const DEMO = { email: 'demo@tradinggurukul.test', password: 'capture-pass-1234', name: 'Aarav Sharma' };

const env = Object.fromEntries(
  readFileSync(new URL('../../../elysia-backend/.env', import.meta.url), 'utf8')
    .split('\n')
    .filter(line => line.startsWith('MIMO_'))
    .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]),
);
const mimo = {
  apiKey: env.MIMO_API_KEY!,
  baseUrl: env.MIMO_BASE_URL || 'https://token-plan-sgp.xiaomimimo.com/v1',
  textModel: env.MIMO_TEXT_MODEL || 'mimo-v2.6-pro-ultraspeed',
  chatModel: undefined,
};

// AGENT=mimo films the real model; the default is the scripted stand-in (see stand-in.ts).
const real = process.env.AGENT === 'mimo';
const database = await createTestDb();
const db = database.appDb;
const identity = createIdentityModule({
  db,
  config: { secret: 'capture-only-secret-capture-only-secret-00', baseUrl: ORIGIN, trustedOrigins: [ORIGIN, WEB, MOBILE], google: undefined, apple: undefined, appleBundleId: undefined },
  sms: new ConsoleSmsSender(),
  clientIp: clientIpResolver(undefined),
});
const requireActiveUser = identity.requireActiveUser;
const profiles = createProfilesModule({ db, requireActiveUser });
const calendar = createCalendarModule({ requireActiveUser });
const market = createMarketModule({ db, requireActiveUser, exchanges: [binanceAdapters()] });
const strategies = createStrategiesModule({ db, requireActiveUser, instruments: { isActive: (e, s) => market.service.isActiveInstrument(e, s) } });
const portfolio = createPortfolioModule({ db, requireActiveUser, prices: marketPriceSource(market.service) });
const backtesting = createBacktestingModule({ db, requireActiveUser, market: market.service, strategies: strategies.service, sandbox: { mode: 'process' }, log: silentLogger });
const paperTrading = createPaperTradingModule({ db, requireActiveUser, market: { service: market.service, hub: market.hub }, signals: backtesting.signals, queue: backtesting.queue, log: silentLogger });
const ai = createAiModule({
  db, requireActiveUser, providers: [real ? new MimoChatProvider(mimo) : new StandInModel()], models: real ? MIMO_MODELS : [STAND_IN_MODEL],
  defaultModelId: real ? MIMO_DEFAULT_MODEL : STAND_IN_MODEL.id, fallbackModelIds: real ? MIMO_MODELS.map(m => m.id).filter(id => id !== MIMO_DEFAULT_MODEL) : [], limits: { turnsPerDay: 60, tokensPerDay: 2_000_000 },
  market: market.service, strategies: strategies.service, profiles: profiles.service, portfolio: portfolio.service,
  research: backtestResearchGateway({ backtests: backtesting.service, experiments: backtesting.experiments, strategies: strategies.service }),
  liveTesting: createLiveTestingGateway({ paper: paperTrading.services, strategies: strategies.service }),
  backtest: backtestGateway(backtesting.service), morningDecode: undefined,
});
const news = createNewsModule({ db, requireActiveUser, sources: [] });
const community = createCommunityModule({ db, requireActiveUser, instruments: marketInstrumentResolver(market.service), publicBaseUrl: ORIGIN });
const terminal = createTerminalModule({ db, requireActiveUser, market: { service: market.service, hub: market.hub }, account: betterAuthAccount(identity.auth) });
const modules = { identity, profiles, market, strategies, ai, backtesting, paperTrading, news, community, portfolio, calendar, terminal };

createApp({ clientOrigin: [WEB, MOBILE], pingDatabase: async () => true, ...modules }).listen(PORT);
market.startCatalogSync();
await startJobRunner(modules, 'capture');

// Demo account, already verified.
await identity.auth.api.signUpEmail({ body: DEMO });
await database.client.query(
  `update users set status='ACTIVE', phone_number='+910000000000', phone_number_verified=true, phone_verified_at=now(), email_verified=true, email_verified_at=now() where email=$1`,
  [DEMO.email],
);
console.log(`capture server ready on ${ORIGIN}`);
