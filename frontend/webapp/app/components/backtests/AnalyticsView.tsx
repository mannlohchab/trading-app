import { useMemo, useState } from "react";
import { EquityChart } from "../charts/EquityChart";
import type { Analytics, BreakdownKind } from "../../lib/backtests/insights";
import { money, pct, rFmt } from "../../lib/backtests/stats";
import { formatUsd } from "../../lib/format";

const card = "lg lg-rim relative rounded-2xl p-5";
const tone = (n: number) => (n > 0 ? "text-ex-up" : n < 0 ? "text-ex-down" : "text-ex-text");

type Kind = BreakdownKind | "duration" | "exit";
const KINDS: [Kind, string][] = [
  ["weekday", "Weekday"],
  ["hour", "Hour"],
  ["session", "Session"],
  ["month", "Month"],
  ["symbol", "Symbol"],
  ["side", "Side"],
  ["tag", "Tag"],
  ["playbook", "Playbook"],
  ["duration", "Time held"],
  ["exit", "Closed by"],
];

type Tile = [label: string, value: string, tone?: string];

/** The analytics dashboard: headline numbers, equity, calendar P&L and breakdowns. Used by the owner, the public share page and the portfolio. */
export function AnalyticsView({
  analytics: a,
  currency,
  startingBalance,
  playbookNames,
  timezone,
  rMultiple = true,
  extraTiles = [],
}: {
  analytics: Analytics;
  currency: string;
  startingBalance: number;
  playbookNames?: Record<string, string>;
  timezone?: string;
  /** False for trades without a planned risk: shows the average win and loss instead of the average R. */
  rMultiple?: boolean;
  extraTiles?: Tile[];
}) {
  const s = a.summary;
  const curve = useMemo(() => a.equity.map((p) => ({ time: p.t, equity: p.balance })), [a.equity]);
  if (!s.trades) return <p className="mt-4 text-body text-ex-muted">No closed trades match these filters.</p>;
  const tiles: Tile[] = [
    ["Net P&L", money(s.net, currency, true), tone(s.net)],
    ["Return", pct(s.return_pct * 100, 2), tone(s.return_pct)],
    ["Win rate", `${pct(s.win_rate * 100, 1)} · ${s.wins}W ${s.losses}L`],
    ["Profit factor", s.profit_factor == null ? "∞" : s.profit_factor.toFixed(2)],
    ["Expectancy", money(s.expectancy, currency, true), tone(s.expectancy)],
    rMultiple ? ["Average R", rFmt(s.avg_r)] : ["Average win / loss", `${s.wins ? formatUsd(s.avg_win) : "—"} / ${s.losses ? `−${formatUsd(-s.avg_loss)}` : "—"}`],
    ["Max drawdown", s.max_drawdown ? `${money(-s.max_drawdown, currency)} · ${pct(s.max_drawdown_pct * 100, 1)}` : "—"],
    ["Streaks", `${s.max_win_streak} wins · ${s.max_loss_streak} losses`],
    ...extraTiles,
  ];
  return (
    <div className="mono-cells mono-bleed mt-4 grid gap-4">
      <div className="mono-cells grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map(([k, v, t]) => (
          <div key={k} className="lg lg-rim relative rounded-2xl p-4">
            <div className="text-micro uppercase tracking-wide text-ex-muted">{k}</div>
            <div className={`mt-1.5 text-[18px] font-semibold tabular-nums ${t ?? "text-ex-text"}`}>{v}</div>
          </div>
        ))}
      </div>
      <section className={card}>
        <h2 className="text-control font-semibold text-ex-text">Equity curve</h2>
        <div className="mt-3">
          <EquityChart points={curve} currency={currency} baseline={startingBalance} height={220} />
        </div>
      </section>
      <div className="mono-cells grid gap-4 lg:grid-cols-2">
        <CalendarPnl daily={a.daily} currency={currency} />
        <Breakdowns analytics={a} currency={currency} playbookNames={playbookNames} timezone={timezone} />
      </div>
    </div>
  );
}

