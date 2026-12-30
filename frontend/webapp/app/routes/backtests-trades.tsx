// Backtest → Replay → Trades: every closed trade and cancelled order across sessions, filtered,
// sorted and paged by the server. The filters live in the URL.
import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Route } from "./+types/backtests-trades";
import { Badge, card, Checks, Empty, ErrorNote, field, FilterPill, glassButton, Glyph, Pager, primary, roundButton, when } from "../components/backtests/ui";
import { useToast } from "../components/ui/Toast";
import { humanizeApiError } from "../lib/auth";
import { useReplayQuery } from "../lib/backtests/useReplayQuery";
import { listSessions } from "../lib/backtests/api";
import { formatWhen, useChartTimezone, zoneName } from "../lib/backtests/timezone";
import { listTrades, queryString, tagTrades, tradesCsvUrl, type TradeListRow } from "../lib/backtests/history";
import { money, pct, symbolName, type ReplaySession } from "../lib/backtests/stats";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Backtest trades — TradingGurukul" }];
}

const FILTERS = ["sessions", "status", "symbols", "side", "outcome", "tags"] as const;
const ENTRY = { market: "market", limit: "limit", stop: "stop", stop_limit: "stop limit" };

export default function TradesPage() {
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const [sessions, setSessions] = useState<ReplaySession[]>([]);
  const [selected, setSelected] = useState<string[]>([]);

  const get = (k: string) => params.get(k) ?? "";
  const many = (k: string) => get(k).split(",").filter(Boolean);
  const set = useCallback(
    (patch: Record<string, string>) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          if (!("page" in patch)) next.delete("page");
          for (const [k, v] of Object.entries(patch)) {
            if (v) next.set(k, v);
            else next.delete(k);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const query = params.toString() ? `?${params}` : "";

  useEffect(() => {
    listSessions().then(setSessions).catch(() => {});
  }, []);
  const load = useCallback(() => listTrades(query), [query]);
  const { data, error, retry } = useReplayQuery(load);
  const tz = useChartTimezone();
  useEffect(() => setSelected([]), [query, data]);

  const sort = get("sort") || "taken";
  const dir = get("dir") || "desc";
  const sortBy = (key: string) => set({ sort: key, dir: sort === key && dir === "desc" ? "asc" : "desc" });
  const filtered = FILTERS.some((k) => get(k));
  const rows = data?.rows ?? [];
  const closed = rows.filter((r) => r.status === "closed");
  const exportQuery = queryString(Object.fromEntries([...FILTERS, "sort", "dir"].map((k) => [k, get(k)])));

  const changeTags = async (add: string[], remove: string[]) => {
    try {
      const { updated } = await tagTrades(selected, add, remove);
      toast({ tone: "success", title: `Updated ${updated} trade${updated === 1 ? "" : "s"}` });
      setSelected([]);
      retry();
    } catch (e) {
      toast({ tone: "error", title: "Couldn't update tags", description: humanizeApiError(e) });
    }
  };

  const header = (key: string, label: string) => (
    <th aria-sort={sort === key ? (dir === "asc" ? "ascending" : "descending") : undefined} className="px-3 py-3 text-left font-medium">
      <button type="button" onClick={() => sortBy(key)} className="whitespace-nowrap hover:text-ex-text">
        {label} <span className={sort === key ? "text-ex-text" : "opacity-40"}>{sort === key ? (dir === "asc" ? "↑" : "↓") : "↕"}</span>
      </button>
    </th>
  );

  return (
    <>
      <div className="relative z-20 flex flex-wrap items-center gap-2">
        <FilterPill label="Sessions" count={many("sessions").length} width="w-64">
          {() => <Checks options={sessions.map((s) => ({ id: s.id, label: s.name }))} value={many("sessions")} onChange={(v) => set({ sessions: v.join(",") })} />}
        </FilterPill>
        <span className="mr-auto" />
        <a href={tradesCsvUrl(exportQuery)} download className={glassButton}>
          <Glyph name="download" /> Export
        </a>
        <button type="button" aria-label="Refresh" title="Refresh" onClick={retry} className={roundButton}>
          <Glyph name="refresh" />
        </button>
        <FilterPill label={<><Glyph name="edit" /> Tag selected</>} count={selected.length} align="right" width="w-64">
          {(close) => <TagEditor selected={selected.length} onApply={(add, remove) => { close(); void changeTags(add, remove); }} />}
        </FilterPill>
        <span className="ml-1 text-body text-ex-muted">Filter by</span>
        <FilterPill label="Basic" count={["status", "side", "outcome", "symbols"].filter((k) => get(k)).length} align="right">
          {() => (
            <>
              {(
                [
                  ["status", "Type", [["", "Closed and cancelled"], ["closed", "Closed"], ["cancelled", "Cancelled"]]],
                  ["side", "Side", [["", "Buy and sell"], ["BUY", "Buy"], ["SELL", "Sell"]]],
                  ["outcome", "Outcome", [["", "Wins and losses"], ["win", "Wins"], ["loss", "Losses"]]],
                ] as [string, string, [string, string][]][]
              ).map(([key, label, options]) => (
                <label key={key} className="mb-2 block px-2 text-label text-ex-muted">
                  {label}
                  <select value={get(key)} onChange={(e) => set({ [key]: e.target.value })} className={`${field} mt-1`}>
                    {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
                  </select>
                </label>
              ))}
              <p className="px-2 pb-1 text-label text-ex-muted">Assets</p>
              <Checks options={(data?.facets.symbols ?? []).map((k) => ({ id: k, label: symbolName(k) }))} value={many("symbols")} onChange={(v) => set({ symbols: v.join(",") })} />
            </>
          )}
        </FilterPill>
        <FilterPill label="Tags" count={many("tags").length} align="right">
          {() => <Checks options={(data?.facets.tags ?? []).map((t) => ({ id: t, label: t }))} value={many("tags")} onChange={(v) => set({ tags: v.join(",") })} empty="No tags yet." />}
        </FilterPill>
        {filtered && (
          <button type="button" onClick={() => setParams({}, { replace: true })} className="text-body text-ex-muted hover:text-ex-text">
            Clear filters
          </button>
        )}
      </div>

      <div className="mt-4">
        {error && <ErrorNote message={error} onRetry={retry} />}
        {!error && !data && <p className="text-body text-ex-muted">Loading…</p>}
        {data && !data.total && (
          <Empty title={filtered ? "No trade matches" : "No trades yet"}>
            {filtered ? "Change or clear the filters." : <><p>Trades you take in a replay session appear here.</p><Link to="/backtests/new" className={`${primary} mt-4`}>New session</Link></>}
          </Empty>
        )}
        {data && data.total > 0 && (
          <div className={`${card} mono-flat mono-bleed overflow-hidden`}>
            <div className="overflow-x-auto">
              <table className="replay-trades w-full min-w-[1080px] text-body tabular-nums">
                <thead>
                  <tr className="border-b border-ex-border text-ex-muted">
                    <th className="w-10 px-3 py-3">
                      <input type="checkbox" aria-label="Select all trades on this page" checked={closed.length > 0 && selected.length === closed.length} onChange={(e) => setSelected(e.target.checked ? closed.map((r) => r.id) : [])} className="size-4 accent-[var(--color-ex-accent)]" />
                    </th>
                    <th className="px-3 py-3 text-left font-medium">Journal</th>
                    <th className="px-3 py-3 text-left font-medium">Session</th>
                    <th className="px-3 py-3 text-left font-medium">Type</th>
                    {header("taken", "Entry date (real)")}
                    {header("chart", `Entry date (chart, ${zoneName(tz)})`)}
                    <th className="px-3 py-3 text-left font-medium">Asset</th>
                    <th className="px-3 py-3 text-left font-medium">Side</th>
                    <th className="px-3 py-3 text-left font-medium">Entry type</th>
                    {header("return", "Return")}
                    <th className="px-3 py-3 text-left font-medium">Return (%)</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <Row key={r.id} row={r} tz={tz} checked={selected.includes(r.id)} onCheck={(on) => setSelected(on ? [...selected, r.id] : selected.filter((x) => x !== r.id))} />
                  ))}
                </tbody>
              </table>
            </div>
            <div className="border-t border-ex-border">
              <Pager page={data.page} pages={Math.max(1, Math.ceil(data.total / data.page_size))} size={data.page_size} onPage={(p) => set({ page: String(p) })} onSize={(n) => set({ page_size: String(n) })} />
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function Row({ row: r, tz, checked, onCheck }: { row: TradeListRow; tz: string; checked: boolean; onCheck: (on: boolean) => void }) {
  const closed = r.status === "closed";
  return (
    <tr className="border-t border-ex-border hover:bg-fg/[0.04]">
      <td className="px-3 py-2.5 text-center">
        {closed && <input type="checkbox" aria-label="Select trade" checked={checked} onChange={(e) => onCheck(e.target.checked)} className="size-4 accent-[var(--color-ex-accent)]" />}
      </td>
      <td className="px-3 py-2.5">
        {closed && (
          <Link to={`/backtests/${r.session_id}?view=journal&trade=${r.id}`} aria-label="Open in journal" title="Journal" className={roundButton}>
            <Glyph name="journal" />
          </Link>
        )}
      </td>
      <td className="px-3 py-2.5">
        <Link to={`/backtests/${r.session_id}`} className="text-ex-text hover:text-ex-accent-soft">{r.session_name}</Link>
        {r.tags.length > 0 && <span className="block max-w-48 truncate text-micro text-ex-muted">{r.tags.join(", ")}</span>}
      </td>
      <td className="px-3 py-2.5"><Badge tone={closed ? "accent" : "down"}>{closed ? "Closed" : "Cancelled"}</Badge></td>
      <td className="whitespace-nowrap px-3 py-2.5">{when(r.taken_at)}</td>
      <td className="whitespace-nowrap px-3 py-2.5" title={zoneName(tz, r.chart_time)}>{formatWhen(r.chart_time, tz)}</td>
      <td className="px-3 py-2.5">{symbolName(r.symbol_key)}</td>
      <td className="px-3 py-2.5"><Badge tone={r.side === "BUY" ? "up" : "down"}>{r.side === "BUY" ? "Buy" : "Sell"}</Badge></td>
      <td className="px-3 py-2.5">{r.entry_type ? <Badge>{ENTRY[r.entry_type]}</Badge> : <span className="text-ex-muted">—</span>}</td>
      <td className="px-3 py-2.5">
        {r.net == null ? <span className="text-ex-muted">N/A</span> : <Badge tone={r.net > 0 ? "up" : r.net < 0 ? "down" : "muted"}>{r.net > 0 ? "↗" : r.net < 0 ? "↘" : ""} {money(r.net, r.currency)}</Badge>}
      </td>
      <td className="px-3 py-2.5">{r.return_pct == null ? <span className="text-ex-muted">N/A</span> : pct(r.return_pct * 100, 2)}</td>
    </tr>
  );
}

function TagEditor({ selected, onApply }: { selected: number; onApply: (add: string[], remove: string[]) => void }) {
  const [text, setText] = useState("");
  const tags = text.split(",").map((t) => t.trim()).filter(Boolean);
  if (!selected) return <p className="px-2 py-1.5 text-label text-ex-muted">Tick the trades to tag first.</p>;
  return (
    <div className="space-y-2 p-1">
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="breakout, news" aria-label="Tags, comma separated" maxLength={200} className={field} />
      <div className="flex gap-2">
        <button type="button" disabled={!tags.length} onClick={() => onApply(tags, [])} className={primary}>Add</button>
        <button type="button" disabled={!tags.length} onClick={() => onApply([], tags)} className={glassButton}>Remove</button>
      </div>
    </div>
  );
}
