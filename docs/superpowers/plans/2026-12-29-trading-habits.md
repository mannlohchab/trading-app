# Trading habits in Portfolio analytics

Status: draft, 29 December 2026. Not started. Proposed slot: 18–20 January 2027, after launch and paid plans.

**Goal:** show traders which habits cost them money and what to change, at the top of Portfolio → Analytics.
Then reuse it in Backtest and let the AI assistant answer from the same figures.

## What the user sees

A new section above the existing charts on `/portfolio/analytics`:

1. **Practice score** out of 100, with the change from the previous period.
2. **Habit cost**: four cards (holding losers, oversizing, overtrading, averaging down), each with money lost and number of trades.
3. **Biggest leak**: one sentence, such as "Holding losers cost you $120 across 5 trades."
4. Clicking a card filters the trade list below to the trades behind it.

Before there is enough history: "12 of 20 trades until your first score."
Portfolio → Overview gets only the score and the biggest leak, linking here.

## Rules

Each trade is compared with the trader's own earlier trades: up to the last 100, and at least 20.
Using only earlier trades means a trade's flags do not change as more trades arrive.

| Habit | A trade is flagged when |
| --- | --- |
| Holding losers | It lost money and was held more than 2× the usual holding time |
| Oversizing | The money put into it was more than 2× the usual for that pair (all pairs, if the pair has under 10 earlier trades) |
| Overtrading | It was opened after that day's count passed 2× the usual trades per active day, and never before the 4th trade |
| Averaging down | An entry was added at a worse price than the position's average at that moment |

- **Usual** = the median, so one extreme trade does not distort it.
- **Habit cost** = the net loss of flagged trades that lost money. Flagged winners cost nothing but still lower the score.
- A trade with two habits shows its full loss on both cards. The total counts it once, and the page says so.
- **Score** = 100 minus the average share of trades flagged across the four habits, scaled. Profit is never part of it. Set the scale after step 1's check on real accounts.
- Trades opened by an automated strategy are left out; they are not the trader's habits.
- Work out flags on the full history first, then apply the page's filters. Otherwise a 7-day filter would change what "usual" means.

## What the data allows

Checked against `origin/main` at 3e74f05.

| | Paper trades | Replay trades |
| --- | --- | --- |
| Holding time, daily count | Yes | Yes |
| Size | Yes, from the released collateral | Yes, `initial_risk` when a stop was set |
| Added entries | Yes. Each filled order has its price, and its position in `metadata.fill.positionId` | **No.** Only the final average entry is saved |
| Best and worst point | No | Yes, `mfe` and `mae` |
| Planned stop | Not in the trade analytics | Yes, `initial_risk` |

So Portfolio needs no database migration. When an order reverses a position, its `positionId` is the *new* position
and its quantity covers both, so take the opened quantity from the `POSITION_MARGIN` ledger row.

## Steps

### 1. Calculations and API
- [ ] New pure file `elysia-backend/src/modules/replay/domain/habits.ts`, exported from the replay module next to `computeAnalytics`, which paper trading already imports.
- [ ] Add an entries query to `positions/position.repository.ts`, and carry size, entries and opening source on `PastTrade` in `portfolio/trade-analytics.ts`.
- [ ] Return `habits` from `GET /accounts/:id/analytics`, add `habits` (the flags) to each trade, and accept a `habit` filter.
- [ ] Tests with hand-worked examples: each rule, under 20 trades, two habits on one trade, reversal, strategy trades, short positions, filters not changing flags.
- [ ] Run it read-only on real paper accounts. Check that flags look fair and set the score scale. **Stop and review here before building the page.**

### 2. Portfolio page
- [ ] Mock-up first, for approval.
- [ ] `HabitsSection` component above `AnalyticsView` in `routes/portfolio-analytics.tsx`; keep the habit filter in the URL like the others.
- [ ] Not-enough-trades, no-habits-found and loading states; light, dark and phone widths.
- [ ] Score and biggest leak on Portfolio → Overview.
- [ ] A short "How this is worked out" note with the rules in plain words.

### 3. Backtest
- [ ] Save each entry (time, price, quantity) with a replay trade in `replay-account.js` and the replay trade schema. This needs a migration; older trades skip averaging down.
- [ ] Show `HabitsSection` in Backtest → Analytics with its own "usual", never mixed with paper trades.
- [ ] Count overtrading by the replayed day within one session, since replay time runs faster than real time.
- [ ] Add "you captured 40% of the move" from `mfe`.

### 4. AI and weekly review
- [ ] Give the assistant a read-only tool returning these figures, so it never works out its own.
- [ ] Weekly review: what went well, the biggest leak, one goal for next week. Save it to the journal.
- [ ] Offer it on WhatsApp once that integration is live.
- [ ] Later: a warning in practice when a trade is about to repeat a habit.

Steps 1 and 2 make a complete release. Steps 3 and 4 can each follow on their own.

## Not included

Uploading real broker trades, options strike and expiry analysis, and comparing traders with each other.

## Decisions to make

| Decision | Recommendation |
| --- | --- |
| Names | "Practice score" and "Habit cost"; do not copy Tradometer's wording or design |
| Free or Pro | Score and biggest leak free; habit costs, trade lists and weekly review in Pro |
| Prop firm rules, also pencilled in for 18 January | Move them after the mobile beta |

## Checks before release

- `bun test` and `bun run typecheck` in `elysia-backend/`; `bun run test:app` and `bun run typecheck` in `frontend/webapp/`.
- Work out one account by hand and compare every figure on the page.
- Every habit card's amount equals the sum of the losing trades it opens.
- Start from a fresh `origin/main` worktree; the main checkout is behind it and has unrelated edits.
