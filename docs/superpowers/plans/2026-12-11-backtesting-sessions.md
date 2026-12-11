# Backtesting sessions (FX Replay-style manual backtesting) for the web terminal

## Context

Users need to manually backtest: replay history bar by bar, place simulated trades, and then get analysed on how they traded. The target is feature parity with fxreplay.com (minus the items listed under "Out of scope").

The web terminal already has a client-side bar replay (`frontend/webapp/public/terminal/js/app/replay.js`, `replay-engine.js`, `replay-account.js`) with market/limit/stop/stop-limit orders, OCO TP/SL, charges and saved replays. What it lacks is everything around it: named sessions with a balance, multi-chart sync, rewind, go-to, risk sizing, a journal, analytics, prop firm rules, simulators and an AI review. So this is an extension of the existing replay, not a new build.

Decisions already made with the user:
- **Platform:** web terminal only.
- **Analysis:** stats dashboard plus an AI mentor (LLM, via the backend AI module).
- **Extras in scope:** prop firm simulator, Monte Carlo + RR simulators, multi-chart synced replay.
- **Markets:** NSE, crypto and forex must all replay well.
- **Out of scope:** live broker sync, community indicators/battles, subscription plan limits, mobile, mixed-currency sessions (all symbols in a session share a quote currency in v1).

Paths below are relative to the repo root. Terminal JS is under `frontend/webapp/public/terminal/js/` (shortened to `js/`); backend is `elysia-backend/`.

## Findings that shape the plan

1. **Stored candles are never served for history.** `MarketDataService.candles()` reads `market_candles` only on `ProviderUnavailableError`. FastForex past its plan window returns an empty list, not an error, so imported deep forex history would not appear. This is a prerequisite fix.
2. **`tf=1s` is rejected** by `ourTimeframe()` (`src/modules/terminal/domain/terminal-shapes.ts`), so the replay's "real 1-second" source is dead today and it silently falls back to simulation.
3. **Simulated intrabar paths differ per timeframe.** `buildEntries` seeds with `key + ':bar:' + barTime`, so the same symbol on 5m and 1H gets different prices. Breaks multi-chart sync, timeframe switching and rewind.
4. **No historical news store.** The calendar module keeps only this week's feed in memory. "Go to news event" needs a table.
5. **`AssistantService` is conversation-bound**; the mentor needs a small one-shot service.
6. `startAt()` flattens the position on any time jump (`replay.js:149`); capital is hardcoded to 1,000,000 (`replay.js:626`); `ReplayBook` is single-instrument.
7. The terminal has a `routes.all('/*')` 501 catch-all; new routes must be proven to out-rank it (fallback: register inside `terminalRoutes`).
8. No JS tests exist for the terminal, despite the header comment in `replay-account.js`.

## Design decisions

- **Persistence:** new backend module `elysia-backend/src/modules/replay/` (`domain/ application/ infrastructure/ http/`, `createReplayModule({db, requireActiveUser, market, ai})`, wired in `src/composition.ts`, mounted in `src/app.ts`). Prefix `/api/v1/terminal/replay` so the terminal's existing `/api/replay/...` fetch helper works. Docs blobs are not queryable and cap at 5 MB. The existing docs kind `replay` stays for "Quick replay".
- **Analytics math:** one canonical copy, pure functions in `replay/domain/analytics.ts`. Dashboard, export, share and mentor all read `GET .../analytics`. Live header numbers stay on `ReplayBook.summary()`.
- **Simulation stays client-side** (fills, clock). The server stores trades and enforces prop rules on what it receives. That is forgeable, which is acceptable for a practice tool.
- **One clock, many charts:** split `Replay` into a clock plus per-symbol tracks.
  - New `js/app/replay-track.js` — `SymbolTrack` owns the stream state `Replay` holds today (`S`, `pos`, `loadedTo`, `loadChunk`, `fetchRows`), always built from 1m rows with a timeframe-independent seed.
  - `Replay` keeps `T`, play loop, speed and UI. `stepOnce()` advances the active track with `E.advance`, then moves every other track to `E.lastLE(S.t, T)` and feeds entries to that symbol's book.
  - Each cell is a view: `E.replayView` / `E.aggregate` over its symbol's track.
  - New `js/app/replay-session-account.js` — `SessionAccount` = `Map<key, ReplayBook>` over one balance.
