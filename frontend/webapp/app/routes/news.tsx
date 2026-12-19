// News: a calm, readable feed of crypto and macro headlines from the backend's stored articles.
// Filter by asset, publisher or search text; a symbol chip puts that market on the chart.
// Clicking a headline selects it: the News assistant gets it as context ("this article"), and the
// row offers Ask AI or Open the article.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { Route } from "./+types/news";
import { EmptyNote, Page, Panel, Segmented } from "../components/shell/Page";
import { Button } from "../components/ui/Button";
import { Icon } from "../components/ui/Icon";
import { Skeleton } from "../components/ui/Skeleton";
import { useToast } from "../components/ui/Toast";
import { humanizeApiError } from "../lib/api/client";
import { EXCHANGE, exchangeOf, isForexExchange, registerExchange, type ListedMarket } from "../lib/api/market";
import {
  articleImpacts,
  fetchBreakingNews,
  fetchNews,
  fetchNewsSources,
  publisherKey,
  type NewsArticle,
  type NewsImpact,
  type NewsSourceStatus,
} from "../lib/api/news";
import { formatAgo } from "../lib/format";
import { baseAsset } from "../lib/marketAssets";
import { useTradingStore } from "../lib/trading-store";
import { articleFocus, setAiFocus, useAiFocus } from "../lib/ai-focus";
import { FocusStrip } from "../components/ai/FocusStrip";

export function meta({}: Route.MetaArgs) {
  return [{ title: "News — TradingGurukul" }, { name: "description", content: "Crypto and macro market headlines" }];
}

type Mode = "latest" | "breaking";

const MODES: { id: Mode; label: string }[] = [
  { id: "latest", label: "Latest" },
  { id: "breaking", label: "Breaking" },
];

/** Asset filters (`?asset=`). The backend tags coins and FX/commodity codes in one column. */
const ASSET_FILTERS: { id: string; label: string }[] = [
  { id: "", label: "All" },
  { id: "BTC", label: "Bitcoin" },
  { id: "ETH", label: "Ethereum" },
  { id: "SOL", label: "Solana" },
  { id: "XRP", label: "XRP" },
  { id: "USD", label: "US Dollar" },
  { id: "XAU", label: "Gold" },
];

const PAGE_SIZE = 20;
const STABLECOINS = new Set(["USDT", "USDC"]);
/** The pair a currency chip opens, when it is listed. */
const CURRENCY_PAIR: Record<string, string> = { USD: "EURUSD", EUR: "EURUSD", GBP: "GBPUSD", JPY: "USDJPY", INR: "USDINR" };

type ChartTarget = { symbol: string; exchange: string };

/** The market a news chip should open, or null when nothing on the chart matches it. */
function chartTarget(impact: NewsImpact, markets: ListedMarket[]): ChartTarget | null {
  const code = impact.code.toUpperCase();
  const listed = (m: ListedMarket | undefined): ChartTarget | null => (m ? { symbol: m.market, exchange: m.exchange } : null);
  const exact = markets.find((m) => m.market === code);
  if (exact) return listed(exact);
  switch (impact.kind) {
    case "crypto":
      if (STABLECOINS.has(code)) return null;
      // Binance lists far more coins than the top-volume list the store keeps.
      return listed(markets.find((m) => m.base === code && m.quote === "USDT")) ?? { symbol: `${code}USDT`, exchange: EXCHANGE };
    case "currency": {
      const preferred = CURRENCY_PAIR[code];
      return (
        listed(markets.find((m) => m.market === preferred)) ??
        listed(markets.find((m) => isForexExchange(m.exchange) && (m.base === code || m.quote === code)))
      );
    }
    case "commodity":
      return listed(markets.find((m) => m.base === code || m.market === `${code}USD`));
    case "fx_pair":
      return null;
  }
}

/** Re-renders every `ms` so relative times stay fresh. */
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

function ago(iso: string): string {
  const text = formatAgo(new Date(iso).getTime());
  return text === "just now" ? text : `${text} ago`;
}

