import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import type { Route } from "./+types/backtest-detail";
import { EquityChart } from "../components/charts/EquityChart";
import { ArrowLeftIcon } from "../components/shell/icons";
import { ApiError } from "../lib/api/client";
import { humanizeApiError } from "../lib/auth";
import { getSession, listSessionTrades, openInTerminal } from "../lib/backtests/api";
import { computeStats, equityCurve, liveTrades, money, pct, rFmt, shortDate, symbolName, type ReplaySession, type ReplayTrade } from "../lib/backtests/stats";
import { toneOf } from "./backtests";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Backtest session — TradingGurukul" }];
}

const when = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });

export default function BacktestDetailPage() {
  const { id = "" } = useParams();
  const [session, setSession] = useState<ReplaySession | null>(null);
  const [trades, setTrades] = useState<ReplayTrade[] | null>(null);
  const [error, setError] = useState<{ message: string; notFound: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    setSession(null);
    setTrades(null);
    setError(null);
    Promise.all([getSession(id), listSessionTrades(id)])
      .then(([s, t]) => {
        if (!alive) return;
        setSession(s);
        setTrades(t);
      })
      .catch((e) => alive && setError({ message: humanizeApiError(e), notFound: e instanceof ApiError && e.status === 404 }));
    return () => {
      alive = false;
    };
  }, [id]);

  const stats = useMemo(() => (session && trades ? computeStats(trades, session.starting_balance) : null), [session, trades]);
  const curve = useMemo(() => (session && trades ? equityCurve(trades, session.starting_balance, session.range_start) : []), [session, trades]);
  const rows = useMemo(() => (trades ? liveTrades(trades).reverse() : []), [trades]);

  useEffect(() => {
    if (session) document.title = `${session.name} — TradingGurukul`;
  }, [session]);

  return (
    <div className="mx-auto w-full max-w-5xl px-5 py-8">
      <Link to="/backtests" className="inline-flex items-center gap-1.5 text-body text-ex-muted hover:text-ex-text">
        <ArrowLeftIcon size={14} /> Backtest results
      </Link>
      {error && (
        <p role="alert" className="mt-4 text-body text-ex-down">
          {error.notFound ? "This session does not exist or was deleted." : error.message}
        </p>
      )}
      {!error && (!session || !stats) && <p className="mt-4 text-body text-ex-muted">Loading…</p>}
      {session && stats && (
        <>
          <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="truncate text-[24px] font-semibold tracking-tight text-ex-text">{session.name}</h1>
              <p className="mt-1 text-body text-ex-muted">
                {session.symbols.map(symbolName).join(", ")} · {shortDate(session.range_start)} – {shortDate(session.range_end)} · {session.mode === "prop" ? "Prop" : "Practice"}
                {session.status !== "ACTIVE" && ` · ${session.status.toLowerCase()}`}
              </p>
            </div>
            <a href={openInTerminal(session.id)} className="flex h-9 items-center rounded-md bg-ex-accent px-3.5 text-body font-medium text-white hover:bg-ex-accent-hover">
              Open in terminal
            </a>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Net P&L" value={money(stats.net, session.currency, true)} sub={pct((stats.net / session.starting_balance) * 100, 2)} tone={toneOf(stats.net)} />
            <Stat label="Balance" value={money(session.starting_balance + stats.net, session.currency)} sub={`Started ${money(session.starting_balance, session.currency)}`} />
            <Stat label="Win rate" value={pct(stats.winRate, 1)} sub={`${stats.wins} won · ${stats.losses} lost`} />
            <Stat label="Trades" value={String(stats.trades)} />
            <Stat label="Profit factor" value={stats.profitFactor == null ? (stats.trades ? "∞" : "—") : stats.profitFactor.toFixed(2)} />
            <Stat label="Expectancy" value={stats.expectancy == null ? "—" : money(stats.expectancy, session.currency, true)} sub="per trade" tone={toneOf(stats.expectancy)} />
            <Stat label="Average R" value={rFmt(stats.avgR)} />
            <Stat label="Max drawdown" value={stats.maxDrawdown ? money(-stats.maxDrawdown, session.currency) : "—"} sub={stats.maxDrawdown ? pct(stats.maxDrawdownPct, 1) : undefined} tone={stats.maxDrawdown ? "text-ex-down" : ""} />
          </div>

          <section className="mt-6 rounded-xl border border-ex-border p-4">
            <h2 className="mb-2 text-control font-semibold text-ex-text">Equity curve</h2>
            <EquityChart points={curve} currency={session.currency} baseline={session.starting_balance} height={240} />
          </section>

          <section className="mt-6">
            <h2 className="mb-2 text-control font-semibold text-ex-text">Trades</h2>
            {!rows.length ? (
              <p className="text-body text-ex-muted">No closed trades in this session yet.</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-ex-border">
                <table className="w-full min-w-[760px] text-body tabular-nums">
                  <thead>
                    <tr className="bg-ex-panel-2 text-micro uppercase tracking-wide text-ex-muted">
                      <th className="px-3 py-2 text-left font-medium">#</th>
                      <th className="px-3 py-2 text-left font-medium">Symbol</th>
                      <th className="px-3 py-2 text-left font-medium">Side</th>
                      <th className="px-3 py-2 text-left font-medium">Entered</th>
                      <th className="px-3 py-2 text-left font-medium">Exited</th>
                      <th className="px-3 py-2 text-right font-medium">Entry</th>
                      <th className="px-3 py-2 text-right font-medium">Exit</th>
                      <th className="px-3 py-2 text-right font-medium">R</th>
                      <th className="px-3 py-2 text-right font-medium">Net</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((t) => (
                      <tr key={t.seq} className="border-t border-ex-border">
                        <td className="px-3 py-2 text-ex-muted">{t.seq + 1}</td>
                        <td className="px-3 py-2 font-medium text-ex-text">{symbolName(t.symbol_key)}</td>
                        <td className={`px-3 py-2 ${t.side === "LONG" ? "text-ex-up" : "text-ex-down"}`}>{t.side === "LONG" ? "Long" : "Short"}</td>
                        <td className="px-3 py-2 text-ex-muted">{when(t.entry_time)}</td>
                        <td className="px-3 py-2 text-ex-muted">{when(t.exit_time)}{t.exit_reason ? ` · ${t.exit_reason}` : ""}</td>
                        <td className="px-3 py-2 text-right">{t.entry_price}</td>
                        <td className="px-3 py-2 text-right">{t.exit_price}</td>
                        <td className="px-3 py-2 text-right">{rFmt(t.r_multiple)}</td>
                        <td className={`px-3 py-2 text-right font-semibold ${toneOf(t.net)}`}>{money(t.net, session.currency, true)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, sub, tone = "" }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-ex-border p-3.5">
      <div className="text-micro font-medium text-ex-muted">{label}</div>
      <div className={`mt-1 truncate text-price font-semibold tabular-nums text-ex-text ${tone}`}>{value}</div>
      {sub && <div className="mt-0.5 text-micro text-ex-muted">{sub}</div>}
    </div>
  );
}
