import { afterEach, expect, test } from "bun:test";
import { closePosition, editOrder, setProtection } from "../../app/lib/api/paper-orders";

const fetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetch; });

test("edits only supplied fields and can explicitly clear protection or expiry", async () => {
  let sent: RequestInit | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v1/paper/orders/order%2Fid");
    sent = init;
    return Response.json({ id: "order/id" });
  }) as typeof fetch;
  await editOrder("order/id", { quantity: "5000", price: "1.20255", stopPrice: "1.20300", stopLoss: null, expiresAt: null });
  expect(sent?.method).toBe("PATCH");
  expect(JSON.parse(String(sent?.body))).toEqual({
    quantity: "5000", price: "1.20255", stopPrice: "1.20300", stopLoss: null, expiresAt: null,
  });
});

test("replaces all three protection settings", async () => {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v1/paper/positions/position%2Fid/protection");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ stopLoss: "2341.8", takeProfit: null, trailingDistance: "3.2" });
    return Response.json({});
  }) as typeof fetch;
  await setProtection("position/id", { stopLoss: "2341.8", takeProfit: null, trailingDistance: "3.2" });
});

test("a partial close sends base units and a unique request ID, and a full close has no body", async () => {
  const bodies: (BodyInit | null | undefined)[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v1/paper/positions/pos/close");
    expect(init.method).toBe("POST");
    bodies.push(init.body);
    return Response.json({});
  }) as typeof fetch;
  await closePosition("pos", "25000");
  await closePosition("pos");
  const partial = JSON.parse(String(bodies[0]));
  expect(partial.quantity).toBe("25000");
  expect(partial.clientOrderId).toMatch(/^[\da-f-]{36}$/);
  expect(bodies[1]).toBeUndefined();
});

test("a rejected close reports the reason returned with the order", async () => {
  globalThis.fetch = (async () => Response.json({ order: { status: "REJECTED", rejectReason: "Market price is unavailable." } })) as typeof fetch;
  await expect(closePosition("pos", "25000")).rejects.toThrow("Market price is unavailable.");
});
