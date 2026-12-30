// The top of a normal session's Overview, laid out like the prop firm challenge dashboard but with
// only what happened: no rules, limits or targets.
import { useMemo } from "react";
import type { Analytics } from "../../lib/backtests/insights";
import { sessionFigures } from "../../lib/backtests/session-figures";
import { money, pct, shortDate, type ReplaySession, type ReplayTrade } from "../../lib/backtests/stats";
import { ChallengeCalendar } from "../portfolio/ChallengeCalendar";
import { EquityChart } from "../charts/EquityChart";
import { Figures, Level, Objective } from "../shell/Dashboard";
import { Panel, Stat } from "../shell/Page";

const percent = (share: number | null) => (share == null ? "—" : `${Math.round(share * 100)}%`);
/** A trading day's key ("2026-12-29") as a date. */
const dayName = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function SessionDashboard({ session, analytics, trades }: { session: ReplaySession; analytics: Analytics; trades: ReplayTrade[] }) {
  const f = useMemo(() => sessionFigures(session, analytics, trades), [session, analytics, trades]);
  const s = analytics.summary;
  const start = session.starting_balance;
  const amount = (n: number | null) => (n == null ? "—" : money(n, session.currency));
  const signed = (n: number) => money(n, session.currency, true);
  const toned = (n: number) => (n > 0 ? "text-ex-up" : n < 0 ? "text-ex-down" : "text-ex-text");
  const ofStart = (n: number) => `${pct(f.share(n))} of starting balance`;
  const none = "No closed trades yet";
  const { equity, worstDay, latestDay } = f;

  return (
    <section aria-label="Session results" className="space-y-3">
      <div className="mono-cells mono-bleed grid gap-3 lg:grid-cols-3">
        <Objective
          title="Worst daily loss"
          label="Closed loss"
          value={worstDay ? signed(worstDay.net) : s.trades ? "No losing day" : "—"}
          tone={worstDay ? "text-ex-down" : undefined}
          used={worstDay ? `${dayName(worstDay.day)} · ${ofStart(worstDay.net)}` : s.trades ? undefined : none}
        />
        <Objective
          title="Biggest drop from peak"
          label="From closed trades"
          value={s.trades ? amount(s.max_drawdown) : "—"}
          tone={s.max_drawdown > 0 ? "text-ex-down" : undefined}
          used={s.trades ? `${pct(s.max_drawdown_pct * 100)} below the peak` : none}
        />
        <Objective
          title="Total profit"
          label="Net of costs"
          value={s.trades ? signed(s.net) : "—"}
          tone={toned(s.net)}
          used={s.trades ? `${s.net < 0 ? "−" : ""}${ofStart(s.net)}` : none}
        />
      </div>

      <div className="mono-cells mono-bleed grid grid-cols-4 gap-3 max-lg:grid-cols-2 max-sm:grid-cols-1">
        <Stat label="Account size" value={amount(start)} />
        <Stat
          label="Latest day's profit"
          value={latestDay ? signed(latestDay.net) : "—"}
          tone={latestDay?.net ? (latestDay.net > 0 ? "up" : "down") : undefined}
          hint={latestDay ? `Closed on ${dayName(latestDay.day)}` : none}
        />
        <Stat label="Start date" value={shortDate(session.range_start)} hint="Where the replay begins" />
        <Stat label="End date" value={shortDate(session.range_end)} hint={`Replay is at ${shortDate(session.clock_time)}`} />
      </div>

      <div className="mono-cells mono-bleed grid gap-3 lg:grid-cols-2">
        <Panel>
          <div className="space-y-5 pt-2">
            <Level label="Balance" value={start + s.net} highest={f.highestBalance} money={amount} />
            <Level label="Equity" value={equity?.current ?? null} highest={equity?.highest} money={amount} />
            <p className="text-micro text-ex-muted">
              Balance is closed money. Equity also counts open positions.
              {!equity
                ? session.phase === "finished"
                  ? " Equity was not recorded for this session."
                  : " Equity is not recorded yet: it starts the next time you open the chart."
                : equity.partial
                  ? ` Equity has only been recorded since ${shortDate(equity.since)} in the replay, so an earlier high may be missing.`
                  : " Equity is as last saved from the chart."}
            </p>
          </div>
        </Panel>
        <Panel title="How you trade">
          <Figures
            main={[
              ["Win rate", s.trades ? percent(s.win_rate) : "—", `${s.wins} won, ${s.losses} lost`],
              ["Reward to risk", s.wins && s.losses ? (s.avg_win / Math.abs(s.avg_loss)).toFixed(2) : "—", "Average win ÷ average loss"],
              ["Stop-loss use", percent(f.stopShare), "Stop set on the entry order; one added later isn't counted"],
              ["Best day share", percent(f.bestDayShare), "Of all winning days' profit"],
            ]}
            more={[
              ["Trading days", String(f.tradingDays)],
              ["Closed trades", String(s.trades)],
              ["Best trade", s.trades ? signed(s.best) : "—"],
              ["Worst trade", s.trades ? signed(s.worst) : "—"],
            ]}
          />
        </Panel>
      </div>

      <Panel title="Balance after each closed trade" className="mono-flat mono-bleed">
        <EquityChart points={analytics.equity.map((p) => ({ time: p.t, equity: p.balance }))} currency={session.currency} baseline={start} height={220} />
      </Panel>
      <ChallengeCalendar days={f.days} signed={signed} home={f.home} note="Closed trades only, on the replay's dates. A day runs from 5 pm to 5 pm New York time." />
    </section>
  );
}
