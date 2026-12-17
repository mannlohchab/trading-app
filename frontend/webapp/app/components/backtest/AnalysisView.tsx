// The full testing analysis of one backtest run: the robustness score and the checks behind it,
// headline numbers, equity/drawdown and price-with-trades charts, risk and trade statistics, the
// monthly returns heatmap, the trade return distribution, Monte Carlo ranges, results by side and
// exit reason, the trade list, and the run's assumptions. Every number comes from the backend's
// analysis of the stored run; nothing is recomputed here.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getTrades, type BacktestAnalysis, type BacktestRun, type CheckStatus, type RunTrade } from "../../lib/api/backtest";
import { formatPct, formatPrice, formatUsd } from "../../lib/format";
import { Segmented } from "../shell/Page";
import { Skeleton } from "../ui/Skeleton";
import { hasReplayCommand, onReplayCommand } from "../../lib/run-replay";
import { EquityChart, PriceTradesChart, RangeBar, ReturnHistogram } from "./charts";
import { RunReplay } from "./RunReplay";

// ---- Formatting -----------------------------------------------------------------------------------

const money = (v: number | null | undefined, digits = 2) => (v == null || !Number.isFinite(v) ? "—" : `${v < 0 ? "−" : ""}${formatUsd(Math.abs(v), digits)}`);
const signedMoney = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${formatUsd(Math.abs(v), 2)}`);
const pct = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(2)}%`);
const ratio = (v: number | null | undefined, digits = 2) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(digits));
const tone = (v: number | null | undefined) => (v == null || v === 0 ? "text-ex-text" : v > 0 ? "text-ex-up" : "text-ex-down");

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  const d = Math.floor(h / 24);
  return `${d}d${h % 24 ? ` ${h % 24}h` : ""}`;
}

export const formatDate = (ms: number) => new Date(ms).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
const formatStamp = (ms: number) =>
  new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });

const VERDICT: Record<BacktestAnalysis["verdict"], { label: string; color: string; blurb: string }> = {
  robust: { label: "Robust", color: "var(--color-ex-up)", blurb: "Passes most robustness checks. Still forward-test it on paper before trusting it." },
  promising: { label: "Promising", color: "var(--color-aurora-teal)", blurb: "Has an edge on this data, with weak spots worth fixing before relying on it." },
  fragile: { label: "Fragile", color: "var(--color-ex-star)", blurb: "Profitable here, but the edge looks thin or unstable." },
  unprofitable: { label: "Unprofitable", color: "var(--color-ex-down)", blurb: "Lost money on this data. Change the rules before testing further." },
  insufficient_data: { label: "Not enough trades", color: "var(--color-ex-muted)", blurb: "Too few trades to judge. Test a longer period or a faster timeframe." },
};

// ---- Building blocks ------------------------------------------------------------------------------

function Card({ title, action, children, className = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`surface spotlight spotlight--edge min-w-0 rounded-2xl ${className}`}>
      {(title || action) && (
        <header className="flex min-h-11 flex-wrap items-center gap-2 px-5 pt-3">
          {title && <h3 className="text-control font-semibold text-ex-text">{title}</h3>}
          {action && <div className="ml-auto flex items-center gap-2">{action}</div>}
        </header>
      )}
      <div className="p-5 pt-3">{children}</div>
    </section>
  );
}

function Kpi({ label, value, hint, valueClass = "text-ex-text" }: { label: string; value: ReactNode; hint?: ReactNode; valueClass?: string }) {
  return (
    <div className="surface spotlight min-w-0 rounded-2xl px-4 py-3.5">
      <div className="truncate text-label text-ex-muted">{label}</div>
      <div className={`mt-1 truncate font-mono text-[20px] font-semibold tracking-tight ${valueClass}`}>{value}</div>
      {hint && <div className="mt-0.5 truncate text-micro text-ex-muted">{hint}</div>}
    </div>
  );
}

