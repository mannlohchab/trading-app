// Market overview: spot forex (exchange FOREX) and crypto (Binance) in Apple Stocks-style
// lists, under the pairs and stocks the user pinned. Clicking a row opens its chart; "Ask AI"
// hands the pair to the assistant.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import type { Route } from "./+types/market";
import { MarketSearch } from "../components/MarketSearch";
import { PinButton } from "../components/PinButton";
import { MonoFrame } from "../components/shell/MonoFrame";
import { EmptyNote, Page, Panel, Segmented } from "../components/shell/Page";
import { Skeleton } from "../components/ui/Skeleton";
import { Sparkline } from "../components/ui/Sparkline";
import { useAiActions } from "../lib/ai-chat";
import { humanizeApiError } from "../lib/api/client";
import { emptyTicker, EXCHANGE, exchangeOf, fetchPinnedTickers, fetchSparklines, fetchTickerList, isForexExchange, pairCaption, pairTicker, registerExchange } from "../lib/api/market";
import { formatCompact, formatPrice } from "../lib/format";
import { useFavoriteSymbols } from "../lib/symbol-prefs";
import { useStyle } from "../lib/theme";
import { useTradingStore } from "../lib/trading-store";
import type { Ticker } from "../lib/types";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Market — TradingGurukul" }, { name: "description", content: "Live forex and crypto prices" }];
}

type Row = Ticker & { exchange: string };

type Kind = "forex" | "crypto" | "pinned";
const isCrypto = (t: Row) => t.exchange.startsWith(EXCHANGE);

type CryptoSort = "volume" | "gainers" | "losers";
type Load<T> = { status: "loading" } | { status: "ready"; data: T } | { status: "error"; message: string };

/** Polls a loader; keeps the last good data on screen while refreshing. */
function usePolled<T>(load: (signal: AbortSignal) => Promise<T>, everyMs: number, deps: unknown[]): [Load<T>, () => void] {
  const [state, setState] = useState<Load<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let abort = new AbortController();
    let timer = 0;
    const run = async () => {
      try {
        const data = await load(abort.signal);
        setState({ status: "ready", data });
      } catch (err) {
        if (abort.signal.aborted) return;
        setState((s) => (s.status === "ready" ? s : { status: "error", message: humanizeApiError(err) }));
      }
      timer = window.setTimeout(() => {
        abort = new AbortController();
        void run();
      }, everyMs);
    };
    setState({ status: "loading" });
    void run();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, attempt]);
  return [state, () => setAttempt((n) => n + 1)];
}

const PINNED_POLL_MS = 30_000;

