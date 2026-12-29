// Portfolio & journal: the paper account at a glance, open positions and orders, and every fill
// with a private note (the trade journal, saved in this browser).
import { useState } from "react";
import { useNavigate } from "react-router";
import type { Route } from "./+types/portfolio";
import { AccountSelect } from "../components/AccountSelect";
import { PortfolioWaves } from "../components/bg/PortfolioWaves";
import { ViewOnChartButton, useViewOnChart } from "../components/portfolio/ViewOnChart";
import { MarginCallNotice, paperMoney } from "../components/portfolio/AccountMargin";
import { PaperAccountSettings } from "../components/portfolio/PaperAccountSettings";
import { PortfolioTabs } from "../components/portfolio/PortfolioTabs";
import { EmptyNote, Page, Panel, Segmented, Stat } from "../components/shell/Page";
import { Skeleton } from "../components/ui/Skeleton";
import { useToast } from "../components/ui/Toast";
import { useAiActions } from "../lib/ai-chat";
import { positionTrade, tradeOfOrder } from "../lib/trade-focus";
import { formatDateTime, formatUsd } from "../lib/format";
import { formatPaperPrice, formatPaperSize } from "../lib/paper-sizing";
import { setJournalNote, useJournalNotes } from "../lib/journal";
import { useTradingStore } from "../lib/trading-store";
import type { Fill, Order } from "../lib/types";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Portfolio — TradingGurukul" }, { name: "description", content: "Paper positions, orders and trade journal" }];
}

const signed = (n: number) => `${n >= 0 ? "+" : "−"}${formatUsd(Math.abs(n), 2)}`;
const toneOf = (n: number | null | undefined): "up" | "down" | undefined => (n == null || n === 0 ? undefined : n > 0 ? "up" : "down");

