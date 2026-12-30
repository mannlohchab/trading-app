import { useMemo, useRef, useState, type ReactNode } from "react";
import type { ListedMarket } from "../lib/api/market";
import { formatCompact, formatDateTime, formatPct, formatPrice, formatQty, formatUsd } from "../lib/format";
import type { BlotterTab } from "../lib/layout";
import { triggerPriceOf } from "../lib/paper-blotter";
import { formatPaperPrice, formatPaperSize, paperContractSize } from "../lib/paper-sizing";
import { useTradingStore } from "../lib/trading-store";
import type { Order, Side } from "../lib/types";
import { PaperTradeEditor, type TradeEdit } from "./PaperTradeEditor";
import { Caret, EyeIcon } from "./ui/Icon";
import { EmptyState, Skeleton } from "./ui/Skeleton";
import { Tabs } from "./ui/Tabs";
import { useToast } from "./ui/Toast";
import { useTooltip } from "./ui/Tooltip";
import { OrderId } from "./trades/OrderId";
import { fillTimeLabel, orderStatusLabel } from "../lib/order-status";

function SideCell({ side }: { side: Side | "long" | "short" }) {
  const up = side === "buy" || side === "long";
  return <span className={up ? "text-ex-up" : "text-ex-down"}>{side.toUpperCase()}</span>;
}

function Pnl({ value, suffix }: { value: number | null; suffix?: string }) {
  if (value === null) return <span className="text-ex-muted">—</span>;
  return (
    <span className={value >= 0 ? "text-ex-up" : "text-ex-down"}>
      {value >= 0 ? "+" : ""}
      {formatUsd(value, 2)}
      {suffix}
    </span>
  );
}

const typeLabel = (o: Order) => ({ stop: "Stop", "stop-limit": "Stop limit", limit: "Limit", market: "Market" })[o.type];

function expiryOf(order: Order) {
  if (order.expiresAt == null) return "—";
  const ms = Date.parse(order.expiresAt);
  return Number.isFinite(ms) && ms > 0 ? formatDateTime(ms) : "—";
}

interface BottomPanelProps {
  open: boolean;
  onToggle: () => void;
  /** Height when open, in px (the splitter above sets it). */
  height: number;
  tab: BlotterTab;
  onTabChange: (tab: BlotterTab) => void;
  thisPair: boolean;
  onThisPairChange: (on: boolean) => void;
  /** Whether the equity, cash and P&L figures show in the bar. */
  summaryShown: boolean;
  onSummaryShownChange: (shown: boolean) => void;
}

