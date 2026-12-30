// Portfolio → Analytics: how the paper account's past trades went. One trade is one closed position.
// The filters live in the URL, so a view can be bookmarked and reloaded.
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Route } from "./+types/portfolio-analytics";
import { AnalyticsView } from "../components/backtests/AnalyticsView";
import { Badge, card, Checks, Empty, ErrorNote, FilterPill, Heading, Pager, primary, when } from "../components/backtests/ui";
import { PortfolioWaves } from "../components/bg/PortfolioWaves";
import { MonoFrame } from "../components/shell/MonoFrame";
import { PortfolioTabs } from "../components/portfolio/PortfolioTabs";
import { Page, Segmented } from "../components/shell/Page";
import { Skeleton } from "../components/ui/Skeleton";
import { fetchTradeAnalytics, type PastTrade, type TradeAnalytics } from "../lib/api/trade-analytics";
import { humanizeApiError } from "../lib/auth";
import { durationParts } from "../lib/backtests/history";
import { money, pct } from "../lib/backtests/stats";
import { useStyle } from "../lib/theme";
import { formatPaperPrice, formatPaperSize } from "../lib/paper-sizing";
import { useTradingStore } from "../lib/trading-store";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Portfolio analytics — TradingGurukul" }, { name: "description", content: "A breakdown of your past paper trades" }];
}

const DAY = 86_400_000;
const PERIODS = [
  { id: "7", label: "7 days" },
  { id: "30", label: "30 days" },
  { id: "90", label: "90 days" },
  { id: "all", label: "All time" },
] as const;
type Period = (typeof PERIODS)[number]["id"];

/** Two units at most: "2 d 4 hr". */
const duration = (ms: number) => (ms < 60_000 ? "Under 1 min" : durationParts(ms).slice(0, 2).map(([n, unit]) => `${n} ${unit}`).join(" "));

export default function PortfolioAnalyticsPage() {
  const { account, accountStatus, accountError } = useTradingStore();
  const [params, setParams] = useSearchParams();
  const [loaded, setLoaded] = useState<{ accountId: string; data: TradeAnalytics } | null>(null);
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);
  const mono = useStyle() === "mono";

  const get = (k: string) => params.get(k) ?? "";
  const period: Period = PERIODS.find((p) => p.id === get("period"))?.id ?? "all";
  const symbols = get("symbols");
  const side = get("side");
  const outcome = get("outcome");
  const page = Math.max(1, Math.floor(Number(get("page"))) || 1);
  const size = [10, 25, 50, 100].find((n) => n === Number(get("size"))) ?? 25;
  const set = (patch: Record<string, string>) =>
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
    );

  const accountId = account?.id;
  const data = loaded?.accountId === accountId ? loaded?.data : null;
  // Standard forex has no commission, so a close may only change the position list or realized P&L.
  const fees = account?.fees;
  const realized = account?.realizedPnl;
  const openPositions = account?.positions.map((p) => `${p.id}:${p.size}`).sort().join(",");
  useEffect(() => {
    if (!accountId) return;
    const abort = new AbortController();
    setError("");
    fetchTradeAnalytics(
      accountId,
      {
        symbols, side, outcome,
        from: period === "all" ? undefined : Date.now() - Number(period) * DAY,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        limit: size,
        offset: (page - 1) * size,
      },
      abort.signal,
    )
      .then((d) => !abort.signal.aborted && setLoaded({ accountId, data: d }))
      .catch((e) => !abort.signal.aborted && setError(humanizeApiError(e)));
    return () => abort.abort();
  }, [accountId, fees, realized, openPositions, symbols, side, outcome, period, page, size, round]);

  const filtered = !!(symbols || side || outcome || period !== "all");
  const choice = (key: string, value: string, label: string, options: [string, string][]) => (
    <FilterPill label={label} count={value ? 1 : 0}>
      {(close) =>
        options.map(([v, name]) => (
          <button key={v} type="button" aria-pressed={value === v} onClick={() => { set({ [key]: v }); close(); }} className={`block w-full rounded-md px-2 py-1.5 text-left text-body text-ex-text hover:bg-ex-hover ${value === v ? "bg-ex-hover" : ""}`}>
            {name}
          </button>
        ))
      }
    </FilterPill>
  );

  const s = data?.analytics.summary;
  const content = (
    <>
        {accountStatus === "error" ? (
          <ErrorNote message={`Your paper account couldn't be loaded${accountError ? `: ${accountError}` : "."} Retrying automatically…`} />
        ) : error && !data ? (
          <ErrorNote message={error} onRetry={() => setRound((n) => n + 1)} />
        ) : !data || !s ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Loading">
            {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[78px] rounded-2xl" />)}
          </div>
        ) : !data.allTrades ? (
          <Empty title="No past trades yet">
            <p>A trade shows up here once you close its position.</p>
            <Link to="/chart" className={`${primary} mt-4`}>Open the chart</Link>
          </Empty>
        ) : (
          <>
            <div className="relative z-20 flex flex-wrap items-center gap-2">
              <Segmented label="Period" value={period} options={[...PERIODS]} onChange={(p) => set({ period: p === "all" ? "" : p })} />
              <FilterPill label="Pairs" count={symbols.split(",").filter(Boolean).length}>
                {() => <Checks options={data.symbols.map((k) => ({ id: k, label: k }))} value={symbols.split(",").filter(Boolean)} onChange={(v) => set({ symbols: v.join(",") })} />}
              </FilterPill>
              {choice("side", side, "Side", [["", "Long and short"], ["LONG", "Long"], ["SHORT", "Short"]])}
              {choice("outcome", outcome, "Outcome", [["", "Wins and losses"], ["win", "Wins"], ["loss", "Losses"]])}
              {filtered && (
                <button type="button" onClick={() => set({ symbols: "", side: "", outcome: "", period: "" })} className="px-2 text-body text-ex-muted hover:text-ex-text">
                  Clear filters
                </button>
              )}
            </div>
            {error && <div className="mt-4"><ErrorNote message={error} onRetry={() => setRound((n) => n + 1)} /></div>}
            {!data.total ? (
              <div className="mt-4"><Empty title="No trade matches">Change or clear the filters.</Empty></div>
            ) : (
              <div className="[--lg-tint:var(--color-ex-panel)]">
                <p className="mt-4 text-label text-ex-muted">
                  {data.total} closed trade{data.total === 1 ? "" : "s"}, on a balance of {money(data.startingBalance, data.currency)}{period === "all" ? "" : " when the period began"}. Positions still open count once they are fully closed.
                </p>
                <AnalyticsView
                  analytics={data.analytics}
                  currency={data.currency}
                  startingBalance={data.startingBalance}
                  timezone="your time"
                  rMultiple={false}
                  extraTiles={[
                    ["Best trade", money(s.best, data.currency, true), s.best > 0 ? "text-ex-up" : undefined],
                    ["Worst trade", money(s.worst, data.currency, true), s.worst < 0 ? "text-ex-down" : undefined],
                    ["Average time held", data.averageHoldingMs == null ? "—" : duration(data.averageHoldingMs)],
                    ["Fees paid", money(data.fees, data.currency)],
                  ]}
                />
                <TradesTable data={data} onPage={(p) => set({ page: p > 1 ? String(p) : "" })} onSize={(n) => set({ size: String(n) })} />
              </div>
            )}
          </>
        )}
    </>
  );
  const tabs = <PortfolioTabs value="analytics" />;

  if (mono) {
    return (
      <MonoFrame title="Portfolio" icon="portfolio" tabs={tabs}>
        <div className="mono-body">{content}</div>
      </MonoFrame>
    );
  }

  return (
    <div className="relative h-full min-h-0">
      <PortfolioWaves />
      <Page title="Portfolio" subtitle="How your past paper trades went, after fees and overnight costs." actions={tabs}>
        {content}
      </Page>
    </div>
  );
}

