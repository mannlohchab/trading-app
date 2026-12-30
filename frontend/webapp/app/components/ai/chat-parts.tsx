// Pieces shared by the chat surfaces (AI home, floating bubble, the Chart and Backtest panels):
// message bubbles, the recent-chats list, the composer and the scrolling log. State comes from
// useAiChat, which shows the chat of the page the user is on.
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { aiErrorMessage, deleteConversation, listConversations, type ChatMessage, type Conversation, type Rework } from "../../lib/api/ai";
import { PAGE_LABEL, useAiActions, useAiChat } from "../../lib/ai-chat";
import { plainText } from "../../lib/plain-text";
import { trackingLine } from "../../lib/tracking";
import { ModeSwitch } from "./ModeSwitch";
import { MicButton } from "./MicButton";
import { AiBlocks, type BlockActions } from "./AiBlocks";
import { AttachButton, DraftChips, pastedFiles, SentAttachments, useDraftFiles } from "./attachments";
import { Markdown } from "./Markdown";
import { AiAvatar } from "../ui/AiAvatar";
import { BorderBeam } from "../ui/border-beam";
import { IconButton } from "../ui/IconButton";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { useResolvedTheme, useStyle } from "../../lib/theme";

export function Sparkle({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M12 2.5c.5 4.6 2.9 7 7.5 7.5-4.6.5-7 2.9-7.5 7.5-.5-4.6-2.9-7-7.5-7.5 4.6-.5 7-2.9 7.5-7.5Z" />
      <path d="M19 15.5c.2 1.8 1.2 2.8 3 3-1.8.2-2.8 1.2-3 3-.2-1.8-1.2-2.8-3-3 1.8-.2 2.8-1.2 3-3Z" opacity=".7" />
    </svg>
  );
}

function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

