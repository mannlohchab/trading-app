// The terminal's AI assistant: a chat beside the chart. Replies stream from the backend assistant,
// which knows the pair on screen and uses real market data (prices, technical analysis, charts,
// strategy drafts and backtests). Its cards can switch the chart or draw levels on it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  aiErrorMessage,
  conversationMessages,
  createConversation,
  deleteConversation,
  fromStored,
  listConversations,
  saveStrategyDraft,
  streamMessage,
  type ChatMessage,
  type Conversation,
  type TurnContext,
} from "../../lib/api/ai";
import { ApiError } from "../../lib/api/client";
import { EXCHANGE } from "../../lib/api/market";
import { useTradingStore } from "../../lib/trading-store";
import type { Interval } from "../../lib/types";
import { addDrawings, levelDrawings } from "../chart/drawing-store";
import { intervalLabel } from "../chart/ChartToolbar";
import { AiBlocks, type BlockActions } from "./AiBlocks";
import { Markdown } from "./Markdown";

const CONVERSATION_KEY = "terminal.ai.conversation";
const INTERVALS: readonly string[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

const ACTIVITY: Record<string, string> = {
  get_app_guide: "Checking the app guide",
  search_symbols: "Looking up pairs",
  get_tickers: "Fetching live prices",
  get_top_movers: "Scanning the market",
  analyze_market: "Analyzing the chart",
  show_chart: "Drawing a chart",
  draft_strategy: "Drafting a strategy",
  run_backtest: "Running a backtest",
  research_web: "Researching the web",
  get_my_holdings: "Reading your holdings",
  remember: "Saving a note",
};

function Sparkle({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M12 2.5c.5 4.6 2.9 7 7.5 7.5-4.6.5-7 2.9-7.5 7.5-.5-4.6-2.9-7-7.5-7.5 4.6-.5 7-2.9 7.5-7.5Z" />
      <path d="M19 15.5c.2 1.8 1.2 2.8 3 3-1.8.2-2.8 1.2-3 3-.2-1.8-1.2-2.8-3-3 1.8-.2 2.8-1.2 3-3Z" opacity=".7" />
    </svg>
  );
}

function IconButton({ label, onClick, active, children }: { label: string; onClick: () => void; active?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`grid size-8 place-items-center rounded-md ${active ? "bg-ex-panel-2 text-ex-text" : "text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"}`}
    >
      {children}
    </button>
  );
}

function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

