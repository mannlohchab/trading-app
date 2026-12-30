// Builds every module from configuration. Shared by the API server (index.ts) and the standalone
// jobs worker (jobs-worker.ts).
import { config } from './config';
import { db } from './db/client';
import { clientIpResolver } from './http/client-ip';
import { createLogger } from './logger';
import { CEREBRAS_MODELS, CerebrasChatProvider, createAiModule, FREE_VISION_PROFILE, MIMO_DEFAULT_MODEL, MIMO_MODELS, MimoChatProvider, NEMOTRON_FREE_MODEL, WORKERS_AI_MODELS, OpenRouterChatProvider, WorkersAiProvider } from './modules/ai';
import { backtestGateway } from './modules/ai/infrastructure/gateways';
import { replayTradeHistory } from './modules/ai/infrastructure/trade-history';
import { backtestResearchGateway } from './modules/ai/infrastructure/backtest-research.gateway';
import { createLiveTestingGateway } from './modules/ai/infrastructure/live-testing.gateway';
import { createBacktestingModule } from './modules/backtesting';
import { verifySandboxIsolation } from './modules/backtesting/workers/backtest.worker-manager';
import { createAdminModule } from './modules/admin';
import { ConsoleSmsSender, createIdentityModule, type SmsSender } from './modules/identity';
import { binanceAdapters, createMarketModule, dhanAdapters, eodhdAdapters, fastForexAdapters, tradingViewAdapters, trueDataAdapters } from './modules/market';
import { createCommunityModule, marketInstrumentResolver } from './modules/community';
import { createCalendarModule } from './modules/calendar';
import { betterAuthAccount, createTerminalModule } from './modules/terminal';
import { createReplayModule } from './modules/replay';
import { createNewsModule, newsSourcesFromConfig } from './modules/news';
import { createPaperTradingModule } from './modules/paper-trading';
import { createPortfolioModule, marketPriceSource } from './modules/portfolio';
import { createJournalModule } from './modules/journal';
import { createProfilesModule } from './modules/profiles';
import { createStrategiesModule } from './modules/strategies';
import { JobRunner } from './modules/system/jobs';

function smsSender(provider: string): SmsSender {
  if (provider === 'console') return new ConsoleSmsSender();
  throw new Error(`Unknown SMS_PROVIDER "${provider}"`);
}

const forexSourceConfigured = Boolean(config.market.eodhd || config.market.fastForex || config.market.dhan);

function forexAdapters() {
  if (config.market.eodhd) return [eodhdAdapters(config.market.eodhd)];
  if (config.market.fastForex) return [fastForexAdapters(config.market.fastForex)];
  if (config.market.dhan) return [dhanAdapters(config.market.dhan)];
  return [];
}

