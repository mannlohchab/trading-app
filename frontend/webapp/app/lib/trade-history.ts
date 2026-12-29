// The Portfolio's History: one row per trade. A trade arrives from the backend as several orders (the
// entry, its stop, its target, the order that closed it); here they are put back together. For display
// only: equity and P&L come from the backend and are never worked out from these rows.
import { ORDER_PAGE } from "./api/paper";
import { triggerPriceOf } from "./paper-blotter";
import type { Order, Position } from "./types";

/** One order that closed the trade, or part of it. */
export interface TradePart { price: number; size: number; order: Order }

export interface TradeExit {
  /** Average price, when the trade was closed in parts. */
  price: number;
  size: number;
  /** When the last part closed. */
  time: number;
  /** "Stop loss", "Take profit", "Closed"… */
  reason: string;
  /** False while part of the trade is still open. */
  complete: boolean;
  /** The closes it is made of, oldest first. */
  parts: TradePart[];
}

export interface TradeRow {
  /** The order that opened the trade; the closing order when the entry is older than the loaded orders. */
  order: Order;
  /** The fill price, or the asked price of an order that never filled. Null when there is none to show. */
  entry: number | null;
  exit: TradeExit | null;
  /** As they are now on an open trade, as they last were on a closed one. */
  stopLoss: number | null;
  takeProfit: number | null;
  /** The position this trade is still part of; its stop and target can be changed. */
  position: Position | null;
  /** Set when the entry is not among the loaded orders: the whole exit of that trade, shared by each of its closing orders' rows. */
  older?: TradeExit;
}

/** A position's own stop and target are orders too, but they belong to the trade they protect. */
export const isProtective = (o: Order) => o.source === "PROTECTIVE" || !!o.parentOrderId;
const onlyCloses = (o: Order) => isProtective(o) || !!o.reduceOnly || o.source === "CLOSE" || o.source === "LIQUIDATION";
const isStop = (o: Order) => o.type === "stop" || o.type === "stop-limit";
const signOf = (o: Order) => (o.side === "buy" ? 1 : -1);
const pairOf = (x: { symbol: string; exchange?: string }) => `${x.exchange ?? ""}:${x.symbol}`;

export function reasonOf(o: Order) {
  if (o.source === "LIQUIDATION") return "Margin call";
  if (!isProtective(o)) return "Closed";
  return isStop(o) ? (o.trailingDistance ? "Trailing stop" : "Stop loss") : "Take profit";
}

/** From the first entry until the pair is flat again (or turns the other way). Its trades share one stop and target. */
interface Run {
  sign: number;
  start: number;
  entries: Set<string>;
  stop?: Order;
  target?: Order;
}
interface Lot { order: Order | null; run: Run; opened: number; left: number; exits: TradePart[] }

function exitOf({ exits, opened, left }: Lot, tiny: number): TradeExit | null {
  const last = exits.at(-1);
  if (!last) return null;
  const size = exits.reduce((sum, e) => sum + e.size, 0);
  return {
    price: exits.reduce((sum, e) => sum + e.price * e.size, 0) / size, size: Math.min(size, opened),
    time: last.order.updatedAt, reason: reasonOf(last.order), complete: left <= tiny, parts: exits,
  };
}

export function tradeHistory(orders: Order[], positions: Position[]): TradeRow[] {
  const pairs = new Map<string, Order[]>();
  for (const o of orders) {
    const list = pairs.get(pairOf(o));
    if (list) list.push(o);
    else pairs.set(pairOf(o), [o]);
  }
  const place = new Map(orders.map((o, i) => [o.id, i]));
  return [...pairs.values()]
    .flatMap((list) => pairHistory(list, positions.find((p) => pairOf(p) === pairOf(list[0]!)) ?? null, orders.length >= ORDER_PAGE))
    .filter((row) => row.order.status !== "open") // Still working: it is under Open orders.
    .sort((a, b) => place.get(a.order.id)! - place.get(b.order.id)!);
}

