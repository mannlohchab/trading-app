# Paper trading: shared contract

What the parts of the "realistic paper trading" work agree on. Backend: `elysia-backend/src/modules/paper-trading`.
Existing request and response fields never change meaning or disappear: the mobile app uses the same API.

## Money and units (built)

- `quantity` is always units of the base asset (euros, ounces, bitcoin). Lots exist only in what clients show: `lots = quantity / contractSize`. 1 lot = 100,000 of the base currency, or 100 oz of gold; the step and minimum are 0.01 lot.
- Accounts hold USDT, treated as one US dollar. `accounts/currency.ts` converts from the quote currency. Price, cost basis and pips are in the quote currency; margin, P/L, fees, swap and balances are in the account currency.
- `positions.costBasis` = cost in the quote currency. `positions.collateral` = margin locked, in the account currency (cost × rate ÷ leverage).
- Leverage 1 (crypto default) = fully paid and isolated: no margin call or stop-out. Leverage > 1 shares the account's margin (`accounts/margin.ts`): call at 100%, stop-out at 50%.
- A position keeps the leverage it was opened with.
- Market data must not be read inside a database transaction: read it first (`PaperExecutionEngine.prepare`, `MarginService.marks`). Lock order: account, orders, position.
- Every balance change goes through `LedgerWriter`; `reconcileAccount` must report no mismatches in every test.

## API

Built:
- `POST /accounts`, `PATCH /accounts/:id`: `accountType` `STANDARD|RAW`, `forexLeverage` (1–1000), `cryptoLeverage` (1–100). `initialBalance` on create: 500–100,000.
- Account view: those plus `totalSwap`, `marginCallAt`. Portfolio: also `usedMargin`, `marginEquity`, `marginLevel` (percent or null), `marginCallLevel`, `stopOutLevel`; `availableBalance` is the free margin.
- `POST /orders`: `exchange` `BINANCE` (default) or `FOREX`. Order view: `exchange` is the real one.
- Position view: `costBasis`, `leverage`, `quoteAsset`, `conversionRate`, `swap`; `unrealizedPnl` and `exposure` in the account currency; marked at the bid (long) or ask (short).
- `GET /instruments/:symbol?accountId=&exchange=`: `tickSize, quantityStep, minQuantity, minNotional, contractSize|null, pipSize|null, conversionRate|null, leverage, commissionPercent, commissionPerLot, slippageBps, marketOpen, baseAsset, quoteAsset, accountCurrency`.

Part A adds (fills):
- Instrument: `typicalSpread` (price units, for this account type), `maxQuantity`, `nextOpen` (ISO time or null).
- Error code `MARKET_CLOSED` (409) with `details.nextOpen` for market orders while a market is closed. Resting orders are accepted while closed.
- Order status `PARTIALLY_FILLED`, with `filledQuantity` and the volume-weighted `averageFillPrice`; an order may fill in several parts.

Part B adds (orders and costs):
- `POST /orders`: `stopLoss`, `takeProfit` (prices), `trailingDistance` (price distance); `type` `STOP_LIMIT` (needs `stopPrice` and `price`); `timeInForce` `DAY` (ends at 17:00 New York) and `GTD` with `expiresAt` (ISO).
- `PATCH /orders/:id`: any of `quantity, price, stopPrice, stopLoss|null, takeProfit|null, trailingDistance|null, expiresAt|null`. Returns the order. Works on PENDING, OPEN and PARTIALLY_FILLED user or protective orders.
- `PUT /positions/:id/protection`: `{ stopLoss: price|null, takeProfit: price|null, trailingDistance: distance|null }`, replaces all three. Returns the position.
- `POST /positions/:id/close`: optional body `{ quantity, clientOrderId }`; an empty body closes everything, as before.
- Order view: `stopLoss, takeProfit, trailingDistance, expiresAt, parentOrderId`. Position view: `stopLoss, takeProfit, trailingDistance` (from its working protective orders).
- Instrument: `swapLong`, `swapShort`: account currency per lot per night, negative = the trader pays; null for unleveraged crypto. Leveraged crypto: `swapDailyPercent`.
