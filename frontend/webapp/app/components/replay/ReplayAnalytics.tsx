// The review of a replay session: what the manual backtest earned and how (win rate, profit factor,
// expectancy, R multiples, drawdown, streaks), the equity curve, and where the edge was: by
// direction, exit, weekday, trading session and month. Everything is computed from the session's
// closed trades (lib/replay/analytics).
import { useMemo, useState, type ReactNode } from "react";
import { analyzeTrades, type GroupStats, type ReplayAnalytics as Analytics } from "../../lib/replay/analytics";
import { duration, moment, money, percent, rText, tone } from "../../lib/replay/format";
import type { ReplaySessionStore, ReplaySnapshot } from "../../lib/replay/session-store";
import { EquityCurve } from "../backtest/charts";
import { isDailyOrLonger } from "../chart/period";
import { Aurora, AuroraOrb } from "../ui/Aurora";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { useToast } from "../ui/Toast";

const ratio = (v: number | null, digits = 2) => (v === null || !Number.isFinite(v) ? "—" : v.toFixed(digits));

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

/** Net result of each group as a bar from the middle: green to the right, red to the left. */
function Breakdown({ groups, empty }: { groups: GroupStats[]; empty: string }) {
  const shown = groups.filter((g) => g.trades > 0);
  if (!shown.length) return <p className="py-6 text-center text-body text-ex-muted">{empty}</p>;
  const max = Math.max(...shown.map((g) => Math.abs(g.netPnl)), 1e-9);
  return (
    <div className="space-y-2.5">
      {groups.map((g) => (
        <div key={g.key} className={g.trades ? "" : "opacity-45"}>
          <div className="flex items-baseline justify-between gap-3 text-label">
            <span className="text-ex-text">{g.label}</span>
            <span className="font-mono text-ex-muted">
              {g.trades} trade{g.trades === 1 ? "" : "s"}
              {g.winRate !== null && ` · ${g.winRate.toFixed(0)}% won`}
              {g.avgR !== null && ` · ${rText(g.avgR)} avg`}
              <span className={`ml-2 font-semibold ${tone(g.netPnl)}`}>{g.trades ? money(g.netPnl, true) : "—"}</span>
            </span>
          </div>
          <div className="relative mt-1 h-1.5 rounded-full bg-fg/[0.06]">
            <div aria-hidden className="absolute inset-y-0 left-1/2 w-px bg-ex-border-strong" />
            {g.trades > 0 && (
              <div
                className={`bar-grow-x absolute inset-y-0 rounded-full ${g.netPnl >= 0 ? "left-1/2 bg-ex-up" : "right-1/2 bg-ex-down"}`}
                style={{ width: `${(Math.abs(g.netPnl) / max) * 50}%` }}
              />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function RHistogram({ bins }: { bins: Analytics["rBins"] }) {
  if (!bins.length) return <p className="py-10 text-center text-body text-ex-muted">Trades need a stop loss to have an R multiple.</p>;
  const max = Math.max(...bins.map((b) => b.count), 1);
  return (
    <div>
      <div className="flex h-36 items-end gap-[3px]" role="img" aria-label="Distribution of R multiples">
        {bins.map((b, i) => (
          <div key={b.from} className="group relative h-full flex-1">
            <div
              className={`bar-grow absolute inset-x-0 bottom-0 rounded-t-[3px] ${b.from >= 0 ? "bg-ex-up/70 group-hover:bg-ex-up" : "bg-ex-down/70 group-hover:bg-ex-down"}`}
              style={{ height: `${Math.max((b.count / max) * 100, b.count ? 3 : 0)}%`, animationDelay: `${i * 18}ms` }}
            />
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-ex-raised px-2 py-1 font-mono text-micro text-ex-text shadow-lg group-hover:block">
              {b.from}R to {b.to}R · {b.count} trade{b.count === 1 ? "" : "s"}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-micro text-ex-muted">
        <span>{bins[0]!.from}R</span>
        <span>result in multiples of the risk</span>
        <span>{bins.at(-1)!.to}R+</span>
      </div>
    </div>
  );
}

/** A plain-language summary of the session for the assistant to review. */
function reviewPrompt(snapshot: ReplaySnapshot, a: Analytics): string {
  const s = snapshot.session!;
  const lines = [
    `Review my manual backtest (replay) session "${s.name}" on ${s.symbol}, traded by hand candle by candle from ${moment(s.startTime, true, false)} to ${moment(snapshot.cursor, true, false)}.`,
    `Results: ${a.trades} trades, win rate ${ratio(a.winRate, 1)}%, net ${money(a.netPnl, true)} ${s.currency} (${percent(a.returnPct, true)}) on ${money(s.startingBalance)}, profit factor ${ratio(a.profitFactor)}, expectancy ${money(a.expectancy, true)} per trade, average win ${money(a.avgWin)} vs average loss ${money(a.avgLoss)}, average R ${rText(a.avgR)}, max drawdown ${percent(a.maxDrawdownPct)}, longest losing streak ${a.maxLossStreak}.`,
    `By direction: ${a.bySide.map((g) => `${g.label} ${g.trades} trades ${money(g.netPnl, true)}`).join("; ")}.`,
    `By exit: ${a.byReason.map((g) => `${g.label} ${g.trades} (${money(g.netPnl, true)})`).join("; ") || "none"}.`,
    `By session: ${a.bySession.map((g) => `${g.label} ${g.trades} trades ${money(g.netPnl, true)}`).join("; ")}.`,
    "Tell me what this says about my trading, the two biggest weaknesses, and one concrete rule to practise in my next session. Do not look up or tell me what the market did after the replay's current date.",
  ];
  return lines.join(" ");
}

export function ReplayAnalytics({ store, snapshot, onAskAi }: { store: ReplaySessionStore; snapshot: ReplaySnapshot; onAskAi: (prompt: string) => void }) {
  const { toast } = useToast();
  const session = snapshot.session!;
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const a = useMemo(() => analyzeTrades(snapshot.trades, session.startingBalance, session.startTime), [snapshot.trades, session.startingBalance, session.startTime]);
  const equityPoints = useMemo(() => a.equity.map((p) => ({ time: p.time, equity: p.equity, drawdownPercent: p.drawdownPct })), [a.equity]);
  const daily = isDailyOrLonger(snapshot.timeframe);

  const reset = async () => {
    setResetting(true);
    const problem = await store.reset();
    setResetting(false);
    setConfirmReset(false);
    if (problem) toast({ tone: "error", title: "Couldn't reset the session", description: problem });
    else toast({ tone: "success", title: "Session reset", description: "The balance and the replay are back at the start." });
  };

  return (
    <div className="relative h-full overflow-y-auto">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[220px]">
        <Aurora intensity="soft" />
      </div>
      <div className="@container relative z-10 mx-auto max-w-[1320px] space-y-4 px-6 pb-20 pt-6 max-md:px-4">
        <header className="flex flex-wrap items-end gap-3">
          <div className="min-w-0">
            <div className="text-label text-ex-muted">
              {session.symbol} · {moment(session.startTime, daily, false)} → {moment(snapshot.cursor, daily, false)}
            </div>
            <h2 className="truncate font-display text-[22px] font-semibold leading-[1.3] tracking-tight text-ex-text">{session.name}</h2>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" onClick={() => setConfirmReset(true)}>
              Reset session
            </Button>
            <button
              type="button"
              disabled={!a.trades}
              onClick={() => onAskAi(reviewPrompt(snapshot, a))}
              className="press sheen flex h-7 items-center gap-2 rounded-full bg-fg/[0.08] px-3.5 text-label font-medium text-ex-text hover:bg-fg/[0.12] disabled:opacity-50"
            >
              <AuroraOrb className="size-3.5" />
              Review with TradingGurukul AI
            </button>
          </div>
        </header>

        {!a.trades ? (
          <section className="surface spotlight spotlight--aurora rounded-2xl px-6 py-14 text-center">
            <AuroraOrb className="mx-auto mb-4 size-11" />
            <p className="text-control font-semibold text-ex-text">No closed trades yet</p>
            <p className="mx-auto mt-1 max-w-md text-body text-ex-muted">
              Take trades in the Replay view. Once they close, this page shows the session's win rate, profit factor, R multiples, drawdown and where your edge is.
            </p>
          </section>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4 @5xl:grid-cols-8">
              <Kpi label="Net profit" value={money(a.netPnl, true)} valueClass={tone(a.netPnl)} hint={`${percent(a.returnPct, true)} · ${session.currency}`} />
              <Kpi label="Win rate" value={percent(a.winRate, false, 1)} hint={`${a.wins} won · ${a.losses} lost${a.breakeven ? ` · ${a.breakeven} flat` : ""}`} />
              <Kpi label="Profit factor" value={a.profitFactor === null ? (a.grossProfit > 0 ? "No losses" : "—") : ratio(a.profitFactor)} hint="gross profit ÷ gross loss" valueClass={a.profitFactor !== null && a.profitFactor < 1 ? "text-ex-down" : "text-ex-text"} />
              <Kpi label="Expectancy" value={money(a.expectancy, true)} valueClass={tone(a.expectancy)} hint="average per trade" />
              <Kpi label="Average R" value={rText(a.avgR)} valueClass={tone(a.avgR)} hint={a.tradesWithR ? `${rText(a.totalR)} in total` : "no stops set"} />
              <Kpi label="Max drawdown" value={percent(a.maxDrawdownPct)} hint={`${money(a.maxDrawdown)} from the peak`} valueClass={a.maxDrawdownPct > 0 ? "text-ex-down" : "text-ex-text"} />
              <Kpi label="Trades" value={a.trades} hint={`avg held ${duration(a.avgHoldMs)}`} />
              <Kpi label="Balance" value={money(snapshot.balance)} hint={`started at ${money(session.startingBalance)}`} />
            </div>

            <Card title="Equity curve">
              <EquityCurve points={equityPoints} capital={session.startingBalance} className="h-[320px]" />
            </Card>

            <div className="grid gap-4 @4xl:grid-cols-2">
              <Card title="Wins and losses">
                <Rows
                  rows={[
                    ["Average win", <span className="text-ex-up">{money(a.avgWin, true)}</span>],
                    ["Average loss", <span className="text-ex-down">{money(a.avgLoss, true)}</span>],
                    ["Payoff ratio", ratio(a.payoff), "Average win divided by average loss"],
                    ["Best trade", <span className={tone(a.best)}>{money(a.best, true)}</span>],
                    ["Worst trade", <span className={tone(a.worst)}>{money(a.worst, true)}</span>],
                    ["Gross profit / loss", `${money(a.grossProfit)} / ${money(-a.grossLoss)}`],
                  ]}
                />
              </Card>
              <Card title="Streaks and holding time">
                <Rows
                  rows={[
                    ["Longest winning streak", `${a.maxWinStreak} trade${a.maxWinStreak === 1 ? "" : "s"}`],
                    ["Longest losing streak", `${a.maxLossStreak} trade${a.maxLossStreak === 1 ? "" : "s"}`],
                    ["Current streak", a.currentStreak === 0 ? "—" : `${Math.abs(a.currentStreak)} ${a.currentStreak > 0 ? "win" : "loss"}${Math.abs(a.currentStreak) === 1 ? "" : a.currentStreak > 0 ? "s" : "es"}`],
                    ["Average time in a trade", duration(a.avgHoldMs)],
                    ["Winners held", duration(a.avgWinHoldMs)],
                    ["Losers held", duration(a.avgLossHoldMs), "Holding losers longer than winners is a common leak"],
                  ]}
                />
              </Card>
            </div>

            <div className="grid gap-4 @4xl:grid-cols-2">
              <Card title="R multiples">
                <RHistogram bins={a.rBins} />
              </Card>
              <Card title="Long vs short">
                <Breakdown groups={a.bySide} empty="No trades yet." />
                <div className="mt-5">
                  <h4 className="mb-2 text-label font-medium uppercase tracking-[0.08em] text-ex-muted">How trades ended</h4>
                  <Breakdown groups={a.byReason} empty="No trades yet." />
                </div>
              </Card>
            </div>

            <div className="grid gap-4 @4xl:grid-cols-3">
              <Card title="By trading session">
                <Breakdown groups={a.bySession} empty="No trades yet." />
                <p className="mt-3 text-micro text-ex-muted">By entry time: Asia 21:00–07:00, London 07:00–12:00, New York 12:00–21:00 (UTC).</p>
              </Card>
              <Card title="By weekday">
                <Breakdown groups={a.byWeekday} empty="No trades yet." />
              </Card>
              <Card title="By month">
                <Breakdown groups={a.byMonth} empty="No trades yet." />
              </Card>
            </div>

            <p className="px-1 text-micro text-ex-muted">
              A stop loss and a take profit inside the same candle count as the stop loss. Spread, commission and slippage are not modelled, so real results would be somewhat lower. Past performance doesn't guarantee future results.
            </p>
          </>
        )}
      </div>

      <Modal open={confirmReset} onClose={() => setConfirmReset(false)} label="Reset session" className="max-w-sm" position="center">
        <div className="space-y-3 p-5">
          <h2 className="text-control font-semibold text-ex-text">Reset this session?</h2>
          <p className="text-body text-ex-muted">
            Its {snapshot.trades.length} closed trade{snapshot.trades.length === 1 ? "" : "s"}, open positions and orders are deleted, and the replay goes back to {moment(session.startTime, daily, false)} with {money(session.startingBalance)} {session.currency}. This cannot be undone.
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" onClick={() => setConfirmReset(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="danger" disabled={resetting} onClick={() => void reset()}>
              {resetting ? "Resetting…" : "Reset session"}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
