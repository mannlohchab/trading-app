// The AI assistant on elysia-backend (`/api/v1/ai`): conversations, and replies streamed as
// server-sent events (`user_message`, `status`, `tool_result`, `delta`, `block`,
// `assistant_message`, then `done` or `error`). Block shapes mirror
// elysia-backend/src/modules/ai/domain/blocks.ts; cards are built from tool results, not model text.
import type { IndicatorReading } from "../terminal-bridge/readings";
import { shrinkImage } from "../image-shrink";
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

/** App pages the assistant can open. */
export type AppPage = "home" | "market" | "chart" | "backtest" | "portfolio" | "news" | "calendar" | "community";

/** A drawing the assistant asks the chart to make. Colours are semantic; the app maps them to its theme. */
/** What an AI drawing marks, so it can be erased by kind later ("remove the trendline"). */
export type MarkTag = "support_resistance" | "trendline" | "level" | "note" | "range" | "fib" | "position" | "drawing";

export type ChartCommandDrawing = {
  /** Any of the chart's drawing tools except the freehand ones. */
  kind: "trend" | "ray" | "extended" | "arrow" | "hline" | "hray" | "vline" | "fib" | "channel" | "rect" | "long" | "short" | "text" | "callout" | "measure";
  points: { time: number; price: number }[];
  color: "support" | "resistance" | "neutral" | "accent";
  text?: string;
  tag?: MarkTag;
};

/** Changes the assistant made to the user's live chart (applied as the reply streams, with undo). */
export type ChartCommandData = {
  exchange: string;
  symbol: string;
  timeframe?: string;
  chartType?: string;
  indicators?: { add?: { id: string; params?: number[] }[]; remove?: string[]; only?: boolean };
  /** Erased before new drawings: the AI's own (optionally only some kinds of mark), or all of them. */
  removeDrawings?: { scope: "ai" | "all"; marks?: MarkTag[] };
  drawings?: ChartCommandDrawing[];
  /** The user asked to open the chart: the app takes them to the Chart page. Otherwise it stays in the chat. */
  open?: boolean;
  /** Active tracking: the range the app now watches on this pair and timeframe (track_range). */
  tracking?: { low: number; high: number; lastClose: number };
  summary: string[];
};

/** Changes the assistant made to the trading terminal around the chart (control_terminal and the paper-order tools). */
export type TerminalCommandData = {
  panels?: {
    orderTicket?: boolean;
    tool?: "watchlist" | "order_book" | "alerts" | "flow_radar" | "objects" | "journal" | "community" | null;
    blotter?: "positions" | "open_orders" | "stop_orders" | "fills" | "order_history" | "screener" | null;
  };
  alerts?: { add?: { symbol: string; condition: "above" | "below"; price: number }[]; remove?: { symbol: string; price?: number }[] };
  watchlist?: { add?: string[]; remove?: string[] };
  layout?: { grid?: string; charts?: { symbol: string; timeframe?: string }[]; save?: string; apply?: string };
  theme?: "dark" | "light";
  /** The paper account changed on the server: reload it. */
  refreshAccount?: boolean;
  /** Take the user to the Chart page when they are elsewhere. */
  open?: boolean;
  summary: string[];
};

export type NavigateData = {
  page: AppPage;
  symbol?: string;
  exchange?: string;
  timeframe?: string;
  reason?: string;
  backtestId?: string;
  /** Replay the backtest on its page: from a moment (ISO time) or a trade, playing or paused. */
  replay?: { at?: string; trade?: number; play?: boolean; speed?: number };
};

