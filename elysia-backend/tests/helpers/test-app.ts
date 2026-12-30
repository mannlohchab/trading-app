import { createApp } from '../../src/app';
import type { AuthConfig } from '../../src/config';
import { clientIpResolver } from '../../src/http/client-ip';
import { createAdminModule } from '../../src/modules/admin';
import { createIdentityModule, type SmsSender } from '../../src/modules/identity';
import { createAiModule } from '../../src/modules/ai';
import { replayTradeHistory } from '../../src/modules/ai/infrastructure/trade-history';
import { backtestGateway } from '../../src/modules/ai/infrastructure/gateways';
import { backtestResearchGateway } from '../../src/modules/ai/infrastructure/backtest-research.gateway';
import { createLiveTestingGateway } from '../../src/modules/ai/infrastructure/live-testing.gateway';
import { createBacktestingModule } from '../../src/modules/backtesting';
import type { CandleHistory } from '../../src/modules/backtesting/backtesting.market-history';
import { silentLogger } from '../../src/logger';
import { createMarketModule } from '../../src/modules/market';
import { createCommunityModule, marketInstrumentResolver } from '../../src/modules/community';
import { createCalendarModule, type CalendarRequest } from '../../src/modules/calendar';
import { betterAuthAccount, createTerminalModule } from '../../src/modules/terminal';
import { createReplayModule } from '../../src/modules/replay';
import { createNewsModule, type NewsSource } from '../../src/modules/news';
import { createPaperTradingModule } from '../../src/modules/paper-trading';
import { createPortfolioModule, marketPriceSource } from '../../src/modules/portfolio';
import { createJournalModule } from '../../src/modules/journal';
import { createProfilesModule } from '../../src/modules/profiles';
import { createStrategiesModule } from '../../src/modules/strategies';
import { FakeChatModel, FakeDescriber, FAKE_MODELS } from './fake-ai';
import { FakeFeed, FakeForexProvider, FakeProvider } from './fake-market';
import { createTestDb } from './test-db';

export const TEST_ORIGIN = 'http://localhost:4001';

/** Records texts instead of sending them, so tests can read the OTP. */
export class FakeSms implements SmsSender {
  readonly name = 'fake';
  sent: { to: string; message: string }[] = [];
  fail = false;
  async send(to: string, message: string) {
    if (this.fail) throw new Error('provider down');
    this.sent.push({ to, message });
  }
  lastCode() {
    return this.sent.at(-1)?.message.match(/\b(\d{6})\b/)?.[1];
  }
}

/** Tests use the real sandbox: bubblewrap where available (as in production), else resource limits only. */
export const TEST_SANDBOX_MODE: 'bwrap' | 'process' = (process.env.TEST_SANDBOX_MODE as 'bwrap' | 'process') ?? (Bun.which('bwrap') ? 'bwrap' : 'process');

/** Candle backfill stand-in: tests seed market_candles directly; this records what was asked for. */
export class FakeHistory implements CandleHistory {
  calls: Parameters<CandleHistory['ensure']>[0][] = [];
  fail: Error | null = null;
  async ensure(input: Parameters<CandleHistory['ensure']>[0]) {
    this.calls.push(input);
    if (this.fail) throw this.fail;
  }
}

export class FakeClock {
  constructor(public current = new Date()) {}
  now = () => new Date(this.current);
  advance(seconds: number) { this.current = new Date(this.current.getTime() + seconds * 1000); }
}

const authConfig = (overrides: Partial<AuthConfig> = {}): AuthConfig => ({
  secret: 'test-secret-test-secret-test-secret-0000',
  baseUrl: TEST_ORIGIN,
  trustedOrigins: [TEST_ORIGIN],
  google: { clientId: 'test-google-client', clientSecret: 'test-google-secret' },
  apple: undefined,
  appleBundleId: undefined,
  ...overrides,
});

