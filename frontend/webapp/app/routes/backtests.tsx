import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Route } from "./+types/backtests";
import { humanizeApiError } from "../lib/auth";
import { listSessions } from "../lib/backtests/api";
import { money, pct, rFmt, shortDate, symbolName, type ReplayPhase, type ReplaySession } from "../lib/backtests/stats";
import { equityPath } from "../components/landing/Features";
import { ResultsIcon } from "../components/shell/icons";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Backtest results — TradingGurukul" }];
}

type SortKey = "updated" | "net" | "winRate" | "trades";
const SORTS: { id: SortKey; label: string }[] = [
  { id: "updated", label: "Recently used" },
  { id: "net", label: "Net P&L" },
  { id: "winRate", label: "Win rate" },
  { id: "trades", label: "Trades" },
];

const winRate = (s: ReplaySession) => (s.stats && s.stats.trades ? (s.stats.wins / s.stats.trades) * 100 : null);
/** Badge text and colour per lifecycle phase. */
export const PHASE: Record<ReplayPhase, { label: string; dot: string; action: string }> = {
  ready: { label: "Not started", dot: "bg-ex-muted", action: "Start" },
  running: { label: "In progress", dot: "bg-ex-star", action: "Continue" },
  finished: { label: "Finished", dot: "bg-ex-up", action: "Results" },
};

export const toneOf = (v: number | null | undefined) => (!v ? "text-ex-muted" : v > 0 ? "text-ex-up" : "text-ex-down");

