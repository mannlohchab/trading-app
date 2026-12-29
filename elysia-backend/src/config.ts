import { assertFreeNemotronModel, FREE_NEMOTRON_MODEL } from './modules/ai/domain/free-nemotron';
import { CEREBRAS_MODELS, MIMO_DEFAULT_MODEL, MIMO_FALLBACK_MODELS, MIMO_MODELS } from './modules/ai/infrastructure/model-registry';
import { clientIdFromToken, tokenExpiry } from './modules/market/infrastructure/dhan/dhan-http';
import { parseUserLimits } from './modules/ai/domain/usage-policy';

const env = process.env;
const isProduction = env.NODE_ENV === 'production';

function required(name: string, devFallback: string): string {
  const value = env[name]?.trim();
  if (value) return value;
  if (isProduction) throw new Error(`${name} must be set in production`);
  return devFallback;
}
const list = (value: string | undefined) => (value ?? '').split(',').map(v => v.trim()).filter(Boolean);
const pair = <K extends string>(keys: Record<K, string | undefined>) =>
  Object.values(keys).every(Boolean) ? (keys as Record<K, string>) : undefined;

const mimoConfig = (() => {
  const apiKey = (env.MIMO_API_KEY ?? env.TEXT_API_KEY)?.trim();
  if (!apiKey) return undefined;
  return {
    apiKey,
    /** Token Plan keys work only on their region's endpoint (sgp, or cn for China keys). */
    baseUrl: env.MIMO_BASE_URL?.trim() || 'https://token-plan-sgp.xiaomimimo.com/v1',
    /** For non-chat text (research sub-agent, Morning Decode script). */
    textModel: env.MIMO_TEXT_MODEL?.trim() || 'mimo-v2.6-pro',
    /**
     * Chat model id sent to the endpoint. Unset = MiMo's own chat models. Setting it (with a
     * matching MIMO_BASE_URL) points the whole assistant at any OpenAI-compatible API, e.g.
     * MIMO_BASE_URL=https://api.openai.com/v1 and MIMO_CHAT_MODEL=gpt-4o-mini.
     */
    chatModel: env.MIMO_CHAT_MODEL?.trim() || undefined,
  };
})();

const cerebrasApiKey = env.CEREBRAS_API_KEY?.trim();
/** The Cerebras profile AI_DEFAULT_MODEL asks to answer first, if its key is set. */
const cerebrasFirst = cerebrasApiKey ? CEREBRAS_MODELS.find(m => m.id === env.AI_DEFAULT_MODEL?.trim())?.id : undefined;
const cerebrasIds = cerebrasApiKey ? CEREBRAS_MODELS.map(m => m.id) : [];

/** Dhan Data APIs for forex. DHAN_MARKET_KEY is accepted as an older name for the access token. */
const dhanConfig = (() => {
  const accessToken = (env.DHAN_ACCESS_TOKEN || env.DHAN_MARKET_KEY)?.trim();
  if (!accessToken) return undefined;
  const clientId = env.DHAN_CLIENT_ID?.trim() || clientIdFromToken(accessToken);
  if (!clientId) throw new Error('DHAN_CLIENT_ID must be set (it could not be read from the Dhan access token)');
  const expiresAt = tokenExpiry(accessToken);
  if (expiresAt !== undefined && expiresAt < Date.now()) {
    console.warn(`[config] The Dhan access token expired at ${new Date(expiresAt).toISOString()}; forex data will be unavailable until it is replaced.`);
  }
  return { clientId, accessToken };
})();

/** TrueData market data for NSE: the login TrueData issues covers both the live feed and history. */
const trueDataConfig = (() => {
  const user = env.TRUEDATA_USER?.trim();
  const password = env.TRUEDATA_PASSWORD?.trim();
  if (!user && !password) return undefined;
  if (!user || !password) throw new Error('TRUEDATA_USER and TRUEDATA_PASSWORD must both be set (or both left empty)');
  const port = Number(env.TRUEDATA_PORT?.trim() || 8082);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw new Error('TRUEDATA_PORT must be a port number');
  return { user, password, port, url: env.TRUEDATA_FEED_URL?.trim() || undefined };
})();

