import { beforeEach, describe, expect, test } from "bun:test";
import type { PriceAlert } from "../../app/lib/alerts";
import { createHostApi, type HostTrading } from "../../app/lib/terminal-bridge/host";
import type { Order, Position } from "../../app/lib/types";

let alerts: PriceAlert[] = [];
const calls: string[] = [];
const position = { id: "p1", symbol: "BTCUSDT", side: "long", size: 0.5, entryPrice: 100 } as Position;
const order = (o: Partial<Order>) => ({ id: "o1", symbol: "BTCUSDT", side: "buy", type: "limit", price: 90, size: 2, filledSize: 0.5, ...o }) as Order;
const trading: HostTrading = {
  positions: [position, { ...position, id: "p2", symbol: "ETHUSDT" }],
  working: [order({}), order({ id: "o2", side: "sell", type: "stop", price: 80 }), order({ id: "o3", type: "market", price: null })],
  fills: [{ id: "f1", orderId: "o0", symbol: "BTCUSDT", side: "buy", price: 100, size: 0.5, time: 5000 }],
  closePosition: async (id) => (calls.push(`close ${id}`), { ok: true }),
  cancelOrder: async (id) => (id === "gone" ? { ok: false, error: "Order not found" } : (calls.push(`cancel ${id}`), { ok: true })),
};
const api = createHostApi({
  alerts: {
    list: () => alerts,
    add: (symbol, condition, price) => {
      const a: PriceAlert = { id: `a${alerts.length + 1}`, symbol, condition, price, createdAt: 0, triggeredAt: null, active: true };
      alerts = [a, ...alerts];
      return a;
    },
    remove: (id) => void (alerts = alerts.filter((a) => a.id !== id)),
  },
  trading: () => trading,
  keyOf: (s) => (s === "EURUSD" ? "FX:EURUSD" : `BINANCE:${s}`),
  lastPrice: () => 100,
});
beforeEach(() => {
  alerts = [];
  calls.length = 0;
});

describe("alerts on the chart", () => {
  const post = (params: object, kind = "price", key = "BINANCE:BTCUSDT") => api("POST", "/api/alerts", { key, kind, params });

  test("crossing watches the side the price has not reached", () => {
    post({ op: "cross", value: 120 });
    post({ op: "cross", value: 80 });
    expect(alerts.map((a) => [a.symbol, a.condition, a.price])).toEqual([["BTCUSDT", "below", 80], ["BTCUSDT", "above", 120]]);
  });

  test("they are listed as the terminal draws them", () => {
    post({ op: "above", value: 1.07029 }, "price", "FX:EURUSD");
    expect(api("GET", "/api/alerts")).toMatchObject([{ key: "FX:EURUSD", kind: "price", status: "active", params: { op: "above", value: 1.07029 } }]);
  });

  test("moving one replaces it, and the X removes it", () => {
    post({ op: "cross", value: 120 });
    api("PUT", "/api/alerts/a1", { params: { op: "cross", value: 70 } });
    expect(alerts.map((a) => [a.condition, a.price])).toEqual([["below", 70]]);
    api("DELETE", `/api/alerts/${alerts[0]!.id}`);
    expect(alerts).toEqual([]);
  });

  test("other kinds and bad prices are refused", () => {
    expect(() => post({}, "indicator")).toThrow("Only price alerts");
    expect(() => post({ op: "cross", value: Number.NaN })).toThrow("above zero");
  });
});

describe("the paper account on the chart", () => {
  test("only the pairs on screen, in the terminal's terms", () => {
    const r = api("GET", "/api/paper/chart?keys=" + encodeURIComponent("BINANCE:BTCUSDT,FX:EURUSD")) as Record<string, object[]>;
    expect(r.positions).toMatchObject([{ key: "BINANCE:BTCUSDT", qty: 0.5, avg: 100 }]);
    expect(r.orders).toMatchObject([
      { id: "o1", side: "BUY", otype: "LIMIT", price: 90, trigger: null, qty: 1.5 },
      { id: "o2", side: "SELL", otype: "SL-M", price: null, trigger: 80 },
    ]);
    expect(r.fills).toMatchObject([{ side: "BUY", qty: 0.5, price: 100, ts: 5 }]);
    expect(r.fixed).toBe(true as never);
  });

  test("closing and cancelling go to the account, and a failure says why", async () => {
    await api("POST", "/api/paper/close", { key: "BINANCE:BTCUSDT" });
    await api("DELETE", "/api/paper/orders/o1");
    expect(calls).toEqual(["close p1", "cancel o1"]);
    expect(api("DELETE", "/api/paper/orders/gone")).rejects.toThrow("Order not found");
    expect(() => api("POST", "/api/paper/close", { key: "BINANCE:SOLUSDT" })).toThrow("already closed");
  });

  test("everything else is the server's", () => {
    expect(api("GET", "/api/history?key=BINANCE:BTCUSDT")).toBeUndefined();
    expect(api("GET", "/api/docs/workspace")).toBeUndefined();
    expect(api("PUT", "/api/paper/orders/o1", {})).toBeUndefined();
  });
});
