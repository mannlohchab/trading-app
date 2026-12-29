import { describe, expect, test } from "bun:test";
import { resolveTrade, tradeOfRow } from "../../app/lib/trade-focus";
import { tradeHistory } from "../../app/lib/trade-history";
import type { Order, Position } from "../../app/lib/types";

const order = (o: Partial<Order>) => ({
  id: "o", symbol: "EURUSD", exchange: "FOREX", side: "buy", type: "market", price: null, size: 625_000, filledSize: 625_000,
  avgFillPrice: null, status: "filled", rawStatus: "FILLED", source: "USER", stopLoss: null, takeProfit: null, rejectReason: null,
  createdAt: 0, updatedAt: 0, ...o,
}) as Order;
const canceled = { status: "canceled", rawStatus: "CANCELLED", filledSize: 0, avgFillPrice: null } as const;

const entry = order({ id: "in", type: "limit", price: 1.06675, avgFillPrice: 1.06675, stopLoss: 1.0657, takeProfit: 1.0689, createdAt: 10, updatedAt: 20 });
const stop = order({ id: "sl", side: "sell", type: "stop", price: 1.06675, stopPrice: 1.06675, source: "PROTECTIVE", parentOrderId: "in", createdAt: 20, updatedAt: 90, ...canceled });
const target = order({ id: "tp", side: "sell", type: "limit", price: 1.06835, source: "PROTECTIVE", parentOrderId: "in", createdAt: 20, updatedAt: 90, ...canceled });
const close = order({ id: "out", side: "sell", source: "CLOSE", reduceOnly: true, avgFillPrice: 1.06722, createdAt: 90, updatedAt: 90 });
const position = { id: "p1", symbol: "EURUSD", exchange: "FOREX", side: "long", size: 625_000, entryPrice: 1.06675, stopLoss: 1.066, takeProfit: null, openedAt: 20 } as Position;

describe("one history row per trade", () => {
  test("entry, stop, target and closing order become one row, with the levels as last moved", () => {
    const rows = tradeHistory([close, target, stop, entry], []);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ order: { id: "in" }, entry: 1.06675, stopLoss: 1.06675, takeProfit: 1.06835, position: null,
      exit: { price: 1.06722, size: 625_000, time: 90, reason: "Closed", complete: true } });
    expect(tradeOfRow(rows[0]!)).toMatchObject({ key: "order:in", status: "Closed", at: 20, exit: { price: 1.06722, time: 90 } });
    expect(resolveTrade({ accountId: "a", kind: "order", id: "in", past: true, hidden: false, view: 1 }, { accountId: "a", positions: [], orders: [close, target, stop, entry] })?.stopLoss).toBe(1.06675);
  });

  test("a target that fills is the exit, not a row", () => {
    const hit = { ...target, status: "filled", rawStatus: "FILLED", filledSize: 625_000, avgFillPrice: 1.06835 } as Order;
    const rows = tradeHistory([hit, stop, entry], []);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.exit).toMatchObject({ price: 1.06835, reason: "Take profit" });
  });

  test("an open trade shows, and lets change, the position's stop and target", () => {
    const [row] = tradeHistory([{ ...stop, status: "open" }, entry], [position]);
    expect(row).toMatchObject({ exit: null, stopLoss: 1.066, takeProfit: null, position: { id: "p1" } });
    expect(tradeOfRow(row!)).toMatchObject({ key: "position:p1", at: 20 });
  });

  test("a stop added later has no parent order and still belongs to the trade; a removed one is gone", () => {
    const plain = { ...entry, stopLoss: null, takeProfit: null };
    const late = { ...stop, parentOrderId: null, createdAt: 50 };
    expect(tradeHistory([close, late, plain], [])[0]!.stopLoss).toBe(1.06675);
    expect(tradeHistory([close, { ...stop, rejectReason: "Protection removed" }, entry], [])[0]!.stopLoss).toBeNull();
  });

  test("closing in parts averages the exit; reversing closes one trade and opens the next", () => {
    const half = { ...close, id: "h", size: 312_500, filledSize: 312_500, avgFillPrice: 1.07, createdAt: 50, updatedAt: 50 };
    const [open] = tradeHistory([half, entry], [{ ...position, size: 312_500 }]);
    expect(open!.exit).toMatchObject({ size: 312_500, complete: false });
    expect(open!.position?.id).toBe("p1");
    const rest = { ...half, id: "h2", avgFillPrice: 1.08, createdAt: 60, updatedAt: 60 };
    expect(tradeHistory([rest, half, entry], [])[0]!.exit!.price).toBeCloseTo(1.075, 10);

    const flip = order({ id: "flip", side: "sell", size: 1_000_000, filledSize: 1_000_000, avgFillPrice: 1.09, createdAt: 70, updatedAt: 70 });
    const rows = tradeHistory([flip, entry], [{ ...position, side: "short", size: 375_000 }]);
    expect(rows.map((r) => [r.order.id, r.exit?.price ?? null, r.position?.id ?? null])).toEqual([["flip", null, "p1"], ["in", 1.09, null]]);
  });

  test("two entries on one position each get their own exit, oldest first", () => {
    const second = { ...entry, id: "in2", avgFillPrice: 1.068, createdAt: 30, updatedAt: 30 };
    const rows = tradeHistory([close, second, entry], [position]);
    expect(rows.map((r) => [r.order.id, r.exit?.complete ?? false])).toEqual([["in2", false], ["in", true]]);
  });

  test("orders that never filled keep a row; working ones stay out", () => {
    const rows = tradeHistory([order({ id: "w", status: "open", filledSize: 0 }), order({ id: "c", type: "limit", price: 1.05, ...canceled }), order({ id: "s", type: "limit", price: 1.05, stopLoss: 1.04, ...canceled })], []);
    expect(rows.map((r) => [r.order.id, r.entry, r.exit])).toEqual([["c", 1.05, null], ["s", 1.05, null]]);
    expect(rows.map((r) => tradeOfRow(r)?.id ?? null)).toEqual([null, "s"]);
  });

  test("an exit whose entry is older than the loaded orders keeps its own row and takes nothing from later trades", () => {
    const filler = Array.from({ length: 97 }, (_, i) => order({ id: `x${i}`, symbol: "GBPUSD", type: "limit", price: 1, ...canceled }));
    const oldExit = { ...close, id: "old", createdAt: 5, updatedAt: 5 };
    const rows = tradeHistory([close, entry, oldExit, ...filler], []).filter((r) => r.order.symbol === "EURUSD");
    expect(rows.map((r) => [r.order.id, r.entry, r.exit?.time])).toEqual([["in", 1.06675, 90], ["old", null, 5]]);
  });
});