export function composeModules(options: { connectMarketFeeds?: boolean } = {}) {
  const identity = createIdentityModule({
    db,
    config: config.auth,
    sms: smsSender(config.sms.provider),
    clientIp: clientIpResolver(config.http.trustedProxyIpHeader),
  });
  const admin = createAdminModule({ db, requireActiveUser: identity.requireActiveUser, hashPassword: identity.hashPassword });
  const profiles = createProfilesModule({ db, requireActiveUser: identity.requireActiveUser });
  const calendar = createCalendarModule({ db, requireActiveUser: identity.requireActiveUser, earnings: { apiKey: config.dataProviders.alphaVantage?.apiKey } });
  const market = createMarketModule({
    db,
    requireActiveUser: identity.requireActiveUser,
    connectMarketFeeds: options.connectMarketFeeds,
    exchanges: [
      binanceAdapters(),
      // FOREX: the first configured of EODHD (spot), FastForex (spot), Dhan (currency futures), else the gateway.
      ...forexAdapters(),
      ...(config.market.trueData ? [trueDataAdapters(config.market.trueData)] : []),
      // The gateway serves only what the richer sources don't: NSE without TrueData, forex without EODHD, FastForex or Dhan.
      ...(config.market.tradingView
        ? tradingViewAdapters(config.market.tradingView, [
          ...(config.market.trueData ? [] : ['NSE']),
          ...(forexSourceConfigured ? [] : ['FOREX']),
        ])
        : []),
    ],
  });
  const strategies = createStrategiesModule({
    db,
    requireActiveUser: identity.requireActiveUser,
    instruments: { isActive: (exchange, symbol) => market.service.isActiveInstrument(exchange, symbol) },
  });
  const portfolio = createPortfolioModule({ db, requireActiveUser: identity.requireActiveUser, prices: marketPriceSource(market.service) });
  const journal = createJournalModule({ db, requireActiveUser: identity.requireActiveUser });
  const backtesting = createBacktestingModule({
    db,
    requireActiveUser: identity.requireActiveUser,
    market: market.service,
    strategies: strategies.service,
    sandbox: config.backtesting.sandbox,
  });
  const news = createNewsModule({
    db,
    requireActiveUser: identity.requireActiveUser,
    sources: newsSourcesFromConfig(config.news.sources),
    retentionDays: config.news.retentionDays,
    log: createLogger('news'),
  });
  const md = config.ai.morningDecode;
  const paperTrading = createPaperTradingModule({
    db,
    requireActiveUser: identity.requireActiveUser,
    market: { service: market.service, hub: market.hub },
    events: calendar.events,
    signals: backtesting.signals,
    queue: backtesting.queue,
  });
  const ai = createAiModule({
    journal: journal.service,
    // Read when a reply is written, long after `replay` below exists.
    practice: { practiceStats: (userId, since) => replay.services.trades.practiceStats(userId, since) },
    tradeHistory: replayTradeHistory({ closedTrades: userId => replay.services.history.closedTrades(userId) }),
    db,
    requireActiveUser: identity.requireActiveUser,
    // With a MiMo key, MiMo answers chat and OpenRouter's free models back it up, unless free Nemotron is made
    // first (config.ai.nemotronFirst). Without one: free Nemotron / Workers AI.
    providers: [...(config.ai.cerebras ? [new CerebrasChatProvider(config.ai.cerebras)] : []), ...(config.ai.mimo
      ? [...(config.ai.openRouter ? [new OpenRouterChatProvider(config.ai.openRouter)] : []), new MimoChatProvider(config.ai.mimo)]
      : [
        ...(config.ai.openRouter ? [new OpenRouterChatProvider(config.ai.openRouter)] : []),
        ...(config.ai.cloudflare ? [new WorkersAiProvider(config.ai.cloudflare)] : []),
      ])],
    models: [...(config.ai.cerebras ? CEREBRAS_MODELS : []), ...(config.ai.mimo
      ? [...(config.ai.nemotronFirst ? [NEMOTRON_FREE_MODEL] : []), ...(config.ai.mimo.chatModel
        ? [{
          id: MIMO_DEFAULT_MODEL,
          provider: 'mimo' as const,
          providerModel: config.ai.mimo.chatModel,
          label: config.ai.mimo.chatModel,
          supportsTools: true,
          // Any OpenAI-compatible model: tried with the chart picture, and without it if it refuses.
          supportsImages: true,
          contextWindow: 128_000,
          maxOutputTokens: 8192,
        }]
        : MIMO_MODELS), ...(!config.ai.nemotronFirst && config.ai.openRouter ? [NEMOTRON_FREE_MODEL, FREE_VISION_PROFILE] : [])]
      : [
        ...(config.ai.openRouter ? [NEMOTRON_FREE_MODEL, FREE_VISION_PROFILE] : []),
        ...WORKERS_AI_MODELS,
      ])],
    defaultModelId: config.ai.defaultModel,
    fallbackModelIds: config.ai.fallbackModels,
    limits: config.ai.limits,
    encoding: config.ai.encoding,
    events: createLogger('ai'),
    market: market.service,
    strategies: strategies.service,
    profiles: profiles.service,
    portfolio: portfolio.service,
    research: backtestResearchGateway({ backtests: backtesting.service, experiments: backtesting.experiments, strategies: strategies.service }),
    liveTesting: createLiveTestingGateway({ paper: paperTrading.services, strategies: strategies.service }),
    backtest: backtestGateway(backtesting.service),
    morningDecode: md,
    webResearch: config.ai.webResearch,
    ...(config.ai.openRouter && { transcription: { ...config.ai.openRouter, model: config.ai.sttModel } }),
    mem0: config.ai.mem0,
    newsHeadlines: {
      latest: async (limit) => {
        const page = await news.service.list({ limit });
        return page.articles.map(a => ({ title: a.title, publisher: a.publisher.name, assets: a.assets }));
      },
    },
  });
  console.log(config.ai.mem0
    ? `[ai] long-term memory: Mem0 (${config.ai.mem0.baseUrl ?? 'https://api.mem0.ai'})`
    : '[ai] long-term memory: database');
  if (config.ai.mimo) console.log(`[ai] main model: MiMo (${config.ai.defaultModel}, fallbacks ${config.ai.fallbackModels.join(', ')}) via ${config.ai.mimo.baseUrl}`);
  else if (!config.ai.openRouter && !config.ai.cloudflare) console.warn('[ai] No chat model configured: set MIMO_API_KEY (or OPENROUTER_API_KEY / CF_ACCOUNT_ID+CF_API_TOKEN)');
  else if (config.ai.openRouter) console.log('[ai] default chat model is free Nemotron when AI_DEFAULT_MODEL is nemotron-free');
  if (md.scriptProvider === 'gemini' && !md.gemini) console.warn('[ai] GEMINI_API_KEY not set: Morning Decode will use the factual fallback script');
  if (md.scriptProvider === 'openrouter' && !md.openRouter) console.warn('[ai] OPENROUTER_API_KEY not set: Morning Decode script provider openrouter is unavailable');
  if (config.ai.webResearch) {
    console.log(`[ai] web research enabled: ${config.ai.webResearch.model.provider} ${config.ai.webResearch.model.model} via ${config.ai.webResearch.firecrawlBaseUrl}`);
  } else if (process.env.FIRECRAWL_API_URL?.trim()) {
    console.warn('[ai] FIRECRAWL_API_URL is set but web research is off: set MIMO_API_KEY (or OPENROUTER_API_KEY with a free Nemotron RESEARCH_MODEL)');
  }
  if (!md.openRouter) console.warn('[ai] OPENROUTER_API_KEY not set: Morning Decode audio (TTS) will be unavailable');

  const community = createCommunityModule({
    db,
    requireActiveUser: identity.requireActiveUser,
    instruments: marketInstrumentResolver(market.service),
    publicBaseUrl: config.auth.baseUrl,
  });
  const terminal = createTerminalModule({
    db,
    requireActiveUser: identity.requireActiveUser,
    market: { service: market.service, hub: market.hub },
    account: betterAuthAccount(identity.auth),
  });
  const replay = createReplayModule({ db, requireActiveUser: identity.requireActiveUser, events: calendar.events });
  return { identity, admin, profiles, market, strategies, ai, backtesting, paperTrading, news, community, portfolio, journal, calendar, terminal, replay };
}