export default function BacktestsPage() {
  const navigate = useNavigate();
  const [sessions, setSessions] = useState<ReplaySession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortKey>("updated");
  const [archived, setArchived] = useState(false);

  const load = () => {
    setError(null);
    listSessions().then(setSessions).catch((e) => setError(humanizeApiError(e)));
  };
  useEffect(load, []);

  const rows = useMemo(() => {
    const list = (sessions ?? []).filter((s) => archived || s.status !== "ARCHIVED");
    const key: Record<SortKey, (s: ReplaySession) => number> = {
      updated: (s) => s.updated_at,
      net: (s) => s.stats?.net ?? -Infinity,
      winRate: (s) => winRate(s) ?? -1,
      trades: (s) => s.stats?.trades ?? 0,
    };
    return [...list].sort((a, b) => key[sort](b) - key[sort](a));
  }, [sessions, sort, archived]);

  const summary = useMemo(() => {
    const done = rows.filter((s) => s.stats && s.stats.trades);
    const net = done.reduce((a, s) => a + (s.stats?.net ?? 0), 0);
    const trades = done.reduce((a, s) => a + (s.stats?.trades ?? 0), 0);
    const wins = done.reduce((a, s) => a + (s.stats?.wins ?? 0), 0);
    return { sessions: rows.length, net, trades, winRate: trades ? (wins / trades) * 100 : null, currency: done[0]?.currency ?? rows[0]?.currency ?? "USD" };
  }, [rows]);

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-6 md:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-micro font-semibold uppercase tracking-[0.14em] text-ex-accent-soft">Backtesting lab</p>
          <h1 className="mt-1 font-display text-[28px] font-semibold tracking-tight text-ex-text">Backtest sessions</h1>
          <p className="mt-1 text-body text-ex-muted">Set up a session, replay the market bar by bar, then review how you traded.</p>
        </div>
        <Link to="/backtests/new" className="btn-primary h-10 px-4 text-body">
          New session
        </Link>
      </div>

      {rows.length > 0 && (
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {(
            [
              ["Sessions", String(summary.sessions), "text-ex-text"],
              ["Net P&L", money(summary.net, summary.currency, true), toneOf(summary.net)],
              ["Win rate", pct(summary.winRate, 0), "text-ex-text"],
              ["Trades", String(summary.trades), "text-ex-text"],
            ] as const
          ).map(([k, v, cls]) => (
            <div key={k} className="surface px-4 py-3.5">
              <div className="text-micro font-medium uppercase tracking-wide text-ex-muted">{k}</div>
              <div className={`mt-1 font-display text-[24px] font-semibold leading-none tabular-nums ${cls}`}>{v}</div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3 text-body">
        <label className="flex items-center gap-2 text-ex-muted">
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="h-8 rounded-full border border-ex-border bg-ex-panel px-3 text-ex-text outline-none focus:border-ex-accent">
            {SORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-ex-muted">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} className="accent-[var(--color-ex-accent)]" />
          Show archived
        </label>
      </div>

      <div className="mt-4">
        {error && (
          <p role="alert" className="text-body text-ex-down">
            {error}{" "}
            <button type="button" onClick={load} className="underline">
              Retry
            </button>
          </p>
        )}
        {!error && !sessions && <p className="text-body text-ex-muted">Loading…</p>}
        {sessions && !rows.length && <EmptyState />}
        {rows.length > 0 && (
          <div className="surface overflow-x-auto">
            <table className="w-full min-w-[760px] text-body tabular-nums">
              <thead>
                <tr className="border-b border-ex-border text-micro uppercase tracking-wide text-ex-muted">
                  <th className="px-3 py-2 text-left font-medium">Session</th>
                  <th className="px-3 py-2 text-left font-medium">Range</th>
                  <th className="px-3 py-2 text-right font-medium">Trades</th>
                  <th className="px-3 py-2 text-right font-medium">Win rate</th>
                  <th className="px-3 py-2 text-right font-medium">Avg R</th>
                  <th className="px-3 py-2 text-right font-medium">Net P&amp;L</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} onClick={() => navigate(`/backtests/${s.id}`)} className="cursor-pointer border-t border-ex-border hover:bg-ex-panel-2/60">
                    <td className="px-3 py-3">
                      <Link to={`/backtests/${s.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-ex-text hover:text-ex-accent-soft">
                        {s.name}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-micro text-ex-muted">
                        <span>{s.symbols.map(symbolName).join(", ")}</span>
                        <span className="inline-flex items-center gap-1 rounded bg-ex-panel-2 px-1.5 py-px">
                          <span className={`inline-block size-1.5 rounded-full ${PHASE[s.phase].dot}`} />
                          {PHASE[s.phase].label}
                        </span>
                        {s.attempt_no > 1 && <span className="rounded bg-ex-panel-2 px-1.5 py-px">Attempt {s.attempt_no}</span>}
                        {s.mode === "prop" && <span className="rounded bg-ex-panel-2 px-1.5 py-px">Prop</span>}
                        {s.status !== "ACTIVE" && <span className="rounded bg-ex-panel-2 px-1.5 py-px">{s.status.toLowerCase()}</span>}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-ex-muted">{shortDate(s.range_start)} – {shortDate(s.range_end)}</td>
                    <td className="px-3 py-3 text-right">{s.stats?.trades ?? 0}</td>
                    <td className="px-3 py-3 text-right">{pct(winRate(s), 0)}</td>
                    <td className="px-3 py-3 text-right">{rFmt(s.stats?.avg_r ?? null)}</td>
                    <td className={`px-3 py-3 text-right font-semibold ${toneOf(s.stats?.net)}`}>{money(s.stats?.net ?? 0, s.currency, true)}</td>
                    <td className="px-3 py-3 text-right">
                      <Link to={`/backtests/${s.id}`} onClick={(e) => e.stopPropagation()} className="btn-secondary px-3 py-1 text-label">
                        {PHASE[s.phase].action}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/** First visit: a sample curve and the one action that matters. */
function EmptyState() {
  const curve = equityPath(80, 21, 600, 140, 8);
  return (
    <div className="surface relative overflow-hidden px-8 pb-24 pt-8 text-center sm:px-12 sm:pb-28 sm:pt-12">
      <svg viewBox="0 0 600 140" preserveAspectRatio="none" className="pointer-events-none absolute inset-x-0 bottom-0 h-[38%] w-full opacity-60" aria-hidden>
        <defs>
          <linearGradient id="btEmpty" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--color-ex-cyan)" stopOpacity="0.28" />
            <stop offset="1" stopColor="var(--color-ex-cyan)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={curve.area} fill="url(#btEmpty)" />
        <path d={curve.line} fill="none" stroke="var(--color-ex-cyan)" strokeWidth={1.6} strokeLinecap="round" />
      </svg>
      <div className="relative">
        <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-ex-accent/30 to-ex-cyan/20 text-ex-accent-soft shadow-[inset_0_0_0_1px_rgba(143,182,255,0.25)]">
          <ResultsIcon size={20} />
        </span>
        <p className="mt-4 font-display text-[20px] font-semibold text-ex-text">No backtesting sessions yet</p>
        <p className="mx-auto mt-1 max-w-[46ch] text-body text-ex-muted">Choose symbols, a date range and a balance, then replay the market bar by bar in the terminal.</p>
        <Link to="/backtests/new" className="btn-primary mt-5 h-10 px-5 text-body">
          Create your first session
        </Link>
      </div>
    </div>
  );
}
