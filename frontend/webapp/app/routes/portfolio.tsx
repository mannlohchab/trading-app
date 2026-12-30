// Portfolio & journal: the paper account at a glance, open positions and orders, and every
// closed trade with a private note (the trade journal, saved in this browser).
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import type { Route } from "./+types/portfolio";
import { AccountSelect } from "../components/AccountSelect";
import { PortfolioWaves } from "../components/bg/PortfolioWaves";
import { ChallengeDashboard } from "../components/portfolio/ChallengeDashboard";
import { ViewOnChartButton, useViewOnChart } from "../components/portfolio/ViewOnChart";
import { MarginCallNotice, paperMoney } from "../components/portfolio/AccountMargin";
import { MarginBar } from "../components/portfolio/MonoPortfolio";
import type { AccountsDialogMode } from "../components/portfolio/PaperAccountSettings";
import { PortfolioTabs } from "../components/portfolio/PortfolioTabs";
import { ProtectionCell } from "../components/portfolio/ProtectionCell";
import { TradeNotes } from "../components/portfolio/TradeNotes";
import { MonoFrame } from "../components/shell/MonoFrame";
import { EmptyNote, Page, Panel, Segmented, Stat } from "../components/shell/Page";
import { Skeleton } from "../components/ui/Skeleton";
import { useToast } from "../components/ui/Toast";
import { useAiActions } from "../lib/ai-chat";
import { positionTrade, tradeOfOrder, tradeOfRow } from "../lib/trade-focus";
import { tradeHistory } from "../lib/trade-history";
import { journalTrades } from "../lib/trade-journal";
import { formatDateTime, formatUsd } from "../lib/format";
import { formatPaperPrice, formatPaperSize } from "../lib/paper-sizing";
import { useStyle } from "../lib/theme";
import { useTradingStore } from "../lib/trading-store";
import type { Order } from "../lib/types";
import { OrderId } from "../components/trades/OrderId";
import { fillTimeLabel, orderStatusLabel } from "../lib/order-status";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Portfolio — TradingGurukul" }, { name: "description", content: "Paper positions, orders and trade journal" }];
}

const signed = (n: number) => `${n >= 0 ? "+" : "−"}${formatUsd(Math.abs(n), 2)}`;
const toneOf = (n: number | null | undefined): "up" | "down" | undefined => (n == null || n === 0 ? undefined : n > 0 ? "up" : "down");

