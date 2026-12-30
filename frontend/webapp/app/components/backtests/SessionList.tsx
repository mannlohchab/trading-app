// The dashboard's sessions: search, filter and sort, one row each with its actions, and the three
// performance charts when a row is expanded.
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { humanizeApiError } from "../../lib/auth";
import { progressOf } from "../../lib/backtests/history";
import { getAnalytics, type Analytics } from "../../lib/backtests/insights";
import { money, pct, rFmt, shortDate, symbolName, type ReplaySession } from "../../lib/backtests/stats";
import { Modal } from "../ui/Modal";
import { useToast } from "../ui/Toast";
import { confirmDelete, duplicateSession, playSession } from "./sessionActions";
import { SessionCharts } from "./SessionCharts";
import { SessionSettings } from "./SessionSettings";
import { card, Checks, Empty, FilterPill, Glyph, glassButton, PHASE, primary, roundButton, toneOf } from "./ui";

/** Message pre-filled in the AI composer when "Review with AI" is clicked. Not sent automatically. */
function reviewPrompt(name: string): string {
  return `Review my replay session "${name}": what did I do well, where did I break my own rules, and what should I practise next?`;
}

type SortKey = "newest" | "oldest" | "used" | "net" | "trades";
const SORTS: { id: SortKey; label: string }[] = [
  { id: "newest", label: "Newest to oldest" },
  { id: "oldest", label: "Oldest to newest" },
  { id: "used", label: "Recently used" },
  { id: "net", label: "Net P&L" },
  { id: "trades", label: "Most trades" },
];
const ORDER: Record<SortKey, (a: ReplaySession, b: ReplaySession) => number> = {
  newest: (a, b) => b.created_at - a.created_at,
  oldest: (a, b) => a.created_at - b.created_at,
  used: (a, b) => b.updated_at - a.updated_at,
  net: (a, b) => (b.stats?.net ?? 0) - (a.stats?.net ?? 0),
  trades: (a, b) => (b.stats?.trades ?? 0) - (a.stats?.trades ?? 0),
};

export function SessionList({ sessions, onChanged }: { sessions: ReplaySession[]; onChanged: () => void }) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortKey>("newest");
  const [phases, setPhases] = useState<string[]>([]);
  const [symbols, setSymbols] = useState<string[]>([]);
  const [archived, setArchived] = useState<string[]>([]);
  const [shown, setShown] = useState(10);

  const allSymbols = useMemo(() => [...new Set(sessions.flatMap((s) => s.symbols))].sort(), [sessions]);
  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return sessions
      .filter((s) => archived.length || s.status !== "ARCHIVED")
      .filter((s) => !phases.length || phases.includes(s.phase))
      .filter((s) => !symbols.length || s.symbols.some((k) => symbols.includes(k)))
      .filter((s) => !term || s.name.toLowerCase().includes(term) || s.symbols.some((k) => k.toLowerCase().includes(term)))
      .sort(ORDER[sort]);
  }, [sessions, search, sort, phases, symbols, archived]);

  return (
    <section aria-label="Recent sessions" className="mt-8">
      <h2 className="text-control font-semibold text-ex-text">Recent sessions</h2>
      <div className="relative z-20 mt-3 flex flex-wrap items-center gap-2">
        <label className="lg relative mr-auto flex h-10 w-64 items-center gap-2 rounded-full px-3.5 text-ex-muted max-md:w-full">
          <Glyph name="search" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search sessions" aria-label="Search sessions" className="min-w-0 flex-1 bg-transparent text-body text-ex-text outline-none" />
        </label>
        <FilterPill label="Filter" count={phases.length + symbols.length + archived.length} align="right">
          {() => (
            <>
              <Checks options={Object.entries(PHASE).map(([id, p]) => ({ id, label: p.label }))} value={phases} onChange={setPhases} />
              <div className="my-1 h-px bg-fg/[0.08]" />
              <Checks options={allSymbols.map((k) => ({ id: k, label: symbolName(k) }))} value={symbols} onChange={setSymbols} />
              <div className="my-1 h-px bg-fg/[0.08]" />
              <Checks options={[{ id: "yes", label: "Show archived" }]} value={archived} onChange={setArchived} />
            </>
          )}
        </FilterPill>
        <select aria-label="Sort sessions" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="h-9 rounded-full border border-ex-border bg-ex-panel px-3 text-body text-ex-text">
          {SORTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      <div className="mono-list mono-bleed mt-3 space-y-3">
        {!rows.length && <Empty title={sessions.length ? "No session matches" : "No backtesting sessions yet"}>{sessions.length ? "Change the search or filters." : "Choose symbols, a date range and a balance, then replay the market bar by bar."}</Empty>}
        {rows.slice(0, shown).map((s) => (
          <SessionRow key={s.id} session={s} onChanged={onChanged} />
        ))}
        {rows.length > shown && (
          <button type="button" onClick={() => setShown(shown + 10)} className={`${glassButton} mx-auto !flex`}>
            Show more
          </button>
        )}
      </div>
    </section>
  );
}

