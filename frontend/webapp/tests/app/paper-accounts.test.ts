import { afterEach, expect, test } from "bun:test";
import { accountOrderIssue, nextAccountName, placeOrder, fetchAccount, orderIssue, closePaperAccount, listPaperAccounts, openAccounts, paperAccountId, resetPaperAccount, startingAccount, type PaperAccount } from "../../app/lib/api/paper";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; resetPaperAccount(); });

const account = (id: string, day: number, status = "ACTIVE"): PaperAccount => ({
  id, name: id, status, currency: "USDT", cashBalance: "1000", createdAt: `2026-01-0${day}T00:00:00.000Z`,
});
// As the server lists them: newest first.
const LIST = [account("third", 3), account("second", 2, "CLOSED"), account("first", 1)];

const calls: { path: string; method?: string; body?: unknown }[] = [];
function serve(answer: (path: string, method?: string) => unknown, status = 200) {
  calls.length = 0;
  globalThis.fetch = Object.assign(async (path: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ path: String(path), method: init?.method, body: init?.body && JSON.parse(String(init.body)) });
    return Response.json(answer(String(path), init?.method), { status });
  }, { preconnect: originalFetch.preconnect });
}

test("open accounts are listed oldest first, without closed ones", async () => {
  expect(openAccounts(LIST).map((a) => a.id)).toEqual(["first", "third"]);
  serve(() => ({ accounts: LIST }));
  expect((await listPaperAccounts()).map((a) => a.id)).toEqual(["first", "third"]);
});

test("trading starts on the primary account unless another open one was picked", () => {
  const open = openAccounts(LIST);
  expect(startingAccount(open, null)?.id).toBe("first");
  expect(startingAccount(open, "third")?.id).toBe("third");
  expect(startingAccount(open, "second")?.id).toBe("first");
  expect(startingAccount([account("paused", 1, "PAUSED"), account("active", 2)], null)?.id).toBe("active");
});

test("an account is opened only for a user who has none, never because theirs are paused", async () => {
  serve(() => ({ accounts: [account("paused", 1, "PAUSED")] }));
  expect(await paperAccountId("paused-user")).toBe("paused");
  expect(calls.map((c) => c.method)).toEqual(["GET"]);

  resetPaperAccount();
  serve((_, method) => method === "POST" ? account("made", 1) : { accounts: [account("old", 1, "CLOSED")] });
  expect(await Promise.all([paperAccountId("new-user"), paperAccountId("new-user")])).toEqual(["made", "made"]);
  expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
});

test("deleting an account closes that account only", async () => {
  serve(() => account("third", 3, "CLOSED"));
  await closePaperAccount("third");
  expect(calls).toEqual([{ path: "/api/v1/paper/accounts/third", method: "PATCH", body: { status: "CLOSED" } }]);
});

test("suggested account names skip existing names regardless of case", () => {
  expect(nextAccountName([{ name: "Main" }])).toBe("Account 2");
  expect(nextAccountName([{ name: " account 3 " }, { name: "Main" }])).toBe("Account 4");
});

test("the selected portfolio supplies the ticket's status, balance and capacity", async () => {
  const limits = { openOrders: 0, maxOpenOrders: 50, openPositions: 0, maxOpenPositions: 20 };
  serve((path) => path.endsWith("/portfolio") ? {
    accountId: "third", name: "Practice", status: "ACTIVE", limits,
    initialBalance: "5000", availableBalance: "5000", cashBalance: "5000",
    unpricedSymbols: [], openPositions: [],
  } : { accounts: [account("third", 3)] });
  const selected = await fetchAccount("user");
  expect(selected).toMatchObject({ name: "Practice", status: "ACTIVE", limits });
  const check = (available: number) => orderIssue({
    account: { ...selected, available }, symbol: "BTCUSDT", side: "buy", type: "market",
    quantity: "10", price: "", stopPrice: "", last: 100, quoteTime: 1000, now: 1000,
  });
  expect(check(5000)).toBeNull();
  expect(check(500)?.field).toBe("amount");
  expect(accountOrderIssue({ ...selected, status: "PAUSED" }, false)).toContain("Practice is paused");
  expect(accountOrderIssue({ limits: { ...limits, openOrders: 50 } }, true)).toContain("open orders");
  const full = { limits: { ...limits, openPositions: 20 } };
  expect(accountOrderIssue(full, false)).toContain("open positions");
  expect(accountOrderIssue(full, true)).toBeNull();
  expect(accountOrderIssue(full, false, true)).toBeNull();
});

test("a refused order is never retried on another account", async () => {
  serve(() => ({ error: "The account is paused.", code: "ACCOUNT_NOT_ACTIVE" }), 409);
  await expect(placeOrder("user", "BTCUSDT", { side: "buy", type: "market", quantity: "0.01" }, "third")).rejects.toThrow("paused");
  expect(calls).toHaveLength(1);
  expect(calls[0]?.body).toMatchObject({ accountId: "third", symbol: "BTCUSDT", side: "BUY", quantity: "0.01" });
});

test("a refused deletion explains which activity needs to stop", async () => {
  serve(() => ({ error: "Not empty", code: "ACCOUNT_NOT_EMPTY" }), 409);
  await expect(closePaperAccount("third")).rejects.toThrow("still has open positions");
  expect(calls).toHaveLength(1);
});
