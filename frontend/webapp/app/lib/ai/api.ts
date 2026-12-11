// Typed calls to the assistant: /api/v1/ai. Same-origin; the session cookie rides along.
import { ApiError, apiFetch } from "../api/client";
import { consumeAiStream, StreamError, type AiEvent } from "./stream";

export type AiMode = "chat" | "analysis" | "portfolio";

export interface Conversation {
  id: string;
  title: string | null;
  status: "ACTIVE" | "ARCHIVED";
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  metadata: { blocks?: unknown[]; toolCalls?: unknown; interrupted?: boolean } & Record<string, unknown>;
  createdAt: string;
}

export interface AiModel {
  id: string;
  label: string;
  supportsTools: boolean;
}

export interface AiUsage {
  /** False once today's limit is used up. */
  allowed: boolean;
  resetAt: string;
}

export interface Instrument {
  key: string;
  exch: string;
  symbol: string;
  name: string;
}

export const searchInstruments = (q: string, signal?: AbortSignal) =>
  apiFetch<Instrument[]>(`/api/v1/terminal/instruments/search?${new URLSearchParams({ q, limit: "8" })}`, { signal });

export interface TurnContext {
  mode?: AiMode;
  symbol?: string;
  exchange?: string;
  from?: "ai";
}

const BASE = "/api/v1/ai";

export const listConversations = (before?: string, limit = 30) => {
  const q = new URLSearchParams({ limit: String(limit) });
  if (before) q.set("before", before);
  return apiFetch<{ conversations: Conversation[]; nextBefore: string | null }>(`${BASE}/conversations?${q}`);
};
export const createConversation = (title?: string) =>
  apiFetch<Conversation>(`${BASE}/conversations`, { method: "POST", body: title ? { title } : {} });
export const getConversation = (id: string) => apiFetch<Conversation>(`${BASE}/conversations/${id}`);
export const renameConversation = (id: string, title: string) =>
  apiFetch<Conversation>(`${BASE}/conversations/${id}`, { method: "PATCH", body: { title } });
export const deleteConversation = (id: string) => apiFetch<void>(`${BASE}/conversations/${id}`, { method: "DELETE" });
export const listMessages = (id: string) =>
  apiFetch<{ messages: StoredMessage[] }>(`${BASE}/conversations/${id}/messages?limit=100`).then((r) => r.messages);
export const listModels = () => apiFetch<{ models: AiModel[] }>(`${BASE}/models`).then((r) => r.models);
export const getUsage = () => apiFetch<AiUsage>(`${BASE}/usage`);
export const saveStrategyDraft = (conversationId: string, messageId: string, draftId: string) =>
  apiFetch<{ strategyId: string; alreadySaved: boolean }>(
    `${BASE}/conversations/${conversationId}/messages/${messageId}/strategies`,
    { method: "POST", body: { draftId } },
  );

/** Sends a message and streams the reply. Throws ApiError (HTTP failure) or StreamError (error event). */
export async function streamMessage(
  conversationId: string,
  body: { content: string; model?: string; context?: TurnContext },
  onEvent: (event: AiEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(`${BASE}/conversations/${encodeURIComponent(conversationId)}/messages`, {
    method: "POST",
    credentials: "include",
    signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ ...body, stream: true }),
  });
  if (!res.ok || !res.body) {
    let message = res.statusText || "Request failed";
    let code: string | undefined;
    try {
      const json = (await res.json()) as { error?: string; code?: string };
      message = json.error ?? message;
      code = json.code;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message, code);
  }
  await consumeAiStream(res.body, onEvent);
}

const CODE_MESSAGES: Record<string, string> = {
  DAILY_TURN_LIMIT: "You have used today's assistant messages. Try again tomorrow.",
  DAILY_TOKEN_LIMIT: "You have used today's assistant capacity. Try again tomorrow.",
  AI_RATE_LIMITED: "The assistant is busy. Wait a moment and try again.",
  CONVERSATION_BUSY: "This chat is still answering. Wait for it to finish.",
  AI_NOT_CONFIGURED: "The assistant is not set up on this server yet.",
  AI_TIMEOUT: "The assistant took too long. Try again.",
};

/** A readable message for a failed turn. */
export function describeAiError(err: unknown): string {
  const code = err instanceof ApiError || err instanceof StreamError ? err.code : undefined;
  if (code && CODE_MESSAGES[code]) return CODE_MESSAGES[code];
  if (err instanceof TypeError) return "Can't reach the server. Check your connection.";
  return err instanceof Error && err.message ? err.message : "The assistant failed to reply.";
}
