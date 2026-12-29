// A closed trade in the journal: Buy or Sell, where it was entered, its stop and target, and what ended it.
import { formatDateTime } from "../../lib/format";
import { formatPaperPrice, formatPaperSize } from "../../lib/paper-sizing";
import type { JournalTrade } from "../../lib/trade-journal";

const TONE = { up: "bg-ex-up/15 text-ex-up", down: "bg-ex-down/15 text-ex-down", neutral: "bg-fg/[0.08] text-ex-text" };

/** Spans only, so it can sit inside a button. */
export function TradeSummary({ trade, className = "" }: { trade: JournalTrade; className?: string }) {
  const price = (value: number) => formatPaperPrice(value, trade.symbol, trade.exchange);
  const size = (units: number) => formatPaperSize(units, trade.symbol, trade.exchange);
  const { entry, exits, stopLoss, takeProfit } = trade;
  return (
    <span className={`block ${className}`}>
      <span className="block text-body font-semibold text-ex-text">
        <span className={trade.side === "buy" ? "text-ex-up" : "text-ex-down"}>{trade.side === "buy" ? "Buy" : "Sell"}</span> {size(trade.size)} {trade.symbol}
      </span>
      {entry ? (
        <>
          <span className="block font-mono text-label text-ex-muted">
            Entry {price(entry.price)} · {formatDateTime(entry.time)}
          </span>
          <span className="block font-mono text-label text-ex-muted">
            SL {stopLoss != null ? price(stopLoss) : "not set"} · TP {takeProfit != null ? price(takeProfit) : "not set"}
          </span>
        </>
      ) : (
        <span className="block text-label text-ex-muted">Opened too long ago to show its entry, SL and TP</span>
      )}
      {exits.map((exit) => (
        <span key={exit.id} className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={`shrink-0 rounded px-1.5 py-px text-label font-semibold ${TONE[exit.tone]}`}>{exit.outcome}</span>
          <span className="font-mono text-label text-ex-muted">
            {exits.length > 1 && `${size(exit.size)} `}at {price(exit.price)} · {formatDateTime(exit.time)}
          </span>
        </span>
      ))}
    </span>
  );
}
