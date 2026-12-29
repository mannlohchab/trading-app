// The top of the Portfolio for a prop firm challenge account: where it stands, the three trading
// objectives, how the trades have gone, the equity curve and a daily calendar.
import { useEffect, useState, type ReactNode } from "react";
import { fetchTradeAnalytics, type PastTrade, type TradeAnalytics } from "../../lib/api/trade-analytics";
import { humanizeApiError } from "../../lib/api/client";
import { bestDayShare, challengeFigures, dailyResults, stopShare, tradingDays, untilReset, type LossLimit } from "../../lib/challenge";
import { formatUsd } from "../../lib/format";
import { useTradingStore } from "../../lib/trading-store";
import type { Account, Challenge } from "../../lib/types";
import { EquityChart } from "../charts/EquityChart";
import { Panel, Stat } from "../shell/Page";
import { paperMoney } from "./AccountMargin";
import { ChallengeCalendar } from "./ChallengeCalendar";

const STATUS = {
  ACTIVE: { label: "Ongoing", tone: "border-ex-accent/50 text-ex-accent" },
  PASSED: { label: "Passed", tone: "border-ex-up/50 text-ex-up" },
  FAILED: { label: "Not passed", tone: "border-ex-down/50 text-ex-down" },
};
const ENDED_BECAUSE = { PROFIT_TARGET: "The profit target was reached.", DAILY_LOSS: "The daily loss limit was hit.", MAX_LOSS: "The maximum loss was hit." };
const PAGE = 200;
const CHIP = "rounded-full border px-3 py-1 text-label font-medium";
const date = (value: string | undefined) => (value ? new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
const percent = (share: number | null) => (share == null ? "—" : `${Math.round(share * 100)}%`);

export function ChallengeDashboard({ account, challenge }: { account: Account; challenge: Challenge }) {
  const { accounts } = useTradingStore();
  const listed = accounts.find((a) => a.id === account.id);
  const f = challengeFigures(challenge, account);
  const history = useHistory(account);
  const money = (n: number | null) => paperMoney(account, n);
  const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${money(Math.abs(n))}`;
  const active = challenge.status === "ACTIVE";
  const status = STATUS[challenge.status];
  const record = challenge.record;
  const paused = active && challenge.pausedUntil !== undefined && Date.now() < challenge.pausedUntil;
  const today = active && account.equity != null ? account.equity - Number(challenge.dayStartEquity) : null;
  // The record is read every two seconds on the server, so the figure on screen can be ahead of it.
  const worst = (seen: string | undefined, now: number | null) => (seen === undefined ? null : Math.max(Number(seen), now ?? 0));
  const days = history.data && dailyResults(history.data.trades);

  return (
    <section aria-label="Prop firm challenge" className="reveal mb-6 space-y-3">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="mr-1 text-control font-semibold text-ex-text">{listed?.name ?? "Prop firm challenge"}</h2>
        <span className={`${CHIP} ${status.tone}`}>{status.label}</span>
        {[`Target ${challenge.profitTargetPct}%`, `Daily loss ${challenge.maxDailyLossPct}%${challenge.dailyLimitAction === "PAUSE" ? " (pauses)" : ""}`, `Max loss ${challenge.maxTotalLossPct}%`].map((rule) => (
          <span key={rule} className={`${CHIP} border-fg/[0.1] text-ex-muted`}>{rule}</span>
        ))}
        {paused && (
          <p role="status" className="w-full rounded-lg border border-ex-down/40 px-3 py-2 text-body text-ex-down">
            <strong>Daily loss limit hit.</strong> No new trades until 5 pm New York time. Open positions stay open, and waiting orders were cancelled.
          </p>
        )}
        {challenge.reason && <p className="w-full text-body text-ex-muted">{ENDED_BECAUSE[challenge.reason]}</p>}
      </header>

      <h3 className="sr-only">Trading objectives</h3>
      <div className="grid gap-3 lg:grid-cols-3">
        {active ? (
          <LossObjective
            title="Maximum daily loss"
            loss={f.daily}
            money={money}
            badge={<Countdown dayEnd={challenge.dayEnd} />}
            items={[
              ["Lost today", money(f.daily.used)],
              ["Worst today", money(worst(record?.dayWorstLoss, f.daily.used))],
              ["Worst on any day", money(worst(record?.worstDailyLoss, f.daily.used))],
              ["Allowed per day", money(f.daily.limit)],
              ["Today started at", money(Number(challenge.dayStartEquity))],
              [challenge.dailyLimitAction === "PAUSE" ? "Pauses if equity reaches" : "Fails if equity reaches", money(f.daily.floor)],
            ]}
          />
        ) : (
          <Objective title="Maximum daily loss" label="Challenge ended" value="—" share={0} bar="bg-ex-accent"
            items={[["Worst on any day", money(worst(record?.worstDailyLoss, null))], ["Allowed per day", money((account.startingBalance * challenge.maxDailyLossPct) / 100)]]} />
        )}
        <LossObjective
          title="Maximum loss"
          loss={f.total}
          money={money}
          items={[
            ["Lost from start", money(f.total.used)],
            ["Allowed in total", money(f.total.limit)],
            ["Fails if equity reaches", money(f.total.floor)],
          ]}
        />
        <Objective
          title="Profit target"
          label="Progress"
          value={percent(f.targetShare)}
          tone={f.targetShare > 0 ? "text-ex-up" : "text-ex-text"}
          share={f.targetShare}
          bar="bg-ex-up"
          items={[
            ["Achieved", money(Math.max(0, f.profit))],
            ["Target", money(f.targetProfit)],
            ["Still needed", money(f.toTarget)],
            ["Closed profit or loss", signed(f.profit)],
            ["Open positions", f.openPnl == null ? "—" : signed(f.openPnl)],
          ]}
          note="Counts closed profit only, and passes once every position is closed."
        />

      </div>

      <div className="grid grid-cols-4 gap-3 max-lg:grid-cols-2 max-sm:grid-cols-1">
        <Stat label="Account size" value={money(account.startingBalance)} />
        <Stat label="Today's profit" value={today == null ? "—" : signed(today)} tone={today ? (today > 0 ? "up" : "down") : undefined} hint={active ? "Including open positions" : "The challenge has ended"} />
        <Stat label="Start date" value={date(listed?.createdAt)} />
        <Stat label="End date" value={date(challenge.endedAt)} hint={challenge.endedAt ? undefined : "When you pass or fail"} />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel>
          <div className="space-y-5 pt-2">
            <Level label="Balance" value={account.cashBalance} highest={record && Math.max(Number(record.peakBalance), account.cashBalance)} money={money} />
            <Level label="Equity" value={account.equity} highest={record && Math.max(Number(record.peakEquity), account.equity ?? 0)} money={money} />
            <p className="text-micro text-ex-muted">Balance is closed money. Equity also counts open positions.</p>
          </div>
        </Panel>
        <Panel title="How you trade">
          <Figures history={history.data} open={account.positions.map((p) => p.openedAt)} signed={signed} />
        </Panel>
      </div>

      {history.error && <p role="alert" className="text-body text-ex-down">Your trades couldn't be loaded: {history.error}</p>}
      {history.data && days && (
        <>
          <Panel title="Balance after each closed trade">
            <EquityChart
              points={history.data.data.analytics.equity.map((p) => ({ time: p.t, equity: p.balance }))}
              currency={account.currency}
              baseline={account.startingBalance}
              height={220}
              lines={[
                { value: Number(challenge.targetBalance), label: "Target", color: "var(--color-ex-up)" },
                { value: Number(challenge.maxLossEquity), label: "Max loss", color: "var(--color-ex-down)" },
              ]}
            />
          </Panel>
          <ChallengeCalendar days={days} signed={signed} />
        </>
      )}
    </section>
  );
}

function Level({ label, value, highest, money }: { label: string; value: number | null; highest: number | undefined; money: (n: number | null) => string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-label text-ex-muted">{label}</span>
        <span className="font-mono text-[22px] font-semibold tracking-tight text-ex-text">{money(value)}</span>
      </div>
      <Bar label={`${label} against its highest`} share={value != null && highest ? Math.max(0, value / highest) : 0} color="bg-ex-accent" />
      {highest !== undefined && <p className="mt-1 text-right text-micro text-ex-muted">Highest <span className="font-mono text-ex-text">{money(highest)}</span></p>}
    </div>
  );
}

function Bar({ label, share, color, size = "h-2" }: { label: string; share: number; color: string; size?: string }) {
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} className={`mt-2 ${size} overflow-hidden rounded-full bg-fg/[0.08]`}>
      <div className={`h-full rounded-full ${color}`} style={{ width: `${share * 100}%` }} />
    </div>
  );
}

/** One rule of the challenge: the figure that matters, how far along it is, and the detail. */
function Objective({ title, badge, label, value, tone = "text-ex-text", items, share, used, bar, note }: {
  title: string; badge?: ReactNode; label: string; value: string; tone?: string; items: [string, string][]; share: number; used?: string; bar: string; note?: string;
}) {
  return (
    <Panel className="h-full">
      <div className="pt-2">
        <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
          <h4 className="text-control font-semibold text-ex-text">{title}</h4>
          {badge}
        </div>
        <p className="mt-3">
          <span className="block text-label text-ex-muted">{label}</span>
          <span className={`block font-mono text-[22px] font-semibold leading-tight tracking-tight ${tone}`}>{value}</span>
        </p>
        <Bar label={title} share={share} color={bar} size="h-3" />
        <p className="mt-1 min-h-5 text-label text-ex-muted">{used}</p>
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-fg/[0.07] pt-3">
          {items.map(([term, detail]) => (
            <div key={term}>
              <dt className="text-label text-ex-muted">{term}</dt>
              <dd className="font-mono text-control font-semibold text-ex-text">{detail}</dd>
            </div>
          ))}
        </dl>
        {note && <p className="mt-3 text-micro text-ex-muted">{note}</p>}
      </div>
    </Panel>
  );
}

function LossObjective({ loss, money, ...rest }: { title: string; badge?: ReactNode; loss: LossLimit; money: (n: number | null) => string; items: [string, string][] }) {
  const close = loss.share >= 0.8;
  return (
    <Objective
      {...rest}
      share={loss.share}
      bar={close ? "bg-ex-down" : "bg-ex-accent"}
      used={loss.used == null ? undefined : `${percent(loss.share)} of the limit used`}
      label="Remaining"
      value={money(loss.left)}
      tone={close ? "text-ex-down" : "text-ex-text"}
    />
  );
}

type History = { accountId: string; data: TradeAnalytics; trades: PastTrade[] };

/** The account's closed trades and their figures. Read again when a trade changes. */
function useHistory(account: Account) {
  const [loaded, setLoaded] = useState<History | null>(null);
  const [error, setError] = useState("");
  const { id, realizedPnl } = account;
  const open = account.positions.length;

  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      try {
        const data = await fetchTradeAnalytics(id, { limit: PAGE }, abort.signal);
        const trades = [...data.trades];
        for (let offset = PAGE; offset < data.total; offset += PAGE) {
          const next = await fetchTradeAnalytics(id, { limit: PAGE, offset }, abort.signal);
          trades.push(...next.trades);
        }
        setLoaded({ accountId: id, data, trades });
        setError("");
      } catch (err) {
        if (!abort.signal.aborted) setError(humanizeApiError(err));
      }
    })();
    return () => abort.abort();
  }, [id, realizedPnl, open]);

  return { data: loaded?.accountId === id ? loaded : null, error };
}

function Figures({ history, open, signed }: { history: History | null; open: (number | null | undefined)[]; signed: (n: number) => string }) {
  if (!history) return <p className="text-body text-ex-muted">Loading your trades…</p>;
  const { data, trades } = history;
  const s = data.analytics.summary;
  const main: [string, string, string][] = [
    ["Win rate", s.trades ? percent(s.win_rate) : "—", `${s.wins} won, ${s.losses} lost`],
    ["Reward to risk", s.wins && s.losses ? (s.avg_win / Math.abs(s.avg_loss)).toFixed(2) : "—", "Average win ÷ average loss"],
    ["Stop-loss use", percent(stopShare(trades)), "Trades that had a stop"],
    ["Best day share", percent(bestDayShare(dailyResults(trades))), "Of all winning days' profit"],
  ];
  const more: [string, string][] = [
    ["Trading days", String(tradingDays([...trades.map((t) => t.openedAt), ...open.filter((t): t is number => !!t)]))],
    ["Closed trades", String(s.trades)],
    ["Best trade", s.trades ? signed(s.best) : "—"],
    ["Worst trade", s.trades ? signed(s.worst) : "—"],
  ];
  return (
    <>
      <dl className="grid grid-cols-2 gap-3">
        {main.map(([term, detail, hint]) => (
          <div key={term} className="rounded-xl border border-fg/[0.07] px-3 py-2">
            <dt className="text-label text-ex-muted">{term}</dt>
            <dd className="font-mono text-[20px] font-semibold text-ex-text">{detail}</dd>
            <dd className="text-micro text-ex-muted">{hint}</dd>
          </div>
        ))}
      </dl>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-label">
        {more.map(([term, detail]) => (
          <div key={term} className="flex justify-between gap-2">
            <dt className="text-ex-muted">{term}</dt>
            <dd className="font-mono text-ex-text">{detail}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function Countdown({ dayEnd }: { dayEnd: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <span className="rounded-full bg-fg/[0.08] px-3 py-1 text-label text-ex-text">Resets in <span className="font-mono">{untilReset(dayEnd, now)}</span></span>;
}
