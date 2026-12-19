// What the user picked on the page for the assistant: an economic release or an earnings report on
// the Calendar, or a news headline (Calendar or News page). The page sets it, that page's chat sends
// it with each message (so "this event" or "this article" means it), and the AI bubble shows it as
// the chat's context and offers questions about it. One thing at a time: picking another replaces it.
import { useSyncExternalStore } from "react";
import type { NewsArticle } from "./api/news";
import type { EarningsItem, EconomicEvent } from "./calendar/api";

export type AiFocus =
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
    }
  | {
      kind: "article";
      id: string;
      title: string;
      summary: string | null;
      url: string;
      publisher: string;
      publishedAt: string;
      assets: string[];
    };

let focus: AiFocus | null = null;
const listeners = new Set<() => void>();

export function setAiFocus(next: AiFocus | null) {
  if (next === focus || (next && focus && next.kind === focus.kind && next.id === focus.id)) return;
  focus = next;
  for (const l of listeners) l();
}

export const aiFocus = () => focus;

export function useAiFocus(): AiFocus | null {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => focus,
    () => null,
  );
}

export const economicFocus = (e: EconomicEvent): AiFocus => ({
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

export const earningsFocus = (e: EarningsItem): AiFocus => ({
  kind: "earnings",
  id: `${e.symbol}-${e.reportDate}`,
  symbol: e.symbol,
  name: e.name,
  reportDate: e.reportDate,
  fiscalEnd: e.fiscalEnd,
  epsEstimate: e.epsEstimate,
  currency: e.currency,
});

/** A headline from the News page or the Calendar's day news (both carry these fields). */
export const articleFocus = (a: Pick<NewsArticle, "id" | "title" | "summary" | "url" | "publisher" | "publishedAt" | "assets">): AiFocus => ({
  kind: "article",
  id: a.id,
  title: a.title,
  summary: a.summary,
  url: a.url,
  publisher: a.publisher.name,
  publishedAt: a.publishedAt,
  assets: a.assets,
});

/** Short label for the chat's context chip. */
export const focusLabel = (f: AiFocus) =>
  f.kind === "economic" ? `${f.currency} · ${f.event}` : f.kind === "earnings" ? `${f.symbol} earnings` : clip(f.title, 48);

/** How the chat's intro names it. */
export const focusName = (f: AiFocus) =>
  f.kind === "economic" ? `${f.currency} ${f.event}, the event you selected` : f.kind === "earnings" ? `${f.symbol}'s earnings, the report you selected` : `the headline you selected: ${clip(f.title, 90)}`;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const clean = (s: string | null | undefined, max: number) => {
  // The server drops the whole item over a quote, backtick or control character, so they go here.
  const v = (s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/["`]/g, "'").replace(/\s+/g, " ").trim();
  return v ? clip(v, max) : undefined;
};

/** What the page's chat sends: the item without the page's row id, bounded as the server checks it. */
export function focusContext(f: AiFocus) {
  if (f.kind === "article") {
    const assets = f.assets.filter((a) => /^[A-Z0-9]{2,12}$/.test(a)).slice(0, 12);
    return {
      article: {
        title: clean(f.title, 300) ?? "Untitled",
        ...(clean(f.summary, 600) ? { summary: clean(f.summary, 600) } : {}),
        publisher: clean(f.publisher, 80) ?? "Unknown",
        publishedAt: f.publishedAt,
        ...(assets.length ? { assets } : {}),
        ...(/^https?:\/\/[^\s"`<>]{1,1990}$/.test(f.url) ? { url: f.url } : {}),
      },
    };
  }
  return { calendarItem: calendarContext(f) };
}

function calendarContext(f: Exclude<AiFocus, { kind: "article" }>) {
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
export function focusIdeas(f: AiFocus): string[] {
  if (f.kind === "article") {
    const market = f.assets[0];
    return [market ? `What does this news mean for ${market}?` : "What does this news mean for the markets?", "Summarize it and tell me what to watch next"];
  }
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
