// Xiaomi MiMo (Token Plan), OpenAI-compatible: the app's main model for chat, web research and the
// Morning Decode script. One key, one base URL; the key stays server-side.
// Token Plan keys (tp-…) only work on their region's endpoint; the default is Singapore.
import { createHash, randomUUID } from 'node:crypto';
import { AiProviderError } from '../application/errors';
import type { BriefScriptLlm } from '../application/brief-script';
import type { ChatMessage, ChatModelProvider, ChatRequest, ChatStreamEvent, ModelUsage, ToolCall, ToolSpec } from '../application/ports';
import type { ResearchMessage, ResearchModel, ResearchTurn } from '../application/web-research-agent';

export const MIMO_DEFAULT_BASE_URL = 'https://token-plan-sgp.xiaomimimo.com/v1';

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
/** `stallMs`: how long a chat may send nothing at all (thinking included) before another model takes over. */
export type MimoOptions = { apiKey: string; baseUrl?: string; fetch?: Fetcher; timeoutMs?: number; stallMs?: number; label?: string; authHint?: string };
type WireToolCall = { index?: number; id?: string; function?: { name?: string; arguments?: unknown } };

function requestHeaders(baseUrl: string, apiKey: string, sessionId?: string): Record<string, string> {
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  if (!/(^|\.)xiaomimimo\.com$/i.test(new URL(baseUrl).hostname)) return headers;

  // OpenCode CLI 2.5.1 uses the same affinity value across a top-level session.
  const session = 'ses_' + createHash('sha256').update(sessionId ?? randomUUID()).digest('hex');
  return {
    ...headers,
    'User-Agent': 'opencode/latest/2.5.1/cli',
    'x-opencode-client': 'cli',
    'x-opencode-project': 'trading-app',
    'x-opencode-session-id': session,
    'x-opencode-session': session,
    'x-session-affinity': session,
    'X-Session-Id': session,
  };
}

/** Thinking off, for MiMo's own endpoint only: another OpenAI-compatible service may refuse the field. */
const noThinking = (options: MimoOptions) =>
  /(^|\.)xiaomimimo\.com$/i.test(new URL(options.baseUrl ?? MIMO_DEFAULT_BASE_URL).hostname) ? { thinking: { type: 'disabled' } } : {};

/** POSTs to /chat/completions and maps failures to AiProviderError (never echoing the key). */
async function post(options: MimoOptions, body: Record<string, unknown>, signal: AbortSignal | undefined, defaultTimeoutMs: number, what: string, sessionId?: string): Promise<{ response: Response; timeout: AbortSignal }> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? defaultTimeoutMs);
  const label = options.label ?? 'MiMo';
  let response: Response;
  try {
    const baseUrl = options.baseUrl ?? MIMO_DEFAULT_BASE_URL;
    response = await (options.fetch ?? fetch)(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: requestHeaders(baseUrl, options.apiKey, sessionId),
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.aborted) throw new AiProviderError('AI_TIMEOUT', `${label} took too long to ${what}.`, true);
    throw new AiProviderError('AI_PROVIDER_ERROR', `Could not reach ${label}.`, true);
  }
  if (!response.ok) throw await toError(response, what, label, options.authHint ?? ' and that MIMO_BASE_URL is its region');
  return { response, timeout };
}

async function toError(response: Response, what: string, label: string, authHint: string): Promise<AiProviderError> {
  const text = await response.text().catch(() => '');
  let message = text.slice(0, 180);
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } };
    if (parsed.error?.message) message = parsed.error.message.slice(0, 180);
  } catch { /* status code is enough */ }
  if (response.status === 401 || response.status === 403) return new AiProviderError('AI_AUTH_ERROR', `${label} rejected the API key (check the key${authHint}).`, false);
  if (response.status === 402) return new AiProviderError('AI_PROVIDER_QUOTA', `The ${label} plan has no quota left.`, false);
  if (response.status === 429) return new AiProviderError('AI_RATE_LIMITED', `${label} is rate-limiting requests right now.`, true);
  // A plan that does not include a model says so with a 400; the next model can still answer.
  if (response.status === 404 || (response.status === 400 && /unsupported model|model not (found|exist)/i.test(message))) return new AiProviderError('AI_MODEL_UNAVAILABLE', `${label} could not ${what}: ${message}`, true);
  return new AiProviderError('AI_PROVIDER_ERROR', `${label} could not ${what} (${response.status}): ${message}`, response.status >= 500);
}

/** The `const`/`enum` values a property schema allows, or null when it is not an enum shape. */
const constsOf = (schema: unknown): unknown[] | null => {
  if (!schema || typeof schema !== 'object') return null;
  const s = schema as { enum?: unknown; const?: unknown };
  if (Array.isArray(s.enum)) return s.enum;
  return 'const' in s ? [s.const] : null;
};

