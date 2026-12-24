// How big each part of a model request is, for the logs. Sizes only: no user content leaves here.
import type { ChatMessage, ToolSpec } from '../application/ports';

export type ContextSizes = { system: number; messages: number; toolResults: number; tools: number; images: number };

export function contextSizes(messages: ChatMessage[], tools: ToolSpec[] = []): ContextSizes {
  const sizes: ContextSizes = { system: 0, messages: 0, toolResults: 0, tools: tools.length ? JSON.stringify(tools).length : 0, images: 0 };
  for (const m of messages) {
    const length = m.content?.length ?? 0;
    if (m.role === 'system') sizes.system += length;
    else if (m.role === 'tool') sizes.toolResults += length;
    else sizes.messages += length + (m.role === 'assistant' && m.toolCalls ? JSON.stringify(m.toolCalls).length : 0);
    if (m.role === 'user') sizes.images += m.images?.length ?? 0;
  }
  return sizes;
}