const HEAD = ["Closed", "Pair", "Side", "Size", "Entry", "Exit", "Held", "Closed by", "Fees", "Overnight costs", "Net P&L", "Return"];
const RIGHT = new Set(["Size", "Entry", "Exit", "Fees", "Overnight costs", "Net P&L", "Return"]);

function TradesTable({ data, onPage, onSize }: { data: TradeAnalytics; onPage: (p: number) => void; onSize: (n: number) => void }) {
  return (
    <section className={`${card} mono-flat mono-bleed mt-4 overflow-hidden`}>
      <div className="px-5 pt-5"><Heading>Past trades</Heading></div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[1000px] text-body tabular-nums">
          <thead>
            <tr className="border-b border-ex-border text-ex-muted">
              {HEAD.map((h) => <th key={h} className={`whitespace-nowrap px-3 py-3 font-medium first:pl-5 last:pr-5 ${RIGHT.has(h) ? "text-right" : "text-left"}`}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {data.trades.map((t) => <Row key={t.id} trade={t} currency={data.currency} />)}
          </tbody>
        </table>
      </div>
      {data.total > 10 && (
        <div className="border-t border-ex-border">
          <Pager page={Math.floor(data.offset / data.limit) + 1} pages={Math.max(1, Math.ceil(data.total / data.limit))} size={data.limit} onPage={onPage} onSize={onSize} />
        </div>
      )}
    </section>
  );
}

function Row({ trade: t, currency }: { trade: PastTrade; currency: string }) {
  const cell = "whitespace-nowrap px-3 py-2.5 text-right";
  return (
    <tr className="border-t border-ex-border text-ex-text hover:bg-fg/[0.04]">
      <td className="whitespace-nowrap py-2.5 pl-5 pr-3" title={`Opened ${when(t.openedAt)}`}>{when(t.closedAt)}</td>
      <td className="px-3 py-2.5 font-semibold">{t.symbol}</td>
      <td className="px-3 py-2.5"><Badge tone={t.side === "LONG" ? "up" : "down"}>{t.side === "LONG" ? "Long" : "Short"}</Badge></td>
      <td className={cell}>{t.quantity == null ? "—" : formatPaperSize(t.quantity, t.symbol, t.exchange)}</td>
      <td className={cell}>{formatPaperPrice(t.entryPrice, t.symbol, t.exchange)}</td>
      <td className={cell}>{formatPaperPrice(t.exitPrice, t.symbol, t.exchange)}</td>
      <td className="whitespace-nowrap px-3 py-2.5">{duration(t.closedAt - t.openedAt)}</td>
      <td className="whitespace-nowrap px-3 py-2.5 text-ex-muted">{t.exit}</td>
      <td className={`${cell} text-ex-muted`}>{money(t.fees, currency)}</td>
      <td className={`${cell} text-ex-muted`}>{t.swap == null ? "—" : money(t.swap, currency)}</td>
      <td className={`${cell} font-medium ${t.netPnl > 0 ? "text-ex-up" : t.netPnl < 0 ? "text-ex-down" : ""}`}>{money(t.netPnl, currency, true)}</td>
      <td className={`${cell} pr-5`}>{t.returnPct == null ? "—" : pct(t.returnPct * 100, 2)}</td>
    </tr>
  );
}
