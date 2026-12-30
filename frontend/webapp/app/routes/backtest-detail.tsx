// Backtest → Replay → Sessions: one session. Its setup and description, how it went (charts, key
// figures, recent trades), the journal, and the other attempts at the same setup.
import { formatWhen, useChartTimezone, zoneName } from "../lib/backtests/timezone";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { Route } from "./+types/backtest-detail";
import { Journal } from "../components/backtests/Journal";
import { confirmDelete, playSession } from "../components/backtests/sessionActions";
import { SessionCharts } from "../components/backtests/SessionCharts";
import { SessionDashboard } from "../components/backtests/SessionDashboard";
import { SessionSettings } from "../components/backtests/SessionSettings";
import { ShareButton } from "../components/backtests/ShareButton";
import { card, ErrorNote, FilterPill, glassButton, Glyph, Heading, Pager, PHASE, primary, roundButton, toneOf } from "../components/backtests/ui";
import { Segmented } from "../components/shell/Page";
import { ApiError } from "../lib/api/client";
import { humanizeApiError } from "../lib/auth";
import { getSession, listSessions, listSessionTrades, reattemptSession } from "../lib/backtests/api";
import { periodAverages, progressOf } from "../lib/backtests/history";
import { exportCsvUrl, getAnalytics, listPlaybooks, type Analytics, type Playbook } from "../lib/backtests/insights";
import { liveTrades, money, pct, rFmt, shortDate, symbolName, type ReplaySession, type ReplayTrade } from "../lib/backtests/stats";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Backtest session — TradingGurukul" }];
}

