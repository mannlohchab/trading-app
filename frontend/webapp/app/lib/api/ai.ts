// The AI assistant on elysia-backend (`/api/v1/ai`): conversations, and replies streamed as
// server-sent events (`user_message`, `status`, `tool_result`, `delta`, `block`,
// `assistant_message`, then `done` or `error`). Block shapes mirror
// elysia-backend/src/modules/ai/domain/blocks.ts; cards are built from tool results, not model text.
import { apiFetch, ApiError, humanizeApiError } from "./client";

export type TickerData = {
  exchange?: string;
  symbol: string;
  lastPrice: string;
  priceChange?: string;
  priceChangePercent: string;
  highPrice?: string;
  lowPrice?: string;
  quoteVolume?: string;
};

export type AnalysisData = {
  symbol: string;
  timeframe: string;
  lastClose: number;
  changePercent: number | null;
  trend: "UP" | "DOWN" | "SIDEWAYS" | "UNKNOWN";
  sma20: number | null;
  sma50: number | null;
  ema20: number | null;
  rsi14: number | null;
  rsiState: "OVERBOUGHT" | "OVERSOLD" | "NEUTRAL" | null;
  macd: { macd: number; signal: number; histogram: number } | null;
  atr14Percent: number | null;
  volumeVsAverage: number | null;
  support: number;
  resistance: number;
};

export type ChartData = {
  symbol: string;
  timeframe: string;
  chartType: "candle" | "line";
  /** [openTime ms, open, high, low, close], oldest first. */
  candles: [number, number, number, number, number][];
  lines: { id: string; label: string; values: (number | null)[] }[];
  levels: { kind: "support" | "resistance"; label: string; price: number }[];
  markers?: { time: number; price: number; kind: string; label: string; side?: "long" | "short" }[];
  pricePrecision: number;
  lastClose: number;
  changePercent: number;
};

export type ActionTarget = { screen: string; symbol?: string; timeframe?: string; id?: string };
export type SuggestedAction =
  | { kind: "open"; label: string; target: ActionTarget }
  | { kind: "ask"; label: string; prompt: string };

export type AiBlock =
  | { type: "markdown"; text: string }
  | { type: "ticker"; data: TickerData }
  | { type: "market_analysis"; data: AnalysisData }
  | { type: "market_list"; title: string; data: TickerData[] }
  | { type: "chart"; data: ChartData }
  | { type: "strategy_draft"; draftId: string; draft: Record<string, unknown>; summary: string[]; savedStrategyId?: string }
  | {
      type: "backtest_result";
      data: {
        backtestId?: string;
        market: { symbol: string; timeframe: string };
        range: { start: number; end: number };
        metrics: Record<string, unknown>;
        warnings: { code: string; message: string }[];
      };
    }
  | { type: "research_run"; data: { kind: string; id: string; status: string; title: string; message?: string } }
  | { type: "actions"; items: SuggestedAction[] }
  | { type: "disclaimer"; text: string };

const BLOCK_TYPES = new Set([
  "markdown", "ticker", "market_analysis", "market_list", "chart", "strategy_draft",
  "backtest_result", "research_run", "actions", "disclaimer",
]);

export function asBlocks(value: unknown): AiBlock[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (b): b is AiBlock => !!b && typeof b === "object" && BLOCK_TYPES.has((b as { type?: string }).type ?? ""),
  );
}

export type Conversation = { id: string; title: string | null; updatedAt: string };

type StoredMessage = {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  metadata?: { blocks?: unknown };
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** Final blocks (answer text included) once the reply is saved; data cards while it streams. */
  blocks: AiBlock[];
  final: boolean;
  error?: string;
  /** What the assistant is doing while it streams. */
  activity?: string;
};

export const fromStored = (m: StoredMessage): ChatMessage => ({
  id: m.id,
  role: m.role === "USER" ? "user" : "assistant",
  content: m.content,
  blocks: m.role === "ASSISTANT" ? asBlocks(m.metadata?.blocks) : [],
  final: true,
});

export async function listConversations(): Promise<Conversation[]> {
  const { conversations } = await apiFetch<{ conversations: Conversation[] }>("/api/v1/ai/conversations?limit=30");
  return conversations;
}

export function createConversation(): Promise<Conversation> {
  return apiFetch<Conversation>("/api/v1/ai/conversations", { method: "POST", body: {} });
}

export function deleteConversation(id: string): Promise<void> {
  return apiFetch(`/api/v1/ai/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function conversationMessages(id: string, signal?: AbortSignal): Promise<ChatMessage[]> {
  const { messages } = await apiFetch<{ messages: StoredMessage[] }>(
    `/api/v1/ai/conversations/${encodeURIComponent(id)}/messages?limit=100`,
    { signal },
  );
  return messages.filter((m) => m.role !== "SYSTEM").map(fromStored);
}

export function saveStrategyDraft(conversationId: string, messageId: string, draftId: string) {
  return apiFetch<{ strategyId: string; alreadySaved: boolean }>(
    `/api/v1/ai/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/strategies`,
    { method: "POST", body: { draftId } },
  );
}

/** The pair on the chart, so "this pair" and "here" mean what the user is looking at. */
export type TurnContext = { mode: "analysis"; symbol: string; exchange: string; from: "instrument" };

export type StreamEvent =
  | { type: "user_message"; message: StoredMessage }
  | { type: "status"; stage: "thinking" | "tool"; tool?: string }
  | { type: "tool_result"; tool: string; ok: boolean }
  | { type: "delta"; text: string }
  | { type: "block"; block: AiBlock }
  | { type: "assistant_message"; message: StoredMessage };

export async function streamMessage(
  conversationId: string,
  content: string,
  context: TurnContext,
  onEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/v1/ai/conversations/${encodeURIComponent(conversationId)}/messages`, {
    method: "POST",
    signal,
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ content, context }),
  });
  if (!res.ok) {
    let body: { error?: string; code?: string } = {};
    try {
      body = await res.json();
    } catch {
      // Not JSON.
    }
    throw new ApiError(res.status, body.error ?? res.statusText ?? "The assistant failed to reply.", body.code);
  }
  if (!res.body) throw new Error("Streaming is unavailable. Please try again.");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = done ? "" : (lines.pop() ?? "");
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) {
        eventName = "";
        continue;
      }
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
        continue;
      }
      if (!line.startsWith("data:")) continue;
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(line.slice(5));
      } catch {
        throw new Error("The reply could not be read. Please try again.");
      }
      const type = eventName || (data.type as string);
      if (type === "done") return;
      if (type === "error") throw new ApiError(500, (data.error as string) ?? "The assistant failed to reply.", data.code as string);
      onEvent({ ...data, type } as StreamEvent);
    }
    if (done) return;
  }
}

/** Plain-language problem for a failed turn. */
export function aiErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "DAILY_TURN_LIMIT" || err.code === "DAILY_TOKEN_LIMIT") return "You've reached today's AI limit. It resets at midnight UTC.";
    if (err.code === "AI_NOT_CONFIGURED") return "The AI assistant isn't set up on this server yet.";
    if (err.code === "CONVERSATION_BUSY") return "Still answering your last message. Wait for it to finish.";
  }
  return humanizeApiError(err);
}