export default function PortfolioPage() {
  const { accounts, account, accountStatus, accountError, accountStale, positions, openOrders, stopOrders, orderHistory, fills } = useTradingStore();
  const [tab, setTab] = useState<"open" | "history" | "journal">("open");
  const navigate = useNavigate();
  const { send } = useAiActions();

  return (
    <div className="relative h-full min-h-0">
      <PortfolioWaves />
      <Page
        title="Portfolio"
      subtitle={accountStale ? "Showing the last loaded values; reconnecting…" : "Your paper trading account. Practice with virtual funds."}
      actions={
        <>
          {accounts.length > 1 && <AccountSelect align="bottom-end" className="w-56" />}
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
          <PortfolioTabs value="overview" />
        </>
      }
    >
      <div className="stagger mb-6 grid grid-cols-4 gap-3 max-lg:grid-cols-2">
        {accountStatus === "error" ? (
          <p role="alert" className="surface col-span-full rounded-2xl px-5 py-6 text-center text-body text-ex-down">
            Your paper account couldn't be loaded{accountError ? `: ${accountError}` : "."} Retrying automatically…
          </p>
        ) : accountStatus === "loading" || !account ? (
          [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[94px] rounded-2xl" />)
        ) : (
          <>
            <Stat label="Equity" value={account.equity == null ? "—" : paperMoney(account, account.equity)} hint="At current prices" />
            <Stat label="Free margin" value={paperMoney(account, account.available)} />
            <Stat label="Used margin" value={paperMoney(account, account.usedMargin)} />
            <Stat label="Margin level" value={account.marginLevel == null ? "—" : `${formatUsd(account.marginLevel)}%`} />
            <Stat
              label="Total P&L"
              value={account.totalPnl == null ? "—" : signed(account.totalPnl)}
              tone={toneOf(account.totalPnl)}
              hint={account.totalPnlPct == null ? undefined : `${account.totalPnlPct >= 0 ? "+" : ""}${account.totalPnlPct.toFixed(2)}% since start`}
            />
            <Stat label="Realized" value={signed(account.realizedPnl)} tone={toneOf(account.realizedPnl)} hint={`${paperMoney(account, account.fees)} paid in fees`} />
            {account.totalSwap != null && <Stat label="Overnight costs" value={paperMoney(account, account.totalSwap)} hint="Included in total P&L" />}
          </>
        )}
      </div>

      {account?.marginCallAt && <div className="mb-6"><MarginCallNotice account={account} /></div>}
      <Panel title="Positions" padded={false} className="reveal mb-6 [--i:4]">
        <PositionsTable />
      </Panel>

      <Panel
        padded={false}
        className="reveal [--i:5]"
        title={
          <Segmented
            label="Orders and journal"
            value={tab}
            onChange={setTab}
            options={[
              { id: "open", label: `Open orders${openOrders.length + stopOrders.length ? ` (${openOrders.length + stopOrders.length})` : ""}` },
              { id: "history", label: "History" },
              { id: "journal", label: `Journal${fills.length ? ` (${fills.length})` : ""}` },
            ]}
          />
        }
      >
        {tab === "open" && <OrdersTable orders={[...openOrders, ...stopOrders]} cancellable empty="No open orders." />}
        {tab === "history" && <OrdersTable orders={orderHistory} empty="No past orders yet." />}
        {tab === "journal" && <Journal fills={fills} />}
      </Panel>
      {account && <div className="mt-6"><PaperAccountSettings account={account} /></div>}
    </Page>
    </div>
  );
}

const TH = "px-5 py-2 text-left text-micro font-medium uppercase tracking-wide text-ex-muted";
const TD = "px-5 py-3 font-mono text-body text-ex-text";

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
          {positions.map((p) => (
            <tr key={p.id} onClick={() => viewOnChart(positionTrade(p))} className="cursor-pointer transition-colors hover:bg-fg/[0.02]">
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

const STATUS_LABEL: Record<string, string> = { open: "Open", filled: "Filled", canceled: "Canceled", rejected: "Rejected", expired: "Expired" };

function OrdersTable({ orders, cancellable, empty }: { orders: Order[]; cancellable?: boolean; empty: string }) {
  const { cancelOrder, positions } = useTradingStore();
  const viewOnChart = useViewOnChart();
  const { toast } = useToast();
  if (!orders.length) return <EmptyNote>{empty}</EmptyNote>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px]">
        <thead>
          <tr className="border-b border-fg/[0.05]">
            <th className={TH}>Time</th>
            <th className={TH}>Pair</th>
            <th className={TH}>Side · Type</th>
            <th className={`${TH} text-right`}>Price</th>
            <th className={`${TH} text-right`}>Filled / Size</th>
            <th className={TH}>Status</th>
            <th className={TH} />
          </tr>
        </thead>
        <tbody className="divide-y divide-fg/[0.05]">
          {orders.slice(0, 100).map((o) => {
            const trade = tradeOfOrder(o, positions);
            return (
            <tr key={o.id} onClick={trade ? () => viewOnChart(trade) : undefined} className={`transition-colors hover:bg-fg/[0.02] ${trade ? "cursor-pointer" : ""}`}>
              <td className="px-5 py-3 text-label text-ex-muted">{formatDateTime(o.createdAt)}</td>
              <td className="px-5 py-3 text-body font-semibold text-ex-text">{o.symbol}</td>
              <td className="px-5 py-3 text-body">
                <span className={o.side === "buy" ? "text-ex-up" : "text-ex-down"}>{o.side === "buy" ? "Buy" : "Sell"}</span>
                <span className="text-ex-muted"> · {o.type}</span>
              </td>
              <td className={`${TD} text-right`}>{o.avgFillPrice != null ? formatPaperPrice(o.avgFillPrice, o.symbol, o.exchange) : o.price != null ? formatPaperPrice(o.price, o.symbol, o.exchange) : "Market"}</td>
              <td className={`${TD} text-right`}>
                {formatPaperSize(o.filledSize, o.symbol, o.exchange)} / {formatPaperSize(o.size, o.symbol, o.exchange)}
              </td>
              <td className="px-5 py-3 text-label text-ex-muted" title={o.rejectReason ?? undefined}>
                {o.rawStatus === "PARTIALLY_FILLED" ? "Partly filled" : STATUS_LABEL[o.status] ?? o.rawStatus}
              </td>
              <td className="whitespace-nowrap px-5 py-3 text-right">
                {trade && <ViewOnChartButton trade={trade} />}
                {cancellable && (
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
                )}
              </td>
            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Journal({ fills }: { fills: Fill[] }) {
  const notes = useJournalNotes();
  if (!fills.length) return <EmptyNote>Every fill appears here, so you can note why you took the trade and what you learned.</EmptyNote>;
  return (
    <ul className="divide-y divide-fg/[0.05]">
      {fills.slice(0, 100).map((f) => (
        <li key={f.id} className="grid grid-cols-[220px_minmax(0,1fr)] gap-4 px-5 py-3.5 max-md:grid-cols-1">
          <div>
            <div className="text-body font-semibold text-ex-text">
              <span className={f.side === "buy" ? "text-ex-up" : "text-ex-down"}>{f.side === "buy" ? "Bought" : "Sold"}</span> {formatPaperSize(f.size, f.symbol, f.exchange)} {f.symbol}
            </div>
            <div className="font-mono text-label text-ex-muted">
              at {formatPaperPrice(f.price, f.symbol, f.exchange)} · {formatDateTime(f.time)}
            </div>
          </div>
          <textarea
            defaultValue={notes[f.id] ?? ""}
            onBlur={(e) => setJournalNote(f.id, e.target.value)}
            rows={2}
            maxLength={1000}
            placeholder="Why did you take this trade? What did you learn?"
            aria-label={`Journal note for ${f.symbol} fill`}
            className="w-full resize-y rounded-xl border border-fg/[0.07] bg-ex-well px-3 py-2 text-body text-ex-text outline-none transition-colors placeholder:text-ex-faint focus:border-ex-accent-soft"
          />
        </li>
      ))}
    </ul>
  );
}