- **Rewind:** snapshot ring (max 500) of `{T, account.toJSON()}` taken per bar close and before each user action, using the existing `ReplayBook.toJSON()/load()`. Rewind loads the newest snapshot at or before the target, re-seeks, and calls `POST .../rewind {to}` to void later trades. Prop mode hides the button and the server returns 409.
- **Go-to:** fast-forward through entries (so stops still fill) rather than jumping.
- **AI mentor:** new `src/modules/ai/application/one-shot.service.ts` — `review({userId, system, user})`, reusing providers, model fallbacks, `decideQuota`, `usage.record` and `createCodeFilter`; no tools. Payload built in `replay/domain/mentor-payload.ts` (~6k tokens: session settings, analytics summary and breakdowns, max 60 compact trades — 10 worst, 10 best, 40 latest — notes cut to 200 chars and fenced as untrusted data). Fixed system prompt: use only supplied numbers, no price predictions, no live-trade advice. No free-text question in v1. Cached in `replay_mentor_reviews` by analytics hash.
- **Screenshots:** `chart.snapshotCanvas()` → `toBlob('image/webp', 0.8)` → `bytea` table, following `community_post_images` (2 MB check), max 4 per trade.

## Phases (each shippable and verifiable on its own)

### Phase 0 — test harness, deep history
- `frontend/webapp/tests/terminal/{replay-engine,replay-account}.test.js` on `bun:test` importing the ES modules directly; add `"test:terminal": "bun test tests/terminal"` to `frontend/webapp/package.json`; fix stale header comments.
- `drizzle-candle.repository.ts` + port: add `range(symbolId, tf, {start, end, limit})` and `coverage(symbolId)`. `MarketDataService.storedCandles()` / `candleCoverage()`. `TerminalMarketService.history()` unions stored bars when the provider page is short or empty.
- Route `GET /history/coverage?key=` → `{tf: {from, to, bars}}` in `terminal.routes.ts`.
- `src/scripts/import-candles.ts`: provider-agnostic CLI (CSV/NDJSON `time,open,high,low,close,volume`, `--exchange --symbol --tf --source`), validating with the checks in `src/modules/backtesting/datasets/import.ts`, writing via `saveClosed`. Import 1m and derive higher timeframes by aggregation. Log runs in `market_candle_imports`.
- 1-second: stop `Replay.kind` requesting `1s` for now (the 1m path is deterministic); fix the tf-dependent seed in `buildEntries`.
- Tests: `tests/market/candle-store.test.ts`, `tests/terminal/history-store.test.ts`.

### Phase 1 — sessions, single symbol
- Migration 0020, schema in `src/db/schema/replay/`:
  - `replay_sessions`: `id, user_id, name, mode(practice|prop), status(ACTIVE|PASSED|FAILED|ARCHIVED), currency, starting_balance, range_start, range_end, symbols jsonb(≤6), costs jsonb, risk jsonb, prop_rules jsonb, clock_time, state jsonb, share_token, timestamps`
  - `replay_trades`: `id, session_id, user_id, seq (unique with session), symbol_key, side, qty, entry_price, exit_price, entry_time, exit_time, gross, charges, net, initial_risk, r_multiple, mae, mfe, exit_reason, legs jsonb, voided_at, notes, tags text[], playbook_id, checklist jsonb`
- Routes: `GET/POST /replay/sessions`, `GET/PATCH/DELETE /replay/sessions/:id`, `PUT .../state`, `POST .../trades` (idempotent upsert by `seq`).
- `js/app/dialogs.js`: `backtestSession()` creator — calls the coverage route per symbol, shows "history available from <date>", clamps the range.
- `js/app/main.js`: `toggleReplay()` becomes a menu (Quick replay / New session / Open session).
- `js/app/replay-account.js`: constructor takes `capital` and `costs`; spread applied in `_fill`; custom commission in `charge()`; `sizeForRisk(balance, pct, entry, sl)`; `closePartial(frac, px, t)`; `autoBreakeven: {atR}` in `_check`; round-trip grouping with `positionSeq`, `initialRisk`, MAE/MFE.
- `js/app/replay.js`: ticket gains risk %, partial-close button, autosave of `state`. On-chart SL/TP already works via `trading-overlay.js` + `setBrackets`.
- Tests: JS for sizing, breakeven, partial legs, spread, R; `tests/replay/sessions.test.ts` (CRUD, ownership, idempotent trades, not-501).

