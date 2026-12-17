import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { EXCHANGE, searchMarkets, type ListedMarket } from "../lib/api/market";
import { formatCompact, formatPct, formatPrice } from "../lib/format";
import { marketAssets } from "../lib/marketAssets";
import { toggleFavoriteSymbol, useFavoriteSymbols, useRecentSymbols } from "../lib/symbol-prefs";
import { useTradingStore } from "../lib/trading-store";
import { Kbd } from "./ui/Icon";
import { Modal } from "./ui/Modal";
import { EmptyState, Skeleton } from "./ui/Skeleton";

type Row = { kind: "market"; market: ListedMarket } | { kind: "bare"; symbol: string };
interface Section {
  title: string;
  rows: Row[];
}

const rowSymbol = (r: Row) => (r.kind === "market" ? r.market.market : r.symbol);

/** Most active USDT pairs, starred and recent pairs; typing searches the backend's full catalog. */
export function MarketPicker({
  open,
  initialQuery = "",
  onClose,
  onPick,
}: {
  open: boolean;
  initialQuery?: string;
  onClose: () => void;
  /** Called with the chosen pair instead of opening it on the chart (compare picker). */
  onPick?: (symbol: string) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} label="Symbol search">
      {open && <PickerBody initialQuery={initialQuery} onClose={onClose} onPick={onPick} />}
    </Modal>
  );
}