/** Starts the job runner after proving the sandbox isolates. Returns a stop function. */
export async function startJobRunner(modules: ReturnType<typeof composeModules>, workerId: string) {
  const log = createLogger('jobs');
  const { backtesting } = modules;
  // Without a sandbox, backtest jobs are not run, but paper trading (resting orders, liquidations) still is.
  let sandboxReady = false;
  try {
    await backtesting.workers.prepare();
    const check = await verifySandboxIsolation(backtesting.workers, new URL('..', import.meta.url).pathname);
    if (!check.isolated) {
      log(config.isProduction ? 'error' : 'warn', 'Backtest sandbox is NOT isolated', { mode: config.backtesting.sandbox.mode, problems: check.problems });
      if (config.isProduction && config.backtesting.sandbox.mode === 'bwrap') throw new Error(`Backtest sandbox is not isolated: ${check.problems.join('; ')}`);
    } else {
      log('info', 'Backtest sandbox verified', { mode: config.backtesting.sandbox.mode });
    }
    sandboxReady = true;
  } catch (error) {
    log('error', 'Backtest sandbox unavailable; backtest jobs will not run (paper trading continues)', { error: error instanceof Error ? error.message : String(error) });
  }
  const runner = new JobRunner({
    queue: backtesting.queue,
    handlers: [...(sandboxReady ? [backtesting.jobHandler, backtesting.experimentJobHandler] : []), modules.paperTrading.jobHandler, modules.news.jobHandler, ...modules.market.repairJobHandlers],
    workerId,
    concurrency: config.backtesting.jobConcurrency,
    leaseMs: backtesting.leaseMs,
    log,
  });
  runner.start();
  if (config.paperTrading.engineEnabled) await modules.paperTrading.engine.start();
  await modules.news.startScheduling();
  await modules.market.startRepairScheduling();
  await modules.ai.startScheduling();
  return async () => {
    modules.ai.stop();
    modules.news.stop();
    modules.market.stopRepairScheduling();
    await modules.paperTrading.engine.stop();
    await runner.stop();
    await backtesting.portfolio.dispose();
  };
}