/**
 * A union-rooted schema (zod discriminatedUnion) converts to a bare `anyOf`, which strict
 * OpenAI-compatible endpoints refuse: the root must be `type: "object"` with no top-level
 * anyOf/oneOf. Merge the branches into one permissive object (discriminators become enums,
 * everything optional); the tool's zod schema still validates the real shape on execution.
 */
const objectRoot = (parameters: Record<string, unknown>): Record<string, unknown> => {
  if (parameters.type === 'object') return parameters;
  const p = parameters as { anyOf?: unknown; oneOf?: unknown; description?: string };
  const branches = [p.anyOf, p.oneOf].find(Array.isArray) as Record<string, unknown>[] | undefined;
  if (!branches) return { type: 'object', ...parameters };
  const properties: Record<string, unknown> = {};
  for (const branch of branches) {
    const props = branch?.properties;
    if (!props || typeof props !== 'object') continue;
    for (const [key, schema] of Object.entries(props)) {
      const existing = properties[key];
      if (existing === undefined) properties[key] = schema;
      else if (JSON.stringify(existing) !== JSON.stringify(schema)) {
        const merged = [...(constsOf(existing) ?? []), ...(constsOf(schema) ?? [])];
        // Same key, different shape across branches: an enum of the discriminator values, or anything.
        properties[key] = constsOf(existing) && constsOf(schema) ? { enum: [...new Set(merged)] } : {};
      }
    }
  }
  return { type: 'object', ...(p.description ? { description: p.description } : {}), properties, additionalProperties: true };
};

const wireTools = (tools?: ToolSpec[]) =>
  tools?.length
    ? { tools: tools.map(t => ({ type: 'function', function: { ...t, parameters: objectRoot(t.parameters) } })), tool_choice: 'auto' }
    : {};

/** Reasoning is not sent back: MiMo answers tool results correctly without it, and it saves tokens. */
function toWire(message: ChatMessage | ResearchMessage): Record<string, unknown> {
  if (message.role === 'tool') return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
  if (message.role === 'assistant') {
    return {
      role: 'assistant',
      content: message.content ?? '',
      ...(message.toolCalls?.length && {
        tool_calls: message.toolCalls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
      }),
    };
  }
  if (message.role === 'user' && 'images' in message && message.images?.length) {
    return { role: 'user', content: [{ type: 'text', text: message.content }, ...message.images.map((url: string) => ({ type: 'image_url', image_url: { url } }))] };
  }
  return { role: message.role, content: message.content };
}

const usageOf = (raw: unknown): ModelUsage => {
  const u = (raw ?? {}) as { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } };
  const cached = Number(u.prompt_tokens_details?.cached_tokens) || 0;
  return { inputTokens: Number(u.prompt_tokens) || 0, outputTokens: Number(u.completion_tokens) || 0, ...(cached && { cachedInputTokens: cached }) };
};

/** Streaming chat for the assistant. Text and reasoning are passed on as they arrive. */
export class MimoChatProvider implements ChatModelProvider {
  readonly name: string = 'mimo';

  constructor(protected readonly options: MimoOptions) {}

  private get label() { return this.options.label ?? 'MiMo'; }

  /** The request fields that differ between OpenAI-compatible services: output budget, thinking, usage. */
  protected dialect(request: ChatRequest): Record<string, unknown> {
    return {
      max_tokens: request.maxOutputTokens,
      // MiMo accepts reasoning_effort low|medium|high, and thinking.type to switch thinking off.
      ...(request.disableThinking
        ? { thinking: { type: 'disabled' } }
        : request.reasoningEffort && { reasoning_effort: request.reasoningEffort }),
      stream_options: { include_usage: true },
    };
  }

