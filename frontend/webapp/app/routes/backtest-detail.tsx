import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import type { Route } from "./+types/backtest-detail";
import { AnalyticsView } from "../components/backtests/AnalyticsView";
import { Journal } from "../components/backtests/Journal";
import { EquityChart } from "../components/charts/EquityChart";
import { ApiError } from "../lib/api/client";
import { humanizeApiError } from "../lib/auth";
import { getSession, listSessionTrades, openInTerminal } from "../lib/backtests/api";
import { exportCsvUrl, getAnalytics, listPlaybooks, shareSession, shareUrl, unshareSession, type Analytics, type AnalyticsFilter, type Playbook } from "../lib/backtests/insights";
import { computeStats, equityCurve, liveTrades, money, pct, rFmt, shortDate, symbolName, type ReplaySession, type ReplayTrade, type SessionStats } from "../lib/backtests/stats";
import { toneOf } from "./backtests";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Backtest session — TradingGurukul" }];
}

const when = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });
const card = "rounded-2xl border border-ex-border bg-ex-panel p-5 shadow-card";

type Tab = "overview" | "trades" | "journal" | "analytics";
const TABS: [Tab, string][] = [
  ["overview", "Overview"],
  ["trades", "Trades"],
  ["journal", "Journal"],
  ["analytics", "Analytics"],
];

export default function BacktestDetailPage() {
  const { id = "" } = useParams();
  const [session, setSession] = useState<ReplaySession | null>(null);
  const [trades, setTrades] = useState<ReplayTrade[] | null>(null);
  const [error, setError] = useState<{ message: string; notFound: boolean } | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const reloadPlaybooks = () => listPlaybooks().then(setPlaybooks).catch(() => {});
  useEffect(() => {
    reloadPlaybooks();
  }, []);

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
    <div className="mx-auto w-full max-w-6xl px-5 py-6 md:px-2">
      <div className="text-label text-ex-muted">
        <Link to="/backtests" className="hover:text-ex-text">
          Backtest results
        </Link>
        {session && <> / {session.name}</>}
      </div>
      {error && (
        <p role="alert" className="mt-4 text-body text-ex-down">
          {error.notFound ? "This session does not exist or was deleted." : error.message}
        </p>
      )}
      {!error && (!session || !stats) && <p className="mt-4 text-body text-ex-muted">Loading…</p>}
      {session && stats && (
        <>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <h1 className="truncate text-[26px] font-semibold tracking-tight text-ex-text">{session.name}</h1>
              <span className="rounded-full border border-ex-border bg-ex-panel px-2.5 py-0.5 text-label text-ex-muted">
                <span className={`mr-1.5 inline-block size-1.5 rounded-full ${session.status === "ACTIVE" ? "bg-ex-up" : "bg-ex-muted"}`} />
                {session.mode === "prop" ? "Prop" : "Practice"} · {session.status.toLowerCase()}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ShareButton sessionId={session.id} initialToken={session.share_token ?? null} />
              <a href={exportCsvUrl(session.id)} download className="flex h-10 items-center rounded-full border border-ex-border bg-ex-panel px-4 text-body text-ex-text hover:bg-ex-panel-2">
                Export CSV
              </a>
              <a href={openInTerminal(session.id)} className="flex h-10 items-center rounded-full bg-ex-accent px-5 text-body font-medium text-white hover:bg-ex-accent-hover">
                Open in terminal
              </a>
            </div>
          </div>

          <div className="mt-4 inline-flex rounded-full border border-ex-border bg-ex-panel p-1 shadow-card" role="tablist">
            {TABS.map(([t, name]) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`h-8 rounded-full px-4 text-body ${tab === t ? "bg-ex-panel-2 font-medium text-ex-text" : "text-ex-muted hover:text-ex-text"}`}>
                {t === "trades" ? `Trades · ${stats.trades}` : name}
              </button>
            ))}
          </div>

          {tab === "overview" && <Overview session={session} stats={stats} curve={curve} rows={rows} onAllTrades={() => setTab("trades")} />}
          {tab === "trades" && <TradeTable session={session} rows={rows} />}
          {tab === "journal" && (
            <Journal
              sessionId={session.id}
              currency={session.currency}
              trades={rows}
              playbooks={playbooks}
              onTradeSaved={(t) => setTrades((all) => all && all.map((x) => (x.id === t.id ? { ...x, ...t } : x)))}
              onPlaybooksChanged={reloadPlaybooks}
            />
          )}
          {tab === "analytics" && <AnalyticsTab session={session} rows={rows} playbooks={playbooks} />}
        </>
      )}
    </div>
  );
}

