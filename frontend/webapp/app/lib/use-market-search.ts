// Symbol search shared by the chart's picker and the Market page: matches the loaded market list
// at once, then adds the backend's full pair catalog (debounced).
import { useEffect, useMemo, useState } from "react";
import { searchMarkets, type ListedMarket } from "./api/market";

/** Markets whose symbol or name contains the query; "btc/usdt" finds BTCUSDT. */
export function matchMarkets(markets: ListedMarket[], query: string): ListedMarket[] {
  const q = query.trim().toUpperCase();
  if (!q) return [];
  const compact = q.replace(/[^A-Z0-9]/g, "");
  return markets.filter((m) => (compact !== "" && m.market.includes(compact)) || m.name.toUpperCase().includes(q));
}

export function useMarketSearch(markets: ListedMarket[], query: string) {
  const q = query.trim();
  // The answer remembers its query, so an older one is never shown for a newer query.
  const [answer, setAnswer] = useState<{ query: string; found: ListedMarket[]; failed: boolean } | null>(null);

  useEffect(() => {
    if (!q) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchMarkets(q, controller.signal)
        .then((found) => {
          if (!controller.signal.aborted) setAnswer({ query: q, found, failed: false });
        })
        .catch(() => {
          if (!controller.signal.aborted) setAnswer({ query: q, found: [], failed: true });
        });
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [q]);

  const current = q && answer?.query === q ? answer : null;
  const results = useMemo(() => {
    const local = matchMarkets(markets, q);
    const listed = new Set(local.map((m) => m.market));
    return [...local, ...(current?.found ?? []).filter((m) => !listed.has(m.market))];
  }, [markets, q, current]);

  return { results, searching: q !== "" && !current, failed: current?.failed ?? false };
}
