import { useEffect, useMemo, useState } from "react";
import { Page, Segmented } from "../components/shell/Page";
import type { Route } from "./+types/calendar";
import { humanizeApiError } from "../lib/auth";
import { articleFocus, earningsFocus, economicFocus, setAiFocus, useAiFocus, type AiFocus } from "../lib/ai-focus";
import { FocusStrip } from "../components/ai/FocusStrip";
import { addDays, dayNews, istDay, istTime, listEarnings, listEvents, weekStart, type DayNews, type EarningsItem, type EconomicEvent, type Impact, type Market } from "../lib/calendar/api";
import { filterEarnings, filterEconomicEvents } from "../lib/calendar/filter";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Calendar — TradingGurukul" }];
}

const IMPACTS: { id: Impact; label: string; dot: string }[] = [
  { id: "high", label: "High", dot: "bg-ex-down" },
  { id: "medium", label: "Medium", dot: "bg-amber-500" },
  { id: "low", label: "Low", dot: "bg-yellow-400" },
];
const dot = (impact: Impact | null) => IMPACTS.find((i) => i.id === impact)?.dot ?? "bg-ex-muted";
const fmt = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });
const chip = (on: boolean) =>
  `h-8 rounded-full border px-3 text-body ${on ? "border-ex-accent bg-ex-accent text-ex-on-accent" : "border-ex-border bg-ex-panel text-ex-text hover:bg-ex-panel-2"}`;
const glassOn = (on: boolean) =>
  on
    ? "cal-glass lg-rim relative text-ex-text"
    : "border-ex-border bg-ex-panel text-ex-text hover:bg-ex-panel-2";

