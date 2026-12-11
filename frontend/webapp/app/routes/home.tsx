import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Route } from "./+types/home";
import { Composer } from "../components/ai/Composer";
import { BookIcon, ChatIcon, ResultsIcon } from "../components/shell/icons";
import { humanizeApiError, useAuth } from "../lib/auth";
import { createConversation } from "../lib/ai/api";
import { useComposerSettings, useUsageBlock } from "../lib/ai/composer";
import { useChats } from "../lib/ai/conversations";
import { buildPrompt, GUIDE, SUGGESTED, type GuideChoice } from "../lib/ai/prompts";
import { listSessions } from "../lib/backtests/api";
import { money, shortDate, type ReplaySession } from "../lib/backtests/stats";
import type { ChatHandoff } from "./chat";

export function meta({}: Route.MetaArgs) {
  return [{ title: "TradingGurukul — AI assistant" }, { name: "description", content: "Ask the TradingGurukul assistant about markets, strategies and backtests." }];
}

type Tab = "guide" | "suggested" | "backtests";

export default function HomePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const chats = useChats();
  const settings = useComposerSettings();
  const usageBlock = useUsageBlock(0);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("guide");
  const box = useRef<HTMLDivElement>(null);
  const now = useClock();
  const first = (user?.name || "").split(" ")[0] || "trader";

  const submit = async (text = draft) => {
    if (!text.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      const conv = await createConversation();
      const state: ChatHandoff = { initial: { text, context: settings.context, model: settings.model, mode: settings.mode, instrument: settings.instrument } };
      navigate(`/c/${conv.id}`, { state });
      void chats.refresh();
    } catch (err) {
      setError(humanizeApiError(err));
      setSending(false);
    }
  };

  const fill = (text: string) => {
    setDraft(text);
    box.current?.querySelector("textarea")?.focus();
    box.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  return (
    <div className="home-glow min-h-full">
      <div className="mx-auto flex w-full max-w-4xl flex-col px-5 pb-10 pt-10 md:pt-16">
        <div className="text-label text-ex-muted" suppressHydrationWarning>
          {now}
        </div>
        <h1 className="mt-4 text-[34px] font-medium leading-tight tracking-tight text-ex-accent-soft md:text-[44px]">Hello {first}…</h1>
        <p className="mt-1 text-control text-ex-muted">What would you like to look into today?</p>

        <div ref={box} className="mt-7">
          <Composer settings={settings} value={draft} onChange={setDraft} onSend={() => void submit()} busy={sending} disabledReason={usageBlock} large autoFocus />
          {error && (
            <p role="alert" className="mt-2 text-body text-ex-down">
              {error}
            </p>
          )}
        </div>

        <div className="mt-12 flex flex-col gap-4 md:flex-row md:gap-8">
          <div className="flex gap-1 md:w-44 md:shrink-0 md:flex-col" role="tablist" aria-label="Help">
            {(
              [
                ["guide", "Prompt guide", BookIcon],
                ["suggested", "Suggested prompts", ChatIcon],
                ["backtests", "Recent backtests", ResultsIcon],
              ] as const
            ).map(([id, label, Icon]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`flex h-9 items-center gap-2 rounded-md px-2.5 text-body ${tab === id ? "bg-ex-panel-2 font-medium text-ex-accent-soft" : "text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"}`}>
                <Icon size={15} />
                {label}
              </button>
            ))}
          </div>
          <div className="min-w-0 flex-1 rounded-2xl border border-ex-border bg-ex-panel/60 p-5" role="tabpanel">
            {tab === "guide" && <Guide onUse={fill} />}
            {tab === "suggested" && (
              <ul className="space-y-1">
                {SUGGESTED.map((p) => (
                  <li key={p}>
                    <button type="button" onClick={() => fill(p)} className="w-full rounded-lg px-3 py-2.5 text-left text-body text-ex-text hover:bg-ex-panel-2">
                      {p}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {tab === "backtests" && <RecentBacktests />}
          </div>
        </div>
      </div>
    </div>
  );
}

function useClock() {
  const [now, setNow] = useState("");
  useEffect(() => {
    const tick = () => setNow(new Date().toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }));
    tick();
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function Guide({ onUse }: { onUse: (prompt: string) => void }) {
  const [choice, setChoice] = useState<GuideChoice>({});
  const prompt = buildPrompt(choice);
  return (
    <div className="grid gap-6 md:grid-cols-[1fr_16rem]">
      <div>
        <div className="mb-3 text-micro font-semibold uppercase tracking-wide text-ex-muted">Steps to write a good prompt</div>
        <div className="divide-y divide-ex-border">
          {GUIDE.map((step) => (
            <div key={step.key} className="py-3 first:pt-0">
              <div className="text-body font-medium text-ex-text">{step.title}</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {step.examples.map((ex) => {
                  const on = choice[step.key] === ex;
                  return (
                    <button key={ex} type="button" aria-pressed={on} onClick={() => setChoice((c) => ({ ...c, [step.key]: on ? undefined : ex }))} className={`rounded-md border px-2 py-1 text-label ${on ? "border-ex-accent bg-ex-accent/15 text-ex-accent-soft" : "border-ex-border text-ex-muted hover:border-ex-border-strong hover:text-ex-text"}`}>
                      {ex}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div>
        <div className="mb-3 text-micro font-semibold uppercase tracking-wide text-ex-muted">Preview</div>
        <div className="rounded-xl border border-ex-border bg-ex-panel-2/50 p-3.5">
          {GUIDE.map((s) => (
            <div key={s.key} className="mb-2.5 last:mb-0">
              <div className="text-micro text-ex-muted">{s.title}</div>
              <div className={`text-body ${choice[s.key] ? "text-ex-text" : "text-ex-muted/60"}`}>{choice[s.key] ?? "—"}</div>
            </div>
          ))}
        </div>
        <button type="button" disabled={!prompt} onClick={() => onUse(prompt)} className="mt-3 h-9 w-full rounded-md bg-ex-accent text-body font-medium text-white hover:bg-ex-accent-hover disabled:cursor-not-allowed disabled:opacity-40">
          Use this prompt
        </button>
      </div>
    </div>
  );
}

function RecentBacktests() {
  const [sessions, setSessions] = useState<ReplaySession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    listSessions()
      .then((s) => alive && setSessions(s.filter((x) => x.status !== "ARCHIVED").slice(0, 5)))
      .catch((e) => alive && setError(humanizeApiError(e)));
    return () => {
      alive = false;
    };
  }, []);
  if (error) return <p className="text-body text-ex-down">{error}</p>;
  if (!sessions) return <p className="text-body text-ex-muted">Loading…</p>;
  if (!sessions.length)
    return (
      <p className="text-body text-ex-muted">
        No backtesting sessions yet. <a href="/terminal/" className="text-ex-accent-soft underline">Open the terminal</a> and start one from the replay menu.
      </p>
    );
  return (
    <div>
      <ul className="divide-y divide-ex-border">
        {sessions.map((s) => (
          <li key={s.id}>
            <Link to={`/backtests/${s.id}`} className="flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-ex-panel-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-body font-medium text-ex-text">{s.name}</div>
                <div className="text-micro text-ex-muted">{shortDate(s.range_start)} – {shortDate(s.range_end)} · {s.stats?.trades ?? 0} trades</div>
              </div>
              <div className={`text-body font-semibold tabular-nums ${!s.stats?.net ? "text-ex-muted" : s.stats.net > 0 ? "text-ex-up" : "text-ex-down"}`}>{money(s.stats?.net ?? 0, s.currency, true)}</div>
            </Link>
          </li>
        ))}
      </ul>
      <Link to="/backtests" className="mt-3 inline-block text-body text-ex-accent-soft hover:underline">
        All backtest results →
      </Link>
    </div>
  );
}