/** The full testing analysis of a saved backtest (the Backtest page shows the complete report). */
export type BacktestAnalysisData = {
  backtestId: string;
  title: string;
  market: { exchange?: string; symbol?: string; timeframe?: string };
  range?: { start: number; end: number };
  score: number;
  verdict: "robust" | "promising" | "fragile" | "unprofitable" | "insufficient_data";
  headline: string;
  stats: Record<string, number | null>;
  checks: { label: string; status: "pass" | "warn" | "fail" }[];
};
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
  | {
      type: "research_run";
      data: {
        kind: string;
        id: string;
        status: string;
        title: string;
        message?: string;
        market?: { exchange?: string; symbol?: string; timeframe?: string };
        summary?: Record<string, unknown>;
      };
    }
  | { type: "backtest_analysis"; data: BacktestAnalysisData }
  | { type: "actions"; items: SuggestedAction[] }
  | { type: "chart_command"; data: ChartCommandData }
  | { type: "terminal_command"; data: TerminalCommandData }
  | { type: "navigate"; data: NavigateData }
  | { type: "lesson"; data: { id: string; kind: LessonKind; title: string; action: "learned" | "updated" | "forgotten" | "used" } }
  | { type: "disclaimer"; text: string };

const BLOCK_TYPES = new Set([
  "markdown", "ticker", "market_analysis", "market_list", "chart", "strategy_draft",
  "backtest_result", "research_run", "backtest_analysis", "actions", "chart_command", "terminal_command", "navigate", "lesson", "disclaimer",
]);

export function asBlocks(value: unknown): AiBlock[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (b): b is AiBlock => !!b && typeof b === "object" && BLOCK_TYPES.has((b as { type?: string }).type ?? ""),
  );
}

/** `page`: the app page whose chat it is; null for chats from before each page had its own. */
export type Conversation = { id: string; title: string | null; page?: AppPage | null; updatedAt: string };

type StoredMessage = {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  metadata?: { blocks?: unknown; attachments?: AttachmentRef[] };
};

/** A file sent with a question (elysia-backend domain/attachments AttachmentRef). */
export type AttachmentRef = { id: string; fileName: string; kind: "image" | "document"; contentType: string; pages?: number | null };

export type ChatMessage = {
  id: string;
  /** React key that survives the streamed reply being swapped for the saved one (whose id differs). */
  key?: string;
  role: "user" | "assistant";
  content: string;
  /** Final blocks (answer text included) once the reply is saved; data cards while it streams. */
  blocks: AiBlock[];
  final: boolean;
  error?: string;
  /** What the assistant is doing while it streams. */
  activity?: string;
  /** Files sent with a user's question. */
  attachments?: AttachmentRef[];
};

export const fromStored = (m: StoredMessage): ChatMessage => ({
  id: m.id,
  role: m.role === "USER" ? "user" : "assistant",
  content: m.content,
  blocks: m.role === "ASSISTANT" ? asBlocks(m.metadata?.blocks) : [],
  final: true,
  ...(m.role === "USER" && m.metadata?.attachments?.length ? { attachments: m.metadata.attachments } : {}),
});

/** Kinds of file the assistant takes (the server checks the bytes again). */
export const ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/webp,application/pdf,.pdf,text/plain,.txt,text/csv,.csv,.tsv,text/markdown,.md";
export const ATTACHMENTS_PER_MESSAGE = 5;
const PICTURE_MAX_SIDE = 2048;
const PDF_MAX_BYTES = 50_000_000;
const TEXT_MAX_BYTES = 1_000_000;

/** A file's address; the session cookie lets <img> and links load it. */
export const attachmentUrl = (id: string) => `/api/v1/ai/attachments/${encodeURIComponent(id)}`;

const readAsDataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("That file couldn't be read."));
    reader.readAsDataURL(file);
  });

/**
 * Stores a file for the assistant and returns it; send its id with the next message. Pictures are
 * shrunk first (charts stay readable); PDFs and text files go as they are.
 */