export default function PortfolioPage() {
  const { accounts, account, accountStatus, accountError, accountStale, positions, openOrders, stopOrders, orders } = useTradingStore();
  const [today, setToday] = useState(true);
  const pnl = today ? account?.todayPnl : account?.totalPnl;
  const [tab, setTab] = useState<"open" | "history" | "journal">("open");
  const journal = useMemo(() => journalTrades(orders, positions), [orders, positions]);
  const [accountsDialog, setAccountsDialog] = useState<AccountsDialogMode | null>(null);
  const navigate = useNavigate();
  const { send } = useAiActions();
  const mono = useStyle() === "mono";
  const [monoTab, setMonoTab] = useState<"positions" | "open" | "history" | "journal">("positions");

  const subtitle = accountStale ? "Showing the last loaded values; reconnecting…" : "Your paper trading account. Practice with virtual funds.";
  const accountSelect = accounts.length > 0 && <AccountSelect align="bottom-end" className="w-56" onAddAccount={() => setAccountsDialog("create")} />;
  const review = (
    <button
      type="button"
      onClick={() => {
        navigate("/home");
        void send("Review my paper portfolio: what am I exposed to, how are my positions doing, and what risks should I watch?", { page: "home" });
      }}
      className="press sheen rounded-full bg-fg/[0.08] px-4 py-1.5 text-label font-medium text-ex-text hover:bg-fg/[0.12]"
    >
      Review with AI
    </button>
  );
  const tabs = <PortfolioTabs value="overview" dialog={accountsDialog} onDialog={setAccountsDialog} />;
  const challenge = accountStatus === "ready" && account?.challenge && <ChallengeDashboard account={account} challenge={account.challenge} />;
  const stats = (
    <>
        {accountStatus === "error" ? (
          <p role="alert" className="surface col-span-full rounded-2xl px-5 py-6 text-center text-body text-ex-down">
            Your paper account couldn't be loaded{accountError ? `: ${accountError}` : "."} Retrying automatically…
          </p>
        ) : accountStatus === "loading" || !account ? (
          [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[94px] rounded-2xl" />)
        ) : (
          <>
            <Stat label="Equity" value={account.equity == null ? "—" : paperMoney(account, account.equity)} hint="At current prices" />
            {!mono && <Stat label="Free margin" value={paperMoney(account, account.available)} />}
            {!mono && <Stat label="Used margin" value={paperMoney(account, account.usedMargin)} />}
            {!mono && <Stat label="Margin level" value={account.marginLevel == null ? "—" : `${formatUsd(account.marginLevel)}%`} />}
            <Stat
              label={
                <button
                  type="button"
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded after:absolute after:inset-0 hover:text-ex-text focus-visible:outline"
                  onClick={() => setToday(current => !current)}
                  title={today ? "Show total P&L" : "Show today's P&L"}
                >
                  {today ? "Today's P&L" : "Total P&L"}
                  <span aria-hidden="true">⇄</span>
                </button>
              }
              value={pnl == null ? "—" : signed(pnl)}
              tone={toneOf(pnl)}
              hint={today
                ? account.challenge ? "Since 5 PM New York" : "Net cash change since 5 PM NY + full open P&L"
                : account.totalPnlPct == null ? undefined : `${account.totalPnlPct >= 0 ? "+" : ""}${account.totalPnlPct.toFixed(2)}% since start`}
            />
            <Stat label="Realized" value={signed(account.realizedPnl)} tone={toneOf(account.realizedPnl)} hint={`${paperMoney(account, account.fees)} paid in fees`} />
            {mono && <Stat label="Margin level" value={account.marginLevel == null ? "—" : `${formatUsd(account.marginLevel)}%`} />}
            {account.totalSwap != null && <Stat label="Overnight costs" value={paperMoney(account, account.totalSwap)} hint="Included in total P&L" />}
          </>
        )}
    </>
  );
  const orderCount = openOrders.length + stopOrders.length;
  const orderTabs = [
    { id: "open" as const, label: `Open orders${orderCount ? ` (${orderCount})` : ""}` },
    { id: "history" as const, label: "History" },
    { id: "journal" as const, label: `Journal${journal.length ? ` (${journal.length})` : ""}` },
  ];
  const tabBody = (id: "open" | "history" | "journal") =>
    id === "open" ? <OpenOrdersTable orders={[...openOrders, ...stopOrders]} /> : id === "history" ? <HistoryTable /> : <TradeNotes trades={journal} />;

  if (mono) {
    return (
      <MonoFrame title="Portfolio" icon="portfolio" actions={<>{accountSelect}{review}</>} tabs={tabs}>
        {accountStale && <p role="status" className="border-b border-ex-border px-5 py-2 text-label text-ex-muted">{subtitle}</p>}
        {challenge && <div className="border-b border-ex-border px-5 pt-5 max-md:px-3">{challenge}</div>}
        <div className="mono-strip">{stats}</div>
        {account && accountStatus === "ready" && <MarginBar account={account} />}
        {account?.marginCallAt && <div className="border-b border-ex-border px-5 py-3"><MarginCallNotice account={account} /></div>}
        <div className="flex min-h-11 items-center overflow-x-auto border-b border-ex-border px-3">
          <Segmented
            label="Positions, orders and journal"
            value={monoTab}
            onChange={setMonoTab}
            options={[{ id: "positions" as const, label: `Positions${positions.length ? ` (${positions.length})` : ""}` }, ...orderTabs]}
          />
        </div>
        {monoTab === "positions" ? <PositionsTable /> : tabBody(monoTab)}
      </MonoFrame>
    );
  }

  return (
    <div className="relative h-full min-h-0">
      <PortfolioWaves />
      <Page
        title="Portfolio"
        subtitle={subtitle}
        actions={
          <>
            {accountSelect}
            {review}
            {tabs}
          </>
        }
      >
        {challenge}
        <div className="stagger mb-6 grid grid-cols-4 gap-3 max-lg:grid-cols-2">{stats}</div>

        {account?.marginCallAt && <div className="mb-6"><MarginCallNotice account={account} /></div>}
        <Panel title="Positions" padded={false} className="reveal mb-6 [--i:4]">
          <PositionsTable />
        </Panel>

        <Panel padded={false} className="reveal [--i:5]" title={<Segmented label="Orders and journal" value={tab} onChange={setTab} options={orderTabs} />}>
          {tabBody(tab)}
        </Panel>
      </Page>
    </div>
  );
}

const TH = "px-5 py-2 text-left text-micro font-medium uppercase tracking-wide text-ex-muted";
const TD = "px-5 py-3 font-mono text-body text-ex-text";

/** Mono numbers its rows, like a sheet; Graphite hides the column. */
const RowNoHead = () => <th aria-label="Row" className="hidden w-11 mono:table-cell" />;
const RowNo = ({ n }: { n: number }) => <td className="row-no hidden mono:table-cell">{n}</td>;

function PositionsTable() {
  const { positions, closePosition, accountStatus, account } = useTradingStore();
  const viewOnChart = useViewOnChart();
  const { toast } = useToast();
  const [closing, setClosing] = useState<string | null>(null);

  if (accountStatus === "loading") return <div className="p-5"><Skeleton className="h-16 rounded-xl" /></div>;
  if (accountStatus === "error") return <EmptyNote>Positions will appear once the account loads.</EmptyNote>;
  if (!positions.length) return <EmptyNote>No open positions. Open a chart and place a paper trade to start.</EmptyNote>;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px]">
        <thead>
          <tr className="border-b border-fg/[0.05]">
            <RowNoHead />
            <th className={TH}>Pair</th>
            <th className={`${TH} text-right`}>Size</th>
            <th className={`${TH} text-right`}>Entry</th>
            <th className={`${TH} text-right`}>Mark</th>
            <th className={`${TH} text-right`}>Unrealized P&L</th>
            <th className={`${TH} text-right`}>Overnight cost</th>
            <th className={TH} />
          </tr>
        </thead>
        <tbody className="divide-y divide-fg/[0.05]">
          {positions.map((p, i) => (
            <tr key={p.id} onClick={() => viewOnChart(positionTrade(p))} className="cursor-pointer transition-colors hover:bg-fg/[0.02]">
              <RowNo n={i + 1} />
              <td className="px-5 py-3">
                <span className="text-body font-semibold text-ex-text">{p.symbol}</span>
                <span className={`ml-2 rounded px-1.5 py-0.5 text-micro font-medium ${p.side === "long" ? "bg-ex-up-dim text-ex-up" : "bg-ex-down-dim text-ex-down"}`}>
                  {p.side === "long" ? "Long" : "Short"}
                </span>
              </td>
              <td className={`${TD} text-right`}>{formatPaperSize(p.size, p.symbol, p.exchange)}</td>
              <td className={`${TD} text-right`}>{formatPaperPrice(p.entryPrice, p.symbol, p.exchange)}</td>
              <td className={`${TD} text-right`}>{formatPaperPrice(p.markPrice, p.symbol, p.exchange)}</td>
              <td className={`${TD} text-right ${p.unrealizedPnl == null ? "" : p.unrealizedPnl >= 0 ? "text-ex-up" : "text-ex-down"}`}>
                {p.unrealizedPnl == null ? "—" : `${signed(p.unrealizedPnl)} ${account?.currency ?? "USD"}`}
                {p.unrealizedPnlPct != null && <span className="ml-1.5 text-label opacity-80">({p.unrealizedPnlPct.toFixed(2)}%)</span>}
              </td>
              <td className={`${TD} text-right`}>{account ? paperMoney(account, p.swap) : "—"}</td>
              <td className="whitespace-nowrap px-5 py-3 text-right">
                <ViewOnChartButton trade={positionTrade(p)} />
                <button
                  type="button"
                  disabled={closing === p.id}
                  onClick={async (e) => {
                    e.stopPropagation(); // The row itself opens the chart.
                    setClosing(p.id);
                    const res = await closePosition(p.id);
                    setClosing(null);
                    toast(res.ok ? { tone: "success", title: `Closing ${p.symbol}` } : { tone: "error", title: "Couldn't close the position", description: res.error });
                  }}
                  className="press align-middle rounded-full border border-fg/[0.1] px-3 py-1 text-label text-ex-text hover:bg-fg/[0.06] disabled:opacity-50"
                >
                  {closing === p.id ? "Closing…" : "Close"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SideType({ order }: { order: Order }) {
  return (
    <>
      <span className={order.side === "buy" ? "text-ex-up" : "text-ex-down"}>{order.side === "buy" ? "Buy" : "Sell"}</span>
      <span className="text-ex-muted"> · {order.type}</span>
    </>
  );
}

/** Nine columns: tighter than the page's other tables. */
const HTH = TH.replace("px-5", "px-4 first:pl-5");
const HTD = TD.replace("px-5", "px-4");

/** One row per trade, with where it was entered and closed, its stop and its target. */
function HistoryTable() {
  const { orders, positions } = useTradingStore();
  const viewOnChart = useViewOnChart();
  const rows = useMemo(() => tradeHistory(orders, positions), [orders, positions]);
  if (!rows.length) return <EmptyNote>No past orders yet.</EmptyNote>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[1040px]">
        <thead>
          <tr className="border-b border-fg/[0.05]">
            <RowNoHead />
            <th className={HTH}>Pair</th>
            <th className={HTH}>Side · Type</th>
            <th className={`${HTH} text-right`}>Entry price</th>
            <th className={`${HTH} text-right`}>Exit price</th>
            <th className={`${HTH} text-right`}>SL</th>
            <th className={`${HTH} text-right`}>TP</th>
            <th className={`${HTH} text-right`}>Filled / Size</th>
            <th className={HTH}>Status</th>
            <th className={HTH} />
          </tr>
        </thead>
        <tbody className="divide-y divide-fg/[0.05]">
          {rows.map((row, i) => {
            const { order: o, entry, exit, stopLoss, takeProfit, position } = row;
            const trade = tradeOfRow(row);
            const size = (units: number) => formatPaperSize(units, o.symbol, o.exchange);
            return (
              <tr key={o.id} onClick={trade ? () => viewOnChart(trade) : undefined} className={`whitespace-nowrap transition-colors hover:bg-fg/[0.02] ${trade ? "cursor-pointer" : ""}`}>
                <RowNo n={i + 1} />
                <td className="py-3 pl-5 pr-4">
                  <div className="text-body font-semibold text-ex-text">{o.symbol}</div>
                  <div className="text-micro text-ex-muted">{formatDateTime(o.createdAt)}</div>
                </td>
                <td className="px-4 py-3 text-body"><SideType order={o} /></td>
                <td className={`${HTD} text-right`}>{entry != null ? formatPaperPrice(entry, o.symbol, o.exchange) : exit ? "—" : "Market"}</td>
                <td className={`${HTD} text-right`}>
                  {exit ? formatPaperPrice(exit.price, o.symbol, o.exchange) : <span className="text-ex-muted">{position ? "Still open" : "—"}</span>}
                  {exit && <div className="font-sans text-micro text-ex-muted">{exit.complete ? exit.reason : `${size(exit.size)} closed`}</div>}
                </td>
                <td className={`${HTD} text-right`}><ProtectionCell field="stopLoss" value={stopLoss} order={o} position={position} /></td>
                <td className={`${HTD} text-right`}><ProtectionCell field="takeProfit" value={takeProfit} order={o} position={position} /></td>
                <td className={`${HTD} text-right`}>{size(o.filledSize)} / {size(o.size)}</td>
                <td className="px-4 py-3 text-label text-ex-muted" title={o.rejectReason ?? undefined}>
                  <div>{orderStatusLabel(o)}</div>
                  <div className="text-micro">{o.filledAt ? `Filled ${fillTimeLabel(o)}` : fillTimeLabel(o)}</div>
                  <div className="text-micro">ID <OrderId id={o.id} /></div>
                </td>
                <td className="py-3 pl-2 pr-3 text-right">{trade && <ViewOnChartButton trade={trade} />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function OpenOrdersTable({ orders }: { orders: Order[] }) {
  const { cancelOrder, positions } = useTradingStore();
  const viewOnChart = useViewOnChart();
  const { toast } = useToast();
  if (!orders.length) return <EmptyNote>No open orders.</EmptyNote>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[920px]">
        <thead>
          <tr className="border-b border-fg/[0.05]">
            <RowNoHead />
            <th className={TH}>Time</th>
            <th className={TH}>Pair</th>
            <th className={TH}>Side · Type</th>
            <th className={`${TH} text-right`}>Price</th>
            <th className={`${TH} text-right`}>Filled / Size</th>
            <th className={TH}>Status</th>
            <th className={TH}>Order ID</th>
            <th className={TH}>Filled at</th>
            <th className={TH} />
          </tr>
        </thead>
        <tbody className="divide-y divide-fg/[0.05]">
          {orders.slice(0, 100).map((o, i) => {
            const trade = tradeOfOrder(o, positions);
            return (
            <tr key={o.id} onClick={trade ? () => viewOnChart(trade) : undefined} className={`transition-colors hover:bg-fg/[0.02] ${trade ? "cursor-pointer" : ""}`}>
              <RowNo n={i + 1} />
              <td className="px-5 py-3 text-label text-ex-muted">{formatDateTime(o.createdAt)}</td>
              <td className="px-5 py-3 text-body font-semibold text-ex-text">{o.symbol}</td>
              <td className="px-5 py-3 text-body">
                <SideType order={o} />
              </td>
              <td className={`${TD} text-right`}>{o.avgFillPrice != null ? formatPaperPrice(o.avgFillPrice, o.symbol, o.exchange) : o.price != null ? formatPaperPrice(o.price, o.symbol, o.exchange) : "Market"}</td>
              <td className={`${TD} text-right`}>
                {formatPaperSize(o.filledSize, o.symbol, o.exchange)} / {formatPaperSize(o.size, o.symbol, o.exchange)}
              </td>
              <td className="px-5 py-3 text-label text-ex-muted" title={o.rejectReason ?? undefined}>
                {orderStatusLabel(o)}
              </td>
              <td className="px-5 py-3 text-label"><OrderId id={o.id} /></td>
              <td className="px-5 py-3 text-label text-ex-muted">{fillTimeLabel(o)}</td>
              <td className="whitespace-nowrap px-5 py-3 text-right">
                {trade && <ViewOnChartButton trade={trade} />}
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation(); // The row itself opens the chart.
                    const res = await cancelOrder(o.id);
                    if (!res.ok) toast({ tone: "error", title: "Couldn't cancel the order", description: res.error });
                  }}
                  className="press align-middle rounded-full border border-fg/[0.1] px-3 py-1 text-label text-ex-text hover:bg-fg/[0.06]"
                >
                  Cancel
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