  async *stream(request: ChatRequest): AsyncIterable<ChatStreamEvent> {
    const stall = new AbortController();
    const stalled = () => new AiProviderError('AI_TIMEOUT', `${this.label} did not start replying.`, true);
    const timer = setTimeout(() => stall.abort(), this.options.stallMs ?? 25_000);
    try {
      yield* this.chat(request, stall.signal, () => clearTimeout(timer));
    } catch (error) {
      if (stall.signal.aborted && !request.signal?.aborted) throw stalled();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async *chat(request: ChatRequest, stall: AbortSignal, heard: () => void): AsyncIterable<ChatStreamEvent> {
    const signal = request.signal ? AbortSignal.any([request.signal, stall]) : stall;
    const { response, timeout } = await post(this.options, {
      model: request.model,
      messages: request.messages.map(toWire),
      ...(request.temperature !== undefined && { temperature: request.temperature }),
      ...this.dialect(request),
      ...wireTools(request.tools),
      stream: true,
    }, signal, 90_000, 'reply', request.sessionId);
    if (!response.body) throw new AiProviderError('AI_PROVIDER_ERROR', `${this.label} returned an empty response.`, true);

    const calls: { id: string; name: string; arguments: string }[] = [];
    let reasoning = '';
    let usage: unknown;
    let finish: string | undefined;
    try {
      for await (const data of sseData(response.body)) {
        heard();
        if (data === '[DONE]') break;
        let chunk: any;
        try { chunk = JSON.parse(data); } catch { continue; }
        if (chunk.error) throw new AiProviderError('AI_PROVIDER_ERROR', String(chunk.error.message ?? `${this.label} failed while replying.`).slice(0, 180), true);
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) finish = choice.finish_reason;
        const delta = choice?.delta;
        // MiMo calls it reasoning_content, Cerebras reasoning.
        const thought = delta?.reasoning_content ?? delta?.reasoning;
        if (typeof thought === 'string') reasoning += thought;
        if (typeof delta?.content === 'string' && delta.content) yield { type: 'text', delta: delta.content };
        for (const call of (delta?.tool_calls ?? []) as WireToolCall[]) {
          const slot = (calls[call.index ?? calls.length] ??= { id: '', name: '', arguments: '' });
          if (call.id) slot.id = call.id;
          if (call.function?.name) slot.name += call.function.name;
          if (call.function?.arguments) slot.arguments += typeof call.function.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function.arguments);
        }
      }
    } catch (error) {
      if (error instanceof AiProviderError || signal.aborted) throw error;
      if (timeout.aborted) throw new AiProviderError('AI_TIMEOUT', `${this.label} took too long to reply.`, true);
      throw new AiProviderError('AI_PROVIDER_ERROR', `The connection to ${this.label} was interrupted.`, true);
    }
    for (const [index, call] of calls.entries()) {
      if (call?.name) yield { type: 'tool_call', call: { id: call.id || `call_${index + 1}`, name: call.name, arguments: call.arguments } satisfies ToolCall };
    }
    const named = calls.some(c => c?.name);
    const finishReason = finish === 'stop' || finish === 'length' || finish === 'tool_calls' ? finish : named ? 'tool_calls' : 'other';
    yield { type: 'done', finishReason, usage: usageOf(usage), ...(reasoning && { reasoning }) };
  }
}

/** One non-streaming completion for the web-research sub-agent. */
export class MimoResearchModel implements ResearchModel {
  constructor(private readonly options: MimoOptions & { model: string }) {}

  async complete(input: { sessionId?: string; messages: ResearchMessage[]; tools?: ToolSpec[]; maxOutputTokens: number; signal?: AbortSignal }): Promise<ResearchTurn> {
    const { response } = await post(this.options, {
      model: this.options.model,
      messages: input.messages.map(toWire),
      max_tokens: input.maxOutputTokens,
      temperature: 0.2,
      ...noThinking(this.options),
      ...wireTools(input.tools),
    }, input.signal, 45_000, 'research', input.sessionId);
    const json = await response.json() as { choices?: { message?: { content?: unknown; reasoning_content?: unknown; tool_calls?: WireToolCall[] | null } }[] };
    const message = json.choices?.[0]?.message;
    const toolCalls = (message?.tool_calls ?? []).flatMap((call, index) => {
      const name = call.function?.name?.trim();
      if (!name) return [];
      const args = call.function?.arguments;
      return [{ id: call.id || `call_${index + 1}`, name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) }];
    });
    const reasoning = typeof message?.reasoning_content === 'string' && message.reasoning_content ? message.reasoning_content : undefined;
    return { content: typeof message?.content === 'string' ? message.content.trim() : '', toolCalls, ...(reasoning && { reasoning }), model: this.options.model };
  }
}

/** Writes the Morning Decode script. */
export class MimoScriptLlm implements BriefScriptLlm {
  readonly name = 'mimo';

  constructor(private readonly options: MimoOptions & { model: string }) {}

  async complete(input: { system: string; user: string; signal?: AbortSignal }): Promise<{ text: string; model: string }> {
    const { response } = await post(this.options, {
      model: this.options.model,
      temperature: 0.4,
      max_tokens: 6000,
      ...noThinking(this.options),
      messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.user }],
    }, input.signal, 180_000, 'write the briefing');
    const json = await response.json() as { choices?: { message?: { content?: string } }[] };
    const text = json.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) throw new AiProviderError('AI_PROVIDER_ERROR', 'MiMo returned an empty briefing script.', true);
    return { text, model: this.options.model };
  }
}

async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trimEnd();
      buffer = buffer.slice(newline + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  const rest = buffer.trim();
  if (rest.startsWith('data:')) yield rest.slice(5).trim();
}
