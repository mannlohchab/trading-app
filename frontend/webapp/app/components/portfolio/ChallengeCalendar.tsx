// The challenge's daily summary: a month of trading days with what each closed, and weekly totals.
import { useState } from "react";
import { calendarMonth, shiftMonth, tradingDay, type Day } from "../../lib/challenge";
import { Panel } from "../shell/Page";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const NAV = "press whitespace-nowrap rounded-lg border border-fg/[0.1] px-2.5 py-1 text-label text-ex-text hover:bg-fg/[0.06]";
const tone = (n: number) => (n > 0 ? "text-ex-up" : n < 0 ? "text-ex-down" : "text-ex-text");
const count = (n: number) => `${n} ${n === 1 ? "trade" : "trades"}`;

/** `home` is the day the calendar opens on, outlines and returns to; today unless told otherwise. */
export function ChallengeCalendar({ days, signed, home, note = "Closed trades only. A day runs from 5 pm to 5 pm New York time, the same as the daily loss limit." }: {
  days: Map<string, Day>; signed: (n: number) => string; home?: { day: string; label: string }; note?: string;
}) {
  const { day: today, label } = home ?? { day: tradingDay(Date.now()), label: "Today" };
  const [month, setMonth] = useState(today.slice(0, 7));
  const { weeks, total } = calendarMonth(month, days);
  const name = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  // Cells are narrow, so the currency is left to the heading.
  const short = (n: number) => signed(n).replace(/ [A-Z]+$/, "");

  return (
    <Panel
      title="Daily summary"
      action={
        <p className="text-label text-ex-muted">
          Month <span className={`font-mono font-semibold ${tone(total.net)}`}>{signed(total.net)}</span> · Days traded <span className="font-mono text-ex-text">{total.days}</span>
        </p>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button type="button" aria-label="Previous month" className={NAV} onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
        <h3 aria-live="polite" className="min-w-36 text-center text-body font-semibold text-ex-text">{name}</h3>
        <button type="button" aria-label="Next month" className={NAV} onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
        <button type="button" className={NAV} onClick={() => setMonth(today.slice(0, 7))}>{label}</button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] table-fixed border-separate border-spacing-1">
          <thead>
            <tr>
              {WEEKDAYS.map((d) => <th key={d} scope="col" className="pb-1 text-micro font-medium text-ex-muted">{d}</th>)}
              <th scope="col" className="pb-1 text-micro font-medium text-ex-muted">Week</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((week, i) => (
              <tr key={`${month}-${i}`}>
                {week.cells.map((cell, j) => (
                  <td key={j} className={`h-16 rounded-lg px-2 py-1.5 align-top ${!cell ? "" : !cell.day ? "border border-fg/[0.05]" : cell.day.net >= 0 ? "bg-ex-up-dim" : "bg-ex-down-dim"} ${cell?.key === today ? "outline outline-1 outline-ex-accent" : ""}`}>
                    {cell && (
                      <>
                        <div className="text-micro text-ex-muted">{cell.date}</div>
                        {cell.day && (
                          <>
                            <div className={`font-mono text-label font-semibold ${tone(cell.day.net)}`}>{short(cell.day.net)}</div>
                            <div className="text-micro text-ex-muted">{count(cell.day.trades)}</div>
                          </>
                        )}
                      </>
                    )}
                  </td>
                ))}
                <td className="rounded-lg bg-fg/[0.04] px-2 py-1.5 align-top">
                  <div className="text-micro text-ex-muted">Week {i + 1}</div>
                  <div className={`font-mono text-label font-semibold ${tone(week.total.net)}`}>{week.total.trades ? short(week.total.net) : "—"}</div>
                  {week.total.trades > 0 && <div className="text-micro text-ex-muted">{count(week.total.trades)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-micro text-ex-muted">{note}</p>
    </Panel>
  );
}
