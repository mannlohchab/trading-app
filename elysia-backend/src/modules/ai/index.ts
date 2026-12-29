// AI assistant module: conversations, tool-using assistant turns, strategy drafts and usage tracking.
// Model providers are adapters behind ChatModelProvider; add one plus its ModelProfiles to support it.
import type { AppDatabase } from '../../db/types';
import type { Logger } from '../../logger';
import type { UserGuard } from '../identity';
import type { MarketDataService } from '../market/application/market-data.service';
import type { ProfileService } from '../profiles/application/profile.service';
import type { StrategyService } from '../strategies';
import { AssistantService } from './application/assistant.service';
import { ConversationService } from './application/conversation.service';
import { MorningDecodeService, type NewsHeadline } from './application/morning-decode.service';
import type { ChatModelProvider, Clock, ModelProfile, UsageRepository } from './application/ports';
import { createTools, type BacktestGateway, type PortfolioGateway } from './application/tools';
import type { BacktestResearchGateway } from './infrastructure/backtest-research.gateway';
import type { LiveTestingGateway } from './infrastructure/live-testing.gateway';
import type { UsageLimits } from './domain/usage-policy';
import { aiRoutes, type SpeechSynthesizer, type SpeechTranscriber } from './http/ai.routes';
import { DrizzleConversationRepository } from './infrastructure/drizzle-conversation.repository';
import { DrizzleUsageRepository } from './infrastructure/drizzle-usage.repository';
import { GeminiScriptLlm } from './infrastructure/gemini-script';
import { journalGateway, marketGateway, personaSource, strategyGateway } from './infrastructure/gateways';
import type { JournalService } from '../journal';
import { AttachmentService } from './application/attachment.service';
import { createAttachmentTools } from './application/attachment-tools';
import type { AttachmentDescriber } from './application/ports';
import { DrizzleAttachmentRepository } from './infrastructure/drizzle-attachment.repository';
import { modelDescriber } from './infrastructure/model-describer';
import { pdfText } from './infrastructure/pdf-text';
import { OpenRouterResearchModel } from './infrastructure/openrouter-research';
import { OpenRouterScriptLlm } from './infrastructure/openrouter-script';
import { OpenRouterTts } from './infrastructure/openrouter-tts';
import { OpenRouterStt } from './infrastructure/openrouter-stt';
import { FirecrawlClient } from './infrastructure/firecrawl-client';
import { WebResearchAgent } from './application/web-research-agent';
import { MimoResearchModel, MimoScriptLlm } from './infrastructure/mimo';
import { userSnapshotSource } from './infrastructure/user-snapshot';
import type { PracticeActivity } from './domain/turn-context';
import { DrizzleMemoryRepository } from './infrastructure/drizzle-memory.repository';
import { Mem0MemoryRepository } from './infrastructure/mem0-memory.repository';
import { createMemoryTools } from './application/memory-tools';
import { createLessonTools } from './application/lesson-tools';
import { DrizzleLessonRepository } from './infrastructure/drizzle-lesson.repository';
import type { TradeHistorySource } from './application/memory-ports';
import { InsightService } from './application/insight.service';
import { createReviewTools } from './application/review-tools';
import { DrizzleInsightRepository } from './infrastructure/drizzle-insight.repository';
import { ChatSummaryService } from './application/chat-summary.service';
import { createRecallTools } from './application/recall-tools';
import { DrizzleChatRecallRepository } from './infrastructure/drizzle-chat-recall.repository';
import { modelSummariser } from './infrastructure/model-summariser';

export type { ChatModelProvider, ChatRequest, ChatStreamEvent, ModelProfile } from './application/ports';
export { AiProviderError } from './application/errors';
export { CEREBRAS_MODELS, FREE_VISION_PROFILE, MIMO_DEFAULT_MODEL, MIMO_FALLBACK_MODELS, MIMO_MODELS, NEMOTRON_FREE_MODEL, WORKERS_AI_MODELS } from './infrastructure/model-registry';
export { MIMO_DEFAULT_BASE_URL, MimoChatProvider, MimoResearchModel, MimoScriptLlm } from './infrastructure/mimo';
export { CerebrasChatProvider } from './infrastructure/cerebras';
export { OpenRouterChatProvider } from './infrastructure/openrouter-chat';
export { WorkersAiProvider } from './infrastructure/workers-ai.provider';

export type MorningDecodeConfig = {
  scriptProvider: 'mimo' | 'gemini' | 'openrouter';
  mimo?: { apiKey: string; baseUrl?: string; model: string };
  gemini?: { apiKey: string; model: string };
  openRouter?: { apiKey: string; scriptModel: string; ttsModel: string; voice: string };
};