export default function SessionPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const journal = params.get("view") === "journal";
  const [session, setSession] = useState<ReplaySession | null>(null);
  const [all, setAll] = useState<ReplaySession[]>([]);
  const [trades, setTrades] = useState<ReplayTrade[] | null>(null);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [error, setError] = useState<{ message: string; notFound: boolean } | null>(null);
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);

  const reloadPlaybooks = useCallback(() => void listPlaybooks().then(setPlaybooks).catch(() => {}), []);
  useEffect(reloadPlaybooks, [reloadPlaybooks]);
  useEffect(() => {
    listSessions().then(setAll).catch(() => {});
  }, [id]);

  useEffect(() => {
    let alive = true;
    setSession(null);
    setTrades(null);
    setAnalytics(null);
    setError(null);
    setActionError("");
    setBusy(false);
    Promise.all([getSession(id), listSessionTrades(id), getAnalytics(id)])
      .then(([s, t, a]) => {
        if (!alive) return;
        setSession(s);
        setTrades(t);
        setAnalytics(a);
      })
      .catch((e) => alive && setError({ message: humanizeApiError(e), notFound: e instanceof ApiError && e.status === 404 }));
    return () => {
      alive = false;
    };
  }, [id]);

  const rows = useMemo(() => (trades ? liveTrades(trades).reverse() : []), [trades]);
  useEffect(() => {
    if (session) document.title = `${session.name} — TradingGurukul`;
  }, [session]);

  if (error) return <ErrorNote message={error.notFound ? "This session does not exist or was deleted." : error.message} />;
  if (!session || !analytics) return <p className="text-body text-ex-muted">Loading…</p>;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setActionError("");
    try {
      await fn();
    } catch (e) {
      setActionError(humanizeApiError(e));
    }
    setBusy(false);
  };
  const c = session.currency;
  const { daysLeft } = progressOf(session);
  const removeSession = () => run(async () => (await confirmDelete(session)) && navigate("/backtests"));
  const sessionActions = (
    <>
        <Link to="/backtests/new" className={primary}>
          <Glyph name="plus" /> New session
        </Link>
        <Link to={`/backtests/analytics?sessions=${id}${session.mode === "prop" ? "&mode=prop" : ""}`} className={glassButton}>
          Analytics
        </Link>
        <button type="button" onClick={() => setEditing(true)} className={glassButton}>
          Session settings
        </button>
        <button type="button" disabled={busy} onClick={removeSession} className={`${glassButton} !text-ex-down`}>
          Delete session
        </button>
    </>
  );
  const balance = session.starting_balance + analytics.summary.net;

  return (
    <>
      <div className="relative z-20 flex flex-wrap items-end gap-2">
        <div className="mr-auto">
          <p className="mb-1 text-label text-ex-muted">Select session</p>
          <FilterPill label={<span className="max-w-[32vw] sm:max-w-64 truncate font-medium">{session.name}</span>} width="w-80">
            {(close) =>
              all.map((s) => (
                <Link key={s.id} to={`/backtests/${s.id}`} onClick={close} aria-current={s.id === id ? "page" : undefined} className={`block rounded-lg px-2.5 py-2 hover:bg-ex-hover ${s.id === id ? "bg-ex-hover" : ""}`}>
                  <span className="block truncate text-body font-medium text-ex-text">{s.name}{s.attempt_no > 1 ? ` · attempt ${s.attempt_no}` : ""}</span>
                  <span className="block truncate text-micro text-ex-muted">
                    {s.symbols.map(symbolName).join(", ")} · {money(s.starting_balance + (s.stats?.net ?? 0), s.currency)} · {shortDate(s.range_start)} – {shortDate(s.range_end)}
                  </span>
                </Link>
              ))
            }
          </FilterPill>
        </div>
        <div className="sm:hidden">
          <FilterPill label="Actions" align="right">
            {(close) => (
              <div className="grid gap-2" onClick={close}>
                {sessionActions}
              </div>
            )}
          </FilterPill>
        </div>
        <div className="hidden flex-wrap gap-2 sm:flex">
          {sessionActions}
        </div>
      </div>
      {actionError && <p role="alert" className="mt-2 text-label text-ex-down">{actionError}</p>}

      <div className="mono-cells mono-bleed mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <section className={`${card} z-10 p-5 max-sm:p-3`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="truncate text-title font-semibold text-ex-text">{session.name}</h2>
              <p className="mt-1 text-body text-ex-muted">
                {session.mode === "prop" ? "Prop firm" : "Practice"} · {session.symbols.map(symbolName).join(", ")}
                {session.attempt_no > 1 ? ` · attempt ${session.attempt_no}` : ""}
                {session.status === "ARCHIVED" ? " · archived" : ""}
              </p>
            </div>
            <div className="sm:text-right">
              <p className="text-label text-ex-muted">Account balance</p>
              <p className="mt-1 text-[30px] max-sm:text-xl font-semibold leading-tight tabular-nums text-ex-text">{money(balance, c)}</p>
            </div>
          </div>
          <p className="mt-3 flex flex-wrap items-center gap-2 text-body font-medium text-ex-text">
            {shortDate(session.range_start)} – {shortDate(session.range_end)}
            <span className="inline-flex items-center gap-1.5 rounded-md bg-ex-accent/15 px-2 py-0.5 text-label">
              <span className={`size-1.5 rounded-full ${PHASE[session.phase].dot}`} />
              {session.phase === "finished" && session.finished_at ? `Finished ${shortDate(session.finished_at)}` : `${daysLeft} days remaining`}
            </span>
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy} onClick={() => run(() => playSession(session))} className={primary}>
              {session.phase === "ready" ? "Start session" : session.phase === "running" ? "Go to chart" : "Replay session"} <Glyph name="play" size={13} />
            </button>
            {session.phase === "finished" && (
              <button type="button" disabled={busy} onClick={() => run(async () => navigate(`/backtests/${(await reattemptSession(id)).id}`))} className={glassButton}>
                Re-attempt
              </button>
            )}
            {session.phase !== "ready" && (
              <>
                <ShareButton key={id} sessionId={id} initialToken={session.share_token ?? null} />
                <a href={exportCsvUrl(id)} download className={glassButton}>
                  Export CSV
                </a>
              </>
            )}
          </div>
        </section>
        <section className={`${card} p-5 max-sm:p-3 ${session.description ? "" : "max-sm:hidden"}`}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[20px] font-semibold text-ex-text">Description</h2>
            <button type="button" aria-label="Edit description" onClick={() => setEditing(true)} className={roundButton}>
              <Glyph name="edit" />
            </button>
          </div>
          <p className={`mt-3 whitespace-pre-wrap break-words text-body ${session.description ? "text-ex-text" : "text-ex-muted"}`}>
            {session.description || "Say what you are testing in this session."}
          </p>
        </section>
      </div>

      {session.phase === "ready" ? (
        <Ready session={session} />
      ) : (
        <>
          <div className="mt-5">
            <Segmented
              label="Session view"
              value={journal ? "journal" : "overview"}
              options={[
                { id: "overview", label: "Overview" },
                { id: "journal", label: "Journal" },
              ]}
              onChange={(v) => setParams(v === "journal" ? { view: "journal" } : {}, { replace: true })}
            />
          </div>
          {journal ? (
            <Journal
              key={id}
              sessionId={id}
              currency={c}
              trades={rows}
              initialTrade={params.get("trade")}
              playbooks={playbooks}
              onTradeSaved={(t) => setTrades((list) => list && list.map((x) => (x.id === t.id ? { ...x, ...t } : x)))}
              onPlaybooksChanged={reloadPlaybooks}
            />
          ) : (
            <Overview session={session} analytics={analytics} rows={rows} onJournal={() => setParams({ view: "journal" })} />
          )}
        </>
      )}
      {(session.attempts?.length ?? 0) > 1 && <Attempts session={session} />}
      {editing && <SessionSettings session={session} onClose={() => setEditing(false)} onSaved={(saved) => setSession((old) => ({ ...old, ...saved }))} />}
    </>
  );
}