/** Daily P&L as a month grid, one month at a time. */
function CalendarPnl({ daily, currency }: { daily: Analytics["daily"]; currency: string }) {
  const months = useMemo(() => [...new Set(daily.map((d) => d.date.slice(0, 7)))], [daily]);
  const [idx, setIdx] = useState(months.length - 1);
  const month = months[Math.min(idx, months.length - 1)]!;
  const byDate = new Map(daily.map((d) => [d.date, d]));
  const [y, m] = month.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const lead = (first + 6) % 7; // Monday first
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const max = Math.max(1, ...daily.filter((d) => d.date.startsWith(month)).map((d) => Math.abs(d.net)));
  const total = daily.filter((d) => d.date.startsWith(month)).reduce((t, d) => t + d.net, 0);
  return (
    <section className={card}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-control font-semibold text-ex-text">Calendar P&amp;L</h2>
        <div className="flex items-center gap-1.5 text-label text-ex-muted">
          <button type="button" aria-label="Previous month" disabled={idx <= 0} onClick={() => setIdx(idx - 1)} className="size-7 rounded-full border border-ex-border hover:bg-ex-panel-2 disabled:opacity-40">‹</button>
          <span className="min-w-28 text-center text-ex-text">{new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}</span>
          <button type="button" aria-label="Next month" disabled={idx >= months.length - 1} onClick={() => setIdx(idx + 1)} className="size-7 rounded-full border border-ex-border hover:bg-ex-panel-2 disabled:opacity-40">›</button>
        </div>
      </div>
      <p className={`mt-1 text-body font-medium tabular-nums ${tone(total)}`}>{money(total, currency, true)} this month</p>
      <div className="mt-3 grid grid-cols-7 gap-1 text-center text-micro text-ex-muted">
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <div key={d}>{d}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={`l${i}`} />)}
        {Array.from({ length: days }, (_, i) => {
          const date = `${month}-${String(i + 1).padStart(2, "0")}`;
          const d = byDate.get(date);
          const alpha = d ? 0.15 + 0.5 * (Math.abs(d.net) / max) : 0;
          return (
            <div key={date} title={d ? `${date}: ${money(d.net, currency, true)} · ${d.trades} trades` : date} className="flex aspect-square flex-col items-center justify-center rounded-lg border border-ex-border text-ex-text" style={d ? { backgroundColor: `color-mix(in srgb, ${d.net >= 0 ? "var(--color-ex-up)" : "var(--color-ex-down)"} ${Math.round(alpha * 100)}%, transparent)` } : undefined}>
              <span>{i + 1}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Breakdowns({ analytics: a, currency, playbookNames, timezone }: { analytics: Analytics; currency: string; playbookNames?: Record<string, string>; timezone?: string }) {
  const available = KINDS.filter(([k]) => a.breakdowns[k]?.length);
  const [kind, setKind] = useState<Kind>("weekday");
  const active = available.find(([k]) => k === kind)?.[0] ?? available[0]?.[0] ?? "weekday";
  const rows = a.breakdowns[active] ?? [];
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.net)));
  const label = (key: string) => (active === "playbook" ? (playbookNames?.[key] ?? "Deleted playbook") : key.split(":").pop() ?? key);
  return (
    <section className={card}>
      <h2 className="text-control font-semibold text-ex-text">Breakdown</h2>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {available.map(([k, name]) => (
          <button key={k} type="button" onClick={() => setKind(k)} aria-pressed={active === k} className={`h-7 rounded-full px-3 text-label ${active === k ? "bg-ex-accent text-ex-on-accent" : "border border-ex-border text-ex-muted hover:text-ex-text"}`}>
            {k === "hour" ? `Hour (${timezone || "UTC"})` : name}
          </button>
        ))}
      </div>
      <ul className="mt-3 space-y-2">
        {rows.map((r) => (
          <li key={r.key} className="text-body">
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-ex-text">{label(r.key)}</span>
              <span className="shrink-0 tabular-nums text-ex-muted">
                {r.trades} · {pct(r.win_rate * 100, 0)} · <span className={`font-medium ${tone(r.net)}`}>{money(r.net, currency, true)}</span>
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ex-panel-2">
              <div className={`h-full rounded-full ${r.net >= 0 ? "bg-ex-up" : "bg-ex-down"}`} style={{ width: `${(Math.abs(r.net) / max) * 100}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
