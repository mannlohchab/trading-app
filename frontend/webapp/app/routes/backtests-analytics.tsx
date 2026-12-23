// Backtest → Replay → Analytics: the figures across sessions. Filters are chosen, then applied; the
// applied ones live in the URL, so a view can be bookmarked and reloaded.
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Route } from "./+types/backtests-analytics";
import { AnalyticsView } from "../components/backtests/AnalyticsView";
import { ShareButton } from "../components/backtests/ShareButton";
import { Checks, Empty, ErrorNote, field, FilterPill, glassButton, Glyph, primary } from "../components/backtests/ui";
import { Segmented } from "../components/shell/Page";
import { humanizeApiError } from "../lib/auth";
import { listSessions } from "../lib/backtests/api";
import { analyticsCsvUrl, getCrossAnalytics, queryString, type CrossAnalytics } from "../lib/backtests/history";
import { listPlaybooks, type Playbook } from "../lib/backtests/insights";
import { money, symbolName, type ReplaySession } from "../lib/backtests/stats";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Backtest analytics — TradingGurukul" }];
}

type Filters = Record<string, string>;
const KEYS = ["sessions", "symbols", "side", "outcome", "tags", "playbook", "weekdays", "time_from", "time_to", "timezone", "from", "to"] as const;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ZONES = ["UTC", "America/New_York", "America/Chicago", "Europe/London", "Europe/Berlin", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];
const day = (ms: string) => (ms ? new Date(Number(ms)).toISOString().slice(0, 10) : "");