function Overview({ session, analytics, rows, onJournal }: { session: ReplaySession; analytics: Analytics; rows: ReplayTrade[]; onJournal: () => void }) {
  const tz = useChartTimezone();
  const c = session.currency;
  const s = analytics.summary;
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(5);
  const average = periodAverages(analytics.daily);
  const reward = s.avg_loss ? s.avg_win / Math.abs(s.avg_loss) : null;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(page, pages);
  const gain = (v: number | null): [string, string] => (v == null ? ["—", "text-ex-text"] : [money(v, c, true), toneOf(v)]);
  const tiles: [string, [string, string], string][] = [
    ["Total P&L", s.trades ? gain(s.net) : gain(null), "Net of costs, over all closed trades."],
    ["Win rate", [s.trades ? pct(s.win_rate * 100, 0) : "—", "text-ex-text"], "Winning trades out of all closed trades."],
    ["Risk/Reward", [reward == null ? "—" : reward.toFixed(2), "text-ex-text"], "Average win divided by average loss."],
    ["Month gain/loss", gain(average.month), "Average over the months you traded."],
    ["Week gain/loss", gain(average.week), "Average over the weeks you traded."],
    ["Daily gain/loss", gain(average.day), "Average over the days you traded."],
  ];
  const practice = session.mode === "practice";
  const target = session.prop_rules ? (session.starting_balance * session.prop_rules.profitTargetPct) / 100 : null;

  return (
    <div className="mt-4 space-y-4">
      {practice && <SessionDashboard session={session} analytics={analytics} trades={rows} />}
      <SessionCharts analytics={analytics} currency={c} startingBalance={session.starting_balance} equity={!practice} />
      <div className={`mono-cells mono-bleed grid gap-3 md:grid-cols-3 ${practice ? "" : "grid-cols-2 xl:grid-cols-6"}`}>
        {/* The dashboard above already has the first three. */}
        {tiles.slice(practice ? 3 : 0).map(([name, [value, tone], help]) => (
          <div key={name} title={help} className={`${card} p-4`}>
            <p className="text-body text-ex-muted">{name}</p>
            <p className={`mt-1.5 break-words text-[18px] font-semibold leading-tight tabular-nums ${tone}`}>{value}</p>
          </div>
        ))}
      </div>
      {target != null && session.prop_rules && (
        <section className={`${card} p-5`}>
          <div className="flex items-baseline justify-between text-body">
            <Heading>Profit target</Heading>
            <span className="tabular-nums text-ex-text">{money(Math.max(0, s.net), c)} of {money(target, c)}</span>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-fg/[0.12]">
            <div className="h-full rounded-full bg-ex-up" style={{ width: `${Math.max(0, Math.min(1, s.net / target)) * 100}%` }} />
          </div>
          <p className="mt-2 text-label text-ex-muted">Daily loss limit {session.prop_rules.maxDailyLossPct}% · total loss limit {session.prop_rules.maxTotalLossPct}%</p>
        </section>
      )}
      <section className={`${card} mono-flat mono-bleed p-5`}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-control font-semibold text-ex-text">Recent trades</h2>
          {rows.length > 0 && (
            <Link to={`/backtests/trades?sessions=${session.id}`} className={glassButton}>
              All trades
            </Link>
          )}
          <button type="button" onClick={onJournal} className={glassButton}>
            <Glyph name="journal" /> Journal
          </button>
        </div>
        {!rows.length ? (
          <p className="mt-4 text-body text-ex-muted">No closed trades in this session yet.</p>
        ) : (
          <>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[520px] text-body tabular-nums">
                <thead>
                  <tr className="border-b border-ex-border text-left text-ex-muted">
                    <th className="px-2 py-2 font-medium">Entered ({zoneName(tz)})</th>
                    <th className="px-2 py-2 font-medium">Symbol</th>
                    <th className="px-2 py-2 font-medium">Side</th>
                    <th className="px-2 py-2 text-right font-medium">R</th>
                    <th className="px-2 py-2 text-right font-medium">Return</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice((at - 1) * size, at * size).map((t) => (
                    <tr key={t.seq} className="border-b border-ex-border last:border-0">
                      <td className="px-2 py-2.5">{formatWhen(t.entry_time, tz, true)}</td>
                      <td className="px-2 py-2.5">{symbolName(t.symbol_key)}</td>
                      <td className={`px-2 py-2.5 ${t.side === "LONG" ? "text-ex-up" : "text-ex-down"}`}>{t.side === "LONG" ? "Buy" : "Sell"}</td>
                      <td className="px-2 py-2.5 text-right">{rFmt(t.r_multiple)}</td>
                      <td className={`px-2 py-2.5 text-right font-semibold ${toneOf(t.net)}`}>{money(t.net, c, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={at} pages={pages} size={size} sizes={[5, 10, 25, 50]} onPage={setPage} onSize={(n) => { setSize(n); setPage(1); }} />
          </>
        )}
      </section>
    </div>
  );
}

/** Not started yet: the setup to check before pressing Start. */
function Ready({ session }: { session: ReplaySession }) {
  const c = session.currency;
  const costs = session.costs ?? {};
  const risk = session.risk ?? {};
  const num = (v: number | undefined, suffix = "") => (v == null ? "—" : `${v}${suffix}`);
  const rows: [string, string][] = [
    ["Starting balance", money(session.starting_balance, c)],
    ["Spread", num(costs.spread)],
    ["Commission per unit", num(costs.commissionPerLot)],
    ["Commission", num(costs.commissionPct, "%")],
    ["Default risk", num(risk.defaultRiskPct, "%")],
    ["Auto-breakeven", risk.autoBreakevenR ? `${risk.autoBreakevenR}R` : "Off"],
    ...(session.prop_rules
      ? ([
          ["Profit target", `${session.prop_rules.profitTargetPct}%`],
          ["Max daily loss", `${session.prop_rules.maxDailyLossPct}%`],
          ["Max total loss", `${session.prop_rules.maxTotalLossPct}%`],
        ] as [string, string][])
      : []),
  ];
  return (
    <section className={`${card} mt-4 p-5`}>
      <Heading>Ready to start</Heading>
      <p className="mt-2 max-w-3xl text-body text-ex-muted">
        Start session opens the terminal at {shortDate(session.range_start)}. Trade as the bars play forward; your progress saves as you go. Close the replay bar and choose Finish session when you are done, or the session finishes on its own at {shortDate(session.range_end)}.
      </p>
      <dl className="mt-4 grid gap-x-10 gap-y-2.5 text-body sm:grid-cols-2 lg:grid-cols-3">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-4">
            <dt className="text-ex-muted">{k}</dt>
            <dd className="font-medium tabular-nums text-ex-text">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Every attempt of this setup, so re-attempts can be compared. */
function Attempts({ session }: { session: ReplaySession }) {
  return (
    <section className={`${card} mt-4 p-5`}>
      <Heading>Attempts</Heading>
      <ul className="mt-2 divide-y divide-ex-border">
        {(session.attempts ?? []).map((a) => (
          <li key={a.id}>
            <Link to={`/backtests/${a.id}`} aria-current={a.id === session.id ? "page" : undefined} className={`flex items-center gap-3 rounded-xl px-2 py-2.5 ${a.id === session.id ? "bg-fg/[0.07]" : "hover:bg-fg/[0.04]"}`}>
              <span className="w-24 shrink-0 text-body font-medium text-ex-text">Attempt {a.attempt_no}</span>
              <span className="min-w-0 flex-1 truncate text-micro text-ex-muted">
                {PHASE[a.phase].label} · {a.stats.trades} trades{a.stats.trades ? ` · ${pct((a.stats.wins / a.stats.trades) * 100, 0)} won` : ""}
              </span>
              <span className={`text-body font-semibold tabular-nums ${toneOf(a.stats.net)}`}>{money(a.stats.net, session.currency, true)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
