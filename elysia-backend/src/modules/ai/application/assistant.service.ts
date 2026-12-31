// One assistant turn: user message → model ↔ tools loop → structured, persisted reply.
import { assembleBlocks, type ResponseBlock } from '../domain/blocks';
import type { ContextEncoding } from '../context/encode';
import { liveNote, type ChartPicture } from '../context/layout';
import { contextSizes } from '../context/report';
import { renderHistoryReferences, stripReferenceEcho, toolResultContent } from '../domain/tool-context';
import { CODE_REMOVED_FALLBACK, createCodeFilter } from '../domain/code-filter';
import { createToolMarkupFilter, stripToolMarkup } from '../domain/tool-markup';
import { CONVERSATION_LIMITS, selectHistory, titleFromMessage, type HistoryMessage } from '../domain/conversation';
import { buildSystemPrompt, groupGuidance } from '../domain/prompt';
import { groupOfTool, groupsForTurn, TOOL_GROUPS } from '../domain/tool-routing';
import { loadToolsTool } from './load-tools';
import { VIEW_CHART, viewChartTool } from './chart-view-tool';
import { isSimpleRequest, needsChartPicture } from '../context/select';
import { AI_MODES, MODE_LABEL, modeOfProvider, modeUsage, nextReset, startOfUtcDay, limitsFor, type AiMode, type ModeUsage, type UsageLimits } from '../domain/usage-policy';
import { AiProviderError } from './errors';
import type {
  ChatMessage, ChatModelProvider, Clock, ConversationRepository, MessageMetadata, ModelProfile,
  ModelUsage, PersonaSource, StoredMessage, ToolCall, TurnAttachments, TurnFile, UsageRepository, UserSnapshotSource,
} from './ports';
import { containsSensitive, type Memory } from '../domain/memory';
import type { Lesson } from '../domain/lessons';
import type { Insight } from '../domain/insights';
import { renderSummary } from '../domain/chat-summary';
import { looksLikeTeaching, TEACHING_NOTE } from '../domain/lessons';
import { renderTurnContext, type ClientTurnContext, type UserSnapshot } from '../domain/turn-context';
import { ToolInputError, type AssistantTool } from './tools';
import { coerceToSchema } from './tool-arguments';
import { AttachmentError } from './attachment.service';
import {
  ATTACHMENT_LIMITS, attachedNowLine, documentsForModel, historyAttachmentLine, renderRecentUploads, type AttachmentRef,
} from '../domain/attachments';

export type TurnEvent =
  | { type: 'user_message'; message: StoredMessage }
  | { type: 'status'; stage: 'thinking' }
  /** A tool call is starting; `arguments` is what the model asked for (parsed when it is valid JSON). */
  | { type: 'status'; stage: 'tool'; tool: string; callId: string; arguments?: unknown }
  | { type: 'tool_result'; callId: string; tool: string; ok: boolean; durationMs: number; error?: string }
  | { type: 'delta'; text: string }
  | { type: 'block'; block: ResponseBlock }
  | { type: 'assistant_message'; message: StoredMessage };

export type AssistantErrorCode = 'VALIDATION_ERROR' | 'NOT_FOUND' | 'CONVERSATION_BUSY' | 'DAILY_TOKEN_LIMIT' | 'UNKNOWN_MODEL' | AiProviderError['code'];

export class AssistantError extends Error {
  constructor(readonly code: AssistantErrorCode, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'AssistantError';
  }
}

type Deps = {
  providers: ChatModelProvider[];
  models: ModelProfile[];
  defaultModelId: string;
  /** Tried in order when the chosen model fails before producing output. */
  fallbackModelIds: string[];
  conversations: ConversationRepository;
  usage: UsageRepository;
  persona: PersonaSource;
  /** What the user has saved and running, summarised into the system prompt each turn. */
  snapshot?: UserSnapshotSource;
  /** Tools for one turn, scoped to the user who is asking; `files` are the ones sent with this question. */
  tools: (userId: string, turn?: { files: string[]; conversationId?: string; paperAccountId?: string }) => AssistantTool[];
  limits: UsageLimits;
  clock: Clock;
  /** When set, the system prompt may delegate public-source questions to research_web. */
  webResearch?: boolean;
  /**
   * Mem0 recall. When set, the prompt gets memories relevant to this message (the snapshot does
   * not list them) and the user message is sent for background extraction.
   */
  recall?: {
    search(userId: string, query: string): Promise<Memory[]>;
    list(userId: string): Promise<Memory[]>;
    observe?(userId: string, content: string): Promise<void>;
  };
  /** The user's uploaded files. Without it messages cannot carry files. */
  attachments?: TurnAttachments;
  /** What the user taught the assistant; every lesson goes into the prompt (domain/lessons). */
  lessons?: { list(userId: string): Promise<Lesson[]> };
  /** Patterns the app noticed in the user's replay trades, for the turn context (domain/insights). Never throws. */
  insights?: { forPrompt(userId: string): Promise<Insight[]> };
  /**
   * The running summary of a chat's messages that no longer fit the history window. `get` is read
   * before a reply and never throws; `update` runs after one, in the background.
   */
  chatSummary?: { get(conversationId: string): Promise<string | null>; update(conversationId: string): Promise<boolean> };
  /** How tool results are written for the model (context/encode); tables unless set to json. */
  encoding?: ContextEncoding;
  newId?: () => string;
  log?: (message: string, error?: unknown) => void;
};

