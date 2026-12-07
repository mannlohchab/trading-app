// Order book and time & sales for the pair on the chart, from the market stream's depth and
// trade topics (top-20 snapshots ~1/s, live aggregated prints).
import { useEffect, useRef, useState } from "react";
import { EXCHANGE, exchangeOf, marketKey } from "../../lib/api/market";
import { subscribeDepth, subscribeTrades, type DepthEvent, type TradeEvent } from "../../lib/api/socket";
import { formatPrice, formatQty, formatTime } from "../../lib/format";
import { useTradingStore } from "../../lib/trading-store";
import { EmptyState } from "../ui/Skeleton";
import { Tabs } from "../ui/Tabs";
import { PanelHeader } from "./PanelHeader";

const ROWS = 12;
const MAX_PRINTS = 80;

type BookTab = "book" | "trades";

/** Levels with cumulative sums, best first, capped to the rows that fit. */
function cumulate(levels: [number, number][]): { price: number; qty: number; cum: number }[] {
  const out: { price: number; qty: number; cum: number }[] = [];
  let cum = 0;
  for (const [price, qty] of levels.slice(0, ROWS)) {
    cum += qty;
    out.push({ price, qty, cum });
  }
  return out;
}

function SideRows({
  side,
  rows,
  max,
  precision,
}: {
  side: "bid" | "ask";
  rows: { price: number; qty: number; cum: number }[];
  max: number;
  precision: number;
}) {
  const color = side === "bid" ? "text-ex-up" : "text-ex-down";
  const bar = side === "bid" ? "var(--color-ex-up-dim)" : "var(--color-ex-down-dim)";
  return (
    <>
      {rows.map((r) => (
        <div
          key={`${side}:${r.price}`}
          className="relative grid grid-cols-[1fr_auto_auto] items-center gap-2 px-3 py-[3px] font-mono text-label"
        >
          <span
            aria-hidden
            className="absolute inset-y-0 right-0"
            style={{ width: `${Math.min(100, (r.cum / max) * 100)}%`, background: bar }}
          />
          <span className={`relative ${color}`}>{formatPrice(r.price, precision)}</span>
          <span className="relative text-ex-text">{formatQty(r.qty)}</span>
          <span className="relative w-16 text-right text-ex-muted">{formatQty(Math.round(r.cum * 1e6) / 1e6)}</span>
        </div>
      ))}
    </>
  );
}

function Book({ symbol, precision }: { symbol: string; precision: number }) {
  const [depth, setDepth] = useState<DepthEvent | null>(null);

  useEffect(() => {
    setDepth(null);
    return subscribeDepth([marketKey(symbol)], (event) => {
      if (event.symbol === symbol) setDepth(event);
    });
  }, [symbol]);

  if (!depth) {
    return <EmptyState title="Waiting for order book…" description="Snapshots arrive about once a second." />;
  }

  const asks = cumulate(depth.asks);
  const bids = cumulate(depth.bids);
  const max = Math.max(asks.at(-1)?.cum ?? 0, bids.at(-1)?.cum ?? 0, 1e-9);
  const bestAsk = depth.asks[0]?.[0];
  const bestBid = depth.bids[0]?.[0];
  const spread = bestAsk !== undefined && bestBid !== undefined ? bestAsk - bestBid : null;
  const mid = bestAsk !== undefined && bestBid !== undefined ? (bestAsk + bestBid) / 2 : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="grid grid-cols-[1fr_auto_auto] gap-2 px-3 pb-1 pt-2 text-micro text-ex-muted">
        <span>Price (USDT)</span>
        <span>Amount</span>
        <span className="w-16 text-right">Total</span>
      </div>
      <SideRows side="ask" rows={[...asks].reverse()} max={max} precision={precision} />
      <div className="my-0.5 flex items-center justify-between border-y border-ex-border bg-ex-panel-2/50 px-3 py-1 font-mono text-label">
        <span className="text-ex-text">{mid !== null ? formatPrice(mid, precision) : "—"}</span>
        <span className="text-ex-muted">
          Spread {spread !== null ? formatPrice(spread, precision) : "—"}
          {spread !== null && mid ? ` (${((spread / mid) * 100).toFixed(3)}%)` : ""}
        </span>
      </div>
      <SideRows side="bid" rows={bids} max={max} precision={precision} />
    </div>
  );
}

function TimeAndSales({ symbol, precision }: { symbol: string; precision: number }) {
  const [prints, setPrints] = useState<TradeEvent[]>([]);
  const seen = useRef(new Set<number>());

  useEffect(() => {
    setPrints([]);
    seen.current = new Set();
    return subscribeTrades([marketKey(symbol)], (trade) => {
      if (trade.symbol !== symbol || seen.current.has(trade.id)) return;
      seen.current.add(trade.id);
      setPrints((list) => [trade, ...list].slice(0, MAX_PRINTS));
    });
  }, [symbol]);

  if (!prints.length) {
    return <EmptyState title="Waiting for trades…" description="Prints appear as they happen on the exchange." />;
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="grid grid-cols-[1fr_auto_auto] gap-2 px-3 pb-1 pt-2 text-micro text-ex-muted">
        <span>Price (USDT)</span>
        <span>Amount</span>
        <span className="w-[4.5rem] text-right">Time</span>
      </div>
      {prints.map((t) => (
        <div key={t.id} className="grid grid-cols-[1fr_auto_auto] items-center gap-2 px-3 py-[3px] font-mono text-label">
          {/* A buyer-maker print means a market sell hit the bid. */}
          <span className={t.isBuyerMaker ? "text-ex-down" : "text-ex-up"}>{formatPrice(t.price, precision)}</span>
          <span className="text-ex-text">{formatQty(t.quantity)}</span>
          <span className="w-[4.5rem] text-right text-ex-muted">{formatTime(t.time)}</span>
        </div>
      ))}
    </div>
  );
}

export function OrderBookPanel({ onClose }: { onClose: () => void }) {
  const { symbol, pricePrecision } = useTradingStore();
  const [tab, setTab] = useState<BookTab>("book");

  // Depth and the trade tape exist only on the crypto stream.
  if (exchangeOf(symbol) !== EXCHANGE) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PanelHeader title={`Order book · ${symbol}`} onClose={onClose} />
        <EmptyState
          title="No order book for this market"
          description="Forex and NSE data comes without depth or a public trade tape; open a crypto pair to see the book."
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader title={`Order book · ${symbol}`} onClose={onClose} />
      <Tabs
        label="Order book sections"
        size="sm"
        value={tab}
        onChange={setTab}
        items={[
          { id: "book", label: "Book" },
          { id: "trades", label: "Time & sales" },
        ]}
        className="shrink-0 border-b border-ex-border px-1"
      />
      {tab === "book" ? (
        <Book symbol={symbol} precision={pricePrecision} />
      ) : (
        <TimeAndSales symbol={symbol} precision={pricePrecision} />
      )}
    </div>
  );
}