export default function AnalyticsPage() {
  const [params, setParams] = useSearchParams();
  const mode = params.get("mode") === "prop" ? "prop" : "practice";
  const currency = params.get("currency") ?? "";
  const applied = useMemo(() => Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? ""])) as Filters, [params]);
  const [draft, setDraft] = useState<Filters>(applied);
  useEffect(() => setDraft(applied), [applied]);

  const [data, setData] = useState<CrossAnalytics | null>(null);
  const [error, setError] = useState("");
  const [sessions, setSessions] = useState<ReplaySession[]>([]);
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  useEffect(() => {
    listSessions().then(setSessions).catch(() => {});
    listPlaybooks().then(setPlaybooks).catch(() => {});
  }, []);

  const query = queryString({ mode, currency, ...applied });
  useEffect(() => {
    let alive = true;
    setError("");
    getCrossAnalytics(query)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(humanizeApiError(e)));
    return () => {
      alive = false;
    };
  }, [query]);

  const many = (k: string) => (draft[k] ?? "").split(",").filter(Boolean);
  const set = (patch: Filters) => setDraft((d) => ({ ...d, ...patch }));
  const push = (next: Filters, nextMode = mode, nextCurrency = currency) =>
    setParams(new URLSearchParams(queryString({ mode: nextMode === "prop" ? "prop" : "", currency: nextCurrency, ...next })), { replace: true });
  const changed = KEYS.some((k) => (draft[k] ?? "") !== applied[k]);
  const active = KEYS.filter((k) => applied[k]);
  const names = useMemo(() => Object.fromEntries(playbooks.map((p) => [p.id, p.name])), [playbooks]);
  const zones = useMemo(() => [...new Set([Intl.DateTimeFormat().resolvedOptions().timeZone, ...ZONES])], []);
  const one = applied.sessions && !applied.sessions.includes(",") ? sessions.find((s) => s.id === applied.sessions) : undefined;

  const sessionName = (id: string) => data?.facets.sessions.find((s) => s.id === id)?.name ?? "session";
  const chip = (k: (typeof KEYS)[number]) => {
    const v = applied[k]!;
    const items = v.split(",");
    if (k === "sessions") return items.map(sessionName).join(", ");
    if (k === "symbols") return items.map(symbolName).join(", ");
    if (k === "side") return v === "LONG" ? "Long" : "Short";
    if (k === "outcome") return v === "win" ? "Wins" : "Losses";
    if (k === "playbook") return names[v] ?? "Strategy";
    if (k === "weekdays") return items.map((d) => DAYS[Number(d)]?.slice(0, 3)).join(", ");
    if (k === "time_from") return `From ${v}`;
    if (k === "time_to") return `Until ${v}`;
    if (k === "from") return `From ${day(v)}`;
    if (k === "to") return `To ${day(v)}`;
    return items.join(", ");
  };

  const choice = (key: string, label: string, options: [string, string][]) => (
    <FilterPill label={label} count={draft[key] ? 1 : 0}>
      {(close) =>
        options.map(([v, name]) => (
          <button key={v} type="button" aria-pressed={(draft[key] ?? "") === v} onClick={() => { set({ [key]: v }); close(); }} className={`block w-full rounded-md px-2 py-1.5 text-left text-body text-ex-text hover:bg-ex-hover ${(draft[key] ?? "") === v ? "bg-ex-hover" : ""}`}>
            {name}
          </button>
        ))
      }
    </FilterPill>
  );
  const checks = (key: string, label: string, options: { id: string; label: string }[], empty?: string) => (
    <FilterPill label={label} count={many(key).length} width="w-64">
      {() => <Checks options={options} value={many(key)} onChange={(v) => set({ [key]: v.join(",") })} empty={empty} />}
    </FilterPill>
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label="Session type"
          value={mode}
          options={[
            { id: "practice", label: "Sessions" },
            { id: "prop", label: "Prop firm" },
          ]}
          onChange={(m) => push({}, m, "")}
        />
        {data && data.currencies.length > 1 && (
          <label className="ml-auto flex items-center gap-2 text-body text-ex-muted">
            Currency
            <select value={data.currency} onChange={(e) => push(applied, mode, e.target.value)} className="h-9 rounded-full border border-ex-border bg-ex-panel px-3 text-body text-ex-text">
              {data.currencies.map((c) => <option key={c.currency} value={c.currency}>{c.currency} · {c.trades} trades</option>)}
            </select>
          </label>
        )}
      </div>

      <div className="relative z-20 mt-4 flex flex-wrap items-center gap-2">
        {checks("symbols", "Assets", (data?.facets.symbols ?? []).map((k) => ({ id: k, label: symbolName(k) })))}
        {choice("side", "Side", [["", "Long and short"], ["LONG", "Long"], ["SHORT", "Short"]])}
        {choice("outcome", "Outcome", [["", "Wins and losses"], ["win", "Wins"], ["loss", "Losses"]])}
        {checks("tags", "Tags", (data?.facets.tags ?? []).map((t) => ({ id: t, label: t })), "No tags yet.")}
        {checks("sessions", "Session", (data?.facets.sessions ?? []).map((s) => ({ id: s.id, label: s.name })))}
        {choice("playbook", "Strategy", [["", "Any strategy"], ...playbooks.map((p) => [p.id, p.name] as [string, string])])}
        {checks("weekdays", "Day", [1, 2, 3, 4, 5, 6, 0].map((d) => ({ id: String(d), label: DAYS[d]! })))}
        <FilterPill label="Time" count={draft.time_from || draft.time_to ? 1 : 0}>
          {() => (
            <div className="space-y-2 p-1">
              {(["time_from", "time_to"] as const).map((k) => (
                <label key={k} className="block text-label text-ex-muted">
                  {k === "time_from" ? "Entered from" : "Entered until"}
                  <input type="time" value={draft[k] ?? ""} onChange={(e) => set({ [k]: e.target.value })} className={`${field} mt-1`} />
                </label>
              ))}
            </div>
          )}
        </FilterPill>
        {choice("timezone", "Timezone", [["", "UTC (default)"], ...zones.filter((z) => z !== "UTC").map((z) => [z, z] as [string, string])])}
        <FilterPill label="Backtesting date" count={draft.from || draft.to ? 1 : 0}>
          {() => (
            <div className="space-y-2 p-1">
              <label className="block text-label text-ex-muted">
                From
                <input type="date" value={day(draft.from ?? "")} onChange={(e) => set({ from: e.target.value ? String(Date.parse(`${e.target.value}T00:00:00Z`)) : "" })} className={`${field} mt-1`} />
              </label>
              <label className="block text-label text-ex-muted">
                To
                <input type="date" value={day(draft.to ?? "")} onChange={(e) => set({ to: e.target.value ? String(Date.parse(`${e.target.value}T23:59:59.999Z`)) : "" })} className={`${field} mt-1`} />
              </label>
            </div>
          )}
        </FilterPill>
        <span className="mr-auto" />
        <button type="button" disabled={!changed} onClick={() => push(draft)} className={primary}>Apply</button>
        <a href={analyticsCsvUrl(query)} download aria-label="Download CSV" title="Download CSV" className={glassButton}>
          <Glyph name="download" />
        </a>
        {one && one.phase !== "ready" && <ShareButton key={one.id} sessionId={one.id} initialToken={one.share_token ?? null} />}
      </div>

      {active.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {active.map((k) => (
            <button key={k} type="button" onClick={() => push({ ...applied, [k]: "" })} aria-label={`Remove filter ${chip(k)}`} className="max-w-72 truncate rounded-full bg-fg/[0.08] px-3 py-1 text-label text-ex-text hover:bg-fg/[0.14]">
              {chip(k)} <span className="text-ex-muted">×</span>
            </button>
          ))}
          <button type="button" onClick={() => push({})} className="ml-auto flex items-center gap-1.5 text-body text-ex-muted hover:text-ex-text">
            <Glyph name="trash" /> Clear filters
          </button>
        </div>
      )}

      {error && <div className="mt-4"><ErrorNote message={error} /></div>}
      {!error && !data && <p className="mt-4 text-body text-ex-muted">Loading…</p>}
      {data && !data.currencies.length ? (
        <div className="mt-4">
          <Empty title="No session analytics yet">
            <p>Take a few trades in a {mode === "prop" ? "prop firm" : "backtesting"} session and your performance shows up here.</p>
            <Link to={`/backtests/new${mode === "prop" ? "?mode=prop" : ""}`} className={`${primary} mt-4`}>New session</Link>
          </Empty>
        </div>
      ) : (
        data && (
          <>
            <p className="mt-4 text-label text-ex-muted">
              {data.analytics.summary.trades} trade{data.analytics.summary.trades === 1 ? "" : "s"} from {data.sessions} session{data.sessions === 1 ? "" : "s"}, on {money(data.starting_balance, data.currency)} of starting balance, in the order you took them.
              {one && one.phase !== "ready" && " The share link shows this session without these filters."}
            </p>
            <AnalyticsView analytics={data.analytics} currency={data.currency} startingBalance={data.starting_balance} playbookNames={names} timezone={applied.timezone} />
          </>
        )
      )}
    </>
  );
}