export default function NewsPage() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { symbol, setSymbol, markets } = useTradingStore();
  useNow(60_000);

  const [mode, setMode] = useState<Mode>("latest");
  const [asset, setAsset] = useState("");
  const [publisher, setPublisher] = useState("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");

  const [articles, setArticles] = useState<NewsArticle[]>([]);
  // The headline picked for the assistant: let go when it leaves the list or the page closes.
  const focus = useAiFocus();
  const picked = focus?.kind === "article" ? focus.id : null;
  useEffect(() => () => setAiFocus(null), []);
  useEffect(() => {
    if (picked && status === "ready" && !articles.some((a) => a.id === picked)) setAiFocus(null);
  });
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sources, setSources] = useState<NewsSourceStatus[]>([]);

  // Search text is sent after a short pause, and only from two characters (the backend's minimum).
  useEffect(() => {
    const id = window.setTimeout(() => setQ(search.trim().length >= 2 ? search.trim() : ""), 350);
    return () => window.clearTimeout(id);
  }, [search]);

  // Sources: the publisher filter and the status line under the feed.
  useEffect(() => {
    const abort = new AbortController();
    fetchNewsSources(abort.signal)
      .then(setSources)
      .catch(() => {
        // Optional: without it there is no publisher filter.
      });
    return () => abort.abort();
  }, []);

  const filterKey = mode === "breaking" ? "breaking" : `latest|${asset}|${publisher}|${q}`;
  const keyRef = useRef(filterKey);
  keyRef.current = filterKey;

  useEffect(() => {
    const abort = new AbortController();
    setStatus("loading");
    setCursor(null);
    const request =
      mode === "breaking"
        ? fetchBreakingNews(50, abort.signal).then((list) => ({ articles: list, nextCursor: null }))
        : fetchNews({ limit: PAGE_SIZE, asset, publisher, q }, abort.signal);
    request
      .then((page) => {
        setArticles(page.articles);
        setCursor(page.nextCursor);
        setStatus("ready");
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        setError(humanizeApiError(err));
        setStatus("error");
      });
    return () => abort.abort();
  }, [mode, asset, publisher, q, attempt]);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore || mode !== "latest") return;
    const key = filterKey;
    setLoadingMore(true);
    try {
      const page = await fetchNews({ limit: PAGE_SIZE, asset, publisher, q, cursor });
      if (keyRef.current !== key) return;
      setArticles((list) => [...list, ...page.articles.filter((a) => !list.some((x) => x.id === a.id))]);
      setCursor(page.nextCursor);
    } catch (err) {
      toast({ tone: "error", title: "Couldn't load more headlines", description: humanizeApiError(err) });
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore, mode, filterKey, asset, publisher, q, toast]);

  // The chart's pair as an extra filter when it isn't one of the presets (DOGE, EURUSD, …).
  const assetFilters = useMemo(() => {
    const exchange = exchangeOf(symbol);
    const code = isForexExchange(exchange) ? symbol : exchange === EXCHANGE ? baseAsset(symbol) : "";
    const extra = /^[A-Z0-9]{2,10}$/.test(code) && !ASSET_FILTERS.some((f) => f.id === code) ? [{ id: code, label: code }] : [];
    return [...ASSET_FILTERS, ...extra];
  }, [symbol]);

  const publishers = useMemo(
    () => sources.filter((s) => s.kind === "rss").map((s) => ({ key: publisherKey(s.name), name: s.name })),
    [sources],
  );

  const openOnChart = (target: ChartTarget) => {
    registerExchange(target.symbol, target.exchange);
    setSymbol(target.symbol);
    navigate("/chart");
  };

  const filtered = mode === "latest" && (asset !== "" || publisher !== "" || q !== "");
  const clearFilters = () => {
    setAsset("");
    setPublisher("");
    setSearch("");
    setQ("");
  };

  return (
    <Page
      title="News"
      subtitle="Crypto and macro headlines, newest first."
      width="max-w-[980px]"
      actions={
        <label className="relative flex items-center max-sm:w-full">
          <span className="pointer-events-none absolute left-2.5 text-ex-muted">
            <Icon size={14}>
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4 4" />
            </Icon>
          </span>
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              if (mode !== "latest") setMode("latest");
            }}
            placeholder="Search headlines"
            aria-label="Search headlines"
            maxLength={100}
            className="h-8 w-60 rounded-full border border-fg/[0.06] bg-fg/[0.04] pl-8 pr-3 text-body text-ex-text transition-colors placeholder:text-ex-muted focus:border-ex-accent focus:outline-none max-sm:w-full"
          />
        </label>
      }
    >
      <div className="reveal mb-5 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented label="Feed" value={mode} options={MODES} onChange={setMode} />
          {mode === "latest" && (
            <div role="group" aria-label="Asset" className="flex flex-wrap gap-1.5">
              {assetFilters.map((f) => (
                <FilterChip key={f.id || "all"} active={asset === f.id} onClick={() => setAsset(f.id)}>
                  {f.label}
                </FilterChip>
              ))}
            </div>
          )}
        </div>
        {mode === "latest" && publishers.length > 0 && (
          <div role="group" aria-label="Publisher" className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-label text-ex-muted">Source</span>
            <FilterChip small active={publisher === ""} onClick={() => setPublisher("")}>
              Any
            </FilterChip>
            {publishers.map((p) => (
              <FilterChip small key={p.key} active={publisher === p.key} onClick={() => setPublisher(publisher === p.key ? "" : p.key)}>
                {p.name}
              </FilterChip>
            ))}
          </div>
        )}
      </div>

      <Panel padded={false} className="reveal [--i:1]">
        {status === "loading" ? (
          <ArticleSkeleton />
        ) : status === "error" ? (
          <ErrorNote title="Couldn't load the news" message={error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : articles.length === 0 ? (
          mode === "breaking" ? (
            <EmptyNote>Nothing has been flagged as breaking in the last 24 hours.</EmptyNote>
          ) : filtered ? (
            <div className="pb-8 text-center">
              <EmptyNote>No headlines match these filters.</EmptyNote>
              <Button size="sm" onClick={clearFilters}>
                Clear filters
              </Button>
            </div>
          ) : (
            <EmptyNote>No headlines yet. Sources are checked every few minutes.</EmptyNote>
          )
        ) : (
          <ul className="reveal-fade divide-y divide-fg/[0.06]">
            {articles.map((article) => (
              <ArticleRow
                key={article.id}
                article={article}
                markets={markets}
                onOpenChart={openOnChart}
                selected={picked === article.id}
                onSelect={() => setAiFocus(picked === article.id ? null : articleFocus(article))}
              />
            ))}
          </ul>
        )}
      </Panel>

      {status === "ready" && cursor && mode === "latest" && (
        <div className="mt-5 flex justify-center">
          <Button onClick={() => void loadMore()} disabled={loadingMore} className="rounded-full px-5">
            {loadingMore ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}

      {sources.length > 0 && <SourcesLine sources={sources} />}
    </Page>
  );
}

function ArticleRow({
  article,
  markets,
  onOpenChart,
  selected,
  onSelect,
}: {
  article: NewsArticle;
  markets: ListedMarket[];
  onOpenChart: (target: ChartTarget) => void;
  selected: boolean;
  onSelect: () => void;
}) {
  const impacts = articleImpacts(article).slice(0, 8);
  const published = new Date(article.publishedAt);
  return (
    <li>
    <div className={`group flex gap-5 px-5 py-4 transition-colors ${selected ? "bg-ex-accent/10 shadow-[inset_3px_0_0_var(--color-ex-accent)]" : "hover:bg-fg/[0.02]"}`}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-micro text-ex-muted">
          <span className="font-medium text-ex-text/85">{article.publisher.name}</span>
          <span aria-hidden>·</span>
          <time dateTime={article.publishedAt} title={published.toLocaleString()}>
            {ago(article.publishedAt)}
          </time>
          {article.breaking && (
            <span className="rounded-full bg-ex-down/15 px-1.5 py-px font-semibold text-ex-down">Breaking</span>
          )}
        </div>
        <h3 className="mt-1 text-control font-semibold text-ex-text">
          <button
            type="button"
            aria-pressed={selected}
            aria-expanded={selected}
            onClick={onSelect}
            title={selected ? "Selected. Click again to clear." : "Ask AI about this headline or open the article"}
            className="rounded-sm text-left decoration-fg/30 underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
          >
            {article.title}
          </button>
        </h3>
        {article.summary && <p className="mt-1 line-clamp-2 text-body text-ex-muted">{article.summary}</p>}
        {impacts.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {impacts.map((impact) => {
              const target = chartTarget(impact, markets);
              const text = impact.kind === "fx_pair" ? impact.label : impact.code;
              return target ? (
                <button
                  key={impact.code}
                  type="button"
                  onClick={() => onOpenChart(target)}
                  title={`Open ${target.symbol} on the chart`}
                  className="press rounded-md bg-fg/[0.06] px-1.5 py-0.5 font-mono text-micro font-medium text-ex-accent-soft hover:bg-fg/[0.1]"
                >
                  {text}
                </button>
              ) : (
                <span
                  key={impact.code}
                  title={impact.label}
                  className="rounded-md bg-fg/[0.04] px-1.5 py-0.5 font-mono text-micro text-ex-muted"
                >
                  {text}
                </span>
              );
            })}
          </div>
        )}
      </div>
      {article.imageUrl && (
        <img
          src={article.imageUrl}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
          className="mt-1 size-[76px] shrink-0 rounded-xl border border-fg/[0.06] bg-ex-panel-2 object-cover transition-transform duration-500 ease-[var(--ease-out)] group-hover:scale-[1.04] max-sm:hidden"
        />
      )}
    </div>
    {selected && <FocusStrip note="The News assistant now knows this is the article you mean." href={article.url} className="px-5" />}
    </li>
  );
}

function FilterChip({
  active,
  onClick,
  small = false,
  children,
}: {
  active: boolean;
  onClick: () => void;
  small?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`press rounded-full font-medium ${small ? "h-6 px-2.5 text-micro" : "h-7 px-3 text-label"} ${
        active ? "bg-fg/[0.12] text-ex-text" : "bg-fg/[0.04] text-ex-muted hover:bg-fg/[0.08] hover:text-ex-text"
      }`}
    >
      {children}
    </button>
  );
}

