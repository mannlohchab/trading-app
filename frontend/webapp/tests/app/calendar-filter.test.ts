import { expect, test } from "bun:test";
import { filterEarnings, filterEconomicEvents, pairCurrencies } from "../../app/lib/calendar/filter";
import type { EarningsItem, EconomicEvent, Impact } from "../../app/lib/calendar/api";

const event = (partial: Partial<EconomicEvent> & Pick<EconomicEvent, "id" | "currency" | "event">): EconomicEvent => ({
  time: "2026-12-20T08:00:00.000Z",
  allDay: false,
  impact: "high",
  actual: null,
  forecast: null,
  previous: null,
  ...partial,
});

const ALL: Set<Impact> = new Set(["high", "medium", "low"]);

const WEEK: EconomicEvent[] = [
  event({ id: "1", currency: "EUR", event: "CPI", impact: "high" }),
  event({ id: "2", currency: "USD", event: "Nonfarm Payrolls", impact: "high" }),
  event({ id: "3", currency: "GBP", event: "GDP", impact: "medium" }),
  event({ id: "4", currency: "JPY", event: "Holiday", impact: "holiday" }),
  event({ id: "5", currency: "USD", event: "Retail Sales", impact: "low" }),
];

test("pairCurrencies reads EURUSD and EUR/USD", () => {
  expect(pairCurrencies("EURUSD")).toEqual(["EUR", "USD"]);
  expect(pairCurrencies("eur/usd")).toEqual(["EUR", "USD"]);
  expect(pairCurrencies("USD")).toBeNull();
  expect(pairCurrencies("CPI")).toBeNull();
});

test("a pair search keeps either currency", () => {
  const shown = filterEconomicEvents(WEEK, { impacts: ALL, search: "EURUSD", currencyA: "", currencyB: "" });
  expect(shown.map((e) => e.id)).toEqual(["1", "2", "5"]);
});

test("two currency pickers keep either currency", () => {
  const shown = filterEconomicEvents(WEEK, { impacts: ALL, search: "", currencyA: "EUR", currencyB: "USD" });
  expect(shown.map((e) => e.id)).toEqual(["1", "2", "5"]);
});

test("text search matches event name or currency", () => {
  expect(filterEconomicEvents(WEEK, { impacts: ALL, search: "payroll", currencyA: "", currencyB: "" }).map((e) => e.id)).toEqual(["2"]);
  expect(filterEconomicEvents(WEEK, { impacts: ALL, search: "gbp", currencyA: "", currencyB: "" }).map((e) => e.id)).toEqual(["3"]);
});

test("impact chips still hide unselected levels, holidays stay", () => {
  const shown = filterEconomicEvents(WEEK, { impacts: new Set(["high"]), search: "", currencyA: "", currencyB: "" });
  expect(shown.map((e) => e.id)).toEqual(["1", "2", "4"]);
});

test("pair search and pickers combine", () => {
  const shown = filterEconomicEvents(WEEK, { impacts: ALL, search: "EURUSD", currencyA: "USD", currencyB: "" });
  expect(shown.map((e) => e.id)).toEqual(["2", "5"]);
});

test("earnings filter matches symbol or company name", () => {
  const items: EarningsItem[] = [
    { symbol: "AAPL", name: "Apple Inc", reportDate: "2026-12-20", fiscalEnd: null, epsEstimate: 1, currency: "USD" },
    { symbol: "MSFT", name: "Microsoft", reportDate: "2026-12-20", fiscalEnd: null, epsEstimate: 2, currency: "USD" },
  ];
  expect(filterEarnings(items, "aap").map((e) => e.symbol)).toEqual(["AAPL"]);
  expect(filterEarnings(items, "micro").map((e) => e.symbol)).toEqual(["MSFT"]);
});