export async function uploadAttachment(file: File, signal?: AbortSignal): Promise<AttachmentRef> {
  const picture = /^image\/(png|jpeg|webp|gif|bmp)$/.test(file.type);
  // Checked here too, so nobody waits for a long upload that the server then refuses.
  const pdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (pdf && file.size > PDF_MAX_BYTES) throw new Error("PDFs must be under 50 MB.");
  if (!picture && !pdf && file.size > TEXT_MAX_BYTES) throw new Error("Text files must be under 1 MB.");
  const data = picture ? await shrinkImage(file, PICTURE_MAX_SIDE) : await readAsDataUrl(file);
  // A shrunk picture is WebP or JPEG now: its name says so, so it opens right when downloaded.
  const name = picture ? file.name.replace(/\.[a-z0-9]+$/i, "") + (data.startsWith("data:image/webp") ? ".webp" : ".jpg") : file.name;
  return apiFetch<AttachmentRef>("/api/v1/ai/attachments", { method: "POST", body: { name, data }, signal });
}

/** One page's chats, newest first (the AI home's also include chats from before pages had their own). */
export async function listConversations(page: AppPage): Promise<Conversation[]> {
  const { conversations } = await apiFetch<{ conversations: Conversation[] }>(`/api/v1/ai/conversations?limit=30&page=${encodeURIComponent(page)}`);
  return conversations;
}

/** Every chat, newest first, a page at a time (`before` = the last one's updatedAt). */
export async function listAllConversations(options: { before?: string; limit?: number } = {}): Promise<{ conversations: Conversation[]; nextBefore: string | null }> {
  const params = new URLSearchParams({ limit: String(options.limit ?? 40) });
  if (options.before) params.set("before", options.before);
  return apiFetch(`/api/v1/ai/conversations?${params}`);
}

export function renameConversation(id: string, title: string): Promise<Conversation> {
  return apiFetch<Conversation>(`/api/v1/ai/conversations/${encodeURIComponent(id)}`, { method: "PATCH", body: { title } });
}