function History({
  currentId,
  onPick,
  onDeleted,
}: {
  currentId: string | null;
  onPick: (id: string) => void;
  onDeleted: (id: string) => void;
}) {
  const [items, setItems] = useState<Conversation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    listConversations().then(setItems, (err) => setError(aiErrorMessage(err)));
  }, []);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      <div className="px-2 pb-2 pt-1 text-label font-medium text-ex-muted">Recent chats</div>
      {error && <p className="px-2 text-label text-ex-down">{error}</p>}
      {!items && !error && <p className="px-2 text-label text-ex-muted">Loading…</p>}
      {items?.length === 0 && <p className="px-2 text-label text-ex-muted">No chats yet.</p>}
      {items?.map((c) => (
        <div
          key={c.id}
          className={`group flex items-center gap-2 rounded-md px-2 py-2 ${c.id === currentId ? "bg-ex-panel-2" : "hover:bg-ex-panel-2"}`}
        >
          <button type="button" onClick={() => onPick(c.id)} className="min-w-0 flex-1 text-left">
            <div className="truncate text-body text-ex-text">{c.title || "New conversation"}</div>
            <div className="text-micro text-ex-muted">{ago(c.updatedAt)}</div>
          </button>
          <button
            type="button"
            title="Delete chat"
            aria-label="Delete chat"
            onClick={async () => {
              await deleteConversation(c.id).catch(() => {});
              setItems((list) => list?.filter((x) => x.id !== c.id) ?? null);
              onDeleted(c.id);
            }}
            className="hidden size-7 place-items-center rounded text-ex-muted hover:text-ex-down group-hover:grid"
          >
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}

function Message({ m, actions }: { m: ChatMessage; actions: BlockActions }) {
  if (m.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-[#2962ff] px-3.5 py-2 text-white">{m.content}</div>
      </div>
    );
  }
  const hasMarkdownBlock = m.blocks.some((b) => b.type === "markdown");
  const empty = !m.content && !m.blocks.length;
  return (
    <div className="flex gap-2.5">
      <div className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-[#2962ff]/15 text-[#5b8cff]">
        <Sparkle className="size-3.5" />
      </div>
      <div className="min-w-0 flex-1 space-y-2.5 text-ex-text">
        {!hasMarkdownBlock && m.content && <Markdown text={m.content} />}
        <AiBlocks blocks={m.blocks} actions={actions} />
        {!m.final && !m.error && (
          <div className="flex items-center gap-2 text-label text-ex-muted">
            <span className="flex gap-1">
              {[0, 1, 2].map((i) => (
                <span key={i} className="size-1.5 animate-pulse rounded-full bg-ex-muted" style={{ animationDelay: `${i * 150}ms` }} />
              ))}
            </span>
            {m.activity ?? (empty ? "Thinking" : "Writing")}…
          </div>
        )}
        {m.error && <p className="rounded-md border border-ex-down/40 bg-ex-down/10 px-3 py-2 text-label text-ex-down">{m.error}</p>}
      </div>
    </div>
  );
}

export function AiPanel({ onClose }: { onClose: () => void }) {
  const { symbol, setSymbol, interval, setInterval, markets } = useTradingStore();
  const [conversationId, setConversationId] = useState<string | null>(() =>
    typeof window === "undefined" ? null : window.localStorage.getItem(CONVERSATION_KEY),
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const rememberConversation = useCallback((id: string | null) => {
    setConversationId(id);
    if (id) window.localStorage.setItem(CONVERSATION_KEY, id);
    else window.localStorage.removeItem(CONVERSATION_KEY);
  }, []);

  // Load the open conversation (skipped while a reply streams into it).
  const skipLoadRef = useRef(false);
  useEffect(() => {
    if (skipLoadRef.current) {
      skipLoadRef.current = false;
      return;
    }
    if (!conversationId) {
      setMessages([]);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    conversationMessages(conversationId, abort.signal)
      .then((list) => {
        setMessages(list);
        stickRef.current = true;
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        if (err instanceof ApiError && err.status === 404) rememberConversation(null);
        else setMessages([]);
      })
      .finally(() => !abort.signal.aborted && setLoading(false));
    return () => abort.abort();
  }, [conversationId, rememberConversation]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Follow the reply as it streams, unless the user scrolled up to read.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(t);
  }, [notice]);

  const context = useMemo<TurnContext>(() => ({ mode: "analysis", symbol, exchange: EXCHANGE, from: "instrument" }), [symbol]);

  const patchLast = (patch: (m: ChatMessage) => ChatMessage) =>
    setMessages((list) => {
      const last = list.at(-1);
      return last && last.role === "assistant" && !last.final ? [...list.slice(0, -1), patch(last)] : list;
    });

  const send = useCallback(
    async (text: string) => {
      const content = text.trim();
      if (!content || busy) return;
      setInput("");
      setShowHistory(false);
      setBusy(true);
      stickRef.current = true;
      const stamp = Date.now();
      setMessages((list) => [
        ...list,
        { id: `local-${stamp}`, role: "user", content, blocks: [], final: true },
        { id: `pending-${stamp}`, role: "assistant", content: "", blocks: [], final: false },
      ]);
      const abort = new AbortController();
      abortRef.current = abort;
      try {
        let id = conversationId;
        if (!id) {
          id = (await createConversation()).id;
          skipLoadRef.current = true;
          rememberConversation(id);
        }
        await streamMessage(
          id,
          content,
          context,
          (event) => {
            switch (event.type) {
              case "status":
                patchLast((m) => ({
                  ...m,
                  activity: event.stage === "tool" ? (ACTIVITY[event.tool ?? ""] ?? "Working") : undefined,
                }));
                break;
              case "delta":
                patchLast((m) => ({ ...m, content: m.content + event.text, activity: undefined }));
                break;
              case "block":
                patchLast((m) => ({ ...m, blocks: [...m.blocks, event.block] }));
                break;
              case "assistant_message":
                patchLast(() => fromStored(event.message));
                break;
            }
          },
          abort.signal,
        );
        // A stream that ended without a saved reply (e.g. the connection dropped).
        patchLast((m) => ({ ...m, final: true }));
      } catch (err) {
        if (abort.signal.aborted) patchLast((m) => ({ ...m, final: true, content: m.content || "Stopped." }));
        else patchLast((m) => ({ ...m, final: true, error: aiErrorMessage(err) }));
      } finally {
        abortRef.current = null;
        setBusy(false);
        inputRef.current?.focus();
      }
    },
    [busy, conversationId, context, rememberConversation],
  );

  const actionsFor = useCallback(
    (messageId: string): BlockActions => ({
      openPair: (pair, timeframe) => {
        const upper = pair.toUpperCase();
        if (markets.length && !markets.some((m) => m.market === upper)) {
          setNotice(`${upper} isn't listed in the terminal.`);
          return;
        }
        setSymbol(upper);
        if (timeframe && INTERVALS.includes(timeframe)) setInterval(timeframe as Interval);
      },
      drawLevels: (pair, levels) => {
        const upper = pair.toUpperCase();
        const drawings = levelDrawings(levels);
        addDrawings(upper, drawings);
        if (upper !== symbol) setSymbol(upper);
        setNotice(`Drew ${drawings.length} level${drawings.length === 1 ? "" : "s"} on ${upper}. Select a line to move or delete it.`);
      },
      ask: (prompt) => void send(prompt),
      saveDraft: async (draftId) => {
        if (!conversationId) return "Save failed: this chat isn't saved yet.";
        try {
          await saveStrategyDraft(conversationId, messageId, draftId);
          return null;
        } catch (err) {
          return aiErrorMessage(err);
        }
      },
    }),
    [markets, setSymbol, setInterval, symbol, send, conversationId],
  );

  const suggestions = [
    `Analyze ${symbol} on the ${intervalLabel(interval)} chart`,
    `Where are the key support and resistance levels for ${symbol}?`,
    "What are the biggest gainers today?",
    `Draft an EMA crossover strategy for ${symbol} and backtest it`,
  ];

  return (
    <aside className="flex w-[380px] shrink-0 flex-col border-l border-ex-border bg-ex-panel" aria-label="AI assistant">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-ex-border pl-4 pr-2">
        <Sparkle className="size-4 text-[#5b8cff]" />
        <span className="font-semibold text-ex-text">AI Assistant</span>
        <span className="ml-1 truncate rounded-full bg-ex-panel-2 px-2 py-0.5 font-mono text-micro text-ex-muted" title="The assistant knows which pair is on your chart">
          {symbol}
        </span>
        <div className="ml-auto flex items-center">
          <IconButton label="Chat history" active={showHistory} onClick={() => setShowHistory((v) => !v)}>
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M3 12a9 9 0 1 0 3-6.7M3 4v4h4M12 7v5l3 2" />
            </svg>
          </IconButton>
          <IconButton
            label="New chat"
            onClick={() => {
              abortRef.current?.abort();
              rememberConversation(null);
              setMessages([]);
              setShowHistory(false);
              inputRef.current?.focus();
            }}
          >
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </IconButton>
          <IconButton label="Close assistant" onClick={onClose}>
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </IconButton>
        </div>
      </header>

      {showHistory ? (
        <History
          currentId={conversationId}
          onPick={(id) => {
            if (busy) abortRef.current?.abort();
            setShowHistory(false);
            if (id !== conversationId) rememberConversation(id);
          }}
          onDeleted={(id) => id === conversationId && rememberConversation(null)}
        />
      ) : (
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
          className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4"
        >
          {loading && <p className="text-label text-ex-muted">Loading chat…</p>}
          {!loading && messages.length === 0 && (
            <div className="flex h-full flex-col justify-end gap-4 pb-1">
              <div>
                <div className="mb-3 grid size-10 place-items-center rounded-xl bg-[#2962ff]/15 text-[#5b8cff]">
                  <Sparkle className="size-5" />
                </div>
                <p className="text-control font-semibold text-ex-text">Ask about the markets</p>
                <p className="mt-1 text-ex-muted">
                  Live prices, technical analysis, charts, strategy ideas and backtests. It knows you're looking at {symbol}.
                </p>
              </div>
              <div className="space-y-1.5">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void send(s)}
                    className="block w-full rounded-lg border border-ex-border px-3 py-2 text-left text-ex-text hover:border-ex-border-strong hover:bg-ex-panel-2"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m) => (
            <Message key={m.id} m={m} actions={actionsFor(m.id)} />
          ))}
        </div>
      )}

      {notice && <div className="mx-3 mb-2 rounded-md bg-ex-panel-2 px-3 py-2 text-label text-ex-text">{notice}</div>}

      <form
        className="shrink-0 border-t border-ex-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <div className="flex items-end gap-2 rounded-xl border border-ex-border-strong bg-ex-bg px-3 py-2 focus-within:border-[#2962ff]">
          <textarea
            ref={inputRef}
            value={input}
            rows={1}
            maxLength={4000}
            placeholder={`Ask about ${symbol} or any market…`}
            onChange={(e) => {
              setInput(e.target.value);
              const el = e.target;
              el.style.height = "auto";
              el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(input);
              }
            }}
            className="max-h-[140px] min-h-[22px] flex-1 resize-none bg-transparent py-0.5 text-ex-text outline-none placeholder:text-ex-muted"
          />
          {busy ? (
            <button
              type="button"
              title="Stop"
              aria-label="Stop"
              onClick={() => abortRef.current?.abort()}
              className="grid size-8 shrink-0 place-items-center rounded-lg bg-ex-panel-2 text-ex-text hover:bg-ex-border-strong"
            >
              <span className="size-2.5 rounded-sm bg-current" />
            </button>
          ) : (
            <button
              type="submit"
              title="Send"
              aria-label="Send"
              disabled={!input.trim()}
              className="grid size-8 shrink-0 place-items-center rounded-lg bg-[#2962ff] text-white hover:bg-[#1e53e5] disabled:bg-ex-panel-2 disabled:text-ex-muted"
            >
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 19V5M5 12l7-7 7 7" />
              </svg>
            </button>
          )}
        </div>
        <p className="mt-1.5 px-1 text-micro text-ex-muted">Educational information, not investment advice.</p>
      </form>
    </aside>
  );
}