export function BottomPanel({
  open,
  onToggle,
  height,
  tab,
  onTabChange,
  thisPair,
  onThisPairChange,
  summaryShown,
  onSummaryShownChange,
}: BottomPanelProps) {
  const {
    symbol,
    setSymbol,
    markets,
    pricePrecision,
    accountStatus,
    accountStale,
    accountError,
    positions,
    openOrders,
    stopOrders,
    account,
    fills,
    orderHistory,
    cancelOrder,
    closePosition,
  } = useTradingStore();
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ tab: BlotterTab; edit: TradeEdit } | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const openEditor = (edit: TradeEdit, button: HTMLButtonElement) => {
    opener.current = button;
    setEditor({ tab, edit });
  };
  const closeEditor = () => {
    setEditor(null);
    opener.current?.focus();
  };

  /** Decimals for any pair's prices: the open pair's tick size, else the market list's. */
  const precisionOf = useMemo(() => {
    const map = new Map(markets.map((m) => [m.market, m.pricePrecision]));
    return (s: string) => (s === symbol ? pricePrecision : map.get(s));
  }, [markets, pricePrecision, symbol]);
  const price = (row: { symbol: string; exchange?: string }, value: number | null | undefined) => {
    const precision = precisionOf(row.symbol);
    return precision === undefined ? formatPaperPrice(value ?? null, row.symbol, row.exchange) : formatPrice(value, precision);
  };

  const run = async (id: string, done: string, failed: string, action: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(id);
    const result = await action();
    setBusy(null);
    if (result.ok) toast({ tone: "success", title: done });
    else toast({ tone: "error", title: failed, description: result.error ?? "Request failed" });
  };

  const mine = <T extends { symbol: string }>(list: T[]) => (thisPair ? list.filter((x) => x.symbol === symbol) : list);
  const pos = mine(positions);
  const openList = mine(openOrders);
  const stops = mine(stopOrders);
  const fillRows = mine(fills);
  const hist = mine(orderHistory);

  const tabs: { id: BlotterTab; label: string; count?: number }[] = [
    { id: "positions", label: "Positions", count: pos.length },
    { id: "open", label: "Open orders", count: openList.length },
    { id: "stops", label: "Stop orders", count: stops.length },
    { id: "fills", label: "Fills", count: fillRows.length },
    { id: "history", label: "Order history", count: hist.length },
    { id: "screener", label: "Screener" },
  ];

  const openRows = (list: Order[]): Row[] =>
    list.map((o) => {
      const contract = paperContractSize(o.symbol, o.exchange);
      const kind = o.type;
      const total = formatPaperSize(o.size, o.symbol, o.exchange);
      return {
        key: o.id,
        symbol: o.symbol,
        cells: [
          <SymbolButton key="symbol" symbol={o.symbol} show={setSymbol} />,
          <div key="actions" className="flex gap-1">
            {o.cancellable && <>
              <RowAction label={`Edit ${o.symbol} order`} busy={busy !== null} onClick={(button) => openEditor({ kind: "order", row: o }, button)}>Edit</RowAction>
              <RowAction label={`Cancel ${o.symbol} order`} busy={busy !== null} onClick={() => void run(o.id, "Order cancelled", "Couldn't cancel the order", () => cancelOrder(o.id))}>
                {busy === o.id ? "Cancelling…" : "Cancel"}
              </RowAction>
            </>}
          </div>,
          <SideCell key="side" side={o.side} />,
          typeLabel(o),
          kind === "stop" || kind === "stop-limit" ? price(o, triggerPriceOf(o)) : "—",
          kind === "limit" || kind === "stop-limit" ? price(o, o.price) : "—",
          o.filledSize > 0 ? `${formatQty(o.filledSize / (contract ?? 1))} / ${total}` : total,
          price(o, o.stopLoss),
          price(o, o.takeProfit),
          expiryOf(o),
          formatDateTime(o.createdAt),
          <OrderId key="id" id={o.id} />,
          orderStatusLabel(o),
          fillTimeLabel(o),
        ],
      };
    });

  const loading = accountStatus === "loading";
  const failed = accountStatus === "error";

  return (
    <section
      aria-label="Paper trading"
      className="flex shrink-0 flex-col border-t border-ex-border bg-ex-panel"
      style={{ height: open ? height : undefined }}
    >
      <div className={`flex h-[34px] shrink-0 items-stretch gap-0.5 pl-1 pr-2 ${open ? "border-b border-ex-border" : ""}`}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="my-auto flex h-7 shrink-0 items-center gap-1.5 rounded px-2 text-body font-medium text-ex-text hover:bg-ex-panel-2"
        >
          <span className={`text-ex-muted transition-transform ${open ? "" : "-rotate-90"}`}>
            <Caret />
          </span>
          Paper trading
        </button>
        {open && (
          <>
            <Tabs label="Blotter" size="sm" items={tabs} value={tab} onChange={onTabChange} className="min-w-0 overflow-x-auto" />
            <label className="my-auto ml-2 flex shrink-0 cursor-pointer items-center gap-1.5 text-label text-ex-muted hover:text-ex-text">
              <input type="checkbox" checked={thisPair} onChange={(e) => onThisPairChange(e.target.checked)} className="size-3.5 accent-ex-accent" />
              This pair only
            </label>
          </>
        )}
        <AccountSummary roomy={!open} shown={summaryShown} onShownChange={onSummaryShownChange} />
        {accountStale && <StaleMark message={accountError} />}
      </div>

      {open && (
        <div className="min-h-0 flex-1 overflow-auto">
          {editor?.tab === tab && !failed && (!thisPair || editor.edit.row.symbol === symbol) &&
            <PaperTradeEditor
              key={`${editor.edit.kind}:${editor.edit.row.id}`}
              edit={editor.edit}
              accountId={account?.id}
              onClose={closeEditor}
              onSaved={(title) => { closeEditor(); toast({ tone: "success", title }); }}
            />}
          {tab === "screener" ? (
            <Screener />
          ) : failed ? (
            <EmptyState tone="error" title="Couldn't load your paper account." description={accountError ?? undefined} />
          ) : tab === "positions" ? (
            <Table
              headers={["Symbol", "Actions", "Side", "Size", "Entry", "Mark", "P/L (USD)", "Stop loss", "Take profit", "Trail distance", "Margin (USD)", "Leverage", "Overnight (USD)"]}
              align={["l", "l", "l", "r", "r", "r", "r", "r", "r", "r", "r", "r", "r"]}
              loading={loading}
              empty={thisPair ? `No open ${symbol} position` : "No open positions"}
              onRowClick={setSymbol}
              rows={pos.map((p) => ({
                key: p.id,
                symbol: p.symbol,
                cells: [
                  <SymbolButton key="symbol" symbol={p.symbol} show={setSymbol} />,
                  <div key="actions" className="flex gap-1">
                    <RowAction label={`Edit ${p.symbol} protection`} busy={busy !== null} onClick={(button) => openEditor({ kind: "protection", row: p }, button)}>Protection</RowAction>
                    <RowAction label={`Close part of ${p.symbol}`} busy={busy !== null} onClick={(button) => openEditor({ kind: "partial", row: p }, button)}>Close part</RowAction>
                    <RowAction label={`Close all of ${p.symbol}`} busy={busy !== null} onClick={() => void run(p.id, "Close order sent", "Couldn't close the position", () => closePosition(p.id))}>
                      {busy === p.id ? "Closing…" : "Close all"}
                    </RowAction>
                  </div>,
                  <SideCell key="side" side={p.side} />,
                  formatPaperSize(p.size, p.symbol, p.exchange),
                  price(p, p.entryPrice),
                  price(p, p.markPrice),
                  <span key="pnl">
                    <Pnl value={p.unrealizedPnl} />
                    {p.unrealizedPnlPct !== null && <span className="ml-1 text-ex-muted">({formatPct(p.unrealizedPnlPct)})</span>}
                  </span>,
                  price(p, p.stopLoss),
                  price(p, p.takeProfit),
                  price(p, p.trailingDistance),
                  formatUsd(p.collateral, 2),
                  p.leverage == null ? "—" : `${p.leverage}×`,
                  <Pnl key="swap" value={p.swap ?? null} />,
                ],
              }))}
            />
          ) : tab === "open" || tab === "stops" ? (
            <Table
              headers={["Symbol", "Actions", "Side", "Type", "Trigger", "Limit", "Size (filled / total)", "Stop loss", "Take profit", "Expiry", "Time", "Order ID", "Status", "Filled at"]}
              align={["l", "l", "l", "l", "r", "r", "r", "r", "r", "l", "l", "l", "l", "l"]}
              loading={loading}
              empty={tab === "open" ? "No open orders" : "No stop orders"}
              onRowClick={setSymbol}
              rows={openRows(tab === "open" ? openList : stops)}
            />
          ) : tab === "fills" ? (
            <Table
              headers={["Time", "Symbol", "Side", "Price", "Size", "Value"]}
              align={["l", "l", "l", "r", "r", "r"]}
              loading={loading}
              empty="No fills yet"
              onRowClick={setSymbol}
              rows={fillRows.map((f, i) => ({
                key: `${f.time}-${i}`,
                symbol: f.symbol,
                cells: [
                  formatDateTime(f.time),
                  <SymbolButton key="symbol" symbol={f.symbol} show={setSymbol} />,
                  <SideCell key="side" side={f.side} />,
                  price(f, f.price),
                  formatQty(f.size),
                  formatUsd(f.price * f.size, 2),
                ],
              }))}
            />
          ) : (
            <Table
              headers={["Time", "Symbol", "Side", "Type", "Price", "Avg fill", "Size", "Status", "Order ID", "Filled at"]}
              align={["l", "l", "l", "l", "r", "r", "r", "l", "l", "l"]}
              loading={loading}
              empty="No order history"
              onRowClick={setSymbol}
              rows={hist.map((o) => ({
                key: o.id,
                symbol: o.symbol,
                cells: [
                  formatDateTime(o.updatedAt),
                  <SymbolButton key="symbol" symbol={o.symbol} show={setSymbol} />,
                  <SideCell key="side" side={o.side} />,
                  typeLabel(o),
                  o.price != null ? price(o, o.price) : "Market",
                  price(o, o.avgFillPrice),
                  formatPaperSize(o.size, o.symbol, o.exchange),
                  <span key="status" className={o.status === "rejected" ? "text-ex-down" : undefined}>
                    {orderStatusLabel(o)}
                    {o.rejectReason && <span className="ml-1.5 font-sans text-ex-muted">· {o.rejectReason}</span>}
                  </span>,
                  <OrderId key="id" id={o.id} />,
                  fillTimeLabel(o),
                ],
              }))}
            />
          )}
        </div>
      )}
    </section>
  );
}