export function createAiModule(deps: {
  db: AppDatabase;
  requireActiveUser: UserGuard;
  providers: ChatModelProvider[];
  models: ModelProfile[];
  defaultModelId: string;
  fallbackModelIds?: string[];
  limits: UsageLimits;
  /** How tool results are written for the model; tables unless `json`. */
  encoding?: 'table' | 'json';
  market: MarketDataService;
  strategies: StrategyService;
  profiles: ProfileService;
  /** The user's real holdings; without it the assistant has no portfolio tool. */
  portfolio?: PortfolioGateway;
  /** Sandboxed strategy backtests; without it the assistant cannot run_backtest. */
  backtest?: BacktestGateway;
  research?: BacktestResearchGateway;
  liveTesting?: LiveTestingGateway;
  /** Morning Decode script + TTS providers (Gemini / OpenRouter). */
  morningDecode?: MorningDecodeConfig;
  /**
   * Web research sub-agent: MiMo when configured, otherwise free Nemotron on OpenRouter (whose id
   * must already be a `:free` Nemotron id). Firecrawl is the self-hosted crawler; it gets no LLM key.
   */
  webResearch?: {
    model:
      | { provider: 'mimo'; apiKey: string; baseUrl?: string; model: string }
      | { provider: 'openrouter'; apiKey: string; baseUrl?: string; model: string };
    firecrawlBaseUrl: string;
    firecrawlApiKey?: string;
  };
  /** Voice chat: reads replies aloud. Defaults to the OpenRouter voice of Morning Decode when that is configured. */
  speech?: SpeechSynthesizer;
  /** Voice typing: the OpenRouter speech-to-text model behind the chat microphone. */
  transcription?: { apiKey: string; baseUrl?: string; model: string };
  /** Replaces `transcription` (tests). */
  transcriber?: SpeechTranscriber;
  /** Optional headlines for the shared daily briefing. */
  newsHeadlines?: { latest(limit: number): Promise<NewsHeadline[]> };
  clock?: Clock;
  /** Structured events for observability (one `AI turn recorded` per stored usage event). */
  events?: Logger;
  /** When set, memories are stored in Mem0. Otherwise they stay in Postgres. */
  mem0?: { apiKey: string; baseUrl?: string };
  /** The user's trading journals: the assistant can read their rows and look at their screenshots. */
  journal?: JournalService;
  /** Results of the user's replay (manual backtest) trades. */
  practice?: { practiceStats(userId: string, since: Date): Promise<PracticeActivity> };
  /** The user's closed replay trades; with it the assistant notices patterns in them and can review them. */
  tradeHistory?: TradeHistorySource;
  /** Writes the note on each uploaded file. Defaults to the chat models; `false` for none. */
  attachmentDescriber?: AttachmentDescriber | false;
}) {
  const conversationsRepo = new DrizzleConversationRepository(deps.db);
  const mem0 = deps.mem0 ? new Mem0MemoryRepository(deps.mem0) : undefined;
  const memories = mem0 ?? new DrizzleMemoryRepository(deps.db);
  const lessons = new DrizzleLessonRepository(deps.db);
  const strategies = strategyGateway(deps.strategies);
  const market = marketGateway(deps.market);
  const log = (message: string, error?: unknown) => console.warn(`[ai] ${message}`, error ?? '');
  const clock = deps.clock ?? { now: () => new Date() };
  const webResearch = deps.webResearch
    ? new WebResearchAgent({
      model: deps.webResearch.model.provider === 'mimo'
        ? new MimoResearchModel({ apiKey: deps.webResearch.model.apiKey, model: deps.webResearch.model.model, ...(deps.webResearch.model.baseUrl && { baseUrl: deps.webResearch.model.baseUrl }) })
        : new OpenRouterResearchModel({ apiKey: deps.webResearch.model.apiKey, model: deps.webResearch.model.model, ...(deps.webResearch.model.baseUrl && { baseUrl: deps.webResearch.model.baseUrl }) }),
      crawler: new FirecrawlClient({
        baseUrl: deps.webResearch.firecrawlBaseUrl,
        ...(deps.webResearch.firecrawlApiKey && { apiKey: deps.webResearch.firecrawlApiKey }),
      }),
    })
    : undefined;
  const attachments = new AttachmentService({
    repository: new DrizzleAttachmentRepository(deps.db),
    describer: deps.attachmentDescriber === false
      ? undefined
      : deps.attachmentDescriber ?? modelDescriber({ providers: deps.providers, models: deps.models, order: [deps.defaultModelId, ...(deps.fallbackModelIds ?? [])] }),
    readPdf: pdfText,
    ...(mem0 && { observe: (userId: string, content: string) => mem0.observe(userId, content) }),
    clock,
    log,
  });
  const journal = deps.journal && journalGateway(deps.journal);
  const insights = deps.tradeHistory && new InsightService({ insights: new DrizzleInsightRepository(deps.db), history: deps.tradeHistory, now: () => clock.now(), log });
  const chatRecall = new DrizzleChatRecallRepository(deps.db);
  const summarise = modelSummariser({ providers: deps.providers, models: deps.models, order: [deps.defaultModelId, ...(deps.fallbackModelIds ?? [])] });
  const chatSummary = summarise && new ChatSummaryService({ recall: chatRecall, summarise, log });
  const assistant = new AssistantService({
    providers: deps.providers,
    models: deps.models,
    defaultModelId: deps.defaultModelId,
    fallbackModelIds: deps.fallbackModelIds ?? [],
    conversations: conversationsRepo,
    usage: withUsageEvents(new DrizzleUsageRepository(deps.db), deps.events),
    persona: personaSource(deps.profiles),
    snapshot: userSnapshotSource({
      strategies: deps.strategies,
      backtests: deps.research,
      liveTests: deps.liveTesting,
      holdings: deps.portfolio,
      // Mem0 fills the prompt from search in the turn. Listing every fact here would be a second call.
      memories: mem0 ? undefined : memories,
      chats: conversationsRepo,
      practice: deps.practice,
      journals: deps.journal,
      now: () => clock.now(),
      log,
    }),
    tools: (userId, turn) => [
      ...createTools(
        market,
        strategies,
        deps.portfolio && { gateway: deps.portfolio, userId },
        deps.backtest && { gateway: deps.backtest, userId },
        deps.research && { gateway: deps.research, userId },
        deps.liveTesting && { gateway: deps.liveTesting, userId, accountId: turn?.paperAccountId },
        webResearch,
      ),
      ...createMemoryTools(memories, userId),
      ...createLessonTools(lessons, userId),
      ...createAttachmentTools({ attachments, ...(journal && { journal }) }, userId, turn?.files ?? []),
      ...(insights && deps.tradeHistory ? createReviewTools({ service: insights, history: deps.tradeHistory, now: () => clock.now() }, userId) : []),
      ...createRecallTools(chatRecall, userId, { ...(turn?.conversationId && { exceptConversationId: turn.conversationId }) }),
    ],
    ...(insights && { insights }),
    ...(chatSummary && { chatSummary }),
    attachments,
    lessons,
    limits: deps.limits,
    encoding: deps.encoding,
    clock,
    webResearch: !!webResearch,
    ...(mem0 && { recall: mem0 }),
    log,
  });
  const conversations = new ConversationService({ conversations: conversationsRepo, strategies });

  const md = deps.morningDecode;
  const script = md?.scriptProvider === 'mimo' && md.mimo
    ? new MimoScriptLlm({ apiKey: md.mimo.apiKey, model: md.mimo.model, ...(md.mimo.baseUrl && { baseUrl: md.mimo.baseUrl }) })
    : md?.scriptProvider === 'openrouter' && md.openRouter
    ? new OpenRouterScriptLlm({ apiKey: md.openRouter.apiKey, model: md.openRouter.scriptModel })
    : md?.gemini
      ? new GeminiScriptLlm({ apiKey: md.gemini.apiKey, model: md.gemini.model })
      : md?.openRouter
        ? new OpenRouterScriptLlm({ apiKey: md.openRouter.apiKey, model: md.openRouter.scriptModel })
        : undefined;
  const tts = md?.openRouter
    ? new OpenRouterTts({ apiKey: md.openRouter.apiKey, model: md.openRouter.ttsModel, voice: md.openRouter.voice })
    : undefined;

  const speech = deps.speech ?? tts;
  const transcriber = deps.transcriber ?? (deps.transcription ? new OpenRouterStt(deps.transcription) : undefined);

  const morningDecode = new MorningDecodeService({
    db: deps.db,
    market: deps.market,
    script,
    tts,
    news: deps.newsHeadlines,
    clock,
  });

  /** Pre-publish once per UTC day in the jobs process so Home rarely waits on first open. */
  let warmTimer: ReturnType<typeof setInterval> | undefined;
  const warmMorningDecode = () =>
    morningDecode.today().catch(error =>
      console.warn('[ai] morning decode warm failed', error instanceof Error ? error.message : error),
    );

  return {
    assistant,
    conversations,
    memories,
    lessons,
    insights,
    attachments,
    morningDecode,
    /** The model that writes briefing text, when one is configured (also used for the community's daily research note). */
    briefScript: script,
    /** @deprecated alias */
    dailyBrief: morningDecode,
    routes: aiRoutes({ assistant, conversations, morningDecode, memories, lessons, ...(insights && { insights }), attachments, requireActiveUser: deps.requireActiveUser, ...(speech && { speech }), ...(transcriber && { transcriber }), now: () => clock.now().getTime() }),
    async startScheduling(everyMs = 30 * 60_000) {
      await warmMorningDecode();
      warmTimer = setInterval(() => void warmMorningDecode(), everyMs);
    },
    stop() {
      clearInterval(warmTimer);
    },
  };
}

export type AiModule = ReturnType<typeof createAiModule>;

/** Emits one structured event per recorded turn (no user identifiers), after it is stored. */
function withUsageEvents(repo: UsageRepository, events?: Logger): UsageRepository {
  if (!events) return repo;
  return {
    totals: (userId, since) => repo.totals(userId, since),
    async record(event) {
      await repo.record(event);
      events('info', 'AI turn recorded', {
        provider: event.provider, model: event.model, status: event.status,
        inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens,
        toolCalls: event.toolCalls, latencyMs: event.latencyMs, errorCode: event.errorCode ?? null,
        cachedInputTokens: event.usage.cachedInputTokens ?? 0, firstOutputMs: event.firstOutputMs ?? null, context: event.context ?? null,
      });
    },
  };
}
