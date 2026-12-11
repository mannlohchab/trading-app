import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import type { Route } from "./+types/chat";
import { Composer } from "../components/ai/Composer";
import { Message } from "../components/ai/Message";
import type { AiMode, Instrument } from "../lib/ai/api";
import { useComposerSettings, useUsageBlock } from "../lib/ai/composer";
import { useChats } from "../lib/ai/conversations";
import { useChat, type Outgoing } from "../lib/ai/useChat";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Chat — TradingGurukul" }];
}

/** Handed over by the home page when it starts a conversation. */
export interface ChatHandoff {
  initial?: Outgoing & { mode: AiMode; instrument: Instrument | null };
}

export default function ChatPage() {
  const { id = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const chats = useChats();
  const handoff = (location.state as ChatHandoff | null)?.initial;
  const startedWith = useRef(handoff);
  const settings = useComposerSettings(handoff?.mode ?? "chat", handoff?.instrument ?? null);
  const { messages, loading, loadError, busy, send, stop } = useChat(id, { skipLoad: !!startedWith.current });
  const [draft, setDraft] = useState("");
  const usageBlock = useUsageBlock(messages.length && !busy ? messages.length : 0);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const title = chats.items.find((c) => c.id === id)?.title;

  // First message from the home page. Delayed a tick so React's dev double-mount cancels the first
  // attempt; the history entry is cleared so a reload does not send it again.
  useEffect(() => {
    const initial = startedWith.current;
    if (!initial) return;
    const t = setTimeout(() => {
      startedWith.current = undefined;
      navigate(location.pathname, { replace: true, state: null });
      void send({ text: initial.text, context: initial.context, model: initial.model });
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.title = `${title || "Chat"} — TradingGurukul`;
  }, [title]);

  // Keep the newest text in view unless the reader scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const submit = (text = draft) => {
    if (!text.trim() || busy) return;
    pinned.current = true;
    setDraft("");
    void send({ text, context: settings.context, model: settings.model });
  };

  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant")?.id;

  return (
    <div className="flex h-full flex-col">
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6">
          {loading && <p className="text-body text-ex-muted">Loading…</p>}
          {loadError && (
            <div role="alert" className="rounded-2xl border border-ex-border bg-ex-panel p-4 text-body">
              <p className="text-ex-down">{loadError.notFound ? "This chat does not exist or was deleted." : loadError.message}</p>
              <Link to="/" className="mt-2 inline-block text-ex-accent-soft underline">
                Start a new chat
              </Link>
            </div>
          )}
          {messages.map((m) => (
            <Message key={m.id} message={m} conversationId={id} showActions={m.id === lastAssistant && !busy} onAsk={(p) => submit(p)} />
          ))}
        </div>
      </div>
      <div className="shrink-0 px-4 pb-4 pt-2">
        <div className="mx-auto w-full max-w-3xl">
          <Composer settings={settings} value={draft} onChange={setDraft} onSend={() => submit()} onStop={stop} busy={busy} disabledReason={usageBlock} autoFocus />
          <p className="mt-2 text-center text-micro text-ex-muted">AI can make mistakes. Verify important decisions. Educational information only, not investment advice.</p>
        </div>
      </div>
    </div>
  );
}