/** This page's recent chats; picking one opens it here. */
export function ChatHistory({ onPicked, className = "" }: { onPicked?: () => void; className?: string }) {
  const { page, conversationId, openConversation, forget } = useAiChat();
  const [items, setItems] = useState<Conversation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { toast } = useToast();
  useEffect(() => {
    setItems(null);
    setError(null);
    let live = true;
    listConversations(page).then(
      (list) => live && setItems(list),
      (err) => live && setError(aiErrorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, [page, conversationId]);
  return (
    <div className={`min-h-0 overflow-y-auto ${className}`}>
      <p className="px-2 pb-1.5 text-micro font-medium uppercase tracking-[0.06em] text-ex-muted">{PAGE_LABEL[page]} chats</p>
      {error && <p className="px-2 text-label text-ex-down">{error}</p>}
      {!items && !error && (
        <div className="space-y-3 px-2 pt-1" aria-label="Loading chats">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-1.5">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-2.5 w-14" />
            </div>
          ))}
        </div>
      )}
      {items?.length === 0 && <p className="px-2 text-label text-ex-muted">No {PAGE_LABEL[page]} chats yet.</p>}
      {items?.map((c) => (
        <div
          key={c.id}
          className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors ${c.id === conversationId ? "bg-ex-hover/70" : "hover:bg-ex-panel-2"}`}
        >
          <button
            type="button"
            onClick={() => {
              openConversation(c.id);
              onPicked?.();
            }}
            className="min-w-0 flex-1 text-left"
          >
            <div className="truncate text-body text-ex-text">{c.title || "New conversation"}</div>
            <div className="text-micro text-ex-muted">{ago(c.updatedAt)}</div>
          </button>
          <IconButton
            label={`Delete “${c.title || "New conversation"}”`}
            tone="danger"
            tooltip="left"
            onClick={async () => {
              try {
                await deleteConversation(c.id);
              } catch (err) {
                toast({ tone: "error", title: "Couldn't delete the chat", description: aiErrorMessage(err) });
                return;
              }
              setItems((list) => list?.filter((x) => x.id !== c.id) ?? null);
              forget(c.id);
            }}
            className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
          >
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
              <path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13" />
            </svg>
          </IconButton>
        </div>
      ))}
    </div>
  );
}

/**
 * One message. Memoised: while a reply streams only the last message changes, so earlier ones
 * (and their markdown) are not re-rendered for every token.
 */
const MessageRow = memo(function MessageRow({
  m,
  actionsFor,
  question,
  last,
  busy,
}: {
  m: ChatMessage;
  actionsFor: (id: string) => BlockActions;
  /** For a reply: the question it answers (Regenerate and Rework ask it again). */
  question?: ChatMessage;
  /** A reply: the newest message of the chat (only it can be redone). A question: the newest question. */
  last: boolean;
  busy: boolean;
}) {
  const actions = useMemo(() => actionsFor(m.id), [actionsFor, m.id]);
  return <ChatMessageView m={m} actions={actions} question={question} last={last} busy={busy} />;
});

/** A question or reply the server has saved (not one still on its way). */
const saved = (m: ChatMessage | undefined): m is ChatMessage => !!m && UUID.test(m.id);
/** A question whose turn ended with no answer: the server dropped it, so it is sent again as new. */
const unanswered = (m: ChatMessage | undefined): m is ChatMessage => !!m && m.role === "user" && m.id.startsWith("local-");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The text of a reply as the user reads it. */
function replyText(m: ChatMessage): string {
  const md = m.blocks.filter((b): b is Extract<typeof b, { type: "markdown" }> => b.type === "markdown").map((b) => b.text);
  return (md.length ? md.join("\n\n") : m.content).trim();
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Not a secure context, or no permission: the old way.
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

const ACT = "press inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-label text-ex-muted transition-colors hover:bg-fg/[0.06] hover:text-ex-text disabled:pointer-events-none disabled:opacity-40";

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const { toast } = useToast();
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <IconButton
      label={copied ? "Copied" : label}
      tooltip="bottom"
      onClick={async () => {
        if (await copyToClipboard(text)) setCopied(true);
        else toast({ tone: "error", title: "Couldn't copy", description: "Your browser blocked the clipboard. Select the text and copy it instead." });
      }}
    >
      {copied ? (
        <svg viewBox="0 0 24 24" className="size-4 text-ex-up" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m5 12.5 4.5 4.5L19 7.5" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden>
          <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
          <path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />
        </svg>
      )}
    </IconButton>
  );
}

const REWORKS: { id: Rework; label: string; hint: string }[] = [
  { id: "shorter", label: "Shorter", hint: "Answer again, shorter" },
  { id: "detailed", label: "More detail", hint: "Answer again, in more detail" },
  { id: "simpler", label: "Simpler", hint: "Answer again, in simpler words" },
];

/** Under a reply: copy it; under the newest one also regenerate it or have it redone a way. */
function ReplyActions({ m, question, last, busy }: { m: ChatMessage; question?: ChatMessage; last: boolean; busy: boolean }) {
  const { resend } = useAiActions();
  const text = replyText(m);
  const retry = last && unanswered(question) && !busy;
  const redo = last && saved(question) && !busy;
  if (!text && !redo && !retry) return null;
  return (
    <div className={`-ml-1.5 flex flex-wrap items-center gap-0.5 ${last ? "" : "opacity-0 transition-opacity focus-within:opacity-100 group-hover/msg:opacity-100 pointer-coarse:opacity-100"}`}>
      {text && <CopyButton text={plainText(text)} label="Copy answer" />}
      {retry && (
        <button type="button" className={ACT} onClick={() => void resend(question.id, question.content)}>
          Try again
        </button>
      )}
      {redo && (
        <>
          <IconButton label="Regenerate answer" tooltip="bottom" onClick={() => void resend(question.id, question.content)}>
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" />
            </svg>
          </IconButton>
          <span aria-hidden className="mx-1 h-4 w-px bg-ex-border" />
          {REWORKS.map((r) => (
            <button key={r.id} type="button" title={r.hint} className={ACT} onClick={() => void resend(question.id, question.content, r.id)}>
              {r.label}
            </button>
          ))}
        </>
      )}
    </div>
  );
}

/** A question being edited in place: Enter sends it, which replaces it and the answers after it. */
function EditQuestion({ m, onDone, last }: { m: ChatMessage; onDone: () => void; last: boolean }) {
  const { resend } = useAiActions();
  const [text, setText] = useState(m.content);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, []);
  const changed = text.trim() && text.trim() !== m.content.trim();
  const submit = () => {
    if (!changed) return;
    void resend(m.id, text);
    onDone();
  };
  return (
    <div className="msg-in-right flex justify-end">
      <div className="w-full max-w-[92%] rounded-[18px] bg-ex-panel-2 p-2 shadow-[inset_0_0_0_1px_rgba(44,47,54,0.52)] light:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.1)]">
        <textarea
          ref={ref}
          value={text}
          rows={1}
          maxLength={4000}
          aria-label="Edit your question"
          onChange={(e) => {
            setText(e.target.value);
            e.target.style.height = "auto";
            e.target.style.height = `${Math.min(e.target.scrollHeight, 240)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onDone();
            } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          className="w-full resize-none bg-transparent px-2 pt-1 text-ex-text outline-none focus-visible:outline-none"
        />
        <div className="mt-1 flex items-center gap-2 px-1">
          <span className="min-w-0 flex-1 text-micro text-ex-muted">{last ? "Sending gets a new answer." : "Sending replaces this question and everything after it."}</span>
          <button type="button" onClick={onDone} className="press h-7 rounded-full px-3 text-label text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-text">
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!changed}
            className="press h-7 rounded-full bg-ex-text px-3 text-label font-medium text-ex-bg hover:bg-fg disabled:bg-fg/[0.06] disabled:text-ex-muted"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}

function UserMessage({ m, last, busy }: { m: ChatMessage; last: boolean; busy: boolean }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <EditQuestion m={m} last={last} onDone={() => setEditing(false)} />;
  return (
    <div className="msg-in-right group/msg flex flex-col items-end gap-0.5">
      {m.attachments?.length ? <SentAttachments files={m.attachments} /> : null}
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-[20px] rounded-br-md bg-ex-accent bg-gradient-to-b from-white/[0.1] to-transparent px-4 py-2 text-ex-on-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_6px_18px_-8px_rgba(0,113,227,0.6)] mono:bg-none mono:bg-ex-panel-2 mono:text-ex-text mono:shadow-none [overflow-wrap:anywhere]">
        {m.content}
      </div>
      <div className="flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/msg:opacity-100 pointer-coarse:opacity-100">
        <CopyButton text={m.content} label="Copy question" />
        <IconButton label="Edit question" tooltip="bottom" disabled={busy || !(saved(m) || (last && unanswered(m)))} onClick={() => setEditing(true)}>
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3ZM14 8l3 3" />
          </svg>
        </IconButton>
      </div>
    </div>
  );
}

export function ChatMessageView({
  m,
  actions,
  question,
  last = false,
  busy = false,
}: {
  m: ChatMessage;
  actions: BlockActions;
  question?: ChatMessage;
  last?: boolean;
  busy?: boolean;
}) {
  if (m.role === "user") {
    // Sent by the tracking button, not typed: a quiet line, like a system note.
    const tracked = trackingLine(m.content);
    if (tracked) {
      return (
        <div className="msg-in-right flex items-center gap-2 text-label text-ex-muted" title="Sent by active tracking">
          <span aria-hidden className="h-px flex-1 bg-ex-border" />
          <RadarIcon className="size-3.5 shrink-0 text-[var(--color-aurora-teal)]" />
          <span className="min-w-0 max-w-[80%] text-center [overflow-wrap:anywhere]">
            <span className="sr-only">Active tracking: </span>
            {tracked}
          </span>
          <span aria-hidden className="h-px flex-1 bg-ex-border" />
        </div>
      );
    }
    return <UserMessage m={m} last={last} busy={busy} />;
  }
  const hasMarkdownBlock = m.blocks.some((b) => b.type === "markdown");
  const empty = !m.content && !m.blocks.length;
  return (
    <div className="msg-in-ai group/msg flex gap-3">
      <span className="msg-orb mt-0.5 shrink-0">
        <AiAvatar className="size-[1.95rem]" />
      </span>
      <div className="min-w-0 flex-1 space-y-2.5 break-words text-ex-text [overflow-wrap:anywhere]">
        {!hasMarkdownBlock && m.content && <Markdown text={m.content} />}
        <AiBlocks blocks={m.blocks} actions={actions} />
        {!m.final && !m.error && (
          <div className="flex items-center gap-2 text-label text-ex-muted">
            <span className="flex gap-1">
              {[0, 1, 2].map((i) => (
                <span key={i} className="typing-dot size-1.5 rounded-full bg-ex-text-2" style={{ animationDelay: `${i * 140}ms` }} />
              ))}
            </span>
            {m.activity ?? (empty ? "Thinking" : "Writing")}…
          </div>
        )}
        {m.error && (
          <p role="alert" className="rounded-lg border border-ex-down/40 bg-ex-down/10 px-3 py-2 text-label text-ex-down">
            {m.error}
          </p>
        )}
        {(m.final || m.error) && <ReplyActions m={m} question={question} last={last} busy={busy} />}
      </div>
    </div>
  );
}

/** The conversation log; follows the reply as it streams unless the reader scrolled up. */
export function ChatLog({ className = "", empty }: { className?: string; empty?: ReactNode }) {
  const { messages, loading, busy, actionsFor } = useAiChat();
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  // Cards grow after they mount (a chart's candles arrive), so keep following those too.
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    const inner = content.current;
    if (!el || !inner) return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
      role="log"
      aria-live="polite"
      aria-busy={busy}
      aria-label="Conversation"
      className={`min-h-0 overflow-y-auto ${className}`}
    >
      {loading && (
        <div className="space-y-2" aria-label="Loading chat">
          <Skeleton className="ml-auto block h-8 w-2/3 rounded-2xl" />
          <Skeleton className="block h-3 w-5/6" />
          <Skeleton className="block h-3 w-3/4" />
        </div>
      )}
      {!loading && messages.length === 0 && empty}
      <div ref={content} className="space-y-6">
        {messages.map((m, i) => (
          <MessageRow
            key={m.key ?? m.id}
            m={m}
            actionsFor={actionsFor}
            question={m.role === "assistant" && messages[i - 1]?.role === "user" ? messages[i - 1] : undefined}
            last={m.role === "user" ? !messages.slice(i + 1).some((x) => x.role === "user") : i === messages.length - 1}
            busy={busy}
          />
        ))}
      </div>
    </div>
  );
}

/** A radar sweep: the mark of active tracking. */
export function RadarIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4.5" opacity=".6" />
      <path d="M12 12 18.4 5.6" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

const ROUND = "press relative grid size-8 shrink-0 place-items-center rounded-full";

const MONO_ICON = "grid size-[30px] shrink-0 place-items-center rounded-md text-ex-muted hover:bg-ex-panel-2";
const MONO_BUTTON = "flex h-[30px] shrink-0 items-center gap-1.5 rounded-md px-2 text-label text-ex-text-2 hover:bg-ex-panel-2";
const MonoGlyph = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);