export function createConversation(page: AppPage): Promise<Conversation> {
  return apiFetch<Conversation>("/api/v1/ai/conversations", { method: "POST", body: { page } });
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

/** The pair on the chart and the page the user is on, so "this pair" and "here" mean what they see. */
export type TurnContext = {
  /** The paper account selected in the app: orders the assistant places go to it. */
  paperAccountId?: string;
  mode: "analysis" | "chat" | "portfolio";
  symbol: string;
  exchange: string;
  from: "ai" | "markets" | "instrument" | "portfolio_holdings" | "news" | "calendar" | "community" | "backtests";
  /** The saved backtest open on the Backtest page. */
  backtestId?: string;
  /** The replay of that backtest, when it is on screen: the moment it is at and the account then. */
  backtestReplay?: {
    at: string;
    bar: number;
    bars: number;
    playing: boolean;
    price: number;
    equity: number;
    returnPercent: number;
    closedTrades: number;
    wins: number;
    position?: "LONG" | "SHORT";
    entryPrice?: number;
    unrealized?: number;
  };
  /** The calendar item the user clicked on the Calendar page: "this event" means it. */
  calendarItem?:
    | { kind: "economic"; event: string; currency: string; impact?: "low" | "medium" | "high" | "holiday"; time: string; allDay: boolean; actual?: string; forecast?: string; previous?: string }
    | { kind: "earnings"; symbol: string; name?: string; reportDate: string; fiscalEnd?: string; epsEstimate?: number; currency?: string };
  /** The news headline the user picked (News page or the Calendar's day news): "this article" means it. */
  article?: { title: string; summary?: string; publisher: string; publishedAt: string; assets?: string[]; url?: string };
  /** The chart on screen (Chart page): timeframe, style, indicators with periods, drawing counts. */
  timeframe?: string;
  chart?: {
    style?: string;
    indicators?: string[];
    drawings?: number;
    aiDrawings?: number;
    /** The time zone the chart's time axis shows, for the times in `readings`. */
    timeZone?: string;
    /** Each indicator's values as the chart computed them: lines, session boxes, profile levels, signals. */
    readings?: IndicatorReading[];
  };
  /** The trading terminal as it is now: panels, charts, alerts, watchlist, layouts, drawings and the paper account. */
  terminal?: {
    price?: number;
    panels?: string[];
    charts?: string[];
    alerts?: { symbol: string; condition: "above" | "below"; price: number; active: boolean }[];
    watchlist?: string[];
    layouts?: string[];
    drawings?: { tool: string; prices: number[]; text?: string; byAi?: boolean }[];
    account?: {
      equity: number;
      available: number;
      positions: { symbol: string; quantity: number; entry: number; unrealized?: number }[];
      orders: { symbol: string; side: "buy" | "sell"; type: "market" | "limit" | "stop"; price?: number; quantity: number }[];
    };
  };
  /** Active tracking is on for the chart; the range being watched once one is set. */
  tracking?: { low?: number; high?: number };
};

export type StreamEvent =
  | { type: "user_message"; message: StoredMessage }
  | { type: "status"; stage: "thinking" | "tool"; tool?: string }
  | { type: "tool_result"; tool: string; ok: boolean }
  | { type: "delta"; text: string }
  | { type: "block"; block: AiBlock }
  | { type: "assistant_message"; message: StoredMessage };

/** Ways to have an answer redone (the buttons under the last reply). */
export type Rework = "shorter" | "detailed" | "simpler";

/**
 * How a turn relates to the chat so far. `replaceFrom`: one of the user's questions; the turn answers
 * again from there and, once its reply is saved, that question and everything after it are gone.
 */
export type AiMode = "fast" | "normal" | "lite";
/** Today's tokens in one mode; `limit` is null when the mode has none. */
export type ModeUsage = { id: AiMode; used: number; limit: number | null; allowed: boolean };
export type AiUsage = { modes: ModeUsage[]; defaultMode: AiMode | null; resetAt: string };

export function getAiUsage(): Promise<AiUsage> {
  return apiFetch<AiUsage>("/api/v1/ai/usage");
}

export type TurnOptions = {
  mode?: AiMode;
  replaceFrom?: string;
  rework?: Rework;
  /** A picture of the chart on screen (data: URL). */
  chartImage?: string;
  /** Ids of files uploaded with uploadAttachment. */
  attachments?: string[];
};

export async function streamMessage(
  conversationId: string,
  content: string,
  context: TurnContext,
  onEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
  options: TurnOptions = {},
): Promise<void> {
  const res = await fetch(`/api/v1/ai/conversations/${encodeURIComponent(conversationId)}/messages`, {
    method: "POST",
    signal,
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ content, context, ...options }),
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
    // The server always ends with `done` or `error`: anything else is a dropped connection.
    if (done) throw new Error(DROPPED);
  }
}

/** Shown when the reply stream stopped before the answer was complete. */
export const DROPPED = "The connection dropped before the answer came. Try again.";

/** How the assistant answers this user, in every chat (Customize AI). */
export type AiPreferences = {
  responseStyle: "CONCISE" | "BALANCED" | "DETAILED";
  explanationLevel: "BEGINNER" | "INTERMEDIATE" | "ADVANCED";
  language: string | null;
  customInstructions: string | null;
  /** The assistant is the student: it learns the user's method and asks about the gaps. */
  studentMode: boolean;
};
export const CUSTOM_INSTRUCTIONS_MAX = 1500;

export async function getAiPreferences(): Promise<AiPreferences> {
  return (await apiFetch<{ ai: AiPreferences }>("/api/v1/me/preferences")).ai;
}

export async function saveAiPreferences(ai: Partial<Omit<AiPreferences, "language">>): Promise<AiPreferences> {
  return (await apiFetch<{ ai: AiPreferences }>("/api/v1/me/preferences", { method: "PATCH", body: { ai } })).ai;
}

/**
 * What the user taught the assistant (Customize AI → What I've learned): their strategies,
 * corrections, answer style and terms. The assistant follows every lesson in every chat.
 */