const MARKETS: { id: Market; label: string }[] = [
  { id: "forex", label: "Forex" },
  { id: "indian", label: "Indian" },
  { id: "crypto", label: "Crypto" },
];
const safeUrl = (u: string) => (/^https?:\/\//i.test(u) ? u : undefined);

function DayNewsSection({ date }: { date: string }) {
  const [news, setNews] = useState<DayNews | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [market, setMarket] = useState<Market>("forex");
  useEffect(() => {
    let live = true;
    setNews(null);
    setError(null);
    dayNews(date)
      .then((n) => live && setNews(n))
      .catch((e) => live && setError(humanizeApiError(e)));
    return () => {
      live = false;
    };
  }, [date]);
  const list = news?.groups[market] ?? [];
  // A headline picked here goes to the Calendar assistant; it is let go when it leaves the list.
  const focus = useAiFocus();
  useEffect(() => {
    if (focus?.kind === "article" && news && !list.some((a) => a.id === focus.id)) setAiFocus(null);
  });
  return (
    <section className="mt-8" aria-label="News on this day">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-control font-semibold text-ex-text">News on {fmt(date, { day: "numeric", month: "short" })}</h2>
        <div className="flex gap-2" role="tablist">
          {MARKETS.map((m) => (
            <button key={m.id} type="button" role="tab" aria-selected={market === m.id} onClick={() => setMarket(m.id)} className={chip(market === m.id)}>
              {m.label}
              <span className={`ml-1.5 text-label ${market === m.id ? "text-white/80" : "text-ex-muted"}`}>{news?.counts[m.id] ?? 0}</span>
            </button>
          ))}
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-body text-ex-down">{error}</p>}
      {!error && !news && <p className="mt-2 text-body text-ex-muted">Loading…</p>}
      {news && !error && (
        <div className="mt-2 overflow-hidden rounded-2xl border border-ex-border bg-ex-panel shadow-card">
          {!list.length && <p className="p-6 text-center text-body text-ex-muted">No {MARKETS.find((m) => m.id === market)?.label.toLowerCase()} news was published on this day.</p>}
          {list.map((a) => {
            const on = focus?.kind === "article" && focus.id === a.id;
            return (
            <div key={a.id} className="border-t border-ex-border first:border-t-0">
            <button
              type="button"
              aria-pressed={on}
              title={on ? "Selected. Click again to clear." : "Ask AI about this headline or open the article"}
              onClick={() => setAiFocus(on ? null : articleFocus(a))}
              className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors ${on ? "bg-ex-accent/10 shadow-[inset_3px_0_0_var(--color-ex-accent)]" : "hover:bg-ex-panel-2/60"}`}
            >
              <span className="w-12 shrink-0 pt-0.5 text-body tabular-nums text-ex-muted">{istTime(a.publishedAt)}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-body font-medium text-ex-text">
                  {a.breaking && <span className="mr-2 rounded bg-ex-down px-1.5 py-px text-micro font-bold text-white">BREAKING</span>}
                  {a.title}
                </span>
                {a.summary && <span className="mt-0.5 line-clamp-2 block text-label text-ex-muted">{a.summary}</span>}
                <span className="mt-1 flex flex-wrap items-center gap-1.5 text-micro text-ex-muted">
                  <span className="font-medium">{a.publisher.name}</span>
                  {a.assets.slice(0, 4).map((c) => (
                    <span key={c} className="rounded-full bg-ex-panel-2 px-1.5 py-px">{c}</span>
                  ))}
                </span>
              </span>
            </button>
            {on && <FocusStrip note="The Calendar assistant now knows this is the article you mean." href={safeUrl(a.url)} />}
            </div>
            );
          })}
          {news.counts[market] > list.length && <p className="border-t border-ex-border px-4 py-2 text-label text-ex-muted">Showing the latest {list.length} of {news.counts[market]}.</p>}
        </div>
      )}
    </section>
  );
}

export default function CalendarPage() {
  const today = istDay(Date.now());
  const [tab, setTab] = useState<"economic" | "earnings">("economic");
  const [week, setWeek] = useState(weekStart(today));
  const [selected, setSelected] = useState(today);
  const [events, setEvents] = useState<EconomicEvent[] | null>(null);
  const [earnings, setEarnings] = useState<EarningsItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [impacts, setImpacts] = useState<Set<Impact>>(new Set(["high", "medium", "low"]));
  const [search, setSearch] = useState("");
  const [currencyA, setCurrencyA] = useState("");
  const [currencyB, setCurrencyB] = useState("");
  const [symbol, setSymbol] = useState("");
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week]);

  useEffect(() => {
    let live = true;
    setError(null);
    setEvents(null);
    // Pad the UTC range by a day each side so IST evenings and early mornings are not cut off.
    listEvents(addDays(week, -1), addDays(week, 7))
      .then((r) => live && (setEvents(r.items), setStale(r.stale)))
      .catch((e) => live && setError(humanizeApiError(e)));
    return () => {
      live = false;
    };
  }, [week]);

  useEffect(() => {
    if (tab !== "earnings") return;
    let live = true;
    setError(null);
    listEarnings()
      .then((r) => live && (setEarnings(r.items), setStale(r.stale)))
      .catch((e) => live && setError(humanizeApiError(e)));
    return () => {
      live = false;
    };
  }, [tab]);

  const inWeek = useMemo(() => (events ?? []).map((e) => ({ ...e, day: istDay(Date.parse(e.time)) })).filter((e) => days.includes(e.day)), [events, days]);
  const currencies = useMemo(() => [...new Set(inWeek.map((e) => e.currency))].sort(), [inWeek]);
  const visible = useMemo(
    () => filterEconomicEvents(inWeek, { impacts, search, currencyA, currencyB }),
    [inWeek, impacts, search, currencyA, currencyB],
  );
  const byDay = (day: string) => visible.filter((e) => e.day === day);
  const dayEvents = byDay(selected).sort((a, b) => (a.allDay === b.allDay ? a.time.localeCompare(b.time) : a.allDay ? -1 : 1));
  const matchedEarnings = useMemo(() => filterEarnings(earnings ?? [], symbol), [earnings, symbol]);
  const dayEarnings = matchedEarnings.filter((e) => e.reportDate === selected);

  // The row the user clicked goes to the Calendar assistant as context. It is let go when it is no
  // longer on screen (another day, tab or filter) and when the page closes.
  const focus = useAiFocus();
  useEffect(() => () => setAiFocus(null), []);
  useEffect(() => {
    // Headlines are looked after by the day's news section.
    if (!focus || focus.kind === "article") return;
    const shown =
      focus.kind === "economic"
        ? tab === "economic" && dayEvents.some((e) => e.id === focus.id)
        : tab === "earnings" && dayEarnings.some((e) => `${e.symbol}-${e.reportDate}` === focus.id);
    // Wait for the lists to load before deciding.
    if (!shown && (tab === "economic" ? events : earnings)) setAiFocus(null);
  });
  const pick = (next: AiFocus) => setAiFocus(focus?.kind === next.kind && focus.id === next.id ? null : next);
  const toggle = (i: Impact) =>
    setImpacts((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  const go = (nextWeek: string, pick?: string) => {
    setWeek(nextWeek);
    setSelected(pick ?? nextWeek);
  };

  return (
    <Page
      title="Calendar"
      subtitle="Economic releases and company earnings, day by day. Times are in IST."
      width="max-w-5xl"
      actions={
        <Segmented
          label="Calendar"
          value={tab}
          onChange={setTab}
          options={[
            { id: "economic", label: "Economic events" },
            { id: "earnings", label: "Earnings" },
          ]}
        />
      }
    >

      <div className="mt-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => go(addDays(week, -7))} aria-label="Previous week" className="h-8 w-8 rounded-full border border-ex-border bg-ex-panel text-ex-text hover:bg-ex-panel-2">
            ‹
          </button>
          <button type="button" onClick={() => go(weekStart(today), today)} className={chip(false)}>
            Today
          </button>
          <button type="button" onClick={() => go(addDays(week, 7))} aria-label="Next week" className="h-8 w-8 rounded-full border border-ex-border bg-ex-panel text-ex-text hover:bg-ex-panel-2">
            ›
          </button>
        </div>
        <div className="text-control font-medium text-ex-text">
          {fmt(week, { day: "numeric", month: "short" })} – {fmt(addDays(week, 6), { day: "numeric", month: "short", year: "numeric" })}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-7 gap-2">
        {days.map((d) => {
          const list = tab === "economic" ? byDay(d) : matchedEarnings.filter((e) => e.reportDate === d);
          const high = tab === "economic" && list.some((e) => (e as EconomicEvent).impact === "high");
          const on = d === selected;
          return (
            <button
              key={d}
              type="button"
              onClick={() => setSelected(d)}
              aria-pressed={on}
              className={`flex flex-col items-center rounded-2xl border px-1 py-2.5 ${glassOn(on)} ${d === today && !on ? "ring-1 ring-ex-accent" : ""}`}
            >
              <span className={`text-micro uppercase tracking-wide ${on ? "text-ex-text-2" : "text-ex-muted"}`}>{fmt(d, { weekday: "short" })}</span>
              <span className="text-[20px] font-semibold leading-tight">{fmt(d, { day: "numeric" })}</span>
              <span className={`mt-0.5 flex items-center gap-1 text-micro ${on ? "text-ex-text-2" : "text-ex-muted"}`}>
                {high && <span className="size-1.5 rounded-full bg-ex-down" />}
                {list.length ? `${list.length} event${list.length === 1 ? "" : "s"}` : "—"}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {tab === "economic" ? (
          <>
            {IMPACTS.map((i) => (
              <button key={i.id} type="button" aria-pressed={impacts.has(i.id)} onClick={() => toggle(i.id)} className={`h-8 rounded-full border px-3 text-body ${impacts.has(i.id) ? glassOn(true) : "cal-glass-off"} flex items-center gap-1.5`}>
                <span className={`size-2 rounded-full ${i.dot}`} />
                {i.label}
              </button>
            ))}
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search events, currency, or pair"
              aria-label="Search events, currency, or pair"
              className="h-8 w-64 rounded-full border border-ex-border bg-ex-panel px-3 text-body text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-accent"
            />
            <select value={currencyA} onChange={(e) => setCurrencyA(e.target.value)} aria-label="First currency" className="h-8 rounded-full border border-ex-border bg-ex-panel px-3 text-body text-ex-text outline-none focus:border-ex-accent">
              <option value="">Currency</option>
              {currencies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select value={currencyB} onChange={(e) => setCurrencyB(e.target.value)} aria-label="Second currency" className="h-8 rounded-full border border-ex-border bg-ex-panel px-3 text-body text-ex-text outline-none focus:border-ex-accent">
              <option value="">Currency</option>
              {currencies.map((c) => (
                <option key={`b-${c}`} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </>
        ) : (
          <input value={symbol} onChange={(e) => setSymbol(e.target.value)} placeholder="Filter by symbol or company, e.g. AAPL" aria-label="Symbol or company" maxLength={40} className="h-8 w-64 rounded-full border border-ex-border bg-ex-panel px-3 text-body text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-accent" />
        )}
      </div>

      <h2 className="mt-5 text-control font-semibold text-ex-text">
        {fmt(selected, { weekday: "long", day: "numeric", month: "long" })}
        {selected === today && <span className="ml-2 rounded-full bg-ex-accent px-2 py-0.5 text-micro font-medium text-ex-on-accent">Today</span>}
      </h2>

      <div className="mt-2">
        {error && (
          <p role="alert" className="text-body text-ex-down">
            {error}
          </p>
        )}
        {!error && ((tab === "economic" && !events) || (tab === "earnings" && !earnings)) && <p className="text-body text-ex-muted">Loading…</p>}

        {tab === "economic" && events && !error && (
          <div className="overflow-hidden rounded-2xl border border-ex-border bg-ex-panel shadow-card">
            {!dayEvents.length && <p className="p-6 text-center text-body text-ex-muted">No events on this day for the current filters.</p>}
            {dayEvents.map((e) => {
              const on = focus?.kind === "economic" && focus.id === e.id;
              return (
              <div key={e.id} className="border-t border-ex-border first:border-t-0">
              <button
                type="button"
                aria-pressed={on}
                title={on ? "Selected: the Calendar assistant sees this event. Click again to clear." : "Select this event so the Calendar assistant knows which one you mean"}
                onClick={() => pick(economicFocus(e))}
                className={`grid w-full grid-cols-[56px_44px_1fr] items-start gap-3 px-4 py-3 text-left transition-colors md:grid-cols-[64px_52px_1fr_auto] ${on ? "bg-ex-accent/10 shadow-[inset_3px_0_0_var(--color-ex-accent)]" : "hover:bg-ex-panel-2/60"}`}
              >
                <span className="text-body tabular-nums text-ex-muted">{e.allDay ? "All day" : istTime(e.time)}</span>
                <span className="flex items-center gap-1.5 text-body font-semibold text-ex-text">
                  <span className={`size-2 rounded-full ${dot(e.impact)}`} title={`${e.impact ?? "unrated"} impact`} />
                  {e.currency}
                </span>
                <span className={`text-body text-ex-text ${e.impact === "holiday" ? "italic" : ""}`}>{e.event}</span>
                <span className="col-span-3 flex gap-4 text-label tabular-nums text-ex-muted md:col-span-1">
                  {([["Actual", e.actual], ["Forecast", e.forecast], ["Previous", e.previous]] as const).map(([k, v]) => (
                    <span key={k} className="flex flex-col">
                      <span className="text-micro uppercase tracking-wide">{k}</span>
                      <span className={k === "Actual" && v ? "font-semibold text-ex-text" : ""}>{v ?? "—"}</span>
                    </span>
                  ))}
                </span>
              </button>
              {on && <FocusStrip note="The Calendar assistant now knows this is the event you mean." />}
              </div>
              );
            })}
          </div>
        )}

        {tab === "earnings" && earnings && !error && (
          <div className="overflow-hidden rounded-2xl border border-ex-border bg-ex-panel shadow-card">
            {!dayEarnings.length && <p className="p-6 text-center text-body text-ex-muted">No earnings reports on this day{symbol ? " for that symbol or company" : ""}.</p>}
            {dayEarnings.map((e) => {
              const on = focus?.kind === "earnings" && focus.id === `${e.symbol}-${e.reportDate}`;
              return (
                <div key={`${e.symbol}-${e.reportDate}`} className="border-t border-ex-border first:border-t-0">
                  <button
                    type="button"
                    aria-pressed={on}
                    title={on ? "Selected: the Calendar assistant sees this report. Click again to clear." : "Select this report so the Calendar assistant knows which one you mean"}
                    onClick={() => pick(earningsFocus(e))}
                    className={`flex w-full items-center gap-3 px-4 py-3 text-left transition-colors ${on ? "bg-ex-accent/10 shadow-[inset_3px_0_0_var(--color-ex-accent)]" : "hover:bg-ex-panel-2/60"}`}
                  >
                    <span className="w-20 text-body font-semibold text-ex-text">{e.symbol}</span>
                    <span className="min-w-0 flex-1 truncate text-body text-ex-text">{e.name ?? ""}</span>
                    <span className="text-label tabular-nums text-ex-muted">{e.epsEstimate != null ? `EPS est. ${e.epsEstimate}${e.currency ? ` ${e.currency}` : ""}` : "No estimate"}</span>
                  </button>
                  {on && <FocusStrip note="The Calendar assistant now knows this is the report you mean." />}
                </div>
              );
            })}
          </div>
        )}
        <p className="mt-3 text-label text-ex-muted">
          {tab === "economic" ? "Source: Forex Factory weekly schedule. Times may change; events appear here once published." : "Source: Alpha Vantage. Report dates are company-announced and may change."}
          {stale && " Showing the last saved copy."}
        </p>
      </div>
      <DayNewsSection date={selected} />
    </Page>
  );
}
