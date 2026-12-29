// The trade journal's entries: one per closed trade, with how each part of it ended and the user's note.
// Built from the History rows (lib/trade-history); for display only, never for P&L.
import { isProtective, reasonOf, tradeHistory } from "./trade-history";
import type { Order, Position, Side } from "./types";

export interface JournalExit {
  id: string;
  /** "TP hit", "SL hit", "Closed by you"… */
  outcome: string;
  tone: "up" | "down" | "neutral";
  price: number;
  size: number;
  time: number;
}

export interface JournalTrade {
  id: string;
  symbol: string;
  exchange?: string;
  /** How the trade was opened: a short is a sell, though a buy closed it. */
  side: Side;
  size: number;
  /** Null when the opening order is older than the loaded orders; its stop and target are then unknown too. */
  entry: { price: number; time: number } | null;
  /** Oldest first. */
  exits: JournalExit[];
  stopLoss: number | null;
  takeProfit: number | null;
  /** Where its note is kept: written to the first key, read from all. Notes used to be one per order. */
  noteKeys: string[];
}

function outcomeOf(o: Order): Pick<JournalExit, "outcome" | "tone"> {
  if (isProtective(o)) {
    const reason = reasonOf(o);
    if (reason === "Take profit") return { outcome: "TP hit", tone: "up" };
    return { outcome: reason === "Trailing stop" ? "Trailing SL hit" : "SL hit", tone: "down" };
  }
  if (o.source === "LIQUIDATION") return { outcome: "Closed by margin call", tone: "down" };
  return { outcome: o.source === "STRATEGY" ? "Closed by strategy" : "Closed by you", tone: "neutral" };
}

/** Fully closed trades, the latest to close first. */
export function journalTrades(orders: Order[], positions: Position[]): JournalTrade[] {
  const rows = tradeHistory(orders, positions);
  // An order that opened a trade keeps its note there, even when it closed another one on the way.
  const taken = new Set(rows.filter((r) => r.entry != null).map((r) => r.order.id));
  const seen = new Set<object>();
  const trades: JournalTrade[] = [];
  for (const row of rows) {
    const exit = row.older ?? row.exit;
    if (!exit?.complete || seen.has(exit)) continue;
    seen.add(exit);
    const { order } = row;
    const known = row.entry != null;
    trades.push({
      id: order.id,
      symbol: order.symbol,
      exchange: order.exchange,
      side: known ? order.side : order.side === "buy" ? "sell" : "buy",
      size: exit.size,
      entry: known ? { price: row.entry!, time: order.updatedAt } : null,
      exits: exit.parts.map((p) => ({ id: p.order.id, ...outcomeOf(p.order), price: p.price, size: p.size, time: p.order.updatedAt })),
      stopLoss: row.stopLoss,
      takeProfit: row.takeProfit,
      noteKeys: [],
    });
  }
  trades.sort((a, b) => b.exits.at(-1)!.time - a.exits.at(-1)!.time);
  const parents = new Map(orders.map((o) => [o.id, o.parentOrderId]));
  for (const t of trades) {
    // Without its entry, a trade closed by its own stop or target still names the order that opened it.
    const opener = t.entry ? t.id : t.exits.map((e) => parents.get(e.id)).find(Boolean);
    const closers = t.exits.map((e) => e.id).filter((id) => !taken.has(id));
    closers.forEach((id) => taken.add(id)); // One order can close several trades; its old note goes to one.
    t.noteKeys = [...new Set([opener ?? t.id, ...closers])];
  }
  return trades;
}

export function noteOf(trade: JournalTrade, notes: Record<string, string>): string {
  return trade.noteKeys.map((key) => notes[key]).filter(Boolean).join("\n");
}