/** The pinned pairs in the order they were pinned. A new pin shows at once and gets its price when it lands. */
function usePinnedRows(view: "all" | "forex" | "crypto"): Row[] {
  const symbols = useFavoriteSymbols();
  const [tickers, setTickers] = useState<Record<string, Ticker>>({});
  const key = symbols.join(",");
  useEffect(() => {
    if (!key) return;
    const abort = new AbortController();
    let timer = 0;
    const load = async () => {
      try {
        const list = await fetchPinnedTickers(key.split(","), abort.signal);
        if (abort.signal.aborted) return;
        setTickers((m) => ({ ...m, ...Object.fromEntries(list.map((t) => [t.symbol, t])) }));
      } catch {
        if (abort.signal.aborted) return; // rows keep their last price
      }
      timer = window.setTimeout(load, PINNED_POLL_MS);
    };
    void load();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [key]);
  return useMemo(() => {
    const rows = symbols.map((s) => ({ ...(tickers[s] ?? emptyTicker(s)), exchange: exchangeOf(s) }));
    if (view === "all") return rows;
    return rows.filter((t) => (view === "forex" ? isForexExchange(t.exchange) : isCrypto(t)));
  }, [symbols, tickers, view]);
}

export default function MarketPage() {
  const [view, setView] = useState<"all" | "forex" | "crypto">("all");
  const [cryptoSort, setCryptoSort] = useState<CryptoSort>("volume");
  // Forex is polled slowly (the backend caches its quotes); crypto is free and fast.
  const [forex, retryForex] = usePolled((signal) => fetchTickerList({ exchange: "FOREX" }, signal), 120_000, []);
  const [crypto, retryCrypto] = usePolled(
    (signal) => fetchTickerList({ exchange: "BINANCE", quote: "USDT", sort: cryptoSort, limit: 20 }, signal),
    15_000,
    [cryptoSort],
  );
  const [movers] = usePolled((signal) => fetchTickerList({ exchange: "BINANCE", quote: "USDT", sort: "gainers", limit: 4 }, signal), 30_000, []);

  const pinned = usePinnedRows(view);
  const openChart = useOpenChart();
  const mono = useStyle() === "mono";
  const search = <MarketSearch onOpen={(m) => openChart({ symbol: m.market, exchange: m.exchange })} />;

  const viewSwitch = (
    <Segmented
      label="Markets"
      value={view}
      onChange={setView}
      options={[
        { id: "all", label: "All" },
        { id: "forex", label: "Forex" },
        { id: "crypto", label: "Crypto" },
      ]}
    />
  );
  const sortSwitch = (
    <Segmented
      label="Crypto list"
      value={cryptoSort}
      onChange={setCryptoSort}
      options={[
        { id: "volume", label: "Most traded" },
        { id: "gainers", label: "Gainers" },
        { id: "losers", label: "Losers" },
      ]}
    />
  );
  const moverCards = view !== "forex" && (
    <div className={`mono-cells mono-bleed stagger ${mono ? "!border-t-0" : "mb-6"} grid grid-cols-4 gap-3 max-lg:grid-cols-2`}>
      {movers.status === "ready"
        ? movers.data.map((t) => <MoverCard key={t.symbol} t={t} />)
        : [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[92px] rounded-2xl" />)}
    </div>
  );
  const pinnedTable = pinned.length > 0 && <TickerTable mono={mono} state={{ status: "ready", data: pinned }} kind="pinned" />;
  const forexTable = <TickerTable mono={mono} state={forex} onRetry={retryForex} kind="forex" empty="Forex prices aren't available yet. They appear as soon as the forex feed sends its first prices." />;
  const cryptoTable = <TickerTable mono={mono} state={crypto} onRetry={retryCrypto} kind="crypto" empty="No crypto prices right now." />;

  if (mono) {
    const head = "flex min-h-11 flex-wrap items-center gap-3 border-b border-ex-border px-5 py-2 max-md:px-3";
    return (
      <MonoFrame title="Market" icon="market" actions={search} tabs={viewSwitch}>
        {pinnedTable && (
          <section aria-label="Pinned">
            <div className={head}>
              <h2 className="text-[13px] text-ex-text">Pinned</h2>
            </div>
            {pinnedTable}
          </section>
        )}
        <div className="px-5 max-md:px-3">{moverCards}</div>
        {view !== "crypto" && (
          <section aria-label="Forex">
            <div className={head}>
              <h2 className="text-[13px] text-ex-text">Forex</h2>
              <span className="text-label text-ex-muted">Spot · live</span>
            </div>
            {forexTable}
          </section>
        )}
        {view !== "forex" && (
          <section aria-label="Crypto">
            <div className={head}>
              <h2 className="text-[13px] text-ex-text">Crypto</h2>
              <div className="ml-auto">{sortSwitch}</div>
            </div>
            {cryptoTable}
          </section>
        )}
      </MonoFrame>
    );
  }

  return (
    <Page title="Market" subtitle="Live forex and crypto. Click any row to open its chart." actions={<>{search}{viewSwitch}</>}>
      {pinnedTable && (
        <div className="mb-6">
          <Panel title="Pinned" padded={false}>
            {pinnedTable}
          </Panel>
        </div>
      )}
      {moverCards}

      {/* The lists rise in just after the movers row. */}
      <div className={`stagger grid gap-6 [--reveal-delay:110ms] ${view === "all" ? "grid-cols-[minmax(0,5fr)_minmax(0,6fr)] max-xl:grid-cols-1" : "grid-cols-1"}`}>
        {view !== "crypto" && (
          <Panel title="Forex" action={<span className="text-micro text-ex-muted">Spot · live</span>} padded={false}>
            {forexTable}
          </Panel>
        )}
        {view !== "forex" && (
          <Panel title="Crypto" padded={false} action={sortSwitch}>
            {cryptoTable}
          </Panel>
        )}
      </div>
    </Page>
  );
}

function useOpenChart() {
  const { setSymbol } = useTradingStore();
  const navigate = useNavigate();
  return useCallback(
    (t: Pick<Row, "symbol" | "exchange">) => {
      registerExchange(t.symbol, t.exchange);
      setSymbol(t.symbol);
      navigate("/chart");
    },
    [setSymbol, navigate],
  );
}

function ChangePill({ pct: raw }: { pct: number }) {
  // Changes that round to zero show as 0.00%, never "-0.00%".
  const pct = Math.abs(raw) < 0.005 ? 0 : raw;
  const up = pct >= 0;
  return (
    <span
      className={`inline-flex min-w-[72px] justify-end rounded-md px-2 py-0.5 font-mono text-label font-semibold text-white ${up ? "bg-ex-up-strong" : "bg-ex-down-strong"}`}
    >
      {up ? "+" : ""}
      {pct.toFixed(2)}%
    </span>
  );
}

function MoverCard({ t }: { t: Row }) {
  const open = useOpenChart();
  return (
    <button
      type="button"
      onClick={() => open(t)}
      className="surface spotlight lift rounded-2xl px-4 py-3.5 text-left hover:border-fg/[0.12]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-body font-semibold text-ex-text">{pairTicker(t.symbol)}</span>
        <span className={`font-mono text-label font-semibold ${t.changePct24h >= 0 ? "text-ex-up" : "text-ex-down"}`}>
          {t.changePct24h >= 0 ? "+" : ""}
          {t.changePct24h.toFixed(2)}%
        </span>
      </div>
      <div className="mt-0.5 truncate text-micro text-ex-muted">{pairCaption(t.symbol)}</div>
      <div className="mt-2 font-mono text-control text-ex-text">{formatPrice(t.last, t.pricePrecision)}</div>
    </button>
  );
}

/**
 * The last 24 hours (hourly closes) for every row in a list, refreshed every few minutes. The
 * backend batches and caches these (forex for longer, since forex data costs API calls)
 * and spends only spare credits on them, so rows still without a line ask again a minute later.
 */
function useSparklines(rows: Row[] | null): Record<string, number[]> {
  const [series, setSeries] = useState<Record<string, number[]>>({});
  // "EXCHANGE:SYMBOL" for each row, since pinned rows come from several exchanges.
  const key = rows ? rows.map((r) => `${r.exchange}:${r.symbol}`).join(",") : "";
  useEffect(() => {
    if (!key) return;
    const byExchange = new Map<string, string[]>();
    for (const entry of key.split(",")) {
      const [exchange, symbol] = entry.split(":");
      byExchange.set(exchange, [...(byExchange.get(exchange) ?? []), symbol]);
    }
    const abort = new AbortController();
    let timer = 0;
    const load = async () => {
      let missing = false;
      await Promise.all(
        [...byExchange].map(async ([exchange, symbols]) => {
          try {
            const next = await fetchSparklines(exchange, symbols, { timeframe: "1h", limit: 24 }, abort.signal);
            if (abort.signal.aborted) return;
            if (Object.values(next).some((closes) => closes.length < 2)) missing = true;
            // Keep a row's last line when this answer had none for it.
            setSeries((prev) => ({ ...prev, ...Object.fromEntries(Object.entries(next).filter(([, c]) => c.length >= 2)) }));
          } catch {
            missing = true; // rows keep their last line, or a flat placeholder
          }
        }),
      );
      if (abort.signal.aborted) return;
      timer = window.setTimeout(load, missing ? 60_000 : 5 * 60_000);
    };
    void load();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [key]);
  return series;
}

/** A row's 24-hour line, ending at the live price shown beside it. */
function RowSparkline({ t, closes, name }: { t: Row; closes: number[] | undefined; name: string }) {
  // The newest hourly candle is still forming: its close is the live price.
  const values = closes && closes.length >= 2 && t.last > 0 ? [...closes.slice(0, -1), t.last] : closes ?? [];
  // Same colour as the row's change pill (changes that round to 0.00% count as up).
  const up = Math.abs(t.changePct24h) < 0.005 || t.changePct24h >= 0;
  return <Sparkline values={values} up={up} label={values.length >= 2 ? `${name}, last 24 hours, ${up ? "up" : "down"}` : undefined} />;
}

function PairBadge({ t }: { t: Row }) {
  const base = isForexExchange(t.exchange) ? t.symbol.slice(0, 3) : t.symbol.replace(/USDT$/, "");
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-full @max-[26rem]:hidden bg-gradient-to-br from-ex-hover to-ex-panel-2 text-micro font-semibold tracking-tight text-ex-text ring-1 ring-fg/[0.08]">
      {base.slice(0, 4)}
    </span>
  );
}

/** Name, plus the 24-hour volume where the exchange reports one worth showing. */
const rowDetail = (t: Row) =>
  isCrypto(t) ? `${pairCaption(t.symbol) ?? pairTicker(t.symbol)}${t.last ? ` · Vol ${formatCompact(t.quoteVolume24h)}` : ""}` : (pairCaption(t.symbol) ?? "");

function TickerTable({ state, onRetry, kind, empty, mono }: { mono: boolean; state: Load<Row[]>; onRetry?: () => void; kind: Kind; empty?: string }) {
  const pinned = useFavoriteSymbols();
  const open = useOpenChart();
  const navigate = useNavigate();
  const { send } = useAiActions();
  const sparklines = useSparklines(state.status === "ready" ? state.data : null);

  if (state.status === "loading") {
    return (
      <div className="space-y-3 px-5 pb-5 pt-2">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-11 rounded-xl" />
        ))}
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="px-5 pb-6 pt-2 text-center">
        <p className="text-body text-ex-muted">{state.message}</p>
        <button type="button" onClick={onRetry} className="press mt-3 rounded-full bg-fg/[0.08] px-4 py-1.5 text-label text-ex-text hover:bg-fg/[0.12]">
          Retry
        </button>
      </div>
    );
  }
  if (!state.data.length) return <EmptyNote>{empty}</EmptyNote>;

  const ask = (symbol: string) => {
    navigate("/home");
    void send(`Analyze ${symbol} on the 1h chart: open it, add the indicators that matter and mark the key levels.`, { page: "home" });
  };
  const askIcon = (
    <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
      <path d="M12 2.5c.5 4.6 2.9 7 7.5 7.5-4.6.5-7 2.9-7.5 7.5-.5-4.6-2.9-7-7.5-7.5 4.6-.5 7-2.9 7.5-7.5Z" />
    </svg>
  );

  if (mono) {
    const th = "text-left text-ex-muted";
    return (
      <div className="overflow-x-auto">
        {/* Fixed widths, so the forex and crypto columns line up. */}
        <table className="w-full min-w-[760px] table-fixed tabular-nums max-sm:min-w-0">
          <thead>
            <tr>
              <th aria-label="Row" className="w-11 max-sm:hidden" />
              <th className={th}>Pair</th>
              <th className={`${th} max-sm:hidden`}>{kind !== "forex" ? "Name · 24h volume" : "Name"}</th>
              <th className={`${th} w-[160px] max-sm:hidden`}>Last 24 hours</th>
              <th className={`${th} w-[140px] !text-right max-sm:w-[88px]`}>Price</th>
              <th className={`${th} w-[120px] !text-right max-sm:w-[76px]`}>Change</th>
              <th aria-label="Pin" className="w-12 max-sm:w-9" />
              <th aria-label="Ask AI" className="w-12 max-sm:w-9" />
            </tr>
          </thead>
          <tbody>
            {state.data.map((t, i) => {
              const change = Math.abs(t.changePct24h) < 0.005 ? 0 : t.changePct24h;
              return (
                <tr key={t.symbol} onClick={() => open(t)} className="cursor-pointer text-ex-text transition-colors hover:bg-fg/[0.02]">
                  <td className="row-no max-sm:hidden">{i + 1}</td>
                  <td className="overflow-hidden text-ellipsis">
                    <button type="button" className="text-left">
                      {pairTicker(t.symbol)}
                    </button>
                  </td>
                  <td className="overflow-hidden text-ellipsis text-ex-muted max-sm:hidden">
                    {rowDetail(t)}
                  </td>
                  <td className="max-sm:hidden">
                    <span className="block w-[120px]">
                      <RowSparkline t={t} closes={sparklines[t.symbol]} name={pairTicker(t.symbol)} />
                    </span>
                  </td>
                  <td className="text-right">{t.last ? formatPrice(t.last, t.pricePrecision) : "—"}</td>
                  <td className={`text-right ${!t.last ? "text-ex-muted" : change >= 0 ? "text-ex-up" : "text-ex-down"}`}>
                    {t.last ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%` : "—"}
                  </td>
                  <td className="max-sm:!px-1.5">
                    <PinButton symbol={t.symbol} pinned={pinned.includes(t.symbol)} className="size-6 rounded-md" />
                  </td>
                  <td className="max-sm:!px-1.5">
                    <button
                      type="button"
                      title={`Ask TradingGurukul AI about ${t.symbol}`}
                      aria-label={`Ask TradingGurukul AI about ${t.symbol}`}
                      onClick={(e) => {
                        e.stopPropagation(); // The row itself opens the chart.
                        ask(t.symbol);
                      }}
                      className="grid size-6 place-items-center rounded-md text-ex-muted hover:bg-fg/[0.08] hover:text-ex-text"
                    >
                      {askIcon}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <ul className="@container divide-y divide-fg/[0.05] pb-2">
      {state.data.map((t) => (
        <li key={t.symbol} className="group flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-fg/[0.03]">
          <button type="button" onClick={() => open(t)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
            <PairBadge t={t} />
            <span className="min-w-[112px] flex-1">
              <span className="block truncate text-body font-semibold text-ex-text">{pairTicker(t.symbol)}</span>
              <span className="block truncate text-micro text-ex-muted">
                {rowDetail(t)}
              </span>
            </span>
            {/* The 24-hour line: narrower in a narrow list, and left out only when there's no room at all. */}
            <span className="w-[120px] shrink-0 @max-[36rem]:w-[64px] @max-[26rem]:hidden">
              <RowSparkline t={t} closes={sparklines[t.symbol]} name={pairTicker(t.symbol)} />
            </span>
            <span className="w-[110px] text-right font-mono text-body text-ex-text @max-[36rem]:w-[88px]">{t.last ? formatPrice(t.last, t.pricePrecision) : "—"}</span>
            {t.last ? <ChangePill pct={t.changePct24h} /> : <span className="w-[72px]" />}
          </button>
          <PinButton
            symbol={t.symbol}
            pinned={pinned.includes(t.symbol)}
            className={`press size-8 rounded-full focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100 ${pinned.includes(t.symbol) ? "" : "opacity-0"}`}
          />
          <button
            type="button"
            title={`Ask TradingGurukul AI about ${t.symbol}`}
            aria-label={`Ask TradingGurukul AI about ${t.symbol}`}
            onClick={() => ask(t.symbol)}
            className="press icon-nudge grid size-8 shrink-0 place-items-center rounded-full text-ex-muted opacity-0 hover:bg-fg/[0.08] hover:text-ex-text focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
          >
            {askIcon}
          </button>
        </li>
      ))}
    </ul>
  );
}
