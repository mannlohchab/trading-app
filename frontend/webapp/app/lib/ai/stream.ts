// Server-sent events from POST /api/v1/ai/conversations/:id/messages. Ported from app/src/lib/aiChat.ts.
export type AiEvent = {
  type: string;
  text?: string;
  error?: string;
  code?: string;
  stage?: string;
  tool?: string;
  message?: any;
  block?: any;
  callId?: string;
  arguments?: unknown;
  ok?: boolean;
  durationMs?: number;
};

/** A stream error carries the backend's error code so the UI can explain it. */
export class StreamError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
    this.name = "StreamError";
  }
}

/**
 * Reads an SSE body, calling `onEvent` per event until `done`. An `error` event throws; a body that ends
 * without `done` throws "interrupted".
 */
export async function consumeAiStream(stream: ReadableStream<Uint8Array>, onEvent: (event: AiEvent) => void): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;
  let eventName: string | undefined;

  const dispatch = (raw: string) => {
    const line = raw.trim();
    if (!line) {
      eventName = undefined;
      return;
    }
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
      return;
    }
    if (!line.startsWith("data:")) return;
    let event: AiEvent;
    try {
      event = JSON.parse(line.slice(5).trim());
    } catch {
      throw new StreamError("The AI response could not be read. Please try a new chat.");
    }
    if (!event || typeof event !== "object") return;
    // The SSE event name wins: `done` and `error` payloads carry no `type` of their own.
    if (eventName) event = { ...event, type: eventName };
    if (typeof event.type !== "string") return;
    if (event.type === "error") throw new StreamError(event.error || "AI request failed", event.code);
    if (event.type === "done") completed = true;
    onEvent(event);
  };

  try {
    while (!completed) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        dispatch(line);
        if (completed) break;
      }
      if (done) {
        if (buffer && !completed) dispatch(buffer);
        break;
      }
    }
    if (!completed) throw new StreamError("Response interrupted. Try again.");
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* the fetch may already be aborted */
    }
    reader.releaseLock();
  }
}
