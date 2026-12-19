// The calendar item the user clicked: an economic release or an earnings report. The Calendar page
// sets it, the Calendar chat sends it with each message (so "this event" means it), and the AI
// bubble shows it as the chat's context and offers questions about it.
import { useSyncExternalStore } from "react";
import type { EarningsItem, EconomicEvent } from "./api";

export type CalendarFocus =
  | {
      kind: "economic";
      /** The row's id on the page; not sent to the assistant. */
      id: string;
      event: string;
      currency: string;
      impact: EconomicEvent["impact"];
      time: string;
      allDay: boolean;
      actual: string | null;
      forecast: string | null;
      previous: string | null;
    }
  | {
      kind: "earnings";
      id: string;
      symbol: string;
      name: string | null;
      reportDate: string;
      fiscalEnd: string | null;
      epsEstimate: number | null;
      currency: string | null;
    };

let focus: CalendarFocus | null = null;
const listeners = new Set<() => void>();

export function setCalendarFocus(next: CalendarFocus | null) {
  if (next === focus || (next && focus && next.kind === focus.kind && next.id === focus.id)) return;
  focus = next;
  for (const l of listeners) l();
}

export const calendarFocus = () => focus;

export function useCalendarFocus(): CalendarFocus | null {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => focus,
    () => null,
  );
}

export const economicFocus = (e: EconomicEvent): CalendarFocus => ({
  kind: "economic",
  id: e.id,
  event: e.event,
  currency: e.currency,
  impact: e.impact,
  time: e.time,
  allDay: e.allDay,
  actual: e.actual,
  forecast: e.forecast,
  previous: e.previous,
});

export const earningsFocus = (e: EarningsItem): CalendarFocus => ({
  kind: "earnings",
  id: `${e.symbol}-${e.reportDate}`,
  symbol: e.symbol,
  name: e.name,
  reportDate: e.reportDate,
  fiscalEnd: e.fiscalEnd,
  epsEstimate: e.epsEstimate,
  currency: e.currency,
});

/** Short label for the chat's context chip. */
export const focusLabel = (f: CalendarFocus) => (f.kind === "economic" ? `${f.currency} · ${f.event}` : `${f.symbol} earnings`);

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const clean = (s: string | null | undefined, max: number) => {
  // The server drops the whole item over a quote, backtick or control character, so they go here.
  const v = (s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/["`]/g, "'").replace(/\s+/g, " ").trim();
  return v ? clip(v, max) : undefined;
};

/** What the Calendar chat sends: the item without the page's row id, bounded as the server checks it. */
export function focusContext(f: CalendarFocus) {
  if (f.kind === "economic") {
    return {
      kind: "economic" as const,
      event: clean(f.event, 120) ?? "Event",
      currency: /^[A-Z]{2,5}$/.test(f.currency) ? f.currency : "ALL",
      ...(f.impact ? { impact: f.impact } : {}),
      time: f.time,
      allDay: f.allDay,
      ...(clean(f.actual, 40) ? { actual: clean(f.actual, 40) } : {}),
      ...(clean(f.forecast, 40) ? { forecast: clean(f.forecast, 40) } : {}),
      ...(clean(f.previous, 40) ? { previous: clean(f.previous, 40) } : {}),
    };
  }
  return {
    kind: "earnings" as const,
    symbol: f.symbol,
    ...(clean(f.name, 120) ? { name: clean(f.name, 120) } : {}),
    reportDate: f.reportDate,
    ...(f.fiscalEnd ? { fiscalEnd: f.fiscalEnd } : {}),
    ...(f.epsEstimate != null && Number.isFinite(f.epsEstimate) ? { epsEstimate: f.epsEstimate } : {}),
    ...(f.currency ? { currency: f.currency } : {}),
  };
}

/** Questions the bubble offers about the selected item. */
export function focusIdeas(f: CalendarFocus): string[] {
  if (f.kind === "economic") {
    if (f.impact === "holiday") return [`How does the ${f.currency} holiday affect liquidity and spreads?`, "Which pairs should I be careful with that day?"];
    return f.actual
      ? [`What does this ${f.event} result mean for ${f.currency}?`, "How did the market react, and what should I watch next?"]
      : [`What is ${f.event} and why does it matter?`, `How could a beat or a miss move ${f.currency} pairs?`];
  }
  return [`What should I watch in ${f.symbol}'s earnings?`, `How does ${f.symbol} usually move around its earnings?`];
}

/** The page's "Ask AI" opens the bubble with this event as its context. */
export const OPEN_AI_EVENT = "app:open-ai-bubble";
export const openAiBubble = () => window.dispatchEvent(new Event(OPEN_AI_EVENT));
