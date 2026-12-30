// Watchlist dock panel: starred pairs (plus recent ones) with live prices. Clicking a row opens
// the pair on the chart; the star adds or removes it. The search bar on top finds any other market.
import { useEffect, useMemo, useState } from "react";
import { fetchPinnedTickers, marketKey, pairCaption, pairTicker, registerExchange } from "../../lib/api/market";
import { subscribeQuotes } from "../../lib/api/socket";
import { formatPct, formatPrice } from "../../lib/format";
import { toggleFavoriteSymbol, useFavoriteSymbols, useRecentSymbols } from "../../lib/symbol-prefs";
import { useTradingStore } from "../../lib/trading-store";
import { usePriceFlash } from "../../lib/use-price-flash";
import type { Ticker } from "../../lib/types";
import { MarketSearch } from "../MarketSearch";
import { EmptyState } from "../ui/Skeleton";
import { PanelHeader } from "./PanelHeader";

function Star({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <path d="M12 3.6 14.6 9l5.9.6-4.4 4 1.2 5.8L12 16.4l-5.3 3-1.2-5.8-4.4-4L7.4 9 12 3.6z" strokeLinejoin="round" />
    </svg>
  );
}

function Row({
  symbol,
  ticker,
  selected,
  starred,
  onOpen,
}: {
  symbol: string;
  ticker: Ticker | undefined;
  selected: boolean;
  starred: boolean;
  onOpen: () => void;
}) {
  const last = ticker?.last ?? 0;
  const flash = usePriceFlash(last, symbol);
  const pct = ticker?.changePct24h ?? 0;
  const caption = pairCaption(symbol);
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`group flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left hover:bg-ex-panel-2 ${
        selected ? "bg-ex-panel-2" : ""
      }`}
    >
      <button
        type="button"
        aria-label={starred ? `Unstar ${symbol}` : `Star ${symbol}`}
        onClick={(e) => {
          e.stopPropagation();
          toggleFavoriteSymbol(symbol);
        }}
        className={`shrink-0 ${starred ? "text-ex-star" : "text-ex-muted opacity-0 hover:text-ex-text group-hover:opacity-100"}`}
      >
        <Star filled={starred} />
      </button>
      <div className="min-w-0 flex-1">
        <div className="truncate text-body font-medium text-ex-text">{pairTicker(symbol)}</div>
        {caption && <div className="truncate text-micro text-ex-muted">{caption}</div>}
      </div>
      <div className="text-right">
        <div className={`font-mono text-body text-ex-text ${flash}`}>{ticker ? formatPrice(last, ticker.pricePrecision) : "—"}</div>
        <div className={`font-mono text-micro ${pct > 0 ? "text-ex-up" : pct < 0 ? "text-ex-down" : "text-ex-muted"}`}>
          {ticker ? formatPct(pct) : ""}
        </div>
      </div>
    </div>
  );
}

export function WatchlistPanel({ onClose }: { onClose: () => void }) {
  const { symbol: current, setSymbol } = useTradingStore();
  const favorites = useFavoriteSymbols();
  const recents = useRecentSymbols();
  const recentOnly = useMemo(() => recents.filter((s) => !favorites.includes(s)), [recents, favorites]);
  const symbols = useMemo(() => [...new Set([...favorites, ...recentOnly])], [favorites, recentOnly]);
  const [tickers, setTickers] = useState<Record<string, Ticker>>({});
  const key = symbols.join(",");

  useEffect(() => {
    if (!key) return;
    const watched = key.split(",");
    const controller = new AbortController();
    fetchPinnedTickers(watched, controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        setTickers((m) => {
          const next = { ...m };
          for (const t of list) next[t.symbol] ??= t;
          return next;
        });
      })
      .catch(() => undefined);
    const unsubscribe = subscribeQuotes(watched.map(marketKey), (q) => {
      setTickers((m) => ({ ...m, [q.symbol]: q.ticker }));
    });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [key]);

  const starredCurrent = favorites.includes(current);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title="Watchlist"
        onClose={onClose}
        actions={
          !starredCurrent ? (
            <button
              type="button"
              onClick={() => toggleFavoriteSymbol(current)}
              className="flex h-6 items-center gap-1 rounded border border-ex-border-strong px-1.5 text-micro font-medium text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
            >
              <Star filled={false} />
              {current}
            </button>
          ) : undefined
        }
      />
      <div className="shrink-0 border-b border-ex-border p-2">
        <MarketSearch
          watchlist
          onOpen={(m) => {
            registerExchange(m.market, m.exchange);
            setSymbol(m.market);
          }}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {!symbols.length ? (
          <EmptyState
            title="Nothing starred yet"
            description="Search above and star a pair, or add the pair on the chart with the button above."
            action={{ label: `Add ${current}`, onClick: () => toggleFavoriteSymbol(current) }}
          />
        ) : (
          <>
            {favorites.map((s) => (
              <Row key={s} symbol={s} ticker={tickers[s]} selected={s === current} starred onOpen={() => setSymbol(s)} />
            ))}
            {recentOnly.length > 0 && (
              <>
                <div className="px-3 pb-1 pt-2 text-micro font-medium uppercase tracking-wide text-ex-muted">Recent</div>
                {recentOnly.map((s) => (
                  <Row key={s} symbol={s} ticker={tickers[s]} selected={s === current} starred={false} onOpen={() => setSymbol(s)} />
                ))}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