/** The real app (real Better Auth, real migrations) on an in-memory Postgres. */
export async function createTestApp(options: { auth?: Partial<AuthConfig>; pingDatabase?: () => Promise<boolean>; aiLimits?: { fast: number; normal: number }; aiConfigured?: boolean; backtestEngine?: import('../../src/modules/backtesting').BacktestEngine; signalEngine?: import('../../src/modules/backtesting').StrategySignalEngine; newsSources?: NewsSource[]; calendarRequest?: CalendarRequest;
  /** Writes upload notes; defaults to a fake that names the file. `false`: none. */
  attachmentDescriber?: import('../../src/modules/ai/application/ports').AttachmentDescriber | false;
  /** A real model instead of the scripted fake (bench/agent-eval.ts). */
  chat?: { providers: import('../../src/modules/ai').ChatModelProvider[]; models: import('../../src/modules/ai').ModelProfile[]; defaultModelId: string; fallbackModelIds?: string[] };
  /** Adds the FOREX exchange (currency pairs and gold). */
  forex?: boolean;
  /** Where the test clock starts; now by default. */
  now?: Date;
  /** Voice chat: a text-to-speech provider for POST /api/v1/ai/speech. */
  speech?: import('../../src/modules/ai/http/ai.routes').SpeechSynthesizer;
  /** Voice typing: a speech-to-text provider for POST /api/v1/ai/transcribe. */
  transcriber?: import('../../src/modules/ai/http/ai.routes').SpeechTranscriber;
} = {}) {
  const database = await createTestDb();
  const sms = new FakeSms();
  const clock = new FakeClock(options.now);
  // Tests act as a trusted reverse proxy that sets X-Forwarded-For.
  const identity = createIdentityModule({ db: database.appDb, config: authConfig(options.auth), sms, clock, clientIp: clientIpResolver('x-forwarded-for') });
  const admin = createAdminModule({ db: database.appDb, requireActiveUser: identity.requireActiveUser, hashPassword: identity.hashPassword, clock });
  const profiles = createProfilesModule({ db: database.appDb, requireActiveUser: identity.requireActiveUser });
  const calendar = createCalendarModule({ db: database.appDb, requireActiveUser: identity.requireActiveUser, request: options.calendarRequest ?? (async () => Response.json([])), now: () => clock.now().getTime() });
  const provider = new FakeProvider();
  const feed = new FakeFeed();
  const market = createMarketModule({ db: database.appDb, requireActiveUser: identity.requireActiveUser, exchanges: [{ provider, feed }, ...(options.forex ? [{ provider: new FakeForexProvider(), feed: new FakeFeed('FOREX') }] : [])], clock });
  const strategies = createStrategiesModule({
    db: database.appDb, requireActiveUser: identity.requireActiveUser,
    instruments: { isActive: (exchange, symbol) => market.service.isActiveInstrument(exchange, symbol) },
  });
  const portfolio = createPortfolioModule({ db: database.appDb, requireActiveUser: identity.requireActiveUser, prices: marketPriceSource(market.service), clock });
  const model = new FakeChatModel();
  const describer = new FakeDescriber();
  const history = new FakeHistory();
  const backtesting = createBacktestingModule({
    db: database.appDb, requireActiveUser: identity.requireActiveUser, market: market.service, strategies: strategies.service,
    sandbox: { mode: TEST_SANDBOX_MODE }, history, clock, log: silentLogger, engine: options.backtestEngine,
  });
  const paperTrading = createPaperTradingModule({
    db: database.appDb, requireActiveUser: identity.requireActiveUser, market: { service: market.service, hub: market.hub },
    events: calendar.events,
    signals: options.signalEngine ?? backtesting.signals, queue: backtesting.queue, clock, log: silentLogger,
  });
  const journal = createJournalModule({ db: database.appDb, requireActiveUser: identity.requireActiveUser });
  const ai = createAiModule({
    practice: { practiceStats: (userId, since) => replay.services.trades.practiceStats(userId, since) },
    tradeHistory: replayTradeHistory({ closedTrades: userId => replay.services.history.closedTrades(userId) }),
    journal: journal.service, attachmentDescriber: options.attachmentDescriber ?? describer,
    db: database.appDb, requireActiveUser: identity.requireActiveUser,
    ...(options.chat
      ? { providers: options.chat.providers, models: options.chat.models, defaultModelId: options.chat.defaultModelId, fallbackModelIds: options.chat.fallbackModelIds ?? [] }
      : { providers: options.aiConfigured === false ? [] : [model], models: FAKE_MODELS, defaultModelId: 'fake-main', fallbackModelIds: ['fake-backup'] }),
    limits: options.aiLimits ?? { fast: 1_000_000, normal: 1_000_000 },
    market: market.service, strategies: strategies.service, profiles: profiles.service, portfolio: portfolio.service,
    research: backtestResearchGateway({ backtests: backtesting.service, experiments: backtesting.experiments, strategies: strategies.service }),
    liveTesting: createLiveTestingGateway({ paper: paperTrading.services, strategies: strategies.service }),
    backtest: backtestGateway(backtesting.service), clock, morningDecode: undefined, ...(options.speech && { speech: options.speech }), ...(options.transcriber && { transcriber: options.transcriber }),
  });

  const news = createNewsModule({ db: database.appDb, requireActiveUser: identity.requireActiveUser, sources: options.newsSources ?? [], clock });
  const community = createCommunityModule({
    db: database.appDb, requireActiveUser: identity.requireActiveUser, instruments: marketInstrumentResolver(market.service), publicBaseUrl: TEST_ORIGIN, clock,
  });
  const terminal = createTerminalModule({ db: database.appDb, requireActiveUser: identity.requireActiveUser, market: { service: market.service, hub: market.hub }, account: betterAuthAccount(identity.auth), clock });
  const replay = createReplayModule({ db: database.appDb, requireActiveUser: identity.requireActiveUser, events: calendar.events });
  const nativeApp = createApp({ clientOrigin: '*', pingDatabase: options.pingDatabase ?? (async () => true), identity, profiles, market, strategies, ai, backtesting, paperTrading, news, community, portfolio, journal, calendar, terminal, replay, admin });
  const app = Object.assign(nativeApp, {
    request: (path: string, init?: RequestInit) => nativeApp.handle(new Request(new URL(path, TEST_ORIGIN).href, init)),
  });
  return { app, identity, admin, profiles, market, strategies, ai, backtesting, paperTrading, news, community, portfolio, journal, calendar, terminal, replay, history, model, describer, provider, feed, sms, clock, ...database };
}

let clientCount = 0;

/**
 * Small cookie-jar client for driving the auth API like a browser/app would.
 * Each client gets its own IP so rate limits apply per client, as they would in production.
 */
export function client(app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }, ip = `10.0.${Math.floor(++clientCount / 250)}.${clientCount % 250}`) {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { Origin: TEST_ORIGIN, 'X-Forwarded-For': ip, ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const setCookies = res.headers.getSetCookie();
    for (const c of setCookies) {
      const [pair] = c.split(';');
      const [name] = pair!.split('=');
      const rest = cookie.split('; ').filter(p => p && !p.startsWith(`${name}=`));
      cookie = (c.includes('Max-Age=0') ? rest : [...rest, pair!]).join('; ');
    }
    const text = await res.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, body: parsed, headers: res.headers };
  };
  return {
    get: (path: string) => call('GET', path),
    post: (path: string, body: unknown = {}) => call('POST', path, body),
    patch: (path: string, body: unknown = {}) => call('PATCH', path, body),
    put: (path: string, body?: unknown) => call('PUT', path, body),
    delete: (path: string) => call('DELETE', path),
    get cookie() { return cookie; },
  };
}