function Overview({ session, stats, curve, rows, onAllTrades }: { session: ReplaySession; stats: SessionStats; curve: ReturnType<typeof equityCurve>; rows: ReplayTrade[]; onAllTrades: () => void }) {
  const c = session.currency;
  const target = session.prop_rules ? (session.starting_balance * session.prop_rules.profitTargetPct) / 100 : null;
  const progress = target ? Math.max(0, Math.min(1, stats.net / target)) : null;
  const avgWin = stats.wins ? stats.grossProfit / stats.wins : null;
  const avgLoss = stats.losses ? -stats.grossLoss / stats.losses : null;

  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-3">
      <div className="grid gap-4 lg:col-span-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <section className={card}>
            <Heading>Result</Heading>
            <div className="mt-3 flex items-baseline gap-3">
              <span className={`text-[34px] font-semibold leading-none tabular-nums ${toneOf(stats.net)}`}>{money(stats.net, c, true)}</span>
              <span className="rounded-full bg-ex-panel-2 px-2.5 py-0.5 text-label tabular-nums text-ex-muted">{pct((stats.net / session.starting_balance) * 100, 2)}</span>
            </div>
            <Rows
              rows={[
                ["Balance", money(session.starting_balance + stats.net, c)],
                ["Win rate", `${pct(stats.winRate, 1)} · ${stats.wins}W ${stats.losses}L`],
                ["Trades", String(stats.trades)],
                ["Profit factor", stats.profitFactor == null ? (stats.trades ? "∞" : "—") : stats.profitFactor.toFixed(2)],
              ]}
            />
          </section>
          <section className={card}>
            <Heading>Risk</Heading>
            <div className="mt-3 flex items-baseline gap-3">
              <span className="text-[34px] font-semibold leading-none tabular-nums text-ex-text">{stats.maxDrawdown ? money(-stats.maxDrawdown, c) : "—"}</span>
              <span className="rounded-full bg-ex-panel-2 px-2.5 py-0.5 text-label text-ex-muted">max drawdown{stats.maxDrawdown ? ` · ${pct(stats.maxDrawdownPct, 1)}` : ""}</span>
            </div>
            <Rows
              rows={[
                ["Expectancy", stats.expectancy == null ? "—" : `${money(stats.expectancy, c, true)} / trade`],
                ["Average R", rFmt(stats.avgR)],
                ["Average win", avgWin == null ? "—" : money(avgWin, c, true)],
                ["Average loss", avgLoss == null ? "—" : money(avgLoss, c, true)],
              ]}
            />
          </section>
        </div>

        <section className={card}>
          <div className="flex items-center justify-between">
            <Heading>Equity curve</Heading>
            <span className="text-label text-ex-muted">
              {shortDate(session.range_start)} – {shortDate(session.range_end)}
            </span>
          </div>
          <div className="mt-3">
            <EquityChart points={curve} currency={c} baseline={session.starting_balance} height={240} />
          </div>
        </section>

        <section className={card}>
          <div className="flex items-center justify-between">
            <Heading>Latest trades</Heading>
            {rows.length > 5 && (
              <button type="button" onClick={onAllTrades} className="rounded-full border border-ex-border px-3 py-1 text-label text-ex-text hover:bg-ex-panel-2">
                All {rows.length} trades
              </button>
            )}
          </div>
          {!rows.length ? (
            <p className="mt-3 text-body text-ex-muted">No closed trades in this session yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-ex-border">
              {rows.slice(0, 5).map((t) => (
                <TradeRow key={t.seq} trade={t} currency={c} />
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="grid content-start gap-4">
        <section className={card}>
          <Heading>Session</Heading>
          <Rows
            rows={[
              ["Symbols", session.symbols.map(symbolName).join(", ")],
              ["Range", `${shortDate(session.range_start)} – ${shortDate(session.range_end)}`],
              ["Replay clock", shortDate(session.clock_time)],
              ["Starting balance", money(session.starting_balance, c)],
              ["Mode", session.mode === "prop" ? "Prop firm" : "Practice"],
            ]}
          />
          {target && progress != null && session.prop_rules && (
            <div className="mt-4 rounded-xl bg-ex-panel-2 p-3">
              <div className="flex items-baseline justify-between text-label text-ex-muted">
                <span>Profit target</span>
                <span className="tabular-nums text-ex-text">
                  {money(Math.max(0, stats.net), c)} of {money(target, c)}
                </span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-ex-border">
                <div className="h-full rounded-full bg-ex-up" style={{ width: `${progress * 100}%` }} />
              </div>
              <p className="mt-2 text-micro text-ex-muted">
                Daily loss limit {session.prop_rules.maxDailyLossPct}% · total loss limit {session.prop_rules.maxTotalLossPct}%
              </p>
            </div>
          )}
        </section>

        <section className={card}>
          <Heading>Best and worst</Heading>
          {!stats.best && !stats.worst ? (
            <p className="mt-3 text-body text-ex-muted">No winning or losing trades yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-ex-border">
              {stats.best && <TradeRow trade={stats.best} currency={c} label="Best" />}
              {stats.worst && <TradeRow trade={stats.worst} currency={c} label="Worst" />}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h2 className="text-control font-semibold text-ex-text">{children}</h2>;
}

function Rows({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="mt-4 space-y-2.5 text-body">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-4">
          <dt className="text-ex-muted">{k}</dt>
          <dd className="text-right font-medium tabular-nums text-ex-text">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function TradeRow({ trade: t, currency, label }: { trade: ReplayTrade; currency: string; label?: string }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl text-label font-semibold ${t.side === "LONG" ? "bg-ex-up-dim text-ex-up" : "bg-ex-down-dim text-ex-down"}`}>{t.side === "LONG" ? "L" : "S"}</span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-body font-medium text-ex-text">
          {label ? `${label} · ` : ""}
          {symbolName(t.symbol_key)}
        </div>
        <div className="truncate text-micro text-ex-muted">
          {when(t.exit_time)}
          {t.exit_reason ? ` · ${t.exit_reason}` : ""}
        </div>
      </div>
      <div className="text-right">
        <div className={`text-body font-semibold tabular-nums ${toneOf(t.net)}`}>{money(t.net, currency, true)}</div>
        <div className="text-micro tabular-nums text-ex-muted">{rFmt(t.r_multiple)}</div>
      </div>
    </li>
  );
}

function TradeTable({ session, rows }: { session: ReplaySession; rows: ReplayTrade[] }) {
  if (!rows.length) return <p className="mt-4 text-body text-ex-muted">No closed trades in this session yet.</p>;
  return (
    <div className="mt-4 overflow-x-auto rounded-2xl border border-ex-border bg-ex-panel shadow-card">
      <table className="w-full min-w-[760px] text-body tabular-nums">
        <thead>
          <tr className="border-b border-ex-border text-micro uppercase tracking-wide text-ex-muted">
            <th className="px-4 py-3 text-left font-medium">#</th>
            <th className="px-3 py-3 text-left font-medium">Symbol</th>
            <th className="px-3 py-3 text-left font-medium">Side</th>
            <th className="px-3 py-3 text-left font-medium">Entered</th>
            <th className="px-3 py-3 text-left font-medium">Exited</th>
            <th className="px-3 py-3 text-right font-medium">Entry</th>
            <th className="px-3 py-3 text-right font-medium">Exit</th>
            <th className="px-3 py-3 text-right font-medium">R</th>
            <th className="px-4 py-3 text-right font-medium">Net</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.seq} className="border-t border-ex-border">
              <td className="px-4 py-2.5 text-ex-muted">{t.seq + 1}</td>
              <td className="px-3 py-2.5 font-medium text-ex-text">{symbolName(t.symbol_key)}</td>
              <td className={`px-3 py-2.5 ${t.side === "LONG" ? "text-ex-up" : "text-ex-down"}`}>{t.side === "LONG" ? "Long" : "Short"}</td>
              <td className="px-3 py-2.5 text-ex-muted">{when(t.entry_time)}</td>
              <td className="px-3 py-2.5 text-ex-muted">
                {when(t.exit_time)}
                {t.exit_reason ? ` · ${t.exit_reason}` : ""}
              </td>
              <td className="px-3 py-2.5 text-right">{t.entry_price}</td>
              <td className="px-3 py-2.5 text-right">{t.exit_price}</td>
              <td className="px-3 py-2.5 text-right">{rFmt(t.r_multiple)}</td>
              <td className={`px-4 py-2.5 text-right font-semibold ${toneOf(t.net)}`}>{money(t.net, session.currency, true)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Analytics with filters; the server computes everything so the share page and CSV agree with it. */
function AnalyticsTab({ session, rows, playbooks }: { session: ReplaySession; rows: ReplayTrade[]; playbooks: Playbook[] }) {
  const [filter, setFilter] = useState<AnalyticsFilter>({});
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState("");
  const tags = useMemo(() => [...new Set(rows.flatMap((t) => t.tags ?? []))].sort(), [rows]);
  const symbols = session.symbols;
  const names = useMemo(() => Object.fromEntries(playbooks.map((p) => [p.id, p.name])), [playbooks]);

  useEffect(() => {
    let alive = true;
    setError("");
    getAnalytics(session.id, filter)
      .then((a) => alive && setData(a))
      .catch((e) => alive && setError(humanizeApiError(e)));
    return () => {
      alive = false;
    };
  }, [session.id, filter]);

  const select = "h-9 rounded-full border border-ex-border bg-ex-panel px-3 text-body text-ex-text";
  const set = (patch: AnalyticsFilter) => setFilter((f) => ({ ...f, ...patch }));
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <select aria-label="Symbol" value={filter.symbol ?? ""} onChange={(e) => set({ symbol: e.target.value || undefined })} className={select}>
          <option value="">All symbols</option>
          {symbols.map((k) => <option key={k} value={k}>{symbolName(k)}</option>)}
        </select>
        <select aria-label="Side" value={filter.side ?? ""} onChange={(e) => set({ side: (e.target.value || undefined) as AnalyticsFilter["side"] })} className={select}>
          <option value="">Long and short</option>
          <option value="LONG">Long</option>
          <option value="SHORT">Short</option>
        </select>
        <select aria-label="Tag" value={filter.tag ?? ""} onChange={(e) => set({ tag: e.target.value || undefined })} className={select}>
          <option value="">All tags</option>
          {tags.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select aria-label="Playbook" value={filter.playbook ?? ""} onChange={(e) => set({ playbook: e.target.value || undefined })} className={select}>
          <option value="">All playbooks</option>
          {playbooks.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {Object.values(filter).some(Boolean) && (
          <button type="button" onClick={() => setFilter({})} className="h-9 rounded-full px-3 text-body text-ex-muted hover:text-ex-text">Clear</button>
        )}
      </div>
      {error && <p role="alert" className="mt-4 text-body text-ex-down">{error}</p>}
      {data ? <AnalyticsView analytics={data} currency={session.currency} startingBalance={session.starting_balance} playbookNames={names} /> : !error && <p className="mt-4 text-body text-ex-muted">Loading…</p>}
    </>
  );
}

/** Creates or revokes the public read-only link (analytics only; notes are never shared). */
function ShareButton({ sessionId, initialToken }: { sessionId: string; initialToken: string | null }) {
  const [token, setToken] = useState(initialToken);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const toggleOpen = async () => {
    if (open) return setOpen(false);
    setOpen(true);
    if (token) return;
    setBusy(true);
    try {
      setToken((await shareSession(sessionId)).share_token);
    } catch (e) {
      setError(humanizeApiError(e));
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    setBusy(true);
    try {
      await unshareSession(sessionId);
      setToken(null);
      setOpen(false);
    } catch (e) {
      setError(humanizeApiError(e));
    } finally {
      setBusy(false);
    }
  };
  const url = token ? shareUrl(token) : "";
  return (
    <div className="relative">
      <button type="button" onClick={toggleOpen} aria-expanded={open} className="flex h-10 items-center rounded-full border border-ex-border bg-ex-panel px-4 text-body text-ex-text hover:bg-ex-panel-2">
        {token ? "Shared" : "Share"}
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-2 w-80 rounded-2xl border border-ex-border bg-ex-panel p-4 shadow-card">
          <p className="text-body text-ex-text">Anyone with this link can see the analytics for this session. Trade notes and tags stay private.</p>
          {busy && <p className="mt-2 text-label text-ex-muted">Working…</p>}
          {error && <p role="alert" className="mt-2 text-label text-ex-down">{error}</p>}
          {token && (
            <>
              <input readOnly value={url} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} className="mt-3 w-full rounded-xl border border-ex-border bg-ex-panel-2 px-3 py-2 text-label text-ex-text" />
              <div className="mt-3 flex gap-2">
                <button type="button" onClick={() => navigator.clipboard.writeText(url).then(() => setCopied(true))} className="h-8 rounded-full bg-ex-accent px-4 text-label font-medium text-white hover:bg-ex-accent-hover">
                  {copied ? "Copied" : "Copy link"}
                </button>
                <button type="button" onClick={stop} disabled={busy} className="h-8 rounded-full border border-ex-border px-4 text-label text-ex-down hover:bg-ex-panel-2">
                  Stop sharing
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