export type LessonKind = "STRATEGY" | "CORRECTION" | "STYLE" | "TERM";
export type Lesson = { id: string; kind: LessonKind; title: string; content: string; source: "AI" | "USER"; createdAt: string; updatedAt: string };
export type LessonInput = Pick<Lesson, "kind" | "title" | "content">;
export const LESSON_LIMITS = { titleMax: 80, contentMax: 1200 } as const;
export const LESSON_KIND_LABEL: Record<LessonKind, string> = {
  STRATEGY: "Strategy",
  CORRECTION: "Correction",
  STYLE: "Style",
  TERM: "Term",
};

export async function listLessons(): Promise<Lesson[]> {
  return (await apiFetch<{ lessons: Lesson[] }>("/api/v1/ai/lessons")).lessons;
}

export function createLesson(lesson: LessonInput): Promise<Lesson> {
  return apiFetch<Lesson>("/api/v1/ai/lessons", { method: "POST", body: lesson });
}

export function updateLesson(id: string, lesson: LessonInput): Promise<Lesson> {
  return apiFetch<Lesson>(`/api/v1/ai/lessons/${encodeURIComponent(id)}`, { method: "PATCH", body: lesson });
}

export function deleteLesson(id: string): Promise<void> {
  return apiFetch(`/api/v1/ai/lessons/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/**
 * Short facts the AI picked up from the user's chats: goals, markets, risk limits, how they like
 * answers. Stored by the AI's remember tool; the user can read and delete them here.
 */
export type Memory = { id: string; content: string; createdAt: string };

export async function listMemories(): Promise<Memory[]> {
  return (await apiFetch<{ memories: Memory[] }>("/api/v1/ai/memories")).memories;
}

export function deleteMemory(id: string): Promise<void> {
  return apiFetch(`/api/v1/ai/memories/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function deleteAllMemories(): Promise<void> {
  return apiFetch("/api/v1/ai/memories", { method: "DELETE" });
}

/** Status of an insight the app noticed in the user's replay practice trades. */
export type InsightStatus = "NEW" | "CONFIRMED" | "DISMISSED";

/** Evidence numbers behind an insight (win rates are 0–1, avgR can be null). */
export type InsightEvidence = {
  trades: number;
  sample: number;
  winRate?: number;
  baselineWinRate?: number;
  avgR?: number | null;
  baselineAvgR?: number | null;
  net?: number;
  from: number;
  to: number;
};

/** A pattern the app noticed in the user's replay practice trades. */
export type Insight = {
  id: string;
  key: string;
  title: string;
  detail: string;
  status: InsightStatus;
  evidence: InsightEvidence;
  createdAt: string;
  updatedAt: string;
};

export type InsightList = {
  insights: Insight[];
  /** How many replay trades this user has. */
  trades: number;
  /** Minimum trades needed before patterns are shown. */
  minTrades: number;
};

export async function listInsights(): Promise<InsightList> {
  return apiFetch<InsightList>("/api/v1/ai/insights");
}

export async function refreshInsights(): Promise<InsightList> {
  return apiFetch<InsightList>("/api/v1/ai/insights/refresh", { method: "POST" });
}

export async function setInsightStatus(id: string, status: InsightStatus): Promise<Insight> {
  return (await apiFetch<{ insight: Insight }>(`/api/v1/ai/insights/${encodeURIComponent(id)}`, { method: "PATCH", body: { status } })).insight;
}

/** Plain-language problem for a failed turn. */
export function aiErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    // The server names the mode that ran out and what to switch to.
    if (err.code === "DAILY_TOKEN_LIMIT") return err.message;
    if (err.code === "AI_NOT_CONFIGURED") return "The AI assistant isn't set up on this server yet.";
    if (err.code === "CONVERSATION_BUSY") return "Still answering your last message. Wait for it to finish.";
  }
  return humanizeApiError(err);
}