function ArticleSkeleton() {
  return (
    <ul role="status" aria-label="Loading headlines" className="divide-y divide-fg/[0.06]">
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="flex gap-5 px-5 py-4">
          <div className="min-w-0 flex-1 space-y-2.5">
            <Skeleton className="block h-2.5 w-32" />
            <Skeleton className={`block h-4 ${i % 2 ? "w-3/4" : "w-11/12"}`} />
            <Skeleton className="block h-3 w-full" />
            <Skeleton className="block h-3 w-2/3" />
          </div>
          <Skeleton className="block size-[76px] shrink-0 rounded-xl max-sm:hidden" />
        </li>
      ))}
    </ul>
  );
}

function ErrorNote({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-1 px-5 py-10 text-center">
      <p className="text-body font-medium text-ex-text">{title}</p>
      {message && <p className="max-w-md text-label text-ex-muted">{message}</p>}
      <Button size="sm" onClick={onRetry} className="mt-3 rounded-full px-4">
        Retry
      </Button>
    </div>
  );
}

const SOURCE_DOT: Record<NewsSourceStatus["status"], string> = {
  ok: "bg-ex-up",
  failing: "bg-ex-down",
  pending: "bg-ex-muted",
};

function SourcesLine({ sources }: { sources: NewsSourceStatus[] }) {
  return (
    <div className="reveal-fade mt-8 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-micro text-ex-muted">
      {sources.map((s) => (
        <span
          key={s.id}
          className="inline-flex items-center gap-1.5"
          title={s.status === "ok" ? "Up to date" : s.status === "failing" ? "Last check failed" : "Waiting for first check"}
        >
          <span aria-hidden className={`size-1.5 rounded-full ${SOURCE_DOT[s.status]}`} />
          {s.name}
          {s.status === "failing" && <span className="sr-only"> (last check failed)</span>}
        </span>
      ))}
    </div>
  );
}