/** EODHD spot forex: REST history and quotes, and the WebSocket stream, all on one API key. */
const eodhdConfig = (() => {
  const apiKey = env.EODHD_API_KEY?.trim();
  if (!apiKey) return undefined;
  return { apiKey, baseUrl: env.EODHD_BASE_URL?.trim() || undefined, streamUrl: env.EODHD_STREAM_URL?.trim() || undefined };
})();

/** FastForex spot forex. Candles need the Premium plan; streaming is an add-on. */
const fastForexConfig = (() => {
  const apiKey = env.FASTFOREX_API_KEY?.trim();
  if (!apiKey) return undefined;
  const streaming = (env.FASTFOREX_STREAMING?.trim() || 'true').toLowerCase();
  if (streaming !== 'true' && streaming !== 'false') throw new Error('FASTFOREX_STREAMING must be "true" or "false"');
  const maxStreamPairs = Number(env.FASTFOREX_STREAM_MAX_PAIRS?.trim() || 5);
  if (!Number.isInteger(maxStreamPairs) || maxStreamPairs < 1 || maxStreamPairs > 100) throw new Error('FASTFOREX_STREAM_MAX_PAIRS must be a whole number from 1 to 100');
  const pollSeconds = Number(env.FASTFOREX_POLL_SECONDS?.trim() || 60);
  if (!Number.isFinite(pollSeconds) || pollSeconds < 5) throw new Error('FASTFOREX_POLL_SECONDS must be at least 5');
  return { apiKey, streaming: streaming === 'true', maxStreamPairs, pollSeconds, baseUrl: env.FASTFOREX_BASE_URL?.trim() || undefined };
})();

const port = Number(env.PORT ?? 4001);
const authSecret = required('BETTER_AUTH_SECRET', 'dev-only-better-auth-secret-change-me-0123456789');
if (isProduction && authSecret.length < 32) throw new Error('BETTER_AUTH_SECRET must be at least 32 characters');

const smsProvider = env.SMS_PROVIDER ?? 'console';
if (isProduction && smsProvider === 'console') {
  throw new Error('SMS_PROVIDER=console only prints OTPs to the log and is not allowed in production');
}

