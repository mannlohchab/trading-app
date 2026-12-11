// One conversation's thread: loads saved messages, sends a message and folds the streamed reply in.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, humanizeApiError } from "../api/client";
import { describeAiError, listMessages, streamMessage, type TurnContext } from "./api";
import { useChats } from "./conversations";
import { applyTurnEvent, draftReply, fromStored, settleReply, userMessage, type ChatMessage } from "./turn";

export interface Outgoing {
  text: string;
  context: TurnContext;
  model?: string;
}

export function useChat(conversationId: string, opts: { skipLoad: boolean }) {
  const chats = useChats();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(!opts.skipLoad);
  const [loadError, setLoadError] = useState<{ message: string; notFound: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const counter = useRef(0);

  // A different conversation: stop any reply still streaming into the old one and load the new one.
  useEffect(() => {
    active.current?.abort();
    setMessages([]);
    setLoadError(null);
    if (opts.skipLoad) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    listMessages(conversationId)
      .then((list) => alive && setMessages(list.filter((m) => m.role !== "SYSTEM").map(fromStored)))
      .catch((err) => alive && setLoadError({ message: humanizeApiError(err), notFound: err instanceof ApiError && err.status === 404 }))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  useEffect(() => () => active.current?.abort(), []);

  const send = useCallback(
    async ({ text, context, model }: Outgoing) => {
      if (active.current || !text.trim()) return;
      const ctl = new AbortController();
      active.current = ctl;
      const n = ++counter.current;
      const userId = `local-u-${n}`;
      const replyId = `local-r-${n}`;
      setBusy(true);
      setMessages((m) => [...m, userMessage(userId, text.trim()), draftReply(replyId)]);
      chats.setStreamingId(conversationId);
      try {
        await streamMessage(conversationId, { content: text.trim(), model, context }, (ev) => setMessages((m) => applyTurnEvent(m, userId, replyId, ev)), ctl.signal);
        setMessages((m) => settleReply(m, replyId));
      } catch (err) {
        // Stopping keeps what was written so far; any other failure says why.
        setMessages((m) => settleReply(m, replyId, ctl.signal.aborted ? undefined : describeAiError(err)));
      } finally {
        if (active.current === ctl) active.current = null;
        setBusy(false);
        chats.setStreamingId(null);
        void chats.refresh();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversationId, chats.setStreamingId, chats.refresh],
  );

  const stop = useCallback(() => active.current?.abort(), []);
  return { messages, loading, loadError, busy, send, stop };
}
