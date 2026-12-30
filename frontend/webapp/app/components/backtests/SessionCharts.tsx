// Equity, monthly and daily performance of one session, used on its page and in the expanded row.
// `equity={false}` leaves the first out, where the page already draws the curve.
import { useMemo } from "react";
import { fillMonths, monthLabel } from "../../lib/backtests/history";
import type { Analytics } from "../../lib/backtests/insights";
import { money } from "../../lib/backtests/stats";
import { EquityChart } from "../charts/EquityChart";
import { BarChart } from "./BarChart";
import { card, Heading } from "./ui";

export function SessionCharts({ analytics, currency, startingBalance, equity = true }: { analytics: Analytics; currency: string; startingBalance: number; equity?: boolean }) {
  const curve = useMemo(() => analytics.equity.map((p) => ({ time: p.t, equity: p.balance })), [analytics.equity]);
  const short = (v: number) => (Math.abs(v) >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(+v.toFixed(Math.abs(v) < 10 ? 2 : 0)));
  const months = fillMonths(
    analytics.breakdowns.month.map((m) => ({ month: m.key, profit: m.profit, loss: m.loss, net: m.net })),
    (month) => ({ month, profit: 0, loss: 0, net: 0 }),
  ).map((m) => ({ label: monthLabel(m.month), value: m.profit, minus: m.loss, detail: `${monthLabel(m.month)}: ${money(m.net, currency, true)}` }));
  const days = analytics.breakdowns.weekday.map((d) => ({ label: d.key.slice(0, 3), value: d.net, detail: `${d.key}: ${money(d.net, currency, true)} · ${d.trades} trades` }));
  return (
    <div className={`mono-cells grid gap-4 ${equity ? "lg:grid-cols-3" : "lg:grid-cols-2"}`}>
      {equity && (
        <section className={`${card} p-5`}>
          <Heading>Equity</Heading>
          <div className="mt-3">
            <EquityChart points={curve} currency={currency} baseline={startingBalance} height={210} />
          </div>
        </section>
      )}
      <section className={`${card} p-5`}>
        <Heading>Monthly performance</Heading>
        <div className="mt-3">
          <BarChart data={months} label="Profit and loss by month" horizontal signed format={short} />
        </div>
      </section>
      <section className={`${card} p-5`}>
        <Heading>Daily performance</Heading>
        <div className="mt-3">
          <BarChart data={days} label="Net result by weekday" signed format={short} />
        </div>
      </section>
    </div>
  );
}