function pairHistory(orders: Order[], position: Position | null, truncated: boolean): TradeRow[] {
  const fills = orders
    .filter((o) => o.filledSize > 0 && o.avgFillPrice !== null)
    .reverse() // Newest first as loaded; equal times keep their order.
    .sort((a, b) => a.updatedAt - b.updatedAt);
  const tiny = Math.max(0, ...fills.map((o) => o.filledSize)) * 1e-9;
  const now = position ? (position.side === "long" ? position.size : -position.size) : 0;

  const lots: Lot[] = [];
  const runs: Run[] = [];
  const strays: { order: Order; size: number }[] = [];
  let open: Lot[] = [];
  let older: Lot | null = null;

  // Only the latest orders are loaded, so the oldest ones may close a trade whose entry is not among them.
  const before = truncated ? now - fills.reduce((sum, o) => sum + signOf(o) * o.filledSize, 0) : 0;
  if (Math.abs(before) > tiny) {
    const run: Run = { sign: Math.sign(before), start: 0, entries: new Set() };
    runs.push(run);
    older = { order: null, run, opened: Math.abs(before), left: Math.abs(before), exits: [] };
    open.push(older);
  }

  // First in, first out, as the account itself nets one position per pair.
  for (const o of fills) {
    let size = o.filledSize;
    let stray = 0;
    while (size > tiny && open[0] && open[0].run.sign !== signOf(o)) {
      const lot = open[0];
      const part = Math.min(size, lot.left);
      lot.exits.push({ price: o.avgFillPrice!, size: part, order: o });
      if (!lot.order) stray += part;
      size -= part;
      lot.left -= part;
      if (lot.left <= tiny) open = open.slice(1);
    }
    if (size > tiny && !onlyCloses(o)) {
      let run = open[0]?.run;
      if (!run) runs.push((run = { sign: signOf(o), start: o.updatedAt, entries: new Set() }));
      run.entries.add(o.id);
      const lot: Lot = { order: o, run, opened: size, left: size, exits: [] };
      lots.push(lot);
      open.push(lot);
      continue;
    }
    // Closed something whose entry is not loaded: the exit still gets a row.
    if (stray + size > tiny) strays.push({ order: o, size: stray + size });
  }

  // The stop and target each run had last. Changing a price edits the same order; setting it anew makes another.
  for (const o of orders) {
    if (!isProtective(o)) continue;
    const run = runs.find((r) => !!o.parentOrderId && r.entries.has(o.parentOrderId))
      ?? runs.filter((r) => r.sign !== signOf(o) && r.start <= o.createdAt).at(-1);
    if (!run) continue;
    const leg = isStop(o) ? "stop" : "target";
    const known = run[leg];
    if (!known || o.createdAt > known.createdAt) run[leg] = o;
  }
  const levelOf = (leg: Order | undefined, own: number | null | undefined) => {
    if (!leg) return own ?? null;
    if (leg.rejectReason === "Protection removed") return null;
    return isStop(leg) ? triggerPriceOf(leg) : leg.price;
  };

  const rows: TradeRow[] = lots.map((lot) => {
    const { order, run, left } = lot;
    const live = left > tiny && position && Math.sign(now) === run.sign ? position : null;
    return {
      order: order!,
      entry: order!.avgFillPrice,
      exit: exitOf(lot, tiny),
      stopLoss: live ? live.stopLoss ?? null : levelOf(run.stop, order!.stopLoss),
      takeProfit: live ? live.takeProfit ?? null : levelOf(run.target, order!.takeProfit),
      position: live,
    };
  });
  const olderExit = older && exitOf(older, tiny);
  for (const { order, size } of strays) {
    rows.push({ order, entry: null, exit: { price: order.avgFillPrice!, size, time: order.updatedAt, reason: reasonOf(order), complete: true, parts: [{ price: order.avgFillPrice!, size, order }] }, stopLoss: null, takeProfit: null, position: null,
      ...(olderExit?.parts.some((e) => e.order === order) && { older: olderExit }) });
  }
  for (const order of orders) {
    if (order.filledSize > 0 || isProtective(order)) continue;
    rows.push({ order, entry: order.price ?? triggerPriceOf(order), exit: null, stopLoss: order.stopLoss ?? null, takeProfit: order.takeProfit ?? null, position: null });
  }
  return rows;
}