const CHIP = "inline-flex h-6 items-center gap-1 rounded-full bg-fg/[0.04] px-2 text-label text-ex-text-2 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.02),inset_0_1px_0_0_rgba(255,255,255,0.04)]";

/**
 * Message box. `hero` is the big home-page version wrapped in the animated border beam; the
 * compact one sits at the bottom of the bubble and the chart panel. `panel` is the chart panel's: the
 * compact box, except in Mono, where it is a plain version of the home page's.
 */
export function Composer({
  variant = "compact",
  contextLabel,
  placeholder = "Ask about any market…",
  autoFocus,
  initialInput,
  examples,
  onCustomize,
}: {
  variant?: "hero" | "compact" | "panel";
  /** Shown as a chip: what "this pair" means right now. */
  contextLabel?: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** Pre-fills the composer once (e.g. from a "Review with AI" link). Never sent automatically. */
  initialInput?: string;
  /** Mono: example requests shown in the empty box; Tab takes the one showing. */
  examples?: string[];
  /** Mono: opens "Customize AI" from the box. */
  onCustomize?: () => void;
}) {
  const { send, busy, stop, messages } = useAiChat();
  const [input, setInput] = useState(initialInput ?? "");
  const ref = useRef<HTMLTextAreaElement>(null);
  const hero = variant === "hero";
  const theme = useResolvedTheme();
  const style = useStyle();
  const panel = variant === "panel" && style === "mono";
  const mono = panel || (hero && style === "mono");
  const [exampleAt, setExampleAt] = useState(0);
  // The panel offers examples only to start a chat; a follow-up gets the placeholder.
  const example = mono && !input && !(panel && messages.length) ? examples?.[exampleAt % examples.length] : undefined;
  useEffect(() => {
    if (!mono || input || !examples?.length) return;
    const id = window.setInterval(() => setExampleAt((i) => i + 1), 4000);
    return () => window.clearInterval(id);
  }, [mono, input, examples?.length]);
  const draft = useDraftFiles();
  const [dragging, setDragging] = useState(false);
  const canSend = (!!input.trim() || draft.ready.length > 0) && !draft.uploading;

  useEffect(() => {
    const el = ref.current;
    if (!el || !input) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, hero ? 220 : 140)}px`;
  }, [input, hero]);

  const submit = () => {
    if (!canSend || busy) return;
    void send(input, draft.ready.length ? { attachments: draft.ready } : undefined);
    setInput("");
    draft.clear();
    if (ref.current) ref.current.style.height = "auto";
  };

  const box = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        draft.add([...e.dataTransfer.files]);
      }}
      className={mono ? `mono-composer ${panel ? "mono-composer--plain @container" : ""} mono-ui relative flex min-h-[114px] flex-col gap-3 p-2.5 ${dragging ? "outline-2 outline-ex-text-2" : ""}` : `relative flex flex-col overflow-hidden bg-ex-panel-2 shadow-[inset_0_0_0_1px_rgba(44,47,54,0.52),inset_0_0_50px_0_rgba(255,255,255,0.02)] light:bg-ex-panel light:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08),0_10px_30px_-14px_rgba(0,0,0,0.18)] ${
        hero ? "min-h-[132px] rounded-[22px] p-2.5" : "rounded-[18px] p-2"
      } ${dragging ? "!shadow-[inset_0_0_0_1.5px_var(--color-aurora-teal)]" : ""}`}
    >
      {dragging && (
        <span aria-hidden className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] bg-ex-panel-2/85 text-label font-medium text-ex-text">
          Drop pictures, PDFs or text files
        </span>
      )}
      {hero && !mono && contextLabel && (
        <span className={`${CHIP} ml-px w-fit`} title="Questions that name no pair are about this one">
          <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path
              d="M10.4 5.6v3a1.8 1.8 0 0 0 3.6 0V8a6 6 0 1 0-2.35 4.76M10.4 8a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0Z"
              stroke="#808388"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {contextLabel}
        </span>
      )}
      <DraftChips files={draft.files} onRemove={draft.remove} />
      <div className={mono ? "relative flex min-h-0 grow flex-row px-1 pt-1" : "contents"}>
      {example && (
        <span aria-hidden className="pointer-events-none absolute left-2 right-1 top-1 max-h-11 overflow-hidden text-body leading-[22px] text-ex-muted">
          Example: {example}
          <kbd className="ml-2 inline-flex h-5 items-center rounded border border-ex-border px-1 align-middle font-sans text-tiny text-ex-muted">Tab</kbd>
        </span>
      )}
      <textarea
        ref={ref}
        value={input}
        rows={1}
        maxLength={4000}
        autoFocus={autoFocus}
        placeholder={example ? "" : placeholder}
        aria-label="Message TradingGurukul AI"
        onChange={(e) => {
          setInput(e.target.value);
          const el = e.target;
          el.style.height = "auto";
          el.style.height = `${Math.min(el.scrollHeight, hero ? 220 : 140)}px`;
        }}
        onKeyDown={(e) => {
          if (e.key === "Tab" && !e.shiftKey && example) {
            e.preventDefault();
            setInput(example);
          }
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        onPaste={(e) => {
          // A screenshot copied to the clipboard is attached; pasted text goes in as usual.
          const pasted = pastedFiles(e.clipboardData);
          if (!pasted.length) return;
          e.preventDefault();
          draft.add(pasted);
        }}
        className={mono ? "field-sizing-content max-h-[200px] min-h-11 w-full resize-none bg-transparent pl-1 text-body leading-[22px] text-ex-text outline-none placeholder:text-ex-muted focus-visible:outline-none" : `w-full resize-none bg-transparent text-ex-text outline-none placeholder:text-ex-faint focus-visible:outline-none ${
          hero ? "min-h-[48px] px-1.5 pt-3 text-control" : "max-h-[140px] min-h-[22px] px-2 pt-1.5"
        }`}
      />
      </div>
      <div className={panel ? "flex items-center gap-0.5" : mono ? "flex flex-wrap items-center gap-1" : "mt-auto flex items-center gap-2 pt-1.5"}>
        <AttachButton onFiles={draft.add} className={mono ? MONO_ICON : ROUND} icon={mono ? <MonoGlyph d="M5 12h14M12 5v14" /> : undefined} />
        {mono && contextLabel && (
          <button
            type="button"
            title={`Mention ${contextLabel} (questions that name no pair are about this one)`}
            aria-label={`Mention ${contextLabel}`}
            onClick={() => {
              setInput((now) => `${now.trimEnd()} ${contextLabel} `.trimStart().slice(0, 4000));
              ref.current?.focus();
            }}
            className={panel ? MONO_ICON : MONO_BUTTON}
          >
            <MonoGlyph d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z" />
            {!panel && contextLabel}
          </button>
        )}
        {mono && onCustomize && <span aria-hidden className="mx-1 h-4 w-px bg-ex-border" />}
        {mono && onCustomize && (
          <button type="button" aria-haspopup="dialog" onClick={onCustomize} className={MONO_BUTTON}>
            <MonoGlyph d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM10 9.5 7.5 12l2.5 2.5M14 9.5l2.5 2.5-2.5 2.5" />
            <span className={panel ? "@max-[340px]:sr-only" : ""}>Customize</span>
          </button>
        )}
        {panel && <ModeSwitch busy={busy} ring={false} />}
        {!hero && !mono && contextLabel && <span className={`${CHIP} min-w-0 truncate`}>{contextLabel}</span>}
        <span className="ml-auto" />
        {mono && !panel && <span className="ml-auto" />}
        {!panel && <ModeSwitch busy={busy} />}
        <MicButton
          className={mono ? MONO_ICON : ROUND}
          onText={(text) => {
            setInput((now) => (now.trim() ? `${now.trimEnd()} ${text}` : text).slice(0, 4000));
            ref.current?.focus();
          }}
        />
        {busy ? (
          <button
            type="button"
            title="Stop"
            aria-label="Stop"
            onClick={stop}
            className="press relative grid size-8 shrink-0 place-items-center rounded-full bg-fg/[0.08] text-ex-text hover:bg-fg/[0.14]"
          >
            <span aria-hidden className="orb-halo !inset-0 !opacity-80 [animation-duration:1.6s]" />
            <span className="size-2.5 rounded-[3px] bg-current" />
          </button>
        ) : (
          <button
            type="submit"
            title={draft.uploading ? "Wait for the files to upload" : "Send"}
            aria-label="Send"
            disabled={!canSend}
            className={panel ? "press grid size-8 shrink-0 place-items-center rounded-lg bg-fg/[0.12] text-ex-text hover:bg-fg/[0.18] disabled:bg-fg/[0.06] disabled:text-ex-muted" : mono ? "mono-send press grid size-8 shrink-0 place-items-center rounded-lg text-white" : "press arrow-nudge grid size-8 shrink-0 place-items-center rounded-full bg-ex-text text-ex-bg shadow-[0_0_0_0_rgba(255,255,255,0)] hover:bg-fg hover:shadow-[0_0_18px_-2px_rgba(255,255,255,0.45)] disabled:bg-fg/[0.06] disabled:text-ex-muted disabled:shadow-none"}
          >
            {mono ? (
              <svg viewBox="0 0 24 24" className="size-4 -translate-x-px translate-y-px" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M14.5 21.7a.5.5 0 0 0 .9 0l6.5-19a.5.5 0 0 0-.6-.6l-19 6.5a.5.5 0 0 0 0 .9l7.9 3.2a2 2 0 0 1 1.1 1.1Z" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M8 12.67V3.33M12.67 8 8 3.33 3.33 8" />
              </svg>
            )}
          </button>
        )}
      </div>
    </form>
  );

  // Mono draws its own border (.mono-composer), without the beam.
  if (!hero || style === "mono") return box;
  return (
    <BorderBeam size="md" colorVariant="sunset" theme={theme} className="w-full">
      {box}
    </BorderBeam>
  );
}