function Rows({ rows }: { rows: [string, ReactNode, string?][] }) {
  return (
    <dl className="divide-y divide-ex-border">
      {rows.map(([label, value, help]) => (
        <div key={label} className="flex items-baseline justify-between gap-3 py-1.5" title={help}>
          <dt className="text-body text-ex-muted">{label}</dt>
          <dd className="text-right font-mono text-body text-ex-text">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const CHECK_ICON: Record<CheckStatus, { path: string; cls: string; label: string }> = {
  pass: { path: "M5 12.5l4.5 4.5L19 7.5", cls: "bg-ex-up/15 text-ex-up", label: "Pass" },
  warn: { path: "M12 7v6M12 16.5v.5", cls: "bg-ex-star/15 text-ex-star", label: "Caution" },
  fail: { path: "M7 7l10 10M17 7 7 17", cls: "bg-ex-down/15 text-ex-down", label: "Fail" },
};

function ScoreRing({ score, color }: { score: number; color: string }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative size-[124px] shrink-0">
      <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden>
        <circle cx="60" cy="60" r={r} fill="none" stroke="var(--color-ex-border-strong)" strokeWidth="9" />
        <circle
          cx="60"
          cy="60"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="9"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - score / 100)}
          className="score-ring"
          style={{ "--ring-from": c } as React.CSSProperties}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center">
        <div className="text-center">
          <div className="font-mono text-[32px] font-semibold leading-none tracking-tight text-ex-text">{score}</div>
          <div className="mt-1 text-micro text-ex-muted">of 100</div>
        </div>
      </div>
    </div>
  );
}

// ---- Sections -------------------------------------------------------------------------------------

function VerdictCard({ a, onExplain }: { a: BacktestAnalysis; onExplain?: () => void }) {
  const v = VERDICT[a.verdict];
  return (
    <section className="surface spotlight spotlight--aurora relative overflow-hidden rounded-2xl p-5">
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-64 rounded-full opacity-25 blur-3xl" style={{ background: v.color }} />
      <div className="relative flex flex-wrap items-center gap-5">
        <ScoreRing score={a.score} color={v.color} />
        <div className="min-w-[220px] flex-1">
          <div className="text-label font-medium uppercase tracking-[0.08em] text-ex-muted">Robustness verdict</div>
          <div className="mt-1 font-display text-[26px] font-semibold tracking-tight" style={{ color: v.color }}>
            {v.label}
          </div>
          <p className="mt-1 text-body text-ex-text">{a.headline}</p>
          <p className="mt-1 text-label text-ex-muted">{v.blurb}</p>
          {onExplain && (
            <button type="button" onClick={onExplain} className="press sheen mt-3 rounded-full bg-fg/[0.08] px-3.5 py-1.5 text-label font-medium text-ex-text hover:bg-fg/[0.12]">
              Explain this with TradingGurukul AI
            </button>
          )}
        </div>
      </div>
      <ul className="relative mt-5 grid gap-2 @2xl:grid-cols-2">
        {a.checks.map((c) => {
          const icon = CHECK_ICON[c.status];
          return (
            <li key={c.id} className="flex gap-2.5 rounded-xl bg-fg/[0.03] p-2.5">
              <span className={`grid size-6 shrink-0 place-items-center rounded-full ${icon.cls}`} title={icon.label}>
                <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d={icon.path} />
                </svg>
                <span className="sr-only">{icon.label}</span>
              </span>
              <div className="min-w-0">
                <div className="text-label font-semibold text-ex-text">{c.label}</div>
                <div className="text-label text-ex-muted">{c.detail}</div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function MonthlyHeatmap({ a }: { a: BacktestAnalysis }) {
  if (!a.monthly.length) return <p className="py-6 text-center text-body text-ex-muted">No full months in this run.</p>;
  const years = [...new Set(a.monthly.map((m) => m.year))];
  const max = Math.max(...a.monthly.map((m) => Math.abs(m.returnPercent)), 0.01);
  const cell = (v: number | undefined) => {
    if (v === undefined) return { background: "transparent" };
    const strength = Math.round(12 + (Math.abs(v) / max) * 58);
    return { background: `color-mix(in srgb, var(--color-ex-${v >= 0 ? "up" : "down"}) ${strength}%, transparent)` };
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] table-fixed border-separate border-spacing-[3px] text-center font-mono text-micro">
        <thead>
          <tr className="text-ex-muted">
            <th className="w-10 text-left font-normal">Year</th>
            {MONTHS.map((m) => (
              <th key={m} className="font-normal">
                {m}
              </th>
            ))}
            <th className="w-16 font-semibold text-ex-text">Year</th>
          </tr>
        </thead>
        <tbody>
          {years.map((y) => {
            const yearly = a.yearly.find((x) => x.year === y)?.returnPercent;
            return (
              <tr key={y}>
                <td className="text-left text-ex-muted">{y}</td>
                {MONTHS.map((_, i) => {
                  const v = a.monthly.find((m) => m.year === y && m.month === i + 1)?.returnPercent;
                  return (
                    <td key={i} className="h-8 rounded-md text-ex-text" style={cell(v)} title={v === undefined ? undefined : `${MONTHS[i]} ${y}: ${formatPct(v)}`}>
                      {v === undefined ? "" : v.toFixed(1)}
                    </td>
                  );
                })}
                <td className={`h-8 rounded-md font-semibold ${tone(yearly)}`}>{yearly === undefined ? "" : formatPct(yearly)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BreakdownTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <table className="w-full text-body">
      <thead>
        <tr className="text-label text-ex-muted">
          {head.map((h, i) => (
            <th key={h} className={`pb-1.5 font-normal ${i ? "text-right" : "text-left"}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-ex-border">
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, k) => (
              <td key={k} className={`py-1.5 ${k ? "text-right font-mono" : "text-ex-text"}`}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MonteCarloCard({ a }: { a: BacktestAnalysis }) {
  const mc = a.monteCarlo;
  if (!mc) return <p className="py-6 text-center text-body text-ex-muted">Monte Carlo needs at least 5 closed trades.</p>;
  const ret = mc.finalReturnPercent;
  const lo = Math.min(ret.p5, a.performance.totalReturnPercent, 0);
  const hi = Math.max(ret.p95, a.performance.totalReturnPercent, 0);
  const pad = (hi - lo) * 0.08 || 1;
  const dd = mc.maxDrawdownPercent;
  return (
    <div className="space-y-5">
      <p className="text-label text-ex-muted">
        {mc.runs.toLocaleString()} reshuffles of the {mc.tradesPerRun} trades, drawn with replacement. The dot is this backtest; the box holds the middle half of outcomes.
      </p>
      <RangeBar label="Final return" spread={ret} actual={a.performance.totalReturnPercent} domain={[lo - pad, hi + pad]} />
      <RangeBar label="Worst drawdown" spread={dd} domain={[0, Math.max(dd.p95, a.risk.maxDrawdownPercent) * 1.1 || 1]} invert />
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-fg/[0.03] p-3">
          <div className="text-label text-ex-muted">Chance of losing money</div>
          <div className={`mt-0.5 font-mono text-[18px] font-semibold ${mc.probabilityOfLossPercent > 30 ? "text-ex-down" : mc.probabilityOfLossPercent > 10 ? "text-ex-star" : "text-ex-up"}`}>
            {mc.probabilityOfLossPercent.toFixed(1)}%
          </div>
        </div>
        <div className="rounded-xl bg-fg/[0.03] p-3">
          <div className="text-label text-ex-muted">Chance of a 50%+ drawdown</div>
          <div className={`mt-0.5 font-mono text-[18px] font-semibold ${mc.probabilityOfRuinPercent > 5 ? "text-ex-down" : "text-ex-text"}`}>{mc.probabilityOfRuinPercent.toFixed(1)}%</div>
        </div>
      </div>
    </div>
  );
}

const PAGE = 25;

function TradesTable({ runId, quote }: { runId: string; quote: string }) {
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ total: number; trades: RunTrade[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    setError(null);
    getTrades(runId, PAGE, offset, abort.signal)
      .then(setData)
      .catch((e) => !abort.signal.aborted && setError(e instanceof Error ? e.message : "Could not load trades."));
    return () => abort.abort();
  }, [runId, offset]);
  if (error) return <p className="py-6 text-center text-body text-ex-down">{error}</p>;
  if (!data) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (!data.total) return <p className="py-6 text-center text-body text-ex-muted">No closed trades.</p>;
  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-body">
          <thead>
            <tr className="text-left text-label text-ex-muted">
              <th className="pb-2 font-normal">#</th>
              <th className="pb-2 font-normal">Side</th>
              <th className="pb-2 font-normal">Entry (UTC)</th>
              <th className="pb-2 font-normal">Exit (UTC)</th>
              <th className="pb-2 text-right font-normal">Entry</th>
              <th className="pb-2 text-right font-normal">Exit</th>
              <th className="pb-2 text-right font-normal">P/L {quote}</th>
              <th className="pb-2 text-right font-normal">Return</th>
              <th className="pb-2 pl-4 font-normal">Exit reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ex-border">
            {data.trades.map((t, i) => {
              const profit = t.profit === null ? null : Number(t.profit);
              const ret = t.profitPercent === undefined ? null : Number(t.profitPercent);
              return (
                <tr key={t.id} className="hover:bg-fg/[0.03]">
                  <td className="py-1.5 font-mono text-ex-muted">{offset + i + 1}</td>
                  <td className={`py-1.5 text-label font-semibold ${t.side === "SHORT" || t.side === "SELL" ? "text-ex-down" : "text-ex-up"}`}>{t.side === "SELL" ? "SHORT" : t.side === "BUY" ? "LONG" : t.side}</td>
                  <td className="py-1.5 font-mono text-label text-ex-text-2">{formatStamp(t.entryTime)}</td>
                  <td className="py-1.5 font-mono text-label text-ex-text-2">{t.exitTime ? formatStamp(t.exitTime) : "open"}</td>
                  <td className="py-1.5 text-right font-mono">{formatPrice(Number(t.entryPrice))}</td>
                  <td className="py-1.5 text-right font-mono">{t.exitPrice ? formatPrice(Number(t.exitPrice)) : "—"}</td>
                  <td className={`py-1.5 text-right font-mono ${tone(profit)}`}>{signedMoney(profit)}</td>
                  <td className={`py-1.5 text-right font-mono ${tone(ret)}`}>{formatPct(ret)}</td>
                  <td className="py-1.5 pl-4 text-label text-ex-muted">{(t.exitReason ?? "—").replace(/_/g, " ")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex items-center justify-between text-label text-ex-muted">
        <span>
          {offset + 1}–{Math.min(offset + PAGE, data.total)} of {data.total.toLocaleString()} trades
        </span>
        <span className="flex gap-1.5">
          <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))} className="press rounded-full border border-ex-border-strong px-3 py-1 text-ex-text disabled:opacity-40">
            Previous
          </button>
          <button
            type="button"
            disabled={offset + PAGE >= data.total}
            onClick={() => setOffset(offset + PAGE)}
            className="press rounded-full border border-ex-border-strong px-3 py-1 text-ex-text disabled:opacity-40"
          >
            Next
          </button>
        </span>
      </div>
    </div>
  );
}

// ---- The view -------------------------------------------------------------------------------------

export function AnalysisView({
  run,
  analysis,
  onExplain,
  onAsk,
}: {
  run: BacktestRun;
  analysis: BacktestAnalysis;
  onExplain?: () => void;
  /** Sends a question to the docked assistant (the replay's "ask about this moment"). */
  onAsk?: (question: string) => void;
}) {
  const a = analysis;
  const [chart, setChart] = useState<"equity" | "price" | "replay">(() => (hasReplayCommand(run.id) ? "replay" : "equity"));
  const chartCard = useRef<HTMLDivElement>(null);
  // TradingGurukul AI asked for the replay of this run: show it (the replay itself picks the command up).
  useEffect(() => {
    const show = () => {
      setChart("replay");
      chartCard.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    };
    if (hasReplayCommand(run.id)) show();
    return onReplayCommand((command) => {
      if (command.runId === run.id) show();
    });
  }, [run.id]);
  const quote = run.symbol?.quoteAsset ?? "";
  const unit = quote ? ` ${quote}` : "";
  const t = a.trades;
  const r = a.risk;
  const p = a.performance;

  return (
    <div className="@container space-y-4">
      <VerdictCard a={a} onExplain={onExplain} />

      <div className="grid grid-cols-2 gap-3 @xl:grid-cols-4">
        <Kpi
          label="Total return"
          value={formatPct(p.totalReturnPercent)}
          valueClass={tone(p.totalReturnPercent)}
          hint={p.buyAndHoldReturnPercent == null ? signedMoney(p.netProfit) + unit : `Buy & hold ${formatPct(p.buyAndHoldReturnPercent)}`}
        />
        <Kpi label="Max drawdown" value={pct(r.maxDrawdownPercent)} valueClass={r.maxDrawdownPercent > 35 ? "text-ex-down" : "text-ex-text"} hint={`Longest underwater ${formatDuration(r.longestDrawdownMs)}`} />
        <Kpi label="Sharpe ratio" value={ratio(r.sharpe)} hint={`Sortino ${ratio(r.sortino)}`} />
        <Kpi label="Profit factor" value={ratio(t.profitFactor)} valueClass={t.profitFactor == null ? "text-ex-text" : t.profitFactor >= 1 ? "text-ex-up" : "text-ex-down"} hint={t.payoffRatio == null ? "No payoff ratio yet" : `Payoff ${ratio(t.payoffRatio)} : 1`} />
        <Kpi label="Win rate" value={pct(t.winRatePercent)} hint={`${t.wins} won · ${t.losses} lost`} />
        <Kpi label="Trades" value={t.total.toLocaleString()} hint={`Avg hold ${formatDuration(t.averageDurationMs)}`} />
        <Kpi label="Expectancy" value={signedMoney(t.expectancy)} valueClass={tone(t.expectancy)} hint={`${formatPct(t.expectancyPercent)} per trade`} />
        <Kpi label="CAGR" value={pct(p.cagrPercent)} valueClass={tone(p.cagrPercent)} hint={`Calmar ${ratio(r.calmar)}`} />
      </div>

      <div ref={chartCard} className="scroll-mt-4">
        <Card
          title={chart === "equity" ? "Equity and drawdown" : chart === "price" ? "Price and trades" : "Replay the test"}
          action={
            <Segmented
              label="Chart"
              value={chart}
              options={[
                { id: "equity", label: "Equity" },
                { id: "price", label: "Price & trades" },
                { id: "replay", label: "Replay test" },
              ]}
              onChange={setChart}
            />
          }
        >
          {chart === "replay" ? (
            <RunReplay run={run} analysis={a} onAsk={onAsk} />
          ) : (
            <>
              {chart === "equity" ? <EquityChart analysis={a} /> : <PriceTradesChart analysis={a} />}
              <p className="mt-2 text-micro text-ex-muted">
                {chart === "equity"
                  ? `Green above the starting ${money(p.initialCapital, 0)}${unit}, red below. The lower pane is the fall from the running peak.`
                  : "Arrows mark entries; dots mark exits, green for a winning trade and red for a losing one."}
              </p>
            </>
          )}
        </Card>
      </div>

      <div className="grid gap-4 @3xl:grid-cols-2">
        <Card title="Risk">
          <Rows
            rows={[
              ["Max drawdown", `${pct(r.maxDrawdownPercent)} (${money(r.maxDrawdown)}${unit})`],
              ["Drawdown period", r.maxDrawdownStart ? `${formatDate(r.maxDrawdownStart)} → ${r.maxDrawdownTrough ? formatDate(r.maxDrawdownTrough) : "—"}` : "—"],
              ["Recovered", r.maxDrawdownStart ? (r.maxDrawdownRecovery ? formatDate(r.maxDrawdownRecovery) : "Not by the end") : "—"],
              ["Average drawdown", pct(r.averageDrawdownPercent), `Mean depth of ${r.drawdownEpisodes} drawdown episodes`],
              ["Ulcer index", ratio(r.ulcerIndex), "Root-mean-square drawdown: depth and length of pain"],
              ["Annual volatility", pct(r.volatilityAnnualPercent)],
              ["Sharpe · Sortino", `${ratio(r.sharpe)} · ${ratio(r.sortino)}`, "Annualized, zero risk-free rate"],
              ["Calmar", ratio(r.calmar), "CAGR divided by max drawdown"],
              ["Recovery factor", ratio(r.recoveryFactor), "Net profit divided by max drawdown"],
              [`Value at risk (95%, 1 ${r.sampling.period === "day" ? "day" : "period"})`, pct(r.valueAtRisk95Percent)],
            ]}
          />
        </Card>
        <Card title="Trades">
          <Rows
            rows={[
              ["Average win · loss", `${signedMoney(t.averageWin)} · ${signedMoney(t.averageLoss)}`],
              ["Largest win · loss", `${signedMoney(t.largestWin)} · ${signedMoney(t.largestLoss)}`],
              ["Winning · losing streak", `${t.maxConsecutiveWins} · ${t.maxConsecutiveLosses}`],
              ["Hold time, wins · losses", `${formatDuration(t.averageWinDurationMs)} · ${formatDuration(t.averageLossDurationMs)}`],
              ["Gross profit · loss", `${money(t.grossProfit)} · ${money(t.grossLoss)}`],
              [
                "Fees paid",
                `${money(t.totalFees)}${unit}${t.costDragPercent == null ? "" : t.costDragPercent >= 100 ? " (more than the trades made)" : ` (${t.costDragPercent.toFixed(1)}% of profit)`}`,
                "Share of the profit before costs that commissions took",
              ],
              ["Best trade's share of profit", pct(t.bestTradeShareOfProfitPercent)],
              ["t-statistic · SQN", `${ratio(t.tStatistic)} · ${ratio(t.sqn)}`, "Is the average trade distinguishable from zero? 2+ is the usual bar"],
              ["Kelly fraction", pct(t.kellyPercent), "Theoretical optimal risk per trade; use a fraction of it at most"],
              ["Time in market", pct(p.exposurePercent)],
            ]}
          />
        </Card>
      </div>

      <Card
        title="Monthly returns"
        action={
          p.positiveMonthsPercent != null && (
            <span className="text-label text-ex-muted">
              {p.positiveMonthsPercent.toFixed(0)}% positive · best {formatPct(p.bestMonthPercent)} · worst {formatPct(p.worstMonthPercent)}
            </span>
          )
        }
      >
        <MonthlyHeatmap a={a} />
      </Card>

      <div className="grid gap-4 @3xl:grid-cols-2">
        <Card title="Trade returns">
          <ReturnHistogram distribution={a.distribution} />
        </Card>
        <Card title="Monte Carlo">
          <MonteCarloCard a={a} />
        </Card>
      </div>

      <div className="grid gap-4 @3xl:grid-cols-2">
        <Card title="By direction">
          <BreakdownTable
            head={["Side", "Trades", "Win rate", "Net P/L", "PF"]}
            rows={a.bySide.map((s) => [s.side === "SHORT" ? "Short" : "Long", s.trades, pct(s.winRatePercent), <span className={tone(s.netProfit)}>{signedMoney(s.netProfit)}</span>, ratio(s.profitFactor)])}
          />
        </Card>
        <Card title="By exit reason">
          <BreakdownTable
            head={["Reason", "Trades", "Win rate", "Net P/L"]}
            rows={a.byExitReason.map((e) => [e.reason.replace(/_/g, " "), e.trades, pct(e.winRatePercent), <span className={tone(e.netProfit)}>{signedMoney(e.netProfit)}</span>])}
          />
        </Card>
      </div>

      <Card title="Trade list">
        <TradesTable runId={run.id} quote={quote} />
      </Card>

      <Card title="How this was tested">
        <ul className="list-disc space-y-1 pl-5 text-label text-ex-muted marker:text-ex-faint">
          {run.settings && (
            <li>
              Capital {formatUsd(Number(run.settings.initialCapital), 0)}
              {unit}, commission {run.settings.commissionPercent}% per side, slippage {run.settings.slippageTicks} tick{run.settings.slippageTicks === 1 ? "" : "s"}, position size{" "}
              {run.settings.positionSizing.type === "percent_of_equity" ? `${run.settings.positionSizing.value}% of equity` : `${run.settings.positionSizing.value} (${run.settings.positionSizing.type.replace(/_/g, " ")})`}.
            </li>
          )}
          {run.dataset && (
            <li>
              {run.dataset.candles.toLocaleString()} closed {run.market.timeframe} candles from {formatDate(run.dataset.firstOpenTime)} to {formatDate(run.dataset.lastCloseTime)}
              {run.dataset.missingCandles ? `, ${run.dataset.missingCandles} missing` : ", none missing"}.
            </li>
          )}
          {run.assumptions?.fills && <li>{run.assumptions.fills}</li>}
          {(run.warnings ?? []).map((w) => (
            <li key={w.code} className="text-ex-star">
              {w.message}
            </li>
          ))}
          {a.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
