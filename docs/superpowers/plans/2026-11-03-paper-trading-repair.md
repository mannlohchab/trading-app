# Paper trading repair

**Goal:** Repair the existing cash-funded USD paper account, without changing the supported instruments or placing real orders.

**Approach:** Keep Express, SQLite transactions, the existing quote providers, and the Expo order sheet. Use isolated in-memory accounts for tests. Existing workspace edits and user balances must be preserved.

- [ ] Reproduce order lifecycle failures: price improvement, pending-order identity, cancellation races, duplicate submissions, reserved cash/quantity, and stale quotes.
- [ ] Repair atomic order placement/filling/cancellation. Poll limits and existing stop-loss/take-profit protections using fresh quotes; never fill from an unavailable or closed-market quote.
- [ ] Keep balances and positions readable during a pricing outage. Return unavailable valuations as null, and label delayed valuations. A completed order must not become an HTTP failure because a later valuation fails.
- [ ] Repair the order sheet using quotes independently of charts, show spendable cash and sellable quantity, expose market/limit orders, preserve submitted values, and prevent duplicate submissions. Show pending orders with cancellation in the portfolio.
- [ ] Run isolated trading and route regression tests, app logic tests, both typechecks, app lint, and a browser smoke test. Document remaining upstream forex availability constraints.

Review focus: cancelled orders must not fill after a delayed quote; overlapping polling must not double-fill; pending reservations must prevent overspending/overselling; prices must never be invented; failed requests must not silently execute again on retry.