export const config = {
  isProduction,
  port,
  /** Internal Prometheus endpoint (never routed publicly). 0 disables it. */
  metrics: { port: Number(env.METRICS_PORT ?? 9464) },
  // Comma-separated list of allowed origins, or "*" for any.
  clientOrigin: ((env.CLIENT_ORIGIN ?? '*') === '*' ? '*' : list(env.CLIENT_ORIGIN)) as '*' | string[],
  database: {
    url: required('DATABASE_URL', 'postgres://trading:trading@localhost:5433/trading'),
    poolMax: Number(env.DATABASE_POOL_MAX ?? 10),
    // "require" for managed Postgres (Neon, RDS, Supabase…); "disable" for local.
    ssl: (env.DATABASE_SSL ?? (isProduction ? 'require' : 'disable')) as 'require' | 'disable',
  },
  auth: {
    secret: authSecret,
    /** Public URL of this API (used for OAuth callbacks and cookies). */
    baseUrl: required('BETTER_AUTH_URL', `http://localhost:${port}`),
    /** Origins allowed to call auth endpoints: web app origins and the mobile deep-link scheme. */
    // Outside production, Expo Go's exp:// origins are trusted too, so the app works before a dev build.
    trustedOrigins: [...list(env.AUTH_TRUSTED_ORIGINS ?? 'http://localhost:8081,tradinggurukul://'), ...(isProduction ? [] : ['exp://**'])],
    google: pair({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }),
    apple: pair({ clientId: env.APPLE_CLIENT_ID, clientSecret: env.APPLE_CLIENT_SECRET }),
    /** iOS bundle id, needed for native Sign in with Apple (ID-token flow). */
    appleBundleId: env.APPLE_APP_BUNDLE_IDENTIFIER,
  },
  sms: { provider: smsProvider },
  ai: {
    /**
     * Xiaomi MiMo (Token Plan): the app's main model. When the key is set, chat, web research and
     * the Morning Decode script all use MiMo. With an OpenRouter key, its free models back up chat.
     * TEXT_API_KEY is accepted as an older name for MIMO_API_KEY.
     */
    mimo: mimoConfig,
    cloudflare: pair({ accountId: env.CF_ACCOUNT_ID?.trim(), apiToken: env.CF_API_TOKEN?.trim() }),
    /**
     * Free Nemotron answers chat first when AI_DEFAULT_MODEL=nemotron-free is set explicitly and an OpenRouter key
     * exists, even if MiMo is configured too (MiMo then only backs it up and still runs research and Morning Decode).
     */
    nemotronFirst: Boolean(env.OPENROUTER_API_KEY?.trim()) && env.AI_DEFAULT_MODEL?.trim() === 'nemotron-free',
    cerebras: cerebrasApiKey ? { apiKey: cerebrasApiKey, baseUrl: env.CEREBRAS_BASE_URL?.trim() || undefined } : undefined,
    defaultModel: cerebrasFirst ? cerebrasFirst : Boolean(env.OPENROUTER_API_KEY?.trim()) && env.AI_DEFAULT_MODEL?.trim() === 'nemotron-free'
      ? 'nemotron-free'
      : mimoConfig
        // A plan may not include the usual default; AI_DEFAULT_MODEL can name another MiMo profile.
        ? MIMO_MODELS.find(m => m.id === env.AI_DEFAULT_MODEL?.trim())?.id ?? MIMO_DEFAULT_MODEL
        : env.AI_DEFAULT_MODEL?.trim() || 'nemotron-free',
    /** Voice typing in the chat box, on when OPENROUTER_API_KEY is set. The default model is free. */
    sttModel: env.OPENROUTER_STT_MODEL?.trim() || 'fish-audio/transcribe-2-pro:free',
    openRouter: (() => {
      const apiKey = env.OPENROUTER_API_KEY?.trim();
      if (!apiKey) return undefined;
      return { apiKey, baseUrl: env.OPENROUTER_BASE_URL?.trim() || undefined };
    })(),
    // A custom chat model is a single profile, so MiMo's own fallback ids don't apply.
    fallbackModels: mimoConfig
      ? (Boolean(env.OPENROUTER_API_KEY?.trim()) && env.AI_DEFAULT_MODEL?.trim() === 'nemotron-free'
        // The default is also in MiMo's fallback list; no model is listed twice.
        ? [...new Set([MIMO_DEFAULT_MODEL, ...(mimoConfig.chatModel ? [] : MIMO_FALLBACK_MODELS), ...cerebrasIds])]
        // MiMo first, then Cerebras; free Nemotron on OpenRouter is the last resort.
        : [...(mimoConfig.chatModel ? (cerebrasFirst ? [MIMO_DEFAULT_MODEL] : []) : MIMO_FALLBACK_MODELS), ...cerebrasIds, ...(env.OPENROUTER_API_KEY?.trim() ? ['nemotron-free'] : [])])
      : [...cerebrasIds, ...list(env.AI_FALLBACK_MODELS ?? 'llama-4-scout,mistral-small-3.1')],
    /** How tool results are written for the model: compact tables, or plain JSON with AI_CONTEXT_ENCODING=json. */
    encoding: env.AI_CONTEXT_ENCODING?.trim() === 'json' ? 'json' as const : 'table' as const,
    limits: {
      // Tokens per user per UTC day. Lite (the free models) has no limit.
      fast: Number(env.AI_DAILY_FAST_TOKEN_LIMIT || 800_000),
      normal: Number(env.AI_DAILY_NORMAL_TOKEN_LIMIT || 3_000_000),
      // A higher or lower Fast allowance for single users: "userId=tokens,userId=tokens".
      fastByUser: parseUserLimits(env.AI_DAILY_FAST_TOKEN_OVERRIDES),
    },
    /** Mem0 long-term memory. Unset keeps facts in Postgres. */
    mem0: (() => {
      const apiKey = env.MEM0_API_KEY?.trim();
      if (!apiKey) return undefined;
      return { apiKey, baseUrl: env.MEM0_BASE_URL?.trim() || undefined };
    })(),
    /**
     * Morning Decode (shared daily audio briefing).
     * Script: OPENROUTER (free Nemotron) or optional GEMINI.
     * TTS: OpenRouter speech model when OPENROUTER_API_KEY is set.
     */
    morningDecode: (() => {
      const scriptProvider = (mimoConfig ? 'mimo' : env.MORNING_DECODE_SCRIPT_PROVIDER?.trim().toLowerCase() || 'openrouter') as 'mimo' | 'gemini' | 'openrouter';
      if (scriptProvider !== 'mimo' && scriptProvider !== 'gemini' && scriptProvider !== 'openrouter') {
        throw new Error('MORNING_DECODE_SCRIPT_PROVIDER must be "gemini" or "openrouter" (MiMo is used automatically when MIMO_API_KEY is set)');
      }
      const geminiKey = env.GEMINI_API_KEY?.trim();
      const openRouterKey = env.OPENROUTER_API_KEY?.trim();
      return {
        scriptProvider,
        mimo: mimoConfig && { apiKey: mimoConfig.apiKey, baseUrl: mimoConfig.baseUrl, model: mimoConfig.textModel },
        gemini: geminiKey
          ? { apiKey: geminiKey, model: env.GEMINI_MODEL?.trim() || 'gemini-2.0-flash' }
          : undefined,
        openRouter: openRouterKey
          ? {
              apiKey: openRouterKey,
              // Free endpoint is rate-limited; confirm availability on openrouter.ai before production use.
              scriptModel: env.OPENROUTER_SCRIPT_MODEL?.trim() || 'nvidia/nemotron-3-ultra-550b-a55b:free',
              ttsModel: env.OPENROUTER_TTS_MODEL?.trim() || 'hexgrad/kokoro-82m',
              voice: env.OPENROUTER_TTS_VOICE?.trim() || 'af_heart',
            }
          : undefined,
      };
    })(),
    /**
     * Web research sub-agent. Enabled only when both a private Firecrawl URL and
     * an OpenRouter key are set. The model is rejected unless it is a free Nemotron id.
     */
    webResearch: (() => {
      const firecrawlBaseUrl = env.FIRECRAWL_API_URL?.trim();
      if (!firecrawlBaseUrl) return undefined;
      const crawler = { firecrawlBaseUrl: firecrawlBaseUrl.replace(/\/$/, ''), firecrawlApiKey: env.FIRECRAWL_API_KEY?.trim() || undefined };
      if (mimoConfig) {
        return { ...crawler, model: { provider: 'mimo' as const, apiKey: mimoConfig.apiKey, baseUrl: mimoConfig.baseUrl, model: mimoConfig.textModel } };
      }
      // Without MiMo: free Nemotron only, so the sub-agent cannot spend OpenRouter credits.
      const requested = env.RESEARCH_MODEL?.trim();
      if (requested) assertFreeNemotronModel(requested);
      const openRouterApiKey = env.OPENROUTER_API_KEY?.trim();
      if (!openRouterApiKey) return undefined;
      return {
        ...crawler,
        model: { provider: 'openrouter' as const, apiKey: openRouterApiKey, baseUrl: env.OPENROUTER_BASE_URL?.trim() || undefined, model: assertFreeNemotronModel(requested || FREE_NEMOTRON_MODEL) },
      };
    })(),
  },
  backtesting: (() => {
    const mode = (env.BACKTEST_SANDBOX ?? 'bwrap') as 'bwrap' | 'process';
    if (mode !== 'bwrap' && mode !== 'process') throw new Error('BACKTEST_SANDBOX must be "bwrap" or "process"');
    // "process" has resource limits but no namespace isolation: only safe inside a container that is
    // itself network- and secret-isolated, which the deployment must declare explicitly.
    if (isProduction && mode === 'process' && env.BACKTEST_SANDBOX_ISOLATED_CONTAINER !== 'true') {
      throw new Error('BACKTEST_SANDBOX=process in production requires BACKTEST_SANDBOX_ISOLATED_CONTAINER=true');
    }
    return {
      sandbox: { mode },
      /** Run the background job runner inside this process (set false when a separate jobs worker runs). */
      runJobs: (env.BACKGROUND_JOBS_ENABLED ?? 'true') === 'true',
      jobConcurrency: Number(env.BACKGROUND_JOBS_CONCURRENCY ?? 1),
    };
  })(),
  /** Earnings calendar and news data providers; each is undefined when its key is not set. */
  dataProviders: {
    alphaVantage: env.ALPHAVANTAGE_API_KEY?.trim() ? { apiKey: env.ALPHAVANTAGE_API_KEY.trim() } : undefined,
    marketaux: env.MARKETAUX_API_KEY?.trim() ? { apiKey: env.MARKETAUX_API_KEY.trim() } : undefined,
  },
  news: {
    /** Delete stored articles older than this. */
    retentionDays: Number(env.NEWS_RETENTION_DAYS ?? 30),
    sources: {
      rss: { enabled: (env.NEWS_RSS_ENABLED ?? 'true') === 'true', intervalMinutes: Number(env.NEWS_RSS_INTERVAL_MINUTES ?? 10) },
      // Free Crypto News API: key-less, 120 requests/hour. Each poll makes 2 requests plus one per topic.
      cryptocurrencyCv: {
        enabled: (env.NEWS_CRYPTOCURRENCY_CV_ENABLED ?? 'true') === 'true',
        intervalMinutes: Number(env.NEWS_CRYPTOCURRENCY_CV_INTERVAL_MINUTES ?? 10),
        topics: list(env.NEWS_CRYPTOCURRENCY_CV_TOPICS ?? 'bitcoin,ethereum,solana,xrp'),
      },
      // CryptoPanic needs an API key; without one it is not polled.
      cryptoPanic: env.CRYPTOPANIC_API_KEY?.trim()
        ? { apiKey: env.CRYPTOPANIC_API_KEY.trim(), intervalMinutes: Number(env.NEWS_CRYPTOPANIC_INTERVAL_MINUTES ?? 60), baseUrl: env.CRYPTOPANIC_API_URL?.trim() || undefined }
        : undefined,
      // Free plans: Alpha Vantage 25 requests/day (shared with the earnings calendar), Marketaux 100/day.
      // NEWS_SENTIMENT is a premium endpoint on Alpha Vantage's free key, so news from it is opt-in; earnings still work.
      alphaVantage: env.ALPHAVANTAGE_API_KEY?.trim() && env.NEWS_ALPHAVANTAGE_ENABLED === 'true' ? { apiKey: env.ALPHAVANTAGE_API_KEY.trim(), intervalMinutes: Number(env.NEWS_ALPHAVANTAGE_INTERVAL_MINUTES ?? 120) } : undefined,
      marketaux: env.MARKETAUX_API_KEY?.trim() ? { apiKey: env.MARKETAUX_API_KEY.trim(), intervalMinutes: Number(env.NEWS_MARKETAUX_INTERVAL_MINUTES ?? 30) } : undefined,
    },
  },
  market: {
    /** Spot forex from EODHD; when set it serves FOREX instead of FastForex, Dhan and the gateway. */
    eodhd: eodhdConfig,
    /** Spot forex from FastForex, when its key is set and EODHD's is not. */
    fastForex: fastForexConfig,
    /** Forex as NSE currency futures from Dhan, when its token is set and neither spot source is. */
    dhan: dhanConfig,
    /** NSE equities and indices come from TrueData when its login is configured (the gateway otherwise). */
    trueData: trueDataConfig,
    /**
     * TradingView data gateway for NSE equities (without TrueData) and spot forex (without Dhan). The key is hardcoded at the
     * owner's request (TRADINGVIEW_API_KEY in .env overrides it); set it to an empty string to
     * turn the gateway off.
     */
    tradingView: (() => {
      const apiKey = (env.TRADINGVIEW_API_KEY ?? '1PAV3HnH94E2YXCO0ow0E3eyp3szlZjFMWgnlGkVGXc').trim();
      if (!apiKey) return undefined;
      return { apiKey, baseUrl: env.TRADINGVIEW_BASE_URL?.trim() || undefined };
    })(),
  },
  paperTrading: {
    /** Run the live paper engine (market subscriptions, fills, strategy scheduling) in this process. */
    engineEnabled: (env.PAPER_ENGINE_ENABLED ?? 'true') === 'true',
  },
  http: {
    /**
     * Header your reverse proxy sets to the real client IP (e.g. "x-forwarded-for", "cf-connecting-ip").
     * Leave unset when the server is exposed directly; clients could otherwise spoof their IP.
     */
    trustedProxyIpHeader: env.TRUSTED_PROXY_IP_HEADER?.trim() || undefined,
  },
};

export type AuthConfig = typeof config.auth;
