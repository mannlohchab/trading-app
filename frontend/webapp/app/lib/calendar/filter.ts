// Local calendar filters: impact chips, a text search, and a forex pair (two currencies).
import type { EarningsItem, EconomicEvent, Impact } from "./api";

const CURRENCY = /^[A-Z]{3}$/;

/** `EURUSD`, `EUR/USD` or `EUR USD` → `["EUR", "USD"]`. A single `USD` is not a pair. */
export function pairCurrencies(query: string): [string, string] | null {
  const compact = query.trim().toUpperCase().replace(/[\s/_-]+/g, "");
  if (!/^[A-Z]{6}$/.test(compact)) return null;
  return [compact.slice(0, 3), compact.slice(3)];
}

export function selectedCurrencies(a: string, b: string): string[] {
  return [...new Set([a, b].map((c) => c.trim().toUpperCase()).filter((c) => CURRENCY.test(c)))];
}

export function eventVisibleForImpact(event: EconomicEvent, impacts: Set<Impact>): boolean {
  return event.impact === "holiday" || event.impact === null || impacts.has(event.impact);
}

export function filterEconomicEvents<T extends EconomicEvent>(
  events: T[],
  opts: { impacts: Set<Impact>; search: string; currencyA: string; currencyB: string },
): T[] {
  const search = opts.search.trim();
  const picked = selectedCurrencies(opts.currencyA, opts.currencyB);
  const pair = pairCurrencies(search);
  const needle = search.toLowerCase();

  return events.filter((event) => {
    if (!eventVisibleForImpact(event, opts.impacts)) return false;
    if (picked.length && !picked.includes(event.currency)) return false;
    if (!search) return true;
    if (pair) return pair.includes(event.currency);
    return event.event.toLowerCase().includes(needle) || event.currency.toLowerCase().includes(needle);
  });
}

export function filterEarnings(items: EarningsItem[], query: string): EarningsItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  return items.filter((item) => item.symbol.toLowerCase().includes(needle) || (item.name ?? "").toLowerCase().includes(needle));
}