type ScreenerKey = "market" | "last" | "changePct24h" | "volume24h";

/** Top USDT pairs with 24h statistics, sortable by column. Clicking a row opens the pair. */
function Screener() {
  const { markets, marketsStatus, reloadMarkets, setSymbol } = useTradingStore();
  const [sort, setSort] = useState<{ key: ScreenerKey; dir: 1 | -1 }>({ key: "volume24h", dir: -1 });

  const rows = useMemo(() => {
    const list = [...markets];
    list.sort((a, b) => {
      const va = a[sort.key];
      const vb = b[sort.key];
      const cmp = typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number);
      return cmp * sort.dir;
    });
    return list;
  }, [markets, sort]);

  const toggleSort = (key: ScreenerKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === "market" ? 1 : -1 }));

  if (marketsStatus === "error" && !markets.length) {
    return <EmptyState tone="error" title="Couldn't load the market list." action={{ label: "Retry", onClick: reloadMarkets }} />;
  }
  if (!markets.length) {
    return (
      <div className="space-y-2 p-3">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    );
  }

  const header = (key: ScreenerKey, label: string, right = false) => (
    <th scope="col" className={`whitespace-nowrap border-b border-ex-border px-3 py-1.5 font-medium ${right ? "text-right" : "text-left"}`}>
      <button
        type="button"
        onClick={() => toggleSort(key)}
        className={`inline-flex items-center gap-1 hover:text-ex-text ${sort.key === key ? "text-ex-text" : ""}`}
      >
        {label}
        {sort.key === key && <span aria-hidden className="text-micro">{sort.dir === 1 ? "▲" : "▼"}</span>}
      </button>
    </th>
  );

  return (
    <table className="w-full border-separate border-spacing-0 text-body">
      <thead className="sticky top-0 z-[1] bg-ex-panel text-label text-ex-muted">
        <tr>
          {header("market", "Pair")}
          <th scope="col" className="whitespace-nowrap border-b border-ex-border px-3 py-1.5 text-left font-medium">Name</th>
          {header("last", "Last", true)}
          {header("changePct24h", "24h %", true)}
          {header("volume24h", "24h volume", true)}
        </tr>
      </thead>
      <tbody className="font-mono text-ex-text">
        {rows.map((m: ListedMarket) => (
          <tr
            key={m.market}
            onClick={() => setSymbol(m.market)}
            title={`Show ${m.market} on the chart`}
            className="cursor-pointer hover:bg-ex-panel-2"
          >
            <td className="whitespace-nowrap border-b border-ex-border/60 px-3 py-1.5">
              {m.base}
              <span className="text-ex-muted">/{m.quote}</span>
            </td>
            <td className="max-w-[16rem] truncate whitespace-nowrap border-b border-ex-border/60 px-3 py-1.5 font-sans text-ex-muted">{m.name}</td>
            <td className="whitespace-nowrap border-b border-ex-border/60 px-3 py-1.5 text-right">{formatPrice(m.last, m.pricePrecision)}</td>
            <td className={`whitespace-nowrap border-b border-ex-border/60 px-3 py-1.5 text-right ${m.changePct24h > 0 ? "text-ex-up" : m.changePct24h < 0 ? "text-ex-down" : "text-ex-muted"}`}>
              {formatPct(m.changePct24h)}
            </td>
            <td className="whitespace-nowrap border-b border-ex-border/60 px-3 py-1.5 text-right text-ex-muted">
              {formatCompact(m.volume24h)} {m.quote}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Equity, cash and P&L on the right of the blotter header (wide screens), with an eye button that hides them. */
function AccountSummary({ roomy, shown, onShownChange }: { roomy: boolean; shown: boolean; onShownChange: (shown: boolean) => void }) {
  // With the tabs showing, the summary needs a wide screen; a collapsed blotter has room for it.
  const show = roomy ? "md:flex" : "xl:flex";
  const { accounts, account, accountStatus } = useTradingStore();
  const accountName = accounts.length > 1 ? accounts.find((a) => a.id === account?.id)?.name : undefined;
  const label = shown ? "Hide account figures" : "Show account figures";
  const tip = useTooltip(label, undefined, "top");
  if (!account) {
    return shown && accountStatus === "loading" ? (
      <div className={`my-auto ml-auto hidden items-center gap-4 ${show}`}>
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-3 w-20" />
      </div>
    ) : null;
  }
  return (
    <div className={`my-auto ml-auto hidden shrink-0 items-center gap-2 pl-3 ${show}`}>
      {shown && (
        <dl className="flex items-center gap-4 font-mono text-label text-ex-muted">
          {accountName && (
            <Stat label="Account">
              <span className="inline-block max-w-32 truncate align-bottom text-ex-text">{accountName}</span>
            </Stat>
          )}
          <Stat label="Equity">
            <span className="text-ex-text">{account.equity !== null ? formatUsd(account.equity, 2) : "—"}</span>
          </Stat>
          <Stat label="Available">
            <span className="text-ex-text">{formatUsd(account.available, 2)}</span>
          </Stat>
          <Stat label="uPnL">
            <Pnl value={account.unrealizedPnl} />
          </Stat>
          <Stat label="Realized" className="hidden lg:flex">
            <Pnl value={account.realizedPnl} />
          </Stat>
          <Stat label="Return">
            <span className={(account.totalPnlPct ?? 0) >= 0 ? "text-ex-up" : "text-ex-down"}>{formatPct(account.totalPnlPct)}</span>
          </Stat>
        </dl>
      )}
      <button
        {...tip.triggerProps}
        type="button"
        aria-label={label}
        onClick={() => onShownChange(!shown)}
        className="flex size-6 items-center justify-center rounded text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
      >
        <EyeIcon off={!shown} />
      </button>
      {tip.tooltip}
    </div>
  );
}

function Stat({ label, className = "flex", children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={`${className} items-baseline gap-1.5`}>
      <dt className="font-sans">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function StaleMark({ message }: { message: string | null }) {
  const tip = useTooltip(`Couldn't refresh${message ? `: ${message}` : ""}. Showing the last known values.`, undefined, "top");
  return (
    <>
      <span
        {...tip.triggerProps}
        tabIndex={0}
        role="status"
        className="my-auto ml-2 shrink-0 rounded bg-ex-down/15 px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wide text-ex-down"
      >
        Stale
      </span>
      {tip.tooltip}
    </>
  );
}

function SymbolButton({ symbol, show }: { symbol: string; show: (symbol: string) => void }) {
  return <button type="button" aria-label={`Show ${symbol} on chart`} onClick={(event) => {
    event.stopPropagation();
    show(symbol);
  }} className="rounded hover:underline">{symbol}</button>;
}

function RowAction({ busy, onClick, label, children }: {
  busy: boolean; onClick: (button: HTMLButtonElement) => void; label: string; children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={busy}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick(e.currentTarget);
      }}
      className="rounded px-1.5 py-0.5 font-sans text-label font-medium text-ex-muted hover:bg-ex-hover hover:text-ex-down disabled:opacity-50"
    >
      {children}
    </button>
  );
}

interface Row {
  key: string;
  symbol: string;
  cells: ReactNode[];
}

function Table({
  headers,
  align,
  rows,
  empty,
  loading,
  onRowClick,
}: {
  headers: string[];
  /** Per column: numbers right-aligned so decimals line up. */
  align: ("l" | "r")[];
  rows: Row[];
  empty: string;
  loading: boolean;
  onRowClick: (symbol: string) => void;
}) {
  const cellAlign = (i: number) => (align[i] === "r" ? "text-right" : "text-left");
  if (!loading && rows.length === 0) return <EmptyState title={empty} />;

  return (
    <table className="w-full border-separate border-spacing-0 text-body">
      <thead className="sticky top-0 z-[1] bg-ex-panel text-label text-ex-muted">
        <tr>
          {headers.map((h, i) => (
            <th key={h || `action-${i}`} scope="col" className={`whitespace-nowrap border-b border-ex-border px-3 py-1.5 font-medium ${cellAlign(i)}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="font-mono text-ex-text">
        {loading
          ? Array.from({ length: 3 }, (_, r) => (
              <tr key={r}>
                {headers.map((_, i) => (
                  <td key={i} className={`px-3 py-2 ${cellAlign(i)}`}>
                    <Skeleton className="h-3 w-14" />
                  </td>
                ))}
              </tr>
            ))
          : rows.map((row) => (
              <tr key={row.key} onClick={() => onRowClick(row.symbol)} title={`Show ${row.symbol} on the chart`} className="cursor-pointer hover:bg-ex-panel-2">
                {row.cells.map((cell, j) => (
                  <td key={j} className={`max-w-[28rem] truncate whitespace-nowrap border-b border-ex-border/60 px-3 py-1.5 ${cellAlign(j)}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
      </tbody>
    </table>
  );
}
