import { afterEach, expect, test } from "bun:test";
import { fetchPinnedTickers, type ListedMarket } from "../../app/lib/api/market";
import { matchMarkets } from "../../app/lib/use-market-search";

const market = (symbol: string, name: string) => ({ market: symbol, name }) as ListedMarket;
const list = [market("BTCUSDT", "Bitcoin"), market("EURUSD", "EUR / USD"), market("RELIANCE", "Reliance Industries")];
const found = (q: string) => matchMarkets(list, q).map((m) => m.market);

test("search matches symbols and names in any case, and ignores separators", () => {
  expect(found("btc")).toEqual(["BTCUSDT"]);
  expect(found("BTC/usdt")).toEqual(["BTCUSDT"]);
  expect(found("reliance ind")).toEqual(["RELIANCE"]);
  expect(found(" ")).toEqual([]);
  expect(found("/")).toEqual(["EURUSD"]);
  expect(found("zzz")).toEqual([]);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a pinned pair that no longer trades doesn't hide the others", async () => {
  globalThis.fetch = (async (path: string) => {
    const symbols = new URL(path, "http://x").searchParams.get("symbols")!.split(",");
    return symbols.includes("GONEUSDT")
      ? Response.json({ error: "Unknown", code: "UNKNOWN_SYMBOL" }, { status: 404 })
      : Response.json({ tickers: symbols.map((symbol) => ({ symbol, lastPrice: "1.50" })) });
  }) as typeof fetch;
  expect((await fetchPinnedTickers(["BTCUSDT", "GONEUSDT", "ETHUSDT"])).map((t) => t.symbol)).toEqual(["BTCUSDT", "ETHUSDT"]);
});

test("pinned prices fail when nothing could be fetched", async () => {
  globalThis.fetch = (async () => Response.json({ error: "Down", code: "PROVIDER_UNAVAILABLE" }, { status: 503 })) as unknown as typeof fetch;
  expect(fetchPinnedTickers(["BTCUSDT"])).rejects.toThrow("Down");
});
