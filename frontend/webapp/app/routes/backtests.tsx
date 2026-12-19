import { useEffect, useMemo, useState } from "react";
import { Page, Segmented } from "../components/shell/Page";
import { Link, useNavigate } from "react-router";
import type { Route } from "./+types/backtests";
import { humanizeApiError } from "../lib/auth";
import { listSessions } from "../lib/backtests/api";
import { money, pct, rFmt, shortDate, symbolName, type ReplayPhase, type ReplaySession } from "../lib/backtests/stats";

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

  return (
    <Page
      title="Backtest"
      subtitle="Set up a session, replay the market bar by bar, then review how you traded."
      width="max-w-6xl"
      actions={
        <Link to="/backtests/new" className="press relative flex h-10 items-center rounded-full px-4 text-body font-medium text-ex-text lg lg--strong lg-hover lg-rim">
            New session
          </Link>
      }
    >
      <Segmented
        label="Backtest mode"
        value="replay"
        options={[
          { id: "replay", label: "Replay" },
          { id: "lab", label: "Strategy lab" },
        ]}
        onChange={(next) => next === "lab" && navigate("/backtest", { viewTransition: true })}
      />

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
        {sessions && !rows.length && (
          <div className="rounded-lg border border-dashed border-ex-border-strong p-8 text-center">
            <p className="text-control text-ex-text">No backtesting sessions yet.</p>
            <p className="mt-1 text-body text-ex-muted">Choose symbols, a date range and a balance, then replay the market bar by bar.</p>
            <Link to="/backtests/new" className="press relative mt-4 inline-flex h-10 items-center rounded-full px-4 text-body font-medium text-ex-text lg lg--strong lg-hover lg-rim">
              New session
            </Link>
          </div>
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto rounded-2xl border border-ex-border bg-ex-panel shadow-card">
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
                      <Link to={`/backtests/${s.id}`} onClick={(e) => e.stopPropagation()} className="rounded-full border border-ex-border px-3 py-1 text-label text-ex-text hover:bg-ex-hover">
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
    </Page>
  );
}
