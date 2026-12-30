// Search bar of the Market page and the chart's watchlist: type to find a pair or stock, pin (star)
// it, or open its chart.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { pairTicker, type ListedMarket } from "../lib/api/market";
import { formatPct, formatPrice } from "../lib/format";
import { toggleFavoriteSymbol, useFavoriteSymbols } from "../lib/symbol-prefs";
import { useTradingStore } from "../lib/trading-store";
import { useMarketSearch } from "../lib/use-market-search";
import { PinButton } from "./PinButton";
import { useDismiss } from "./ui/dismiss";
import { Icon, Kbd } from "./ui/Icon";

export function MarketSearch({
  onOpen,
  watchlist = false,
}: {
  onOpen: (market: ListedMarket) => void;
  /** In the chart's watchlist panel: fills the panel's width, and pins are shown as stars. */
  watchlist?: boolean;
}) {
  const { markets } = useTradingStore();
  const pinned = useFavoriteSymbols();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const { results, searching, failed } = useMarketSearch(markets, query);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const shown = open && query.trim() !== "";
  useDismiss(shown, () => setOpen(false), [rootRef]);

  const index = Math.min(active, Math.max(0, results.length - 1));
  useEffect(() => {
    if (shown) listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [shown, index]);

  const choose = (market: ListedMarket) => {
    setQuery("");
    setOpen(false);
    onOpen(market);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      setActive(Math.max(0, Math.min(results.length - 1, index + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter" && shown && results[index]) {
      e.preventDefault();
      if (e.shiftKey) toggleFavoriteSymbol(results[index].market);
      else choose(results[index]);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`relative ${watchlist ? "w-full" : "w-72 max-w-full max-sm:w-full"}`}
      onBlur={(e) => {
        // Tabbing away closes the list; a click on it leaves nothing newly focused.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <label className="flex h-8 items-center gap-2 rounded-[8px] border border-ex-border bg-fg/[0.04] px-2.5 text-ex-muted focus-within:border-ex-border-strong">
        <Icon size={14}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="m20 20-4.2-4.2" />
        </Icon>
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown && results.length ? `${listId}-${index}` : undefined}
          aria-label="Search markets"
          placeholder={watchlist ? "Search to add or open" : "Search markets to pin"}
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-body text-ex-text outline-none placeholder:text-ex-muted focus-visible:outline-none"
        />
      </label>
      {shown && (
        <div className={`pop-in lg lg--strong lg-blur lg-rim absolute right-0 top-full z-(--z-menu) mt-1 rounded-[12px] p-1 ${watchlist ? "w-full" : "w-[min(26rem,calc(100vw-2rem))] max-sm:w-full"}`}>
          <ul ref={listRef} id={listId} role="listbox" aria-label="Markets" className="max-h-[50vh] overflow-y-auto">
            {results.map((m, i) => (
              <li
                key={m.market}
                id={`${listId}-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === index}
                onPointerMove={() => setActive(i)}
                onClick={() => choose(m)}
                className={`flex cursor-pointer items-center gap-2 rounded-md py-1.5 pl-1.5 pr-2.5 text-body text-ex-text ${i === index ? "bg-ex-hover" : ""}`}
              >
                <PinButton star={watchlist} symbol={m.market} pinned={pinned.includes(m.market)} tabIndex={-1} className="size-7 rounded-md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{pairTicker(m.market)}</span>
                  <span className="block truncate text-micro text-ex-muted">{m.name}</span>
                </span>
                <span className="text-right tabular-nums">
                  <span className="block">{formatPrice(m.last, m.pricePrecision)}</span>
                  <span className={`block text-micro ${m.changePct24h >= 0 ? "text-ex-up" : "text-ex-down"}`}>{formatPct(m.changePct24h)}</span>
                </span>
              </li>
            ))}
          </ul>
          {(searching || !results.length) && (
            <p role="status" className="px-3 py-2.5 text-label text-ex-muted">
              {searching ? "Searching…" : failed ? "Search failed. Check your connection and try again." : `Nothing matches “${query.trim()}”.`}
            </p>
          )}
          {results.length > 0 && (
            <div className="flex items-center gap-3 border-t border-fg/[0.07] px-2.5 pb-1 pt-1.5 text-micro text-ex-muted pointer-coarse:hidden">
              <span><Kbd>Enter</Kbd> {watchlist ? "open" : "open chart"}</span>
              <span><Kbd>Shift</Kbd> <Kbd>Enter</Kbd> {watchlist ? "star" : "pin"}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
