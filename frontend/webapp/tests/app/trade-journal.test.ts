import { describe, expect, test } from "bun:test";
import { journalTrades, noteOf } from "../../app/lib/trade-journal";
import type { Order, Position } from "../../app/lib/types";

const order = (o: Partial<Order>) => ({
  id: "o", symbol: "EURUSD", exchange: "FOREX", side: "buy", type: "market", price: null, size: 600_000, filledSize: 600_000,
  avgFillPrice: null, status: "filled", rawStatus: "FILLED", source: "USER", stopLoss: null, takeProfit: null, rejectReason: null,
  createdAt: 0, updatedAt: 0, ...o,
}) as Order;

const entry = order({ id: "in", avgFillPrice: 1.06675, stopLoss: 1.0657, takeProfit: 1.0689, createdAt: 10, updatedAt: 20 });
const leg = (o: Partial<Order>) => order({ side: "sell", source: "PROTECTIVE", parentOrderId: "in", createdAt: 20, updatedAt: 90, ...o });
const target = leg({ id: "tp", type: "limit", price: 1.0689, avgFillPrice: 1.0689 });
const stop = leg({ id: "sl", type: "stop", price: 1.0657, stopPrice: 1.0657, avgFillPrice: 1.0657 });
const idle = { status: "canceled", rawStatus: "CANCELLED", filledSize: 0, avgFillPrice: null } as const;
const closed = (exit: Order, ...rest: Order[]) => journalTrades([exit, ...rest, entry], []);

describe("the trade journal", () => {
  test("a buy and the target that closed it are one Buy, TP hit, with both levels", () => {
    const trades = closed(target, { ...stop, ...idle } as Order);
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({ side: "buy", size: 600_000, entry: { price: 1.06675, time: 20 }, stopLoss: 1.0657, takeProfit: 1.0689, exits: [{ outcome: "TP hit", price: 1.0689, time: 90 }] });
  });

  test("says what ended the trade", () => {
    const outcome = (o: Order) => closed(o)[0]!.exits.map((e) => e.outcome);
    expect(outcome(stop)).toEqual(["SL hit"]);
    expect(outcome({ ...stop, trailingDistance: 0.001 })).toEqual(["Trailing SL hit"]);
    const plain = { ...target, type: "market", parentOrderId: null } as Order;
    expect(outcome({ ...plain, source: "CLOSE" })).toEqual(["Closed by you"]);
    expect(outcome({ ...plain, source: "USER" })).toEqual(["Closed by you"]);
    expect(outcome({ ...plain, source: "STRATEGY" })).toEqual(["Closed by strategy"]);
    expect(outcome({ ...plain, source: "LIQUIDATION" })).toEqual(["Closed by margin call"]);
  });

  test("a short is a Sell, though a buy closed it", () => {
    const [trade] = journalTrades([{ ...stop, side: "buy" }, { ...entry, side: "sell" }], []);
    expect(trade).toMatchObject({ side: "sell", exits: [{ outcome: "SL hit" }] });
  });

  test("lists each part; a trade that is still partly open is left out", () => {
    const half = { ...target, size: 300_000, filledSize: 300_000, updatedAt: 50 };
    const rest = { ...stop, size: 300_000, filledSize: 300_000 };
    expect(journalTrades([half, entry], [{ symbol: "EURUSD", exchange: "FOREX", side: "long", size: 300_000 } as Position])).toEqual([]);
    expect(journalTrades([rest, half, entry], [])[0]!.exits.map((e) => [e.outcome, e.size])).toEqual([["TP hit", 300_000], ["SL hit", 300_000]]);
  });

  test("notes written on the buy and on the sell are both kept, each on one trade only", () => {
    const [trade] = closed(target);
    expect(trade!.noteKeys).toEqual(["in", "tp"]);
    expect(noteOf(trade!, { tp: "after", in: "before" })).toBe("before\nafter");

    const second = { ...entry, id: "in2", updatedAt: 30 };
    const both = order({ id: "out", side: "sell", source: "CLOSE", size: 1_200_000, filledSize: 1_200_000, avgFillPrice: 1.07, updatedAt: 95 });
    expect(journalTrades([both, second, entry], []).flatMap((t) => t.noteKeys).sort()).toEqual(["in", "in2", "out"]);
  });

  test("when the entry is no longer loaded, its closes are one trade of the opening side, once all of it is closed", () => {
    const filler = Array.from({ length: 98 }, (_, i) => order({ id: `x${i}`, symbol: "GBPUSD", ...idle } as Partial<Order>));
    const a = { ...stop, id: "a", filledSize: 300_000, updatedAt: 50 };
    const b = { ...target, id: "b", filledSize: 300_000 };
    const trades = journalTrades([b, a, ...filler], []);
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({ side: "buy", size: 600_000, entry: null, exits: [{ outcome: "SL hit" }, { outcome: "TP hit" }], noteKeys: ["in", "a", "b"] });
    expect(journalTrades([b, a, ...filler], [{ symbol: "EURUSD", exchange: "FOREX", side: "long", size: 5 } as Position])).toEqual([]);
  });
});
