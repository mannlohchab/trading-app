import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Route } from "./+types/home";
import { Composer } from "../components/ai/Composer";
import { useBinanceQuotes } from "../components/landing/Ticker";
import { fmtPrice, signed } from "../components/landing/hooks";
import { BookIcon, CalendarIcon, ChatIcon, ChevronIcon, ResultsIcon, TerminalIcon } from "../components/shell/icons";
import { terminalKey } from "../lib/ai/actions";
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
      const state: ChatHandoff = { initial: { text, context: settings.context, mode: settings.mode, instrument: settings.instrument } };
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

  const hour = new Date().getHours();
  const greet = hour < 5 ? "Still up" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <div className="min-h-full">
      <div className="mx-auto flex w-full max-w-4xl flex-col px-5 pb-12 pt-10 md:pt-14">
        <div className="flex items-center gap-2 font-mono text-label text-ex-muted" suppressHydrationWarning>
          <span className="inline-block size-1.5 rounded-full bg-ex-mint shadow-[0_0_10px_var(--color-ex-mint)]" />
          {now}
        </div>
        <h1 className="mt-4 font-display text-[34px] font-semibold leading-[1.05] tracking-tight text-ex-text md:text-[44px]">
          {greet}, <span className="grad-text">{first}</span>.
        </h1>
        <p className="mt-2 text-control text-ex-muted">What would you like to look into today?</p>

        <div ref={box} className="mt-7">
          <Composer settings={settings} value={draft} onChange={setDraft} onSend={() => void submit()} busy={sending} disabledReason={usageBlock} large autoFocus />
          {error && (
            <p role="alert" className="mt-2 text-body text-ex-down">
              {error}
            </p>
          )}
        </div>

        <MarketStrip />

        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <QuickCard href="/terminal/" icon={<TerminalIcon size={16} />} title="Open the terminal" body="Charts, paper orders, 29 indicators." />
          <QuickCard to="/backtests/new" icon={<ResultsIcon size={16} />} title="New backtest" body="Replay any range bar by bar." />
          <QuickCard to="/calendar" icon={<CalendarIcon size={16} />} title="Today's calendar" body="Events, earnings and the news." />
        </div>

        <div className="mt-10 flex flex-col gap-4 md:flex-row md:gap-6">
          <div className="flex gap-1 overflow-x-auto [scrollbar-width:none] md:w-52 md:shrink-0 md:flex-col" role="tablist" aria-label="Help">
            {(
              [
                ["guide", "Prompt guide", BookIcon],
                ["suggested", "Suggested prompts", ChatIcon],
                ["backtests", "Recent backtests", ResultsIcon],
              ] as const
            ).map(([id, label, Icon]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-3 text-body transition-colors ${tab === id ? "bg-ex-panel-2 font-medium text-ex-text shadow-[inset_0_0_0_1px_var(--color-ex-border-strong)]" : "text-ex-muted hover:bg-ex-panel-2/60 hover:text-ex-text"}`}>
                <Icon size={15} className={tab === id ? "text-ex-accent-soft" : ""} />
                {label}
              </button>
            ))}
          </div>
          <div className="surface min-w-0 flex-1 p-5" role="tabpanel">
            {tab === "guide" && <Guide onUse={fill} />}
            {tab === "suggested" && (
              <ul className="space-y-1">
                {SUGGESTED.map((p) => (
                  <li key={p}>
                    <button type="button" onClick={() => fill(p)} className="group flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-body text-ex-text hover:bg-ex-panel-2">
                      {p}
                      <ChevronIcon size={14} className="shrink-0 text-ex-muted opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-100" />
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

/** Live Binance prices as a scrollable row of chips; each opens the pair in the terminal. */
function MarketStrip() {
  const { quotes, live } = useBinanceQuotes();
  return (
    <div className="mt-5 flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
      <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-ex-panel-2 px-2.5 py-1 text-micro font-semibold uppercase tracking-wider text-ex-muted">
        {live && <span className="size-1.5 rounded-full bg-ex-mint pulse-soft" />}
        {live ? "Live" : "Sample"}
      </span>
      {quotes.slice(0, 7).map((q) => (
        <a key={q.sym} href={`/terminal/?symbol=${encodeURIComponent(terminalKey("BINANCE", q.sym))}`} title={`Open ${q.sym} in the terminal`} className="surface flex shrink-0 items-center gap-2 px-3 py-1.5 text-label transition hover:-translate-y-0.5">
          <span className="font-semibold text-ex-text">{q.sym.replace("USDT", "")}</span>
          <span className="font-mono text-ex-text">{fmtPrice(q.price)}</span>
          <span className={`font-mono ${q.change >= 0 ? "text-ex-up" : "text-ex-down"}`}>{signed(q.change, 2, "%")}</span>
        </a>
      ))}
    </div>
  );
}

function QuickCard({ to, href, icon, title, body }: { to?: string; href?: string; icon: React.ReactNode; title: string; body: string }) {
  const inner = (
    <>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-ex-accent/30 to-ex-cyan/20 text-ex-accent-soft shadow-[inset_0_0_0_1px_rgba(143,182,255,0.25)]">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium text-ex-text">{title}</span>
        <span className="block truncate text-label text-ex-muted">{body}</span>
      </span>
      <ChevronIcon size={14} className="shrink-0 text-ex-muted transition group-hover:translate-x-0.5 group-hover:text-ex-text" />
    </>
  );
  const cls = "surface group flex items-center gap-3 p-3.5 transition hover:-translate-y-0.5";
  return href ? (
    <a href={href} className={cls}>
      {inner}
    </a>
  ) : (
    <Link to={to ?? "/"} className={cls}>
      {inner}
    </Link>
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
                    <button key={ex} type="button" aria-pressed={on} onClick={() => setChoice((c) => ({ ...c, [step.key]: on ? undefined : ex }))} className={`rounded-full border px-3 py-1 text-label transition-colors ${on ? "border-ex-accent/60 bg-ex-accent/15 text-ex-accent-soft" : "border-ex-border text-ex-muted hover:border-ex-border-strong hover:text-ex-text"}`}>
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
        <div className="rounded-xl bg-ex-bg/60 p-3.5 shadow-[inset_0_0_0_1px_var(--color-ex-border)]">
          {GUIDE.map((s) => (
            <div key={s.key} className="mb-2.5 last:mb-0">
              <div className="text-micro text-ex-muted">{s.title}</div>
              <div className={`text-body ${choice[s.key] ? "text-ex-text" : "text-ex-muted/60"}`}>{choice[s.key] ?? "—"}</div>
            </div>
          ))}
        </div>
        <button type="button" disabled={!prompt} onClick={() => onUse(prompt)} className="btn-primary mt-3 h-9 w-full text-body">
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