/** Ways to ask for an answer again (the Rework buttons under a reply). */
export const REWORKS = ['shorter', 'detailed', 'simpler'] as const;
export type Rework = (typeof REWORKS)[number];
const REWORK_NOTE: Record<Rework, string> = {
  shorter: 'shorter: keep what matters and cut the rest, about half the length or less',
  detailed: 'in more detail: expand it with the reasons, specifics and an example where one helps',
  simpler: 'in simpler words: plain language a beginner follows, with no jargon left unexplained',
};
/** The question again, with a note asking for the earlier answer to be redone a certain way. */
export function reworkMessage(question: string, rework: Rework, previous: string | undefined): string {
  return [
    question,
    '',
    `[Note from the app, not the user] The user asked for your answer to this again, ${REWORK_NOTE[rework]}. Check the data again with tools only if the answer needs it.`,
    ...(previous ? ['Your earlier answer, which the new one replaces:', '<<<', previous.slice(0, 6000), '>>>'] : []),
  ].join('\n');
}

/** Search can be slower than the rest of the snapshot; past this (search and list together) the reply goes out without memories. */
const RECALL_MS = 1_500;

/** Sent with the last model call of a turn, when no tools are offered any more. */
/** The question when files come without one. */
export const FILES_ONLY_QUESTION = 'Explain this.';
const TOOL_PICTURES_NOTE = '[Note from the app, not the user] The pictures you asked to see, in the order you asked for them:';
const NO_PICTURES_NOTE = '[Note from the app, not the user] The pictures that came here could not be shown to you. Work from the file names and notes, and say that you could not look at the pictures themselves.';

const FINAL_ROUND_NOTE = '[Note from the app, not the user] All tool steps for this reply are used up. Write your final answer now from the tool results above, in plain words. Do not call tools or write tool calls, code or JSON.';
const UNFINISHED_FALLBACK = 'I ran out of steps before I could finish this. Ask me to continue and I will pick up from the results above.';

const parseArguments = (raw: string): unknown => {
  try { return raw.trim() ? JSON.parse(raw) : {}; } catch { return undefined; }
};
const sumUsage = (a: ModelUsage, b: ModelUsage): ModelUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  ...((a.cachedInputTokens !== undefined || b.cachedInputTokens !== undefined) && { cachedInputTokens: (a.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0) }),
  ...((a.costUnits !== undefined || b.costUnits !== undefined) && { costUnits: (a.costUnits ?? 0) + (b.costUnits ?? 0), costUnit: a.costUnit ?? b.costUnit }),
});

export class AssistantService {
  private readonly busy = new Set<string>();
  private readonly providers: Map<string, ChatModelProvider>;

  constructor(private readonly deps: Deps) {
    this.providers = new Map(deps.providers.map(p => [p.name, p]));
  }

