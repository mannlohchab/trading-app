import { afterEach, expect, test } from "bun:test";
import { closePaperAccount, listPaperAccounts, openAccounts, paperAccountId, resetPaperAccount, startingAccount, type PaperAccount } from "../../app/lib/api/paper";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; resetPaperAccount(); });

const account = (id: string, day: number, status = "ACTIVE"): PaperAccount => ({
  id, name: id, status, currency: "USDT", cashBalance: "1000", createdAt: `2026-01-0${day}T00:00:00.000Z`,
});
// As the server lists them: newest first.
const LIST = [account("third", 3), account("second", 2, "CLOSED"), account("first", 1)];

const calls: { path: string; method?: string; body?: unknown }[] = [];
function serve(answer: (path: string, method?: string) => unknown) {
  calls.length = 0;
  globalThis.fetch = Object.assign(async (path: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ path: String(path), method: init?.method, body: init?.body && JSON.parse(String(init.body)) });
    return Response.json(answer(String(path), init?.method));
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
  expect(await paperAccountId("new-user")).toBe("made");
  expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
});

test("deleting an account closes that account only", async () => {
  serve(() => account("third", 3, "CLOSED"));
  await closePaperAccount("third");
  expect(calls).toEqual([{ path: "/api/v1/paper/accounts/third", method: "PATCH", body: { status: "CLOSED" } }]);
});