function SessionRow({ session: s, onChanged }: { session: ReplaySession; onChanged: () => void }) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState(false);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [error, setError] = useState("");
  const { share, daysLeft } = progressOf(s);
  const balance = s.starting_balance + (s.stats?.net ?? 0);

  const load = () => {
    if (analytics) return;
    setError("");
    getAnalytics(s.id).then(setAnalytics).catch((e) => setError(humanizeApiError(e)));
  };
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast({ tone: "error", title: "That didn't work", description: humanizeApiError(e) });
    }
    setBusy(false);
  };

  return (
    <article className={`${card} p-4`}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <button type="button" disabled={busy} onClick={() => run(() => playSession(s))} aria-label={`${PHASE[s.phase].action} ${s.name}`} title={PHASE[s.phase].action} className="press flex size-9 shrink-0 items-center justify-center rounded-full bg-ex-accent text-ex-on-accent hover:bg-ex-accent-hover disabled:opacity-50">
          <Glyph name="play" />
        </button>
        <div className="min-w-0 flex-1">
          <Link to={`/backtests/${s.id}`} className="text-[16px] font-semibold text-ex-text hover:text-ex-accent-soft">
            {s.name}
          </Link>
          <p className="mt-1 text-body tabular-nums text-ex-text">
            {shortDate(s.range_start)} – {shortDate(s.range_end)} <span className="text-ex-muted">·</span> {money(balance, s.currency)}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {s.symbols.map((k) => (
              <span key={k} className="rounded-full border border-ex-border-strong px-2.5 py-0.5 text-micro text-ex-text">{symbolName(k)}</span>
            ))}
            {s.mode === "prop" && <span className="rounded-full bg-ex-accent/15 px-2.5 py-0.5 text-micro text-ex-accent-soft">Prop</span>}
            {s.attempt_no > 1 && <span className="rounded-full bg-fg/[0.08] px-2.5 py-0.5 text-micro text-ex-text">Attempt {s.attempt_no}</span>}
          </div>
        </div>
        <div className="w-40 text-center max-md:w-full">
          <div className="h-2 overflow-hidden rounded-full bg-fg/[0.12]" role="progressbar" aria-label="Replay progress" aria-valuenow={Math.round(share * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-ex-up" style={{ width: `${share * 100}%` }} />
          </div>
          <p className="mt-1 text-micro text-ex-muted">{s.phase === "finished" ? "Finished" : `Remaining days: ${daysLeft}`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} aria-label="Delete session" title="Delete" className={`${roundButton} !text-ex-down`} onClick={() => run(async () => (await confirmDelete(s)) && onChanged())}>
            <Glyph name="trash" />
          </button>
          <button type="button" aria-label="Session settings" title="Settings" className={roundButton} onClick={() => setEditing(true)}>
            <Glyph name="edit" />
          </button>
          <Link to={`/backtests/analytics?sessions=${s.id}${s.mode === "prop" ? "&mode=prop" : ""}`} aria-label="Analytics" title="Analytics" className={roundButton}>
            <Glyph name="chart" />
          </Link>
          <button type="button" disabled={busy} aria-label="Duplicate session" title="Duplicate" className={roundButton} onClick={() => run(async () => navigate(`/backtests/${(await duplicateSession(s)).id}`))}>
            <Glyph name="copy" />
          </button>
          <button
            type="button"
            className={glassButton}
            onClick={() => {
              setSummary(true);
              load();
            }}
          >
            <Glyph name="search" size={13} /> Summary
          </button>
          <button
            type="button"
            onClick={() => navigate(`/home?ask=${encodeURIComponent(reviewPrompt(s.name))}`)}
            aria-label={`Review ${s.name} with AI`}
            title="Review with AI"
            className={glassButton}
          >
            Review with AI
          </button>
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? "Hide charts" : "Show charts"}
            className={roundButton}
            onClick={() => {
              setOpen(!open);
              if (!open) load();
            }}
          >
            <Glyph name={open ? "up" : "down"} />
          </button>
        </div>
      </div>
      {open && (
        <div className="mt-4">
          {analytics ? <SessionCharts analytics={analytics} currency={s.currency} startingBalance={s.starting_balance} /> : <p className="text-body text-ex-muted">{error || "Loading…"}</p>}
        </div>
      )}
      {editing && <SessionSettings session={s} onClose={() => setEditing(false)} onSaved={onChanged} />}
      <Modal open={summary} onClose={() => setSummary(false)} label={`Summary of ${s.name}`} position="center">
        <div className="p-5">
          <h2 className="text-control font-semibold text-ex-text">{s.name}</h2>
          <p className="mt-0.5 text-label text-ex-muted">{PHASE[s.phase].label}{s.description ? ` · ${s.description}` : ""}</p>
          {!analytics ? (
            <p className="mt-4 text-body text-ex-muted">{error || "Loading…"}</p>
          ) : (
            <dl className="mt-4 grid grid-cols-2 gap-3">
              {(
                [
                  ["Net P&L", money(analytics.summary.net, s.currency, true), toneOf(analytics.summary.net)],
                  ["Balance", money(s.starting_balance + analytics.summary.net, s.currency)],
                  ["Trades", String(analytics.summary.trades)],
                  ["Win rate", analytics.summary.trades ? pct(analytics.summary.win_rate * 100, 1) : "—"],
                  ["Average R", rFmt(analytics.summary.avg_r)],
                  ["Max drawdown", analytics.summary.max_drawdown ? pct(analytics.summary.max_drawdown_pct * 100, 1) : "—"],
                ] as [string, string, string?][]
              ).map(([k, v, tone]) => (
                <div key={k} className="rounded-xl bg-fg/[0.05] px-3 py-2.5">
                  <dt className="text-micro text-ex-muted">{k}</dt>
                  <dd className={`mt-0.5 text-[17px] font-semibold tabular-nums ${tone ?? "text-ex-text"}`}>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => setSummary(false)} className={glassButton}>
              Close
            </button>
            <Link to={`/backtests/${s.id}`} className={primary}>
              Open session
            </Link>
          </div>
        </div>
      </Modal>
    </article>
  );
}