  /** Relevant memories for the prompt. An empty search falls back to the full list; a timeout omits them. */
  private async recallForTurn(userId: string, content: string): Promise<{ id: string; content: string; createdAt: Date }[] | undefined> {
    const recall = this.deps.recall;
    if (!recall) return undefined;
    const deadline = Date.now() + RECALL_MS;
    const within = async <T>(work: Promise<T>): Promise<T | undefined> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Swallow a late rejection so a timed-out request cannot surface as unhandled.
      const settled = work.then(
        value => ({ ok: true as const, value }),
        error => ({ ok: false as const, error }),
      );
      try {
        const result = await Promise.race([
          settled,
          new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now())); }),
        ]);
        if (!result) return undefined;
        if (!result.ok) throw result.error;
        return result.value;
      } finally {
        clearTimeout(timer);
      }
    };
    const view = (rows: Memory[]) => rows.map(m => ({ id: m.id, content: m.content, createdAt: m.createdAt }));
    try {
      const hits = await within(recall.search(userId, content));
      if (hits?.length) return view(hits);
    } catch (error) {
      this.deps.log?.('Memory search failed', error);
    }
    try {
      const all = await within(recall.list(userId));
      return all && view(all);
    } catch (error) {
      this.deps.log?.('Memory list failed', error);
      return undefined;
    }
  }

  /** Models that can be used right now (their provider is configured). */
  availableModels(): ModelProfile[] {
    return this.deps.models.filter(m => this.providers.has(m.provider));
  }

  /** The modes this server can answer in, in the order the app shows them. */
  private availableModes(): AiMode[] {
    const configured = new Set(this.availableModels().map(m => modeOfProvider(m.provider)));
    return AI_MODES.filter(mode => configured.has(mode));
  }

  async usageToday(userId: string) {
    const now = this.deps.clock.now();
    const totals = await this.deps.usage.totals(userId, startOfUtcDay(now));
    const usage = modeUsage(totals, limitsFor(this.deps.limits, userId));
    const model = this.availableModels().find(m => m.id === this.deps.defaultModelId) ?? this.availableModels()[0];
    const modes = this.availableModes().map(id => ({ id, ...usage[id] }));
    return {
      turns: totals.turns,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      modes,
      defaultMode: model ? modeOfProvider(model.provider) : null,
      resetAt: nextReset(now),
      allowed: modes.some(m => m.allowed),
    };
  }

  /**
   * One turn. `replaceFrom` (a USER message id) answers again from that point: the new question
   * takes its place, and it and everything after it are deleted once the new reply is saved (a
   * failed turn leaves the chat as it was). `rework` asks for the earlier answer redone a way.
   */
  async *sendMessage(input: { userId: string; conversationId: string; content: string; modelId?: string; mode?: AiMode; context?: ClientTurnContext; replaceFrom?: string; rework?: Rework; chartImage?: string; attachments?: string[]; signal?: AbortSignal }): AsyncGenerator<TurnEvent> {
    const { conversations, usage, clock } = this.deps;
    const typed = input.content.trim();
    // Files alone are a question too: "what is this?"
    const content = typed || (input.attachments?.length ? FILES_ONLY_QUESTION : '');
    if (input.attachments?.length && !this.deps.attachments) throw new AssistantError('VALIDATION_ERROR', 'This server does not take files.');
    if ((input.attachments?.length ?? 0) > ATTACHMENT_LIMITS.perMessage) throw new AssistantError('VALIDATION_ERROR', `Attach up to ${ATTACHMENT_LIMITS.perMessage} files to one message.`);
    if (!content || content.length > CONVERSATION_LIMITS.messageMaxChars) {
      throw new AssistantError('VALIDATION_ERROR', `Messages must be 1 to ${CONVERSATION_LIMITS.messageMaxChars} characters.`);
    }
    // Checked before the database is touched: an unknown model, or no model at all, ends here.
    this.modelChain({ modelId: input.modelId, mode: input.mode });
    const conversation = await conversations.find(input.userId, input.conversationId);
    if (!conversation) throw new AssistantError('NOT_FOUND', 'Conversation not found.');

    const now = clock.now();
    const allowance = modeUsage(await usage.totals(input.userId, startOfUtcDay(now)), limitsFor(this.deps.limits, input.userId));
    const chain = this.modelChain({ modelId: input.modelId, mode: input.mode, allowance });
    const asked = modeOfProvider(chain[0]!.provider);
    if (!allowance[asked].allowed) {
      const others = this.availableModes().filter(mode => allowance[mode].allowed).map(mode => MODE_LABEL[mode]);
      throw new AssistantError('DAILY_TOKEN_LIMIT',
        `You've used today's ${MODE_LABEL[asked]} allowance. ${others.length ? `Switch to ${others.join(' or ')}, or wait until` : 'It resets at'} 00:00 UTC.`,
        { mode: asked, resetAt: nextReset(now).toISOString() });
    }
    // A stand-in (fallback, picture retry) never comes from a faster mode or from a spent allowance.
    const usable = this.availableModels().filter(m => {
      const mode = modeOfProvider(m.provider);
      return allowance[mode].allowed && AI_MODES.indexOf(mode) >= AI_MODES.indexOf(asked);
    });
    // One reply at a time per conversation (in this process), so turns can't interleave.
    if (this.busy.has(conversation.id)) throw new AssistantError('CONVERSATION_BUSY', 'A reply is already being generated in this conversation.');
    this.busy.add(conversation.id);

    let userMessage: StoredMessage | undefined;
    /** The answer is saved: nothing to clean up. */
    let answered = false;
    let text = '';
    let codeRemoved = false;
    let markupRemoved = false;
    const blocks: ResponseBlock[] = [];
    try {
      let replaced: StoredMessage | null = null;
      let previousAnswer: string | undefined;
      if (input.replaceFrom) {
        replaced = await conversations.findMessage(input.userId, conversation.id, input.replaceFrom);
        if (!replaced || replaced.role !== 'USER') throw new AssistantError('NOT_FOUND', 'That question is not in this conversation.');
        if (input.rework) {
          const recent = await conversations.messages(conversation.id, { limit: 100 });
          const at = recent.findIndex(m => m.id === replaced!.id);
          previousAnswer = at >= 0 ? recent.slice(at + 1).find(m => m.role === 'ASSISTANT')?.content || undefined : undefined;
        }
      } else if (input.rework) {
        throw new AssistantError('VALIDATION_ERROR', 'Rework needs the question it redoes (replaceFrom).');
      }
      // The files of this question: new ones, or, for an edited or redone question, the ones it had.
      const files = await this.filesForTurn(input.userId, conversation.id, input.attachments, replaced);
      const refs: AttachmentRef[] = files.map(f => ({ id: f.id, fileName: f.fileName, kind: f.kind, contentType: f.contentType, pages: f.pages }));
      const earlier = await conversations.history(conversation.id, CONVERSATION_LIMITS.historyMaxMessages * 2, replaced ?? undefined);
      const history = await this.withAttachmentLines(input.userId, selectHistory(earlier));
      userMessage = await conversations.addMessage({ conversationId: conversation.id, role: 'USER', content, ...(refs.length && { metadata: { attachments: refs } }) });
      if (files.length) await this.deps.attachments!.markSent(input.userId, files.map(f => f.id), conversation.id, userMessage.id);
      // An edited first question renames the chat, as a first question names it.
      if (!conversation.title || (replaced && !earlier.length && replaced.content !== content)) await conversations.update(input.userId, conversation.id, { title: titleFromMessage(content) });
      yield { type: 'user_message', message: userMessage };

      // Extraction is queued at Mem0 and must not delay the reply. Secrets never leave the process.
      // A question asked again unchanged has been seen already.
      if (this.deps.recall?.observe && !containsSensitive(content) && replaced?.content !== content) {
        void this.deps.recall.observe(input.userId, content).catch(error => this.deps.log?.('Memory observe failed', error));
      }

      const turnId = this.deps.newId ? this.deps.newId() : crypto.randomUUID();
      const snapshotPromise: Promise<UserSnapshot> = this.deps.snapshot
        ? this.deps.snapshot.forUser(input.userId, conversation.id).catch((error): UserSnapshot => { this.deps.log?.('User snapshot failed', error); return {}; })
        : Promise.resolve({});
      const uploadsPromise = this.deps.attachments
        ? this.deps.attachments.recent(input.userId, ATTACHMENT_LIMITS.recentInPrompt, files.map(f => f.id)).catch(error => { this.deps.log?.('Listing earlier uploads failed', error); return []; })
        : Promise.resolve([]);
      const lessonsPromise: Promise<Lesson[] | undefined> = this.deps.lessons
        ? this.deps.lessons.list(input.userId).catch(error => { this.deps.log?.('Listing lessons failed', error); return undefined; })
        : Promise.resolve(undefined);
      // Both promise never to throw; the catches keep a broken store from failing the reply anyway.
      const insightsPromise: Promise<Insight[]> = this.deps.insights
        ? this.deps.insights.forPrompt(input.userId).catch(error => { this.deps.log?.('Reading insights failed', error); return []; })
        : Promise.resolve([]);
      const summaryPromise: Promise<string | null> = this.deps.chatSummary
        ? this.deps.chatSummary.get(conversation.id).catch(error => { this.deps.log?.('Reading the chat summary failed', error); return null; })
        : Promise.resolve(null);
      const [persona, snapshot, uploads, lessons, memories, insights, earlierSummary] = await Promise.all([
        this.deps.persona.forUser(input.userId),
        snapshotPromise,
        uploadsPromise,
        lessonsPromise,
        this.recallForTurn(input.userId, content),
        insightsPromise,
        summaryPromise,
      ]);
      if (memories) snapshot.memories = memories;
      if (insights.length) snapshot.insights = insights;
      // Only the tool groups this turn seems to need are offered (and their prompt sections sent):
      // the full set is most of every request and made each step slow. load_tools adds a group.
      const needed = groupsForTurn({
        context: input.context,
        message: content,
        recent: history.filter(m => m.role === 'USER').slice(-3).map(m => m.content),
        hasRunCards: history.some(m => m.role === 'ASSISTANT' && (m.references?.length ?? 0) > 0),
        hasFiles: files.length > 0 || history.some(m => (m.attachments?.length ?? 0) > 0),
        hasNewInsights: insights.some(i => i.status === 'NEW'),
      });
      // Always in the same order; a group loaded during the reply goes on the end.
      const loaded = new Set(TOOL_GROUPS.filter(group => needed.has(group)));
      // Only for the model, next to what it is about; the stored message stays as typed.
      const teaching = !!lessons && !content.startsWith('Active tracking:') && looksLikeTeaching(content);
      // The chart's picture goes with the question only when the words suggest it matters; otherwise
      // the model can still ask for it.
      const attachChart = !!input.chartImage && needsChartPicture({ message: content, teaching, hasFiles: files.length > 0 });
      // A plain request is answered without hidden thinking first; loading more tools brings it back.
      const simple = isSimpleRequest({ message: content, teaching, hasFiles: files.length > 0, rework: !!input.rework });
      const startingGroups = loaded.size;
      const tools = [
        ...this.deps.tools(input.userId, { files: files.map(f => f.id), conversationId: conversation.id, paperAccountId: input.context?.paperAccountId }),
        loadToolsTool(loaded, group => groupGuidance(group, persona)),
        // Offered whether or not the picture is attached: a tool list that changes between messages
        // cannot be reused from the provider's cache.
        ...(input.chartImage ? [viewChartTool(input.chartImage)] : []),
      ];
      // The everyday tools first, then each group in the order it was loaded: the list a provider has
      // already seen stays its beginning.
      const offered = (m: ModelProfile) => [
        ...tools.filter(t => !groupOfTool(t.spec.name) && (t.spec.name !== VIEW_CHART || m.supportsImages)),
        ...[...loaded].flatMap(group => tools.filter(t => groupOfTool(t.spec.name) === group)),
      ];
      // The instructions stay the same for the whole reply, and between messages (context/layout).
      const system = buildSystemPrompt(persona, {
        webResearch: this.deps.webResearch,
        automaticMemory: !!this.deps.recall,
        ...(lessons && { lessons }),
        groups: new Set(loaded),
      });
      const userContext = [
        ...renderTurnContext(snapshot, input.context),
        ...(refs.length ? [attachedNowLine(refs)] : []),
        ...renderRecentUploads(uploads),
        // Only when the history really starts mid-chat: a short chat has nothing older than what is sent.
        ...(earlierSummary && earlier.length > history.length ? renderSummary(earlierSummary) : []),
      ];
      const historyReferences = renderHistoryReferences(history.filter(m => m.role === 'ASSISTANT').map(m => m.references ?? []));
      // Says what the model can see of the chart, so it never claims candles it was not shown.
      const note = (picture: ChartPicture): ChatMessage => ({ role: 'user', content: liveNote({ persona, now, picture, userContext, historyReferences }) });
      const chartState = (pictures: boolean): ChartPicture => (!input.chartImage || !pictures ? 'none' : attachChart ? 'attached' : 'on_request');
      const base: ChatMessage[] = [
        { role: 'system', content: system },
        ...history.filter(m => m.content).map(m => m.role === 'USER' ? { role: 'user' as const, content: m.content } : { role: 'assistant' as const, content: stripToolMarkup(m.content) }),
        note(chartState(true)),
        userTurnMessage(input.rework ? reworkMessage(content, input.rework, previousAnswer) : teaching ? `${content}\n\n${TEACHING_NOTE}` : content, attachChart ? input.chartImage : undefined, files),
      ];
      // Pictures go only to a model that takes pictures, and are dropped if the model refuses them.
      let picturesOk = true;
      const refusedPictures = new Set<string>();
      const hasPictures = (messages: ChatMessage[]) => messages.some(x => x.role === 'user' && x.images?.length);
      const noteAt = base.length - 2;
      const forModel = (messages: ChatMessage[], m: ModelProfile): ChatMessage[] => {
        const pictures = picturesOk && !!m.supportsImages;
        return messages.map((x, i) => {
          if (i === noteAt) return note(chartState(pictures));
          if (!pictures && x.role === 'user' && x.images) {
            // The chart picture is sent by the app, not by the user: the instructions already say it is
            // missing, so there is nothing to apologise for. Only their own pictures get the note.
            const theirs = x.images.some(image => image !== input.chartImage);
            return { role: 'user', content: theirs ? `${x.content}\n\n${NO_PICTURES_NOTE}` : x.content };
          }
          return x;
        });
      };
      const turn: ChatMessage[] = [];
      const toolLog: NonNullable<MessageMetadata['toolCalls']> = [];
      let total: ModelUsage = { inputTokens: 0, outputTokens: 0 };
      let finishReason = 'other';
      let model = chain[0]!;
      let rounds = 0;
      let answerOnly = false;

      for (; rounds <= CONVERSATION_LIMITS.maxToolRounds; rounds++) {
        yield { type: 'status', stage: 'thinking' };
        const allowTools = model.supportsTools && rounds < CONVERSATION_LIMITS.maxToolRounds && !answerOnly;
        const round = { text: '', calls: [] as ToolCall[], reasoning: undefined as string | undefined, reasoningDetails: undefined as unknown[] | undefined };
        // Tool-call markup written as text is taken out first (and run when tools are allowed);
        // then raw strategy definitions and code (see domain/tool-markup, domain/code-filter).
        const markup = createToolMarkupFilter();
        const filter = createCodeFilter();
        const show = (chunk: string) => (chunk ? filter.push(chunk) : '');
        // Out of tool steps: say so, or the model writes its next call out as text.
        const finalNote: ChatMessage[] = model.supportsTools && !allowTools ? [{ role: 'user', content: FINAL_ROUND_NOTE }] : [];
        let done: { finishReason: string; usage: ModelUsage } | undefined;
        let thinkingOff = false;

        // Try the chain; a model may be skipped only if it failed before producing any output.
        for (;;) {
          const started = Date.now();
          let firstOutputMs: number | undefined;
          const messages = forModel([...base, ...turn, ...finalNote], model);
          const specs = allowTools ? offered(model).map(t => t.spec) : undefined;
          const context = contextSizes(messages, specs);
          try {
            for await (const event of this.provider(model).stream({
              sessionId: conversation.id,
              model: model.providerModel,
              messages,
              tools: specs,
              maxOutputTokens: model.maxOutputTokens,
              temperature: 0.3,
              ...(model.reasoningEffort && { reasoningEffort: model.reasoningEffort }),
              ...((thinkingOff || model.thinkingOff || (simple && loaded.size === startingGroups)) && { disableThinking: true }),
              signal: input.signal,
            })) {
              firstOutputMs ??= Date.now() - started;
              if (event.type === 'text') {
                const safe = show(markup.push(event.delta));
                if (safe) { round.text += safe; text += safe; yield { type: 'delta', text: safe }; }
              }
              else if (event.type === 'tool_call') round.calls.push(event.call);
              else {
                done = event;
                if (event.reasoning) round.reasoning = event.reasoning;
                if (event.reasoningDetails?.length) round.reasoningDetails = event.reasoningDetails;
              }
            }
            await usage.record({ userId: input.userId, conversationId: conversation.id, turnId, provider: model.provider, model: model.id, status: 'SUCCEEDED', usage: done?.usage ?? { inputTokens: 0, outputTokens: 0 }, toolCalls: round.calls.length, latencyMs: Date.now() - started, firstOutputMs, context });
            // Hidden thinking used the whole output budget, so nothing came out: redo this step once
            // without thinking rather than end the turn with an empty reply.
            if (done?.finishReason === 'length' && !round.text && !round.calls.length && !markup.removed && !thinkingOff && !model.thinkingOff) {
              this.deps.log?.(`Model ${model.id} spent its output budget thinking; retrying the step without thinking`);
              thinkingOff = true;
              total = sumUsage(total, done.usage);
              done = undefined;
              round.reasoning = undefined;
              round.reasoningDetails = undefined;
              continue;
            }
            break;
          } catch (error) {
            const cancelled = input.signal?.aborted;
            await usage.record({ userId: input.userId, conversationId: conversation.id, turnId, provider: model.provider, model: model.id, status: cancelled ? 'CANCELLED' : 'FAILED', usage: { inputTokens: 0, outputTokens: 0 }, toolCalls: 0, latencyMs: Date.now() - started, context, errorCode: error instanceof AiProviderError ? error.code : 'UNEXPECTED' })
              .catch(e => this.deps.log?.('Recording AI usage failed', e));
            const withPictures = !cancelled && picturesOk && model.supportsImages && hasPictures([...base, ...turn]) && !round.text && !round.calls.length;
            // Another model that takes pictures answers before the pictures are given up.
            if (withPictures) {
              refusedPictures.add(model.id);
              const other = usable.find(m => m.supportsImages && !refusedPictures.has(m.id));
              if (other) {
                this.deps.log?.(`Model ${model.id} failed with the pictures (${error instanceof AiProviderError ? `${error.code}: ${error.message}` : 'unexpected'}); trying ${other.id}`);
                model = other;
                // One model's hidden reasoning means nothing to another.
                for (const m of turn) if (m.role === 'assistant') { delete m.reasoning; delete m.reasoningDetails; }
                continue;
              }
            }
            if (withPictures && (model !== chain[0] || !(error instanceof AiProviderError && ['AI_RATE_LIMITED', 'AI_AUTH_ERROR', 'AI_PROVIDER_QUOTA'].includes(error.code)))) {
              this.deps.log?.(`Model ${model.id} failed with the pictures (${error instanceof AiProviderError ? error.code : 'unexpected'}); retrying without them`);
              picturesOk = false;
              model = chain[0]!;
              continue;
            }
            // A spent quota or rejected key stops every model of that provider, but not another provider's.
            const later = chain.slice(chain.indexOf(model) + 1);
            const next = error instanceof AiProviderError && error.retryable ? later[0] : later.find(m => m.provider !== model.provider);
            if (!cancelled && error instanceof AiProviderError && next && !round.text && !round.calls.length) {
              this.deps.log?.(`Model ${model.id} failed (${error.code}); falling back to ${next.id}`);
              // One model's hidden reasoning means nothing to another provider.
              if (next.provider !== model.provider) for (const m of turn) if (m.role === 'assistant') { delete m.reasoning; delete m.reasoningDetails; }
              model = next;
              continue;
            }
            throw error;
          }
        }

        const rest = show(markup.flush()) + filter.flush();
        if (rest) { round.text += rest; text += rest; yield { type: 'delta', text: rest }; }
        codeRemoved ||= filter.removed;
        if (markup.removed) {
          markupRemoved = true;
          if (allowTools) {
            for (const [index, call] of markup.calls.entries()) round.calls.push({ id: `text_call_${rounds}_${index}`, ...call });
          }
          this.deps.log?.(`Model wrote ${markup.calls.length} tool call(s) as text (${allowTools ? 'ran them' : 'no tools this step; dropped'}) in conversation ${conversation.id}`);
        }

        total = sumUsage(total, done?.usage ?? { inputTokens: 0, outputTokens: 0 });
        finishReason = done?.finishReason ?? 'other';
        if (!round.calls.length) break;

        turn.push({
          role: 'assistant',
          content: round.text || null,
          toolCalls: round.calls,
          ...(round.reasoning && { reasoning: round.reasoning }),
          ...(round.reasoningDetails && { reasoningDetails: round.reasoningDetails }),
        });
        const opened: string[] = [];
        let repeats = 0;
        // Neighbouring calls that only read run together; anything that changes something runs on its
        // own, in the order asked. Results go back in that order either way.
        const together = (call: ToolCall) => !!tools.find(t => t.spec.name === call.name)?.parallel;
        const allowed = round.calls.slice(0, CONVERSATION_LIMITS.maxToolCallsPerRound);
        for (let at = 0; at < allowed.length;) {
          let end = at + 1;
          if (together(allowed[at]!)) while (end < allowed.length && together(allowed[end]!)) end++;
          const batch = allowed.slice(at, end);
          at = end;
          for (const call of batch) yield { type: 'status', stage: 'tool', tool: call.name, callId: call.id, arguments: this.typedArguments(tools, call.name, parseArguments(call.arguments)) };
          if (input.signal?.aborted) throw new Error('Assistant turn cancelled before tool execution.');
          const outcomes = await Promise.all(batch.map(async call => {
            const started = Date.now();
            const outcome = await this.runTool(tools, call);
            return { call, outcome, durationMs: Date.now() - started };
          }));
          for (const { call, outcome, durationMs } of outcomes) {
            toolLog.push({ name: call.name, arguments: outcome.args, ok: outcome.ok, durationMs, ...(outcome.error && { error: outcome.error }) });
            yield { type: 'tool_result', callId: call.id, tool: call.name, ok: outcome.ok, durationMs, ...(outcome.error && { error: outcome.error }) };
            for (const block of outcome.blocks) { blocks.push(block); yield { type: 'block', block }; }
            turn.push({ role: 'tool', toolCallId: call.id, content: outcome.content });
            if (outcome.images?.length) opened.push(...outcome.images);
            if (outcome.repeat) repeats++;
          }
        }
        for (const call of round.calls.slice(CONVERSATION_LIMITS.maxToolCallsPerRound)) {
          turn.push({ role: 'tool', toolCallId: call.id, content: JSON.stringify({ error: 'Too many tool calls in one step; call fewer at a time.' }) });
        }
        // Tool results are text; pictures a tool opened follow them as one message from the app.
        if (opened.length) turn.push({ role: 'user', content: TOOL_PICTURES_NOTE, images: opened });
        // This step only did again what an earlier one had done, and left to itself the model goes on
        // until the cap: the answer ends here, or the next step can only write it.
        if (repeats === round.calls.length) {
          if (text.trim()) { finishReason = 'stop'; break; }
          answerOnly = true;
        }
        // Answer written and only UI-only tools called (e.g. next-step buttons): another model round
        // would just repeat the answer, so the turn ends here.
        if (round.text.trim() && round.calls.every(c => tools.find(t => t.spec.name === c.name)?.terminal)) {
          finishReason = 'stop';
          break;
        }
      }

      if (codeRemoved && !text.trim()) { text = CODE_REMOVED_FALLBACK; yield { type: 'delta', text }; }
      else if (markupRemoved && !text.trim()) { text = UNFINISHED_FALLBACK; yield { type: 'delta', text }; }
      if (codeRemoved) this.deps.log?.(`Removed code from an assistant reply (conversation ${conversation.id})`);
      // Internal reference lists must never reach the user; the saved reply replaces the streamed text.
      text = stripReferenceEcho(text);
      const assistant = await conversations.addMessage({
        id: turnId,
        conversationId: conversation.id,
        role: 'ASSISTANT',
        content: text.trim(),
        metadata: { blocks: assembleBlocks(text, blocks), toolCalls: toolLog, finishReason, rounds: Math.min(rounds + 1, CONVERSATION_LIMITS.maxToolRounds + 1), modelId: model.id, ...(codeRemoved && { codeRemoved: true }) },
        modelProvider: model.provider,
        modelName: model.providerModel,
        tokenUsage: { ...total, calls: toolLog.length },
      });
      // The answer is in: what it replaces goes (the replaced question and everything after it).
      answered = true;
      if (replaced) await conversations.deleteRange(conversation.id, replaced, userMessage);
      await conversations.touch(conversation.id);
      // Folds the messages that just left the history window into the chat's summary; the reply does not wait.
      if (this.deps.chatSummary) void this.deps.chatSummary.update(conversation.id).catch(error => this.deps.log?.('Chat summary update failed', error));
      yield { type: 'assistant_message', message: assistant };
    } finally {
      // The turn failed, or the client went away (the stream closes this generator without an
      // error, so this must not live in a catch). Leave no orphaned question behind when nothing was
      // answered (the client sends it again as a new question); keep a partial answer.
      if (userMessage && !answered) {
        if (!text && !blocks.length) await conversations.deleteMessage(userMessage.id).catch(e => this.deps.log?.('Cleanup failed', e));
        else {
          const partialText = stripReferenceEcho(text).trim() || 'The reply was interrupted. Submitted tasks and observed results are available in the cards below.';
          await conversations.addMessage({ conversationId: conversation.id, role: 'ASSISTANT', content: partialText, metadata: { blocks: assembleBlocks(partialText, blocks), interrupted: true } })
            .catch(e => this.deps.log?.('Saving a partial reply failed', e));
        }
      }
      this.busy.delete(conversation.id);
    }
  }

  /**
   * The model that answers, then its stand-ins: the same mode first, then slower modes that still
   * have allowance. `modelId` wins over `mode`. A mode this server lacks falls back to the default.
   * With neither, the default's mode, or the next one with allowance once it is spent.
   */
  private modelChain({ modelId, mode, allowance }: { modelId?: string; mode?: AiMode; allowance?: Record<AiMode, ModeUsage> }): ModelProfile[] {
    const available = this.availableModels();
    if (!available.length) throw new AiProviderError('AI_NOT_CONFIGURED', 'The AI assistant is not configured on this server.', false);
    const byId = (id: string) => available.find(m => m.id === id);
    if (modelId && !byId(modelId)) throw new AssistantError('UNKNOWN_MODEL', `Unknown or unavailable model "${modelId}".`, { models: available.map(m => m.id) });
    const fallbacks = this.deps.fallbackModelIds.map(byId).filter((m): m is ModelProfile => !!m);
    const preferred = [byId(this.deps.defaultModelId), ...fallbacks, ...available].filter((m): m is ModelProfile => !!m);
    const inMode = (wanted: AiMode) => preferred.find(m => modeOfProvider(m.provider) === wanted);
    let first = modelId ? byId(modelId) : mode ? inMode(mode) : undefined;
    if (!first) {
      first = preferred[0]!;
      const own = modeOfProvider(first.provider);
      if (allowance && !allowance[own].allowed) {
        const next = AI_MODES.slice(AI_MODES.indexOf(own) + 1).map(inMode).find(m => m && allowance[modeOfProvider(m.provider)].allowed);
        first = next ?? first;
      }
    }
    const asked = AI_MODES.indexOf(modeOfProvider(first.provider));
    const rank = (m: ModelProfile) => AI_MODES.indexOf(modeOfProvider(m.provider));
    // The default stands in too: the fallback list leaves it out.
    const rest = [...new Set([byId(this.deps.defaultModelId), ...fallbacks])]
      .filter((m): m is ModelProfile => !!m)
      .filter(m => m.id !== first.id && rank(m) >= asked && (allowance?.[modeOfProvider(m.provider)].allowed ?? true))
      .sort((a, b) => rank(a) - rank(b));
    return [first, ...rest];
  }

  /** Arguments as the tool will read them (text-written numbers and lists converted), for logs and the live trace. */
  private typedArguments(tools: AssistantTool[], name: string, args: unknown) {
    const tool = tools.find(t => t.spec.name === name);
    return tool && args !== undefined ? coerceToSchema(args, tool.spec.parameters) : args;
  }

  private provider(model: ModelProfile) {
    return this.providers.get(model.provider)!;
  }

  /**
   * New files are checked and loaded (an error if one is not the user's to send here). An edited or
   * redone question keeps its files, less any the user deleted since.
   */
  private async filesForTurn(userId: string, conversationId: string, ids: string[] | undefined, replaced: StoredMessage | null): Promise<TurnFile[]> {
    const source = this.deps.attachments;
    if (!source) return [];
    if (ids?.length) {
      try {
        return await source.forTurn(userId, conversationId, ids);
      } catch (error) {
        if (error instanceof AttachmentError) throw new AssistantError(error.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'VALIDATION_ERROR', error.message);
        throw error;
      }
    }
    const kept = replaced?.metadata.attachments?.map(a => a.id) ?? [];
    if (!kept.length) return [];
    const still = [...(await source.summaries(userId, kept)).keys()];
    return still.length ? source.forTurn(userId, conversationId, still) : [];
  }

  /** Earlier questions with files say which, with the note on each, so "that chart" still resolves. */
  private async withAttachmentLines(userId: string, history: HistoryMessage[]): Promise<HistoryMessage[]> {
    const ids = history.flatMap(m => m.attachments?.map(a => a.id) ?? []);
    if (!ids.length || !this.deps.attachments) return history;
    const notes = await this.deps.attachments.summaries(userId, ids).catch(error => { this.deps.log?.('Reading upload notes failed', error); return new Map<string, string | null>(); });
    return history.map(m => m.attachments?.length
      ? { ...m, content: `${m.content}\n${historyAttachmentLine(m.attachments.map(a => ({ ...a, summary: notes.get(a.id) ?? null })))}` }
      : m);
  }

  private async runTool(tools: AssistantTool[], call: ToolCall): Promise<{ ok: boolean; args: unknown; content: string; blocks: ResponseBlock[]; images?: string[]; repeat?: boolean; error?: string }> {
    let args: unknown = call.arguments;
    try {
      args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
    } catch {
      return { ok: false, args, content: JSON.stringify({ error: 'Arguments were not valid JSON.' }), blocks: [], error: 'Arguments were not valid JSON.' };
    }
    const tool = tools.find(t => t.spec.name === call.name);
    if (tool) args = coerceToSchema(args, tool.spec.parameters);
    if (!tool) return { ok: false, args, content: JSON.stringify({ error: `Unknown tool "${call.name}".` }), blocks: [], error: 'Unknown tool' };
    try {
      const outcome = await tool.run(args);
      return { ok: true, args, content: toolResultContent(outcome.result, undefined, { encoding: this.deps.encoding, tool: call.name }), blocks: outcome.blocks ?? [], ...(outcome.repeat && { repeat: true }), ...(outcome.images?.length && { images: outcome.images }) };
    } catch (error) {
      const expected = error instanceof ToolInputError || (error instanceof Error && error.name === 'MarketError');
      if (!expected) this.deps.log?.(`Tool ${call.name} failed`, error);
      const message = expected ? (error as Error).message : 'The tool failed. Tell the user the data is unavailable right now.';
      return { ok: false, args, content: JSON.stringify({ error: message }), blocks: [], error: message.slice(0, 500) };
    }
  }
}

/** The question as the model gets it: documents' text after it, pictures (the chart's first) with it. */
function userTurnMessage(text: string, chartImage: string | undefined, files: TurnFile[]): ChatMessage {
  const documents = files.filter(f => f.kind === 'document');
  const images = [...(chartImage ? [chartImage] : []), ...files.flatMap(f => (f.image ? [f.image] : []))];
  const content = documents.length ? `${text}\n\n${documentsForModel(documents)}` : text;
  return { role: 'user', content, ...(images.length && { images }) };
}
