import { afterEach, expect, test } from "bun:test";
import { ApiError } from "../../app/lib/api/client";
import {
  createPaperAccount, fetchAccount, fetchPaperInstrument, orderRequestBody, placeOrder, selectPaperAccount, updatePaperAccount,
} from "../../app/lib/api/paper";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("crypto sells can open shorts and market orders omit resting-order fields", () => {
  expect(orderRequestBody("account", "BTCUSDT", {
    side: "sell", type: "market", quantity: "0.25", price: "60000", stopPrice: "61000", timeInForce: "DAY",
  }, "order")).toEqual({
    accountId: "account", symbol: "BTCUSDT", exchange: "BINANCE", side: "SELL", type: "MARKET",
    quantity: "0.25", reduceOnly: false, clientOrderId: "order",
  });
});

test("forex stop limit sends units, both prices, expiry and protection", () => {
  expect(orderRequestBody("account", "EURUSD", {
    exchange: "FOREX", side: "buy", type: "stop-limit", quantity: "2000", price: "1.2", stopPrice: "1.19",
    stopLoss: "1.18", takeProfit: "1.21", trailingDistance: "0.007", timeInForce: "GTD", expiresAt: "2030-01-01T10:00:00.000Z",
  }, "order")).toEqual({
    accountId: "account", symbol: "EURUSD", exchange: "FOREX", side: "BUY", type: "STOP_LIMIT", quantity: "2000",
    price: "1.2", stopPrice: "1.19", stopLoss: "1.18", takeProfit: "1.21", trailingDistance: "0.007",
    timeInForce: "GTD", expiresAt: "2030-01-01T10:00:00.000Z", reduceOnly: false, clientOrderId: "order",
  });
});

test("order POST keeps an explicit reduce-only switch and exposes reopening details", async () => {
  globalThis.fetch = Object.assign(async (path: RequestInfo | URL, init?: RequestInit) => {
    expect(path).toBe("/api/v1/paper/orders");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toMatchObject({ exchange: "FOREX", reduceOnly: true, quantity: "1" });
    return Response.json({
      error: "Market closed", code: "MARKET_CLOSED",
      details: { nextOpen: "2030-01-01T10:00:00.000Z" },
    }, { status: 409 });
  }, { preconnect: originalFetch.preconnect });
  const error = await placeOrder("user", "XAUUSD", {
    exchange: "FOREX", side: "sell", type: "market", quantity: "1", reduceOnly: true,
  }, "account").catch((err: unknown) => err);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ code: "MARKET_CLOSED", details: { nextOpen: "2030-01-01T10:00:00.000Z" } });
});

test("instrument and account requests are scoped to the selected paper account", async () => {
  const calls: unknown[][] = [];
  globalThis.fetch = Object.assign(async (path: RequestInfo | URL, init?: RequestInit) => {
    calls.push([path, init?.method, init?.body && JSON.parse(String(init.body))]);
    return Response.json({});
  }, { preconnect: originalFetch.preconnect });

  await fetchPaperInstrument("account", "USDJPY", "FOREX");
  await createPaperAccount("Practice", "2500", { accountType: "RAW", forexLeverage: 25, cryptoLeverage: 2 });
  await updatePaperAccount("account", { cryptoLeverage: 5 });
  expect(calls).toEqual([
    ["/api/v1/paper/instruments/USDJPY?accountId=account&exchange=FOREX", "GET", undefined],
    ["/api/v1/paper/accounts", "POST", { name: "Practice", initialBalance: "2500", accountType: "RAW", forexLeverage: 25, cryptoLeverage: 2 }],
    ["/api/v1/paper/accounts/account", "PATCH", { cryptoLeverage: 5 }],
  ]);
});

test("portfolio preserves account-currency P&L and server margin on a forex short", async () => {
  selectPaperAccount("portfolio-user", "account");
  globalThis.fetch = Object.assign(async () => Response.json({
    accountId: "account", initialBalance: "10000", availableBalance: "7900", reservedBalance: "2400",
    totalEquity: "10300", marginEquity: "8300", usedMargin: "400", marginLevel: "2075",
    realizedPnl: "25", unrealizedPnl: "300", todayPnl: "-12.75", netPnl: "300", returnPercent: "3", currency: "USDT",
    totalFees: "20", totalSwap: "5", marginCallAt: null, unpricedSymbols: [],
    openPositions: [{
      id: "short", exchange: "FOREX", symbol: "USDJPY", side: "SHORT", quantity: "10000",
      averageEntryPrice: "150", collateral: "400", markPrice: "145", unrealizedPnl: "300",
      leverage: 25, swap: "5",
    }],
  }), { preconnect: originalFetch.preconnect });
  expect(await fetchAccount("portfolio-user")).toMatchObject({
    currency: "USD", available: 7900, equity: 10300, marginEquity: 8300,
    usedMargin: 400, marginLevel: 2075, totalSwap: 5, todayPnl: -12.75, totalPnl: 300,
    positions: [{ exchange: "FOREX", side: "short", size: 10000, unrealizedPnl: 300, swap: 5 }],
  });
});
