import { describe, expect, test } from "bun:test";
import { openTradesOn, resolveTrade, tradeOfOrder, type TradeFocus } from "../../app/lib/trade-focus";
import type { Order, Position } from "../../app/lib/types";

const position = { id: "p1", symbol: "EURUSD", exchange: "FOREX", side: "long", size: 625_000, entryPrice: 1.06675, stopLoss: 1.06, takeProfit: null } as Position;
const order = (o: Partial<Order>) => ({
  id: "o1", symbol: "EURUSD", exchange: "FOREX", side: "buy", type: "limit", price: 1.05, size: 100_000, filledSize: 0,
  avgFillPrice: null, status: "open", rawStatus: "OPEN", source: "USER", stopLoss: 1.04, takeProfit: 1.08, ...o,
}) as Order;
const focus = (f: Partial<TradeFocus> = {}): TradeFocus => ({ accountId: "a1", kind: "position", id: "p1", past: false, hidden: false, ...f });
const account = { accountId: "a1", positions: [position], orders: [order({})] };

describe("the trade on the chart follows the account", () => {
  test("a position's levels are the ones it has now", () => {
    expect(resolveTrade(focus(), account)).toMatchObject({ key: "position:p1", name: "Long", size: 625_000, entry: 1.06675, stopLoss: 1.06, takeProfit: null });
    expect(resolveTrade(focus(), { ...account, positions: [{ ...position, stopLoss: null, takeProfit: 1.09 }] })).toMatchObject({ stopLoss: null, takeProfit: 1.09 });
  });

  test("nothing is left of a closed position, a canceled order or another account", () => {
    expect(resolveTrade(focus(), { ...account, positions: [] })).toBeNull();
    expect(resolveTrade(focus({ kind: "order", id: "o1" }), { ...account, orders: [order({ status: "canceled" })] })).toBeNull();
    expect(resolveTrade(focus(), { ...account, accountId: "a2" })).toBeNull();
  });

  test("an order that fills carries on as its position, only on the same side", () => {
    const f = focus({ kind: "order", id: "o1" });
    expect(resolveTrade(f, account)).toMatchObject({ key: "order:o1", name: "Buy limit", entry: 1.05, status: "Pending" });
    expect(resolveTrade(f, { ...account, orders: [order({ status: "filled" })] })?.key).toBe("position:p1");
    expect(resolveTrade(f, { ...account, orders: [order({ status: "filled", side: "sell" })] })).toBeNull();
  });
});

describe("order rows", () => {
  test("a position's own stop and target open the position", () => {
    expect(tradeOfOrder(order({ source: "PROTECTIVE", side: "sell", type: "stop" }), [position])?.key).toBe("position:p1");
    expect(tradeOfOrder(order({ source: "PROTECTIVE" }), [])).toBeNull();
  });

  test("history opens at the fill price, and only with a stop or target", () => {
    const filled = order({ status: "filled", filledSize: 100_000, avgFillPrice: 1.0501 });
    expect(tradeOfOrder(filled, [position])).toMatchObject({ key: "order:o1", entry: 1.0501, past: true, status: "Filled" });
    expect(tradeOfOrder({ ...filled, stopLoss: null, takeProfit: null }, [position])).toBeNull();
  });

  test("the switcher lists the pair's position and entry orders, not its stop or other pairs", () => {
    const orders = [order({}), order({ id: "sl", source: "PROTECTIVE" }), order({ id: "x", symbol: "GBPUSD" }), order({ id: "old", status: "filled" })];
    expect(openTradesOn(position, [position], orders).map((t) => t.key)).toEqual(["position:p1", "order:o1"]);
  });
});
