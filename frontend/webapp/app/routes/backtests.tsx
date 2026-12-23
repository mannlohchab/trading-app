// Backtest → Replay → Dashboard: start something new, how you have been doing across sessions, and
// the sessions themselves.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { Route } from "./+types/backtests";
import { BarChart } from "../components/backtests/BarChart";
import { SessionList } from "../components/backtests/SessionList";
import { card, ErrorNote, Glyph, Heading } from "../components/backtests/ui";
import { Skeleton } from "../components/ui/Skeleton";
import { humanizeApiError } from "../lib/auth";
import { listSessions } from "../lib/backtests/api";
import { durationParts, fillMonths, getOverview, monthLabel, type Overview } from "../lib/backtests/history";
import { pct, symbolName, type ReplaySession } from "../lib/backtests/stats";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Backtest dashboard — TradingGurukul" }];
}

const PERIODS = [
  { id: "all", label: "Lifetime", days: 0 },
  { id: "7", label: "Last 7 days", days: 7 },
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "90", label: "Last 90 days", days: 90 },
  { id: "365", label: "Last 12 months", days: 365 },
];
const select = "h-9 rounded-full border border-ex-border bg-ex-panel px-3 text-body text-ex-text";

export default function DashboardPage() {
  const [sessions, setSessions] = useState<ReplaySession[] | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState("");
  const [period, setPeriod] = useState("all");

  const load = useCallback(() => {
    setError("");
    listSessions().then(setSessions).catch((e) => setError(humanizeApiError(e)));
  }, []);
  useEffect(load, [load]);

  // Reloaded when sessions change (a delete takes its trades with it).
  useEffect(() => {
    let alive = true;
    const days = PERIODS.find((p) => p.id === period)!.days;
    getOverview({ mode, from: days ? Date.now() - days * 86_400_000 : undefined })
      .then((o) => alive && setOverview(o))
      .catch((e) => alive && setError(humanizeApiError(e)));
    return () => {
      alive = false;
    };
  }, [mode, period, sessions]);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <ActionCard to="/backtests/new" icon="plus" title="Backtesting session" text="Start a session" highlight />
        <ActionCard to="/backtests/new?mode=prop" icon="trophy" title="Prop firm session" text="Start a challenge" />
        <ActionCard to="/backtest" icon="flask" title="Strategy lab" text="Test rules on history" />
      </div>

      <div className="relative z-20 mt-7 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-control font-semibold text-ex-text">Performance</h2>
        <select aria-label="Session type" value={mode} onChange={(e) => setMode(e.target.value)} className={select}>
          <option value="">All sessions</option>
          <option value="practice">Backtesting</option>
          <option value="prop">Prop firm</option>
        </select>
        <select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)} className={select}>
          {PERIODS.map((p) => (
            <option key={p.id} value={p.id}>{p.label}</option>
          ))}
        </select>
      </div>
      {error && <div className="mt-3"><ErrorNote message={error} onRetry={load} /></div>}
      {overview ? <Performance o={overview} /> : !error && <Skeleton className="mt-3 h-[360px] w-full rounded-2xl" />}

      {sessions ? <SessionList sessions={sessions} onChanged={load} /> : !error && <Skeleton className="mt-8 h-40 w-full rounded-2xl" />}
    </>
  );
}

function ActionCard({ to, icon, title, text, highlight = false }: { to: string; icon: "plus" | "trophy" | "flask"; title: string; text: string; highlight?: boolean }) {
  return (
    <Link to={to} className={`${card} press lg-hover flex items-center gap-4 p-4 ${highlight ? "!border-ex-accent-soft" : ""}`}>
      <span className="text-ex-accent-soft"><Glyph name={icon} size={22} /></span>
      <span>
        <span className="block text-control font-semibold text-ex-text">{title}</span>
        <span className="mt-0.5 block text-body text-ex-muted">{text}</span>
      </span>
    </Link>
  );
}

function Figure({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className={`${card} p-5`}>
      <h3 className="text-control text-ex-text">{title}</h3>
      <div className="mt-2 text-[28px] font-semibold tabular-nums leading-tight text-ex-text">{children}</div>
      {note && <div className="mt-2 text-label text-ex-muted">{note}</div>}
    </section>
  );
}

const Duration = ({ ms }: { ms: number }) => (
  <>
    {durationParts(ms).map(([n, unit]) => (
      <span key={unit} className="mr-2.5">
        {n}
        <span className="ml-0.5 text-body font-normal text-ex-muted">{unit}</span>
      </span>
    ))}
  </>
);

function Performance({ o }: { o: Overview }) {
  const months = useMemo(() => fillMonths(o.months, (month) => ({ month, active_ms: 0, trades: 0, wins: 0 })), [o.months]);
  const longest = Math.max(0, ...months.map((m) => m.active_ms));
  const unit = longest >= 3 * 3_600_000 ? { ms: 3_600_000, name: "h" } : { ms: 60_000, name: "m" };
  const buys = o.trades ? (o.buys / o.trades) * 100 : 0;
  return (
    <div className="mt-3 grid gap-4 lg:grid-cols-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:col-span-2">
        <Figure title="Time invested" note={o.tracked_since ? `Recorded since ${new Date(`${o.tracked_since}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : "Recorded from your next replay"}>
          <Duration ms={o.time_invested_ms} />
        </Figure>
        <Figure title="Historical time replayed">
          <Duration ms={o.historical_ms} />
        </Figure>
        <Figure
          title="Trades taken"
          note={
            o.trades > 0 && (
              <>
                <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden>
                  <span className="bg-ex-up" style={{ width: `${buys}%` }} />
                  <span className="flex-1 bg-ex-down" />
                </div>
                <p className="mt-1.5">
                  <span className="text-ex-up">{pct(buys, 1)} buys</span> · <span className="text-ex-down">{pct(100 - buys, 1)} sells</span>
                </p>
              </>
            )
          }
        >
          {o.trades.toLocaleString("en-US")}
        </Figure>
        <Figure title="Overall win rate" note={o.trades ? `${o.wins} of ${o.trades} trades won` : undefined}>
          {o.win_rate == null ? "—" : pct(o.win_rate * 100, 2)}
        </Figure>
      </div>
      <section className={`${card} p-5 lg:col-span-2`}>
        <Heading>Time invested by month</Heading>
        <div className="mt-4">
          <BarChart label="Time invested by month" data={months.map((m) => ({ label: monthLabel(m.month), value: m.active_ms / unit.ms }))} format={(v) => `${+v.toFixed(1)}${unit.name}`} />
        </div>
      </section>
      <section className={`${card} p-5 lg:col-span-2`}>
        <Heading>Win rate by month</Heading>
        <div className="mt-4">
          <BarChart
            label="Win rate by month"
            max={100}
            format={(v) => `${Math.round(v)}%`}
            data={months.map((m) => ({ label: monthLabel(m.month), value: m.trades ? (m.wins / m.trades) * 100 : 0, detail: `${monthLabel(m.month)}: ${m.trades ? `${Math.round((m.wins / m.trades) * 100)}% of ${m.trades} trades` : "no trades"}` }))}
          />
        </div>
      </section>
      <section className={`${card} p-5 lg:col-span-2`}>
        <Heading>Trades by symbol</Heading>
        <div className="mt-4">
          <BarChart label="Trades by symbol" horizontal format={(v) => String(Math.round(v))} data={o.symbols.map((s) => ({ label: symbolName(s.key), value: s.trades }))} />
        </div>
      </section>
    </div>
  );
}