### Phase 2 — one clock, go-to, rewind
- Create `replay-track.js`, `replay-session-account.js`; refactor `replay.js` as described above.
- Go-to: date (reuse `pickDate`), session open (`inSession` + `SESSION` table in `feed.js`), trade close, news event.
- News: table `economic_events` (`source, event_time, currency, title, impact, actual, forecast, previous`; unique on the first four). Calendar module appends its weekly feed; CSV importer for backfill. `GET /replay/events?from&to&currencies`. UI says "no events stored before <date>" rather than failing.
- Hotkey: Shift+Left = rewind (`main.js`).
- Tests: track sync (never reads an entry later than `T`; same path on 5m and 1H), snapshot restore equals original, timeframe switch keeps `T`, backend rewind voiding.

### Phase 3 — journal, analytics, export/share
- Tables: `replay_playbooks(id, user_id, name, description, checklist jsonb)`, `replay_screenshots(id, trade_id, user_id, content_type, byte_size, data bytea)`.
- Routes: `PATCH .../trades/:id`, playbook CRUD, screenshot POST/GET, `GET .../analytics?symbol&side&tag&playbook&from&to`, `GET .../export.csv`, `POST .../share`, public read-only `GET /replay/shared/:token` (analytics only).
- `replay/domain/analytics.ts`: win rate, profit factor, expectancy, avg R, drawdown, streaks, equity curve, daily P&L, `breakdown(by: day|hour|month|tradingSession|symbol|side|tag)`. Trading sessions: Asia/London/New York (UTC) for FX and crypto; IST buckets from `journal.js` `SESSIONS` for NSE.
- New panel `js/app/panels/backtest.js`, registered in `js/app/panels/index.js` (bottom area). Tabs: Trades, Journal, Analytics, Calendar P&L. Reuse `panelHead`, `tvTabs`, `metric`, `drawEquity` from `js/quant/ui.js`.
- Tests: `tests/replay/analytics.test.ts` with hand-computed fixtures; share-token access.

### Phase 4 — prop firm simulator, Monte Carlo, RR
- `replay/domain/prop-rules.ts`: `evaluate(session, trades, equityLow)` → status + breach (profit target, max daily loss, max total loss). Client reports intraday equity lows in `state`. Enforced on every trade upsert; no rewind, no back-dated trades, no lower `clock_time` (409).
- `js/app/sim-math.js`: `monteCarlo({balance, winRate, avgWin, avgLoss, sims, trades, seed})` → ending-balance percentiles, ruin %, streaks (reuse `rng()` from `replay-engine.js`); `rrTable()`. Simulators tab in `backtest.js`, prefillable from session analytics.
- Tests: rule breaches, 409s, seeded Monte Carlo determinism.

### Phase 5 — AI mentor
- `one-shot.service.ts`, `mentor-payload.ts`, table `replay_mentor_reviews`, route `POST /replay/sessions/:id/mentor`; wire in `composition.ts` and `tests/helpers/test-app.ts`. "Mentor review" tab in `backtest.js`.
- Tests (`tests/replay/mentor.test.ts`, using `FakeChatModel`): no tools in the request, payload within cap, notes fenced, quota → 429, cache hit when trades unchanged.

## Verification

- Per phase: `bun test` in `elysia-backend/` and `bun run test:terminal` in `frontend/webapp/`.
- Run locally per the dev-machine setup (backend on PGlite via bun preload; UI via snap Chromium + chromedriver, seeded test user).
- End-to-end checks:
  - Phase 0: import a year of EURUSD 1m, open `FX:EURUSD`, scroll back past the FastForex week.
  - Phase 1: create a session, trade with risk %, reload, confirm it resumes at the same time and balance.
  - Phase 2: 4-cell layout, 2 symbols, 3 timeframes; play, switch timeframe mid-bar, rewind; prices agree across cells.
  - Phase 3: analytics numbers match a hand-computed session; CSV export and share link open.
  - Phase 4: breach max daily loss → session FAILED; rewind returns 409 in prop mode.
  - Phase 5: mentor review renders and only cites session numbers.

## Risks / open items

- **Forex data source:** the import path is provider-agnostic, but someone must supply the deep 1m forex history (paid provider or licensed bulk file). Until then forex sessions are limited to the dates the coverage route reports.
- **1m volume for long sessions:** crypto is 1,440 rows/day against ~6,000 per request; prefetch per chunk and fall back to the seeded bar path.
- **`bytea` growth:** cap screenshots per trade and per session.
- **Catch-all ordering** (finding 7).

## Execution notes

- Coding labour goes to opencode agents via `opencode run`, one phase at a time; Claude briefs, verifies and reports.
- Commits: no Claude trailers (repo rule). Branch off `main`; commit only when asked.
