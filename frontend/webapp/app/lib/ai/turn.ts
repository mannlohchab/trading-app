// The chat thread as plain data, and the pure reducer that folds streamed events into it.
import type { StoredMessage } from "./api";
import type { AiEvent } from "./stream";
import { applyStepEvent, settleSteps, stepsFromToolCalls, type ToolStep } from "./trace";

export type Block = { type: string; [key: string]: any };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  blocks: Block[];
  steps: ToolStep[];
  streaming?: boolean;
  interrupted?: boolean;
  error?: string;
}

export function fromStored(m: StoredMessage): ChatMessage {
  const blocks = Array.isArray(m.metadata?.blocks) ? (m.metadata.blocks as Block[]) : [];
  return {
    id: m.id,
    role: m.role === "USER" ? "user" : "assistant",
    content: m.content,
    blocks,
    steps: stepsFromToolCalls(m.metadata?.toolCalls, m.id) ?? [],
    interrupted: m.metadata?.interrupted === true,
  };
}

export const userMessage = (id: string, content: string): ChatMessage => ({ id, role: "user", content, blocks: [], steps: [] });
export const draftReply = (id: string): ChatMessage => ({ id, role: "assistant", content: "", blocks: [], steps: [], streaming: true });

/**
 * Applies one event of a turn. `userTempId` is the optimistic user bubble, `replyId` the streaming
 * reply; the server's saved messages replace both.
 */
export function applyTurnEvent(messages: ChatMessage[], userTempId: string, replyId: string, event: AiEvent): ChatMessage[] {
  const onReply = (fn: (m: ChatMessage) => ChatMessage) => messages.map((m) => (m.id === replyId ? fn(m) : m));
  switch (event.type) {
    case "user_message":
      return event.message ? messages.map((m) => (m.id === userTempId ? fromStored(event.message) : m)) : messages;
    case "delta":
      return typeof event.text === "string" ? onReply((m) => ({ ...m, content: m.content + event.text })) : messages;
    case "block":
      return event.block && typeof event.block.type === "string" ? onReply((m) => ({ ...m, blocks: [...m.blocks, event.block] })) : messages;
    case "status":
    case "tool_result":
      return onReply((m) => ({ ...m, steps: applyStepEvent(m.steps, event) }));
    case "assistant_message":
      return event.message ? messages.map((m) => (m.id === replyId ? { ...fromStored(event.message), steps: settleSteps(fromStored(event.message).steps, "done") ?? [] } : m)) : messages;
    default:
      return messages;
  }
}

/** The reply ended without an `assistant_message` (stopped or failed): nothing keeps spinning. */
export function settleReply(messages: ChatMessage[], replyId: string, error?: string): ChatMessage[] {
  return messages.flatMap((m) => {
    if (m.id !== replyId || !m.streaming) return [m];
    const empty = !m.content.trim() && m.blocks.length === 0;
    if (empty && !error) return [];
    return [{ ...m, streaming: false, steps: settleSteps(m.steps, "error") ?? [], ...(error && { error }) }];
  });
}

/** Blocks to draw: the saved ones, or while streaming the text so far followed by the cards received. */
export function displayBlocks(m: ChatMessage): Block[] {
  const hasText = m.blocks.some((b) => b.type === "markdown");
  const blocks = hasText || !m.content.trim() ? m.blocks : [{ type: "markdown", text: m.content }, ...m.blocks];
  return blocks.filter((b) => b.type !== "disclaimer");
}