function PickerBody({ initialQuery, onClose, onPick }: { initialQuery: string; onClose: () => void; onPick?: (symbol: string) => void }) {
  const { markets, marketsStatus, reloadMarkets, symbol, setSymbol: setChartSymbol } = useTradingStore();
  const setSymbol = onPick ?? setChartSymbol;
  const favorites = useFavoriteSymbols();
  const recents = useRecentSymbols();
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<ListedMarket[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  // Debounced catalog search.
  useEffect(() => {
    const q = query.trim();
    setSearchFailed(false);
    if (!q) {
      setResults(null);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      searchMarkets(q, controller.signal)
        .then((found) => setResults(found))
        .catch(() => {
          if (controller.signal.aborted) return;
          setResults([]);
          setSearchFailed(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query]);

  const byMarket = useMemo(() => new Map(markets.map((m) => [m.market, m])), [markets]);
  const toRow = (s: string): Row => {
    const m = byMarket.get(s);
    return m ? { kind: "market", market: m } : { kind: "bare", symbol: s };
  };

  const sections: Section[] = useMemo(() => {
    const q = query.trim().toUpperCase();
    if (!q) {
      const out: Section[] = [];
      if (favorites.length) out.push({ title: "Starred", rows: favorites.map(toRow) });
      const recent = recents.filter((s) => !favorites.includes(s)).slice(0, 5);
      if (recent.length) out.push({ title: "Recent", rows: recent.map(toRow) });
      const shown = new Set([...favorites, ...recent]);
      const rows = (title: string, list: ListedMarket[]) => {
        const left = list.filter((m) => !shown.has(m.market));
        if (left.length) out.push({ title, rows: left.map((m) => ({ kind: "market", market: m })) });
      };
      rows("Most active", markets.filter((m) => m.exchange === EXCHANGE));
      rows("Forex", markets.filter((m) => m.exchange === "FOREX"));
      rows("Indian stocks", markets.filter((m) => m.exchange === "NSE"));
      return out;
    }
    const local = markets.filter((m) => m.market.includes(q) || m.name.toUpperCase().includes(q));
    const extra = (results ?? []).filter((r) => !local.some((l) => l.market === r.market));
    return [{ title: "Results", rows: [...local, ...extra].map((m) => ({ kind: "market", market: m })) }];
    // toRow only reads byMarket.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, markets, results, favorites, recents, byMarket]);

  const flat = sections.flatMap((s) => s.rows);
  useEffect(() => setActive(0), [query]);
  const activeIndex = Math.min(active, Math.max(0, flat.length - 1));

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const choose = (s: string) => {
    setSymbol(s);
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(flat.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = flat[activeIndex];
      if (row) choose(rowSymbol(row));
      else if (/^[A-Z0-9]{5,}$/i.test(query.trim())) choose(query.trim().toUpperCase());
    }
  };

  const loadingList = markets.length === 0 && marketsStatus === "loading";
  let index = -1;

  return (
    <div className="flex max-h-[70vh] flex-col">
      <div className="flex items-center gap-2 border-b border-ex-border px-3">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="shrink-0 text-ex-muted" aria-hidden>
          <circle cx="11" cy="11" r="6.5" />
          <path d="m20 20-4.2-4.2" strokeLinecap="round" />
        </svg>
        <input
          autoFocus
          data-autofocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={flat.length ? `${listId}-${activeIndex}` : undefined}
          aria-label="Search pairs"
          placeholder="Search pairs, e.g. ETH or solana"
          spellCheck={false}
          className="h-11 min-w-0 flex-1 bg-transparent text-control text-ex-text outline-none placeholder:text-ex-muted focus-visible:outline-none"
        />
        {searching && <span className="text-label text-ex-muted">Searching…</span>}
      </div>
      <div className="grid grid-cols-[1.5rem_1fr_auto_4.5rem_4.5rem] gap-x-3 px-3 py-1.5 text-label text-ex-muted">
        <span />
        <span>Pair</span>
        <span className="text-right">Last</span>
        <span className="text-right">24h</span>
        <span className="text-right">Volume</span>
      </div>
      <ul ref={listRef} id={listId} role="listbox" aria-label="Pairs" className="min-h-0 flex-1 overflow-y-auto pb-1">
        {loadingList &&
          Array.from({ length: 8 }, (_, i) => (
            <li key={i} className="grid grid-cols-[1.5rem_1fr_auto_4.5rem_4.5rem] items-center gap-x-3 px-3 py-2.5">
              <span />
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-3 w-16" />
              <Skeleton className="ml-auto h-3 w-10" />
              <Skeleton className="ml-auto h-3 w-10" />
            </li>
          ))}
        {!loadingList && marketsStatus === "error" && markets.length === 0 && !query.trim() && (
          <li>
            <EmptyState tone="error" title="Couldn't load the market list." action={{ label: "Try again", onClick: reloadMarkets }} />
          </li>
        )}
        {!loadingList && query.trim() && flat.length === 0 && !searching && (
          <li>
            <EmptyState
              tone={searchFailed ? "error" : "muted"}
              title={searchFailed ? "Search failed." : `No pairs match “${query.trim()}”.`}
              description={searchFailed ? "Check your connection and try again." : "Try the base asset, e.g. BTC, or a name like solana."}
            />
          </li>
        )}
        {!loadingList &&
          sections.map((section) =>
            section.rows.length === 0 ? null : (
              <li key={section.title} role="presentation">
                {(sections.length > 1 || section.title !== "Results") && (
                  <div className="px-3 pb-1 pt-2 text-micro font-semibold uppercase tracking-wide text-ex-muted">{section.title}</div>
                )}
                <ul role="presentation">
                  {section.rows.map((row) => {
                    index += 1;
                    const i = index;
                    const s = rowSymbol(row);
                    return (
                      <PickerRow
                        key={`${section.title}-${s}`}
                        id={`${listId}-${i}`}
                        index={i}
                        row={row}
                        active={i === activeIndex}
                        current={s === symbol}
                        starred={favorites.includes(s)}
                        onHover={() => setActive(i)}
                        onChoose={() => choose(s)}
                      />
                    );
                  })}
                </ul>
              </li>
            ),
          )}
      </ul>
      <div className="flex items-center gap-3 border-t border-ex-border px-3 py-1.5 text-micro text-ex-muted">
        <span className="flex items-center gap-1">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> move
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Enter</Kbd> open
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Esc</Kbd> close
        </span>
      </div>
    </div>
  );
}

function PickerRow({
  id,
  index,
  row,
  active,
  current,
  starred,
  onHover,
  onChoose,
}: {
  id: string;
  index: number;
  row: Row;
  active: boolean;
  current: boolean;
  starred: boolean;
  onHover: () => void;
  onChoose: () => void;
}) {
  const s = rowSymbol(row);
  const m = row.kind === "market" ? row.market : null;
  const [base, quote] = m ? [m.base, m.quote] : (marketAssets(s) ?? [s, ""]);
  return (
    <li
      id={id}
      data-index={index}
      role="option"
      aria-selected={active}
      onPointerMove={onHover}
      onClick={onChoose}
      className={`grid cursor-pointer grid-cols-[1.5rem_1fr_auto_4.5rem_4.5rem] items-center gap-x-3 px-3 py-2 font-mono text-body ${
        active ? "bg-ex-panel-2" : ""
      } ${current ? "text-ex-accent-soft" : "text-ex-text"}`}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={starred ? `Unstar ${s}` : `Star ${s}`}
        aria-pressed={starred}
        onClick={(e) => {
          e.stopPropagation();
          toggleFavoriteSymbol(s);
        }}
        className={`grid size-6 place-items-center rounded hover:bg-ex-hover ${starred ? "text-ex-star" : "text-ex-muted"}`}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill={starred ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" aria-hidden>
          <path d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8 6.6 19.7l1.1-6.1L3.2 9.4l6.1-.8z" strokeLinejoin="round" />
        </svg>
      </button>
      <span className="min-w-0 truncate">
        {base}
        <span className="text-ex-muted">/{quote}</span>
        {m && <span className="ml-2 font-sans text-label text-ex-muted">{m.name}</span>}
      </span>
      <span className="text-right">{m ? formatPrice(m.last, m.pricePrecision) : ""}</span>
      <span className={`text-right ${m ? (m.changePct24h >= 0 ? "text-ex-up" : "text-ex-down") : ""}`}>{m ? formatPct(m.changePct24h) : ""}</span>
      <span className="text-right text-ex-muted">{m ? formatCompact(m.volume24h) : ""}</span>
    </li>
  );
}
